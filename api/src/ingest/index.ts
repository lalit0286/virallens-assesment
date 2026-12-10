import { config } from '../config.js';
import { UserFacingError } from '../errors.js';
import { parseDocx, parseText } from './parseOther.js';
import { parsePdf } from './parsePdf.js';
import type { ParsedDocument } from './types.js';

export type FileKind = 'pdf' | 'docx' | 'text';

export const MIME: Record<FileKind, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  text: 'text/plain; charset=utf-8',
};

/** Decide the type from the bytes, not from what the browser claims. */
export function detectKind(buf: Buffer, filename: string): FileKind | null {
  const ext = filename.toLowerCase().split('.').pop() ?? '';
  if (buf.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf';
  if (buf[0] === 0x50 && buf[1] === 0x4b && ext === 'docx') return 'docx';
  if (['txt', 'md', 'markdown'].includes(ext)) {
    const sample = buf.subarray(0, 4096);
    if (!sample.includes(0)) return 'text';
  }
  return null;
}

export async function parseFile(buf: Buffer, kind: FileKind): Promise<ParsedDocument> {
  const parsed =
    kind === 'pdf' ? await parsePdf(buf, config.MAX_PDF_PAGES) : kind === 'docx' ? await parseDocx(buf) : parseText(buf);
  if (!parsed.blocks.some((b) => b.kind !== 'heading')) {
    throw new UserFacingError('No readable text was found in this file.');
  }
  return parsed;
}
