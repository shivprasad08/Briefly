import os
import re
from types import SimpleNamespace

import pytest
from sqlalchemy import text

import embeddings
import hybrid_search
import service
from models import Chunk
from tests.integration.conftest import unit_vector

pytestmark = [
    pytest.mark.postgres,
    pytest.mark.skipif(not os.getenv("TEST_DATABASE_URL"), reason="TEST_DATABASE_URL not set"),
]


async def test_generated_tsv_is_filled_on_insert(seed, pg_sessions):
    seeded = await seed([(1, "Quarterly budget forecasts were revised.", unit_vector((0, 1.0)))])

    async with pg_sessions() as db:
        tsv = (await db.execute(
            text("SELECT tsv::text FROM chunk WHERE id = :id"), {"id": seeded.chunk_ids[0]}
        )).scalar_one()

    assert "'budget'" in tsv and "'forecast'" in tsv


async def test_dense_retrieve_returns_chunks_ordered_by_distance(seed, pg_sessions):
    seeded = await seed([
        (1, "far", unit_vector((1, 1.0))),
        (2, "near", unit_vector((0, 1.0))),
        (3, "middle", unit_vector((0, 1.0), (1, 1.0))),
    ])
    # Another user's session must never leak into results.
    await seed([(1, "other session", unit_vector((0, 1.0)))], email="other@example.com")

    query = unit_vector((0, 1.0), (1, 0.1))
    async with pg_sessions() as db:
        results = await hybrid_search.dense_retrieve(db, seeded.session_id, query, top_k=10)

    assert all(isinstance(c, Chunk) for c in results)
    assert [c.content for c in results] == ["near", "middle", "far"]
    assert [c.page_number for c in results] == [2, 3, 1]


async def test_sparse_matches_question_sharing_only_two_words(seed, pg_sessions):
    seeded = await seed([
        (1, "Marketing funding increased sharply this year.", unit_vector((0, 1.0))),
        (2, "Unrelated engineering notes about deployments.", unit_vector((1, 1.0))),
    ])
    question = "How much funding did marketing receive?"  # 6 words, chunk shares 2
    assert len(question.split()) == 6

    async with pg_sessions() as db:
        # The old AND-match finds nothing...
        strict = (await db.execute(
            text("SELECT count(*) FROM chunk WHERE tsv @@ plainto_tsquery('english', :q)"),
            {"q": question},
        )).scalar_one()
        results = await hybrid_search.sparse_retrieve(db, seeded.session_id, question)
        # ...and punctuation-only or stop-word-only questions return nothing without raising.
        empty = await hybrid_search.sparse_retrieve(db, seeded.session_id, "what is it?! 'or' & |")

    assert strict == 0
    assert [c.content for c in results] == ["Marketing funding increased sharply this year."]
    assert all(isinstance(c, Chunk) for c in results)
    assert empty == []


class KeywordReranker:
    """Fake Groq reranker: scores 10 for snippets containing the keyword, else 1."""

    def __init__(self, keyword):
        self.keyword = keyword

    def invoke(self, prompt):
        scores = []
        for number, body in re.findall(r"^\[(\d+)\] (.*)$", prompt, re.MULTILINE):
            scores.append({"id": int(number), "score": 10 if self.keyword in body else 1})
        return SimpleNamespace(content=str(scores).replace("'", '"'))


async def test_hybrid_retrieve_end_to_end(seed, pg_sessions, monkeypatch):
    seeded = await seed([
        (1, "Dense favourite with no keyword overlap.", unit_vector((0, 1.0))),
        (2, "The Falcon budget approval happened in March.", unit_vector((1, 1.0))),
        (3, "Completely unrelated appendix.", unit_vector((2, 1.0))),
    ])
    monkeypatch.setattr(embeddings, "embed_query", lambda q: unit_vector((0, 1.0)))
    monkeypatch.setattr(service, "get_llm", lambda: KeywordReranker("budget"))

    async with pg_sessions() as db:
        results = await hybrid_search.hybrid_retrieve(db, seeded.session_id, "falcon budget approval")

    assert all(isinstance(c, Chunk) for c in results)
    assert {c.id for c in results} == set(seeded.chunk_ids)
    # Sparse match + reranker put the keyword chunk first despite the dense ordering.
    assert results[0].content == "The Falcon budget approval happened in March."
    assert results[0].page_number == 2
