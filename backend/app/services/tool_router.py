"""Intent routing for chat messages, powered by the OpenAI Decisions API.

One `POST /v1/decisions` call asks two typed questions over the same evidence
(what artifacts already exist in the chat + the last turns + the new message):

  * action   — chat | create | edit | ask_about
  * artifact — which artifact kind the message concerns (image, html_page, ...)

Splitting *what to do* from *on what* is what lets "modificami la pagina con un altro
stile" mean EDIT the existing html_page instead of creating a new one or editing the
last image. Any failure degrades to plain chat.
"""
import logging
import re
from typing import Optional, TypedDict

import httpx

from app.core.config import settings
from app.services.platform_handoff import DESTINATIONS, router_choices

logger = logging.getLogger(__name__)

DECISIONS_URL = "https://api.openai.com/v1/decisions"
MIN_CONFIDENCE = 0.6
MIN_TEXT_LENGTH = 8
REQUEST_TIMEOUT_S = 4.0
CLIP = 320

ACTIONS = [
    {"value": "chat", "description": "Normal conversation: a question, explanation, advice, brainstorming, summary or discussion that neither asks to produce nor to change an artifact."},
    {"value": "create", "description": "The user wants a NEW artifact produced from scratch (or an explicitly separate/different one), even if similar artifacts already exist in the chat."},
    {"value": "edit", "description": "The user wants to CHANGE an artifact that already exists in this chat: restyle, recolor, shorten, extend, fix, translate, add/remove parts, 'make it ...', 'change the ...', 'now with ...'. Short follow-ups that only make sense relative to an existing artifact are edits."},
    {"value": "ask_about", "description": "The user asks a question about, or wants an explanation/review/feedback of, an artifact that already exists, without changing it ('what does this page do?', 'is the slide deck too long?')."},
]

ARTIFACTS = [
    {"value": "teaching_protocol", "description": "Execute a teaching/activity protocol or produce a coordinated set of teaching materials with multiple specialized agents (quiz, teacherbot, documents, slides, sheet, image, interactive page). Requests to discuss, design or explain agentic systems are plain conversation."},
    {"value": "deep_research", "description": "An in-depth investigation / deep research / ricerca approfondita: search and read multiple online sources, compare evidence and produce a cited research report. Explicit requests for deep research always concern this artifact, not plain chat."},
    {"value": "podcast", "description": "An audio summary, narrated explanation, educational podcast or spoken version of attached documents."},
    {"value": "calendar", "description": "The teacher's calendar: add, schedule, plan, move, reschedule, cancel or delete events, lessons, tests, meetings or deadlines on dates; recurring events (every week / every month); finding a free slot when a class or session is available; putting the dates found in an attached document into the calendar. Asking to put something 'in calendario/in agenda' always concerns this artifact."},
    {"value": "none", "description": "No artifact is involved: plain conversation."},
    {"value": "image", "description": "A picture, illustration, drawing, photo, logo or poster image."},
    {"value": "presentation", "description": "A slide deck / PowerPoint-style presentation."},
    {"value": "brochure", "description": "A brochure, flyer, leaflet or printable informational layout."},
    {"value": "dispensa", "description": "A structured handout / study-notes pack / course booklet laid out as a printable PDF page in the chat canvas, when the user says 'dispensa' (or handout / study notes). When the user asks for a 'documento' (text document, manual, guide) choose document instead."},
    {"value": "html_page", "description": "A single self-contained interactive HTML page generated inside the chat: simulation, small mini-app, game or interactive visualization. Simple and quick; NOT a multi-part website or software project (that is vibe_lab)."},
    {"value": "quiz", "description": "A quiz or test with questions."},
    {"value": "writing_task", "description": "A «tema»: a writing assignment / composition / essay prompt (traccia) that students write themselves, keyboard only and without AI, in «Scrittura autenticata». Requests like 'crea un tema', 'crea un compito di scrittura', 'prepara una traccia', 'assegna un tema alla classe' concern this artifact, not a text document."},
    {"value": "dataset", "description": "A tabular dataset."},
]

# Platform sections the chat hands the request over to (Presentation Studio, Vibe Lab, ML Lab, notebooks, ...).
_handoff_choices = {c["value"]: c for c in [*router_choices("teacher"), *router_choices("student")]}
ARTIFACTS.extend(c for c in _handoff_choices.values() if c["value"] not in {a["value"] for a in ARTIFACTS})
HANDOFF_IDS = set(DESTINATIONS)  # includes "presentation": a new deck is handed to the Presentation Studio
ARTIFACT_VALUES = {a["value"] for a in ARTIFACTS}
ACTION_INSTRUCTIONS = (
    "What does the LAST user message want to do? Decide using the artifacts already present in the chat. "
    "If it refers to something that exists ('la pagina', 'l'immagine', 'modificala', 'cambia lo stile', 'più corto', 'aggiungi...') it is edit or ask_about, "
    "not create. Choose create only when it clearly asks for something new. "
    "A chat can move through several unrelated tasks: when the last turns started a NEW task (a different artifact or topic), "
    "a follow-up without a noun ('modificalo', 'aggiungi una sezione', 'più breve') concerns that newest task, never an older one. "
    "Any change to the calendar (adding, moving, repeating or deleting events, scheduling into a free slot) is edit: the calendar always exists."
)
ARTIFACT_INSTRUCTIONS = (
    "Which kind of artifact does the LAST user message concern? For edit/ask_about pick the EXISTING artifact it refers to: "
    "an explicit noun wins ('la pagina' = html_page, 'l'immagine/foto' = image, 'le slide' = presentation, 'il documento' = document); "
    "otherwise the MOST RECENT artifact listed (the list is in chronological order: the last line is the task the user is working on now). "
    "Never pick an older artifact of a different kind just because it was the first thing made in the chat. "
    "For create pick the kind to produce. Choose teaching_protocol when the user asks to execute a teaching/activity protocol, "
    "create a teacherbot, or produce multiple coordinated kinds of materials (such as quiz AND slides AND teacherbot). "
    "Choose spreadsheet when the requested deliverable is a standalone table, sheet, or CSV, including a table of written content "
    "such as 'voglio una tabella con abstract e testo approfondito' or 'metti tutto in uno sheet'. "
    "Documenti is an area, not a document format. "
    "Choose document for a written document with an embedded table, and dataset for an explicit dataset request without a table editor destination. "
    "Writing a protocol document or discussing agentic behavior without asking to execute it is plain conversation. "
    "Choose writing_task when the user wants a tema / writing assignment / essay prompt (traccia) for students to write, not a document the teacher writes. "
    "Choose calendar whenever the user wants events added, moved, repeated or removed in the calendar, a free slot found, "
    "or the dates of an attached document put in the calendar. Use none for plain conversation. "
    "When the user wants to START a project that is made in a dedicated platform section (a software project or website with several parts = vibe_lab; "
    "a p5.js / python / micro:bit project; a machine-learning classifier of images, poses, gestures or facial expressions = ml_lab; sentiment analysis, text classification/NLU or synthetic labelled text datasets = dataflow (never ml_lab); a text document; a spreadsheet; "
    "a 3D model; a dataflow; a whiteboard; a video; music; a live poll), choose that section with action create. A single simple interactive page, simulation or game is html_page."
)


WRITTEN_DOCUMENT_KINDS = ("document", "dispensa")
SPREADSHEET_KIND = r"(?:tabell[ae]|csv|excel|fogli[oa]\s+di\s+calcolo|spreadsheet|sheet|table|editor\s+(?:di\s+)?tabelle)"
DIRECT_SPREADSHEET_REQUEST = re.compile(
    r"\b(?:"
    r"(?:crea(?:mi|re)?|genera(?:mi|re)?|prepara(?:mi|re)?|fammi|fai|costruisci|voglio|vorrei|"
    r"mi\s+serve|create|generate|make|build|want|need)\s+"
    r"|(?:mett(?:i(?:mi)?|er(?:e|l[oa]))|inserisc\w*|trasform\w*|salv\w*|put|export)\b[^.!?\n]*?\b(?:in|come|into|as)\s+"
    r")(?:(?:uno?|una|il|lo|la|a|an|the|file|nuov[ao]|new|direttamente)\s+)*"
    rf"{SPREADSHEET_KIND}\b",
    re.I,
)
DOCUMENT_AS_REFERENCE = re.compile(
    r"\b(?:dal|dalla|del|della|da|based on|from|trasforma(?:mi|re)?|converti|convert|non|anzich[eé]|invece di|al posto di|instead of)\s+"
    r"(?:(?:un|una|il|la|a|the)\s+)?(?:documento|relazione|dispensa|document)\b",
    re.I,
)


def named_written_kind(text: str, family: list[str]) -> Optional[str]:
    """The written-document kind the user named: «documento» wins (it is the container asked for), then «dispensa».

    «Documenti allegati: …» is the attachment note the chat appends: it names no kind.
    """
    if "document" in family and re.search(r"\b(?:documento|document)\b", text, re.I):
        return "document"
    if "dispensa" in family and re.search(r"\b(?:dispens[ae]|handout)\b", text, re.I):
        return "dispensa"
    return None


KIND_PATTERNS: dict[str, str] = {
    "html_page": r"\b(?:pagin[ae](?:\s+(?:web|html|interattiv[ae]))?|simulazion[ei]|mini[ -]?app|interactive\s+(?:page|visualization)|web\s*page|html|gioco\s+interattivo)\b",
    "brochure": r"\b(?:brochure|volantino|flyer)\b",
    "dispensa": r"\b(?:dispens[ae]|handout)\b",
    "presentation": r"\b(?:presentazion[ei]|slides?|diapositive|deck)\b",
    "image": r"\b(?:immagin[ei]|illustrazion[ei]|foto|image|picture)\b",
    "quiz": r"\b(?:quiz|verifica|questionario)\b",
    "writing_task": r"\b(?:tem[ai](?!\s+(?:del|dell|della|dello|dei|degli|delle|di)\b)|compit[oi]\s+di\s+(?:scrittura|produzione\s+scritta)|tracci[ae]\s+(?:per|di)\s+(?:un\s+)?tema)\b",
    "dataset": r"\bdataset\b",
    "p5js_project": r"\bp5(?:\.?js)?\b",
    "spreadsheet": rf"\b{SPREADSHEET_KIND}\b",
    "document": r"\b(?:documento|relazione|verbale|manuale|guida|tutorial|eserciziari[oa]|word\s+document)\b",
    "vibe_lab": r"\b(?:sito\s+web|web\s*app|app\s+web|applicazione\s+web|website)\b",
    "ml_lab": r"\b(?:classificatore(?!\s+(?:di|dei|delle|per)\s+(?:test|fras|recension|messagg|comment|parol|email|tweet))|classifier(?!\s+(?:of|for)\s+(?:text|sentence|review|message))|riconosc\w+\s+(?:de\w+\s+)?(?:immagin\w+|espression\w+|gest\w+|postur\w+))\b",
    # Text understanding (sentiment, text classifiers) lives in Dataflow Studio, not in ML Lab.
    "dataflow": r"\b(?:sentiment(?:\s+analysis)?|analisi\s+del\s+sentiment|classificator\w*\s+(?:di|dei|delle|per)\s+(?:testi|frasi|recensioni|messaggi|commenti|email)|text\s+classifier|dataflow)\b",
}


def named_kinds(text: str) -> list[str]:
    """Artifact kinds the message names with an explicit noun («il documento», «la pagina», «le slide»)."""
    text = text.split("\nDocumenti allegati:", 1)[0]
    named = [kind for kind, pattern in KIND_PATTERNS.items() if re.search(pattern, text, re.I)]
    if "dataset" in named and "spreadsheet" in named:
        if re.search(r"\b(?:in|nell[’'])\s*(?:l[’'])?editor\s+(?:di\s+)?tabelle\b", text, re.I):
            named.remove("dataset")
        elif not re.search(r"\b(?:tabell[ae]|fogli[oa]\s+di\s+calcolo|spreadsheet|sheet|excel)\b", text, re.I):
            named.remove("spreadsheet")
    if "document" in named and "dispensa" in named:
        keep = named_written_kind(text, ["document", "dispensa"])
        named = [kind for kind in named if kind not in ("document", "dispensa") or kind == keep]
    if "ml_lab" in named:
        named = [kind for kind in named if kind != "image"]
    return named


class ToolDecision(TypedDict):
    tool: str  # artifact to route to ("chat" when plain chat, below threshold or on failure)
    action: str  # chat | create | edit | ask_about
    confidence: float  # min(action confidence, artifact confidence); 0.0 when the router did not run
    top: str  # best artifact guess even when not confident enough to route
    alternatives: list[dict]  # artifact probabilities [{"tool","probability"}], best first, up to 3
    action_alternatives: list[dict]  # action probabilities, best first
    routed: bool  # False = router did not run / failed


def _chat(**overrides) -> ToolDecision:
    base: ToolDecision = {"tool": "chat", "action": "chat", "confidence": 0.0, "top": "chat", "alternatives": [], "action_alternatives": [], "routed": False}
    base.update(overrides)  # type: ignore[typeddict-item]
    return base


def fallback_tool_decision(text: str, allowed: Optional[list[str]], artifacts: list[dict]) -> ToolDecision:
    """Keep explicit artifact requests usable without an external routing model."""
    text = text.split("\nDocumenti allegati:", 1)[0]
    if re.search(r"\b(?:come\s+(?:posso|si|faccio\s+a)|come\s+(?:creare|generare|modificare)|spiegami|how\s+(?:to|can|do)|what\s+is)\b", text, re.I):
        return _chat()
    if re.search(r"\b(?:non|senza|don't|do not)\s+(?:\w+\s+){0,2}(?:crea\w*|genera\w*|modifica\w*|voglio|vorrei|want|create|generate|edit)\b", text, re.I):
        return _chat()
    if re.search(r"\b(?:solo\s+(?:il\s+)?codice|soltanto\s+(?:il\s+)?codice|code\s+only|only\s+(?:the\s+)?code)\b", text, re.I):
        return _chat()
    available = set(allowed) if allowed is not None else ARTIFACT_VALUES
    spreadsheet_request = (
        "spreadsheet" in available
        and DIRECT_SPREADSHEET_REQUEST.search(text)
        and named_kinds(DOCUMENT_AS_REFERENCE.sub("", text)) == ["spreadsheet"]
    )
    create = spreadsheet_request or re.search(r"\b(?:crea|creami|creare|genera|generami|generare|prepara|preparami|realizza|realizzami|costruisci|fammi|fai|scrivi|scrivimi|scriveremi|redigi|metti|mettimi|trasforma|salva|create|build|generate|make|write)\b", text, re.I)
    edit = re.search(r"\b(?:modifica\w*|cambia\w*|aggiung\w*|rimuov\w*|togli\w*|rendi\w*|rendila|rendilo|corregg\w*|sostituisc\w*|edit|change|add|remove|fix|update)\b", text, re.I)
    if not create and not edit:
        return _chat()
    named = ["spreadsheet"] if spreadsheet_request else named_kinds(text)
    # Multiple materials and disallowed tools require the semantic router; don't guess.
    if len(named) > 1 or named and named[0] not in available:
        return _chat()
    referents = [a["type"] for a in artifacts if a.get("type") in available and a.get("type") != "calendar"]
    artifact = named[0] if named else referents[-1] if edit and referents else None
    if not artifact:
        return _chat()
    action = "edit" if edit and artifact in referents and not create else "create"
    return {**_chat(), "tool": artifact, "action": action, "top": artifact,
            "confidence": 1.0, "routed": True, "alternatives": [{"tool": artifact, "probability": 1.0}]}


def build_evidence(text: str, artifacts: list[dict], recent: list[dict]) -> str:
    """Shared input: existing artifacts (oldest→newest), the last turns, then the message to classify."""
    lines = ["ARTIFACTS ALREADY IN THIS CHAT (oldest first; the last one is the most recent):"]
    if artifacts:
        for a in artifacts[-8:]:
            detail = f" — {str(a.get('detail'))[:120]}" if a.get("detail") else ""
            lines.append(f"- {a.get('type')}{detail}")
    else:
        lines.append("- (none)")
    lines.append("\nRECENT TURNS:")
    for m in recent[-4:]:
        content = (m.get("content") or "").replace("\n", " ").strip()
        lines.append(f"{str(m.get('role', 'user')).upper()}: {content[:CLIP]}")
    lines.append(f"\nLAST USER MESSAGE: {text.strip()[:1500]}")
    return "\n".join(lines)


def _probabilities(answer: dict, allowed: set[str]) -> list[dict]:
    return sorted(
        (
            {"tool": p.get("value"), "probability": round(float(p.get("probability") or 0.0), 3)}
            for p in answer.get("probabilities") or []
            if p.get("value") in allowed
        ),
        key=lambda a: a["probability"],
        reverse=True,
    )


async def decide_tool(
    text: str,
    allowed: Optional[list[str]] = None,
    artifacts: Optional[list[dict]] = None,
    recent: Optional[list[dict]] = None,
) -> ToolDecision:
    text = (text or "").strip()
    if re.search(r"\b(?:solo\s+(?:il\s+)?codice|soltanto\s+(?:il\s+)?codice|code\s+only|only\s+(?:the\s+)?code)\b", text, re.I):
        return _chat()
    # An explicit mode request must work even when the Decisions API is unavailable.
    if (not allowed or "deep_research" in allowed) and is_deep_research_request(text):
        return {**_chat(), "tool": "deep_research", "action": "create", "top": "deep_research",
                "confidence": 1.0, "routed": True,
                "alternatives": [{"tool": "deep_research", "probability": 1.0}]}
    fallback = fallback_tool_decision(text, allowed, artifacts or [])
    if fallback["tool"] == "spreadsheet" and DIRECT_SPREADSHEET_REQUEST.search(text):
        return fallback
    if len(text) < MIN_TEXT_LENGTH or not settings.OPENAI_API_KEY:
        return fallback

    artifacts = [a for a in (artifacts or []) if a.get("type") in ARTIFACT_VALUES]
    if allowed and "calendar" in allowed and not any(a["type"] == "calendar" for a in artifacts):
        # The calendar is always there to be edited, even in a brand-new chat.
        artifacts = [{"type": "calendar", "detail": "calendario del docente (sempre disponibile)"}, *artifacts]
    existing = {a["type"] for a in artifacts}
    allowed_set = (set(allowed) if allowed else set(ARTIFACT_VALUES)) | {"none"}
    allowed_set.discard("chat")
    artifact_choices = [a for a in ARTIFACTS if a["value"] in allowed_set]
    # Without any existing artifact there is nothing to edit or ask about.
    action_choices = [a for a in ACTIONS if artifacts or a["value"] in ("chat", "create")]

    payload = {
        "model": settings.OPENAI_DECISIONS_MODEL,
        "input": build_evidence(text, artifacts, recent or []),
        "questions": [
            {"type": "choice", "name": "action", "instructions": ACTION_INSTRUCTIONS, "choices": action_choices},
            {"type": "choice", "name": "artifact", "instructions": ARTIFACT_INSTRUCTIONS, "choices": artifact_choices},
        ],
    }
    try:
        async with httpx.AsyncClient(timeout=REQUEST_TIMEOUT_S) as client:
            resp = await client.post(
                DECISIONS_URL,
                headers={"Authorization": f"Bearer {settings.OPENAI_API_KEY}"},
                json=payload,
            )
        if resp.status_code >= 400:
            logger.warning("Decisions API error %s: %s", resp.status_code, resp.text[:300])
            return fallback
        answers = {a.get("name"): a for a in resp.json().get("answers", []) if a.get("type") == "choice"}
    except (httpx.HTTPError, ValueError) as exc:
        logger.warning("Decisions API tool routing failed: %s", exc)
        return fallback

    act, art = answers.get("action"), answers.get("artifact")
    if not act or not art:
        return fallback
    action = act.get("choice") or "chat"
    artifact = art.get("choice") or "none"
    act_conf, art_conf = float(act.get("confidence") or 0.0), float(art.get("confidence") or 0.0)
    art_probs = {p["tool"]: p["probability"] for p in _probabilities(art, allowed_set)}
    act_probs = {p["tool"]: p["probability"] for p in _probabilities(act, {c["value"] for c in action_choices})}
    # «Documento» and «dispensa» are two shapes of one clear intent (a written document): the model often splits
    # its probability between them and neither alone passes the threshold. Judge them together; the noun the
    # user wrote decides which one.
    family = [kind for kind in WRITTEN_DOCUMENT_KINDS if kind in allowed_set]
    family_p = sum(art_probs.get(kind, 0.0) for kind in family)
    if family and artifact in (*family, "none") and family_p >= MIN_CONFIDENCE and family_p > art_probs.get("none", 0.0):
        artifact = named_written_kind(text, family) or max(family, key=lambda kind: art_probs.get(kind, 0.0))
        art_conf = max(art_conf, family_p)
    # Editing/asking is anchored on what already exists: if the model is sure of the action but unsure
    # which artifact, the most recent one is the natural referent ("rendila più colorata").
    # The always-present calendar is never an implicit referent: only an explicit calendar request targets it.
    referents = [a for a in artifacts if a["type"] != "calendar"]
    anchored = action in ("edit", "ask_about") and act_conf >= MIN_CONFIDENCE and art_conf < MIN_CONFIDENCE and bool(referents)
    if anchored:
        artifact, art_conf = referents[-1]["type"], act_conf
    if action in ("edit", "ask_about"):
        # The noun the user wrote beats the model's guess: «modifica il documento» never edits the page made earlier.
        named_existing = [a["type"] for a in referents if a["type"] in named_kinds(text)]
        if named_existing and artifact not in named_existing:
            artifact, art_conf = named_existing[-1], max(art_conf, act_conf)
    if artifact in HANDOFF_IDS and artifact != "presentation" and artifact not in existing and action in ("create", "edit"):
        # A platform section has nothing in this chat to edit: "edit" ("mettilo in un documento") also means create there.
        action, act_conf = "create", max(act_conf, act_probs.get("create", 0.0) + act_probs.get("edit", 0.0))
    confidence = round(min(act_conf, art_conf), 3)
    alternatives = _probabilities(art, allowed_set)[:3]
    action_alternatives = [{"tool": a["tool"], "probability": a["probability"]} for a in _probabilities(act, {c["value"] for c in action_choices})]
    info = {"top": artifact, "alternatives": alternatives, "action_alternatives": action_alternatives, "confidence": confidence, "routed": True}

    if confidence < MIN_CONFIDENCE or action == "chat":
        if fallback["routed"]:
            return fallback
        return _chat(action="chat", **info)

    if artifact in HANDOFF_IDS and artifact != "presentation" and not (action == "edit" and artifact in existing) and action != "create":
        # Platform sections live outside the chat: questions about them are plain chat (the history carries the card).
        return _chat(action="chat", **info)
    if action in ("edit", "ask_about"):
        if artifact not in existing:
            # The named artifact does not exist. When the user wrote its noun («il documento») it is not a vague
            # follow-up of an older, different artifact: it is something new. Otherwise the newest artifact is meant.
            if artifact in named_kinds(text):
                if action == "ask_about":
                    return _chat(action="chat", **info)
                action = "create"
            elif referents:
                artifact = referents[-1]["type"]
            elif action == "edit":
                action = "create"
            else:
                return _chat(action="chat", **info)
    if artifact == "calendar" and action == "create":
        action = "edit"  # adding events is an edit of the (always existing) calendar
    if artifact == "none":
        return _chat(action="chat", **info)
    return {**_chat(**info), "tool": artifact, "action": action}  # type: ignore[return-value]


def is_deep_research_request(text: str) -> bool:
    if re.search(r"\b(?:non|senza|no|without|don't|do not)\s+(?:(?:voglio|vorrei|fare|una|la|a|the|want|use|need)\s+){0,3}(?:deep[\s-]*research|ricerca\s+approfondita)", text, re.I):
        return False
    if re.search(r"(?:cos[’']?è|cosa (?:significa|vuol dire)|what is|come (?:funziona|si usa))\s+(?:(?:la|una|the|a)\s+)?(?:deep[\s-]*research|ricerca\s+approfondita)", text, re.I):
        return False
    artifact = re.search(r"\b(?:deep[\s-]*research|ricerca\s+approfondita)\b", text, re.I)
    action = re.search(r"\b(?:voglio|vorrei|fai|fammi|esegui|avvia|crea|creami|prepara|conduci|svolgi|effettua|puoi|potresti|want|need|run|start|do|conduct)\b", text, re.I)
    command = re.match(r"^\s*(?:(?:una|la|a|the|modalità)\s+)?(?:deep[\s-]*research|ricerca\s+approfondita)\b", text, re.I)
    return bool(artifact and (action or command))
