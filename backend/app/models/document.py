from sqlalchemy import Column, Integer, String, Boolean, DateTime, Text, Float, ForeignKey, JSON, UniqueConstraint
from sqlalchemy.orm import relationship
from sqlalchemy.sql import func

from app.core.database import Base


class Division(Base):
    __tablename__ = "divisions"

    id          = Column(Integer, primary_key=True, index=True)
    name        = Column(String(200), nullable=False, unique=True)
    description = Column(Text, nullable=True)
    color       = Column(String(20), default="#7C6AF5")
    icon        = Column(String(50), nullable=True)
    is_active   = Column(Boolean, default=True)
    created_at  = Column(DateTime(timezone=True), server_default=func.now())
    updated_at  = Column(DateTime(timezone=True), onupdate=func.now())

    categories  = relationship("DocumentCategory", back_populates="division", cascade="all, delete-orphan")
    documents   = relationship("Document", back_populates="division")


class DocumentCategory(Base):
    __tablename__ = "document_categories"

    id          = Column(Integer, primary_key=True, index=True)
    division_id = Column(Integer, ForeignKey("divisions.id"), nullable=False)
    name        = Column(String(200), nullable=False)
    description = Column(Text, nullable=True)
    color       = Column(String(20), default="#34D399")
    is_active   = Column(Boolean, default=True)
    created_at  = Column(DateTime(timezone=True), server_default=func.now())
    updated_at  = Column(DateTime(timezone=True), onupdate=func.now())

    division      = relationship("Division", back_populates="categories")
    subcategories = relationship("DocumentSubCategory", back_populates="category", cascade="all, delete-orphan")
    documents     = relationship("Document", back_populates="category")


class DocumentSubCategory(Base):
    __tablename__ = "document_subcategories"

    id          = Column(Integer, primary_key=True, index=True)
    category_id = Column(Integer, ForeignKey("document_categories.id"), nullable=False)
    name        = Column(String(200), nullable=False)
    description = Column(Text, nullable=True)
    color       = Column(String(20), default="#60A5FA")
    is_active   = Column(Boolean, default=True)
    created_at  = Column(DateTime(timezone=True), server_default=func.now())
    updated_at  = Column(DateTime(timezone=True), onupdate=func.now())

    category  = relationship("DocumentCategory", back_populates="subcategories")
    documents = relationship("Document", back_populates="subcategory")


class Document(Base):
    __tablename__ = "documents"

    id                = Column(Integer, primary_key=True, index=True)
    owner_id          = Column(Integer, ForeignKey("users.id"), nullable=False)
    division_id       = Column(Integer, ForeignKey("divisions.id"), nullable=True)
    category_id       = Column(Integer, ForeignKey("document_categories.id"), nullable=True)
    subcategory_id    = Column(Integer, ForeignKey("document_subcategories.id"), nullable=True)
    filename          = Column(String(500), nullable=False)
    original_filename = Column(String(500), nullable=False)
    file_path         = Column(String(1000), nullable=False)
    file_size         = Column(Integer, nullable=True)
    file_type         = Column(String(20), nullable=True)
    page_count        = Column(Integer, nullable=True)
    chunk_count       = Column(Integer, nullable=True)
    doc_type          = Column(String(50), nullable=True)
    title             = Column(String(500), nullable=True)
    description       = Column(Text, nullable=True)
    tags              = Column(JSON, default=list)
    is_indexed        = Column(Boolean, default=False)
    is_public         = Column(Boolean, default=False)
    index_status      = Column(String(20), default="pending")
    index_error       = Column(Text, nullable=True)
    # Pages OCR was unsure about, e.g. "3, 7, 12"
    unclear_pages     = Column(Text, nullable=True)
    chroma_collection = Column(String(200), nullable=True)
    language          = Column(String(10), default="en")
    # Versioning
    version_number    = Column(Integer, default=1, nullable=False)
    # Auto-generated summary (separate from user-editable description)
    summary           = Column(Text, nullable=True)
    # Duplicate detection fingerprint (first-500-char embedding hash)
    content_hash      = Column(String(64), nullable=True, index=True)
    # Expiry / retention
    expires_at        = Column(DateTime(timezone=True), nullable=True)
    is_expired        = Column(Boolean, default=False)
    created_at        = Column(DateTime(timezone=True), server_default=func.now())
    updated_at        = Column(DateTime(timezone=True), onupdate=func.now())

    owner       = relationship("User", back_populates="documents")
    division    = relationship("Division", back_populates="documents")
    category    = relationship("DocumentCategory", back_populates="documents")
    subcategory = relationship("DocumentSubCategory", back_populates="documents")
    chat_sessions = relationship("ChatSession", back_populates="document")
    versions      = relationship("DocumentVersion", back_populates="document", cascade="all, delete-orphan")
    access_grants = relationship("DocumentAccess", back_populates="document", cascade="all, delete-orphan")


class ChatSession(Base):
    __tablename__ = "chat_sessions"

    id             = Column(Integer, primary_key=True, index=True)
    user_id        = Column(Integer, ForeignKey("users.id"), nullable=False)
    document_id    = Column(Integer, ForeignKey("documents.id"), nullable=True)
    division_id    = Column(Integer, ForeignKey("divisions.id"), nullable=True)
    category_id    = Column(Integer, ForeignKey("document_categories.id"), nullable=True)
    subcategory_id = Column(Integer, ForeignKey("document_subcategories.id"), nullable=True)
    title       = Column(String(500), nullable=True)
    model_used  = Column(String(100), nullable=True)
    is_active   = Column(Boolean, default=True)
    is_archived = Column(Boolean, default=False)
    created_at  = Column(DateTime(timezone=True), server_default=func.now())
    updated_at  = Column(DateTime(timezone=True), onupdate=func.now())

    user      = relationship("User", back_populates="chat_sessions")
    document  = relationship("Document", back_populates="chat_sessions")
    messages  = relationship("ChatMessage", back_populates="session", cascade="all, delete-orphan")


class ChatMessage(Base):
    __tablename__ = "chat_messages"

    id              = Column(Integer, primary_key=True, index=True)
    session_id      = Column(Integer, ForeignKey("chat_sessions.id"), nullable=False)
    role            = Column(String(20), nullable=False)
    content         = Column(Text, nullable=False)
    sources         = Column(JSON, default=list)
    tokens_used     = Column(Integer, nullable=True)
    response_time_ms= Column(Integer, nullable=True)
    feedback        = Column(String(10), nullable=True)
    created_at      = Column(DateTime(timezone=True), server_default=func.now())

    session = relationship("ChatSession", back_populates="messages")


class WebSource(Base):
    __tablename__ = "web_sources"

    id           = Column(Integer, primary_key=True, index=True)
    owner_id     = Column(Integer, ForeignKey("users.id"), nullable=False)
    url          = Column(String(2000), nullable=False)
    domain       = Column(String(500), nullable=True)
    title        = Column(String(500), nullable=True)
    description  = Column(Text, nullable=True)
    crawl_depth  = Column(Integer, default=1)
    max_pages    = Column(Integer, default=20)
    pages_crawled= Column(Integer, default=0)
    status       = Column(String(20), default="pending")
    error        = Column(Text, nullable=True)
    is_indexed            = Column(Boolean, default=False)
    tags                  = Column(JSON, default=list)
    recrawl_interval_hours= Column(Integer, nullable=True)   # None = manual only
    last_crawled_at       = Column(DateTime(timezone=True), nullable=True)
    created_at            = Column(DateTime(timezone=True), server_default=func.now())
    updated_at            = Column(DateTime(timezone=True), onupdate=func.now())

    owner = relationship("User", backref="web_sources")
    pages = relationship("WebPage", back_populates="source", cascade="all, delete-orphan")


class WebPage(Base):
    __tablename__ = "web_pages"

    id          = Column(Integer, primary_key=True, index=True)
    source_id   = Column(Integer, ForeignKey("web_sources.id"), nullable=False)
    url         = Column(String(2000), nullable=False)
    title       = Column(String(500), nullable=True)
    content     = Column(Text, nullable=True)
    word_count  = Column(Integer, default=0)
    is_indexed  = Column(Boolean, default=False)
    http_status = Column(Integer, nullable=True)
    crawled_at  = Column(DateTime(timezone=True), server_default=func.now())

    source = relationship("WebSource", back_populates="pages")


class CloudSource(Base):
    __tablename__ = "cloud_sources"

    id              = Column(Integer, primary_key=True, index=True)
    owner_id        = Column(Integer, ForeignKey("users.id"), nullable=False)
    provider        = Column(String(50), nullable=False)  # s3, gdrive, dropbox
    name            = Column(String(200), nullable=False)
    connection_uri  = Column(String(1000), nullable=False)  # s3://bucket/path or gdrive folder ID
    credentials     = Column(JSON, nullable=True) # Access keys or OAuth tokens
    sync_frequency  = Column(String(50), default="manual") # manual, daily, hourly
    status          = Column(String(20), default="pending") # pending, syncing, error, idle
    error           = Column(Text, nullable=True)
    files_synced    = Column(Integer, default=0)
    created_at      = Column(DateTime(timezone=True), server_default=func.now())
    last_sync_at    = Column(DateTime(timezone=True), nullable=True)

    owner = relationship("User", backref="cloud_sources")
    files = relationship("CloudFile", back_populates="source", cascade="all, delete-orphan")


class CloudFile(Base):
    __tablename__ = "cloud_files"

    id               = Column(Integer, primary_key=True, index=True)
    source_id        = Column(Integer, ForeignKey("cloud_sources.id"), nullable=False)
    document_id      = Column(Integer, ForeignKey("documents.id"), nullable=True) # Linked local document
    cloud_file_id    = Column(String(500), nullable=False) # ID in the cloud (e.g., s3 key, drive file id)
    filename         = Column(String(500), nullable=False)
    file_size        = Column(Integer, nullable=True)
    mime_type        = Column(String(100), nullable=True)
    cloud_updated_at = Column(DateTime(timezone=True), nullable=True)
    synced_at        = Column(DateTime(timezone=True), server_default=func.now())

    source   = relationship("CloudSource", back_populates="files")
    document = relationship("Document")


# ── Document Versioning ───────────────────────────────────────────────────────

class DocumentVersion(Base):
    __tablename__ = "document_versions"

    id            = Column(Integer, primary_key=True, index=True)
    document_id   = Column(Integer, ForeignKey("documents.id", ondelete="CASCADE"), nullable=False)
    version_number= Column(Integer, nullable=False)
    filename      = Column(String(500), nullable=False)
    file_path     = Column(String(1000), nullable=False)
    file_size     = Column(Integer, nullable=True)
    page_count    = Column(Integer, nullable=True)
    chunk_count   = Column(Integer, nullable=True)
    index_status  = Column(String(20), default="indexed")
    created_by    = Column(Integer, ForeignKey("users.id"), nullable=True)
    created_at    = Column(DateTime(timezone=True), server_default=func.now())

    document = relationship("Document", back_populates="versions")
    creator  = relationship("User", foreign_keys=[created_by])


# ── Per-document Access Control ───────────────────────────────────────────────

class DocumentAccess(Base):
    __tablename__ = "document_access"
    __table_args__ = (UniqueConstraint("document_id", "user_id", name="uq_doc_access"),)

    id          = Column(Integer, primary_key=True, index=True)
    document_id = Column(Integer, ForeignKey("documents.id", ondelete="CASCADE"), nullable=False)
    user_id     = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    can_read    = Column(Boolean, default=True)
    can_chat    = Column(Boolean, default=True)
    granted_by  = Column(Integer, ForeignKey("users.id"), nullable=True)
    created_at  = Column(DateTime(timezone=True), server_default=func.now())

    document = relationship("Document", back_populates="access_grants")
    user     = relationship("User", foreign_keys=[user_id])
    granter  = relationship("User", foreign_keys=[granted_by])


# ── Knowledge Gap Tracking ────────────────────────────────────────────────────

class KnowledgeGap(Base):
    __tablename__ = "knowledge_gaps"

    id            = Column(Integer, primary_key=True, index=True)
    query         = Column(Text, nullable=False)
    user_id       = Column(Integer, ForeignKey("users.id"), nullable=True)
    division_id   = Column(Integer, ForeignKey("divisions.id"), nullable=True)
    max_score     = Column(Float, nullable=True)        # highest relevance score returned
    result_count  = Column(Integer, default=0)          # how many chunks matched
    is_resolved   = Column(Boolean, default=False)
    resolution_note = Column(Text, nullable=True)
    created_at    = Column(DateTime(timezone=True), server_default=func.now())

    user     = relationship("User", foreign_keys=[user_id])
    division = relationship("Division", foreign_keys=[division_id])
