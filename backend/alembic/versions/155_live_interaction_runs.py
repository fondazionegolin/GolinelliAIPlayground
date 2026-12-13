"""Live modules keep one object and many runs (sessions) with their own answers.

Every existing module that ever started becomes one past run holding all its answers and escape participants,
with a snapshot of its current slides. Uniqueness of answers/participants now includes the run, so the same module
can be run again in the same class session.
"""

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "155_live_interaction_runs"
down_revision = "154_agentic_dataset_cache"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "live_interaction_runs",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column("live_interaction_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("live_interactions.id", ondelete="CASCADE"), nullable=False),
        sa.Column("session_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("sessions.id", ondelete="SET NULL"), nullable=True),
        sa.Column("started_by", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("status", sa.String(), nullable=False, server_default="ACTIVE"),
        sa.Column("title", sa.String(), nullable=False),
        sa.Column("interaction_type", sa.String(), nullable=False, server_default="slides"),
        sa.Column("slides_json", postgresql.JSONB(), nullable=False, server_default=sa.text("'[]'::jsonb")),
        sa.Column("slide_timings", postgresql.JSONB(), nullable=True),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("ended_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )
    op.create_index("ix_live_interaction_runs_live_interaction_id", "live_interaction_runs", ["live_interaction_id"])
    op.create_index("ix_live_interaction_runs_session_id", "live_interaction_runs", ["session_id"])

    for table in ("live_interaction_responses", "live_escape_participants"):
        op.add_column(table, sa.Column("run_id", postgresql.UUID(as_uuid=True),
                                       sa.ForeignKey("live_interaction_runs.id", ondelete="CASCADE"), nullable=True))
        op.create_index(f"ix_{table}_run_id", table, ["run_id"])
    op.add_column("live_interactions", sa.Column("current_run_id", postgresql.UUID(as_uuid=True),
                                                 sa.ForeignKey("live_interaction_runs.id", ondelete="SET NULL"), nullable=True))

    # One past run per module that ever started or collected anything.
    op.execute("""
        INSERT INTO live_interaction_runs (id, live_interaction_id, session_id, started_by, status, title, interaction_type,
                                           slides_json, slide_timings, started_at, ended_at)
        SELECT gen_random_uuid(), li.id, li.session_id, li.created_by,
               CASE WHEN li.status = 'ACTIVE' THEN 'ACTIVE' ELSE 'CLOSED' END,
               li.title, li.interaction_type, COALESCE(li.slides_json, '[]'::jsonb), li.slide_timings,
               COALESCE(li.started_at, li.created_at), li.ended_at
        FROM live_interactions li
        WHERE li.started_at IS NOT NULL
           OR EXISTS (SELECT 1 FROM live_interaction_responses r WHERE r.live_interaction_id = li.id)
           OR (li.status <> 'DRAFT' AND EXISTS (SELECT 1 FROM live_escape_participants p WHERE p.live_interaction_id = li.id))
    """)
    op.execute("""
        UPDATE live_interactions li SET current_run_id = r.id
        FROM live_interaction_runs r WHERE r.live_interaction_id = li.id
    """)
    op.execute("""
        UPDATE live_interaction_responses x SET run_id = li.current_run_id
        FROM live_interactions li WHERE x.live_interaction_id = li.id AND li.current_run_id IS NOT NULL
    """)
    # Lobby participants of a module still in DRAFT keep run_id NULL: they join its first run at «Via».
    op.execute("""
        UPDATE live_escape_participants x SET run_id = li.current_run_id
        FROM live_interactions li
        WHERE x.live_interaction_id = li.id AND li.current_run_id IS NOT NULL AND li.status <> 'DRAFT'
    """)

    op.drop_constraint("uq_live_response", "live_interaction_responses", type_="unique")
    op.create_unique_constraint("uq_live_response", "live_interaction_responses",
                                ["live_interaction_id", "run_id", "slide_index", "student_id"])
    op.drop_constraint("uq_live_escape_participant", "live_escape_participants", type_="unique")
    op.create_unique_constraint("uq_live_escape_participant", "live_escape_participants",
                                ["live_interaction_id", "run_id", "student_id"])


def downgrade():
    op.drop_constraint("uq_live_escape_participant", "live_escape_participants", type_="unique")
    op.create_unique_constraint("uq_live_escape_participant", "live_escape_participants", ["live_interaction_id", "student_id"])
    op.drop_constraint("uq_live_response", "live_interaction_responses", type_="unique")
    op.create_unique_constraint("uq_live_response", "live_interaction_responses", ["live_interaction_id", "slide_index", "student_id"])
    op.drop_column("live_interactions", "current_run_id")
    for table in ("live_interaction_responses", "live_escape_participants"):
        op.drop_index(f"ix_{table}_run_id", table_name=table)
        op.drop_column(table, "run_id")
    op.drop_table("live_interaction_runs")
