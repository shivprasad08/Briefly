import asyncio
import os
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import delete, event
from sqlmodel import SQLModel

TEST_DATABASE_PATH = Path(__file__).with_name(".pytest.sqlite3")
os.environ["DATABASE_URL"] = f"sqlite+aiosqlite:///{TEST_DATABASE_PATH}"

from database import async_session, engine
import database
import main
from models import (
    ChatMessage,
    Chunk,
    Conversation,
    ConversationMessage,
    Document,
    PasswordResetToken,
    RefreshToken,
    Session as DBSession,
    User,
)
from auth import get_password_hash
from main import app, rate_limit


@event.listens_for(engine.sync_engine, "connect")
def _register_sqlite_functions(dbapi_connection, _record):
    # chunk.tsv is GENERATED from to_tsvector(); give SQLite a stand-in.
    dbapi_connection.create_function(
        "to_tsvector", 2, lambda _config, text: text, deterministic=True
    )


async def init_test_db() -> None:
    """Create all tables in SQLite (pgvector/tsvector columns degrade to plain types)."""
    async with engine.begin() as conn:
        await conn.run_sync(SQLModel.metadata.create_all)


async def close_test_db() -> None:
    # Keep the engine alive across TestClient lifespan shutdowns.
    return None


database.init_db = init_test_db
main.init_db = init_test_db
main.close_db = close_test_db
# Unit tests run on SQLite.
main.require_postgres = lambda *args, **kwargs: None


async def _clear_database() -> None:
    async with async_session() as session:
        for model in (
            ConversationMessage,
            Conversation,
            Chunk,
            Document,
            ChatMessage,
            DBSession,
            RefreshToken,
            PasswordResetToken,
            User,
        ):
            await session.execute(delete(model))
        await session.commit()


def fake_vector(text: str) -> list[float]:
    """Deterministic, non-zero stand-in for a real embedding."""
    import zlib

    from embeddings import EMBEDDING_DIM

    vector = [0.0] * EMBEDDING_DIM
    vector[0] = 0.01
    vector[zlib.crc32(text.encode()) % EMBEDDING_DIM] += 1.0
    return vector


@pytest.fixture(autouse=True)
def fake_local_embeddings(request, monkeypatch):
    """Unit and postgres tests never download or load the real model (slow tests do)."""
    if request.node.get_closest_marker("slow"):
        return
    import embeddings

    def blocked(*args, **kwargs):
        raise AssertionError("tests must not load the real embedding model; mark them slow")

    monkeypatch.setattr(embeddings, "_create_model", blocked)
    monkeypatch.setattr(embeddings, "embed_texts", lambda texts: [fake_vector(t) for t in texts])
    monkeypatch.setattr(embeddings, "embed_query", fake_vector)


def fake_rerank_scores(query: str, passages) -> list[float]:
    """Stand-in cross-encoder: how many of the question's words each passage contains."""
    import re

    words = {w for w in re.findall(r"[a-z0-9]+", query.lower()) if len(w) > 2}
    return [float(sum(w in p.lower() for w in words)) for p in passages]


@pytest.fixture(autouse=True)
def fake_local_reranker(request, monkeypatch):
    """Unit and postgres tests never download or load the cross-encoder (slow tests do)."""
    if request.node.get_closest_marker("slow"):
        return
    import reranker

    def blocked(*args, **kwargs):
        raise AssertionError("tests must not load the real reranker; mark them slow")

    monkeypatch.setattr(reranker, "_create_model", blocked)
    monkeypatch.setattr(reranker, "score_passages", fake_rerank_scores)


@pytest.fixture(autouse=True)
def local_test_storage():
    """Store uploads on local disk at service.STORAGE_DIR, read at call time, so tests
    that monkeypatch service.STORAGE_DIR keep files in their tmp_path."""
    import file_storage
    import service

    class ServiceDirStorage(file_storage.LocalStorage):
        def __init__(self):
            pass

        @property
        def root(self):
            return service.STORAGE_DIR

    file_storage.set_storage(ServiceDirStorage())
    yield
    file_storage.set_storage(None)


@pytest.fixture
def client():
    app.dependency_overrides[rate_limit] = lambda: None
    with TestClient(app) as test_client:
        yield test_client
    app.dependency_overrides.pop(rate_limit, None)


@pytest.fixture
def test_user():
    email = "auth-fixture@example.com"
    password = "testpass123"

    async def create_user():
        async with async_session() as session:
            user = User(email=email, hashed_password=get_password_hash(password))
            session.add(user)
            await session.commit()
            await session.refresh(user)
            return user

    user = asyncio.run(create_user())
    yield SimpleNamespace(id=user.id, email=email, password=password)

    async def delete_user():
        async with async_session() as session:
            await session.execute(delete(RefreshToken).where(RefreshToken.user_id == user.id))
            await session.execute(delete(User).where(User.id == user.id))
            await session.commit()

    asyncio.run(delete_user())


@pytest.fixture(autouse=True)
def clean_test_database():
    asyncio.run(_clear_database())
    yield
    asyncio.run(_clear_database())


@pytest.fixture(scope="session", autouse=True)
def initialize_test_database():
    asyncio.run(init_test_db())
    yield
    asyncio.run(engine.dispose())
    if TEST_DATABASE_PATH.exists():
        TEST_DATABASE_PATH.unlink()
