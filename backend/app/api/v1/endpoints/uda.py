"""
UDA (Unità Didattica) API endpoints
Teacher creates and manages class-level teaching units through a 5-phase agent workflow.
Students see published UDAs as folders in their tasks module.
"""

import json
import uuid as uuid_module
import logging
from typing import Annotated, Optional
from datetime import datetime

from fastapi import APIRouter, Depends, HTTPException, UploadFile, File, Form, status
from fastapi.responses import StreamingResponse
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select
from pydantic import BaseModel

from app.core.database import get_db
from app.api.deps import get_current_teacher, get_current_student
from app.models.user import User
from app.models.session import Class, Session, SessionStudent
from app.models.enums import SessionStatus
from app.models.task import Task, TaskStatus, TaskType
from app.services import background_jobs
from app.services.uda_agent import generate_kb, generate_plan, generate_item_content, chat_iterate, _extract_json
from app.services.document_processor import DocumentProcessor

logger = logging.getLogger(__name__)
router = APIRouter()

document_processor = DocumentProcessor()


# ─────────────────────────────────────────────────────────────────────────────
# Helpers
# ─────────────────────────────────────────────────────────────────────────────

async def _get_class_for_teacher(class_id: str, teacher: User, db: AsyncSession) -> Class:
    from sqlalchemy import or_
    from app.models.invitation import ClassTeacher

    result = await db.execute(
        select(Class).where(Class.id == uuid_module.UUID(class_id), Class.tenant_id == teacher.tenant_id)
    )
    cls = result.scalar_one_or_none()
    if not cls:
        raise HTTPException(status_code=404, detail="Class not found")

    # Check teacher owns or co-teaches the class
    if cls.teacher_id != teacher.id:
        ct_result = await db.execute(
            select(ClassTeacher).where(
                ClassTeacher.class_id == cls.id,
                ClassTeacher.teacher_id == teacher.id,
            )
        )
        if not ct_result.scalar_one_or_none():
            raise HTTPException(status_code=403, detail="No access to this class")
    return cls


def _uda_to_dict(uda: Task, children: list[Task] | None = None, *, for_student: bool = False) -> dict:
    kb = {}
    plan = {}
    try:
        content = json.loads(uda.content_json or "{}")
        kb = content.get("kb", {})
        plan = content.get("plan", {})
    except Exception:
        pass

    return {
        "id": str(uda.id),
        "title": uda.title,
        "description": uda.description,
        "status": uda.status.value,
        "uda_phase": uda.uda_phase,
        "kb": kb,
        "plan": plan,
        "created_at": uda.created_at.isoformat() if uda.created_at else None,
        "updated_at": uda.updated_at.isoformat() if uda.updated_at else None,
        "children": [_child_to_dict(c, for_student=for_student) for c in (children or [])],
    }


def _child_to_dict(t: Task, *, for_student: bool = False) -> dict:
    from app.services import task_answer_key
    content = {}
    raw = task_answer_key.student_content(t.content_json, reveal=False) if for_student else t.content_json
    try:
        content = json.loads(raw or "{}")
    except Exception:
        pass
    return {
        "id": str(t.id),
        "title": t.title,
        "task_type": t.task_type.value,
        "status": t.status.value,
        "content": content,
    }


# ─────────────────────────────────────────────────────────────────────────────
# Teacher endpoints
# ─────────────────────────────────────────────────────────────────────────────

@router.get("/teacher/classes/{class_id}/udas")
async def list_udas(
    class_id: str,
    teacher: Annotated[User, Depends(get_current_teacher)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    """List all UDAs for a class."""
    cls = await _get_class_for_teacher(class_id, teacher, db)
    result = await db.execute(
        select(Task)
        .where(Task.class_id == cls.id, Task.task_type == TaskType.UDA, Task.parent_uda_id.is_(None))
        .order_by(Task.created_at.desc())
    )
    udas = result.scalars().all()

    # Load children for each UDA
    out = []
    for uda in udas:
        cr = await db.execute(
            select(Task)
            .where(Task.parent_uda_id == uda.id, Task.session_id.is_(None))
            .order_by(Task.created_at)
        )
        children = cr.scalars().all()
        out.append(_uda_to_dict(uda, list(children), for_student=True))
    return out


@router.post("/teacher/classes/{class_id}/udas")
async def create_uda(
    class_id: str,
    title: Annotated[str, Form()],
    teacher: Annotated[User, Depends(get_current_teacher)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    """Create a new empty UDA (phase: briefing)."""
    cls = await _get_class_for_teacher(class_id, teacher, db)

    uda = Task(
        id=uuid_module.uuid4(),
        tenant_id=teacher.tenant_id,
        class_id=cls.id,
        session_id=None,
        title=title,
        task_type=TaskType.UDA,
        status=TaskStatus.DRAFT,
        uda_phase="briefing",
        content_json=json.dumps({"kb": {}, "plan": {}, "chat_history": []}),
    )
    db.add(uda)
    await db.commit()
    await db.refresh(uda)
    return _uda_to_dict(uda)


@router.post("/teacher/classes/{class_id}/udas/{uda_id}/generate-kb")
async def api_generate_kb(
    class_id: str,
    uda_id: str,
    prompt: Annotated[str, Form()],
    teacher: Annotated[User, Depends(get_current_teacher)],
    db: Annotated[AsyncSession, Depends(get_db)],
    files: list[UploadFile] = File(default=[]),
    language: Annotated[Optional[str], Form()] = None,
    school_level: Annotated[Optional[str], Form()] = None,
):
    """Phase 1: Generate / update the knowledge base from prompt + optional documents."""
    cls = await _get_class_for_teacher(class_id, teacher, db)
    result = await db.execute(select(Task).where(Task.id == uuid_module.UUID(uda_id), Task.class_id == cls.id))
    uda = result.scalar_one_or_none()
    if not uda:
        raise HTTPException(status_code=404, detail="UDA not found")

    # Extract text from uploaded documents
    doc_texts: list[str] = []
    for upload in files:
        file_bytes = await upload.read()
        mime = upload.content_type or ""
        filename = upload.filename or ""
        try:
            text, _, _ = await document_processor._extract_content(file_bytes, filename, mime, [])
            if text:
                doc_texts.append(text)
        except Exception as e:
            logger.warning(f"Could not extract text from {filename}: {e}")

    existing = {}
    try:
        existing = json.loads(uda.content_json or "{}").get("kb", {})
    except Exception:
        pass

    kb = await generate_kb(
        prompt,
        doc_texts,
        existing_kb=existing or None,
        language=language or None,
        school_level=school_level or None,
    )

    content = json.loads(uda.content_json or "{}")
    content["kb"] = kb
    content["briefing"] = prompt  # preserve original teacher instructions for plan generation
    uda.content_json = json.dumps(content, ensure_ascii=False)
    uda.uda_phase = "kb"
    uda.updated_at = datetime.utcnow()
    await db.commit()
    await db.refresh(uda)
    return {"kb": kb, "uda_phase": uda.uda_phase}


@router.post("/teacher/classes/{class_id}/udas/{uda_id}/generate-plan")
async def api_generate_plan(
    class_id: str,
    uda_id: str,
    teacher: Annotated[User, Depends(get_current_teacher)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    """Phase 2: Generate the plan (list of items to produce)."""
    cls = await _get_class_for_teacher(class_id, teacher, db)
    result = await db.execute(select(Task).where(Task.id == uuid_module.UUID(uda_id), Task.class_id == cls.id))
    uda = result.scalar_one_or_none()
    if not uda:
        raise HTTPException(status_code=404, detail="UDA not found")

    content = json.loads(uda.content_json or "{}")
    kb = content.get("kb", {})
    if not kb:
        raise HTTPException(status_code=400, detail="KB not yet generated")
    teacher_request = content.get("briefing", "")

    plan = await generate_plan(kb, teacher_request=teacher_request)
    content["plan"] = plan
    uda.content_json = json.dumps(content, ensure_ascii=False)
    uda.uda_phase = "plan"
    uda.updated_at = datetime.utcnow()
    await db.commit()
    return {"plan": plan, "uda_phase": uda.uda_phase}


@router.put("/teacher/classes/{class_id}/udas/{uda_id}/kb")
async def update_kb(
    class_id: str,
    uda_id: str,
    body: dict,
    teacher: Annotated[User, Depends(get_current_teacher)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    """Manually update the knowledge base."""
    cls = await _get_class_for_teacher(class_id, teacher, db)
    result = await db.execute(select(Task).where(Task.id == uuid_module.UUID(uda_id), Task.class_id == cls.id))
    uda = result.scalar_one_or_none()
    if not uda:
        raise HTTPException(status_code=404, detail="UDA not found")

    content = json.loads(uda.content_json or "{}")
    content["kb"] = body
    uda.content_json = json.dumps(content, ensure_ascii=False)
    uda.updated_at = datetime.utcnow()
    await db.commit()
    return {"kb": body}


@router.put("/teacher/classes/{class_id}/udas/{uda_id}/plan")
async def update_plan(
    class_id: str,
    uda_id: str,
    body: dict,
    teacher: Annotated[User, Depends(get_current_teacher)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    """Manually update the plan (add/remove/edit items)."""
    cls = await _get_class_for_teacher(class_id, teacher, db)
    result = await db.execute(select(Task).where(Task.id == uuid_module.UUID(uda_id), Task.class_id == cls.id))
    uda = result.scalar_one_or_none()
    if not uda:
        raise HTTPException(status_code=404, detail="UDA not found")

    content = json.loads(uda.content_json or "{}")
    content["plan"] = body
    uda.content_json = json.dumps(content, ensure_ascii=False)
    uda.updated_at = datetime.utcnow()
    await db.commit()
    return {"plan": body}


@router.post("/teacher/classes/{class_id}/udas/{uda_id}/generate-content")
async def api_generate_content(
    class_id: str,
    uda_id: str,
    teacher: Annotated[User, Depends(get_current_teacher)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    """Phase 3: Generate all content items in the plan. Returns SSE stream."""
    cls = await _get_class_for_teacher(class_id, teacher, db)
    result = await db.execute(select(Task).where(Task.id == uuid_module.UUID(uda_id), Task.class_id == cls.id))
    uda = result.scalar_one_or_none()
    if not uda:
        raise HTTPException(status_code=404, detail="UDA not found")

    content = json.loads(uda.content_json or "{}")
    kb = content.get("kb", {})
    plan = content.get("plan", {})
    teacher_request = content.get("briefing", "")
    items = plan.get("items", [])
    if not items:
        raise HTTPException(status_code=400, detail="Plan not yet generated or empty")

    # Mark as generating
    uda.uda_phase = "generating"
    uda.updated_at = datetime.utcnow()
    await db.commit()

    async def _stream():
        for i, item in enumerate(items):
            try:
                yield f"data: {json.dumps({'event': 'item_start', 'index': i, 'title': item['title'], 'type': item['type']})}\n\n"
                raw_content = await generate_item_content(item, kb, teacher_request=teacher_request or None)

                # Determine task_type
                type_map = {
                    "lesson": TaskType.LESSON,
                    "quiz": TaskType.QUIZ,
                    "exercise": TaskType.EXERCISE,
                    "presentation": TaskType.PRESENTATION,
                }
                task_type = type_map.get(item.get("type", "lesson"), TaskType.LESSON)

                # Store content as JSON for structured types, HTML for lesson
                if task_type == TaskType.LESSON:
                    task_content = json.dumps({"html": raw_content})
                else:
                    try:
                        parsed = _extract_json(raw_content)
                        task_content = json.dumps(parsed, ensure_ascii=False)
                    except Exception as parse_err:
                        logger.error(f"JSON parse failed for {item.get('type')} item '{item.get('title')}': {parse_err}\nRaw: {raw_content[:300]}")
                        task_content = json.dumps({"raw": raw_content})

                child = Task(
                    id=uuid_module.uuid4(),
                    tenant_id=teacher.tenant_id,
                    class_id=cls.id,
                    session_id=None,
                    parent_uda_id=uda.id,
                    title=item["title"],
                    description=item.get("description", ""),
                    task_type=task_type,
                    status=TaskStatus.DRAFT,
                    content_json=task_content,
                )
                db.add(child)
                await db.commit()
                await db.refresh(child)

                yield f"data: {json.dumps({'event': 'item_done', 'index': i, 'task_id': str(child.id), 'title': child.title, 'type': child.task_type.value})}\n\n"
            except Exception as e:
                logger.error(f"Error generating item {i}: {e}")
                yield f"data: {json.dumps({'event': 'item_error', 'index': i, 'error': str(e)})}\n\n"

        # Finalize UDA phase → review
        result2 = await db.execute(select(Task).where(Task.id == uda.id))
        uda2 = result2.scalar_one_or_none()
        if uda2:
            uda2.uda_phase = "review"
            uda2.updated_at = datetime.utcnow()
            await db.commit()
        yield f"data: {json.dumps({'event': 'done', 'uda_phase': 'review'})}\n\n"

    total_items = len(items)

    def track_progress(event: dict, state: background_jobs.ProgressState) -> None:
        name = event.get("event")
        if name == "item_start":
            state.progress = int(event.get("index") or 0) / total_items
            state.label = f"Contenuto {int(event.get('index') or 0) + 1} di {total_items}: {event.get('title') or ''}"[:200]
        elif name in ("item_done", "item_error"):
            state.progress = (int(event.get("index") or 0) + 1) / total_items
        elif name == "done":
            state.label = "Contenuti pronti per la revisione"

    job_id = await background_jobs.start_stream_job(
        background_jobs.JobOwner(tenant_id=teacher.tenant_id, user_id=teacher.id),
        kind="uda_generate",
        title=f"UDA · {uda.title}"[:200],
        description=f"Generazione di {total_items} contenuti didattici" + (f": {teacher_request[:300]}" if teacher_request else ""),
        route=f"/teacher/classes/{cls.id}/uda/{uda.id}",
        resource_id=str(uda.id),
        stream=_stream(),
        event_format="sse",
        progress_fn=track_progress,
        expected_seconds=35.0 * total_items,
    )
    return background_jobs.stream_response(job_id, "text/event-stream")


@router.post("/teacher/classes/{class_id}/udas/{uda_id}/chat")
async def uda_chat(
    class_id: str,
    uda_id: str,
    body: dict,
    teacher: Annotated[User, Depends(get_current_teacher)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    """Iterate on the UDA via natural language. Can modify KB/plan or answer questions."""
    cls = await _get_class_for_teacher(class_id, teacher, db)
    result = await db.execute(select(Task).where(Task.id == uuid_module.UUID(uda_id), Task.class_id == cls.id))
    uda = result.scalar_one_or_none()
    if not uda:
        raise HTTPException(status_code=404, detail="UDA not found")

    user_message = body.get("message", "")
    if not user_message.strip():
        raise HTTPException(status_code=400, detail="Message required")

    content = json.loads(uda.content_json or "{}")

    # Load children to include in UDA state so the model knows what items exist
    cr = await db.execute(
        select(Task)
        .where(Task.parent_uda_id == uda.id, Task.session_id.is_(None))
        .order_by(Task.created_at)
    )
    children = cr.scalars().all()

    uda_state = {
        "title": uda.title,
        "phase": uda.uda_phase,
        "kb": content.get("kb", {}),
        "plan": content.get("plan", {}),
        "children": [_child_to_dict(c) for c in children],
    }
    history = content.get("chat_history", [])

    reply = await chat_iterate(user_message, uda_state, history)

    # Check if model returned a structured action
    updated_kb = None
    updated_plan = None
    updated_item = None
    reply_text = reply
    if reply.strip().startswith("{"):
        try:
            action_data = json.loads(reply)
            action = action_data.get("action")
            if action == "update_kb":
                updated_kb = action_data.get("kb", {})
                content["kb"] = updated_kb
                uda.uda_phase = "kb"
                reply_text = "Ho aggiornato la knowledge base come richiesto."
            elif action == "update_plan":
                updated_plan = action_data.get("plan", {})
                content["plan"] = updated_plan
                uda.uda_phase = "plan"
                reply_text = "Ho aggiornato il piano come richiesto."
            elif action == "update_item":
                item_id = action_data.get("item_id")
                if item_id:
                    child_res = await db.execute(
                        select(Task).where(
                            Task.id == uuid_module.UUID(item_id),
                            Task.parent_uda_id == uda.id,
                            Task.session_id.is_(None),
                        )
                    )
                    child = child_res.scalar_one_or_none()
                    if child:
                        if "title" in action_data:
                            child.title = action_data["title"]
                        if "content" in action_data:
                            new_content = action_data["content"]
                            child.content_json = (
                                json.dumps(new_content, ensure_ascii=False)
                                if isinstance(new_content, dict)
                                else new_content
                            )
                        child.updated_at = datetime.utcnow()
                        updated_item = _child_to_dict(child)
                        reply_text = f"Ho modificato '{child.title}' come richiesto."
                    else:
                        reply_text = "Item non trovato. Verifica di aver indicato l'ID corretto."
        except Exception:
            pass  # keep reply_text = raw reply if JSON parse fails

    # Persist chat history (keep last 40 messages = 20 turns)
    history.append({"role": "user", "content": user_message})
    history.append({"role": "assistant", "content": reply_text})
    content["chat_history"] = history[-40:]

    uda.content_json = json.dumps(content, ensure_ascii=False)
    uda.updated_at = datetime.utcnow()
    await db.commit()

    return {
        "reply": reply_text,
        "updated_kb": updated_kb,
        "updated_plan": updated_plan,
        "updated_item": updated_item,
        "uda_phase": uda.uda_phase,
    }


@router.patch("/teacher/classes/{class_id}/udas/{uda_id}/children/{child_id}")
async def update_child(
    class_id: str,
    uda_id: str,
    child_id: str,
    body: dict,
    teacher: Annotated[User, Depends(get_current_teacher)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    """Update a single child task (title, content, etc.) before publishing."""
    cls = await _get_class_for_teacher(class_id, teacher, db)
    result = await db.execute(
        select(Task).where(
            Task.id == uuid_module.UUID(child_id),
            Task.parent_uda_id == uuid_module.UUID(uda_id),
            Task.class_id == cls.id,
        )
    )
    child = result.scalar_one_or_none()
    if not child:
        raise HTTPException(status_code=404, detail="Child task not found")

    if "title" in body:
        child.title = body["title"]
    if "content" in body:
        child.content_json = json.dumps(body["content"], ensure_ascii=False) if isinstance(body["content"], dict) else body["content"]

    child.updated_at = datetime.utcnow()
    await db.commit()
    return _child_to_dict(child)


@router.delete("/teacher/classes/{class_id}/udas/{uda_id}/children/{child_id}")
async def delete_child(
    class_id: str,
    uda_id: str,
    child_id: str,
    teacher: Annotated[User, Depends(get_current_teacher)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    """Remove a child task from the UDA before publishing."""
    cls = await _get_class_for_teacher(class_id, teacher, db)
    result = await db.execute(
        select(Task).where(
            Task.id == uuid_module.UUID(child_id),
            Task.parent_uda_id == uuid_module.UUID(uda_id),
            Task.class_id == cls.id,
        )
    )
    child = result.scalar_one_or_none()
    if not child:
        raise HTTPException(status_code=404, detail="Child task not found")
    await db.delete(child)
    await db.commit()
    return {"message": "Deleted"}


@router.post("/teacher/classes/{class_id}/udas/{uda_id}/publish")
async def publish_uda(
    class_id: str,
    uda_id: str,
    teacher: Annotated[User, Depends(get_current_teacher)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    """Publish the UDA: clone every child into a per-session copy.

    Only sessions that exist at publish time receive the tasks. Sessions created
    later stay clean until the teacher publishes again. Re-publishing refreshes
    existing copies in place (title/description/content) without touching student
    submissions, and adds copies for any sessions that appeared since.
    """
    cls = await _get_class_for_teacher(class_id, teacher, db)
    result = await db.execute(select(Task).where(Task.id == uuid_module.UUID(uda_id), Task.class_id == cls.id))
    uda = result.scalar_one_or_none()
    if not uda:
        raise HTTPException(status_code=404, detail="UDA not found")

    # Template children only (session_id IS NULL); per-session copies are excluded.
    cr = await db.execute(
        select(Task).where(Task.parent_uda_id == uda.id, Task.session_id.is_(None))
    )
    children = cr.scalars().all()

    # Sessions that exist right now. Ended/trashed sessions are skipped — no point
    # cloning into a session students can no longer enter.
    sr = await db.execute(
        select(Session).where(
            Session.class_id == cls.id,
            Session.status != SessionStatus.ENDED,
            Session.deleted_at.is_(None),
        )
    )
    sessions = list(sr.scalars().all())

    # Existing copies for this UDA, keyed by (source template, session).
    ec = await db.execute(
        select(Task).where(Task.parent_uda_id == uda.id, Task.source_task_id.is_not(None))
    )
    existing_copies: dict[tuple, Task] = {
        (c.source_task_id, c.session_id): c for c in ec.scalars().all()
    }

    uda.status = TaskStatus.PUBLISHED
    uda.uda_phase = "published"
    uda.updated_at = datetime.utcnow()

    copies_written = 0
    for session in sessions:
        for child in children:
            copy = existing_copies.get((child.id, session.id))
            if copy is None:
                copy = Task(
                    id=uuid_module.uuid4(),
                    tenant_id=session.tenant_id,
                    session_id=session.id,
                    class_id=None,
                    parent_uda_id=uda.id,
                    source_task_id=child.id,
                )
                db.add(copy)
            copy.title = child.title
            copy.description = child.description
            copy.task_type = child.task_type
            copy.content_json = child.content_json
            copy.status = TaskStatus.PUBLISHED
            copy.updated_at = datetime.utcnow()
            copies_written += 1

    await db.commit()

    return {
        "message": f"UDA pubblicata su {len(sessions)} sessioni",
        "session_count": len(sessions),
        "item_count": len(children),
        "copies_written": copies_written,
    }


@router.delete("/teacher/classes/{class_id}/udas/{uda_id}")
async def delete_uda(
    class_id: str,
    uda_id: str,
    teacher: Annotated[User, Depends(get_current_teacher)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    """Delete a UDA (cascade deletes children)."""
    cls = await _get_class_for_teacher(class_id, teacher, db)
    result = await db.execute(select(Task).where(Task.id == uuid_module.UUID(uda_id), Task.class_id == cls.id))
    uda = result.scalar_one_or_none()
    if not uda:
        raise HTTPException(status_code=404, detail="UDA not found")
    await db.delete(uda)
    await db.commit()
    return {"message": "UDA eliminata"}


# ─────────────────────────────────────────────────────────────────────────────
# Student endpoints
# ─────────────────────────────────────────────────────────────────────────────

@router.get("/student/udas")
async def student_get_udas(
    student: Annotated[SessionStudent, Depends(get_current_student)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    """Return all published UDAs for the student's class."""
    # Find class_id from student's session
    sr = await db.execute(select(Session).where(Session.id == student.session_id))
    session = sr.scalar_one_or_none()
    if not session:
        return []

    result = await db.execute(
        select(Task).where(
            Task.class_id == session.class_id,
            Task.task_type == TaskType.UDA,
            Task.status == TaskStatus.PUBLISHED,
            Task.parent_uda_id.is_(None),
        ).order_by(Task.created_at.desc())
    )
    udas = result.scalars().all()

    out = []
    for uda in udas:
        cr = await db.execute(
            select(Task).where(
                Task.parent_uda_id == uda.id,
                Task.status == TaskStatus.PUBLISHED,
                # this student's per-session copies only
                Task.session_id == student.session_id,
            ).order_by(Task.created_at)
        )
        children = cr.scalars().all()
        out.append(_uda_to_dict(uda, list(children)))
    return out
