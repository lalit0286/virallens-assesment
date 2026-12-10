"use client";

import { useEffect, useRef, useState } from "react";
import { pageLabel, type Citation, type Message } from "@/lib/types";
import { RichText } from "./RichText";
import { Spinner } from "./ui";

const EXAMPLES = [
  "What are the payment terms?",
  "Summarise the termination clauses.",
  "Which table lists the allowances, and what are the values for Tier 1?",
];

export function ChatPanel({
  messages,
  onSend,
  onCite,
  activeCitation,
  scopeLabel,
  canAsk,
  busy,
  currentVersions,
}: {
  currentVersions: Map<string, string | null>;
  messages: Message[];
  onSend: (text: string) => void;
  onCite: (c: Citation) => void;
  activeCitation: Citation | null;
  scopeLabel: string;
  canAsk: boolean;
  busy: boolean;
}) {
  const [text, setText] = useState("");
  const bottom = useRef<HTMLDivElement>(null);

  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages.length, busy]);

  const submit = () => {
    const q = text.trim();
    if (!q || busy || !canAsk) return;
    onSend(q);
    setText("");
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl space-y-6 px-4 py-8">
          {!messages.length && (
            <div className="py-16 text-center">
              <h2 className="text-xl font-semibold text-stone-800">Ask about your documents</h2>
              <p className="mx-auto mt-2 max-w-md text-sm text-stone-500">
                Every answer links to the passages it came from. If your documents don’t say, you’ll be told so instead of
                getting a guess.
              </p>
              {canAsk && (
                <div className="mt-6 flex flex-wrap justify-center gap-2">
                  {EXAMPLES.map((e) => (
                    <button
                      key={e}
                      onClick={() => setText(e)}
                      className="rounded-full border border-stone-200 bg-white px-3 py-1.5 text-xs text-stone-600 hover:border-teal-700 hover:text-teal-800"
                    >
                      {e}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          {messages.map((m) =>
            m.role === "user" ? (
              <div key={m.id} className="flex justify-end">
                <div className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-sm bg-teal-800 px-4 py-2.5 text-sm text-white">
                  {m.content}
                </div>
              </div>
            ) : (
              <AssistantMessage
                key={m.id}
                m={{
                  ...m,
                  // A citation is outdated once its document has a different current version.
                  citations: m.citations.map((c) => ({
                    ...c,
                    outdated: c.outdated || (currentVersions.has(c.documentId) && currentVersions.get(c.documentId) !== c.versionId),
                  })),
                }}
                onCite={onCite}
                activeCitation={activeCitation}
              />
            ),
          )}
          {busy && (
            <div className="flex items-center gap-2 text-sm text-stone-500">
              <Spinner /> Searching your documents…
            </div>
          )}
          <div ref={bottom} />
        </div>
      </div>

      <div className="border-t border-stone-200 bg-white px-4 py-3">
        <div className="mx-auto max-w-3xl">
          <div className="mb-1.5 text-[11px] text-stone-500">Searching: {scopeLabel}</div>
          <div className="flex items-end gap-2">
            <textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  submit();
                }
              }}
              rows={1}
              maxLength={4000}
              disabled={!canAsk}
              placeholder={canAsk ? "Ask a question… (Enter to send, Shift+Enter for a new line)" : "Upload a document to start asking questions"}
              className="max-h-40 min-h-[2.75rem] flex-1 resize-y rounded-lg border border-stone-300 px-3 py-2.5 text-sm outline-none focus:border-teal-700 focus:ring-2 focus:ring-teal-700/20 disabled:bg-stone-50"
            />
            <button
              onClick={submit}
              disabled={!text.trim() || busy || !canAsk}
              className="h-[2.75rem] rounded-lg bg-teal-800 px-4 text-sm font-medium text-white hover:bg-teal-900 disabled:opacity-50"
            >
              Ask
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function AssistantMessage({
  m,
  onCite,
  activeCitation,
}: {
  m: Message;
  onCite: (c: Citation) => void;
  activeCitation: Citation | null;
}) {
  const byN = new Map(m.citations.map((c) => [c.n, c]));
  const anyOutdated = m.citations.some((c) => c.outdated);

  if (m.status === "redacted") {
    return <div className="rounded-lg border border-dashed border-stone-300 px-4 py-3 text-sm italic text-stone-500">{m.content}</div>;
  }

  return (
    <div className="space-y-2">
      {m.notices?.map((n, i) => (
        <div key={i} className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900">
          {n}
        </div>
      ))}
      {m.status === "not_found" ? (
        <div className="rounded-lg border border-stone-200 bg-stone-100/60 px-4 py-3 text-sm text-stone-700">
          <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-stone-500">Not found in your documents</div>
          {m.content}
        </div>
      ) : (
        <div
          className={`rounded-lg border bg-white px-4 py-3 text-sm text-stone-800 shadow-sm ${
            m.status === "unverified" ? "border-amber-300" : "border-stone-200"
          }`}
        >
          {m.status === "unverified" && (
            <div className="mb-2 rounded-md bg-amber-50 px-2 py-1.5 text-xs text-amber-900">
              This answer has no supporting source, so it may not come from your documents. Don’t rely on it without checking.
            </div>
          )}
          {anyOutdated && (
            <div className="mb-2 rounded-md bg-amber-50 px-2 py-1.5 text-xs text-amber-900">
              A document used here has since been replaced by a newer version. Ask again for an up-to-date answer.
            </div>
          )}
          <RichText text={m.content} validCitations={new Set(byN.keys())} onCite={(n) => byN.get(n) && onCite(byN.get(n)!)} />
          {m.citations.length > 0 && (
            <div className="mt-3 border-t border-stone-100 pt-2">
              <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-stone-500">Sources</div>
              <ul className="space-y-1">
                {m.citations.map((c) => {
                  const pages = pageLabel(c.pageStart, c.pageEnd);
                  const active = activeCitation?.chunkId === c.chunkId && activeCitation?.n === c.n;
                  return (
                    <li key={c.n}>
                      <button
                        onClick={() => onCite(c)}
                        className={`flex w-full items-start gap-2 rounded px-1.5 py-1 text-left text-xs hover:bg-stone-50 ${
                          active ? "bg-teal-50" : ""
                        }`}
                      >
                        <span className="mt-px inline-flex h-4 min-w-4 items-center justify-center rounded bg-teal-100 px-1 font-mono text-[10px] font-semibold text-teal-900">
                          {c.n}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="font-medium text-stone-800">{c.documentTitle}</span>
                          <span className="text-stone-500">
                            {" "}
                            · v{c.versionNumber}
                            {pages && ` · ${pages}`}
                            {c.heading && ` · ${c.heading}`}
                            {c.kind === "table" && " · table"}
                          </span>
                          {c.outdated && <span className="ml-1 text-amber-700">(older version)</span>}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
