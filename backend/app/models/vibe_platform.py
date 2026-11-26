"""Managed publications of Vibe Lab projects."""
import uuid

from sqlalchemy import Boolean, Column, DateTime, ForeignKey, Index, Integer, String, UniqueConstraint, func
from sqlalchemy.dialects.postgresql import JSONB, UUID

from app.core.database import Base


class VibePlatform(Base):
    __tablename__ = "vibe_platforms"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    project_id = Column(UUID(as_uuid=True), ForeignKey("coding_projects.id", ondelete="CASCADE"), nullable=False, unique=True)
    version_id = Column(UUID(as_uuid=True), ForeignKey("coding_versions.id", ondelete="SET NULL"), nullable=True)
    tenant_id = Column(UUID(as_uuid=True), ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False)
    session_id = Column(UUID(as_uuid=True), ForeignKey("sessions.id", ondelete="CASCADE"), nullable=False)
    owner_user_id = Column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    title = Column(String(255), nullable=False)
    active = Column(Boolean, nullable=False, server_default="true")
    session_access = Column(Boolean, nullable=False, server_default="true")
    revision = Column(Integer, nullable=False, server_default="1")
    schema_json = Column(JSONB, nullable=False)
    bundle_json = Column(JSONB, nullable=False)
    # Teacher back-end (Admin.tsx), served only to managers; null = generic data panel only.
    admin_bundle_json = Column(JSONB, nullable=True)
    created_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())


class VibePlatformMember(Base):
    __tablename__ = "vibe_platform_members"

    platform_id = Column(UUID(as_uuid=True), ForeignKey("vibe_platforms.id", ondelete="CASCADE"), primary_key=True)
    actor_key = Column(String(48), primary_key=True)
    role = Column(String(16), nullable=False)
    label = Column(String(255), nullable=False)


class VibePlatformRecord(Base):
    __tablename__ = "vibe_platform_records"
    __table_args__ = (Index("ix_vibe_platform_records_collection", "platform_id", "collection_key", "created_at"),)

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    platform_id = Column(UUID(as_uuid=True), ForeignKey("vibe_platforms.id", ondelete="CASCADE"), nullable=False)
    collection_key = Column(String(48), nullable=False)
    actor_key = Column(String(48), nullable=False)
    values_json = Column(JSONB, nullable=False)
    published_json = Column(JSONB(none_as_null=True), nullable=True)
    created_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    updated_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now())


class VibePlatformAsset(Base):
    __tablename__ = "vibe_platform_assets"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    platform_id = Column(UUID(as_uuid=True), ForeignKey("vibe_platforms.id", ondelete="CASCADE"), nullable=False, index=True)
    actor_key = Column(String(48), nullable=False)
    name = Column(String(255), nullable=False)
    media_type = Column(String(64), nullable=False)
    size_bytes = Column(Integer, nullable=False)


class VibePlatformState(Base):
    """Private compatibility storage for published apps using the original data bridge."""

    __tablename__ = "vibe_platform_state"

    platform_id = Column(UUID(as_uuid=True), ForeignKey("vibe_platforms.id", ondelete="CASCADE"), primary_key=True)
    actor_key = Column(String(48), primary_key=True)
    key = Column(String(200), primary_key=True)
    value_json = Column(JSONB, nullable=False)
    size_bytes = Column(Integer, nullable=False)


class VibePlatformEvent(Base):
    __tablename__ = "vibe_platform_events"
    __table_args__ = (
        Index("ix_vibe_platform_events_activity", "platform_id", "created_at", "id"),
        UniqueConstraint("platform_id", "actor_key", "request_id", name="uq_vibe_platform_event_request"),
    )

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    platform_id = Column(UUID(as_uuid=True), ForeignKey("vibe_platforms.id", ondelete="CASCADE"), nullable=False)
    actor_key = Column(String(48), nullable=False)
    actor_label = Column(String(255), nullable=False)
    role = Column(String(16), nullable=False)
    action = Column(String(64), nullable=False)
    source = Column(String(12), nullable=False)
    object_key = Column(String(48), nullable=True)
    object_id = Column(UUID(as_uuid=True), nullable=True)
    request_id = Column(UUID(as_uuid=True), nullable=True)
    details_json = Column(JSONB, nullable=False, server_default="{}")
    revision = Column(Integer, nullable=False)
    created_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
