"""Teacher view of everything a session's students do with the generative tools, and of the published platforms' results."""
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_teacher, get_db
from app.core.permissions import teacher_can_access_session
from app.models.session import Session
from app.models.user import User
from app.models.vibe_platform import VibePlatform
from app.services import interaction_annotations, interaction_ledger, platform_results

router = APIRouter()
Db = Annotated[AsyncSession, Depends(get_db)]
Teacher = Annotated[User, Depends(get_current_teacher)]


async def _session(db: AsyncSession, teacher: User, session_id: UUID) -> Session:
    if not await teacher_can_access_session(db, teacher, session_id):
        raise HTTPException(404, "Sessione non trovata")
    session = await db.get(Session, session_id)
    if session is None:
        raise HTTPException(404, "Sessione non trovata")
    return session


@router.get("/sessions/{session_id}/interactions")
async def session_interactions(session_id: UUID, db: Db, teacher: Teacher):
    """Per student: exchanges by tool, generative calls by tool, last activity, cached annotation (stale flag)."""
    await _session(db, teacher, session_id)
    ledgers = await interaction_ledger.collect(db, session_id)
    cache = await interaction_annotations.cached(db, session_id)
    students = []
    for sid, ledger in ledgers.items():
        students.append({**ledger.summary(), "annotation": interaction_annotations.view(cache.get(sid), len(ledger.exchanges))})
    students.sort(key=lambda s: (-(s["exchanges"] + sum(s["usage"].values())), s["name"].casefold()))
    return {"totals": interaction_ledger.class_totals(ledgers), "students": students, "tools": interaction_ledger.TOOL_LABEL,
            "dimensions": interaction_annotations.DIMENSIONS}


@router.get("/sessions/{session_id}/interactions/{student_id}")
async def student_interactions(session_id: UUID, student_id: UUID, db: Db, teacher: Teacher):
    await _session(db, teacher, session_id)
    ledgers = await interaction_ledger.collect(db, session_id, [student_id])
    ledger = ledgers.get(str(student_id))
    if ledger is None:
        raise HTTPException(404, "Studente non trovato")
    cache = await interaction_annotations.cached(db, session_id)
    return {**ledger.summary(), "timeline": ledger.timeline(250),
            "annotation": interaction_annotations.view(cache.get(str(student_id)), len(ledger.exchanges))}


class AnnotateRequest(BaseModel):
    student_ids: list[UUID] | None = Field(default=None, max_length=200)
    force: bool = False


@router.post("/sessions/{session_id}/interactions/annotate")
async def annotate_interactions(session_id: UUID, body: AnnotateRequest, db: Db, teacher: Teacher):
    """On request only: annotate missing/stale students (or the given ones). Billed to the teacher."""
    session = await _session(db, teacher, session_id)
    try:
        result = await interaction_annotations.annotate(db, teacher, session, body.student_ids, force=body.force)
    except PermissionError as exc:
        raise HTTPException(402, str(exc)) from None
    return {"annotations": result}


@router.get("/sessions/{session_id}/platforms")
async def session_platforms(session_id: UUID, db: Db, teacher: Teacher):
    """Published Vibe Lab platforms of the session as evaluable activities (summary per platform)."""
    await _session(db, teacher, session_id)
    out = []
    for platform in await platform_results.session_platforms(db, session_id):
        results = await platform_results.platform_results(db, platform)
        out.append({**results["platform"], "evaluable": results["evaluable"], "totals": results["totals"]})
    return out


@router.get("/sessions/{session_id}/platforms/{platform_id}")
async def session_platform_results(session_id: UUID, platform_id: UUID, db: Db, teacher: Teacher):
    await _session(db, teacher, session_id)
    platform = (await db.execute(select(VibePlatform).where(VibePlatform.id == platform_id, VibePlatform.session_id == session_id))).scalar_one_or_none()
    if platform is None:
        raise HTTPException(404, "Piattaforma non trovata")
    return await platform_results.platform_results(db, platform)
