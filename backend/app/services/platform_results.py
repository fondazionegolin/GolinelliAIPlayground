"""Results of the published Vibe Lab platforms of a session, per student: the evaluable side of a mini-platform.

Apps report learning events with ``GolinelliAI.platform.track``. Three event names are standard and always accepted
(no need to declare them in platform.json), so every platform can be evaluated the same way:

* ``risposta``  — {item: question id or text, value: true/false (or 1/0)}: one answer, right or wrong;
* ``punteggio`` — {item: activity, value: 0..100}: a score the app computed (0..1 is read as a fraction);
* ``completato``— {item: activity}: an activity finished.

Everything else the app tracks (custom events, records the student saved) counts as participation.
"""
from __future__ import annotations

from collections import defaultdict
from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.session import SessionStudent
from app.models.vibe_platform import VibePlatform, VibePlatformEvent, VibePlatformRecord

STANDARD_EVENTS = {"risposta", "punteggio", "completato"}
_SYSTEM_ACTIONS = {"platform.open", "records.read", "state.save", "asset.open", "platform.publish"}


def _truthy(value: Any) -> bool | None:
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return value > 0
    if isinstance(value, str):
        low = value.strip().lower()
        if low in {"true", "1", "si", "sì", "corretta", "corretto", "giusta", "giusto", "ok"}:
            return True
        if low in {"false", "0", "no", "errata", "errato", "sbagliata", "sbagliato"}:
            return False
    return None


def _score(value: Any) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        try:
            value = float(str(value).replace(",", ".").rstrip("%"))
        except (TypeError, ValueError):
            return None
    value = float(value)
    if 0 <= value <= 1:
        value *= 100
    return max(0.0, min(100.0, value))


async def session_platforms(db: AsyncSession, session_id: UUID) -> list[VibePlatform]:
    return list((await db.execute(
        select(VibePlatform).where(VibePlatform.session_id == session_id).order_by(VibePlatform.created_at.desc())
    )).scalars().all())


async def platform_results(db: AsyncSession, platform: VibePlatform) -> dict[str, Any]:
    """{platform, totals, students[], items[]}: participation, answers, accuracy and scores per student of the session."""
    students = (await db.execute(
        select(SessionStudent.id, SessionStudent.nickname).where(SessionStudent.session_id == platform.session_id)
    )).all()
    events = (await db.execute(
        select(VibePlatformEvent.actor_key, VibePlatformEvent.action, VibePlatformEvent.details_json, VibePlatformEvent.created_at)
        .where(VibePlatformEvent.platform_id == platform.id, VibePlatformEvent.actor_key.like("student:%"))
        .order_by(VibePlatformEvent.created_at)
    )).all()
    records = dict((await db.execute(
        select(VibePlatformRecord.actor_key, func.count()).where(VibePlatformRecord.platform_id == platform.id,
                                                                 VibePlatformRecord.actor_key.like("student:%"))
        .group_by(VibePlatformRecord.actor_key)
    )).all())

    per: dict[str, dict[str, Any]] = defaultdict(lambda: {"opens": 0, "actions": 0, "answers": 0, "correct": 0, "scores": [],
                                                          "completed": set(), "custom": defaultdict(int), "last_at": None})
    items: dict[str, dict[str, int]] = defaultdict(lambda: {"answers": 0, "correct": 0})
    for actor, action, details, at in events:
        row = per[actor]
        row["last_at"] = at
        details = details or {}
        if action == "platform.open":
            row["opens"] += 1
            continue
        if action in _SYSTEM_ACTIONS:
            continue
        row["actions"] += 1
        if action == "risposta":
            verdict = _truthy(details.get("value"))
            row["answers"] += 1
            key = str(details.get("item") or "—")[:100]
            items[key]["answers"] += 1
            if verdict:
                row["correct"] += 1
                items[key]["correct"] += 1
        elif action == "punteggio":
            score = _score(details.get("value"))
            if score is not None:
                row["scores"].append(score)
        elif action == "completato":
            row["completed"].add(str(details.get("item") or "attività"))
        else:
            row["custom"][action] += 1

    out_students = []
    for student_id, nickname in students:
        key = f"student:{student_id}"
        row = per.get(key)
        saved = int(records.get(key, 0))
        if not row:
            out_students.append({"student_id": str(student_id), "name": nickname, "active": saved > 0, "opens": 0, "actions": 0,
                                 "answers": 0, "correct": 0, "accuracy": None, "score": None, "completed": 0, "records": saved,
                                 "custom": {}, "last_at": None})
            continue
        accuracy = round(row["correct"] / row["answers"] * 100) if row["answers"] else None
        score = round(sum(row["scores"]) / len(row["scores"])) if row["scores"] else None
        out_students.append({
            "student_id": str(student_id), "name": nickname,
            "active": bool(row["opens"] or row["actions"] or saved),
            "opens": row["opens"], "actions": row["actions"], "answers": row["answers"], "correct": row["correct"],
            "accuracy": accuracy, "score": score, "completed": len(row["completed"]), "records": saved,
            "custom": dict(row["custom"]), "last_at": row["last_at"].isoformat() if isinstance(row["last_at"], datetime) else None,
        })
    out_students.sort(key=lambda s: (not s["active"], s["name"].casefold()))

    active = [s for s in out_students if s["active"]]
    answered = [s for s in out_students if s["answers"]]
    scored = [s for s in out_students if s["score"] is not None]
    return {
        "platform": {"id": str(platform.id), "title": platform.title, "project_id": str(platform.project_id), "active": platform.active,
                     "created_at": platform.created_at.isoformat() if platform.created_at else None},
        "evaluable": bool(answered or scored),
        "totals": {
            "students": len(out_students), "active": len(active),
            "answers": sum(s["answers"] for s in out_students),
            "accuracy": round(sum(s["correct"] for s in answered) / max(1, sum(s["answers"] for s in answered)) * 100) if answered else None,
            "score": round(sum(s["score"] for s in scored) / len(scored)) if scored else None,
        },
        "students": out_students,
        "items": sorted(({"item": k, "answers": v["answers"], "correct_percent": round(v["correct"] / v["answers"] * 100) if v["answers"] else None}
                         for k, v in items.items()), key=lambda i: (i["correct_percent"] if i["correct_percent"] is not None else 101)),
    }
