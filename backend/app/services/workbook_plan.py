"""Guided «Eserciziario»: the teacher sets a brief (topic, class, chapters, exercises, kinds), the AI proposes a plan of
chapters (lesson points + planned exercises), the teacher edits it, and the document generator writes exactly that plan.

Plan shape (shared with the frontend `lib/workbookPlan.ts`):
    {"title", "subtitle", "chapters": [{"id", "title", "lesson": ["point", …], "exercises": [{"id", "kind", "task"}], "check": bool}]}
"""
from __future__ import annotations

import json
import re
import uuid
from typing import Any, Optional

KINDS: dict[str, str] = {
    "answer": "Risposta (numeri, espressioni, equazioni, una parola)",
    "choice": "Scelta multipla",
    "order": "Ordina (sequenze, passaggi, cronologie)",
    "graph": "Grafico sul piano cartesiano",
    "geometry": "Geometria con righello e goniometro",
    "crossword": "Cruciverba",
    "chess": "Scacchi (matto in 1-2)",
    "sudoku": "Sudoku",
    "cloze": "Completa (desinenze o parole mancanti)",
    "hangman": "Impiccato",
    "map": "Mappa (trova regioni e paesi, nomina le aree, colloca città e luoghi)",
    "python": "Cella Python con test",
    "javascript": "Cella JavaScript con test (console, o pagina web per DOM ed eventi)",
}

AUDIENCES = ("Scuola primaria", "Secondaria di I grado", "Secondaria di II grado", "Università", "Adulti")
MAX_CHAPTERS = 10
MAX_EXERCISES = 10

PLAN_PROMPT = """Sei l'autore di un «Eserciziario» a capitoli per una piattaforma didattica: ogni capitolo ha una breve lezione
e poi esercizi che la pagina corregge da sola. Ora progetti SOLO la struttura, che il docente rivedrà prima della scrittura.
Rispondi SOLO con JSON valido:
{"title":"titolo","subtitle":"sottotitolo breve","chapters":[{"title":"titolo del capitolo",
 "lesson":["cosa spiega la lezione, un punto per riga",…],
 "exercises":[{"kind":"answer","task":"consegna sintetica e concreta dell'esercizio"},…],"check":true}]}
Tipi di esercizio ("kind"):
""" + "\n".join(f"- {key}: {label}" for key, label in KINDS.items()) + """
Regole:
- Rispetta numero di capitoli, esercizi per capitolo, tipi ammessi e classe indicati dal docente.
- Capitoli in progressione (dal più semplice al più complesso), senza sovrapposizioni; 2-5 punti di lezione per capitolo.
- Esercizi dal più facile al più difficile; ogni "task" è una frase per il docente che dice cosa verifica l'esercizio e
  su quali contenuti (es. «Risolvi 3x − 5 = 10», «Segna sul piano il vertice di y = x² − 4x», «Desinenze dell'imperfetto
  di cantare in un breve racconto», «Cruciverba con 5 parole del capitolo: soggetto, verbo, …», «Impiccato sulla parola
  imperfetto»). NON scrivere nel task opzioni A) B) C), trattini, spazi da riempire o lo svolgimento: li scrive l'autore.
- Un cruciverba usa 4-9 parole del capitolo, mai una sola; esercizi dello stesso capitolo verificano cose diverse.
- Scegli il tipo che verifica davvero l'abilità: matematica → answer, graph, geometry; concetti → choice, order;
  lessico → crossword, hangman, cloze; grammatica e lingue → cloze; logica → chess, sudoku, order, choice; programmazione → python, oppure javascript se il docente chiede JavaScript o pagine web;
  geografia e storia (regioni, stati, città, viaggi, imperi) → map, insieme a order (cronologie) e choice.
- "check": true chiude il capitolo con «Verifica delle competenze» (2 esercizi di sintesi scritti dall'autore).
- Niente soluzioni nelle consegne. Lingua: quella indicata.
- JSON valido: dentro i testi niente virgolette dritte ("), usa «» per citare parole o frasi."""

REVISE_PROMPT = PLAN_PROMPT + """
Ti viene data la struttura attuale e una richiesta di modifica del docente: applicala e restituisci la struttura COMPLETA aggiornata,
lasciando invariato ciò che la richiesta non tocca."""

CHAPTER_PROMPT = PLAN_PROMPT + """
Ti viene data la struttura attuale e il numero di UN capitolo da riscrivere secondo la richiesta del docente.
Rispondi SOLO con il JSON di quel capitolo: {"title","lesson","exercises","check"}."""


def _clean(value: Any, limit: int) -> str:
    return re.sub(r"\s+", " ", str(value or "")).strip()[:limit]


def _count(value: Any, low: int, high: int, default: int) -> int:
    try:
        number = int(value)
    except (TypeError, ValueError):
        return default
    return default if number <= 0 else max(low, min(high, number))


def normalize_brief(raw: Any) -> dict:
    """The studio's first step: what the teacher asked for, clamped to sane values."""
    raw = raw if isinstance(raw, dict) else {}
    kinds = [kind for kind in (raw.get("kinds") or []) if kind in KINDS]
    return {
        "topic": str(raw.get("topic") or "").strip()[:4000],
        "audience": _clean(raw.get("audience"), 80),
        "chapters": _count(raw.get("chapters"), 1, MAX_CHAPTERS, 0),
        "exercises": _count(raw.get("exercises"), 1, MAX_EXERCISES, 4),
        "kinds": kinds,
        "lesson": "breve" if raw.get("lesson") == "breve" else "completa",
        "images": raw.get("images") is True,
        "source_text": str(raw.get("source_text") or "")[:30000],
    }


def brief_text(brief: dict) -> str:
    """The brief as the request the AI reads (also the generator's «richiesta del docente»)."""
    lines = [f"Argomento: {brief['topic'] or '(dal materiale di riferimento)'}"]
    if brief["audience"]:
        lines.append(f"Classe / destinatari: {brief['audience']}")
    lines.append(f"Capitoli: {brief['chapters']}" if brief["chapters"] else "Capitoli: scegli tu, da 3 a 6")
    lines.append(f"Esercizi per capitolo (esclusa la verifica finale): {brief['exercises']}")
    if brief["kinds"]:
        lines.append("Tipi di esercizio ammessi: " + ", ".join(f"{kind} ({KINDS[kind]})" for kind in brief["kinds"]))
    else:
        lines.append("Tipi di esercizio: scegli tu i più adatti, variandoli")
    lines.append("Lezioni: brevi (essenziali, 1 esempio)" if brief["lesson"] == "breve" else "Lezioni: complete (spiegazione e 1-2 esempi svolti)")
    if brief.get("images"):
        lines.append("Illustrazioni: sì, 1-2 per capitolo dove aiutano a capire")
    return "\n".join(lines)


def _first_json(text: str) -> Any:
    """The first JSON object of the answer, tolerating fences, comments around it, trailing commas and stray quotes."""
    from app.services.check_exercises import _first_object

    raw = re.sub(r"^```\w*\s*|\s*```$", "", (text or "").strip())
    candidates = [_first_object(raw)]
    if "{" in raw and "}" in raw:
        candidates.append(raw[raw.index("{"): raw.rindex("}") + 1])
    for candidate in filter(None, candidates):
        for attempt in (candidate, re.sub(r",\s*([}\]])", r"\1", candidate), _escape_inner_quotes(candidate)):
            try:
                return json.loads(attempt)
            except (ValueError, json.JSONDecodeError):
                continue
    return None


def _escape_inner_quotes(text: str) -> str:
    """A quote inside a string value («la parola "verbo"») is escaped: a closing quote is followed by , } ] or :."""
    out, quoted = [], False
    for index, char in enumerate(text):
        if char == '"' and (index == 0 or text[index - 1] != "\\"):
            if not quoted:
                quoted = True
            else:
                following = text[index + 1:].lstrip()[:1]
                if following and following not in ",}]:":
                    out.append('\\"')
                    continue
                quoted = False
        out.append(char)
    return re.sub(r",\s*([}\]])", r"\1", "".join(out))


def _new_id() -> str:
    return uuid.uuid4().hex[:10]


def normalize_chapter(raw: Any, allowed: Optional[list[str]] = None) -> Optional[dict]:
    if not isinstance(raw, dict):
        return None
    title = _clean(raw.get("title"), 120)
    if not title:
        return None
    title = re.sub(r"^(?:capitolo|chapter)\s*\d+\s*[·:.\-–—]\s*", "", title, flags=re.I) or title
    lesson = [_clean(point, 240) for point in (raw.get("lesson") or []) if _clean(point, 240)][:8]
    exercises = []
    for item in (raw.get("exercises") or [])[:MAX_EXERCISES * 2]:
        if not isinstance(item, dict):
            continue
        kind = str(item.get("kind") or "").strip()
        kind = "python" if kind in ("python_exercise", "code") else "javascript" if kind in ("javascript_exercise", "js") else kind
        task = _clean(item.get("task"), 300)
        if kind not in KINDS or not task:
            continue
        if allowed and kind not in allowed:
            kind = allowed[0]
        exercises.append({"id": str(item.get("id") or _new_id())[:20], "kind": kind, "task": task})
    return {"id": str(raw.get("id") or _new_id())[:20], "title": title, "lesson": lesson,
            "exercises": exercises[:MAX_EXERCISES * 2], "check": raw.get("check") is not False}


def normalize_plan(raw: Any, allowed: Optional[list[str]] = None) -> Optional[dict]:
    if not isinstance(raw, dict):
        return None
    chapters = [chapter for chapter in (normalize_chapter(item, allowed) for item in (raw.get("chapters") or [])) if chapter]
    if not chapters:
        return None
    return {"title": _clean(raw.get("title"), 140) or "Eserciziario", "subtitle": _clean(raw.get("subtitle"), 200),
            "chapters": chapters[:MAX_CHAPTERS]}


def plan_messages(mode: str, brief: dict, plan: Optional[dict] = None, instruction: str = "", chapter: int = 0,
                  language: str = "it") -> tuple[str, str]:
    """(system prompt, user message) for create · revise · chapter."""
    request = f"Lingua: {language}\n\nRICHIESTA DEL DOCENTE:\n{brief_text(brief)}"
    if brief["source_text"].strip():
        request += f"\n\nMATERIALE DI RIFERIMENTO (da coprire, non da copiare):\n{brief['source_text'][:16000]}"
    if mode == "create" or not plan:
        return PLAN_PROMPT, request + "\n\nProgetta ora la struttura."
    current = json.dumps({key: plan[key] for key in ("title", "subtitle", "chapters")}, ensure_ascii=False)
    if mode == "chapter":
        return CHAPTER_PROMPT, (f"{request}\n\nSTRUTTURA ATTUALE:\n{current}\n\nCAPITOLO DA RISCRIVERE: {chapter + 1}"
                                f"\nRICHIESTA: {instruction or 'proponi una versione migliore'}")
    return REVISE_PROMPT, f"{request}\n\nSTRUTTURA ATTUALE:\n{current}\n\nRICHIESTA DI MODIFICA: {instruction}"


def apply_response(mode: str, text: str, brief: dict, plan: Optional[dict] = None, chapter: int = 0) -> Optional[dict]:
    """The model's answer merged into a full plan (None when it cannot be read)."""
    data = _first_json(text)
    allowed = brief["kinds"] or None
    if mode == "chapter" and plan:
        rewritten = normalize_chapter(data, allowed)
        if not rewritten or not 0 <= chapter < len(plan["chapters"]):
            return None
        chapters = list(plan["chapters"])
        rewritten["id"] = chapters[chapter].get("id") or rewritten["id"]
        chapters[chapter] = rewritten
        return {**plan, "chapters": chapters}
    return normalize_plan(data, allowed)


def plan_sections(plan: dict, lesson: str = "completa") -> list[dict]:
    """The approved plan as the generator's sections: one chapter each, with its lesson points and exact exercises."""
    words = 280 if lesson == "breve" else 550
    return [{
        "heading": f"Capitolo {n} · {chapter['title']}",
        "points": chapter.get("lesson") or [],
        "words": words,
        "exercises": chapter.get("exercises") or [],
        "check": chapter.get("check", True),
    } for n, chapter in enumerate(plan.get("chapters") or [], 1)]


def chapter_instructions(item: dict) -> str:
    """What the section writer must do with the teacher's planned exercises."""
    exercises = item.get("exercises") or []
    lines = []
    if exercises:
        lines.append("ESERCIZI DECISI DAL DOCENTE per la parte «Esercizi», in quest'ordine, uno per voce, con il tipo indicato "
                     "(python = cella Python con test, javascript = cella JavaScript con test, "
                     "gli altri = check-exercise con quel \"kind\"):")
        lines += [f"{n}. [{exercise['kind']}] {exercise['task']}" for n, exercise in enumerate(exercises, 1)]
        lines.append("Non aggiungerne altri in «Esercizi» e non toglierne: questo elenco prevale sul numero minimo delle regole generali.")
    if item.get("check", True):
        lines.append("Chiudi con «Verifica delle competenze» (box Competenze + 2 esercizi di sintesi).")
    else:
        lines.append("NON scrivere la sottosezione «Verifica delle competenze»: il capitolo finisce con gli esercizi.")
    return "\n".join(lines)


def _planned_kinds(plan: dict) -> list[str]:
    return [exercise.get("kind") for chapter in plan.get("chapters") or [] for exercise in chapter.get("exercises") or []]


def uses_python(plan: dict) -> bool:
    """The plan has code cells (Python or JavaScript)."""
    return any(kind in ("python", "javascript") for kind in _planned_kinds(plan))


def code_language(plan: dict) -> str:
    kinds = _planned_kinds(plan)
    return "JavaScript" if kinds.count("javascript") > kinds.count("python") else "Python"
