"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { Citation } from "@/lib/api";
import { cn, focusRing } from "@/lib/utils";
import { PageRef } from "@/components/ui/page-ref";

interface CitationMarkerProps {
  n: number;
  citation: Citation;
  onCite?: (citation: Citation) => void;
  /** This citation is the one currently highlighted in the document. */
  active?: boolean;
}

const OPEN_DELAY = 300;
const CLOSE_DELAY = 150;
const CARD_WIDTH = 320;

/**
 * Inline [n] marker. Evidence colour, mono number, 4px radius.
 * - Click (or Enter/Space): onCite → open the passage in the document.
 * - Hover or keyboard focus: a preview card with the quote, file and page, and an
 *   "Open in document" action. The card follows the marker in DOM order, so Tab
 *   reaches its button; Escape closes it.
 */
export function CitationMarker({ n, citation, onCite, active = false }: CitationMarkerProps) {
  const label = citation.page ? `Source ${n}, page ${citation.page}` : `Source ${n}`;
  const cardId = useId();
  const markerRef = useRef<HTMLButtonElement>(null);
  const cardRef = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<{ left: number; top: number; above: boolean } | null>(null);
  const timer = useRef<number | undefined>(undefined);

  const schedule = useCallback((next: boolean, delay: number) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setOpen(next), delay);
  }, []);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  // Place the card next to the marker (fixed, so scroll containers don't clip it).
  useLayoutEffect(() => {
    if (!open || !markerRef.current) return;
    const r = markerRef.current.getBoundingClientRect();
    const width = Math.min(CARD_WIDTH, window.innerWidth - 16);
    const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8));
    const above = r.bottom + 180 > window.innerHeight && r.top > 200;
    setPosition({ left, top: above ? r.top - 6 : r.bottom + 6, above });
  }, [open]);

  // Close on scroll or resize (the card is positioned from the marker's rect).
  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [open]);

  const cite = () => {
    setOpen(false);
    onCite?.(citation);
  };

  const keepOpen = () => window.clearTimeout(timer.current);

  return (
    <span
      className="relative inline"
      onMouseEnter={() => schedule(true, OPEN_DELAY)}
      onMouseLeave={() => schedule(false, CLOSE_DELAY)}
      onFocus={() => schedule(true, 0)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) schedule(false, CLOSE_DELAY);
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape" && open) {
          e.stopPropagation();
          setOpen(false);
          markerRef.current?.focus();
        }
      }}
    >
      <button
        ref={markerRef}
        type="button"
        onClick={cite}
        aria-label={label}
        aria-pressed={active}
        aria-describedby={open ? cardId : undefined}
        className={cn(
          "mx-[1px] inline-flex h-[18px] items-center rounded-sm border-b px-1 align-[1px]",
          "font-mono text-xs font-medium tabular-nums leading-none text-mark-ink",
          "transition-colors duration-1 ease-standard",
          active
            ? "border-mark-strong bg-mark-strong/40"
            : "border-transparent bg-mark hover:border-mark-strong active:bg-mark-strong/40",
          focusRing,
        )}
      >
        [{n}]
      </button>
      {open && (
        <span
          ref={cardRef}
          id={cardId}
          onMouseEnter={keepOpen}
          onMouseLeave={() => schedule(false, CLOSE_DELAY)}
          style={
            position
              ? {
                  left: position.left,
                  top: position.top,
                  width: Math.min(CARD_WIDTH, typeof window === "undefined" ? CARD_WIDTH : window.innerWidth - 16),
                  transform: position.above ? "translateY(-100%)" : undefined,
                }
              : { visibility: "hidden" }
          }
          className="fixed z-50 flex animate-fade-in flex-col gap-2 rounded-md border border-rule bg-surface p-3 text-left font-sans text-ink shadow-overlay"
        >
          {citation.quote ? (
            <span className="line-clamp-5 font-serif text-base leading-[22px] text-ink">&ldquo;{citation.quote}&rdquo;</span>
          ) : null}
          <span className="flex items-baseline justify-between gap-3">
            <span className="min-w-0 truncate text-xs text-ink-2">
              {citation.filename}
              {citation.page ? (
                <>
                  {" · "}
                  <PageRef page={citation.page} />
                </>
              ) : null}
            </span>
            {onCite ? (
              <button
                type="button"
                onClick={cite}
                className={cn(
                  "-my-1 shrink-0 rounded-sm py-1 text-xs font-medium text-ink underline decoration-rule-control underline-offset-[3px] hover:decoration-ink",
                  focusRing,
                )}
              >
                Open in document
              </button>
            ) : null}
          </span>
        </span>
      )}
    </span>
  );
}
