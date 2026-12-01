import * as React from "react";
import { Highlight } from "@/components/ui/highlight";
import { PageRef } from "@/components/ui/page-ref";
import { answerParagraphClass, answerProseClass, citationMarkerClass } from "@/lib/answer-style";
import { cn } from "@/lib/utils";
import { DEMO_ANSWER, DEMO_ANSWER_TEXT, DEMO_FILE, DEMO_PAGE_COUNT, DEMO_PAGES, DEMO_QUESTION } from "./demo-content";

/*
 * The landing demo's markup, shared by the server-rendered poster (no client JS)
 * and the interactive player. No hooks here, so both can render it. Everything is
 * laid out at its final size from the start (both pages share one grid cell; the
 * full answer reserves its space), so playing it never shifts the page.
 */

export interface DemoView {
  /** Page shown in the viewer. */
  page: number;
  /** Pages whose cited passage is highlighted. */
  marked: Record<number, boolean>;
  /** Bumping a page's key replays its highlight sweep. */
  sweep?: Record<number, number>;
}

/**
 * The final answer as static markup. Matches MarkdownContent's output (same prose,
 * paragraph and marker classes); markers are plain text here, not buttons.
 */
export function StaticAnswer({ activeN = null }: { activeN?: number | null }) {
  const parts = DEMO_ANSWER.split(/(\*\*[^*]+\*\*|\[\d+\])/).filter(Boolean);
  return (
    <div className={answerProseClass}>
      <p className={answerParagraphClass}>
        {parts.map((part, i) => {
          const bold = part.match(/^\*\*([^*]+)\*\*$/);
          if (bold) {
            return (
              <strong key={i} className="font-medium text-ink">
                {bold[1]}
              </strong>
            );
          }
          const marker = part.match(/^\[(\d+)\]$/);
          if (marker) {
            const n = Number(marker[1]);
            return (
              <span key={i} className="relative inline">
                <span className={citationMarkerClass(n === activeN)}>[{n}]</span>
              </span>
            );
          }
          return <React.Fragment key={i}>{part}</React.Fragment>;
        })}
      </p>
    </div>
  );
}

/**
 * The exchange as plain text for screen readers, used while the visible copy is
 * empty or streaming (that copy is hidden from assistive tech until it is final).
 */
export function DemoTranscript() {
  return (
    <p className="sr-only">
      Question: {DEMO_QUESTION} Answer: {DEMO_ANSWER_TEXT}
    </p>
  );
}

/** The question, set like a sent message in the workspace. */
export function DemoQuestion({ className, ...props }: React.HTMLAttributes<HTMLParagraphElement>) {
  return (
    <p className={cn("ml-auto max-w-[85%] text-right text-base text-ink", className)} {...props}>
      {DEMO_QUESTION}
    </p>
  );
}

export function DemoLayout({
  view,
  question,
  answer,
  footer,
}: {
  view: DemoView;
  /** The question line (shown or hidden by the caller). */
  question: React.ReactNode;
  /** The answer as it currently reads, drawn over the reserved final answer. */
  answer: React.ReactNode;
  /** Caption row under the frame. */
  footer: React.ReactNode;
}) {
  return (
    <div className="[--page-pad:1.25rem] sm:[--page-pad:2rem]">
      <div className="overflow-hidden rounded-lg border border-rule bg-paper lg:grid lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]">
        {/* Document pane: the viewer's toolbar, then the page. */}
        <div className="flex min-w-0 flex-col">
          <div className="flex h-11 shrink-0 items-center gap-3 border-b border-rule pl-4 pr-4">
            <span className="min-w-0 flex-1 truncate text-sm text-ink-2">{DEMO_FILE}</span>
            <span className="shrink-0 text-xs text-ink-3">
              <PageRef page={view.page} className="text-ink" /> of {DEMO_PAGE_COUNT}
            </span>
          </div>

          <div className="flex-1 px-3 py-4 sm:px-6 sm:py-6">
            <div className="grid rounded-sm border border-rule bg-surface">
              {DEMO_PAGES.map((p) => {
                const shown = p.page === view.page;
                return (
                  <div
                    key={p.page}
                    aria-hidden={shown ? undefined : true}
                    className={cn(
                      "flex flex-col pb-5 pt-5 transition-opacity duration-2 ease-standard [grid-area:1/1] [padding-inline:var(--page-pad)]",
                      shown ? "opacity-100" : "pointer-events-none opacity-0",
                    )}
                  >
                    {/* Running head */}
                    <div className="mb-5 flex items-baseline justify-between gap-4 border-b border-rule pb-3 text-xs text-ink-3">
                      <span>Wren Sound Ferries</span>
                      <span className="shrink-0">Service review 2025</span>
                    </div>
                    <div className="font-serif text-base text-ink lg:text-md">
                      <p className="mb-2 font-medium">{p.heading}</p>
                      {/* Phones show only the cited paragraph, so the page and the answer fit one screen. */}
                      <p className="mb-4 hidden sm:block">{p.lead}</p>
                      <p>
                        <Highlight key={view.sweep?.[p.page] ?? 0} active={Boolean(view.marked[p.page])}>
                          {p.passage}
                        </Highlight>{" "}
                        {p.after}
                      </p>
                    </div>
                    <div className="mt-auto flex justify-end pt-5 font-mono text-xs tabular-nums text-ink-3">{p.page}</div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* Conversation pane */}
        <div className="flex min-w-0 flex-col border-t border-rule lg:border-l lg:border-t-0">
          <div className="flex flex-col gap-5 px-5 py-6 sm:px-8 lg:py-8">
            {question}
            {/* The final answer reserves the space; the live answer is drawn over it. */}
            <div className="grid">
              <div aria-hidden="true" className="invisible [grid-area:1/1]">
                <StaticAnswer />
              </div>
              <div className="[grid-area:1/1]">{answer}</div>
            </div>
          </div>
        </div>
      </div>
      {footer}
    </div>
  );
}

/** Caption row: what the sample is, and Replay (hidden under reduced motion: nothing to replay). */
export function DemoFooter({ replay }: { replay: React.ReactNode }) {
  return (
    <div className="mt-3 flex min-h-8 items-center justify-between gap-4">
      <p className="text-sm text-ink-3">Sample document. Select a citation to see its passage again.</p>
      <div className="shrink-0 motion-reduce:hidden">{replay}</div>
    </div>
  );
}
