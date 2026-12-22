"""Admin «Report»: aggregated quantitative and qualitative picture of everything happening on the platform.

Built for the research project «Governare l'intelligenza artificiale in classe». Nothing is cached or precomputed: every call
recomputes from the live tables, so the report is refreshed on the admin's request. The qualitative section is *lexical*
(counts, frequent terms, rule-based intent buckets over the messages): it is a descriptive aid for the researchers, not a
semantic coding of the conversations, and the UI says so.

Scope rules
- Only data inside ``[date_from, date_to]`` is counted for "period" figures; ``totals`` are always cumulative.
- Tenants used only by ADMIN users (internal tests, demos) are excluded unless ``include_admin`` is true.
- Load-test transactions (``usage_details.load_test_simulated``) are always excluded.
- ``anonymize`` replaces teacher names/e-mails with stable codes (D-001…, assigned by a hash of the id, not by name) and
  schools with S-01…, keeps account dates to the day, drops names/nicknames from the term lists and masks personal data
  in the free-text feedback, so the payload can be exported for the research team without personal data. The admin page
  always exports this version.
"""
from __future__ import annotations

import hashlib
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
from app.models.live_interaction import LiveEscapeParticipant, LiveInteraction, LiveInteractionResponse, LiveInteractionRun
from app.models.llm import Conversation, ConversationMessage, TeacherConversation, TeacherConversationMessage
from app.models.ml_image_project import MLImageProject
from app.models.notebook import Notebook
from app.models.rag import RAGDocument
from app.models.session import Class as TeacherClass, Session, SessionModule, SessionStudent
from app.models.smart_canvas import SmartCanvas
from app.models.solid_model import SolidModel
from app.models.task import Task, TaskStatus, TaskSubmission, TaskType
from app.models.platform_visit import PlatformVisit
from app.models.teacherbot import Teacherbot, TeacherbotConversation, TeacherbotMessage
from app.models.tenant import Tenant
from app.models.turing import TuringExperiment
from app.models.user import TeacherRequest, User
from app.models.video_project import VideoProject
from app.models.voice_call import VoiceCall
from app.services.credit_service import CreditService
from app.services.pii_anonymizer import _FIRST_NAMES, anonymize_text_async
from app.services.platform_presence import visit_duration_sql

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


# ── Anonymisation of the exported report ──────────────────────────────────────

GENERIC_WORDS = STOPWORDS | set("""
studente studentessa studenti alunno alunna alunni classe scuola prof professore professoressa docente maestra maestro test prova utente user
admin demo ospite guest gruppo squadra team api chat bot quiz anonimo anonima nome cognome ragazzo ragazza bambino bambina
""".split())


def _stable_order(value: Any) -> str:
    """Pseudonym codes follow a hash of the id, never the alphabetical order of names (that would make them reversible)."""
    return hashlib.sha256(str(value).encode()).hexdigest()


async def _people_tokens(db: AsyncSession) -> set[str]:
    """Lower-case name tokens of everybody on the platform (teachers' names, students' nicknames) plus common first names."""
    tokens = {n.lower() for n in _FIRST_NAMES}
    for first, last in (await db.execute(select(User.first_name, User.last_name))).all():
        for part in f"{first or ''} {last or ''}".split():
            if len(part) > 2:
                tokens.add(part.lower())
    for (nick,) in (await db.execute(select(distinct(SessionStudent.nickname)))).all():
        for part in re.split(r"[\s._\-\d]+", nick or ""):
            # Nicknames are often ordinary words («studente», «test», «api»): keep only name-like parts.
            if len(part) > 3 and part.lower() not in GENERIC_WORDS:
                tokens.add(part.lower())
    return tokens - GENERIC_WORDS


def _scrub_terms(analysis: dict[str, Any], names: set[str]) -> None:
    """Drop frequent terms and word pairs that contain a person's name or nickname."""
    for key in ("top_terms", "top_bigrams"):
        if key in analysis:
            analysis[key] = [t for t in analysis[key] if not any(w in names for w in t["term"].split())]


async def _mask_free_text(text: str, names: set[str]) -> str:
    """Local PII masking (e-mail, phone, NER names…) plus every known platform name/nickname."""
    masked = (await anonymize_text_async(text)).text
    # Known names are masked where written as names (capitalised), so URLs and ordinary words stay readable.
    return re.sub(r"\b[A-ZÀ-Ý][\wàèéìòù']+\b", lambda m: "[NOME]" if m.group(0).lower() in names else m.group(0), masked).replace("[NAME]", "[NOME]")


async def _anonymize_qualitative(qualitative: dict[str, Any], names: set[str]) -> None:
    for key in ("student_prompts", "teacher_prompts", "peer_chat"):
        _scrub_terms(qualitative.get(key, {}), names)
    _scrub_terms(qualitative.get("teacherbot_design", {}), names)
    for item in qualitative.get("feedback", {}).get("recent", []):
        item["message"] = await _mask_free_text(item.get("message") or "", names)


def _day(value: datetime | None) -> str | None:
    value = _aware(value)
    return value.date().isoformat() if value else None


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
    for index, (user, tenant) in enumerate(sorted(teachers, key=lambda r: _stable_order(r[0].id)), start=1):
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
            "created_at": _day(user.created_at) if anonymize else _iso(user.created_at), "last_login_at": _day(user.last_login_at) if anonymize else _iso(user.last_login_at),
            "active_in_period": tid in active_ids,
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
    if not anonymize:
        rows.sort(key=lambda r: (r["name"] or "").lower())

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


# ── KPI della sperimentazione (5 aree del protocollo di ricerca) ───────────────
#
# The research protocol names five areas. Each block below returns the indicators of one area, with the source and the
# limits of every number, so the admin page can show them as a reading of the project rather than as raw platform data.

KPI_MESSAGE_LIMIT = 40000  # most recent user messages read per audience for the conversation-level analysis
WORK_SESSION_GAP = timedelta(minutes=30)  # activity-based estimate: a silence longer than this closes a work session
WORK_SESSION_TAIL = timedelta(minutes=2)  # time credited after the last action of a work session

TEACHER_PURPOSES: list[tuple[str, str, set[str], re.Pattern]] = [
    # (key, label, agent modes that imply it, lexical pattern over the teacher's messages and the conversation title)
    ("progettazione", "Progettazione di lezioni e materiali", {"html_page", "deep_research", "protocol"}, re.compile(
        r"\b(lezion\w*|lesson|unit[aà] didattic\w*|uda|programmazion\w*|percors\w*|progett\w*|attivit[aà]|material\w*|sched[ae]|slide|presentazion\w*|"
        r"dispens\w*|sintesi|riassun\w*|spiegazion\w*|mappa concettuale|mappe|curricol\w*|obiettiv\w*|competenz\w*|argoment\w*|scaletta|pagina interattiva|"
        r"brochure|infografic\w*|testo per (gli )?studenti|piano di lavoro|modulo)\b", re.I)),
    ("quiz_esercizi", "Creazione di quiz ed esercizi", {"quiz", "exercise"}, re.compile(
        r"\b(quiz|eserciz\w*|eserciziario|domande (a risposta|aperte|chiuse|multiple)|risposta multipla|vero o falso|test|problem[ia]|cruciverba|"
        r"completamento|abbinament\w*|flashcard|indovinell\w*)\b", re.I)),
    ("valutazione", "Preparazione di valutazioni", {"report", "tema"}, re.compile(
        r"\b(valutazion\w*|valuta\w*|verific[ah]\w*|griglia|griglie|rubric\w*|vot[oi]|corregg\w*|correzion\w*|interrogazion\w*|criteri|punteggi\w*|"
        r"descrittor\w*|autovalutazion\w*|esame|prova (scritta|orale)|feedback (agli|per gli) studenti|report)\b", re.I)),
    ("collaborativa", "Attività collaborative con la classe", set(), re.compile(
        r"\b(grupp\w*|collaborativ\w*|cooperativ\w*|debate|dibattit\w*|discussion\w*|peer|tra pari|in coppi\w*|squadr\w*|escape room|gioc\w*|"
        r"role ?play|brainstorm\w*|laborator\w*|tutta la classe|insieme agli studenti|live|sondaggio|word ?wall)\b", re.I)),
]

# Lexical marks of a student prompt that refines the previous one (asks to change, narrow, extend or redo the answer).
REFINE_MARKERS = re.compile(
    r"\b(pi[uù] (semplice|breve|corto|lungo|dettagliat\w*|chiar\w*)|riformul\w*|spiega(mi)? meglio|in altro modo|in modo diverso|non intendevo|"
    r"intendevo|invece|aggiungi|togli|modifica|cambia|correggi|approfondisci|continua|ancora|di nuovo|riprova|rifai|e se|anche|ma (io|non|perch)|"
    r"non (ho capito|capisco|era|è quello)|fammi un esempio|un altro esempio|per esempio|cio[eè]|ovvero|nel senso)\b", re.I)
# A prompt that frames the request: role, audience, format, constraints, steps.
STRUCTURE_MARKERS = re.compile(
    r"\b(come se|immagina di|sei un\w*|fai finta|per (un|una|uno) (ragazz\w*|bambin\w*|student\w*|classe)|in \d+ (righe|parole|punti|frasi)|"
    r"elenco|elenca|tabella|punti|passo (dopo|per) passo|passaggi|schema|esempi\w*|usa|senza|massimo|almeno|formato|stile|tono)\b", re.I)


def _purposes_of(text: str, mode: str | None) -> set[str]:
    found = {key for key, _label, modes, pattern in TEACHER_PURPOSES if (mode and mode in modes) or pattern.search(text)}
    return found


async def _teacher_purposes(db: AsyncSession, since: datetime, until: datetime, excluded: list) -> dict[str, Any]:
    """Purpose of each teacher chatbot conversation (multi-label, lexical) plus purpose-bearing actions in the tools."""
    rows = (await db.execute(select(
        TeacherConversation.id, TeacherConversation.teacher_id, TeacherConversation.agent_mode, TeacherConversation.title, TeacherConversationMessage.content,
    ).join(TeacherConversationMessage, TeacherConversationMessage.conversation_id == TeacherConversation.id).where(
        TeacherConversationMessage.role == "user", TeacherConversationMessage.created_at >= since, TeacherConversationMessage.created_at < until,
        _tenant_clause(TeacherConversation.tenant_id, excluded),
    ).order_by(TeacherConversationMessage.created_at.desc()).limit(KPI_MESSAGE_LIMIT))).all()
    convs: dict[Any, dict[str, Any]] = {}
    for cid, tid, mode, title, content in rows:
        c = convs.setdefault(cid, {"teacher": tid, "mode": (mode or "default").lower(), "texts": [title or ""], "messages": 0})
        c["texts"].append(content or "")
        c["messages"] += 1
    per_purpose: dict[str, dict[str, Any]] = {key: {"conversations": 0, "messages": 0, "teachers": set()} for key, *_ in TEACHER_PURPOSES}
    unclassified = {"conversations": 0, "messages": 0, "teachers": set()}
    combos: Counter[int] = Counter()
    teachers_all: set = set()
    for c in convs.values():
        teachers_all.add(c["teacher"])
        found = _purposes_of(" \n".join(c["texts"]), c["mode"])
        combos[len(found)] += 1
        for key in found or ["_none"]:
            bucket = per_purpose[key] if key != "_none" else unclassified
            bucket["conversations"] += 1
            bucket["messages"] += c["messages"]
            bucket["teachers"].add(c["teacher"])
    n = len(convs)
    labels = {key: label for key, label, *_ in TEACHER_PURPOSES}
    purposes = [{"key": key, "label": labels[key], "conversations": v["conversations"], "pct_conversations": _pct(v["conversations"], n),
                 "messages": v["messages"], "teachers": len(v["teachers"]), "pct_teachers": _pct(len(v["teachers"]), len(teachers_all))}
                for key, v in per_purpose.items()]
    purposes.append({"key": "altro", "label": "Altro / non riconducibile", "conversations": unclassified["conversations"], "pct_conversations": _pct(unclassified["conversations"], n),
                     "messages": unclassified["messages"], "teachers": len(unclassified["teachers"]), "pct_teachers": _pct(len(unclassified["teachers"]), len(teachers_all))})

    # What the teachers actually produced with the tools for each purpose (independent of how they phrased the chat).
    lo, hi = since.replace(tzinfo=None), until.replace(tzinfo=None)
    task_types = {str(getattr(t, "value", t)): n for t, n in (await db.execute(select(Task.task_type, func.count()).where(
        Task.created_at >= lo, Task.created_at < hi, Task.status != TaskStatus.DRAFT, _model_tenant_ok(Task, excluded)).group_by(Task.task_type))).all()}
    ops = {t: n for t, n in (await db.execute(select(CreditTransaction.usage_details["type"].astext, func.count()).where(
        *_tx_filter(since, until, excluded), CreditTransaction.student_id.is_(None)).group_by(literal_column("1")))).all() if t}
    live_by_type = {t: n for t, n in (await db.execute(select(LiveInteraction.interaction_type, func.count()).where(
        LiveInteraction.created_at >= since, LiveInteraction.created_at < until, _model_tenant_ok(LiveInteraction, excluded)).group_by(LiveInteraction.interaction_type))).all()}
    live_runs = _scalar(await db.scalar(select(func.count()).select_from(LiveInteractionRun).where(LiveInteractionRun.started_at >= since, LiveInteractionRun.started_at < until, _model_tenant_ok(LiveInteractionRun, excluded))))
    teacher_docs = _scalar(await db.scalar(select(func.count()).select_from(DocumentDraft).where(DocumentDraft.created_at >= since, DocumentDraft.created_at < until, DocumentDraft.owner_teacher_id.is_not(None), _model_tenant_ok(DocumentDraft, excluded))))
    teacher_boards = _scalar(await db.scalar(select(func.count()).select_from(Board).where(Board.created_at >= since, Board.created_at < until, Board.owner_user_id.is_not(None), _model_tenant_ok(Board, excluded))))
    feedback_published = _scalar(await db.scalar(select(func.count()).select_from(TaskSubmission).where(TaskSubmission.feedback_published_at >= since, TaskSubmission.feedback_published_at < until)))
    teacherbots = _scalar(await db.scalar(select(func.count()).select_from(Teacherbot).where(Teacherbot.created_at >= since, Teacherbot.created_at < until, Teacherbot.creator_student_id.is_(None), _tenant_clause(Teacherbot.tenant_id, excluded))))

    def op_sum(*prefixes: str) -> int:
        return sum(v for k, v in ops.items() if any(k.startswith(p) for p in prefixes))

    actions = {
        "progettazione": [
            ("Documenti e presentazioni creati", teacher_docs), ("Lezioni, letture, presentazioni e UDA assegnate", sum(task_types.get(k, 0) for k in ("lesson", "reading", "presentation", "uda", "project"))),
            ("Generazioni IA di materiali (documenti, slide, eserciziari)", op_sum("presentation_", "document_", "workbook_", "podcast_")), ("Teacherbot progettati", teacherbots),
        ],
        "quiz_esercizi": [
            ("Quiz ed esercizi assegnati", task_types.get("quiz", 0) + task_types.get("exercise", 0)), ("Moduli live (quiz, sondaggi) creati", live_by_type.get("slides", 0)),
            ("Generazioni IA di quiz / esercizi", op_sum("teacher_chat_stream_quiz", "teacher_chat_stream_exercise", "live_interaction_")),
        ],
        "valutazione": [
            ("Feedback pubblicati sulle consegne", feedback_published), ("Temi (scrittura autenticata) assegnati", task_types.get("writing", 0)),
            ("Analisi IA di consegne, report e annotazioni", op_sum("task_analysis", "inquiry_grade", "teacherbot_report", "teacher_chat_stream_report", "interaction_annotation")),
        ],
        "collaborativa": [
            ("Attività live avviate in classe", live_runs), ("Escape room create", live_by_type.get("escape_room", 0)), ("Discussioni assegnate", task_types.get("discussion", 0)),
            ("Board di progetto create dai docenti", teacher_boards),
        ],
    }
    return {
        "conversations": n, "teachers": len(teachers_all), "messages": sum(c["messages"] for c in convs.values()),
        "purposes": purposes,
        "multi_purpose_pct": _pct(sum(v for k, v in combos.items() if k > 1), n),
        "tool_actions": [{"key": key, "label": labels[key], "items": [{"label": lbl, "value": val} for lbl, val in items]} for key, items in actions.items()],
        "sample_limited": len(rows) >= KPI_MESSAGE_LIMIT,
    }


# Task types that ask the student to hand something in (lessons, readings and presentations are content to consult).
DELIVERABLE_TASKS = [TaskType.QUIZ, TaskType.EXERCISE, TaskType.DISCUSSION, TaskType.PROJECT, TaskType.WRITING]


def _jaccard(a: set[str], b: set[str]) -> float:
    return len(a & b) / len(a | b) if a and b else 0.0


async def _student_chatbot_use(db: AsyncSession, since: datetime, until: datetime, excluded: list) -> dict[str, Any]:
    """How students formulate and refine prompts (conversation by conversation) and how they answer the teacher's requests."""
    tutor = (await db.execute(select(ConversationMessage.conversation_id, Conversation.student_id, ConversationMessage.content, ConversationMessage.created_at).join(
        Conversation, Conversation.id == ConversationMessage.conversation_id).where(
        ConversationMessage.role == MessageRole.USER, ConversationMessage.created_at >= since, ConversationMessage.created_at < until, _tenant_clause(Conversation.tenant_id, excluded),
    ).order_by(ConversationMessage.created_at.desc()).limit(KPI_MESSAGE_LIMIT))).all()
    bots = (await db.execute(select(TeacherbotMessage.conversation_id, TeacherbotConversation.student_id, TeacherbotMessage.content, TeacherbotMessage.created_at).join(
        TeacherbotConversation, TeacherbotConversation.id == TeacherbotMessage.conversation_id).where(
        TeacherbotMessage.role == "user", TeacherbotMessage.created_at >= since, TeacherbotMessage.created_at < until, TeacherbotConversation.student_id.is_not(None),
        _tenant_clause(TeacherbotConversation.tenant_id, excluded),
    ).order_by(TeacherbotMessage.created_at.desc()).limit(KPI_MESSAGE_LIMIT))).all()

    convs: dict[tuple[str, Any], list[tuple[datetime, str, Any]]] = defaultdict(list)
    for source, rows in (("tutor", tutor), ("teacherbot", bots)):
        for cid, sid, content, at in rows:
            convs[(source, cid)].append((at, content or "", sid))

    prompts = structured = contextual = questions = 0
    followups = refinements = 0
    multi_turn = refined_convs = 0
    first_words: list[float] = []
    later_words: list[float] = []
    turns: list[float] = []
    students_multi: set = set()
    students_refining: set = set()
    for msgs in convs.values():
        msgs.sort(key=lambda m: m[0])
        turns.append(float(len(msgs)))
        prev_tokens: set[str] | None = None
        refined = False
        for i, (_at, text, sid) in enumerate(msgs):
            words = len(text.split())
            prompts += 1
            structured += 1 if STRUCTURE_MARKERS.search(text) else 0
            contextual += 1 if words >= 12 else 0
            questions += 1 if "?" in text else 0
            toks = set(_tokens(text))
            if i == 0:
                first_words.append(float(words))
            else:
                later_words.append(float(words))
                followups += 1
                if REFINE_MARKERS.search(text) or (prev_tokens is not None and _jaccard(toks, prev_tokens) >= 0.25):
                    refinements += 1
                    refined = True
            prev_tokens = toks
        if len(msgs) > 1:
            multi_turn += 1
            students_multi.add(msgs[0][2])
            if refined:
                refined_convs += 1
                students_refining.add(msgs[0][2])

    formulation = {
        "prompts": prompts, "conversations": len(convs),
        "words_first_prompt": _quantiles(first_words), "words_followups": _quantiles(later_words),
        "pct_contextual": _pct(contextual, prompts), "pct_structured": _pct(structured, prompts), "pct_questions": _pct(questions, prompts),
        "turns_per_conversation": _quantiles(turns),
        "pct_multi_turn": _pct(multi_turn, len(convs)),
        "pct_followups_refining": _pct(refinements, followups),
        "pct_conversations_refined": _pct(refined_convs, multi_turn),
        "students_multi_turn": len(students_multi), "students_refining": len(students_refining), "pct_students_refining": _pct(len(students_refining), len(students_multi)),
        "sample_limited": len(tutor) >= KPI_MESSAGE_LIMIT or len(bots) >= KPI_MESSAGE_LIMIT,
    }

    # Participation in relation to the teacher's requests.
    lo, hi = since.replace(tzinfo=None), until.replace(tzinfo=None)
    session_size = {sid: n for sid, n in (await db.execute(select(SessionStudent.session_id, func.count()).group_by(SessionStudent.session_id))).all()}
    tasks = (await db.execute(select(Task.id, Task.session_id, Task.task_type).where(
        Task.created_at >= lo, Task.created_at < hi, Task.status != TaskStatus.DRAFT, Task.task_type.in_(DELIVERABLE_TASKS), Task.session_id.is_not(None), _model_tenant_ok(Task, excluded)))).all()
    delivered = {tid: n for tid, n in (await db.execute(select(TaskSubmission.task_id, func.count(distinct(TaskSubmission.student_id))).where(
        TaskSubmission.task_id.in_([t[0] for t in tasks]) if tasks else literal(False)).group_by(TaskSubmission.task_id))).all()}
    by_type: dict[str, dict[str, int]] = defaultdict(lambda: {"tasks": 0, "expected": 0, "delivered": 0})
    for tid, sid, ttype in tasks:
        key = str(getattr(ttype, "value", ttype))
        by_type[key]["tasks"] += 1
        by_type[key]["expected"] += session_size.get(sid, 0)
        by_type[key]["delivered"] += min(delivered.get(tid, 0), session_size.get(sid, 0) or delivered.get(tid, 0))
    expected = sum(v["expected"] for v in by_type.values())
    done = sum(v["delivered"] for v in by_type.values())

    runs = (await db.execute(select(LiveInteractionRun.id, LiveInteractionRun.session_id).where(
        LiveInteractionRun.started_at >= since, LiveInteractionRun.started_at < until, _model_tenant_ok(LiveInteractionRun, excluded)))).all()
    run_ids = [r[0] for r in runs]
    responders: dict[Any, set] = defaultdict(set)
    if run_ids:
        for rid, sid in (await db.execute(select(LiveInteractionResponse.run_id, LiveInteractionResponse.student_id).where(LiveInteractionResponse.run_id.in_(run_ids)).distinct())).all():
            responders[rid].add(sid)
        for rid, sid in (await db.execute(select(LiveEscapeParticipant.run_id, LiveEscapeParticipant.student_id).where(LiveEscapeParticipant.run_id.in_(run_ids)).distinct())).all():
            responders[rid].add(sid)
    live_expected = sum(session_size.get(sid, 0) for _rid, sid in runs)
    live_part = sum(len(responders.get(rid, ())) for rid, _sid in runs)
    runs_with_answers = sum(1 for rid, _ in runs if responders.get(rid))

    # Sessions where the teacher opened an AI chatbot to the class: share of their students who actually used it.
    ai_sessions = set((await db.execute(select(distinct(SessionModule.session_id)).where(
        SessionModule.is_enabled.is_(True), SessionModule.module_key.in_(["chatbot", "chat"]), _tenant_clause(SessionModule.tenant_id, excluded)))).scalars().all())
    bot_sessions = set((await db.execute(select(distinct(TeacherbotConversation.session_id)).where(TeacherbotConversation.created_at < until, _tenant_clause(TeacherbotConversation.tenant_id, excluded)))).scalars().all())
    sessions_with_ai = ai_sessions | bot_sessions
    users_in = {sid for rows in (tutor, bots) for _cid, sid, _c, _a in rows}
    student_session = {sid: sess for sid, sess in (await db.execute(select(SessionStudent.id, SessionStudent.session_id).where(SessionStudent.id.in_(list(users_in))))).all()} if users_in else {}
    open_sessions = {s for s in sessions_with_ai if s in session_size}
    students_open = sum(session_size[s] for s in open_sessions)
    users_in_open = {sid for sid in users_in if student_session.get(sid) in open_sessions}
    return {
        "formulation": formulation,
        "participation": {
            "tasks": {"assigned": len(tasks), "expected_deliveries": expected, "delivered": done, "delivery_rate_pct": _pct(done, expected),
                      "by_type": sorted([{"type": k, **v, "rate_pct": _pct(v["delivered"], v["expected"])} for k, v in by_type.items()], key=lambda r: -r["tasks"])},
            "live": {"runs": len(runs), "runs_with_answers": runs_with_answers, "participants": live_part, "registered": live_expected, "participation_rate_pct": _pct(live_part, live_expected)},
            "ai_chat": {"sessions_with_ai": len(open_sessions), "students_in_those_sessions": students_open, "students_using_ai": len(users_in_open), "usage_rate_pct": _pct(len(users_in_open), students_open)},
        },
    }


def _work_sessions(events: dict[Any, list[datetime]]) -> tuple[int, list[float], dict[Any, float]]:
    """Activity-based estimate: per actor, actions closer than WORK_SESSION_GAP form one work session."""
    count = 0
    durations: list[float] = []
    per_actor: dict[Any, float] = {}
    for actor, times in events.items():
        times = sorted(_aware(t) for t in times if t)
        if not times:
            continue
        start = prev = times[0]
        total = 0.0
        for t in times[1:] + [None]:
            if t is None or t - prev > WORK_SESSION_GAP:
                minutes = ((prev - start) + WORK_SESSION_TAIL).total_seconds() / 60
                durations.append(minutes)
                total += minutes
                count += 1
                if t is not None:
                    start = t
            if t is not None:
                prev = t
        per_actor[actor] = total
    return count, durations, per_actor


async def _access_and_presence(db: AsyncSession, since: datetime, until: datetime, excluded: list, adoption: dict[str, Any]) -> dict[str, Any]:
    """Accesses, unique users and time on the platform: measured visits (since tracking exists) + activity-based estimate."""
    tenant_ok = or_(PlatformVisit.tenant_id.is_(None), PlatformVisit.tenant_id.notin_(excluded)) if excluded else literal(True)
    tracking_since = _aware(await db.scalar(select(func.min(PlatformVisit.started_at))))
    duration = visit_duration_sql()
    measured: dict[str, Any] = {}
    weekly: dict[date, dict[str, Any]] = defaultdict(dict)
    for actor in ("teacher", "student"):
        actor_col = PlatformVisit.user_id if actor == "teacher" else PlatformVisit.student_id
        flt = [PlatformVisit.actor_type == actor, PlatformVisit.started_at >= since, PlatformVisit.started_at < until, tenant_ok]
        per_visit = [float(s) / 60 for (s,) in (await db.execute(select(duration).where(*flt))).all()]
        per_user = [float(s) / 60 for (s,) in (await db.execute(select(func.sum(duration)).where(*flt).group_by(actor_col))).all()]
        days_per_user = [float(d) for (d,) in (await db.execute(select(func.count(distinct(func.date(PlatformVisit.started_at)))).where(*flt).group_by(actor_col))).all()]
        measured[actor] = {
            "visits": len(per_visit), "unique_users": len(per_user), "total_hours": _round(sum(per_visit) / 60, 1),
            "minutes_per_visit": _quantiles(per_visit), "minutes_per_user": _quantiles(per_user), "active_days_per_user": _quantiles(days_per_user),
            "visits_per_user": _round(len(per_visit) / len(per_user), 1) if per_user else None,
            "visit_length_buckets": _bucketize(per_visit, [("meno di 5 min", 0, 5), ("5-15 min", 5, 15), ("15-30 min", 15, 30), ("30-60 min", 30, 60), ("oltre 1 ora", 60, 1e9)]),
        }
        for wk, visits, users, secs in (await db.execute(select(func.date_trunc("week", PlatformVisit.started_at), func.count(), func.count(distinct(actor_col)), func.sum(duration)).where(*flt).group_by(literal_column("1")))).all():
            if wk is not None:
                weekly[wk.date()].update({f"{actor}_visits": visits, f"{actor}_users": users, f"{actor}_hours": _round(float(secs or 0) / 3600, 1)})

    # Activity-based estimate (works on the whole history, also before tracking existed): timestamps of every AI action.
    t_events: dict[Any, list[datetime]] = defaultdict(list)
    for tid, at in (await db.execute(select(TeacherConversation.teacher_id, TeacherConversationMessage.created_at).join(
            TeacherConversation, TeacherConversation.id == TeacherConversationMessage.conversation_id).where(
            TeacherConversationMessage.role == "user", TeacherConversationMessage.created_at >= since, TeacherConversationMessage.created_at < until,
            _tenant_clause(TeacherConversation.tenant_id, excluded)))).all():
        t_events[tid].append(at)
    for tid, at in (await db.execute(select(CreditTransaction.teacher_id, CreditTransaction.timestamp).where(
            *_tx_filter(since, until, excluded), CreditTransaction.teacher_id.is_not(None), CreditTransaction.student_id.is_(None)))).all():
        t_events[tid].append(at)
    s_events: dict[Any, list[datetime]] = defaultdict(list)
    for sid, at in (await db.execute(select(Conversation.student_id, ConversationMessage.created_at).join(Conversation, Conversation.id == ConversationMessage.conversation_id).where(
            ConversationMessage.role == MessageRole.USER, ConversationMessage.created_at >= since, ConversationMessage.created_at < until, _tenant_clause(Conversation.tenant_id, excluded)))).all():
        s_events[sid].append(at)
    for sid, at in (await db.execute(select(TeacherbotConversation.student_id, TeacherbotMessage.created_at).join(TeacherbotConversation, TeacherbotConversation.id == TeacherbotMessage.conversation_id).where(
            TeacherbotMessage.role == "user", TeacherbotMessage.created_at >= since, TeacherbotMessage.created_at < until, TeacherbotConversation.student_id.is_not(None),
            _tenant_clause(TeacherbotConversation.tenant_id, excluded)))).all():
        s_events[sid].append(at)
    for sid, at in (await db.execute(select(ChatMessage.sender_student_id, ChatMessage.created_at).where(
            ChatMessage.created_at >= since, ChatMessage.created_at < until, ChatMessage.sender_student_id.is_not(None), _tenant_clause(ChatMessage.tenant_id, excluded)))).all():
        s_events[sid].append(at)
    for sid, at in (await db.execute(select(CreditTransaction.student_id, CreditTransaction.timestamp).where(*_tx_filter(since, until, excluded), CreditTransaction.student_id.is_not(None)))).all():
        s_events[sid].append(at)
    estimated = {}
    for actor, events in (("teacher", t_events), ("student", s_events)):
        count, durations, per_actor = _work_sessions(events)
        estimated[actor] = {"work_sessions": count, "unique_users": len(per_actor), "total_hours": _round(sum(durations) / 60, 1),
                            "minutes_per_session": _quantiles(durations), "minutes_per_user": _quantiles(list(per_actor.values())),
                            "sessions_per_user": _round(count / len(per_actor), 1) if per_actor else None}

    t = adoption["teachers"]
    s = adoption["students"]
    return {
        "tracking_since": _iso(tracking_since),
        "tracking_covers_period": bool(tracking_since and tracking_since <= since),
        "measured": measured,
        "estimated": estimated,
        "weekly": [{"week": wk.isoformat(), **v} for wk, v in sorted(weekly.items())],
        "accounts": {
            "teachers_total": t["total"], "teachers_logged_in_period": t["logged_in_period"], "teachers_ever_logged_in": t["ever_logged_in"],
            "students_registered": s["registered_total"], "students_new_in_period": s["new_in_period"], "students_seen_in_period": s["seen_in_period"],
        },
    }


SERVICE_TYPES: list[tuple[str, str, re.Pattern]] = [
    # (key, label, pattern over "type service provider model"); first match wins, text chat is the fallback.
    ("video", "Video", re.compile(r"video|kling|veo|seedance|wan-?\d", re.I)),
    ("3d", "Modelli 3D", re.compile(r"meshy|3d|solid_modeler|rigging|remesh|animations|bot_avatar_(generation|rigging)", re.I)),
    ("audio", "Voce, audio e musica", re.compile(r"elevenlabs|tts|transcri|scribe|whisper|music|lyria|ace-step|voice_lab|podcast_audio|lyrics|audio lab|voice lab|stt", re.I)),
    ("immagini", "Immagini", re.compile(r"image|dall-e|flux|img2img|txt2img|runware:1\d\d|avatar_style|avatar_face", re.I)),
    ("codice", "Codice, app e notebook", re.compile(r"coding|vibe|notebook|pxt|code_agent", re.I)),
    ("materiali", "Documenti, presentazioni, lavagne ed eserciziari", re.compile(r"document|presentation|workbook|brochure|podcast_script|writing_prompt|documenti|smart_canvas", re.I)),
    ("analisi", "Analisi di dati, classi e consegne", re.compile(r"dataflow|agentic|ml lab|dataset|classif|task_analysis|inquiry|annotation|report|visual_comprehension|deep_research", re.I)),
    ("assistenti", "Assistenti e automazioni di piattaforma", re.compile(r"memory|calendar|handoff|protocol|board_|call_recording", re.I)),
]


async def _ai_services(db: AsyncSession, since: datetime, until: datetime, excluded: list, active: dict[str, Any]) -> dict[str, Any]:
    """Credits by kind of AI service and by product area, split between teachers and students."""
    rows = (await db.execute(select(
        CreditTransaction.usage_details["service"].astext, CreditTransaction.usage_details["type"].astext, CreditTransaction.provider, CreditTransaction.model,
        CreditTransaction.student_id.is_not(None), func.count(), func.coalesce(func.sum(CreditTransaction.cost), 0.0),
        func.array_agg(distinct(CreditTransaction.teacher_id)), func.array_agg(distinct(CreditTransaction.student_id)),
    ).where(*_tx_filter(since, until, excluded)).group_by(literal_column("1"), literal_column("2"), literal_column("3"), literal_column("4"), literal_column("5")))).all()
    by_kind: dict[str, dict[str, Any]] = {}
    by_area: dict[str, dict[str, Any]] = {}
    labels = {key: label for key, label, _ in SERVICE_TYPES} | {"chat": "Conversazione testuale (chatbot, tutor, teacherbot)"}
    for service, kind, provider, model, by_student, calls, cost, teachers, students in rows:
        details = {"service": service, "type": kind}
        area = CreditService.classify_service(provider, model, details)
        hay = " ".join(str(v or "") for v in (kind, service, provider, model))
        key = next((k for k, _label, pattern in SERVICE_TYPES if pattern.search(hay)), "chat")
        for bucket_map, bucket_key in ((by_kind, key), (by_area, area)):
            b = bucket_map.setdefault(bucket_key, {"calls": 0, "credits": 0.0, "credits_students": 0.0, "credits_teachers": 0.0, "teachers": set(), "students": set()})
            b["calls"] += calls
            b["credits"] += float(cost) * 100
            b["credits_students" if by_student else "credits_teachers"] += float(cost) * 100
            b["teachers"].update(t for t in (teachers or []) if t and not by_student)
            b["students"].update(s for s in (students or []) if s)
    total = sum(b["credits"] for b in by_kind.values())

    def out(bucket_map: dict[str, dict[str, Any]], label_of) -> list[dict[str, Any]]:
        return sorted([{"key": k, "label": label_of(k), "calls": b["calls"], "credits": _round(b["credits"], 1), "pct_credits": _pct(b["credits"], total),
                        "credits_students": _round(b["credits_students"], 1), "credits_teachers": _round(b["credits_teachers"], 1),
                        "teachers": len(b["teachers"]), "students": len(b["students"]),
                        "credits_per_user": _round(b["credits"] / max(1, len(b["teachers"]) + len(b["students"])), 1)} for k, b in bucket_map.items()],
                      key=lambda r: -(r["credits"] or 0))

    t_credits = sum(b["credits_teachers"] for b in by_kind.values())
    s_credits = sum(b["credits_students"] for b in by_kind.values())
    return {
        "credits": _round(total, 1), "calls": sum(b["calls"] for b in by_kind.values()),
        "credits_teachers": _round(t_credits, 1), "credits_students": _round(s_credits, 1),
        "credits_per_active_teacher": _round(t_credits / active["teachers_active"], 1) if active["teachers_active"] else None,
        "credits_per_active_student": _round(s_credits / active["students_active"], 1) if active["students_active"] else None,
        "by_kind": out(by_kind, lambda k: labels.get(k, k)),
        "by_area": out(by_area, lambda k: k),
        "note": "Il consumo di crediti può indicare quali servizi vengono utilizzati e con quale intensità, ma non misura da solo la qualità o l'efficacia didattica dell'attività.",
    }


async def _experiment_kpis(db: AsyncSession, since: datetime, until: datetime, excluded: list, active: dict[str, Any], adoption: dict[str, Any]) -> dict[str, Any]:
    return {
        "teacher_chatbot": await _teacher_purposes(db, since, until, excluded),
        "student_chatbot": await _student_chatbot_use(db, since, until, excluded),
        "presence": await _access_and_presence(db, since, until, excluded, adoption),
        "ai_services": await _ai_services(db, since, until, excluded, active),
    }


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
    all_tenants = sorted((await db.execute(select(Tenant.id))).scalars().all(), key=_stable_order)
    school_codes = {str(tid): f"S-{i:02d}" for i, tid in enumerate(all_tenants, start=1)}
    teachers, cohorts = await _teacher_rows(db, since, until, excluded, active, per_teacher, anonymize, school_codes)
    schools = await _school_rows(db, since, until, excluded, anonymize, school_codes)
    experiment = await _experiment_kpis(db, since, until, excluded, active, adoption)
    if anonymize:
        await _anonymize_qualitative(qualitative, await _people_tokens(db))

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
        "KPI sperimentazione · finalità dei docenti: ogni conversazione del docente con il chatbot è assegnata a una o più finalità (progettazione, quiz ed esercizi, valutazione, attività collaborative) in base alla modalità scelta e alle parole usate; una conversazione può avere più finalità.",
        "KPI sperimentazione · prompt degli studenti: un messaggio successivo «affina» il precedente se chiede di cambiarlo, restringerlo o approfondirlo (espressioni come «più semplice», «spiega meglio», «invece») o ne riprende almeno un quarto delle parole.",
        "KPI sperimentazione · partecipazione: consegne ricevute rispetto agli studenti iscritti nelle sessioni dei compiti che chiedono una consegna (quiz, esercizi, discussioni, progetti, temi); risposte alle attività live rispetto agli iscritti della sessione (gli assenti abbassano il tasso).",
        "KPI sperimentazione · accessi e permanenza misurati: un accesso è una permanenza continua con la pagina visibile (ping ogni 30-60 s; dopo 5 minuti di silenzio la visita si chiude). La misura esiste solo da quando il tracciamento è attivo.",
        "KPI sperimentazione · stima da attività: azioni con l'IA distanti meno di 30 minuti formano una sessione di lavoro; è un valore minimo, perché il tempo passato a leggere o lavorare senza chiamare l'IA non lascia traccia.",
        "Il consumo di crediti può indicare quali servizi vengono utilizzati e con quale intensità, ma non misura da solo la qualità o l'efficacia didattica dell'attività.",
    ]
    return {
        "generated_at": now.isoformat(),
        "period": {"from": start_day.isoformat(), "to": end_day.isoformat(), "days": days},
        "options": {"include_admin": include_admin, "anonymize": anonymize, "excluded_tenants": len(excluded)},
        "kpis": kpis,
        "experiment": experiment,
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
