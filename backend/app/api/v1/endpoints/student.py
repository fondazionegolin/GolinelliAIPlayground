import asyncio
import json
from fastapi import APIRouter, Depends, HTTPException, status, Query
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, func, desc
from typing import Annotated
from datetime import datetime, timedelta, timezone
from uuid import UUID
from pydantic import BaseModel

from app.core.database import get_db
from app.core.security import create_student_join_token, hash_password_async, verify_password_async
from app.api.deps import get_current_student
from app.models.session import Session, SessionStudent, SessionModule, StudentConsent
from app.core.legal_documents import STUDENT_CONSENTS
from app.models.credits import CreditLimit
from app.models.credits import CreditTransaction
from app.models.enums import LimitLevel, CreditTransactionType
from app.services.avatar_service import normalize_avatar_input
from app.services import task_answer_key
from app.models.task import Task, TaskSubmission, TaskStatus, TaskType
from app.models.document_draft import DocumentDraft
from app.models.session_canvas import SessionCanvas, normalize_canvas_key
from app.models.user import User
from app.models.session import Class
from app.models.tenant import Tenant
from app.schemas.document_draft import DocumentDraftCreate, DocumentDraftUpdate
from app.models.enums import SessionStatus
from app.services.credit_service import credit_service
from app.services.platform_presence import record_presence
from app.services.slide_sanitizer import sanitize_document_draft_content_json
from app.core.task_dates import task_due_at_iso
from app.schemas.auth import (
    StudentAccessCheckRequest,
    StudentAccessCheckResponse,
    StudentJoinRequest,
    StudentJoinResponse,
)
from app.schemas.session import SessionResponse, SessionModuleResponse
from app.schemas.credits import CreditUsageHistoryItem
from app.realtime.gateway import notify_session_teacher, sio
from app.services.session_capacity import concurrent_students, full_message

router = APIRouter()


def _quiz_score_from_submission(content: str | None) -> str | None:
    if not content:
        return None
    parts = content.strip().split("/")
    if len(parts) == 2 and all(part.strip().isdigit() for part in parts):
        return f"{parts[0].strip()}/{parts[1].strip()}"
    return None

STUDENT_ACCENTS = {"cyan", "orange", "black", "red"}
UI_THEMES = {"light", "dark"}


class UpdateProfileRequest(BaseModel):
    avatar_url: str | None = None
    ui_accent: str | None = None
    ui_theme: str | None = None


class SubmitDocumentRequest(BaseModel):
    title: str
    content_type: str  # 'document' or 'presentation'
    content_json: str


class CanvasUpsertRequest(BaseModel):
    title: str | None = None
    content_json: str
    base_version: int | None = None


def _submission_correction(submission: TaskSubmission) -> dict | None:
    if not submission.corrections_json:
        return None
    try:
        return json.loads(submission.corrections_json)
    except (TypeError, ValueError):
        return None


def _published_answer_feedback(submission: TaskSubmission) -> dict:
    if not submission.answer_feedback_json:
        return {}
    try:
        parsed = json.loads(submission.answer_feedback_json)
        return parsed if isinstance(parsed, dict) else {}
    except (TypeError, ValueError):
        return {}
def _normalize_join_code(value: str) -> str:
    return (value or "").strip().upper()


def _normalize_nickname(value: str) -> str:
    nickname = (value or "").strip()
    if not nickname:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Nickname required",
        )
    if len(nickname) > 20:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Nickname too long",
        )
    return nickname


def _validate_student_password(password: str | None) -> str:
    cleaned = (password or "").strip()
    if len(cleaned) < 8:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Password must be at least 8 characters",
        )
    return cleaned


async def _get_access_session(db: AsyncSession, join_code: str) -> Session:
    result = await db.execute(
        select(Session).where(Session.join_code == _normalize_join_code(join_code))
    )
    session = result.scalar_one_or_none()
    if not session:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Invalid join code",
        )
    if session.status != SessionStatus.ACTIVE:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Session is not active",
        )
    return session


async def _get_student_by_nickname(db: AsyncSession, session_id: UUID, nickname: str) -> SessionStudent | None:
    result = await db.execute(
        select(SessionStudent)
        .where(SessionStudent.session_id == session_id)
        .where(func.lower(SessionStudent.nickname) == nickname.lower())
        .order_by(SessionStudent.created_at.desc())
        .limit(1)
    )
    return result.scalar_one_or_none()


def _build_student_join_response(student: SessionStudent, session: Session) -> StudentJoinResponse:
    join_token = create_student_join_token(str(session.id), str(student.id), student.nickname)
    student.join_token = join_token
    return StudentJoinResponse(
        join_token=join_token,
        student_id=student.id,
        session_id=session.id,
        session_title=session.title,
    )


@router.post("/check-access", response_model=StudentAccessCheckResponse)
async def check_session_access(
    request: StudentAccessCheckRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
):
    session = await _get_access_session(db, request.join_code)
    nickname = _normalize_nickname(request.nickname)
    existing = await _get_student_by_nickname(db, session.id, nickname)

    if not existing:
        access_mode = "register"
    elif existing.password_hash:
        access_mode = "login"
    else:
        access_mode = "claim"

    return StudentAccessCheckResponse(
        session_id=session.id,
        session_title=session.title,
        normalized_nickname=existing.nickname if existing else nickname,
        access_mode=access_mode,
    )


@router.post("/join", response_model=StudentJoinResponse)
async def join_session(
    request: StudentJoinRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
):
    session = await _get_access_session(db, request.join_code)
    nickname = _normalize_nickname(request.nickname)
    existing = await _get_student_by_nickname(db, session.id, nickname)

    # ── Recupera tenant per limite sessione ─────────────────────────────────
    tenant = (await db.execute(select(Tenant).where(Tenant.id == session.tenant_id))).scalar_one_or_none()
    max_per_class = getattr(tenant, 'max_students_per_class', 30) if tenant else 30

    if existing:
        # Returning students are only turned away when the room is full *and* they are not already counted as connected.
        if (existing.last_seen_at is None or existing.last_seen_at < datetime.now(timezone.utc) - timedelta(minutes=5)):
            connected = await concurrent_students(db, session.id, existing.id)
            if connected >= max_per_class:
                raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=full_message(connected, max_per_class))
        if existing.is_frozen:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Account frozen: {existing.frozen_reason or 'Contact teacher'}",
            )

        password = _validate_student_password(request.password)
        if existing.password_hash:
            if not await verify_password_async(password, existing.password_hash):
                raise HTTPException(
                    status_code=status.HTTP_401_UNAUTHORIZED,
                    detail="Password non corretta",
                )
        else:
            existing.password_hash = await hash_password_async(password)

        existing.last_seen_at = datetime.utcnow()
        response = _build_student_join_response(existing, session)
        await db.commit()
        return response

    # ── Limite sugli studenti connessi in contemporanea (non su tutti quelli mai entrati) ──
    connected = await concurrent_students(db, session.id)
    if connected >= max_per_class:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=full_message(connected, max_per_class))


    password = _validate_student_password(request.password)
    join_token_placeholder = "pending"
    student = SessionStudent(
        tenant_id=session.tenant_id,
        session_id=session.id,
        nickname=nickname,
        join_token=join_token_placeholder,
        password_hash=await hash_password_async(password),
        last_seen_at=datetime.utcnow(),
    )
    db.add(student)
    await db.flush()
    response = _build_student_join_response(student, session)

    # Nota: i limiti di credito non sono più per-studente.
    # INDIVIDUAL tenant: STUDENT_POOL sul tenant (€10/mese condivisi, creato all'invito)
    # SCHOOL tenant: GLOBAL sul tenant (€10/mese condivisi scuola intera)

    await db.commit()
    await db.refresh(student)
    return response


@router.get("/session")
async def get_session_info(
    db: Annotated[AsyncSession, Depends(get_db)],
    student: Annotated[SessionStudent, Depends(get_current_student)],
):
    result = await db.execute(
        select(Session).where(Session.id == student.session_id)
    )
    session = result.scalar_one_or_none()
    
    if not session:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Session not found")
    
    # Get enabled modules
    result = await db.execute(
        select(SessionModule)
        .where(SessionModule.session_id == session.id)
        .where(SessionModule.is_enabled == True)
    )
    modules = result.scalars().all()

    teacher_result = await db.execute(
        select(User.id, User.first_name, User.last_name)
        .join(Class, Class.teacher_id == User.id)
        .join(Session, Session.class_id == Class.id)
        .where(Session.id == session.id)
    )
    teacher_row = teacher_result.first()
    teacher_payload = None
    if teacher_row:
        teacher_id, first_name, last_name = teacher_row
        teacher_name = f"{first_name or ''} {last_name or ''}".strip() or "Docente"
        teacher_payload = {
            "id": str(teacher_id),
            "name": teacher_name,
        }
    
    return {
        "session": SessionResponse.model_validate(session),
        "student": {
            "id": str(student.id),
            "nickname": student.nickname,
            "is_frozen": student.is_frozen,
        },
        "teacher": teacher_payload,
        "enabled_modules": [
            {
                "key": m.module_key,
                "config": m.config_json,
            }
            for m in modules
        ],
    }


@router.get("/credits/balance")
async def get_student_credit_balance(
    db: Annotated[AsyncSession, Depends(get_db)],
    student: Annotated[SessionStudent, Depends(get_current_student)],
):
    row = (await db.execute(
        select(Session, Class)
        .join(Class, Session.class_id == Class.id)
        .where(Session.id == student.session_id)
    )).first()
    if not row:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Session not found")
    session, class_obj = row

    return await credit_service.get_balance(
        db,
        student.tenant_id,
        teacher_id=class_obj.teacher_id,
        class_id=session.class_id,
        session_id=session.id,
        student_id=student.id,
    )


@router.get("/credits/history", response_model=list[CreditUsageHistoryItem])
async def get_student_credit_history(
    db: Annotated[AsyncSession, Depends(get_db)],
    student: Annotated[SessionStudent, Depends(get_current_student)],
    limit: int = Query(20, ge=1, le=50),
):
    rows = (await db.execute(
        select(CreditTransaction)
        .where(
            CreditTransaction.tenant_id == student.tenant_id,
            CreditTransaction.student_id == student.id,
            CreditTransaction.transaction_type == CreditTransactionType.API_CALL,
        )
        .order_by(desc(CreditTransaction.timestamp))
        .limit(limit)
    )).scalars().all()

    return [
        CreditUsageHistoryItem(
            id=tx.id,
            timestamp=tx.timestamp,
            provider=tx.provider,
            model=tx.model,
            service=credit_service.classify_service(tx.provider, tx.model, tx.usage_details),
            cost_credits=round(float(tx.cost or 0.0) * 100, 6),
            usage_details=tx.usage_details,
        )
        for tx in rows
    ]


@router.get("/profile")
async def get_profile(
    student: Annotated[SessionStudent, Depends(get_current_student)],
):
    """Get student profile"""
    return {
        "id": str(student.id),
        "nickname": student.nickname,
        "avatar_url": student.avatar_url,
        "ui_accent": student.ui_accent if student.ui_accent in STUDENT_ACCENTS else None,
        "ui_theme": student.ui_theme if student.ui_theme in UI_THEMES else None,
        "created_at": student.created_at.isoformat() if student.created_at else None,
    }


@router.patch("/profile")
async def update_profile(
    request: UpdateProfileRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
    student: Annotated[SessionStudent, Depends(get_current_student)],
):
    """Update student profile (avatar, etc)"""
    if request.avatar_url is not None:
        student.avatar_url = await asyncio.to_thread(
            normalize_avatar_input, request.avatar_url, f"students/{student.id}"
        )
    if request.ui_accent is not None:
        if request.ui_accent not in STUDENT_ACCENTS:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid ui_accent")
        student.ui_accent = request.ui_accent
    if request.ui_theme is not None:
        if request.ui_theme not in UI_THEMES:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid ui_theme")
        student.ui_theme = request.ui_theme
    
    await db.commit()
    await db.refresh(student)
    
    return {
        "id": str(student.id),
        "nickname": student.nickname,
        "avatar_url": student.avatar_url,
        "ui_accent": student.ui_accent,
        "ui_theme": student.ui_theme,
    }


class HeartbeatBody(BaseModel):
    # False while the page is hidden: the student stays «online» for the session but the time is not counted as presence.
    active: bool = True


@router.post("/heartbeat")
async def heartbeat(
    db: Annotated[AsyncSession, Depends(get_db)],
    student: Annotated[SessionStudent, Depends(get_current_student)],
    body: HeartbeatBody | None = None,
):
    student.last_seen_at = datetime.utcnow()
    if body is None or body.active:
        await record_presence(db, actor_type="student", student_id=student.id, tenant_id=student.tenant_id, session_id=student.session_id)
    await db.commit()
    return {"status": "ok", "last_seen_at": student.last_seen_at.isoformat()}


# ==================== DOCUMENT DRAFTS ====================

@router.get("/documents/drafts")
async def list_document_drafts(
    db: Annotated[AsyncSession, Depends(get_db)],
    student: Annotated[SessionStudent, Depends(get_current_student)],
):
    result = await db.execute(
        select(DocumentDraft)
        .where(DocumentDraft.owner_student_id == student.id)
        .order_by(DocumentDraft.updated_at.desc())
    )
    drafts = result.scalars().all()
    return [
        {
            "id": str(d.id),
            "title": d.title,
            "doc_type": d.doc_type,
            "content_json": d.content_json,
            "session_id": str(d.session_id) if d.session_id else None,
            "authenticated": bool(d.authenticated), "sealed_at": d.sealed_at.isoformat() if d.sealed_at else None,
            "task_id": str(d.task_id) if d.task_id else None,
            "created_at": d.created_at.isoformat(),
            "updated_at": d.updated_at.isoformat(),
        }
        for d in drafts
    ]


@router.post("/documents/drafts")
async def create_document_draft(
    request: DocumentDraftCreate,
    db: Annotated[AsyncSession, Depends(get_db)],
    student: Annotated[SessionStudent, Depends(get_current_student)],
):
    draft = DocumentDraft(
        tenant_id=student.tenant_id,
        session_id=student.session_id,
        owner_student_id=student.id,
        title=request.title,
        doc_type=request.doc_type,
        content_json=sanitize_document_draft_content_json(request.content_json),
    )
    db.add(draft)
    await db.commit()
    await db.refresh(draft)
    return {
        "id": str(draft.id),
        "title": draft.title,
        "doc_type": draft.doc_type,
        "content_json": draft.content_json,
        "session_id": str(draft.session_id) if draft.session_id else None,
        "authenticated": bool(draft.authenticated), "sealed_at": draft.sealed_at.isoformat() if draft.sealed_at else None,
        "task_id": str(draft.task_id) if draft.task_id else None,
        "created_at": draft.created_at.isoformat(),
        "updated_at": draft.updated_at.isoformat(),
    }


@router.patch("/documents/drafts/{draft_id}")
async def update_document_draft(
    draft_id: UUID,
    request: DocumentDraftUpdate,
    db: Annotated[AsyncSession, Depends(get_db)],
    student: Annotated[SessionStudent, Depends(get_current_student)],
):
    result = await db.execute(
        select(DocumentDraft)
        .where(DocumentDraft.id == draft_id)
        .where(DocumentDraft.owner_student_id == student.id)
    )
    draft = result.scalar_one_or_none()
    if not draft:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Draft not found")
    if draft.sealed_at:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Documento consegnato e sigillato: non si può più modificare.")
    if draft.authenticated and request.doc_type not in (None, "document"):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Una scrittura autenticata resta un documento di testo.")
    if request.title is not None:
        draft.title = request.title
    if request.doc_type is not None:
        draft.doc_type = request.doc_type
    if request.content_json is not None:
        draft.content_json = sanitize_document_draft_content_json(request.content_json)
    await db.commit()
    await db.refresh(draft)
    return {
        "id": str(draft.id),
        "title": draft.title,
        "doc_type": draft.doc_type,
        "content_json": draft.content_json,
        "session_id": str(draft.session_id) if draft.session_id else None,
        "authenticated": bool(draft.authenticated), "sealed_at": draft.sealed_at.isoformat() if draft.sealed_at else None,
        "task_id": str(draft.task_id) if draft.task_id else None,
        "created_at": draft.created_at.isoformat(),
        "updated_at": draft.updated_at.isoformat(),
    }


@router.delete("/documents/drafts/{draft_id}")
async def delete_document_draft(
    draft_id: UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    student: Annotated[SessionStudent, Depends(get_current_student)],
):
    result = await db.execute(
        select(DocumentDraft)
        .where(DocumentDraft.id == draft_id)
        .where(DocumentDraft.owner_student_id == student.id)
    )
    draft = result.scalar_one_or_none()
    if not draft:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Draft not found")
    if draft.task_id and draft.authenticated:
        # The writing log of an assigned tema is the evidence of how it was written: it stays.
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Il tema di un compito non si può eliminare.")
    await db.delete(draft)
    await db.commit()
    return {"status": "deleted"}


@router.get("/sessions/{session_id}/canvas")
async def get_session_canvas(
    session_id: UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    student: Annotated[SessionStudent, Depends(get_current_student)],
    canvas_name: str = Query("Lavagna collaborativa", min_length=1, max_length=240),
):
    if session_id != student.session_id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Session not found")

    canvas_key = normalize_canvas_key(canvas_name)
    result = await db.execute(
        select(SessionCanvas)
        .where(SessionCanvas.session_id == session_id)
        .where(SessionCanvas.canvas_key == canvas_key)
    )
    canvas = result.scalar_one_or_none()
    if not canvas:
        return {
            "session_id": str(session_id),
            "canvas_key": canvas_key,
            "title": "Lavagna collaborativa",
            "content_json": '{"type":"canvas_v1","items":[]}',
            "version": 0,
            "updated_at": None,
            "students_can_write": False,
        }

    return {
        "session_id": str(canvas.session_id),
        "canvas_key": canvas.canvas_key,
        "title": canvas.title,
        "content_json": canvas.content_json,
        "version": canvas.version,
        "updated_at": canvas.updated_at.isoformat() if canvas.updated_at else None,
        "students_can_write": canvas.students_can_write,
    }


@router.put("/sessions/{session_id}/canvas")
async def upsert_session_canvas(
    session_id: UUID,
    request: CanvasUpsertRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
    student: Annotated[SessionStudent, Depends(get_current_student)],
    canvas_name: str = Query("Lavagna collaborativa", min_length=1, max_length=240),
):
    if session_id != student.session_id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Session not found")

    canvas_key = normalize_canvas_key(canvas_name)
    desired_canvas_key = normalize_canvas_key(request.title or canvas_name)
    result = await db.execute(
        select(SessionCanvas)
        .where(SessionCanvas.session_id == session_id)
        .where(SessionCanvas.canvas_key == canvas_key)
    )
    canvas = result.scalar_one_or_none()

    if canvas and not canvas.students_can_write:
        from app.realtime.gateway import student_owns_smart_canvas
        if not await student_owns_smart_canvas(db, student.id, canvas.canvas_key):
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Students cannot write to this canvas")

    if canvas and request.base_version is not None and request.base_version != canvas.version:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={
                "message": "Canvas version conflict",
                "current_version": canvas.version,
            },
        )

    if not canvas:
        canvas = SessionCanvas(
            tenant_id=student.tenant_id,
            session_id=session_id,
            canvas_key=desired_canvas_key,
            title=request.title or "Lavagna collaborativa",
            content_json=request.content_json,
            version=1,
            updated_by_student_id=student.id,
        )
        db.add(canvas)
    else:
        # Smart-canvas boards keep a stable key: the title is only a label there.
        if desired_canvas_key != canvas.canvas_key and not canvas.canvas_key.startswith("smart:"):
            duplicate = await db.execute(
                select(SessionCanvas.id)
                .where(SessionCanvas.session_id == session_id)
                .where(SessionCanvas.canvas_key == desired_canvas_key)
                .where(SessionCanvas.id != canvas.id)
            )
            if duplicate.scalar_one_or_none():
                raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="A canvas with this name already exists")
            canvas.canvas_key = desired_canvas_key
        canvas.title = request.title or canvas.title
        canvas.content_json = request.content_json
        canvas.version = (canvas.version or 0) + 1
        canvas.updated_by_student_id = student.id
        canvas.updated_by_teacher_id = None

    await db.commit()
    await db.refresh(canvas)

    payload = {
        "session_id": str(canvas.session_id),
        "canvas_key": canvas.canvas_key,
        "title": canvas.title,
        "content_json": canvas.content_json,
        "version": canvas.version,
        "updated_at": canvas.updated_at.isoformat() if canvas.updated_at else None,
        "updated_by": {"type": "student", "id": str(student.id)},
        "students_can_write": canvas.students_can_write,
    }
    await sio.emit("canvas_updated", payload, room=f"session:{session_id}")
    return payload


def _normalize_uda_content(task_type: str, raw_json: str | None) -> str | None:
    """Convert UDA-generated content_json to the format expected by existing student viewers."""
    if not raw_json:
        return raw_json
    try:
        c = json.loads(raw_json)
    except Exception:
        return raw_json

    if task_type == "lesson":
        # {html: "..."} → {type: "document_v1", htmlContent: "..."}
        if "html" in c and "type" not in c:
            return json.dumps({"type": "document_v1", "htmlContent": c["html"]})

    elif task_type == "presentation":
        # {slides: [...]} → {type: "presentation_v2", slides: [...]}
        if "slides" in c and "type" not in c:
            return json.dumps({"type": "presentation_v2", "slides": c["slides"]})

    elif task_type == "quiz":
        # questions[].correct → questions[].correctIndex
        if "questions" in c:
            for q in c["questions"]:
                if "correct" in q and "correctIndex" not in q:
                    q["correctIndex"] = q.pop("correct")
            return json.dumps(c)

    elif task_type == "exercise":
        # {instructions, questions:[{question,hint}], evaluation_rubric}
        # → {text: combined, hint: rubric}  (ExerciseViewer reads text+hint)
        if "instructions" in c and "text" not in c:
            parts = []
            if c.get("instructions"):
                parts.append(c["instructions"])
            for i, q in enumerate(c.get("questions", []), 1):
                parts.append(f"{i}. {q.get('question', '')}")
            rubric = c.get("evaluation_rubric", "")
            result = {"text": "\n\n".join(parts)}
            if rubric:
                result["hint"] = rubric
            return json.dumps(result)

    return raw_json


@router.get("/tasks")
async def get_student_tasks(
    db: Annotated[AsyncSession, Depends(get_db)],
    student: Annotated[SessionStudent, Depends(get_current_student)],
):
    """Get all published tasks for the student's session.

    UDA content reaches the student as per-session copies created at publish time
    (``Task.session_id`` set, ``parent_uda_id`` pointing at the UDA container), so
    it flows through the same session-scoped query as ordinary tasks. Copies keep
    ``parent_uda_id`` only for folder grouping in the UI.
    """
    from app.models.user import User
    from app.models.session import Class

    # ── 1. Session-level tasks (incl. per-session UDA copies) ───────────────
    result = await db.execute(
        select(Task, User.first_name, User.last_name)
        .join(Session, Task.session_id == Session.id)
        .join(Class, Session.class_id == Class.id)
        .join(User, Class.teacher_id == User.id)
        .where(Task.session_id == student.session_id)
        .where(Task.status == TaskStatus.PUBLISHED)
        .where(Task.task_type != TaskType.UDA)
        .order_by(Task.created_at.desc())
    )
    rows = result.all()

    # ── 2. UDA folder titles for the copies among those rows ────────────────
    uda_parent_titles: dict[str, str] = {}
    parent_ids = list({t.parent_uda_id for t, _, _ in rows if t.parent_uda_id})
    if parent_ids:
        parents_res = await db.execute(select(Task).where(Task.id.in_(parent_ids)))
        for p in parents_res.scalars().all():
            uda_parent_titles[str(p.id)] = p.title

    # ── 3. Submissions lookup ────────────────────────────────────────────────
    all_task_ids = [t.id for t, _, _ in rows]
    submissions: dict = {}
    if all_task_ids:
        subs_result = await db.execute(
            select(TaskSubmission)
            .where(TaskSubmission.task_id.in_(all_task_ids))
            .where(TaskSubmission.student_id == student.id)
        )
        for sub in subs_result.scalars().all():
            submissions[str(sub.task_id)] = {
                "id": str(sub.id),
                "content": sub.content,
                "content_json": sub.content_json,
                "submitted_at": sub.submitted_at.isoformat(),
                "score": sub.score,
                "correction": _submission_correction(sub),
            }

    # ── 4. Build response ────────────────────────────────────────────────────
    def _task_dict(t: Task, fn: str, ln: str, uda_folder: str | None = None) -> dict:
        task_type = t.task_type.value if t.task_type else "exercise"
        content_json = t.content_json
        if uda_folder:
            content_json = _normalize_uda_content(task_type, content_json)
        # Solutions stay with the teacher until a quiz is handed in (it cannot be handed in again); the answer key
        # some generators append to the description never reaches students.
        submission = submissions.get(str(t.id))
        content_json = task_answer_key.student_content(content_json, reveal=bool(submission) and task_type == "quiz")
        row: dict = {
            "id": str(t.id),
            "title": t.title,
            "description": task_answer_key.split_answer_key(t.description)[0] or None,
            "task_type": task_type,
            "due_at": task_due_at_iso(t.due_at),
            "points": t.points,
            "content_json": content_json,
            "created_at": t.created_at.isoformat(),
            "author_name": f"{fn} {ln}".strip() or "Docente",
            "submission": submission,
        }
        if uda_folder:
            row["uda_folder"] = uda_folder
        return row

    return [
        _task_dict(
            t, fn, ln,
            uda_folder=(uda_parent_titles.get(str(t.parent_uda_id), "UDA") if t.parent_uda_id else None),
        )
        for t, fn, ln in rows
    ]


@router.post("/tasks/{task_id}/submit")
async def submit_task(
    task_id: UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    student: Annotated[SessionStudent, Depends(get_current_student)],
    content: str | None = None,
    content_json: str | None = None,
):
    """Submit a task response"""
    # UDA content is delivered as per-session copies, so a plain session match
    # covers both ordinary tasks and UDA items.
    result = await db.execute(
        select(Task)
        .where(Task.id == task_id)
        .where(Task.session_id == student.session_id)
        .where(Task.status == TaskStatus.PUBLISHED)
    )
    task = result.scalar_one_or_none()
    if not task:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Task not found")
    if task.task_type == TaskType.WRITING:
        # A tema is handed in only by sealing its authenticated draft, never with a text typed or pasted elsewhere.
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Il tema si consegna dall'editor di scrittura autenticata.")
    
    # Check if already submitted
    result = await db.execute(
        select(TaskSubmission)
        .where(TaskSubmission.task_id == task_id)
        .where(TaskSubmission.student_id == student.id)
        .order_by(TaskSubmission.submitted_at.desc())
    )
    previous_submissions = list(result.scalars().all())
    existing = previous_submissions[0] if previous_submissions else None
    if existing and task.task_type == TaskType.QUIZ:
        # After a quiz is handed in the student sees the solutions: a second attempt would only copy them.
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Hai già consegnato questo quiz.")
    # The score is computed here from the answers and the task's key: never trust a score sent by the client.
    server_score = task_answer_key.quiz_score(task.content_json, content_json) if task.task_type == TaskType.QUIZ else None

    if existing:
        # Update existing submission
        for duplicate in previous_submissions[1:]:
            await db.delete(duplicate)
        existing.content = content
        existing.content_json = content_json
        existing.corrections_json = None
        existing.feedback = None
        existing.feedback_draft_json = None
        existing.answer_feedback_json = None
        existing.feedback_published_at = None
        existing.submitted_at = datetime.utcnow()
        await db.commit()
        await db.refresh(existing)

        # A resubmission replaces the previous version, so notify the teacher
        # just like a first submission and refresh the open task detail live.
        await sio.emit(
            "task_submission",
            {
                "task_id": str(task_id),
                "task_title": task.title,
                "student_id": str(student.id),
                "student_name": student.nickname,
                "submission_id": str(existing.id),
                "is_update": True,
            },
            room=f"session:{student.session_id}",
        )
        await notify_session_teacher(
            str(student.session_id),
            {
                "type": "task_submitted",
                "session_id": str(student.session_id),
                "student_id": str(student.id),
                "nickname": student.nickname,
                "task_id": str(task_id),
                "task_title": task.title,
                "message": f'{student.nickname} ha aggiornato il compito "{task.title}"',
                "timestamp": existing.submitted_at.isoformat(),
            },
        )
        return {
            "id": str(existing.id),
            "content": existing.content,
            "content_json": existing.content_json,
            "submitted_at": existing.submitted_at.isoformat(),
        }
    
    # Create new submission
    submission = TaskSubmission(
        task_id=task_id,
        student_id=student.id,
        content=content,
        content_json=content_json,
        score=server_score,
    )
    db.add(submission)
    await db.commit()
    await db.refresh(submission)
    
    # Notify teacher about new submission
    await sio.emit(
        "task_submission",
        {
            "task_id": str(task_id),
            "task_title": task.title,
            "student_id": str(student.id),
            "student_name": student.nickname,
            "submission_id": str(submission.id),
        },
        room=f"session:{student.session_id}",
    )
    
    # Send teacher notification for task submission
    await notify_session_teacher(
        str(student.session_id),
        {
            "type": "task_submitted",
            "session_id": str(student.session_id),
            "student_id": str(student.id),
            "nickname": student.nickname,
            "task_id": str(task_id),
            "task_title": task.title,
            "message": f"{student.nickname} ha completato il compito \"{task.title}\"",
            "timestamp": datetime.utcnow().isoformat(),
        },
    )
    
    return {
        "id": str(submission.id),
        "content": submission.content,
        "content_json": submission.content_json,
        "submitted_at": submission.submitted_at.isoformat(),
    }


@router.post("/documents/submissions/{submission_id}/correction/accept")
async def accept_document_correction(
    submission_id: UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    student: Annotated[SessionStudent, Depends(get_current_student)],
):
    result = await db.execute(
        select(TaskSubmission)
        .where(TaskSubmission.id == submission_id)
        .where(TaskSubmission.student_id == student.id)
    )
    submission = result.scalar_one_or_none()
    if not submission:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Submission not found")

    correction = _submission_correction(submission)
    if not correction or correction.get("status") != "pending" or not correction.get("suggested_content_json"):
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="No pending correction")

    submission.content_json = correction["suggested_content_json"]
    correction["status"] = "accepted"
    correction["accepted_at"] = datetime.utcnow().isoformat()
    submission.corrections_json = json.dumps(correction, ensure_ascii=False)
    submission.submitted_at = datetime.utcnow()
    await db.commit()
    return {
        "id": str(submission.id),
        "content_json": submission.content_json,
        "correction": correction,
    }


@router.post("/tasks/{task_id}/correction/read")
async def acknowledge_exercise_correction(
    task_id: UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    student: Annotated[SessionStudent, Depends(get_current_student)],
):
    """Confirm that the student has read the teacher's exercise correction."""
    result = await db.execute(
        select(TaskSubmission, Task)
        .join(Task, TaskSubmission.task_id == Task.id)
        .where(TaskSubmission.task_id == task_id)
        .where(TaskSubmission.student_id == student.id)
        .where(Task.task_type == TaskType.EXERCISE)
        .order_by(TaskSubmission.submitted_at.desc())
    )
    row = result.first()
    if not row:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Submission not found")

    submission, task = row
    correction = _submission_correction(submission)
    if not correction or correction.get("kind") != "exercise_inline":
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="No correction available")

    if correction.get("status") != "read":
        correction["status"] = "read"
        correction["read_at"] = datetime.utcnow().isoformat()
        submission.corrections_json = json.dumps(correction, ensure_ascii=False)
        await db.commit()

        await sio.emit(
            "task_correction_read",
            {
                "task_id": str(task.id),
                "submission_id": str(submission.id),
                "student_id": str(student.id),
                "student_name": student.nickname,
                "read_at": correction["read_at"],
            },
            room=f"session:{student.session_id}",
        )

    return {"correction": correction}


@router.post("/tasks/{task_id}/feedback/read")
async def acknowledge_task_feedback(
    task_id: UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    student: Annotated[SessionStudent, Depends(get_current_student)],
):
    """Mark published feedback as read without exposing another student's submission."""
    result = await db.execute(
        select(TaskSubmission)
        .join(Task, TaskSubmission.task_id == Task.id)
        .where(TaskSubmission.task_id == task_id)
        .where(TaskSubmission.student_id == student.id)
        .where(Task.session_id == student.session_id)
    )
    submission = result.scalar_one_or_none()
    if not submission or not submission.feedback_published_at:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Feedback not found")
    if submission.feedback_read_at is None:
        submission.feedback_read_at = datetime.now(timezone.utc)
        await db.commit()
    return {"feedback_read_at": submission.feedback_read_at.isoformat()}


@router.post("/documents/submit")
async def submit_document(
    request: SubmitDocumentRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
    student: Annotated[SessionStudent, Depends(get_current_student)],
):
    """
    Submit a student-created document to the teacher.
    This creates a task of type 'student_submission' and auto-submits it.
    The teacher will see it in their tasks/submissions view.
    """
    from app.models.task import TaskType

    # Create a task for this submission
    task = Task(
        tenant_id=student.tenant_id,
        session_id=student.session_id,
        title=f"[Studente] {request.title}",
        description=f"Documento inviato da {student.nickname}",
        task_type=TaskType.STUDENT_SUBMISSION,
        status=TaskStatus.PUBLISHED,  # Auto-publish so teacher sees it
        content_json=sanitize_document_draft_content_json(request.content_json),
    )
    db.add(task)
    await db.flush()

    # Create the submission
    submission = TaskSubmission(
        task_id=task.id,
        student_id=student.id,
        content=f"{request.content_type}: {request.title}",
        content_json=task.content_json,
    )
    db.add(submission)
    await db.commit()
    await db.refresh(task)
    await db.refresh(submission)

    # Notify teacher about new student document
    await notify_session_teacher(
        str(student.session_id),
        {
            "type": "student_document",
            "session_id": str(student.session_id),
            "student_id": str(student.id),
            "nickname": student.nickname,
            "task_id": str(task.id),
            "document_title": request.title,
            "content_type": request.content_type,
            "message": f"{student.nickname} ha inviato un {request.content_type}: \"{request.title}\"",
            "timestamp": datetime.utcnow().isoformat(),
        },
    )

    return {
        "id": str(submission.id),
        "task_id": str(task.id),
        "title": request.title,
        "submitted_at": submission.submitted_at.isoformat(),
    }


class StudentConsentAccept(BaseModel):
    consent_key: str


@router.get("/consents")
async def list_student_consents(
    db: Annotated[AsyncSession, Depends(get_db)],
    student: Annotated[SessionStudent, Depends(get_current_student)],
):
    rows = (await db.execute(select(StudentConsent).where(
        StudentConsent.session_student_id == student.id,
    ))).scalars().all()
    accepted = {(row.consent_key, row.consent_version) for row in rows}
    return [
        {
            "key": doc["key"], "title": doc["title"], "version": doc["version"],
            "source_url": doc["source_url"], "accept_label": doc["accept_label"],
            "accepted": (doc["key"], doc["version"]) in accepted,
        }
        for doc in STUDENT_CONSENTS
    ]


@router.post("/consents/accept")
async def accept_student_consent(
    request: StudentConsentAccept,
    db: Annotated[AsyncSession, Depends(get_db)],
    student: Annotated[SessionStudent, Depends(get_current_student)],
):
    doc = next((item for item in STUDENT_CONSENTS if item["key"] == request.consent_key), None)
    if not doc:
        raise HTTPException(status_code=404, detail="Consenso non riconosciuto")
    existing = (await db.execute(select(StudentConsent).where(
        StudentConsent.session_student_id == student.id,
        StudentConsent.consent_key == doc["key"],
        StudentConsent.consent_version == doc["version"],
    ))).scalar_one_or_none()
    if not existing:
        db.add(StudentConsent(
            tenant_id=student.tenant_id, session_student_id=student.id,
            consent_key=doc["key"], consent_version=doc["version"],
        ))
        await db.commit()
    return {"accepted": True}
