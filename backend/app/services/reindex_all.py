"""
reindex_all.py
--------------
Wipe and rebuild all document vectors using the new 5-stage pipeline.

Usage:
    docker-compose exec api python reindex_all.py

What it does:
  1. Ensures pgvector schema exists (idempotent)
  2. Truncates document_chunks table
  3. Re-runs the full pipeline on every document:
       Kraken OCR → LayoutParser → Normalise → LLM correction → pgvector
"""

import sys
import os
import asyncio

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from app.services.vector_store import ensure_schema, truncate_table, DOC_TABLE
from app.services.document_processor import process_and_index_document
from app.db.session import SessionLocal       # adjust to your project
from app.models.document import Document      # adjust to your project
import structlog

logger = structlog.get_logger()


async def reindex_all():
    # 1. Ensure schema
    ensure_schema()

    # 2. Wipe existing vectors
    logger.info("Truncating document_chunks table")
    truncate_table(DOC_TABLE)

    # 3. Load all documents from DB
    db = SessionLocal()
    try:
        documents = db.query(Document).filter(Document.is_deleted == False).all()
        logger.info("Documents to reindex", count=len(documents))

        success = failed = 0

        for doc in documents:
            # Adjust field names to match your Document model
            file_path = doc.file_path
            filename  = doc.filename
            doc_id    = doc.id
            owner_id  = doc.owner_id

            if not os.path.exists(file_path):
                logger.warning("File not found — skipping", document_id=doc_id, path=file_path)
                failed += 1
                continue

            logger.info("Reindexing", document_id=doc_id, filename=filename)

            result = await process_and_index_document(
                document_id=doc_id,
                file_path=file_path,
                filename=filename,
                owner_id=owner_id,
            )

            if result["success"]:
                logger.info("OK", document_id=doc_id,
                            chunks=result["chunk_count"], pages=result["page_count"])
                success += 1
            else:
                logger.error("FAILED", document_id=doc_id, error=result.get("error"))
                failed += 1

    finally:
        db.close()

    print(f"\n✅  Reindex complete — {success} succeeded, {failed} failed "
          f"out of {len(documents)} total.")


if __name__ == "__main__":
    asyncio.run(reindex_all())