import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { requireAuth } from '../auth.js';
import { config } from '../config.js';
import { withUser, type Db } from '../db.js';
import { HttpError } from '../errors.js';
import { providers, type ChatMessage } from '../providers/index.js';
import { generateAnswer, standaloneQuery } from '../rag/answer.js';
import { retrieve } from '../rag/retrieve.js';

const uuid = z.string().uuid();

async function loadMessages(db: Db, conversationId: string) {
  const { rows } = await db.query(
    `SELECT m.id, m.role, m.content, m.status, m.citations, m.notices, m.created_at
       FROM messages m WHERE m.conversation_id = $1 ORDER BY m.created_at, m.role DESC`,
    [conversationId],
  );
  // Mark citations whose version is no longer current, so old answers are visibly stale.
  const current = await db.query<{ id: string; current_version_id: string | null }>(
    'SELECT id, current_version_id FROM documents',
  );
  const currentByDoc = new Map(current.rows.map((r) => [r.id, r.current_version_id]));
  return rows.map((m) => ({
    id: m.id,
    role: m.role,
    content: m.content,
    status: m.status,
    notices: m.notices,
    createdAt: m.created_at,
    citations: (m.citations as Array<{ documentId: string; versionId: string }>).map((c) => ({
      ...c,
      outdated: currentByDoc.get(c.documentId) !== c.versionId,
    })),
  }));
}

export function conversationsRouter() {
  const r = Router();
  r.use(requireAuth);
  const askLimiter = rateLimit({
    windowMs: 60_000,
    limit: config.NODE_ENV === 'test' ? 1000 : 20,
    keyGenerator: (req) => req.userId!,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'You are asking questions too quickly. Please wait a moment.' },
  });

  r.get('/', async (req, res) => {
    const { rows } = await withUser(req.userId!, (db) =>
      db.query('SELECT id, title, created_at, updated_at FROM conversations ORDER BY updated_at DESC LIMIT 200'),
    );
    res.json({
      conversations: rows.map((c) => ({ id: c.id, title: c.title, createdAt: c.created_at, updatedAt: c.updated_at })),
    });
  });

  r.post('/', async (req, res) => {
    const { rows } = await withUser(req.userId!, (db) =>
      db.query('INSERT INTO conversations (user_id) VALUES ($1) RETURNING id, title, created_at, updated_at', [req.userId]),
    );
    const c = rows[0];
    res.status(201).json({ conversation: { id: c.id, title: c.title, createdAt: c.created_at, updatedAt: c.updated_at } });
  });

  r.get('/:id', async (req, res) => {
    const id = uuid.parse(req.params.id);
    const result = await withUser(req.userId!, async (db) => {
      const c = (await db.query('SELECT id, title FROM conversations WHERE id = $1', [id])).rows[0];
      if (!c) throw new HttpError(404, 'Conversation not found.');
      return { conversation: c, messages: await loadMessages(db, id) };
    });
    res.json(result);
  });

  r.delete('/:id', async (req, res) => {
    const id = uuid.parse(req.params.id);
    const { rowCount } = await withUser(req.userId!, (db) => db.query('DELETE FROM conversations WHERE id = $1', [id]));
    if (!rowCount) throw new HttpError(404, 'Conversation not found.');
    res.json({ ok: true });
  });

  r.post('/:id/messages', askLimiter, async (req, res) => {
    const userId = req.userId!;
    const id = uuid.parse(req.params.id);
    const body = z
      .object({
        content: z.string().trim().min(1, 'Ask a question.').max(4000),
        documentIds: z.array(uuid).max(200).optional().nullable(),
      })
      .parse(req.body);

    // Model calls are slow, so they happen between short transactions, never inside one.
    const history = await withUser(userId, async (db) => {
      const conv = await db.query('SELECT id FROM conversations WHERE id = $1', [id]);
      if (!conv.rowCount) throw new HttpError(404, 'Conversation not found.');
      const prior = await db.query(
        `SELECT role, content FROM messages WHERE conversation_id = $1 AND (status IS NULL OR status <> 'redacted')
          ORDER BY created_at DESC LIMIT 6`,
        [id],
      );
      return prior.rows.reverse().map((m) => ({ role: m.role, content: m.content })) as ChatMessage[];
    });
    const query = await standaloneQuery(body.content, history);
    const [embedding] = await providers.embed([query]);
    const retrieval = await withUser(userId, (db) =>
      retrieve(db, userId, query, embedding, body.documentIds?.length ? body.documentIds : null),
    );

    const answer = await generateAnswer(body.content, history, retrieval);

    const saved = await withUser(userId, async (db) => {
      // If a cited document was deleted while we were generating, do not save text derived from it.
      if (answer.documentIds.length) {
        const still = await db.query('SELECT id FROM documents WHERE id = ANY($1::uuid[])', [answer.documentIds]);
        if (still.rowCount !== answer.documentIds.length) {
          answer.status = 'not_found';
          answer.content = 'A document needed for this answer was deleted while it was being written. Please ask again.';
          answer.citations = [];
          answer.documentIds = [];
        }
      }
      await db.query(`INSERT INTO messages (conversation_id, user_id, role, content) VALUES ($1, $2, 'user', $3)`, [
        id,
        userId,
        body.content,
      ]);
      const msg = (
        await db.query(
          `INSERT INTO messages (conversation_id, user_id, role, content, status, citations, notices, created_at)
           VALUES ($1, $2, 'assistant', $3, $4, $5, $6, clock_timestamp()) RETURNING id, created_at`,
          [id, userId, answer.content, answer.status, JSON.stringify(answer.citations), JSON.stringify(answer.notices)],
        )
      ).rows[0];
      // Record every document whose text reached the model, not only the cited ones,
      // so deleting any of them also removes this answer.
      for (const documentId of answer.documentIds) {
        await db.query(
          'INSERT INTO message_sources (message_id, document_id, user_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
          [msg.id, documentId, userId],
        );
      }
      await db.query(
        `UPDATE conversations SET updated_at = now(),
                title = CASE WHEN title = 'New chat' THEN left($2, 80) ELSE title END
          WHERE id = $1`,
        [id, body.content],
      );
      return msg;
    });

    res.json({
      message: {
        id: saved.id,
        role: 'assistant',
        content: answer.content,
        status: answer.status,
        citations: answer.citations.map((c) => ({ ...c, outdated: false })),
        notices: answer.notices,
        createdAt: saved.created_at,
      },
      debug: config.NODE_ENV === 'production' ? undefined : { query, bestSimilarity: retrieval.bestSimilarity },
    });
  });

  return r;
}
