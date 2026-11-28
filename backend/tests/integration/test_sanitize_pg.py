import io
import os

import pytest
from pypdf import PdfReader
from sqlalchemy import exc, select, text

import service
from citations import build_citations
from models import Chunk, Document
from test_rag_pipeline import NUL_CMAP, NUL_PDF_LINES, make_cmap_pdf

pytestmark = [
    pytest.mark.postgres,
    pytest.mark.skipif(not os.getenv("TEST_DATABASE_URL"), reason="TEST_DATABASE_URL not set"),
]


async def test_raw_nul_text_is_rejected_by_postgres(seed, pg_sessions):
    """The original bug: unsanitised pypdf output can't be stored."""
    seeded = await seed([])
    raw = PdfReader(io.BytesIO(make_cmap_pdf(NUL_PDF_LINES, NUL_CMAP))).pages[0].extract_text()
    assert "\x00" in raw

    async with pg_sessions() as db:
        db.add(Chunk(document_id=seeded.document_id, content=raw, page_number=1))
        with pytest.raises(exc.DBAPIError, match="0x00"):
            await db.commit()


async def test_nul_pdf_is_stored_and_quotes_are_exact_substrings(seed, pg_sessions, tmp_path):
    seeded = await seed([])
    pdf_path = tmp_path / "nul.pdf"
    pdf_path.write_bytes(make_cmap_pdf(NUL_PDF_LINES, NUL_CMAP))

    async with pg_sessions() as db:
        document = await db.get(Document, seeded.document_id)
        await service.index_document(db, document, str(pdf_path))

    async with pg_sessions() as db:
        chunks = (await db.execute(
            select(Chunk).where(Chunk.document_id == seeded.document_id).order_by(Chunk.chunk_index)
        )).scalars().all()
        # The generated tsv was computed from the clean text, so search works on it.
        matched = (await db.execute(
            text("SELECT count(*) FROM chunk WHERE tsv @@ to_tsquery('english', 'final & finance')")
        )).scalar_one()

    assert chunks and all("\x00" not in c.content for c in chunks)
    assert matched == 1
    stored = chunks[0].content
    sources = [{
        "document_id": seeded.document_id, "filename": "nul.pdf", "page": chunks[0].page_number,
        "chunk_id": chunks[0].id, "content": stored,
    }]
    _, citations = build_citations("Spending is reviewed quarterly by the finance team [1].", sources)
    quote = citations[0]["quote"]
    assert quote == "Spending is reviewed quarterly by the finance team."
    assert quote in stored
    # Offsets refer to the same sanitised page text the chunk was cut from.
    (page_text,) = service.extract_pages(str(pdf_path))
    assert page_text[chunks[0].char_start:chunks[0].char_end] == stored
