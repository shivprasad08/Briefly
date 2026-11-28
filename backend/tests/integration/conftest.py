"""Fixtures for the PostgreSQL integration suite.

Run with:
    docker compose up -d postgres-test
    $env:TEST_DATABASE_URL="postgresql+asyncpg://assistant_user:secure_password_123@localhost:5433/meeting_assistant"
    python -m pytest -m postgres

Every test starts from an empty `public` schema on the TEST database.
"""
import os
from pathlib import Path
from types import SimpleNamespace

import pytest
from dotenv import dotenv_values
from sqlalchemy import text
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import NullPool

from embeddings import EMBEDDING_DIM

TEST_DATABASE_URL = os.getenv("TEST_DATABASE_URL")
BACKEND_DIR = Path(__file__).resolve().parents[2]


def _same_database(a: str, b: str) -> bool:
    ua, ub = make_url(a), make_url(b)
    return (ua.host, ua.port or 5432, ua.database) == (ub.host, ub.port or 5432, ub.database)


def unit_vector(*weights: tuple[int, float]) -> list[float]:
    """EMBEDDING_DIM-sized vector with the given (index, value) entries, zero elsewhere."""
    vector = [0.0] * EMBEDDING_DIM
    for index, value in weights:
        vector[index] = value
    return vector


@pytest.fixture
async def pg_engine():
    if not TEST_DATABASE_URL:
        pytest.skip("TEST_DATABASE_URL not set")
    dev_url = dotenv_values(BACKEND_DIR / ".env").get("DATABASE_URL")
    if dev_url and _same_database(TEST_DATABASE_URL, dev_url):
        pytest.fail("TEST_DATABASE_URL points at the dev database; refusing to wipe it.")

    engine = create_async_engine(TEST_DATABASE_URL, poolclass=NullPool)
    async with engine.begin() as conn:
        await conn.execute(text("DROP SCHEMA IF EXISTS public CASCADE"))
        await conn.execute(text("CREATE SCHEMA public"))
    yield engine
    await engine.dispose()


@pytest.fixture
async def migrated_engine(pg_engine):
    from migrate_db import run_migration

    await run_migration(pg_engine)
    return pg_engine


@pytest.fixture
def pg_sessions(migrated_engine):
    return sessionmaker(migrated_engine, class_=AsyncSession, expire_on_commit=False)


@pytest.fixture
def seed(pg_sessions):
    """Create user + session + document + chunks [(page, content, vector)] in Postgres."""
    from models import Chunk, Document, Session as DBSession, User

    async def _seed(chunks, email="owner@example.com", filename="report.pdf"):
        async with pg_sessions() as db:
            user = User(email=email, hashed_password="x")
            db.add(user)
            await db.flush()
            session = DBSession(user_id=user.id, name="Seeded")
            db.add(session)
            await db.flush()
            document = Document(session_id=session.id, filename=filename, page_count=5)
            db.add(document)
            await db.flush()
            rows = []
            for index, (page, content, vector) in enumerate(chunks):
                chunk = Chunk(
                    document_id=document.id,
                    content=content,
                    page_number=page,
                    chunk_index=index,
                    char_start=0,
                    char_end=len(content),
                    embedding=vector,
                )
                db.add(chunk)
                rows.append(chunk)
            await db.commit()
            return SimpleNamespace(
                user_id=user.id,
                email=email,
                session_id=session.id,
                document_id=document.id,
                chunk_ids=[c.id for c in rows],
            )

    return _seed
