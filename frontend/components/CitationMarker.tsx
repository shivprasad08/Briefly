"use client";

import type { Citation } from "@/lib/api";
import { cn, focusRing } from "@/lib/utils";
import { PageRef } from "@/components/ui/page-ref";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

interface CitationMarkerProps {
  n: number;
  citation: Citation;
  onCite?: (citation: Citation) => void;
}

/**
 * Inline [n] marker in an answer. Evidence colour (highlighter yellow), mono
 * number, 4px radius. Clicking reports the citation to the caller.
 */
export function CitationMarker({ n, citation, onCite }: CitationMarkerProps) {
  const label = citation.page ? `Source ${n}, page ${citation.page}` : `Source ${n}`;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={() => onCite?.(citation)}
          aria-label={label}
          className={cn(
            "mx-[1px] inline-flex h-[18px] items-center rounded-sm border-b border-transparent bg-mark px-1",
            "align-[1px] font-mono text-xs font-medium tabular-nums leading-none text-mark-ink",
            "transition-colors duration-1 ease-standard",
            "hover:border-mark-strong active:bg-mark-strong/40",
            focusRing,
          )}
        >
          [{n}]
        </button>
      </TooltipTrigger>
      <TooltipContent side="top">
        <span className="max-w-[16rem] truncate text-ink">{citation.filename}</span>
        {citation.page ? <PageRef page={citation.page} /> : null}
      </TooltipContent>
    </Tooltip>
  );
}
