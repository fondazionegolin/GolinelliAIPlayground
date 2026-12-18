"""Drafts and delivery ledger for changelog emails."""

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = '157_update_mails'
down_revision = '156_coding_site_data'
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        'update_mails',
        sa.Column('id', postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column('tenant_id', postgresql.UUID(as_uuid=True), sa.ForeignKey('tenants.id', ondelete='CASCADE'), nullable=False),
        sa.Column('release_id', postgresql.UUID(as_uuid=True), sa.ForeignKey('platform_changelog_releases.id', ondelete='SET NULL')),
        sa.Column('subject', sa.String(200), nullable=False),
        sa.Column('body_html', sa.Text(), nullable=False),
        sa.Column('images', postgresql.JSONB(), nullable=False, server_default='[]'),
        sa.Column('excluded_ids', postgresql.JSONB(), nullable=False, server_default='[]'),
        sa.Column('revision', sa.Integer(), nullable=False, server_default='1'),
        sa.Column('edited', sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column('approved_by', postgresql.UUID(as_uuid=True), sa.ForeignKey('users.id', ondelete='SET NULL')),
        sa.Column('approved_at', sa.DateTime(timezone=True)),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column('updated_at', sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint('release_id', name='uq_update_mail_release'),
    )
    op.create_index('ix_update_mails_tenant_id', 'update_mails', ['tenant_id'])
    op.create_table(
        'update_mail_deliveries',
        sa.Column('id', postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column('mail_id', postgresql.UUID(as_uuid=True), sa.ForeignKey('update_mails.id', ondelete='CASCADE'), nullable=False),
        sa.Column('recipient_id', postgresql.UUID(as_uuid=True), sa.ForeignKey('users.id', ondelete='SET NULL')),
        sa.Column('email', sa.String(320), nullable=False),
        sa.Column('state', sa.String(16), nullable=False, server_default='queued'),
        sa.Column('error', sa.Text()),
        sa.Column('updated_at', sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint('mail_id', 'email', name='uq_update_mail_delivery_email'),
    )
    op.create_index('ix_update_mail_deliveries_mail_id', 'update_mail_deliveries', ['mail_id'])
    op.create_index('ix_update_mail_deliveries_state', 'update_mail_deliveries', ['state'])


def downgrade():
    op.drop_table('update_mail_deliveries')
    op.drop_table('update_mails')
