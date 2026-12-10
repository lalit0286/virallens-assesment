import { config } from '../config.js';
import { toVector, type Db } from '../db.js';

export interface RetrievedChunk {
  id: string;
  documentId: string;
  documentTitle: string;
  versionId: string;
  versionNumber: number;
  mimeType: string;
  kind: 'text' | 'table';
  heading: string | null;
  pageStart: number | null;
  pageEnd: number | null;
  content: string;
  flagged: boolean;
  similarity: number;
  score: number;
}

export interface RetrievalResult {
  chunks: RetrievedChunk[];
  bestSimilarity: number;
  /** Documents left out of the search, with a reason the user should hear. */
  excluded: Array<{ documentId: string; title: string; reason: string }>;
  searchedDocuments: number;
}

/**
 * A document is searchable only if it has a current version AND no newer upload
 * is waiting or failed. While a new version is processing we answer from neither
 * version: the old one is known to be out of date, the new one is not ready.
 */
const ELIGIBLE_SQL = `
  SELECT d.id, d.title, d.current_version_id, cv.version_number, cv.mime_type,
         (SELECT n.status FROM document_versions n
           WHERE n.document_id = d.id AND n.version_number > coalesce(cv.version_number, 0)
             AND n.status IN ('queued','processing','failed')
           ORDER BY n.version_number DESC LIMIT 1) AS pending_status
    FROM documents d
    LEFT JOIN document_versions cv ON cv.id = d.current_version_id
   WHERE d.user_id = $1 AND ($2::uuid[] IS NULL OR d.id = ANY($2::uuid[]))`;

export async function retrieve(
  db: Db,
  userId: string,
  query: string,
  embedding: number[],
  documentIds: string[] | null,
): Promise<RetrievalResult> {
  const { rows: docs } = await db.query<{
    id: string;
    title: string;
    current_version_id: string | null;
    version_number: number | null;
    mime_type: string | null;
    pending_status: string | null;
  }>(ELIGIBLE_SQL, [userId, documentIds]);

  const excluded: RetrievalResult['excluded'] = [];
  const eligible = new Map<string, (typeof docs)[number]>();
  for (const d of docs) {
    if (d.pending_status === 'failed') {
      // A document that never processed is already shown as failed in the list;
      // only call it out in answers when an older version exists but was skipped.
      if (d.current_version_id) {
        excluded.push({
          documentId: d.id,
          title: d.title,
          reason: 'its newest upload failed to process, so the older version was not used',
        });
      }
    } else if (d.pending_status) {
      excluded.push({
        documentId: d.id,
        title: d.title,
        reason: d.current_version_id ? 'a newer version is still processing' : 'it is still processing',
      });
    } else if (d.current_version_id) {
      eligible.set(d.current_version_id, d);
    }
  }
  if (!eligible.size) return { chunks: [], bestSimilarity: 0, excluded, searchedDocuments: 0 };

  const versionIds = [...eligible.keys()];

  // Exact (non-indexed) cosine search within this user's current versions.
  // Per-user corpora are small, so this is fast and has perfect recall; an HNSW
  // index with a global ANN search would need iterative scans to respect the filter.
  const vector = await db.query<{ id: string; similarity: number }>(
    `SELECT id, 1 - (embedding <=> $1::vector) AS similarity
       FROM chunks
      WHERE user_id = $2 AND version_id = ANY($3::uuid[])
      ORDER BY embedding <=> $1::vector
      LIMIT 40`,
    [toVector(embedding), userId, versionIds],
  );

  const tsQuery = toOrQuery(query);
  const keyword = tsQuery
    ? await db.query<{ id: string }>(
        `SELECT id FROM chunks, to_tsquery('english', $1) q
          WHERE user_id = $2 AND version_id = ANY($3::uuid[]) AND tsv @@ q
          ORDER BY ts_rank_cd(tsv, q) DESC
          LIMIT 40`,
        [tsQuery, userId, versionIds],
      )
    : { rows: [] as Array<{ id: string }> };

  // Reciprocal rank fusion: robust to the two scores being on different scales.
  const K = 60;
  const fused = new Map<string, number>();
  vector.rows.forEach((r, i) => fused.set(r.id, (fused.get(r.id) ?? 0) + 1 / (K + i + 1)));
  keyword.rows.forEach((r, i) => fused.set(r.id, (fused.get(r.id) ?? 0) + 1 / (K + i + 1)));
  const sim = new Map(vector.rows.map((r) => [r.id, Number(r.similarity)]));
  const bestSimilarity = vector.rows.length ? Number(vector.rows[0].similarity) : 0;

  const topIds = [...fused.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, config.RETRIEVAL_TOP_K)
    .map(([id]) => id);
  if (!topIds.length) return { chunks: [], bestSimilarity, excluded, searchedDocuments: eligible.size };

  const { rows } = await db.query(
    `SELECT id, version_id, kind, heading, page_start, page_end, content, flagged
       FROM chunks WHERE user_id = $1 AND id = ANY($2::uuid[])`,
    [userId, topIds],
  );
  const byId = new Map(rows.map((r) => [r.id as string, r]));
  const chunks: RetrievedChunk[] = topIds
    .map((id) => byId.get(id))
    .filter(Boolean)
    .map((r) => {
      const d = eligible.get(r.version_id)!;
      return {
        id: r.id,
        documentId: d.id,
        documentTitle: d.title,
        versionId: r.version_id,
        versionNumber: d.version_number!,
        mimeType: d.mime_type!,
        kind: r.kind,
        heading: r.heading,
        pageStart: r.page_start,
        pageEnd: r.page_end,
        content: r.content,
        flagged: r.flagged,
        similarity: sim.get(r.id) ?? 0,
        score: fused.get(r.id) ?? 0,
      };
    });
  return { chunks, bestSimilarity, excluded, searchedDocuments: eligible.size };
}

/**
 * Natural questions rarely contain every word of the answer passage, so
 * keyword search ORs the terms (stop words are dropped by to_tsquery).
 * Only [a-z0-9] survives, which also makes the tsquery syntax-safe.
 */
export function toOrQuery(text: string): string | null {
  const terms = [...new Set((text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).map((t) => t.replace(/[^a-z0-9]/g, '')))]
    .filter((t) => t.length >= 2)
    .slice(0, 32);
  return terms.length ? terms.join(' | ') : null;
}
