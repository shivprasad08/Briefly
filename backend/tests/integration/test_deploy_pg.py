"""Deployment paths on real PostgreSQL: the engine built from engine_options, the
startup migration (document.status), and the health query."""
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

from database import engine_options
from migrate_db import run_migration

pytestmark = [pytest.mark.postgres]


async def test_engine_options_connect_and_startup_migration_adds_status(pg_engine):
    url = pg_engine.url.render_as_string(hide_password=False)
    engine_url, options = engine_options(url, "auto")
    assert options["connect_args"]["ssl"] == "disable"  # local test database
    engine = create_async_engine(engine_url, **options)
    try:
        # An existing database from before this change: document without status.
        await run_migration(engine)
        async with engine.begin() as conn:
            await conn.execute(text("ALTER TABLE document DROP COLUMN status"))
            await conn.execute(text("INSERT INTO \"user\" (email, hashed_password, is_active, created_at, oauth_provider) VALUES ('a@example.com', 'x', true, now(), 'local')"))
            await conn.execute(text("INSERT INTO session (user_id, name, created_at) SELECT id, 'N', now() FROM \"user\""))
            await conn.execute(text("INSERT INTO document (session_id, filename, upload_timestamp) SELECT id, 'old.pdf', now() FROM session"))

        changes = await run_migration(engine)
        assert "added document.status VARCHAR DEFAULT 'ready' NOT NULL" in changes
        assert await run_migration(engine) == []  # idempotent on the next startup

        async with engine.connect() as conn:
            assert (await conn.execute(text("SELECT status FROM document"))).scalar_one() == "ready"
            assert (await conn.execute(text("SELECT 1"))).scalar_one() == 1
            vector = (
                await conn.execute(text("SELECT extname FROM pg_extension WHERE extname = 'vector'"))
            ).scalar_one()
            assert vector == "vector"
    finally:
        await engine.dispose()
