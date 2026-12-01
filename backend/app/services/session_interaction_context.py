"""What the teacher's support chatbot reads about a session's use of generative tools and its published platforms.

Annotations are produced only on request (owner decision): `wants_interaction_review` recognises a request for a report or
an evaluation of how students use the AI, and the chat route then annotates the missing/stale students before answering.
"""
from __future__ import annotations

import re
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.services import interaction_annotations, interaction_ledger, platform_results

_REVIEW = re.compile(
    r"\b(report|relazione|valut\w*|annot\w*|efficac\w*|interazion\w*|come (?:usano|hanno usato|interagiscono)|uso dell[’']?(?:ai|ia|intelligenza)"
    r"|prompt\w*|chatbot|vibe ?lab|coding ?lab|notebook|piattaform\w*)\b", re.I)


def wants_interaction_review(text: str) -> bool:
    """A report/evaluation request that needs per-student annotations (they are generated only when asked)."""
    text = text or ""
    return bool(_REVIEW.search(text)) and bool(re.search(r"\b(report|relazione|valut\w*|annot\w*|efficac\w*|analizz\w*|analisi)\b", text, re.I))


def _tools(counts: dict[str, int]) -> str:
    return ", ".join(f"{interaction_ledger.TOOL_LABEL.get(tool, tool)} {count}" for tool, count in sorted(counts.items(), key=lambda kv: -kv[1]))


def _platform_student(s: dict) -> str:
    bits = []
    if s["answers"]:
        bits.append(f"{s['answers']} risposte" + (f" {s['accuracy']}% corrette" if s["accuracy"] is not None else ""))
    if s["score"] is not None:
        bits.append(f"punteggio {s['score']}")
    if s["completed"]:
        bits.append(f"{s['completed']} attività completate")
    if s["records"]:
        bits.append(f"{s['records']} contenuti salvati")
    return f"{s['name']} " + (", ".join(bits) if bits else "solo accesso")


async def render(db: AsyncSession, session_id: UUID, budget: int = 18000) -> str:
    ledgers = await interaction_ledger.collect(db, session_id)
    cache = await interaction_annotations.cached(db, session_id)
    totals = interaction_ledger.class_totals(ledgers)
    parts: list[str] = []
    if totals["active"]:
        parts.append("## INTERAZIONI DEGLI STUDENTI CON GLI STRUMENTI AI")
        parts.append(f"Studenti attivi con l'AI: {totals['active']} su {totals['students']}. "
                     f"Scambi con testo per strumento: {_tools(totals['exchanges']) or 'nessuno'}. "
                     f"Chiamate AI totali per strumento (incluse immagini, 3D, visione, dataflow): {_tools(totals['usage']) or 'nessuna'}.")
        dims = list(interaction_annotations.DIMENSIONS)
        parts.append("Annotazioni AI (punteggi 1-4 su: " + ", ".join(dims) + "); «non aggiornata» = lo studente ha interagito dopo l'annotazione.")
        ordered = sorted(ledgers.values(), key=lambda l: -(len(l.exchanges) + sum(l.usage.values())))
        for ledger in ordered:
            if not ledger.exchanges and not ledger.usage:
                continue
            line = f"- {ledger.name}: scambi {_tools(ledger.counts()) or '0'}"
            sources = "; ".join(f"{interaction_ledger.TOOL_LABEL.get(t, t)}: {', '.join(sorted(s)[:3])}" for t, s in ledger.sources.items())
            if sources:
                line += f" ({sources})"
            if ledger.usage:
                line += f" · chiamate AI {_tools(ledger.usage)}"
            note = interaction_annotations.view(cache.get(ledger.student_id), len(ledger.exchanges))
            if note:
                scores = " ".join(f"{k} {note['scores'].get(k)}" for k in dims)
                line += f"\n  Annotazione{' (non aggiornata)' if note['stale'] else ''}: media {note['overall']} [{scores}] — {note['summary']}"
                if note.get("risks"):
                    line += f" Rischi: {'; '.join(note['risks'])}."
            samples = [e for e in ledger.exchanges[-3:]]
            if samples:
                line += "\n  Ultime richieste: " + " | ".join(f"[{interaction_ledger.TOOL_LABEL.get(e.tool, e.tool)}] «{e.prompt[:160]}»" for e in samples)
            parts.append(line)

    platforms = await platform_results.session_platforms(db, session_id)
    if platforms:
        parts.append("\n## PIATTAFORME VIBE LAB DELLA SESSIONE (attività valutabili come compiti)")
        for platform in platforms:
            res = await platform_results.platform_results(db, platform)
            t = res["totals"]
            head = f"- «{platform.title}»: attivi {t['active']}/{t['students']}, risposte {t['answers']}"
            if t["accuracy"] is not None:
                head += f", corrette {t['accuracy']}%"
            if t["score"] is not None:
                head += f", punteggio medio {t['score']}/100"
            if not res["evaluable"]:
                head += " (l'app non registra risposte valutabili: solo partecipazione)"
            parts.append(head)
            hard = [i for i in res["items"] if i["correct_percent"] is not None][:4]
            if hard:
                parts.append("  Domande più difficili: " + "; ".join(f"«{i['item']}» {i['correct_percent']}% su {i['answers']}" for i in hard))
            people = [s for s in res["students"] if s["active"]]
            if people:
                parts.append("  Per studente: " + "; ".join(_platform_student(s) for s in people))
    text = "\n".join(parts)
    return text if len(text) <= budget else text[:budget] + "\n[… contesto troncato]"
