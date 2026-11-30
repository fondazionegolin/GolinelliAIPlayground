"""Smart canvas teacher collaborator (boards opened from a Vibe Lab platform)."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import UUID

revision = "143_smart_canvas_collaborator"
down_revision = "142_vibe_platform_admin"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("smart_canvases", sa.Column("collaborator_user_id", UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True))


def downgrade():
    op.drop_column("smart_canvases", "collaborator_user_id")
