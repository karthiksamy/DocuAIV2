from sqlalchemy import Column, Integer, String, DateTime, Text, ForeignKey, JSON
from sqlalchemy.orm import relationship
from sqlalchemy.sql import func

from app.core.database import Base


class ExcelDataset(Base):
    __tablename__ = "excel_datasets"

    id                = Column(Integer, primary_key=True, index=True)
    owner_id          = Column(Integer, ForeignKey("users.id"), nullable=False)
    division_id       = Column(Integer, ForeignKey("divisions.id"), nullable=True)
    original_filename = Column(String(500), nullable=False)
    file_path         = Column(String(1000), nullable=False)
    file_size         = Column(Integer, nullable=True)
    sheet_count       = Column(Integer, default=0)
    description       = Column(Text, nullable=True)
    tags              = Column(JSON, default=list)
    created_at        = Column(DateTime(timezone=True), server_default=func.now())
    updated_at        = Column(DateTime(timezone=True), onupdate=func.now())

    owner    = relationship("User", foreign_keys=[owner_id])
    division = relationship("Division", foreign_keys=[division_id])
    sheets   = relationship("ExcelSheet", back_populates="dataset", cascade="all, delete-orphan")


class ExcelSheet(Base):
    __tablename__ = "excel_sheets"

    id          = Column(Integer, primary_key=True, index=True)
    dataset_id  = Column(Integer, ForeignKey("excel_datasets.id", ondelete="CASCADE"), nullable=False)
    sheet_name  = Column(String(200), nullable=False)
    row_count   = Column(Integer, default=0)
    col_count   = Column(Integer, default=0)
    headers     = Column(JSON, default=list)   # [{name, dtype}, ...]
    stats       = Column(JSON, default=dict)   # {col_name: {count, mean, ...}}
    sample_data = Column(JSON, default=list)   # first 200 rows as list of dicts
    parse_error = Column(Text, nullable=True)
    created_at  = Column(DateTime(timezone=True), server_default=func.now())

    dataset = relationship("ExcelDataset", back_populates="sheets")


class ValidationRule(Base):
    __tablename__ = "validation_rules"

    id          = Column(Integer, primary_key=True, index=True)
    dataset_id  = Column(Integer, ForeignKey("excel_datasets.id", ondelete="CASCADE"), nullable=False)
    sheet_name  = Column(String(200), nullable=False)
    column_name = Column(String(500), nullable=False)
    rule_type   = Column(String(50),  nullable=False)   # not_null | min_value | max_value | allowed_values | regex | unique | date_range
    params      = Column(JSON, default=dict)             # {threshold, values, pattern, start, end}
    created_at  = Column(DateTime(timezone=True), server_default=func.now())

    dataset = relationship("ExcelDataset")
