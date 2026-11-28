"use client";

import { useState } from "react";
import { CitationMarker } from "@/components/CitationMarker";
import { Highlight } from "@/components/ui/highlight";
import { PageRef } from "@/components/ui/page-ref";
import type { Citation } from "@/lib/api";
import { cn } from "@/lib/utils";

const CITATION: Citation = {
  n: 1,
  document_id: 0,
  filename: "Annual report 2025.pdf",
  page: 12,
  chunk_id: 0,
  quote: "Leakage fell to 9.1 percent of total supply in 2025, down from 13.8 percent two years earlier.",
};

/**
 * A static "document page" for the sign-in screen: one cited passage, the way an
 * answer's [1] lands in Briefly. The highlight sweeps once on load (instant under
 * reduced motion); clicking the marker plays it again.
 *
 * `--page-pad` is the page's inner text edge; the headline uses it for optical alignment.
 */
export function DocumentPreview({ className }: { className?: string }) {
  const [replay, setReplay] = useState(0);

  return (
    <figure
      aria-label="Example: a cited passage on page 12 of a report"
      className={cn("rounded-lg border border-rule bg-surface pb-6 pt-5 [padding-inline:var(--page-pad)]", className)}
    >
      {/* Running head */}
      <div className="mb-6 flex items-baseline justify-between gap-4 border-b border-rule pb-3 text-xs text-ink-3">
        <span>Harbour Water Authority</span>
        <span className="shrink-0 tabular-nums">Annual report 2025</span>
      </div>

      <div className="grid grid-cols-[minmax(0,1fr)_3.5rem] gap-x-5 font-serif text-base text-ink sm:gap-x-6 lg:text-md">
        <p className="mb-2 font-medium">4.2 Network losses</p>
        <span aria-hidden="true" />

        <p className="mb-4">
          Demand across the northern district rose 6.4 percent, driven by new residential connections in Harbour
          Point and Elm Vale. Peak use was recorded on 18 July, at 212 megalitres.
        </p>
        <span aria-hidden="true" />

        <p>
          <Highlight key={replay}>
            Leakage fell to 9.1 percent of total supply in 2025, down from 13.8 percent two years earlier.
          </Highlight>{" "}
          The reduction follows the replacement of 41 kilometres of cast-iron mains, and the board expects a further
          fall once pressure management reaches the eastern zones.
        </p>
        {/* Margin note, aligned with the first line of the cited sentence */}
        <div className="flex flex-col items-start gap-1 pt-0.5 lg:pt-1">
          <CitationMarker n={1} citation={CITATION} onCite={() => setReplay((r) => r + 1)} />
          <PageRef page={12} />
        </div>
      </div>

      <figcaption className="mt-6 flex justify-end font-mono text-xs tabular-nums text-ink-3">12</figcaption>
    </figure>
  );
}
