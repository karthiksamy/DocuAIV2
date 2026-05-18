from sqlalchemy import Column, Integer, String, Boolean, DateTime, Text, ForeignKey, JSON
from sqlalchemy.orm import relationship
from sqlalchemy.sql import func

from app.core.database import Base


class KBArticle(Base):
    __tablename__ = "kb_articles"

    id                = Column(Integer, primary_key=True, index=True)
    question          = Column(Text, nullable=False)
    answer            = Column(Text, nullable=False)
    tags              = Column(JSON, default=list)
    division_id       = Column(Integer, ForeignKey("divisions.id", ondelete="SET NULL"), nullable=True)
    source_session_id = Column(Integer, ForeignKey("chat_sessions.id", ondelete="SET NULL"), nullable=True)
    is_active         = Column(Boolean, default=True)
    view_count        = Column(Integer, default=0)
    created_by        = Column(Integer, ForeignKey("users.id"), nullable=False)
    created_at        = Column(DateTime(timezone=True), server_default=func.now())
    updated_at        = Column(DateTime(timezone=True), onupdate=func.now())

    creator = relationship("User", foreign_keys=[created_by])
