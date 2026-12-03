"""Writing tasks: a «tema» assigned by the teacher and written in «Scrittura autenticata».

New task type ``writing``; ``document_drafts.task_id`` links the student's authenticated draft to the task, so
sealing the draft hands the task in."""
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import UUID
from alembic import op

revision = "150_writing_tasks"
down_revision = "149_presentation_themes"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("ALTER TYPE tasktype ADD VALUE IF NOT EXISTS 'writing'")
    op.add_column("document_drafts", sa.Column("task_id", UUID(as_uuid=True), nullable=True))
    op.create_foreign_key("fk_document_drafts_task_id", "document_drafts", "tasks", ["task_id"], ["id"], ondelete="SET NULL")
    op.create_index("ix_document_drafts_task_id", "document_drafts", ["task_id"])


def downgrade():
    op.drop_index("ix_document_drafts_task_id", table_name="document_drafts")
    op.drop_constraint("fk_document_drafts_task_id", "document_drafts", type_="foreignkey")
    op.drop_column("document_drafts", "task_id")
    # Postgres cannot drop an enum value: 'writing' stays in tasktype.
