import uuid

from sqlalchemy import Column, DateTime, ForeignKey, Index, Integer, String, func
from sqlalchemy.dialects.postgresql import UUID

from app.core.database import Base


class PlatformVisit(Base):
    """One continuous stay on the platform of a teacher or a student, built from foreground presence pings.

    A ping extends the actor's latest visit while the gap stays under ``VISIT_GAP`` (see ``services/platform_presence``);
    a longer silence opens a new visit. Visits are the «accessi» of the research report, and ``last_seen_at - started_at``
    is the time spent with the platform open and visible.
    """
    __tablename__ = 'platform_visits'
    __table_args__ = (
        Index('ix_platform_visits_user_last', 'user_id', 'last_seen_at'),
        Index('ix_platform_visits_student_last', 'student_id', 'last_seen_at'),
    )

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    actor_type = Column(String(16), nullable=False)  # teacher | student | admin
    user_id = Column(UUID(as_uuid=True), ForeignKey('users.id', ondelete='CASCADE'), nullable=True)
    student_id = Column(UUID(as_uuid=True), ForeignKey('session_students.id', ondelete='CASCADE'), nullable=True)
    tenant_id = Column(UUID(as_uuid=True), ForeignKey('tenants.id', ondelete='CASCADE'), nullable=True, index=True)
    session_id = Column(UUID(as_uuid=True), ForeignKey('sessions.id', ondelete='SET NULL'), nullable=True)
    started_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now(), index=True)
    last_seen_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    pings = Column(Integer, nullable=False, default=1, server_default='1')
