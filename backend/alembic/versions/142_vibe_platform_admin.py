"""Teacher back-end bundle of a managed Vibe Lab platform."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB

revision = "142_vibe_platform_admin"
down_revision = "141_vibe_platform_state"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("vibe_platforms", sa.Column("admin_bundle_json", JSONB(), nullable=True))


def downgrade():
    op.drop_column("vibe_platforms", "admin_bundle_json")
