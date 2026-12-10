import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { UserFacingError } from '../errors.js';
import type { Block, ParsedDocument } from './types.js';

/**
 * Layout-aware PDF text extraction.
 *
 * pdf.js gives us positioned text fragments, not paragraphs or tables. We rebuild:
 *   fragments -> lines (same baseline) -> segments (runs separated by wide gaps)
 * A run of consecutive lines that each have 2+ segments is treated as a table:
 * column bands come from merging the x-extents of all segments, and every cell
 * is assigned to the band it overlaps most. That handles left-, right- and
 * centre-aligned columns. Tables keep their rows intact so a chunk never splits
 * a number away from its row and column labels.
 */

interface Item { str: string; x: number; xEnd: number; y: number; size: number }
interface Seg { x: number; xEnd: number; text: string }
interface Line { y: number; size: number; segs: Seg[]; page: number; pageHeight: number }

export async function parsePdf(buf: Buffer, maxPages: number): Promise<ParsedDocument> {
  const task = getDocument({
    data: new Uint8Array(buf),
    disableFontFace: true,
    useSystemFonts: false,
    verbosity: 0,
    stopAtErrors: false,
  });
  let pdf;
  try {
    pdf = await task.promise;
  } catch (err) {
    await task.destroy().catch(() => {});
    if ((err as { name?: string })?.name === 'PasswordException') {
      throw new UserFacingError('This PDF is password-protected. Remove the password and upload it again.');
    }
    throw new UserFacingError('This file could not be read as a PDF. It may be damaged.');
  }

  try {
    if (pdf.numPages > maxPages) {
      throw new UserFacingError(`This PDF has ${pdf.numPages} pages; the limit is ${maxPages}.`);
    }
    const pages: Line[][] = [];
    const emptyPages: number[] = [];
    for (let p = 1; p <= pdf.numPages; p++) {
      const page = await pdf.getPage(p);
      const viewport = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      const items: Item[] = [];
      for (const raw of content.items as Array<Record<string, unknown>>) {
        if (typeof raw.str !== 'string' || !raw.str.trim()) continue;
        const t = raw.transform as number[];
        const size = Math.abs(t[3]) || Math.hypot(t[2], t[3]) || Number(raw.height) || 10;
        const width = Number(raw.width) || raw.str.length * size * 0.5;
        items.push(...splitWideItem({ str: raw.str, x: t[4], xEnd: t[4] + width, y: t[5], size }));
      }
      const lines = groupIntoLines(items, p, viewport.height);
      const chars = lines.reduce((n, l) => n + l.segs.reduce((m, s) => m + s.text.length, 0), 0);
      if (chars < 10) emptyPages.push(p);
      pages.push(lines);
      page.cleanup();
    }

    const warnings: string[] = [];
    if (emptyPages.length === pdf.numPages) {
      throw new UserFacingError(
        'This PDF has no text layer (it looks like scanned images). OCR is not supported yet: export a text-based PDF and try again.',
      );
    }
    if (emptyPages.length) {
      warnings.push(
        `No text could be read on page${emptyPages.length > 1 ? 's' : ''} ${formatPages(emptyPages)} (probably scanned images). Questions about ${emptyPages.length > 1 ? 'those pages' : 'that page'} cannot be answered.`,
      );
    }

    removeRunningHeadersAndFooters(pages);
    const allLines = pages.flat();
    const bodySize = medianWeighted(allLines.map((l) => [l.size, lineText(l).length]));
    const blocks = mergeTablesAcrossPages(linesToBlocks(allLines, bodySize));
    return { blocks, pageCount: pdf.numPages, warnings };
  } finally {
    await task.destroy();
  }
}

/** Some generators emit a whole table row as one string padded with spaces. */
function splitWideItem(item: Item): Item[] {
  if (!/\S\s{3,}\S/.test(item.str)) return [item];
  const perChar = (item.xEnd - item.x) / Math.max(item.str.length, 1);
  const out: Item[] = [];
  const re = /\S+(?:\s{1,2}\S+)*/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(item.str))) {
    const x = item.x + m.index * perChar;
    out.push({ str: m[0], x, xEnd: x + m[0].length * perChar, y: item.y, size: item.size });
  }
  return out;
}

function groupIntoLines(items: Item[], page: number, pageHeight: number): Line[] {
  const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x);
  const clusters: Item[][] = [];
  for (const it of sorted) {
    const cur = clusters[clusters.length - 1];
    if (cur && Math.abs(cur[0].y - it.y) <= Math.max(cur[0].size, it.size) * 0.45) cur.push(it);
    else clusters.push([it]);
  }
  return clusters.map((cluster) => {
    cluster.sort((a, b) => a.x - b.x);
    const size = Math.max(...cluster.map((c) => c.size));
    const segs: Seg[] = [];
    for (const it of cluster) {
      const prev = segs[segs.length - 1];
      const gap = prev ? it.x - prev.xEnd : Infinity;
      if (prev && gap < Math.max(size * 1.2, 4)) {
        const needsSpace = gap > size * 0.15 && !prev.text.endsWith(' ') && !it.str.startsWith(' ');
        prev.text += (needsSpace ? ' ' : '') + it.str;
        prev.xEnd = Math.max(prev.xEnd, it.xEnd);
      } else {
        segs.push({ x: it.x, xEnd: it.xEnd, text: it.str });
      }
    }
    for (const s of segs) s.text = s.text.replace(/\s+/g, ' ').trim();
    return { y: cluster[0].y, size, segs: segs.filter((s) => s.text), page, pageHeight };
  }).filter((l) => l.segs.length);
}

const lineText = (l: Line) => l.segs.map((s) => s.text).join(' ');

function removeRunningHeadersAndFooters(pages: Line[][]) {
  const isMargin = (l: Line) => l.y > l.pageHeight * 0.9 || l.y < l.pageHeight * 0.1;
  const key = (l: Line) => lineText(l).replace(/\d+/g, '#').toLowerCase().trim();
  const counts = new Map<string, number>();
  for (const lines of pages) {
    const seen = new Set<string>();
    for (const l of lines) if (isMargin(l)) seen.add(key(l));
    for (const k of seen) counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  // Repeated on most pages (all of them, for 2-page files) and sitting in the top/bottom margin.
  const threshold = pages.length <= 2 ? pages.length : Math.max(3, Math.ceil(pages.length * 0.5));
  const pageNumber = /^(page\s*)?#+(\s*(of|\/)\s*#+)?$|^-\s*#+\s*-$/i;
  for (let i = 0; i < pages.length; i++) {
    pages[i] = pages[i].filter((l) => {
      if (!isMargin(l)) return true;
      const k = key(l);
      return !(pageNumber.test(k) || (pages.length >= 2 && (counts.get(k) ?? 0) >= threshold));
    });
  }
}

function medianWeighted(pairs: Array<[number, number]>): number {
  const sorted = pairs.filter(([, w]) => w > 0).sort((a, b) => a[0] - b[0]);
  const total = sorted.reduce((n, [, w]) => n + w, 0);
  let acc = 0;
  for (const [v, w] of sorted) {
    acc += w;
    if (acc >= total / 2) return v;
  }
  return 10;
}

function linesToBlocks(lines: Line[], bodySize: number): Block[] {
  const blocks: Block[] = [];
  const headingSizes = [...new Set(lines.filter((l) => isHeading(l, bodySize)).map((l) => Math.round(l.size)))].sort(
    (a, b) => b - a,
  );
  let para: { text: string; page: number; last: Line } | null = null;
  const flush = () => {
    if (para?.text.trim()) blocks.push({ kind: 'text', text: para.text.trim(), page: para.page });
    para = null;
  };

  let i = 0;
  while (i < lines.length) {
    // Try to read a table starting here.
    const run = collectTableRun(lines, i);
    if (run) {
      flush();
      const table = buildTable(run);
      if (table === 'two-column') {
        // A two-column page layout, not a table: read the left column, then the right.
        for (const side of [0, 1]) {
          const text = run.map((l) => l.segs[side]?.text ?? '').filter(Boolean).join(' ');
          if (text) blocks.push({ kind: 'text', text: dehyphenate(text), page: run[0].page });
        }
      } else {
        const prev = blocks[blocks.length - 1];
        const isCaption = prev?.kind === 'text' && prev.text.length <= 140 && prev.page === run[0].page;
        const caption = isCaption ? prev.text : undefined;
        if (isCaption) blocks.pop(); // the caption travels with its table instead of being a tiny chunk
        blocks.push({ kind: 'table', rows: table, caption, page: run[0].page, pageEnd: run[run.length - 1].page });
      }
      i += run.length;
      continue;
    }

    const line = lines[i];
    const text = lineText(line);
    if (isHeading(line, bodySize)) {
      flush();
      const level = Math.min(headingSizes.indexOf(Math.round(line.size)) + 1 || 3, 3);
      const prev = blocks[blocks.length - 1];
      // Merge a heading that wraps onto two lines.
      if (prev?.kind === 'heading' && prev.page === line.page && prev.level === level && lines[i - 1] && Math.abs(lines[i - 1].y - line.y) < line.size * 1.3) {
        prev.text += ' ' + text;
      } else {
        blocks.push({ kind: 'heading', text, level, page: line.page });
      }
    } else {
      const p = para as { text: string; page: number; last: Line } | null;
      const gap = p ? p.last.y - line.y : 0;
      const startsNewItem = /^([•▪◦\-–*]|\(?\d{1,3}[.)]|\(?[a-z][.)])\s/i.test(text);
      const newPara =
        !p ||
        p.page !== line.page ||
        gap > p.last.size * 1.75 ||
        gap < 0 ||
        Math.abs(p.last.size - line.size) > bodySize * 0.12 ||
        startsNewItem;
      if (newPara) {
        flush();
        para = { text, page: line.page, last: line };
      } else if (p) {
        p.text = joinLines(p.text, text);
        p.last = line;
      }
    }
    i++;
  }
  flush();
  return blocks;
}

function isHeading(l: Line, bodySize: number) {
  const t = lineText(l);
  return l.segs.length === 1 && l.size >= bodySize * 1.15 && t.length <= 150 && /[a-z]/i.test(t);
}

function joinLines(a: string, b: string) {
  if (/[a-z]-$/i.test(a) && /^[a-z]/.test(b)) return a.slice(0, -1) + b;
  return a + ' ' + b;
}
const dehyphenate = (s: string) => s.replace(/([a-z])- ([a-z])/g, '$1$2');

/** Consecutive lines with 2+ segments (plus wrapped continuation lines) form a table candidate. */
function collectTableRun(lines: Line[], start: number): Line[] | null {
  const first = lines[start];
  if (first.segs.length < 2) return null;
  const run: Line[] = [first];
  let multi = 1;
  for (let j = start + 1; j < lines.length; j++) {
    const prev = run[run.length - 1];
    const l = lines[j];
    if (l.page !== prev.page) break;
    const gap = prev.y - l.y;
    if (gap < 0 || gap > prev.size * 3) break;
    if (l.segs.length >= 2) {
      run.push(l);
      multi++;
    } else {
      // A single-segment line inside a table is a wrapped cell, but only if the
      // table continues right after it and it is not obviously a paragraph.
      const next = lines[j + 1];
      if (next && next.page === l.page && next.segs.length >= 2 && gap <= prev.size * 1.6 && lineText(l).length < 80) {
        run.push(l);
      } else break;
    }
  }
  while (run.length && run[run.length - 1].segs.length < 2) run.pop();
  return multi >= 2 ? run : null;
}

function buildTable(run: Line[]): string[][] | 'two-column' {
  const intervals = run
    .filter((l) => l.segs.length >= 2)
    .flatMap((l) => l.segs.map((s) => [s.x, s.xEnd] as [number, number]))
    .sort((a, b) => a[0] - b[0]);
  const bands: Array<[number, number]> = [];
  for (const [x, xe] of intervals) {
    const last = bands[bands.length - 1];
    if (last && x <= last[1] + 2) last[1] = Math.max(last[1], xe);
    else bands.push([x, xe]);
  }
  const rows: string[][] = [];
  let prevLine: Line | null = null;
  for (const l of run) {
    const cells = new Array(bands.length).fill('');
    for (const s of l.segs) {
      let best = 0;
      let bestOverlap = -Infinity;
      bands.forEach(([bx, bxe], idx) => {
        const overlap = Math.min(bxe, s.xEnd) - Math.max(bx, s.x);
        if (overlap > bestOverlap) {
          bestOverlap = overlap;
          best = idx;
        }
      });
      cells[best] = cells[best] ? `${cells[best]} ${s.text}` : s.text;
    }
    const prevRow = rows[rows.length - 1];
    const filled = cells.filter(Boolean).length;
    const isContinuation =
      prevRow && prevLine && !cells[0] && filled < prevRow.filter(Boolean).length && prevLine.y - l.y <= l.size * 1.6;
    if (isContinuation) {
      cells.forEach((c, idx) => {
        if (c) prevRow[idx] = prevRow[idx] ? `${prevRow[idx]} ${c}` : c;
      });
    } else rows.push(cells);
    prevLine = l;
  }
  const cellsAll = rows.flat().filter(Boolean);
  const avgLen = cellsAll.reduce((n, c) => n + c.length, 0) / Math.max(cellsAll.length, 1);
  if (bands.length === 2 && rows.length >= 6 && avgLen > 35) return 'two-column';
  return rows;
}

/** A table that continues on the next page (same column count) becomes one table. */
function mergeTablesAcrossPages(blocks: Block[]): Block[] {
  const out: Block[] = [];
  for (const b of blocks) {
    const prev = out[out.length - 1];
    if (
      b.kind === 'table' &&
      prev?.kind === 'table' &&
      prev.rows[0]?.length === b.rows[0]?.length &&
      b.page !== null &&
      (prev.pageEnd ?? prev.page) === b.page - 1
    ) {
      const repeatsHeader = b.rows[0].join('|') === prev.rows[0].join('|');
      prev.rows.push(...(repeatsHeader ? b.rows.slice(1) : b.rows));
      prev.pageEnd = b.pageEnd ?? b.page;
      continue;
    }
    out.push(b);
  }
  return out;
}

export function formatPages(pages: number[]): string {
  const parts: string[] = [];
  let start = pages[0];
  let prev = pages[0];
  for (const p of [...pages.slice(1), Infinity]) {
    if (p === prev + 1) {
      prev = p;
      continue;
    }
    parts.push(start === prev ? `${start}` : `${start}–${prev}`);
    start = prev = p;
  }
  return parts.join(', ');
}
