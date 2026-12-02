"""Authenticated writing («Scrittura autenticata»): a document draft written only at the keyboard, with paste and
AI tools blocked, whose keystroke-level log (timings, deletions, focus losses, blocked insertions) is stored
server-side and turned into metrics. Sealing freezes the text and fingerprints text + log."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import UUID

revision = "148_authenticated_writing"
down_revision = "147_teacher_conv_teacherbot"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("document_drafts", sa.Column("authenticated", sa.Boolean(), nullable=False, server_default=sa.false()))
    op.add_column("document_drafts", sa.Column("sealed_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("document_drafts", sa.Column("seal_json", sa.Text(), nullable=True))
    op.create_table(
        "authenticated_writing_batches",
        sa.Column("id", UUID(as_uuid=True), primary_key=True),
        sa.Column("draft_id", UUID(as_uuid=True), sa.ForeignKey("document_drafts.id", ondelete="CASCADE"), nullable=False),
        sa.Column("seq", sa.Integer(), nullable=False),
        sa.Column("writer_session", sa.String(64), nullable=False),
        sa.Column("client_seq", sa.Integer(), nullable=False),
        sa.Column("events_json", sa.Text(), nullable=False),
        sa.Column("text_len", sa.Integer(), nullable=False),
        sa.Column("digest", sa.String(64), nullable=False),
        sa.Column("received_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.UniqueConstraint("draft_id", "seq", name="uq_authw_batch_seq"),
        sa.UniqueConstraint("draft_id", "writer_session", "client_seq", name="uq_authw_batch_client"),
    )
    op.create_index("ix_authw_batches_draft", "authenticated_writing_batches", ["draft_id", "seq"])


def downgrade():
    op.drop_index("ix_authw_batches_draft", table_name="authenticated_writing_batches")
    op.drop_table("authenticated_writing_batches")
    op.drop_column("document_drafts", "seal_json")
    op.drop_column("document_drafts", "sealed_at")
    op.drop_column("document_drafts", "authenticated")
