from sqlalchemy import Column, Integer, String, DateTime, JSON, ForeignKey
from sqlalchemy.orm import relationship
from sqlalchemy.sql import func

from app.core.database import Base


class AuditLog(Base):
    __tablename__ = "audit_logs"

    id            = Column(Integer, primary_key=True, index=True)
    user_id       = Column(Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    username      = Column(String(100), nullable=True)   # denormalised — survives user deletion
    action        = Column(String(100), nullable=False, index=True)
    resource_type = Column(String(50),  nullable=True, index=True)  # document | chat | letter | doc_gen | …
    resource_id   = Column(Integer,     nullable=True)
    resource_name = Column(String(500), nullable=True)
    details       = Column(JSON,        nullable=True)   # extra key/value pairs per action
    ip_address    = Column(String(50),  nullable=True)
    created_at    = Column(DateTime(timezone=True), server_default=func.now(), index=True)

    user = relationship("User", foreign_keys=[user_id])
