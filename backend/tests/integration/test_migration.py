import json
import os

import pytest
from sqlalchemy import text

from config import EMBEDDING_DIM
from migrate_db import column_info, run_migration

pytestmark = [
    pytest.mark.postgres,
    pytest.mark.skipif(not os.getenv("TEST_DATABASE_URL"), reason="TEST_DATABASE_URL not set"),
]

# The schema as it existed before Step 1a: Text embeddings holding JSON, no tsv,
# no page/offset columns, no page_count, no citations, no file_path.
OLD_SCHEMA = [
    "CREATE TYPE conversation_message_role AS ENUM ('USER', 'ASSISTANT')",
    """CREATE TABLE "user" (
        id SERIAL PRIMARY KEY, email VARCHAR NOT NULL UNIQUE, hashed_password VARCHAR NOT NULL,
        is_active BOOLEAN NOT NULL DEFAULT true, created_at TIMESTAMP NOT NULL DEFAULT now())""",
    """CREATE TABLE session (
        id SERIAL PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES "user"(id), name VARCHAR NOT NULL,
        current_summary VARCHAR, faiss_index_path VARCHAR, created_at TIMESTAMP NOT NULL DEFAULT now())""",
    """CREATE TABLE document (
        id SERIAL PRIMARY KEY, session_id INTEGER NOT NULL REFERENCES session(id),
        filename VARCHAR NOT NULL, upload_timestamp TIMESTAMP NOT NULL DEFAULT now())""",
    """CREATE TABLE chunk (
        id SERIAL PRIMARY KEY, document_id INTEGER NOT NULL REFERENCES document(id),
        content VARCHAR NOT NULL, embedding TEXT)""",
    """CREATE TABLE conversations (
        id UUID PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES "user"(id), title VARCHAR,
        created_at TIMESTAMP NOT NULL, updated_at TIMESTAMP NOT NULL)""",
    """CREATE TABLE messages (
        id UUID PRIMARY KEY, conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        role conversation_message_role NOT NULL, content VARCHAR NOT NULL, sources JSON,
        created_at TIMESTAMP NOT NULL)""",
]

VECTOR = [round(0.001 * i, 3) for i in range(EMBEDDING_DIM)]


async def seed_old_schema(engine):
    async with engine.begin() as conn:
        for ddl in OLD_SCHEMA:
            await conn.execute(text(ddl))
        await conn.execute(text("""INSERT INTO "user" (email, hashed_password) VALUES ('old@example.com', 'h')"""))
        await conn.execute(text("INSERT INTO session (user_id, name) VALUES (1, 'Old session')"))
        await conn.execute(text("INSERT INTO document (session_id, filename) VALUES (1, 'old.pdf')"))
        rows = [
            ("The Falcon budget was approved in March.", json.dumps(VECTOR)),  # JSON text
            ("Double encoded embedding row.", json.dumps(json.dumps(VECTOR))),  # JSON string of JSON
            ("Wrong dimension row.", json.dumps([1.0, 2.0, 3.0])),
            ("Garbage embedding row.", "not a vector"),
            ("No embedding row.", None),
        ]
        for content, embedding in rows:
            await conn.execute(
                text("INSERT INTO chunk (document_id, content, embedding) VALUES (1, :c, :e)"),
                {"c": content, "e": embedding},
            )
        await conn.execute(text(
            "INSERT INTO conversations VALUES ('00000000-0000-0000-0000-000000000001', 1, 'Old', now(), now())"
        ))
        await conn.execute(text(
            "INSERT INTO messages VALUES ('00000000-0000-0000-0000-000000000002', "
            "'00000000-0000-0000-0000-000000000001', 'ASSISTANT', 'Old answer', NULL, now())"
        ))


async def snapshot(engine):
    async with engine.connect() as conn:
        chunks = (await conn.execute(text(
            "SELECT id, content, embedding::text, tsv::text, page_number FROM chunk ORDER BY id"
        ))).all()
        messages = (await conn.execute(text("SELECT id, content, citations::text FROM messages"))).all()
        documents = (await conn.execute(text("SELECT id, filename, file_path, page_count FROM document"))).all()
    return chunks, messages, documents


async def test_migrates_old_schema_then_is_idempotent(pg_engine, capsys):
    await seed_old_schema(pg_engine)

    changes = await run_migration(pg_engine)
    first_output = capsys.readouterr().out

    assert any("converted chunk.embedding text -> vector(1024) (2 converted, 2 invalid" in c for c in changes)
    assert "made chunk.tsv a generated tsvector column" in changes
    for expected in (
        "added chunk.page_number INTEGER",
        "added chunk.chunk_index INTEGER",
        "added chunk.char_start INTEGER",
        "added chunk.char_end INTEGER",
        "added document.page_count INTEGER",
        "added document.file_path VARCHAR",
        "added messages.citations JSON",
        "made user.hashed_password nullable",
        "enabled pgvector extension",
        "created table chatmessage",
        "created table refreshtoken",
        "created table passwordresettoken",
    ):
        assert expected in changes, expected
    assert "5 chunk(s) have no page number" in first_output

    async with pg_engine.connect() as conn:
        assert (await column_info(conn, "chunk", "embedding"))[0] == "vector(1024)"
        assert (await column_info(conn, "chunk", "tsv"))[:2] == ("tsvector", True)
        assert (await column_info(conn, "document", "file_path"))[2] is False  # nullable
        rows = (await conn.execute(text(
            "SELECT content, embedding IS NOT NULL, tsv IS NOT NULL FROM chunk ORDER BY id"
        ))).all()
        # Valid JSON (plain and double-encoded) converted; bad rows NULLed, not fatal.
        assert [r[1] for r in rows] == [True, True, False, False, False]
        # Generated tsv is computed for rows that existed before the migration.
        assert all(r[2] for r in rows)
        matched = (await conn.execute(text(
            "SELECT content FROM chunk WHERE tsv @@ to_tsquery('english', 'falcon')"
        ))).scalars().all()
        assert matched == ["The Falcon budget was approved in March."]
        first_vector = (await conn.execute(text("SELECT embedding::text FROM chunk WHERE id = 1"))).scalar_one()
        assert json.loads(first_vector) == pytest.approx(VECTOR)

    before = await snapshot(pg_engine)

    second = await run_migration(pg_engine)
    second_output = capsys.readouterr().out

    assert second == []
    assert "No changes needed; schema is up to date." in second_output
    assert await snapshot(pg_engine) == before


async def test_fresh_database_has_no_reingest_hint(migrated_engine, capsys):
    capsys.readouterr()
    assert await run_migration(migrated_engine) == []
    output = capsys.readouterr().out
    assert "No changes needed" in output
    assert "reingest" not in output
