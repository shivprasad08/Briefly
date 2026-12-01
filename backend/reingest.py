"""Rebuild chunks (per-page, with offsets and embeddings) for uploaded documents.

    python reingest.py --session 12
    python reingest.py --all

Embeddings come from the local model (embeddings.py). PDFs are read through
the configured storage (STORAGE_BACKEND: local disk or Supabase Storage).
Summaries are left untouched. A document whose PDF can't be found or can't be
embedded keeps its existing chunks.
"""
import argparse
import asyncio
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))

from sqlalchemy import func
from sqlmodel import select

from database import async_session
from file_storage import get_storage
from models import Chunk, Document
from service import index_document, read_document_pdf


async def reingest(session_id: int | None) -> int:
    try:
        return await _reingest(session_id)
    finally:
        await get_storage().aclose()


async def _reingest(session_id: int | None) -> int:
    failures = 0
    async with async_session() as db:
        query = select(Document.id).order_by(Document.session_id, Document.id)
        if session_id is not None:
            query = query.where(Document.session_id == session_id)
        document_ids = (await db.execute(query)).scalars().all()
        if not document_ids:
            print("No documents found.")
            return 0

        for document_id in document_ids:
            # Reload each time: a rollback after a failure expires loaded objects.
            document = await db.get(Document, document_id)
            label = f"session {document.session_id} / document {document.id} ({document.filename})"
            try:
                pdf = await read_document_pdf(document)
            except Exception as exc:  # storage unreachable: report, keep going
                print(f"[fail] {label}: could not read the PDF: {exc}")
                failures += 1
                continue
            if pdf is None:
                print(f"[skip] {label}: PDF not found (file_path={document.file_path!r})")
                failures += 1
                continue
            started = time.perf_counter()
            try:
                await index_document(db, document, pdf)
            except Exception as exc:  # keep going with the other documents
                await db.rollback()
                print(f"[fail] {label}: {exc}")
                failures += 1
                continue
            seconds = time.perf_counter() - started
            chunk_count = (
                await db.execute(select(func.count(Chunk.id)).where(Chunk.document_id == document_id))
            ).scalar_one()
            print(
                f"[ok]   {label}: {document.page_count} pages, {chunk_count} chunks, {seconds:.1f}s"
            )
    return failures


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    target = parser.add_mutually_exclusive_group(required=True)
    target.add_argument("--session", type=int, help="Session ID to re-ingest")
    target.add_argument("--all", action="store_true", help="Re-ingest every document")
    args = parser.parse_args()
    failures = asyncio.run(reingest(None if args.all else args.session))
    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    main()
