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
from app.models.session import Session, SessionStudent
from app.models.task import Task, TaskStatus, TaskSubmission, TaskType
from app.models.user import User
from app.realtime.gateway import notify_session_teacher, sio
from app.services import authenticated_writing as aw
from app.services.credit_service import credit_service
from app.services.llm_service import llm_service
from app.services.model_roles import pair_for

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
        "task_id": str(draft.task_id) if draft.task_id else None,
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
    if draft.task_id and draft.owner_student_id:
        await _hand_in(db, draft, payload.get("code"))
    return await _report(db, draft)


async def _hand_in(db: AsyncSession, draft: DocumentDraft, seal_code: str | None) -> None:
    """Sealing the draft of a writing task is the hand-in: the sealed text becomes the task submission."""
    task = (await db.execute(select(Task).where(Task.id == draft.task_id))).scalar_one_or_none()
    student = (await db.execute(select(SessionStudent).where(SessionStudent.id == draft.owner_student_id))).scalar_one_or_none()
    if not task or not student or task.task_type != TaskType.WRITING:
        return
    text = aw.document_text_blocks(draft.content_json)
    content_json = json.dumps({"type": "authenticated_writing", "draft_id": str(draft.id), "seal_code": seal_code,
                               "words": aw.document_words(draft.content_json), "html": aw.document_html(draft.content_json)},
                              ensure_ascii=False)
    existing = (await db.execute(select(TaskSubmission).where(
        TaskSubmission.task_id == task.id, TaskSubmission.student_id == student.id))).scalars().first()
    if existing:  # a sealed draft cannot change: only a leftover of an earlier flow could be here
        existing.content, existing.content_json, existing.submitted_at = text, content_json, datetime.utcnow()
        submission = existing
    else:
        submission = TaskSubmission(task_id=task.id, student_id=student.id, content=text, content_json=content_json)
        db.add(submission)
    await db.commit()
    await db.refresh(submission)
    await sio.emit("task_submission", {
        "task_id": str(task.id), "task_title": task.title, "student_id": str(student.id),
        "student_name": student.nickname, "submission_id": str(submission.id),
    }, room=f"session:{student.session_id}")
    await notify_session_teacher(str(student.session_id), {
        "type": "task_submitted", "session_id": str(student.session_id), "student_id": str(student.id),
        "nickname": student.nickname, "task_id": str(task.id), "task_title": task.title,
        "message": f"{student.nickname} ha consegnato il tema \"{task.title}\"", "timestamp": datetime.utcnow().isoformat(),
    })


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


@router.post("/student/authenticated-writing/tasks/{task_id}/draft")
async def student_task_draft(task_id: UUID, db: Db, student: Student):
    """The student's authenticated draft for a writing task, created on first open (one per student and task)."""
    task = (await db.execute(select(Task).where(
        Task.id == task_id, Task.session_id == student.session_id, Task.status != TaskStatus.DRAFT,
        Task.task_type == TaskType.WRITING))).scalar_one_or_none()
    if not task:
        raise HTTPException(404, "Compito non trovato")
    draft = (await db.execute(select(DocumentDraft).where(
        DocumentDraft.task_id == task.id, DocumentDraft.owner_student_id == student.id, DocumentDraft.authenticated.is_(True),
    ).order_by(DocumentDraft.created_at))).scalars().first()
    if not draft:
        if task.status == TaskStatus.CLOSED:
            raise HTTPException(409, "Il compito è chiuso: non si possono più iniziare nuovi testi.")
        title = task.title[:200]
        draft = DocumentDraft(tenant_id=student.tenant_id, session_id=student.session_id, owner_student_id=student.id,
                              title=title, doc_type="document", content_json=_empty_content(title), authenticated=True, task_id=task.id)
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


# ---------------------------------------------------------------- teacher: writing task prompt assistant

class PromptTurn(BaseModel):
    role: str = Field(pattern="^(teacher|assistant)$")
    text: str = Field(max_length=4000)


class PromptAssistBody(BaseModel):
    request: str = Field(min_length=1, max_length=2000)
    prompt: str = Field(default="", max_length=6000)
    title: str = Field(default="", max_length=200)
    history: list[PromptTurn] = Field(default_factory=list, max_length=20)
    session_id: UUID | None = None


PROMPT_SYSTEM = """Sei l'assistente di un docente della scuola italiana che prepara la TRACCIA di un tema da far svolgere
agli studenti in classe, scritto solo da tastiera e senza AI. Il docente ti chiede di proporre, modificare o migliorare
la traccia. Scrivi tracce chiare, adatte all'età indicata, con la consegna in seconda persona («Scrivi…», «Racconta…»).
Se il docente indica una lunghezza, riportala nella traccia con parole esplicite (es. «entro 80 parole», «almeno 300
parole», «tra 200 e 300 parole»): il sistema la usa per mostrare il conteggio delle parole allo studente.
La traccia è testo semplice: niente markdown, niente elenchi puntati, al massimo 120 parole.

Rispondi SOLO con un oggetto JSON valido:
{"title": "titolo breve del compito (max 8 parole)", "prompt": "la traccia completa", "reply": "una frase al docente su cosa hai fatto o una domanda se manca qualcosa di essenziale"}"""


@router.post("/teacher/authenticated-writing/prompt-assist")
async def prompt_assist(body: PromptAssistBody, db: Db, teacher: Teacher):
    """Chat-style help to write the prompt of a writing task: every turn returns the whole updated prompt."""
    return await _assist(db, teacher, request=body.request, prompt=body.prompt, title=body.title,
                         history=[(turn.role, turn.text) for turn in body.history], session_id=body.session_id)


async def _assist(db: AsyncSession, teacher: User, *, request: str, prompt: str, title: str,
                  history: list[tuple[str, str]], session_id: UUID | None) -> dict:
    session = None
    if session_id:
        if not await teacher_can_access_session(db, teacher, session_id):
            raise HTTPException(404, "Sessione non trovata")
        session = (await db.execute(select(Session).where(Session.id == session_id))).scalar_one_or_none()
    class_id = session.class_id if session else None
    if not await credit_service.check_availability(db, teacher.tenant_id, estimated_cost=0.0001, teacher_id=teacher.id,
                                                   class_id=class_id, session_id=session_id):
        raise HTTPException(402, "Crediti AI docente esauriti. Attendi il rinnovo del plafond o contatta l'amministratore.")

    messages: list[dict] = []
    for role, text in history[-10:]:
        messages.append({"role": "user" if role in ("teacher", "user") else "assistant", "content": text[:4000]})
    current = f"Titolo attuale: {title or '(nessuno)'}\nTraccia attuale: {prompt or '(vuota)'}\n\nRichiesta del docente: {request}"
    if messages and messages[-1]["role"] == "user":
        messages.append({"role": "assistant", "content": "Ok."})
    messages.append({"role": "user", "content": current})

    provider, model = pair_for("class.writing_prompt")
    response = await llm_service.generate(messages=messages, system_prompt=PROMPT_SYSTEM, provider=provider, model=model, temperature=0.6, max_tokens=900,
                                          allow_web_search=False)
    try:
        from app.api.v1.endpoints.llm import safe_track_usage
        cost = credit_service.calculate_cost_for_model(response.provider, response.model, response.prompt_tokens, response.completion_tokens)
        await safe_track_usage(db, teacher.tenant_id, response.provider, response.model, cost, {"type": "writing_prompt_assist"},
                               teacher_id=teacher.id, class_id=class_id, session_id=session_id, context="writing_prompt_assist")
    except Exception:
        pass

    raw = (response.content or "").strip()
    start, end = raw.find("{"), raw.rfind("}")
    try:
        data = json.loads(raw[start:end + 1]) if start >= 0 and end > start else {}
    except ValueError:
        data = {}
    prompt = str(data.get("prompt") or "").strip()
    if not prompt:
        raise HTTPException(502, "L'assistente non ha restituito una traccia: riprova.")
    return {"title": str(data.get("title") or title or "").strip()[:200], "prompt": prompt[:6000],
            "reply": str(data.get("reply") or "").strip()[:600]}


class PromptChatBody(BaseModel):
    request: str = Field(min_length=1, max_length=4000)
    conversation_id: UUID | None = None
    session_id: UUID | None = None


@router.post("/teacher/authenticated-writing/prompt-chat")
async def prompt_chat(body: PromptChatBody, db: Db, teacher: Teacher):
    """«Tema» mode of the support chat: each message refines the prompt kept in the conversation (latest
    ``writing_task`` attachment) and both turns are saved there, so the card comes back with the conversation."""
    from app.models.llm import TeacherConversation, TeacherConversationMessage

    conversation = None
    state: dict = {}
    history: list[tuple[str, str]] = []
    if body.conversation_id:
        conversation = (await db.execute(select(TeacherConversation).where(
            TeacherConversation.id == body.conversation_id, TeacherConversation.teacher_id == teacher.id,
            TeacherConversation.tenant_id == teacher.tenant_id))).scalar_one_or_none()
        if not conversation:
            raise HTTPException(404, "Conversazione non trovata.")
        recent = list((await db.execute(select(TeacherConversationMessage).where(
            TeacherConversationMessage.conversation_id == conversation.id)
            .order_by(TeacherConversationMessage.created_at.desc()).limit(12))).scalars().all())
        for message in reversed(recent):
            history.append((message.role, message.content or ""))
            task = (message.attachments_json or {}).get("writing_task") if message.role == "assistant" else None
            if isinstance(task, dict) and task.get("prompt"):
                state = task
    result = await _assist(db, teacher, request=body.request, prompt=str(state.get("prompt") or ""),
                           title=str(state.get("title") or ""), history=history, session_id=body.session_id)
    task = {"title": result["title"] or "Tema", "prompt": result["prompt"], "version": int(state.get("version") or 0) + 1}
    content = result["reply"] or "Ecco la traccia aggiornata."
    payload: dict = {"content": content, "writing_task": task}
    if conversation:
        user = TeacherConversationMessage(tenant_id=teacher.tenant_id, conversation_id=conversation.id, role="user", content=body.request)
        db.add(user)
        await db.flush()
        assistant = TeacherConversationMessage(tenant_id=teacher.tenant_id, conversation_id=conversation.id, role="assistant",
                                               content=content, attachments_json={"writing_task": task})
        db.add(assistant)
        conversation.agent_mode = "tema"
        conversation.updated_at = datetime.now(timezone.utc)
        await db.commit()
        await db.refresh(user)
        await db.refresh(assistant)
        payload["user_message"] = {"id": str(user.id), "content": user.content, "created_at": user.created_at.isoformat()}
        payload["assistant_message"] = {"id": str(assistant.id), "content": content, "created_at": assistant.created_at.isoformat(), "writing_task": task}
    return payload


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
