"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { Minus, Plus, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { Skeleton } from "@/components/ui/skeleton";
import type { Citation, DocumentResponse } from "@/lib/api";
import { errorMessage } from "@/lib/api";
import { useDelayedFlag, usePrefersReducedMotion } from "@/lib/hooks";
import { locateInTextLayer, type MatchMethod } from "@/lib/locate-quote";
import { forgetPdfDocument, loadPdfDocument } from "@/lib/pdf";
import { cn } from "@/lib/utils";
import { PdfPage, type PageHighlight } from "./pdf-page";

export interface CitationTarget {
  citation: Citation;
  /** New value for every click, so the same citation can be re-opened. */
  nonce: number;
}

export type LocateResult = { citation: Citation; found: true; method: MatchMethod } | { citation: Citation; found: false };

interface PdfViewerProps {
  sessionId: number;
  document: DocumentResponse;
  target: CitationTarget | null;
  onClearTarget: () => void;
  onLocate?: (result: LocateResult) => void;
  className?: string;
}

type Zoom = "fit" | number;
const MIN_SCALE = 0.4;
const MAX_SCALE = 4;
const GUTTER = 24; // px of paper either side of the page
const RENDER_RADIUS = 2; // render visible pages ±2

export function PdfViewer({ sessionId, document: pdfFile, target, onClearTarget, onLocate, className }: PdfViewerProps) {
  const reducedMotion = usePrefersReducedMotion();
  const scrollerRef = useRef<HTMLDivElement>(null);
  const pageEls = useRef(new Map<number, HTMLDivElement>());
  const textLayers = useRef(new Map<number, { layer: HTMLDivElement; pageEl: HTMLDivElement }>());

  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [sizes, setSizes] = useState<{ width: number; height: number }[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [containerWidth, setContainerWidth] = useState(0);
  const [zoom, setZoom] = useState<Zoom>("fit");
  const [visible, setVisible] = useState<Set<number>>(new Set([1]));
  const [currentPage, setCurrentPage] = useState(1);
  const [pageInput, setPageInput] = useState("1");
  const [highlight, setHighlight] = useState<{ page: number; quote: string; nonce: number; highlight: PageHighlight } | null>(null);
  const [pending, setPending] = useState<{ page: number; citation: Citation; nonce: number } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");
  // Mirrors for callbacks that run outside render (text-layer events).
  const pendingRef = useRef(pending);
  pendingRef.current = pending;
  const highlightRef = useRef(highlight);
  highlightRef.current = highlight;

  const loading = !doc && !error;
  const showSkeleton = useDelayedFlag(loading, 150);

  // ---------- load (cached per document) ----------
  useEffect(() => {
    let active = true;
    setDoc(null);
    setSizes([]);
    setError(null);
    loadPdfDocument(sessionId, pdfFile.id)
      .then(async (loaded) => {
        const dims: { width: number; height: number }[] = [];
        for (let n = 1; n <= loaded.numPages; n++) {
          const vp = (await loaded.getPage(n)).getViewport({ scale: 1 });
          dims.push({ width: vp.width, height: vp.height });
        }
        if (!active) return;
        setSizes(dims);
        setDoc(loaded);
      })
      .catch((err) => {
        if (active) setError(errorMessage(err, "Couldn't load this PDF."));
      });
    return () => {
      active = false;
    };
  }, [sessionId, pdfFile.id, attempt]);

  const retry = () => {
    forgetPdfDocument(sessionId, pdfFile.id);
    setAttempt((a) => a + 1);
  };

  // ---------- scale ----------
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setContainerWidth(el.clientWidth));
    observer.observe(el);
    setContainerWidth(el.clientWidth);
    return () => observer.disconnect();
  }, [doc]);

  const maxPageWidth = useMemo(() => Math.max(1, ...sizes.map((s) => s.width)), [sizes]);
  const fitScale = containerWidth ? Math.max(MIN_SCALE, (containerWidth - GUTTER * 2) / maxPageWidth) : 1;
  const scale = Math.round((zoom === "fit" ? fitScale : zoom) * 1000) / 1000;

  // Re-raster canvases only after the scale settles (dragging the splitter, zoom clicks).
  const [renderScale, setRenderScale] = useState(scale);
  useEffect(() => {
    const timer = window.setTimeout(() => setRenderScale(scale), 140);
    return () => window.clearTimeout(timer);
  }, [scale]);

  const zoomBy = (factor: number) =>
    setZoom((z) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, Math.round((z === "fit" ? fitScale : z) * factor * 100) / 100)));

  // ---------- which pages render (visible ±2) and which page is current ----------
  const registerPage = useCallback((page: number, el: HTMLDivElement | null) => {
    if (el) pageEls.current.set(page, el);
    else pageEls.current.delete(page);
  }, []);

  useEffect(() => {
    const root = scrollerRef.current;
    if (!root || !doc) return;
    const seen = new Set<number>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const page = Number((entry.target as HTMLElement).dataset.page);
          if (entry.isIntersecting) seen.add(page);
          else seen.delete(page);
        }
        setVisible(new Set(seen));
      },
      { root, rootMargin: "50% 0px" },
    );
    pageEls.current.forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, [doc, sizes.length]);

  const renderSet = useMemo(() => {
    const set = new Set<number>();
    const add = (p: number) => {
      for (let n = p - RENDER_RADIUS; n <= p + RENDER_RADIUS; n++) if (n >= 1 && n <= sizes.length) set.add(n);
    };
    visible.forEach(add);
    if (pending) add(pending.page);
    if (highlight) add(highlight.page);
    return set;
  }, [visible, pending, highlight, sizes.length]);

  const updateCurrentPage = useCallback(() => {
    const root = scrollerRef.current;
    if (!root) return;
    const probe = root.scrollTop + root.clientHeight * 0.5;
    let page = 1;
    pageEls.current.forEach((el, n) => {
      if (el.offsetTop <= probe && n > page) page = n;
    });
    setCurrentPage(page);
  }, []);

  useEffect(() => setPageInput(String(currentPage)), [currentPage]);

  const scrollToPage = useCallback(
    (page: number, smooth = !reducedMotion) => {
      const root = scrollerRef.current;
      const el = pageEls.current.get(page);
      if (!root || !el) return;
      root.scrollTo({ top: el.offsetTop - 16, behavior: smooth ? "smooth" : "auto" });
    },
    [reducedMotion],
  );

  // ---------- citation → passage ----------
  const locate = useCallback(
    (page: number, citation: Citation, nonce: number, scrollIntoView: boolean) => {
      const entry = textLayers.current.get(page);
      if (!entry) return false;
      const located = citation.quote ? locateInTextLayer(entry.layer, entry.pageEl, citation.quote) : null;
      if (!located) {
        setHighlight(null);
        setNotice(`Couldn't find the exact passage. Showing page ${page}.`);
        setAnnouncement(`Couldn't find the exact passage. Showing page ${page}.`);
        onLocate?.({ citation, found: false });
        return true;
      }
      setNotice(null);
      setHighlight({ page, quote: citation.quote, nonce, highlight: { rects: located.rects, nonce, method: located.match.method } });
      onLocate?.({ citation, found: true, method: located.match.method });
      setAnnouncement(`Highlighted the cited passage on page ${page}.`);
      const root = scrollerRef.current;
      if (scrollIntoView && root) {
        const top = entry.pageEl.offsetTop + located.rects[0].top;
        const bottom = entry.pageEl.offsetTop + located.rects[located.rects.length - 1].top + located.rects[located.rects.length - 1].height;
        const fits = top >= root.scrollTop + 8 && bottom <= root.scrollTop + root.clientHeight - 8;
        if (!fits) root.scrollTo({ top: top - root.clientHeight * 0.3, behavior: reducedMotion ? "auto" : "smooth" });
      }
      return true;
    },
    [onLocate, reducedMotion],
  );

  // A new target: go to its page, then locate once that page's text layer exists.
  useEffect(() => {
    if (!target) {
      setPending(null);
      setHighlight(null);
      setNotice(null);
      return;
    }
    if (!doc) return;
    const page = Math.min(Math.max(1, target.citation.page ?? 1), doc.numPages);
    setNotice(null);
    setHighlight(null);
    setPending({ page, citation: target.citation, nonce: target.nonce });
    // Wait a frame so the page box exists, then move.
    requestAnimationFrame(() => scrollToPage(page));
    if (textLayers.current.has(page)) {
      // Already rendered: locate now (after the scroll starts).
      requestAnimationFrame(() => {
        if (locate(page, target.citation, target.nonce, true)) setPending(null);
      });
    }
  }, [target, doc, scrollToPage, locate]);

  const onTextLayer = useCallback(
    (page: number, layer: HTMLDivElement | null, pageEl: HTMLDivElement | null) => {
      if (layer && pageEl) textLayers.current.set(page, { layer, pageEl });
      else textLayers.current.delete(page);
      if (!layer || !pageEl) return;
      const waiting = pendingRef.current;
      if (waiting && waiting.page === page) {
        pendingRef.current = null;
        setPending(null);
        locate(page, waiting.citation, waiting.nonce, true);
        return;
      }
      // Zoom changed the layout: re-measure the active highlight without replaying the sweep.
      const active = highlightRef.current;
      if (active && active.page === page) {
        const again = locateInTextLayer(layer, pageEl, active.quote);
        if (again) setHighlight({ ...active, highlight: { ...active.highlight, rects: again.rects } });
      }
    },
    [locate],
  );

  // ---------- keyboard (when the viewer has focus) ----------
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === "Escape" && (highlight || notice)) {
      e.preventDefault();
      onClearTarget();
      return;
    }
    const next = e.key === "j" || e.key === "J" || e.key === "PageDown";
    const prev = e.key === "k" || e.key === "K" || e.key === "PageUp";
    if (!next && !prev) return;
    e.preventDefault();
    scrollToPage(Math.min(sizes.length, Math.max(1, currentPage + (next ? 1 : -1))));
  };

  const jumpTo = () => {
    const n = Number.parseInt(pageInput, 10);
    if (Number.isFinite(n) && sizes.length) {
      const page = Math.min(sizes.length, Math.max(1, n));
      scrollToPage(page);
      setPageInput(String(page));
    } else {
      setPageInput(String(currentPage));
    }
  };

  return (
    <div className={cn("flex min-h-0 min-w-0 flex-col bg-paper", className)}>
      {/* Toolbar */}
      <div className="flex h-11 shrink-0 items-center gap-1 border-b border-rule pl-3 pr-2">
        <span className="min-w-0 flex-1 truncate text-sm text-ink-2" title={pdfFile.filename}>
          {pdfFile.filename}
        </span>
        <IconButton label="Zoom out" size="sm" onClick={() => zoomBy(1 / 1.2)} disabled={!doc || scale <= MIN_SCALE}>
          <Minus />
        </IconButton>
        <span className="w-11 text-center font-mono text-xs tabular-nums text-ink-2" aria-live="polite">
          {Math.round(scale * 100)}%
        </span>
        <IconButton label="Zoom in" size="sm" onClick={() => zoomBy(1.2)} disabled={!doc || scale >= MAX_SCALE}>
          <Plus />
        </IconButton>
        <Button
          variant="ghost"
          size="sm"
          aria-pressed={zoom === "fit"}
          className={cn(zoom === "fit" && "bg-surface-2 text-ink")}
          onClick={() => setZoom("fit")}
          disabled={!doc}
        >
          Fit width
        </Button>
        <span className="mx-1 h-4 w-px bg-rule" aria-hidden="true" />
        <label className="flex items-center gap-0.5 font-mono text-xs tabular-nums text-ink-2">
          <span aria-hidden="true">p.</span>
          <input
            aria-label={`Page, of ${sizes.length || "…"}`}
            value={pageInput}
            inputMode="numeric"
            disabled={!doc}
            onChange={(e) => setPageInput(e.target.value.replace(/[^0-9]/g, ""))}
            onFocus={(e) => e.target.select()}
            onBlur={jumpTo}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                jumpTo();
                scrollerRef.current?.focus();
              }
              if (e.key === "Escape") setPageInput(String(currentPage));
            }}
            className="h-7 w-7 rounded-sm border border-transparent bg-transparent px-0.5 text-center font-mono text-xs tabular-nums text-ink outline-none hover:border-rule-control focus-visible:border-ink"
          />
          <span>/ {sizes.length || "…"}</span>
        </label>
      </div>

      {/* Pages */}
      <div className="relative min-h-0 flex-1">
        <p className="sr-only" aria-live="polite">
          {announcement}
        </p>
        {notice ? (
          <p
            role="status"
            className="absolute left-3 top-3 z-10 max-w-[calc(100%-1.5rem)] rounded-md border border-rule bg-surface px-3 py-2 text-sm text-ink-2 shadow-overlay"
          >
            {notice}
          </p>
        ) : null}

        <div
          ref={scrollerRef}
          tabIndex={0}
          role="region"
          aria-label={`${pdfFile.filename}, page ${currentPage} of ${sizes.length || "…"}`}
          onKeyDown={onKeyDown}
          onScroll={updateCurrentPage}
          onPointerDown={(e) => {
            // A click on the page (not a drag-select in progress) clears the highlight.
            if ((highlight || notice) && e.button === 0) onClearTarget();
          }}
          className="absolute inset-0 overflow-auto outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ink"
        >
          {error ? (
            <div className="flex h-full flex-col items-start justify-center gap-3 px-8">
              <p className="text-base font-medium text-ink">Couldn&apos;t load this PDF</p>
              <p className="max-w-reading text-sm text-ink-2">{error}</p>
              <Button variant="secondary" onClick={retry}>
                <RotateCcw /> Retry
              </Button>
            </div>
          ) : !doc ? (
            showSkeleton ? (
              <div className="flex flex-col items-center gap-4 py-6" aria-label="Loading PDF">
                <Skeleton
                  className="rounded-none"
                  style={{ width: Math.max(240, containerWidth - GUTTER * 2), aspectRatio: "1 / 1.294" }}
                />
              </div>
            ) : null
          ) : (
            <div className="flex w-max min-w-full flex-col items-center gap-4 px-6 py-6">
              {sizes.map((size, i) => (
                <PdfPage
                  key={i + 1}
                  doc={doc}
                  pageNumber={i + 1}
                  baseWidth={size.width}
                  baseHeight={size.height}
                  scale={scale}
                  renderScale={renderScale}
                  shouldRender={renderSet.has(i + 1)}
                  highlight={highlight && highlight.page === i + 1 ? highlight.highlight : null}
                  registerPage={registerPage}
                  onTextLayer={onTextLayer}
                />
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
