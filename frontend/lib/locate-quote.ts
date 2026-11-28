/**
 * Find a citation's quote inside a PDF page's text layer.
 *
 * The backend's quote comes from pypdf text (sanitised: NFC, ligatures expanded);
 * the browser's text comes from pdf.js. They break lines, space punctuation and
 * encode glyphs differently, so both are normalised the same way before matching,
 * with an index map back to the original text so the match can be highlighted.
 *
 * Pure functions first (unit tested), then a small DOM adapter for the text layer.
 */

// ---------------------------------------------------------------------------
// Normalisation
// ---------------------------------------------------------------------------

const LIGATURES: Record<string, string> = {
  "ﬀ": "ff",
  "ﬁ": "fi",
  "ﬂ": "fl",
  "ﬃ": "ffi",
  "ﬄ": "ffl",
  "ﬅ": "st",
  "ﬆ": "st",
};

// Typographic variants that extractors disagree on.
const EQUIVALENTS: Record<string, string> = {
  "‘": "'", "’": "'", "‚": "'", "‛": "'",
  "“": '"', "”": '"', "„": '"',
  "‐": "-", "‑": "-", "−": "-",
};

const SOFT_HYPHEN = "­";
const isWhitespace = (ch: string) => /\s/u.test(ch); // includes \n, \t, NBSP, thin spaces
const isLineBreak = (ch: string) => ch === "\n" || ch === "\r" || ch === " " || ch === " ";
const isControl = (ch: string) => /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f﻿]/u.test(ch);
const isCombining = (ch: string) => /\p{M}/u.test(ch);
const isLetter = (ch: string | undefined) => !!ch && /\p{L}/u.test(ch);

export interface NormalizedText {
  /** Normalised text. */
  text: string;
  /** map[i] = index in the original string of normalised character i. */
  map: number[];
}

/**
 * NFC; expand ligatures; drop soft hyphens and control characters; join a hyphen
 * that ends a line ("predic-\ntive" → "predictive"); collapse whitespace to one space.
 */
export function normalizeForMatch(input: string): NormalizedText {
  const out: string[] = [];
  const map: number[] = [];
  let pendingSpace = -1; // original index where the current whitespace run started
  let runHasBreak = false;

  const emit = (ch: string, origin: number) => {
    out.push(ch);
    map.push(origin);
  };

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];

    if (ch === SOFT_HYPHEN || isControl(ch)) continue;

    if (isWhitespace(ch)) {
      if (pendingSpace < 0) {
        pendingSpace = i;
        runHasBreak = false;
      }
      if (isLineBreak(ch)) runHasBreak = true;
      continue;
    }

    if (pendingSpace >= 0) {
      const last = out[out.length - 1];
      const beforeLast = out[out.length - 2];
      if (runHasBreak && last === "-" && isLetter(beforeLast) && isLetter(ch)) {
        // Hyphenated line break: drop the hyphen and the break.
        out.pop();
        map.pop();
      } else if (out.length > 0) {
        emit(" ", pendingSpace);
      }
      pendingSpace = -1;
    }

    if (isCombining(ch) && out.length > 0) {
      const composed = (out[out.length - 1] + ch).normalize("NFC");
      if (composed.length === 1) {
        out[out.length - 1] = composed;
        continue;
      }
    }

    const expanded = LIGATURES[ch] ?? EQUIVALENTS[ch] ?? ch.normalize("NFC");
    for (const piece of expanded) emit(piece, i);
  }

  return { text: out.join(""), map };
}

/** Same text without spaces (extractors disagree on "73 %" vs "73%"), with the map composed. */
function withoutSpaces(n: NormalizedText): NormalizedText {
  const out: string[] = [];
  const map: number[] = [];
  for (let i = 0; i < n.text.length; i++) {
    if (n.text[i] === " ") continue;
    out.push(n.text[i]);
    map.push(n.map[i]);
  }
  return { text: out.join(""), map };
}

// ---------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------

export type MatchMethod = "exact" | "exact-nospace" | "lcs";

export interface QuoteMatch {
  /** Offsets into the ORIGINAL page text; end is exclusive. */
  start: number;
  end: number;
  method: MatchMethod;
  /** Normalised characters matched (equals the quote length for exact matches). */
  matchedChars: number;
  quoteChars: number;
}

export const MIN_LCS_CHARS = 40;

function toOriginal(n: NormalizedText, normStart: number, normLength: number, method: MatchMethod, quoteChars: number): QuoteMatch {
  const start = n.map[normStart];
  const end = n.map[normStart + normLength - 1] + 1;
  return { start, end, method, matchedChars: normLength, quoteChars };
}

/** Longest common substring (rolling DP, O(n·m) time, O(m) memory). */
export function longestCommonSubstring(a: string, b: string): { aStart: number; bStart: number; length: number } {
  let best = { aStart: 0, bStart: 0, length: 0 };
  if (!a || !b) return best;
  let prev = new Int32Array(b.length + 1);
  let curr = new Int32Array(b.length + 1);
  for (let i = 1; i <= a.length; i++) {
    const ai = a.charCodeAt(i - 1);
    for (let j = 1; j <= b.length; j++) {
      if (ai === b.charCodeAt(j - 1)) {
        const len = prev[j - 1] + 1;
        curr[j] = len;
        if (len > best.length) best = { aStart: i - len, bStart: j - len, length: len };
      } else {
        curr[j] = 0;
      }
    }
    [prev, curr] = [curr, prev];
    curr.fill(0);
  }
  return best;
}

/**
 * Locate `quote` in `pageText`. Exact (after normalisation) first, then exact with
 * spaces ignored, then the longest common substring of at least `minLcs` chars.
 * Returns null when nothing usable matches (caller falls back to page-only).
 */
export function locateQuote(pageText: string, quote: string, minLcs = MIN_LCS_CHARS): QuoteMatch | null {
  const page = normalizeForMatch(pageText);
  const q = normalizeForMatch(quote);
  if (!q.text || !page.text) return null;

  const exact = page.text.indexOf(q.text);
  if (exact >= 0) return toOriginal(page, exact, q.text.length, "exact", q.text.length);

  const pageC = withoutSpaces(page);
  const qC = withoutSpaces(q);
  const loose = pageC.text.indexOf(qC.text);
  if (loose >= 0 && qC.text.length > 0) return toOriginal(pageC, loose, qC.text.length, "exact-nospace", q.text.length);

  const lcs = longestCommonSubstring(page.text, q.text);
  if (lcs.length >= minLcs) return toOriginal(page, lcs.aStart, lcs.length, "lcs", q.text.length);

  return null;
}

// ---------------------------------------------------------------------------
// Text-layer adapter
// ---------------------------------------------------------------------------

export interface TextNodeSlice<N = Text> {
  node: N;
  /** Offset of this node's first character in the joined page text. */
  start: number;
  end: number;
}

export interface TextLayerIndex<N = Text> {
  text: string;
  slices: TextNodeSlice<N>[];
}

export interface NodePosition<N = Text> {
  node: N;
  offset: number;
}

/** Map a [start, end) range in the joined text to text-node positions. Pure. */
export function rangeToNodePositions<N>(
  index: TextLayerIndex<N>,
  start: number,
  end: number,
): { start: NodePosition<N>; end: NodePosition<N> } | null {
  const slices = index.slices;
  if (!slices.length || end <= start) return null;
  // First slice that contains `start` (skip line-break gaps between slices).
  const first = slices.find((s) => s.end > start);
  // Last slice that contains `end - 1`.
  let last: TextNodeSlice<N> | undefined;
  for (let i = slices.length - 1; i >= 0; i--) {
    if (slices[i].start < end) {
      last = slices[i];
      break;
    }
  }
  if (!first || !last) return null;
  return {
    start: { node: first.node, offset: Math.max(0, start - first.start) },
    end: { node: last.node, offset: Math.min(last.end - last.start, end - last.start) },
  };
}

/**
 * Join a pdf.js text layer into one string: text nodes as-is, each <br> (pdf.js
 * emits one per hasEOL item) as "\n". Records where every text node starts.
 */
export function indexTextLayer(container: HTMLElement): TextLayerIndex {
  const parts: string[] = [];
  const slices: TextNodeSlice[] = [];
  let offset = 0;
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeType === Node.TEXT_NODE) {
      const value = (node as Text).data;
      if (!value) continue;
      slices.push({ node: node as Text, start: offset, end: offset + value.length });
      parts.push(value);
      offset += value.length;
    } else if ((node as Element).tagName === "BR") {
      parts.push("\n");
      offset += 1;
    }
  }
  return { text: parts.join(""), slices };
}

export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Merge client rects into one rect per visual line, relative to `origin`. Pure. */
export function mergeLineRects(rects: Rect[], origin: { left: number; top: number }): Rect[] {
  const lines: Rect[] = [];
  const sorted = rects
    .filter((r) => r.width >= 1 && r.height >= 1)
    .map((r) => ({ left: r.left - origin.left, top: r.top - origin.top, width: r.width, height: r.height }))
    .sort((a, b) => a.top - b.top || a.left - b.left);
  for (const r of sorted) {
    const line = lines.find((l) => {
      const overlap = Math.min(l.top + l.height, r.top + r.height) - Math.max(l.top, r.top);
      return overlap > Math.min(l.height, r.height) * 0.5;
    });
    if (!line) {
      lines.push({ ...r });
      continue;
    }
    const left = Math.min(line.left, r.left);
    const right = Math.max(line.left + line.width, r.left + r.width);
    const top = Math.min(line.top, r.top);
    const bottom = Math.max(line.top + line.height, r.top + r.height);
    Object.assign(line, { left, top, width: right - left, height: bottom - top });
  }
  return lines.sort((a, b) => a.top - b.top);
}

export interface LocatedPassage {
  match: QuoteMatch;
  rects: Rect[];
}

/**
 * Find `quote` in a rendered text layer and return one highlight rect per line,
 * relative to `pageElement`. Null when the quote can't be located.
 */
export function locateInTextLayer(textLayer: HTMLElement, pageElement: HTMLElement, quote: string): LocatedPassage | null {
  const index = indexTextLayer(textLayer);
  const match = locateQuote(index.text, quote);
  if (!match) return null;
  const positions = rangeToNodePositions(index, match.start, match.end);
  if (!positions) return null;
  const range = document.createRange();
  range.setStart(positions.start.node, positions.start.offset);
  range.setEnd(positions.end.node, positions.end.offset);
  const origin = pageElement.getBoundingClientRect();
  const rects = mergeLineRects(Array.from(range.getClientRects()), origin);
  return rects.length ? { match, rects } : null;
}
