"""Cached AI annotation of a student's interactions with generative tools in a session."""
from sqlalchemy import Column, DateTime, ForeignKey, Integer, Text, func
from sqlalchemy.dialects.postgresql import UUID

from app.core.database import Base


class InteractionAnnotation(Base):
    __tablename__ = "interaction_annotations"

    session_id = Column(UUID(as_uuid=True), ForeignKey("sessions.id", ondelete="CASCADE"), primary_key=True)
    student_id = Column(UUID(as_uuid=True), ForeignKey("session_students.id", ondelete="CASCADE"), primary_key=True)
    data_json = Column(Text, nullable=False)
    exchange_count = Column(Integer, nullable=False, default=0)  # stale when the student has more exchanges than this
    created_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
