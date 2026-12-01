"""Local embedding module. Unit tests use a fake fastembed model; the slow test loads the real one."""
import math
import os
import threading
import time

import numpy as np
import pytest

import embeddings

# conftest replaces these with fakes for every test; keep the real ones to test them.
from embeddings import EMBEDDING_DIM, aembed_query, aembed_texts
from embeddings import embed_query as real_embed_query
from embeddings import embed_texts as real_embed_texts


class FakeTextEmbedding:
    instances = 0

    def __init__(self, dim=EMBEDDING_DIM, delay=0.0):
        FakeTextEmbedding.instances += 1
        self.dim = dim
        self.calls = []
        time.sleep(delay)

    def _vectors(self, texts):
        return [np.full(self.dim, 0.1, dtype=np.float32) for _ in texts]

    def passage_embed(self, texts, **kwargs):
        texts = list(texts)
        self.calls.append(("passage", texts, kwargs))
        yield from self._vectors(texts)

    def query_embed(self, query, **kwargs):
        queries = [query] if isinstance(query, str) else list(query)
        self.calls.append(("query", queries, kwargs))
        yield from self._vectors(queries)


@pytest.fixture
def fake_model(monkeypatch):
    """Route model creation to FakeTextEmbedding and restore the real embed functions."""
    FakeTextEmbedding.instances = 0
    holder = {}

    def create(model_name, cache_dir, **kwargs):
        holder["model"] = FakeTextEmbedding(**holder.get("kwargs", {}))
        holder["args"] = (model_name, cache_dir)
        return holder["model"]

    monkeypatch.setattr(embeddings, "_model", None)
    monkeypatch.setattr(embeddings, "_create_model", create)
    monkeypatch.setattr(embeddings, "embed_texts", real_embed_texts)
    monkeypatch.setattr(embeddings, "embed_query", real_embed_query)
    return holder


def test_registry_dimension_for_default_model():
    assert embeddings.model_dimension("BAAI/bge-small-en-v1.5") == 384


def test_unknown_model_name_is_a_clear_error():
    with pytest.raises(RuntimeError, match="not a fastembed text model"):
        embeddings.model_dimension("not/a-real-model")


def test_model_loads_once_across_threads(fake_model):
    fake_model["kwargs"] = {"delay": 0.05}
    errors = []

    def worker():
        try:
            embeddings.embed_texts(["hello"])
        except Exception as exc:  # pragma: no cover - surfaced below
            errors.append(exc)

    threads = [threading.Thread(target=worker) for _ in range(8)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()

    assert errors == []
    assert FakeTextEmbedding.instances == 1
    assert fake_model["args"] == (embeddings.EMBEDDING_MODEL, str(embeddings.MODEL_CACHE_DIR))


def test_passages_use_passage_embed_in_small_batches_without_prefix(fake_model):
    texts = [f"chunk {i}" for i in range(70)]

    vectors = embeddings.embed_texts(texts)

    assert len(vectors) == 70 and all(len(v) == EMBEDDING_DIM for v in vectors)
    kind, sent, kwargs = fake_model["model"].calls[-1]
    assert kind == "passage"
    assert sent == texts  # passages are never prefixed
    # EMBED_BATCH_SIZE (default 8): small batches keep peak memory low on a 512 MB host.
    assert kwargs == {"batch_size": embeddings.BATCH_SIZE}
    assert embeddings.BATCH_SIZE == 8


def test_query_uses_query_embed_with_instruction_exactly_once(fake_model):
    vector = embeddings.embed_query("What was the budget?")

    assert len(vector) == EMBEDDING_DIM
    kind, sent, _ = fake_model["model"].calls[-1]
    assert kind == "query"
    instruction = embeddings.QUERY_INSTRUCTIONS["baai/bge-small-en-v1.5"]
    assert sent == [instruction + "What was the budget?"]
    assert sent[0].count(instruction) == 1


def test_wrong_dimension_model_is_rejected(fake_model):
    fake_model["kwargs"] = {"dim": 1024}

    with pytest.raises(embeddings.EmbeddingUnavailableError, match="1024-dim vectors, expected 384"):
        embeddings.embed_texts(["hello"])
    assert embeddings._model is None  # a bad model is never cached


def test_load_failure_is_readable_and_retried_next_time(fake_model, monkeypatch):
    def offline(model_name, cache_dir, **kwargs):
        raise ConnectionError("no route to huggingface.co")

    monkeypatch.setattr(embeddings, "_create_model", offline)
    with pytest.raises(embeddings.EmbeddingUnavailableError) as error:
        embeddings.embed_query("hi")
    assert str(error.value) == "Embedding model unavailable: ConnectionError: no route to huggingface.co"

    monkeypatch.setattr(embeddings, "_create_model", lambda *a, **k: FakeTextEmbedding())
    assert len(embeddings.embed_query("hi")) == EMBEDDING_DIM


async def test_async_wrappers_run_off_the_event_loop(fake_model, monkeypatch):
    main_thread = threading.get_ident()
    seen = []

    def record(texts):
        seen.append(threading.get_ident())
        return [[0.0] * EMBEDDING_DIM for _ in texts]

    monkeypatch.setattr(embeddings, "embed_texts", record)
    monkeypatch.setattr(embeddings, "embed_query", lambda q: record([q])[0])

    await aembed_texts(["a"])
    await aembed_query("b")

    assert seen and all(ident != main_thread for ident in seen)


# ---------- real model (downloads ~70-130 MB once) ----------

def cosine(a, b):
    dot = sum(x * y for x, y in zip(a, b))
    return dot / (math.sqrt(sum(x * x for x in a)) * math.sqrt(sum(y * y for y in b)))


@pytest.mark.slow
@pytest.mark.skipif(os.getenv("RUN_SLOW") != "1", reason="set RUN_SLOW=1 to load the real model")
def test_real_model_dimension_and_similarity():
    a, b, unrelated = embeddings.embed_texts([
        "The committee approved the project budget in March.",
        "In March the panel signed off on the funding for the project.",
        "Penguins huddle together to survive the Antarctic winter.",
    ])
    query = embeddings.embed_query("When was the budget approved?")

    assert len(a) == len(query) == EMBEDDING_DIM == 384
    assert cosine(a, b) > cosine(a, unrelated) + 0.1
    assert cosine(query, a) > cosine(query, unrelated)
