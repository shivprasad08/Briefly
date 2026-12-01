"""Local reranking with a fastembed cross-encoder (ONNX Runtime, no API calls, no tokens).

RERANKER=local (default) scores every (question, passage) pair with RERANKER_MODEL and
keeps the best; RERANKER=none keeps the incoming RRF order. The model is loaded lazily,
once per process, and cached in backend/.models. rerank() is blocking; async callers
run it with asyncio.to_thread. Any model failure falls back to the RRF order.
"""
import logging
import threading
import time
from typing import Any, List, Optional, Sequence

from config import MODEL_CACHE_DIR, MODEL_THREADS, RERANKER, RERANKER_MODEL

logger = logging.getLogger(__name__)
# Cross-encoders read at most ~512 tokens; longer passages only cost time.
MAX_PASSAGE_CHARS = 2000

_model: Optional[Any] = None
_model_lock = threading.Lock()


def _create_model(model_name: str, cache_dir: str):
    from fastembed.rerank.cross_encoder import TextCrossEncoder

    return TextCrossEncoder(model_name=model_name, cache_dir=cache_dir, threads=MODEL_THREADS)


def is_loaded() -> bool:
    """Whether the cross-encoder is in memory (never loads it)."""
    return _model is not None


def get_model():
    """Load the cross-encoder on first use (thread-safe, once per process)."""
    global _model
    if _model is not None:
        return _model
    with _model_lock:
        if _model is None:
            started = time.perf_counter()
            MODEL_CACHE_DIR.mkdir(parents=True, exist_ok=True)
            _model = _create_model(RERANKER_MODEL, str(MODEL_CACHE_DIR))
            message = f"Reranker {RERANKER_MODEL} loaded in {time.perf_counter() - started:.1f}s"
            logger.info(message)
            print(f"[OK] {message}")
    return _model


def score_passages(query: str, passages: Sequence[str]) -> List[float]:
    """Relevance score per passage (higher is better)."""
    model = get_model()
    return [float(s) for s in model.rerank(query, [p[:MAX_PASSAGE_CHARS] for p in passages])]


def rerank(query: str, items: Sequence[Any], top_n: int, text=lambda item: item.content) -> List[Any]:
    """Return the top_n items by cross-encoder score; ties and failures keep the input order."""
    items = list(items)
    if RERANKER == "none" or len(items) <= 1:
        return items[:top_n]
    started = time.perf_counter()
    try:
        scores = score_passages(query, [text(item) for item in items])
    except Exception as exc:  # download failure, corrupt cache, ONNX error: chat must still work
        logger.warning("Reranker failed, using RRF order: %s: %s", type(exc).__name__, exc)
        return items[:top_n]
    if len(scores) != len(items):
        logger.warning("Reranker returned %d scores for %d passages; using RRF order", len(scores), len(items))
        return items[:top_n]
    order = sorted(range(len(items)), key=lambda i: scores[i], reverse=True)  # stable
    logger.info("Reranked %d candidates in %.2fs", len(items), time.perf_counter() - started)
    return [items[i] for i in order[:top_n]]
