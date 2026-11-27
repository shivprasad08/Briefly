import asyncio
import json
import logging
import re
import threading
import time
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from typing import Any, Dict, List, Optional, Tuple

import requests
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import defer

from config import (
    CANDIDATE_COUNT,
    EMBEDDING_BATCH_SIZE,
    EMBEDDING_DIM,
    EMBEDDING_MODEL,
    ENABLE_SPARSE,
    FINAL_TOP_N,
    MISTRAL_API_KEY,
    MISTRAL_MAX_ATTEMPTS,
    MISTRAL_MIN_INTERVAL_SECONDS,
    RRF_K,
)
from models import Chunk, Document

logger = logging.getLogger(__name__)

MISTRAL_EMBEDDINGS_URL = "https://api.mistral.ai/v1/embeddings"

# ---------- Embedding ----------


class EmbeddingServiceError(RuntimeError):
    """Mistral could not produce embeddings. The message is safe to show users."""


class MistralAuthError(EmbeddingServiceError):
    def __init__(self, message: str = "Mistral API key is invalid or has no active plan"):
        super().__init__(message)


_rate_lock = threading.Lock()
_last_request_at = 0.0
# Indirection so tests can fake the clock without touching the global time module.
_sleep = time.sleep
_monotonic = time.monotonic


def _wait_for_rate_slot() -> None:
    """Keep at least MISTRAL_MIN_INTERVAL_SECONDS between requests (process-wide)."""
    global _last_request_at
    with _rate_lock:
        wait = _last_request_at + MISTRAL_MIN_INTERVAL_SECONDS - _monotonic()
        if wait > 0:
            _sleep(wait)
        _last_request_at = _monotonic()


def _retry_after_seconds(response: requests.Response, attempt: int) -> float:
    header = response.headers.get("Retry-After")
    if header:
        try:
            return max(0.0, float(header))
        except ValueError:
            try:
                retry_at = parsedate_to_datetime(header)
                return max(0.0, (retry_at - datetime.now(timezone.utc)).total_seconds())
            except (TypeError, ValueError):
                pass
    return float(2 ** attempt)  # 1, 2, 4, 8 s


def _post_embeddings(headers: dict, payload: dict) -> dict:
    """POST one batch, spacing requests and retrying 429s with backoff."""
    for attempt in range(MISTRAL_MAX_ATTEMPTS):
        _wait_for_rate_slot()
        try:
            response = requests.post(MISTRAL_EMBEDDINGS_URL, headers=headers, json=payload, timeout=60)
        except requests.RequestException as exc:
            raise EmbeddingServiceError(f"Could not reach the Mistral embeddings API: {exc}") from exc

        if response.status_code in (401, 402, 403):
            raise MistralAuthError()
        if response.status_code == 429:
            if attempt == MISTRAL_MAX_ATTEMPTS - 1:
                break
            delay = _retry_after_seconds(response, attempt)
            logger.warning("Mistral rate limit hit; retrying in %.1fs (attempt %d)", delay, attempt + 1)
            _sleep(delay)
            continue
        if response.status_code >= 400:
            raise EmbeddingServiceError(
                f"Mistral embeddings API returned HTTP {response.status_code}"
            )
        return response.json()
    raise EmbeddingServiceError(
        f"Mistral rate limit still exceeded after {MISTRAL_MAX_ATTEMPTS} attempts; try again shortly"
    )


def probe_embedding_dimension() -> Optional[int]:
    """One live embedding call at startup; logs the vector size (never raises)."""
    if not MISTRAL_API_KEY:
        print("[!] MISTRAL_API_KEY not set; uploads and chat will fail until it is.")
        return None
    try:
        headers = {"Authorization": f"Bearer {MISTRAL_API_KEY}", "Content-Type": "application/json"}
        data = _post_embeddings(headers, {"model": EMBEDDING_MODEL, "input": ["dimension check"]})
        dim = len(data["data"][0]["embedding"])
    except Exception as exc:
        print(f"[!] Mistral embedding check failed: {exc}")
        return None
    status = "OK" if dim == EMBEDDING_DIM else f"MISMATCH, column expects {EMBEDDING_DIM}"
    print(f"[OK] {EMBEDDING_MODEL} embedding size: {dim} ({status})")
    return dim


def embed_query(query: str) -> List[float]:
    """Get embedding vector from Mistral embedding API."""
    res = embed_chunks([query])
    return res[0] if res else []


def embed_chunks(chunks: List[str]) -> List[List[float]]:
    """Get embedding vectors for a list of strings, batching requests."""
    if not chunks:
        return []
    if not MISTRAL_API_KEY:
        raise MistralAuthError("MISTRAL_API_KEY is not configured. Set it in backend/.env.")
    headers = {"Authorization": f"Bearer {MISTRAL_API_KEY}", "Content-Type": "application/json"}
    vectors: List[List[float]] = []
    for start in range(0, len(chunks), EMBEDDING_BATCH_SIZE):
        batch = chunks[start:start + EMBEDDING_BATCH_SIZE]
        payload = {"model": EMBEDDING_MODEL, "input": batch}
        data = sorted(_post_embeddings(headers, payload)["data"], key=lambda item: item.get("index", 0))
        for item in data:
            vector = item["embedding"]
            if len(vector) != EMBEDDING_DIM:
                raise EmbeddingServiceError(
                    f"{EMBEDDING_MODEL} returned a {len(vector)}-dim vector; "
                    f"the chunk.embedding column expects {EMBEDDING_DIM}."
                )
            vectors.append(vector)
    return vectors

# ---------- Retrieval ----------


def _session_chunks(session_id: int):
    return (
        select(Chunk)
        .join(Document, Chunk.document_id == Document.id)
        .where(Document.session_id == session_id)
        .options(defer(Chunk.tsv))
    )


async def dense_retrieve(session: AsyncSession, session_id: int, query_vec: List[float], top_k: int = 50) -> List[Chunk]:
    """Retrieve top_k chunks by pgvector cosine distance."""
    if not query_vec:
        return []
    stmt = (
        _session_chunks(session_id)
        .where(Chunk.embedding.is_not(None))
        .order_by(Chunk.embedding.cosine_distance(query_vec))
        .limit(top_k)
    )
    result = await session.execute(stmt)
    return list(result.scalars().all())


# Letters/digits only: no tsquery operators (& | ! ( ) : * < > ') can survive.
_LEXEME_RE = re.compile(r"[^\W_]+")
_MAX_QUERY_TERMS = 32


def build_or_tsquery(question: str) -> Optional[str]:
    """Turn a natural-language question into 'a | b | c' for to_tsquery, or None."""
    from citations import STOPWORDS

    terms: List[str] = []
    for word in _LEXEME_RE.findall(question.lower()):
        if len(word) > 1 and word not in STOPWORDS and word not in terms:
            terms.append(word)
    return " | ".join(terms[:_MAX_QUERY_TERMS]) or None


async def sparse_retrieve(session: AsyncSession, session_id: int, query: str, top_k: int = 50) -> List[Chunk]:
    """Retrieve top_k chunks matching ANY query term, ranked by ts_rank_cd."""
    expression = build_or_tsquery(query)
    if expression is None:
        return []
    tsquery = func.to_tsquery("english", expression)
    stmt = (
        _session_chunks(session_id)
        .where(Chunk.tsv.op("@@")(tsquery))
        .order_by(func.ts_rank_cd(Chunk.tsv, tsquery).desc(), Chunk.id)
        .limit(top_k)
    )
    result = await session.execute(stmt)
    return list(result.scalars().all())


def reciprocal_rank_fusion(dense: List[Chunk], sparse: List[Chunk], k: int = 60) -> List[Tuple[Chunk, float]]:
    """Merge two result sets using RRF. Returns list of (Chunk, score)."""
    scores: Dict[int, float] = {}
    for rank, chunk in enumerate(dense, start=1):
        scores[chunk.id] = scores.get(chunk.id, 0) + 1.0 / (k + rank)
    for rank, chunk in enumerate(sparse, start=1):
        scores[chunk.id] = scores.get(chunk.id, 0) + 1.0 / (k + rank)
    unique_chunks = {c.id: c for c in dense + sparse}
    fused = [(unique_chunks[cid], sc) for cid, sc in scores.items()]
    fused.sort(key=lambda x: x[1], reverse=True)
    return fused

# ---------- Reranking ----------

RERANK_SNIPPET_CHARS = 1200

RERANK_PROMPT = (
    "You are given a user query and numbered document snippets.\n"
    "Rate how useful each snippet is for answering the query, from 0 (irrelevant) to 10 (directly answers it).\n"
    'Respond with ONLY a JSON array, one object per snippet, like [{{"id": 1, "score": 7}}, {{"id": 2, "score": 0}}].\n'
    "Use the snippet numbers as ids. No prose, no code fences.\n\n"
    "Query: {query}\n\n"
    "Snippets:\n{context}\n"
)


def parse_rerank_scores(raw: str, num_snippets: int) -> Optional[Dict[int, float]]:
    """Parse reranker output into {snippet_number: score}. Returns None if unusable."""
    if not raw:
        return None
    text = re.sub(r"```(?:json)?", "", raw).strip()
    data: Any = None
    try:
        data = json.loads(text)
    except (ValueError, TypeError):
        match = re.search(r"\[.*\]", text, re.DOTALL)
        if match:
            try:
                data = json.loads(match.group(0))
            except (ValueError, TypeError):
                data = None
    if isinstance(data, dict):
        data = next((v for v in data.values() if isinstance(v, list)), None)
    if not isinstance(data, list):
        return None

    scores: Dict[int, float] = {}
    for item in data:
        if not isinstance(item, dict):
            continue
        try:
            snippet_id = int(item.get("id"))
            score = float(item.get("score"))
        except (TypeError, ValueError):
            continue
        if 1 <= snippet_id <= num_snippets and snippet_id not in scores:
            scores[snippet_id] = score
    return scores or None


def rerank_chunks(query: str, chunks: List[Chunk], top_n: int = 5) -> List[Chunk]:
    """Rerank chunks with the Groq LLM. Falls back to the incoming (RRF) order on any failure."""
    if not chunks:
        return []
    fallback = chunks[:top_n]
    from service import get_llm, llm_text  # local import: service imports this module lazily

    context = "\n\n".join(
        f"[{i}] {c.content[:RERANK_SNIPPET_CHARS]}" for i, c in enumerate(chunks, start=1)
    )
    try:
        resp = get_llm().invoke(RERANK_PROMPT.format(query=query, context=context))
        raw = llm_text(resp)
    except Exception as exc:  # network/API errors must not break chat
        logger.warning("Reranker call failed, using RRF order: %s", exc)
        return fallback

    scores = parse_rerank_scores(raw, len(chunks))
    if scores is None:
        logger.warning("Reranker returned unusable output, using RRF order: %.200s", raw)
        return fallback

    # Stable sort: unscored snippets sink below scored ones but keep their RRF order.
    order = sorted(
        range(len(chunks)),
        key=lambda i: scores.get(i + 1, float("-inf")),
        reverse=True,
    )
    return [chunks[i] for i in order[:top_n]]

# ---------- Orchestrator ----------


async def hybrid_retrieve(session: AsyncSession, session_id: int, query: str) -> List[Chunk]:
    """Perform hybrid retrieval and optional reranking, returning final Chunk list."""
    start = time.time()
    query_vec = await asyncio.to_thread(embed_query, query)
    logger.info("Embedding latency: %.2f s", time.time() - start)

    dense = await dense_retrieve(session, session_id, query_vec, top_k=50)
    logger.info("Dense retrieval count: %d", len(dense))
    if ENABLE_SPARSE:
        sparse = await sparse_retrieve(session, session_id, query, top_k=50)
        logger.info("Sparse retrieval count: %d", len(sparse))
    else:
        sparse = []
    fused = reciprocal_rank_fusion(dense, sparse, k=RRF_K)
    top_candidates = [c for c, _ in fused[:CANDIDATE_COUNT]]
    logger.info("Fusion produced %d candidates", len(top_candidates))
    final_chunks = (
        await asyncio.to_thread(rerank_chunks, query, top_candidates, FINAL_TOP_N)
        if top_candidates
        else []
    )
    logger.info("Hybrid retrieval completed, returning %d chunks", len(final_chunks))
    return final_chunks
