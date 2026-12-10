import crypto from 'node:crypto';
import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import multer from 'multer';
import { z } from 'zod';
import { requireAuth } from '../auth.js';
import { config } from '../config.js';
import { withUser, type Db } from '../db.js';
import { HttpError } from '../errors.js';
import { detectKind, MIME } from '../ingest/index.js';
import { enqueue } from '../jobs.js';
import { removeFiles, saveFile, storedPath } from '../storage.js';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.MAX_UPLOAD_MB * 1024 * 1024, files: 1 },
});

const uuid = z.string().uuid();

/** The answer text of chats that used a deleted document is removed too: it was derived from it. */
export const REDACTED_TEXT = 'This answer was removed because a document it used has been deleted.';

export async function listDocuments(db: Db, userId: string, id?: string) {
  const { rows } = await db.query(
    `SELECT d.id, d.title, d.current_version_id, d.created_at, d.updated_at,
            coalesce(json_agg(json_build_object(
              'id', v.id, 'versionNumber', v.version_number, 'filename', v.filename,
              'mimeType', v.mime_type, 'sizeBytes', v.size_bytes, 'status', v.status, 'error', v.error,
              'pageCount', v.page_count, 'chunkCount', v.chunk_count, 'summary', v.summary,
              'warnings', v.warnings, 'createdAt', v.created_at, 'processedAt', v.processed_at,
              'hasFile', v.storage_path IS NOT NULL
            ) ORDER BY v.version_number DESC) FILTER (WHERE v.id IS NOT NULL), '[]') AS versions
       FROM documents d
       LEFT JOIN document_versions v ON v.document_id = d.id
      WHERE d.user_id = $1 ${id ? 'AND d.id = $2' : ''}
      GROUP BY d.id
      ORDER BY d.updated_at DESC`,
    id ? [userId, id] : [userId],
  );
  return rows.map((d) => {
    const versions = d.versions as Array<{ id: string; status: string; versionNumber: number }>;
    const current = versions.find((v) => v.id === d.current_version_id) ?? null;
    const latest = versions[0] ?? null;
    // Mirrors the eligibility rule in retrieval, so the UI says exactly what search does.
    const pending = latest && latest.id !== d.current_version_id && ['queued', 'processing', 'failed'].includes(latest.status) ? latest : null;
    return {
      id: d.id,
      title: d.title,
      createdAt: d.created_at,
      updatedAt: d.updated_at,
      currentVersion: current,
      pendingVersion: pending,
      searchable: !!current && !pending,
      versions,
    };
  });
}

export function documentsRouter() {
  const r = Router();
  r.use(requireAuth);
  const uploadLimiter = rateLimit({
    windowMs: 60 * 60_000,
    limit: config.NODE_ENV === 'test' ? 1000 : 60,
    keyGenerator: (req) => req.userId!,
    standardHeaders: true,
    legacyHeaders: false,
  });

  r.get('/', async (req, res) => {
    const docs = await withUser(req.userId!, (db) => listDocuments(db, req.userId!));
    res.json({ documents: docs });
  });

  r.get('/:id', async (req, res) => {
    const id = uuid.parse(req.params.id);
    const [doc] = await withUser(req.userId!, (db) => listDocuments(db, req.userId!, id));
    if (!doc) throw new HttpError(404, 'Document not found.');
    res.json({ document: doc });
  });

  /**
   * Upload a new document, or a new version of an existing one (documentId).
   * Without documentId, a same-named document triggers 409 so the UI can ask
   * "replace or keep both?" rather than silently creating a near-duplicate.
   */
  r.post('/', uploadLimiter, upload.single('file'), async (req, res) => {
    const userId = req.userId!;
    const file = req.file;
    if (!file) throw new HttpError(400, 'No file was uploaded.');
    const body = z
      .object({ documentId: uuid.optional(), mode: z.enum(['new', 'auto']).default('auto') })
      .parse(req.body ?? {});
    const filename = (Buffer.from(file.originalname, 'latin1').toString('utf8') || 'document').slice(0, 255);
    const kind = detectKind(file.buffer, filename);
    if (!kind) throw new HttpError(415, 'Unsupported file. Upload a PDF, a Word document (.docx), or a text/Markdown file.');
    if (file.size === 0) throw new HttpError(400, 'The file is empty.');
    const sha256 = crypto.createHash('sha256').update(file.buffer).digest('hex');
    const title = filename.replace(/\.[^.]+$/, '') || filename;

    const created = await withUser(userId, async (db) => {
      let documentId = body.documentId;
      if (documentId) {
        const doc = await db.query('SELECT id FROM documents WHERE id = $1 FOR UPDATE', [documentId]);
        if (!doc.rowCount) throw new HttpError(404, 'Document not found.');
        const latest = await db.query(
          `SELECT sha256, status FROM document_versions WHERE document_id = $1 ORDER BY version_number DESC LIMIT 1`,
          [documentId],
        );
        if (latest.rows[0]?.sha256 === sha256 && latest.rows[0]?.status !== 'failed') {
          throw new HttpError(409, 'This file is identical to the latest version.', 'IDENTICAL');
        }
      } else {
        const count = await db.query('SELECT count(*)::int AS n FROM documents');
        if (count.rows[0].n >= config.MAX_DOCUMENTS_PER_USER) {
          throw new HttpError(403, `You can have at most ${config.MAX_DOCUMENTS_PER_USER} documents.`);
        }
        if (body.mode === 'auto') {
          const same = await db.query(`SELECT id, title FROM documents WHERE lower(title) = lower($1) LIMIT 1`, [title]);
          if (same.rowCount) {
            throw new HttpError(409, `You already have a document called "${same.rows[0].title}".`, 'DUPLICATE_TITLE', {
              documentId: same.rows[0].id,
            });
          }
        }
        documentId = (await db.query('INSERT INTO documents (user_id, title) VALUES ($1, $2) RETURNING id', [userId, title]))
          .rows[0].id as string;
      }
      const next = await db.query(
        'SELECT coalesce(max(version_number), 0) + 1 AS n FROM document_versions WHERE document_id = $1',
        [documentId],
      );
      const versionId = crypto.randomUUID();
      const storagePath = await saveFile(userId, versionId, file.buffer);
      try {
        await db.query(
          `INSERT INTO document_versions (id, document_id, user_id, version_number, filename, mime_type, size_bytes, sha256, storage_path, status)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'queued')`,
          [versionId, documentId, userId, next.rows[0].n, filename, MIME[kind], file.size, sha256, storagePath],
        );
        await db.query('UPDATE documents SET updated_at = now() WHERE id = $1', [documentId]);
      } catch (err) {
        await removeFiles([storagePath]);
        throw err;
      }
      return { documentId, versionId };
    });
    enqueue({ versionId: created.versionId, userId });
    const [doc] = await withUser(userId, (db) => listDocuments(db, userId, created.documentId));
    res.status(202).json({ document: doc });
  });

  r.post('/:id/versions/:versionId/retry', async (req, res) => {
    const id = uuid.parse(req.params.id);
    const versionId = uuid.parse(req.params.versionId);
    const ok = await withUser(req.userId!, (db) =>
      db.query(
        `UPDATE document_versions SET status = 'queued', error = NULL
          WHERE id = $1 AND document_id = $2 AND status = 'failed' AND storage_path IS NOT NULL`,
        [versionId, id],
      ),
    );
    if (!ok.rowCount) throw new HttpError(409, 'Only a failed upload whose file is still stored can be retried.');
    enqueue({ versionId, userId: req.userId! });
    res.json({ ok: true });
  });

  /** Discard a failed or still-processing upload. The previous current version stays. */
  r.delete('/:id/versions/:versionId', async (req, res) => {
    const id = uuid.parse(req.params.id);
    const versionId = uuid.parse(req.params.versionId);
    const removed = await withUser(req.userId!, async (db) => {
      const doc = await db.query('SELECT current_version_id FROM documents WHERE id = $1 FOR UPDATE', [id]);
      if (!doc.rowCount) throw new HttpError(404, 'Document not found.');
      if (doc.rows[0].current_version_id === versionId) {
        throw new HttpError(409, 'This is the current version. Delete the whole document instead.');
      }
      const { rows } = await db.query(
        `DELETE FROM document_versions WHERE id = $1 AND document_id = $2 AND status IN ('failed','queued','processing')
         RETURNING storage_path`,
        [versionId, id],
      );
      if (!rows.length) throw new HttpError(404, 'Upload not found or not discardable.');
      // A document that never had a successful version has nothing left: remove it.
      const left = await db.query('SELECT count(*)::int AS n FROM document_versions WHERE document_id = $1', [id]);
      if (left.rows[0].n === 0) await db.query('DELETE FROM documents WHERE id = $1', [id]);
      return rows.map((r) => r.storage_path as string | null);
    });
    await removeFiles(removed);
    res.json({ ok: true });
  });

  /**
   * Hard delete. In one transaction: the document, every version, every chunk and
   * embedding, and the text of any chat answer that drew on it. Files go after commit.
   */
  r.delete('/:id', async (req, res) => {
    const id = uuid.parse(req.params.id);
    const removed = await withUser(req.userId!, async (db) => {
      const { rows } = await db.query('SELECT storage_path FROM document_versions WHERE document_id = $1', [id]);
      await db.query(
        `UPDATE messages SET content = $2, citations = '[]', status = 'redacted'
          WHERE id IN (SELECT message_id FROM message_sources WHERE document_id = $1)`,
        [id, REDACTED_TEXT],
      );
      await db.query('DELETE FROM message_sources WHERE document_id = $1', [id]);
      const del = await db.query('DELETE FROM documents WHERE id = $1', [id]);
      if (!del.rowCount) throw new HttpError(404, 'Document not found.');
      return rows.map((r) => r.storage_path as string | null);
    });
    await removeFiles(removed);
    res.json({ ok: true });
  });

  /** Original file, for "open at page N" from a citation. Superseded versions have no file. */
  r.get('/:id/versions/:versionId/file', async (req, res) => {
    const id = uuid.parse(req.params.id);
    const versionId = uuid.parse(req.params.versionId);
    const v = await withUser(req.userId!, async (db) =>
      (await db.query(
        'SELECT filename, mime_type, storage_path FROM document_versions WHERE id = $1 AND document_id = $2',
        [versionId, id],
      )).rows[0],
    );
    if (!v) throw new HttpError(404, 'File not found.');
    if (!v.storage_path) throw new HttpError(410, 'This version was replaced by a newer upload and its file was removed.');
    // PDFs and text open in the browser (PDF viewers honour #page=N); Word files download.
    const inline = v.mime_type === 'application/pdf' || v.mime_type.startsWith('text/');
    res.setHeader('Content-Type', v.mime_type);
    res.setHeader(
      'Content-Disposition',
      `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(v.filename)}`,
    );
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // Browsers' PDF viewers refuse to render under a sandbox CSP, so it is only applied to text.
    if (v.mime_type.startsWith('text/')) res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    else res.removeHeader('Content-Security-Policy');
    res.sendFile(storedPath(v.storage_path));
  });

  return r;
}

/** Full text of a cited passage. 410 if it belonged to a version that was since replaced. */
export function chunksRouter() {
  const r = Router();
  r.use(requireAuth);
  r.get('/:id', async (req, res) => {
    const id = uuid.parse(req.params.id);
    const chunk = await withUser(req.userId!, async (db) =>
      (await db.query(
        `SELECT c.id, c.document_id, c.version_id, c.kind, c.heading, c.page_start, c.page_end, c.content, c.flagged,
                d.title, v.version_number, v.mime_type, v.storage_path IS NOT NULL AS has_file
           FROM chunks c JOIN documents d ON d.id = c.document_id JOIN document_versions v ON v.id = c.version_id
          WHERE c.id = $1`,
        [id],
      )).rows[0],
    );
    if (!chunk) {
      throw new HttpError(410, 'This passage is no longer available: its document was replaced by a newer version or deleted.');
    }
    res.json({
      chunk: {
        id: chunk.id,
        documentId: chunk.document_id,
        documentTitle: chunk.title,
        versionId: chunk.version_id,
        versionNumber: chunk.version_number,
        mimeType: chunk.mime_type,
        hasFile: chunk.has_file,
        kind: chunk.kind,
        heading: chunk.heading,
        pageStart: chunk.page_start,
        pageEnd: chunk.page_end,
        content: chunk.content,
        flagged: chunk.flagged,
      },
    });
  });
  return r;
}
