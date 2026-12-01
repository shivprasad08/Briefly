import asyncio
import logging
import math
import os
import re
import time
import unicodedata
import uuid
from datetime import datetime, timedelta
from io import BytesIO
from pathlib import Path
from typing import Any, List, Optional, Union
from uuid import UUID

from langchain_groq import ChatGroq
from langchain_text_splitters import RecursiveCharacterTextSplitter
from pypdf import PdfReader
from sqlalchemy import delete, func
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

import embeddings
from citations import build_citations, format_sources
from file_storage import STORAGE_PATH_RE, LocalStorage, get_storage
from config import (
    ANSWER_MAX_TOKENS,
    BACKEND_DIR,
    CHAT_SOURCE_CHARS,
    CHUNK_OVERLAP,
    CHUNK_SIZE,
    FINAL_TOP_N,
    GROQ_API_KEY,
    GROQ_MODEL,
    GROQ_REASONING_EFFORT,
    LLM_RETRY_MAX_WAIT,
    LLM_TRANSIENT_BACKOFF,
    STORAGE_DIR,
    SUMMARY_INPUT_CHARS,
    SUMMARY_MAX_TOKENS,
    SUMMARY_MAX_WORDS,
)
from models import (
    Chunk,
    Conversation,
    ConversationMessage,
    ConversationMessageRole,
    Document,
    Session,
)

logger = logging.getLogger(__name__)
llm_logger = logging.getLogger("briefly.llm")

NO_DOCUMENTS_ANSWER = "No documents uploaded yet. Please upload PDFs first."
NO_RELEVANT_ANSWER = "I couldn't find relevant information in the documents to answer your question."

# Legacy location created when the server ran from backend/ with a cwd-relative path.
LEGACY_STORAGE_DIR = BACKEND_DIR / "backend" / "storage"

STORAGE_DIR.mkdir(parents=True, exist_ok=True)

text_splitter = RecursiveCharacterTextSplitter(
    chunk_size=CHUNK_SIZE,
    chunk_overlap=CHUNK_OVERLAP,
)


# ---------- LLM ----------

def get_llm(max_tokens: Optional[int] = None) -> ChatGroq:
    """The single Groq chat model used for answers and summaries."""
    if not GROQ_API_KEY:
        raise RuntimeError(
            "GROQ_API_KEY not configured. Set it in backend/.env or environment."
        )
    # langchain-groq 0.1.0 has no reasoning_effort field; model_kwargs are passed
    # straight through to the Groq chat.completions.create call.
    model_kwargs: dict[str, Any] = {}
    if GROQ_REASONING_EFFORT:
        model_kwargs["reasoning_effort"] = GROQ_REASONING_EFFORT
        # Keep the reasoning trace out of the response entirely.
        model_kwargs["include_reasoning"] = False
    return ChatGroq(
        model=GROQ_MODEL,
        temperature=0,
        # Rate limits are handled by call_llm (retry once, then tell the user);
        # the SDK's own backoff would hold a request for up to a minute.
        max_retries=0,
        max_tokens=max_tokens,
        groq_api_key=GROQ_API_KEY,
        model_kwargs=model_kwargs,
    )


class LLMBusyError(RuntimeError):
    """Groq rate limit (HTTP 429) that outlasted one short retry."""

    def __init__(self, retry_after: int):
        self.retry_after = retry_after
        super().__init__(f"LLM rate limited; retry after {retry_after}s")


def busy_message(retry_after: int) -> str:
    unit = "second" if retry_after == 1 else "seconds"
    return f"Briefly is busy right now. Try again in {retry_after} {unit}."


_RETRY_IN_RE = re.compile(r"try again in\s+((?:\d+(?:\.\d+)?(?:ms|h|m|s))+)", re.IGNORECASE)
_DURATION_PART_RE = re.compile(r"(\d+(?:\.\d+)?)(ms|h|m|s)")
_UNIT_SECONDS = {"ms": 0.001, "s": 1, "m": 60, "h": 3600}
DEFAULT_RETRY_AFTER = 30.0


def rate_limit_wait(exc: BaseException) -> Optional[float]:
    """Seconds Groq asks us to wait, or None when exc is not a rate limit (429)."""
    response = getattr(exc, "response", None)
    status_code = getattr(exc, "status_code", None)
    if status_code is None and response is not None:
        status_code = getattr(response, "status_code", None)
    if status_code != 429:
        return None
    headers = getattr(response, "headers", None) or {}
    value = headers.get("retry-after") if hasattr(headers, "get") else None
    if value:
        try:
            return max(0.0, float(value))
        except ValueError:
            pass
    match = _RETRY_IN_RE.search(str(exc))
    if match:
        return sum(float(n) * _UNIT_SECONDS[u] for n, u in _DURATION_PART_RE.findall(match.group(1)))
    return DEFAULT_RETRY_AFTER


def _token_usage(response: Any) -> dict:
    meta = getattr(response, "response_metadata", None) or {}
    usage = dict(meta.get("token_usage") or {})
    if not usage:
        usage_meta = getattr(response, "usage_metadata", None) or {}
        usage = {
            "prompt_tokens": usage_meta.get("input_tokens"),
            "completion_tokens": usage_meta.get("output_tokens"),
            "total_tokens": usage_meta.get("total_tokens"),
        }
    usage["finish_reason"] = meta.get("finish_reason")
    return usage


def is_transient_llm_error(exc: BaseException) -> bool:
    """A connection problem or a 5xx from Groq: worth one quick retry. (429 is handled separately.)"""
    import httpx

    status_code = getattr(exc, "status_code", None)
    if status_code is None:
        status_code = getattr(getattr(exc, "response", None), "status_code", None)
    if isinstance(status_code, int):
        return status_code >= 500
    # groq.APIConnectionError / APITimeoutError carry no status code.
    names = {cls.__name__ for cls in type(exc).__mro__}
    return bool(names & {"APIConnectionError", "APITimeoutError"}) or isinstance(
        exc, (httpx.TransportError, ConnectionError, TimeoutError)
    )


async def call_llm(prompt: str, *, purpose: str, max_tokens: int) -> str:
    """One LLM call, off the event loop, with token logging.

    - 429: retried once if Groq asks to wait LLM_RETRY_MAX_WAIT seconds or less;
      otherwise (or if the retry is limited too) LLMBusyError carries the wait.
    - Connection errors and 5xx: retried once after LLM_TRANSIENT_BACKOFF seconds.
    """
    rate_limit_retried = False
    transient_retried = False
    while True:
        started = time.perf_counter()
        try:
            llm = get_llm(max_tokens=max_tokens)
            response = await asyncio.to_thread(llm.invoke, prompt)
        except Exception as exc:
            wait = rate_limit_wait(exc)
            if wait is None:
                if not transient_retried and is_transient_llm_error(exc):
                    transient_retried = True
                    llm_logger.warning(
                        "LLM %s: %s, retrying once in %.0fs", purpose, type(exc).__name__, LLM_TRANSIENT_BACKOFF
                    )
                    await asyncio.sleep(LLM_TRANSIENT_BACKOFF)
                    continue
                raise
            llm_logger.warning(
                "LLM %s: rate limited (429), retry after %.1fs (attempt %d)",
                purpose,
                wait,
                2 if rate_limit_retried else 1,
            )
            if not rate_limit_retried and wait <= LLM_RETRY_MAX_WAIT:
                rate_limit_retried = True
                await asyncio.sleep(wait)
                continue
            raise LLMBusyError(max(1, math.ceil(wait))) from exc
        usage = _token_usage(response)
        llm_logger.info(
            "LLM %s: prompt=%s completion=%s total=%s tokens, finish=%s, %.1fs",
            purpose,
            usage.get("prompt_tokens"),
            usage.get("completion_tokens"),
            usage.get("total_tokens"),
            usage.get("finish_reason"),
            time.perf_counter() - started,
        )
        return llm_text(response)


_THINK_RE = re.compile(r"<think>.*?</think>", re.DOTALL | re.IGNORECASE)


def llm_text(response: Any) -> str:
    """Return only the final answer text from an LLM response (no reasoning)."""
    content = getattr(response, "content", response)
    if isinstance(content, list):  # content-part lists
        content = "".join(
            part.get("text", "") if isinstance(part, dict) else str(part) for part in content
        )
    text = _THINK_RE.sub("", str(content or ""))
    # LLM output is stored (summaries, answers), so keep it Postgres-safe too.
    return sanitize_page_text(text).strip()


class UnreadablePDFError(ValueError):
    """The PDF has no usable text. The message is safe to show users."""


# ---------- Files ----------
# PDFs are stored through file_storage (local disk or Supabase Storage). Rows from
# before per-document paths (file_path NULL or cwd-relative) only exist on local disk.

def safe_filename(filename: str) -> str:
    """Strip any directory components from an uploaded filename."""
    name = sanitize_page_text(os.path.basename((filename or "").replace("\\", "/")))
    name = name.replace("\n", " ").replace("\t", " ").strip()
    return name or "upload.pdf"


def new_document_file_path(session_id: int, document_id: int) -> str:
    """Unique storage path for an upload, relative to STORAGE_DIR."""
    return f"{session_id}/{document_id}_{uuid.uuid4().hex}.pdf"


_STORAGE_PATH_RE = STORAGE_PATH_RE


def _local_root() -> Path:
    storage = get_storage()
    return storage.root if isinstance(storage, LocalStorage) else STORAGE_DIR


def absolute_storage_path(file_path: str) -> Path:
    path = Path(file_path)
    return path if path.is_absolute() else _local_root() / path


def _legacy_candidates(document: Document) -> List[Path]:
    """Old name-based lookup for rows from before per-document storage paths."""
    names = []
    if document.file_path:
        raw = Path(document.file_path.replace("\\", "/"))
        names.append(raw.name)
        candidates = [raw] if raw.is_absolute() else [BACKEND_DIR / raw, BACKEND_DIR.parent / raw]
    else:
        candidates = []
    names.append(f"session_{document.session_id}_{document.filename}")
    for name in names:
        candidates += [_local_root() / name, LEGACY_STORAGE_DIR / name]
    return candidates


def resolve_document_path(document: Document) -> Optional[Path]:
    """Locate a document's PDF on local disk (STORAGE_BACKEND=local).

    Document.file_path is authoritative. The legacy name-based lookup is only used
    when it is NULL, or when it holds a pre-change cwd-relative path that isn't
    under STORAGE_DIR.
    """
    if document.file_path:
        direct = absolute_storage_path(document.file_path)
        if direct.is_file():
            return direct
        if _STORAGE_PATH_RE.match(document.file_path.replace("\\", "/")):
            return None  # current-format path whose file is gone: don't guess
    for candidate in _legacy_candidates(document):
        if candidate.is_file():
            return candidate
    return None


def _uses_local_disk() -> bool:
    return isinstance(get_storage(), LocalStorage)


def stored_path(document: Document) -> Optional[str]:
    """The document's current-format storage path, or None (legacy or missing)."""
    path = (document.file_path or "").replace("\\", "/")
    return path if STORAGE_PATH_RE.match(path) else None


async def read_document_pdf(document: Document) -> Optional[bytes]:
    """A document's PDF bytes from storage, or None when it can't be found."""
    if _uses_local_disk():
        path = resolve_document_path(document)
        return await asyncio.to_thread(path.read_bytes) if path else None
    path = stored_path(document)
    return await get_storage().get(path) if path else None


async def delete_document_file(document: Document) -> None:
    """Delete a document's stored PDF. Problems are logged, never raised."""
    try:
        if _uses_local_disk():
            path = resolve_document_path(document)
            if path is not None and path.is_relative_to(_local_root()):
                path.unlink(missing_ok=True)
            return
        path = stored_path(document)
        if path:
            await get_storage().delete([path])
    except Exception:
        logger.exception("Could not delete the stored file of document %s", document.id)


async def delete_session_files(session_id: int) -> None:
    """Delete every stored PDF of a notebook. Problems are logged, never raised."""
    try:
        await get_storage().delete_session(session_id)
    except Exception:
        logger.exception("Could not delete the stored files of session %s", session_id)


# ---------- Extraction & chunking ----------

_LIGATURES = str.maketrans({
    "ﬀ": "ff", "ﬁ": "fi", "ﬂ": "fl", "ﬃ": "ffi", "ﬄ": "ffl",
    "ﬅ": "st", "ﬆ": "st",
})
# Line-break-like controls become "\n" so words on either side don't merge.
_LINE_BREAKS_RE = re.compile(r"\r\n?|[\x0b\x0c\x85  ]")
# Every other C0/C1 control (incl. NUL and DEL), except \t and \n, plus lone surrogates.
_STRIP_RE = re.compile(r"[\x00-\x08\x0e-\x1f\x7f-\x9f\ud800-\udfff]")


def sanitize_page_text(text: str) -> str:
    """Make extracted PDF text safe for Postgres and consistent for search/quotes.

    Removes NUL and other control characters (keeping \\n and \\t), drops lone
    UTF-16 surrogates, expands common ligatures and normalises to NFC. Everything
    else (Greek, math symbols, accented names) is kept as is.
    """
    if not text:
        return ""
    text = _LINE_BREAKS_RE.sub("\n", text)
    text = _STRIP_RE.sub("", text)
    text = text.translate(_LIGATURES)
    return unicodedata.normalize("NFC", text)


PdfSource = Union[bytes, str, Path]


def extract_pages(source: PdfSource) -> List[str]:
    """Extract and sanitise text per page (from PDF bytes or a file path). Index 0 is page 1.

    Sanitising happens here, before splitting, so chunk text, char offsets and
    citation quotes all refer to the same page text.
    """
    reader = PdfReader(BytesIO(source) if isinstance(source, (bytes, bytearray)) else source)
    return [sanitize_page_text(page.extract_text() or "") for page in reader.pages]


def build_page_chunks(pages: List[str]) -> List[dict]:
    """Split each page separately; offsets are relative to that page's text."""
    pieces: List[dict] = []
    for page_number, page_text in enumerate(pages, start=1):
        cursor = 0
        for content in text_splitter.split_text(page_text):
            start = page_text.find(content, cursor)
            if start == -1:
                start = page_text.find(content)
            if start == -1:
                char_start = char_end = None
            else:
                char_start, char_end = start, start + len(content)
                cursor = start + 1
            pieces.append(
                {
                    "content": content,
                    "page_number": page_number,
                    "chunk_index": len(pieces),
                    "char_start": char_start,
                    "char_end": char_end,
                }
            )
    return pieces


async def index_document(session_db: AsyncSession, document: Document, source: "PdfSource") -> str:
    """(Re)build a document's chunks from its PDF and mark it ready. Returns the joined page text."""
    # pypdf is CPU-bound: keep the event loop free (health checks, polling) meanwhile.
    pages = await asyncio.to_thread(extract_pages, source)
    pieces = build_page_chunks(pages)
    if not pieces:
        raise UnreadablePDFError("PDF has no extractable text; please upload a PDF with text content")

    # Embed before deleting anything so a failed re-ingest keeps the old chunks.
    vectors = await embeddings.aembed_texts([p["content"] for p in pieces])
    if len(vectors) != len(pieces):
        raise RuntimeError(
            f"Embedding count mismatch: {len(vectors)} vectors for {len(pieces)} chunks"
        )

    await session_db.execute(delete(Chunk).where(Chunk.document_id == document.id))
    for piece, embedding in zip(pieces, vectors):
        session_db.add(Chunk(document_id=document.id, embedding=embedding, **piece))
    document.page_count = len(pages)
    document.status = "ready"
    session_db.add(document)
    await session_db.commit()
    return "\n".join(pages)


# ---------- Summaries ----------

_ABSTRACT_RE = re.compile(r"\babstract\b", re.IGNORECASE)
_INTRO_RE = re.compile(r"\b(?:\d+\.?\s*)?introduction\b", re.IGNORECASE)
SUMMARY_HEAD_CHARS = 1500  # title, authors, first lines
SUMMARY_SECTION_CHARS = 2500


def _merge_ranges(ranges: List[List[int]]) -> List[List[int]]:
    merged: List[List[int]] = []
    for start, end in sorted(ranges):
        if merged and start <= merged[-1][1]:
            merged[-1][1] = max(merged[-1][1], end)
        else:
            merged.append([start, end])
    return merged


def summary_excerpt(text: str, limit: int = SUMMARY_INPUT_CHARS) -> str:
    """At most `limit` characters for the summary prompt: the opening of the document,
    then the abstract and the introduction when they can be found, then the next pages."""
    text = sanitize_page_text(text).strip()
    if len(text) <= limit:
        return text
    window = text[: len(text) // 2]  # headings are searched in the first half only
    ranges = [[0, min(SUMMARY_HEAD_CHARS, limit)]]
    for pattern in (_ABSTRACT_RE, _INTRO_RE):
        match = pattern.search(window, SUMMARY_HEAD_CHARS // 3)
        if match:
            ranges.append([match.start(), match.start() + SUMMARY_SECTION_CHARS])
    merged = _merge_ranges(ranges)
    # Spend what's left of the budget continuing on from the opening.
    taken = sum(end - start for start, end in merged)
    if taken < limit:
        merged[0][1] += limit - taken
        merged = _merge_ranges(merged)
    parts, budget = [], limit
    for start, end in merged:
        piece = text[start:min(end, start + budget)]
        if piece.strip():
            parts.append(piece.strip())
        budget -= len(piece)
        if budget <= 0:
            break
    return "\n[...]\n".join(parts)


def limit_words(text: str, max_words: int) -> str:
    """Cut an over-long summary at a sentence end within max_words (a safety net)."""
    words = text.split()
    if len(words) <= max_words:
        return text
    clipped = " ".join(words[:max_words])
    end = clipped.rfind(".")
    return clipped[: end + 1] if end > len(clipped) // 2 else clipped + "…"


def build_summary_prompt(existing: Optional[str], documents: List[tuple]) -> str:
    """One prompt that summarizes new documents and merges them into the notebook summary."""
    blocks = "\n\n".join(f"### {name}\n{excerpt}" for name, excerpt in documents)
    existing_block = (
        "Current notebook overview (keep what still matters and merge in the new documents):\n"
        f"{existing}\n\n"
        if existing
        else ""
    )
    return (
        "Write a short overview of a notebook of documents for someone about to ask questions about them.\n"
        f"Use at most {SUMMARY_MAX_WORDS} words of plain prose: what the documents are, their main "
        "points, and key dates, figures or decisions. No headings, no bullet lists, no preamble.\n\n"
        f"{existing_block}"
        f"New documents (excerpts):\n{blocks}\n\n"
        "Overview:"
    )


async def _document_text_from_chunks(session_db: AsyncSession, document_id: int) -> str:
    rows = await session_db.execute(
        select(Chunk.content)
        .where(Chunk.document_id == document_id)
        .order_by(Chunk.page_number, Chunk.chunk_index)
    )
    return "\n".join(rows.scalars().all())


async def update_notebook_summary(
    session_db: AsyncSession,
    session: Session,
    new_documents: List[tuple],
) -> None:
    """Fold new documents, and any whose summary is still pending, into the notebook
    summary with ONE LLM call. Raises LLMBusyError when rate limited (nothing changes)."""
    pending = (
        await session_db.execute(
            select(Document).where(
                (Document.session_id == session.id) & (Document.summary_pending == True)  # noqa: E712
            )
        )
    ).scalars().all()
    queued: dict = {d.id: (d, None) for d in pending}
    for document, text in new_documents:
        queued[document.id] = (document, text)
    if not queued:
        return

    per_document = max(1500, SUMMARY_INPUT_CHARS // len(queued))
    excerpts = []
    for document, text in queued.values():
        if text is None:
            text = await _document_text_from_chunks(session_db, document.id)
        excerpts.append((document.filename, summary_excerpt(text, per_document)))

    prompt = build_summary_prompt(session.current_summary, excerpts)
    summary = await call_llm(prompt, purpose="summary", max_tokens=SUMMARY_MAX_TOKENS)
    if summary:
        session.current_summary = limit_words(summary, SUMMARY_MAX_WORDS + 20)
    for document, _ in queued.values():
        document.summary_pending = False
        session_db.add(document)
    session_db.add(session)
    await session_db.commit()


async def ingest_pdf(session_id: int, source: "PdfSource", session_db: AsyncSession, document_id: int) -> bool:
    """
    Ingest a PDF file:
    1. Extract text page by page and store embedded chunks (always)
    2. Update the notebook summary with one LLM call

    Returns True when the summary was updated. If the LLM is rate limited or fails,
    the document and its chunks are kept and its summary is marked pending; the next
    successful summary call fills it in.
    """
    session = (await session_db.execute(select(Session).where(Session.id == session_id))).scalar_one_or_none()
    if not session:
        raise ValueError(f"Session {session_id} not found")
    document = (await session_db.execute(select(Document).where(Document.id == document_id))).scalar_one_or_none()
    if not document:
        raise ValueError(f"Document {document_id} not found")

    text = await index_document(session_db, document, source)

    try:
        await update_notebook_summary(session_db, session, [(document, text)])
        return True
    except Exception as exc:
        await session_db.rollback()
        if isinstance(exc, LLMBusyError):
            logger.warning("Summary for document %s is pending: %s", document_id, exc)
        else:
            logger.exception("Summary for document %s failed; marked pending", document_id)
        document = await session_db.get(Document, document_id)
        if document is not None:
            document.summary_pending = True
            session_db.add(document)
            await session_db.commit()
        return False


async def summary_is_pending(session_db: AsyncSession, session_id: int) -> bool:
    row = await session_db.execute(
        select(Document.id)
        .where((Document.session_id == session_id) & (Document.summary_pending == True))  # noqa: E712
        .limit(1)
    )
    return row.first() is not None


async def fill_pending_summary(session_id: int) -> None:
    """Background job after a successful answer: retry a pending notebook summary.
    Stays pending (and quiet) if the LLM is still rate limited."""
    from database import async_session

    try:
        async with async_session() as session_db:
            session = await session_db.get(Session, session_id)
            if session is not None:
                await update_notebook_summary(session_db, session, [])
    except LLMBusyError as exc:
        logger.info("Pending summary for session %s still waiting: %s", session_id, exc)
    except Exception:
        logger.exception("Filling the pending summary for session %s failed", session_id)


# ---------- Chat ----------

async def session_has_chunks(session_db: AsyncSession, session_id: int) -> bool:
    result = await session_db.execute(
        select(Chunk.id)
        .join(Document, Chunk.document_id == Document.id)
        .where(Document.session_id == session_id)
        .limit(1)
    )
    return result.first() is not None


ANSWER_STYLE = """Answer style:
- By default, write short, plain prose paragraphs. Put the [n] citation right after each claim.
- Never start the answer with a heading.
- Use a bullet list only if the question asks for a list or the answer is genuinely list-shaped (3 or more parallel items).
- Use headings only for long answers (roughly 200+ words) or when the user asks for structure or sections.
- Never summarize a document as one two-column Section/Content table."""

TABLE_RULE = """The user asked for a table. Include a GitHub-flavored markdown table with a header row and a |---|---| separator, every row on its own line:
| Column Header 1 | Column Header 2 |
|---|---|
| Row 1 Col 1 | Row 1 Col 2 |
Put [n] citations inside the cells they support. Do not put the table on one line."""


def _asks(pattern: str, query: str) -> bool:
    return re.search(pattern, query, re.IGNORECASE) is not None


def format_instruction_for(query: str) -> str:
    """Answer-style rules for the prompt: prose by default, structure only when asked."""
    extra = ""
    if _asks(r"\btables?\b", query):
        extra = TABLE_RULE
    elif _asks(r"\b(bullets?|bullet[- ]points?|lists?|enumerate|itemi[sz]e)\b", query):
        extra = (
            "The user asked for a list. Answer as a bullet list (one short lead-in "
            "sentence is fine), with [n] after each item's claim."
        )
    elif _asks(r"\b(paragraph|prose)\b", query):
        extra = "The user asked for prose. Answer as one cohesive paragraph."
    elif _asks(r"\b(brief|briefly|concise|short|tl;?dr)\b", query):
        extra = "The user asked for a short answer. Answer in 1-3 sentences, with no headings or bullets."
    elif _asks(r"\b(detail|detailed|details|comprehensive|in[- ]depth)\b", query):
        extra = (
            "The user asked for detail. Be thorough; headings are fine if the answer "
            "runs past ~200 words, but still don't open with one."
        )
    else:
        match = re.search(r"(\d+)\s+lines?\b", query, re.IGNORECASE)
        if match:
            extra = f"Answer in {match.group(1)} lines or fewer."
    return "\n\n" + ANSWER_STYLE + ("\n\n" + extra if extra else "")


def build_chat_prompt(query: str, sources: List[dict]) -> str:
    return f"""Answer the question using ONLY the numbered sources below. They are excerpts from the user's documents.

Citation rules:
- Put the source number in square brackets right after every claim, e.g. "Revenue grew 12% [2]." Cite several sources as [1][3].
- Use only information stated in the sources. Do not use outside knowledge.
- If the sources do not contain the answer, say plainly that the documents don't contain that information. Do not guess.
- Do not add a list of sources or references at the end.

Sources:
{format_sources(sources)}

Question: {query}{format_instruction_for(query)}

Answer:"""


_WORD_RE = re.compile(r"[^\W_]+")


def trim_around_match(text: str, query: str, limit: int = CHAT_SOURCE_CHARS) -> str:
    """At most `limit` characters of `text`, placed where the question's words occur most."""
    if len(text) <= limit:
        return text
    from citations import STOPWORDS

    terms = {w for w in _WORD_RE.findall(query.lower()) if len(w) > 2 and w not in STOPWORDS}
    lowered = text.lower()
    hits = sorted(m.start() for term in terms for m in re.finditer(r"\b" + re.escape(term), lowered))
    best_start, best_count = 0, -1
    step = max(50, limit // 8)
    for start in range(0, len(text) - limit + step, step):
        start = min(start, len(text) - limit)
        count = sum(1 for h in hits if start <= h < start + limit)
        if count > best_count:
            best_start, best_count = start, count
    # Snap to a sentence start (or a word) and end on a whole word.
    start, end = best_start, best_start + limit
    if start > 0:
        sentence = text.find(". ", start, start + 200)
        space = text.find(" ", start)
        start = sentence + 2 if sentence != -1 else (space + 1 if space != -1 else start)
    if end < len(text):
        space = text.rfind(" ", start, end)
        end = space if space > start else end
    return text[start:end].strip()


async def _load_sources(session_db: AsyncSession, chunks: List[Chunk], query: str = "") -> List[dict]:
    doc_ids = {c.document_id for c in chunks}
    filenames = {}
    if doc_ids:
        rows = await session_db.execute(
            select(Document.id, Document.filename).where(Document.id.in_(doc_ids))
        )
        filenames = {doc_id: name for doc_id, name in rows.all()}
    return [
        {
            "document_id": c.document_id,
            "filename": filenames.get(c.document_id, "document"),
            "page": c.page_number,
            "chunk_id": c.id,
            # The LLM sees this text, and citation quotes are taken from it.
            "content": trim_around_match(c.content, query) if query else c.content,
        }
        for c in chunks
    ]


async def _next_message_times(session_db: AsyncSession, conversation_id: UUID) -> tuple[datetime, datetime]:
    """Two timestamps after every existing message in the conversation, in order."""
    tick = timedelta(microseconds=1)
    latest = (
        await session_db.execute(
            select(func.max(ConversationMessage.created_at)).where(
                ConversationMessage.conversation_id == conversation_id
            )
        )
    ).scalar_one_or_none()
    asked_at = datetime.utcnow()
    if latest is not None and asked_at <= latest:
        asked_at = latest + tick
    return asked_at, asked_at + tick


async def chat_with_documents(
    session_id: int,
    query: str,
    session_db: AsyncSession,
    user_id: Optional[int] = None,
    conversation_id: Optional[UUID] = None,
) -> tuple[str, UUID, list[dict]]:
    """
    Chat with documents using RAG. Returns (answer, conversation_id, citations).
    """

    if user_id is None:
        raise ValueError("user_id is required to persist a conversation")

    if conversation_id is not None:
        conversation = (
            await session_db.execute(
                select(Conversation).where(
                    (Conversation.id == conversation_id)
                    & (Conversation.user_id == user_id)
                )
            )
        ).scalar_one_or_none()
        if conversation is None or conversation.session_id not in (None, session_id):
            raise ValueError("Conversation not found")
        if conversation.session_id is None:
            conversation.session_id = session_id  # adopt an older, unlinked chat
    else:
        conversation = Conversation(user_id=user_id, session_id=session_id)
        session_db.add(conversation)
        await session_db.flush()

    citations: list[dict] = []
    sources_meta: list[dict] = []

    if not await session_has_chunks(session_db, session_id):
        answer = NO_DOCUMENTS_ANSWER
    else:
        from hybrid_search import hybrid_retrieve

        chunks = await hybrid_retrieve(session_db, session_id, query)
        logger.info("Retrieved %d chunks for session %s", len(chunks), session_id)
        if not chunks:
            answer = NO_RELEVANT_ANSWER
        else:
            sources = await _load_sources(session_db, chunks[:FINAL_TOP_N], query)
            raw_answer = await call_llm(
                build_chat_prompt(query, sources), purpose="answer", max_tokens=ANSWER_MAX_TOKENS
            )
            answer, citations = build_citations(raw_answer, sources)
            sources_meta = [
                {"chunk_id": str(s["chunk_id"]), "document_id": s["document_id"]} for s in sources
            ]

    # History is ordered by created_at. The system clock can be coarse (Windows
    # ticks every few ms), so make timestamps strictly increase per conversation.
    asked_at, answered_at = await _next_message_times(session_db, conversation.id)
    session_db.add(
        ConversationMessage(
            conversation_id=conversation.id,
            role=ConversationMessageRole.USER,
            content=query,
            created_at=asked_at,
        )
    )
    session_db.add(
        ConversationMessage(
            conversation_id=conversation.id,
            role=ConversationMessageRole.ASSISTANT,
            content=answer,
            sources=sources_meta or None,
            citations=citations,
            created_at=answered_at,
        )
    )
    if conversation.title is None:
        conversation.title = " ".join(query.split()[:6])[:80] or "New conversation"
    conversation.updated_at = answered_at
    session_db.add(conversation)
    await session_db.commit()

    return answer, conversation.id, citations
