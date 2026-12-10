export type Block =
  | { kind: 'heading'; text: string; level: number; page: number | null }
  | { kind: 'text'; text: string; page: number | null }
  | { kind: 'table'; rows: string[][]; caption?: string; page: number | null; pageEnd?: number | null };

export interface ParsedDocument {
  blocks: Block[];
  pageCount: number | null;
  /** Human-readable problems found while parsing, shown next to the document. */
  warnings: string[];
}
