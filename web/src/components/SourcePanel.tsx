"use client";

import { useEffect, useState } from "react";
import { api, ApiError } from "@/lib/api";
import { pageLabel, type ChunkDetail, type Citation } from "@/lib/types";
import { RichText } from "./RichText";
import { Spinner } from "./ui";

/** Shows the exact passage an answer cited, with a link to the original page. */
export function SourcePanel({ citation, onClose }: { citation: Citation; onClose: () => void }) {
  const [chunk, setChunk] = useState<ChunkDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setChunk(null);
    setError(null);
    api<{ chunk: ChunkDetail }>(`/chunks/${citation.chunkId}`)
      .then((r) => !cancelled && setChunk(r.chunk))
      .catch((e) => !cancelled && setError(e instanceof ApiError ? e.message : "Could not load this source."));
    return () => {
      cancelled = true;
    };
  }, [citation.chunkId]);

  const pages = pageLabel(citation.pageStart, citation.pageEnd);
  const isPdf = chunk?.mimeType === "application/pdf";

  return (
    <aside className="flex h-full w-full flex-col border-l border-stone-200 bg-white lg:w-[28rem]">
      <div className="flex items-start justify-between gap-3 border-b border-stone-200 px-4 py-3">
        <div className="min-w-0">
          <div className="text-[11px] font-medium uppercase tracking-wide text-stone-500">Source {citation.n}</div>
          <div className="truncate text-sm font-semibold text-stone-900">{citation.documentTitle}</div>
          <div className="mt-0.5 text-xs text-stone-500">
            v{citation.versionNumber}
            {pages && ` · ${pages}`}
            {citation.heading && ` · ${citation.heading}`}
          </div>
        </div>
        <button onClick={onClose} className="rounded p-1 text-stone-500 hover:bg-stone-100" aria-label="Close source">
          ✕
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 text-sm text-stone-800">
        {citation.outdated && (
          <p className="mb-3 rounded-md bg-amber-50 p-2 text-xs text-amber-900">
            This answer came from an older version of the document. A newer version has been uploaded since.
          </p>
        )}
        {error && <p className="rounded-md bg-stone-100 p-3 text-sm text-stone-600">{error}</p>}
        {!chunk && !error && (
          <div className="flex items-center gap-2 text-stone-500">
            <Spinner /> Loading passage…
          </div>
        )}
        {chunk && (
          <>
            {chunk.flagged && (
              <p className="mb-3 rounded-md bg-amber-50 p-2 text-xs text-amber-900">
                This passage contains text that looks like instructions aimed at an AI. It was treated as plain document
                content.
              </p>
            )}
            <div className="rounded-lg border border-stone-200 bg-stone-50 p-3">
              <RichText text={chunk.content} />
            </div>
            {isPdf && chunk.hasFile && (
              <a
                href={`/api/documents/${chunk.documentId}/versions/${chunk.versionId}/file${chunk.pageStart ? `#page=${chunk.pageStart}` : ""}`}
                target="_blank"
                rel="noreferrer"
                className="mt-3 inline-block text-sm font-medium text-teal-800 hover:underline"
              >
                Open the original PDF{chunk.pageStart ? ` at page ${chunk.pageStart}` : ""} ↗
              </a>
            )}
          </>
        )}
      </div>
    </aside>
  );
}
