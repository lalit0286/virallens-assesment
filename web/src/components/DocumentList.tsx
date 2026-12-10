"use client";

import { useRef, useState } from "react";
import type { Doc, DocVersion } from "@/lib/types";
import { Badge, Spinner } from "./ui";

const ACCEPT = ".pdf,.docx,.txt,.md,.markdown";

function formatSize(bytes: number) {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function StatusBadge({ doc }: { doc: Doc }) {
  const p = doc.pendingVersion;
  if (p && (p.status === "queued" || p.status === "processing")) {
    return (
      <Badge tone="blue">
        <Spinner className="h-2.5 w-2.5" /> {doc.currentVersion ? "Updating" : "Processing"}
      </Badge>
    );
  }
  if (p?.status === "failed") return <Badge tone="red">{doc.currentVersion ? "Update failed" : "Failed"}</Badge>;
  if (doc.currentVersion?.warnings?.length) return <Badge tone="amber">Ready · check</Badge>;
  return <Badge tone="green">Ready</Badge>;
}

export function DocumentList({
  docs,
  selected,
  onToggle,
  onUpload,
  onNewVersion,
  onDelete,
  onDiscard,
  onRetry,
}: {
  docs: Doc[];
  selected: Set<string>;
  onToggle: (id: string) => void;
  onUpload: (files: File[]) => void;
  onNewVersion: (doc: Doc, file: File) => void;
  onDelete: (doc: Doc) => void;
  onDiscard: (doc: Doc, v: DocVersion) => void;
  onRetry: (doc: Doc, v: DocVersion) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [open, setOpen] = useState<string | null>(null);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          if (e.dataTransfer.files.length) onUpload([...e.dataTransfer.files]);
        }}
        className={`mx-3 mb-3 rounded-lg border-2 border-dashed px-3 py-3 text-center text-xs transition ${
          dragging ? "border-teal-600 bg-teal-50" : "border-stone-300 bg-white"
        }`}
      >
        <button type="button" onClick={() => input.current?.click()} className="font-medium text-teal-800 hover:underline">
          Upload documents
        </button>
        <span className="text-stone-500"> or drop them here</span>
        <div className="mt-0.5 text-[11px] text-stone-400">PDF, Word (.docx), text or Markdown</div>
        <input
          ref={input}
          type="file"
          multiple
          accept={ACCEPT}
          className="hidden"
          onChange={(e) => {
            if (e.target.files?.length) onUpload([...e.target.files]);
            e.target.value = "";
          }}
        />
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2">
        {!docs.length && (
          <p className="px-2 py-6 text-center text-xs text-stone-500">No documents yet. Upload one to start asking questions.</p>
        )}
        <ul className="space-y-1">
          {docs.map((doc) => {
            const isOpen = open === doc.id;
            const v = doc.currentVersion;
            const p = doc.pendingVersion;
            return (
              <li key={doc.id} className={`rounded-lg ${isOpen ? "bg-white ring-1 ring-stone-200" : "hover:bg-white"}`}>
                <div className="flex items-start gap-2 px-2 py-2">
                  <input
                    type="checkbox"
                    className="mt-1 accent-teal-800"
                    checked={selected.has(doc.id)}
                    disabled={!doc.searchable}
                    onChange={() => onToggle(doc.id)}
                    title="Limit questions to the checked documents"
                    aria-label={`Search only selected documents: ${doc.title}`}
                  />
                  <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setOpen(isOpen ? null : doc.id)}>
                    <div className="truncate text-sm font-medium text-stone-800" title={doc.title}>
                      {doc.title}
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-stone-500">
                      <StatusBadge doc={doc} />
                      {v && <span>v{v.versionNumber}</span>}
                      {v?.pageCount != null && <span>· {v.pageCount} {v.pageCount === 1 ? "page" : "pages"}</span>}
                    </div>
                  </button>
                </div>

                {isOpen && (
                  <div className="space-y-3 border-t border-stone-100 px-3 pb-3 pt-2 text-xs text-stone-600">
                    {p?.status === "failed" && (
                      <div className="rounded-md bg-red-50 p-2 text-red-800">
                        <div className="font-medium">Upload of v{p.versionNumber} failed</div>
                        <div className="mt-0.5">{p.error}</div>
                        {v && (
                          <div className="mt-1">
                            Until you retry or discard it, this document is left out of answers so you never get answers
                            from an outdated version by accident.
                          </div>
                        )}
                        <div className="mt-2 flex gap-3">
                          {p.hasFile && (
                            <button className="font-medium underline" onClick={() => onRetry(doc, p)}>
                              Retry
                            </button>
                          )}
                          <button className="font-medium underline" onClick={() => onDiscard(doc, p)}>
                            {v ? `Discard and keep using v${v.versionNumber}` : "Discard"}
                          </button>
                        </div>
                      </div>
                    )}
                    {p && (p.status === "queued" || p.status === "processing") && (
                      <div className="rounded-md bg-sky-50 p-2 text-sky-900">
                        Reading v{p.versionNumber} ({p.filename}).{" "}
                        {v ? "The old version is excluded from answers until this finishes." : "This can take a minute for long files."}
                      </div>
                    )}
                    {v?.warnings?.map((w, i) => (
                      <div key={i} className="rounded-md bg-amber-50 p-2 text-amber-900">
                        {w}
                      </div>
                    ))}
                    {v?.summary && (
                      <div>
                        <div className="mb-0.5 font-medium text-stone-700">What’s in it</div>
                        <p className="whitespace-pre-line leading-relaxed">{v.summary}</p>
                        <p className="mt-1 text-[10px] text-stone-400">AI-generated overview. Check the document for anything important.</p>
                      </div>
                    )}
                    <div>
                      <div className="mb-0.5 font-medium text-stone-700">Versions</div>
                      <ul className="space-y-0.5">
                        {doc.versions.map((ver) => (
                          <li key={ver.id} className="flex items-center justify-between gap-2">
                            <span className="truncate">
                              v{ver.versionNumber} · {ver.filename} · {formatSize(ver.sizeBytes)}
                            </span>
                            <span className="shrink-0 text-stone-400">
                              {ver.id === v?.id ? "current" : ver.status === "superseded" ? "replaced" : ver.status}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                    <div className="flex flex-wrap gap-3 pt-1">
                      <label className="cursor-pointer font-medium text-teal-800 hover:underline">
                        Upload new version
                        <input
                          type="file"
                          accept={ACCEPT}
                          className="hidden"
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (f) onNewVersion(doc, f);
                            e.target.value = "";
                          }}
                        />
                      </label>
                      {v?.hasFile && (
                        <a
                          className="font-medium text-teal-800 hover:underline"
                          href={`/api/documents/${doc.id}/versions/${v.id}/file`}
                          target="_blank"
                          rel="noreferrer"
                        >
                          Open original
                        </a>
                      )}
                      <button className="font-medium text-red-700 hover:underline" onClick={() => onDelete(doc)}>
                        Delete
                      </button>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
