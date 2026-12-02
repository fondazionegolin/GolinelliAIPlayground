"""Scrittura autenticata: create authenticated drafts, receive the keystroke log, report metrics, seal.

Student and teacher routes share the same logic; teachers also read the reports of their session's students.
"""
from __future__ import annotations

import json
from datetime import datetime, timezone
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select, func
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_student, get_current_teacher, get_db
from app.core.permissions import teacher_can_access_session
from app.models.document_draft import AuthenticatedWritingBatch, DocumentDraft
from app.models.session import SessionStudent
from app.models.user import User
from app.services import authenticated_writing as aw

router = APIRouter()
Db = Annotated[AsyncSession, Depends(get_db)]
Student = Annotated[SessionStudent, Depends(get_current_student)]
Teacher = Annotated[User, Depends(get_current_teacher)]


class CreateBody(BaseModel):
    title: str = Field(default="Scrittura autenticata", max_length=200)
    session_id: UUID | None = None


class EventsBody(BaseModel):
    seq: int = Field(ge=1)
    writer_session: str = Field(min_length=4, max_length=64)
    events: list[list[Any]] = Field(max_length=aw.MAX_EVENTS_PER_BATCH)
    text_len: int = Field(ge=0)
    digest: str = Field(min_length=64, max_length=64)


def draft_out(draft: DocumentDraft) -> dict:
    return {
        "id": str(draft.id), "title": draft.title, "doc_type": draft.doc_type, "content_json": draft.content_json,
        "session_id": str(draft.session_id) if draft.session_id else None,
        "created_at": draft.created_at.isoformat(), "updated_at": draft.updated_at.isoformat(),
        "authenticated": True, "sealed_at": draft.sealed_at.isoformat() if draft.sealed_at else None,
    }


def _empty_content(title: str) -> str:
    return json.dumps({"type": "document_v1", "title": title, "htmlContent": "<p></p>", "authenticated": True}, ensure_ascii=False)


async def _batches(db: AsyncSession, draft_id: UUID) -> list[AuthenticatedWritingBatch]:
    return list((await db.execute(
        select(AuthenticatedWritingBatch).where(AuthenticatedWritingBatch.draft_id == draft_id).order_by(AuthenticatedWritingBatch.seq)
    )).scalars().all())


def _sealed(draft: DocumentDraft) -> dict | None:
    if not draft.seal_json:
        return None
    try:
        return json.loads(draft.seal_json)
    except ValueError:
        return None


async def _report(db: AsyncSession, draft: DocumentDraft) -> dict:
    report = aw.compute_report(await _batches(db, draft.id), draft.content_json, sealed=_sealed(draft))
    report["draft"] = {"id": str(draft.id), "title": draft.title, "sealed_at": draft.sealed_at.isoformat() if draft.sealed_at else None,
                       "updated_at": draft.updated_at.isoformat()}
    return report


async def _record(db: AsyncSession, draft: DocumentDraft, body: EventsBody) -> dict:
    if draft.sealed_at:
        raise HTTPException(409, "Il documento è stato consegnato e sigillato: non si può più modificare.")
    raw = json.dumps(body.events)
    if len(raw) > aw.MAX_BATCH_BYTES:
        raise HTTPException(413, "Blocco di eventi troppo grande")
    duplicate = (await db.execute(select(AuthenticatedWritingBatch.id).where(
        AuthenticatedWritingBatch.draft_id == draft.id, AuthenticatedWritingBatch.writer_session == body.writer_session,
        AuthenticatedWritingBatch.client_seq == body.seq))).first()
    if duplicate:
        # A retried flush: already stored, acknowledged so the client moves on.
        return {"ok": True, "duplicate": True}
    last = (await db.execute(
        select(func.max(AuthenticatedWritingBatch.seq)).where(AuthenticatedWritingBatch.draft_id == draft.id)
    )).scalar() or 0
    events = aw.validate_events(body.events)
    db.add(AuthenticatedWritingBatch(draft_id=draft.id, seq=last + 1, client_seq=body.seq, writer_session=body.writer_session,
                                     events_json=json.dumps(events, separators=(",", ":")), text_len=body.text_len, digest=body.digest))
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()  # two flushes raced for the same server seq or a retry landed twice
        return {"ok": True, "duplicate": True}
    return {"ok": True}


async def _seal(db: AsyncSession, draft: DocumentDraft) -> dict:
    if draft.sealed_at:
        return await _report(db, draft)
    batches = await _batches(db, draft.id)
    if not batches:
        raise HTTPException(400, "Nessuna scrittura registrata: scrivi il testo prima di consegnarlo.")
    report = aw.compute_report(batches, draft.content_json)
    payload = aw.seal_payload(str(draft.id), batches, draft.content_json, report)
    payload["metrics"] = {key: report[key] for key in ("summary", "production", "fluency", "attention", "integrity")}
    draft.sealed_at = datetime.now(timezone.utc)
    draft.seal_json = json.dumps(payload, ensure_ascii=False)
    await db.commit()
    await db.refresh(draft)
    return await _report(db, draft)


# ---------------------------------------------------------------- student

async def _student_draft(db: AsyncSession, student: SessionStudent, draft_id: UUID) -> DocumentDraft:
    draft = (await db.execute(select(DocumentDraft).where(
        DocumentDraft.id == draft_id, DocumentDraft.owner_student_id == student.id, DocumentDraft.authenticated.is_(True)))).scalar_one_or_none()
    if not draft:
        raise HTTPException(404, "Documento non trovato")
    return draft


@router.post("/student/authenticated-writing/drafts")
async def student_create(body: CreateBody, db: Db, student: Student):
    draft = DocumentDraft(tenant_id=student.tenant_id, session_id=student.session_id, owner_student_id=student.id,
                          title=body.title.strip() or "Scrittura autenticata", doc_type="document",
                          content_json=_empty_content(body.title), authenticated=True)
    db.add(draft)
    await db.commit()
    await db.refresh(draft)
    return draft_out(draft)


@router.post("/student/authenticated-writing/drafts/{draft_id}/events")
async def student_events(draft_id: UUID, body: EventsBody, db: Db, student: Student):
    return await _record(db, await _student_draft(db, student, draft_id), body)


@router.get("/student/authenticated-writing/drafts/{draft_id}/report")
async def student_report(draft_id: UUID, db: Db, student: Student):
    return await _report(db, await _student_draft(db, student, draft_id))


@router.post("/student/authenticated-writing/drafts/{draft_id}/seal")
async def student_seal(draft_id: UUID, db: Db, student: Student):
    return await _seal(db, await _student_draft(db, student, draft_id))


# ---------------------------------------------------------------- teacher (own documents)

async def _teacher_draft(db: AsyncSession, teacher: User, draft_id: UUID) -> DocumentDraft:
    draft = (await db.execute(select(DocumentDraft).where(
        DocumentDraft.id == draft_id, DocumentDraft.owner_teacher_id == teacher.id, DocumentDraft.authenticated.is_(True)))).scalar_one_or_none()
    if not draft:
        raise HTTPException(404, "Documento non trovato")
    return draft


@router.post("/teacher/authenticated-writing/drafts")
async def teacher_create(body: CreateBody, db: Db, teacher: Teacher):
    if body.session_id and not await teacher_can_access_session(db, teacher, body.session_id):
        raise HTTPException(404, "Sessione non trovata")
    draft = DocumentDraft(tenant_id=teacher.tenant_id, session_id=body.session_id, owner_teacher_id=teacher.id,
                          title=body.title.strip() or "Scrittura autenticata", doc_type="document",
                          content_json=_empty_content(body.title), authenticated=True)
    db.add(draft)
    await db.commit()
    await db.refresh(draft)
    return draft_out(draft)


@router.post("/teacher/authenticated-writing/drafts/{draft_id}/events")
async def teacher_events(draft_id: UUID, body: EventsBody, db: Db, teacher: Teacher):
    return await _record(db, await _teacher_draft(db, teacher, draft_id), body)


@router.get("/teacher/authenticated-writing/drafts/{draft_id}/report")
async def teacher_report(draft_id: UUID, db: Db, teacher: Teacher):
    return await _report(db, await _teacher_draft(db, teacher, draft_id))


@router.post("/teacher/authenticated-writing/drafts/{draft_id}/seal")
async def teacher_seal(draft_id: UUID, db: Db, teacher: Teacher):
    return await _seal(db, await _teacher_draft(db, teacher, draft_id))


# ---------------------------------------------------------------- teacher: the session's students

@router.get("/teacher/authenticated-writing/sessions/{session_id}")
async def session_overview(session_id: UUID, db: Db, teacher: Teacher):
    """Every authenticated document written by the session's students, with the headline metrics."""
    if not await teacher_can_access_session(db, teacher, session_id):
        raise HTTPException(404, "Sessione non trovata")
    rows = (await db.execute(
        select(DocumentDraft, SessionStudent.nickname)
        .join(SessionStudent, SessionStudent.id == DocumentDraft.owner_student_id)
        .where(DocumentDraft.authenticated.is_(True), SessionStudent.session_id == session_id)
        .order_by(DocumentDraft.updated_at.desc())
    )).all()
    items = []
    for draft, nickname in rows:
        report = await _report(db, draft)
        items.append({
            "draft_id": str(draft.id), "title": draft.title, "student_id": str(draft.owner_student_id), "student": nickname,
            "sealed_at": draft.sealed_at.isoformat() if draft.sealed_at else None, "updated_at": draft.updated_at.isoformat(),
            "seal_code": (report.get("sealed") or {}).get("code"),
            "summary": report["summary"], "production": report["production"], "fluency": report["fluency"],
            "attention": report["attention"], "indicators": report["indicators"],
            "integrity": {k: report["integrity"][k] for k in ("clean", "content_matches_log", "log_balanced", "unexplained_insertions", "blocked_chars", "typing_suspiciously_regular")},
            "blocked_attempts": sum(report["integrity"]["blocked_attempts"].values()),
            "signals": report["signals"], "last_event_at": report["last_event_at"],
        })
    return {"items": items}


@router.get("/teacher/authenticated-writing/sessions/{session_id}/drafts/{draft_id}")
async def session_draft_report(session_id: UUID, draft_id: UUID, db: Db, teacher: Teacher):
    if not await teacher_can_access_session(db, teacher, session_id):
        raise HTTPException(404, "Sessione non trovata")
    row = (await db.execute(
        select(DocumentDraft, SessionStudent.nickname)
        .join(SessionStudent, SessionStudent.id == DocumentDraft.owner_student_id)
        .where(DocumentDraft.id == draft_id, DocumentDraft.authenticated.is_(True), SessionStudent.session_id == session_id)
    )).first()
    if not row:
        raise HTTPException(404, "Documento non trovato")
    draft, nickname = row
    report = await _report(db, draft)
    report["student"] = nickname
    report["text_html"] = aw.document_html(draft.content_json)
    return report
