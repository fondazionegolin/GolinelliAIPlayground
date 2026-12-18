"""Smart canvases: Figma-like boards with an AI that reads and draws on them.

A board is private to its teacher, or shared with a session. A shared board's content lives in `session_canvas`
(under `canvas_key`), so it reuses the real-time layer: sync, cursors, item locks and the single students-can-write
flag. Students of the session may also own boards. On a teacher's board (private or shared) the assistant belongs to that
teacher only: students and co-teachers of the session never see it. A student's own board keeps it for its owner (while editable)
and for the session's teachers.
"""
import asyncio
import json
import logging
import secrets
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Annotated, Literal

import redis.asyncio as redis
from fastapi import APIRouter, Depends, Header, HTTPException, Query, WebSocket, WebSocketDisconnect
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.services.model_roles import image_provider
from app.api.deps import StudentOrTeacher, get_student_or_teacher
from app.api.v1.endpoints.llm import safe_track_usage
from app.core.config import settings
from app.core.database import AsyncSessionLocal, get_db
from app.core.permissions import teacher_can_access_session
from app.models.invitation import ClassTeacher, SessionTeacher
from app.models.session import Class, Session, SessionModule, SessionStudent
from app.models.session_canvas import SessionCanvas
from app.models.smart_canvas import SmartCanvas
from app.models.user import User
from app.models.voice_call import VoiceCallRecording
from app.realtime.gateway import sio
from app.services import canvas_live_voice, model_selection, motion
from app.services import smart_canvas as ai
from app.services.canvas_model_labels import annotated_model
from app.services.credit_service import credit_service
from app.services.visual_comprehension import normalize_image

logger = logging.getLogger(__name__)
router = APIRouter()
MODULE_KEY = "smart_canvas"
MAX_CONTENT = 12_000_000
EMPTY = '{"type":"canvas_v1","items":[]}'


async def canvas_actor(actor: Annotated[StudentOrTeacher, Depends(get_student_or_teacher)],
                       db: Annotated[AsyncSession, Depends(get_db)]) -> StudentOrTeacher:
    """Any teacher; students only while their session enables the module."""
    if actor.is_student:
        enabled = await db.scalar(select(SessionModule.is_enabled).where(
            SessionModule.session_id == actor.student.session_id, SessionModule.module_key == MODULE_KEY))
        if not enabled:
            raise HTTPException(status_code=403, detail="Le lavagne intelligenti non sono attive in questa sessione")
    return actor


Actor = Annotated[StudentOrTeacher, Depends(canvas_actor)]
Db = Annotated[AsyncSession, Depends(get_db)]


def tenant_id(actor: StudentOrTeacher):
    return actor.student.tenant_id if actor.is_student else actor.teacher.tenant_id


def credit_scope(actor: StudentOrTeacher) -> dict:
    if actor.is_student:
        return {"session_id": actor.student.session_id, "student_id": actor.student.id}
    return {"teacher_id": actor.teacher.id}


def actor_name(actor: StudentOrTeacher) -> str:
    if actor.is_student:
        return actor.student.nickname
    return (f"{actor.teacher.first_name or ''} {actor.teacher.last_name or ''}".strip()) or "Docente"


# ─── Access ────────────────────────────────────────────────────────────────────

async def teacher_sessions(db: AsyncSession, teacher: User):
    """Sessions the teacher can reach (own classes, invited classes, direct invites), newest first."""
    class_ids = select(Class.id).where(Class.teacher_id == teacher.id)
    invited = select(ClassTeacher.class_id).where(ClassTeacher.teacher_id == teacher.id)
    direct = select(SessionTeacher.session_id).where(SessionTeacher.teacher_id == teacher.id)
    rows = (await db.execute(
        select(Session, Class.name).join(Class, Class.id == Session.class_id)
        .where(Session.deleted_at.is_(None), or_(Session.class_id.in_(class_ids), Session.class_id.in_(invited), Session.id.in_(direct)))
        .order_by(Session.created_at.desc()).limit(200))).all()
    return rows


def is_shared(row: SmartCanvas) -> bool:
    """Shared with a session = it has a live session canvas. Sharing is always a deliberate action of the owner."""
    return bool(row.session_id and row.canvas_key)


async def can_read(db: AsyncSession, row: SmartCanvas, actor: StudentOrTeacher) -> bool:
    """Student: own boards, and boards shared with their session. Teacher: own boards, and every board of a session
    they reach (students' private boards included: the session's teachers supervise them)."""
    if actor.is_student:
        s = actor.student
        return row.owner_student_id == s.id or (is_shared(row) and row.session_id == s.session_id)
    if row.owner_id == actor.teacher.id or row.collaborator_user_id == actor.teacher.id:
        return True
    return bool(row.session_id) and await teacher_can_access_session(db, actor.teacher, row.session_id)


def is_owner(row: SmartCanvas, actor: StudentOrTeacher) -> bool:
    return row.owner_student_id == actor.student.id if actor.is_student else row.owner_id == actor.teacher.id


def can_edit(row: SmartCanvas, actor: StudentOrTeacher) -> bool:
    """Owner, or the teacher collaborator of the board (private boards are saved with PATCH)."""
    return is_owner(row, actor) or (actor.is_teacher and row.collaborator_user_id == actor.teacher.id)


def assistant_allowed(row: SmartCanvas, live: SessionCanvas | None, actor: StudentOrTeacher) -> bool:
    """Teacher board: only the teacher who made (and shared) it. Student board: its owner while editable, and the session's teachers."""
    if row.owner_id:
        return not actor.is_student and actor.teacher.id in (row.owner_id, row.collaborator_user_id)
    if actor.is_student:
        return row.owner_student_id == actor.student.id
    return True  # can_read already checked the teacher reaches the session


ASSISTANT_DENIED = "L'assistente di questa lavagna è riservato al docente che l'ha creata e condivisa"


async def load(db: AsyncSession, canvas_id: uuid.UUID, actor: StudentOrTeacher, lock: bool = False) -> SmartCanvas:
    query = select(SmartCanvas).where(SmartCanvas.id == canvas_id)
    row = (await db.execute(query.with_for_update() if lock else query)).scalar_one_or_none()
    if not row or not await can_read(db, row, actor):
        raise HTTPException(status_code=404, detail="Lavagna non trovata")
    return row


async def session_canvas(db: AsyncSession, row: SmartCanvas) -> SessionCanvas | None:
    if not row.session_id or not row.canvas_key:
        return None
    return (await db.execute(select(SessionCanvas).where(
        SessionCanvas.session_id == row.session_id, SessionCanvas.canvas_key == row.canvas_key))).scalar_one_or_none()


async def broadcast(canvas: SessionCanvas, by: dict):
    await sio.emit("canvas_updated", {
        "session_id": str(canvas.session_id), "canvas_key": canvas.canvas_key, "title": canvas.title,
        "content_json": canvas.content_json, "version": canvas.version,
        "updated_at": canvas.updated_at.isoformat() if canvas.updated_at else None,
        "updated_by": by, "students_can_write": canvas.students_can_write,
    }, room=f"session:{canvas.session_id}")


async def owner_names(db: AsyncSession, rows: list[SmartCanvas]) -> dict:
    users = {r.owner_id for r in rows if r.owner_id}
    students = {r.owner_student_id for r in rows if r.owner_student_id}
    names: dict = {}
    if users:
        for u in (await db.execute(select(User).where(User.id.in_(users)))).scalars():
            names[("t", u.id)] = (f"{u.first_name or ''} {u.last_name or ''}".strip()) or "Docente"
    if students:
        for s in (await db.execute(select(SessionStudent).where(SessionStudent.id.in_(students)))).scalars():
            names[("s", s.id)] = s.nickname
    return names


async def serialize_many(db: AsyncSession, rows: list[SmartCanvas], actor: StudentOrTeacher, full: bool = False) -> list[dict]:
    names = await owner_names(db, rows)
    session_ids = {r.session_id for r in rows if r.session_id}
    titles = {}
    if session_ids:
        titles = {sid: title for sid, title in (await db.execute(select(Session.id, Session.title).where(Session.id.in_(session_ids)))).all()}
    shared = {}
    if session_ids:
        for c in (await db.execute(select(SessionCanvas).where(SessionCanvas.session_id.in_(session_ids)))).scalars():
            shared[(c.session_id, c.canvas_key)] = c
    out = []
    for r in rows:
        live = shared.get((r.session_id, r.canvas_key)) if r.session_id else None
        can_write = bool(live.students_can_write) if live else False
        item = {
            "id": str(r.id), "title": r.title, "shared": is_shared(r), "updated_at": (live.updated_at if live and live.updated_at and live.updated_at > r.updated_at else r.updated_at).isoformat(),
            "preview": r.preview, "message_count": len(r.messages or []), "session_id": str(r.session_id) if r.session_id else None,
            "session_title": titles.get(r.session_id), "canvas_key": r.canvas_key, "students_can_write": can_write,
            "mine": is_owner(r, actor), "can_edit": can_edit(r, actor), "owner_type": "student" if r.owner_student_id else "teacher",
            "owner_name": names.get(("s", r.owner_student_id)) if r.owner_student_id else names.get(("t", r.owner_id)),
            "can_chat": assistant_allowed(r, live, actor),
        }
        if full:
            item.update(content_json=r.content_json if not is_shared(r) else (live.content_json if live else EMPTY), messages=r.messages or [])
        out.append(item)
    return out


# ─── Boards ────────────────────────────────────────────────────────────────────

class CreateCanvas(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)
    title: str = Field(default="Nuova lavagna intelligente", min_length=1, max_length=200)
    session_id: uuid.UUID | None = None
    students_can_write: bool = False


class UpdateCanvas(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)
    title: str | None = Field(default=None, min_length=1, max_length=200)
    content_json: str | None = Field(default=None, max_length=MAX_CONTENT)


class ShareCanvas(BaseModel):
    session_id: uuid.UUID | None = None
    students_can_write: bool | None = None


class ChatBody(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)
    request_id: uuid.UUID
    content: str = Field(min_length=1, max_length=4000)
    overview: str | None = Field(default=None, min_length=30, max_length=11_200_000, description="PNG della lavagna intera renderizzata dal browser")
    images: list[str] = Field(default_factory=list, max_length=3)
    images_meta: list[ai.ImageMeta] = Field(default_factory=list, max_length=3)
    items: list[ai.SceneItem] = Field(default_factory=list, max_length=400)
    changes: list[str] = Field(default_factory=list, max_length=40)
    selected: list[str] = Field(default_factory=list, max_length=60)
    near: list[str] = Field(default_factory=list, max_length=20)
    socratic: bool = Field(default=False, description="Tutor socratico (sempre attivo per gli studenti; i docenti lo scelgono)")
    llm_provider: str | None = Field(default=None, max_length=20)  # model picked in the canvas menu (Admin → Modelli → Canvas)
    llm_model: str | None = Field(default=None, max_length=120)
    voice_mode: Literal["live", "command", "recording"] | None = None
    voice_context: str = Field(default="", max_length=10_000)
    voice_intents: list[ai.VoiceIntent] = Field(default_factory=list, max_length=8)
    recording_id: uuid.UUID | None = None

    @field_validator("changes")
    @classmethod
    def short_changes(cls, value):
        return [item[:240] for item in value]


@router.get("/sessions")
async def sessions_for_sharing(actor: Actor, db: Db):
    """Where a teacher can share a board."""
    if actor.is_student:
        raise HTTPException(status_code=403, detail="Solo per i docenti")
    return [{"id": str(s.id), "title": s.title, "class_name": class_name, "status": s.status.value if s.status else None}
            for s, class_name in await teacher_sessions(db, actor.teacher)]


@router.get("")
async def list_canvases(actor: Actor, db: Db, query: str = Query(default="", max_length=200), limit: int = Query(default=100, ge=1, le=200)):
    if actor.is_student:
        s = actor.student
        cond = (SmartCanvas.owner_student_id == s.id) | ((SmartCanvas.session_id == s.session_id) & SmartCanvas.canvas_key.is_not(None))
    else:
        ids = [sess.id for sess, _ in await teacher_sessions(db, actor.teacher)]
        cond = (SmartCanvas.owner_id == actor.teacher.id) | (SmartCanvas.collaborator_user_id == actor.teacher.id) | (SmartCanvas.session_id.in_(ids) if ids else False)
    statement = select(SmartCanvas).where(cond)
    if query.strip():
        statement = statement.where(SmartCanvas.title.ilike(f"%{query.strip()}%"))
    rows = (await db.execute(statement.order_by(SmartCanvas.updated_at.desc()).limit(limit))).scalars().all()
    return await serialize_many(db, list(rows), actor)


@router.post("", status_code=201)
async def create_canvas(body: CreateCanvas, actor: Actor, db: Db):
    row = SmartCanvas(id=uuid.uuid4(), title=body.title, content_json=EMPTY, messages=[], version=1)
    if actor.is_student:
        # A student's board starts private (owner + the session's teachers); sharing is a later, deliberate choice.
        row.owner_student_id, row.session_id = actor.student.id, actor.student.session_id
        flag = False
    else:
        row.owner_id = actor.teacher.id
        if body.session_id and not await teacher_can_access_session(db, actor.teacher, body.session_id):
            raise HTTPException(status_code=404, detail="Sessione non trovata")
        row.session_id = body.session_id
        flag = body.students_can_write
    if row.session_id and not actor.is_student:
        row.canvas_key = f"smart:{row.id}"
        db.add(SessionCanvas(tenant_id=tenant_id(actor), session_id=row.session_id, canvas_key=row.canvas_key, title=row.title,
                             content_json=EMPTY, version=1, students_can_write=flag,
                             updated_by_teacher_id=None if actor.is_student else actor.teacher.id,
                             updated_by_student_id=actor.student.id if actor.is_student else None))
    db.add(row)
    await db.commit()
    await db.refresh(row)
    return (await serialize_many(db, [row], actor, full=True))[0]


@router.get("/{canvas_id}")
async def get_canvas(canvas_id: uuid.UUID, actor: Actor, db: Db):
    row = await load(db, canvas_id, actor)
    # viewer_name: stamped by the browser on what this person creates, so the board report can tell who did what.
    return {**(await serialize_many(db, [row], actor, full=True))[0], "viewer_name": actor_name(actor)}


@router.patch("/{canvas_id}")
async def update_canvas(canvas_id: uuid.UUID, body: UpdateCanvas, actor: Actor, db: Db):
    row = await load(db, canvas_id, actor, lock=True)
    if not can_edit(row, actor):
        raise HTTPException(status_code=403, detail="Solo chi ha creato la lavagna può modificarla qui")
    if body.title is not None:
        row.title = body.title
        live = await session_canvas(db, row)
        if live:
            live.title = body.title
    if body.content_json is not None:
        if is_shared(row):
            raise HTTPException(status_code=409, detail="Il contenuto di una lavagna condivisa si salva in tempo reale")
        row.content_json = body.content_json
        row.version += 1
    await db.commit()
    await db.refresh(row)
    return {"id": str(row.id), "title": row.title, "version": row.version, "updated_at": row.updated_at.isoformat()}


class PreviewBody(BaseModel):
    image: str = Field(min_length=40, max_length=260_000)


@router.post("/{canvas_id}/preview", status_code=204)
async def set_preview(canvas_id: uuid.UUID, body: PreviewBody, actor: Actor, db: Db):
    """The thumbnail on the landing page: a small JPEG the browser draws from the board (cosmetic, any reader may refresh it)."""
    if not body.image.startswith("data:image/jpeg;base64,"):
        raise HTTPException(status_code=422, detail="Anteprima non valida")
    row = await load(db, canvas_id, actor, lock=True)
    row.preview = body.image
    await db.commit()


@router.post("/{canvas_id}/share")
async def share_canvas(canvas_id: uuid.UUID, body: ShareCanvas, actor: Actor, db: Db):
    """The owner shares the board with a session (or stops) and decides whether the students there may edit it.

    Teacher: any session they reach. Student: only their own session; "students_can_write" then means
    "my classmates may edit it with me" (the owner always can)."""
    row = await load(db, canvas_id, actor, lock=True)
    if not is_owner(row, actor):
        raise HTTPException(status_code=403, detail="Solo chi ha creato la lavagna può condividerla")
    live = await session_canvas(db, row)
    fields = body.model_fields_set
    target = body.session_id if "session_id" in fields else (row.session_id if is_shared(row) else None)
    if actor.is_student and target not in (None, actor.student.session_id):
        raise HTTPException(status_code=403, detail="Puoi condividere solo con la tua sessione")
    if target != (row.session_id if is_shared(row) else None):
        content = live.content_json if live else row.content_json
        flag = live.students_can_write if live else False
        if live:
            await db.delete(live)
            live = None
        if target:
            if not actor.is_student and not await teacher_can_access_session(db, actor.teacher, target):
                raise HTTPException(status_code=404, detail="Sessione non trovata")
            row.session_id, row.canvas_key = target, f"smart:{row.id}"
            live = SessionCanvas(tenant_id=tenant_id(actor), session_id=row.session_id, canvas_key=row.canvas_key, title=row.title,
                                 content_json=content, version=1, students_can_write=flag,
                                 updated_by_teacher_id=None if actor.is_student else actor.teacher.id,
                                 updated_by_student_id=actor.student.id if actor.is_student else None)
            db.add(live)
        else:
            # Back to private: a student's board stays tied to their session (its teachers still see it).
            row.content_json, row.canvas_key = content, None
            row.session_id = actor.student.session_id if actor.is_student else None
    if body.students_can_write is not None and live:
        live.students_can_write = body.students_can_write
        live.version = (live.version or 0) + 1
    await db.commit()
    await db.refresh(row)
    if live:
        await db.refresh(live)
        await broadcast(live, {"type": "student" if actor.is_student else "teacher",
                               "id": str(actor.student.id if actor.is_student else actor.teacher.id)})
    return (await serialize_many(db, [row], actor, full=False))[0]


@router.delete("/{canvas_id}", status_code=204)
async def delete_canvas(canvas_id: uuid.UUID, actor: Actor, db: Db):
    row = await load(db, canvas_id, actor, lock=True)
    if not is_owner(row, actor):
        raise HTTPException(status_code=403, detail="Solo chi ha creato la lavagna può eliminarla")
    live = await session_canvas(db, row)
    if live:
        await db.delete(live)
    await db.delete(row)
    await db.commit()


# ─── Assistant ─────────────────────────────────────────────────────────────────

async def tracker(actor: StudentOrTeacher):
    scope = credit_scope(actor)
    async with AsyncSessionLocal() as db:
        if not await credit_service.check_availability(db, tenant_id(actor), estimated_cost=0.05, **scope):
            raise HTTPException(status_code=402, detail="Crediti AI esauriti.")

    async def track(response, stage):
        cost = credit_service.calculate_cost_for_model(response.provider, response.model, response.prompt_tokens, response.completion_tokens)
        async with AsyncSessionLocal() as db:
            await safe_track_usage(db, tenant_id(actor), response.provider, response.model, cost,
                                   {"type": "smart_canvas", "stage": stage, "prompt_tokens": response.prompt_tokens,
                                    "completion_tokens": response.completion_tokens}, **scope)
    return track


async def require_voice_access(db: AsyncSession, canvas_id: uuid.UUID, actor: StudentOrTeacher) -> SmartCanvas:
    row = await load(db, canvas_id, actor)
    live = await session_canvas(db, row)
    if not assistant_allowed(row, live, actor) or not (can_edit(row, actor) or (live and actor.is_teacher)):
        raise HTTPException(status_code=403, detail=ASSISTANT_DENIED)
    return row


class VoiceIntentBody(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)
    transcript: str = Field(min_length=1, max_length=4000)
    context: str = Field(default="", max_length=6000)
    commands_only: bool = False


@router.post("/{canvas_id}/voice-intent", response_model=ai.VoiceRoute)
async def canvas_voice_intent(canvas_id: uuid.UUID, body: VoiceIntentBody, actor: Actor, db: Db):
    await require_voice_access(db, canvas_id, actor)
    track = await tracker(actor)
    try:
        return await ai.route_voice(body.transcript, body.context, body.commands_only, track)
    except Exception as exc:
        logger.exception("Smart canvas voice intent failed")
        raise HTTPException(status_code=422, detail="Non riesco a riconoscere la richiesta vocale. Riprova.") from exc


@router.post("/{canvas_id}/voice-session")
async def start_canvas_voice(canvas_id: uuid.UUID, actor: Actor, db: Db, x_app_language: Annotated[str | None, Header()] = None):
    await require_voice_access(db, canvas_id, actor)
    if not settings.OPENAI_API_KEY:
        raise HTTPException(status_code=503, detail="La trascrizione in diretta non è configurata.")
    scope = credit_scope(actor)
    tenant = tenant_id(actor)
    if not await credit_service.check_availability(db, tenant, estimated_cost=canvas_live_voice.PRICE_PER_MINUTE, **scope):
        raise HTTPException(status_code=402, detail="Crediti AI esauriti.")
    await db.commit()
    ticket = secrets.token_urlsafe(32)
    language = "en" if (x_app_language or "").lower().startswith("en") else "it"
    async with redis.from_url(settings.REDIS_URL, socket_timeout=3) as cache:
        payload = json.dumps({"language": language, "tenant_id": str(tenant), **{key: str(value) for key, value in scope.items()}})
        await cache.set(f"canvas-voice:{canvas_id}:{ticket}", payload, ex=45)
    return {"ticket": ticket}


@router.websocket("/{canvas_id}/voice")
async def canvas_voice(websocket: WebSocket, canvas_id: uuid.UUID):
    await websocket.accept()
    try:
        ticket = await asyncio.wait_for(websocket.receive_text(), 5)
        if len(ticket) != 43 or not ticket.isascii():
            return
        async with redis.from_url(settings.REDIS_URL, socket_timeout=3) as cache:
            data = await cache.getdel(f"canvas-voice:{canvas_id}:{ticket}")
        if not data:
            await websocket.send_json({"type": "error", "message": "Sessione vocale scaduta. Riprova."})
            return
        values = json.loads(data)
        language = values.pop("language", "it")
        scope = {key: uuid.UUID(value) for key, value in values.items()}
        tenant = scope.pop("tenant_id")
        actor_id = str(scope.get("student_id") or scope["teacher_id"])

        async def charge(seconds: float) -> bool:
            try:
                async with AsyncSessionLocal() as db:
                    await credit_service.track_usage(db, tenant, "openai", canvas_live_voice.MODEL,
                                                     seconds / 60 * canvas_live_voice.PRICE_PER_MINUTE,
                                                     {"type": "smart_canvas", "stage": "live_transcription", "audio_seconds": seconds}, **scope)
                    return await credit_service.check_availability(db, tenant, estimated_cost=canvas_live_voice.PRICE_PER_MINUTE, **scope)
            except Exception:
                logger.exception("Smart canvas voice credit accounting failed")
                return False

        await canvas_live_voice.relay(websocket, actor_id, language, charge)
    except (TimeoutError, WebSocketDisconnect):
        pass
    finally:
        try:
            await websocket.close()
        except (RuntimeError, WebSocketDisconnect):
            pass


@router.get("/{canvas_id}/voice-recordings")
async def canvas_voice_recordings(canvas_id: uuid.UUID, actor: Actor, db: Db, session_id: uuid.UUID | None = None):
    await require_voice_access(db, canvas_id, actor)
    if not actor.is_teacher:
        raise HTTPException(status_code=403, detail="Le registrazioni sono disponibili nell’area docente.")
    if session_id and not await teacher_can_access_session(db, actor.teacher, session_id):
        raise HTTPException(status_code=403, detail="Sessione non accessibile.")
    source = VoiceCallRecording.session_id == session_id if session_id else VoiceCallRecording.started_by_teacher_id == actor.teacher.id
    rows = (await db.execute(
        select(VoiceCallRecording.id, VoiceCallRecording.title, VoiceCallRecording.started_at)
        .where(source, VoiceCallRecording.status == "ready")
        .order_by(VoiceCallRecording.started_at.desc()).limit(200)
    )).all()
    return [{"id": str(row.id), "title": row.title, "started_at": row.started_at} for row in rows]


class RefineBody(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)
    content: str = Field(min_length=1, max_length=4000)
    answer: str = Field(default="", max_length=6000)
    crop: str = Field(min_length=30, max_length=11_200_000, description="Ritaglio ingrandito dell'immagine, con griglia")
    boxes: list[ai.RefineInput] = Field(min_length=1, max_length=30)


@router.post("/{canvas_id}/refine")
async def refine_annotations(canvas_id: uuid.UUID, body: RefineBody, actor: Actor, db: Db):
    """Second look at highlights on small targets: a zoomed crop lets the model tighten each box."""
    row = await load(db, canvas_id, actor)
    live = await session_canvas(db, row)
    if not assistant_allowed(row, live, actor):
        raise HTTPException(status_code=403, detail=ASSISTANT_DENIED)
    try:
        crop = await asyncio.to_thread(normalize_image, body.crop)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    track = await tracker(actor)
    try:
        boxes = await ai.refine(crop, body.content, body.answer, body.boxes, track)
    except Exception:
        logger.exception("Smart canvas refine failed")
        return {"boxes": []}  # the first placement is still a valid answer
    return {"boxes": [b.model_dump() for b in boxes]}


class LabelBody(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)
    image: str = Field(min_length=30, max_length=11_200_000, description="L'immagine da etichettare (data URL), senza griglia")
    hint: str = Field(default="", max_length=400, description="Su cosa concentrarsi (facoltativo)")


@router.post("/{canvas_id}/label-image")
async def label_image(canvas_id: uuid.UUID, body: LabelBody, actor: Actor, db: Db):
    """Names and pinpoints the parts of a pasted image; the client turns them into flags laid out around it."""
    row = await load(db, canvas_id, actor)
    live = await session_canvas(db, row)
    if not assistant_allowed(row, live, actor):
        raise HTTPException(status_code=403, detail=ASSISTANT_DENIED)
    track = await tracker(actor)
    try:
        return await ai.label_image(body.image, body.hint, track)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except Exception:
        logger.exception("Smart canvas label-image failed")
        raise HTTPException(status_code=422, detail="Non sono riuscito a riconoscere i componenti, riprova.")


class AskAreaBody(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)
    request_id: uuid.UUID
    question: str = Field(min_length=1, max_length=2000)
    crop: str = Field(min_length=30, max_length=11_200_000, description="Ritaglio della lavagna: area a colori, resto sbiadito")
    context: str = Field(default="", max_length=5000, description="Testo degli elementi nella zona")
    socratic: bool = False


@router.post("/{canvas_id}/ask-area")
async def ask_area(canvas_id: uuid.UUID, body: AskAreaBody, actor: Actor, db: Db):
    """A question about a selected area: the answer plus flags (name + short note, pinpointed on the part) that the client
    lays out around the area. Stored in the board's conversation like any other turn."""
    row = await load(db, canvas_id, actor)
    live = await session_canvas(db, row)
    if not assistant_allowed(row, live, actor):
        raise HTTPException(status_code=403, detail=ASSISTANT_DENIED)
    history = list(row.messages or [])
    replay = next((m for m in history if m.get("request_id") == str(body.request_id) and m.get("role") == "assistant"), None)
    if replay:
        return {"message": replay, "labels": replay.get("area_labels", []), "duplicate": True}
    recent = "\n".join(f"{'Utente' if m.get('role') == 'user' else 'Assistente'}: {str(m.get('content', ''))[:400]}" for m in history[-6:])
    track = await tracker(actor)
    try:
        result = await ai.ask_area(body.crop, body.question, body.context, recent, track, socratic=actor.is_student or body.socratic)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except Exception as exc:
        logger.exception("Smart canvas ask-area failed")
        raise HTTPException(status_code=422, detail="Non sono riuscito a rispondere su quest'area, riprova.") from exc
    author = actor_name(actor)
    now = datetime.now(timezone.utc).isoformat()
    user_message = {"id": str(uuid.uuid4()), "request_id": str(body.request_id), "role": "user", "content": f"Area selezionata · {body.question}",
                    "author": author, "created_at": now}
    assistant = {"id": str(uuid.uuid4()), "request_id": str(body.request_id), "role": "assistant", "content": result["answer"],
                 "area_labels": result["labels"], "created_at": now}
    async with AsyncSessionLocal() as db2:
        stored = (await db2.execute(select(SmartCanvas).where(SmartCanvas.id == canvas_id).with_for_update())).scalar_one()
        stored.messages = [*(stored.messages or []), user_message, assistant][-200:]
        await db2.commit()
    return {"message": assistant, "labels": result["labels"], "user_message": user_message}


class ModelCheckBody(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)
    image: str = Field(min_length=30, max_length=11_200_000, description="L'immagine (data URL), meglio già scontornata")


@router.post("/{canvas_id}/model-check")
async def model_check(canvas_id: uuid.UUID, body: ModelCheckBody, actor: Actor, db: Db):
    """Is this picture a good source for an image-to-3D model? Cheap vision check before spending Meshy credits."""
    await load(db, canvas_id, actor)
    track = await tracker(actor)
    try:
        return await ai.check_model_source(body.image, track)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except Exception:
        logger.exception("Smart canvas model-check failed")
        raise HTTPException(status_code=422, detail="Non sono riuscito a valutare l'immagine, riprova.")


@router.post("/{canvas_id}/model-prepare")
async def model_prepare(canvas_id: uuid.UUID, body: ModelCheckBody, actor: Actor, db: Db):
    """Clean the source picture for image-to-3D: an image-edit model isolates the subject (transparent background)."""
    await load(db, canvas_id, actor)
    if not settings.OPENAI_API_KEY:
        raise HTTPException(status_code=503, detail="La pulizia dell'immagine non è configurata")
    scope = credit_scope(actor)
    from app.services.model_roles import openai_image_model
    model = openai_image_model()
    cost = credit_service.calculate_cost_for_model("openai", model, 0, 0, image_count=1)
    if not await credit_service.check_availability(db, tenant_id(actor), estimated_cost=cost, **scope):
        raise HTTPException(status_code=402, detail="Crediti AI esauriti.")
    try:
        async with asyncio.timeout(150):
            image = await ai.isolate_subject(body.image)
    except Exception as exc:
        logger.exception("Smart canvas model-prepare failed")
        raise HTTPException(status_code=422, detail="Non sono riuscito a pulire l'immagine, riprova.") from exc
    async with AsyncSessionLocal() as db2:
        await safe_track_usage(db2, tenant_id(actor), "openai", model, cost,
                               {"type": "smart_canvas", "stage": "model_isolate", "image_count": 1}, **scope)
    return {"image": image, "mime": "image/png"}


MESHY_ASSET_HOSTS = {"assets.meshy.ai", "cdn.meshy.ai"}
MAX_MODEL_BYTES = 60 * 1024 * 1024


class StoreModelBody(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)
    glb_url: str = Field(min_length=10, max_length=2000)
    thumbnail_url: str | None = Field(default=None, max_length=2000)
    usdz_url: str | None = Field(default=None, max_length=2000, description="iOS AR Quick Look reads USDZ directly: no slow on-device conversion")


@router.post("/{canvas_id}/models")
async def store_model(canvas_id: uuid.UUID, body: StoreModelBody, actor: Actor, db: Db):
    """Meshy links are signed and expire: copy the finished GLB (and its preview) into our own storage, so the board
    keeps the model and the phone opened from the QR code can fetch it."""
    from urllib.parse import urlparse

    import httpx

    await load(db, canvas_id, actor)
    for url in (body.glb_url, body.thumbnail_url, body.usdz_url):
        if url and (urlparse(url).scheme != "https" or urlparse(url).netloc not in MESHY_ASSET_HOSTS):
            raise HTTPException(status_code=400, detail="Indirizzo del modello non consentito")
    folder = Path("uploads/smart_canvas") / str(canvas_id)
    folder.mkdir(parents=True, exist_ok=True)

    async def fetch(client: httpx.AsyncClient, url: str, limit: int) -> bytes:
        async with client.stream("GET", url) as resp:
            resp.raise_for_status()
            data = bytearray()
            async for chunk in resp.aiter_bytes(65536):
                data.extend(chunk)
                if len(data) > limit:
                    raise HTTPException(status_code=413, detail="Il modello è troppo grande")
            return bytes(data)

    try:
        async with httpx.AsyncClient(timeout=120.0, follow_redirects=True) as client:
            glb = await fetch(client, body.glb_url, MAX_MODEL_BYTES)
            poster = None
            usdz = None
            if body.thumbnail_url:
                try:
                    poster = await fetch(client, body.thumbnail_url, 8 * 1024 * 1024)
                except Exception:
                    poster = None
            if body.usdz_url:
                try:
                    usdz = await fetch(client, body.usdz_url, MAX_MODEL_BYTES)
                except Exception:
                    usdz = None  # iOS then falls back to converting the GLB on the device
    except HTTPException:
        raise
    except Exception:
        logger.exception("Smart canvas model download failed")
        raise HTTPException(status_code=422, detail="Non riesco a scaricare il modello da Meshy, riprova.")
    if glb[:4] != b"glTF":
        raise HTTPException(status_code=422, detail="Il file ricevuto non è un modello GLB valido")
    name = uuid.uuid4().hex
    (folder / f"{name}.glb").write_bytes(glb)
    result = {"src": f"/uploads/smart_canvas/{canvas_id}/{name}.glb", "poster": None, "usdz": None}
    if usdz and usdz[:2] == b"PK":
        (folder / f"{name}.usdz").write_bytes(usdz)
        result["usdz"] = f"/uploads/smart_canvas/{canvas_id}/{name}.usdz"
    if poster:
        (folder / f"{name}.png").write_bytes(poster)
        result["poster"] = f"/uploads/smart_canvas/{canvas_id}/{name}.png"
    return result


ModelCoordinate = Annotated[float, Field(ge=-10_000, le=10_000)]
ModelExtent = Annotated[float, Field(ge=0, le=10_000)]


class ModelAnnotation(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)
    text: str = Field(min_length=1, max_length=240)
    position: tuple[ModelCoordinate, ModelCoordinate, ModelCoordinate]
    side: Literal["left", "right"]


class ModelAnnotationsBody(BaseModel):
    center: tuple[ModelCoordinate, ModelCoordinate, ModelCoordinate]
    size: tuple[ModelExtent, ModelExtent, ModelExtent]
    labels: list[ModelAnnotation] = Field(min_length=1, max_length=32)


@router.post("/{canvas_id}/models/{model_id}/labels")
async def store_model_labels(canvas_id: uuid.UUID, model_id: uuid.UUID, body: ModelAnnotationsBody, actor: Actor, db: Db):
    """Prepare a public, immutable GLB snapshot of the annotations for the AR QR code."""
    await load(db, canvas_id, actor)
    source = Path("uploads/smart_canvas") / str(canvas_id) / f"{model_id.hex}.glb"
    if not source.is_file():
        raise HTTPException(status_code=404, detail="Modello non trovato")
    extent = max(body.size)
    if extent <= 0 or any(
        abs(position - center) > extent
        for label in body.labels for position, center in zip(label.position, body.center)
    ):
        raise HTTPException(status_code=422, detail="Le etichette sono fuori dal modello")
    try:
        asset = await asyncio.to_thread(annotated_model, source, body.model_dump(mode="json"))
    except Exception as exc:
        logger.exception("Could not annotate smart canvas model %s", model_id)
        raise HTTPException(status_code=422, detail="Non riesco ad applicare le etichette a questo modello") from exc
    return {"src": f"/uploads/smart_canvas/{canvas_id}/{asset.name}"}


class CutoutBody(BaseModel):
    image: str = Field(min_length=30, max_length=14_000_000, description="Immagine da scontornare (data URL)")


@router.post("/{canvas_id}/cutout")
async def cutout(canvas_id: uuid.UUID, body: CutoutBody, actor: Actor, db: Db):
    """Remove the background of a board image with a segmentation model (Runware); the PNG is stored with the board."""
    from app.core.pricing import USD_TO_EUR
    from app.services.runware_service import RunwareError, runware_service

    await load(db, canvas_id, actor)
    if not runware_service.configured:
        raise HTTPException(status_code=503, detail="Lo scontorno AI non è configurato")
    if not body.image.startswith("data:image/"):
        raise HTTPException(status_code=422, detail="Immagine non valida")
    scope = credit_scope(actor)
    if not await credit_service.check_availability(db, tenant_id(actor), estimated_cost=0.01, **scope):
        raise HTTPException(status_code=402, detail="Crediti AI esauriti.")
    try:
        async with asyncio.timeout(100):
            result = await runware_service.remove_background(body.image)
            png = await runware_service.download(result["url"])
    except Exception as exc:
        logger.warning("Smart canvas cutout failed: %s", exc)
        raise HTTPException(status_code=422, detail="Non sono riuscito a scontornare l'immagine.") from exc
    try:
        width, height, png = await asyncio.to_thread(trim_transparent, png)
    except Exception as exc:
        raise HTTPException(status_code=422, detail="Lo scontorno non ha prodotto un'immagine valida.") from exc
    if not width:
        raise HTTPException(status_code=422, detail="Non ho trovato un soggetto da scontornare in questa immagine.")
    folder = Path("uploads/smart_canvas") / str(canvas_id)
    folder.mkdir(parents=True, exist_ok=True)
    name = f"cutout-{uuid.uuid4().hex}.png"
    (folder / name).write_bytes(png)
    async with AsyncSessionLocal() as db2:
        await safe_track_usage(db2, tenant_id(actor), "runware", settings.RUNWARE_CUTOUT_MODEL, round(result["cost"] * USD_TO_EUR, 10),
                               {"type": "smart_canvas", "stage": "cutout", "image_count": 1}, **scope)
    return {"src": f"/uploads/smart_canvas/{canvas_id}/{name}", "width": width, "height": height}


def trim_transparent(png: bytes) -> tuple[int, int, bytes]:
    """Crop the cut-out to its subject (alpha > 8) with a small margin; (0, 0, b'') when nothing is left."""
    import io
    from PIL import Image

    image = Image.open(io.BytesIO(png)).convert("RGBA")
    box = image.getchannel("A").point(lambda a: 255 if a > 8 else 0).getbbox()
    if not box:
        return 0, 0, b""
    pad = max(2, round(max(image.size) * 0.01))
    box = (max(box[0] - pad, 0), max(box[1] - pad, 0), min(box[2] + pad, image.width), min(box[3] + pad, image.height))
    out = io.BytesIO()
    cropped = image.crop(box)
    cropped.save(out, format="PNG", optimize=True)
    return cropped.width, cropped.height, out.getvalue()


class AnimateBody(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)
    brief: str = Field(min_length=3, max_length=6000, description="Cosa deve mostrare l'animazione, fase per fase")
    content: str = Field(default="", max_length=4000, description="La richiesta originale dell'utente")
    width: int = Field(default=800, ge=400, le=1600)
    height: int = Field(default=450, ge=225, le=900)
    previous: dict | None = None


@router.post("/{canvas_id}/animate")
async def animate(canvas_id: uuid.UUID, body: AnimateBody, actor: Actor, db: Db):
    """Direct a scientific animation (a declarative scene the browser plays) from a plain-language brief."""
    row = await load(db, canvas_id, actor)
    live = await session_canvas(db, row)
    if not assistant_allowed(row, live, actor):
        raise HTTPException(status_code=403, detail=ASSISTANT_DENIED)
    track = await tracker(actor)
    try:
        async with asyncio.timeout(175):
            scene = await motion.generate_scene(body.brief, body.content or body.brief, body.width, body.height, body.previous, track)
    except HTTPException:
        raise
    except Exception as exc:
        logger.exception("Motion scene failed")
        raise HTTPException(status_code=422,
                            detail=str(exc) if isinstance(exc, ValueError) else "Non sono riuscito a creare l'animazione. Riprova.") from exc
    return {"scene": scene.model_dump(exclude_none=True)}


class GameBody(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)
    brief: str = Field(min_length=3, max_length=6000, description="Progetto del gioco scritto dall'assistente")
    content: str = Field(default="", max_length=4000, description="La richiesta originale dell'utente")
    width: int = Field(default=720, ge=360, le=1600)
    height: int = Field(default=480, ge=240, le=1200)
    previous: str | None = Field(default=None, max_length=130_000, description="HTML del gioco da modificare")


@router.post("/{canvas_id}/game")
async def game(canvas_id: uuid.UUID, body: GameBody, actor: Actor, db: Db):
    """Design, write, play (real browser) and review an interactive mini-game, as a background job: the whole loop
    takes minutes, longer than a proxied request may stay open. Returns ``{job_id}``; the job result is
    ``{title, html, verified, checks, notes}``."""
    from app.services import background_jobs, canvas_games

    row = await load(db, canvas_id, actor)
    live = await session_canvas(db, row)
    if not assistant_allowed(row, live, actor):
        raise HTTPException(status_code=403, detail=ASSISTANT_DENIED)
    track = await tracker(actor)

    async def work(ctx: background_jobs.JobContext) -> dict:
        async def progress(label: str, value: float) -> None:
            await ctx.progress(value, label, force=True)
        try:
            async with asyncio.timeout(canvas_games.BUDGET_SECONDS + 200):
                return await canvas_games.generate_game(body.brief, body.content or body.brief, body.width, body.height, body.previous, track, progress)
        except ValueError:
            raise
        except TimeoutError as exc:
            raise ValueError("Il mini gioco ha richiesto troppo tempo. Riprova con un gioco più semplice.") from exc
        except Exception as exc:
            logger.exception("Canvas game failed")
            raise ValueError("Non sono riuscito a creare il mini gioco. Riprova.") from exc

    job_id = await background_jobs.start_task_job(
        background_jobs.JobOwner.from_actor(actor), kind="canvas_game",
        title="Mini gioco sulla lavagna" + (f" · {row.title}" if getattr(row, "title", None) else ""),
        description=body.brief[:300], route="module:smart_canvas" if actor.is_student else "/teacher/smart-canvas",
        resource_id=str(canvas_id), expected_seconds=240.0, work=work)
    return {"job_id": str(job_id)}


class IllustrateBody(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)
    brief: str = Field(min_length=3, max_length=6000, description="Brief visivo scritto dall'assistente")
    aspect: str = Field(default="landscape", pattern="^(landscape|square|portrait)$")


@router.post("/{canvas_id}/illustrate")
async def illustrate(canvas_id: uuid.UUID, body: IllustrateBody, actor: Actor, db: Db):
    """Generate the image of an 'illustration' op (same provider and credits as the platform image generator)."""
    row = await load(db, canvas_id, actor)
    live = await session_canvas(db, row)
    if not assistant_allowed(row, live, actor):
        raise HTTPException(status_code=403, detail=ASSISTANT_DENIED)
    if not settings.OPENAI_API_KEY:
        raise HTTPException(status_code=503, detail="La generazione di immagini non è configurata")
    scope = credit_scope(actor)
    cost = credit_service.calculate_cost_for_model(image_provider(), settings.OPENAI_IMAGE_MODEL, 0, 0, image_count=1)
    if not await credit_service.check_availability(db, tenant_id(actor), estimated_cost=cost, **scope):
        raise HTTPException(status_code=402, detail="Crediti AI esauriti.")
    try:
        async with asyncio.timeout(170):
            image = await ai.illustrate(body.brief, body.aspect)
    except Exception as exc:
        logger.exception("Smart canvas illustration failed")
        raise HTTPException(status_code=422, detail="Non sono riuscito a generare l'illustrazione.") from exc
    async with AsyncSessionLocal() as db2:
        await safe_track_usage(db2, tenant_id(actor), image_provider(), settings.OPENAI_IMAGE_MODEL, cost,
                               {"type": "smart_canvas", "stage": "illustration", "image_count": 1, "aspect": body.aspect}, **scope)
    return image


@router.post("/{canvas_id}/chat")
async def chat(canvas_id: uuid.UUID, body: ChatBody, actor: Actor, db: Db):
    """One AI turn: the browser sends what it sees; the reply carries drawing ops the browser applies to the board."""
    row = await load(db, canvas_id, actor)
    live = await session_canvas(db, row)
    if not assistant_allowed(row, live, actor):
        raise HTTPException(status_code=403, detail=ASSISTANT_DENIED)
    if body.voice_mode and not (can_edit(row, actor) or (live and actor.is_teacher)):
        raise HTTPException(status_code=403, detail=ASSISTANT_DENIED)
    if not body.voice_mode and body.overview is None:
        raise HTTPException(status_code=422, detail="Manca l’immagine della lavagna.")
    voice_context = body.voice_context
    content = body.content
    if body.voice_mode == "recording":
        if not body.recording_id:
            raise HTTPException(status_code=422, detail="Seleziona una registrazione.")
        from app.api.v1.endpoints.voice_calls import _recording_for_teacher
        from app.services.call_recordings import transcript_text

        recording, _ = await _recording_for_teacher(db, actor, body.recording_id)
        if recording.status != "ready" or not recording.transcript:
            raise HTTPException(status_code=422, detail="La registrazione non ha ancora una trascrizione disponibile.")
        voice_context = transcript_text(recording)
        content = f"Registrazione «{(recording.title or 'Audio')[:200]}» · {body.content}"
    elif body.voice_mode == "live":
        if not voice_context:
            raise HTTPException(status_code=422, detail="Il passaggio trascritto è vuoto.")
        content = "Aggiorna la lavagna con le nuove idee della trascrizione."
    history = list(row.messages or [])
    author = actor_name(actor)
    replay = next((m for m in history if m.get("request_id") == str(body.request_id) and m.get("role") == "assistant"), None)
    if replay:  # a lost response retried: same answer, no second charge
        return {"message": replay, "duplicate": True}
    try:
        overview = await asyncio.to_thread(normalize_image, body.overview) if body.overview else None
        extras = [await asyncio.to_thread(normalize_image, image) for image in body.images]
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    pair = await model_selection.resolve_scoped(db, "canvas", body.llm_provider, body.llm_model)
    track = await tracker(actor)
    try:
        async with asyncio.timeout(170):
            who = f"[{author}] {content}" if is_shared(row) else content
            reply = await ai.converse(overview, extras, body.items, body.changes, body.selected, history, who, track,
                                      near=body.near, images_meta=body.images_meta[:len(extras)], pair=pair,
                                      socratic=actor.is_student or body.socratic, voice_mode=body.voice_mode, voice_context=voice_context,
                                      voice_intents=body.voice_intents)
    except HTTPException:
        raise
    except Exception as exc:
        logger.exception("Smart canvas turn failed")
        raise HTTPException(status_code=422,
                            detail="L'assistente non ha completato la risposta. Riprova.") from exc
    now = datetime.now(timezone.utc).isoformat()
    user_message = {"id": str(uuid.uuid4()), "request_id": str(body.request_id), "role": "user", "content": content,
                    "author": author, "created_at": now}
    assistant = {"id": str(uuid.uuid4()), "request_id": str(body.request_id), "role": "assistant", "content": reply.message,
                 "ops": [op.model_dump(exclude_none=True, by_alias=True) for op in reply.ops], "focus": reply.focus, "created_at": now}
    if body.voice_mode == "live" and not reply.ops:
        return {"message": assistant, "user_message": user_message}
    async with AsyncSessionLocal() as db2:
        stored = (await db2.execute(select(SmartCanvas).where(SmartCanvas.id == canvas_id).with_for_update())).scalar_one()
        stored.messages = [*(stored.messages or []), user_message, assistant][-200:]
        await db2.commit()
    return {"message": assistant, "user_message": user_message}


class CheckBody(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)
    question: str = Field(min_length=1, max_length=600)
    expected: str = Field(min_length=1, max_length=2000)
    answer: str = Field(min_length=1, max_length=800)


@router.post("/{canvas_id}/check")
async def check_answer(canvas_id: uuid.UUID, body: CheckBody, actor: Actor, db: Db):
    """Validate an open answer written on a «Verifica» card of the board (anyone who can see the board)."""
    await load(db, canvas_id, actor)
    pair = await model_selection.resolve_scoped(db, "canvas", None, None)
    track = await tracker(actor)
    try:
        reply = await ai.check_answer(body.question, body.expected, body.answer, track, pair=pair)
    except Exception as exc:
        logger.exception("Smart canvas answer check failed")
        raise HTTPException(status_code=422, detail="Non sono riuscito a verificare la risposta.") from exc
    return reply.model_dump()


def _report_appendix(facts: dict) -> str:
    rows = ["", "---", "", "## Appendice: dati della lavagna", "", "| Persona | Contributi |", "|---|---|"]
    for name, counts in sorted(facts["people"].items(), key=lambda kv: -sum(kv[1].values())):
        rows.append(f"| {name.replace('|', '/')} | " + ", ".join(f"{n} {k}" for k, n in sorted(counts.items(), key=lambda kv: -kv[1])) + " |")
    if facts["quizzes"]:
        rows += ["", "| Attività | Domanda | Corrette |", "|---|---|---|"]
        rows += [f"| {q['kind']} | {q['question'][:120].replace('|', '/')} | {q['right']}/{q['total']} |" for q in facts["quizzes"]]
    return "\n".join(rows)


@router.post("/{canvas_id}/report")
async def board_report(canvas_id: uuid.UUID, actor: Actor, db: Db):
    """A narrative report of the board: who did what, the ideas and needs at stake, verified understanding."""
    row = await load(db, canvas_id, actor)
    live = await session_canvas(db, row)
    if not assistant_allowed(row, live, actor):
        raise HTTPException(status_code=403, detail=ASSISTANT_DENIED)
    facts = ai.board_facts(live.content_json if live else row.content_json, list(row.messages or []))
    if not facts["count"] and not facts["chat"]:
        raise HTTPException(status_code=422, detail="La lavagna è vuota: non c'è ancora nulla da raccontare.")
    pair = await model_selection.resolve_scoped(db, "canvas", None, None)
    track = await tracker(actor)
    try:
        body = await ai.write_report(row.title, facts, track, pair=pair)
    except Exception as exc:
        logger.exception("Smart canvas report failed")
        raise HTTPException(status_code=422, detail="Non sono riuscito a scrivere il report. Riprova.") from exc
    now = datetime.now(timezone.utc)
    header = f"# Report · {row.title}\n\n_Generato il {ai._when(now.timestamp() * 1000)} da {actor_name(actor)} · {facts['count']} elementi sulla lavagna_\n\n"
    return {"title": row.title, "markdown": header + body + _report_appendix(facts), "generated_at": now.isoformat()}
