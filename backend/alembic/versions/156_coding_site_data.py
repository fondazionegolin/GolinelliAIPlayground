"""Persistent data, demo accounts and uploaded files for ordinary (static) Vibe Lab pages.

`coding_project_data` gains a `scope`: '' is the owner's workspace (the editor preview, as before), 'student:<id>' /
'teacher:<id>' a signed-in visitor, 'guest:<hash>' an anonymous visitor's device, 'account:<id>' a demo account created
inside the page. Demo accounts and uploaded files belong to the project.
"""

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "156_coding_site_data"
down_revision = "155_live_interaction_runs"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("coding_project_data", sa.Column("scope", sa.String(length=120), nullable=False, server_default=""))
    op.drop_constraint("uq_coding_project_data_project_key", "coding_project_data", type_="unique")
    op.create_unique_constraint("uq_coding_project_data_project_scope_key", "coding_project_data", ["project_id", "scope", "key"])

    op.create_table(
        "coding_site_accounts",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column("project_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("coding_projects.id", ondelete="CASCADE"), nullable=False),
        sa.Column("username", sa.String(length=80), nullable=False),
        sa.Column("display_name", sa.String(length=120), nullable=False, server_default=""),
        sa.Column("password_hash", sa.String(length=255), nullable=False),
        sa.Column("profile_json", postgresql.JSONB(), nullable=False, server_default=sa.text("'{}'::jsonb")),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("last_login_at", sa.DateTime(timezone=True), nullable=True),
        sa.UniqueConstraint("project_id", "username", name="uq_coding_site_accounts_project_username"),
    )
    op.create_index("ix_coding_site_accounts_project_id", "coding_site_accounts", ["project_id"])

    op.create_table(
        "coding_site_files",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column("project_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("coding_projects.id", ondelete="CASCADE"), nullable=False),
        sa.Column("scope", sa.String(length=120), nullable=False, server_default=""),
        sa.Column("name", sa.String(length=255), nullable=False),
        sa.Column("media_type", sa.String(length=100), nullable=False),
        sa.Column("size_bytes", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )
    op.create_index("ix_coding_site_files_project_scope", "coding_site_files", ["project_id", "scope"])


def downgrade():
    op.drop_index("ix_coding_site_files_project_scope", table_name="coding_site_files")
    op.drop_table("coding_site_files")
    op.drop_index("ix_coding_site_accounts_project_id", table_name="coding_site_accounts")
    op.drop_table("coding_site_accounts")
    op.execute("DELETE FROM coding_project_data WHERE scope <> ''")
    op.drop_constraint("uq_coding_project_data_project_scope_key", "coding_project_data", type_="unique")
    op.create_unique_constraint("uq_coding_project_data_project_key", "coding_project_data", ["project_id", "key"])
    op.drop_column("coding_project_data", "scope")
