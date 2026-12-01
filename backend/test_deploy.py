"""Deployment settings: database URL handling, /health, CORS, Groq retries and the
test-account cleanup script."""
import asyncio

import groq
import httpx
import pytest

import database
import file_storage
import main
import service
from database import async_session, engine_options
from scripts import cleanup_test_accounts as cleanup_script
from test_file_storage import MemoryStorage, new_notebook, upload
from test_rag_pipeline import FakeLLM, create_user, make_pdf, run


# ---------- database URL ----------

SUPABASE_SESSION = "postgresql://postgres.abcd:pw@aws-0-eu-west-1.pooler.supabase.com:5432/postgres"
SUPABASE_TRANSACTION = "postgresql://postgres.abcd:pw@aws-0-eu-west-1.pooler.supabase.com:6543/postgres"


def test_supabase_session_pooler_url_is_normalised_with_ssl_and_a_small_pool():
    url, options = engine_options(SUPABASE_SESSION + "?sslmode=require", "auto")
    assert url.drivername == "postgresql+asyncpg"
    assert "sslmode" not in url.query  # asyncpg would reject it as a keyword
    assert options["connect_args"] == {"ssl": "require"}  # prepared statements stay on
    assert (options["pool_size"], options["max_overflow"], options["pool_pre_ping"]) == (3, 2, True)


def test_transaction_pooler_turns_off_statement_caches():
    _, options = engine_options(SUPABASE_TRANSACTION, "auto")
    args = options["connect_args"]
    assert args["statement_cache_size"] == 0
    assert args["prepared_statement_cache_size"] == 0
    names = {args["prepared_statement_name_func"]() for _ in range(3)}
    assert len(names) == 3  # unique, so pooled backends never collide
    assert args["ssl"] == "require"


@pytest.mark.parametrize(
    "raw, setting, expected",
    [
        ("postgresql+asyncpg://u:p@localhost:5432/db", "auto", "disable"),
        ("postgresql+asyncpg://u:p@db.example.org:5432/db", "auto", "require"),
        ("postgresql+asyncpg://u:p@db.example.org:5432/db?sslmode=disable", "auto", "disable"),
        ("postgresql+asyncpg://u:p@localhost:5432/db", "require", "require"),
        ("postgres://u:p@db.example.org/db", "disable", "disable"),
    ],
)
def test_ssl_follows_the_host_the_url_and_database_ssl(raw, setting, expected):
    url, options = engine_options(raw, setting)
    assert url.drivername == "postgresql+asyncpg"
    assert options["connect_args"]["ssl"] == expected


def test_sqlite_gets_no_pool_options():
    _, options = engine_options("sqlite+aiosqlite:///./x.db", "auto")
    assert options == {}


# ---------- /health ----------


def test_health_reports_database_and_models_without_loading_them(client, monkeypatch):
    import embeddings
    import reranker

    def never(*args, **kwargs):
        raise AssertionError("/health must not load models")

    monkeypatch.setattr(embeddings, "get_model", never)
    monkeypatch.setattr(reranker, "get_model", never)

    response = client.get("/health")

    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "ok" and body["database"] == "ok"
    assert body["models"]["embedding"] == "not loaded"
    assert body["models"]["reranker"] in ("not loaded", "disabled")


def test_health_is_503_when_the_database_is_unreachable(client, monkeypatch):
    async def down(timeout: float = 3.0) -> bool:
        return False

    monkeypatch.setattr(main, "check_db", down)

    response = client.get("/health")

    assert response.status_code == 503
    assert response.json()["database"] == "unreachable"


def test_check_db_answers_true_on_a_live_database():
    assert run(database.check_db()) is True


# ---------- CORS ----------


def test_cors_allows_configured_origins_only(client):
    allowed = main.ALLOWED_ORIGINS[0]
    assert "*" not in main.ALLOWED_ORIGINS
    preflight = {"Access-Control-Request-Method": "GET", "Access-Control-Request-Headers": "authorization"}

    ok = client.options("/sessions", headers={"Origin": allowed, **preflight})
    assert ok.headers.get("access-control-allow-origin") == allowed
    assert ok.headers.get("access-control-allow-credentials") == "true"

    refused = client.options("/sessions", headers={"Origin": "https://evil.example", **preflight})
    assert "access-control-allow-origin" not in refused.headers


def test_allowed_origins_parsing(monkeypatch):
    import importlib

    import config

    monkeypatch.setenv("ALLOWED_ORIGINS", " https://briefly.vercel.app/ , https://preview.example ,")
    try:
        assert importlib.reload(config).ALLOWED_ORIGINS == [
            "https://briefly.vercel.app",
            "https://preview.example",
        ]
    finally:
        monkeypatch.delenv("ALLOWED_ORIGINS")
        importlib.reload(config)


# ---------- Groq: one retry for connection errors and 5xx ----------


def _request():
    return httpx.Request("POST", "https://api.groq.com/openai/v1/chat/completions")


class FlakyLLM:
    def __init__(self, failures):
        self.failures = list(failures)
        self.calls = 0

    def invoke(self, prompt):
        self.calls += 1
        if self.failures:
            raise self.failures.pop(0)
        return FakeLLM("Answer [1].").invoke(prompt)


@pytest.fixture
def no_backoff(monkeypatch):
    sleeps = []

    async def fake_sleep(seconds):
        sleeps.append(seconds)

    monkeypatch.setattr(service, "LLM_TRANSIENT_BACKOFF", 1.0)
    monkeypatch.setattr(service.asyncio, "sleep", fake_sleep)
    return sleeps


def _server_error(status=503):
    response = httpx.Response(status, request=_request())
    return groq.InternalServerError("upstream unavailable", response=response, body=None)


@pytest.mark.parametrize(
    "failure", [lambda: groq.APIConnectionError(request=_request()), lambda: _server_error(503), lambda: _server_error(500)]
)
def test_connection_errors_and_5xx_are_retried_once_after_one_second(monkeypatch, no_backoff, failure):
    llm = FlakyLLM([failure()])
    monkeypatch.setattr(service, "get_llm", lambda **_: llm)

    answer = run(service.call_llm("q", purpose="answer", max_tokens=10))

    assert answer == "Answer [1]."
    assert llm.calls == 2
    assert no_backoff == [1.0]


def test_a_second_5xx_is_raised(monkeypatch, no_backoff):
    llm = FlakyLLM([_server_error(), _server_error()])
    monkeypatch.setattr(service, "get_llm", lambda **_: llm)

    with pytest.raises(groq.InternalServerError):
        run(service.call_llm("q", purpose="answer", max_tokens=10))
    assert llm.calls == 2


def test_client_errors_are_not_retried(monkeypatch, no_backoff):
    response = httpx.Response(400, request=_request())
    llm = FlakyLLM([groq.BadRequestError("bad request", response=response, body=None)])
    monkeypatch.setattr(service, "get_llm", lambda **_: llm)

    with pytest.raises(groq.BadRequestError):
        run(service.call_llm("q", purpose="answer", max_tokens=10))
    assert llm.calls == 1 and no_backoff == []


# ---------- cleanup_test_accounts.py ----------


@pytest.fixture
def remote_storage(monkeypatch):
    storage = MemoryStorage()
    file_storage.set_storage(storage)
    monkeypatch.setattr(service, "get_llm", lambda **_: FakeLLM("Summary."))
    return storage


def _user_emails():
    from sqlmodel import select

    from models import User

    async def load():
        async with async_session() as db:
            return sorted((await db.execute(select(User.email))).scalars())

    return run(load())


def test_cleanup_is_a_dry_run_by_default_then_deletes_only_matching_accounts(client, remote_storage, capsys):
    test_owner = create_user("tester-1@Example.com")
    real_owner = create_user("person@real.org")
    test_notebook = new_notebook(client, test_owner)
    real_notebook = new_notebook(client, real_owner)
    assert upload(client, test_owner, test_notebook, make_pdf([["Test data."]])).status_code == 200
    assert upload(client, real_owner, real_notebook, make_pdf([["Real data."]])).status_code == 200
    conversation = client.post("/conversations", json={"title": "Chat"}, headers=test_owner.headers).json()
    message = client.post(
        f"/conversations/{conversation['id']}/messages",
        json={"role": "user", "content": "anything"},
        headers=test_owner.headers,
    )
    assert message.status_code == 200
    assert len(remote_storage.files) == 2

    found = run(cleanup_script.cleanup("*@example.com", apply=False, session_factory=async_session))
    assert [a.email for a in found] == ["tester-1@Example.com"]
    out = capsys.readouterr().out
    assert "1 notebook(s), 1 document(s), 1 conversation(s)" in out
    assert "Dry run: 1 account(s), 1 document(s)" in out
    assert _user_emails() == ["person@real.org", "tester-1@Example.com"]
    assert len(remote_storage.files) == 2

    run(cleanup_script.cleanup("*@example.com", apply=True, session_factory=async_session))
    assert _user_emails() == ["person@real.org"]
    assert [p.split("/")[0] for p in remote_storage.files] == [str(real_notebook)]
    still_there = client.get(f"/sessions/{real_notebook}/documents", headers=real_owner.headers)
    assert len(still_there.json()) == 1


@pytest.mark.parametrize("pattern", ["*", "*@*", "", "example.com", "*@*.com"])
def test_cleanup_refuses_patterns_without_a_literal_domain(pattern):
    with pytest.raises(ValueError):
        cleanup_script.check_pattern(pattern)


def test_like_pattern_escapes_sql_wildcards():
    assert cleanup_script.like_pattern("*@exa_mple%.com") == "%@exa\\_mple\\%.com"


def test_blank_environment_values_fall_back_to_defaults(monkeypatch):
    import config

    monkeypatch.setenv("GROQ_MODEL", "   ")
    assert config.env("GROQ_MODEL", "openai/gpt-oss-20b") == "openai/gpt-oss-20b"
    monkeypatch.setenv("GROQ_MODEL", " llama-3.1-8b-instant ")
    assert config.env("GROQ_MODEL", "openai/gpt-oss-20b") == "llama-3.1-8b-instant"
    monkeypatch.delenv("GROQ_MODEL")
    assert config.env("GROQ_MODEL", "openai/gpt-oss-20b") == "openai/gpt-oss-20b"
