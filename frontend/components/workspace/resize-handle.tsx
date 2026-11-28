"use client";

import { useRef } from "react";
import { cn } from "@/lib/utils";

interface ResizeHandleProps {
  /** Width of the panel to the handle's right, in px. */
  value: number;
  min: number;
  max: number;
  onChange: (width: number) => void;
  label: string;
  className?: string;
}

/**
 * A 1px rule between two panes that resizes the right-hand pane.
 * Drag with a pointer, or focus it and use ←/→ (Shift for larger steps), Home/End.
 */
export function ResizeHandle({ value, min, max, onChange, label, className }: ResizeHandleProps) {
  const start = useRef<{ x: number; width: number } | null>(null);
  const clamp = (w: number) => Math.round(Math.min(max, Math.max(min, w)));

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        start.current = { x: e.clientX, width: value };
      }}
      onPointerMove={(e) => {
        if (!start.current) return;
        onChange(clamp(start.current.width - (e.clientX - start.current.x)));
      }}
      onPointerUp={(e) => {
        start.current = null;
        e.currentTarget.releasePointerCapture(e.pointerId);
      }}
      onKeyDown={(e) => {
        const step = e.shiftKey ? 40 : 8;
        if (e.key === "ArrowLeft") onChange(clamp(value + step));
        else if (e.key === "ArrowRight") onChange(clamp(value - step));
        else if (e.key === "Home") onChange(max);
        else if (e.key === "End") onChange(min);
        else return;
        e.preventDefault();
      }}
      className={cn(
        "group relative z-10 w-px shrink-0 cursor-col-resize touch-none bg-rule outline-none",
        "hover:bg-ink-3 focus-visible:bg-ink active:bg-ink",
        className,
      )}
    >
      {/* Wider invisible hit area */}
      <span className="absolute inset-y-0 -left-1 -right-1" aria-hidden="true" />
    </div>
  );
}
