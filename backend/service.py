import logging
import os
import re
import unicodedata
import uuid
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, List, Optional
from uuid import UUID

from langchain_groq import ChatGroq
from langchain_text_splitters import RecursiveCharacterTextSplitter
from pypdf import PdfReader
from sqlalchemy import delete, func
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

import embeddings
from citations import build_citations, format_sources
from config import (
    BACKEND_DIR,
    CHUNK_OVERLAP,
    CHUNK_SIZE,
    GROQ_API_KEY,
    GROQ_MODEL,
    GROQ_REASONING_EFFORT,
    STORAGE_DIR,
)
from models import (
    ChatMessage,
    Chunk,
    Conversation,
    ConversationMessage,
    ConversationMessageRole,
    Document,
    Session,
)

logger = logging.getLogger(__name__)

# Groq on-demand tier has a low TPM limit; trim very large docs before summarizing.
SUMMARY_MAX_CHARS = 12000  # ~5-6k tokens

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

def get_llm() -> ChatGroq:
    """The single Groq chat model used for chat, summaries, refinement and reranking."""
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
        max_retries=2,
        groq_api_key=GROQ_API_KEY,
        model_kwargs=model_kwargs,
    )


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

def safe_filename(filename: str) -> str:
    """Strip any directory components from an uploaded filename."""
    name = sanitize_page_text(os.path.basename((filename or "").replace("\\", "/")))
    name = name.replace("\n", " ").replace("\t", " ").strip()
    return name or "upload.pdf"


def new_document_file_path(session_id: int, document_id: int) -> str:
    """Unique storage path for an upload, relative to STORAGE_DIR."""
    return f"{session_id}/{document_id}_{uuid.uuid4().hex}.pdf"


_STORAGE_PATH_RE = re.compile(r"^\d+/\d+_[0-9a-f]{32}\.pdf$")


def absolute_storage_path(file_path: str) -> Path:
    path = Path(file_path)
    return path if path.is_absolute() else STORAGE_DIR / path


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
        candidates += [STORAGE_DIR / name, LEGACY_STORAGE_DIR / name]
    return candidates


def resolve_document_path(document: Document) -> Optional[Path]:
    """Locate a document's PDF.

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


def extract_pages(file_path: str) -> List[str]:
    """Extract and sanitise text per page. Index 0 is page 1.

    Sanitising happens here, before splitting, so chunk text, char offsets and
    citation quotes all refer to the same page text.
    """
    reader = PdfReader(file_path)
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


async def index_document(session_db: AsyncSession, document: Document, file_path: str) -> str:
    """(Re)build a document's chunks from its PDF. Returns the joined page text."""
    pages = extract_pages(file_path)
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
    session_db.add(document)
    await session_db.commit()
    return "\n".join(pages)


# ---------- Summaries ----------

async def generate_new_summary(text: str) -> str:
    """Generate a summary of newly uploaded PDF using Groq."""
    prompt = (
        "Summarize the following document concisely, highlighting key points, dates, "
        "decisions, and action items:\n\n"
        f"{sanitize_page_text(text)[:SUMMARY_MAX_CHARS]}\n\n"
        "Provide a clear, structured summary."
    )
    return llm_text(get_llm().invoke(prompt))


async def refine_summary(
    new_summary: str,
    old_summary: Optional[str],
    recent_context: str,
) -> str:
    """Integrate new summary with old summary using LLM."""
    if not old_summary:
        return new_summary

    prompt = f"""You are summarizing meeting documents incrementally. Integrate the new information into the existing summary:

EXISTING SUMMARY:
{old_summary}

NEW INFORMATION:
{new_summary}

RECENT USER QUESTIONS (Context):
{recent_context}

Task:
1. Integrate new information seamlessly
2. Resolve any conflicts or contradictions
3. Keep a consistent tone and structure
4. Highlight details relevant to the user's recent questions
5. Remove redundancies
6. Maintain chronological order where applicable

Return the refined, integrated summary."""
    return llm_text(get_llm().invoke(prompt))


async def get_recent_context(session_id: int, session_db: AsyncSession) -> str:
    """Retrieve recent chat messages for context."""
    query = select(ChatMessage).where(ChatMessage.session_id == session_id).order_by(ChatMessage.timestamp.desc()).limit(5)
    result = await session_db.execute(query)
    messages = result.scalars().all()

    context = ""
    for msg in reversed(messages):
        context += f"{msg.role.upper()}: {msg.content}\n"

    return context if context else "No recent context."


async def ingest_pdf(session_id: int, file_path: str, session_db: AsyncSession, document_id: int) -> None:
    """
    Ingest a PDF file:
    1. Extract text page by page and store embedded chunks
    2. Update session summary
    """
    session = (await session_db.execute(select(Session).where(Session.id == session_id))).scalar_one_or_none()
    if not session:
        raise ValueError(f"Session {session_id} not found")
    document = (await session_db.execute(select(Document).where(Document.id == document_id))).scalar_one_or_none()
    if not document:
        raise ValueError(f"Document {document_id} not found")

    text = await index_document(session_db, document, file_path)

    new_summary = await generate_new_summary(text)
    recent_context = await get_recent_context(session_id, session_db)
    session.current_summary = await refine_summary(
        new_summary=new_summary,
        old_summary=session.current_summary,
        recent_context=recent_context,
    )
    session_db.add(session)
    await session_db.commit()
    await session_db.refresh(session)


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


async def _load_sources(session_db: AsyncSession, chunks: List[Chunk]) -> List[dict]:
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
            "content": c.content,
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
            sources = await _load_sources(session_db, chunks)
            raw_answer = llm_text(get_llm().invoke(build_chat_prompt(query, sources)))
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
