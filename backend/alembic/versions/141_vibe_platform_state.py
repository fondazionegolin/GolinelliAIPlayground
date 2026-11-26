"""Private state for the legacy Vibe Platform data bridge."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB, UUID

revision = "141_vibe_platform_state"
down_revision = "140_vibe_platforms"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "vibe_platform_state",
        sa.Column("platform_id", UUID(as_uuid=True), sa.ForeignKey("vibe_platforms.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("actor_key", sa.String(48), primary_key=True),
        sa.Column("key", sa.String(200), primary_key=True),
        sa.Column("value_json", JSONB(), nullable=False),
        sa.Column("size_bytes", sa.Integer(), nullable=False),
    )


def downgrade():
    op.drop_table("vibe_platform_state")
