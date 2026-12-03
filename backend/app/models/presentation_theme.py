import uuid

from sqlalchemy import Column, DateTime, ForeignKey, String, func
from sqlalchemy.dialects.postgresql import JSONB, UUID

from app.core.database import Base


class PresentationTheme(Base):
    """A full user theme for slide decks (see presentation_themes.custom_base for the spec).

    visibility: 'private' (owner only), 'colleagues' (owner + shared_user_ids), 'school' (every teacher and
    student of the tenant). Students can only keep private themes."""

    __tablename__ = "presentation_themes"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    tenant_id = Column(UUID(as_uuid=True), ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False, index=True)
    owner_user_id = Column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=True, index=True)
    owner_student_id = Column(UUID(as_uuid=True), ForeignKey("session_students.id", ondelete="CASCADE"), nullable=True, index=True)
    name = Column(String(80), nullable=False)
    spec_json = Column(JSONB, nullable=False, default=dict, server_default="{}")
    visibility = Column(String(16), nullable=False, default="private", server_default="private")
    shared_user_ids = Column(JSONB, nullable=False, default=list, server_default="[]")
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False)
