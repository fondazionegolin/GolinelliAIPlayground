"""Managed Vibe Lab publications, records, media, access and activity."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB, UUID

revision = "140_vibe_platforms"
down_revision = "139_coding_pull_requests"
branch_labels = None
depends_on = None


def _id():
    return sa.Column("id", UUID(as_uuid=True), primary_key=True)


def _platform_id(primary_key=False):
    return sa.Column("platform_id", UUID(as_uuid=True), sa.ForeignKey("vibe_platforms.id", ondelete="CASCADE"),
                     nullable=False, primary_key=primary_key)


def upgrade():
    op.create_table(
        "vibe_platforms", _id(),
        sa.Column("project_id", UUID(as_uuid=True), sa.ForeignKey("coding_projects.id", ondelete="CASCADE"), nullable=False, unique=True),
        sa.Column("version_id", UUID(as_uuid=True), sa.ForeignKey("coding_versions.id", ondelete="SET NULL")),
        sa.Column("tenant_id", UUID(as_uuid=True), sa.ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False),
        sa.Column("session_id", UUID(as_uuid=True), sa.ForeignKey("sessions.id", ondelete="CASCADE"), nullable=False),
        sa.Column("owner_user_id", UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL")),
        sa.Column("title", sa.String(255), nullable=False),
        sa.Column("active", sa.Boolean(), nullable=False, server_default="true"),
        sa.Column("session_access", sa.Boolean(), nullable=False, server_default="true"),
        sa.Column("revision", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("schema_json", JSONB(), nullable=False),
        sa.Column("bundle_json", JSONB(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )
    op.create_table(
        "vibe_platform_members", _platform_id(primary_key=True),
        sa.Column("actor_key", sa.String(48), primary_key=True),
        sa.Column("role", sa.String(16), nullable=False),
        sa.Column("label", sa.String(255), nullable=False),
    )
    op.create_table(
        "vibe_platform_records", _id(), _platform_id(),
        sa.Column("collection_key", sa.String(48), nullable=False),
        sa.Column("actor_key", sa.String(48), nullable=False),
        sa.Column("values_json", JSONB(), nullable=False),
        sa.Column("published_json", JSONB(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )
    op.create_index("ix_vibe_platform_records_collection", "vibe_platform_records", ["platform_id", "collection_key", "created_at"])
    op.create_table(
        "vibe_platform_assets", _id(), _platform_id(),
        sa.Column("actor_key", sa.String(48), nullable=False),
        sa.Column("name", sa.String(255), nullable=False),
        sa.Column("media_type", sa.String(64), nullable=False),
        sa.Column("size_bytes", sa.Integer(), nullable=False),
    )
    op.create_index("ix_vibe_platform_assets_platform_id", "vibe_platform_assets", ["platform_id"])
    op.create_table(
        "vibe_platform_events", _id(), _platform_id(),
        sa.Column("actor_key", sa.String(48), nullable=False),
        sa.Column("actor_label", sa.String(255), nullable=False),
        sa.Column("role", sa.String(16), nullable=False),
        sa.Column("action", sa.String(64), nullable=False),
        sa.Column("source", sa.String(12), nullable=False),
        sa.Column("object_key", sa.String(48), nullable=True),
        sa.Column("object_id", UUID(as_uuid=True), nullable=True),
        sa.Column("request_id", UUID(as_uuid=True), nullable=True),
        sa.Column("details_json", JSONB(), nullable=False, server_default="{}"),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("platform_id", "actor_key", "request_id", name="uq_vibe_platform_event_request"),
    )
    op.create_index("ix_vibe_platform_events_activity", "vibe_platform_events", ["platform_id", "created_at", "id"])


def downgrade():
    op.drop_table("vibe_platform_events")
    op.drop_table("vibe_platform_assets")
    op.drop_table("vibe_platform_records")
    op.drop_table("vibe_platform_members")
    op.drop_table("vibe_platforms")
