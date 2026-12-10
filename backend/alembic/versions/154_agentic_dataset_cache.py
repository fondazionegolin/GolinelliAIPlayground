"""Persist the last generated dataset for each workflow node."""

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "154_agentic_dataset_cache"
down_revision = "153_support_chat_settings"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "agentic_dataset_cache",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column("workflow_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("agentic_workflows.id", ondelete="CASCADE"), nullable=False),
        sa.Column("node_instance_id", sa.String(160), nullable=False),
        sa.Column("definition_hash", sa.String(64), nullable=False),
        sa.Column("output_json", postgresql.JSONB(), nullable=False),
        sa.UniqueConstraint("workflow_id", "node_instance_id", name="uq_agentic_dataset_cache_node"),
    )
    op.create_index("ix_agentic_dataset_cache_workflow_id", "agentic_dataset_cache", ["workflow_id"])


def downgrade():
    op.drop_table("agentic_dataset_cache")
