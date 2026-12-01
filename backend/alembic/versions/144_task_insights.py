"""Cached aggregated AI analysis of a task's submissions (refreshed when new submissions arrive)."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import UUID

revision = "144_task_insights"
down_revision = "143_smart_canvas_collaborator"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "task_insights",
        sa.Column("task_id", UUID(as_uuid=True), sa.ForeignKey("tasks.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("data_json", sa.Text(), nullable=False),
        sa.Column("submission_count", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("last_submitted_at", sa.DateTime(), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False, server_default=sa.func.now()),
    )


def downgrade():
    op.drop_table("task_insights")
