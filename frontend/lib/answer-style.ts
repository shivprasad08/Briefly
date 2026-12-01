import { cn, focusRing } from "./utils";

/**
 * Answer prose and citation marker styles, shared by the live components
 * (MarkdownContent, CitationMarker) and by static markup that must match them
 * exactly (the landing demo before it hydrates). Plain module: usable from
 * server components.
 */

/** Answers read like a document: Newsreader 16/26, ink on paper, reading width. */
export const answerProseClass =
  "max-w-reading font-serif text-md text-ink [&>*:first-child]:mt-0 [&>*:last-child]:mb-0";

/** Paragraph spacing inside an answer. */
export const answerParagraphClass = "my-3";

/** The inline [n] marker: evidence colour, mono number, 4px radius. */
export function citationMarkerClass(active: boolean) {
  return cn(
    "mx-[1px] inline-flex h-[18px] items-center rounded-sm border-b px-1 align-[1px]",
    "font-mono text-xs font-medium tabular-nums leading-none text-mark-ink",
    "transition-colors duration-1 ease-standard",
    active
      ? "border-mark-strong bg-mark-strong/40"
      : "border-transparent bg-mark hover:border-mark-strong active:bg-mark-strong/40",
    focusRing,
  );
}
