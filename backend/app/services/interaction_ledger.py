"""Every interaction a session's students have with the platform's generative tools, in one timeline per student.

Sources (read at request time, nothing duplicated):
* chatbot conversations (profiles: tutor, math, …)            conversations / conversation_messages
* teacherbots                                                  teacherbot_conversations / teacherbot_messages
* Vibe Lab (prompts to build and change apps)                  coding_projects / coding_messages
* Notebook AI tutor (p5.js, micro:bit, Python, Strudel…)       notebooks.tutor_messages
* Canvas intelligente                                          smart_canvases.messages
* published Vibe Lab platforms (answers, scores)               services.platform_results
* every other generative call (images, 3D, vision, dataflow…)  credit_transactions (type, count, time; no content)

The timeline feeds the teacher's «Interazioni AI» view, the on-request annotations and the support chatbot's reports.
"""
from __future__ import annotations

from collections import defaultdict
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from typing import Any
from uuid import UUID

from sqlalchemy import func, literal_column, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.coding import CodingMessage, CodingProject
from app.models.credits import CreditTransaction
from app.models.llm import Conversation, ConversationMessage
from app.models.notebook import Notebook
from app.models.session import SessionStudent
from app.models.smart_canvas import SmartCanvas
from app.models.teacherbot import Teacherbot, TeacherbotConversation, TeacherbotMessage

TOOL_LABEL = {
    "chatbot": "Chatbot", "teacherbot": "Teacherbot", "vibe": "Vibe Lab", "notebook": "Notebook", "canvas": "Canvas intelligente",
    "platform": "Piattaforme Vibe Lab", "image": "Immagini AI", "3d": "Modelli 3D", "vision": "Visione AI", "dataflow": "Dataflow",
    "live": "Attività live", "document": "Documenti AI", "other": "Altri strumenti AI",
}

EXCERPT = 700
PER_STUDENT = 400


def tool_of_usage(kind: str) -> str:
    """credit_transactions usage type → tool family."""
    kind = (kind or "").lower()
    if kind.startswith("coding"):
        return "vibe"
    if kind.startswith("teacherbot"):
        return "teacherbot"
    if kind.startswith("student_chat") or kind in {"shared_chat", "inquiry_classify", "inquiry_grade"}:
        return "chatbot"
    if kind.startswith("notebook"):
        return "notebook"
    if kind.startswith("smart_canvas"):
        return "canvas"
    if kind in {"direct_generation", "img2img", "image_generation", "image_edit"} or "image" in kind and "3d" not in kind:
        return "image"
    if "3d" in kind or kind.startswith("solid_modeler"):
        return "3d"
    if kind.startswith("vision"):
        return "vision"
    if kind.startswith("dataflow") or kind.startswith("agentic"):
        return "dataflow"
    if kind.startswith("live_"):
        return "live"
    if kind.startswith("document"):
        return "document"
    return "other"


@dataclass
class Exchange:
    tool: str
    source: str          # profile / bot / project / notebook title
    prompt: str
    reply: str = ""
    at: str | None = None


@dataclass
class StudentLedger:
    student_id: str
    name: str
    exchanges: list[Exchange] = field(default_factory=list)
    usage: dict[str, int] = field(default_factory=dict)            # tool → generative calls (credit ledger)
    sources: dict[str, set[str]] = field(default_factory=lambda: defaultdict(set))
    last_at: str | None = None

    def counts(self) -> dict[str, int]:
        out: dict[str, int] = defaultdict(int)
        for exchange in self.exchanges:
            out[exchange.tool] += 1
        return dict(out)

    def summary(self) -> dict[str, Any]:
        return {"student_id": self.student_id, "name": self.name, "exchanges": len(self.exchanges), "tools": self.counts(),
                "usage": self.usage, "sources": {k: sorted(v)[:8] for k, v in self.sources.items()}, "last_at": self.last_at}

    def timeline(self, limit: int = 200) -> list[dict[str, Any]]:
        return [asdict(e) for e in self.exchanges[-limit:]]


def _iso(value: Any) -> str | None:
    if isinstance(value, datetime):
        return (value if value.tzinfo else value.replace(tzinfo=timezone.utc)).isoformat()
    return str(value) if value else None


def _cut(text: Any) -> str:
    value = " ".join(str(text or "").split())
    return value if len(value) <= EXCERPT else value[:EXCERPT] + "…"


def _pairs(messages: list[tuple[str, str, Any]]) -> list[tuple[str, str, Any]]:
    """[(role, content, at)] in order → [(prompt, reply, at)]: each student message with the next assistant reply."""
    out: list[tuple[str, str, Any]] = []
    for index, (role, content, at) in enumerate(messages):
        if role != "user" or not str(content or "").strip():
            continue
        reply = next((c for r, c, _ in messages[index + 1:index + 3] if r == "assistant"), "")
        out.append((content, reply, at))
    return out


async def collect(db: AsyncSession, session_id: UUID, student_ids: list[UUID] | None = None) -> dict[str, StudentLedger]:
    students = (await db.execute(
        select(SessionStudent.id, SessionStudent.nickname).where(SessionStudent.session_id == session_id)
        .where(SessionStudent.id.in_(student_ids) if student_ids else True)
    )).all()
    ledgers = {str(sid): StudentLedger(str(sid), name) for sid, name in students}
    ids = [sid for sid, _ in students]
    if not ids:
        return ledgers

    def add(student_id: Any, tool: str, source: str, prompt: str, reply: str, at: Any) -> None:
        ledger = ledgers.get(str(student_id))
        if ledger is None:
            return
        ledger.exchanges.append(Exchange(tool, source, _cut(prompt), _cut(reply), _iso(at)))
        ledger.sources[tool].add(source)

    # Chatbot conversations
    rows = (await db.execute(
        select(Conversation.student_id, Conversation.profile_key, Conversation.id, ConversationMessage.role,
               ConversationMessage.content, ConversationMessage.created_at)
        .join(ConversationMessage, ConversationMessage.conversation_id == Conversation.id)
        .where(Conversation.session_id == session_id, Conversation.student_id.in_(ids))
        .order_by(Conversation.id, ConversationMessage.created_at)
    )).all()
    by_conv: dict[Any, list] = defaultdict(list)
    meta: dict[Any, tuple] = {}
    for student_id, profile, conv_id, role, content, at in rows:
        by_conv[conv_id].append((str(getattr(role, "value", role)).lower(), content, at))
        meta[conv_id] = (student_id, profile)
    for conv_id, messages in by_conv.items():
        student_id, profile = meta[conv_id]
        for prompt, reply, at in _pairs(messages):
            add(student_id, "chatbot", profile or "chatbot", prompt, reply, at)

    # Teacherbots
    rows = (await db.execute(
        select(TeacherbotConversation.student_id, Teacherbot.name, TeacherbotConversation.id, TeacherbotMessage.role,
               TeacherbotMessage.content, TeacherbotMessage.created_at)
        .join(Teacherbot, Teacherbot.id == TeacherbotConversation.teacherbot_id)
        .join(TeacherbotMessage, TeacherbotMessage.conversation_id == TeacherbotConversation.id)
        .where(TeacherbotConversation.session_id == session_id, TeacherbotConversation.student_id.in_(ids))
        .order_by(TeacherbotConversation.id, TeacherbotMessage.created_at)
    )).all()
    by_conv, meta = defaultdict(list), {}
    for student_id, bot, conv_id, role, content, at in rows:
        by_conv[conv_id].append((str(role).lower(), content, at))
        meta[conv_id] = (student_id, bot)
    for conv_id, messages in by_conv.items():
        student_id, bot = meta[conv_id]
        for prompt, reply, at in _pairs(messages):
            add(student_id, "teacherbot", bot, prompt, reply, at)

    # Vibe Lab: the student's prompts on their projects (the agent's answer is the build summary)
    rows = (await db.execute(
        select(CodingProject.owner_student_id, CodingProject.title, CodingProject.id, CodingMessage.actor_type, CodingMessage.role,
               CodingMessage.content, CodingMessage.created_at)
        .join(CodingMessage, CodingMessage.project_id == CodingProject.id)
        .where(CodingProject.session_id == session_id, CodingProject.owner_student_id.in_(ids))
        .order_by(CodingProject.id, CodingMessage.created_at)
    )).all()
    by_project, meta = defaultdict(list), {}
    for owner, title, project_id, actor_type, role, content, at in rows:
        role = "user" if actor_type == "student" and role == "user" else ("assistant" if role == "assistant" else "other")
        by_project[project_id].append((role, content, at))
        meta[project_id] = (owner, title)
    for project_id, messages in by_project.items():
        owner, title = meta[project_id]
        for prompt, reply, at in _pairs(messages):
            add(owner, "vibe", title, prompt, reply, at)

    # Notebook tutor (no per-message time: the notebook's last update)
    for owner, title, messages, updated in (await db.execute(
        select(Notebook.owner_id, Notebook.title, Notebook.tutor_messages, Notebook.updated_at).where(Notebook.owner_id.in_(ids))
    )).all():
        flat = [(str(m.get("role") or "").lower(), m.get("content"), updated) for m in (messages or []) if isinstance(m, dict)]
        for prompt, reply, at in _pairs(flat):
            add(owner, "notebook", title, prompt, reply, at)

    # Canvas intelligente
    for owner, title, messages in (await db.execute(
        select(SmartCanvas.owner_student_id, SmartCanvas.title, SmartCanvas.messages)
        .where(SmartCanvas.owner_student_id.in_(ids))
    )).all():
        flat = [(str(m.get("role") or "").lower(), m.get("content"), m.get("created_at")) for m in (messages or []) if isinstance(m, dict)]
        for prompt, reply, at in _pairs(flat):
            add(owner, "canvas", title, prompt, reply, at)

    # Every generative call, including tools whose content is not stored (images, 3D, vision, dataflow…)
    usage_type = literal_column("credit_transactions.usage_details->>'type'")  # literal: GROUP BY must match the SELECT expression
    for student_id, kind, count, last in (await db.execute(
        select(CreditTransaction.student_id, usage_type, func.count(), func.max(CreditTransaction.timestamp))
        .where(CreditTransaction.student_id.in_(ids)).group_by(CreditTransaction.student_id, usage_type)
    )).all():
        ledger = ledgers.get(str(student_id))
        if ledger is None:
            continue
        tool = tool_of_usage(kind or "")
        ledger.usage[tool] = ledger.usage.get(tool, 0) + int(count)
        last_iso = _iso(last)
        if last_iso and (not ledger.last_at or last_iso > ledger.last_at):
            ledger.last_at = last_iso

    for ledger in ledgers.values():
        ledger.exchanges.sort(key=lambda e: e.at or "")
        ledger.exchanges = ledger.exchanges[-PER_STUDENT:]
        if ledger.exchanges and (not ledger.last_at or (ledger.exchanges[-1].at or "") > ledger.last_at):
            ledger.last_at = ledger.exchanges[-1].at
    return ledgers


def class_totals(ledgers: dict[str, StudentLedger]) -> dict[str, Any]:
    tools: dict[str, int] = defaultdict(int)
    usage: dict[str, int] = defaultdict(int)
    for ledger in ledgers.values():
        for tool, count in ledger.counts().items():
            tools[tool] += count
        for tool, count in ledger.usage.items():
            usage[tool] += count
    active = sum(1 for ledger in ledgers.values() if ledger.exchanges or ledger.usage)
    return {"students": len(ledgers), "active": active, "exchanges": dict(tools), "usage": dict(usage)}
