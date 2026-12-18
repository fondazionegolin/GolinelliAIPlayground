"""On-request AI annotation of how effectively each student uses the generative tools (owner decision 2026-12-01: never
automatic). One call per student over a sample of their exchanges across every tool; cached until they interact again."""
from __future__ import annotations

import asyncio
import json
import logging
import re
from datetime import datetime, timezone
from typing import Any
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.models.interaction_annotation import InteractionAnnotation
from app.services import interaction_ledger
from app.services.llm_service import llm_service
from app.services.model_roles import pair_for

logger = logging.getLogger(__name__)

DIMENSIONS = {
    "formulazione": "Formulazione delle richieste: chiare, specifiche, con contesto e obiettivo",
    "iterazione": "Iterazione: riformula, approfondisce, corregge la rotta in base alle risposte",
    "autonomia": "Autonomia: usa l'AI per capire e costruire, non per farsi fare il lavoro o copiare",
    "verifica": "Verifica critica: controlla, contesta o mette alla prova le risposte",
    "pertinenza": "Pertinenza didattica: le interazioni riguardano gli obiettivi dell'attività",
}

SYSTEM = """Sei un esperto di didattica e di uso consapevole dell'intelligenza artificiale a scuola. Ricevi le interazioni di UNO
studente con gli strumenti AI della piattaforma (chatbot, teacherbot, Vibe Lab per creare app, Notebook di programmazione,
Canvas intelligente, piattaforme didattiche). Valuta QUANTO È EFFICACE il suo modo di interagire con l'AI per imparare.

Regole: giudica il comportamento, non la persona; ogni giudizio va sostenuto da una citazione breve e verbatim delle sue richieste;
se le interazioni sono poche, dillo e abbassa la confidenza; niente voti scolastici. Italiano semplice, niente markdown, niente emoji.

Dimensioni (punteggio 1-4: 1 = assente, 2 = iniziale, 3 = adeguato, 4 = maturo):
{dimensions}

Rispondi SOLO con JSON:
{{
  "summary": "2 frasi: come usa l'AI e con quale efficacia",
  "scores": {{"formulazione": 1, "iterazione": 1, "autonomia": 1, "verifica": 1, "pertinenza": 1}},
  "evidence": {{"formulazione": "citazione o osservazione", "iterazione": "…", "autonomia": "…", "verifica": "…", "pertinenza": "…"}},
  "strengths": ["massimo 2"],
  "risks": ["massimo 2: es. delega totale, copia di codice senza capirlo, domande fuori tema"],
  "suggestion": "un consiglio concreto per lo studente",
  "confidence": 0.0
}}"""


def _sample(ledger: interaction_ledger.StudentLedger, limit_chars: int = 14000) -> str:
    """Most recent exchanges first, every tool represented; trimmed to a budget."""
    lines: list[str] = []
    used = 0
    for exchange in reversed(ledger.exchanges):
        line = f"[{interaction_ledger.TOOL_LABEL.get(exchange.tool, exchange.tool)} · {exchange.source} · {(exchange.at or '')[:16]}]\n" \
               f"STUDENTE: {exchange.prompt[:500]}\nAI: {exchange.reply[:300]}"
        if used + len(line) > limit_chars:
            break
        lines.append(line)
        used += len(line)
    usage = ", ".join(f"{interaction_ledger.TOOL_LABEL.get(tool, tool)} {count}" for tool, count in sorted(ledger.usage.items(), key=lambda kv: -kv[1]))
    head = f"Studente: {ledger.name}. Interazioni con testo: {len(ledger.exchanges)}. Chiamate AI totali per strumento: {usage or 'nessuna'}."
    return head + "\n\n" + "\n\n".join(reversed(lines))


def _parse(raw: str) -> dict[str, Any] | None:
    text = (raw or "").strip()
    match = re.search(r"\{.*\}", text, re.S)
    if not match:
        return None
    try:
        data = json.loads(match.group(0))
    except ValueError:
        return None
    def number(value, default: float) -> float:
        match = re.search(r"-?\d+(?:[.,]\d+)?", str(value if value is not None else ""))
        return float(match.group(0).replace(",", ".")) if match else default

    if not isinstance(data, dict):
        return None
    raw_scores = data.get("scores") if isinstance(data.get("scores"), dict) else {}
    scores = {key: max(1, min(4, int(round(number(raw_scores.get(key), 1))))) for key in DIMENSIONS}
    return {
        "summary": str(data.get("summary") or "").strip(),
        "scores": scores,
        "overall": round(sum(scores.values()) / len(scores), 1),
        "evidence": {key: str((data.get("evidence") if isinstance(data.get("evidence"), dict) else {}).get(key) or "").strip()[:300] for key in DIMENSIONS},
        "strengths": [str(x).strip() for x in (data.get("strengths") or [])][:2],
        "risks": [str(x).strip() for x in (data.get("risks") or [])][:2],
        "suggestion": str(data.get("suggestion") or "").strip(),
        "confidence": max(0.0, min(1.0, number(data.get("confidence"), 0.0))),
    }


async def annotate_one(ledger: interaction_ledger.StudentLedger) -> tuple[dict[str, Any] | None, Any]:
    system = SYSTEM.format(dimensions="\n".join(f"- {key}: {text}" for key, text in DIMENSIONS.items()))
    provider, model = pair_for("class.insights")
    response = await llm_service.generate(messages=[{"role": "user", "content": _sample(ledger)}], system_prompt=system,
                                          provider=provider, model=model, temperature=0.2, max_tokens=1200)
    return _parse(response.content or ""), response


async def cached(db: AsyncSession, session_id: UUID) -> dict[str, InteractionAnnotation]:
    from sqlalchemy import select
    rows = (await db.execute(select(InteractionAnnotation).where(InteractionAnnotation.session_id == session_id))).scalars().all()
    return {str(row.student_id): row for row in rows}


def view(row: InteractionAnnotation | None, exchanges: int) -> dict[str, Any] | None:
    if row is None:
        return None
    try:
        data = json.loads(row.data_json)
    except ValueError:
        return None
    return {**data, "exchange_count": row.exchange_count, "created_at": row.created_at.isoformat() if row.created_at else None,
            "stale": exchanges != row.exchange_count}


async def annotate(db: AsyncSession, teacher, session, student_ids: list[UUID] | None = None, *, force: bool = False,
                   concurrency: int = 5, on_progress=None) -> dict[str, dict[str, Any]]:
    """Annotate the students (all of the session by default) whose cached annotation is missing or stale. Teacher credits."""
    from app.api.v1.endpoints.llm import safe_track_usage
    from app.services.credit_service import credit_service

    ledgers = await interaction_ledger.collect(db, session.id, student_ids)
    existing = await cached(db, session.id)
    todo = [ledger for ledger in ledgers.values() if ledger.exchanges
            and (force or str(ledger.student_id) not in existing or existing[ledger.student_id].exchange_count != len(ledger.exchanges))]
    if todo and not await credit_service.check_availability(db, teacher.tenant_id, estimated_cost=0.001 * len(todo), teacher_id=teacher.id,
                                                             class_id=session.class_id, session_id=session.id):
        raise PermissionError("Crediti AI docente esauriti")

    semaphore = asyncio.Semaphore(concurrency)
    done = 0

    async def run(ledger):
        nonlocal done
        async with semaphore:
            data, response = None, None
            for attempt in range(2):  # one retry: a malformed answer or a provider hiccup should not leave the student out
                try:
                    data, response = await annotate_one(ledger)
                except Exception as exc:  # one student's failure never blocks the class
                    logger.warning("interaction annotation failed for %s (attempt %s: %s)", ledger.student_id, attempt + 1, exc)
                if data is not None:
                    break
            done += 1
            if on_progress:
                await on_progress(done, len(todo), ledger.name)
            return ledger, data, response

    results = await asyncio.gather(*(run(ledger) for ledger in todo))
    for ledger, data, response in results:
        if data is None:
            continue
        row = existing.get(ledger.student_id) or await db.get(InteractionAnnotation, (session.id, UUID(ledger.student_id)))
        if row is None:
            row = InteractionAnnotation(session_id=session.id, student_id=UUID(ledger.student_id))
            db.add(row)
        row.data_json = json.dumps(data, ensure_ascii=False)
        row.exchange_count = len(ledger.exchanges)
        row.created_at = datetime.now(timezone.utc)
        existing[ledger.student_id] = row
        if response is not None:
            try:
                cost = credit_service.calculate_cost_for_model(response.provider, response.model, response.prompt_tokens, response.completion_tokens)
                await safe_track_usage(db, teacher.tenant_id, response.provider, response.model, cost,
                                       {"type": "interaction_annotation", "student_id": ledger.student_id},
                                       teacher_id=teacher.id, class_id=session.class_id, session_id=session.id, context="interaction_annotation")
            except Exception:
                logger.warning("interaction annotation usage not recorded", exc_info=True)
    await db.commit()
    return {sid: view(existing.get(sid), len(ledgers[sid].exchanges)) for sid in ledgers if existing.get(sid)}
