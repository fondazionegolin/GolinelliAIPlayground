"""Agentic hand-off from the chatbots to the platform's own tools.

The Decisions router (``tool_router``) recognises that a chat message is really a request for one of the
platform sections ("crea una presentazione", "voglio un progetto p5.js", "un classificatore delle mie
espressioni"). Instead of improvising the artifact inside the chat, the chat calls :func:`plan_handoff`, which

1. checks the destination is allowed for this user - for students the teacher can switch modules off per session,
   so the check runs here, on the server, against ``session_modules``;
2. asks a small model for a first interpretation of the request: a short summary, a cleaned-up brief for the
   destination editor and a few destination-specific hints (project type, class names, ...);
3. (teachers) stores the resulting card in the conversation so it survives a reload.

The frontend turns the answer into an "Apri in ..." card; the destination reads the brief on arrival
(``lib/platformHandoff.ts``).
"""
from __future__ import annotations

import asyncio
import csv
import io
import json
import logging
import re
import uuid
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Optional

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import StudentOrTeacher
from app.models.document_draft import DocumentDraft
from app.models.llm import TeacherConversation, TeacherConversationMessage
from app.models.session import SessionModule
from app.services import model_roles
from app.services.credit_service import credit_service
from app.services.document_conversion import CSV_MAX_COLUMNS, CSV_MAX_ROWS
from app.services.document_import import stage_document_import
from app.services.json_extract import extract_json
from app.services.llm_service import llm_service
from app.services.storage_service import storage_service

logger = logging.getLogger(__name__)

# Modules every student always has (see StudentNavbar ALWAYS_SHOWN): they cannot be switched off.
ALWAYS_ON = {"chatbot", "documents", "files"}


@dataclass(frozen=True)
class Destination:
    id: str  # also the artifact value the router returns
    label: str
    router_hint: str  # what the Decisions router reads to recognise the intent
    teacher_route: Optional[str]  # None = students only
    student_module: Optional[str]  # SessionModule key / student dashboard module; None = teachers only
    hints: str = ""  # what the planner should extract for this destination
    variant: Optional[str] = None  # sub-kind of the destination (notebook project type, ML mode, document kind)
    needs_session: bool = False  # the teacher route requires an active session


DESTINATIONS: dict[str, Destination] = {d.id: d for d in [
    Destination("presentation", "Presentation Studio", "A slide deck / PowerPoint-style presentation.",
                "/teacher/documents", "documents", variant="presentation",
                hints='"topic": argomento e taglio della presentazione in una frase, con pubblico e durata se indicati.'),
    Destination("document", "Editor documenti", "A text document written in the document editor (Documenti): relazione, lettera, verbale, scheda, programma, appunti, manuale, guida, tutorial, regolamento, and the «eserciziario» (a workbook in chapters on any topic: explanations plus exercises checked inside the page — numeric and algebraic answers, equations, graphs to draw, geometry with ruler and protractor, multiple choice, ordering, crosswords generated from the topic, chess puzzles, sudoku, maps to find, name and place regions, countries and cities, Python cells — closing each chapter with a competence check; on request with AI illustrations, and with real vector maps for geography and history). Choose this when a written document is the requested output, including a document with an embedded table. A document mentioned as the source for a standalone sheet is input material.",
                "/teacher/documents", "documents", variant="document",
                hints='"topic": che documento scrivere, per chi e con quali sezioni.'),
    Destination("spreadsheet", "Editor tabelle", "A standalone editable table, CSV file or spreadsheet (tabella in Documenti, foglio di calcolo, registro, tabella voti, budget, calcoli). Documenti is the area that contains the table editor. A written document that explicitly contains a table is document.",
                "/teacher/documents", "documents", variant="sheet",
                hints='"topic": che tabella costruire: colonne, righe, formule attese.'),
    Destination("p5js_project", "Notebook · p5.js", "A creative-coding / p5.js sketch project: animation, generative art, visual sketch, simple 2D game made with p5.js.",
                "/teacher/notebooks", "notebook", variant="p5js",
                hints='"topic": che sketch creare (cosa si vede, interazioni, parametri); "title": titolo breve del progetto.'),
    Destination("python_notebook", "Notebook · Python", "A Python notebook project to write and run Python code (data analysis, scripts, a coding project). An «eserciziario» / workbook of Python exercises to hand out is a document instead.",
                "/teacher/notebooks", "notebook", variant="python",
                hints='"topic": cosa deve fare il notebook Python; "title": titolo breve.'),
    Destination("microbit_project", "Notebook · micro:bit", "A micro:bit project (MicroPython on the board, sensors, LED matrix, buttons).",
                "/teacher/notebooks", "notebook", variant="microbit",
                hints='"topic": cosa deve fare il programma micro:bit; "title": titolo breve.'),
    Destination("vibe_lab", "Vibe Lab", "A real software project to be built with AI: a multi-section website, a web app, a landing page with several pieces of information, a tool with logic. More substantial than a single interactive page.",
                "/teacher/coding", "coding", needs_session=True,
                hints='"topic": brief del progetto software (scopo, sezioni, contenuti, stile); "title": nome breve del progetto. '
                      'Per Vibe Lab il "brief" è un METAPROMPT: esplodi la richiesta in una specifica ricca e ben strutturata, in italiano, con sezioni brevi: '
                      'Obiettivo e pubblico (età, livello); Funzionalità e interazioni richieste, una per riga, anche quelle implicite ma necessarie; '
                      'Contenuti e correttezza dei dati/dominio (valori reali, formule, vincoli scientifici o tecnici); Tecnologie (usa quelle indicate, es. three.js); '
                      'Interfaccia e controlli (cosa vede e può fare l\'utente); Stile grafico e tono; Criteri di qualità (fluidità, responsive, nessun errore). '
                      'Mantieni tutto ciò che l\'utente ha chiesto, aggiungi solo dettagli coerenti, niente codice. Lunghezza 1500-3000 caratteri.'),
    Destination("ml_lab", "Lab ML", "A machine-learning classifier trained in the browser from webcam/photos: image classifier, body-pose classifier, hand-gesture classifier, facial-expression recognition.",
                "/teacher/ml-lab", "classification", variant="image",
                hints='"mode": uno tra "image" (oggetti/immagini), "pose" (posture del corpo), "hand" (gesti delle mani), "face" (espressioni del viso); "name": nome del progetto; "classes": da 2 a 6 nomi delle classi da riconoscere.'),
    Destination("models3d", "3D Lab", "A 3D object to model by hand with solids (CAD-like): Tinkercad-style modelling, printable parts.",
                "/teacher/3d-lab", "models3d", hints='"topic": che oggetto 3D modellare.'),
    Destination("models3d_ai", "AI 3D", "A 3D model generated by AI from a text description or an image.",
                "/teacher/ai-3d", "models3d_ai", hints='"topic": descrizione dell\'oggetto 3D da generare.'),
    Destination("dataflow", "Dataflow Studio", "A data workflow: load a table, transform it, chart it, train a model by connecting nodes; text analysis (sentiment, emotions, topics, intents, entities), synthetic labelled text datasets and text classifiers; agentic workflows and bots with steps.",
                "/teacher/agentic/new", "dataflow", needs_session=False,
                hints='"topic": che flusso di dati o agente costruire.'),
    Destination("smart_canvas", "Lavagne intelligenti", "A smart whiteboard / canvas to draw, sketch concept maps and think visually with an assistant.",
                "/teacher/smart-canvas", "smart_canvas", hints='"topic": cosa deve contenere la lavagna.'),
    Destination("boards", "Board", "A planning board (Kanban / Scrum backlog) to organise tasks and ideas.",
                "/teacher/boards", "boards", hints='"topic": per cosa serve la board.'),
    Destination("video_studio", "Video Studio", "A video to produce with AI (shots, scenes, clips, storyboard).",
                "/teacher/video-studio", None, hints='"topic": che video produrre.'),
    Destination("audio_lab", "Audio Lab", "Music, a jingle, a voice-over or audio to produce with AI.",
                "/teacher/audio-lab", None, hints='"kind": "voice" se serve un parlato/voce narrante da un testo, "music" se serve un brano/jingle musicale; "topic": per la musica stile, mood e strumentazione; per la voce il testo da leggere se è breve.'),
    Destination("live_interaction", "Interazione live", "A live interaction for the classroom: poll, word wall, MCQ or feedback slides shown to the students in real time.",
                "/teacher/live-interaction", None, hints='"topic": che interazione live preparare.'),
]}

# Handoffs that exist for students (module key -> destination ids that live in it).
STUDENT_DESTINATIONS = {d.id for d in DESTINATIONS.values() if d.student_module}
TEACHER_DESTINATIONS = {d.id for d in DESTINATIONS.values() if d.teacher_route}


def router_choices(audience: str) -> list[dict[str, str]]:
    """Router choices (value + description) for one audience."""
    ids = STUDENT_DESTINATIONS if audience == "student" else TEACHER_DESTINATIONS
    return [{"value": d.id, "description": d.router_hint} for d in DESTINATIONS.values() if d.id in ids and d.id != "presentation"]


async def enabled_student_modules(db: AsyncSession, session_id: uuid.UUID) -> set[str]:
    rows = await db.scalars(select(SessionModule.module_key).where(
        SessionModule.session_id == session_id, SessionModule.is_enabled == True))  # noqa: E712
    return set(rows.all()) | ALWAYS_ON


async def active_modules_text(db: AsyncSession, actor: StudentOrTeacher) -> str:
    """Prompt-ready list of the sections this user can really open (used to ground chat answers)."""
    if actor.is_teacher:
        names = [d.label for d in DESTINATIONS.values() if d.teacher_route]
        return "Sezioni della piattaforma disponibili: " + ", ".join(dict.fromkeys(names)) + "."
    enabled = await enabled_student_modules(db, actor.student.session_id)
    on = [d.label for d in DESTINATIONS.values() if d.student_module in enabled]
    off = [d.label for d in DESTINATIONS.values() if d.student_module and d.student_module not in enabled]
    return ("Sezioni attive per questo studente: " + ", ".join(dict.fromkeys(on)) + ". "
            "Sezioni DISATTIVATE dal docente (non proporle): " + (", ".join(dict.fromkeys(off)) or "nessuna") + ".")


PLANNER_SYSTEM = """Sei l'assistente agentico di una piattaforma didattica. L'utente ha chiesto qualcosa che si fa in una sezione dedicata
della piattaforma ({label}). Non devi svolgere il lavoro: prepari il passaggio alla sezione, che compilerà da sola i suoi campi con ciò che scrivi.
Rispondi SOLO con un oggetto JSON con queste chiavi:
- "summary": 2-4 frasi nella lingua dell'utente (sul modo di dire "ho capito che..."): che cosa creerai, tipo di progetto e 2-3 scelte iniziali
  sensate dedotte dalla richiesta (struttura, funzioni, stile). Niente codice, niente elenchi lunghi, niente promesse su ciò che non sai.
- "title": titolo breve del progetto (max 60 caratteri).
- "brief": la richiesta riscritta in modo completo e autosufficiente per la sezione di destinazione, nella lingua dell'utente, senza saluti.
  Deve contenere TUTTE le indicazioni concrete date dall'utente (argomento, pubblico, durata, tono, stile, numeri, vincoli, nomi) e quelle
  rilevanti emerse dalla conversazione o dai documenti. Non accorciare né generalizzare: se la richiesta è già completa, riportala quasi alla lettera.
- "source_use": quale testo già esistente la sezione deve ricevere INTEGRALMENTE come materiale di partenza (non riassunto):
  "assistant" se l'utente si riferisce al testo che l'assistente ha appena scritto in chat (sceneggiatura, bozza, copione, elenco...),
  "materials" se si riferisce ai documenti allegati, "both" per entrambi, "none" se non c'è nulla da portare oltre al brief.
- chiavi specifiche della sezione: {hints}
Non inventare dati che l'utente non ha dato. Se un'informazione manca, scegli un default ragionevole e dichiaralo nel riassunto.
La conversazione può contenere compiti precedenti diversi (un'altra pagina, un'altra immagine, un altro argomento): usa solo le parti che
riguardano QUESTA richiesta e ignora i lavori precedenti non collegati.
Se è indicata una VERSIONE PRECEDENTE, l'utente chiede di modificarla: il "brief" è quello precedente con le modifiche richieste applicate
(conserva tutto il resto) e il "summary" dice in breve che cosa cambia nella nuova versione."""

MAX_SOURCE = 20000

SPREADSHEET_SYSTEM = f"""Crea la tabella completa che il docente ha richiesto per Documenti → Editor tabelle.
Restituisci solo un oggetto JSON con queste chiavi:
- "title": titolo breve nella lingua dell'utente, senza estensione.
- "brief": breve descrizione autosufficiente della tabella, con i requisiti del docente.
- "rows": matrice di righe, ciascuna con una cella per colonna. Rappresenta le celle come stringhe, incluse le formule che iniziano con "=",
  e usa "" per le celle vuote. Inserisci le intestazioni nella prima riga, salvo indicazioni diverse.
Rispetta nomi, struttura, ordine e quantità richiesti. Copia fedelmente i dati forniti. Per un modello da compilare lascia vuote le celle
che richiedono dati reali non forniti. Crea dati di esempio quando richiesti. Se il docente chiede di scrivere contenuti come abstract,
descrizioni o testi di approfondimento, scrivili per esteso nelle celle delle rispettive colonne. Usa solo formule con riferimenti locali alla tabella.
Quando modifichi una tabella, applica solo le modifiche richieste e restituisci tutte le righe aggiornate.
Il limite è di {CSV_MAX_ROWS} righe e {CSV_MAX_COLUMNS} colonne. La tabella sarà salvata come CSV e aperta nell'editor."""


def _spreadsheet_csv(rows: Any) -> bytes:
    if not isinstance(rows, list) or not 1 <= len(rows) <= CSV_MAX_ROWS:
        raise ValueError("Invalid spreadsheet row count")
    if any(not isinstance(row, list) or len(row) > CSV_MAX_COLUMNS for row in rows):
        raise ValueError("Invalid spreadsheet columns")
    if any(cell is not None and not isinstance(cell, (str, int, float)) for row in rows for cell in row):
        raise ValueError("Invalid spreadsheet cell")
    if not any(cell is not None and str(cell).strip() for row in rows for cell in row):
        raise ValueError("Empty spreadsheet")
    output = io.StringIO(newline="")
    csv.writer(output).writerows(rows)
    return output.getvalue().encode("utf-8-sig")


async def _previous_spreadsheet(db: AsyncSession, actor: StudentOrTeacher, previous: dict | None) -> str:
    try:
        draft_id = uuid.UUID(str((previous or {}).get("draft_id") or ""))
    except ValueError:
        return ""
    content = await db.scalar(select(DocumentDraft.content_json).where(
        DocumentDraft.id == draft_id,
        DocumentDraft.tenant_id == actor.teacher.tenant_id,
        DocumentDraft.owner_teacher_id == actor.teacher.id,
        DocumentDraft.doc_type == "sheet",
    ))
    if not content:
        return ""
    return json.dumps(json.loads(content)["data"], ensure_ascii=False)


def _planner_context(history: list[dict], materials: list[dict], previous: Optional[dict] = None) -> str:
    """Conversation + attachments the planner reads: the last turns long enough to carry real instructions."""
    parts: list[str] = []
    if previous and str(previous.get("brief") or "").strip():
        title = str(previous.get("title") or "").strip()[:80]
        parts.append(f"VERSIONE PRECEDENTE{f' «{title}»' if title else ''} (da modificare):\n{str(previous['brief'])[:4000]}")
    turns = history[-6:]
    lines = []
    for index, m in enumerate(turns):
        limit = 6000 if index >= len(turns) - 2 else 1200
        lines.append(f"{str(m.get('role', 'user')).upper()}: {str(m.get('content') or '')[:limit]}")
    if lines:
        parts.append("CONVERSAZIONE RECENTE:\n" + "\n\n".join(lines))
    for material in materials[:5]:
        parts.append(f"DOCUMENTO ALLEGATO «{str(material.get('name') or 'documento')[:80]}»:\n{str(material.get('text') or '')[:6000]}")
    return "\n\n".join(parts) + "\n\n" if parts else ""


def _source_text(use: str, history: list[dict], materials: list[dict]) -> str:
    """The text handed over verbatim: picked by the planner but copied by code, so the model never paraphrases or truncates it."""
    chunks: list[str] = []
    if use in {"assistant", "both"}:
        last = next((str(m.get("content") or "").strip() for m in reversed(history) if m.get("role") == "assistant" and len(str(m.get("content") or "").strip()) > 200), "")
        if last:
            chunks.append(last)
    if use in {"materials", "both"}:
        for material in materials[:5]:
            text = str(material.get("text") or "").strip()
            if text:
                chunks.append(f"### {str(material.get('name') or 'Documento')[:80]}\n{text}" if len(materials) > 1 else text)
    return "\n\n".join(chunks)[:MAX_SOURCE]


async def _plan_with_llm(db: AsyncSession, actor: StudentOrTeacher, dest: Destination, prompt: str, history: list[dict], materials: list[dict],
                         previous: Optional[dict] = None, *, spreadsheet: bool = False) -> dict[str, Any]:
    context = _planner_context(history, materials, previous)
    if spreadsheet:
        sheet = await _previous_spreadsheet(db, actor, previous)
        if sheet:
            context += f"CELLE DELLA TABELLA DA MODIFICARE:\n{sheet}\n\n"
        elif previous and previous.get("source"):
            context += f"MATERIALE DI PARTENZA:\n{str(previous['source'])[:MAX_SOURCE]}\n\n"
    prompt_limit = MAX_SOURCE if spreadsheet else 4000
    messages = [{"role": "user", "content": f"{context}RICHIESTA:\n{prompt[:prompt_limit]}"}]
    provider, model = model_roles.provider_for("chat.fast"), model_roles.model_for("chat.fast")
    response = await llm_service.generate(
        messages=messages, system_prompt=SPREADSHEET_SYSTEM if spreadsheet else PLANNER_SYSTEM.format(
            label=dest.label, hints=dest.hints or '"topic": sintesi della richiesta.',
        ),
        provider=provider, model=model, temperature=0.2,
        max_tokens=8192 if spreadsheet else 4500, allow_web_search=False)
    try:
        if actor.is_student:
            student = actor.student
            await credit_service.track_usage(
                db, student.tenant_id, response.provider, response.model,
                credit_service.calculate_cost_for_model(response.provider, response.model, response.prompt_tokens or 0, response.completion_tokens or 0),
                {"type": "platform_handoff", "prompt_tokens": response.prompt_tokens, "completion_tokens": response.completion_tokens},
                session_id=student.session_id, student_id=student.id)
        else:
            teacher = actor.teacher
            await credit_service.track_usage(
                db, teacher.tenant_id, response.provider, response.model,
                credit_service.calculate_cost_for_model(response.provider, response.model, response.prompt_tokens or 0, response.completion_tokens or 0),
                {"type": "platform_handoff", "prompt_tokens": response.prompt_tokens, "completion_tokens": response.completion_tokens},
                teacher_id=teacher.id)
    except Exception:
        logger.exception("platform handoff: credit tracking failed")
    data = extract_json(response.content or "")
    return data if isinstance(data, dict) else {}


def _clean_classes(value: Any) -> list[str]:
    if not isinstance(value, list):
        return []
    names = [str(v).strip()[:40] for v in value if str(v).strip()]
    return list(dict.fromkeys(names))[:6]


def _hints(dest: Destination, data: dict[str, Any]) -> dict[str, Any]:
    """Destination-specific, validated hints that travel with the brief."""
    hints: dict[str, Any] = {}
    if dest.id == "ml_lab":
        mode = str(data.get("mode") or "image").strip().lower()
        hints["mode"] = mode if mode in {"image", "pose", "hand", "face"} else "image"
        classes = _clean_classes(data.get("classes"))
        if len(classes) >= 2:
            hints["classes"] = classes
        if str(data.get("name") or "").strip():
            hints["name"] = str(data["name"]).strip()[:80]
    if dest.id == "audio_lab":
        kind = str(data.get("kind") or "").strip().lower()
        hints["kind"] = kind if kind in {"voice", "music"} else "music"
    if dest.variant:
        hints["variant"] = dest.variant
    return hints


async def plan_handoff(
    db: AsyncSession, actor: StudentOrTeacher, *, target: str, prompt: str,
    conversation_id: Optional[uuid.UUID] = None, history: Optional[list[dict]] = None,
    materials: Optional[list[dict]] = None, previous: Optional[dict] = None,
) -> dict[str, Any]:
    """Build the hand-off card, generating the initial draft for teacher spreadsheets."""
    dest = DESTINATIONS.get(target)
    if dest is None:
        return {"available": False, "reason": "unknown", "content": "Non conosco questa sezione della piattaforma."}
    prompt = (prompt or "").strip()

    if actor.is_student:
        if not dest.student_module:
            return {"available": False, "reason": "not_for_students", "target": dest.id, "label": dest.label,
                    "content": f"**{dest.label}** non è disponibile per gli studenti."}
        enabled = await enabled_student_modules(db, actor.student.session_id)
        if dest.student_module not in enabled:
            return {"available": False, "reason": "module_disabled", "target": dest.id, "label": dest.label,
                    "content": f"Purtroppo la sezione **{dest.label}** è stata disattivata dal tuo docente per questa sessione, quindi non posso aprirla. "
                               "Se ti serve, chiedi al docente di attivarla: nel frattempo posso aiutarti qui in chat."}
    elif not dest.teacher_route:
        return {"available": False, "reason": "not_for_teachers", "target": dest.id, "label": dest.label,
                "content": f"**{dest.label}** non è disponibile per i docenti."}

    spreadsheet = actor.is_teacher and dest.id == "spreadsheet"
    conversation = None
    if actor.is_teacher and conversation_id:
        teacher = actor.teacher
        conversation = await db.scalar(select(TeacherConversation).where(
            TeacherConversation.id == conversation_id, TeacherConversation.teacher_id == teacher.id,
            TeacherConversation.tenant_id == teacher.tenant_id))
        if spreadsheet and conversation is None:
            raise HTTPException(404, "Conversazione non trovata.")
    if spreadsheet and not await credit_service.check_availability(
        db, actor.teacher.tenant_id, 0.001, teacher_id=actor.teacher.id,
    ):
        raise HTTPException(402, "Crediti esauriti.")

    try:
        data = await _plan_with_llm(db, actor, dest, prompt, history or [], materials or [], previous, spreadsheet=spreadsheet)
        csv_data = _spreadsheet_csv(data.get("rows")) if spreadsheet else None
    except Exception as exc:
        if spreadsheet:
            logger.exception("platform handoff: spreadsheet generation failed")
            raise HTTPException(502, "Non sono riuscito a generare la tabella. Riprova.") from exc
        logger.exception("platform handoff: planning failed, using the raw prompt")
        data = {}
        csv_data = None
    use = str(data.get("source_use") or "").strip().lower()
    if not data and previous and str(previous.get("brief") or "").strip():
        # Planner failed on a revision: keep the previous brief and append the change, never lose the original.
        data = {"brief": f"{str(previous['brief']).strip()}\n\nModifiche richieste: {prompt}", "title": previous.get("title") or ""}
    if use not in {"assistant", "materials", "both", "none"}:
        use = "materials" if materials else "none"  # planner failed: attachments still travel with the request
    summary = str(data.get("summary") or "").strip()[:900] or f"Apro **{dest.label}** con la tua richiesta."
    handoff = {
        "available": True,
        "target": dest.id,
        "label": dest.label,
        "route": dest.teacher_route if actor.is_teacher else None,
        "module": dest.student_module if actor.is_student else None,
        "needs_session": bool(dest.needs_session and actor.is_teacher),
        "title": str(data.get("title") or "").strip()[:80],
        "brief": str(data.get("brief") or data.get("topic") or prompt).strip()[:4000] or prompt,
        "source": _source_text(use, history or [], materials or []) or (str(previous.get("source") or "")[:MAX_SOURCE] if previous else ""),
        "hints": _hints(dest, data),
    }
    original = None
    if csv_data is not None:
        title = re.sub(r'[\\/:*?"<>|\x00-\x1f]', " ", handoff["title"])
        title = re.sub(r"\.csv$", "", title, flags=re.I).strip(" .") or "Tabella"
        try:
            draft, original = await stage_document_import(
                db, actor, f"{title}.csv", csv_data, "text/csv", csv_delimiter=",",
            )
        except Exception as exc:
            logger.exception("platform handoff: spreadsheet import failed")
            raise HTTPException(502, "Non sono riuscito a salvare la tabella. Riprova.") from exc
        handoff.update(title=draft.title, draft_id=str(draft.id), source_file_id=str(original.id))
        summary = "La tabella CSV è pronta. Puoi aprirla e modificarla nell’Editor tabelle."

    result: dict[str, Any] = {"content": summary, "handoff": handoff}
    try:
        if conversation:
            user = TeacherConversationMessage(tenant_id=conversation.tenant_id, conversation_id=conversation.id, role="user", content=prompt)
            db.add(user)
            await db.flush()
            assistant = TeacherConversationMessage(tenant_id=conversation.tenant_id, conversation_id=conversation.id, role="assistant",
                                                   content=summary, attachments_json={"handoff": handoff})
            db.add(assistant)
            conversation.updated_at = datetime.now(timezone.utc)
        if conversation or original is not None:
            await db.commit()
    except Exception:
        if original is not None:
            try:
                await asyncio.to_thread(storage_service.delete_file, original.storage_key)
            except Exception:
                logger.exception("platform handoff: could not remove unsaved CSV")
        raise
    if conversation:
        await db.refresh(user)
        await db.refresh(assistant)
        result["user_message"] = {"id": str(user.id), "content": user.content, "created_at": user.created_at.isoformat()}
        result["assistant_message"] = {"id": str(assistant.id), "content": summary, "created_at": assistant.created_at.isoformat(), "handoff": handoff}
    return result
