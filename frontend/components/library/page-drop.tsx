"use client";

import * as React from "react";

const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files");

/**
 * Accept files dropped anywhere on the page. Returns whether files are being dragged
 * over the window. A drop already handled by an inner drop zone (defaultPrevented)
 * is left alone.
 */
export function usePageDrop(onFiles: (files: File[]) => void, enabled = true): boolean {
  const [dragging, setDragging] = React.useState(false);
  const depth = React.useRef(0);
  const handler = React.useRef(onFiles);
  handler.current = onFiles;

  React.useEffect(() => {
    if (!enabled) return;
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth.current += 1;
      setDragging(true);
    };
    const over = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      // Required for the drop to be allowed (and to stop the browser opening the PDF).
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    };
    const leave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth.current = Math.max(0, depth.current - 1);
      if (depth.current === 0) setDragging(false);
    };
    const drop = (e: DragEvent) => {
      depth.current = 0;
      setDragging(false);
      if (!hasFiles(e)) return;
      const handled = e.defaultPrevented;
      e.preventDefault();
      if (!handled) handler.current(Array.from(e.dataTransfer?.files ?? []));
    };
    const end = () => {
      depth.current = 0;
      setDragging(false);
    };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragover", over);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", drop);
    window.addEventListener("dragend", end);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragover", over);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", drop);
      window.removeEventListener("dragend", end);
    };
  }, [enabled]);

  return dragging;
}

/** Full-page drop indicator: a dashed hairline on paper. No blur, no tint. */
export function PageDropIndicator({ visible }: { visible: boolean }) {
  if (!visible) return null;
  return (
    <div aria-hidden="true" className="pointer-events-none fixed inset-0 z-40 animate-fade-in bg-paper p-4">
      <div className="flex h-full items-center justify-center rounded-lg border border-dashed border-rule-control">
        <p className="text-md font-medium text-ink">Drop to create a notebook</p>
      </div>
    </div>
  );
}
