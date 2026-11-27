#!/usr/bin/env python
"""
Database initialization script.
Usage:
    python init_db.py  # Create any missing tables (run migrate_db.py afterwards)
"""

import asyncio
from pathlib import Path
import sys
sys.path.insert(0, str(Path(__file__).parent))

from sqlmodel import SQLModel

from database import init_db
import models  # noqa: F401 - register every table on SQLModel.metadata


async def main():
    print("Initializing database...")
    try:
        await init_db()
    except Exception as e:
        print(f"Database initialization failed: {e}")
        raise
    print("Database initialized. Tables defined in models.py:")
    for name in sorted(SQLModel.metadata.tables):
        print(f"   - {name}")


if __name__ == "__main__":
    asyncio.run(main())
