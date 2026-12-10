"""Store the live voice preferences on each bot."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "152_teacherbot_voice"
down_revision = "151_teacherbot_avatar"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("teacherbots", sa.Column("live_voice_settings", postgresql.JSONB(), nullable=True))


def downgrade():
    op.drop_column("teacherbots", "live_voice_settings")
