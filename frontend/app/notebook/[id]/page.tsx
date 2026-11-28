"use client";

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { MarkdownContent } from '@/components/MarkdownContent';
import { ArrowLeft, ArrowUp, FileText, Plus, Trash2, X } from 'lucide-react';
import { ThemeToggle } from '@/components/theme-toggle';
import { Button } from '@/components/ui/button';
import { EmptyDropzone } from '@/components/ui/empty-dropzone';
import { IconButton } from '@/components/ui/icon-button';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import {
  ApiError,
  Citation,
  DocumentResponse,
  SessionResponse,
  deleteDocument,
  errorMessage,
  getConversation,
  getSession,
  listDocuments,
  listSessionConversations,
  parseApiDate,
  sendChat,
  uploadDocument,
} from '@/lib/api';
import { useRequireAuth } from '@/lib/auth';

interface ChatItem {
  key: string;
  role: 'user' | 'assistant';
  content: string;
  citations: Citation[];
  createdAt: Date;
  /** Assistant bubble showing a failed request's message. */
  isError?: boolean;
}

interface UploadItem {
  key: string;
  name: string;
  status: 'uploading' | 'failed';
  error?: string;
}

let keySeq = 0;
const nextKey = () => `local-${++keySeq}`;

export default function NotebookDetail({ params }: { params: { id: string } }) {
  const router = useRouter();
  const authReady = useRequireAuth();
  const sessionId = Number(params.id);

  const [session, setSession] = useState<SessionResponse | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [documents, setDocuments] = useState<DocumentResponse[]>([]);
  const [uploads, setUploads] = useState<UploadItem[]>([]);
  const [readyIds, setReadyIds] = useState<Set<number>>(new Set());
  const [messages, setMessages] = useState<ChatItem[]>([]);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [chatInput, setChatInput] = useState('');
  const [isGenerating, setIsGenerating] = useState(false);
  const chatEndRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const isUploading = uploads.some((u) => u.status === 'uploading');

  const refreshSources = useCallback(async () => {
    const [nextSession, nextDocuments] = await Promise.all([getSession(sessionId), listDocuments(sessionId)]);
    setSession(nextSession);
    setDocuments(nextDocuments);
  }, [sessionId]);

  useEffect(() => {
    if (!authReady) return;
    if (!Number.isInteger(sessionId) || sessionId <= 0) {
      setNotFound(true);
      return;
    }
    let active = true;
    (async () => {
      try {
        const [nextSession, nextDocuments, conversations] = await Promise.all([
          getSession(sessionId),
          listDocuments(sessionId),
          listSessionConversations(sessionId),
        ]);
        if (!active) return;
        setSession(nextSession);
        setDocuments(nextDocuments);
        const latest = conversations[0];
        if (latest) {
          const detail = await getConversation(latest.id);
          if (!active) return;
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
        if (!active) return;
        if (err instanceof ApiError && err.status === 404) setNotFound(true);
        else setLoadError(errorMessage(err));
      }
    })();
    return () => {
      active = false;
    };
  }, [authReady, sessionId]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, isGenerating]);

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    uploadFiles(files);
  };

  const uploadFiles = async (files: File[]) => {
    if (!files.length) return;

    const items = files.map((file) => ({ file, key: nextKey() }));
    setUploads((current) => [
      ...current,
      ...items.map(({ file, key }) => ({ key, name: file.name, status: 'uploading' as const })),
    ]);

    // One at a time: each upload embeds the PDF and updates the notebook summary.
    for (const { file, key } of items) {
      try {
        if (!file.name.toLowerCase().endsWith('.pdf')) {
          throw new Error('Only PDF files are supported.');
        }
        const result = await uploadDocument(sessionId, file);
        setUploads((current) => current.filter((u) => u.key !== key));
        setReadyIds((current) => new Set(current).add(result.document_id));
        await refreshSources();
      } catch (err) {
        setUploads((current) =>
          current.map((u) => (u.key === key ? { ...u, status: 'failed', error: errorMessage(err) } : u)),
        );
      }
    }
  };

  const handleSendMessage = async () => {
    const query = chatInput.trim();
    if (!query || isGenerating || documents.length === 0) return;

    setMessages((current) => [
      ...current,
      { key: nextKey(), role: 'user', content: query, citations: [], createdAt: new Date() },
    ]);
    setChatInput('');
    setIsGenerating(true);

    try {
      const result = await sendChat(sessionId, query, conversationId);
      setConversationId(result.conversation_id);
      setMessages((current) => [
        ...current,
        {
          key: nextKey(),
          role: 'assistant',
          content: result.response,
          citations: result.citations,
          createdAt: new Date(),
        },
      ]);
    } catch (err) {
      setMessages((current) => [
        ...current,
        { key: nextKey(), role: 'assistant', content: errorMessage(err), citations: [], createdAt: new Date(), isError: true },
      ]);
    } finally {
      setIsGenerating(false);
    }
  };

  const handleDeleteSource = async (doc: DocumentResponse) => {
    if (!confirm(`Remove "${doc.filename}" from this notebook?`)) return;
    try {
      await deleteDocument(sessionId, doc.id);
      await refreshSources();
    } catch (err) {
      setLoadError(errorMessage(err));
    }
  };

  // Step 3 opens the PDF viewer at the cited page.
  const handleCite = useCallback((citation: Citation) => {
    console.log('cite', citation);
  }, []);

  if (!authReady) return <div className="min-h-screen bg-paper" />;

  if (notFound) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-paper px-4 text-center text-ink">
        <h1 className="mb-1 font-serif text-xl font-medium">Notebook not found</h1>
        <p className="mb-6 text-base text-ink-2">It may have been deleted, or it belongs to another account.</p>
        <Button onClick={() => router.push('/dashboard')}>Back to notebooks</Button>
      </div>
    );
  }

  if (!session) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-paper">
        {loadError ? (
          <p role="alert" className="rounded-md border border-danger/30 bg-danger/5 px-3 py-2 text-sm text-danger">
            {loadError}
          </p>
        ) : (
          <div className="flex w-72 flex-col gap-2" aria-label="Loading notebook">
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-5/6" />
          </div>
        )}
      </div>
    );
  }

  const hasSources = documents.length > 0;
  const firstSourceName = documents[documents.length - 1]?.filename;

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-paper text-ink">
      {/* Top bar */}
      <header className="flex h-12 flex-none items-center justify-between border-b border-rule px-3">
        <div className="flex min-w-0 items-center gap-2">
          <IconButton label="Back to notebooks" onClick={() => router.push('/dashboard')}>
            <ArrowLeft />
          </IconButton>
          <h1 className="truncate font-serif text-md font-medium">{session.name}</h1>
        </div>
        <ThemeToggle />
      </header>

      {loadError && (
        <div role="alert" className="flex flex-none items-center justify-between gap-4 border-b border-danger/30 bg-danger/5 px-4 py-1.5">
          <p className="text-sm text-danger">{loadError}</p>
          <IconButton label="Dismiss" size="sm" onClick={() => setLoadError(null)}>
            <X />
          </IconButton>
        </div>
      )}

      <main className="flex flex-1 overflow-hidden">
        {/* Sources */}
        <section aria-label="Sources" className="flex w-72 flex-none flex-col border-r border-rule bg-surface sm:w-80">
          <div className="flex h-11 flex-none items-center justify-between border-b border-rule px-4">
            <h2 className="text-sm font-medium text-ink-2">Sources</h2>
            <Button variant="ghost" size="sm" onClick={() => fileInputRef.current?.click()}>
              <Plus /> Add
            </Button>
            <input
              ref={fileInputRef}
              type="file"
              id="file-upload"
              className="sr-only"
              tabIndex={-1}
              aria-hidden="true"
              accept=".pdf,application/pdf"
              multiple
              onChange={handleFileUpload}
            />
          </div>

          <div className="flex-1 overflow-y-auto p-2">
            {documents.length === 0 && uploads.length === 0 ? (
              <EmptyDropzone onFiles={uploadFiles} className="m-2" />
            ) : (
              <ul className="flex flex-col gap-0.5">
                {uploads.map((upload) => (
                  <li key={upload.key} className="flex items-start justify-between gap-2 rounded-md px-2 py-2">
                    <div className="flex min-w-0 items-start gap-2">
                      <FileText className="mt-0.5 size-4 flex-none text-ink-3" strokeWidth={1.5} aria-hidden="true" />
                      <div className="min-w-0">
                        <span className="block truncate text-base text-ink">{upload.name}</span>
                        <span className={cn('block text-xs', upload.status === 'failed' ? 'text-danger' : 'text-ink-2')}>
                          {upload.status === 'uploading' ? 'Uploading and indexing…' : upload.error}
                        </span>
                      </div>
                    </div>
                    {upload.status === 'failed' && (
                      <IconButton
                        label="Dismiss"
                        size="sm"
                        onClick={() => setUploads((current) => current.filter((u) => u.key !== upload.key))}
                      >
                        <X />
                      </IconButton>
                    )}
                  </li>
                ))}
                {documents.map((doc) => (
                  <li key={doc.id} className="group flex items-center justify-between gap-2 rounded-md px-2 py-2 hover:bg-surface-2">
                    <div className="flex min-w-0 items-start gap-2">
                      <FileText className="mt-0.5 size-4 flex-none text-ink-3" strokeWidth={1.5} aria-hidden="true" />
                      <div className="min-w-0">
                        <span className="block truncate text-base text-ink">{doc.filename}</span>
                        <span className="block text-xs tabular-nums text-ink-2">
                          {doc.page_count != null ? `${doc.page_count} ${doc.page_count === 1 ? 'page' : 'pages'}` : 'Not indexed'}
                          {readyIds.has(doc.id) && ' · Ready'}
                        </span>
                      </div>
                    </div>
                    <IconButton
                      label={`Remove ${doc.filename}`}
                      variant="danger"
                      size="sm"
                      className="opacity-0 focus-visible:opacity-100 group-hover:opacity-100"
                      onClick={() => handleDeleteSource(doc)}
                    >
                      <Trash2 />
                    </IconButton>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>

        {/* Chat */}
        <section aria-label="Chat" className="flex min-w-0 flex-1 flex-col border-r border-rule">
          <div className="flex-1 overflow-y-auto px-6 py-6">
            {messages.length === 0 && !isGenerating ? (
              <div className="mx-auto flex h-full max-w-reading flex-col items-center justify-center text-center">
                <h3 className="mb-1 font-serif text-lg font-medium">Ask about your documents</h3>
                <p className="text-base text-ink-2">
                  {hasSources ? 'Answers cite the page they come from.' : 'Add a PDF in Sources first.'}
                </p>
              </div>
            ) : (
              <div className="mx-auto flex max-w-reading flex-col gap-6">
                {messages.map((msg) =>
                  msg.role === 'user' ? (
                    <div key={msg.key} className="flex flex-col items-end">
                      <div className="max-w-[85%] rounded-lg bg-surface-2 px-3 py-2 text-base text-ink">{msg.content}</div>
                      <time className="mt-1 px-1 text-xs tabular-nums text-ink-3">
                        {msg.createdAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                      </time>
                    </div>
                  ) : (
                    <div key={msg.key} className="flex flex-col items-start">
                      {msg.isError ? (
                        <p role="alert" className="rounded-md border border-danger/30 bg-danger/5 px-3 py-2 text-sm text-danger">
                          {msg.content}
                        </p>
                      ) : (
                        <MarkdownContent content={msg.content} citations={msg.citations} onCite={handleCite} />
                      )}
                      <time className="mt-1 text-xs tabular-nums text-ink-3">
                        {msg.createdAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                      </time>
                    </div>
                  ),
                )}
                {isGenerating && (
                  <div className="flex flex-col gap-2" role="status" aria-label="Writing an answer">
                    <Skeleton className="h-4 w-4/5" />
                    <Skeleton className="h-4 w-3/5" />
                  </div>
                )}
              </div>
            )}
            <div ref={chatEndRef} />
          </div>

          <div className="flex-none border-t border-rule px-6 py-3">
            <div className="mx-auto flex max-w-reading items-end gap-2">
              <Textarea
                aria-label="Ask a question"
                value={chatInput}
                onChange={(e) => setChatInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    handleSendMessage();
                  }
                }}
                disabled={!hasSources}
                placeholder={hasSources ? 'Ask a question' : 'Add a PDF to start asking'}
                rows={1}
                maxRows={6}
              />
              <IconButton
                label="Send"
                kbd={['Enter']}
                variant="secondary"
                onClick={handleSendMessage}
                disabled={!chatInput.trim() || !hasSources || isGenerating}
              >
                <ArrowUp />
              </IconButton>
            </div>
            <p className="mx-auto mt-1.5 max-w-reading text-xs tabular-nums text-ink-3">
              {documents.length} {documents.length === 1 ? 'source' : 'sources'}
            </p>
          </div>
        </section>

        {/* Summary */}
        <section aria-label="Summary" className="hidden w-80 flex-none flex-col bg-surface lg:flex xl:w-96">
          <div className="flex h-11 flex-none items-center border-b border-rule px-4">
            <h2 className="text-sm font-medium text-ink-2">Summary</h2>
          </div>
          <div className="flex-1 overflow-y-auto p-5">
            {isUploading && !session.current_summary ? (
              <div className="flex flex-col gap-2" role="status" aria-label="Writing the summary">
                <Skeleton className="h-5 w-2/3" />
                <Skeleton className="h-4 w-full" />
                <Skeleton className="h-4 w-5/6" />
              </div>
            ) : session.current_summary ? (
              <article>
                <h3 className="mb-3 font-serif text-lg font-medium">{firstSourceName || session.name}</h3>
                <MarkdownContent content={session.current_summary} />
                {isUploading && <p className="mt-3 text-xs text-ink-3">Updating summary…</p>}
              </article>
            ) : (
              <p className="text-base text-ink-2">The summary appears after the first upload.</p>
            )}
          </div>
        </section>
      </main>
    </div>
  );
}
