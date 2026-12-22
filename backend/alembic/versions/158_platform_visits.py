"""Platform visits: foreground presence of teachers and students, for access counts and time on platform."""

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = '158_platform_visits'
down_revision = '157_update_mails'
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        'platform_visits',
        sa.Column('id', postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column('actor_type', sa.String(16), nullable=False),
        sa.Column('user_id', postgresql.UUID(as_uuid=True), sa.ForeignKey('users.id', ondelete='CASCADE')),
        sa.Column('student_id', postgresql.UUID(as_uuid=True), sa.ForeignKey('session_students.id', ondelete='CASCADE')),
        sa.Column('tenant_id', postgresql.UUID(as_uuid=True), sa.ForeignKey('tenants.id', ondelete='CASCADE')),
        sa.Column('session_id', postgresql.UUID(as_uuid=True), sa.ForeignKey('sessions.id', ondelete='SET NULL')),
        sa.Column('started_at', sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column('last_seen_at', sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column('pings', sa.Integer(), nullable=False, server_default='1'),
    )
    op.create_index('ix_platform_visits_tenant_id', 'platform_visits', ['tenant_id'])
    op.create_index('ix_platform_visits_started_at', 'platform_visits', ['started_at'])
    op.create_index('ix_platform_visits_user_last', 'platform_visits', ['user_id', 'last_seen_at'])
    op.create_index('ix_platform_visits_student_last', 'platform_visits', ['student_id', 'last_seen_at'])


def downgrade():
    op.drop_table('platform_visits')
