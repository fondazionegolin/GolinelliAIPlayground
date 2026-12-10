"""Store the private support assistant avatar and voice settings."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "153_support_chat_settings"
down_revision = "152_teacherbot_voice"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("users", sa.Column("support_chat_settings", postgresql.JSONB(), nullable=True))


def downgrade():
    op.drop_column("users", "support_chat_settings")
