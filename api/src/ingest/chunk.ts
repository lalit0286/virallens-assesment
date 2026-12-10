import type { Block } from './types.js';
import { looksLikeInjection } from './injection.js';

export interface Chunk {
  ordinal: number;
  kind: 'text' | 'table';
  heading: string | null;
  pageStart: number | null;
  pageEnd: number | null;
  content: string;
  flagged: boolean;
}

const MAX_TEXT_CHARS = 1800; // ~450 tokens: small enough to be precise, big enough for context
const MAX_TABLE_CHARS = 3200;
const OVERLAP_MAX_CHARS = 300;

/**
 * Turns parsed blocks into retrieval chunks.
 *  - Text is packed up to MAX_TEXT_CHARS and never crosses a top-level section.
 *  - Each chunk remembers its section path ("Benefits › Leave") and pages for citations.
 *  - Tables are always their own chunks; big tables are split by rows and every
 *    piece repeats the header row, so "Q3 | 4.2" never loses its column names.
 */
export function chunkBlocks(blocks: Block[]): Chunk[] {
  const chunks: Chunk[] = [];
  const headings: string[] = [];
  let buf: Array<{ text: string; page: number | null }> = [];

  const headingPath = () => (headings.filter(Boolean).join(' › ') || null);
  const push = (kind: Chunk['kind'], content: string, pages: Array<number | null>) => {
    const ps = pages.filter((p): p is number => p !== null);
    chunks.push({
      ordinal: chunks.length,
      kind,
      heading: headingPath(),
      pageStart: ps.length ? Math.min(...ps) : null,
      pageEnd: ps.length ? Math.max(...ps) : null,
      content,
      flagged: looksLikeInjection(content),
    });
  };
  const flush = (keepOverlap: boolean) => {
    if (!buf.length) return;
    push('text', buf.map((b) => b.text).join('\n\n'), buf.map((b) => b.page));
    const last = buf[buf.length - 1];
    buf = keepOverlap && last.text.length <= OVERLAP_MAX_CHARS ? [last] : [];
  };
  const bufLen = () => buf.reduce((n, b) => n + b.text.length + 2, 0);

  for (const block of blocks) {
    if (block.kind === 'heading') {
      flush(false);
      headings.length = Math.max(block.level - 1, 0);
      headings[block.level - 1] = block.text;
      continue;
    }
    if (block.kind === 'table') {
      flush(false);
      for (const piece of renderTable(block.rows, block.caption)) push('table', piece, [block.page, block.pageEnd ?? block.page]);
      continue;
    }
    for (const piece of splitLongText(block.text, MAX_TEXT_CHARS)) {
      if (bufLen() + piece.length > MAX_TEXT_CHARS) flush(true);
      buf.push({ text: piece, page: block.page });
    }
  }
  flush(false);
  return chunks.filter((c) => c.content.trim().length > 0);
}

function splitLongText(text: string, max: number): string[] {
  if (text.length <= max) return [text];
  const sentences = text.match(/[^.!?\n]+[.!?]+["')\]]*\s*|[^.!?\n]+$|\n+/g) ?? [text];
  const out: string[] = [];
  let cur = '';
  for (const s of sentences) {
    if (cur.length + s.length > max && cur) {
      out.push(cur.trim());
      cur = '';
    }
    if (s.length > max) {
      for (let i = 0; i < s.length; i += max) out.push(s.slice(i, i + max).trim());
    } else cur += s;
  }
  if (cur.trim()) out.push(cur.trim());
  return out.filter(Boolean);
}

export function renderTable(rows: string[][], caption?: string): string[] {
  if (!rows.length) return [];
  const esc = (c: string) => c.replace(/\|/g, '\\|');
  const fmt = (r: string[]) => `| ${r.map(esc).join(' | ')} |`;
  const header = fmt(rows[0]);
  const sep = `| ${rows[0].map(() => '---').join(' | ')} |`;
  const prefix = (caption ? `${caption}\n\n` : '') + `${header}\n${sep}\n`;
  const body = rows.slice(1).map(fmt);
  if (!body.length) return [prefix.trim()];
  const pieces: string[] = [];
  let cur: string[] = [];
  let len = prefix.length;
  for (const line of body) {
    if (cur.length && len + line.length + 1 > MAX_TABLE_CHARS) {
      pieces.push(prefix + cur.join('\n'));
      cur = [];
      len = prefix.length;
    }
    cur.push(line);
    len += line.length + 1;
  }
  if (cur.length) pieces.push(prefix + cur.join('\n'));
  return pieces.map((p, i) => (pieces.length > 1 ? `${p}\n(table part ${i + 1} of ${pieces.length})` : p));
}
