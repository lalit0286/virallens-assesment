"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { api, ApiError } from "@/lib/api";
import type { Citation, Conversation, Doc, DocVersion, Message } from "@/lib/types";
import { ChatPanel } from "./ChatPanel";
import { DocumentList } from "./DocumentList";
import { SourcePanel } from "./SourcePanel";
import { btn, Modal, Spinner } from "./ui";

type Dialog =
  | { kind: "duplicate"; file: File; documentId: string; title: string }
  | { kind: "delete"; doc: Doc }
  | { kind: "deleteAccount" };

export function Workspace() {
  const router = useRouter();
  const [user, setUser] = useState<{ id: string; email: string } | null>(null);
  const [docs, setDocs] = useState<Doc[]>([]);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [citation, setCitation] = useState<Citation | null>(null);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<{ text: string; tone: "ok" | "error" } | null>(null);
  const [dialogs, setDialogs] = useState<Dialog[]>([]);
  const [password, setPassword] = useState("");
  const dialog = dialogs[0] ?? null;
  const closeDialog = useCallback(() => setDialogs((d) => d.slice(1)), []);

  const notify = useCallback((text: string, tone: "ok" | "error" = "ok") => {
    setToast({ text, tone });
    window.setTimeout(() => setToast((t) => (t?.text === text ? null : t)), 4000);
  }, []);

  const handleError = useCallback(
    (e: unknown) => {
      if (e instanceof ApiError && e.status === 401) {
        router.replace("/login");
        return;
      }
      notify(e instanceof Error ? e.message : "Something went wrong.", "error");
    },
    [notify, router],
  );

  const loadDocs = useCallback(async () => {
    const r = await api<{ documents: Doc[] }>("/documents");
    setDocs(r.documents);
    // Drop selections of documents that are gone or no longer searchable.
    setSelected((s) => new Set([...s].filter((id) => r.documents.some((d) => d.id === id && d.searchable))));
  }, []);

  const loadConversations = useCallback(async () => {
    const r = await api<{ conversations: Conversation[] }>("/conversations");
    setConversations(r.conversations);
  }, []);

  useEffect(() => {
    api<{ user: { id: string; email: string } }>("/auth/me")
      .then((r) => {
        setUser(r.user);
        return Promise.all([loadDocs(), loadConversations()]);
      })
      .catch(handleError);
  }, [loadDocs, loadConversations, handleError]);

  // Poll while anything is processing, so status changes appear without a reload.
  const processing = docs.some((d) => d.pendingVersion && ["queued", "processing"].includes(d.pendingVersion.status));
  useEffect(() => {
    if (!processing) return;
    const t = window.setInterval(() => loadDocs().catch(() => {}), 2000);
    return () => window.clearInterval(t);
  }, [processing, loadDocs]);

  const openConversation = useCallback(
    async (id: string) => {
      setActiveId(id);
      setCitation(null);
      try {
        const r = await api<{ messages: Message[] }>(`/conversations/${id}`);
        setMessages(r.messages);
      } catch (e) {
        handleError(e);
      }
    },
    [handleError],
  );

  // ---- uploads -------------------------------------------------------------
  const sendFile = useCallback(
    async (file: File, opts: { documentId?: string; mode?: "new" } = {}) => {
      const fd = new FormData();
      fd.append("file", file);
      if (opts.documentId) fd.append("documentId", opts.documentId);
      if (opts.mode) fd.append("mode", opts.mode);
      try {
        await api("/documents", { method: "POST", body: fd });
        notify(opts.documentId ? `New version of “${file.name}” uploaded. Reading it now…` : `“${file.name}” uploaded. Reading it now…`);
      } catch (e) {
        if (e instanceof ApiError && e.body.code === "DUPLICATE_TITLE") {
          setDialogs((d) => [
            ...d,
            { kind: "duplicate", file, documentId: String(e.body.documentId), title: file.name.replace(/\.[^.]+$/, "") },
          ]);
        } else handleError(e);
      }
      await loadDocs().catch(() => {});
    },
    [handleError, loadDocs, notify],
  );

  const uploadMany = async (files: File[]) => {
    for (const f of files) await sendFile(f);
  };

  const discard = async (doc: Doc, v: DocVersion) => {
    try {
      await api(`/documents/${doc.id}/versions/${v.id}`, { method: "DELETE" });
      await loadDocs();
    } catch (e) {
      handleError(e);
    }
  };
  const retry = async (doc: Doc, v: DocVersion) => {
    try {
      await api(`/documents/${doc.id}/versions/${v.id}/retry`, { method: "POST" });
      await loadDocs();
    } catch (e) {
      handleError(e);
    }
  };

  const deleteDoc = async (doc: Doc) => {
    closeDialog();
    try {
      await api(`/documents/${doc.id}`, { method: "DELETE" });
      notify(`“${doc.title}” was deleted.`);
      if (citation?.documentId === doc.id) setCitation(null);
      await loadDocs();
      if (activeId) await openConversation(activeId);
    } catch (e) {
      handleError(e);
    }
  };

  // ---- chat ----------------------------------------------------------------
  const send = async (text: string) => {
    setBusy(true);
    let convId = activeId;
    try {
      if (!convId) {
        const r = await api<{ conversation: Conversation }>("/conversations", { method: "POST", json: {} });
        convId = r.conversation.id;
        setActiveId(convId);
        setMessages([]);
      }
      const optimistic: Message = {
        id: `tmp-${Date.now()}`,
        role: "user",
        content: text,
        status: null,
        citations: [],
        notices: [],
        createdAt: new Date().toISOString(),
      };
      setMessages((m) => [...m, optimistic]);
      const r = await api<{ message: Message }>(`/conversations/${convId}/messages`, {
        method: "POST",
        json: { content: text, documentIds: selected.size ? [...selected] : null },
      });
      setMessages((m) => [...m, r.message]);
      await loadConversations();
    } catch (e) {
      setMessages((m) => m.filter((x) => !x.id.startsWith("tmp-") || x.content !== text));
      handleError(e);
    } finally {
      setBusy(false);
    }
  };

  const newChat = () => {
    setActiveId(null);
    setMessages([]);
    setCitation(null);
  };

  const deleteChat = async (id: string) => {
    try {
      await api(`/conversations/${id}`, { method: "DELETE" });
      if (id === activeId) newChat();
      await loadConversations();
    } catch (e) {
      handleError(e);
    }
  };

  const logout = async () => {
    await api("/auth/logout", { method: "POST" }).catch(() => {});
    router.replace("/login");
  };

  const deleteAccount = async () => {
    try {
      await api("/auth/account", { method: "DELETE", json: { password } });
      router.replace("/signup");
    } catch (e) {
      handleError(e);
    }
  };

  const searchable = docs.filter((d) => d.searchable);
  const currentVersions = useMemo(() => new Map(docs.map((d) => [d.id, d.currentVersion?.id ?? null])), [docs]);
  const scopeLabel = useMemo(() => {
    if (selected.size) return `${selected.size} selected document${selected.size > 1 ? "s" : ""}`;
    const notReady = docs.length - searchable.length;
    return `all documents (${searchable.length})${notReady ? `, ${notReady} not available yet` : ""}`;
  }, [selected, docs.length, searchable.length]);

  if (!user) {
    return (
      <div className="flex h-full items-center justify-center text-stone-500">
        <Spinner className="h-5 w-5" />
      </div>
    );
  }

  return (
    <div className="flex h-full">
      {/* Sidebar */}
      <aside className="flex w-80 shrink-0 flex-col border-r border-stone-200 bg-stone-50">
        <div className="flex items-center justify-between px-4 py-3">
          <div className="flex items-center gap-2">
            <div className="flex h-7 w-7 items-center justify-center rounded-md bg-teal-800 text-sm font-semibold text-white">D</div>
            <span className="font-semibold text-stone-900">DocLens</span>
          </div>
          <details className="relative">
            <summary className="cursor-pointer list-none rounded px-2 py-1 text-xs text-stone-600 hover:bg-stone-200">Account ▾</summary>
            <div className="absolute right-0 z-20 mt-1 w-56 rounded-lg border border-stone-200 bg-white p-1 text-sm shadow-lg">
              <div className="truncate px-3 py-2 text-xs text-stone-500">{user.email}</div>
              <button onClick={logout} className="w-full rounded px-3 py-1.5 text-left hover:bg-stone-100">
                Sign out
              </button>
              <button
                onClick={() => setDialogs((d) => [...d, { kind: "deleteAccount" }])}
                className="w-full rounded px-3 py-1.5 text-left text-red-700 hover:bg-red-50"
              >
                Delete account…
              </button>
            </div>
          </details>
        </div>

        <div className="px-4 pb-2 pt-1 text-[11px] font-semibold uppercase tracking-wide text-stone-500">Documents</div>
        <DocumentList
          docs={docs}
          selected={selected}
          onToggle={(id) =>
            setSelected((s) => {
              const n = new Set(s);
              if (n.has(id)) n.delete(id);
              else n.add(id);
              return n;
            })
          }
          onUpload={uploadMany}
          onNewVersion={(doc, file) => sendFile(file, { documentId: doc.id })}
          onDelete={(doc) => setDialogs((d) => [...d, { kind: "delete", doc }])}
          onDiscard={discard}
          onRetry={retry}
        />

        <div className="border-t border-stone-200">
          <div className="flex items-center justify-between px-4 pb-1 pt-3">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-stone-500">Chats</span>
            <button onClick={newChat} className="text-xs font-medium text-teal-800 hover:underline">
              + New chat
            </button>
          </div>
          <ul className="max-h-48 overflow-y-auto px-2 pb-3">
            {conversations.map((c) => (
              <li key={c.id} className="group flex items-center">
                <button
                  onClick={() => openConversation(c.id)}
                  className={`min-w-0 flex-1 truncate rounded px-2 py-1.5 text-left text-sm ${
                    c.id === activeId ? "bg-white font-medium text-stone-900 ring-1 ring-stone-200" : "text-stone-600 hover:bg-white"
                  }`}
                  title={c.title}
                >
                  {c.title}
                </button>
                <button
                  onClick={() => deleteChat(c.id)}
                  className="ml-1 hidden rounded px-1 text-xs text-stone-400 hover:text-red-700 group-hover:block"
                  aria-label={`Delete chat ${c.title}`}
                >
                  ✕
                </button>
              </li>
            ))}
          </ul>
        </div>
      </aside>

      {/* Chat */}
      <main className="flex min-w-0 flex-1 flex-col">
        <ChatPanel
          messages={messages}
          onSend={send}
          onCite={setCitation}
          activeCitation={citation}
          scopeLabel={scopeLabel}
          canAsk={searchable.length > 0}
          busy={busy}
          currentVersions={currentVersions}
        />
      </main>

      {citation && (
        <div className="fixed inset-0 z-30 lg:static lg:z-auto">
          <SourcePanel citation={citation} onClose={() => setCitation(null)} />
        </div>
      )}

      {toast && (
        <div
          role="status"
          className={`fixed top-4 left-1/2 z-50 -translate-x-1/2 rounded-lg px-4 py-2 text-sm shadow-lg ${
            toast.tone === "error" ? "bg-red-700 text-white" : "bg-stone-900 text-white"
          }`}
        >
          {toast.text}
        </div>
      )}

      {dialog?.kind === "duplicate" && (
        <Modal
          title={`You already have “${dialog.title}”`}
          onClose={closeDialog}
          actions={
            <>
              <button className={btn.ghost} onClick={closeDialog}>
                Cancel
              </button>
              <button
                className={btn.outline}
                onClick={() => {
                  closeDialog();
                  sendFile(dialog.file, { mode: "new" });
                }}
              >
                Keep both
              </button>
              <button
                className={btn.primary}
                onClick={() => {
                  closeDialog();
                  sendFile(dialog.file, { documentId: dialog.documentId });
                }}
              >
                Replace with this version
              </button>
            </>
          }
        >
          Is this a newer version of the same document? If you replace it, answers will only come from the new file once it
          has been processed, and the old file is deleted.
        </Modal>
      )}

      {dialog?.kind === "delete" && (
        <Modal
          title={`Delete “${dialog.doc.title}”?`}
          onClose={closeDialog}
          actions={
            <>
              <button className={btn.ghost} onClick={closeDialog}>
                Cancel
              </button>
              <button className={btn.danger} onClick={() => deleteDoc(dialog.doc)}>
                Delete permanently
              </button>
            </>
          }
        >
          This permanently deletes the file, all its versions, everything extracted from it, and the text of any chat answers
          that used it. It can’t be undone.
        </Modal>
      )}

      {dialog?.kind === "deleteAccount" && (
        <Modal
          title="Delete your account?"
          onClose={() => {
            setPassword("");
            closeDialog();
          }}
          actions={
            <>
              <button className={btn.ghost} onClick={closeDialog}>
                Cancel
              </button>
              <button className={btn.danger} disabled={!password} onClick={deleteAccount}>
                Delete everything
              </button>
            </>
          }
        >
          <p>All your documents, everything extracted from them, and all chats will be permanently deleted.</p>
          <input
            type="password"
            placeholder="Confirm with your password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="mt-3 w-full rounded-md border border-stone-300 px-3 py-2 text-sm"
            autoFocus
          />
        </Modal>
      )}
    </div>
  );
}
