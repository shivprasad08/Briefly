"""PDF text sanitising and generic 500 responses."""
import io

import pytest
from pypdf import PdfReader
from sqlalchemy import event, exc, select

import service
from citations import build_citations
from database import async_session, engine
from models import Chunk, Document
from service import sanitize_page_text
from test_rag_pipeline import (
    NUL_CMAP,
    NUL_PDF_LINES,
    FakeLLM,
    create_session_with_chunks,
    create_user,
    make_cmap_pdf,
    make_pdf,
    run,
)


# ---------- sanitize_page_text ----------

def test_strips_nul_and_control_characters_but_keeps_newlines_and_tabs():
    raw = "Budget\x00 approved\x01\x02\x1f\x7f\x85in\x9f March.\nNext\tline\x0cpage two\r\nend\rx"
    assert sanitize_page_text(raw) == (
        "Budget approved\nin March.\nNext\tline\npage two\nend\nx"
    )


def test_removes_lone_surrogates():
    assert sanitize_page_text("ok\ud800 text\udfff end") == "ok text end"
    # Real astral characters (a single code point in Python) are kept.
    assert sanitize_page_text("math 𝛼 here") == "math 𝛼 here"


def test_expands_ligatures():
    assert sanitize_page_text("ﬁnal ﬂow, eﬀect, oﬃce, baﬄe") == "final flow, effect, office, baffle"


def test_keeps_greek_math_and_accents():
    text = "α-β ratio ≤ ∑ xᵢ² ± 3σ, by José Müller and François Ångström; ∞ ≠ 0"
    assert sanitize_page_text(text) == text


def test_normalises_to_nfc():
    decomposed = "José Müller"  # e + combining acute, u + combining diaeresis
    assert sanitize_page_text(decomposed) == "José Müller"


def test_empty_and_none_like_input():
    assert sanitize_page_text("") == ""
    assert sanitize_page_text("\x00\x01") == ""


def test_safe_filename_strips_control_characters():
    assert service.safe_filename("../re\x00port\x07\n.pdf") == "report .pdf"


# ---------- a real PDF that makes pypdf emit NULs ----------

def test_generated_pdf_really_produces_nul_and_extract_pages_cleans_it(tmp_path):
    pdf = make_cmap_pdf(NUL_PDF_LINES, NUL_CMAP)
    raw = PdfReader(io.BytesIO(pdf)).pages[0].extract_text()
    # Precondition: this is the failure mode from production.
    assert "\x00" in raw and "\x01" in raw and "ﬁ" in raw

    path = tmp_path / "nul.pdf"
    path.write_bytes(pdf)
    (page,) = service.extract_pages(str(path))

    assert "\x00" not in page and "\x01" not in page and "ﬁ" not in page
    assert "The final budget of 2 million euros was approved in March." in page
    assert "finance team" in page


@pytest.fixture
def storage(monkeypatch, tmp_path):
    monkeypatch.setattr(service, "STORAGE_DIR", tmp_path)
    monkeypatch.setattr(service, "get_llm", lambda **_: FakeLLM("Summary\x00 with a ﬁnal NUL."))
    return tmp_path


def load_document_and_chunks(document_id):
    async def _load():
        async with async_session() as db:
            doc = await db.get(Document, document_id)
            chunks = (await db.execute(select(Chunk).where(Chunk.document_id == document_id))).scalars().all()
            return doc, chunks

    return run(_load())


def test_upload_of_nul_pdf_stores_clean_text_with_exact_offsets_and_quotes(client, storage):
    owner = create_user("owner@example.com")
    session_id = client.post("/sessions", json={"name": "Docs"}, headers=owner.headers).json()["id"]

    response = client.post(
        f"/sessions/{session_id}/upload",
        files={"file": ("nul.pdf", make_cmap_pdf(NUL_PDF_LINES, NUL_CMAP), "application/pdf")},
        headers=owner.headers,
    )
    assert response.status_code == 200, response.text

    document, chunks = load_document_and_chunks(response.json()["document_id"])
    (page_text,) = service.extract_pages(str(storage / document.file_path))
    for chunk in chunks:
        assert "\x00" not in chunk.content
        assert page_text[chunk.char_start:chunk.char_end] == chunk.content

    # The stored summary (LLM output) is sanitised too.
    session = client.get(f"/sessions/{session_id}", headers=owner.headers).json()
    assert "\x00" not in session["current_summary"]

    sources = [{"document_id": document.id, "filename": "nul.pdf", "page": 1,
                "chunk_id": chunks[0].id, "content": chunks[0].content}]
    _, citations = build_citations("The final budget was approved in March [1].", sources)
    assert citations[0]["quote"] == "The final budget of 2 million euros was approved in March."
    assert citations[0]["quote"] in chunks[0].content


# ---------- generic 500s ----------

@pytest.fixture
def chunk_insert_fails():
    """Make the DB reject chunk INSERTs the way asyncpg rejected NUL bytes."""
    def fail(conn, cursor, statement, parameters, context, executemany):
        if statement.lstrip().upper().startswith("INSERT INTO CHUNK"):
            raise exc.DataError(
                statement,
                parameters,
                Exception('invalid byte sequence for encoding "UTF8": 0x00'),
            )

    event.listen(engine.sync_engine, "before_cursor_execute", fail)
    yield
    event.remove(engine.sync_engine, "before_cursor_execute", fail)


def test_db_error_during_upload_returns_generic_500_and_leaves_nothing(client, storage, chunk_insert_fails):
    owner = create_user("owner@example.com")
    session_id = client.post("/sessions", json={"name": "Docs"}, headers=owner.headers).json()["id"]

    response = client.post(
        f"/sessions/{session_id}/upload",
        files={"file": ("report.pdf", make_pdf([["Budget approved in March."]]), "application/pdf")},
        headers=owner.headers,
    )

    assert response.status_code == 500
    assert response.json() == {"detail": "Couldn't process this PDF. Please try again or use another file."}
    body = response.text.lower()
    for leaked in ("sqlalchemy", "insert", "chunk", "utf8", "budget", "0.01", "[sql"):
        assert leaked not in body

    async def counts():
        async with async_session() as db:
            docs = (await db.execute(select(Document).where(Document.session_id == session_id))).all()
            chunks = (await db.execute(select(Chunk))).all()
            return len(docs), len(chunks)

    assert run(counts()) == (0, 0)
    assert [p for p in storage.rglob("*") if p.is_file()] == []
    # The session is usable again after the rolled-back transaction.
    assert client.get(f"/sessions/{session_id}/documents", headers=owner.headers).json() == []


def test_unexpected_chat_error_returns_generic_500(client, monkeypatch):
    owner = create_user("owner@example.com")
    seeded = create_session_with_chunks(owner.id, [(1, "Secret content about budgets.")])

    def broken_llm(**_):
        raise RuntimeError("INSERT INTO messages ... Secret content about budgets [0.1, 0.2]")

    monkeypatch.setattr(service, "get_llm", broken_llm)
    response = client.post(
        f"/sessions/{seeded.id}/chat", json={"query": "budget?"}, headers=owner.headers
    )

    assert response.status_code == 500
    assert response.json() == {"detail": "Something went wrong answering this question."}
    assert "secret" not in response.text.lower() and "insert" not in response.text.lower()
