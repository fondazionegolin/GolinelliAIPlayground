"""Store the appearance of the shared 3D character on teacherbots and studentbots."""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "151_teacherbot_avatar"
down_revision = "150_writing_tasks"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("teacherbots", sa.Column("avatar_style", JSONB(), nullable=True))


def downgrade():
    op.drop_column("teacherbots", "avatar_style")
