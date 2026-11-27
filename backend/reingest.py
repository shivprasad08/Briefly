"""Rebuild chunks (per-page, with offsets and embeddings) for uploaded documents.

    python reingest.py --session 12
    python reingest.py --all

Summaries are left untouched. A document whose PDF can't be found or whose
embedding call fails keeps its existing chunks.
"""
import argparse
import asyncio
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))

from sqlmodel import select

from database import async_session
from models import Document
from service import index_document, resolve_document_path


async def reingest(session_id: int | None) -> int:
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
            path = resolve_document_path(document)
            if path is None:
                print(f"[skip] {label}: PDF not found (file_path={document.file_path!r})")
                failures += 1
                continue
            try:
                await index_document(db, document, str(path))
            except Exception as exc:  # keep going with the other documents
                await db.rollback()
                print(f"[fail] {label}: {exc}")
                failures += 1
                continue
            print(f"[ok]   {label}: {document.page_count} pages")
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
