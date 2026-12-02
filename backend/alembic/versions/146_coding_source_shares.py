"""Public source-code links of Vibe Lab projects (clone a project into another instance, e.g. dev → production)."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import UUID

revision = "146_coding_source_shares"
down_revision = "145_interaction_annotations"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "coding_source_shares",
        sa.Column("id", UUID(as_uuid=True), primary_key=True),
        sa.Column("project_id", UUID(as_uuid=True), sa.ForeignKey("coding_projects.id", ondelete="CASCADE"), nullable=False, unique=True),
        sa.Column("version_id", UUID(as_uuid=True), sa.ForeignKey("coding_versions.id", ondelete="SET NULL"), nullable=True),
        sa.Column("token", sa.String(64), nullable=False, unique=True),
        sa.Column("enabled", sa.Boolean(), nullable=False, server_default="true"),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )


def downgrade():
    op.drop_table("coding_source_shares")
