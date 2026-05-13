from sqlalchemy import Column, Integer, String, Text, DateTime, Boolean, BigInteger, ForeignKey
from sqlalchemy.sql import func
from sqlalchemy.orm import relationship
from app.core.database import Base


class TextCorrectionJob(Base):
    """
    Tracks each text-correction job.  Only file metadata and output paths are
    stored here — no document content is saved to the database.
    Actual output files (PDF / DOCX / TXT) live on disk under UPLOAD_DIR/text_corrector/.
    """
    __tablename__ = "text_correction_jobs"

    id = Column(Integer, primary_key=True)
    owner_id = Column(Integer, ForeignKey("users.id"), nullable=False)

    # ── Input metadata ────────────────────────────────────────────────────────
    original_filename = Column(String(500), nullable=False)
    original_file_path = Column(String(1000), nullable=True)   # path on disk
    file_type = Column(String(50), nullable=True)               # pdf / docx / txt / image
    file_size = Column(BigInteger, nullable=True)               # bytes
    page_count = Column(Integer, nullable=True)

    # ── Job state ─────────────────────────────────────────────────────────────
    # pending | extracting | correcting | exporting | completed | error
    status = Column(String(20), nullable=False, default="pending")
    error_message = Column(String(1000), nullable=True)
    llm_correction_applied = Column(Boolean, nullable=False, default=False)

    # ── Output file paths (set once job completes) ─────────────────────────
    output_pdf_path = Column(String(1000), nullable=True)
    output_docx_path = Column(String(1000), nullable=True)
    output_txt_path = Column(String(1000), nullable=True)

    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), onupdate=func.now())

    owner = relationship("User", foreign_keys=[owner_id])
