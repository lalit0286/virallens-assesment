export type VersionStatus = "queued" | "processing" | "ready" | "failed" | "superseded";

export interface DocVersion {
  id: string;
  versionNumber: number;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  status: VersionStatus;
  error: string | null;
  pageCount: number | null;
  chunkCount: number | null;
  summary: string | null;
  warnings: string[];
  createdAt: string;
  processedAt: string | null;
  hasFile: boolean;
}

export interface Doc {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  currentVersion: DocVersion | null;
  pendingVersion: DocVersion | null;
  searchable: boolean;
  versions: DocVersion[];
}

export interface Citation {
  n: number;
  chunkId: string;
  documentId: string;
  documentTitle: string;
  versionId: string;
  versionNumber: number;
  heading: string | null;
  pageStart: number | null;
  pageEnd: number | null;
  kind: "text" | "table";
  snippet: string;
  flagged: boolean;
  outdated: boolean;
}

export type AnswerStatus = "answered" | "not_found" | "unverified" | "redacted";

export interface Message {
  id: string;
  role: "user" | "assistant";
  content: string;
  status: AnswerStatus | null;
  citations: Citation[];
  notices: string[];
  createdAt: string;
  pending?: boolean;
}

export interface Conversation {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
}

export interface ChunkDetail {
  id: string;
  documentId: string;
  documentTitle: string;
  versionId: string;
  versionNumber: number;
  mimeType: string;
  hasFile: boolean;
  kind: "text" | "table";
  heading: string | null;
  pageStart: number | null;
  pageEnd: number | null;
  content: string;
  flagged: boolean;
}

export const pageLabel = (start: number | null, end: number | null) =>
  start == null ? null : start === end || end == null ? `p. ${start}` : `pp. ${start}–${end}`;
