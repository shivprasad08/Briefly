"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeft, FileText } from "lucide-react";
import { ThemeToggle } from "@/components/theme-toggle";
import { Button } from "@/components/ui/button";
import { EmptyDropzone } from "@/components/ui/empty-dropzone";
import { IconButton } from "@/components/ui/icon-button";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast";
import { Conversation, type ActiveCitation, type ChatItem } from "@/components/workspace/conversation";
import { DocumentSheet } from "@/components/workspace/document-sheet";
import { NotebookTitle } from "@/components/workspace/notebook-title";
import { PdfViewer, type CitationTarget } from "@/components/workspace/pdf-viewer";
import { ResizeHandle } from "@/components/workspace/resize-handle";
import { ShortcutsDialog } from "@/components/workspace/shortcuts-dialog";
import { ServerWakeNote } from "@/components/server-wake-note";
import { SourceRail, type UploadItem } from "@/components/workspace/source-rail";
import { SourcesSheet } from "@/components/workspace/sources-sheet";
import {
  ApiError,
  type Citation,
  type DocumentResponse,
  type SessionResponse,
  deleteDocument,
  errorMessage,
  getConversation,
  isBusyError,
  getSession,
  listDocuments,
  listSessionConversations,
  parseApiDate,
  renameSession,
  sendChat,
  uploadDocument,
} from "@/lib/api";
import { useRequireAuth } from "@/lib/auth";
import { isTypingTarget, useDelayedFlag, useMediaQuery, usePersistentState } from "@/lib/hooks";
import { isIndexing, waitForIndexing } from "@/lib/indexing";
import { forgetPdfDocument } from "@/lib/pdf";
import { takeUploads } from "@/lib/pending-uploads";

let keySeq = 0;
const nextKey = () => `local-${++keySeq}`;

const CHAT_MIN = 400;
const CHAT_MAX = 480;

export default function NotebookWorkspace({
  params,
  searchParams,
}: {
  params: { id: string };
  searchParams?: { rename?: string };
}) {
  const router = useRouter();
  const authReady = useRequireAuth();
  const sessionId = Number(params.id);
  // "New notebook" in the library opens here with the title ready to rename, once.
  const [autoRename] = useState(searchParams?.rename === "1");
  useEffect(() => {
    if (searchParams?.rename) window.history.replaceState(null, "", `/notebook/${params.id}`);
  }, [searchParams?.rename, params.id]);

  // ---------- layout ----------
  const isWide = useMediaQuery("(min-width: 1280px)", true);
  const isNarrow = useMediaQuery("(max-width: 767px)", false);
  // Rail: expanded by default at ≥1280, collapsed below; `[` toggles for this visit.
  const [railOverride, setRailOverride] = useState<boolean | null>(null);
  useEffect(() => setRailOverride(null), [isWide]);
  const railCollapsed = railOverride ?? !isWide;
  const [storedChatWidth, setChatWidth] = usePersistentState("briefly.chat-width", 440);
  const chatWidth = Math.min(CHAT_MAX, Math.max(CHAT_MIN, storedChatWidth));

  // ---------- data ----------
  const [session, setSession] = useState<SessionResponse | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [documents, setDocuments] = useState<DocumentResponse[]>([]);
  const [uploads, setUploads] = useState<UploadItem[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [messages, setMessages] = useState<ChatItem[]>([]);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  // ---------- citation → passage ----------
  const [target, setTarget] = useState<CitationTarget | null>(null);
  const [active, setActive] = useState<ActiveCitation | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [sourcesOpen, setSourcesOpen] = useState(false);
  useEffect(() => {
    if (!isNarrow) setSourcesOpen(false);
  }, [isNarrow]);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const nonce = useRef(0);
  const composerRef = useRef<HTMLTextAreaElement>(null);

  const selected = documents.find((d) => d.id === selectedId) ?? null;
  const indexing = uploads.some((u) => u.status === "indexing");
  const showLoading = useDelayedFlag(!session && !notFound && !loadError, 150);

  // Documents still indexing in the background (a long upload got 202) are shown
  // as uploads in progress, not as openable sources, until they are ready.
  const refreshSources = useCallback(async () => {
    const [nextSession, nextDocuments] = await Promise.all([getSession(sessionId), listDocuments(sessionId)]);
    const ready = nextDocuments.filter((d) => !isIndexing(d));
    setSession(nextSession);
    setDocuments(ready);
    return ready;
  }, [sessionId]);

  // Stop polling when the notebook closes.
  const pollAbort = useRef<AbortController | null>(null);
  useEffect(() => {
    pollAbort.current = new AbortController();
    return () => pollAbort.current?.abort();
  }, [sessionId]);

  /** Wait for a background-indexed document, then show it (or the failure). */
  const followIndexing = useCallback(
    async (key: string, documentId: number) => {
      try {
        await waitForIndexing(() => listDocuments(sessionId), documentId, { signal: pollAbort.current?.signal });
        setUploads((current) => current.filter((u) => u.key !== key));
        await refreshSources();
        setSelectedId((id) => id ?? documentId);
      } catch (err) {
        if ((err as Error)?.name === "AbortError") return;
        setUploads((current) => current.map((u) => (u.key === key ? { ...u, status: "failed", error: errorMessage(err) } : u)));
      }
    },
    [sessionId, refreshSources],
  );

  useEffect(() => {
    if (!authReady) return;
    if (!Number.isInteger(sessionId) || sessionId <= 0) {
      setNotFound(true);
      return;
    }
    let live = true;
    (async () => {
      try {
        const [nextSession, nextDocuments, conversations] = await Promise.all([
          getSession(sessionId),
          listDocuments(sessionId),
          listSessionConversations(sessionId),
        ]);
        if (!live) return;
        const ready = nextDocuments.filter((d) => !isIndexing(d));
        setSession(nextSession);
        setDocuments(ready);
        setSelectedId((id) => id ?? ready[ready.length - 1]?.id ?? null);
        // Uploads still indexing from before a reload: show them and wait for them.
        const inProgress = nextDocuments.filter(isIndexing);
        if (inProgress.length) {
          setUploads((current) => [
            ...current,
            ...inProgress.map((d) => ({ key: `document-${d.id}`, name: d.filename, status: "indexing" as const })),
          ]);
          inProgress.forEach((d) => void followIndexing(`document-${d.id}`, d.id));
        }
        const latest = conversations[0];
        if (latest) {
          const detail = await getConversation(latest.id);
          if (!live) return;
          setConversationId(detail.id);
          setMessages(
            detail.messages.map((m) => ({
              key: m.id,
              role: m.role,
              content: m.content,
              citations: m.citations ?? [],
              createdAt: parseApiDate(m.created_at),
            })),
          );
        }
      } catch (err) {
        if (!live) return;
        if (err instanceof ApiError && err.status === 404) setNotFound(true);
        else setLoadError(errorMessage(err));
      }
    })();
    return () => {
      live = false;
    };
  }, [authReady, sessionId, followIndexing]);

  // ---------- sources ----------
  const uploadFiles = useCallback(
    async (files: File[]) => {
      const items = files.map((file) => ({ file, key: nextKey() }));
      setUploads((current) => [...current, ...items.map(({ file, key }) => ({ key, name: file.name, status: "indexing" as const }))]);
      // One at a time: each upload embeds the PDF and updates the notebook overview.
      for (const { file, key } of items) {
        try {
          if (!file.name.toLowerCase().endsWith(".pdf")) throw new Error("Only PDF files can be added.");
          const result = await uploadDocument(sessionId, file);
          if (result.status === "indexing") {
            // Long PDF: the server keeps indexing in the background. Wait for it before
            // the next file, so a small server isn't indexing two at once.
            await followIndexing(key, result.document_id);
            continue;
          }
          setUploads((current) => current.filter((u) => u.key !== key));
          await refreshSources();
          setSelectedId((id) => id ?? result.document_id);
        } catch (err) {
          setUploads((current) => current.map((u) => (u.key === key ? { ...u, status: "failed", error: errorMessage(err) } : u)));
        }
      }
    },
    [sessionId, refreshSources, followIndexing],
  );

  // PDFs dropped on the library to create this notebook start uploading as soon as it opens.
  useEffect(() => {
    if (!authReady || !Number.isInteger(sessionId)) return;
    const files = takeUploads(sessionId);
    if (files.length) void uploadFiles(files);
  }, [authReady, sessionId, uploadFiles]);

  const removeDocument = useCallback(
    async (doc: DocumentResponse) => {
      try {
        await deleteDocument(sessionId, doc.id);
        forgetPdfDocument(sessionId, doc.id);
        const next = await refreshSources();
        setSelectedId((id) => (id === doc.id ? next[next.length - 1]?.id ?? null : id));
        setTarget((t) => (t?.citation.document_id === doc.id ? null : t));
        toast(`Deleted ${doc.filename}`);
      } catch (err) {
        toast.error("Couldn't delete the PDF", { description: errorMessage(err) });
        throw err;
      }
    },
    [sessionId, refreshSources],
  );

  const selectDocument = (id: number) => {
    setSelectedId(id);
    if (target && target.citation.document_id !== id) clearTarget();
    if (isNarrow) setSheetOpen(true);
  };

  // ---------- chat ----------
  // A pending summary is written on the server right after an answer; read it back then.
  const summaryPendingRef = useRef(false);
  summaryPendingRef.current = Boolean(session?.summary_pending);

  const ask = useCallback(
    async (query: string) => {
      setPending(true);
      try {
        const result = await sendChat(sessionId, query, conversationId);
        setConversationId(result.conversation_id);
        setMessages((current) => [
          ...current,
          { key: nextKey(), role: "assistant", content: result.response, citations: result.citations, createdAt: new Date() },
        ]);
        if (summaryPendingRef.current) {
          window.setTimeout(() => {
            getSession(sessionId).then(setSession).catch(() => undefined);
          }, 4000);
        }
      } catch (err) {
        const busy = isBusyError(err);
        setMessages((current) => [
          ...current,
          {
            key: nextKey(),
            role: "assistant",
            content: "",
            citations: [],
            createdAt: new Date(),
            error: busy ? errorMessage(err) : `Couldn't get an answer. ${errorMessage(err)}`,
            retryQuery: query,
            retryAt: busy ? Date.now() + err.retryAfter * 1000 : undefined,
          },
        ]);
      } finally {
        setPending(false);
      }
    },
    [sessionId, conversationId],
  );

  const send = (query: string) => {
    setMessages((current) => [...current, { key: nextKey(), role: "user", content: query, citations: [], createdAt: new Date() }]);
    void ask(query);
  };

  const retry = (item: ChatItem) => {
    if (!item.retryQuery) return;
    setMessages((current) => current.filter((m) => m.key !== item.key));
    void ask(item.retryQuery);
  };

  // ---------- citations ----------
  const clearTarget = useCallback(() => {
    setTarget(null);
    setActive(null);
  }, []);

  const openCitation = useCallback(
    (citation: Citation, messageKey: string) => {
      if (!documents.some((d) => d.id === citation.document_id)) {
        toast.error("That PDF is no longer in this notebook.");
        return;
      }
      setSelectedId(citation.document_id);
      nonce.current += 1;
      setTarget({ citation, nonce: nonce.current });
      setActive({ messageKey, n: citation.n });
      if (isNarrow) setSheetOpen(true);
    },
    [documents, isNarrow],
  );

  const latestAnswer = useMemo(
    () => [...messages].reverse().find((m) => m.role === "assistant" && !m.error && m.citations.length),
    [messages],
  );

  // ---------- keyboard ----------
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      // Alt+1…9: citation n of the latest answer (works while typing too).
      if (e.altKey && !e.ctrlKey && !e.metaKey && /^Digit[1-9]$/.test(e.code)) {
        const n = Number(e.code.slice(5));
        const citation = latestAnswer?.citations.find((c) => c.n === n);
        if (citation && latestAnswer) {
          e.preventDefault();
          openCitation(citation, latestAnswer.key);
        }
        return;
      }
      if (e.key === "Escape" && target && !isTypingTarget(e.target)) {
        clearTarget();
        return;
      }
      if (isTypingTarget(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === "/") {
        e.preventDefault();
        composerRef.current?.focus();
      } else if (e.key === "?") {
        e.preventDefault();
        setShortcutsOpen(true);
      } else if (e.key === "[") {
        e.preventDefault();
        setRailOverride(!railCollapsed);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [latestAnswer, openCitation, target, clearTarget, railCollapsed]);

  // ---------- states before the workspace ----------
  if (!authReady) return <div className="min-h-dvh bg-paper" />;

  if (notFound) {
    return (
      <div className="flex min-h-dvh flex-col items-start justify-center gap-3 bg-paper px-8 text-ink sm:px-16">
        <h1 className="font-serif text-xl font-medium">Notebook not found</h1>
        <p className="text-base text-ink-2">It may have been deleted, or it belongs to another account.</p>
        <Button onClick={() => router.push("/dashboard")}>Back to library</Button>
      </div>
    );
  }

  if (!session) {
    return (
      <div className="min-h-dvh bg-paper">
        {loadError ? (
          <div className="flex min-h-dvh flex-col items-start justify-center gap-3 px-8 sm:px-16">
            <p role="alert" className="text-base text-danger">
              {loadError}
            </p>
            <Button variant="secondary" onClick={() => window.location.reload()}>
              Reload
            </Button>
          </div>
        ) : showLoading ? (
          <div className="flex flex-col gap-2 p-6" aria-label="Loading notebook">
            <Skeleton className="h-5 w-48" />
            <Skeleton className="h-4 w-72" />
          </div>
        ) : null}
        {loadError ? null : <ServerWakeNote className="mx-6 max-w-md" />}
      </div>
    );
  }

  const viewerTarget = target && selected && target.citation.document_id === selected.id ? target : null;

  const centre = selected ? (
    <PdfViewer
      key={selected.id}
      sessionId={sessionId}
      document={selected}
      target={viewerTarget}
      onClearTarget={clearTarget}
      className="min-w-0 flex-1"
    />
  ) : (
    <div className="flex min-w-0 flex-1 items-center justify-center bg-paper p-8">
      {indexing ? (
        <div className="flex w-full max-w-md flex-col gap-2" role="status">
          <p className="text-base font-medium text-ink">Indexing your PDF</p>
          <p className="text-sm text-ink-2">It opens here as soon as it&apos;s ready.</p>
        </div>
      ) : (
        <EmptyDropzone onFiles={uploadFiles} className="w-full max-w-md" />
      )}
    </div>
  );

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-paper text-ink">
      <header className="flex h-12 shrink-0 items-center gap-1 border-b border-rule px-2">
        <IconButton label="Back to library" onClick={() => router.push("/dashboard")}>
          <ArrowLeft />
        </IconButton>
        <div className="min-w-0 flex-1">
          <NotebookTitle
            name={session.name}
            autoEdit={autoRename}
            onRename={async (name) => {
              try {
                setSession(await renameSession(sessionId, name));
              } catch (err) {
                toast.error("Couldn't rename the notebook", { description: errorMessage(err) });
                throw err;
              }
            }}
          />
        </div>
        {isNarrow ? (
          <Button
            variant="ghost"
            className="shrink-0 gap-1.5 px-2.5 font-mono tabular-nums"
            aria-label={`Sources, ${documents.length} ${documents.length === 1 ? "PDF" : "PDFs"}${indexing ? ", one indexing" : ""}`}
            aria-haspopup="dialog"
            onClick={() => setSourcesOpen(true)}
          >
            <FileText />
            {documents.length}
          </Button>
        ) : null}
        <ThemeToggle />
      </header>

      {/* A question after the host has idled wakes it: say so instead of looking stuck. */}
      <ServerWakeNote className="mx-3 mt-2 shrink-0 self-start" />
      <main className="flex min-h-0 flex-1">
        {isNarrow ? null : (
        <SourceRail
          documents={documents}
          uploads={uploads}
          selectedId={selectedId}
          collapsed={railCollapsed}
          onToggle={() => setRailOverride(!railCollapsed)}
          onSelect={selectDocument}
          onUpload={uploadFiles}
          onDelete={removeDocument}
          onDismissUpload={(key) => setUploads((current) => current.filter((u) => u.key !== key))}
        />
        )}

        {isNarrow ? (
          // Phones: the conversation is primary; the document opens in a sheet.
          <Conversation
            ref={composerRef}
            className="min-w-0 flex-1"
            messages={messages}
            pending={pending}
            summary={session.current_summary}
            summaryPending={session.summary_pending}
            hasDocuments={documents.length > 0}
            indexing={indexing}
            active={active}
            onSend={send}
            onRetry={retry}
            onCite={openCitation}
            onShowShortcuts={() => setShortcutsOpen(true)}
          />
        ) : (
          <>
            {centre}
            {isWide ? (
              <ResizeHandle value={chatWidth} min={CHAT_MIN} max={CHAT_MAX} onChange={setChatWidth} label="Resize conversation" />
            ) : (
              <span className="w-px shrink-0 bg-rule" aria-hidden="true" />
            )}
            <Conversation
              ref={composerRef}
              className={isWide ? "shrink-0" : "w-[clamp(320px,42vw,440px)] shrink-0"}
              messages={messages}
              pending={pending}
              summary={session.current_summary}
              summaryPending={session.summary_pending}
              hasDocuments={documents.length > 0}
              indexing={indexing}
              active={active}
              onSend={send}
              onRetry={retry}
              onCite={openCitation}
              onShowShortcuts={() => setShortcutsOpen(true)}
              width={isWide ? chatWidth : undefined}
            />
          </>
        )}
      </main>

      {isNarrow ? (
        <DocumentSheet
          open={sheetOpen}
          onOpenChange={(open) => {
            setSheetOpen(open);
            if (!open) clearTarget();
          }}
          sessionId={sessionId}
          document={selected}
          target={viewerTarget}
          onClearTarget={clearTarget}
        />
      ) : null}

      {isNarrow ? (
        <SourcesSheet
          open={sourcesOpen}
          onOpenChange={setSourcesOpen}
          documents={documents}
          uploads={uploads}
          selectedId={selectedId}
          onOpenDocument={(id) => {
            // Close the list, then open the file in the document sheet (never two sheets at once).
            setSourcesOpen(false);
            setSelectedId(id);
            if (target && target.citation.document_id !== id) clearTarget();
            requestAnimationFrame(() => setSheetOpen(true));
          }}
          onUpload={uploadFiles}
          onDelete={removeDocument}
          onDismissUpload={(key) => setUploads((current) => current.filter((u) => u.key !== key))}
        />
      ) : null}

      <ShortcutsDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen} />
    </div>
  );
}
