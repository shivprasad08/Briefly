from typing import AsyncGenerator
from sqlmodel import SQLModel, create_engine, Session
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine
from sqlalchemy.orm import sessionmaker
import os
from pathlib import Path

# Import DATABASE_URL from config
from config import DATABASE_URL

# Create async engine
engine = create_async_engine(
    DATABASE_URL,
    echo=False,
    future=True,
)

# Create async session factory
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
    """Refuse to run the app against anything but postgresql+asyncpg."""
    if not url.startswith("postgresql+asyncpg://"):
        raise RuntimeError(POSTGRES_REQUIRED_MESSAGE)


async def init_db():
    """Initialize database tables."""
    require_postgres()
    try:
        print("[*] Initializing database...")
        import models  # noqa: F401 - register tables
        async with engine.begin() as conn:
            # chunk.embedding is a pgvector column; the type must exist first.
            await conn.execute(text("CREATE EXTENSION IF NOT EXISTS vector"))
            await conn.run_sync(SQLModel.metadata.create_all)
        print("[OK] Database initialized successfully!")
    except Exception as e:
        print(f"[!] Database initialization failed: {e}")
        raise


async def get_session() -> AsyncGenerator[AsyncSession, None]:
    """Dependency injection for database sessions."""
    async with async_session() as session:
        yield session


async def close_db():
    """Close database engine."""
    await engine.dispose()
