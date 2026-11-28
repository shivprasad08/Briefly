/** Pure helpers for the library (/dashboard): dates, search and names. */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

function startOfDay(date: Date): number {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/**
 * Short relative date for a list row: "Just now", "5m ago", "2h ago", "Yesterday",
 * "12 Nov", or "12 Nov 2025" outside the current year.
 */
export function formatRelativeDate(date: Date, now: Date = new Date()): string {
  const diff = now.getTime() - date.getTime();
  if (diff < MINUTE) return "Just now";
  const sameDay = startOfDay(date) === startOfDay(now);
  if (diff < HOUR) return `${Math.floor(diff / MINUTE)}m ago`;
  if (sameDay) return `${Math.floor(diff / HOUR)}h ago`;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (startOfDay(date) === startOfDay(yesterday)) return "Yesterday";
  const options: Intl.DateTimeFormatOptions = { day: "numeric", month: "short" };
  if (date.getFullYear() !== now.getFullYear()) options.year = "numeric";
  return date.toLocaleDateString("en-GB", options);
}

/** Full date and time for the tooltip and the accessible name: "28 Nov 2026, 14:05". */
export function formatFullDate(date: Date): string {
  return date.toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** "1 PDF", "3 PDFs", "0 PDFs". */
export function formatPdfCount(count: number): string {
  return `${count} ${count === 1 ? "PDF" : "PDFs"}`;
}

export interface Searchable {
  name: string;
  last_question: string | null;
}

/** Every word of the query must appear in the title or the last question (case-insensitive). */
export function matchesQuery(item: Searchable, query: string): boolean {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return true;
  const haystack = `${item.name}\n${item.last_question ?? ""}`.toLowerCase();
  return terms.every((term) => haystack.includes(term));
}

export const UNTITLED_NOTEBOOK = "Untitled notebook";
const MAX_NAME = 120;

/** Notebook name from a dropped file: the filename without ".pdf". */
export function notebookNameFromFile(filename: string): string {
  const base = filename.replace(/\.pdf$/i, "").replace(/\s+/g, " ").trim();
  return (base || UNTITLED_NOTEBOOK).slice(0, MAX_NAME).trim();
}

export function isPdf(file: { name: string; type: string }): boolean {
  return file.type === "application/pdf" || /\.pdf$/i.test(file.name);
}
