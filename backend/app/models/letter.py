from sqlalchemy import Column, Integer, String, Boolean, DateTime, Text, ForeignKey
from sqlalchemy.orm import relationship
from sqlalchemy.sql import func

from app.core.database import Base


class LetterTemplate(Base):
    __tablename__ = "letter_templates"

    id          = Column(Integer, primary_key=True, index=True)
    name        = Column(String(200), nullable=False)
    category    = Column(String(100), nullable=False)
    description = Column(String(500), nullable=True)
    body        = Column(Text, nullable=False)
    is_active   = Column(Boolean, default=True)
    created_by  = Column(Integer, ForeignKey("users.id"), nullable=False)
    created_at  = Column(DateTime(timezone=True), server_default=func.now())
    updated_at  = Column(DateTime(timezone=True), onupdate=func.now())
    # Letterhead fields
    logo_left   = Column(String(500), nullable=True)   # absolute file path
    logo_center = Column(String(500), nullable=True)
    logo_right  = Column(String(500), nullable=True)
    org_header  = Column(Text, nullable=True)           # bilingual org name + address block

    creator = relationship("User", backref="letter_templates")


class LetterSession(Base):
    __tablename__ = "letter_sessions"

    id                  = Column(Integer, primary_key=True, index=True)
    user_id             = Column(Integer, ForeignKey("users.id"), nullable=False)
    title               = Column(String(500), nullable=True)
    is_active           = Column(Boolean, default=True)
    # Session-level document context — saved on first message, never re-sent by frontend
    draft_text          = Column(Text, nullable=True)
    draft_name          = Column(String(500), nullable=True)
    session_template_id = Column(Integer, ForeignKey("letter_templates.id", ondelete="SET NULL"), nullable=True)
    created_at          = Column(DateTime(timezone=True), server_default=func.now())
    updated_at          = Column(DateTime(timezone=True), onupdate=func.now())

    user     = relationship("User", backref="letter_sessions")
    messages = relationship("LetterMessage", back_populates="session", cascade="all, delete-orphan")


class LetterMessage(Base):
    __tablename__ = "letter_messages"

    id              = Column(Integer, primary_key=True, index=True)
    session_id      = Column(Integer, ForeignKey("letter_sessions.id"), nullable=False)
    role            = Column(String(20), nullable=False)  # 'user' | 'assistant'
    content         = Column(Text, nullable=False)
    attachment_name = Column(String(500), nullable=True)
    created_at      = Column(DateTime(timezone=True), server_default=func.now())

    session = relationship("LetterSession", back_populates="messages")
