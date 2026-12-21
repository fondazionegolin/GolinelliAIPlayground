"""Per-feature model assignment («roles»), editable by the admin without a deploy.

Every place of the platform that used to hard-code a model asks ``model_for("<role>")`` instead. The default of a role is
the value the code used before this registry existed; an admin override (table ``ai_model_roles``) replaces it. Roles
backed by a ``settings`` attribute are applied by updating that attribute, so code that already reads ``settings.X``
at call time follows automatically. Overrides are re-read every 30 s so every API worker converges.
"""
from __future__ import annotations

import asyncio
import logging
from dataclasses import dataclass, field
from typing import Optional

from sqlalchemy import delete, select

from app.core.config import settings
from app.core.database import AsyncSessionLocal

logger = logging.getLogger(__name__)
REFRESH_SECONDS = 30
ELEVEN_TTS_MODELS = ("eleven_multilingual_v2", "eleven_flash_v2_5", "eleven_turbo_v2_5")


@dataclass(frozen=True)
class Role:
    id: str
    group: str  # chat | vision | image | voice | video
    label: str
    description: str
    kind: str
    default: tuple[str, str]
    providers: tuple[str, ...] = ()  # allowed providers; empty = any
    provider_attr: Optional[str] = None  # settings attribute mirrored from the override
    model_attr: Optional[str] = None
    where: tuple[str, ...] = field(default_factory=tuple)
    fallback_role: str | None = None
    model_ids: tuple[str, ...] = ()
    model_prefix: str = ""

    def accepts(self, provider: str, kind: str, model_id: str) -> bool:
        return (kind == self.kind and (not self.providers or provider in self.providers)
                and (not self.model_ids or model_id in self.model_ids)
                and model_id.startswith(self.model_prefix))


ROLES: dict[str, Role] = {r.id: r for r in [
    Role("podcast.script", "voice", "Copione podcast", "Riassunti audio e podcast dal chatbot docente.", "text",
         (settings.DEFAULT_LLM_PROVIDER, settings.DEFAULT_LLM_MODEL), where=("Chatbot docente",)),
    Role("chat.voice", "voice", "Risposte nelle chiamate vocali",
         "Modello che scrive le risposte parlate nelle chiamate con l'assistente (Voce live). Conta la velocità: "
         "gpt-oss-120b su OpenRouter viene servito da Groq o Cerebras e risponde in meno di un secondo.", "text",
         ("openrouter", "openai/gpt-oss-120b"), where=("Supporto Docente",)),
    Role("chat.default", "chat", "Chatbot predefinito",
         "Modello di partenza di chat di sessione, chatbot docente, agenti e classificazione delle intenzioni.", "text",
         (settings.DEFAULT_LLM_PROVIDER, settings.DEFAULT_LLM_MODEL), provider_attr="DEFAULT_LLM_PROVIDER", model_attr="DEFAULT_LLM_MODEL",
         where=("Chat di sessione", "Chatbot docente", "Agente docente")),
    Role("chat.fast", "chat", "Assistente veloce", "Risposte rapide ed economiche: tutor dei Notebook, Turing, controlli di formato.", "text",
         ("anthropic", "claude-haiku-4-5-20251001"), where=("Notebook", "Esperimenti Turing")),
    Role("teacherbot.prompt", "chat", "Teacherbot · ottimizzazione prompt", "Riscrive il system prompt dei teacherbot secondo i principi di prompt design.", "text",
         ("anthropic", "claude-sonnet-5-5"), where=("Teacherbot",)),
    Role("chat.light", "chat", "Elaborazioni leggere", "Ricerca nei documenti (RAG), riformulazione di query, agente di matematica.", "text",
         ("openai", "gpt-4o-mini"), providers=("openai",), where=("RAG", "Agente di matematica")),
    Role("chat.router", "chat", "Riconoscimento dell'intento", "Decide se un messaggio chiede di modificare, generare o analizzare un'immagine (chiamata breve a ogni messaggio ambiguo).", "text",
         ("openai", "gpt-4o-mini"), providers=("openai",), where=("Chat docente", "Chat studente", "Teacherbot")),
    Role("desktop.assistant", "chat", "Assistente del desktop", "Interazioni di interfaccia del desktop (chiamata diretta all'SDK Anthropic).", "text",
         ("anthropic", "claude-haiku-4-5-20251001"), providers=("anthropic",), where=("Desktop",)),
    Role("codegen.tools", "chat", "Generazione con strumenti", "Generazioni che usano tool-calling (SDK Anthropic): modelli e contenuti strutturati.", "text",
         ("anthropic", "claude-sonnet-4-6"), providers=("anthropic",), where=("Generazione contenuti",)),
    Role("coding.teacher", "chat", "Vibe Lab · architetto (docenti)", "Progetta il piano e il contratto dei file, scrive le specifiche e interviene sulle riparazioni difficili. Serve un modello forte nel ragionamento.", "text",
         (settings.CODING_LLM_PROVIDER, settings.CODING_LLM_MODEL), provider_attr="CODING_LLM_PROVIDER", model_attr="CODING_LLM_MODEL", where=("Vibe Lab",)),
    Role("coding.student", "chat", "Vibe Lab · architetto (studenti)", "Come l'architetto docenti, per i progetti degli studenti (pagato dal fondo studenti).", "text",
         ("deepseek", "deepseek-v4-pro"), where=("Vibe Lab",)),
    Role("coding.notebook", "chat", "Notebook · scrittore di codice", "Scrive e corregge il codice dei notebook p5.js e Python (docenti e studenti): ogni proposta viene eseguita nel browser e riparata in più giri, quindi conta la velocità. Scegli un modello rapido e preciso nel codice (owner 2026-12-15: GLM-5.3; DeepSeek V4 Flash rifiutato per qualità).", "text",
         ("openrouter", "z-ai/glm-5.3"), where=("Coding Lab · Notebook",)),
    Role("coding.notebook.architect", "chat", "Notebook · architetto", "Scrive il piano (specifica + checklist) per i notebook nuovi o le richieste ampie e prende in mano il secondo giro di riparazione quando lo scrittore non ce l'ha fatta. Serve un modello forte nel ragionamento.", "text",
         ("deepseek", "deepseek-v4-pro"), where=("Coding Lab · Notebook",)),
    Role("coding.notebook.review", "chat", "Notebook · revisore del codice", "Rilegge il diff dell'agente dei notebook quando la modifica è ampia, usa la webcam o ha problemi rilevati (le modifiche piccole sono verificate solo eseguendole nel browser).", "text",
         ("deepseek", "deepseek-v4-pro"), where=("Coding Lab · Notebook",)),
    Role("coding.critic", "chat", "Vibe Lab · revisore e QA", "Guarda gli screenshot dell'app (mobile e desktop), giudica estetica, layout e completezza rispetto al brief e scrive i test di accettazione. Serve un modello con visione, di una famiglia diversa dagli scrittori.", "text",
         ("anthropic", "claude-sonnet-5-5"), where=("Vibe Lab",)),
    Role("coding.writer", "chat", "Vibe Lab · scrittori di codice", "Agenti che scrivono i file in parallelo seguendo il contratto dell'architetto, compilano e si autocorreggono; applicano anche le modifiche e i fix. Scegli un modello economico, veloce e preciso nel codice.", "text",
         ("openrouter", "z-ai/glm-5.3"), where=("Vibe Lab",)),
    Role("agentic.architect", "chat", "Dataflow Studio · architetto", "Assistente che progetta i workflow del Dataflow Studio a partire da un'intenzione (serve un modello capace).", "text",
         ("anthropic", "claude-sonnet-4-6"), where=("Dataflow Studio",)),
    Role("agentic.reviewer", "chat", "Dataflow Studio · revisore", "Assistente che rivede i workflow costruiti dall'architetto (chiamate brevi e veloci).", "text",
         ("anthropic", "claude-haiku-4-5-20251001"), where=("Dataflow Studio",)),
    Role("presentations.outline", "chat", "Presentation Studio · scaletta", "Scrive e rivede la scaletta slide per slide (contenuti e layout) prima dell'impaginazione.", "text",
         ("anthropic", "claude-sonnet-5-5"), where=("Documenti",)),
    Role("documents.outline", "chat", "Documenti · struttura", "Prepara la scaletta dei documenti creati a partire da un brief.", "text",
         ("anthropic", "claude-haiku-4-5-20251001"), fallback_role="chat.fast", where=("Documenti", "Supporto Docente")),
    Role("documents.writer", "chat", "Documenti · scrittura e revisione", "Scrive le sezioni dei nuovi documenti e assiste nella modifica e nell'analisi di un testo.", "text",
         (settings.DEFAULT_LLM_PROVIDER, settings.DEFAULT_LLM_MODEL), fallback_role="chat.default", where=("Documenti", "Supporto Docente")),
    Role("class.live_interaction", "chat", "Live Interaction · quiz e slide", "Completa una slide interattiva o genera una sequenza di domande da un argomento o da un documento.", "text",
         (settings.DEFAULT_LLM_PROVIDER, settings.DEFAULT_LLM_MODEL), fallback_role="chat.default", where=("Live Interaction",)),
    Role("class.writing_prompt", "chat", "Compiti · traccia di scrittura", "Aiuta il docente a formulare e rivedere la traccia di un compito di scrittura.", "text",
         (settings.DEFAULT_LLM_PROVIDER, settings.DEFAULT_LLM_MODEL), fallback_role="chat.default", where=("Compiti",)),
    Role("class.insights", "chat", "Analisi delle interazioni di classe", "Esamina le interazioni degli studenti quando il docente richiede un'analisi della sessione.", "text",
         (settings.DEFAULT_LLM_PROVIDER, settings.DEFAULT_LLM_MODEL), fallback_role="chat.default", where=("Analisi di classe",)),
    Role("teacher.protocol", "chat", "Supporto Docente · protocollo didattico", "Propone il piano di lavoro e prepara o rivede i materiali di testo del protocollo didattico.", "text",
         (settings.DEFAULT_LLM_PROVIDER, settings.DEFAULT_LLM_MODEL), fallback_role="chat.default", where=("Supporto Docente",)),
    Role("presentations.critic", "vision", "Presentazioni · revisore visivo", "Guarda gli screenshot delle slide modificate dall'assistente (sovrapposizioni, testo che esce, gerarchia, coerenza di stile) e indica cosa correggere nel giro successivo. Serve un modello con visione.", "text",
         ("anthropic", "claude-sonnet-5-5"), providers=("openai", "anthropic"), where=("Documenti",)),
    Role("vision", "vision", "Analisi di immagini e documenti", "Descrizione di immagini, lettura di pagine di PDF, revisione visiva delle anteprime.", "text",
         ("openai", "gpt-4o"), providers=("openai",), where=("Documenti", "Vibe Lab", "Chatbot docente")),
    Role("vision.tutor", "vision", "Comprensione visuale · tutor", "Dialogo del tutor visuale: capisce la richiesta, pianifica, scrive la risposta e i widget del Laboratorio.", "text",
         ("anthropic", "claude-sonnet-5-5"), providers=("openai", "anthropic"), where=("Comprensione visuale",)),
    Role("vision.director", "vision", "Comprensione visuale · regia dei disegni", "Compone i disegni e le dimostrazioni visive sulla lavagna: serve un modello forte nel ragionamento spaziale.", "text",
         ("anthropic", "claude-opus-5-5"), providers=("openai", "anthropic"), where=("Comprensione visuale",)),
    Role("vision.grounding", "vision", "Comprensione visuale · localizzazione", "Legge l'immagine e ne localizza regioni e testi con precisione (inventario del tutor visuale). Scegli un modello forte nel grounding.", "text",
         ("anthropic", "claude-haiku-5-5"), providers=("openai", "anthropic"), where=("Comprensione visuale",)),
    Role("vision.canvas", "vision", "Canvas intelligente", "Legge l'intera lavagna (immagini, forme, note, modifiche recenti) e risponde creando o modificando elementi grafici.", "text",
         ("anthropic", "claude-sonnet-5-5"), providers=("openai", "anthropic"), where=("Canvas intelligente",)),
    Role("vision.motion", "vision", "Canvas intelligente · motion graphics", "Regista delle animazioni scientifiche (chimica, fisica, astronomia, biochimica): compone la scena animata da una descrizione.", "text",
         ("anthropic", "claude-opus-5-5"), providers=("openai", "anthropic"), where=("Canvas intelligente",)),
    Role("vision.game", "vision", "Canvas intelligente · mini giochi", "Progetta il modello esatto del gioco (regole, formule, convenzioni di disegno, invarianti, scenari) e scrive la pagina HTML/JS autonoma con il contratto di test; corregge i difetti trovati dal robot e dal revisore. Serve un modello forte nel ragionamento e nel codice.", "text",
         ("openai", "gpt-6.1-terra"), providers=("openai", "anthropic", "openrouter", "deepseek"), where=("Canvas intelligente",)),
    Role("vision.game_critic", "vision", "Canvas intelligente · revisore dei mini giochi", "Guarda gli screenshot degli scenari giocati dal robot con progetto e codice: verifica che ciò che è disegnato sia vero (fisica, logica, probabilità), giocabile e chiaro. Serve un modello con visione, di una famiglia diversa dallo scrittore.", "text",
         ("anthropic", "claude-sonnet-5-5"), providers=("openai", "anthropic"), where=("Canvas intelligente",)),
    Role("vision.critic", "vision", "Comprensione visuale · revisore grafico", "Revisione dei disegni del tutor visuale: se fanno davvero capire, leggibilità, allineamenti, sobrietà.", "text",
         ("anthropic", "claude-sonnet-5-5"), providers=("openai", "anthropic"), where=("Comprensione visuale",)),
    Role("image.generation", "image", "Generazione di immagini", "Generatore di immagini di piattaforma (anche nei flussi agentici).", "image",
         ("openai", settings.OPENAI_IMAGE_MODEL), providers=("openai", "openrouter"), model_attr="OPENAI_IMAGE_MODEL", where=("Immagini AI", "Flussi agentici")),
    Role("video.script", "video", "Sceneggiatura e nuove scene", "Scrive la sceneggiatura, le inquadrature e i prompt per le clip.", "text",
         (settings.DEFAULT_LLM_PROVIDER, settings.DEFAULT_LLM_MODEL), fallback_role="chat.default", where=("Video Studio",)),
    Role("video.storyboard", "video", "Immagini dello storyboard", "Crea le immagini di partenza e i riferimenti visivi dei soggetti. Richiede GPT Image con modifica da immagini di riferimento.", "image",
         ("openai", "gpt-image-2-2026-04-21"), fallback_role="image.generation", providers=("openai",), model_prefix="gpt-image-", where=("Video Studio",)),
    Role("video.review", "video", "Revisione di immagini e clip", "Controlla i fotogrammi dello storyboard e segnala eventuali difetti delle clip generate.", "text",
         ("anthropic", "claude-sonnet-5-5"), fallback_role="vision.critic", providers=("openai", "anthropic"), where=("Video Studio",)),
    Role("video.narration", "video", "Voce narrante", "Sintetizza la narrazione delle singole scene con la voce scelta dal docente.", "tts",
         ("elevenlabs", settings.VIDEO_STUDIO_TTS_MODEL), providers=("elevenlabs",), model_ids=ELEVEN_TTS_MODELS,
         model_attr="VIDEO_STUDIO_TTS_MODEL", where=("Video Studio",)),
    Role("audio.tts", "voice", "Sintesi vocale e podcast", "Modello di sintesi iniziale in Audio Lab e modello usato per leggere i podcast.", "tts",
         ("elevenlabs", settings.ELEVENLABS_TTS_MODEL), providers=("elevenlabs",), model_ids=ELEVEN_TTS_MODELS,
         model_attr="ELEVENLABS_TTS_MODEL", where=("Audio Lab", "Podcast")),
    Role("audio.live_tts", "voice", "Voce interattiva", "Modello ElevenLabs preferito per le risposte vocali con sincronizzazione del labiale. La lingua determina le alternative disponibili.", "tts",
         ("elevenlabs", "eleven_flash_v2_5"), providers=("elevenlabs",), model_ids=ELEVEN_TTS_MODELS, where=("Supporto Docente", "Teacherbot", "Tutor AI")),
    Role("audio.recording_tts", "voice", "Lettura di trascrizioni e appunti", "Modello ElevenLabs preferito per leggere trascrizioni e generare l'audio degli appunti.", "tts",
         ("elevenlabs", "eleven_multilingual_v2"), providers=("elevenlabs",), where=("Registrazioni",)),
    Role("audio.transcribe", "voice", "Trascrizione audio e testi cantati", "Modello Scribe per la trascrizione di file in Audio Lab e per leggere i testi dei brani nel player.", "transcribe",
         ("elevenlabs", "scribe_v2"), providers=("elevenlabs",), model_ids=("scribe_v2", "scribe_v3"), where=("Audio Lab", "Player musicale")),
    Role("audio.music", "voice", "Generazione musicale", "Brani dell'Audio Lab e «Crea musica» nel player della navbar. ElevenLabs Music fatturato al minuto; Google Lyria (OpenRouter) e ACE-Step open source (Runware, sperimentale e molto economico) a brano.", "music",
         ("elevenlabs", "music_v1"), providers=("elevenlabs", "openrouter", "runware"), where=("Audio Lab", "Player musicale")),
    Role("audio.lyrics", "voice", "Scrittura dei testi delle canzoni", "Scrive e rivede il testo di un brano prima della generazione musicale.", "text",
         ("anthropic", "claude-haiku-4-5-20251001"), fallback_role="chat.fast", where=("Audio Lab", "Player musicale")),
    Role("realtime.voice", "voice", "Voce in tempo reale · interrogazione", "Chatbot vocale dell'interrogazione (WebRTC).", "realtime",
         ("openai", settings.OPENAI_REALTIME_MODEL), providers=("openai",), model_attr="OPENAI_REALTIME_MODEL", where=("Interrogazione vocale",)),
    Role("realtime.inquiry", "voice", "Voce in tempo reale · indagine", "Intervista agli NPC nella modalità indagine dei teacherbot.", "realtime",
         ("openai", settings.OPENAI_REALTIME_INQUIRY_MODEL), providers=("openai",), model_attr="OPENAI_REALTIME_INQUIRY_MODEL", where=("Teacherbot",)),
    Role("realtime.transcribe", "voice", "Trascrizione in tempo reale", "Trascrizione del parlato durante le sessioni vocali.", "transcribe",
         ("openai", settings.OPENAI_REALTIME_TRANSCRIBE_MODEL), providers=("openai",), model_attr="OPENAI_REALTIME_TRANSCRIBE_MODEL",
         model_ids=("whisper-1", "gpt-4o-transcribe", "gpt-4o-mini-transcribe"), where=("Interrogazione vocale",)),
    Role("stt.whisper", "voice", "Dettatura e trascrizione di file", "Trascrizione di registrazioni audio caricate e dettatura vocale.", "transcribe",
         ("openai", "whisper-1"), providers=("openai",),
         model_ids=("whisper-1", "gpt-4o-transcribe", "gpt-4o-mini-transcribe"), where=("Dettatura", "Teacherbot")),
]}

# Not editable here: changing them needs a data migration or a code path of their own.
FIXED_MODELS = [
    {"label": "Embedding documenti", "model": settings.EMBEDDING_MODEL, "reason": "Cambiarlo richiede di rigenerare tutti gli indici dei documenti."},
    {"label": "Modelli 3D", "model": "Meshy (text/image-to-3D)", "reason": "Servizio a crediti Meshy, scelto nell'editor 3D."},
    {"label": "Selettore Gemini", "model": "gemini-3.8-flash", "reason": "Voce del selettore modelli, attiva solo con la chiave Gemini."},
    {"label": "Lavagna intelligente · dettatura live", "model": "gpt-live-transcribe", "reason": "Usa il protocollo di trascrizione con parole chiave e invio dei turni in streaming."},
    {"label": "Instradamento del Supporto Docente", "model": settings.OPENAI_DECISIONS_MODEL, "reason": "Modello configurato per l'API OpenAI Decisions, usata anche per le scene della mascotte."},
    {"label": "Audio Lab · dialoghi", "model": "eleven_v3", "reason": "Modello dell'API ElevenLabs per dialoghi con più voci."},
    {"label": "Audio Lab · effetti sonori", "model": "eleven_text_to_sound_v2", "reason": "Modello dell'API ElevenLabs per generare effetti sonori."},
    {"label": "Audio Lab · cambio voce", "model": "eleven_multilingual_sts_v2", "reason": "Predefinito per il cambio voce. Audio Lab accetta i modelli di conversione disponibili nell'account ElevenLabs."},
]

_overrides: dict[str, tuple[str, str]] = {}


def role_ids() -> list[str]:
    return list(ROLES)


def default_of(role: str) -> tuple[str, str]:
    definition = ROLES[role]
    if definition.fallback_role:
        provider, model = pair_for(definition.fallback_role)
        if definition.accepts(provider, definition.kind, model):
            return provider, model
    return definition.default


def pair_for(role: str) -> tuple[str, str]:
    """(provider, model) currently assigned to ``role``."""
    return _overrides.get(role) or default_of(role)


def provider_for(role: str) -> str:
    return pair_for(role)[0]


def model_for(role: str) -> str:
    return pair_for(role)[1]


def image_provider() -> str:
    """Billing provider of the platform image generator (an OpenRouter slug carries its vendor: `google/…`)."""
    return "openrouter" if "/" in (settings.OPENAI_IMAGE_MODEL or "") else "openai"


def openai_image_model() -> str:
    """gpt-image model for features that need OpenAI-only options (quality tiers, multi-image edits):
    the platform choice when it is an OpenAI model, else the shipped OpenAI default."""
    model = settings.OPENAI_IMAGE_MODEL or ""
    return model if "/" not in model else ROLES["image.generation"].default[1]


def is_overridden(role: str) -> bool:
    return role in _overrides


def _mirror_to_settings(role: Role) -> None:
    provider, model = pair_for(role.id)
    if role.provider_attr:
        setattr(settings, role.provider_attr, provider)
    if role.model_attr:
        setattr(settings, role.model_attr, model)


def set_local(role: str, provider: str, model: str) -> None:
    _overrides[role] = (provider, model)
    _mirror_to_settings(ROLES[role])


def clear_local(role: str) -> None:
    _overrides.pop(role, None)
    _mirror_to_settings(ROLES[role])


async def load_overrides() -> None:
    """Sync the in-memory assignment with the database (startup and periodic refresh)."""
    async with AsyncSessionLocal() as db:
        from app.models.ai_model import AIModelRole
        rows = {row.role: (row.provider, row.model_id) for row in (await db.execute(select(AIModelRole))).scalars().all() if row.role in ROLES}
    for role_id in ROLES:
        if role_id in rows:
            if _overrides.get(role_id) != rows[role_id]:
                set_local(role_id, *rows[role_id])
        elif role_id in _overrides:
            clear_local(role_id)


async def save_override(role: str, provider: str, model: str, admin: str) -> None:
    from app.models.ai_model import AIModelRole
    async with AsyncSessionLocal() as db:
        row = await db.get(AIModelRole, role)
        if row:
            row.provider, row.model_id, row.updated_by = provider, model, admin
        else:
            db.add(AIModelRole(role=role, provider=provider, model_id=model, updated_by=admin))
        await db.commit()
    set_local(role, provider, model)


async def reset_override(role: str) -> None:
    from app.models.ai_model import AIModelRole
    async with AsyncSessionLocal() as db:
        await db.execute(delete(AIModelRole).where(AIModelRole.role == role))
        await db.commit()
    clear_local(role)


async def refresh_loop() -> None:
    while True:
        try:
            await load_overrides()
            from app.services import model_selection
            await model_selection.refresh_cache()
        except Exception:
            logger.warning("Model roles refresh failed", exc_info=True)
        await asyncio.sleep(REFRESH_SECONDS)
