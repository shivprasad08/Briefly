"use client";

import { memo, useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import type { Rect } from "@/lib/locate-quote";
import { loadPdfjs } from "@/lib/pdf";

export interface PageHighlight {
  rects: Rect[];
  /** Changes for every new citation so the sweep replays. */
  nonce: number;
  /** How the quote was matched (exact, exact-nospace, lcs); exposed as data-match. */
  method?: string;
}

interface PdfPageProps {
  doc: PDFDocumentProxy;
  pageNumber: number;
  /** Page size at scale 1 (PDF points). */
  baseWidth: number;
  baseHeight: number;
  /** Layout scale: sizes the box and the text layer immediately. */
  scale: number;
  /** Raster scale: the canvas is re-rendered when this settles. */
  renderScale: number;
  /** Inside the render window (visible ±2). Outside it the page is an empty, correctly sized box. */
  shouldRender: boolean;
  highlight: PageHighlight | null;
  registerPage: (page: number, el: HTMLDivElement | null) => void;
  onTextLayer: (page: number, textLayer: HTMLDivElement | null, pageEl: HTMLDivElement | null) => void;
}

const isCancelled = (error: unknown) =>
  (error as { name?: string } | null)?.name === "RenderingCancelledException" ||
  (error as { name?: string } | null)?.name === "AbortException";

/** One PDF page: canvas + pdf.js text layer + highlight overlay, on --surface with a hairline rule. */
export const PdfPage = memo(function PdfPage({
  doc,
  pageNumber,
  baseWidth,
  baseHeight,
  scale,
  renderScale,
  shouldRender,
  highlight,
  registerPage,
  onTextLayer,
}: PdfPageProps) {
  const pageRef = useRef<HTMLDivElement>(null);
  // React owns this box; the finished canvas from pdf.js is swapped into it.
  const canvasBoxRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const [rendered, setRendered] = useState(false);
  // The last canvas render. A new one waits for it to settle: overlapping renders of
  // one page can leave the newer bitmap blank when the older one is cancelled.
  const lastTask = useRef<RenderTask | null>(null);

  useEffect(() => {
    registerPage(pageNumber, pageRef.current);
    return () => registerPage(pageNumber, null);
  }, [pageNumber, registerPage]);

  // Canvas: rendered at renderScale (debounced by the viewer) and device pixel ratio.
  useEffect(() => {
    const box = canvasBoxRef.current;
    if (!box) return;
    if (!shouldRender) {
      box.replaceChildren(); // free the bitmap outside the render window
      setRendered(false);
      return;
    }
    let cancelled = false;
    let task: RenderTask | null = null;
    const state = (v: string) => pageRef.current?.setAttribute("data-render", v);
    state(`rendering@${renderScale}`);
    (async () => {
      const previous = lastTask.current;
      if (previous) {
        previous.cancel();
        await previous.promise.catch(() => undefined);
      }
      if (cancelled) return;
      const page = await doc.getPage(pageNumber);
      if (cancelled) return;
      const viewport = page.getViewport({ scale: renderScale });
      const ratio = window.devicePixelRatio || 1;
      const next = document.createElement("canvas");
      next.width = Math.floor(viewport.width * ratio);
      next.height = Math.floor(viewport.height * ratio);
      task = lastTask.current = page.render({
        canvas: next,
        viewport,
        transform: ratio !== 1 ? [ratio, 0, 0, ratio, 0, 0] : undefined,
      });
      await task.promise;
      if (lastTask.current === task) lastTask.current = null;
      if (cancelled) return;
      // Swap in the finished canvas in one step (no pixel copy), so zooming never flashes blank.
      next.setAttribute("aria-hidden", "true");
      next.className = "absolute inset-0 h-full w-full";
      box.replaceChildren(next);
      state(`done@${renderScale}`);
      setRendered(true);
    })().catch((error) => {
      state(isCancelled(error) ? `cancelled@${renderScale}` : `error@${renderScale}:${String(error).slice(0, 80)}`);
      if (!isCancelled(error)) console.warn(`Page ${pageNumber} failed to render`, error);
    });
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [doc, pageNumber, renderScale, shouldRender]);

  // Text layer: built once per render window entry at scale 1; it follows the layout
  // scale through the --total-scale-factor CSS variable without re-rendering.
  useEffect(() => {
    const container = textRef.current;
    if (!container) return;
    if (!shouldRender) {
      container.replaceChildren();
      onTextLayer(pageNumber, null, null);
      return;
    }
    let cancelled = false;
    let layer: { cancel: () => unknown } | null = null;
    (async () => {
      const [lib, page] = await Promise.all([loadPdfjs(), doc.getPage(pageNumber)]);
      const textContent = await page.getTextContent();
      if (cancelled) return;
      container.replaceChildren();
      const textLayer = new lib.TextLayer({ textContentSource: textContent, container, viewport: page.getViewport({ scale: 1 }) });
      layer = textLayer;
      await textLayer.render();
      if (cancelled) return;
      // TextLayer sized the container in calc(var(--total-scale-factor) * …); keep it filling the page.
      container.style.width = "100%";
      container.style.height = "100%";
      onTextLayer(pageNumber, container, pageRef.current);
    })().catch((error) => {
      if (!isCancelled(error)) console.warn(`Page ${pageNumber} text layer failed`, error);
    });
    return () => {
      cancelled = true;
      layer?.cancel();
    };
  }, [doc, pageNumber, shouldRender, onTextLayer]);

  // Rects are measured in layout pixels; re-measure after a zoom.
  useEffect(() => {
    if (!shouldRender || !textRef.current?.childElementCount) return;
    const frame = requestAnimationFrame(() => onTextLayer(pageNumber, textRef.current, pageRef.current));
    return () => cancelAnimationFrame(frame);
  }, [scale, shouldRender, pageNumber, onTextLayer]);

  const width = Math.round(baseWidth * scale);
  const height = Math.round(baseHeight * scale);

  return (
    <div
      ref={pageRef}
      data-page={pageNumber}
      role="img"
      aria-label={`Page ${pageNumber}`}
      className="pdf-page relative shrink-0 bg-surface outline outline-1 outline-rule"
      style={{ width, height, ["--total-scale-factor" as string]: scale }}
    >
      <div ref={canvasBoxRef} aria-hidden="true" className="absolute inset-0" style={{ opacity: rendered ? 1 : 0 }} />
      {highlight ? (
        <div aria-hidden="true" data-match={highlight.method} className="pointer-events-none absolute inset-0 z-[1]">
          {highlight.rects.map((r, i) => (
            <span
              key={`${highlight.nonce}-${i}`}
              className="pdf-mark-line mark-fill mark-sweep"
              style={{
                left: r.left - 1,
                top: r.top - 1,
                width: r.width + 2,
                height: r.height + 2,
                animationDelay: `${i * 140}ms`,
              }}
            />
          ))}
        </div>
      ) : null}
      <div ref={textRef} className="textLayer" />
    </div>
  );
});
