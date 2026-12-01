import type { Citation } from "@/lib/api";

/**
 * Fictional sample for the landing demo: an invented ferry operator's service
 * review. Every quote below appears word for word on its page, and the answer
 * says nothing the two passages don't.
 */
export const DEMO_FILE = "Service review 2025.pdf";
export const DEMO_PAGE_COUNT = 14;

export interface DemoPage {
  page: number;
  heading: string;
  /** Text before the cited passage (its own paragraph). */
  lead: string;
  /** The cited passage, then the rest of its paragraph. */
  passage: string;
  after: string;
}

export const DEMO_PAGES: DemoPage[] = [
  {
    page: 4,
    heading: "3.1 Ridership",
    lead:
      "Boardings for the year came to 1.84 million across both routes. Weekend and holiday crossings held close to the year before, helped by the longer summer timetable.",
    passage:
      "Weekday boardings before 9 a.m. fell 12 percent after the March timetable change moved the first sailing from 6:40 to 7:15.",
    after: "Most of the loss was on the Northpoint route, where commuters have the fewest alternatives.",
  },
  {
    page: 9,
    heading: "6.2 Fleet and timetable",
    lead:
      "The second vessel was withdrawn in February for a planned mid-life refit, with new engines and a rebuilt car deck. Its absence is the main reason the early sailing was moved.",
    passage:
      "With the vessel back in service from April, the review recommends restoring the 6:40 sailing and expects most of the lost morning trips to return within a year.",
    after: "Costs are set out in Appendix B.",
  },
];

export const DEMO_QUESTION = "Why did morning ridership drop?";

export const DEMO_CITATIONS: Citation[] = DEMO_PAGES.map((p, i) => ({
  n: i + 1,
  document_id: 0,
  filename: DEMO_FILE,
  page: p.page,
  chunk_id: i,
  quote: p.passage,
}));

export const DEMO_ANSWER =
  "Weekday boardings before 9 a.m. fell **12 percent** after the March timetable moved the first sailing from 6:40 to 7:15 [1]. " +
  "The change was made while the second vessel was away for a refit, and the review recommends restoring the 6:40 sailing once it returns in April [2].";

/** The answer as plain text (for screen readers while the visual copy streams). */
export const DEMO_ANSWER_TEXT = DEMO_ANSWER.replace(/\*\*/g, "")
  .replace(/ \[1\]/, " (source 1, page 4)")
  .replace(/ \[2\]/, " (source 2, page 9)");

/** Words of the answer, streamed one at a time. A token "[n]." carries its marker. */
export const DEMO_TOKENS = DEMO_ANSWER.split(" ");

/** Index of the token that first shows marker n. */
export const markerToken = (n: number) => DEMO_TOKENS.findIndex((t) => t.startsWith(`[${n}]`));

/** Streamed prefix that never leaves a half-open bold run (keeps markdown stable). */
export function streamedText(count: number): string {
  const text = DEMO_TOKENS.slice(0, count).join(" ");
  const opens = (text.match(/\*\*/g) ?? []).length;
  return opens % 2 === 1 ? `${text}**` : text;
}
