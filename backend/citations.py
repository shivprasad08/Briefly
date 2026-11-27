"""Citation helpers: number sources for the prompt and post-process [n] markers."""

import re
from typing import Dict, List, Optional, Sequence, Tuple

QUOTE_MAX_CHARS = 300

# [3] or grouped markers like [1, 4] / [2,3]
MARKER_RE = re.compile(r"\[(\d+(?:\s*,\s*\d+)*)\](?!\()")
TOKEN_RE = re.compile(r"[a-z0-9]+")
# A chunk "sentence": starts at a non-space char and runs to terminal punctuation
# (or end of text). Newlines inside are kept, so slices stay exact substrings.
CHUNK_SENTENCE_RE = re.compile(r"\S[^.!?]*(?:[.!?]+|$)")
# Answer segments: a sentence (plus any markers right after its full stop, as in
# "Claim. [1]") or the rest of a line (markdown bullets often lack a full stop).
ANSWER_SEGMENT_RE = re.compile(
    r"[^\n]*?[.!?]+(?:[ \t]*\[\d+(?:\s*,\s*\d+)*\])*(?=\s|$)|[^\n]+"
)

STOPWORDS = frozenset(
    "a an and are as at be been but by can could did do does for from had has have how i if in into "
    "is it its may more most no not of on or our so such than that the their them then there these "
    "they this those to was we were what when where which while who why will with would you your".split()
)


def tokens(text: str) -> List[str]:
    return [t for t in TOKEN_RE.findall(text.lower()) if t not in STOPWORDS and len(t) > 1]


def format_sources(sources: Sequence[dict]) -> str:
    """Render sources as '[n] (filename, p. X) text' blocks for the prompt.

    Each source dict needs: filename, page (may be None), content.
    """
    blocks = []
    for n, src in enumerate(sources, start=1):
        page = f", p. {src['page']}" if src.get("page") else ""
        blocks.append(f"[{n}] ({src['filename']}{page})\n{src['content'].strip()}")
    return "\n\n".join(blocks)


def renumber_citations(answer: str, num_sources: int) -> Tuple[str, List[int]]:
    """Keep only valid [n] markers, renumber them 1..k by first appearance.

    Returns (rewritten_answer, used) where used[i] is the original 1-based source
    number now shown as [i + 1].
    """
    mapping: Dict[int, int] = {}
    used: List[int] = []

    def replace(match: re.Match) -> str:
        new_numbers = []
        for part in match.group(1).split(","):
            original = int(part)
            if not 1 <= original <= num_sources:
                continue
            if original not in mapping:
                used.append(original)
                mapping[original] = len(used)
            if mapping[original] not in new_numbers:
                new_numbers.append(mapping[original])
        return "".join(f"[{n}]" for n in new_numbers)

    rewritten = MARKER_RE.sub(replace, answer)
    # Tidy spaces left before punctuation by dropped markers, e.g. "claim [9]." -> "claim."
    rewritten = re.sub(r"[ \t]+([.,;:!?])", r"\1", rewritten)
    rewritten = re.sub(r"[ \t]{2,}", " ", rewritten)
    return rewritten, used


def citing_text_by_number(answer: str) -> Dict[int, str]:
    """Map each [n] in an (already renumbered) answer to the text of the claim(s) citing it."""
    result: Dict[int, List[str]] = {}
    previous_claim = ""
    for match in ANSWER_SEGMENT_RE.finditer(answer):
        segment = match.group(0)
        numbers = [int(n) for group in MARKER_RE.findall(segment) for n in group.split(",")]
        claim = MARKER_RE.sub(" ", segment).strip()
        # A segment that is only markers (e.g. "Claim. [1]") cites the previous claim.
        if len(tokens(claim)) < 2 and previous_claim:
            claim = previous_claim
        for n in numbers:
            result.setdefault(n, []).append(claim)
        if tokens(claim):
            previous_claim = claim
    return {n: " ".join(parts) for n, parts in result.items()}


def best_quote(chunk_text: str, claim: str, max_chars: int = QUOTE_MAX_CHARS) -> str:
    """Pick the chunk sentence(s) with the highest token overlap with the claim.

    The returned quote is always an exact substring of chunk_text.
    """
    if not chunk_text.strip():
        return ""
    claim_tokens = set(tokens(claim))
    spans = []
    for m in CHUNK_SENTENCE_RE.finditer(chunk_text):
        start, end = m.start(), m.end()
        while end > start and chunk_text[end - 1].isspace():
            end -= 1
        if end > start:
            spans.append((start, end))
    if not spans:
        return ""

    def overlap(span: Tuple[int, int]) -> int:
        return len(claim_tokens & set(tokens(chunk_text[span[0]:span[1]])))

    scores = [overlap(span) for span in spans]
    best = max(range(len(spans)), key=lambda i: (scores[i], -i))
    start, end = spans[best]

    # Extend to the next sentence when it also matches and the quote stays short.
    if best + 1 < len(spans) and scores[best + 1] > 0:
        next_end = spans[best + 1][1]
        if next_end - start <= max_chars:
            end = next_end

    if end - start > max_chars:
        cut = chunk_text.rfind(" ", start, start + max_chars + 1)
        end = cut if cut > start else start + max_chars
        while end > start and chunk_text[end - 1].isspace():
            end -= 1
    return chunk_text[start:end]


def build_citations(answer: str, sources: Sequence[dict]) -> Tuple[str, List[dict]]:
    """Rewrite markers in the answer and build the citations list.

    Each source dict needs: document_id, filename, page, chunk_id, content.
    """
    rewritten, used = renumber_citations(answer, len(sources))
    claims = citing_text_by_number(rewritten)
    citations = []
    for new_n, original_n in enumerate(used, start=1):
        src = sources[original_n - 1]
        citations.append(
            {
                "n": new_n,
                "document_id": src["document_id"],
                "filename": src["filename"],
                "page": src.get("page"),
                "chunk_id": src["chunk_id"],
                "quote": best_quote(src["content"], claims.get(new_n, "")),
            }
        )
    return rewritten, citations
