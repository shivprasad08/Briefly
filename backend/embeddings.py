"""Local, free text embeddings via fastembed (ONNX Runtime, no torch, no API key).

- embed_texts(): document chunks (passage_embed)
- embed_query(): user questions (query_embed + the model's query instruction)

The model is loaded lazily, once per process, and cached in backend/.models.
These functions are blocking; async callers use aembed_texts()/aembed_query(),
which run them in a worker thread so the event loop stays responsive.
"""
import asyncio
import logging
import threading
import time
from typing import Any, List, Optional

from config import EMBED_BATCH_SIZE, EMBEDDING_MODEL, MODEL_CACHE_DIR, MODEL_THREADS

logger = logging.getLogger(__name__)

# Small batches keep peak memory low on a 512 MB host (EMBED_BATCH_SIZE, default 8).
BATCH_SIZE = EMBED_BATCH_SIZE

# fastembed's ONNX BGE models embed queries and passages identically (no prefix).
# The BGE v1.5 model card recommends this instruction for retrieval queries only;
# passages get no prefix. Added here exactly once because fastembed doesn't.
QUERY_INSTRUCTIONS = {
    "baai/bge-small-en-v1.5": "Represent this sentence for searching relevant passages: ",
    "baai/bge-base-en-v1.5": "Represent this sentence for searching relevant passages: ",
    "baai/bge-large-en-v1.5": "Represent this sentence for searching relevant passages: ",
}


class EmbeddingUnavailableError(RuntimeError):
    """The local embedding model could not be loaded or used. Safe to show users."""

    def __init__(self, reason: str):
        super().__init__(f"Embedding model unavailable: {reason}")


def model_dimension(model_name: str = EMBEDDING_MODEL) -> int:
    """Vector size from fastembed's model registry (no download needed)."""
    from fastembed import TextEmbedding

    try:
        return TextEmbedding.get_embedding_size(model_name)
    except ValueError as exc:
        raise RuntimeError(
            f"EMBEDDING_MODEL={model_name!r} is not a fastembed text model. "
            "See TextEmbedding.list_supported_models()."
        ) from exc


EMBEDDING_DIM = model_dimension()

_model: Optional[Any] = None
_model_lock = threading.Lock()


def _create_model(model_name: str, cache_dir: str):
    from fastembed import TextEmbedding

    # One ONNX Runtime thread (MODEL_THREADS): the free host has a tenth of a CPU, and
    # every extra thread costs memory without making anything faster.
    return TextEmbedding(model_name=model_name, cache_dir=cache_dir, threads=MODEL_THREADS)


def is_loaded() -> bool:
    """Whether the model is in memory (never loads it)."""
    return _model is not None


def get_model():
    """Load the model on first use (thread-safe, once per process)."""
    global _model
    if _model is not None:
        return _model
    with _model_lock:
        if _model is None:
            started = time.perf_counter()
            try:
                MODEL_CACHE_DIR.mkdir(parents=True, exist_ok=True)
                model = _create_model(EMBEDDING_MODEL, str(MODEL_CACHE_DIR))
                probe = list(model.passage_embed(["dimension check"]))[0]
            except Exception as exc:  # download failures, corrupt cache, ONNX errors
                raise EmbeddingUnavailableError(f"{type(exc).__name__}: {exc}") from exc
            if len(probe) != EMBEDDING_DIM:
                raise EmbeddingUnavailableError(
                    f"{EMBEDDING_MODEL} produced {len(probe)}-dim vectors, expected {EMBEDDING_DIM}"
                )
            elapsed = time.perf_counter() - started
            message = f"Embedding model {EMBEDDING_MODEL} loaded: dim={EMBEDDING_DIM}, {elapsed:.1f}s"
            logger.info(message)
            print(f"[OK] {message}")
            _model = model
    return _model


def _to_lists(vectors, expected: int) -> List[List[float]]:
    result = []
    for vector in vectors:
        values = [float(v) for v in vector]
        if len(values) != EMBEDDING_DIM:
            raise EmbeddingUnavailableError(
                f"got a {len(values)}-dim vector, expected {EMBEDDING_DIM}"
            )
        result.append(values)
    if len(result) != expected:
        raise EmbeddingUnavailableError(f"got {len(result)} vectors for {expected} inputs")
    return result


def query_text(query: str) -> str:
    return QUERY_INSTRUCTIONS.get(EMBEDDING_MODEL.lower(), "") + query


def embed_texts(texts: List[str]) -> List[List[float]]:
    """Embed document chunks (passages). Blocking."""
    if not texts:
        return []
    model = get_model()
    try:
        vectors = model.passage_embed(list(texts), batch_size=BATCH_SIZE)
        return _to_lists(vectors, len(texts))
    except EmbeddingUnavailableError:
        raise
    except Exception as exc:
        raise EmbeddingUnavailableError(f"{type(exc).__name__}: {exc}") from exc


def embed_query(query: str) -> List[float]:
    """Embed a user question. Blocking."""
    model = get_model()
    try:
        vectors = model.query_embed([query_text(query)])
        return _to_lists(vectors, 1)[0]
    except EmbeddingUnavailableError:
        raise
    except Exception as exc:
        raise EmbeddingUnavailableError(f"{type(exc).__name__}: {exc}") from exc


async def aembed_texts(texts: List[str]) -> List[List[float]]:
    return await asyncio.to_thread(embed_texts, texts)


async def aembed_query(query: str) -> List[float]:
    return await asyncio.to_thread(embed_query, query)
