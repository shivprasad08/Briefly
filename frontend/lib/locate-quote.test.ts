import { describe, expect, it } from "vitest";

import fixture from "./__fixtures__/rop-textlayer.json";
import {
  locateQuote,
  longestCommonSubstring,
  mergeLineRects,
  normalizeForMatch,
  rangeToNodePositions,
  type TextLayerIndex,
} from "./locate-quote";

type Item = { str: string; hasEOL: boolean };

/** Join pdf.js text items the way the DOM adapter does (each hasEOL → "\n"). */
const pageText = (items: Item[]) => items.map((i) => i.str + (i.hasEOL ? "\n" : "")).join("");
const page1 = pageText((fixture as Record<string, Item[]>)["1"]);
const page12 = pageText((fixture as Record<string, Item[]>)["12"]);

// Real quotes from the backend (pypdf text) for "Early detection of retinopathy of prematurity…".
const QUOTE_P1 =
  "Findings: The proposed CNN-LSTM-Attention model achieved an AUC of 73%, significantly outperforming \ntraditional methods, which yielded an AUC of 63%.";
const QUOTE_P12 =
  "The model demonstrated an Area Under the Curve \n(AUC) of 73 %, indicating a promising predictive ability to detect infants \nat risk for ROP.";

const squash = (s: string) => normalizeForMatch(s).text;

describe("normalizeForMatch", () => {
  it("collapses whitespace and line breaks to single spaces", () => {
    expect(squash("a  b\n\n c\t d ")).toBe("a b c d");
  });

  it("expands ligatures", () => {
    expect(squash("ﬁnal eﬀect oﬃce")).toBe("final effect office");
  });

  it("joins a hyphen at a line break and drops soft hyphens", () => {
    expect(squash("predic-\ntive")).toBe("predictive");
    expect(squash("predic­tive")).toBe("predictive");
    // A hyphen that is not at a line break stays.
    expect(squash("CNN-LSTM")).toBe("CNN-LSTM");
  });

  it("removes control characters and composes to NFC", () => {
    expect(squash("bud\u0000get\u0001")).toBe("budget");
    expect(squash("José")).toBe("José");
  });

  it("keeps a map back to original offsets", () => {
    const n = normalizeForMatch("ab\n\ncd");
    expect(n.text).toBe("ab cd");
    expect(n.map).toEqual([0, 1, 2, 4, 5]);
  });
});

describe("locateQuote: real fixtures (pdf.js text layer vs backend quote)", () => {
  it("finds the p. 1 quote whose line wrap is ' \\n' in the quote and '\\n' in the text layer", () => {
    const m = locateQuote(page1, QUOTE_P1);
    expect(m).not.toBeNull();
    expect(m!.method).toBe("exact");
    const found = page1.slice(m!.start, m!.end);
    expect(found.startsWith("Findings: The proposed CNN-LSTM-Attention")).toBe(true);
    expect(found.endsWith("an AUC of 63%.")).toBe(true);
  });

  it("finds the p. 12 quote across two line breaks", () => {
    const m = locateQuote(page12, QUOTE_P12);
    expect(m).not.toBeNull();
    expect(["exact", "exact-nospace"]).toContain(m!.method);
    const found = page12.slice(m!.start, m!.end);
    expect(found.startsWith("The model demonstrated an Area Under the Curve")).toBe(true);
    expect(found.endsWith("at risk for ROP.")).toBe(true);
  });

  it("does not find the p. 12 quote on p. 1 (page-only fallback)", () => {
    expect(locateQuote(page1, QUOTE_P12)).toBeNull();
  });
});

describe("locateQuote: extraction differences", () => {
  it("matches a ligature in the text layer against plain letters in the quote", () => {
    const text = "The classiﬁer was trained on 2,000 images.\nIt reached high speciﬁcity.";
    const m = locateQuote(text, "The classifier was trained on 2,000 images. It reached high specificity.");
    expect(m?.method).toBe("exact");
    expect(text.slice(m!.start, m!.end)).toBe(text.trimEnd());
  });

  it("matches across a hyphenated line break", () => {
    const text = "Results show a promising predic-\ntive ability for early screening.";
    const m = locateQuote(text, "a promising predictive ability for early screening");
    expect(m?.method).toBe("exact");
    expect(text.slice(m!.start, m!.end)).toBe("a promising predic-\ntive ability for early screening");
  });

  it("tolerates extra and missing spaces", () => {
    const text = "an AUC of 73%, indicating   a promising result";
    expect(locateQuote(text, "an  AUC of 73 %,\nindicating a promising")?.method).toBe("exact-nospace");
  });

  it("falls back to the longest common substring (≥ 40 chars) when the ends differ", () => {
    const text = "Earlier work. The proposed model achieved strong agreement with expert graders on every test set. Later.";
    const quote = "Notably, the proposed model achieved strong agreement with expert graders on every test set [3]";
    const m = locateQuote(text, quote);
    expect(m?.method).toBe("lcs");
    expect(m!.matchedChars).toBeGreaterThanOrEqual(40);
    expect(text.slice(m!.start, m!.end)).toContain("model achieved strong agreement with expert graders");
  });

  it("returns null when nothing usable matches (no-match fallback)", () => {
    expect(locateQuote("A page about something else entirely.", "The model demonstrated an AUC of 73%")).toBeNull();
    // A short overlap below the 40-char floor is not a match.
    expect(locateQuote("x".repeat(10) + " the model demonstrated " + "y".repeat(10), "the model demonstrated an unrelated finding about cats")).toBeNull();
  });

  it("returns null for empty input", () => {
    expect(locateQuote("", "quote")).toBeNull();
    expect(locateQuote("page", "  \n ")).toBeNull();
  });
});

describe("helpers", () => {
  it("longestCommonSubstring finds the longest run", () => {
    expect(longestCommonSubstring("xxabcdyy", "zzabcdq")).toEqual({ aStart: 2, bStart: 2, length: 4 });
  });

  it("maps joined-text offsets to text-node positions, skipping <br> gaps", () => {
    // "Hello" <br> "world": joined "Hello\nworld"
    const index: TextLayerIndex<string> = {
      text: "Hello\nworld",
      slices: [
        { node: "A", start: 0, end: 5 },
        { node: "B", start: 6, end: 11 },
      ],
    };
    expect(rangeToNodePositions(index, 2, 9)).toEqual({ start: { node: "A", offset: 2 }, end: { node: "B", offset: 3 } });
    expect(rangeToNodePositions(index, 5, 11)).toEqual({ start: { node: "B", offset: 0 }, end: { node: "B", offset: 5 } });
  });

  it("merges client rects into one rect per line, relative to the page", () => {
    const lines = mergeLineRects(
      [
        { left: 110, top: 210, width: 50, height: 12 },
        { left: 160, top: 211, width: 40, height: 11 },
        { left: 110, top: 226, width: 70, height: 12 },
        { left: 0, top: 0, width: 0, height: 0 },
      ],
      { left: 100, top: 200 },
    );
    expect(lines).toEqual([
      { left: 10, top: 10, width: 90, height: 12 },
      { left: 10, top: 26, width: 70, height: 12 },
    ]);
  });
});
