"""Teacher support chats can run with an activated teacherbot (persona + knowledge base) while keeping every
support-chat capability: the bot is a column, agent_mode stays the support-chat mode."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import UUID

revision = "147_teacher_conv_teacherbot"
down_revision = "146_coding_source_shares"
branch_labels = None
depends_on = None


def upgrade():
    # No FK: a deleted bot must not delete or silently relabel the teacher's chat history.
    op.add_column("teacher_conversations", sa.Column("teacherbot_id", UUID(as_uuid=True), nullable=True))
    op.create_index("ix_teacher_conversations_teacherbot_id", "teacher_conversations", ["teacherbot_id"])
    # Chats created by the first version (agent_mode = "teacherbot:<uuid>") become regular chats with the bot set.
    op.execute(
        """
        UPDATE teacher_conversations
        SET teacherbot_id = CAST(substring(agent_mode FROM 12) AS uuid), agent_mode = 'default'
        WHERE agent_mode ~ '^teacherbot:[0-9a-fA-F-]{36}$'
        """
    )


def downgrade():
    op.execute(
        "UPDATE teacher_conversations SET agent_mode = 'teacherbot:' || teacherbot_id::text WHERE teacherbot_id IS NOT NULL"
    )
    op.drop_index("ix_teacher_conversations_teacherbot_id", table_name="teacher_conversations")
    op.drop_column("teacher_conversations", "teacherbot_id")
