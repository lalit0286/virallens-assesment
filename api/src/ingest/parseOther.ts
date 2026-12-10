import mammoth from 'mammoth';
import { parse, type HTMLElement } from 'node-html-parser';
import { UserFacingError } from '../errors.js';
import type { Block, ParsedDocument } from './types.js';

/** DOCX -> HTML (mammoth keeps headings, lists and tables) -> blocks. No page numbers exist in DOCX. */
export async function parseDocx(buf: Buffer): Promise<ParsedDocument> {
  let html: string;
  try {
    html = (await mammoth.convertToHtml({ buffer: buf })).value;
  } catch {
    throw new UserFacingError('This file could not be read as a Word document. It may be damaged.');
  }
  const root = parse(html);
  const blocks: Block[] = [];
  const text = (el: HTMLElement) => el.textContent.replace(/\s+/g, ' ').trim();

  const walk = (el: HTMLElement) => {
    for (const child of el.childNodes as HTMLElement[]) {
      const tag = child.tagName?.toLowerCase();
      if (!tag) continue;
      if (/^h[1-6]$/.test(tag)) {
        const t = text(child);
        if (t) blocks.push({ kind: 'heading', text: t, level: Math.min(Number(tag[1]), 3), page: null });
      } else if (tag === 'p') {
        const t = text(child);
        if (t) blocks.push({ kind: 'text', text: t, page: null });
      } else if (tag === 'ul' || tag === 'ol') {
        const items = child.querySelectorAll('li').map((li, i) => `${tag === 'ol' ? `${i + 1}.` : '-'} ${text(li)}`);
        if (items.length) blocks.push({ kind: 'text', text: items.join('\n'), page: null });
      } else if (tag === 'table') {
        const rows = child
          .querySelectorAll('tr')
          .map((tr) => tr.querySelectorAll('td, th').map((c) => text(c)))
          .filter((r) => r.some(Boolean));
        if (rows.length) {
          const width = Math.max(...rows.map((r) => r.length));
          blocks.push({ kind: 'table', rows: rows.map((r) => [...r, ...new Array(width - r.length).fill('')]), page: null });
        }
      } else {
        walk(child);
      }
    }
  };
  walk(root);
  return { blocks, pageCount: null, warnings: [] };
}

/** Plain text and Markdown. Recognises '#' headings and pipe tables. */
export function parseText(buf: Buffer): ParsedDocument {
  const src = buf.toString('utf8').replace(/\r\n?/g, '\n');
  if (src.includes('\u0000')) throw new UserFacingError('This file does not look like text.');
  const blocks: Block[] = [];
  const paragraphs = src.split(/\n\s*\n/);
  for (const raw of paragraphs) {
    const lines = raw.split('\n').filter((l) => l.trim());
    if (!lines.length) continue;
    let buffer: string[] = [];
    let table: string[][] = [];
    const flushText = () => {
      if (buffer.length) blocks.push({ kind: 'text', text: buffer.join('\n').trim(), page: null });
      buffer = [];
    };
    const flushTable = () => {
      if (table.length) blocks.push({ kind: 'table', rows: table, page: null });
      table = [];
    };
    for (const line of lines) {
      const h = /^(#{1,6})\s+(.*)$/.exec(line);
      if (h) {
        flushText();
        flushTable();
        blocks.push({ kind: 'heading', text: h[2].trim(), level: Math.min(h[1].length, 3), page: null });
      } else if (/^\s*\|.*\|\s*$/.test(line)) {
        flushText();
        if (/^\s*\|[\s:|-]+\|\s*$/.test(line)) continue; // separator row
        table.push(line.trim().slice(1, -1).split('|').map((c) => c.trim()));
      } else {
        flushTable();
        buffer.push(line);
      }
    }
    flushText();
    flushTable();
  }
  return { blocks, pageCount: null, warnings: [] };
}
