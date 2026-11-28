import asyncio
import logging
import re
import time
from typing import Dict, List, Optional, Tuple

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import defer

import embeddings
import reranker
from config import (
    CANDIDATE_COUNT,
    ENABLE_SPARSE,
    FINAL_TOP_N,
    RRF_K,
)
from models import Chunk, Document

logger = logging.getLogger(__name__)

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

# ---------- Orchestrator ----------


async def hybrid_retrieve(session: AsyncSession, session_id: int, query: str) -> List[Chunk]:
    """Dense + sparse retrieval, RRF fusion, then local reranking. Returns the final chunks."""
    start = time.time()
    query_vec = await embeddings.aembed_query(query)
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
    # Local cross-encoder (or RRF order with RERANKER=none); off the event loop.
    final_chunks = (
        await asyncio.to_thread(reranker.rerank, query, top_candidates, FINAL_TOP_N)
        if top_candidates
        else []
    )
    logger.info("Hybrid retrieval completed, returning %d chunks", len(final_chunks))
    return final_chunks
