import asyncio
import json
import re
import unicodedata
from html import escape

from fastapi import APIRouter, Depends, HTTPException, status, Query, BackgroundTasks, UploadFile, File, Request, Response
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, func, or_
from sqlalchemy.orm import selectinload
from typing import Annotated, Optional
from datetime import datetime, timedelta, timezone
from uuid import UUID, uuid4
from pydantic import BaseModel, EmailStr, Field

from app.core.database import get_db
from app.core.security import generate_join_code, verify_password_async, hash_password_async, create_student_join_token
from app.core.permissions import (
    teacher_can_access_class,
    teacher_can_access_session,
    teacher_is_class_owner,
    teacher_is_session_owner,
    teacher_is_session_creator,
    get_class_with_access_check,
    get_session_with_access_check,
)
from app.api.deps import get_current_teacher
from app.models.user import User
from app.models.tenant import Tenant
from app.models.teacher_school import TeacherSchoolInvitation, TeacherSchoolMembership
from app.models.session import Class, Session, SessionModule, SessionStudent
from app.models.invitation import ClassTeacher, ClassInvitation, SessionTeacher, SessionInvitation
from app.models.llm import AuditEvent
from app.models.chat import ChatRoom, ChatMessage
from app.models.enums import SessionStatus, ChatRoomType, SenderType, InvitationStatus, UserRole, TenantType
from app.models.task import Task, TaskSubmission, TaskStatus, TaskType, TaskInsight
from app.models.document_draft import DocumentDraft, DocumentDraftVersion
from app.models.session_canvas import SessionCanvas, normalize_canvas_key
from app.schemas.document_draft import DocumentDraftCreate, DocumentDraftUpdate
from app.schemas.support_chat import SupportChatSettings, SupportChatSettingsResponse, SupportChatSettingsUpdate
from app.services.bot_avatar_assets import require_owned_avatar
from app.realtime.gateway import sio
from app.schemas.session import (
    ClassCreate, ClassResponse,
    SessionCreate, SessionUpdate, SessionResponse,
    SessionModulesRequest, SessionModuleResponse,
    SessionStudentResponse, SessionLiveSnapshot,
    TaskCreate,
)
from app.schemas.invitation import (
    InviteTeacherRequest,
    InvitationResponseRequest,
    ClassInvitationResponse,
    SessionInvitationResponse,
    ClassTeacherResponse,
    SessionTeacherResponse,
    InvitationsListResponse,
    SchoolInvitationResponse,
    TeacherBasicInfo,
)
from app.services.education_level import SCHOOL_GRADE_OPTIONS
from app.core.task_dates import task_due_at_for_storage, task_due_at_iso
from app.services.storage_service import storage_service
from app.services.llm_service import llm_service
from app.services.credit_service import credit_service
from app.services.ocr_service import OCRUnavailableError, SUPPORTED_IMAGE_TYPES, ocr_service
from app.services.email_service import email_service
from app.services.slide_sanitizer import sanitize_document_draft_content_json
from app.services.teaching_protocol import public_state as public_protocol_state
from app.core.config import settings

router = APIRouter()
TEACHER_ACCENTS = {"cyan", "orange", "black", "red"}
UI_THEMES = {"light", "dark"}
SCHOOL_GRADES = set(SCHOOL_GRADE_OPTIONS)


async def _emit_platform_change(
    db: AsyncSession,
    *,
    entity: str,
    action: str,
    entity_id: UUID | str,
    class_id: UUID | None = None,
    session_id: UUID | None = None,
    include_session_room: bool = False,
    data: dict | None = None,
) -> None:
    """Broadcast a post-commit cache hint without changing persisted state.

    Personal rooms cover every teacher allowed on the class/session, including
    collaborators who are not currently inside the live session. The optional
    session room reaches students. Duplicate delivery is harmless because each
    payload carries a stable event id and clients deduplicate it.
    """
    resolved_class_id = class_id
    teacher_ids: set[UUID] = set()

    if session_id:
        session_row = (await db.execute(
            select(Session.class_id).where(Session.id == session_id)
        )).scalar_one_or_none()
        resolved_class_id = resolved_class_id or session_row
        teacher_ids.update((await db.execute(
            select(SessionTeacher.teacher_id).where(SessionTeacher.session_id == session_id)
        )).scalars().all())

    if resolved_class_id:
        owner_id = (await db.execute(
            select(Class.teacher_id).where(Class.id == resolved_class_id)
        )).scalar_one_or_none()
        if owner_id:
            teacher_ids.add(owner_id)
        teacher_ids.update((await db.execute(
            select(ClassTeacher.teacher_id).where(ClassTeacher.class_id == resolved_class_id)
        )).scalars().all())

    payload = {
        "event_id": str(uuid4()),
        "entity": entity,
        "action": action,
        "entity_id": str(entity_id),
        "class_id": str(resolved_class_id) if resolved_class_id else None,
        "session_id": str(session_id) if session_id else None,
        "occurred_at": datetime.now(timezone.utc).isoformat(),
        "data": data or {},
    }
    for teacher_id in teacher_ids:
        await sio.emit("platform_change", payload, room=f"user:{teacher_id}")
    if include_session_room and session_id:
        await sio.emit("platform_change", payload, room=f"session:{session_id}")


async def _find_teacher_for_school_context(
    db: AsyncSession, email: str, tenant_id: UUID, class_owner_id: UUID
) -> User | None:
    """Resolve an invitee and require membership in the class/session school.

    Legacy INDIVIDUAL tenants keep the old primary-tenant behavior. SCHOOL tenants
    use the explicit many-to-many membership, so one teacher can collaborate in
    classes belonging to any school they have been assigned to.
    """
    invitee = (await db.execute(
        select(User).where(
            User.email == email,
            User.role.in_([UserRole.TEACHER, UserRole.ADMIN]),
            User.is_active == True,
        )
    )).scalar_one_or_none()
    if not invitee:
        return None

    # Platform administrators can collaborate in any class/session without a
    # school membership. Teachers remain constrained to the class institution.
    if invitee.role == UserRole.ADMIN:
        return invitee

    target_tenant = (await db.execute(select(Tenant).where(Tenant.id == tenant_id))).scalar_one_or_none()
    if target_tenant and target_tenant.tenant_type == TenantType.SCHOOL:
        membership = (await db.execute(
            select(TeacherSchoolMembership.id).where(
                TeacherSchoolMembership.teacher_id == invitee.id,
                TeacherSchoolMembership.school_tenant_id == tenant_id,
            )
        )).scalar_one_or_none()
        return invitee if membership else None
    owner_school_ids = set((await db.execute(
        select(TeacherSchoolMembership.school_tenant_id).where(
            TeacherSchoolMembership.teacher_id == class_owner_id
        )
    )).scalars().all())
    if owner_school_ids:
        shared_school = (await db.execute(
            select(TeacherSchoolMembership.id).where(
                TeacherSchoolMembership.teacher_id == invitee.id,
                TeacherSchoolMembership.school_tenant_id.in_(owner_school_ids),
            ).limit(1)
        )).scalar_one_or_none()
        return invitee if shared_school else None

    # Compatibility for classes created before explicit school memberships.
    return invitee if invitee.tenant_id == tenant_id else None


class DocumentVersionCreate(BaseModel):
    label: Optional[str] = None


def _display_submission_score(task_type: TaskType | None, content: str | None, score: str | None) -> str | None:
    if score:
        return score
    if task_type == TaskType.QUIZ and content:
        parts = content.strip().split("/")
        if len(parts) == 2 and all(part.strip().isdigit() for part in parts):
            return f"{parts[0].strip()}/{parts[1].strip()}"
    return None


def _parse_submission_score(value: str | None) -> tuple[int, int] | None:
    if not value:
        return None
    parts = value.strip().split("/")
    if len(parts) != 2 or not all(part.strip().isdigit() for part in parts):
        return None
    correct, total = (int(part.strip()) for part in parts)
    if total <= 0 or correct < 0 or correct > total:
        return None
    return correct, total


def _json_object(value: str | None) -> dict:
    if not value:
        return {}
    try:
        parsed = json.loads(value)
        return parsed if isinstance(parsed, dict) else {}
    except (TypeError, ValueError):
        return {}


def _task_score_summary(task: Task, submissions: list[TaskSubmission]) -> dict:
    if task.task_type != TaskType.QUIZ:
        return {
            "kind": "completion",
            "completed_count": len(submissions),
            "submission_count": len(submissions),
        }

    parsed_scores = [
        parsed
        for submission in submissions
        if (
            parsed := _parse_submission_score(
                _display_submission_score(task.task_type, submission.content, submission.score)
            )
        )
    ]
    average_percent = (
        round(sum(correct / total for correct, total in parsed_scores) / len(parsed_scores) * 100)
        if parsed_scores
        else None
    )
    return {
        "kind": "quiz",
        "average_percent": average_percent,
        "scored_count": len(parsed_scores),
        "submission_count": len(submissions),
    }


def _latest_submissions_by_student(submissions: list[TaskSubmission]) -> list[TaskSubmission]:
    latest: dict[UUID, TaskSubmission] = {}
    for submission in submissions:
        previous = latest.get(submission.student_id)
        if previous is None or (submission.submitted_at or datetime.min) > (previous.submitted_at or datetime.min):
            latest[submission.student_id] = submission
    return list(latest.values())


def _submission_correction(submission: TaskSubmission) -> dict | None:
    if not submission.corrections_json:
        return None
    try:
        parsed = json.loads(submission.corrections_json)
        return parsed if isinstance(parsed, dict) else None
    except (TypeError, ValueError):
        return None


async def _create_student_task_notification(
    db: AsyncSession,
    *,
    task: Task,
    student_id: UUID,
    teacher_id: UUID,
    notification_type: str,
    text: str,
) -> None:
    """Persist a task notification in class chat while limiting it to its recipient."""
    result = await db.execute(
        select(ChatRoom)
        .where(ChatRoom.session_id == task.session_id)
        .where(ChatRoom.room_type == ChatRoomType.PUBLIC)
        .limit(1)
    )
    room = result.scalar_one_or_none()
    if room is None:
        room = ChatRoom(tenant_id=task.tenant_id, session_id=task.session_id, room_type=ChatRoomType.PUBLIC)
        db.add(room)
        await db.flush()
    db.add(ChatMessage(
        tenant_id=task.tenant_id,
        session_id=task.session_id,
        room_id=room.id,
        sender_type=SenderType.TEACHER,
        sender_teacher_id=teacher_id,
        message_text=text,
        attachments={
            "is_notification": True,
            "notification_type": notification_type,
            "notification_data": {
                "task_id": str(task.id),
                "title": task.title,
                "task_type": task.task_type.value if task.task_type else "exercise",
                "student_id": str(student_id),
            },
        },
    ))
    await db.commit()


# Profile schemas
class ProfileResponse(BaseModel):
    first_name: str | None = None
    last_name: str | None = None
    email: str | None = None
    institution: str | None = None
    avatar_url: str | None = None
    ui_accent: str | None = None
    ui_theme: str | None = None


class ProfileUpdate(BaseModel):
    first_name: str | None = None
    last_name: str | None = None
    institution: str | None = None
    avatar_url: str | None = None
    ui_accent: str | None = None
    ui_theme: str | None = None


class CanvasUpsertRequest(BaseModel):
    title: str | None = None
    content_json: str
    base_version: int | None = None
    students_can_write: bool | None = None


class DocumentCorrectionUpdate(BaseModel):
    content_json: str


class PublishedDocumentUpdate(BaseModel):
    title: Optional[str] = Field(default=None, max_length=255)
    content_json: str


class ExerciseCorrectionUpdate(BaseModel):
    content: str


class OCRTranscriptionResponse(BaseModel):
    text: str
    engine: str
    confidence: float | None = None
    lines: list[dict] | None = None


# Profile endpoints
@router.get("/profile", response_model=ProfileResponse)
async def get_profile(
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    """Get current teacher's profile"""
    return ProfileResponse(
        first_name=teacher.first_name,
        last_name=teacher.last_name,
        email=teacher.email,
        institution=teacher.institution,
        avatar_url=teacher.avatar_url,
        ui_accent=teacher.ui_accent if teacher.ui_accent in TEACHER_ACCENTS else None,
        ui_theme=teacher.ui_theme if teacher.ui_theme in UI_THEMES else None,
    )


@router.put("/profile", response_model=ProfileResponse)
async def update_profile(
    request: ProfileUpdate,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    """Update current teacher's profile"""
    if request.first_name is not None:
        teacher.first_name = request.first_name
    if request.last_name is not None:
        teacher.last_name = request.last_name
    if request.institution is not None:
        teacher.institution = request.institution
    if request.avatar_url is not None:
        teacher.avatar_url = request.avatar_url
    if request.ui_accent is not None:
        if request.ui_accent not in TEACHER_ACCENTS:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid ui_accent")
        teacher.ui_accent = request.ui_accent
    if request.ui_theme is not None:
        if request.ui_theme not in UI_THEMES:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid ui_theme")
        teacher.ui_theme = request.ui_theme

    await db.commit()
    await db.refresh(teacher)

    return ProfileResponse(
        first_name=teacher.first_name,
        last_name=teacher.last_name,
        email=teacher.email,
        institution=teacher.institution,
        avatar_url=teacher.avatar_url,
        ui_accent=teacher.ui_accent,
        ui_theme=teacher.ui_theme,
    )

@router.post("/avatar")
async def upload_avatar(
    file: UploadFile = File(...),
    db: AsyncSession = Depends(get_db),
    teacher: User = Depends(get_current_teacher),
):
    """Upload teacher avatar to MinIO and store URL in profile."""
    if not file.content_type or not file.content_type.startswith('image/'):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="File must be an image")
    data = await file.read()
    if len(data) > 2 * 1024 * 1024:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Image must be under 2MB")

    ext = (file.filename or 'avatar.jpg').rsplit('.', 1)[-1].lower()
    if ext not in ('jpg', 'jpeg', 'png', 'webp', 'gif'):
        ext = 'jpg'
    storage_key = f"avatars/{teacher.id}.{ext}"
    storage_service.upload_file(storage_key, data, file.content_type or 'image/jpeg')

    avatar_url = f"/api/v1/media/avatar/{storage_key}"
    teacher.avatar_url = avatar_url
    await db.commit()
    return {"avatar_url": avatar_url}


@router.post("/ocr/transcribe", response_model=OCRTranscriptionResponse)
async def transcribe_assignment_image(
    teacher: Annotated[User, Depends(get_current_teacher)],
    file: UploadFile = File(...),
):
    """Transcribe a teacher-uploaded assignment image with a local OCR engine."""
    content_type = file.content_type or ""
    if content_type not in SUPPORTED_IMAGE_TYPES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Carica un'immagine JPG, PNG, WEBP o GIF.",
        )

    data = await file.read()
    max_bytes = settings.OCR_MAX_UPLOAD_SIZE_MB * 1024 * 1024
    if len(data) > max_bytes:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail=f"Immagine troppo grande. Limite: {settings.OCR_MAX_UPLOAD_SIZE_MB}MB.",
        )

    try:
        import asyncio

        result = await asyncio.to_thread(ocr_service.transcribe, data, content_type)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except OCRUnavailableError as exc:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)) from exc

    return OCRTranscriptionResponse(
        text=result.text,
        engine=result.engine,
        confidence=result.confidence,
        lines=result.lines,
    )


DEFAULT_MODULES = ["chatbot", "classification", "self_assessment", "chat", "notebook", "coding", "boards"]


async def _generate_unique_join_code(db: AsyncSession) -> str:
    join_code = generate_join_code()
    while True:
        result = await db.execute(select(Session).where(Session.join_code == join_code))
        if not result.scalar_one_or_none():
            return join_code
        join_code = generate_join_code()


class ClassWithRoleResponse(BaseModel):
    id: UUID
    tenant_id: UUID
    teacher_id: UUID
    name: str
    school_grade: Optional[str] = None
    created_at: datetime
    session_count: int = 0
    role: str  # 'owner' or 'invited'
    owner_name: Optional[str] = None
    school_tenant_id: Optional[UUID] = None
    school_name: Optional[str] = None

    class Config:
        from_attributes = True


@router.get("/schools")
async def list_teacher_schools(
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    rows = (await db.execute(
        select(Tenant)
        .join(TeacherSchoolMembership, TeacherSchoolMembership.school_tenant_id == Tenant.id)
        .where(TeacherSchoolMembership.teacher_id == teacher.id)
        .order_by(Tenant.name.asc())
    )).scalars().all()
    return [{"id": str(school.id), "name": school.name, "slug": school.slug} for school in rows]


@router.get("/classes")
async def list_classes(
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
    include_archived: bool = False,
):
    """List all classes the teacher owns or has been invited to"""
    # Get owned classes
    owned_query = (
        select(Class)
        .where(Class.teacher_id == teacher.id)
        .order_by(Class.created_at.desc())
    )
    # public teacherbot links host their guests in a system class: shown, so the teacher can follow every interaction
    owned_query = owned_query.where(or_(Class.is_system.is_(False), Class.name.startswith("Link pubblico · ")))
    if not include_archived:
        owned_query = owned_query.where(Class.archived_at.is_(None))
    result = await db.execute(owned_query)
    owned_classes = result.scalars().all()

    classes_response = []
    for cls in owned_classes:
        classes_response.append({
            "id": cls.id,
            "tenant_id": cls.tenant_id,
            "teacher_id": cls.teacher_id,
            "name": cls.name,
            "school_grade": cls.school_grade,
            "created_at": cls.created_at,
            "archived_at": cls.archived_at,
            "role": "owner",
            "owner_name": None,
            "school_tenant_id": cls.school_tenant_id,
        })

    # Get shared classes (via ClassTeacher)
    shared_query = (
        select(Class, User)
        .join(ClassTeacher, ClassTeacher.class_id == Class.id)
        .join(User, Class.teacher_id == User.id)
        .where(ClassTeacher.teacher_id == teacher.id)
        .order_by(Class.created_at.desc())
    )
    if not include_archived:
        shared_query = shared_query.where(Class.archived_at.is_(None))
    result = await db.execute(shared_query)
    for cls, owner in result.all():
        owner_name = f"{owner.first_name or ''} {owner.last_name or ''}".strip() or owner.email
        classes_response.append({
            "id": cls.id,
            "tenant_id": cls.tenant_id,
            "teacher_id": cls.teacher_id,
            "name": cls.name,
            "school_grade": cls.school_grade,
            "created_at": cls.created_at,
            "archived_at": cls.archived_at,
            "role": "invited",
            "owner_name": owner_name,
            "school_tenant_id": cls.school_tenant_id,
        })

    # Classes reached only through a directly shared session (SessionTeacher): the teacher sees
    # the class as a container for those sessions, not the rest of the class.
    listed_class_ids = {cls["id"] for cls in classes_response}
    session_shared_query = (
        select(Class, User)
        .join(Session, Session.class_id == Class.id)
        .join(SessionTeacher, SessionTeacher.session_id == Session.id)
        .join(User, Class.teacher_id == User.id)
        .where(SessionTeacher.teacher_id == teacher.id)
        .where(Session.deleted_at.is_(None))
        .distinct()
    )
    if not include_archived:
        session_shared_query = session_shared_query.where(Class.archived_at.is_(None))
    result = await db.execute(session_shared_query)
    for cls, owner in result.all():
        if cls.id in listed_class_ids:
            continue
        owner_name = f"{owner.first_name or ''} {owner.last_name or ''}".strip() or owner.email
        classes_response.append({
            "id": cls.id,
            "tenant_id": cls.tenant_id,
            "teacher_id": cls.teacher_id,
            "name": cls.name,
            "school_grade": cls.school_grade,
            "created_at": cls.created_at,
            "archived_at": cls.archived_at,
            "role": "session_shared",
            "owner_name": owner_name,
            "school_tenant_id": cls.school_tenant_id,
        })
        listed_class_ids.add(cls.id)

    class_ids = [cls["id"] for cls in classes_response]
    session_counts: dict[UUID, int] = {}
    if class_ids:
        counts_result = await db.execute(
            select(Session.class_id, func.count(Session.id))
            .where(Session.class_id.in_(class_ids))
            .where(Session.deleted_at.is_(None))
            .group_by(Session.class_id)
        )
        session_counts = {class_id: count for class_id, count in counts_result.all()}
    session_only_ids = [cls["id"] for cls in classes_response if cls["role"] == "session_shared"]
    if session_only_ids:
        shared_counts = await db.execute(
            select(Session.class_id, func.count(Session.id))
            .join(SessionTeacher, SessionTeacher.session_id == Session.id)
            .where(Session.class_id.in_(session_only_ids))
            .where(SessionTeacher.teacher_id == teacher.id)
            .where(Session.deleted_at.is_(None))
            .group_by(Session.class_id)
        )
        session_counts.update({class_id: count for class_id, count in shared_counts.all()})

    for cls in classes_response:
        cls["session_count"] = session_counts.get(cls["id"], 0)

    school_ids = {cls["school_tenant_id"] for cls in classes_response if cls.get("school_tenant_id")}
    school_names = {}
    if school_ids:
        school_names = {
            school.id: school.name
            for school in (await db.execute(select(Tenant).where(Tenant.id.in_(school_ids)))).scalars().all()
        }
    for cls in classes_response:
        cls["school_name"] = school_names.get(cls.get("school_tenant_id"))

    # Sort by created_at desc
    classes_response.sort(key=lambda x: x["created_at"], reverse=True)

    return classes_response


@router.post("/classes/{class_id}/archive")
async def archive_class(
    class_id: UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    if not await teacher_is_class_owner(db, teacher, class_id):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Only the class owner can archive it")
    class_ = (await db.execute(select(Class).where(Class.id == class_id))).scalar_one_or_none()
    if not class_:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Class not found")
    sessions = list((await db.execute(select(Session).where(Session.class_id == class_id))).scalars().all())
    if any(session.status in {SessionStatus.ACTIVE, SessionStatus.PAUSED} for session in sessions):
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Stop all class sessions before archiving the class")
    now = datetime.now(timezone.utc)
    class_.archived_at = now
    class_.archived_by_id = teacher.id
    for session in sessions:
        if session.deleted_at is None:
            session.status = SessionStatus.ENDED
            session.deleted_at = now
            session.deleted_by_id = teacher.id
            session.purge_after = now + timedelta(days=30)
    await db.commit()
    await _emit_platform_change(db, entity="class", action="archived", entity_id=class_id, class_id=class_id)
    return {"message": "Class archived", "class_id": str(class_id), "archived_at": now}


@router.post("/classes/{class_id}/restore")
async def restore_class(
    class_id: UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    if not await teacher_is_class_owner(db, teacher, class_id):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Only the class owner can restore it")
    class_ = (await db.execute(select(Class).where(Class.id == class_id))).scalar_one_or_none()
    if not class_:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Class not found")
    class_.archived_at = None
    class_.archived_by_id = None
    sessions = list((await db.execute(select(Session).where(Session.class_id == class_id))).scalars().all())
    for session in sessions:
        session.deleted_at = None
        session.deleted_by_id = None
        session.purge_after = None
        if session.status == SessionStatus.ENDED:
            session.status = SessionStatus.DRAFT
    await db.commit()
    await _emit_platform_change(db, entity="class", action="restored", entity_id=class_id, class_id=class_id)
    return {"message": "Class restored", "class_id": str(class_id)}


@router.post("/classes", response_model=ClassResponse)
async def create_class(
    request: ClassCreate,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    if request.school_grade and request.school_grade not in SCHOOL_GRADES:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid school_grade")

    if request.school_tenant_id:
        membership = (await db.execute(select(TeacherSchoolMembership.id).where(
            TeacherSchoolMembership.teacher_id == teacher.id,
            TeacherSchoolMembership.school_tenant_id == request.school_tenant_id,
        ))).scalar_one_or_none()
        if not membership:
            raise HTTPException(status_code=403, detail="Non appartieni all'istituto selezionato")

    class_ = Class(
        tenant_id=teacher.tenant_id,
        school_tenant_id=request.school_tenant_id,
        teacher_id=teacher.id,
        name=request.name,
        school_grade=request.school_grade,
    )
    db.add(class_)
    await db.commit()
    await db.refresh(class_)
    await _emit_platform_change(db, entity="class", action="created", entity_id=class_.id, class_id=class_.id)
    return class_


@router.patch("/classes/{class_id}", response_model=ClassResponse)
async def update_class(
    class_id: UUID,
    request: ClassCreate,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    # Allow access if owner or invited
    class_ = await get_class_with_access_check(db, teacher, class_id)
    if not class_:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Class not found")

    if request.school_grade and request.school_grade not in SCHOOL_GRADES:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid school_grade")

    class_.name = request.name
    class_.school_grade = request.school_grade
    if request.school_tenant_id != class_.school_tenant_id:
        if request.school_tenant_id:
            membership = (await db.execute(select(TeacherSchoolMembership.id).where(
                TeacherSchoolMembership.teacher_id == teacher.id,
                TeacherSchoolMembership.school_tenant_id == request.school_tenant_id,
            ))).scalar_one_or_none()
            if not membership:
                raise HTTPException(status_code=403, detail="Non appartieni all'istituto selezionato")
        class_.school_tenant_id = request.school_tenant_id
    await db.commit()
    await db.refresh(class_)
    await _emit_platform_change(db, entity="class", action="updated", entity_id=class_.id, class_id=class_.id)
    return class_


@router.get("/classes/{class_id}/sessions", response_model=list[SessionResponse])
async def list_sessions(
    class_id: UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
    include_deleted: bool = False,
):
    # Verify class access (owner or invited); otherwise fall back to directly shared sessions only.
    class_ = await get_class_with_access_check(db, teacher, class_id)
    query = select(Session).where(Session.class_id == class_id)
    if not class_:
        query = query.where(
            Session.id.in_(select(SessionTeacher.session_id).where(SessionTeacher.teacher_id == teacher.id))
        )
    if not include_deleted:
        query = query.where(Session.deleted_at.is_(None))
    result = await db.execute(query.order_by(Session.created_at.desc()))
    sessions = result.scalars().all()

    # Co-teacher names per session: class-level invitees apply to every session, plus direct session invitees.
    def _name(user: User) -> str:
        return f"{user.first_name or ''} {user.last_name or ''}".strip() or user.email

    class_co_teachers = [
        (user.id, _name(user))
        for user in (await db.execute(
            select(User).join(ClassTeacher, ClassTeacher.teacher_id == User.id).where(ClassTeacher.class_id == class_id)
        )).scalars().all()
    ]
    session_co_teachers: dict[UUID, list[tuple[UUID, str]]] = {}
    if sessions:
        rows = await db.execute(
            select(SessionTeacher.session_id, User)
            .join(User, SessionTeacher.teacher_id == User.id)
            .where(SessionTeacher.session_id.in_([s.id for s in sessions]))
        )
        for session_id, user in rows.all():
            session_co_teachers.setdefault(session_id, []).append((user.id, _name(user)))

    out = []
    for session in sessions:
        names: dict[UUID, str] = {}
        for user_id, name in class_co_teachers + session_co_teachers.get(session.id, []):
            if user_id != teacher.id:
                names.setdefault(user_id, name)
        item = SessionResponse.model_validate(session)
        item.co_teachers = sorted(names.values(), key=str.lower)
        out.append(item)
    return out


@router.post("/classes/{class_id}/sessions", response_model=SessionResponse)
async def create_session(
    class_id: UUID,
    request: SessionCreate,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    # Verify class access (owner or invited can create sessions)
    class_ = await get_class_with_access_check(db, teacher, class_id)
    if not class_:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Class not found")
    
    # Generate unique join code
    join_code = generate_join_code()
    while True:
        result = await db.execute(select(Session).where(Session.join_code == join_code))
        if not result.scalar_one_or_none():
            break
        join_code = generate_join_code()
    
    session = Session(
        tenant_id=class_.tenant_id,
        class_id=class_id,
        created_by_teacher_id=teacher.id,
        title=request.title,
        join_code=join_code,
        is_persistent=request.is_persistent,
        starts_at=request.starts_at,
        ends_at=request.ends_at,
    )
    db.add(session)
    await db.flush()
    
    # Create default modules
    for module_key in DEFAULT_MODULES:
        module = SessionModule(
            tenant_id=class_.tenant_id,
            session_id=session.id,
            module_key=module_key,
            is_enabled=True,
            config_json={},
        )
        db.add(module)
    
    await db.commit()
    await db.refresh(session)
    await _emit_platform_change(
        db,
        entity="session",
        action="created",
        entity_id=session.id,
        class_id=class_id,
        session_id=session.id,
        data={"title": session.title, "status": session.status.value},
    )
    return session


@router.patch("/sessions/{session_id}", response_model=SessionResponse)
async def update_session(
    session_id: UUID,
    request: SessionUpdate,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    # Verify session access (via class or direct invite)
    session_data = await get_session_with_access_check(db, teacher, session_id)
    if not session_data:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Session not found")
    session, _ = session_data
    previous_status = session.status
    
    if request.title is not None:
        session.title = request.title
    if request.status is not None:
        next_status = SessionStatus(request.status)
        if next_status == SessionStatus.ENDED and previous_status != SessionStatus.ENDED:
            session.join_code = await _generate_unique_join_code(db)
        session.status = next_status
    if request.is_persistent is not None:
        session.is_persistent = request.is_persistent
    if request.starts_at is not None:
        session.starts_at = request.starts_at
    if request.ends_at is not None:
        session.ends_at = request.ends_at
    if request.default_llm_provider is not None:
        session.default_llm_provider = request.default_llm_provider
    if request.default_llm_model is not None:
        session.default_llm_model = request.default_llm_model
    
    await db.commit()
    await db.refresh(session)

    if request.status is not None and session.status != previous_status:
        await sio.emit(
            "session_status_changed",
            {
                "session_id": str(session.id),
                "status": session.status.value,
            },
            room=f"session:{session.id}",
        )
        if session.status == SessionStatus.PAUSED:
            from app.realtime.gateway import revoke_student_session_access
            await revoke_student_session_access(
                str(session.id),
                "La sessione è in pausa. Potrai rientrare quando il docente la riaprirà.",
                session.status.value,
            )
        elif session.status == SessionStatus.ENDED:
            from app.realtime.gateway import revoke_student_session_access
            await revoke_student_session_access(
                str(session.id),
                "La sessione è terminata. Il codice di accesso non è più disponibile.",
                session.status.value,
            )

    await _emit_platform_change(
        db,
        entity="session",
        action="updated",
        entity_id=session.id,
        class_id=session.class_id,
        session_id=session.id,
        include_session_room=True,
        data={"title": session.title, "status": session.status.value},
    )

    return session


@router.post("/sessions/{session_id}/student-preview")
async def create_student_preview_token(
    session_id: UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    """Create or retrieve a preview student so the teacher can test the student interface."""
    session_data = await get_session_with_access_check(db, teacher, session_id)
    if not session_data:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Session not found")
    session, _ = session_data

    preview_nickname = "[Anteprima Docente]"
    result = await db.execute(
        select(SessionStudent)
        .where(SessionStudent.session_id == session_id)
        .where(SessionStudent.nickname == preview_nickname)
    )
    existing = result.scalar_one_or_none()

    if existing:
        existing.last_seen_at = datetime.utcnow()
        await db.commit()
        token = create_student_join_token(str(session_id), str(existing.id), preview_nickname)
        return {
            "token": token,
            "student_id": str(existing.id),
            "session_id": str(session_id),
            "session_title": session.title,
            "nickname": preview_nickname,
        }

    student = SessionStudent(
        tenant_id=session.tenant_id,
        session_id=session.id,
        nickname=preview_nickname,
        join_token="pending",
        last_seen_at=datetime.utcnow(),
    )
    db.add(student)
    await db.flush()
    token = create_student_join_token(str(session_id), str(student.id), preview_nickname)
    student.join_token = token
    await db.commit()

    return {
        "token": token,
        "student_id": str(student.id),
        "session_id": str(session_id),
        "session_title": session.title,
        "nickname": preview_nickname,
    }


@router.post("/sessions/{session_id}/students/{student_id}/subjective-view")
async def create_student_subjective_view_token(
    session_id: UUID,
    student_id: UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    """Issue a short-lived student-scoped token for an authorised teacher observer."""
    session_data = await get_session_with_access_check(db, teacher, session_id)
    if not session_data:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Session not found")
    session, _ = session_data

    result = await db.execute(
        select(SessionStudent)
        .where(SessionStudent.id == student_id)
        .where(SessionStudent.session_id == session_id)
    )
    student = result.scalar_one_or_none()
    if not student:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Student not found in session")

    token = create_student_join_token(
        str(session_id),
        str(student.id),
        student.nickname,
        extra_claims={
            "subjective_observer": True,
            "observer_teacher_id": str(teacher.id),
            # Shown to the student in the "your teacher is watching" banner.
            "observer_teacher_name": f"{teacher.first_name or ''} {teacher.last_name or ''}".strip() or teacher.email,
        },
        expires_delta=timedelta(minutes=30),
    )
    db.add(
        AuditEvent(
            tenant_id=student.tenant_id,
            session_id=session_id,
            actor_type="TEACHER",
            actor_user_id=teacher.id,
            event_type="STUDENT_SUBJECTIVE_VIEW_STARTED",
            payload_json={
                "student_id": str(student.id),
                "nickname": student.nickname,
            },
        )
    )
    await db.commit()

    return {
        "token": token,
        "student_id": str(student.id),
        "session_id": str(session.id),
        "session_title": session.title,
        "nickname": student.nickname,
    }


@router.post("/sessions/{session_id}/modules", response_model=list[SessionModuleResponse])
async def update_session_modules(
    session_id: UUID,
    request: SessionModulesRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    # Verify session access
    session_data = await get_session_with_access_check(db, teacher, session_id)
    if not session_data:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Session not found")
    session, _ = session_data
    
    updated_modules = []
    for module_update in request.modules:
        result = await db.execute(
            select(SessionModule)
            .where(SessionModule.session_id == session_id)
            .where(SessionModule.module_key == module_update.module_key)
        )
        module = result.scalar_one_or_none()
        
        if module:
            module.is_enabled = module_update.is_enabled
            if module_update.config_json is not None:
                module.config_json = module_update.config_json
        else:
            module = SessionModule(
                tenant_id=session.tenant_id,
                session_id=session_id,
                module_key=module_update.module_key,
                is_enabled=module_update.is_enabled,
                config_json=module_update.config_json or {},
            )
            db.add(module)
        
        updated_modules.append(module)
    
    await db.commit()
    for m in updated_modules:
        await db.refresh(m)
    
    return updated_modules


@router.get("/sessions/{session_id}/live")
async def get_session_live(
    session_id: UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    # Verify session access and get class name
    session_data = await get_session_with_access_check(db, teacher, session_id)
    if not session_data:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Session not found")
    session, class_ = session_data
    
    # Get all students for this session
    result = await db.execute(
        select(SessionStudent)
        .where(SessionStudent.session_id == session_id)
        .order_by(SessionStudent.created_at.desc())
    )
    students = result.scalars().all()
    
    # Get enabled modules
    result = await db.execute(
        select(SessionModule)
        .where(SessionModule.session_id == session_id)
    )
    modules = result.scalars().all()
    module_map = {m.module_key: m for m in modules}
    normalized_modules = []
    for module_key in DEFAULT_MODULES:
        module = module_map.get(module_key)
        normalized_modules.append({
            "module_key": module_key,
            "is_enabled": module.is_enabled if module else False,
        })
    for module in modules:
        if module.module_key not in DEFAULT_MODULES:
            normalized_modules.append({
                "module_key": module.module_key,
                "is_enabled": module.is_enabled,
            })
    
    return {
        "session": {
            "id": str(session.id),
            "class_id": str(class_.id),
            "title": session.title,
            "join_code": session.join_code,
            "status": session.status.value,
            "class_name": class_.name,
            "class_school_grade": class_.school_grade,
            "default_llm_provider": session.default_llm_provider,
            "default_llm_model": session.default_llm_model,
        },
        "students": [
            {
                "id": str(s.id),
                "nickname": s.nickname,
                "is_frozen": s.is_frozen,
                "joined_at": s.created_at.isoformat() if s.created_at else None,
                "last_activity_at": s.last_seen_at.isoformat() if s.last_seen_at else None,
            }
            for s in students
        ],
        "modules": normalized_modules,
    }


@router.patch("/sessions/{session_id}/modules/{module_key}")
async def toggle_module(
    session_id: UUID,
    module_key: str,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
    is_enabled: bool = True,
):
    """Enable or disable a module for a session"""
    # Verify session access and keep tenant data for newly enabled modules.
    session_data = await get_session_with_access_check(db, teacher, session_id)
    if not session_data:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Session not found")
    session, _ = session_data
    
    # Find or create module entry
    result = await db.execute(
        select(SessionModule)
        .where(SessionModule.session_id == session_id)
        .where(SessionModule.module_key == module_key)
    )
    module = result.scalar_one_or_none()
    
    if module:
        module.is_enabled = is_enabled
    else:
        module = SessionModule(
            tenant_id=session.tenant_id,
            session_id=session_id,
            module_key=module_key,
            is_enabled=is_enabled,
            config_json={},
        )
        db.add(module)
    
    await db.commit()
    await sio.emit("module_toggled", {"module_key": module_key, "is_enabled": is_enabled}, room=f"session:{session_id}")
    return {"message": f"Module {module_key} {'enabled' if is_enabled else 'disabled'}", "module_key": module_key, "is_enabled": is_enabled}


@router.post("/sessions/{session_id}/freeze/{student_id}")
async def freeze_student(
    session_id: UUID,
    student_id: UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
    reason: str = "Frozen by teacher",
):
    # Verify session access
    if not await teacher_can_access_session(db, teacher, session_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Session not found")
    
    result = await db.execute(
        select(SessionStudent)
        .where(SessionStudent.id == student_id)
        .where(SessionStudent.session_id == session_id)
    )
    student = result.scalar_one_or_none()
    if not student:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Student not found")
    
    student.is_frozen = True
    student.frozen_reason = reason

    # Log audit event
    audit = AuditEvent(
        tenant_id=student.tenant_id,
        session_id=session_id,
        actor_type="TEACHER",
        actor_user_id=teacher.id,
        event_type="USER_FROZEN",
        payload_json={"student_id": str(student_id), "reason": reason},
    )
    db.add(audit)

    await db.commit()
    await sio.emit("student_frozen_status", {"student_id": str(student_id), "is_frozen": True}, room=f"session:{session_id}")
    return {"message": "Student frozen", "student_id": str(student_id)}


@router.post("/sessions/{session_id}/unfreeze/{student_id}")
async def unfreeze_student(
    session_id: UUID,
    student_id: UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    # Verify session access
    if not await teacher_can_access_session(db, teacher, session_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Session not found")
    
    result = await db.execute(
        select(SessionStudent)
        .where(SessionStudent.id == student_id)
        .where(SessionStudent.session_id == session_id)
    )
    student = result.scalar_one_or_none()
    if not student:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Student not found")
    
    student.is_frozen = False
    student.frozen_reason = None

    await db.commit()
    await sio.emit("student_frozen_status", {"student_id": str(student_id), "is_frozen": False}, room=f"session:{session_id}")
    return {"message": "Student unfrozen", "student_id": str(student_id)}


@router.post("/sessions/{session_id}/students/{student_id}/push-teacherbot")
async def push_teacherbot_to_student(
    session_id: UUID,
    student_id: UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
    teacherbot_id: UUID = Query(...),
):
    """Push a teacherbot notification directly to a specific student"""
    from app.models.teacherbot import Teacherbot

    if not await teacher_can_access_session(db, teacher, session_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Session not found")

    # Verify the student is in this session
    student_result = await db.execute(
        select(SessionStudent)
        .where(SessionStudent.id == student_id)
        .where(SessionStudent.session_id == session_id)
    )
    student = student_result.scalar_one_or_none()
    if not student:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Student not found")

    # Verify the teacherbot belongs to this teacher
    bot_result = await db.execute(
        select(Teacherbot)
        .where(Teacherbot.id == teacherbot_id)
        .where(Teacherbot.teacher_id == teacher.id)
    )
    bot = bot_result.scalar_one_or_none()
    if not bot:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Teacherbot not found")

    # Emit teacherbot_published notification to the specific student's room
    await sio.emit(
        "chat_message",
        {
            "room_type": "PUBLIC",
            "session_id": str(session_id),
            "message": {
                "id": f"push-{student_id}-{teacherbot_id}",
                "sender_type": "SYSTEM",
                "text": f"Il docente ti ha inviato un assistente: {bot.name}",
                "created_at": datetime.utcnow().isoformat(),
                "is_notification": True,
                "notification_type": "teacherbot_published",
                "notification_data": {
                    "teacherbot_id": str(bot.id),
                    "name": bot.name,
                    "icon": bot.icon,
                    "color": bot.color,
                    "synopsis": bot.synopsis,
                },
            },
        },
        room=f"student:{student_id}",
    )

    return {"message": f"Teacherbot {bot.name} pushed to student {student.nickname}"}


class ResetStudentPasswordRequest(BaseModel):
    password: str


@router.post("/sessions/{session_id}/students/{student_id}/reset-password")
async def reset_student_password(
    session_id: UUID,
    student_id: UUID,
    request: ResetStudentPasswordRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    """Set a new password chosen by the teacher so the student can log back in with it."""
    if not await teacher_can_access_session(db, teacher, session_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Session not found")

    password = (request.password or "").strip()
    if len(password) < 8:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="La password deve essere di almeno 8 caratteri")
    if len(password) > 128:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Password troppo lunga")

    result = await db.execute(
        select(SessionStudent)
        .where(SessionStudent.id == student_id)
        .where(SessionStudent.session_id == session_id)
    )
    student = result.scalar_one_or_none()
    if not student:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Student not found")

    student.password_hash = await hash_password_async(password)
    db.add(AuditEvent(
        tenant_id=student.tenant_id,
        session_id=session_id,
        actor_type="TEACHER",
        actor_user_id=teacher.id,
        event_type="STUDENT_PASSWORD_RESET",
        payload_json={"student_id": str(student_id), "nickname": student.nickname},
    ))
    await db.commit()
    return {"message": "Password reset", "student_id": str(student_id), "nickname": student.nickname}


@router.delete("/sessions/{session_id}/students/{student_id}")
async def remove_student(
    session_id: UUID,
    student_id: UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    """Remove a student from a session (hard delete)"""
    # Verify session access
    if not await teacher_can_access_session(db, teacher, session_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Session not found")
    
    result = await db.execute(
        select(SessionStudent)
        .where(SessionStudent.id == student_id)
        .where(SessionStudent.session_id == session_id)
    )
    student = result.scalar_one_or_none()
    if not student:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Student not found")
    
    student_nickname = student.nickname
    
    # Log audit event before deletion
    audit = AuditEvent(
        tenant_id=student.tenant_id,
        session_id=session_id,
        actor_type="TEACHER",
        actor_user_id=teacher.id,
        event_type="USER_REMOVED",
        payload_json={"student_id": str(student_id), "nickname": student_nickname},
    )
    db.add(audit)
    
    # Delete the student (cascade will handle related records)
    await db.delete(student)
    await db.commit()
    
    return {"message": "Student removed", "student_id": str(student_id), "nickname": student_nickname}


async def _hard_delete_session(db: AsyncSession, session: Session) -> None:
    session_id = session.id

    # Delete all related records that don't have DB-level cascade.
    # Order matters: delete leaf tables first, then tables with FKs pointing at them.
    from app.models.task import Task, TaskSubmission
    from app.models.chat import ChatMessage
    from app.models.rag import RAGCitation, RAGEmbedding, RAGChunk, RAGDocument
    from app.models.llm import ConversationMessage, Conversation, AuditEvent
    from app.models.ml import MLDataset, MLExperiment, MLResult
    from app.models.assessment import QuizAttempt, BadgeAward
    from app.models.alert import ContentAlert
    from app.models.credits import CreditLimit, CreditTransaction
    from app.models.session_canvas import SessionCanvas
    from app.models.document_draft import DocumentDraft
    from app.models.file import File
    from app.models.teacherbot import TeacherbotConversation, TeacherbotMessage
    from app.models.session import SessionProfileOverride
    from app.models.shared_chat import SharedChatRoom

    conv_ids = select(Conversation.id).where(Conversation.session_id == session_id)
    task_ids = select(Task.id).where(Task.session_id == session_id)
    doc_ids = select(RAGDocument.id).where(RAGDocument.session_id == session_id)
    chunk_ids = select(RAGChunk.id).where(RAGChunk.document_id.in_(doc_ids))
    tc_ids = select(TeacherbotConversation.id).where(TeacherbotConversation.session_id == session_id)
    ml_exp_ids = select(MLExperiment.id).where(MLExperiment.session_id == session_id)
    student_ids = select(SessionStudent.id).where(SessionStudent.session_id == session_id)

    await db.execute(RAGCitation.__table__.delete().where(
        RAGCitation.conversation_message_id.in_(
            select(ConversationMessage.id).where(ConversationMessage.conversation_id.in_(conv_ids))
        )
    ))
    await db.execute(ConversationMessage.__table__.delete().where(
        ConversationMessage.conversation_id.in_(conv_ids)
    ))
    await db.execute(Conversation.__table__.delete().where(Conversation.session_id == session_id))
    await db.execute(MLResult.__table__.delete().where(MLResult.experiment_id.in_(ml_exp_ids)))
    await db.execute(MLExperiment.__table__.delete().where(MLExperiment.session_id == session_id))
    await db.execute(MLDataset.__table__.delete().where(MLDataset.session_id == session_id))
    await db.execute(RAGEmbedding.__table__.delete().where(RAGEmbedding.chunk_id.in_(chunk_ids)))
    await db.execute(RAGChunk.__table__.delete().where(RAGChunk.document_id.in_(doc_ids)))
    await db.execute(RAGDocument.__table__.delete().where(RAGDocument.session_id == session_id))
    await db.execute(AuditEvent.__table__.delete().where(AuditEvent.session_id == session_id))
    await db.execute(TeacherbotMessage.__table__.delete().where(
        TeacherbotMessage.conversation_id.in_(tc_ids)
    ))
    await db.execute(TeacherbotConversation.__table__.delete().where(
        TeacherbotConversation.session_id == session_id
    ))
    await db.execute(ContentAlert.__table__.delete().where(ContentAlert.session_id == session_id))
    await db.execute(QuizAttempt.__table__.delete().where(QuizAttempt.session_id == session_id))
    await db.execute(BadgeAward.__table__.delete().where(BadgeAward.session_id == session_id))
    # Student-level credit rows are not guaranteed to repeat the session_id.
    # Remove them by student ownership as well before deleting session_students.
    await db.execute(CreditTransaction.__table__.delete().where(or_(
        CreditTransaction.session_id == session_id,
        CreditTransaction.student_id.in_(student_ids),
    )))
    await db.execute(CreditLimit.__table__.delete().where(or_(
        CreditLimit.session_id == session_id,
        CreditLimit.student_id.in_(student_ids),
    )))
    await db.execute(SessionCanvas.__table__.delete().where(SessionCanvas.session_id == session_id))
    await db.execute(DocumentDraft.__table__.delete().where(DocumentDraft.session_id == session_id))
    await db.execute(File.__table__.delete().where(File.session_id == session_id))
    await db.execute(SharedChatRoom.__table__.delete().where(SharedChatRoom.session_id == session_id))
    await db.execute(SessionProfileOverride.__table__.delete().where(SessionProfileOverride.session_id == session_id))
    await db.execute(ChatMessage.__table__.delete().where(ChatMessage.session_id == session_id))
    await db.execute(ChatRoom.__table__.delete().where(ChatRoom.session_id == session_id))
    await db.execute(TaskSubmission.__table__.delete().where(or_(
        TaskSubmission.task_id.in_(task_ids),
        TaskSubmission.student_id.in_(student_ids),
    )))
    await db.execute(Task.__table__.delete().where(Task.session_id == session_id))
    # Do not rely on async ORM relationship loading during a destructive cascade.
    # Removing these direct children explicitly also keeps the deletion order stable
    # as new session-scoped features are introduced.
    await db.execute(SessionModule.__table__.delete().where(SessionModule.session_id == session_id))
    await db.execute(SessionStudent.__table__.delete().where(SessionStudent.session_id == session_id))

    await db.delete(session)


@router.delete("/sessions/{session_id}")
async def delete_session(
    session_id: UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
    confirm: bool = False,
):
    if not confirm:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Confirmation required. Set confirm=true to delete.",
        )

    if not await teacher_is_session_creator(db, teacher, session_id):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Solo il docente che ha creato la sessione può archiviarla")

    result = await db.execute(select(Session).where(Session.id == session_id))
    session = result.scalar_one_or_none()
    if not session:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Session not found")
    if session.status != SessionStatus.ENDED:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Stop the session before archiving it",
        )

    now = datetime.now(timezone.utc)
    session.deleted_at = now
    session.deleted_by_id = teacher.id
    session.purge_after = now + timedelta(days=30)
    await db.commit()
    await _emit_platform_change(
        db,
        entity="session",
        action="archived",
        entity_id=session_id,
        class_id=session.class_id,
        session_id=session_id,
    )

    return {
        "message": "Session moved to trash",
        "session_id": str(session_id),
        "deleted_at": session.deleted_at,
        "purge_after": session.purge_after,
    }


@router.post("/sessions/{session_id}/restore", response_model=SessionResponse)
async def restore_session(
    session_id: UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    if not await teacher_is_session_creator(db, teacher, session_id):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Solo il docente che ha creato la sessione può ripristinarla")

    result = await db.execute(select(Session).where(Session.id == session_id))
    session = result.scalar_one_or_none()
    if not session:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Session not found")

    session.deleted_at = None
    session.deleted_by_id = None
    session.purge_after = None
    if session.status == SessionStatus.ENDED:
        session.status = SessionStatus.DRAFT
    await db.commit()
    await db.refresh(session)
    await _emit_platform_change(
        db,
        entity="session",
        action="restored",
        entity_id=session_id,
        class_id=session.class_id,
        session_id=session_id,
    )
    return session


@router.delete("/sessions/{session_id}/permanent")
async def permanently_delete_session(
    session_id: UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
    confirm: bool = False,
):
    if not confirm:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Confirmation required. Set confirm=true to permanently delete.",
        )

    if not await teacher_is_session_creator(db, teacher, session_id):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Solo il docente che ha creato la sessione può eliminarla definitivamente")

    result = await db.execute(select(Session).where(Session.id == session_id))
    session = result.scalar_one_or_none()
    if not session:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Session not found")

    await _hard_delete_session(db, session)
    await db.commit()
    return {"message": "Session permanently deleted", "session_id": str(session_id)}


@router.delete("/classes/{class_id}/permanent")
async def permanently_delete_class(
    class_id: UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
    confirm: bool = False,
):
    if not confirm:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Confirmation required")
    if not await teacher_is_class_owner(db, teacher, class_id):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Only the class owner can permanently delete it")
    class_ = (await db.execute(select(Class).where(Class.id == class_id))).scalar_one_or_none()
    if not class_:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Class not found")
    if class_.archived_at is None:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Archive the class before permanently deleting it")

    sessions = list((await db.execute(select(Session).where(Session.class_id == class_id))).scalars().all())
    for session in sessions:
        await _hard_delete_session(db, session)

    from app.models.teacherbot import Teacherbot, TeacherbotPublication
    from app.models.rag import RAGDocument
    from app.models.credits import CreditLimit, CreditTransaction
    from app.models.file import File
    from app.models.ml import MLDataset

    class_task_ids = select(Task.id).where(Task.class_id == class_id)
    await db.execute(TaskSubmission.__table__.delete().where(TaskSubmission.task_id.in_(class_task_ids)))
    await db.execute(Task.__table__.delete().where(Task.class_id == class_id).where(Task.parent_uda_id.is_not(None)))
    await db.execute(Task.__table__.delete().where(Task.class_id == class_id))
    await db.execute(TeacherbotPublication.__table__.delete().where(TeacherbotPublication.class_id == class_id))
    # Account-level assets and accounting records are retained but detached from the deleted class.
    await db.execute(Teacherbot.__table__.update().where(Teacherbot.class_id == class_id).values(class_id=None))
    await db.execute(RAGDocument.__table__.update().where(RAGDocument.class_id == class_id).values(class_id=None))
    await db.execute(CreditLimit.__table__.update().where(CreditLimit.class_id == class_id).values(class_id=None))
    await db.execute(CreditTransaction.__table__.update().where(CreditTransaction.class_id == class_id).values(class_id=None))
    await db.execute(File.__table__.update().where(File.class_id == class_id).values(class_id=None))
    await db.execute(MLDataset.__table__.update().where(MLDataset.class_id == class_id).values(class_id=None))
    await db.delete(class_)
    await db.commit()
    return {"message": "Class permanently deleted", "class_id": str(class_id)}


@router.post("/sessions/trash/purge-expired")
async def purge_expired_sessions(
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    now = datetime.now(timezone.utc)
    result = await db.execute(
        select(Session)
        .join(Class, Session.class_id == Class.id)
        .where(Class.teacher_id == teacher.id)
        .where(Session.deleted_at.is_not(None))
        .where(Session.purge_after <= now)
    )
    sessions = result.scalars().all()
    for session in sessions:
        await _hard_delete_session(db, session)
    await db.commit()
    return {"message": "Expired sessions purged", "count": len(sessions)}


@router.post("/sessions/{session_id}/export")
async def export_session(
    session_id: UUID,
    background_tasks: BackgroundTasks,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    # Verify session access
    if not await teacher_can_access_session(db, teacher, session_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Session not found")
    
    # TODO: Enqueue export job via Celery
    export_id = str(session_id)  # Placeholder
    
    return {"message": "Export queued", "export_id": export_id}


@router.get("/sessions/{session_id}/audit")
async def get_session_audit(
    session_id: UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
    cursor: Optional[str] = None,
    limit: int = Query(50, le=100),
):
    # Verify session access
    if not await teacher_can_access_session(db, teacher, session_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Session not found")
    
    query = (
        select(AuditEvent)
        .where(AuditEvent.session_id == session_id)
        .order_by(AuditEvent.created_at.desc())
        .limit(limit)
    )
    
    if cursor:
        query = query.where(AuditEvent.created_at < datetime.fromisoformat(cursor))
    
    result = await db.execute(query)
    events = result.scalars().all()
    
    next_cursor = None
    if events and len(events) == limit:
        next_cursor = events[-1].created_at.isoformat()
    
    return {
        "events": [
            {
                "id": str(e.id),
                "event_type": e.event_type,
                "actor_type": e.actor_type,
                "payload": e.payload_json,
                "created_at": e.created_at.isoformat(),
            }
            for e in events
        ],
        "next_cursor": next_cursor,
    }


# ==================== TASK ENDPOINTS ====================

# ==================== DOCUMENT DRAFTS ====================


def _document_version_response(version: DocumentDraftVersion) -> dict:
    return {
        "id": str(version.id),
        "draft_id": str(version.draft_id),
        "title": version.title,
        "doc_type": version.doc_type,
        "content_json": version.content_json,
        "label": version.label,
        "created_at": version.created_at.isoformat(),
    }


async def _snapshot_document_draft(
    db: AsyncSession,
    draft: DocumentDraft,
    *,
    label: str,
    force: bool = False,
) -> DocumentDraftVersion | None:
    latest_result = await db.execute(
        select(DocumentDraftVersion)
        .where(DocumentDraftVersion.draft_id == draft.id)
        .where(DocumentDraftVersion.owner_teacher_id == draft.owner_teacher_id)
        .order_by(DocumentDraftVersion.created_at.desc())
        .limit(1)
    )
    latest = latest_result.scalar_one_or_none()
    if latest and not force and latest.title == draft.title and latest.doc_type == draft.doc_type and latest.content_json == draft.content_json:
        return latest
    if latest and not force:
        created_at = latest.created_at
        now = datetime.now(timezone.utc)
        if created_at.tzinfo is None:
            now = now.replace(tzinfo=None)
        if now - created_at < timedelta(minutes=5):
            return None
    version = DocumentDraftVersion(
        draft_id=draft.id,
        owner_teacher_id=draft.owner_teacher_id,
        title=draft.title,
        doc_type=draft.doc_type,
        content_json=draft.content_json,
        label=label[:120],
    )
    db.add(version)
    await db.flush()
    return version

def _draft_preview_json(content_json: str | None) -> str:
    """Catalogue-sized stand-in for a draft's content: just what a thumbnail paints (first slide, first
    page of text, first sheet rows). Full drafts can weigh megabytes (embedded pictures) and the catalogue
    lists them all at once."""
    raw = content_json or "{}"
    if len(raw) < 40_000:
        return raw
    try:
        content = json.loads(raw)
    except (TypeError, ValueError):
        return "{}"
    if not isinstance(content, dict):
        return "{}"
    keep: dict = {}
    for key, value in content.items():
        if key == "slides" and isinstance(value, list):
            first = value[0] if value and isinstance(value[0], dict) else None
            if first is not None:
                first = {**first, "blocks": [
                    b for b in first.get("blocks") or []
                    if isinstance(b, dict) and not (b.get("type") == "image" and len(str(b.get("content") or "")) > 150_000)
                ]}
            keep[key] = [first] if first is not None else []
        elif key in ("htmlContent", "content") and isinstance(value, str):
            keep[key] = value[:30_000]
        elif key == "data" and isinstance(value, list):
            keep[key] = [row[:7] if isinstance(row, list) else row for row in value[:8]]
        elif key == "items" and isinstance(value, list):
            keep[key] = []
        elif key == "previewImage" and isinstance(value, str):
            if len(value) <= 300_000:
                keep[key] = value
        elif len(json.dumps(value, ensure_ascii=False, default=str)) < 2_000:
            keep[key] = value
    return json.dumps(keep, ensure_ascii=False)


@router.get("/documents/drafts/{draft_id}")
async def get_document_draft(
    draft_id: UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    draft = (await db.execute(
        select(DocumentDraft).where(DocumentDraft.id == draft_id, DocumentDraft.owner_teacher_id == teacher.id)
    )).scalar_one_or_none()
    if not draft:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Draft not found")
    return {
        "id": str(draft.id), "title": draft.title, "doc_type": draft.doc_type, "content_json": draft.content_json,
        "session_id": str(draft.session_id) if draft.session_id else None,
        "authenticated": bool(draft.authenticated), "sealed_at": draft.sealed_at.isoformat() if draft.sealed_at else None,
        "created_at": draft.created_at.isoformat(), "updated_at": draft.updated_at.isoformat(),
    }


@router.get("/documents/drafts")
async def list_document_drafts(
    session_id: UUID | None = None,
    lite: bool = False,
    db: Annotated[AsyncSession, Depends(get_db)] = None,
    teacher: Annotated[User, Depends(get_current_teacher)] = None,
):
    query = select(DocumentDraft).where(DocumentDraft.owner_teacher_id == teacher.id)
    if session_id:
        if not await teacher_can_access_session(db, teacher, session_id):
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Session not found")
        query = query.where(DocumentDraft.session_id == session_id)
    result = await db.execute(query.order_by(DocumentDraft.updated_at.desc()))
    drafts = result.scalars().all()
    return [
        {
            "id": str(d.id),
            "title": d.title,
            "doc_type": d.doc_type,
            "content_json": _draft_preview_json(d.content_json) if lite else d.content_json,
            "lite": lite,
            "session_id": str(d.session_id) if d.session_id else None,
            "authenticated": bool(d.authenticated), "sealed_at": d.sealed_at.isoformat() if d.sealed_at else None,
            "created_at": d.created_at.isoformat(),
            "updated_at": d.updated_at.isoformat(),
        }
        for d in drafts
    ]


@router.get("/documents/shared")
async def list_shared_documents(
    class_id: UUID | None = None,
    session_id: UUID | None = None,
    db: Annotated[AsyncSession, Depends(get_db)] = None,
    teacher: Annotated[User, Depends(get_current_teacher)] = None,
):
    """List documents shared by the teacher and submitted by students."""
    if session_id and not await teacher_can_access_session(db, teacher, session_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Session not found")
    if class_id and not await teacher_can_access_class(db, teacher, class_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Class not found")

    base_conditions = []
    if session_id:
        base_conditions.append(Task.session_id == session_id)
    if class_id:
        base_conditions.append(Session.class_id == class_id)
    base_conditions.extend([
        Session.tenant_id == teacher.tenant_id,
        or_(
            Class.teacher_id == teacher.id,
            Class.id.in_(select(ClassTeacher.class_id).where(ClassTeacher.teacher_id == teacher.id)),
            Session.id.in_(select(SessionTeacher.session_id).where(SessionTeacher.teacher_id == teacher.id)),
        ),
    ])

    teacher_result = await db.execute(
        select(Task, Session, Class, User.first_name, User.last_name)
        .join(Session, Task.session_id == Session.id)
        .join(Class, Session.class_id == Class.id)
        .join(User, Class.teacher_id == User.id)
        .where(Task.task_type.in_([TaskType.LESSON, TaskType.PRESENTATION]))
        .where(Task.content_json.is_not(None))
        .where(*base_conditions)
        .order_by(Task.created_at.desc())
    )

    student_result = await db.execute(
        select(Task, TaskSubmission, SessionStudent, Session, Class)
        .join(TaskSubmission, TaskSubmission.task_id == Task.id)
        .join(SessionStudent, TaskSubmission.student_id == SessionStudent.id)
        .join(Session, Task.session_id == Session.id)
        .join(Class, Session.class_id == Class.id)
        .where(Task.task_type == TaskType.STUDENT_SUBMISSION)
        .where(TaskSubmission.content_json.is_not(None))
        .where(*base_conditions)
        .order_by(TaskSubmission.submitted_at.desc())
    )

    documents = []
    for task, session, class_, first_name, last_name in teacher_result.all():
        documents.append({
            "id": str(task.id),
            "task_id": str(task.id),
            "submission_id": None,
            "source": "teacher",
            "title": task.title,
            "doc_type": "presentation" if task.task_type == TaskType.PRESENTATION else "document",
            "content_json": task.content_json,
            "status": task.status.value if task.status else None,
            "created_at": task.created_at.isoformat(),
            "updated_at": task.updated_at.isoformat() if task.updated_at else task.created_at.isoformat(),
            "session_id": str(session.id),
            "session_name": session.title,
            "class_id": str(class_.id),
            "class_name": class_.name,
            "author_name": f"{first_name} {last_name}".strip() or "Docente",
        })

    for task, submission, student, session, class_ in student_result.all():
        title = task.title.replace("[Studente] ", "", 1)
        documents.append({
            "id": str(submission.id),
            "task_id": str(task.id),
            "submission_id": str(submission.id),
            "source": "student",
            "title": title,
            "doc_type": submission.content.split(":", 1)[0] if submission.content and ":" in submission.content else "document",
            "content_json": submission.content_json,
            "correction": _submission_correction(submission),
            "created_at": submission.submitted_at.isoformat(),
            "updated_at": submission.submitted_at.isoformat(),
            "session_id": str(session.id),
            "session_name": session.title,
            "class_id": str(class_.id),
            "class_name": class_.name,
            "author_name": student.nickname,
        })

    documents.sort(key=lambda item: item["updated_at"], reverse=True)
    return documents


@router.put("/documents/submissions/{submission_id}/correction")
async def upsert_document_correction(
    submission_id: UUID,
    request: DocumentCorrectionUpdate,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    result = await db.execute(
        select(TaskSubmission, Task)
        .join(Task, TaskSubmission.task_id == Task.id)
        .where(TaskSubmission.id == submission_id)
        .where(Task.task_type == TaskType.STUDENT_SUBMISSION)
    )
    row = result.first()
    if not row:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Submission not found")
    submission, task = row
    if not await teacher_can_access_session(db, teacher, task.session_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Submission not found")

    try:
        json.loads(request.content_json)
    except (TypeError, ValueError) as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Invalid document JSON") from exc

    previous = _submission_correction(submission) or {}
    # The editor autosaves the correction on every pause in typing: notify the student only when a
    # new correction round starts, not on each save of the same pending correction.
    starts_new_round = previous.get("status") != "pending"
    correction = {
        "status": "pending",
        "original_content_json": previous.get("original_content_json") or submission.content_json,
        "suggested_content_json": sanitize_document_draft_content_json(request.content_json),
        "teacher_id": str(teacher.id),
        "teacher_name": f"{teacher.first_name or ''} {teacher.last_name or ''}".strip() or "Docente",
        "updated_at": datetime.utcnow().isoformat(),
    }
    submission.corrections_json = json.dumps(correction, ensure_ascii=False)
    await db.commit()

    if starts_new_round:
        await _create_student_task_notification(
            db,
            task=task,
            student_id=submission.student_id,
            teacher_id=teacher.id,
            notification_type="task_correction",
            text=f"📝 Il docente ha preparato una correzione per: {task.title}",
        )
    return correction


@router.put("/documents/published/{task_id}")
async def update_published_document(
    task_id: UUID,
    request: PublishedDocumentUpdate,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    """Save edits to a document the teacher already shared in a session (content sent in the body,
    unlike the generic task PATCH whose query-string params cannot carry a whole document)."""
    result = await db.execute(
        select(Task)
        .where(Task.id == task_id)
        .where(Task.task_type.in_([TaskType.LESSON, TaskType.PRESENTATION]))
    )
    task = result.scalar_one_or_none()
    if not task or not await teacher_can_access_session(db, teacher, task.session_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Document not found")
    try:
        json.loads(request.content_json)
    except (TypeError, ValueError) as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Invalid document JSON") from exc

    if request.title is not None and request.title.strip():
        task.title = request.title.strip()
    task.content_json = sanitize_document_draft_content_json(request.content_json)
    await db.commit()
    await db.refresh(task)

    session_result = await db.execute(select(Session.class_id).where(Session.id == task.session_id))
    await _emit_platform_change(
        db,
        entity="task",
        action="updated",
        entity_id=task.id,
        class_id=session_result.scalar_one_or_none(),
        session_id=task.session_id,
        include_session_room=True,
        data={"title": task.title, "task_type": task.task_type.value, "status": task.status.value},
    )
    return {
        "id": str(task.id),
        "title": task.title,
        "content_json": task.content_json,
        "status": task.status.value,
        "updated_at": (task.updated_at or task.created_at).isoformat(),
    }


@router.post("/documents/drafts")
async def create_document_draft(
    request: DocumentDraftCreate,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    if request.session_id and not await teacher_can_access_session(db, teacher, request.session_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Session not found")
    draft = DocumentDraft(
        tenant_id=teacher.tenant_id,
        session_id=request.session_id,
        owner_teacher_id=teacher.id,
        title=request.title,
        doc_type=request.doc_type,
        content_json=sanitize_document_draft_content_json(request.content_json),
    )
    db.add(draft)
    await db.flush()
    await _snapshot_document_draft(db, draft, label="Versione iniziale", force=True)
    await db.commit()
    await db.refresh(draft)
    return {
        "id": str(draft.id),
        "title": draft.title,
        "doc_type": draft.doc_type,
        "content_json": draft.content_json,
        "session_id": str(draft.session_id) if draft.session_id else None,
        "authenticated": bool(draft.authenticated), "sealed_at": draft.sealed_at.isoformat() if draft.sealed_at else None,
        "created_at": draft.created_at.isoformat(),
        "updated_at": draft.updated_at.isoformat(),
    }


@router.patch("/documents/drafts/{draft_id}")
async def update_document_draft(
    draft_id: UUID,
    request: DocumentDraftUpdate,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    result = await db.execute(
        select(DocumentDraft)
        .where(DocumentDraft.id == draft_id)
        .where(DocumentDraft.owner_teacher_id == teacher.id)
    )
    draft = result.scalar_one_or_none()
    if not draft:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Draft not found")
    if request.session_id and not await teacher_can_access_session(db, teacher, request.session_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Session not found")
    if draft.sealed_at:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Documento consegnato e sigillato: non si può più modificare.")
    if draft.authenticated and request.doc_type not in (None, "document"):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Una scrittura autenticata resta un documento di testo.")
    has_changes = any([
        request.title is not None and request.title != draft.title,
        request.doc_type is not None and request.doc_type != draft.doc_type,
        request.content_json is not None and request.content_json != draft.content_json,
        request.session_id is not None and request.session_id != draft.session_id,
    ])
    if has_changes:
        await _snapshot_document_draft(db, draft, label="Salvataggio automatico")
    if request.title is not None:
        draft.title = request.title
    if request.doc_type is not None:
        draft.doc_type = request.doc_type
    if request.content_json is not None:
        draft.content_json = sanitize_document_draft_content_json(request.content_json)
    if request.session_id is not None:
        draft.session_id = request.session_id
    await db.commit()
    await db.refresh(draft)
    return {
        "id": str(draft.id),
        "title": draft.title,
        "doc_type": draft.doc_type,
        "content_json": draft.content_json,
        "session_id": str(draft.session_id) if draft.session_id else None,
        "authenticated": bool(draft.authenticated), "sealed_at": draft.sealed_at.isoformat() if draft.sealed_at else None,
        "created_at": draft.created_at.isoformat(),
        "updated_at": draft.updated_at.isoformat(),
    }


@router.get("/documents/drafts/{draft_id}/versions")
async def list_document_draft_versions(
    draft_id: UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    draft_result = await db.execute(
        select(DocumentDraft.id)
        .where(DocumentDraft.id == draft_id)
        .where(DocumentDraft.owner_teacher_id == teacher.id)
    )
    if draft_result.scalar_one_or_none() is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Draft not found")
    result = await db.execute(
        select(DocumentDraftVersion)
        .where(DocumentDraftVersion.draft_id == draft_id)
        .where(DocumentDraftVersion.owner_teacher_id == teacher.id)
        .order_by(DocumentDraftVersion.created_at.desc())
        .limit(50)
    )
    return [_document_version_response(version) for version in result.scalars().all()]


@router.post("/documents/drafts/{draft_id}/versions")
async def create_document_draft_version(
    draft_id: UUID,
    request: DocumentVersionCreate,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    result = await db.execute(
        select(DocumentDraft)
        .where(DocumentDraft.id == draft_id)
        .where(DocumentDraft.owner_teacher_id == teacher.id)
    )
    draft = result.scalar_one_or_none()
    if not draft:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Draft not found")
    version = await _snapshot_document_draft(
        db,
        draft,
        label=(request.label or "Versione manuale").strip() or "Versione manuale",
        force=True,
    )
    await db.commit()
    if version is None:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Version unchanged")
    await db.refresh(version)
    return _document_version_response(version)


@router.post("/documents/drafts/{draft_id}/versions/{version_id}/restore")
async def restore_document_draft_version(
    draft_id: UUID,
    version_id: UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    draft_result = await db.execute(
        select(DocumentDraft)
        .where(DocumentDraft.id == draft_id)
        .where(DocumentDraft.owner_teacher_id == teacher.id)
    )
    draft = draft_result.scalar_one_or_none()
    if not draft:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Draft not found")
    if draft.authenticated:
        # A restore writes text no keystroke produced: it would break the authenticated log.
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Nella scrittura autenticata non si ripristinano versioni: il testo si scrive solo da tastiera.")
    version_result = await db.execute(
        select(DocumentDraftVersion)
        .where(DocumentDraftVersion.id == version_id)
        .where(DocumentDraftVersion.draft_id == draft_id)
        .where(DocumentDraftVersion.owner_teacher_id == teacher.id)
    )
    version = version_result.scalar_one_or_none()
    if not version:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Version not found")
    await _snapshot_document_draft(db, draft, label="Prima del ripristino", force=True)
    draft.title = version.title
    draft.doc_type = version.doc_type
    draft.content_json = version.content_json
    await db.commit()
    await db.refresh(draft)
    return {
        "id": str(draft.id),
        "title": draft.title,
        "doc_type": draft.doc_type,
        "content_json": draft.content_json,
        "session_id": str(draft.session_id) if draft.session_id else None,
        "created_at": draft.created_at.isoformat(),
        "updated_at": draft.updated_at.isoformat(),
    }


@router.delete("/documents/drafts/{draft_id}")
async def delete_document_draft(
    draft_id: UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    result = await db.execute(
        select(DocumentDraft)
        .where(DocumentDraft.id == draft_id)
        .where(DocumentDraft.owner_teacher_id == teacher.id)
    )
    draft = result.scalar_one_or_none()
    if not draft:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Draft not found")
    await db.delete(draft)
    await db.commit()
    return {"status": "deleted"}


@router.get("/sessions/{session_id}/canvas")
async def get_session_canvas(
    session_id: UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
    canvas_name: str = Query("Lavagna collaborativa", min_length=1, max_length=240),
):
    if not await teacher_can_access_session(db, teacher, session_id):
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
    teacher: Annotated[User, Depends(get_current_teacher)],
    canvas_name: str = Query("Lavagna collaborativa", min_length=1, max_length=240),
):
    session_data = await get_session_with_access_check(db, teacher, session_id)
    if not session_data:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Session not found")
    session, _ = session_data

    canvas_key = normalize_canvas_key(canvas_name)
    desired_canvas_key = normalize_canvas_key(request.title or canvas_name)
    result = await db.execute(
        select(SessionCanvas)
        .where(SessionCanvas.session_id == session_id)
        .where(SessionCanvas.canvas_key == canvas_key)
    )
    canvas = result.scalar_one_or_none()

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
            tenant_id=session.tenant_id,
            session_id=session_id,
            canvas_key=desired_canvas_key,
            title=request.title or "Lavagna collaborativa",
            content_json=request.content_json,
            version=1,
            students_can_write=request.students_can_write or False,
            updated_by_teacher_id=teacher.id,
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
        canvas.updated_by_teacher_id = teacher.id
        canvas.updated_by_student_id = None
        if request.students_can_write is not None:
            canvas.students_can_write = request.students_can_write

    await db.commit()
    await db.refresh(canvas)

    payload = {
        "session_id": str(canvas.session_id),
        "canvas_key": canvas.canvas_key,
        "title": canvas.title,
        "content_json": canvas.content_json,
        "version": canvas.version,
        "updated_at": canvas.updated_at.isoformat() if canvas.updated_at else None,
        "updated_by": {"type": "teacher", "id": str(teacher.id)},
        "students_can_write": canvas.students_can_write,
    }
    await sio.emit("canvas_updated", payload, room=f"session:{session_id}")
    return payload

@router.get("/sessions/{session_id}/tasks")
async def list_tasks(
    session_id: UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    """List all tasks for a session"""
    # Verify session access
    if not await teacher_can_access_session(db, teacher, session_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Session not found")
    
    result = await db.execute(
        select(Task, User.first_name, User.last_name)
        .join(Session, Task.session_id == Session.id)
        .join(Class, Session.class_id == Class.id)
        .join(User, Class.teacher_id == User.id)
        .where(Task.session_id == session_id)
        .order_by(Task.created_at.desc())
    )
    rows = result.all()
    task_ids = [t.id for t, _, _ in rows]
    submissions_by_task: dict[UUID, list[TaskSubmission]] = {}
    if task_ids:
        submissions_result = await db.execute(
            select(TaskSubmission).where(TaskSubmission.task_id.in_(task_ids))
        )
        for submission in submissions_result.scalars().all():
            submissions_by_task.setdefault(submission.task_id, []).append(submission)
        submissions_by_task = {
            task_id: _latest_submissions_by_student(submissions)
            for task_id, submissions in submissions_by_task.items()
        }
    
    return [
        {
            "id": str(t.id),
            "title": t.title,
            "description": t.description,
            "task_type": t.task_type.value if t.task_type else "exercise",
            "status": t.status.value if t.status else "draft",
            "due_at": task_due_at_iso(t.due_at),
            "points": t.points,
            "content_json": t.content_json,
            "created_at": t.created_at.isoformat(),
            "author_name": f"{fn} {ln}".strip() or "Docente",
            "submission_count": len(submissions_by_task.get(t.id, [])),
            "score_summary": _task_score_summary(t, submissions_by_task.get(t.id, [])),
            "submission_scores": [
                {
                    "student_id": str(sub.student_id),
                    "score": display_score,
                }
                for sub in submissions_by_task.get(t.id, [])
                if (display_score := _display_submission_score(t.task_type, sub.content, sub.score))
            ],
        }
        for t, fn, ln in rows
    ]


@router.post("/sessions/{session_id}/tasks")
async def create_task(
    session_id: UUID,
    request: TaskCreate,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    """Create a new task for a session"""
    # Verify session access
    session_data = await get_session_with_access_check(db, teacher, session_id)
    if not session_data:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Session not found")
    session, _ = session_data

    # Determine if this should be auto-published (lessons and presentations)
    task_type = TaskType(request.task_type) if request.task_type in [t.value for t in TaskType] else TaskType.EXERCISE
    auto_publish = task_type in [TaskType.LESSON, TaskType.PRESENTATION] and request.status != TaskStatus.DRAFT.value

    task = Task(
        tenant_id=session.tenant_id,
        session_id=session_id,
        title=request.title,
        description=request.description,
        task_type=task_type,
        status=TaskStatus.PUBLISHED if auto_publish else TaskStatus.DRAFT,
        due_at=task_due_at_for_storage(request.due_at),
        points=request.points,
        content_json=sanitize_document_draft_content_json(request.content_json),
    )
    db.add(task)
    await db.commit()
    await db.refresh(task)

    # If auto-published (lesson/presentation), create chat message and emit socket event
    if auto_publish:
        # Get or create public chat room
        result = await db.execute(
            select(ChatRoom)
            .where(ChatRoom.session_id == session_id)
            .where(ChatRoom.room_type == ChatRoomType.PUBLIC)
            .limit(1)
        )
        room = result.scalar_one_or_none()
        if not room:
            room = ChatRoom(
                tenant_id=session.tenant_id,
                session_id=session_id,
                room_type=ChatRoomType.PUBLIC,
            )
            db.add(room)
            await db.commit()
            await db.refresh(room)

        # Determine message text and icon based on type
        if task_type == TaskType.PRESENTATION:
            msg_text = f"📊 Nuova presentazione disponibile: {task.title}"
            type_label = "presentation"
        else:
            msg_text = f"📄 Nuovo documento disponibile: {task.title}"
            type_label = "lesson"

        # Create chat message
        import json
        chat_message = ChatMessage(
            tenant_id=session.tenant_id,
            session_id=session_id,
            room_id=room.id,
            sender_type=SenderType.TEACHER,
            sender_teacher_id=teacher.id,
            message_text=msg_text,
            attachments=[{
                "type": "task_link",
                "task_id": str(task.id),
                "task_type": type_label,
                "title": task.title
            }]
        )
        db.add(chat_message)
        await db.commit()
        await db.refresh(chat_message)

        # Emit socket event to notify students
        await sio.emit(
            "chat_message",
            {
                "room_type": "PUBLIC",
                "session_id": str(session_id),
                "message": {
                    "id": str(chat_message.id),
                    "sender_type": "TEACHER",
                    "sender_id": str(teacher.id),
                    "sender_name": "Docente",
                    "text": msg_text,
                    "created_at": chat_message.created_at.isoformat(),
                    "is_notification": True,
                    "notification_type": type_label,
                    "notification_data": {
                        "task_id": str(task.id),
                        "title": task.title,
                        "task_type": type_label
                    },
                },
            },
            room=f"session:{session_id}",
        )

    await _emit_platform_change(
        db,
        entity="task",
        action="published" if task.status == TaskStatus.PUBLISHED else "created",
        entity_id=task.id,
        class_id=session.class_id,
        session_id=session_id,
        include_session_room=True,
        data={"title": task.title, "task_type": task.task_type.value, "status": task.status.value},
    )

    return {
        "id": str(task.id),
        "title": task.title,
        "description": task.description,
        "task_type": task.task_type.value,
        "status": task.status.value,
        "due_at": task_due_at_iso(task.due_at),
        "points": task.points,
        "content_json": task.content_json,
        "created_at": task.created_at.isoformat(),
    }


@router.patch("/sessions/{session_id}/tasks/{task_id}")
async def update_task(
    session_id: UUID,
    task_id: UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
    title: str = None,
    description: str = None,
    new_status: str = None,
    due_at: datetime = None,
    clear_due_at: bool = False,
    points: str = None,
    content_json: str = None,
):
    """Update a task"""
    # Verify session access
    session_data = await get_session_with_access_check(db, teacher, session_id)
    if not session_data:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Session not found")
    session, _ = session_data
    
    result = await db.execute(
        select(Task)
        .where(Task.id == task_id)
        .where(Task.session_id == session_id)
    )
    task = result.scalar_one_or_none()
    if not task:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Task not found")
    
    old_status = task.status
    
    if title is not None:
        task.title = title
    if description is not None:
        task.description = description
    if new_status is not None and new_status in [s.value for s in TaskStatus]:
        task.status = TaskStatus(new_status)
    if clear_due_at:
        task.due_at = None
    elif due_at is not None:
        task.due_at = task_due_at_for_storage(due_at)
    if points is not None:
        task.points = points
    if content_json is not None:
        task.content_json = sanitize_document_draft_content_json(content_json)

    # If task was just published, send notification to students
    just_published = old_status != TaskStatus.PUBLISHED and task.status == TaskStatus.PUBLISHED
    if just_published:
        # Get or create public chat room
        result = await db.execute(
            select(ChatRoom)
            .where(ChatRoom.session_id == session_id)
            .where(ChatRoom.room_type == ChatRoomType.PUBLIC)
            .limit(1)
        )
        room = result.scalar_one_or_none()
        if not room:
            room = ChatRoom(
                tenant_id=session.tenant_id,
                session_id=session_id,
                room_type=ChatRoomType.PUBLIC,
            )
            db.add(room)
            await db.flush()
        
        # Save notification message to chat
        notification_text = f"📋 Nuovo compito: {task.title}"
        chat_message = ChatMessage(
            tenant_id=session.tenant_id,
            session_id=session_id,
            room_id=room.id,
            sender_type=SenderType.TEACHER,
            sender_teacher_id=teacher.id,
            message_text=notification_text,
            attachments={
                "is_notification": True,
                "notification_type": task.task_type.value if task.task_type else "exercise",
                "notification_data": {
                    "task_id": str(task.id),
                    "title": task.title,
                    "task_type": task.task_type.value if task.task_type else "exercise",
                },
            },
        )
        db.add(chat_message)

    # Persist the status and notification together, so a failed notification
    # cannot leave the task published without notifying students.
    await db.commit()
    await db.refresh(task)

    if just_published:
        # Emit Socket.IO event to all students in session
        # Only emit task_published - the frontend will create the notification message
        await sio.emit(
            "task_published",
            {
                "task_id": str(task.id),
                "title": task.title,
                "task_type": task.task_type.value if task.task_type else "exercise",
            },
            room=f"session:{session_id}",
        )

    await _emit_platform_change(
        db,
        entity="task",
        action="published" if old_status != TaskStatus.PUBLISHED and task.status == TaskStatus.PUBLISHED else "updated",
        entity_id=task.id,
        class_id=session.class_id,
        session_id=session_id,
        include_session_room=True,
        data={"title": task.title, "task_type": task.task_type.value, "status": task.status.value},
    )
    
    return {
        "id": str(task.id),
        "title": task.title,
        "description": task.description,
        "task_type": task.task_type.value,
        "status": task.status.value,
        "due_at": task_due_at_iso(task.due_at),
        "points": task.points,
        "content_json": task.content_json,
    }


@router.delete("/sessions/{session_id}/tasks/{task_id}")
async def delete_task(
    session_id: UUID,
    task_id: UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    """Delete a task"""
    # Verify session access
    if not await teacher_can_access_session(db, teacher, session_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Session not found")
    
    result = await db.execute(
        select(Task)
        .where(Task.id == task_id)
        .where(Task.session_id == session_id)
    )
    task = result.scalar_one_or_none()
    if not task:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Task not found")
    
    await db.delete(task)
    await db.commit()
    await _emit_platform_change(
        db,
        entity="task",
        action="deleted",
        entity_id=task_id,
        session_id=session_id,
        include_session_room=True,
    )
    
    return {"message": "Task deleted"}


@router.get("/sessions/{session_id}/tasks/{task_id}/submissions")
async def get_task_submissions(
    session_id: UUID,
    task_id: UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    """Get all submissions for a task"""
    # Verify session access
    if not await teacher_can_access_session(db, teacher, session_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Session not found")
    
    task_result = await db.execute(
        select(Task)
        .where(Task.id == task_id)
        .where(Task.session_id == session_id)
    )
    task = task_result.scalar_one_or_none()
    if not task:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Task not found")

    result = await db.execute(
        select(TaskSubmission, SessionStudent)
        .join(SessionStudent, TaskSubmission.student_id == SessionStudent.id)
        .where(TaskSubmission.task_id == task_id)
        .order_by(TaskSubmission.submitted_at.desc())
    )
    rows = result.all()
    latest_rows = []
    seen_students: set[UUID] = set()
    for sub, student in rows:
        if sub.student_id in seen_students:
            continue
        seen_students.add(sub.student_id)
        latest_rows.append((sub, student))

    response = []
    for sub, student in latest_rows:
        display_score = _display_submission_score(task.task_type, sub.content, sub.score)
        parsed_score = _parse_submission_score(display_score) if task.task_type == TaskType.QUIZ else None
        response.append({
            "id": str(sub.id),
            "student_id": str(sub.student_id),
            "student_nickname": student.nickname,
            "content": sub.content,
            "content_json": sub.content_json,
            "submitted_at": sub.submitted_at.isoformat(),
            "score": display_score,
            "score_percent": round(parsed_score[0] / parsed_score[1] * 100) if parsed_score else None,
            "result_kind": "quiz" if task.task_type == TaskType.QUIZ else "completion",
            "feedback": sub.feedback,
            "feedback_draft": _json_object(sub.feedback_draft_json),
            "answer_feedback": _json_object(sub.answer_feedback_json),
            "feedback_published_at": sub.feedback_published_at.isoformat() if sub.feedback_published_at else None,
            "correction": _submission_correction(sub),
        })
    return response


async def _load_task_results(db: AsyncSession, teacher: User, session_id: UUID, task_id: UUID):
    from app.services.task_results import build_task_results

    if not await teacher_can_access_session(db, teacher, session_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Session not found")
    session = (await db.execute(select(Session).where(Session.id == session_id))).scalar_one_or_none()
    task = (
        await db.execute(select(Task).where(Task.id == task_id).where(Task.session_id == session_id))
    ).scalar_one_or_none()
    if not session or not task:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Task not found")
    students = (
        await db.execute(select(SessionStudent).where(SessionStudent.session_id == session_id))
    ).scalars().all()
    submissions = (
        await db.execute(select(TaskSubmission).where(TaskSubmission.task_id == task_id))
    ).scalars().all()
    results = build_task_results(task, students, _latest_submissions_by_student(list(submissions)))
    return session, task, results


@router.get("/sessions/{session_id}/tasks/{task_id}/results")
async def get_task_results(
    session_id: UUID,
    task_id: UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    """Students × questions matrix (all session students, submitted or not) plus per-question stats."""
    _, _, results = await _load_task_results(db, teacher, session_id, task_id)
    return results


def _download_filename(title: str, ext: str) -> str:
    safe = re.sub(r"[^A-Za-z0-9._-]+", "_", unicodedata.normalize("NFKD", title).encode("ascii", "ignore").decode()).strip("_")
    return f"{safe or 'compito'}.{ext}"


@router.get("/sessions/{session_id}/tasks/{task_id}/results.csv")
async def export_task_results_csv(
    session_id: UUID,
    task_id: UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    from app.services.task_results import results_csv

    _, task, results = await _load_task_results(db, teacher, session_id, task_id)
    return Response(
        content=results_csv(results),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{_download_filename(task.title, "csv")}"'},
    )


class TaskReportRequest(BaseModel):
    # Result of a previous /analyze call; passing it avoids spending credits twice.
    analysis: Optional[dict] = None


@router.post("/sessions/{session_id}/tasks/{task_id}/report.pdf")
async def export_task_report_pdf(
    session_id: UUID,
    task_id: UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
    body: TaskReportRequest = TaskReportRequest(),
):
    from app.services.task_results import results_report_pdf

    session, task, results = await _load_task_results(db, teacher, session_id, task_id)
    pdf = await asyncio.to_thread(results_report_pdf, results, session.title, body.analysis)
    return Response(
        content=pdf,
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="{_download_filename(task.title, "pdf")}"'},
    )


@router.put("/sessions/{session_id}/tasks/{task_id}/submissions/{submission_id}/correction")
async def upsert_exercise_correction(
    session_id: UUID,
    task_id: UUID,
    submission_id: UUID,
    request: ExerciseCorrectionUpdate,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    """Store a tracked, read-only correction for an open exercise response."""
    if not await teacher_can_access_session(db, teacher, session_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Session not found")

    result = await db.execute(
        select(TaskSubmission, Task)
        .join(Task, TaskSubmission.task_id == Task.id)
        .where(TaskSubmission.id == submission_id)
        .where(TaskSubmission.task_id == task_id)
        .where(Task.session_id == session_id)
        .where(Task.task_type == TaskType.EXERCISE)
    )
    row = result.first()
    if not row:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Submission not found")

    submission, task = row
    original_content = (submission.content or "").strip()
    corrected_content = request.content.strip()
    if not corrected_content:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Correction content required")
    if corrected_content == original_content:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Correction has no changes")

    previous = _submission_correction(submission) or {}
    correction = {
        "kind": "exercise_inline",
        "status": "pending",
        "original_content": previous.get("original_content") or submission.content or "",
        "suggested_content": corrected_content,
        "teacher_id": str(teacher.id),
        "teacher_name": f"{teacher.first_name or ''} {teacher.last_name or ''}".strip() or "Docente",
        "updated_at": datetime.utcnow().isoformat(),
        "read_at": None,
    }
    submission.corrections_json = json.dumps(correction, ensure_ascii=False)
    await db.commit()

    await sio.emit(
        "task_correction",
        {
            "task_id": str(task.id),
            "submission_id": str(submission.id),
            "student_id": str(submission.student_id),
        },
        room=f"session:{session_id}",
    )
    return correction


def _parse_quiz_questions(data: dict) -> list:
    """Extract questions list from task content_json."""
    return data.get("questions") or data.get("domande") or []


def _parse_quiz_submissions(content_json: str) -> list:
    """Parse student's quiz answer list from submission content_json."""
    import json as _json
    try:
        data = _json.loads(content_json)
        if isinstance(data, list):
            return data
        if isinstance(data, dict):
            return data.get("answers") or data.get("risposte") or []
    except Exception:
        pass
    return []


def _build_quiz_cross_reference(task_data: dict, submissions: list) -> str:
    """
    Build a per-question breakdown: for each question show the expected answer
    and what every student actually answered. This lets the LLM compare directly.
    """
    questions = _parse_quiz_questions(task_data)
    if not questions:
        return ""

    lines = []

    for i, q in enumerate(questions):
        text = q.get("text") or q.get("question") or q.get("domanda") or f"Domanda {i+1}"
        opts = q.get("options") or q.get("opzioni") or []
        correct_idx = next((q[k] for k in ("correct", "correctIndex", "correct_index") if isinstance(q.get(k), int)), None)
        explanation = q.get("explanation") or q.get("spiegazione") or ""

        lines.append(f"**Domanda {i+1}:** {text}")
        if opts:
            for j, opt in enumerate(opts):
                marker = "✓" if j == correct_idx else " "
                lines.append(f"  [{marker}] {chr(65+j)}. {opt}")
        if q.get("sampleAnswer"):
            lines.append(f"  Risposta di riferimento (domanda aperta): {q['sampleAnswer']}")
        if explanation:
            lines.append(f"  📝 Spiegazione: {explanation}")

        # Per-student answers for this question
        student_rows = []
        for sub, student in submissions:
            answers = _parse_quiz_submissions(sub.content_json or "")
            # Find the answer for this question index
            answer_item = next(
                (a for a in answers if i in (a.get("question_index"), a.get("questionIndex"))),
                None
            )
            if answer_item is None:
                student_rows.append(f"  - **{student.nickname}**: *(non risposto)*")
            else:
                chosen_idx = answer_item.get("selected_index", answer_item.get("selectedIndex"))
                chosen = answer_item.get("selected_answer") or answer_item.get("text") or answer_item.get("risposta")
                if chosen is None and answer_item.get("value") is not None:
                    chosen = f"{answer_item['value']} (slider)"
                if not chosen and isinstance(chosen_idx, int) and 0 <= chosen_idx < len(opts):
                    chosen = opts[chosen_idx]
                chosen = chosen or "?"
                is_correct = (chosen_idx == correct_idx) if correct_idx is not None else None
                mark = " ✓" if is_correct is True else (" ✗" if is_correct is False else "")
                student_rows.append(f"  - **{student.nickname}**: \"{chosen}\"{mark}")

        if student_rows:
            lines.append("  Risposte:")
            lines.extend(student_rows)
        lines.append("")

    return "\n".join(lines)


def _format_exercise_submissions(submissions: list) -> str:
    """
    For open-ended exercises: list each student with their full answer text,
    truncating only if extremely long so the LLM can quote directly.
    """
    import json as _json
    lines = []
    for sub, student in submissions:
        score_part = f" [voto: {sub.score}]" if sub.score else ""
        lines.append(f"\n**{student.nickname}**{score_part}:")

        # Prefer free-text content
        if sub.content and sub.content.strip():
            text = sub.content.strip()
            # Keep up to ~600 chars per student to avoid context explosion
            if len(text) > 600:
                text = text[:597] + "…"
            lines.append(f"  \"{text}\"")
        elif sub.content_json:
            try:
                data = _json.loads(sub.content_json)
                # Try to extract readable text
                if isinstance(data, dict):
                    for key in ("text", "testo", "risposta", "answer", "content"):
                        if data.get(key):
                            text = str(data[key])[:600]
                            lines.append(f"  \"{text}\"")
                            break
                    else:
                        lines.append(f"  {_json.dumps(data, ensure_ascii=False)[:400]}")
                else:
                    lines.append(f"  {_json.dumps(data, ensure_ascii=False)[:400]}")
            except Exception:
                lines.append(f"  {sub.content_json[:300]}")
        else:
            lines.append("  *(nessuna risposta)*")
    return "\n".join(lines)


class TaskAnalyzeRequest(BaseModel):
    question: str = ""


def _parse_structured_task_analysis(
    content: str,
    students: list[SessionStudent],
    submitted_student_ids: set[str] | None = None,
) -> dict:
    submitted_student_ids = submitted_student_ids or set()
    stripped_content = content.strip()
    fallback_summary = (
        "L'analisi è stata generata, ma non è stato possibile organizzarla automaticamente. Riprova la generazione."
        if stripped_content.startswith(("{", "```"))
        else stripped_content
    )
    fallback = {
        "overview": {
            "summary": fallback_summary,
            "completion_summary": "",
            "strengths": [],
            "gaps": [],
            "suggestions": [],
        },
        "student_reports": [
            {
                "student_id": str(student.id),
                "student_nickname": student.nickname,
                "submitted": str(student.id) in submitted_student_ids,
                "response_summary": (
                    "Analisi individuale non disponibile."
                    if str(student.id) in submitted_student_ids
                    else "Nessuna risposta consegnata."
                ),
                "strengths": [],
                "gaps": [],
                "suggestions": [],
            }
            for student in students
        ],
        "student_flags": [],
    }
    if not content.strip():
        return fallback

    cleaned = content.strip()
    if cleaned.startswith("```"):
        cleaned = cleaned.split("\n", 1)[1] if "\n" in cleaned else cleaned
        if cleaned.endswith("```"):
            cleaned = cleaned[:-3]
    start = cleaned.find("{")
    end = cleaned.rfind("}")
    if start < 0 or end <= start:
        return fallback

    try:
        payload = json.loads(cleaned[start:end + 1])
    except (TypeError, ValueError):
        return fallback
    if not isinstance(payload, dict):
        return fallback

    overview = payload.get("overview") if isinstance(payload.get("overview"), dict) else {}
    allowed_flag_types = {
        "incomplete",
        "misconception",
        "off_topic",
        "similar_answer",
        "strong_reasoning",
    }
    students_by_nickname = {student.nickname.strip().casefold(): student for student in students}
    student_flags = []
    for group in payload.get("student_flags") or []:
        if not isinstance(group, dict):
            continue
        nickname = str(group.get("student_nickname") or "").strip()
        student = students_by_nickname.get(nickname.casefold())
        if not student:
            continue
        flags = []
        for flag in group.get("flags") or []:
            if not isinstance(flag, dict) or flag.get("type") not in allowed_flag_types:
                continue
            try:
                confidence = max(0.0, min(1.0, float(flag.get("confidence", 0))))
            except (TypeError, ValueError):
                confidence = 0.0
            flags.append({
                "type": flag["type"],
                "title": str(flag.get("title") or "Indicatore formativo").strip(),
                "reason": str(flag.get("reason") or "").strip(),
                "evidence": str(flag.get("evidence") or "").strip(),
                "confidence": confidence,
            })
        if flags:
            student_flags.append({
                "student_id": str(student.id),
                "student_nickname": student.nickname,
                "flags": flags,
            })

    def _string_list(key: str) -> list[str]:
        values = overview.get(key) or []
        return [str(value).strip() for value in values if str(value).strip()] if isinstance(values, list) else []

    reports_by_nickname = {}
    for report in payload.get("student_reports") or []:
        if not isinstance(report, dict):
            continue
        nickname = str(report.get("student_nickname") or "").strip()
        student = students_by_nickname.get(nickname.casefold())
        if not student:
            continue

        def _report_list(key: str) -> list[str]:
            values = report.get(key) or []
            return [str(value).strip() for value in values if str(value).strip()] if isinstance(values, list) else []

        student_id = str(student.id)
        reports_by_nickname[student.nickname.casefold()] = {
            "student_id": student_id,
            "student_nickname": student.nickname,
            "submitted": student_id in submitted_student_ids,
            "response_summary": str(report.get("response_summary") or "").strip(),
            "strengths": _report_list("strengths"),
            "gaps": _report_list("gaps"),
            "suggestions": _report_list("suggestions"),
        }

    student_reports = []
    for student in students:
        student_id = str(student.id)
        report = reports_by_nickname.get(student.nickname.strip().casefold())
        if report:
            if not report["response_summary"]:
                report["response_summary"] = (
                    "Analisi individuale non disponibile."
                    if report["submitted"]
                    else "Nessuna risposta consegnata."
                )
            student_reports.append(report)
            continue
        student_reports.append({
            "student_id": student_id,
            "student_nickname": student.nickname,
            "submitted": student_id in submitted_student_ids,
            "response_summary": (
                "Analisi individuale non disponibile."
                if student_id in submitted_student_ids
                else "Nessuna risposta consegnata."
            ),
            "strengths": [],
            "gaps": [],
            "suggestions": [],
        })

    return {
        "headline": str(payload.get("headline") or "").strip(),
        "overview": {
            "summary": str(overview.get("summary") or fallback["overview"]["summary"]).strip(),
            "completion_summary": str(overview.get("completion_summary") or "").strip(),
            "strengths": _string_list("strengths"),
            "gaps": _string_list("gaps"),
            "suggestions": _string_list("suggestions"),
        },
        "student_reports": student_reports,
        "student_flags": student_flags,
    }


def _format_task_analysis_markdown(
    analysis: dict,
    *,
    task_title: str,
    session_title: str,
    submission_count: int,
    total_students: int,
) -> str:
    overview = analysis.get("overview") or {}
    lines = [
        "# Analisi delle risposte",
        "",
        f"**Compito:** {task_title}  ",
        f"**Sessione:** {session_title}  ",
        f"**Consegne:** {submission_count} su {total_students}",
        "",
        "## Sintesi della classe",
        "",
        overview.get("summary") or "Nessuna sintesi disponibile.",
    ]

    completion_summary = overview.get("completion_summary")
    if completion_summary:
        lines.extend(["", f"**Consegne ricevute e mancanti:** {completion_summary}"])

    def append_list(title: str, values: list[str], empty_text: str, level: int = 3) -> None:
        lines.extend(["", f"{'#' * level} {title}", ""])
        if values:
            lines.extend(f"- {value}" for value in values)
        else:
            lines.append(f"- {empty_text}")

    append_list("Punti di forza della classe", overview.get("strengths") or [], "Nessun punto di forza specifico rilevato.")
    append_list("Lacune ed errori ricorrenti", overview.get("gaps") or [], "Nessuna lacuna ricorrente rilevata.")

    lines.extend(["", "## Analisi per studente"])
    for report in analysis.get("student_reports") or []:
        submitted = bool(report.get("submitted"))
        lines.extend([
            "",
            f"### {report.get('student_nickname') or 'Studente'}",
            "",
            f"**Stato:** {'Consegna ricevuta' if submitted else 'Consegna mancante'}",
            "",
            f"**Risposta:** {report.get('response_summary') or ('Analisi individuale non disponibile.' if submitted else 'Nessuna risposta consegnata.')}",
        ])
        append_list("Punti di forza", report.get("strengths") or [], "Nessun punto di forza specifico rilevato.", 4)
        append_list("Lacune o errori", report.get("gaps") or [], "Nessuna lacuna specifica rilevata.", 4)
        append_list("Suggerimenti", report.get("suggestions") or [], "Nessun suggerimento individuale disponibile.", 4)

    lines.extend(["", "## Conclusioni e indicazioni didattiche"])
    suggestions = overview.get("suggestions") or []
    lines.extend(["", *(f"- {value}" for value in suggestions)])
    if not suggestions:
        lines.extend(["", "- Nessuna indicazione didattica aggiuntiva disponibile."])

    return "\n".join(lines).strip()


@router.post("/sessions/{session_id}/tasks/{task_id}/analyze")
async def analyze_task_submissions(
    session_id: UUID,
    task_id: UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
    body: TaskAnalyzeRequest = TaskAnalyzeRequest(),
):
    """
    Analyze all student submissions for a task with AI.
    Returns a detailed pedagogical report highlighting strengths, gaps, and critical observations.
    """
    import json as _json

    question = (body.question or "").strip()

    if not await teacher_can_access_session(db, teacher, session_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Session not found")

    # Fetch session + class
    sess_res = await db.execute(select(Session).where(Session.id == session_id))
    session = sess_res.scalar_one_or_none()
    if not session:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Session not found")

    cls_name = ""
    if session.class_id:
        cls_res = await db.execute(select(Class).where(Class.id == session.class_id))
        cls = cls_res.scalar_one_or_none()
        if cls:
            cls_name = cls.name

    # Fetch task
    task_res = await db.execute(
        select(Task)
        .where(Task.id == task_id)
        .where(or_(Task.session_id == session_id, Task.class_id == session.class_id))
    )
    task = task_res.scalar_one_or_none()
    if not task:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Task not found")

    # Fetch all students in session
    students_res = await db.execute(
        select(SessionStudent).where(SessionStudent.session_id == session_id)
    )
    all_students = students_res.scalars().all()

    # Fetch submissions with student names
    subs_res = await db.execute(
        select(TaskSubmission, SessionStudent)
        .join(SessionStudent, TaskSubmission.student_id == SessionStudent.id)
        .where(TaskSubmission.task_id == task_id)
        .order_by(SessionStudent.nickname, TaskSubmission.submitted_at.desc())
    )
    raw_submissions = subs_res.all()
    submissions = []
    seen_student_ids: set[UUID] = set()
    for submission, submission_student in raw_submissions:
        if submission.student_id in seen_student_ids:
            continue
        seen_student_ids.add(submission.student_id)
        submissions.append((submission, submission_student))
    if not submissions:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Non ci sono ancora consegne da analizzare.",
        )

    # Build context
    lines = []
    lines.append(f"## COMPITO DA ANALIZZARE: «{task.title}»")
    lines.append(f"**Tipo:** {task.task_type.value}  |  **Sessione:** {session.title}" + (f"  |  **Classe:** {cls_name}" if cls_name else ""))
    if task.description:
        lines.append(f"**Descrizione:** {task.description}")
    lines.append(f"**Consegne ricevute:** {len(submissions)} su {len(all_students)} studenti")

    task_data = {}
    if task.content_json:
        try:
            task_data = _json.loads(task.content_json)
        except Exception:
            pass

    # Show task structure (consegna) clearly
    if task_data:
        if task.task_type == TaskType.QUIZ:
            questions = _parse_quiz_questions(task_data)
            if questions:
                lines.append("\n### STRUTTURA DEL QUIZ (domanda → risposta corretta):")
                for i, q in enumerate(questions):
                    q_text = q.get("text") or q.get("testo") or q.get("domanda") or f"Domanda {i+1}"
                    lines.append(f"\n**D{i+1}:** {q_text}")
                    options = q.get("options") or q.get("opzioni") or []
                    correct_idx = q.get("correct") if isinstance(q.get("correct"), int) else q.get("correct_index")
                    for j, opt in enumerate(options):
                        marker = "✓" if j == correct_idx else "  "
                        lines.append(f"  {marker} {chr(65+j)}) {opt}")
                    expl = q.get("explanation") or q.get("spiegazione")
                    if expl:
                        lines.append(f"  *Spiegazione:* {expl}")
        else:
            # Exercise: show consegna text/instructions
            consegna = (
                task_data.get("text") or task_data.get("testo") or
                task_data.get("instructions") or task_data.get("istruzioni") or
                task_data.get("description") or ""
            )
            if consegna:
                lines.append(f"\n### CONSEGNA DEL DOCENTE:\n{consegna}")

    if submissions:
        if task.task_type == TaskType.QUIZ:
            cross_ref = _build_quiz_cross_reference(task_data, submissions)
            if cross_ref:
                lines.append("\n### ANALISI INCROCIATA QUIZ (per domanda):")
                lines.append(cross_ref)
        else:
            lines.append("\n### RISPOSTE DEGLI STUDENTI (testo completo):")
            lines.append(_format_exercise_submissions(submissions))
    else:
        lines.append("\n*Nessuna consegna ricevuta finora.*")

    submitted_ids = {str(s.student_id) for s, _ in submissions}
    missing = [s for s in all_students if str(s.id) not in submitted_ids]
    if missing:
        lines.append(f"\n**Non hanno ancora consegnato ({len(missing)}):** {', '.join(s.nickname for s in missing)}")

    task_context = "\n".join(lines)

    system_prompt = f"""Sei un assistente didattico. Analizzi in modo AGGREGATO le consegne di una classe a un compito, per il docente
che deve capire in un minuto com'è andata e cosa fare alla prossima lezione.

Regole di scrittura:
- Italiano semplice, frasi brevi, nessun gergo, nessuna emoji, nessun markdown.
- Ogni affermazione è concreta e verificabile: cita la domanda (D1, D2…) e quanti studenti (es. «9 su 14 sbagliano D3, scegliendo …»);
  per le risposte aperte riporta una citazione breve tra virgolette con il nickname.
- Non assegnare voti e non giudicare le persone. Niente frasi generiche («la classe è eterogenea», «serve più studio»).

Rispondi ESCLUSIVAMENTE con un oggetto JSON valido:
{{
  "headline": "UNA frase netta su com'è andata, con il dato più importante",
  "overview": {{
    "summary": "2-3 frasi: livello generale e andamento per argomento",
    "completion_summary": "consegne ricevute e mancanti in una frase",
    "strengths": ["massimo 3: cosa la classe ha capito, con domanda e dato"],
    "gaps": ["massimo 3: errori ricorrenti, con domanda, quanti studenti e la risposta sbagliata più scelta"],
    "suggestions": ["massimo 3: azioni concrete per la prossima lezione, legate alle lacune"]
  }},
  "student_flags": [
    {{
      "student_nickname": "nickname esatto",
      "flags": [
        {{
          "type": "incomplete|misconception|off_topic|similar_answer|strong_reasoning",
          "title": "titolo breve e prudente",
          "reason": "motivazione verificabile",
          "evidence": "citazione verbatim della risposta",
          "confidence": 0.0
        }}
      ]
    }}
  ]
}}
student_flags: al massimo 6 studenti, solo con un'evidenza concreta nelle risposte; per similar_answer indica gli altri nickname coinvolti.
Per i quiz usa la struttura domanda per domanda fornita; per le risposte aperte confronta con la consegna e la risposta attesa.

---

{task_context}"""

    user_msg = question if question else (
        "Fornisci un'analisi critica e dettagliata delle risposte degli studenti, "
        "evidenziando debiti formativi, punti di forza, criticità individuali e suggerimenti didattici."
    )

    credits_available = await credit_service.check_availability(
        db,
        teacher.tenant_id,
        estimated_cost=0.0001,
        teacher_id=teacher.id,
        class_id=session.class_id,
        session_id=session.id,
    )
    if not credits_available:
        raise HTTPException(
            status_code=status.HTTP_402_PAYMENT_REQUIRED,
            detail="Crediti AI docente esauriti. Attendi il rinnovo del plafond o contatta l'amministratore.",
        )

    llm_response = await llm_service.generate(
        messages=[{"role": "user", "content": user_msg}],
        system_prompt=system_prompt,
        provider=None,
        model=None,
        max_tokens=2500,
    )

    try:
        from app.api.v1.endpoints.llm import safe_track_usage
        cost = credit_service.calculate_cost_for_model(
            llm_response.provider, llm_response.model,
            llm_response.prompt_tokens, llm_response.completion_tokens,
        )
        await safe_track_usage(
            db, teacher.tenant_id, llm_response.provider, llm_response.model, cost,
            {"type": "task_analysis", "task_id": str(task_id)},
            teacher_id=teacher.id,
            class_id=session.class_id,
            session_id=session.id,
            context="task_analysis",
        )
    except Exception:
        pass

    submitted_student_ids = {str(submission.student_id) for submission, _ in submissions}
    structured_analysis = _parse_structured_task_analysis(
        llm_response.content,
        all_students,
        submitted_student_ids,
    )
    structured_analysis["student_reports"] = []  # aggregated analysis: per-student rows would only be placeholders
    formatted_analysis = _format_task_analysis_markdown(
        structured_analysis,
        task_title=task.title,
        session_title=session.title,
        submission_count=len(submissions),
        total_students=len(all_students),
    )
    last_submitted_at = max((submission.submitted_at for submission, _ in submissions if submission.submitted_at), default=None)
    generated_at = datetime.utcnow()
    result = {
        "formatted_analysis": formatted_analysis,
        **structured_analysis,
        "task_title": task.title,
        "task_type": task.task_type.value,
        "submission_count": len(submissions),
        "total_students": len(all_students),
        "generated_at": generated_at.isoformat() + "Z",
    }
    # Kept so the task page shows it at once and refreshes it only when new submissions arrive.
    insight = await db.get(TaskInsight, task.id)
    if insight is None:
        insight = TaskInsight(task_id=task.id)
        db.add(insight)
    insight.data_json = json.dumps(result, ensure_ascii=False)
    insight.submission_count = len(submissions)
    insight.last_submitted_at = last_submitted_at
    insight.created_at = generated_at
    await db.commit()
    return {**result, "stale": False}


@router.get("/sessions/{session_id}/tasks/{task_id}/insights")
async def get_task_insights(
    session_id: UUID,
    task_id: UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    """The cached aggregated analysis (or null) and whether submissions arrived after it (`stale`)."""
    if not await teacher_can_access_session(db, teacher, session_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Session not found")
    task = (await db.execute(select(Task).where(Task.id == task_id).where(Task.session_id == session_id))).scalar_one_or_none()
    if not task:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Task not found")
    count, latest = (await db.execute(
        select(func.count(func.distinct(TaskSubmission.student_id)), func.max(TaskSubmission.submitted_at)).where(TaskSubmission.task_id == task_id)
    )).one()
    insight = await db.get(TaskInsight, task_id)
    if insight is None:
        return {"analysis": None, "submission_count": count or 0, "stale": bool(count)}
    try:
        analysis = json.loads(insight.data_json)
    except (TypeError, ValueError):
        analysis = None
    stale = (count or 0) != insight.submission_count or bool(latest and insight.last_submitted_at and latest > insight.last_submitted_at)
    return {"analysis": analysis, "submission_count": count or 0, "stale": stale or analysis is None}


@router.patch("/sessions/{session_id}/tasks/{task_id}/submissions/{submission_id}")
async def grade_submission(
    session_id: UUID,
    task_id: UUID,
    submission_id: UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
    score: str = None,
    feedback: str = None,
):
    """Grade a task submission"""
    # Verify session access
    if not await teacher_can_access_session(db, teacher, session_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Session not found")
    
    result = await db.execute(
        select(TaskSubmission)
        .where(TaskSubmission.id == submission_id)
        .where(TaskSubmission.task_id == task_id)
    )
    submission = result.scalar_one_or_none()
    if not submission:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Submission not found")
    
    if score is not None:
        submission.score = score
    if feedback is not None:
        submission.feedback = feedback

    await db.commit()

    return {"message": "Submission graded", "score": score, "feedback": feedback}


class SubmissionFeedbackUpdate(BaseModel):
    overall_feedback: str = ""
    answer_feedback: dict[str, str] = Field(default_factory=dict)
    score: Optional[str] = None
    publish: bool = False


@router.put("/sessions/{session_id}/tasks/{task_id}/submissions/{submission_id}/feedback")
async def update_submission_feedback(
    session_id: UUID,
    task_id: UUID,
    submission_id: UUID,
    request: SubmissionFeedbackUpdate,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    if not await teacher_can_access_session(db, teacher, session_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Session not found")
    result = await db.execute(
        select(TaskSubmission, Task)
        .join(Task, TaskSubmission.task_id == Task.id)
        .where(TaskSubmission.id == submission_id)
        .where(TaskSubmission.task_id == task_id)
        .where(Task.session_id == session_id)
    )
    row = result.first()
    if not row:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Submission not found")
    submission, task = row
    clean_answers = {
        str(key)[:40]: str(value).strip()[:2000]
        for key, value in request.answer_feedback.items()
        if str(value).strip()
    }
    overall = request.overall_feedback.strip()[:8000]
    draft = {"overall_feedback": overall, "answer_feedback": clean_answers}
    submission.feedback_draft_json = json.dumps(draft, ensure_ascii=False)
    if request.score is not None:
        submission.score = request.score.strip()[:50] or None
    if request.publish:
        submission.feedback = overall or None
        submission.answer_feedback_json = json.dumps(clean_answers, ensure_ascii=False) if clean_answers else None
        submission.feedback_published_at = datetime.now(timezone.utc)
        submission.feedback_read_at = None
    await db.commit()
    if request.publish:
        await _create_student_task_notification(
            db,
            task=task,
            student_id=submission.student_id,
            teacher_id=teacher.id,
            notification_type="task_feedback",
            text=f"💬 Il docente ha pubblicato un feedback per: {task.title}",
        )
        await sio.emit(
            "task_feedback_published",
            {
                "task_id": str(task_id),
                "submission_id": str(submission_id),
                "student_id": str(submission.student_id),
            },
            room=f"session:{session_id}",
        )
    return {
        "message": "Feedback published" if request.publish else "Feedback draft saved",
        "feedback": submission.feedback,
        "feedback_draft": draft,
        "answer_feedback": _json_object(submission.answer_feedback_json),
        "feedback_published_at": submission.feedback_published_at,
    }


# ==================== INVITATION ENDPOINTS ====================

async def _send_collaboration_invitation_email(
    invitee: User,
    inviter: User,
    target_type: str,
    target_name: str,
) -> None:
    inviter_name = f"{inviter.first_name or ''} {inviter.last_name or ''}".strip() or inviter.email
    target_label = "classe" if target_type == "class" else "sessione"
    link = f"{settings.FRONTEND_URL.rstrip('/')}/teacher/classes?invitations=open"
    safe_target = escape(target_name)
    safe_inviter = escape(inviter_name or "Un docente")
    await email_service.send_email(
        to_email=invitee.email,
        subject=f"Invito alla {target_label} {target_name} su Golinelli.ai",
        html_content=(
            "<div style=\"font-family:Arial,sans-serif;max-width:600px;margin:auto;padding:24px\">"
            "<h2>Hai ricevuto un invito su Golinelli.ai</h2>"
            f"<p><strong>{safe_inviter}</strong> ti ha invitato alla {target_label} <strong>{safe_target}</strong>.</p>"
            "<p>Accedi alla piattaforma e scegli <strong>Accetta</strong> oppure <strong>Rifiuta</strong> dal pannello notifiche.</p>"
            f"<p><a href=\"{link}\" style=\"display:inline-block;padding:12px 20px;background:#111827;color:white;text-decoration:none;border-radius:10px\">Apri invito</a></p>"
            "</div>"
        ),
        text_content=(
            f"{inviter_name} ti ha invitato alla {target_label} {target_name} su Golinelli.ai. "
            f"Accedi per accettare o rifiutare: {link}"
        ),
    )


async def _emit_collaboration_invitation(invitee_id: UUID, target_type: str, target_name: str) -> None:
    await sio.emit(
        "teacher_notification",
        {
            "type": "collaboration_invitation",
            "message": f"Nuovo invito alla {'classe' if target_type == 'class' else 'sessione'} {target_name}",
            "target_type": target_type,
            "target_name": target_name,
            "timestamp": datetime.now(timezone.utc).isoformat(),
        },
        room=f"user:{invitee_id}",
    )

def _teacher_to_basic_info(user: User) -> TeacherBasicInfo:
    """Convert User to TeacherBasicInfo"""
    return TeacherBasicInfo(
        id=user.id,
        email=user.email,
        first_name=user.first_name,
        last_name=user.last_name,
        avatar_url=user.avatar_url,
    )


@router.get("/invitations", response_model=InvitationsListResponse)
async def get_invitations(
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    """Get all pending invitations for the current teacher"""
    school_rows = (await db.execute(
        select(TeacherSchoolInvitation, Tenant, User)
        .join(Tenant, Tenant.id == TeacherSchoolInvitation.school_tenant_id)
        .join(User, User.id == TeacherSchoolInvitation.invited_by_admin_id)
        .where(TeacherSchoolInvitation.teacher_id == teacher.id)
        .where(TeacherSchoolInvitation.status == InvitationStatus.PENDING)
        .order_by(TeacherSchoolInvitation.created_at.desc())
    )).all()
    school_invitations = [
        SchoolInvitationResponse(
            id=invitation.id,
            school_tenant_id=school.id,
            school_name=school.name,
            inviter=_teacher_to_basic_info(inviter),
            status=invitation.status.value,
            created_at=invitation.created_at,
            responded_at=invitation.responded_at,
        )
        for invitation, school, inviter in school_rows
    ]

    # Get pending class invitations
    result = await db.execute(
        select(ClassInvitation, Class, User)
        .join(Class, ClassInvitation.class_id == Class.id)
        .join(User, ClassInvitation.inviter_id == User.id)
        .where(ClassInvitation.invitee_id == teacher.id)
        .where(ClassInvitation.status == InvitationStatus.PENDING)
        .order_by(ClassInvitation.created_at.desc())
    )
    class_invitations_data = result.all()

    class_invitations = [
        ClassInvitationResponse(
            id=inv.id,
            class_id=cls.id,
            class_name=cls.name,
            inviter=_teacher_to_basic_info(inviter),
            status=inv.status.value,
            created_at=inv.created_at,
            responded_at=inv.responded_at,
        )
        for inv, cls, inviter in class_invitations_data
    ]

    # Get pending session invitations
    result = await db.execute(
        select(SessionInvitation, Session, Class, User)
        .join(Session, SessionInvitation.session_id == Session.id)
        .join(Class, Session.class_id == Class.id)
        .join(User, SessionInvitation.inviter_id == User.id)
        .where(SessionInvitation.invitee_id == teacher.id)
        .where(SessionInvitation.status == InvitationStatus.PENDING)
        .order_by(SessionInvitation.created_at.desc())
    )
    session_invitations_data = result.all()

    session_invitations = [
        SessionInvitationResponse(
            id=inv.id,
            session_id=sess.id,
            session_title=sess.title,
            class_name=cls.name,
            inviter=_teacher_to_basic_info(inviter),
            status=inv.status.value,
            created_at=inv.created_at,
            responded_at=inv.responded_at,
        )
        for inv, sess, cls, inviter in session_invitations_data
    ]

    return InvitationsListResponse(
        school_invitations=school_invitations,
        class_invitations=class_invitations,
        session_invitations=session_invitations,
        total_pending=len(school_invitations) + len(class_invitations) + len(session_invitations),
    )


@router.post("/invitations/school/{invitation_id}/respond")
async def respond_to_school_invitation(
    invitation_id: UUID,
    request: InvitationResponseRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    invitation = (await db.execute(
        select(TeacherSchoolInvitation).where(
            TeacherSchoolInvitation.id == invitation_id,
            TeacherSchoolInvitation.teacher_id == teacher.id,
        )
    )).scalar_one_or_none()
    if not invitation:
        raise HTTPException(status_code=404, detail="Invito non trovato")
    if invitation.status != InvitationStatus.PENDING:
        raise HTTPException(status_code=400, detail="Invito già gestito")

    invitation.responded_at = datetime.now(timezone.utc)
    invitation.status = InvitationStatus.ACCEPTED if request.accept else InvitationStatus.DECLINED
    if request.accept:
        membership = (await db.execute(select(TeacherSchoolMembership.id).where(
            TeacherSchoolMembership.teacher_id == teacher.id,
            TeacherSchoolMembership.school_tenant_id == invitation.school_tenant_id,
        ))).scalar_one_or_none()
        if not membership:
            db.add(TeacherSchoolMembership(
                teacher_id=teacher.id,
                school_tenant_id=invitation.school_tenant_id,
                added_by_admin_id=invitation.invited_by_admin_id,
            ))
    await db.commit()
    await sio.emit(
        "platform_change",
        {
            "event_id": str(uuid4()),
            "entity": "invitation",
            "action": "accepted" if request.accept else "declined",
            "entity_id": str(invitation.id),
            "occurred_at": datetime.now(timezone.utc).isoformat(),
            "data": {"target_type": "school", "status": invitation.status.value},
        },
        room=f"user:{teacher.id}",
    )
    return {"message": "Invito accettato" if request.accept else "Invito rifiutato", "status": invitation.status.value}


@router.post("/invitations/class/{invitation_id}/respond")
async def respond_to_class_invitation(
    invitation_id: UUID,
    request: InvitationResponseRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    """Accept or decline a class invitation"""
    result = await db.execute(
        select(ClassInvitation)
        .where(ClassInvitation.id == invitation_id)
        .where(ClassInvitation.invitee_id == teacher.id)
    )
    invitation = result.scalar_one_or_none()
    if not invitation:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Invitation not found")

    if invitation.status != InvitationStatus.PENDING:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invitation already responded to")

    invitation.responded_at = datetime.utcnow()

    if request.accept:
        invitation.status = InvitationStatus.ACCEPTED
        # Add teacher to class
        class_teacher = ClassTeacher(
            tenant_id=invitation.tenant_id,
            class_id=invitation.class_id,
            teacher_id=teacher.id,
            added_by_id=invitation.inviter_id,
        )
        db.add(class_teacher)
    else:
        invitation.status = InvitationStatus.DECLINED

    await db.commit()
    await _emit_platform_change(
        db,
        entity="invitation",
        action="accepted" if request.accept else "declined",
        entity_id=invitation.id,
        class_id=invitation.class_id,
        data={"target_type": "class", "status": invitation.status.value},
    )

    return {
        "message": "Invitation accepted" if request.accept else "Invitation declined",
        "status": invitation.status.value,
    }


@router.post("/invitations/session/{invitation_id}/respond")
async def respond_to_session_invitation(
    invitation_id: UUID,
    request: InvitationResponseRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    """Accept or decline a session invitation"""
    result = await db.execute(
        select(SessionInvitation)
        .where(SessionInvitation.id == invitation_id)
        .where(SessionInvitation.invitee_id == teacher.id)
    )
    invitation = result.scalar_one_or_none()
    if not invitation:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Invitation not found")

    if invitation.status != InvitationStatus.PENDING:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invitation already responded to")

    invitation.responded_at = datetime.utcnow()

    if request.accept:
        invitation.status = InvitationStatus.ACCEPTED
        # Add teacher to session
        session_teacher = SessionTeacher(
            tenant_id=invitation.tenant_id,
            session_id=invitation.session_id,
            teacher_id=teacher.id,
            added_by_id=invitation.inviter_id,
        )
        db.add(session_teacher)
    else:
        invitation.status = InvitationStatus.DECLINED

    await db.commit()
    await _emit_platform_change(
        db,
        entity="invitation",
        action="accepted" if request.accept else "declined",
        entity_id=invitation.id,
        session_id=invitation.session_id,
        data={"target_type": "session", "status": invitation.status.value},
    )

    return {
        "message": "Invitation accepted" if request.accept else "Invitation declined",
        "status": invitation.status.value,
    }


# ==================== CLASS TEACHERS MANAGEMENT ====================

@router.get("/classes/{class_id}/teachers")
async def get_class_teachers(
    class_id: UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    """Get all teachers for a class (owner + invited)"""
    # Verify access to class
    class_ = await get_class_with_access_check(db, teacher, class_id)
    if not class_:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Class not found")

    # Get class owner
    result = await db.execute(
        select(User).where(User.id == class_.teacher_id)
    )
    owner = result.scalar_one()

    teachers_list = [
        {
            "id": None,  # No ClassTeacher record for owner
            "teacher": _teacher_to_basic_info(owner),
            "added_at": class_.created_at,
            "added_by": _teacher_to_basic_info(owner),
            "is_owner": True,
        }
    ]

    # Get invited teachers
    result = await db.execute(
        select(ClassTeacher, User)
        .join(User, ClassTeacher.teacher_id == User.id)
        .where(ClassTeacher.class_id == class_id)
    )
    for ct, invited_teacher in result.all():
        # Get who added this teacher
        result_added_by = await db.execute(
            select(User).where(User.id == ct.added_by_id)
        )
        added_by = result_added_by.scalar_one()

        teachers_list.append({
            "id": str(ct.id),
            "teacher": _teacher_to_basic_info(invited_teacher),
            "added_at": ct.added_at,
            "added_by": _teacher_to_basic_info(added_by),
            "is_owner": False,
        })

    # Get pending invitations (for owner to see)
    pending_invitations = []
    if class_.teacher_id == teacher.id:
        result = await db.execute(
            select(ClassInvitation, User)
            .join(User, ClassInvitation.invitee_id == User.id)
            .where(ClassInvitation.class_id == class_id)
            .where(ClassInvitation.status == InvitationStatus.PENDING)
        )
        for inv, invitee in result.all():
            pending_invitations.append({
                "id": str(inv.id),
                "invitee": _teacher_to_basic_info(invitee),
                "created_at": inv.created_at,
            })

    return {
        "teachers": teachers_list,
        "pending_invitations": pending_invitations,
        "is_owner": class_.teacher_id == teacher.id,
    }


@router.post("/classes/{class_id}/teachers/invite")
async def invite_teacher_to_class(
    class_id: UUID,
    request: InviteTeacherRequest,
    background_tasks: BackgroundTasks,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    """Invite a teacher to a class"""
    # Verify access to class (any teacher with access can invite)
    class_ = await get_class_with_access_check(db, teacher, class_id)
    if not class_:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Class not found")

    # Find the teacher to invite by email
    invitee = await _find_teacher_for_school_context(db, request.email, class_.school_tenant_id or class_.tenant_id, class_.teacher_id)
    if not invitee:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Utente non trovato oppure docente non appartenente all'istituto della classe")

    # Cannot invite self
    if invitee.id == teacher.id:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Cannot invite yourself")

    # Cannot invite the owner
    if invitee.id == class_.teacher_id:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="User is already the class owner")

    # Check if already a member
    result = await db.execute(
        select(ClassTeacher)
        .where(ClassTeacher.class_id == class_id)
        .where(ClassTeacher.teacher_id == invitee.id)
    )
    if result.scalar_one_or_none():
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Teacher is already a member")

    # Reuse a previous declined invitation so the unique class/invitee pair remains valid.
    result = await db.execute(
        select(ClassInvitation)
        .where(ClassInvitation.class_id == class_id)
        .where(ClassInvitation.invitee_id == invitee.id)
    )
    previous_invitation = result.scalar_one_or_none()
    if previous_invitation and previous_invitation.status == InvitationStatus.PENDING:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invitation already pending")

    if previous_invitation:
        previous_invitation.status = InvitationStatus.PENDING
        previous_invitation.inviter_id = teacher.id
        previous_invitation.responded_at = None
        previous_invitation.created_at = datetime.now(timezone.utc)
    else:
        invitation = ClassInvitation(
            tenant_id=class_.tenant_id,
            class_id=class_id,
            inviter_id=teacher.id,
            invitee_id=invitee.id,
        )
        db.add(invitation)
    await db.commit()
    background_tasks.add_task(
        _send_collaboration_invitation_email,
        invitee,
        teacher,
        "class",
        class_.name,
    )
    await _emit_collaboration_invitation(invitee.id, "class", class_.name)

    return {
        "message": "Invitation sent",
        "invitee": _teacher_to_basic_info(invitee),
    }


@router.post("/classes/{class_id}/teachers/invitations/{invitation_id}/resend")
async def resend_class_teacher_invitation(
    class_id: UUID,
    invitation_id: UUID,
    background_tasks: BackgroundTasks,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    if not await teacher_is_class_owner(db, teacher, class_id):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Only the class owner can resend invitations")
    result = await db.execute(
        select(ClassInvitation, Class, User)
        .join(Class, ClassInvitation.class_id == Class.id)
        .join(User, ClassInvitation.invitee_id == User.id)
        .where(ClassInvitation.id == invitation_id)
        .where(ClassInvitation.class_id == class_id)
        .where(ClassInvitation.status == InvitationStatus.PENDING)
    )
    row = result.first()
    if not row:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Pending invitation not found")
    invitation, class_, invitee = row
    invitation.created_at = datetime.now(timezone.utc)
    invitation.inviter_id = teacher.id
    await db.commit()
    background_tasks.add_task(_send_collaboration_invitation_email, invitee, teacher, "class", class_.name)
    await _emit_collaboration_invitation(invitee.id, "class", class_.name)
    return {"message": "Invitation resent", "created_at": invitation.created_at}


@router.delete("/classes/{class_id}/teachers/{teacher_id}")
async def remove_teacher_from_class(
    class_id: UUID,
    teacher_id: UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    """Remove a teacher from a class (only owner can do this)"""
    # Only owner can remove teachers
    if not await teacher_is_class_owner(db, teacher, class_id):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Only the class owner can remove teachers")

    # Cannot remove the owner
    result = await db.execute(
        select(Class).where(Class.id == class_id)
    )
    class_ = result.scalar_one()
    if class_.teacher_id == teacher_id:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Cannot remove the class owner")

    # Find and remove the teacher
    result = await db.execute(
        select(ClassTeacher)
        .where(ClassTeacher.class_id == class_id)
        .where(ClassTeacher.teacher_id == teacher_id)
    )
    class_teacher = result.scalar_one_or_none()
    if not class_teacher:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Teacher not found in class")

    await db.delete(class_teacher)
    await db.commit()

    return {"message": "Teacher removed from class"}


# ==================== SESSION TEACHERS MANAGEMENT ====================

@router.get("/sessions/{session_id}/teachers")
async def get_session_teachers(
    session_id: UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    """Get all teachers for a session"""
    # Verify access to session
    session_data = await get_session_with_access_check(db, teacher, session_id)
    if not session_data:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Session not found")

    session, class_ = session_data

    # Get class owner (also session owner)
    result = await db.execute(
        select(User).where(User.id == class_.teacher_id)
    )
    owner = result.scalar_one()

    teachers_list = [
        {
            "id": None,
            "teacher": _teacher_to_basic_info(owner),
            "added_at": session.created_at,
            "added_by": _teacher_to_basic_info(owner),
            "is_owner": True,
            "via_class": True,
        }
    ]

    # Get class teachers (they have access to all sessions in the class)
    result = await db.execute(
        select(ClassTeacher, User)
        .join(User, ClassTeacher.teacher_id == User.id)
        .where(ClassTeacher.class_id == class_.id)
    )
    for ct, class_teacher_user in result.all():
        result_added_by = await db.execute(
            select(User).where(User.id == ct.added_by_id)
        )
        added_by = result_added_by.scalar_one()

        teachers_list.append({
            "id": str(ct.id),
            "teacher": _teacher_to_basic_info(class_teacher_user),
            "added_at": ct.added_at,
            "added_by": _teacher_to_basic_info(added_by),
            "is_owner": False,
            "via_class": True,
        })

    # Get direct session teachers
    result = await db.execute(
        select(SessionTeacher, User)
        .join(User, SessionTeacher.teacher_id == User.id)
        .where(SessionTeacher.session_id == session_id)
    )
    for st, session_teacher_user in result.all():
        result_added_by = await db.execute(
            select(User).where(User.id == st.added_by_id)
        )
        added_by = result_added_by.scalar_one()

        teachers_list.append({
            "id": str(st.id),
            "teacher": _teacher_to_basic_info(session_teacher_user),
            "added_at": st.added_at,
            "added_by": _teacher_to_basic_info(added_by),
            "is_owner": False,
            "via_class": False,
        })

    # Get pending invitations
    pending_invitations = []
    if class_.teacher_id == teacher.id or await teacher_can_access_class(db, teacher, class_.id):
        result = await db.execute(
            select(SessionInvitation, User)
            .join(User, SessionInvitation.invitee_id == User.id)
            .where(SessionInvitation.session_id == session_id)
            .where(SessionInvitation.status == InvitationStatus.PENDING)
        )
        for inv, invitee in result.all():
            pending_invitations.append({
                "id": str(inv.id),
                "invitee": _teacher_to_basic_info(invitee),
                "created_at": inv.created_at,
            })

    return {
        "teachers": teachers_list,
        "pending_invitations": pending_invitations,
        "is_owner": class_.teacher_id == teacher.id,
    }


@router.post("/sessions/{session_id}/teachers/invite")
async def invite_teacher_to_session(
    session_id: UUID,
    request: InviteTeacherRequest,
    background_tasks: BackgroundTasks,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    """Invite a teacher to a specific session"""
    # Verify access to session
    session_data = await get_session_with_access_check(db, teacher, session_id)
    if not session_data:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Session not found")

    session, class_ = session_data

    # Find the teacher to invite by email
    invitee = await _find_teacher_for_school_context(db, request.email, class_.school_tenant_id or class_.tenant_id, class_.teacher_id)
    if not invitee:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Utente non trovato oppure docente non appartenente all'istituto della classe")

    # Cannot invite self
    if invitee.id == teacher.id:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Cannot invite yourself")

    # Check if already has access via class
    if invitee.id == class_.teacher_id:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="User is already the class owner")

    result = await db.execute(
        select(ClassTeacher)
        .where(ClassTeacher.class_id == class_.id)
        .where(ClassTeacher.teacher_id == invitee.id)
    )
    if result.scalar_one_or_none():
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Teacher already has access via class membership")

    # Check if already a direct session member
    result = await db.execute(
        select(SessionTeacher)
        .where(SessionTeacher.session_id == session_id)
        .where(SessionTeacher.teacher_id == invitee.id)
    )
    if result.scalar_one_or_none():
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Teacher is already a member")

    # Reuse a previous declined invitation so the unique session/invitee pair remains valid.
    result = await db.execute(
        select(SessionInvitation)
        .where(SessionInvitation.session_id == session_id)
        .where(SessionInvitation.invitee_id == invitee.id)
    )
    previous_invitation = result.scalar_one_or_none()
    if previous_invitation and previous_invitation.status == InvitationStatus.PENDING:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invitation already pending")

    if previous_invitation:
        previous_invitation.status = InvitationStatus.PENDING
        previous_invitation.inviter_id = teacher.id
        previous_invitation.responded_at = None
        previous_invitation.created_at = datetime.now(timezone.utc)
    else:
        invitation = SessionInvitation(
            tenant_id=class_.tenant_id,
            session_id=session_id,
            inviter_id=teacher.id,
            invitee_id=invitee.id,
        )
        db.add(invitation)
    await db.commit()
    background_tasks.add_task(
        _send_collaboration_invitation_email,
        invitee,
        teacher,
        "session",
        session.title,
    )
    await _emit_collaboration_invitation(invitee.id, "session", session.title)

    return {
        "message": "Invitation sent",
        "invitee": _teacher_to_basic_info(invitee),
    }


@router.post("/sessions/{session_id}/teachers/invitations/{invitation_id}/resend")
async def resend_session_teacher_invitation(
    session_id: UUID,
    invitation_id: UUID,
    background_tasks: BackgroundTasks,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    if not await teacher_is_session_owner(db, teacher, session_id):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Only the class owner can resend invitations")
    result = await db.execute(
        select(SessionInvitation, Session, User)
        .join(Session, SessionInvitation.session_id == Session.id)
        .join(User, SessionInvitation.invitee_id == User.id)
        .where(SessionInvitation.id == invitation_id)
        .where(SessionInvitation.session_id == session_id)
        .where(SessionInvitation.status == InvitationStatus.PENDING)
    )
    row = result.first()
    if not row:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Pending invitation not found")
    invitation, session, invitee = row
    invitation.created_at = datetime.now(timezone.utc)
    invitation.inviter_id = teacher.id
    await db.commit()
    background_tasks.add_task(_send_collaboration_invitation_email, invitee, teacher, "session", session.title)
    await _emit_collaboration_invitation(invitee.id, "session", session.title)
    return {"message": "Invitation resent", "created_at": invitation.created_at}


@router.delete("/sessions/{session_id}/teachers/{teacher_id}")
async def remove_teacher_from_session(
    session_id: UUID,
    teacher_id: UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    """Remove a teacher from a session (only owner can do this)"""
    # Only class owner can remove teachers
    if not await teacher_is_session_owner(db, teacher, session_id):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Only the class owner can remove teachers")

    # Find and remove the teacher from session (direct membership only)
    result = await db.execute(
        select(SessionTeacher)
        .where(SessionTeacher.session_id == session_id)
        .where(SessionTeacher.teacher_id == teacher_id)
    )
    session_teacher = result.scalar_one_or_none()
    if not session_teacher:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Teacher not found in session (may have access via class)")

    await db.delete(session_teacher)
    await db.commit()

    return {"message": "Teacher removed from session"}


# ==================== TEACHER CONVERSATIONS (AI Chat) ====================

class TeacherConversationCreate(BaseModel):
    title: Optional[str] = None
    agent_mode: Optional[str] = "default"
    teacherbot_id: Optional[UUID] = None


class TeacherConversationResponse(BaseModel):
    id: UUID
    title: Optional[str]
    agent_mode: Optional[str]
    created_at: datetime
    updated_at: datetime
    message_count: int = 0
    teacherbot: Optional[dict] = None  # {id, name, color, icon} for chats with an activated teacherbot

    class Config:
        from_attributes = True


class TeacherMessageCreate(BaseModel):
    role: str  # 'user' or 'assistant'
    content: str
    provider: Optional[str] = None
    model: Optional[str] = None
    attachments_json: Optional[dict] = None
    token_usage_json: Optional[dict] = None


class TeacherMessageResponse(BaseModel):
    id: UUID
    role: str
    content: Optional[str]
    provider: Optional[str]
    model: Optional[str]
    token_usage_json: Optional[dict] = None
    attachments_json: Optional[dict] = None
    podcast: Optional[dict] = None
    created_at: datetime

    class Config:
        from_attributes = True


async def _conversation_bot_info(db: AsyncSession, conversations: list) -> dict:
    """{conversation id: {id, name, color, icon, available}} for chats run with an activated teacherbot."""
    from app.models.teacherbot import Teacherbot
    ids = {conv.teacherbot_id for conv in conversations if conv.teacherbot_id}
    bots = {bot.id: bot for bot in (await db.scalars(select(Teacherbot).where(Teacherbot.id.in_(ids)))).all()} if ids else {}
    out = {}
    for conv in conversations:
        if not conv.teacherbot_id:
            continue
        bot = bots.get(conv.teacherbot_id)
        out[conv.id] = (
            {"id": str(bot.id), "name": bot.name, "color": bot.color, "icon": bot.icon, "avatar_style": bot.avatar_style,
             "enable_live_voice": bot.enable_live_voice, "enable_inquiry": bot.enable_inquiry, "available": True}
            if bot else {"id": str(conv.teacherbot_id), "name": "Teacherbot eliminato", "color": None, "icon": None, "available": False}
        )
    return out


@router.get("/conversations", response_model=list[TeacherConversationResponse])
async def list_teacher_conversations(
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
    limit: int = Query(50, le=100),
):
    """List all AI chat conversations for the current teacher"""
    from app.models import TeacherConversation, TeacherConversationMessage
    
    # Get conversations with message count
    result = await db.execute(
        select(
            TeacherConversation,
            func.count(TeacherConversationMessage.id).label('message_count')
        )
        .outerjoin(TeacherConversationMessage)
        .where(TeacherConversation.teacher_id == teacher.id)
        .group_by(TeacherConversation.id)
        .order_by(TeacherConversation.updated_at.desc())
        .limit(limit)
    )
    rows = result.all()

    bot_info = await _conversation_bot_info(db, [conv for conv, _ in rows])
    return [
        TeacherConversationResponse(
            id=conv.id,
            title=conv.title,
            agent_mode=conv.agent_mode,
            created_at=conv.created_at,
            updated_at=conv.updated_at,
            message_count=msg_count,
            teacherbot=bot_info.get(conv.id),
        )
        for conv, msg_count in rows
    ]


@router.post("/conversations", response_model=TeacherConversationResponse)
async def create_teacher_conversation(
    request: TeacherConversationCreate,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    """Create a new AI chat conversation"""
    from app.models import TeacherConversation
    
    conversation = TeacherConversation(
        tenant_id=teacher.tenant_id,
        teacher_id=teacher.id,
        title=request.title,
        agent_mode=request.agent_mode,
    )
    if request.teacherbot_id:
        from app.api.v1.endpoints.teacherbots import teacher_accessible_bot
        if not await teacher_accessible_bot(db, teacher, request.teacherbot_id):
            raise HTTPException(status_code=404, detail="Teacherbot non disponibile")
        conversation.teacherbot_id = request.teacherbot_id
    db.add(conversation)
    await db.commit()
    await db.refresh(conversation)

    return TeacherConversationResponse(
        id=conversation.id,
        title=conversation.title,
        agent_mode=conversation.agent_mode,
        created_at=conversation.created_at,
        updated_at=conversation.updated_at,
        message_count=0,
        teacherbot=(await _conversation_bot_info(db, [conversation])).get(conversation.id),
    )


@router.get("/conversations/{conversation_id}", response_model=dict)
async def get_teacher_conversation(
    conversation_id: UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
    limit: int = Query(30, ge=1, le=200),
    before_id: Optional[str] = Query(None),
):
    """Get a conversation with its most recent messages (paginated).
    Pass before_id to load messages older than that message id.
    """
    from app.models import TeacherConversation, TeacherConversationMessage

    result = await db.execute(
        select(TeacherConversation)
        .where(TeacherConversation.id == conversation_id)
        .where(TeacherConversation.teacher_id == teacher.id)
    )
    conversation = result.scalar_one_or_none()

    if not conversation:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Conversation not found")

    # Build base query
    msg_query = (
        select(TeacherConversationMessage)
        .where(TeacherConversationMessage.conversation_id == conversation_id)
        .order_by(TeacherConversationMessage.created_at.desc())
        .limit(limit + 1)  # fetch one extra to know if there are more
    )

    if before_id:
        # Find the created_at of the cursor message
        cursor_result = await db.execute(
            select(TeacherConversationMessage.created_at)
            .where(TeacherConversationMessage.id == UUID(before_id))
        )
        cursor_ts = cursor_result.scalar_one_or_none()
        if cursor_ts:
            msg_query = msg_query.where(TeacherConversationMessage.created_at < cursor_ts)

    msg_result = await db.execute(msg_query)
    rows = msg_result.scalars().all()

    has_more = len(rows) > limit
    messages = list(reversed(rows[:limit]))  # return in chronological order

    return {
        "id": conversation.id,
        "title": conversation.title,
        "agent_mode": conversation.agent_mode,
        "document_json": conversation.document_json,
        "created_at": conversation.created_at,
        "updated_at": conversation.updated_at,
        "has_more": has_more,
        "messages": [
            {
                "id": str(m.id),
                "role": m.role,
                "content": m.content,
                "provider": m.provider,
                "model": m.model,
                "token_usage_json": (m.attachments_json or {}).get("token_usage_json"),
                "attachments_json": {"files": (m.attachments_json or {}).get("files", [])},
                "podcast": (m.attachments_json or {}).get("podcast"),
                "protocol": public_protocol_state(m.id, (m.attachments_json or {}).get("protocol")),
                "calendar": (m.attachments_json or {}).get("calendar"),
                "writing_task": (m.attachments_json or {}).get("writing_task"),
                "handoff": (m.attachments_json or {}).get("handoff"),
                "created_at": m.created_at.isoformat(),
            }
            for m in messages
        ]
    }


@router.post("/conversations/{conversation_id}/messages", response_model=TeacherMessageResponse)
async def add_message_to_conversation(
    conversation_id: UUID,
    request: TeacherMessageCreate,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    """Add a message to a conversation"""
    from app.models import TeacherConversation, TeacherConversationMessage
    
    # Verify ownership
    result = await db.execute(
        select(TeacherConversation)
        .where(TeacherConversation.id == conversation_id)
        .where(TeacherConversation.teacher_id == teacher.id)
    )
    conversation = result.scalar_one_or_none()
    
    if not conversation:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Conversation not found")
    
    attachments_json = dict(request.attachments_json or {})
    if request.token_usage_json:
        attachments_json["token_usage_json"] = request.token_usage_json

    message = TeacherConversationMessage(
        tenant_id=teacher.tenant_id,
        conversation_id=conversation_id,
        role=request.role,
        content=request.content,
        provider=request.provider,
        model=request.model,
        attachments_json=attachments_json or None,
    )
    db.add(message)
    
    # Update conversation title if first user message and no title
    if not conversation.title and request.role == 'user':
        conversation.title = request.content[:50] + ('...' if len(request.content) > 50 else '')
    
    # Update conversation timestamp
    conversation.updated_at = func.now()
    
    await db.commit()
    await db.refresh(message)
    
    return TeacherMessageResponse(
        id=message.id,
        role=message.role,
        content=message.content,
        provider=message.provider,
        model=message.model,
        token_usage_json=(message.attachments_json or {}).get("token_usage_json"),
        attachments_json={"files": (message.attachments_json or {}).get("files", [])},
        podcast=(message.attachments_json or {}).get("podcast"),
        created_at=message.created_at,
    )


@router.delete("/conversations/{conversation_id}")
async def delete_teacher_conversation(
    conversation_id: UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    """Delete a conversation and all its messages"""
    from app.models import TeacherConversation
    
    result = await db.execute(
        select(TeacherConversation)
        .where(TeacherConversation.id == conversation_id)
        .where(TeacherConversation.teacher_id == teacher.id)
    )
    conversation = result.scalar_one_or_none()
    
    if not conversation:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Conversation not found")
    
    await db.delete(conversation)  # Cascade deletes messages
    await db.commit()
    
    return {"message": "Conversation deleted"}


@router.delete("/conversations")
async def delete_all_teacher_conversations(
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    """Delete all AI chat conversations for current teacher"""
    from app.models import TeacherConversation

    result = await db.execute(
        select(TeacherConversation).where(TeacherConversation.teacher_id == teacher.id)
    )
    conversations = result.scalars().all()

    deleted = 0
    for conv in conversations:
        await db.delete(conv)
        deleted += 1

    await db.commit()
    return {"message": "All conversations deleted", "deleted_count": deleted}


@router.put("/conversations/{conversation_id}/document")
async def save_conversation_document(
    conversation_id: UUID,
    request: dict,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    """Save or update the generated document attached to a conversation."""
    from app.models import TeacherConversation

    result = await db.execute(
        select(TeacherConversation)
        .where(TeacherConversation.id == conversation_id)
        .where(TeacherConversation.teacher_id == teacher.id)
    )
    conversation = result.scalar_one_or_none()
    if not conversation:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Conversation not found")

    conversation.document_json = request
    await db.commit()
    return {"ok": True}


@router.delete("/conversations/{conversation_id}/document")
async def delete_conversation_document(
    conversation_id: UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    """Remove the generated document from a conversation."""
    from app.models import TeacherConversation

    result = await db.execute(
        select(TeacherConversation)
        .where(TeacherConversation.id == conversation_id)
        .where(TeacherConversation.teacher_id == teacher.id)
    )
    conversation = result.scalar_one_or_none()
    if not conversation:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Conversation not found")

    conversation.document_json = None
    await db.commit()
    return {"ok": True}


def _extract_pdf_images(data: bytes, mode: str) -> dict:
    """Pull embedded images (or page renders) out of a PDF as small JPEG data URLs."""
    import base64
    import fitz  # PyMuPDF

    max_images, max_side, max_total = 40, 1200, 14_000_000
    out: list[dict] = []
    total = 0
    doc = fitz.open(stream=data, filetype="pdf")
    try:
        page_count = doc.page_count

        def encode(pix: "fitz.Pixmap") -> bytes:
            if pix.alpha or pix.colorspace is None or pix.colorspace.n != 3:
                pix = fitz.Pixmap(fitz.csRGB, pix)
            factor = 0
            while max(pix.width, pix.height) >> factor > max_side:
                factor += 1
            if factor:
                pix.shrink(factor)
            return pix.tobytes("jpeg", jpg_quality=78)

        if mode == "pages":
            for index in range(min(page_count, 30)):
                pix = doc[index].get_pixmap(matrix=fitz.Matrix(1.4, 1.4), alpha=False)
                blob = encode(pix)
                if total + len(blob) > max_total:
                    break
                total += len(blob)
                out.append({"id": f"p{index + 1}", "page": index + 1, "width": pix.width, "height": pix.height,
                            "data_url": "data:image/jpeg;base64," + base64.b64encode(blob).decode()})
        else:
            seen: set[int] = set()
            for index in range(page_count):
                for item in doc[index].get_images(full=True):
                    xref, smask = item[0], item[1]
                    if xref in seen or len(out) >= max_images:
                        continue
                    seen.add(xref)
                    try:
                        pix = fitz.Pixmap(doc, xref)
                        if min(pix.width, pix.height) < 140 or pix.width * pix.height < 40_000:
                            continue
                        if smask:
                            pix = fitz.Pixmap(pix, fitz.Pixmap(doc, smask))
                        width, height = pix.width, pix.height
                        blob = encode(pix)
                    except Exception:
                        continue
                    if total + len(blob) > max_total:
                        break
                    total += len(blob)
                    out.append({"id": f"x{xref}", "page": index + 1, "width": width, "height": height,
                                "data_url": "data:image/jpeg;base64," + base64.b64encode(blob).decode()})
        return {"page_count": page_count, "images": out}
    finally:
        doc.close()


@router.post("/doc-images/from-pdf")
async def extract_document_images_from_pdf(
    teacher: Annotated[User, Depends(get_current_teacher)],
    file: UploadFile = File(...),
    mode: str = Query("images", pattern="^(images|pages)$"),
):
    """List the images of a PDF (embedded pictures or whole-page renders) so a teacher can place them in a generated document."""
    data = await file.read()
    if len(data) > 30 * 1024 * 1024:
        raise HTTPException(status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, detail="PDF troppo grande (max 30 MB)")
    if not data.startswith(b"%PDF"):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Il file non è un PDF")
    try:
        return await asyncio.to_thread(_extract_pdf_images, data, mode)
    except Exception as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Impossibile leggere il PDF") from exc


@router.patch("/conversations/{conversation_id}")
async def update_teacher_conversation(
    conversation_id: UUID,
    request: TeacherConversationCreate,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    """Update conversation title or mode"""
    from app.models import TeacherConversation
    
    result = await db.execute(
        select(TeacherConversation)
        .where(TeacherConversation.id == conversation_id)
        .where(TeacherConversation.teacher_id == teacher.id)
    )
    conversation = result.scalar_one_or_none()
    
    if not conversation:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Conversation not found")
    
    if request.title is not None:
        conversation.title = request.title
    if request.agent_mode is not None:
        conversation.agent_mode = request.agent_mode
    
    await db.commit()
    await db.refresh(conversation)
    
    return {"id": conversation.id, "title": conversation.title, "agent_mode": conversation.agent_mode}


# ---------------------------------------------------------------------------
# Teacher: full chatbot profiles (with system_prompt) for the demo/edit page
# ---------------------------------------------------------------------------

@router.get("/chatbot-profiles-full")
async def list_chatbot_profiles_full(
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    """Return all student-visible chatbot profiles including their system prompts."""
    from app.services.chatbot_profiles import CHATBOT_PROFILES
    return {
        key: {
            "key": key,
            "name": profile["name"],
            "description": profile.get("description", ""),
            "icon": profile.get("icon", "bot"),
            "system_prompt": profile["system_prompt"],
            "suggested_prompts": profile.get("suggested_prompts", []),
        }
        for key, profile in CHATBOT_PROFILES.items()
        if not profile.get("teacher_only", False)
    }


# ---------------------------------------------------------------------------
# Support Chat Prompt Customization
# ---------------------------------------------------------------------------

class SupportChatPromptResponse(BaseModel):
    custom_prompt: str | None
    default_prompt: str


class SupportChatPromptUpdate(BaseModel):
    prompt: str | None  # None means reset to default


@router.get("/support-chat/prompt", response_model=SupportChatPromptResponse)
async def get_support_chat_prompt(
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    """Get the teacher's custom support chat system prompt and the default."""
    from app.services.chatbot_profiles import get_profile
    default_prompt = get_profile("teacher_support")["system_prompt"]
    return SupportChatPromptResponse(
        custom_prompt=teacher.support_chat_system_prompt,
        default_prompt=default_prompt,
    )


@router.put("/support-chat/prompt")
async def update_support_chat_prompt(
    body: SupportChatPromptUpdate,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    """Set or clear the teacher's custom support chat system prompt."""
    teacher.support_chat_system_prompt = body.prompt or None
    await db.commit()
    return {"status": "ok", "custom_prompt": teacher.support_chat_system_prompt}


@router.get("/support-chat/settings", response_model=SupportChatSettingsResponse)
async def get_support_chat_settings(
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    from app.services.chatbot_profiles import get_profile

    preferences = SupportChatSettings.model_validate(teacher.support_chat_settings or {})
    return SupportChatSettingsResponse(
        **preferences.model_dump(),
        custom_prompt=teacher.support_chat_system_prompt,
        default_prompt=get_profile("teacher_support")["system_prompt"],
    )


@router.put("/support-chat/settings", response_model=SupportChatSettingsResponse)
async def update_support_chat_settings(
    body: SupportChatSettingsUpdate,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    await require_owned_avatar(db, body.avatar_style, teacher.tenant_id, teacher_id=teacher.id)
    teacher.support_chat_settings = body.model_dump(mode="json", exclude={"custom_prompt"})
    teacher.support_chat_system_prompt = body.custom_prompt or None
    await db.commit()
    return await get_support_chat_settings(teacher)


# ---------------------------------------------------------------------------
# Session Chatbot Profile Overrides
# ---------------------------------------------------------------------------

class ProfileOverrideItem(BaseModel):
    profile_key: str
    name: str
    description: str
    default_prompt: str
    custom_prompt: str | None


class ProfileOverrideUpsert(BaseModel):
    system_prompt: str | None  # None means delete/reset to default


@router.get("/sessions/{session_id}/chatbot-profiles")
async def list_session_chatbot_profiles(
    session_id: UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    """Return all student-visible chatbot profiles with any teacher overrides for this session."""
    from app.models.session import SessionProfileOverride
    from app.services.chatbot_profiles import CHATBOT_PROFILES

    await get_session_with_access_check(session_id, teacher, db)

    # Load all existing overrides for this session
    result = await db.execute(
        select(SessionProfileOverride).where(SessionProfileOverride.session_id == session_id)
    )
    overrides = {o.profile_key: o.custom_system_prompt for o in result.scalars().all()}

    profiles = []
    for key, profile in CHATBOT_PROFILES.items():
        if profile.get("teacher_only"):
            continue
        profiles.append({
            "profile_key": key,
            "name": profile["name"],
            "description": profile.get("description", ""),
            "default_prompt": profile["system_prompt"],
            "custom_prompt": overrides.get(key),
        })

    return profiles


@router.put("/sessions/{session_id}/chatbot-profiles/{profile_key}")
async def upsert_session_chatbot_profile(
    session_id: UUID,
    profile_key: str,
    body: ProfileOverrideUpsert,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    """Set or clear a custom system prompt for a profile in a session."""
    from app.models.session import SessionProfileOverride
    from app.services.chatbot_profiles import CHATBOT_PROFILES

    if profile_key not in CHATBOT_PROFILES:
        raise HTTPException(status_code=404, detail="Profile not found")

    session_obj = await get_session_with_access_check(session_id, teacher, db)

    result = await db.execute(
        select(SessionProfileOverride)
        .where(SessionProfileOverride.session_id == session_id)
        .where(SessionProfileOverride.profile_key == profile_key)
    )
    override = result.scalar_one_or_none()

    if body.system_prompt is None or body.system_prompt.strip() == "":
        # Delete override (reset to default)
        if override:
            await db.delete(override)
            await db.commit()
        return {"status": "reset"}

    if override:
        override.custom_system_prompt = body.system_prompt
    else:
        db.add(SessionProfileOverride(
            tenant_id=session_obj.tenant_id,
            session_id=session_id,
            profile_key=profile_key,
            custom_system_prompt=body.system_prompt,
        ))

    await db.commit()
    return {"status": "ok", "profile_key": profile_key}


@router.delete("/sessions/{session_id}/chatbot-profiles/{profile_key}")
async def delete_session_chatbot_profile_override(
    session_id: UUID,
    profile_key: str,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    """Remove a custom system prompt override, reverting to default."""
    from app.models.session import SessionProfileOverride

    await get_session_with_access_check(session_id, teacher, db)

    result = await db.execute(
        select(SessionProfileOverride)
        .where(SessionProfileOverride.session_id == session_id)
        .where(SessionProfileOverride.profile_key == profile_key)
    )
    override = result.scalar_one_or_none()
    if override:
        await db.delete(override)
        await db.commit()

    return {"status": "reset"}


# ── Self-service password change ──────────────────────────────────────────────

class ChangePasswordRequest(BaseModel):
    current_password: str
    new_password: str
    confirm_password: str


@router.post("/profile/change-password")
async def change_password(
    request: ChangePasswordRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    if not teacher.password_hash or not await verify_password_async(request.current_password, teacher.password_hash):
        raise HTTPException(status_code=400, detail="Password attuale non corretta")

    if request.new_password != request.confirm_password:
        raise HTTPException(status_code=400, detail="Le password non coincidono")

    if len(request.new_password) < 8:
        raise HTTPException(status_code=400, detail="La password deve essere di almeno 8 caratteri")

    teacher.password_hash = await hash_password_async(request.new_password)
    await db.commit()
    return {"message": "Password aggiornata con successo"}


# ── School owner: invito colleghi ─────────────────────────────────────────────

class ColleagueInviteRequest(BaseModel):
    email: str
    first_name: str
    last_name: str


@router.post("/colleagues/invite")
async def invite_colleague(
    payload: ColleagueInviteRequest,
    http_request: "Request",
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    """
    Solo per school owner: invita un collega nel proprio tenant SCHOOL.
    Verifica che il tenant sia SCHOOL, che il docente sia owner, e che
    non si superi il limite max_teachers.
    """
    from app.models.tenant import Tenant
    from app.models.enums import TenantType
    from app.models.invitation import PlatformInvitation
    from app.models.enums import InvitationStatus as IS
    from app.services.email_service import email_service
    from app.core.url_utils import resolve_frontend_url
    from app.core.config import settings
    from app.models.user import ActivationToken
    import secrets
    from datetime import timezone, timedelta

    if not getattr(teacher, 'is_school_owner', False):
        raise HTTPException(status_code=403, detail="Solo lo school owner può invitare colleghi")

    tenant = (await db.execute(select(Tenant).where(Tenant.id == teacher.tenant_id))).scalar_one_or_none()
    if not tenant or getattr(tenant, 'tenant_type', '') != TenantType.SCHOOL.value:
        raise HTTPException(status_code=403, detail="Questa funzione è disponibile solo per tenants scolastici")

    # Conta docenti attivi nel tenant
    active_teachers = (await db.execute(
        select(func.count(User.id)).where(
            User.tenant_id == teacher.tenant_id,
            User.is_active == True,
            User.role == UserRole.TEACHER,
        )
    )).scalar_one() or 0
    if active_teachers >= tenant.max_teachers:
        raise HTTPException(
            status_code=403,
            detail=f"Limite docenti raggiunto per questa scuola (max {tenant.max_teachers})",
        )

    email = payload.email.strip().lower()
    if (await db.execute(select(User).where(User.email == email, User.is_active == True))).scalar_one_or_none():
        raise HTTPException(status_code=400, detail="Email già registrata sulla piattaforma")

    # Scade eventuali inviti pending precedenti
    for inv in (await db.execute(
        select(PlatformInvitation).where(
            PlatformInvitation.email == email,
            PlatformInvitation.status == IS.PENDING.value,
        )
    )).scalars().all():
        inv.status = IS.EXPIRED.value

    # Crea utente
    temp_password = secrets.token_urlsafe(12)
    new_teacher = User(
        tenant_id=teacher.tenant_id,
        email=email,
        password_hash=await hash_password_async(temp_password),
        role=UserRole.TEACHER,
        first_name=payload.first_name,
        last_name=payload.last_name,
        institution=tenant.name,
        is_verified=True,
    )
    db.add(new_teacher)
    await db.flush()

    # Token attivazione
    activation_token = secrets.token_urlsafe(48)
    db.add(ActivationToken(
        user_id=new_teacher.id,
        token=activation_token,
        temporary_password=temp_password,
        expires_at=datetime.now(timezone.utc) + timedelta(hours=settings.ACTIVATION_TOKEN_EXPIRE_HOURS),
    ))

    # Invito
    inv = PlatformInvitation(
        tenant_id=teacher.tenant_id,
        email=email,
        first_name=payload.first_name,
        last_name=payload.last_name,
        school=tenant.name,
        role="TEACHER",
        token=secrets.token_urlsafe(32),
        status=IS.PENDING.value,
        invited_by_id=teacher.id,
        expires_at=datetime.now(timezone.utc) + timedelta(days=7),
    )
    db.add(inv)
    await db.commit()

    activation_link = f"{resolve_frontend_url(http_request.headers.get('origin'))}/activate/{activation_token}"
    await email_service.send_teacher_activation_email(
        to_email=email,
        first_name=payload.first_name,
        last_name=payload.last_name,
        activation_link=activation_link,
    )

    return {"message": f"Invito inviato a {email}", "teacher_id": str(new_teacher.id)}


@router.get("/colleagues")
async def list_colleagues(
    db: Annotated[AsyncSession, Depends(get_db)],
    teacher: Annotated[User, Depends(get_current_teacher)],
):
    """Lista tutti i colleghi nel tenant SCHOOL (solo school owner)."""
    from app.models.tenant import Tenant
    from app.models.enums import TenantType

    if not getattr(teacher, 'is_school_owner', False):
        raise HTTPException(status_code=403, detail="Solo lo school owner può vedere i colleghi")

    tenant = (await db.execute(select(Tenant).where(Tenant.id == teacher.tenant_id))).scalar_one_or_none()
    if not tenant or getattr(tenant, 'tenant_type', '') != TenantType.SCHOOL.value:
        raise HTTPException(status_code=403, detail="Solo per tenant scolastici")

    colleagues = (await db.execute(
        select(User).where(
            User.tenant_id == teacher.tenant_id,
            User.is_active == True,
            User.id != teacher.id,
        )
    )).scalars().all()

    return {
        "colleagues": [
            {
                "id": str(c.id),
                "first_name": c.first_name,
                "last_name": c.last_name,
                "email": c.email,
                "is_verified": c.is_verified,
                "last_login_at": c.last_login_at.isoformat() if c.last_login_at else None,
            }
            for c in colleagues
        ],
        "max_teachers": tenant.max_teachers,
        "current_count": len(colleagues) + 1,  # +1 per l'owner stesso
    }
