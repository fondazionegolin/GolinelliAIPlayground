"""AI annotations of how effectively each student interacts with the platform's generative tools (generated on request)."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import UUID

revision = "145_interaction_annotations"
down_revision = "144_task_insights"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "interaction_annotations",
        sa.Column("session_id", UUID(as_uuid=True), sa.ForeignKey("sessions.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("student_id", UUID(as_uuid=True), sa.ForeignKey("session_students.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("data_json", sa.Text(), nullable=False),
        sa.Column("exchange_count", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )


def downgrade():
    op.drop_table("interaction_annotations")
