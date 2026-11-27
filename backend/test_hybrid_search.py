from unittest.mock import MagicMock

import pytest

import service
from hybrid_search import parse_rerank_scores, reciprocal_rank_fusion, rerank_chunks
from models import Chunk


@pytest.fixture
def mock_chunks():
    # Database ids deliberately differ from the 1-based snippet numbers.
    return [Chunk(id=100 + i, document_id=1, content=f"Chunk {i} content") for i in range(1, 11)]


def fake_llm(content=None, error=None):
    llm = MagicMock()
    if error is not None:
        llm.invoke.side_effect = error
    else:
        llm.invoke.return_value = MagicMock(content=content)
    return llm


def test_reciprocal_rank_fusion(mock_chunks):
    dense = mock_chunks[:5]
    sparse = mock_chunks[3:8]

    fused = reciprocal_rank_fusion(dense, sparse, k=60)
    fused_ids = [c.id for c, _ in fused]

    assert len(fused) == 8
    # Chunks in both lists rank highest.
    assert set(fused_ids[:2]) == {104, 105}


def test_rerank_maps_snippet_numbers_to_chunks(monkeypatch, mock_chunks):
    llm = fake_llm('[{"id": 1, "score": 9.5}, {"id": 2, "score": 2.0}, {"id": 3, "score": 8.0}]')
    monkeypatch.setattr(service, "get_llm", lambda: llm)

    reranked = rerank_chunks("test query", mock_chunks[:3], top_n=2)

    assert [c.id for c in reranked] == [101, 103]
    prompt = llm.invoke.call_args.args[0]
    assert "[1] Chunk 1 content" in prompt and "[3] Chunk 3 content" in prompt


def test_rerank_handles_code_fences_and_extra_text(monkeypatch, mock_chunks):
    raw = 'Here you go:\n```json\n[{"id": "2", "score": "7"}, {"id": 1, "score": 3}]\n```'
    monkeypatch.setattr(service, "get_llm", lambda: fake_llm(raw))

    reranked = rerank_chunks("q", mock_chunks[:3], top_n=3)

    # Snippet 3 was unscored: it sinks below the scored ones.
    assert [c.id for c in reranked] == [102, 101, 103]


@pytest.mark.parametrize(
    "raw",
    [
        "not json at all",
        '{"id": 1, "score": 5}',  # object, not a list
        '[{"id": 99, "score": 5}]',  # unknown snippet numbers only
        '[{"score": 5}, "junk", 3]',
        "",
    ],
)
def test_rerank_falls_back_to_rrf_order_on_bad_json(monkeypatch, mock_chunks, raw):
    monkeypatch.setattr(service, "get_llm", lambda: fake_llm(raw))

    reranked = rerank_chunks("q", mock_chunks[:6], top_n=4)

    assert [c.id for c in reranked] == [101, 102, 103, 104]


def test_rerank_falls_back_when_llm_errors(monkeypatch, mock_chunks):
    monkeypatch.setattr(service, "get_llm", lambda: fake_llm(error=RuntimeError("groq down")))

    reranked = rerank_chunks("q", mock_chunks[:6], top_n=2)

    assert [c.id for c in reranked] == [101, 102]


def test_parse_rerank_scores_accepts_wrapped_list():
    assert parse_rerank_scores('{"results": [{"id": 2, "score": 4}]}', 3) == {2: 4.0}
