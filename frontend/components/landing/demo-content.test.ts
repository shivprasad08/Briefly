import { describe, expect, it } from "vitest";
import {
  DEMO_ANSWER,
  DEMO_ANSWER_TEXT,
  DEMO_CITATIONS,
  DEMO_PAGES,
  DEMO_TOKENS,
  markerToken,
  streamedText,
} from "./demo-content";

describe("landing demo content", () => {
  it("cites each passage word for word, on its page", () => {
    DEMO_CITATIONS.forEach((c, i) => {
      expect(c.page).toBe(DEMO_PAGES[i].page);
      expect(c.quote).toBe(DEMO_PAGES[i].passage);
    });
  });

  it("shows the markers in order, page 4 before page 9", () => {
    const m1 = markerToken(1);
    const m2 = markerToken(2);
    expect(m1).toBeGreaterThan(0);
    expect(m2).toBeGreaterThan(m1);
    expect(DEMO_CITATIONS.map((c) => c.page)).toEqual([4, 9]);
  });

  it("never streams a half-open bold run", () => {
    for (let n = 0; n <= DEMO_TOKENS.length; n++) {
      expect((streamedText(n).match(/\*\*/g) ?? []).length % 2).toBe(0);
    }
    expect(streamedText(DEMO_TOKENS.length)).toBe(DEMO_ANSWER);
  });

  it("gives screen readers the answer without markdown or bare markers", () => {
    expect(DEMO_ANSWER_TEXT).not.toMatch(/\*\*|\[\d\]/);
    expect(DEMO_ANSWER_TEXT).toContain("page 4");
    expect(DEMO_ANSWER_TEXT).toContain("page 9");
  });
});
