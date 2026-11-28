"use client";

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { MarkdownContent } from '@/components/MarkdownContent';
import { ArrowLeft, Settings, User, Plus, FileText, Upload, Send, Paperclip, Globe, Sliders, Mic, File, Info, Trash2, CheckSquare, Search, X } from 'lucide-react';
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

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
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

  if (!authReady) return <div className="min-h-screen bg-[#1a1a2e]" />;

  if (notFound) {
    return (
      <div className="min-h-screen bg-[#1a1a2e] text-neutral-300 flex flex-col items-center justify-center text-center px-4">
        <FileText className="w-12 h-12 text-neutral-600 mb-4" />
        <h1 className="text-lg font-medium text-white mb-2">Notebook not found</h1>
        <p className="text-sm text-neutral-400 mb-6">It may have been deleted, or it belongs to another account.</p>
        <button
          onClick={() => router.push('/dashboard')}
          className="px-4 py-2 bg-blue-600 hover:bg-blue-500 text-white rounded-lg text-sm font-medium transition-all"
        >
          Back to notebooks
        </button>
      </div>
    );
  }

  if (!session) {
    return (
      <div className="min-h-screen bg-[#1a1a2e] flex items-center justify-center">
        {loadError ? (
          <p className="text-sm text-red-300 bg-red-500/10 border border-red-500/20 rounded-xl px-4 py-3">{loadError}</p>
        ) : (
          <div className="w-8 h-8 border-2 border-blue-500 border-t-transparent rounded-full animate-spin" />
        )}
      </div>
    );
  }

  const hasSources = documents.length > 0;
  const firstSourceName = documents[documents.length - 1]?.filename;

  return (
    <div className="flex flex-col h-screen bg-[#1a1a2e] text-neutral-300 overflow-hidden font-sans">
      {/* Top Navbar */}
      <header className="flex-none h-14 border-b border-white/10 flex items-center justify-between px-4 bg-[#1a1a2e] z-10 shadow-sm">
        <div className="flex items-center gap-3">
          <button onClick={() => router.push('/dashboard')} className="p-1.5 hover:bg-white/10 rounded-md transition-colors mr-2">
            <ArrowLeft className="w-5 h-5 text-neutral-400 hover:text-white" />
          </button>
          <div className="text-xl flex items-center justify-center">📓</div>
          <h1 className="text-sm font-semibold tracking-tight text-white/90 truncate max-w-xs cursor-text hover:bg-white/5 px-2 py-1 rounded">
            {session.name}
          </h1>
        </div>

        <div className="flex items-center gap-3">
          <button
            onClick={() => router.push('/dashboard')}
            className="hidden sm:flex items-center gap-2 text-xs font-semibold px-3 py-1.5 border border-white/20 rounded-full hover:bg-white/10 transition-colors text-white/90"
          >
            <Plus className="w-3.5 h-3.5" />
            Create notebook
          </button>
          <button className="text-xs font-medium text-neutral-400 hover:text-white transition-colors">Analytics</button>
          <button className="text-xs font-medium text-neutral-400 hover:text-white transition-colors">Share</button>
          <button className="p-1.5 hover:bg-white/10 rounded-md transition-colors text-neutral-400">
            <Settings className="w-4 h-4" />
          </button>
          <div className="w-7 h-7 bg-white/10 rounded-full flex items-center justify-center border border-white/20 ml-2">
            <User className="w-3.5 h-3.5" />
          </div>
        </div>
      </header>

      {loadError && (
        <div className="flex-none flex items-center justify-between gap-4 bg-red-500/10 border-b border-red-500/20 px-4 py-2">
          <p className="text-red-300 text-xs">{loadError}</p>
          <button onClick={() => setLoadError(null)} className="p-1 hover:bg-white/10 rounded-md text-red-300" title="Dismiss">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* 3-Panel Workspace */}
      <main className="flex-1 flex overflow-hidden">

        {/* PANEL 1: SOURCES */}
        <section className="w-72 sm:w-80 border-r border-white/10 flex flex-col bg-[#141424]">
          <div className="p-4 border-b border-white/5">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-sm font-bold text-white/90 tracking-wide uppercase">Sources</h2>
              <button className="p-1 hover:bg-white/10 rounded text-neutral-400">
                <FileText className="w-4 h-4" />
              </button>
            </div>

            <button
              className="w-full flex items-center gap-2 justify-center py-2 bg-white/5 hover:bg-white/10 border border-white/10 rounded-lg text-sm font-medium transition-colors text-white/80"
              onClick={() => fileInputRef.current?.click()}
            >
              <Plus className="w-4 h-4" /> Add sources
            </button>
            <input
              ref={fileInputRef}
              type="file"
              id="file-upload"
              className="hidden"
              accept=".pdf,application/pdf"
              multiple
              onChange={handleFileUpload}
            />
          </div>

          <div className="p-4 flex-1 overflow-y-auto">
            <div className="relative mb-4">
              <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-neutral-500" />
              <input
                type="text"
                placeholder="Search the web for new sources"
                className="w-full bg-black/40 border border-white/10 rounded-lg pl-9 pr-3 py-1.5 text-xs text-white focus:outline-none focus:border-white/30 transition-colors"
              />
            </div>

            <div className="flex items-center justify-between mb-3 px-1">
              <div className="flex items-center gap-2 text-xs font-medium text-neutral-400">
                <CheckSquare className="w-3.5 h-3.5 text-blue-500" /> Select all
              </div>
            </div>

            <ul className="space-y-1">
              {uploads.map((upload) => (
                <li key={upload.key} className="flex items-start justify-between px-3 py-2 rounded-lg bg-white/5">
                  <div className="flex items-start gap-3 overflow-hidden">
                    {upload.status === 'uploading' ? (
                      <div className="w-4 h-4 mt-1 border-2 border-blue-500 border-t-transparent rounded-full animate-spin flex-shrink-0" />
                    ) : (
                      <div className="w-6 h-6 bg-red-500/20 text-red-400 rounded flex items-center justify-center flex-shrink-0">
                        <File className="w-3.5 h-3.5" />
                      </div>
                    )}
                    <div className="min-w-0">
                      <span className="block text-sm font-medium text-white/80 truncate">{upload.name}</span>
                      <span className={`block text-[11px] ${upload.status === 'failed' ? 'text-red-400' : 'text-neutral-500'}`}>
                        {upload.status === 'uploading' ? 'Uploading and indexing…' : upload.error}
                      </span>
                    </div>
                  </div>
                  {upload.status === 'failed' && (
                    <button
                      onClick={() => setUploads((current) => current.filter((u) => u.key !== upload.key))}
                      className="p-1 hover:bg-white/10 rounded text-neutral-400 hover:text-white"
                      title="Dismiss"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </li>
              ))}
              {documents.map((doc) => (
                <li key={doc.id} className="group flex items-center justify-between px-3 py-2 rounded-lg hover:bg-white/5 cursor-pointer transition-colors">
                  <div className="flex items-center gap-3 overflow-hidden">
                    <CheckSquare className="w-4 h-4 text-blue-500 flex-shrink-0" />
                    <div className="w-6 h-6 bg-yellow-500/20 text-yellow-500 rounded flex items-center justify-center flex-shrink-0">
                      <File className="w-3.5 h-3.5" />
                    </div>
                    <div className="min-w-0">
                      <span className="block text-sm font-medium text-white/80 truncate">{doc.filename}</span>
                      <span className="block text-[11px] text-neutral-500">
                        {doc.page_count != null ? `${doc.page_count} ${doc.page_count === 1 ? 'page' : 'pages'}` : 'Not indexed'}
                        {readyIds.has(doc.id) && <span className="text-emerald-400"> · Ready</span>}
                      </span>
                    </div>
                  </div>
                  <button
                    onClick={() => handleDeleteSource(doc)}
                    className="opacity-0 group-hover:opacity-100 p-1 hover:bg-white/10 rounded text-neutral-400 hover:text-red-400 transition-all"
                    title="Remove source"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </li>
              ))}
              {documents.length === 0 && uploads.length === 0 && (
                <p className="text-xs text-neutral-500 text-center py-6">No sources added yet.</p>
              )}
            </ul>
          </div>

          <div className="p-4 border-t border-white/5">
            <button
              className="w-full flex items-center justify-center gap-2 py-2.5 bg-blue-600 hover:bg-blue-500 text-white rounded-lg text-sm font-bold shadow-[0_0_10px_rgba(37,99,235,0.2)] transition-all"
              onClick={() => fileInputRef.current?.click()}
            >
              <Upload className="w-4 h-4" /> Upload PDF
            </button>
          </div>
        </section>

        {/* PANEL 2: CHAT */}
        <section className="flex-1 flex flex-col min-w-0 bg-[#1a1a2e] border-r border-white/10">
          <div className="h-12 border-b border-white/5 flex items-center justify-between px-4 flex-none">
            <h2 className="text-sm font-bold text-white/90">Chat</h2>
            <div className="flex items-center gap-2">
              <button className="p-1 hover:bg-white/10 rounded text-neutral-400"><Sliders className="w-4 h-4" /></button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-4 space-y-6">
            {messages.length === 0 && !isGenerating ? (
              <div className="h-full flex flex-col items-center justify-center text-center px-4">
                <div className="w-16 h-16 bg-blue-600/10 text-blue-500 rounded-full flex items-center justify-center mb-4">
                  <Globe className="w-8 h-8" />
                </div>
                <h3 className="text-lg font-medium text-white mb-2">Start chatting to ask questions about your documents</h3>
                <p className="text-sm text-neutral-400 max-w-sm">
                  Upload documents in the Sources panel first, then ask questions here to get insights powered by AI.
                </p>
              </div>
            ) : (
              messages.map((msg) => (
                <div key={msg.key} className={`flex flex-col ${msg.role === 'user' ? 'items-end' : 'items-start'}`}>
                  <div
                    className={`max-w-[85%] rounded-2xl px-4 py-3 ${
                      msg.role === 'user'
                        ? 'bg-neutral-800 text-white rounded-br-sm'
                        : msg.isError
                          ? 'bg-red-500/10 border border-red-500/20 text-red-300 rounded-bl-sm'
                          : 'bg-transparent border border-white/10 text-neutral-200 rounded-bl-sm'
                    }`}
                  >
                    {msg.isError ? (
                      <p className="text-sm">{msg.content}</p>
                    ) : (
                      <MarkdownContent
                        content={msg.content}
                        citations={msg.role === 'assistant' ? msg.citations : undefined}
                        onCite={handleCite}
                      />
                    )}
                  </div>
                  <span className="text-[10px] text-neutral-500 mt-1 px-1">
                    {msg.createdAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </span>
                </div>
              ))
            )}
            {isGenerating && (
              <div className="flex items-start" aria-live="polite" aria-label="Generating answer">
                <div className="max-w-[85%] rounded-2xl px-4 py-3 bg-transparent border border-white/10 text-neutral-400 rounded-bl-sm flex items-center gap-2">
                  <div className="w-2 h-2 bg-blue-500 rounded-full animate-bounce"></div>
                  <div className="w-2 h-2 bg-blue-500 rounded-full animate-bounce" style={{ animationDelay: '0.2s' }}></div>
                  <div className="w-2 h-2 bg-blue-500 rounded-full animate-bounce" style={{ animationDelay: '0.4s' }}></div>
                </div>
              </div>
            )}
            <div ref={chatEndRef} />
          </div>

          <div className="p-4 bg-[#1a1a2e] flex-none">
            <div className="relative bg-[#23233b] border border-white/10 rounded-2xl overflow-hidden focus-within:border-white/30 focus-within:ring-1 focus-within:ring-white/30 transition-all">
              <textarea
                value={chatInput}
                onChange={(e) => setChatInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    handleSendMessage();
                  }
                }}
                disabled={!hasSources}
                placeholder={hasSources ? "Ask a question or create something" : "Upload a PDF to start chatting..."}
                className="w-full bg-transparent border-none px-4 py-4 text-sm text-white resize-none outline-none min-h-[56px] max-h-32"
                rows={1}
              />
              <div className="flex items-center justify-between px-3 pb-3">
                <div className="flex items-center gap-1">
                  <button className="p-2 hover:bg-white/10 rounded-full text-neutral-400 transition-colors"><Paperclip className="w-4 h-4" /></button>
                  <button className="p-2 hover:bg-white/10 rounded-full text-neutral-400 transition-colors"><Globe className="w-4 h-4" /></button>
                  <button className="p-2 hover:bg-white/10 rounded-full text-neutral-400 transition-colors"><Mic className="w-4 h-4" /></button>
                </div>
                <button
                  onClick={handleSendMessage}
                  disabled={!chatInput.trim() || !hasSources || isGenerating}
                  className={`p-2 rounded-full flex items-center justify-center transition-all ${chatInput.trim() && hasSources && !isGenerating ? 'bg-blue-600 text-white hover:bg-blue-500' : 'bg-white/5 text-neutral-500'}`}
                >
                  <Send className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div className="mt-2 text-center">
              <span className="text-[10px] font-medium text-neutral-500 bg-white/5 px-2 py-0.5 rounded-full">
                {documents.length} active {documents.length === 1 ? 'source' : 'sources'}
              </span>
            </div>
          </div>
        </section>

        {/* PANEL 3: STUDIO / SUMMARY */}
        <section className="w-80 sm:w-96 flex flex-col bg-[#141424]">
          <div className="h-12 border-b border-white/5 flex items-center px-4 flex-none">
            <div className="text-xs font-semibold text-neutral-400 flex items-center gap-2">
              <span className="hover:text-white cursor-pointer transition-colors">Studio</span>
              <span>›</span>
              <span className="text-white/80">Note</span>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-6">
            {isUploading && !session.current_summary ? (
              <div className="flex flex-col items-center justify-center h-full text-neutral-400 space-y-4">
                <div className="w-8 h-8 border-2 border-blue-500 border-t-transparent rounded-full animate-spin"></div>
                <p className="text-sm">Generating summary...</p>
              </div>
            ) : session.current_summary ? (
              <div className="prose prose-invert prose-sm md:prose-base prose-headings:text-white/90 prose-p:text-neutral-300 prose-li:text-neutral-300 max-w-none">
                <h1 className="text-2xl font-bold mb-6 pb-2 border-b border-white/10">{firstSourceName || session.name}</h1>
                <MarkdownContent content={session.current_summary} />
                {isUploading && <p className="text-xs text-neutral-500">Updating summary…</p>}
              </div>
            ) : (
              <div className="h-full flex flex-col items-center justify-center text-center">
                <FileText className="w-12 h-12 text-neutral-600 mb-4" />
                <p className="text-sm text-neutral-400 max-w-[200px]">No summary yet. Upload documents to generate one.</p>
              </div>
            )}
          </div>

          <div className="p-4 border-t border-white/5 bg-[#1a1a2e] flex-none flex items-center justify-between">
            <div className="flex items-center gap-1.5 text-xs text-neutral-500 hover:text-neutral-300 cursor-pointer transition-colors">
              <Info className="w-3.5 h-3.5" /> Saved responses are view only
            </div>
            <button className="text-xs font-semibold text-blue-400 hover:text-blue-300 transition-colors">
              Convert to source
            </button>
          </div>
        </section>

      </main>
    </div>
  );
}
