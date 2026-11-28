import os

import pytest

import reranker
from hybrid_search import reciprocal_rank_fusion
from models import Chunk


@pytest.fixture
def mock_chunks():
    return [Chunk(id=100 + i, document_id=1, content=f"Chunk {i} content") for i in range(1, 11)]


def test_reciprocal_rank_fusion(mock_chunks):
    dense = mock_chunks[:5]
    sparse = mock_chunks[3:8]

    fused = reciprocal_rank_fusion(dense, sparse, k=60)
    fused_ids = [c.id for c, _ in fused]

    assert len(fused) == 8
    # Chunks in both lists rank highest.
    assert set(fused_ids[:2]) == {104, 105}


# ---------- local reranker (cross-encoder mocked) ----------

def test_rerank_orders_by_score_and_keeps_top_n(monkeypatch, mock_chunks):
    scores = {"Chunk 1 content": 0.1, "Chunk 2 content": 3.0, "Chunk 3 content": 1.5}
    seen = []

    def fake_scores(query, passages):
        seen.append((query, list(passages)))
        return [scores[p] for p in passages]

    monkeypatch.setattr(reranker, "score_passages", fake_scores)

    reranked = reranker.rerank("which chunk?", mock_chunks[:3], top_n=2)

    assert [c.id for c in reranked] == [102, 103]
    assert seen == [("which chunk?", ["Chunk 1 content", "Chunk 2 content", "Chunk 3 content"])]


def test_rerank_ties_keep_rrf_order(monkeypatch, mock_chunks):
    monkeypatch.setattr(reranker, "score_passages", lambda q, passages: [1.0] * len(passages))

    assert [c.id for c in reranker.rerank("q", mock_chunks[:5], top_n=3)] == [101, 102, 103]


def test_rerank_falls_back_to_rrf_order_when_the_model_fails(monkeypatch, mock_chunks):
    def broken(query, passages):
        raise RuntimeError("onnx exploded")

    monkeypatch.setattr(reranker, "score_passages", broken)

    assert [c.id for c in reranker.rerank("q", mock_chunks[:6], top_n=2)] == [101, 102]


def test_rerank_falls_back_on_wrong_score_count(monkeypatch, mock_chunks):
    monkeypatch.setattr(reranker, "score_passages", lambda q, passages: [5.0])

    assert [c.id for c in reranker.rerank("q", mock_chunks[:4], top_n=3)] == [101, 102, 103]


def test_reranker_none_keeps_rrf_order_without_scoring(monkeypatch, mock_chunks):
    monkeypatch.setattr(reranker, "RERANKER", "none")

    def never(*args):
        raise AssertionError("RERANKER=none must not score")

    monkeypatch.setattr(reranker, "score_passages", never)

    assert [c.id for c in reranker.rerank("q", mock_chunks, top_n=6)] == [101, 102, 103, 104, 105, 106]


def test_unit_tests_never_load_the_real_cross_encoder():
    with pytest.raises(AssertionError, match="must not load the real reranker"):
        reranker._create_model("x", "y")


# ---------- real model (downloads ~80 MB once into backend/.models) ----------

@pytest.mark.slow
@pytest.mark.skipif(os.getenv("RUN_SLOW") != "1", reason="set RUN_SLOW=1 to load the real model")
def test_real_cross_encoder_puts_the_relevant_passage_first(monkeypatch):
    monkeypatch.setattr(reranker, "RERANKER", "local")
    passages = [
        Chunk(id=1, document_id=1, content="Penguins huddle together to survive the Antarctic winter."),
        Chunk(id=2, document_id=1, content="The committee approved the project budget of 2 million euros in March."),
        Chunk(id=3, document_id=1, content="The cafeteria menu changes every Tuesday."),
    ]

    scores = reranker.score_passages("When was the budget approved?", [c.content for c in passages])
    ranked = reranker.rerank("When was the budget approved?", passages, top_n=3)

    assert ranked[0].id == 2
    assert scores[1] > scores[0] + 1 and scores[1] > scores[2] + 1
