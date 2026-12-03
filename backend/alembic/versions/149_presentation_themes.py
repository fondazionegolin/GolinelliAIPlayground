"""User presentation themes: full themes (palette, fonts, motif, corners, type scale, logo, preferred layouts)
created from scratch, from a deck, a PPTX, an image or a logo, private or shared with colleagues / the school."""
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql
from alembic import op

revision = "149_presentation_themes"
down_revision = "148_authenticated_writing"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "presentation_themes",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column("tenant_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False),
        sa.Column("owner_user_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=True),
        sa.Column("owner_student_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("session_students.id", ondelete="CASCADE"), nullable=True),
        sa.Column("name", sa.String(80), nullable=False),
        sa.Column("spec_json", postgresql.JSONB(), nullable=False, server_default="{}"),
        sa.Column("visibility", sa.String(16), nullable=False, server_default="private"),
        sa.Column("shared_user_ids", postgresql.JSONB(), nullable=False, server_default="[]"),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )
    for column in ("tenant_id", "owner_user_id", "owner_student_id"):
        op.create_index(f"ix_presentation_themes_{column}", "presentation_themes", [column])


def downgrade():
    op.drop_table("presentation_themes")
