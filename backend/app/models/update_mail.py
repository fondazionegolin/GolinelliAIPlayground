import uuid

from sqlalchemy import Boolean, Column, DateTime, ForeignKey, Integer, String, Text, UniqueConstraint, func
from sqlalchemy.dialects.postgresql import JSONB, UUID

from app.core.database import Base


class UpdateMail(Base):
    __tablename__ = 'update_mails'
    __table_args__ = (UniqueConstraint('release_id', name='uq_update_mail_release'),)

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    tenant_id = Column(UUID(as_uuid=True), ForeignKey('tenants.id', ondelete='CASCADE'), nullable=False, index=True)
    release_id = Column(UUID(as_uuid=True), ForeignKey('platform_changelog_releases.id', ondelete='SET NULL'))
    subject = Column(String(200), nullable=False)
    body_html = Column(Text, nullable=False)
    images = Column(JSONB, nullable=False, default=list, server_default='[]')
    excluded_ids = Column(JSONB, nullable=False, default=list, server_default='[]')
    revision = Column(Integer, nullable=False, default=1, server_default='1')
    edited = Column(Boolean, nullable=False, default=False, server_default='false')
    approved_by = Column(UUID(as_uuid=True), ForeignKey('users.id', ondelete='SET NULL'))
    approved_at = Column(DateTime(timezone=True))
    created_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    updated_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now())


class UpdateMailDelivery(Base):
    __tablename__ = 'update_mail_deliveries'
    __table_args__ = (UniqueConstraint('mail_id', 'email', name='uq_update_mail_delivery_email'),)

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    mail_id = Column(UUID(as_uuid=True), ForeignKey('update_mails.id', ondelete='CASCADE'), nullable=False, index=True)
    recipient_id = Column(UUID(as_uuid=True), ForeignKey('users.id', ondelete='SET NULL'))
    email = Column(String(320), nullable=False)
    state = Column(String(16), nullable=False, default='queued', server_default='queued', index=True)
    error = Column(Text)
    updated_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now())
