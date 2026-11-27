"""Storage layout, Mistral rate limits/errors, sparse query building, DB guard."""
import asyncio
from types import SimpleNamespace

import pytest
from sqlmodel import select

import database
import hybrid_search
import service
from config import EMBEDDING_DIM
from database import async_session
from models import Document
from test_rag_pipeline import FakeLLM, create_user, make_pdf, run


@pytest.fixture
def storage(monkeypatch, tmp_path):
    monkeypatch.setattr(service, "STORAGE_DIR", tmp_path)
    monkeypatch.setattr(service, "LEGACY_STORAGE_DIR", tmp_path / "legacy")
    monkeypatch.setattr(service, "get_llm", lambda: FakeLLM("Summary."))
    return tmp_path


def fake_embed(texts):
    return [[0.01] * EMBEDDING_DIM for _ in texts]


def all_files(root):
    return sorted(p for p in root.rglob("*") if p.is_file())


def documents_in(session_id):
    async def _load():
        async with async_session() as db:
            rows = await db.execute(select(Document).where(Document.session_id == session_id))
            return rows.scalars().all()

    return run(_load())


# ---------- 1. storage collisions ----------

def test_same_filename_twice_produces_two_distinct_files(client, storage, monkeypatch):
    monkeypatch.setattr(hybrid_search, "embed_chunks", fake_embed)
    owner = create_user("owner@example.com")
    session_id = client.post("/sessions", json={"name": "Docs"}, headers=owner.headers).json()["id"]

    pdfs = [make_pdf([["First version of the report."]]), make_pdf([["Second version, revised."]])]
    ids = []
    for pdf in pdfs:
        response = client.post(
            f"/sessions/{session_id}/upload",
            files={"file": ("report.pdf", pdf, "application/pdf")},
            headers=owner.headers,
        )
        assert response.status_code == 200, response.text
        ids.append(response.json()["document_id"])

    files = all_files(storage)
    assert len(files) == 2
    assert all(f.parent == storage / str(session_id) for f in files)

    documents = {d.id: d for d in documents_in(session_id)}
    assert {d.filename for d in documents.values()} == {"report.pdf"}
    assert len({d.file_path for d in documents.values()}) == 2

    for document_id, pdf in zip(ids, pdfs):
        assert documents[document_id].file_path.startswith(f"{session_id}/{document_id}_")
        served = client.get(
            f"/sessions/{session_id}/documents/{document_id}/file", headers=owner.headers
        )
        assert served.status_code == 200
        assert served.content == pdf


def test_resolve_document_path_uses_file_path_and_legacy_fallback_only_when_null(storage):
    current = storage / "7" / "3_" f"{'a' * 32}.pdf"
    current.parent.mkdir(parents=True)
    current.write_bytes(b"%PDF current")
    legacy = storage / "session_7_report.pdf"
    legacy.write_bytes(b"%PDF legacy")

    with_path = Document(id=3, session_id=7, filename="report.pdf", file_path=f"7/3_{'a' * 32}.pdf")
    assert service.resolve_document_path(with_path) == current

    # NULL file_path: old name-based lookup.
    null_path = Document(id=4, session_id=7, filename="report.pdf", file_path=None)
    assert service.resolve_document_path(null_path) == legacy

    # Current-format path whose file is gone: no guessing by filename.
    missing = Document(id=5, session_id=7, filename="report.pdf", file_path=f"7/5_{'b' * 32}.pdf")
    assert service.resolve_document_path(missing) is None


# ---------- 4. Mistral limits and errors ----------

class FakeResponse:
    def __init__(self, status, payload=None, headers=None):
        self.status_code = status
        self._payload = payload or {}
        self.headers = headers or {}

    def json(self):
        return self._payload


def ok_payload(n):
    return {"data": [{"index": i, "embedding": [0.1] * EMBEDDING_DIM} for i in range(n)]}


@pytest.fixture
def mistral(monkeypatch):
    """Fake requests.post + clock so no real sleeping happens."""
    state = SimpleNamespace(responses=[], calls=[], sleeps=[], now=1000.0)

    def post(url, headers, json, timeout):
        state.calls.append((state.now, json))
        return state.responses.pop(0)

    def sleep(seconds):
        state.sleeps.append(seconds)
        state.now += seconds

    monkeypatch.setattr(hybrid_search, "MISTRAL_API_KEY", "test-key")
    monkeypatch.setattr(hybrid_search.requests, "post", post)
    monkeypatch.setattr(hybrid_search, "_sleep", sleep)
    monkeypatch.setattr(hybrid_search, "_monotonic", lambda: state.now)
    monkeypatch.setattr(hybrid_search, "_last_request_at", 0.0)
    return state


def test_batches_are_spaced_to_respect_rate_limit(mistral, monkeypatch):
    monkeypatch.setattr(hybrid_search, "EMBEDDING_BATCH_SIZE", 2)
    mistral.responses = [FakeResponse(200, ok_payload(2)), FakeResponse(200, ok_payload(2)), FakeResponse(200, ok_payload(1))]

    vectors = hybrid_search.embed_chunks(["a", "b", "c", "d", "e"])

    assert len(vectors) == 5
    times = [t for t, _ in mistral.calls]
    assert len(times) == 3
    gaps = [later - earlier for earlier, later in zip(times, times[1:])]
    assert all(gap >= hybrid_search.MISTRAL_MIN_INTERVAL_SECONDS for gap in gaps)


def test_429_retries_honouring_retry_after(mistral):
    mistral.responses = [
        FakeResponse(429, headers={"Retry-After": "3"}),
        FakeResponse(429),
        FakeResponse(200, ok_payload(1)),
    ]

    vectors = hybrid_search.embed_chunks(["hello"])

    assert len(vectors) == 1
    assert len(mistral.calls) == 3
    assert 3.0 in mistral.sleeps  # Retry-After honoured
    assert 2.0 in mistral.sleeps  # exponential backoff when no header (attempt 2)


def test_429_gives_up_after_five_attempts(mistral):
    mistral.responses = [FakeResponse(429, headers={"Retry-After": "0"}) for _ in range(5)]

    with pytest.raises(hybrid_search.EmbeddingServiceError, match="rate limit"):
        hybrid_search.embed_chunks(["hello"])
    assert len(mistral.calls) == 5


@pytest.mark.parametrize("status", [401, 402])
def test_auth_errors_raise_clear_message(mistral, status):
    mistral.responses = [FakeResponse(status)]

    with pytest.raises(hybrid_search.MistralAuthError, match="Mistral API key is invalid or has no active plan"):
        hybrid_search.embed_chunks(["hello"])
    assert len(mistral.calls) == 1  # never retried


def test_upload_with_bad_mistral_key_returns_502_and_leaves_nothing(client, storage, mistral):
    mistral.responses = [FakeResponse(402)]
    owner = create_user("owner@example.com")
    session_id = client.post("/sessions", json={"name": "Docs"}, headers=owner.headers).json()["id"]

    response = client.post(
        f"/sessions/{session_id}/upload",
        files={"file": ("report.pdf", make_pdf([["Some text."]]), "application/pdf")},
        headers=owner.headers,
    )

    assert response.status_code == 502
    assert response.json() == {"detail": "Mistral API key is invalid or has no active plan"}
    assert documents_in(session_id) == []
    assert all_files(storage) == []


def test_chat_with_bad_mistral_key_returns_502(client, mistral):
    from test_rag_pipeline import create_session_with_chunks

    mistral.responses = [FakeResponse(401)]
    owner = create_user("owner@example.com")
    seeded = create_session_with_chunks(owner.id, [(1, "Some content.")])

    response = client.post(
        f"/sessions/{seeded.id}/chat", json={"query": "question?"}, headers=owner.headers
    )

    assert response.status_code == 502
    assert response.json()["detail"] == "Mistral API key is invalid or has no active plan"


# ---------- 2. sparse query building ----------

def test_or_tsquery_drops_stopwords_and_sanitises_input():
    expression = hybrid_search.build_or_tsquery(
        "What's the \"budget\" for Falcon & (marketing) | 2024?! a:* 'x' !!"
    )
    assert expression == "budget | falcon | marketing | 2024"
    for char in "&!():*'\"<>":
        assert char not in expression


@pytest.mark.parametrize("question", ["", "   ", "?!", "what is the", "a & | ! ( ) :*"])
def test_or_tsquery_none_without_usable_terms(question):
    assert hybrid_search.build_or_tsquery(question) is None


def test_sparse_retrieve_returns_empty_without_querying_when_no_terms():
    class ExplodingSession:
        async def execute(self, *args, **kwargs):
            raise AssertionError("should not query")

    assert asyncio.run(hybrid_search.sparse_retrieve(ExplodingSession(), 1, "what is the?")) == []


# ---------- 6. database guard ----------

@pytest.mark.parametrize(
    "url", ["sqlite+aiosqlite:///./meeting_assistant.db", "postgresql://u:p@localhost/db"]
)
def test_require_postgres_refuses_other_drivers(url):
    with pytest.raises(RuntimeError) as error:
        database.require_postgres(url)
    assert str(error.value) == (
        "Briefly needs PostgreSQL with pgvector. SQLite is only used by the unit tests."
    )


def test_require_postgres_accepts_asyncpg():
    database.require_postgres("postgresql+asyncpg://u:p@localhost:5432/db")
