"""Storage layout, embedding-model failures, sparse query building, DB guard."""
import asyncio

import pytest
from sqlmodel import select

import database
import embeddings
import hybrid_search
import service
from database import async_session
from models import Document
from test_rag_pipeline import FakeLLM, create_session_with_chunks, create_user, make_pdf, run

UNAVAILABLE = "Embedding model unavailable: ConnectionError: could not download model files"


@pytest.fixture
def storage(monkeypatch, tmp_path):
    monkeypatch.setattr(service, "STORAGE_DIR", tmp_path)
    monkeypatch.setattr(service, "LEGACY_STORAGE_DIR", tmp_path / "legacy")
    monkeypatch.setattr(service, "get_llm", lambda **_: FakeLLM("Summary."))
    return tmp_path


@pytest.fixture
def model_offline(monkeypatch):
    """Simulate the first run with no network: the model can't be downloaded."""
    def offline(*args, **kwargs):
        raise embeddings.EmbeddingUnavailableError("ConnectionError: could not download model files")

    monkeypatch.setattr(embeddings, "embed_texts", offline)
    monkeypatch.setattr(embeddings, "embed_query", offline)


def all_files(root):
    return sorted(p for p in root.rglob("*") if p.is_file())


def documents_in(session_id):
    async def _load():
        async with async_session() as db:
            rows = await db.execute(select(Document).where(Document.session_id == session_id))
            return rows.scalars().all()

    return run(_load())


# ---------- storage collisions ----------

def test_same_filename_twice_produces_two_distinct_files(client, storage):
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
    current = storage / "7" / f"3_{'a' * 32}.pdf"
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


# ---------- embedding model unavailable ----------

def test_upload_with_model_unavailable_returns_503_and_leaves_nothing(client, storage, model_offline):
    owner = create_user("owner@example.com")
    session_id = client.post("/sessions", json={"name": "Docs"}, headers=owner.headers).json()["id"]

    response = client.post(
        f"/sessions/{session_id}/upload",
        files={"file": ("report.pdf", make_pdf([["Some text."]]), "application/pdf")},
        headers=owner.headers,
    )

    assert response.status_code == 503
    assert response.json() == {"detail": UNAVAILABLE}
    assert documents_in(session_id) == []
    assert all_files(storage) == []


def test_chat_with_model_unavailable_returns_503(client, model_offline):
    owner = create_user("owner@example.com")
    seeded = create_session_with_chunks(owner.id, [(1, "Some content.")])

    response = client.post(
        f"/sessions/{seeded.id}/chat", json={"query": "question?"}, headers=owner.headers
    )

    assert response.status_code == 503
    assert response.json() == {"detail": UNAVAILABLE}


# ---------- sparse query building ----------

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


# ---------- database guard ----------

@pytest.mark.parametrize(
    "url", ["sqlite+aiosqlite:///./meeting_assistant.db", "mysql+aiomysql://u:p@localhost/db"]
)
def test_require_postgres_refuses_other_drivers(url):
    with pytest.raises(RuntimeError) as error:
        database.require_postgres(url)
    assert str(error.value) == (
        "Briefly needs PostgreSQL with pgvector. SQLite is only used by the unit tests."
    )


@pytest.mark.parametrize(
    "url",
    [
        "postgresql+asyncpg://u:p@localhost:5432/db",
        # As Supabase shows it: normalised to asyncpg.
        "postgresql://u:p@aws-0-eu-west-1.pooler.supabase.com:5432/postgres?sslmode=require",
        "postgres://u:p@localhost/db",
    ],
)
def test_require_postgres_accepts_postgres_urls(url):
    database.require_postgres(url)
