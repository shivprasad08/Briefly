import json
import os

import pytest
from sqlalchemy import text

from embeddings import EMBEDDING_DIM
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

    assert any(
        f"converted chunk.embedding text -> vector({EMBEDDING_DIM}) (2 converted, 2 invalid" in c
        for c in changes
    )
    assert "made chunk.tsv a generated tsvector column" in changes
    for expected in (
        "added chunk.page_number INTEGER",
        "added chunk.chunk_index INTEGER",
        "added chunk.char_start INTEGER",
        "added chunk.char_end INTEGER",
        "added document.page_count INTEGER",
        "added document.file_path VARCHAR",
        "added document.summary_pending BOOLEAN DEFAULT FALSE NOT NULL",
        "added messages.citations JSON",
        "made user.hashed_password nullable",
        "enabled pgvector extension",
        "created table chatmessage",
        "created table refreshtoken",
        "created table passwordresettoken",
    ):
        assert expected in changes, expected
    assert "5 chunk(s) have no page number and 3 have no embedding" in first_output

    async with pg_engine.connect() as conn:
        assert (await column_info(conn, "chunk", "embedding"))[0] == f"vector({EMBEDDING_DIM})"
        # Existing documents are not pending.
        pending = (await conn.execute(text("SELECT DISTINCT summary_pending FROM document"))).scalars().all()
        assert pending == [False]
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


async def test_dimension_change_resizes_column_and_clears_embeddings(migrated_engine, capsys):
    """A 1024-dim column (the previous API model size) is resized to EMBEDDING_DIM and its vectors NULLed."""
    assert EMBEDDING_DIM != 1024
    old = json.dumps([0.5] * 1024)
    async with migrated_engine.begin() as conn:
        await conn.execute(text("ALTER TABLE chunk ALTER COLUMN embedding TYPE vector(1024) USING NULL"))
        await conn.execute(text("""INSERT INTO "user" (email, hashed_password, oauth_provider, is_active, created_at)
                                   VALUES ('dim@example.com', 'h', 'local', true, now())"""))
        await conn.execute(text("INSERT INTO session (user_id, name, created_at) VALUES (1, 's', now())"))
        await conn.execute(text(
            "INSERT INTO document (session_id, filename, upload_timestamp) VALUES (1, 'old.pdf', now())"
        ))
        for content in ("First old chunk about budgets.", "Second old chunk."):
            await conn.execute(
                text("INSERT INTO chunk (document_id, content, page_number, embedding) "
                     "VALUES (1, :c, 1, CAST(:e AS vector))"),
                {"c": content, "e": old},
            )
    capsys.readouterr()

    changes = await run_migration(migrated_engine)
    output = capsys.readouterr().out

    assert changes == [
        f"changed chunk.embedding vector(1024) -> vector({EMBEDDING_DIM}) (2 embeddings set to NULL)"
    ]
    assert "0 chunk(s) have no page number and 2 have no embedding: run `python reingest.py --all`." in output
    async with migrated_engine.connect() as conn:
        assert (await column_info(conn, "chunk", "embedding"))[0] == f"vector({EMBEDDING_DIM})"
        rows = (await conn.execute(text(
            "SELECT embedding IS NULL, tsv @@ to_tsquery('english', 'budget') FROM chunk ORDER BY id"
        ))).all()
    assert [r[0] for r in rows] == [True, True]  # all vectors cleared
    assert [r[1] for r in rows] == [True, False]  # text and tsv untouched

    # Idempotent: nothing left to change.
    assert await run_migration(migrated_engine) == []
    assert "No changes needed" in capsys.readouterr().out


async def test_sparse_still_finds_chunks_without_embeddings(seed, pg_sessions):
    import hybrid_search

    seeded = await seed([(1, "Marketing funding increased sharply.", None)])
    async with pg_sessions() as db:
        dense = await hybrid_search.dense_retrieve(db, seeded.session_id, [0.1] * EMBEDDING_DIM)
        sparse = await hybrid_search.sparse_retrieve(db, seeded.session_id, "marketing funding")
    assert dense == []
    assert [c.content for c in sparse] == ["Marketing funding increased sharply."]
