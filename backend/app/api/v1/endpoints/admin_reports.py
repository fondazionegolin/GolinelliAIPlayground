"""Admin «Report»: aggregated quantitative and qualitative picture of everything happening on the platform.

Built for the research project «Governare l'intelligenza artificiale in classe». Nothing is cached or precomputed: every call
recomputes from the live tables, so the report is refreshed on the admin's request. The qualitative section is *lexical*
(counts, frequent terms, rule-based intent buckets over the messages): it is a descriptive aid for the researchers, not a
semantic coding of the conversations, and the UI says so.

Scope rules
- Only data inside ``[date_from, date_to]`` is counted for "period" figures; ``totals`` are always cumulative.
- Tenants used only by ADMIN users (internal tests, demos) are excluded unless ``include_admin`` is true.
- Load-test transactions (``usage_details.load_test_simulated``) are always excluded.
- ``anonymize`` replaces teacher names/e-mails with stable codes (D-001…) and schools with S-01… so the payload can be
  exported for the research team without personal data.
"""
from __future__ import annotations

import math
import re
import statistics
from collections import Counter, defaultdict
from datetime import date, datetime, time, timedelta, timezone
from typing import Annotated, Any, Iterable

from fastapi import APIRouter, Depends, Query
from sqlalchemy import Float, and_, case, distinct, func, literal, literal_column, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_admin
from app.core.database import get_db
from app.models.agentic import AgenticWorkflow, AgenticWorkflowRun
from app.models.alert import ContentAlert
from app.models.assessment import QuizAttempt
from app.models.board import Board
from app.models.chat import ChatMessage
from app.models.coding import CodingMessage, CodingProject
from app.models.credits import CreditTransaction
from app.models.document_draft import DocumentDraft
from app.models.enums import MessageRole, UserRole
from app.models.feedback import FeedbackReport
from app.models.invitation import ClassTeacher, PlatformInvitation, SessionTeacher
from app.models.live_interaction import LiveInteraction, LiveInteractionResponse, LiveInteractionRun
from app.models.llm import Conversation, ConversationMessage, TeacherConversation, TeacherConversationMessage
from app.models.ml_image_project import MLImageProject
from app.models.notebook import Notebook
from app.models.rag import RAGDocument
from app.models.session import Class as TeacherClass, Session, SessionModule, SessionStudent
from app.models.smart_canvas import SmartCanvas
from app.models.solid_model import SolidModel
from app.models.task import Task, TaskSubmission
from app.models.teacherbot import Teacherbot, TeacherbotConversation, TeacherbotMessage
from app.models.tenant import Tenant
from app.models.turing import TuringExperiment
from app.models.user import TeacherRequest, User
from app.models.video_project import VideoProject
from app.models.voice_call import VoiceCall

router = APIRouter()
Admin = Annotated[User, Depends(get_current_admin)]
Db = Annotated[AsyncSession, Depends(get_db)]

TEXT_SAMPLE_LIMIT = 20000  # most recent messages analysed per audience
PILOT_CUTOFF = datetime(2026, 9, 1, tzinfo=timezone.utc)  # start of AS 2026-27: accounts older than this belong to the 2025-26 pilot


# ── Small helpers ──────────────────────────────────────────────────────────────

def _aware(value: datetime | None) -> datetime | None:
    if value is None:
        return None
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


def _iso(value: datetime | None) -> str | None:
    value = _aware(value)
    return value.isoformat() if value else None


def _pct(part: float, whole: float) -> float | None:
    return round(100.0 * part / whole, 1) if whole else None


def _round(value: float | None, digits: int = 1) -> float | None:
    return None if value is None else round(float(value), digits)


def _quantiles(values: list[float]) -> dict[str, float | None]:
    if not values:
        return {"n": 0, "mean": None, "median": None, "p90": None, "max": None}
    ordered = sorted(values)
    p90 = ordered[min(len(ordered) - 1, int(math.ceil(0.9 * len(ordered))) - 1)]
    return {"n": len(ordered), "mean": _round(statistics.fmean(ordered)), "median": _round(statistics.median(ordered)),
            "p90": _round(p90), "max": _round(ordered[-1])}


def _bucketize(values: Iterable[float], edges: list[tuple[str, float, float]]) -> list[dict[str, Any]]:
    values = list(values)
    return [{"label": label, "count": sum(1 for v in values if lo <= v < hi)} for label, lo, hi in edges]


def _full_name(user: User | None) -> str:
    if not user:
        return "—"
    return (f"{user.first_name or ''} {user.last_name or ''}".strip()) or (user.email or "—")


def _scalar(value: Any) -> int:
    return int(value or 0)


def _tx_filter(since: datetime, until: datetime, excluded_tenants: list) -> list:
    conditions = [
        CreditTransaction.timestamp >= since,
        CreditTransaction.timestamp < until,
        CreditTransaction.transaction_type == "API_CALL",
        CreditTransaction.usage_details["load_test_simulated"].astext.is_(None),
    ]
    if excluded_tenants:
        conditions.append(or_(CreditTransaction.tenant_id.is_(None), CreditTransaction.tenant_id.notin_(excluded_tenants)))
    return conditions


# ── Italian text analytics (lexical, descriptive) ─────────────────────────────

STOPWORDS = set("""
a ad al allo alla alle agli ai all anche ancora altro altri altre che chi ci cio cioe come con col coi contro cosa cui da dal dallo dalla dalle dai dagli dei del dello della delle degli di dove due e ed ecco era erano essere fa fare fai faccio
gli ha hai hanno ho i il in io la le lei lo loro lui ma me mi mia mie miei mio molto ne nei nel nello nella nelle negli nè no noi non nostro nostra nostri nostre o oppure ora per perche perché piu più poi può puoi posso possiamo
qua quale quali quando quanto quanti quella quelle quelli quello questa queste questi questo qui se sei sempre senza si sia siamo sono su sua sue suo suoi sul sullo sulla sulle sui sugli ta tra fra tu tua tue tuo tuoi tutti tutto tutta tutte
un uno una un' unʼ vi voi vorrei voglio vuoi volevo può cosi così già gia solo sta stai sto stanno stato stata essere avere sarebbe sarà sia siano deve devo devi dobbiamo vedi vedo dai dimmi dammi fammi puoi
ok grazie ciao salve buongiorno prego poi quindi allora dunque magari invece però pero mentre quasi circa ogni altro altra altre proprio ad essa esso loro nostro vostro quel quest l' d' c' dell' nell' all' sull' un' po'
the and for with this that you are from what how can please
""".split())
TOKEN_RE = re.compile(r"[a-zàèéìíòóùú][a-zàèéìíòóùú']{2,}", re.IGNORECASE)

INTENT_RULES: list[tuple[str, str, re.Pattern]] = [
    ("richiesta_di_produzione", "Chiede di produrre / svolgere il compito", re.compile(
        r"\b(scrivi|scrivimi|fammi|dammi|risolvi|svolgi|completa|genera|crea|traduci|riassumi|riassumimi|fai|rispondi|elenca|prepara|compila)\b", re.I)),
    ("richiesta_di_comprensione", "Chiede di capire / spiegare", re.compile(
        r"\b(spiega|spiegami|perch[eé]|come funziona|cosa significa|che cosa|cos'?è|che differenza|aiutami a capire|non capisco|non ho capito|cosa vuol dire|in che modo|a cosa serve)\b", re.I)),
    ("verifica_e_feedback", "Chiede verifica / correzione", re.compile(
        r"\b(corretto|giusto|sbagliato|controlla|controllami|verifica|correggi|correggimi|va bene|è giusto|ho sbagliato|errore|errori)\b", re.I)),
    ("esplorazione", "Esplora / ipotizza / chiede esempi", re.compile(
        r"\b(e se|cosa succede|cosa succederebbe|secondo te|esempio|esempi|ipotizza|immagina|alternativ[ae]|confronta|differenza tra)\b", re.I)),
]
ARGUMENT_MARKERS = re.compile(r"\b(quindi|poich[eé]|dato che|ma|tuttavia|secondo me|penso che|credo che|ho provato|ho pensato|il mio|la mia|ho fatto)\b", re.I)


def _tokens(text: str) -> list[str]:
    return [t.lower() for t in TOKEN_RE.findall(text or "") if t.lower() not in STOPWORDS and len(t) > 2]


def _analyze_texts(texts: list[str], top_terms: int = 40, top_bigrams: int = 20) -> dict[str, Any]:
    texts = [t for t in texts if t and t.strip()]
    if not texts:
        return {"n": 0}
    lengths = [len(t) for t in texts]
    words = [len(t.split()) for t in texts]
    terms: Counter[str] = Counter()
    bigrams: Counter[str] = Counter()
    intents: Counter[str] = Counter()
    questions = argued = 0
    for text in texts:
        toks = _tokens(text)
        terms.update(toks)
        bigrams.update(f"{a} {b}" for a, b in zip(toks, toks[1:]))
        if "?" in text:
            questions += 1
        if ARGUMENT_MARKERS.search(text) and len(text.split()) >= 12:
            argued += 1
        matched = False
        for key, _label, pattern in INTENT_RULES:
            if pattern.search(text):
                intents[key] += 1
                matched = True
        if not matched:
            intents["altro"] += 1
    n = len(texts)
    return {
        "n": n,
        "chars": _quantiles([float(v) for v in lengths]),
        "words": _quantiles([float(v) for v in words]),
        "length_buckets": _bucketize(words, [("1-3 parole", 0, 4), ("4-10", 4, 11), ("11-25", 11, 26), ("26-60", 26, 61), ("oltre 60", 61, 1e9)]),
        "share_questions_pct": _pct(questions, n),
        "share_elaborated_pct": _pct(argued, n),
        "intents": [
            {"key": key, "label": label, "count": intents.get(key, 0), "pct": _pct(intents.get(key, 0), n)}
            for key, label, _ in INTENT_RULES
        ] + [{"key": "altro", "label": "Altro / non classificato", "count": intents.get("altro", 0), "pct": _pct(intents.get("altro", 0), n)}],
        "top_terms": [{"term": term, "count": count} for term, count in terms.most_common(top_terms)],
        "top_bigrams": [{"term": term, "count": count} for term, count in bigrams.most_common(top_bigrams) if count > 1],
    }


# ── Sections ──────────────────────────────────────────────────────────────────

async def _excluded_tenants(db: AsyncSession, include_admin: bool) -> list:
    """Tenants used only by ADMIN accounts (demos, internal tests). Admins living in a shared organisation with real teachers
    (e.g. «Default Organization») must not hide that organisation, so only tenants with no teacher at all are excluded."""
    if include_admin:
        return []
    teacher_tenants = select(User.tenant_id).where(User.role == UserRole.TEACHER, User.tenant_id.is_not(None))
    rows = (await db.execute(select(distinct(User.tenant_id)).where(User.role == UserRole.ADMIN, User.tenant_id.is_not(None), User.tenant_id.notin_(teacher_tenants)))).scalars().all()
    return list(rows)


def _tenant_clause(column, excluded: list):
    return column.notin_(excluded) if excluded else literal(True)


def _model_tenant_ok(model, excluded: list):
    """Tenant exclusion for any model: direct tenant_id, else through its session, else no filter."""
    if not excluded:
        return literal(True)
    if hasattr(model, "tenant_id"):
        return model.tenant_id.notin_(excluded)
    if hasattr(model, "session_id"):
        return or_(model.session_id.is_(None), model.session_id.in_(select(Session.id).where(Session.tenant_id.notin_(excluded))))
    return literal(True)


async def _adoption(db: AsyncSession, since: datetime, until: datetime, excluded: list) -> dict[str, Any]:
    tenant_ok_user = _tenant_clause(User.tenant_id, excluded)
    teachers_total = _scalar(await db.scalar(select(func.count(User.id)).where(User.role == UserRole.TEACHER, tenant_ok_user)))
    teachers_new = _scalar(await db.scalar(select(func.count(User.id)).where(User.role == UserRole.TEACHER, tenant_ok_user, User.created_at >= since, User.created_at < until)))
    teachers_logged = _scalar(await db.scalar(select(func.count(User.id)).where(User.role == UserRole.TEACHER, tenant_ok_user, User.last_login_at.is_not(None))))
    teachers_login_period = _scalar(await db.scalar(select(func.count(User.id)).where(User.role == UserRole.TEACHER, tenant_ok_user, User.last_login_at >= since, User.last_login_at < until)))
    verified = _scalar(await db.scalar(select(func.count(User.id)).where(User.role == UserRole.TEACHER, tenant_ok_user, User.is_verified.is_(True))))
    requests = {row[0]: row[1] for row in (await db.execute(select(TeacherRequest.status, func.count()).group_by(TeacherRequest.status))).all()}
    invitations = {row[0]: row[1] for row in (await db.execute(select(PlatformInvitation.status, func.count()).group_by(PlatformInvitation.status))).all()}
    schools = {str(row[0].value if hasattr(row[0], "value") else row[0]): row[1] for row in (await db.execute(
        select(Tenant.tenant_type, func.count()).where(_tenant_clause(Tenant.id, excluded)).group_by(Tenant.tenant_type))).all()}
    classes_total = _scalar(await db.scalar(select(func.count(TeacherClass.id)).where(TeacherClass.is_system.is_(False), TeacherClass.archived_at.is_(None), _tenant_clause(TeacherClass.tenant_id, excluded))))
    classes_new = _scalar(await db.scalar(select(func.count(TeacherClass.id)).where(TeacherClass.is_system.is_(False), TeacherClass.created_at >= since, TeacherClass.created_at < until, _tenant_clause(TeacherClass.tenant_id, excluded))))
    session_status = {str(row[0].value if hasattr(row[0], "value") else row[0]): row[1] for row in (await db.execute(
        select(Session.status, func.count()).where(Session.deleted_at.is_(None), _tenant_clause(Session.tenant_id, excluded)).group_by(Session.status))).all()}
    sessions_new = _scalar(await db.scalar(select(func.count(Session.id)).where(Session.created_at >= since, Session.created_at < until, _tenant_clause(Session.tenant_id, excluded))))
    students_total = _scalar(await db.scalar(select(func.count(SessionStudent.id)).where(_tenant_clause(SessionStudent.tenant_id, excluded))))
    students_new = _scalar(await db.scalar(select(func.count(SessionStudent.id)).where(SessionStudent.created_at >= since, SessionStudent.created_at < until, _tenant_clause(SessionStudent.tenant_id, excluded))))
    students_seen = _scalar(await db.scalar(select(func.count(SessionStudent.id)).where(SessionStudent.last_seen_at >= since, SessionStudent.last_seen_at < until, _tenant_clause(SessionStudent.tenant_id, excluded))))
    students_with_pw = _scalar(await db.scalar(select(func.count(SessionStudent.id)).where(SessionStudent.password_hash.is_not(None), _tenant_clause(SessionStudent.tenant_id, excluded))))
    return {
        "teachers": {"total": teachers_total, "new_in_period": teachers_new, "ever_logged_in": teachers_logged, "logged_in_period": teachers_login_period, "verified": verified,
                     "teacher_requests": requests, "invitations": invitations},
        "schools": schools,
        "classes": {"total_active": classes_total, "new_in_period": classes_new},
        "sessions": {"by_status": session_status, "new_in_period": sessions_new, "total": sum(session_status.values())},
        "students": {"registered_total": students_total, "new_in_period": students_new, "seen_in_period": students_seen, "with_personal_password": students_with_pw},
    }


async def _active_students_and_teachers(db: AsyncSession, since: datetime, until: datetime, excluded: list) -> dict[str, Any]:
    """Who actually *did something* with AI in the period, per source, then the union."""
    student_ids: dict[str, set] = {}
    teacher_ids: dict[str, set] = {}

    q = select(distinct(Conversation.student_id)).join(ConversationMessage, ConversationMessage.conversation_id == Conversation.id).where(
        ConversationMessage.role == MessageRole.USER, ConversationMessage.created_at >= since, ConversationMessage.created_at < until, _tenant_clause(Conversation.tenant_id, excluded))
    student_ids["chat_tutor"] = set((await db.execute(q)).scalars().all())
    q = select(distinct(TeacherbotConversation.student_id)).join(TeacherbotMessage, TeacherbotMessage.conversation_id == TeacherbotConversation.id).where(
        TeacherbotMessage.role == "user", TeacherbotMessage.created_at >= since, TeacherbotMessage.created_at < until, TeacherbotConversation.student_id.is_not(None), _tenant_clause(TeacherbotConversation.tenant_id, excluded))
    student_ids["teacherbot"] = set((await db.execute(q)).scalars().all())
    q = select(distinct(CreditTransaction.student_id)).where(*_tx_filter(since, until, excluded), CreditTransaction.student_id.is_not(None))
    student_ids["altri_strumenti_ia"] = set((await db.execute(q)).scalars().all())
    q = select(distinct(ChatMessage.sender_student_id)).where(ChatMessage.created_at >= since, ChatMessage.created_at < until, ChatMessage.sender_student_id.is_not(None), _tenant_clause(ChatMessage.tenant_id, excluded))
    student_ids["chat_di_classe"] = set((await db.execute(q)).scalars().all())

    q = select(distinct(TeacherConversation.teacher_id)).join(TeacherConversationMessage, TeacherConversationMessage.conversation_id == TeacherConversation.id).where(
        TeacherConversationMessage.role == "user", TeacherConversationMessage.created_at >= since, TeacherConversationMessage.created_at < until, _tenant_clause(TeacherConversation.tenant_id, excluded))
    teacher_ids["chat_docente"] = set((await db.execute(q)).scalars().all())
    q = select(distinct(CreditTransaction.teacher_id)).where(*_tx_filter(since, until, excluded), CreditTransaction.teacher_id.is_not(None))
    teacher_ids["strumenti_ia"] = set((await db.execute(q)).scalars().all())
    q = select(distinct(Session.created_by_teacher_id)).where(Session.created_at >= since, Session.created_at < until, Session.created_by_teacher_id.is_not(None), _tenant_clause(Session.tenant_id, excluded))
    teacher_ids["crea_sessioni"] = set((await db.execute(q)).scalars().all())
    q = select(distinct(LiveInteraction.created_by)).where(LiveInteraction.created_at >= since, LiveInteraction.created_at < until, _model_tenant_ok(LiveInteraction, excluded))
    teacher_ids["live"] = set((await db.execute(q)).scalars().all())

    students_union = set().union(*student_ids.values())
    teachers_union = set().union(*teacher_ids.values())
    return {
        "students_by_source": {k: len(v) for k, v in student_ids.items()}, "students_active": len(students_union), "student_ids": students_union,
        "teachers_by_source": {k: len(v) for k, v in teacher_ids.items()}, "teachers_active": len(teachers_union), "teacher_ids": teachers_union,
    }


async def _timeseries(db: AsyncSession, since: datetime, until: datetime, excluded: list) -> list[dict[str, Any]]:
    """Weekly series: AI interactions, active teachers/students, credits, new sessions. Weeks start on Monday (UTC)."""
    def week(col):
        return func.date_trunc("week", col)

    series: dict[date, dict[str, Any]] = defaultdict(lambda: {"student_messages": 0, "teacher_messages": 0, "teacherbot_messages": 0, "credits": 0.0, "ai_calls": 0,
                                                              "sessions_created": 0, "active_students": 0, "active_teachers": 0, "peer_chat_messages": 0})

    async def fill(key: str, stmt):
        for wk, value in (await db.execute(stmt)).all():
            if wk is not None:
                series[wk.date()][key] = _round(value, 2) if isinstance(value, float) else _scalar(value)

    await fill("student_messages", select(week(ConversationMessage.created_at), func.count()).where(
        ConversationMessage.role == MessageRole.USER, ConversationMessage.created_at >= since, ConversationMessage.created_at < until, _tenant_clause(ConversationMessage.tenant_id, excluded)).group_by(literal_column("1")))
    await fill("teacher_messages", select(week(TeacherConversationMessage.created_at), func.count()).where(
        TeacherConversationMessage.role == "user", TeacherConversationMessage.created_at >= since, TeacherConversationMessage.created_at < until, _tenant_clause(TeacherConversationMessage.tenant_id, excluded)).group_by(literal_column("1")))
    await fill("teacherbot_messages", select(week(TeacherbotMessage.created_at), func.count()).where(
        TeacherbotMessage.role == "user", TeacherbotMessage.created_at >= since, TeacherbotMessage.created_at < until, _tenant_clause(TeacherbotMessage.tenant_id, excluded)).group_by(literal_column("1")))
    await fill("peer_chat_messages", select(week(ChatMessage.created_at), func.count()).where(
        ChatMessage.created_at >= since, ChatMessage.created_at < until, _tenant_clause(ChatMessage.tenant_id, excluded)).group_by(literal_column("1")))
    await fill("credits", select(week(CreditTransaction.timestamp), func.coalesce(func.sum(CreditTransaction.cost), 0.0) * 100).where(*_tx_filter(since, until, excluded)).group_by(literal_column("1")))
    await fill("ai_calls", select(week(CreditTransaction.timestamp), func.count()).where(*_tx_filter(since, until, excluded)).group_by(literal_column("1")))
    await fill("sessions_created", select(week(Session.created_at), func.count()).where(Session.created_at >= since, Session.created_at < until, _tenant_clause(Session.tenant_id, excluded)).group_by(literal_column("1")))
    await fill("active_students", select(week(CreditTransaction.timestamp), func.count(distinct(CreditTransaction.student_id))).where(
        *_tx_filter(since, until, excluded), CreditTransaction.student_id.is_not(None)).group_by(literal_column("1")))
    await fill("active_teachers", select(week(CreditTransaction.timestamp), func.count(distinct(CreditTransaction.teacher_id))).where(
        *_tx_filter(since, until, excluded), CreditTransaction.teacher_id.is_not(None)).group_by(literal_column("1")))
    return [{"week": wk.isoformat(), **values} for wk, values in sorted(series.items())]


async def _ai_usage(db: AsyncSession, since: datetime, until: datetime, excluded: list) -> dict[str, Any]:
    flt = _tx_filter(since, until, excluded)
    service = func.coalesce(CreditTransaction.usage_details["service"].astext, "Servizi AI")
    by_area = (await db.execute(select(
        service, func.count(), func.coalesce(func.sum(CreditTransaction.cost), 0.0), func.count(distinct(CreditTransaction.teacher_id)),
        func.count(distinct(CreditTransaction.student_id)),
        func.coalesce(func.sum(case((CreditTransaction.student_id.is_not(None), CreditTransaction.cost), else_=0.0)), 0.0),
    ).where(*flt).group_by(service).order_by(func.sum(CreditTransaction.cost).desc()))).all()
    by_model = (await db.execute(select(
        CreditTransaction.provider, CreditTransaction.model, func.count(), func.coalesce(func.sum(CreditTransaction.cost), 0.0),
        func.coalesce(func.sum(CreditTransaction.usage_details["prompt_tokens"].astext.cast(Float)), 0.0),
        func.coalesce(func.sum(CreditTransaction.usage_details["completion_tokens"].astext.cast(Float)), 0.0),
    ).where(*flt).group_by(CreditTransaction.provider, CreditTransaction.model).order_by(func.sum(CreditTransaction.cost).desc()).limit(25))).all()
    totals = (await db.execute(select(
        func.count(), func.coalesce(func.sum(CreditTransaction.cost), 0.0),
        func.coalesce(func.sum(case((CreditTransaction.student_id.is_not(None), CreditTransaction.cost), else_=0.0)), 0.0),
        func.coalesce(func.sum(case((and_(CreditTransaction.student_id.is_(None), CreditTransaction.teacher_id.is_not(None)), CreditTransaction.cost), else_=0.0)), 0.0),
    ).where(*flt))).one()
    return {
        "calls": totals[0], "credits": _round(float(totals[1]) * 100, 1), "credits_students": _round(float(totals[2]) * 100, 1), "credits_teachers": _round(float(totals[3]) * 100, 1),
        "by_area": [{"area": r[0], "calls": r[1], "credits": _round(float(r[2]) * 100, 1), "teachers": r[3], "students": r[4], "credits_students": _round(float(r[5]) * 100, 1)} for r in by_area],
        "by_model": [{"provider": r[0] or "—", "model": r[1] or "—", "calls": r[2], "credits": _round(float(r[3]) * 100, 1), "prompt_tokens": int(r[4]), "completion_tokens": int(r[5])} for r in by_model],
    }


ARTIFACT_SPECS: list[tuple[str, str, Any, str, str | None, str | None]] = [
    # (key, label, model, timestamp attr, teacher attr, student attr)
    ("notebooks", "Notebook", Notebook, "created_at", "owner_id", None),
    ("vibe_projects", "Progetti Vibe Lab", CodingProject, "created_at", "owner_user_id", "owner_student_id"),
    ("boards", "Board", Board, "created_at", "owner_user_id", "owner_student_id"),
    ("live_interactions", "Live interaction (moduli)", LiveInteraction, "created_at", "created_by", None),
    ("live_runs", "Live interaction (sessioni avviate)", LiveInteractionRun, "started_at", "started_by", None),
    ("tasks", "Compiti / UDA assegnati", Task, "created_at", None, None),
    ("task_submissions", "Consegne degli studenti", TaskSubmission, "submitted_at", None, "student_id"),
    ("quiz_attempts", "Tentativi di quiz", QuizAttempt, "created_at", None, "student_id"),
    ("documents", "Documenti", DocumentDraft, "created_at", "owner_teacher_id", "owner_student_id"),
    ("rag_documents", "Documenti nella knowledge base", RAGDocument, "created_at", "owner_teacher_id", "owner_student_id"),
    ("smart_canvases", "Smart canvas", SmartCanvas, "created_at", "owner_id", "owner_student_id"),
    ("solid_models", "Modelli 3D", SolidModel, "created_at", "owner_id", "owner_student_id"),
    ("ml_projects", "Progetti ML Lab", MLImageProject, "created_at", "owner_teacher_id", "owner_student_id"),
    ("dataflows", "Workflow Dataflow", AgenticWorkflow, "created_at", "created_by_user_id", "owner_student_id"),
    ("dataflow_runs", "Esecuzioni Dataflow", AgenticWorkflowRun, "created_at", "created_by_user_id", None),
    ("teacherbots", "Teacherbot creati", Teacherbot, "created_at", "teacher_id", "creator_student_id"),
    ("turing", "Esperimenti Turing", TuringExperiment, "created_at", "teacher_id", None),
    ("voice_calls", "Chiamate / stanze voce", VoiceCall, "created_at", "owner_teacher_id", None),
    ("video", "Video Studio", VideoProject, "created_at", "owner_id", None),
]


async def _artifacts(db: AsyncSession, since: datetime, until: datetime, excluded: list) -> tuple[list[dict[str, Any]], dict[str, Counter]]:
    """Per-area totals plus a per-teacher counter used by the teacher table."""
    rows: list[dict[str, Any]] = []
    per_teacher: dict[str, Counter] = defaultdict(Counter)
    for key, label, model, ts_name, teacher_attr, student_attr in ARTIFACT_SPECS:
        ts = getattr(model, ts_name)
        lo, hi = (since, until) if getattr(ts.type, "timezone", True) else (since.replace(tzinfo=None), until.replace(tzinfo=None))
        tenant_ok = _model_tenant_ok(model, excluded)
        total = _scalar(await db.scalar(select(func.count()).select_from(model).where(tenant_ok)))
        in_period = _scalar(await db.scalar(select(func.count()).select_from(model).where(ts >= lo, ts < hi, tenant_ok)))
        teacher_col = getattr(model, teacher_attr) if teacher_attr else None
        student_col = getattr(model, student_attr) if student_attr else None
        creators_t = _scalar(await db.scalar(select(func.count(distinct(teacher_col))).where(ts >= lo, ts < hi, tenant_ok))) if teacher_col is not None else None
        creators_s = _scalar(await db.scalar(select(func.count(distinct(student_col))).where(ts >= lo, ts < hi, tenant_ok))) if student_col is not None else None
        by_students = _scalar(await db.scalar(select(func.count()).select_from(model).where(ts >= lo, ts < hi, tenant_ok, student_col.is_not(None)))) if student_col is not None else None
        rows.append({"key": key, "label": label, "total": total, "in_period": in_period, "by_teachers_distinct": creators_t, "by_students_distinct": creators_s,
                     "by_students_items": by_students})
        if teacher_col is not None:
            for tid, count in (await db.execute(select(teacher_col, func.count()).where(ts >= lo, ts < hi, tenant_ok, teacher_col.is_not(None)).group_by(teacher_col))).all():
                per_teacher[str(tid)][key] += count
    return rows, per_teacher


async def _distributions(db: AsyncSession, since: datetime, until: datetime, excluded: list) -> dict[str, Any]:
    per_student = (await db.execute(select(Conversation.student_id, func.count()).join(ConversationMessage, ConversationMessage.conversation_id == Conversation.id).where(
        ConversationMessage.role == MessageRole.USER, ConversationMessage.created_at >= since, ConversationMessage.created_at < until, _tenant_clause(Conversation.tenant_id, excluded)).group_by(Conversation.student_id))).all()
    counts = [float(c) for _, c in per_student]
    convo_lengths = [float(c) for (c,) in (await db.execute(select(func.count()).select_from(ConversationMessage).join(Conversation, Conversation.id == ConversationMessage.conversation_id).where(
        ConversationMessage.role == MessageRole.USER, ConversationMessage.created_at >= since, ConversationMessage.created_at < until, _tenant_clause(Conversation.tenant_id, excluded)).group_by(ConversationMessage.conversation_id))).all()]
    profiles = (await db.execute(select(Conversation.profile_key, func.count(distinct(Conversation.id)), func.count(ConversationMessage.id)).join(
        ConversationMessage, ConversationMessage.conversation_id == Conversation.id).where(
        ConversationMessage.role == MessageRole.USER, ConversationMessage.created_at >= since, ConversationMessage.created_at < until, _tenant_clause(Conversation.tenant_id, excluded)).group_by(Conversation.profile_key).order_by(func.count(ConversationMessage.id).desc()))).all()
    agent_modes = (await db.execute(select(func.coalesce(TeacherConversation.agent_mode, "default"), func.count(distinct(TeacherConversation.id)), func.count(TeacherConversationMessage.id)).join(
        TeacherConversationMessage, TeacherConversationMessage.conversation_id == TeacherConversation.id).where(
        TeacherConversationMessage.role == "user", TeacherConversationMessage.created_at >= since, TeacherConversationMessage.created_at < until, _tenant_clause(TeacherConversation.tenant_id, excluded)).group_by(literal_column("1")).order_by(func.count(TeacherConversationMessage.id).desc()))).all()
    teacherbot_chats = _scalar(await db.scalar(select(func.count(TeacherbotMessage.id)).where(TeacherbotMessage.role == "user", TeacherbotMessage.created_at >= since, TeacherbotMessage.created_at < until, _tenant_clause(TeacherbotMessage.tenant_id, excluded))))
    modules = (await db.execute(select(SessionModule.module_key, func.count(distinct(SessionModule.session_id))).where(SessionModule.is_enabled.is_(True), _tenant_clause(SessionModule.tenant_id, excluded)).group_by(SessionModule.module_key).order_by(func.count(distinct(SessionModule.session_id)).desc()))).all()
    total_sessions = _scalar(await db.scalar(select(func.count(Session.id)).where(Session.deleted_at.is_(None), _tenant_clause(Session.tenant_id, excluded))))
    top_decile_share = None
    if counts:
        ordered = sorted(counts, reverse=True)
        top = max(1, math.ceil(len(ordered) * 0.1))
        top_decile_share = _pct(sum(ordered[:top]), sum(ordered))
    return {
        "student_messages_per_student": {**_quantiles(counts), "buckets": _bucketize(counts, [("1-2", 1, 3), ("3-5", 3, 6), ("6-10", 6, 11), ("11-25", 11, 26), ("26-50", 26, 51), ("oltre 50", 51, 1e9)]),
                                         "top_decile_share_pct": top_decile_share},
        "messages_per_conversation": {**_quantiles(convo_lengths), "buckets": _bucketize(convo_lengths, [("1", 1, 2), ("2-3", 2, 4), ("4-6", 4, 7), ("7-12", 7, 13), ("oltre 12", 13, 1e9)])},
        "student_chat_profiles": [{"profile": r[0], "conversations": r[1], "messages": r[2]} for r in profiles],
        "teacher_agent_modes": [{"mode": r[0], "conversations": r[1], "messages": r[2]} for r in agent_modes],
        "teacherbot_student_messages": teacherbot_chats,
        "session_modules": [{"module": r[0], "sessions": r[1], "pct_of_sessions": _pct(r[1], total_sessions)} for r in modules],
    }


async def _qualitative(db: AsyncSession, since: datetime, until: datetime, excluded: list) -> dict[str, Any]:
    student_texts = [t for (t,) in (await db.execute(select(ConversationMessage.content).where(
        ConversationMessage.role == MessageRole.USER, ConversationMessage.created_at >= since, ConversationMessage.created_at < until, _tenant_clause(ConversationMessage.tenant_id, excluded)
    ).order_by(ConversationMessage.created_at.desc()).limit(TEXT_SAMPLE_LIMIT))).all()]
    student_texts += [t for (t,) in (await db.execute(select(TeacherbotMessage.content).where(
        TeacherbotMessage.role == "user", TeacherbotMessage.created_at >= since, TeacherbotMessage.created_at < until, _tenant_clause(TeacherbotMessage.tenant_id, excluded)
    ).order_by(TeacherbotMessage.created_at.desc()).limit(TEXT_SAMPLE_LIMIT))).all()]
    teacher_texts = [t for (t,) in (await db.execute(select(TeacherConversationMessage.content).where(
        TeacherConversationMessage.role == "user", TeacherConversationMessage.created_at >= since, TeacherConversationMessage.created_at < until, _tenant_clause(TeacherConversationMessage.tenant_id, excluded)
    ).order_by(TeacherConversationMessage.created_at.desc()).limit(TEXT_SAMPLE_LIMIT))).all()]
    peer_texts = [t for (t,) in (await db.execute(select(ChatMessage.message_text).where(
        ChatMessage.created_at >= since, ChatMessage.created_at < until, ChatMessage.sender_type == "STUDENT", _tenant_clause(ChatMessage.tenant_id, excluded)
    ).order_by(ChatMessage.created_at.desc()).limit(TEXT_SAMPLE_LIMIT))).all()]

    # How teachers design the perimeter of the student↔AI interaction: the system prompts of their teacherbots.
    bot_rows = (await db.execute(select(Teacherbot.system_prompt, Teacherbot.is_proactive, Teacherbot.enable_inquiry, Teacherbot.enable_escape_room, Teacherbot.enable_reporting,
                                        Teacherbot.enable_live_voice, Teacherbot.creator_student_id, Teacherbot.status).where(
        Teacherbot.created_at < until, _tenant_clause(Teacherbot.tenant_id, excluded)))).all()
    teacher_bots = [r for r in bot_rows if r[6] is None]
    socratic = re.compile(r"\b(socrati\w*|non dare (la )?soluzion\w*|non (dare|fornire) (direttamente )?(la )?(risposta|soluzione)|guida (lo studente|l'alunno)|fai domande|domande guida|un passo alla volta|stimola)\b", re.I)
    limits = re.compile(r"\b(solo (di|su|in)|non rispondere|rifiuta|limita|evita|soltanto|esclusivamente|fuori argomento)\b", re.I)
    prompt_texts = [r[0] or "" for r in teacher_bots]
    bots = {
        "teacher_designed": len(teacher_bots), "student_created": len(bot_rows) - len(teacher_bots),
        "prompt_length_words": _quantiles([float(len(p.split())) for p in prompt_texts]),
        "pct_socratic_guidance": _pct(sum(1 for p in prompt_texts if socratic.search(p)), len(prompt_texts)),
        "pct_with_explicit_limits": _pct(sum(1 for p in prompt_texts if limits.search(p)), len(prompt_texts)),
        "pct_proactive": _pct(sum(1 for r in teacher_bots if r[1]), len(teacher_bots)),
        "pct_inquiry": _pct(sum(1 for r in teacher_bots if r[2]), len(teacher_bots)),
        "pct_escape_room": _pct(sum(1 for r in teacher_bots if r[3]), len(teacher_bots)),
        "pct_reporting": _pct(sum(1 for r in teacher_bots if r[4]), len(teacher_bots)),
        "pct_live_voice": _pct(sum(1 for r in teacher_bots if r[5]), len(teacher_bots)),
        "top_terms": _analyze_texts(prompt_texts, 30, 0).get("top_terms", []) if prompt_texts else [],
    }

    alerts_type = (await db.execute(select(ContentAlert.alert_type, func.count()).where(ContentAlert.created_at >= since, ContentAlert.created_at < until, _tenant_clause(ContentAlert.tenant_id, excluded)).group_by(ContentAlert.alert_type))).all()
    alerts_status = (await db.execute(select(ContentAlert.status, func.count()).where(ContentAlert.created_at >= since, ContentAlert.created_at < until, _tenant_clause(ContentAlert.tenant_id, excluded)).group_by(ContentAlert.status))).all()

    fb_filter = [FeedbackReport.created_at >= since, FeedbackReport.created_at < until]
    fb_total = _scalar(await db.scalar(select(func.count()).select_from(FeedbackReport).where(*fb_filter)))
    fb_by_user = (await db.execute(select(FeedbackReport.user_type, func.count()).where(*fb_filter).group_by(FeedbackReport.user_type))).all()
    fb_by_cat = (await db.execute(select(func.coalesce(FeedbackReport.category, "non classificato"), func.count()).where(*fb_filter).group_by(literal_column("1")))).all()
    fb_by_urg = (await db.execute(select(func.coalesce(FeedbackReport.urgency, "n.d."), func.count()).where(*fb_filter).group_by(literal_column("1")))).all()
    fb_by_board = (await db.execute(select(FeedbackReport.board_status, func.count()).where(*fb_filter).group_by(FeedbackReport.board_status))).all()
    fb_recent = (await db.execute(select(FeedbackReport.created_at, FeedbackReport.user_type, FeedbackReport.category, FeedbackReport.urgency, FeedbackReport.message).where(*fb_filter).order_by(FeedbackReport.created_at.desc()).limit(40))).all()

    return {
        "student_prompts": _analyze_texts(student_texts),
        "teacher_prompts": _analyze_texts(teacher_texts),
        "peer_chat": _analyze_texts(peer_texts, 25, 10),
        "sample_note": f"Analisi sui messaggi più recenti del periodo, fino a {TEXT_SAMPLE_LIMIT} per fonte. Conteggi lessicali e regole su parole chiave: descrittivi, non una codifica semantica.",
        "teacherbot_design": bots,
        "content_alerts": {"by_type": [{"type": r[0], "count": r[1]} for r in alerts_type], "by_status": [{"status": r[0], "count": r[1]} for r in alerts_status]},
        "feedback": {
            "total": fb_total, "by_user_type": [{"key": r[0], "count": r[1]} for r in fb_by_user], "by_category": [{"key": r[0], "count": r[1]} for r in fb_by_cat],
            "by_urgency": [{"key": r[0], "count": r[1]} for r in fb_by_urg], "by_board_status": [{"key": r[0], "count": r[1]} for r in fb_by_board],
            "recent": [{"at": _iso(r[0]), "user_type": r[1], "category": r[2], "urgency": r[3], "message": (r[4] or "")[:600]} for r in fb_recent],
        },
    }


async def _teacher_rows(db: AsyncSession, since: datetime, until: datetime, excluded: list, active: dict[str, Any], artifacts_per_teacher: dict[str, Counter], anonymize: bool, school_codes: dict[str, str]) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    teachers = (await db.execute(select(User, Tenant).outerjoin(Tenant, Tenant.id == User.tenant_id).where(User.role == UserRole.TEACHER, _tenant_clause(User.tenant_id, excluded)))).all()
    tags = {}
    for email, tag, created in (await db.execute(select(PlatformInvitation.email, PlatformInvitation.group_tag, PlatformInvitation.created_at).order_by(PlatformInvitation.created_at))).all():
        if email:
            tags[email.lower()] = tag or tags.get(email.lower())

    classes = defaultdict(int)
    for tid, n in (await db.execute(select(TeacherClass.teacher_id, func.count()).where(TeacherClass.is_system.is_(False), TeacherClass.archived_at.is_(None)).group_by(TeacherClass.teacher_id))).all():
        classes[str(tid)] = n
    # sessions: owned (class owner) + created_by + co-teacher
    sessions_by_teacher: dict[str, set] = defaultdict(set)
    for sid, tid, creator in (await db.execute(select(Session.id, TeacherClass.teacher_id, Session.created_by_teacher_id).join(TeacherClass, TeacherClass.id == Session.class_id).where(Session.deleted_at.is_(None)))).all():
        sessions_by_teacher[str(tid)].add(sid)
        if creator:
            sessions_by_teacher[str(creator)].add(sid)
    for sid, tid in (await db.execute(select(SessionTeacher.session_id, SessionTeacher.teacher_id))).all():
        sessions_by_teacher[str(tid)].add(sid)
    for cid, tid in (await db.execute(select(ClassTeacher.class_id, ClassTeacher.teacher_id))).all():
        classes[str(tid)] += 0  # co-teaching tracked through sessions
    session_students = {str(sid): n for sid, n in (await db.execute(select(SessionStudent.session_id, func.count()).group_by(SessionStudent.session_id))).all()}

    # Student AI messages and active students attributed to each session owner (class teacher) plus co-teachers.
    msgs_by_session = {str(sid): n for sid, n in (await db.execute(select(Conversation.session_id, func.count(ConversationMessage.id)).join(
        ConversationMessage, ConversationMessage.conversation_id == Conversation.id).where(ConversationMessage.role == MessageRole.USER, ConversationMessage.created_at >= since, ConversationMessage.created_at < until).group_by(Conversation.session_id))).all()}
    active_students_by_session = {str(sid): n for sid, n in (await db.execute(select(Conversation.session_id, func.count(distinct(Conversation.student_id))).join(
        ConversationMessage, ConversationMessage.conversation_id == Conversation.id).where(ConversationMessage.role == MessageRole.USER, ConversationMessage.created_at >= since, ConversationMessage.created_at < until).group_by(Conversation.session_id))).all()}
    tx_flt = _tx_filter(since, until, excluded)
    credits_teacher = {str(tid): float(c) * 100 for tid, c in (await db.execute(select(CreditTransaction.teacher_id, func.sum(CreditTransaction.cost)).where(*tx_flt, CreditTransaction.student_id.is_(None), CreditTransaction.teacher_id.is_not(None)).group_by(CreditTransaction.teacher_id))).all()}
    credits_students = {str(tid): float(c) * 100 for tid, c in (await db.execute(select(CreditTransaction.teacher_id, func.sum(CreditTransaction.cost)).where(*tx_flt, CreditTransaction.student_id.is_not(None), CreditTransaction.teacher_id.is_not(None)).group_by(CreditTransaction.teacher_id))).all()}
    teacher_msgs = {str(tid): n for tid, n in (await db.execute(select(TeacherConversation.teacher_id, func.count(TeacherConversationMessage.id)).join(
        TeacherConversationMessage, TeacherConversationMessage.conversation_id == TeacherConversation.id).where(TeacherConversationMessage.role == "user", TeacherConversationMessage.created_at >= since, TeacherConversationMessage.created_at < until).group_by(TeacherConversation.teacher_id))).all()}
    tx_weeks: dict[str, set] = defaultdict(set)
    for tid, wk in (await db.execute(select(TeacherConversation.teacher_id, func.date_trunc("week", TeacherConversationMessage.created_at)).join(
            TeacherConversationMessage, TeacherConversationMessage.conversation_id == TeacherConversation.id).where(
            TeacherConversationMessage.role == "user", TeacherConversationMessage.created_at >= since, TeacherConversationMessage.created_at < until).distinct())).all():
        tx_weeks[str(tid)].add(wk)
    for tid, wk in (await db.execute(select(CreditTransaction.teacher_id, func.date_trunc("week", CreditTransaction.timestamp)).where(*tx_flt, CreditTransaction.teacher_id.is_not(None)).distinct())).all():
        tx_weeks[str(tid)].add(wk)
    areas_by_teacher: dict[str, set] = defaultdict(set)
    for tid, area in (await db.execute(select(CreditTransaction.teacher_id, func.coalesce(CreditTransaction.usage_details["service"].astext, "Servizi AI")).where(*tx_flt, CreditTransaction.teacher_id.is_not(None)).distinct())).all():
        areas_by_teacher[str(tid)].add(area)
    tasks_by_teacher: Counter = Counter()
    for tid, n in (await db.execute(select(TeacherClass.teacher_id, func.count(Task.id)).join(Session, Session.id == Task.session_id).join(TeacherClass, TeacherClass.id == Session.class_id).where(Task.created_at >= since.replace(tzinfo=None), Task.created_at < until.replace(tzinfo=None)).group_by(TeacherClass.teacher_id))).all():
        tasks_by_teacher[str(tid)] += n
    modules_by_session = defaultdict(int)
    for sid, n in (await db.execute(select(SessionModule.session_id, func.count()).where(SessionModule.is_enabled.is_(True)).group_by(SessionModule.session_id))).all():
        modules_by_session[sid] = n

    active_ids = {str(t) for t in active["teacher_ids"]}
    rows: list[dict[str, Any]] = []
    for index, (user, tenant) in enumerate(sorted(teachers, key=lambda r: ((r[0].last_name or "").lower(), (r[0].first_name or "").lower())), start=1):
        tid = str(user.id)
        sess = sessions_by_teacher.get(tid, set())
        registered = sum(session_students.get(str(s), 0) for s in sess)
        student_msgs = sum(msgs_by_session.get(str(s), 0) for s in sess)
        students_active = sum(active_students_by_session.get(str(s), 0) for s in sess)
        arts = artifacts_per_teacher.get(tid, Counter())
        created = _aware(user.created_at)
        tag = tags.get((user.email or "").lower())
        if created and created < PILOT_CUTOFF:
            cohort = "Pilota 2025-26"
        else:
            cohort = "Nuovo 2026-27"
        weeks = len(tx_weeks.get(tid, set()))
        row = {
            "code": f"D-{index:03d}",
            "name": f"Docente D-{index:03d}" if anonymize else _full_name(user),
            "email": None if anonymize else user.email,
            "school": ((school_codes.get(str(tenant.id), "S-??") if tenant else None) if anonymize else (tenant.name if tenant else user.institution)),
            "group_tag": tag, "cohort": cohort,
            "created_at": _iso(user.created_at), "last_login_at": _iso(user.last_login_at), "active_in_period": tid in active_ids,
            "classes": classes.get(tid, 0), "sessions": len(sess), "students_registered": registered, "students_active_ai": students_active,
            "student_messages": student_msgs, "teacher_messages": teacher_msgs.get(tid, 0),
            "credits_own": _round(credits_teacher.get(tid, 0.0), 1), "credits_students": _round(credits_students.get(tid, 0.0), 1),
            "active_weeks": weeks, "areas_used": len(areas_by_teacher.get(tid, set())), "areas": sorted(areas_by_teacher.get(tid, set())),
            "artifacts": sum(arts.values()), "teacherbots": arts.get("teacherbots", 0), "live_runs": arts.get("live_runs", 0), "tasks": tasks_by_teacher.get(tid, 0),
            "modules_enabled": sum(modules_by_session.get(s, 0) for s in sess),
        }
        # Pedagogical-direction index: how many distinct ways the teacher shapes/monitors the student↔AI interaction (0–5).
        row["direction_index"] = sum([row["teacherbots"] > 0, row["tasks"] > 0, row["live_runs"] > 0, row["modules_enabled"] > 0, row["student_messages"] > 0 and row["sessions"] > 0])
        rows.append(row)

    # Cohort summary
    summary: dict[str, dict[str, Any]] = {}
    for row in rows:
        for key in {row["cohort"], f"Gruppo: {row['group_tag']}" if row["group_tag"] else "Senza gruppo (nessun invito con tag)"}:
            s = summary.setdefault(key, {"cohort": key, "teachers": 0, "active": 0, "sessions": 0, "students_registered": 0, "students_active_ai": 0, "student_messages": 0,
                                         "teacher_messages": 0, "credits_total": 0.0, "teacherbots": 0, "direction_sum": 0})
            s["teachers"] += 1
            s["active"] += 1 if row["active_in_period"] else 0
            s["sessions"] += row["sessions"]
            s["students_registered"] += row["students_registered"]
            s["students_active_ai"] += row["students_active_ai"]
            s["student_messages"] += row["student_messages"]
            s["teacher_messages"] += row["teacher_messages"]
            s["credits_total"] += (row["credits_own"] or 0) + (row["credits_students"] or 0)
            s["teacherbots"] += row["teacherbots"]
            s["direction_sum"] += row["direction_index"]
    cohorts = []
    for s in sorted(summary.values(), key=lambda x: (-x["teachers"], x["cohort"])):
        cohorts.append({**s, "credits_total": _round(s["credits_total"], 1), "active_pct": _pct(s["active"], s["teachers"]), "avg_direction_index": _round(s["direction_sum"] / s["teachers"], 2) if s["teachers"] else None})
        cohorts[-1].pop("direction_sum", None)
    return rows, cohorts


async def _school_rows(db: AsyncSession, since: datetime, until: datetime, excluded: list, anonymize: bool, school_codes: dict[str, str]) -> list[dict[str, Any]]:
    tenants = (await db.execute(select(Tenant).where(_tenant_clause(Tenant.id, excluded)))).scalars().all()
    teachers = {str(tid): n for tid, n in (await db.execute(select(User.tenant_id, func.count()).where(User.role == UserRole.TEACHER).group_by(User.tenant_id))).all()}
    classes = {str(tid): n for tid, n in (await db.execute(select(TeacherClass.tenant_id, func.count()).where(TeacherClass.is_system.is_(False), TeacherClass.archived_at.is_(None)).group_by(TeacherClass.tenant_id))).all()}
    sessions = {str(tid): n for tid, n in (await db.execute(select(Session.tenant_id, func.count()).where(Session.deleted_at.is_(None)).group_by(Session.tenant_id))).all()}
    students = {str(tid): n for tid, n in (await db.execute(select(SessionStudent.tenant_id, func.count()).group_by(SessionStudent.tenant_id))).all()}
    msgs = {str(tid): n for tid, n in (await db.execute(select(ConversationMessage.tenant_id, func.count()).where(ConversationMessage.role == MessageRole.USER, ConversationMessage.created_at >= since, ConversationMessage.created_at < until).group_by(ConversationMessage.tenant_id))).all()}
    tmsgs = {str(tid): n for tid, n in (await db.execute(select(TeacherConversationMessage.tenant_id, func.count()).where(TeacherConversationMessage.role == "user", TeacherConversationMessage.created_at >= since, TeacherConversationMessage.created_at < until).group_by(TeacherConversationMessage.tenant_id))).all()}
    credits = {str(tid): float(c) * 100 for tid, c in (await db.execute(select(CreditTransaction.tenant_id, func.sum(CreditTransaction.cost)).where(*_tx_filter(since, until, excluded)).group_by(CreditTransaction.tenant_id))).all()}
    rows = []
    for tenant in sorted(tenants, key=lambda t: (t.name or "").lower()):
        tid = str(tenant.id)
        rows.append({
            "name": f"Scuola {school_codes.get(tid, 'S-??')}" if anonymize else tenant.name, "type": tenant.tenant_type.value if hasattr(tenant.tenant_type, "value") else str(tenant.tenant_type),
            "status": tenant.status.value if hasattr(tenant.status, "value") else str(tenant.status),
            "mechanographic_code": None if anonymize else tenant.mechanographic_code, "teachers": teachers.get(tid, 0), "classes": classes.get(tid, 0), "sessions": sessions.get(tid, 0),
            "students": students.get(tid, 0), "student_messages": msgs.get(tid, 0), "teacher_messages": tmsgs.get(tid, 0), "credits": _round(credits.get(tid, 0.0), 1),
            "license_expires_at": _iso(tenant.license_expires_at), "created_at": _iso(tenant.created_at),
        })
    rows = [r for r in rows if r["teachers"] or r["students"] or r["credits"]]
    rows.sort(key=lambda r: (-(r["student_messages"] + r["teacher_messages"]), r["name"]))
    return rows


# ── Endpoint ──────────────────────────────────────────────────────────────────

@router.get("")
async def build_report(
    _: Admin, db: Db,
    date_from: date | None = Query(None, description="First day included (default: 90 days ago)"),
    date_to: date | None = Query(None, description="Last day included (default: today)"),
    include_admin: bool = Query(False, description="Include tenants of ADMIN users (internal tests)"),
    anonymize: bool = Query(False, description="Replace teacher / school names with codes"),
) -> dict[str, Any]:
    now = datetime.now(timezone.utc)
    end_day = date_to or now.date()
    start_day = date_from or (end_day - timedelta(days=89))
    if start_day > end_day:
        start_day, end_day = end_day, start_day
    since = datetime.combine(start_day, time.min, tzinfo=timezone.utc)
    until = datetime.combine(end_day + timedelta(days=1), time.min, tzinfo=timezone.utc)
    excluded = await _excluded_tenants(db, include_admin)

    active = await _active_students_and_teachers(db, since, until, excluded)
    adoption = await _adoption(db, since, until, excluded)
    usage = await _ai_usage(db, since, until, excluded)
    artifacts, per_teacher = await _artifacts(db, since, until, excluded)
    distributions = await _distributions(db, since, until, excluded)
    series = await _timeseries(db, since, until, excluded)
    qualitative = await _qualitative(db, since, until, excluded)
    all_tenants = (await db.execute(select(Tenant.id, Tenant.name).order_by(func.lower(Tenant.name), Tenant.id))).all()
    school_codes = {str(tid): f"S-{i:02d}" for i, (tid, _name) in enumerate(all_tenants, start=1)}
    teachers, cohorts = await _teacher_rows(db, since, until, excluded, active, per_teacher, anonymize, school_codes)
    schools = await _school_rows(db, since, until, excluded, anonymize, school_codes)

    student_msgs = sum(s["student_messages"] for s in series)
    teacher_msgs = sum(s["teacher_messages"] for s in series)
    teacherbot_msgs = sum(s["teacherbot_messages"] for s in series)
    peer_msgs = sum(s["peer_chat_messages"] for s in series)
    t_total = adoption["teachers"]["total"]
    s_registered = adoption["students"]["registered_total"]
    days = (end_day - start_day).days + 1
    kpis = [
        {"key": "teachers_active", "label": "Docenti attivi con l'IA", "value": active["teachers_active"], "of": t_total, "pct": _pct(active["teachers_active"], t_total), "hint": "Almeno una chat docente, chiamata IA, sessione o live nel periodo"},
        {"key": "students_active", "label": "Studenti attivi con l'IA", "value": active["students_active"], "of": s_registered, "pct": _pct(active["students_active"], s_registered), "hint": "Almeno un messaggio all'IA o alla chat di classe, o un uso di strumenti IA"},
        {"key": "sessions", "label": "Sessioni create nel periodo", "value": adoption["sessions"]["new_in_period"], "hint": f"{adoption['sessions']['total']} sessioni complessive"},
        {"key": "student_messages", "label": "Messaggi degli studenti all'IA", "value": student_msgs + teacherbot_msgs, "hint": f"{student_msgs} chat tutor + {teacherbot_msgs} teacherbot"},
        {"key": "teacher_messages", "label": "Messaggi dei docenti all'IA", "value": teacher_msgs},
        {"key": "peer_messages", "label": "Messaggi nelle chat di classe", "value": peer_msgs},
        {"key": "credits", "label": "Crediti consumati", "value": usage["credits"], "hint": f"{usage['credits_students']} studenti · {usage['credits_teachers']} docenti"},
        {"key": "msgs_per_active_student", "label": "Messaggi per studente attivo", "value": _round((student_msgs + teacherbot_msgs) / active["students_active"], 1) if active["students_active"] else None},
        {"key": "students_per_teacher", "label": "Studenti iscritti per docente attivo", "value": _round(s_registered / active["teachers_active"], 1) if active["teachers_active"] else None},
        {"key": "artifacts", "label": "Elaborati e risorse create", "value": sum(a["in_period"] for a in artifacts), "hint": "Notebook, progetti, board, documenti, live, compiti…"},
        {"key": "avg_active_weeks", "label": "Settimane attive per docente (mediana)", "value": _round(statistics.median([t["active_weeks"] for t in teachers if t["active_in_period"]]), 1) if any(t["active_in_period"] for t in teachers) else None,
         "hint": "Costanza d'uso: settimane distinte con almeno un'azione IA"},
        {"key": "direction_index", "label": "Indice di regia pedagogica (medio, 0–5)", "value": _round(statistics.fmean([t["direction_index"] for t in teachers if t["active_in_period"]]), 2) if any(t["active_in_period"] for t in teachers) else None,
         "hint": "Quanti modi diversi i docenti attivi usano per disegnare e monitorare l'interazione studenti-IA (teacherbot, compiti, live, moduli, sessioni con studenti)"},
    ]
    definitions = [
        "«Attivo» = ha svolto almeno un'azione con l'IA nel periodo; «presente» (studenti) = ha aperto la piattaforma (ultimo accesso).",
        "I crediti sono costi reali di chiamata IA convertiti a 100 crediti per 1 €; le transazioni dei test di carico sono escluse.",
        "La coorte «Pilota 2025-26» è dedotta dalla data di creazione dell'account (prima del 1 settembre 2026); i gruppi «Gruppo: …» vengono dal tag impostato negli inviti docente.",
        "L'indice di regia pedagogica somma 5 segnali (0/1 ciascuno): teacherbot creato, compito assegnato, live avviata, moduli abilitati nelle sessioni, studenti che usano l'IA nelle sue sessioni.",
        "L'analisi dei testi è lessicale (conteggi, termini frequenti, regole su parole chiave): descrive, non interpreta.",
    ]
    return {
        "generated_at": now.isoformat(),
        "period": {"from": start_day.isoformat(), "to": end_day.isoformat(), "days": days},
        "options": {"include_admin": include_admin, "anonymize": anonymize, "excluded_tenants": len(excluded)},
        "kpis": kpis,
        "adoption": adoption,
        "activity": {"students_by_source": active["students_by_source"], "teachers_by_source": active["teachers_by_source"]},
        "timeseries": series,
        "ai_usage": usage,
        "artifacts": artifacts,
        "distributions": distributions,
        "qualitative": qualitative,
        "cohorts": cohorts,
        "teachers": teachers,
        "schools": schools,
        "definitions": definitions,
    }
