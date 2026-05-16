from sqlalchemy import Column, Integer, String, Text, DateTime, ForeignKey, Boolean
from sqlalchemy.orm import relationship
from sqlalchemy.sql import func
from app.core.database import Base


class DocGenHistory(Base):
    __tablename__ = "doc_gen_history"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False)
    title = Column(String(500), nullable=True)
    prompt = Column(Text, nullable=False)
    format = Column(String(20), nullable=False)  # docx | pptx | xlsx | pdf
    content = Column(Text, nullable=True)         # generated markdown
    filename = Column(String(500), nullable=True)
    is_pinned = Column(Boolean, default=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now())

    user = relationship("User", backref="doc_gen_history")
