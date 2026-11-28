"use client";

import { forwardRef, useEffect, useRef, useState } from "react";
import { ArrowUp, RotateCcw } from "lucide-react";
import { MarkdownContent } from "@/components/MarkdownContent";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { Kbd } from "@/components/ui/kbd";
import { PageRef } from "@/components/ui/page-ref";
import { Textarea } from "@/components/ui/textarea";
import type { Citation } from "@/lib/api";
import { useDelayedFlag } from "@/lib/hooks";
import { cn, focusRing } from "@/lib/utils";

export interface ChatItem {
  key: string;
  role: "user" | "assistant";
  content: string;
  citations: Citation[];
  createdAt: Date;
  /** Assistant-side failure: the backend's message, and the question to retry. */
  error?: string;
  retryQuery?: string;
  /** Rate limited: Retry becomes available at this time (ms since epoch). */
  retryAt?: number;
}

export interface ActiveCitation {
  messageKey: string;
  n: number;
}

interface ConversationProps {
  messages: ChatItem[];
  pending: boolean;
  summary: string | null;
  /** A PDF isn't in the summary yet (the LLM was busy). */
  summaryPending?: boolean;
  hasDocuments: boolean;
  indexing: boolean;
  active: ActiveCitation | null;
  onSend: (query: string) => void;
  onRetry: (item: ChatItem) => void;
  onCite: (citation: Citation, messageKey: string) => void;
  onShowShortcuts: () => void;
  className?: string;
  /** Fixed width in px (the resizable column at ≥1280px). */
  width?: number;
}

/** Seconds left until `at`, ticking once a second; 0 when it has passed. */
function useSecondsUntil(at: number): number {
  const left = () => Math.max(0, Math.ceil((at - Date.now()) / 1000));
  const [seconds, setSeconds] = useState(left);
  useEffect(() => {
    if (left() === 0) return setSeconds(0);
    const timer = window.setInterval(() => {
      const next = left();
      setSeconds(next);
      if (next === 0) window.clearInterval(timer);
    }, 1000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [at]);
  return seconds;
}

/** Rate limited: not an error the reader caused, so no red. Retry unlocks after the wait. */
function BusyNotice({ item, onRetry }: { item: ChatItem; onRetry: (item: ChatItem) => void }) {
  const seconds = useSecondsUntil(item.retryAt ?? 0);
  const waiting = seconds > 0;
  return (
    <div role="status" className="flex items-start justify-between gap-3 rounded-md border border-rule bg-surface px-3 py-2">
      <p className="text-sm text-ink-2">
        {waiting ? `Briefly is busy right now. Try again in ${seconds} ${seconds === 1 ? "second" : "seconds"}.` : "Briefly is ready again."}
      </p>
      {item.retryQuery ? (
        <Button
          variant="ghost"
          size="sm"
          className="-my-0.5 shrink-0 tabular-nums"
          disabled={waiting}
          aria-label={waiting ? `Retry, available in ${seconds} seconds` : "Retry"}
          onClick={() => onRetry(item)}
        >
          <RotateCcw /> {waiting ? `Retry in ${seconds}s` : "Retry"}
        </Button>
      ) : null}
    </div>
  );
}

/** Unique citations of an answer, in [n] order. */
function sourcesOf(citations: Citation[]): Citation[] {
  const byN = new Map<number, Citation>();
  citations.forEach((c) => byN.has(c.n) || byN.set(c.n, c));
  return Array.from(byN.values()).sort((a, b) => a.n - b.n);
}

export const Conversation = forwardRef<HTMLTextAreaElement, ConversationProps>(function Conversation(
  { messages, pending, summary, summaryPending = false, hasDocuments, indexing, active, onSend, onRetry, onCite, onShowShortcuts, className, width },
  composerRef,
) {
  const [draft, setDraft] = useState("");
  const scrollRef = useRef<HTMLDivElement>(null);
  const showPending = useDelayedFlag(pending, 150);
  const disabledReason = !hasDocuments
    ? indexing
      ? "You can ask questions once the PDF is indexed."
      : "Add a PDF to ask questions."
    : null;

  // Keep the newest message in view when it arrives, unless the reader scrolled up.
  const stickToBottom = useRef(true);
  useEffect(() => {
    const el = scrollRef.current;
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight;
  }, [messages.length, showPending]);

  const send = () => {
    const query = draft.trim();
    if (!query || disabledReason || pending) return;
    onSend(query);
    setDraft("");
    stickToBottom.current = true;
  };

  return (
    <section aria-label="Conversation" style={width ? { width } : undefined} className={cn("flex min-h-0 min-w-0 flex-col bg-paper", className)}>
      <div
        ref={scrollRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
        className="min-h-0 flex-1 overflow-y-auto"
      >
        <div className="mx-auto flex max-w-reading flex-col gap-8 px-5 py-6">
          {messages.length === 0 ? (
            <div className="flex flex-col gap-3">
              <h2 className="text-xs font-medium uppercase tracking-wide text-ink-3">Overview</h2>
              {summary ? (
                <>
                  <MarkdownContent content={summary} />
                  {summaryPending ? (
                    <p className="text-sm text-ink-3">Summary pending for the newest PDF. It updates after your next question.</p>
                  ) : null}
                </>
              ) : summaryPending ? (
                <p className="font-serif text-md text-ink-2">
                  Summary pending. Briefly writes it after your next question; you can ask one now.
                </p>
              ) : (
                <p className="font-serif text-md text-ink-2">
                  {hasDocuments || indexing
                    ? "The overview appears here once the first PDF is indexed."
                    : "Add a PDF to this notebook. Its overview appears here, and every answer cites the page it came from."}
                </p>
              )}
            </div>
          ) : (
            messages.map((item) =>
              item.role === "user" ? (
                <p key={item.key} className="ml-auto max-w-[85%] whitespace-pre-wrap text-right text-base text-ink">
                  {item.content}
                </p>
              ) : item.error && item.retryAt ? (
                <BusyNotice key={item.key} item={item} onRetry={onRetry} />
              ) : item.error ? (
                <div key={item.key} role="alert" className="flex items-start justify-between gap-3 rounded-md border border-danger/30 bg-danger/5 px-3 py-2">
                  <p className="text-sm text-danger">{item.error}</p>
                  {item.retryQuery ? (
                    <Button variant="ghost" size="sm" className="-my-0.5 shrink-0" onClick={() => onRetry(item)}>
                      <RotateCcw /> Retry
                    </Button>
                  ) : null}
                </div>
              ) : (
                <article key={item.key} className="flex flex-col gap-3">
                  <MarkdownContent
                    content={item.content}
                    citations={item.citations}
                    onCite={(c) => onCite(c, item.key)}
                    activeN={active?.messageKey === item.key ? active.n : null}
                  />
                  {item.citations.length ? (
                    <ol aria-label="Sources" className="flex flex-col gap-0.5 border-t border-rule pt-2">
                      {sourcesOf(item.citations).map((c, _i, all) => {
                        const manyFiles = new Set(all.map((x) => x.document_id)).size > 1;
                        const isActive = active?.messageKey === item.key && active.n === c.n;
                        return (
                          <li key={c.n}>
                            <button
                              type="button"
                              aria-pressed={isActive}
                              title={`${c.filename}${c.page ? `, page ${c.page}` : ""}`}
                              onClick={() => onCite(c, item.key)}
                              className={cn(
                                "flex w-full min-w-0 items-baseline gap-2 rounded-sm px-1 py-1 text-left text-xs text-ink-2 transition-colors duration-1 hover:bg-surface-2 hover:text-ink",
                                isActive && "bg-surface-2 text-ink",
                                focusRing,
                              )}
                            >
                              <span className="shrink-0 font-mono tabular-nums text-ink">[{c.n}]</span>
                              {c.page ? <PageRef page={c.page} className="w-10 shrink-0" /> : null}
                              <span className="min-w-0 truncate">
                                {manyFiles ? <span className="text-ink">{c.filename} · </span> : null}
                                {c.quote || c.filename}
                              </span>
                            </button>
                          </li>
                        );
                      })}
                    </ol>
                  ) : null}
                </article>
              ),
            )
          )}

          {showPending ? (
            <p role="status" aria-label="Writing an answer" className="flex h-6 items-center gap-1.5">
              {[0, 1, 2].map((i) => (
                <span
                  key={i}
                  className="size-1.5 animate-skeleton-pulse rounded-full bg-ink-3"
                  style={{ animationDelay: `${i * 160}ms` }}
                />
              ))}
            </p>
          ) : null}
        </div>
      </div>

      {/* Composer */}
      <div className="shrink-0 border-t border-rule bg-paper px-4 pb-3 pt-3">
        <div className="mx-auto flex max-w-reading items-end gap-2">
          <Textarea
            ref={composerRef}
            aria-label="Ask a question about your PDFs"
            aria-describedby="composer-hint"
            placeholder={disabledReason ? "No PDFs to ask about yet" : "Ask a question"}
            value={draft}
            disabled={!!disabledReason}
            rows={1}
            maxRows={8}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                send();
              }
            }}
          />
          <IconButton
            label="Send"
            kbd={["Enter"]}
            variant="secondary"
            className="pointer-coarse:size-11 pointer-fine:size-9"
            onClick={send}
            disabled={!draft.trim() || !!disabledReason || pending}
          >
            <ArrowUp />
          </IconButton>
        </div>
        <div className="mx-auto mt-1.5 flex max-w-reading items-baseline justify-between gap-3 text-xs text-ink-3">
          <span id="composer-hint">{disabledReason ?? "Enter to send, Shift+Enter for a new line"}</span>
          <button type="button" onClick={onShowShortcuts} className={cn("-my-1 flex shrink-0 items-center gap-1 rounded-sm py-1 hover:text-ink", focusRing)}>
            Shortcuts <Kbd>?</Kbd>
          </button>
        </div>
      </div>
    </section>
  );
});
