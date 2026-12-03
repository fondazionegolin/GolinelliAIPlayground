from sqlalchemy import Boolean, Column, Integer, String, DateTime, ForeignKey, Text, UniqueConstraint, func, false
from sqlalchemy.dialects.postgresql import UUID
import uuid

from app.core.database import Base


class AuthenticatedWritingBatch(Base):
    """One flushed chunk of the keystroke log of an authenticated draft (see services/authenticated_writing.py)."""
    __tablename__ = "authenticated_writing_batches"
    __table_args__ = (
        UniqueConstraint("draft_id", "seq", name="uq_authw_batch_seq"),
        UniqueConstraint("draft_id", "writer_session", "client_seq", name="uq_authw_batch_client"),
    )

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    draft_id = Column(UUID(as_uuid=True), ForeignKey("document_drafts.id", ondelete="CASCADE"), nullable=False, index=True)
    seq = Column(Integer, nullable=False)
    writer_session = Column(String(64), nullable=False)
    client_seq = Column(Integer, nullable=False)  # batch number within the writer session (retries reuse it)
    events_json = Column(Text, nullable=False)
    text_len = Column(Integer, nullable=False)
    digest = Column(String(64), nullable=False)
    received_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)


class DocumentDraft(Base):
    __tablename__ = "document_drafts"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    tenant_id = Column(UUID(as_uuid=True), ForeignKey("tenants.id"), nullable=False, index=True)
    session_id = Column(UUID(as_uuid=True), ForeignKey("sessions.id"), nullable=True, index=True)
    owner_teacher_id = Column(UUID(as_uuid=True), ForeignKey("users.id"), nullable=True, index=True)
    owner_student_id = Column(UUID(as_uuid=True), ForeignKey("session_students.id"), nullable=True, index=True)
    title = Column(String, nullable=False)
    doc_type = Column(String, nullable=False)  # document | presentation
    content_json = Column(Text, nullable=False)
    # «Scrittura autenticata»: set only at creation by the dedicated endpoint, never by a client PATCH.
    authenticated = Column(Boolean, nullable=False, default=False, server_default=false())
    sealed_at = Column(DateTime(timezone=True), nullable=True)
    seal_json = Column(Text, nullable=True)
    # Writing task this authenticated draft answers: sealing it hands the task in (one draft per student and task).
    task_id = Column(UUID(as_uuid=True), ForeignKey("tasks.id", ondelete="SET NULL"), nullable=True, index=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False)


class DocumentDraftVersion(Base):
    __tablename__ = "document_draft_versions"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    draft_id = Column(UUID(as_uuid=True), ForeignKey("document_drafts.id", ondelete="CASCADE"), nullable=False, index=True)
    owner_teacher_id = Column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    title = Column(String, nullable=False)
    doc_type = Column(String, nullable=False)
    content_json = Column(Text, nullable=False)
    label = Column(String, nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False, index=True)
