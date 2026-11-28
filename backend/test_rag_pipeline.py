"""End-to-end API tests for ingest, chat and file serving (embeddings and Groq mocked)."""
import asyncio
from types import SimpleNamespace

import pytest
from sqlmodel import select

import hybrid_search
import main
import service
from auth import create_access_token, get_password_hash
from embeddings import EMBEDDING_DIM
from database import async_session
from models import Chunk, ConversationMessage, Document, Session as DBSession, User


# ---------- helpers ----------

def make_pdf(pages: list[list[str]]) -> bytes:
    """Build a minimal multi-page PDF; each page is a list of text lines."""
    def escape(line: str) -> str:
        return line.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")

    page_count = len(pages)
    page_ids = [4 + 2 * i for i in range(page_count)]
    objects = {
        1: b"<< /Type /Catalog /Pages 2 0 R >>",
        2: (
            "<< /Type /Pages /Kids [" + " ".join(f"{pid} 0 R" for pid in page_ids)
            + f"] /Count {page_count} >>"
        ).encode(),
        3: b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    }
    for pid, lines in zip(page_ids, pages):
        ops = ["BT", "/F1 10 Tf", "12 TL", "40 800 Td"]
        for line in lines:
            ops += [f"({escape(line)}) Tj", "T*"]
        ops.append("ET")
        stream = "\n".join(ops).encode("latin-1")
        objects[pid] = (
            f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 842] "
            f"/Resources << /Font << /F1 3 0 R >> >> /Contents {pid + 1} 0 R >>"
        ).encode()
        objects[pid + 1] = b"<< /Length %d >>\nstream\n" % len(stream) + stream + b"\nendstream"

    out = bytearray(b"%PDF-1.4\n")
    offsets = {}
    for num in sorted(objects):
        offsets[num] = len(out)
        out += b"%d 0 obj\n" % num + objects[num] + b"\nendobj\n"
    xref = len(out)
    total = max(objects) + 1
    out += b"xref\n0 %d\n0000000000 65535 f \n" % total
    for num in range(1, total):
        out += b"%010d 00000 n \n" % offsets[num]
    out += b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (total, xref)
    return bytes(out)


def make_cmap_pdf(lines: list[bytes], to_unicode: dict[int, int]) -> bytes:
    """One-page PDF whose font has a /ToUnicode CMap, like real-world PDFs.

    Mapping a byte code to 0x0000 makes pypdf extract a genuine NUL character;
    mapping one to 0xFB01 yields the "fi" ligature. Lines are raw string bytes.
    """
    cmap = (
        "/CIDInit /ProcSet findresource begin 12 dict begin begincmap\n"
        "/CMapName /Custom def /CMapType 2 def\n"
        "1 begincodespacerange <00> <FF> endcodespacerange\n"
        f"{len(to_unicode)} beginbfchar\n"
        + "".join(f"<{code:02X}> <{uni:04X}>\n" for code, uni in to_unicode.items())
        + "endbfchar\nendcmap CMapName currentdict /CMap defineresource pop end end"
    ).encode()
    ops = [b"BT", b"/F1 10 Tf", b"12 TL", b"40 800 Td"]
    for line in lines:
        escaped = line.replace(b"\\", b"\\\\").replace(b"(", b"\\(").replace(b")", b"\\)")
        ops += [b"(" + escaped + b") Tj", b"T*"]
    ops.append(b"ET")
    stream = b"\n".join(ops)
    objects = {
        1: b"<< /Type /Catalog /Pages 2 0 R >>",
        2: b"<< /Type /Pages /Kids [4 0 R] /Count 1 >>",
        3: b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /ToUnicode 6 0 R >>",
        4: b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 842] "
           b"/Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R >>",
        5: b"<< /Length %d >>\nstream\n" % len(stream) + stream + b"\nendstream",
        6: b"<< /Length %d >>\nstream\n" % len(cmap) + cmap + b"\nendstream",
    }
    out = bytearray(b"%PDF-1.4\n")
    offsets = {}
    for num in sorted(objects):
        offsets[num] = len(out)
        out += b"%d 0 obj\n" % num + objects[num] + b"\nendobj\n"
    xref = len(out)
    out += b"xref\n0 7\n0000000000 65535 f \n"
    out += b"".join(b"%010d 00000 n \n" % offsets[num] for num in range(1, 7))
    out += b"trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % xref
    return bytes(out)


# Byte codes used by NUL_PDF_LINES: 0x80 -> "fi" ligature, 0x81 -> NUL, 0x82 -> U+0001.
NUL_CMAP = {0x80: 0xFB01, 0x81: 0x0000, 0x82: 0x0001}
NUL_PDF_LINES = [
    b"The \x80nal budget\x81 of 2 million euros was approved in March.",
    b"Spending\x81\x82 is reviewed quarterly by the \x80nance team.",
]


class FakeLLM:
    def __init__(self, answer: str):
        self.answer = answer
        self.prompts: list[str] = []

    def invoke(self, prompt):
        self.prompts.append(prompt)
        return SimpleNamespace(content=self.answer)


def run(coro):
    return asyncio.run(coro)


def create_user(email: str) -> SimpleNamespace:
    async def _create():
        async with async_session() as db:
            user = User(email=email, hashed_password=get_password_hash("password123"))
            db.add(user)
            await db.commit()
            await db.refresh(user)
            return user.id

    user_id = run(_create())
    token = create_access_token(data={"sub": email})
    return SimpleNamespace(id=user_id, headers={"Authorization": f"Bearer {token}"})


def create_session_with_chunks(user_id: int, chunks: list[tuple[int, str]]) -> SimpleNamespace:
    """Insert a session + document + chunks [(page_number, content)] directly."""
    async def _create():
        async with async_session() as db:
            session = DBSession(user_id=user_id, name="Seeded")
            db.add(session)
            await db.flush()
            document = Document(
                session_id=session.id, filename="report.pdf", file_path="missing.pdf", page_count=3
            )
            db.add(document)
            await db.flush()
            for index, (page, content) in enumerate(chunks):
                db.add(
                    Chunk(
                        document_id=document.id,
                        content=content,
                        page_number=page,
                        chunk_index=index,
                        char_start=0,
                        char_end=len(content),
                        embedding=[0.0] * EMBEDDING_DIM,
                    )
                )
            await db.commit()
            return SimpleNamespace(id=session.id, document_id=document.id)

    return run(_create())


@pytest.fixture
def mocked_services(monkeypatch, tmp_path):
    """Isolate storage and replace Groq (embeddings are faked by conftest)."""
    monkeypatch.setattr(service, "STORAGE_DIR", tmp_path)
    llm = FakeLLM("A short summary.")
    monkeypatch.setattr(service, "get_llm", lambda **_: llm)
    return SimpleNamespace(storage=tmp_path, llm=llm)


PAGE_TEXT = {
    1: ["Page one introduces the Falcon project and its goals."],
    # Long enough to need several chunks on one page.
    2: [f"Line {i} of page two discusses budget planning for the Falcon rollout." for i in range(40)],
    3: ["Page three lists the final conclusions and next steps."],
}


# ---------- D. per-page chunking ----------

def test_three_page_pdf_gets_chunks_with_page_numbers(client, mocked_services):
    owner = create_user("owner@example.com")
    session_id = client.post("/sessions", json={"name": "Docs"}, headers=owner.headers).json()["id"]

    pdf = make_pdf([PAGE_TEXT[1], PAGE_TEXT[2], PAGE_TEXT[3]])
    response = client.post(
        f"/sessions/{session_id}/upload",
        files={"file": ("falcon.pdf", pdf, "application/pdf")},
        headers=owner.headers,
    )
    assert response.status_code == 200, response.text
    document_id = response.json()["document_id"]

    # Stored as STORAGE_DIR/{session_id}/{document_id}_{uuid}.pdf; filename is display-only.
    stored = list((mocked_services.storage / str(session_id)).iterdir())
    assert len(stored) == 1 and stored[0].name.startswith(f"{document_id}_")

    async def load():
        async with async_session() as db:
            doc = await db.get(Document, document_id)
            chunks = (
                await db.execute(
                    select(Chunk).where(Chunk.document_id == document_id).order_by(Chunk.chunk_index)
                )
            ).scalars().all()
            return doc, chunks

    document, chunks = run(load())
    assert document.page_count == 3
    assert {c.page_number for c in chunks} == {1, 2, 3}
    assert [c.chunk_index for c in chunks] == list(range(len(chunks)))
    assert sum(1 for c in chunks if c.page_number == 2) > 1
    assert "Falcon project" in next(c.content for c in chunks if c.page_number == 1)
    assert "conclusions" in next(c.content for c in chunks if c.page_number == 3)

    assert document.filename == "falcon.pdf"
    assert document.file_path == f"{session_id}/{stored[0].name}"
    page_texts = service.extract_pages(str(stored[0]))
    for chunk in chunks:
        assert page_texts[chunk.page_number - 1][chunk.char_start:chunk.char_end] == chunk.content
        assert len(chunk.embedding) == EMBEDDING_DIM

    listed = client.get(f"/sessions/{session_id}/documents", headers=owner.headers).json()
    assert listed[0]["page_count"] == 3

    # F. the stored PDF is served back to its owner.
    file_response = client.get(
        f"/sessions/{session_id}/documents/{document_id}/file", headers=owner.headers
    )
    assert file_response.status_code == 200
    assert file_response.headers["content-type"] == "application/pdf"
    assert file_response.content == pdf


def test_failed_ingest_removes_file_and_document(client, mocked_services):
    owner = create_user("owner@example.com")
    session_id = client.post("/sessions", json={"name": "Docs"}, headers=owner.headers).json()["id"]

    response = client.post(
        f"/sessions/{session_id}/upload",
        files={"file": ("../blank.pdf", make_pdf([[]]), "application/pdf")},
        headers=owner.headers,
    )

    assert response.status_code == 400
    assert "no extractable text" in response.json()["detail"]
    assert [p for p in mocked_services.storage.rglob("*") if p.is_file()] == []
    assert client.get(f"/sessions/{session_id}/documents", headers=owner.headers).json() == []


# ---------- B/E. chat ----------

def test_chat_answers_with_citations_when_chunks_exist(client, mocked_services, monkeypatch):
    owner = create_user("owner@example.com")
    seeded = create_session_with_chunks(
        owner.id,
        [
            (1, "The Falcon project began in March 2024. It is led by the platform team."),
            (3, "The approved budget is 2 million euros. Spending is reviewed quarterly."),
        ],
    )

    async def fake_retrieve(db, session_id, query):
        assert session_id == seeded.id
        result = await db.execute(select(Chunk).order_by(Chunk.chunk_index))
        return list(result.scalars().all())

    monkeypatch.setattr(hybrid_search, "hybrid_retrieve", fake_retrieve)
    mocked_services.llm.answer = (
        "## Budget\n- The approved budget is 2 million euros [2].\n"
        "- The project began in March 2024 [1]."
    )

    response = client.post(
        f"/sessions/{seeded.id}/chat", json={"query": "What is the budget?"}, headers=owner.headers
    )
    assert response.status_code == 200, response.text
    body = response.json()

    assert "Vector store not found" not in body["response"]
    assert "No documents uploaded" not in body["response"]
    # Renumbered by first appearance: old [2] -> [1], old [1] -> [2].
    assert body["response"] == (
        "## Budget\n- The approved budget is 2 million euros [1].\n"
        "- The project began in March 2024 [2]."
    )
    assert [(c["n"], c["page"], c["filename"]) for c in body["citations"]] == [
        (1, 3, "report.pdf"),
        (2, 1, "report.pdf"),
    ]
    assert body["citations"][0]["quote"] == "The approved budget is 2 million euros."
    assert body["citations"][1]["quote"] == "The Falcon project began in March 2024."

    prompt = mocked_services.llm.prompts[-1]
    assert "[1] (report.pdf, p. 1)" in prompt and "[2] (report.pdf, p. 3)" in prompt

    # Citations are persisted and returned with the conversation history.
    history = client.get(f"/conversations/{body['conversation_id']}", headers=owner.headers).json()
    assistant = [m for m in history["messages"] if m["role"] == "assistant"]
    assert assistant[0]["citations"] == body["citations"]

    async def stored():
        async with async_session() as db:
            rows = await db.execute(
                select(ConversationMessage).where(ConversationMessage.role == "assistant")
            )
            return rows.scalars().one().citations

    assert run(stored()) == body["citations"]


def test_chat_without_chunks_says_no_documents(client, mocked_services):
    owner = create_user("owner@example.com")
    session_id = client.post("/sessions", json={"name": "Empty"}, headers=owner.headers).json()["id"]

    body = client.post(
        f"/sessions/{session_id}/chat", json={"query": "anything"}, headers=owner.headers
    ).json()

    assert body["response"] == service.NO_DOCUMENTS_ANSWER
    assert body["citations"] == []


# ---------- ownership ----------

def test_other_users_session_returns_404_for_chat_and_file(client, mocked_services):
    owner = create_user("owner@example.com")
    intruder = create_user("intruder@example.com")
    seeded = create_session_with_chunks(owner.id, [(1, "Secret content.")])

    chat = client.post(
        f"/sessions/{seeded.id}/chat", json={"query": "leak it"}, headers=intruder.headers
    )
    assert chat.status_code == 404

    file_response = client.get(
        f"/sessions/{seeded.id}/documents/{seeded.document_id}/file", headers=intruder.headers
    )
    assert file_response.status_code == 404

    # Using the intruder's own session id with the owner's document id is also a 404.
    own_session = client.post("/sessions", json={"name": "Mine"}, headers=intruder.headers).json()["id"]
    cross = client.get(
        f"/sessions/{own_session}/documents/{seeded.document_id}/file", headers=intruder.headers
    )
    assert cross.status_code == 404
