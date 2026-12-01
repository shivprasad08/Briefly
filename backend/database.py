from typing import AsyncGenerator, Optional
from uuid import uuid4

from sqlalchemy import text
from sqlalchemy.engine import URL, make_url
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine
from sqlalchemy.orm import sessionmaker

from config import DATABASE_SSL, DATABASE_URL, DB_MAX_OVERFLOW, DB_POOL_SIZE

# Supabase's transaction pooler (PgBouncer/Supavisor in transaction mode) listens on 6543.
TRANSACTION_POOLER_PORT = 6543
LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1", "host.docker.internal", "postgres", "postgres-test"}
# libpq-style query options that asyncpg does not accept as keyword arguments.
_SSL_QUERY_KEYS = ("sslmode", "ssl")


def normalize_database_url(raw: str) -> URL:
    """Accept the URL as Supabase shows it (postgres:// or postgresql://, ?sslmode=…)
    and return a postgresql+asyncpg URL without libpq-only query options."""
    url = make_url(raw.strip())
    if url.drivername in ("postgres", "postgresql", "postgresql+psycopg2"):
        url = url.set(drivername="postgresql+asyncpg")
    if url.drivername.startswith("postgresql"):
        url = url.difference_update_query(_SSL_QUERY_KEYS)
    return url


def engine_options(raw_url: str, ssl_setting: str = DATABASE_SSL) -> tuple[URL, dict]:
    """Engine URL and keyword arguments for create_async_engine.

    - Postgres: small pool (DB_POOL_SIZE + DB_MAX_OVERFLOW), pre-ping, recycle idle
      connections; SSL required for non-local hosts (or as DATABASE_SSL says, or as
      the URL's own sslmode says).
    - Transaction pooler (port 6543): no prepared-statement caches and unique
      statement names, since consecutive statements may land on different backends.
    """
    url = normalize_database_url(raw_url)
    if not url.drivername.startswith("postgresql"):
        return url, {}  # SQLite in the unit tests

    sslmode = (make_url(raw_url.strip()).query.get("sslmode") or "").lower()
    if ssl_setting in ("require", "disable"):
        ssl: Optional[str] = ssl_setting
    elif sslmode in ("require", "verify-ca", "verify-full"):
        ssl = "require"
    elif sslmode == "disable":
        ssl = "disable"
    else:
        ssl = "disable" if (url.host or "localhost") in LOCAL_HOSTS else "require"

    # asyncpg takes libpq-style modes: "require" encrypts without verifying the CA
    # (what Supabase documents for its pooler); "disable" is plain TCP.
    connect_args: dict = {"ssl": ssl}
    if url.port == TRANSACTION_POOLER_PORT:
        connect_args["statement_cache_size"] = 0
        connect_args["prepared_statement_cache_size"] = 0
        connect_args["prepared_statement_name_func"] = lambda: f"__asyncpg_{uuid4()}__"

    return url, {
        "pool_size": DB_POOL_SIZE,
        "max_overflow": DB_MAX_OVERFLOW,
        "pool_pre_ping": True,
        # Hosted poolers drop idle connections; recycle before they do.
        "pool_recycle": 300,
        "connect_args": connect_args,
    }


ENGINE_URL, ENGINE_OPTIONS = engine_options(DATABASE_URL)

engine = create_async_engine(ENGINE_URL, echo=False, future=True, **ENGINE_OPTIONS)

async_session = sessionmaker(
    engine,
    class_=AsyncSession,
    expire_on_commit=False,
    future=True,
)


POSTGRES_REQUIRED_MESSAGE = (
    "Briefly needs PostgreSQL with pgvector. SQLite is only used by the unit tests."
)


def require_postgres(url: str = DATABASE_URL) -> None:
    """Refuse to run the app against anything but PostgreSQL (asyncpg)."""
    try:
        driver = normalize_database_url(url).drivername
    except Exception:
        driver = ""
    if driver != "postgresql+asyncpg":
        raise RuntimeError(POSTGRES_REQUIRED_MESSAGE)


async def init_db():
    """Bring the schema up to date (idempotent; runs on every startup)."""
    require_postgres()
    from migrate_db import run_migration

    print("[*] Migrating database...")
    await run_migration(engine)
    print("[OK] Database ready")


async def check_db(timeout: float = 3.0) -> bool:
    """True when the database answers a trivial query within `timeout` seconds."""
    import asyncio

    async def ping() -> None:
        async with engine.connect() as conn:
            await conn.execute(text("SELECT 1"))

    try:
        await asyncio.wait_for(ping(), timeout)
        return True
    except Exception:
        return False


async def get_session() -> AsyncGenerator[AsyncSession, None]:
    """Dependency injection for database sessions."""
    async with async_session() as session:
        yield session


async def close_db():
    """Close database engine."""
    await engine.dispose()
