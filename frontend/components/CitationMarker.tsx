"use client";

import type { Citation } from "@/lib/api";

interface CitationMarkerProps {
  n: number;
  citation: Citation;
  onCite?: (citation: Citation) => void;
}

/** Inline [n] marker in an answer; clicking it reports the citation to the caller. */
export function CitationMarker({ n, citation, onCite }: CitationMarkerProps) {
  const where = citation.page ? `${citation.filename}, p. ${citation.page}` : citation.filename;
  return (
    <button
      type="button"
      onClick={() => onCite?.(citation)}
      title={where}
      aria-label={`Source ${n}: ${where}`}
      className="mx-0.5 inline-flex items-center rounded bg-blue-500/15 px-1 align-super text-[10px] font-semibold leading-4 text-blue-300 transition-colors hover:bg-blue-500/30 hover:text-blue-200 focus:outline-none focus-visible:ring-1 focus-visible:ring-blue-400"
    >
      [{n}]
    </button>
  );
}
