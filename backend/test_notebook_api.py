"""Notebook (session) API used by the frontend, OpenAPI shape, and answer style rules."""
from types import SimpleNamespace

import pytest
from sqlmodel import select

import hybrid_search
import service
from database import async_session
from main import app
from models import Chunk, Conversation, ConversationMessage, Document
from test_rag_pipeline import FakeLLM, create_user, make_pdf, run


@pytest.fixture
def notebook_env(monkeypatch, tmp_path):
    monkeypatch.setattr(service, "STORAGE_DIR", tmp_path)
    llm = FakeLLM("A short summary.")
    monkeypatch.setattr(service, "get_llm", lambda **_: llm)

    async def retrieve_all(db, session_id, query):
        rows = await db.execute(
            select(Chunk).join(Document).where(Document.session_id == session_id).order_by(Chunk.id)
        )
        return list(rows.scalars().all())

    monkeypatch.setattr(hybrid_search, "hybrid_retrieve", retrieve_all)
    return SimpleNamespace(storage=tmp_path, llm=llm)


def new_notebook(client, user, name="Research"):
    response = client.post("/sessions", json={"name": name}, headers=user.headers)
    assert response.status_code == 200, response.text
    return response.json()


def upload(client, user, session_id, name="report.pdf", lines=("The budget was approved in March.",)):
    return client.post(
        f"/sessions/{session_id}/upload",
        files={"file": (name, make_pdf([list(lines), ["Second page text."]]), "application/pdf")},
        headers=user.headers,
    )


def count(model):
    async def _count():
        async with async_session() as db:
            return len((await db.execute(select(model))).all())

    return run(_count())


def test_new_session_has_frontend_fields(client):
    owner = create_user("owner@example.com")
    created = new_notebook(client, owner)

    assert created["document_count"] == 0
    assert created["last_question"] is None
    assert created["updated_at"] == created["created_at"]


def test_upload_response_and_session_summary_fields(client, notebook_env):
    owner = create_user("owner@example.com")
    older = new_notebook(client, owner, "Older")
    notebook = new_notebook(client, owner, "Newer")

    response = upload(client, owner, older["id"])
    assert response.status_code == 200, response.text
    body = response.json()
    assert set(body) == {"document_id", "filename", "page_count", "status", "summary_updated", "summary_pending"}
    assert body["page_count"] == 2 and body["filename"] == "report.pdf"

    chat_response = client.post(
        f"/sessions/{older['id']}/chat", json={"query": "When was the budget approved?"},
        headers=owner.headers,
    )
    assert chat_response.status_code == 200, chat_response.text

    listed = client.get("/sessions", headers=owner.headers).json()
    # Recent activity first: the older notebook now has an upload and a chat.
    assert [s["name"] for s in listed] == ["Older", "Newer"]
    first = listed[0]
    assert first["document_count"] == 1
    assert first["last_question"] == "When was the budget approved?"
    assert first["updated_at"] > first["created_at"]
    assert listed[1]["document_count"] == 0 and listed[1]["id"] == notebook["id"]

    detail = client.get(f"/sessions/{older['id']}", headers=owner.headers).json()
    assert detail == first


def test_conversations_are_scoped_to_their_notebook(client, notebook_env):
    owner = create_user("owner@example.com")
    intruder = create_user("intruder@example.com")
    a = new_notebook(client, owner, "A")
    b = new_notebook(client, owner, "B")
    upload(client, owner, a["id"])
    upload(client, owner, b["id"])

    first = client.post(f"/sessions/{a['id']}/chat", json={"query": "budget?"}, headers=owner.headers).json()
    again = client.post(
        f"/sessions/{a['id']}/chat",
        json={"query": "and the month?", "conversation_id": first["conversation_id"]},
        headers=owner.headers,
    ).json()
    assert again["conversation_id"] == first["conversation_id"]

    conversations = client.get(f"/sessions/{a['id']}/conversations", headers=owner.headers).json()
    assert [c["id"] for c in conversations] == [first["conversation_id"]]
    assert client.get(f"/sessions/{b['id']}/conversations", headers=owner.headers).json() == []

    # Reusing notebook A's conversation in notebook B is refused.
    cross = client.post(
        f"/sessions/{b['id']}/chat",
        json={"query": "budget?", "conversation_id": first["conversation_id"]},
        headers=owner.headers,
    )
    assert cross.status_code == 404

    # Another user can't list them.
    assert client.get(f"/sessions/{a['id']}/conversations", headers=intruder.headers).status_code == 404

    history = client.get(f"/conversations/{first['conversation_id']}", headers=owner.headers).json()
    assert [m["role"] for m in history["messages"]] == ["user", "assistant", "user", "assistant"]


def test_deleting_a_notebook_removes_everything(client, notebook_env):
    owner = create_user("owner@example.com")
    notebook = new_notebook(client, owner)
    upload(client, owner, notebook["id"])
    client.post(f"/sessions/{notebook['id']}/chat", json={"query": "budget?"}, headers=owner.headers)
    assert (notebook_env.storage / str(notebook["id"])).is_dir()

    response = client.delete(f"/sessions/{notebook['id']}", headers=owner.headers)

    assert response.status_code == 200
    assert client.get(f"/sessions/{notebook['id']}", headers=owner.headers).status_code == 404
    assert (count(Document), count(Chunk), count(Conversation), count(ConversationMessage)) == (0, 0, 0, 0)
    assert not (notebook_env.storage / str(notebook["id"])).exists()


def test_delete_document_removes_chunks_and_file(client, notebook_env):
    owner = create_user("owner@example.com")
    intruder = create_user("intruder@example.com")
    notebook = new_notebook(client, owner)
    keep = upload(client, owner, notebook["id"], "keep.pdf").json()["document_id"]
    drop = upload(client, owner, notebook["id"], "drop.pdf").json()["document_id"]

    forbidden = client.delete(f"/sessions/{notebook['id']}/documents/{drop}", headers=intruder.headers)
    assert forbidden.status_code == 404

    response = client.delete(f"/sessions/{notebook['id']}/documents/{drop}", headers=owner.headers)
    assert response.status_code == 200
    remaining = client.get(f"/sessions/{notebook['id']}/documents", headers=owner.headers).json()
    assert [d["id"] for d in remaining] == [keep]
    files = [p for p in notebook_env.storage.rglob("*.pdf")]
    assert len(files) == 1 and files[0].name.startswith(f"{keep}_")

    async def chunk_docs():
        async with async_session() as db:
            return {row[0] for row in (await db.execute(select(Chunk.document_id))).all()}

    assert run(chunk_docs()) == {keep}
    assert client.delete(f"/sessions/{notebook['id']}/documents/{drop}", headers=owner.headers).status_code == 404


# ---------- OpenAPI ----------

def test_openapi_shapes():
    spec = app.openapi()
    assert spec["info"]["title"] == "Briefly"
    schemas = spec["components"]["schemas"]

    assert set(schemas["Citation"]["properties"]) == {"n", "document_id", "filename", "page", "chunk_id", "quote"}
    for model in ("ChatResponse", "ConversationMessageResponse", "MessageResponse"):
        prop = schemas[model]["properties"]["citations"]
        refs = [prop.get("items", {}).get("$ref")] + [
            option.get("items", {}).get("$ref") for option in prop.get("anyOf", [])
        ]
        assert "#/components/schemas/Citation" in refs, model

    upload_schema = spec["paths"]["/sessions/{session_id}/upload"]["post"]["responses"]["200"]
    assert upload_schema["content"]["application/json"]["schema"]["$ref"].endswith("/UploadResponse")

    file_200 = spec["paths"]["/sessions/{session_id}/documents/{document_id}/file"]["get"]["responses"]["200"]
    assert list(file_200["content"]) == ["application/pdf"]

    assert {"updated_at", "document_count", "last_question"} <= set(schemas["SessionResponse"]["properties"])


# ---------- answer style ----------

CITATION_RULES = 'Put the source number in square brackets right after every claim'


def prompt_for(question):
    return service.build_chat_prompt(question, [
        {"document_id": 1, "filename": "a.pdf", "page": 1, "chunk_id": 1, "content": "Some text."}
    ])


def test_default_style_is_prose_without_opening_heading():
    prompt = prompt_for("What does the paper conclude?")
    assert "short, plain prose paragraphs" in prompt
    assert "Never start the answer with a heading." in prompt
    assert "Use headings only for long answers (roughly 200+ words)" in prompt
    assert "bullet list only if the question asks for a list" in prompt
    # The old rules that forced headings and banned paragraphs are gone.
    assert "Do not write paragraphs" not in prompt
    assert "## headings" not in prompt
    assert CITATION_RULES in prompt


@pytest.mark.parametrize(
    ("question", "expected"),
    [
        ("List the main risks", "The user asked for a list."),
        ("Give me bullet points on the method", "The user asked for a list."),
        ("Make a table of the results", "The user asked for a table."),
        ("Briefly, what is it about?", "1-3 sentences"),
        ("Explain the method in detail", "The user asked for detail."),
        ("Summarize it in 3 lines", "Answer in 3 lines or fewer."),
    ],
)
def test_structure_only_when_asked(question, expected):
    prompt = prompt_for(question)
    assert expected in prompt
    assert "Never start the answer with a heading." in prompt
    assert CITATION_RULES in prompt


@pytest.mark.parametrize("question", ["Did they listen to users?", "Is the result notable?", "Who enlisted?"])
def test_words_containing_list_or_table_do_not_trigger_structure(question):
    prompt = prompt_for(question)
    assert "The user asked for a list." not in prompt
    assert "The user asked for a table." not in prompt
