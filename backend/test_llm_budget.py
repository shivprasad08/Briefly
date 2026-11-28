"""Groq free-tier robustness: 429 handling, pending summaries, context and token caps."""
import asyncio
from types import SimpleNamespace

import pytest
from sqlmodel import select

import hybrid_search
import service
from database import async_session
from models import Chunk, ConversationMessage, Document
from test_rag_pipeline import create_session_with_chunks, create_user, make_pdf, run


# ---------- fakes ----------

class RateLimited(Exception):
    """Looks like groq.RateLimitError: status_code 429 and a response with headers."""

    def __init__(self, retry_after="25", message="Rate limit reached for model"):
        super().__init__(message)
        self.status_code = 429
        headers = {"retry-after": retry_after} if retry_after is not None else {}
        self.response = SimpleNamespace(status_code=429, headers=headers)


class ScriptedLLM:
    """Plays a script of results (strings) and errors (exceptions), one per call."""

    def __init__(self, *script):
        self.script = list(script)
        self.calls: list[dict] = []

    def factory(self, max_tokens=None):
        llm = self

        class _Bound:
            def invoke(self, prompt):
                llm.calls.append({"prompt": prompt, "max_tokens": max_tokens})
                step = llm.script.pop(0) if llm.script else "OK."
                if isinstance(step, Exception):
                    raise step
                return SimpleNamespace(
                    content=step,
                    response_metadata={
                        "token_usage": {"prompt_tokens": 100, "completion_tokens": 20, "total_tokens": 120},
                        "finish_reason": "stop",
                    },
                )

        return _Bound()


@pytest.fixture
def llm(monkeypatch, tmp_path):
    scripted = ScriptedLLM()
    monkeypatch.setattr(service, "STORAGE_DIR", tmp_path)
    monkeypatch.setattr(service, "get_llm", scripted.factory)
    slept = []

    async def no_sleep(seconds):
        slept.append(seconds)

    monkeypatch.setattr(service.asyncio, "sleep", no_sleep)
    scripted.slept = slept

    # SQLite has no pgvector: retrieval returns the notebook's chunks in order.
    async def all_chunks(db, session_id, query):
        rows = await db.execute(
            select(Chunk).join(Document).where(Document.session_id == session_id).order_by(Chunk.id)
        )
        return list(rows.scalars().all())

    monkeypatch.setattr(hybrid_search, "hybrid_retrieve", all_chunks)
    return scripted


def upload(client, owner, session_id, pdf: bytes, name="paper.pdf"):
    return client.post(
        f"/sessions/{session_id}/upload",
        files={"file": (name, pdf, "application/pdf")},
        headers=owner.headers,
    )


PAPER = make_pdf([
    ["A study of retinal images", "Abstract", "We classify retinopathy of prematurity from fundus images."],
    [f"Line {i}: methods and results of the retinal image study continue here." for i in range(60)],
    [f"Line {i}: discussion of limitations and future work in screening." for i in range(60)],
])


# ---------- rate_limit_wait / call_llm ----------

def test_rate_limit_wait_reads_header_then_message():
    assert service.rate_limit_wait(RateLimited("7")) == 7.0
    assert service.rate_limit_wait(RateLimited(None, "Please try again in 2.805s. Need more")) == pytest.approx(2.805)
    assert service.rate_limit_wait(RateLimited(None, "Please try again in 1m30.5s.")) == pytest.approx(90.5)
    assert service.rate_limit_wait(RateLimited(None, "no hint")) == service.DEFAULT_RETRY_AFTER
    assert service.rate_limit_wait(RuntimeError("boom")) is None


def test_call_llm_retries_once_after_a_short_wait(llm):
    llm.script = [RateLimited("3"), "Answer."]

    text = asyncio.run(service.call_llm("q", purpose="answer", max_tokens=600))

    assert text == "Answer."
    assert llm.slept == [3.0]
    assert [c["max_tokens"] for c in llm.calls] == [600, 600]


def test_call_llm_gives_up_on_a_long_wait_without_retrying(llm):
    llm.script = [RateLimited("25")]

    with pytest.raises(service.LLMBusyError) as info:
        asyncio.run(service.call_llm("q", purpose="answer", max_tokens=600))

    assert info.value.retry_after == 25
    assert len(llm.calls) == 1 and llm.slept == []


def test_call_llm_gives_up_when_the_retry_is_limited_too(llm):
    llm.script = [RateLimited("2"), RateLimited("4.2")]

    with pytest.raises(service.LLMBusyError) as info:
        asyncio.run(service.call_llm("q", purpose="answer", max_tokens=600))

    assert info.value.retry_after == 5  # rounded up
    assert len(llm.calls) == 2


def test_call_llm_logs_token_usage(llm, caplog):
    llm.script = ["Fine."]
    with caplog.at_level("INFO", logger="briefly.llm"):
        asyncio.run(service.call_llm("q", purpose="summary", max_tokens=600))
    assert "LLM summary: prompt=100 completion=20 total=120 tokens, finish=stop" in caplog.text


# ---------- chat: 429 ----------

def test_chat_returns_429_with_wait_and_saves_nothing(client, llm, monkeypatch):
    owner = create_user("owner@example.com")
    seeded = create_session_with_chunks(owner.id, [(1, "The budget is 2 million euros.")])
    llm.script = [RateLimited("25")]

    response = client.post(f"/sessions/{seeded.id}/chat", json={"query": "What is the budget?"}, headers=owner.headers)

    assert response.status_code == 429
    assert response.json() == {"detail": "Briefly is busy right now. Try again in 25 seconds.", "retry_after": 25}
    assert response.headers["retry-after"] == "25"

    async def message_count():
        async with async_session() as db:
            return len((await db.execute(select(ConversationMessage))).scalars().all())

    assert run(message_count()) == 0


def test_chat_retries_a_short_429_and_answers(client, llm):
    owner = create_user("owner@example.com")
    seeded = create_session_with_chunks(owner.id, [(1, "The budget is 2 million euros.")])
    llm.script = [RateLimited("2"), "The budget is 2 million euros [1]."]

    response = client.post(f"/sessions/{seeded.id}/chat", json={"query": "What is the budget?"}, headers=owner.headers)

    assert response.status_code == 200, response.text
    assert response.json()["citations"][0]["quote"] == "The budget is 2 million euros."


# ---------- upload: pending summary ----------

def test_upload_succeeds_with_pending_summary_then_fills_it_after_the_next_answer(client, llm):
    owner = create_user("owner@example.com")
    session_id = client.post("/sessions", json={"name": "Retina"}, headers=owner.headers).json()["id"]
    llm.script = [RateLimited("40")]  # the upload's one summary call

    response = upload(client, owner, session_id, PAPER)

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["summary_updated"] is False and body["summary_pending"] is True
    assert body["page_count"] == 3
    notebook = client.get(f"/sessions/{session_id}", headers=owner.headers).json()
    assert notebook["summary_pending"] is True and notebook["current_summary"] is None
    assert notebook["document_count"] == 1

    async def chunk_count():
        async with async_session() as db:
            return len((await db.execute(select(Chunk))).scalars().all())

    assert run(chunk_count()) > 0

    # Next question: answered, then the pending summary is written in the background.
    llm.script = ["Retinal images are classified [1].", "An overview of the retinal image study."]
    answer = client.post(f"/sessions/{session_id}/chat", json={"query": "What is classified?"}, headers=owner.headers)

    assert answer.status_code == 200, answer.text
    notebook = client.get(f"/sessions/{session_id}", headers=owner.headers).json()
    assert notebook["summary_pending"] is False
    assert notebook["current_summary"] == "An overview of the retinal image study."
    assert "paper.pdf" in llm.calls[-1]["prompt"]


def test_pending_summary_stays_pending_if_the_background_call_is_limited(client, llm):
    owner = create_user("owner@example.com")
    session_id = client.post("/sessions", json={"name": "Retina"}, headers=owner.headers).json()["id"]
    llm.script = [RateLimited("40")]
    upload(client, owner, session_id, PAPER)

    llm.script = ["An answer [1].", RateLimited("40")]
    answer = client.post(f"/sessions/{session_id}/chat", json={"query": "Retinal?"}, headers=owner.headers)

    assert answer.status_code == 200
    assert client.get(f"/sessions/{session_id}", headers=owner.headers).json()["summary_pending"] is True


def test_next_upload_includes_pending_documents_in_its_single_summary_call(client, llm):
    owner = create_user("owner@example.com")
    session_id = client.post("/sessions", json={"name": "Retina"}, headers=owner.headers).json()["id"]
    llm.script = [RateLimited("40")]
    upload(client, owner, session_id, PAPER, "first.pdf")

    llm.script = ["Overview of both documents."]
    calls_before = len(llm.calls)
    second = upload(client, owner, session_id, make_pdf([["Second document about screening costs."]]), "second.pdf")

    assert second.json()["summary_updated"] is True
    assert len(llm.calls) - calls_before == 1
    prompt = llm.calls[-1]["prompt"]
    assert "### first.pdf" in prompt and "### second.pdf" in prompt
    assert client.get(f"/sessions/{session_id}", headers=owner.headers).json()["summary_pending"] is False


# ---------- summaries: one call, capped input and output ----------

def test_upload_makes_one_summary_call_with_capped_input_and_tokens(client, llm):
    owner = create_user("owner@example.com")
    session_id = client.post("/sessions", json={"name": "Retina"}, headers=owner.headers).json()["id"]
    llm.script = ["First overview."]
    upload(client, owner, session_id, PAPER, "first.pdf")

    assert len(llm.calls) == 1
    first = llm.calls[0]
    assert first["max_tokens"] == service.SUMMARY_MAX_TOKENS
    excerpt = first["prompt"].split("### first.pdf\n", 1)[1].split("\n\nOverview:", 1)[0]
    assert len(excerpt) <= service.SUMMARY_INPUT_CHARS + 20
    assert "Abstract" in excerpt  # the abstract is kept

    # A second upload merges into the existing summary in the same single call.
    llm.script = ["Merged overview."]
    upload(client, owner, session_id, make_pdf([["Another short document."]]), "second.pdf")

    assert len(llm.calls) == 2
    assert "First overview." in llm.calls[1]["prompt"]
    assert client.get(f"/sessions/{session_id}", headers=owner.headers).json()["current_summary"] == "Merged overview."


def test_summary_excerpt_keeps_opening_abstract_and_intro_within_the_cap():
    text = (
        "Title of the paper. Authors.\n" + "front matter " * 200
        + "\nAbstract\nThe abstract says what was found. " + "detail " * 600
        + "\n1. Introduction\nThe introduction sets the scene. " + "more " * 3000
    )

    excerpt = service.summary_excerpt(text, 6000)

    assert len(excerpt) <= 6000 + 20
    assert excerpt.startswith("Title of the paper.")
    assert "The abstract says what was found." in excerpt
    assert "The introduction sets the scene." in excerpt


def test_long_summaries_are_cut_at_a_sentence():
    text = " ".join(["This is one sentence."] * 100)
    cut = service.limit_words(text, 50)
    assert len(cut.split()) <= 50 and cut.endswith(".")


# ---------- chat: capped context and answer tokens ----------

def test_chat_sends_at_most_six_trimmed_sources_and_caps_answer_tokens(client, llm, monkeypatch):
    owner = create_user("owner@example.com")
    filler = "Unrelated background sentence about other things. " * 60  # ~3,000 chars
    seeded = create_session_with_chunks(
        owner.id,
        [(page, filler + f"The dosage for group {page} was 5 mg per day. " + filler) for page in range(1, 11)],
    )

    async def ten_chunks(db, session_id, query):
        return list((await db.execute(select(Chunk).order_by(Chunk.id))).scalars().all())

    monkeypatch.setattr(hybrid_search, "hybrid_retrieve", ten_chunks)
    llm.script = ["The dosage was 5 mg per day [1]."]

    response = client.post(f"/sessions/{seeded.id}/chat", json={"query": "What was the dosage?"}, headers=owner.headers)

    assert response.status_code == 200, response.text
    call = llm.calls[-1]
    assert call["max_tokens"] == service.ANSWER_MAX_TOKENS == 600
    sources = call["prompt"].split("Sources:\n", 1)[1].split("\n\nQuestion:", 1)[0]
    assert sources.count("(report.pdf, p.") == 6
    for block in sources.split("\n\n"):
        body = block.split("\n", 1)[1] if "\n" in block else block
        assert len(body) <= service.CHAT_SOURCE_CHARS
        assert "dosage for group" in body  # trimmed around the match
    assert response.json()["citations"][0]["quote"] == "The dosage for group 1 was 5 mg per day."


def test_trim_around_match_keeps_short_text_and_centres_on_the_question():
    assert service.trim_around_match("short text", "anything", 1200) == "short text"
    text = ("alpha " * 400) + "The approved budget was 2 million euros. " + ("omega " * 400)
    trimmed = service.trim_around_match(text, "What budget was approved?", 300)
    assert len(trimmed) <= 300
    assert "approved budget was 2 million euros" in trimmed


def test_openapi_documents_summary_pending():
    from main import app

    schemas = app.openapi()["components"]["schemas"]
    assert "summary_pending" in schemas["SessionResponse"]["properties"]
    assert "summary_pending" in schemas["UploadResponse"]["properties"]
