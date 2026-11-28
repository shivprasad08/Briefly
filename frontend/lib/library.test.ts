import { describe, expect, it } from "vitest";
import {
  formatPdfCount,
  formatRelativeDate,
  isPdf,
  matchesQuery,
  notebookNameFromFile,
} from "./library";

const now = new Date(2026, 10, 28, 15, 0, 0); // 28 Nov 2026, 15:00 local

describe("formatRelativeDate", () => {
  it("says just now under a minute", () => {
    expect(formatRelativeDate(new Date(2026, 10, 28, 14, 59, 30), now)).toBe("Just now");
  });
  it("uses minutes under an hour", () => {
    expect(formatRelativeDate(new Date(2026, 10, 28, 14, 48), now)).toBe("12m ago");
  });
  it("uses hours earlier today", () => {
    expect(formatRelativeDate(new Date(2026, 10, 28, 13, 0), now)).toBe("2h ago");
  });
  it("says yesterday for the previous calendar day", () => {
    expect(formatRelativeDate(new Date(2026, 10, 27, 23, 30), now)).toBe("Yesterday");
  });
  it("uses day and month this year", () => {
    expect(formatRelativeDate(new Date(2026, 10, 12, 9, 0), now)).toBe("12 Nov");
  });
  it("adds the year for other years", () => {
    expect(formatRelativeDate(new Date(2025, 10, 12, 9, 0), now)).toBe("12 Nov 2025");
  });
});

describe("formatPdfCount", () => {
  it("pluralises", () => {
    expect(formatPdfCount(0)).toBe("0 PDFs");
    expect(formatPdfCount(1)).toBe("1 PDF");
    expect(formatPdfCount(3)).toBe("3 PDFs");
  });
});

describe("matchesQuery", () => {
  const item = { name: "Annual report 2025", last_question: "When was the budget approved?" };
  it("matches everything for an empty query", () => {
    expect(matchesQuery(item, "  ")).toBe(true);
  });
  it("matches the title and the last question, case-insensitively", () => {
    expect(matchesQuery(item, "ANNUAL")).toBe(true);
    expect(matchesQuery(item, "budget")).toBe(true);
  });
  it("needs every word to match somewhere", () => {
    expect(matchesQuery(item, "report budget")).toBe(true);
    expect(matchesQuery(item, "report invoice")).toBe(false);
  });
  it("handles notebooks with no question", () => {
    expect(matchesQuery({ name: "Lease", last_question: null }, "lease")).toBe(true);
  });
});

describe("notebookNameFromFile", () => {
  it("drops the .pdf extension", () => {
    expect(notebookNameFromFile("Q3 board minutes.PDF")).toBe("Q3 board minutes");
  });
  it("falls back for empty names", () => {
    expect(notebookNameFromFile(".pdf")).toBe("Untitled notebook");
  });
});

describe("isPdf", () => {
  it("accepts by type or extension", () => {
    expect(isPdf({ name: "a.pdf", type: "" })).toBe(true);
    expect(isPdf({ name: "a", type: "application/pdf" })).toBe(true);
    expect(isPdf({ name: "a.docx", type: "application/msword" })).toBe(false);
  });
});
