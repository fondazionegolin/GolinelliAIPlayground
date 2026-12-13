"""Runs (sessions) of a Live module.

A module is edited once and run many times, in the same or in different class sessions, one run at a time. The live
state (current slide, timings, status) stays on the module while a run is in progress; each run keeps its own answers
and escape participants (`run_id`) and a snapshot of the slides it was played with.
"""
from __future__ import annotations

import copy
from datetime import datetime, timezone
from types import SimpleNamespace
from typing import Any, Optional
from uuid import UUID

from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.live_interaction import LiveEscapeParticipant, LiveInteraction, LiveInteractionResponse, LiveInteractionRun


def runtime_run_id(li: LiveInteraction) -> Optional[UUID]:
    """The run students act in now: the current run while it is active or just closed; None in the lobby/draft."""
    return li.current_run_id if li.status in ("ACTIVE", "CLOSED") else None


def run_clause(column, li: LiveInteraction):
    """Filter answers/participants of the run students act in now (lobby participants have no run yet)."""
    run_id = runtime_run_id(li)
    return column == run_id if run_id else column.is_(None)


async def start_run(db: AsyncSession, li: LiveInteraction, session_id: UUID, teacher_id: UUID, now: datetime) -> LiveInteractionRun:
    run = LiveInteractionRun(
        live_interaction_id=li.id, session_id=session_id, started_by=teacher_id, status="ACTIVE",
        title=li.title, interaction_type=li.interaction_type, slides_json=copy.deepcopy(li.slides_json or []),
        slide_timings={"0": now.isoformat()}, started_at=now,
    )
    db.add(run)
    await db.flush()
    li.current_run_id = run.id
    if li.interaction_type == "escape_room":
        # Students waiting in the lobby join this run.
        await db.execute(
            update(LiveEscapeParticipant)
            .where(LiveEscapeParticipant.live_interaction_id == li.id, LiveEscapeParticipant.run_id.is_(None))
            .values(run_id=run.id)
        )
    return run


async def close_run(db: AsyncSession, li: LiveInteraction) -> None:
    if not li.current_run_id:
        return
    run = await db.get(LiveInteractionRun, li.current_run_id)
    if run and run.status != "CLOSED":
        run.status = "CLOSED"
        run.ended_at = li.ended_at or datetime.now(timezone.utc)
        run.slide_timings = li.slide_timings


async def sync_timings(db: AsyncSession, li: LiveInteraction) -> None:
    """Keep the active run's slide timings in step with the module (response times in the report)."""
    if li.current_run_id and li.status == "ACTIVE":
        run = await db.get(LiveInteractionRun, li.current_run_id)
        if run:
            run.slide_timings = li.slide_timings


async def resolve(db: AsyncSession, li: LiveInteraction, run_id: Optional[UUID]) -> Optional[LiveInteractionRun]:
    """The requested run of this module, else its current/latest one (None if it never ran)."""
    if run_id:
        run = await db.get(LiveInteractionRun, run_id)
        return run if run and run.live_interaction_id == li.id else None
    if li.current_run_id:
        return await db.get(LiveInteractionRun, li.current_run_id)
    return (await db.execute(
        select(LiveInteractionRun).where(LiveInteractionRun.live_interaction_id == li.id)
        .order_by(LiveInteractionRun.started_at.desc()).limit(1)
    )).scalar_one_or_none()


def view(li: LiveInteraction, run: Optional[LiveInteractionRun]) -> Any:
    """The module as it was in `run` (slides, session, timings): what reports read. Without a run, the module itself."""
    if run is None:
        return SimpleNamespace(**{c: getattr(li, c) for c in (
            "id", "session_id", "created_by", "title", "interaction_type", "slides_json", "slide_timings",
            "status", "started_at", "ended_at", "created_at")}, run_id=None)
    return SimpleNamespace(
        id=li.id, session_id=run.session_id or li.session_id, created_by=li.created_by, title=run.title,
        interaction_type=run.interaction_type, slides_json=run.slides_json or [], slide_timings=run.slide_timings,
        status=run.status, started_at=run.started_at, ended_at=run.ended_at, created_at=li.created_at, run_id=run.id,
    )


async def list_runs(db: AsyncSession, li: LiveInteraction) -> list[dict[str, Any]]:
    from app.models.session import Class, Session
    runs = (await db.execute(
        select(LiveInteractionRun, Session.title, Class.name)
        .outerjoin(Session, Session.id == LiveInteractionRun.session_id)
        .outerjoin(Class, Class.id == Session.class_id)
        .where(LiveInteractionRun.live_interaction_id == li.id)
        .order_by(LiveInteractionRun.started_at.desc())
    )).all()
    if not runs:
        return []
    ids = [run.id for run, _, _ in runs]
    answers = dict((await db.execute(
        select(LiveInteractionResponse.run_id, func.count(func.distinct(LiveInteractionResponse.student_id)))
        .where(LiveInteractionResponse.run_id.in_(ids)).group_by(LiveInteractionResponse.run_id)
    )).all())
    escapers = dict((await db.execute(
        select(LiveEscapeParticipant.run_id, func.count())
        .where(LiveEscapeParticipant.run_id.in_(ids)).group_by(LiveEscapeParticipant.run_id)
    )).all())
    return [{
        "id": str(run.id),
        "session_id": str(run.session_id) if run.session_id else None,
        "session_title": session_title,
        "class_name": class_name,
        "status": run.status,
        "title": run.title,
        "slides_count": len(run.slides_json or []),
        "participants": escapers.get(run.id, 0) if run.interaction_type == "escape_room" else answers.get(run.id, 0),
        "started_at": run.started_at.isoformat() if run.started_at else None,
        "ended_at": run.ended_at.isoformat() if run.ended_at else None,
        "edited_since": (run.slides_json or []) != (li.slides_json or []),
    } for run, session_title, class_name in runs]


async def run_counts(db: AsyncSession, ids: list[UUID]) -> dict[UUID, tuple[int, Optional[datetime]]]:
    """Module id -> (number of runs, last start) for the library cards."""
    if not ids:
        return {}
    rows = (await db.execute(
        select(LiveInteractionRun.live_interaction_id, func.count(), func.max(LiveInteractionRun.started_at))
        .where(LiveInteractionRun.live_interaction_id.in_(ids))
        .group_by(LiveInteractionRun.live_interaction_id)
    )).all()
    return {row[0]: (row[1], row[2]) for row in rows}


async def describe(db: AsyncSession, li: LiveInteraction) -> list[str]:
    """One line per run, for the support chatbot."""
    lines = []
    for run in await list_runs(db, li):
        where = " · ".join(filter(None, [run["class_name"], run["session_title"]])) or "sessione rimossa"
        when = (run["started_at"] or "")[:16].replace("T", " ")
        lines.append(f"{when} · {where} · {run['status']} · {run['participants']} partecipanti"
                     + (" · slide modificate dopo questa sessione" if run["edited_since"] else "") + f" (id {run['id']})")
    return lines
