"""Idempotent PostgreSQL migration. Safe to run repeatedly:

    python migrate_db.py

Everything runs in one transaction; any error rolls the whole migration back.
Each step reports only what it changed, so a second run prints "No changes needed".
"""
import asyncio
import json
import sys
from pathlib import Path
from typing import List, Optional

sys.path.insert(0, str(Path(__file__).parent))

from sqlalchemy import inspect, text
from sqlalchemy.ext.asyncio import AsyncEngine
from sqlmodel import SQLModel

from embeddings import EMBEDDING_DIM
import models  # noqa: F401 - register all SQLModel tables before create_all


async def column_info(conn, table: str, column: str):
    """Return (type, is_generated, not_null) for a column, or None if it doesn't exist."""
    row = (
        await conn.execute(
            text(
                "SELECT format_type(a.atttypid, a.atttypmod), a.attgenerated::text, a.attnotnull "
                "FROM pg_attribute a "
                "WHERE a.attrelid = to_regclass(:table) AND a.attname = :column "
                "AND a.attnum > 0 AND NOT a.attisdropped"
            ),
            {"table": table, "column": column},
        )
    ).first()
    if row is None:
        return None
    return row[0], row[1] == "s", bool(row[2])


async def index_exists(conn, name: str) -> bool:
    row = await conn.execute(text("SELECT 1 FROM pg_indexes WHERE indexname = :name"), {"name": name})
    return row.first() is not None


class Migration:
    def __init__(self, conn):
        self.conn = conn
        self.changes: List[str] = []

    async def run(self, sql: str, params: Optional[dict] = None):
        return await self.conn.execute(text(sql), params or {})

    def changed(self, message: str) -> None:
        self.changes.append(message)
        print(f"  + {message}")

    async def ensure_column(self, table: str, column: str, ddl_type: str) -> None:
        if await column_info(self.conn, table, column) is None:
            await self.run(f'ALTER TABLE "{table}" ADD COLUMN {column} {ddl_type}')
            self.changed(f"added {table}.{column} {ddl_type}")

    async def ensure_nullable(self, table: str, column: str) -> None:
        info = await column_info(self.conn, table, column)
        if info is not None and info[2]:
            await self.run(f'ALTER TABLE "{table}" ALTER COLUMN {column} DROP NOT NULL')
            self.changed(f"made {table}.{column} nullable")

    async def ensure_index(self, name: str, ddl: str) -> None:
        if not await index_exists(self.conn, name):
            await self.run(ddl)
            self.changed(f"created index {name}")

    # ---- steps ----

    async def extension(self) -> None:
        # On Supabase the extension may already be enabled (Database > Extensions,
        # schema "extensions", which is on the default search_path).
        exists = (await self.run("SELECT 1 FROM pg_extension WHERE extname = 'vector'")).first()
        if not exists:
            try:
                await self.run("CREATE EXTENSION IF NOT EXISTS vector")
            except Exception as exc:
                raise RuntimeError(
                    "Could not enable the pgvector extension (CREATE EXTENSION vector). "
                    "Enable it in the database first (Supabase: Database > Extensions > vector), "
                    f"then restart. Cause: {type(exc).__name__}: {exc}"
                ) from exc
            self.changed("enabled pgvector extension")

    async def tables(self) -> None:
        def table_names(sync_conn):
            return set(inspect(sync_conn).get_table_names())

        before = await self.conn.run_sync(table_names)
        await self.conn.run_sync(SQLModel.metadata.create_all)
        for name in sorted((await self.conn.run_sync(table_names)) - before):
            self.changed(f"created table {name}")

    async def embedding(self) -> None:
        target = f"vector({EMBEDDING_DIM})"
        info = await column_info(self.conn, "chunk", "embedding")
        if info is None:
            await self.run(f"ALTER TABLE chunk ADD COLUMN embedding {target}")
            self.changed(f"added chunk.embedding {target}")
            return
        current_type = info[0]
        if current_type == target:
            return
        if current_type.startswith("vector"):
            # Vectors from another model are meaningless for the new one: drop them all.
            cleared = (
                await self.run("SELECT count(*) FROM chunk WHERE embedding IS NOT NULL")
            ).scalar_one()
            await self.run(f"ALTER TABLE chunk ALTER COLUMN embedding TYPE {target} USING NULL")
            self.changed(
                f"changed chunk.embedding {current_type} -> {target} "
                f"({cleared} embeddings set to NULL)"
            )
            return

        await self.run("ALTER TABLE chunk DROP COLUMN IF EXISTS embedding_vec")
        await self.run(f"ALTER TABLE chunk ADD COLUMN embedding_vec {target}")
        rows = (await self.run("SELECT id, embedding::text FROM chunk WHERE embedding IS NOT NULL")).all()
        converted, invalid = 0, 0
        for chunk_id, raw in rows:
            try:
                values = json.loads(raw)
                if isinstance(values, str):  # double-encoded JSON
                    values = json.loads(values)
                vector = [float(v) for v in values]
            except (TypeError, ValueError):
                invalid += 1
                continue
            if len(vector) != EMBEDDING_DIM:
                invalid += 1
                continue
            await self.run(
                "UPDATE chunk SET embedding_vec = CAST(:vec AS vector) WHERE id = :id",
                {"vec": json.dumps(vector), "id": chunk_id},
            )
            converted += 1
        await self.run("ALTER TABLE chunk DROP COLUMN embedding")
        await self.run("ALTER TABLE chunk RENAME COLUMN embedding_vec TO embedding")
        self.changed(
            f"converted chunk.embedding {current_type} -> {target} "
            f"({converted} converted, {invalid} invalid set to NULL)"
        )

    async def tsv(self) -> None:
        info = await column_info(self.conn, "chunk", "tsv")
        if info is None or not info[1]:
            await self.run("DROP INDEX IF EXISTS idx_chunk_tsv")
            await self.run("ALTER TABLE chunk DROP COLUMN IF EXISTS tsv")
            await self.run(
                "ALTER TABLE chunk ADD COLUMN tsv tsvector "
                "GENERATED ALWAYS AS (to_tsvector('english', content)) STORED"
            )
            self.changed("made chunk.tsv a generated tsvector column")
        await self.ensure_index("idx_chunk_tsv", "CREATE INDEX idx_chunk_tsv ON chunk USING gin(tsv)")


async def run_migration(target_engine: Optional[AsyncEngine] = None) -> List[str]:
    """Apply the migration; returns the list of changes made (empty when up to date)."""
    if target_engine is None:
        from database import engine as target_engine

    print("Running database migration...")
    async with target_engine.begin() as conn:
        if conn.dialect.name != "postgresql":
            raise RuntimeError("migrate_db.py targets PostgreSQL; DATABASE_URL points elsewhere.")
        m = Migration(conn)

        await m.extension()
        await m.tables()

        # Auth
        await m.ensure_nullable("user", "hashed_password")
        await m.ensure_column("user", "oauth_provider", "VARCHAR DEFAULT 'local' NOT NULL")

        # Chunks
        await m.embedding()
        for column in ("page_number", "chunk_index", "char_start", "char_end"):
            await m.ensure_column("chunk", column, "INTEGER")
        await m.tsv()

        # Documents
        await m.ensure_column("document", "page_count", "INTEGER")
        await m.ensure_column("document", "file_path", "VARCHAR")
        await m.ensure_nullable("document", "file_path")
        await m.ensure_column("document", "summary_pending", "BOOLEAN DEFAULT FALSE NOT NULL")
        # "indexing" while a long upload is embedded in the background, else "ready".
        await m.ensure_column("document", "status", "VARCHAR DEFAULT 'ready' NOT NULL")

        # Conversation messages
        await m.ensure_column("messages", "citations", "JSON")
        await m.ensure_column(
            "conversations", "session_id", "INTEGER REFERENCES session(id) ON DELETE CASCADE"
        )
        await m.ensure_index(
            "ix_conversations_session_id",
            "CREATE INDEX ix_conversations_session_id ON conversations (session_id)",
        )
        await m.ensure_index(
            "ix_messages_conversation_id",
            "CREATE INDEX ix_messages_conversation_id ON messages (conversation_id)",
        )
        await m.ensure_index(
            "ix_conversations_user_id",
            "CREATE INDEX ix_conversations_user_id ON conversations (user_id)",
        )

        missing_pages = (
            await m.run("SELECT count(*) FROM chunk WHERE page_number IS NULL")
        ).scalar_one()
        missing_embeddings = (
            await m.run("SELECT count(*) FROM chunk WHERE embedding IS NULL")
        ).scalar_one()

    if m.changes:
        print(f"Migration completed: {len(m.changes)} change(s).")
    else:
        print("No changes needed; schema is up to date.")
    if missing_pages or missing_embeddings:
        print(
            f"{missing_pages} chunk(s) have no page number and {missing_embeddings} have no "
            "embedding: run `python reingest.py --all`."
        )
    return m.changes


if __name__ == "__main__":
    asyncio.run(run_migration())
