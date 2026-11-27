import os
import re
from types import SimpleNamespace

import httpx
import pytest

import database
import hybrid_search
import service
from auth import create_access_token
from main import app
from tests.integration.conftest import unit_vector

pytestmark = [
    pytest.mark.postgres,
    pytest.mark.skipif(not os.getenv("TEST_DATABASE_URL"), reason="TEST_DATABASE_URL not set"),
]


class FakeGroq:
    """Reranks by keeping order, then answers citing the source that mentions 'budget'."""

    def __init__(self):
        self.chat_prompts = []

    def invoke(self, prompt):
        if "Rate how useful each snippet" in prompt:
            numbers = re.findall(r"^\[(\d+)\] ", prompt, re.MULTILINE)
            return SimpleNamespace(
                content="[" + ",".join(f'{{"id": {n}, "score": {10 - int(n)}}}' for n in numbers) + "]"
            )
        self.chat_prompts.append(prompt)
        sources = dict(re.findall(r"^\[(\d+)\] \(report\.pdf, p\. \d+\)\n(.*)$", prompt, re.MULTILINE))
        budget = next(n for n, body in sources.items() if "budget" in body)
        launch = next(n for n, body in sources.items() if "launch" in body)
        return SimpleNamespace(
            content=(
                f"<think>internal reasoning</think>## Answer\n"
                f"- The approved budget is 2 million euros [{budget}].\n"
                f"- The launch is planned for June [{launch}][42]."
            )
        )


@pytest.fixture
async def api(pg_sessions):
    async def pg_session():
        async with pg_sessions() as session:
            yield session

    app.dependency_overrides[database.get_session] = pg_session
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        yield client
    app.dependency_overrides.pop(database.get_session, None)


def auth(email):
    return {"Authorization": f"Bearer {create_access_token(data={'sub': email})}"}


async def test_chat_returns_citations_with_page_numbers(api, seed, monkeypatch):
    seeded = await seed([
        (2, "The launch is planned for June. Marketing starts in May.", unit_vector((0, 1.0))),
        (4, "The approved budget is 2 million euros. It was signed off in March.", unit_vector((1, 1.0))),
    ])
    monkeypatch.setattr(hybrid_search, "embed_query", lambda q: unit_vector((0, 1.0), (1, 0.5)))
    groq = FakeGroq()
    monkeypatch.setattr(service, "get_llm", lambda: groq)

    response = await api.post(
        f"/sessions/{seeded.session_id}/chat",
        json={"query": "What budget was approved and when is the launch?"},
        headers=auth(seeded.email),
    )

    assert response.status_code == 200, response.text
    body = response.json()
    assert "internal reasoning" not in body["response"]
    assert body["response"] == (
        "## Answer\n- The approved budget is 2 million euros [1].\n"
        "- The launch is planned for June [2]."
    )
    assert [(c["n"], c["page"], c["filename"]) for c in body["citations"]] == [
        (1, 4, "report.pdf"),
        (2, 2, "report.pdf"),
    ]
    assert body["citations"][0]["quote"] == "The approved budget is 2 million euros."
    assert body["citations"][1]["quote"] == "The launch is planned for June."
    assert {c["chunk_id"] for c in body["citations"]} == set(seeded.chunk_ids)

    history = await api.get(f"/conversations/{body['conversation_id']}", headers=auth(seeded.email))
    assistant = [m for m in history.json()["messages"] if m["role"] == "assistant"]
    assert assistant[0]["citations"] == body["citations"]


async def test_chat_404_for_another_users_session(api, seed):
    owner = await seed([(1, "Secret.", unit_vector((0, 1.0)))])
    intruder = await seed([(1, "Mine.", unit_vector((0, 1.0)))], email="intruder@example.com")

    response = await api.post(
        f"/sessions/{owner.session_id}/chat", json={"query": "leak"}, headers=auth(intruder.email)
    )
    assert response.status_code == 404
