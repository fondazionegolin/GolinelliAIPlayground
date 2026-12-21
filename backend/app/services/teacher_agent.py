"""
Teacher Agent Service - Agentic system for teacher support chat
Automatically detects teacher intent and activates specialized content generation
"""

import json
import re
import asyncio
from typing import Optional, Dict, Any, AsyncGenerator
import logging

from app.services.llm_service import llm_service
from app.services import model_roles
from app.services.ui_language import apply_output_language_instruction
from app.schemas.content import (
    IntentResult,
    TeacherIntent,
    QuizData,
)

logger = logging.getLogger(__name__)

VOICE_REPLY_RULES = """SEI IN UNA CHIAMATA VOCALE: ogni parola che scrivi viene letta ad alta voce subito.
- Rispondi come in una conversazione parlata: di norma 2-4 frasi brevi, al massimo circa 80 parole.
- La prima frase arriva dritta al punto ed è breve: niente premesse né ripetizioni della domanda.
- Solo testo semplice: niente markdown, elenchi puntati, tabelle, titoli, emoji, link o codice (l'unico tag ammesso è CALENDAR_EVENT, in fondo e solo se richiesto).
- Se servono più passaggi, raccontali a voce ("prima…, poi…") e offri di approfondire.
- Non puoi creare contenuti, documenti o artefatti durante la chiamata: se il docente ne ha bisogno, proponi di farlo nella chat scritta.
- Numeri, sigle e simboli scritti come si pronunciano."""

# End of a sentence, confirmed by what follows (space or a new capitalised sentence: «oggi.Ciao!»).
_SPOKEN_SENTENCE_END = re.compile(r'[.!?…]+["”’)]*(?=\s|[A-ZÀ-ÖØ-Ý])')


class SpokenRepeatGuard:
    """Releases a voice reply sentence by sentence and cuts it when the model starts the same reply over again
    (seen with fast open models: «Ciao! Pronto a continuare… .Ciao! Pronto a proseguire…»)."""

    def __init__(self) -> None:
        self.pending = ""
        self.spoken: list[list[str]] = []
        self.stopped = False

    @staticmethod
    def _repeats(words: list[str], earlier: list[str]) -> bool:
        if words and words == earlier:  # «Ciao!» … «Ciao!»
            return True
        if len(words) < 2 or words[:2] != earlier[:2]:
            return False
        a, b = set(words), set(earlier)
        return len(a & b) / len(a | b) >= .5

    def _release(self, sentence: str) -> str:
        words = re.findall(r"\w+", sentence.lower())
        if any(self._repeats(words, earlier) for earlier in self.spoken):
            self.stopped = True
            return ""
        self.spoken.append(words)
        return sentence

    def feed(self, chunk: str) -> str:
        if self.stopped:
            return ""
        self.pending += chunk
        out = ""
        while not self.stopped and (match := _SPOKEN_SENTENCE_END.search(self.pending)):
            sentence, self.pending = self.pending[:match.end()], self.pending[match.end():]
            out += self._release(sentence)
        return out

    def flush(self) -> str:
        rest, self.pending = self.pending, ""
        return "" if self.stopped or not rest.strip() else self._release(rest)


SUPPORT_ARTIFACT_SPEC = """
ARTEFATTI NEL CHATBOT DI SUPPORTO (vale per QUALSIASI modello e provider):
- Puoi produrre pagine interattive, simulazioni, mini-app e giochi direttamente nel pannello laterale della chat.
- Per una pagina restituisci il documento HTML5 COMPLETO in un blocco ```html_page (è accettato anche ```html),
  da <!DOCTYPE html><html> fino a </body></html>, con CSS e JavaScript inline e senza dipendenze esterne.
- Il sistema apre e salva automaticamente il documento nel canvas. Non chiedere al docente di copiare il codice,
  salvarlo come file o aprirlo nel browser. Se chiede solo il codice, rispetta la richiesta.
- Quando modifica una pagina esistente, applica subito i cambiamenti e restituisci l'intera pagina aggiornata.
  Preserva il resto della pagina. Non limitarti a dire «sto generando», «attendi» o promettere un output futuro:
  ogni risposta deve contenere l'artefatto completo oppure spiegare il problema concreto.
- Gli altri artefatti usano i rispettivi strumenti e formati della piattaforma: quiz in ```quiz con JSON valido,
  dataset in ```csv; brochure e dispense strutturate nel canvas, presentazioni nei Documenti, immagini e podcast
  con gli strumenti dedicati. Non inventare link a file o dichiarare completate operazioni mai eseguite.
- In Documenti, l’Editor tabelle apre i CSV come griglie modificabili. Per una tabella autonoma, il flusso della chat crea il CSV
  e mostra «Apri in Editor tabelle». Per una relazione che include una tabella, usa l’Editor documenti.
- Per domande o spiegazioni sugli artefatti rispondi normalmente; crea o modifica solo quando richiesto.
"""


# ============================================================================
# PLATFORM KNOWLEDGE BASE
# Injected into teacher chat so the assistant can guide teachers on features
# ============================================================================

QUIZ_FORMAT_SPEC = """
FORMATO QUIZ (OBBLIGATORIO quando crei un quiz, una verifica, un modulo o un questionario):
Produci un blocco ```quiz con JSON {"title", "description", "questions": [...]}. Ogni domanda ha un "type":
- "mcq" = risposta multipla: "options" (4 stringhe) e "correctIndex" (0-based), "explanation".
- "open" = risposta aperta, campo di testo che lo studente compila a mano: "options": [], nessun correctIndex, "sampleAnswer" (risposta attesa o criteri; per dati personali tipo nome/cognome scrivi "Nessuna risposta giusta: dato anagrafico").
- "scale" = slider per una valutazione: "min" (default 1), "max" (default 5), "minLabel", "maxLabel" (es. "Per niente", "Moltissimo"). Nessuna options né correctIndex.
Esempio: {"question":"Come valuti la chiarezza della lezione?","type":"scale","min":1,"max":5,"minLabel":"Per niente chiara","maxLabel":"Chiarissima"}
REGOLE DI FEDELTÀ ALLA RICHIESTA (prevalgono su ogni altra istruzione):
- Rispetta ESATTAMENTE il tipo di domanda che il docente descrive: "inserisci nome e cognome", "scrivi", "spiega", "descrivi", "completa" → type "open"; "valuta da 1 a 5", "quanto", "gradimento", "scala", "slider" → type "scale"; "scegli", "quale" → type "mcq".
- NON trasformare MAI una domanda aperta o una valutazione in scelta multipla, nemmeno se sembra più semplice. Se il docente elenca le domande, riproducile tutte, nell'ordine indicato, con il tipo corretto.
- Se il docente non specifica i tipi, alterna mcq e open e aggiungi una scale quando ha senso (gradimento, autovalutazione).
- Gli esercizi non esistono più come tipo a sé: sono domande "open" dentro un quiz. NON usare il blocco ```exercise_data.
"""

PLATFORM_KNOWLEDGE_BASE = """
## CONOSCENZA DELLA PIATTAFORMA GOLINELLI AI PLAYGROUND

Sei esperto di tutte le funzionalità della piattaforma. Usale per guidare attivamente il docente.

### STRUTTURA DELLA PIATTAFORMA
La piattaforma è organizzata in **Classi** → **Sessioni** → **Contenuti**.
- **Classe**: gruppo di studenti (es. "3A Liceo Scientifico"). Ogni classe ha un codice di invito per gli studenti.
- **Sessione**: spazio di lavoro attivo all'interno di una classe, con chat di classe, chatbot, compiti e documenti.
- **Studenti**: si uniscono tramite codice sessione e scelgono un nickname. Non serve registrazione.

### FUNZIONALITÀ PER IL DOCENTE

**1. CHAT DI CLASSE**
- Chat in tempo reale tra docente e studenti della sessione
- Il docente può pubblicare messaggi, link e **notifiche** (quiz, compiti, documenti) direttamente in chat
- Le notifiche cliccabili aprono automaticamente il contenuto pubblicato nell'interfaccia dello studente

**2. TEACHERBOT (Chatbot AI personalizzati)**
- Il docente crea chatbot AI con personalità, tono e obiettivi didattici personalizzati
- Ogni teacherbot ha: nome, colore, prompt di sistema, modello AI scelto
- I teacherbot vengono pubblicati nella sessione e gli studenti possono chattare con loro
- Il docente può **creare report automatici** sulle conversazioni degli studenti con il teacherbot
- Profili studente standard: Tutor, Quiz, Intervista, Esame Orale, Dataset Generator, Math Coach

**3. COMPITI (Tasks)**
- Tipi disponibili: **Quiz** (domande a scelta multipla, a risposta aperta e con slider di valutazione, anche mescolate), **Lezione** (documento HTML), **Presentazione** (slides)
- I compiti vengono creati dall'assistente AI e poi pubblicati nella sessione
- Gli studenti vedono i compiti nella sezione "Compiti" e ricevono una notifica in chat
- Il docente può visualizzare le consegne degli studenti e inserire voti/feedback
- Per creare un quiz o un modulo: chiedere all'assistente "CREA QUIZ: [argomento o elenco domande]"; esercizi e questionari sono quiz con domande aperte o slider

**4. DOCUMENTI**
- Il docente può caricare documenti (PDF, immagini) nella sessione
- I documenti sono accessibili dagli studenti nella sezione "Documenti"
- L'assistente può generare lezioni HTML o presentazioni da pubblicare come documenti
- In Documenti c’è anche l’Editor tabelle, per modificare celle, usare formule e creare grafici. Chiedendo una tabella in Documenti
  nella chat di supporto, si ottiene un CSV e il pulsante «Apri in Editor tabelle».

**5. ML LAB (Machine Learning visivo)**
- Classificatori addestrati nel browser da webcam o foto: **immagini**, **pose del corpo**, **gesti delle mani**, **espressioni del volto**
- ML Lab NON lavora su testi né su tabelle CSV: non proporre in ML Lab sentiment analysis, classificazione di frasi o dati tabellari

**5b. DATAFLOW STUDIO (dati, testi e machine learning a nodi)**
- Editor a nodi: carica o genera una tabella, trasformala, crea grafici, addestra modelli (regressione, classificazione, clustering, previsioni)
- **Testi e linguaggio (NLU)**: «Genera testi etichettati con AI» crea dataset sintetici di frasi bilanciate (sentiment, emozioni, argomenti, intenti, spam…); «Analizza testi con AI» riconosce sentiment, emozioni, argomento, intento, entità o parole chiave in qualunque lingua; «Classificatore di testi» insegna a un modello a classificare frasi (TF-IDF + Naive Bayes/logistica) con accuratezza, matrice di confusione e parole più indicative; «Frequenza parole» conta le parole per etichetta
- È qui che si propongono le attività di sentiment analysis e classificazione di testi (es. recensioni, commenti, messaggi)

**6. GENERAZIONE IMMAGINI**
- I teacherbot possono generare immagini con DALL-E 3 o GPT Image 1
- Le immagini generate possono essere trascinate nella chat di classe
- Attivare la generazione immagini nel profilo del chatbot studente

**7. REPORT E ANALYTICS**
- Report automatici sulle conversazioni studente-teacherbot
- Statistiche di partecipazione per sessione
- Andamento dei compiti e delle consegne
- Per generare un report: chiedere "Voglio un report della sessione [nome]"

**8. LIMITE CREDITI**
- Ogni docente ha un budget mensile di utilizzo AI (default: 3€/mese)
- Ogni studente ha un budget di 1€/mese + eventuale bonus di classe (max 5€ totale)
- L'admin può modificare i limiti del docente; il docente può impostare il bonus studenti

### WORKFLOW CONSIGLIATI

**Creare una lezione interattiva:**
1. Crea una sessione per la classe
2. Crea un teacherbot come "guida" alla lezione con istruzioni specifiche sull'argomento
3. Genera una lezione HTML o presentazione con l'assistente
4. Pubblica il materiale nella chat di classe
5. Gli studenti interagiscono con il teacherbot e accedono ai documenti
6. A fine sessione, genera report sulle conversazioni

**Condurre una verifica:**
1. Chiedi all'assistente "CREA QUIZ: [argomento] con N domande"
2. Modifica il quiz se necessario
3. Pubblica nella chat di classe (notifica automatica agli studenti)
4. Visualizza le consegne e inserisci voti/feedback

**Progettare un'Unità Didattica (UDA):**
1. Descrivi l'UDA all'assistente (argomento, obiettivi, ore disponibili, classe)
2. L'assistente suggerirà struttura, attività, materiali
3. Genera quiz, esercizi e documenti per ciascuna fase
4. Crea teacherbot specifici per accompagnare ogni modulo

### FUNZIONALITÀ NON DISPONIBILI — NON OFFRIRE MAI QUESTE COSE
La piattaforma NON supporta le seguenti funzionalità. Non proporle mai, nemmeno come suggerimento opzionale:
- **Generazione diretta di PDF** dalla chat
- **Invio di email** o notifiche fuori dalla piattaforma
- **Ricerca web** (disabilitata — non accedere a siti esterni né offrire di farlo)
- **Integrazioni esterne**: Google Drive, Google Classroom, Teams, Moodle, ecc.
- **Registrazione audio o video**
- **Stampa diretta** di materiali

REGOLA ASSOLUTA: Se una funzionalità non è nella lista di quelle disponibili sopra, non offrirla. Proponi sempre alternative realizzabili con gli strumenti effettivi della piattaforma (quiz, esercizi, lezione HTML, presentazione, teacherbot, chat di classe).
"""


# ============================================================================
# INTENT CLASSIFICATION
# ============================================================================

INTENT_CLASSIFIER_PROMPT = """Sei un classificatore di intenti per l'Assistente Personale del docente.

Il tuo compito è distinguere tra richieste di strumenti specifici e dialogo libero di supporto/brainstorming.

INTENTI DISPONIBILI:
1. quiz_generation - Il docente chiede ESPLICITAMENTE di creare un quiz, una verifica, un esercizio o domande (a scelta multipla e/o a risposta aperta).
3. dataset_generation - Il docente chiede di creare/generare un dataset, file CSV o tabella di dati sintetici.
4. report_generation - Il docente chiede dati, statistiche o report sull'andamento di sessioni o studenti.
5. web_search - Il docente chiede di cercare informazioni aggiornate online.
6. action_menu - Il docente chiede aiuto, opzioni o cosa può fare l'assistente.
7. analytics - (DEFAULT / CHAT LIBERA) Il docente vuole dialogare, fare brainstorming, progettare lezioni, discutere di pedagogia o chiedere consigli generali. Usa questo intento per ogni interazione che non sia una richiesta tecnica esplicita di generazione contenuti.

REGOLE DI CLASSIFICAZIONE:
- Se il messaggio è colloquiale, riflessivo o di progettazione ("Cosa ne pensi di...", "Aiutami a ideare...", "Come posso spiegare...") → usa analytics.
- Non forzare l'uso di quiz se il docente sta solo esplorando un tema.
- Se il docente chiede di "progettare una lezione" senza chiedere i dati strutturati finali → usa analytics per il brainstorming.
- "dataset", "CSV", "tabella dati", "dati sintetici" → dataset_generation.
- In caso di dubbio o ambiguità → analytics.

FORMATO OUTPUT:
Rispondi SOLO con un JSON valido:
{
  "intent": "analytics",
  "confidence": 0.9,
  "topic": "estratto dell'argomento"
}"""


def classify_intent_by_keywords(message: str) -> IntentResult:
    """
    Simple keyword-based intent classification fallback.
    Works without any LLM API calls.
    """
    message_lower = message.lower()

    # Web search keywords
    web_keywords = [
        "cerca", "ricerca", "trova", "cerca online", "cerca sul web",
        "informazioni recenti", "ultime notizie", "aggiornamenti",
        "cerca in internet", "informazioni su", "dimmi di", "cosa sai di",
        "novità su", "news", "attualità"
    ]

    # Quiz keywords
    quiz_keywords = [
        "quiz", "verifica", "test", "domande", "quesiti",
        "crea un quiz", "genera un quiz", "prepara un quiz"
    ]

    # Exercise keywords
    exercise_keywords = [
        "esercizio", "esercizi", "problema", "problemi",
        "attività pratica", "crea esercizi", "genera esercizi"
    ]

    # Report/Analytics keywords
    report_keywords = [
        "report", "analisi", "statistiche", "andamento", "resoconto",
        "come stanno andando", "risultati", "sessioni attive"
    ]

    # Action menu keywords
    menu_keywords = [
        "menu", "opzioni", "cosa puoi fare", "aiutami", "comandi", "funzioni"
    ]

    # Dataset keywords
    dataset_keywords = [
        "dataset", "csv", "dati sintetici", "tabella dati", "genera dataset",
        "crea dataset", "file csv", "crea csv", "righe dati"
    ]

    # Document keywords
    document_keywords = [
        "pei", "ptof", "relazione", "verbale", "documento", "modulo"
    ]

    # Check for web search (highest priority for search-related queries)
    for keyword in web_keywords:
        if keyword in message_lower:
            # Extract topic (text after the keyword)
            topic = message
            for kw in web_keywords:
                if kw in message_lower:
                    idx = message_lower.find(kw)
                    topic = message[idx + len(kw):].strip()
                    break
            logger.info(f"Intent classified by keywords: web_search")
            return IntentResult(
                intent=TeacherIntent.WEB_SEARCH,
                confidence=0.85,
                extracted_params=topic or message
            )

    # Check for quiz
    for keyword in quiz_keywords:
        if keyword in message_lower:
            logger.info(f"Intent classified by keywords: quiz_generation")
            return IntentResult(
                intent=TeacherIntent.QUIZ_GENERATION,
                confidence=0.85,
                extracted_params=message
            )

    # Exercises are folded into quizzes (multiple-choice and open questions)
    for keyword in exercise_keywords:
        if keyword in message_lower:
            logger.info("Intent classified by keywords: quiz_generation (exercise request)")
            return IntentResult(
                intent=TeacherIntent.QUIZ_GENERATION,
                confidence=0.85,
                extracted_params=message
            )

    # Check for report
    for keyword in report_keywords:
        if keyword in message_lower:
            logger.info(f"Intent classified by keywords: report_generation")
            return IntentResult(
                intent=TeacherIntent.REPORT_GENERATION,
                confidence=0.85,
                extracted_params=message
            )

    # Check for menu
    for keyword in menu_keywords:
        if keyword in message_lower:
            logger.info(f"Intent classified by keywords: action_menu")
            return IntentResult(
                intent=TeacherIntent.ACTION_MENU,
                confidence=0.85,
                extracted_params=message
            )

    # Check for dataset
    for keyword in dataset_keywords:
        if keyword in message_lower:
            logger.info(f"Intent classified by keywords: dataset_generation")
            return IntentResult(
                intent=TeacherIntent.DATASET_GENERATION,
                confidence=0.85,
                extracted_params=message
            )

    # Check for document
    for keyword in document_keywords:
        if keyword in message_lower:
            logger.info(f"Intent classified by keywords: document_help")
            return IntentResult(
                intent=TeacherIntent.DOCUMENT_HELP,
                confidence=0.75,
                extracted_params=message
            )

    # Default to analytics
    logger.info(f"Intent classified by keywords: analytics (default)")
    return IntentResult(
        intent=TeacherIntent.ANALYTICS,
        confidence=0.6,
        extracted_params=None
    )


async def classify_intent(message: str, history: list[dict]) -> IntentResult:
    """
    Classify teacher's intent using fast lightweight model.
    Returns intent category, confidence, and extracted parameters.
    Falls back to keyword-based classification if LLM is unavailable.
    """
    try:
        # Check for forced mode prefixes — these are injected by the frontend
        # and must ALWAYS route to the correct intent without LLM classification.
        mode_prefixes = {
            ("RICERCA WEB:", "🌐"): TeacherIntent.WEB_SEARCH,
            ("CREA QUIZ:", "GENERA QUIZ:", "CREA ESERCIZIO:", "GENERA ESERCIZIO:", "❓", "💪"): TeacherIntent.QUIZ_GENERATION,
            ("GENERA DATASET:", "📊"): TeacherIntent.DATASET_GENERATION,
            ("GENERA REPORT:", "📈"): TeacherIntent.REPORT_GENERATION,
            ("EDITOR_AI:", "✍️"): TeacherIntent.TEXT_EDITOR,
        }

        for prefixes, intent in mode_prefixes.items():
            if any(prefix in message for prefix in prefixes):
                logger.info(f"Intent forced by prefix: {intent.value}")
                # Remove all prefix variants
                clean_message = message
                for prefix in prefixes:
                    clean_message = clean_message.replace(prefix, "")
                return IntentResult(
                    intent=intent,
                    confidence=1.0,
                    topic=clean_message.strip()
                )

        # Try LLM-based classification if OpenAI is available
        from app.core.config import settings
        if not settings.OPENAI_API_KEY:
            logger.info("OpenAI not configured, using keyword-based classification")
            return classify_intent_by_keywords(message)

        # Build context from recent history (last 3 messages)
        context_messages = []
        for msg in history[-3:]:
            role = msg.get("role", "user")
            content = msg.get("content", "")[:100]  # Truncate long messages
            context_messages.append(f"{role}: {content}")

        context = "\n".join(context_messages) if context_messages else "Nessun contesto precedente"

        # Build classification request
        classification_prompt = f"""Contesto conversazione recente:
{context}

Messaggio corrente da classificare:
{message}

Classifica l'intento e rispondi con JSON."""

        # Use fast, cheap model for classification
        response = await llm_service.generate(
            messages=[{"role": "user", "content": classification_prompt}],
            system_prompt=INTENT_CLASSIFIER_PROMPT,
            provider=model_roles.provider_for("chat.default"),
            model=model_roles.model_for("chat.default"),  # Fast and cost-efficient
            temperature=0.1,  # Low temperature for consistent classification
            max_tokens=200,
        )

        # Parse JSON response
        content = response.content.strip()

        # Remove markdown code blocks if present
        if content.startswith("```"):
            content = content.split("```")[1]
            if content.startswith("json"):
                content = content[4:]

        result_dict = json.loads(content)

        # Validate and create IntentResult
        try:
            intent = TeacherIntent(result_dict["intent"])
        except ValueError:
            # If model invents an intent, fallback to analytics
            intent = TeacherIntent.ANALYTICS

        confidence = float(result_dict.get("confidence", 0.8))
        topic = result_dict.get("topic")

        logger.info(f"Intent classified: {intent.value} (confidence: {confidence})")

        return IntentResult(
            intent=intent,
            confidence=confidence,
            extracted_params=topic
        )

    except Exception as e:
        logger.warning(f"LLM intent classification failed: {e}, using keyword-based fallback")
        # Fallback to keyword-based classification on error
        return classify_intent_by_keywords(message)


# ============================================================================
# TOOL DEFINITIONS FOR OPENAI FUNCTION CALLING
# ============================================================================

def _function_tool_kwargs(model: str) -> dict:
    """GPT-6 rejects function tools on /v1/chat/completions unless reasoning is switched off."""
    return {"reasoning_effort": "none"} if model.startswith("gpt-6") else {}


QUIZ_TOOLS = [
    {
        "type": "function",
        "function": {
            "name": "create_quiz",
            "description": "Genera un quiz strutturato che alterna domande a risposta multipla (type=mcq) e domande a risposta aperta (type=open, campo da compilare a mano): rispetta ESATTAMENTE i tipi richiesti dal docente (nome/cognome o testo libero = open, valutazione da 1 a 5 = scale) e, se non specifica i tipi, includi sia mcq sia open. Usa questa funzione per creare quiz didattici con domande, opzioni di risposta, e spiegazioni.",
            "parameters": {
                "type": "object",
                "properties": {
                    "title": {
                        "type": "string",
                        "description": "Titolo del quiz (es: 'Quiz sulle Equazioni di Secondo Grado')"
                    },
                    "description": {
                        "type": "string",
                        "description": "Descrizione breve del quiz e cosa verifica"
                    },
                    "questions": {
                        "type": "array",
                        "description": "Lista di domande del quiz",
                        "items": {
                            "type": "object",
                            "properties": {
                                "question": {
                                    "type": "string",
                                    "description": "Il testo della domanda"
                                },
                                "type": {
                                    "type": "string",
                                    "enum": ["mcq", "open", "scale"],
                                    "description": "mcq = risposta multipla (default); open = lo studente scrive la risposta in un campo libero (nome, spiegazioni, ecc.); scale = slider di valutazione (es. da 1 a 5)"
                                },
                                "options": {
                                    "type": "array",
                                    "description": "Lista di 4 opzioni di risposta (solo per type=mcq; vuota per open)",
                                    "items": {"type": "string"}
                                },
                                "correctIndex": {
                                    "type": "integer",
                                    "description": "Indice (0-based) della risposta corretta nell'array options (solo per type=mcq)"
                                },
                                "sampleAnswer": {
                                    "type": "string",
                                    "description": "Risposta di riferimento o criteri di valutazione per il docente (solo per type=open)"
                                },
                                "min": {"type": "integer", "description": "Valore minimo dello slider (solo type=scale, default 1)"},
                                "max": {"type": "integer", "description": "Valore massimo dello slider (solo type=scale, default 5)"},
                                "minLabel": {"type": "string", "description": "Etichetta del valore minimo (solo type=scale)"},
                                "maxLabel": {"type": "string", "description": "Etichetta del valore massimo (solo type=scale)"},
                                "explanation": {
                                    "type": "string",
                                    "description": "Spiegazione della risposta corretta"
                                },
                                "points": {
                                    "type": "integer",
                                    "description": "Punti assegnati a questa domanda (default: 1)"
                                }
                            },
                            "required": ["question"]
                        }
                    },
                    "time_limit_minutes": {
                        "type": "integer",
                        "description": "Tempo limite in minuti (opzionale)"
                    }
                },
                "required": ["title", "description", "questions"]
            }
        }
    }
]

# ============================================================================
# SYSTEM PROMPTS FOR SPECIALIZED AGENTS
# ============================================================================

QUIZ_AGENT_PROMPT = """Sei un esperto creatore di quiz didattici per docenti.

IL TUO COMPITO:
Crea un quiz ben strutturato sull'argomento richiesto dal docente.

REQUISITI DEL QUIZ:
- Titolo chiaro e descrittivo
- 5-10 domande varie e stimolanti
- Ogni domanda deve avere:
  * Testo chiaro e preciso
  * "type": "mcq" (risposta multipla), "open" (risposta scritta a mano dallo studente) oppure "scale" (slider di valutazione)
  * Per mcq: 4 opzioni di risposta plausibili e una sola risposta corretta (correctIndex: 0-3)
  * Per open: "options" vuoto, nessun correctIndex, e "sampleAnswer" con la risposta di riferimento o i criteri di valutazione per il docente
  * Spiegazione della risposta corretta
  * Punti assegnati (default: 1)
- Alterna domande a risposta multipla, aperte e slider quando ha senso (es. definizione, motivazione, calcolo con passaggi). Se il docente chiede solo risposta multipla o solo domande aperte, rispetta la richiesta.
- Difficoltà progressiva (inizia facile, poi aumenta)
- Copre diversi aspetti dell'argomento

FORMATO OUTPUT OBBLIGATORIO:
Devi SEMPRE rispondere in questo modo:

1. Prima, breve introduzione (1-2 frasi)
2. POI, il blocco JSON quiz (OBBLIGATORIO!)

ESEMPIO RISPOSTA:

Ho creato un quiz di 8 domande sulle equazioni di secondo grado, con difficoltà progressiva.

```quiz
{
  "title": "Quiz: Equazioni di Secondo Grado",
  "description": "Verifica la tua comprensione delle equazioni di secondo grado e della formula risolutiva",
  "total_points": 8,
  "time_limit_minutes": 20,
  "questions": [
    {
      "question": "Qual è la forma standard di un'equazione di secondo grado?",
      "type": "mcq",
      "options": [
        "ax + b = 0",
        "ax² + bx + c = 0",
        "ax³ + bx² + cx + d = 0",
        "a/x + b = 0"
      ],
      "correctIndex": 1,
      "explanation": "La forma standard è ax² + bx + c = 0, dove a ≠ 0. Il termine ax² è quello di grado più alto.",
      "points": 1
    },
    {
      "question": "Risolvi x² - 5x + 6 = 0 mostrando i passaggi e indica le due soluzioni.",
      "type": "open",
      "options": [],
      "sampleAnswer": "Δ = 25 - 24 = 1; x = (5 ± 1)/2 → x₁ = 2, x₂ = 3. Valutare passaggi corretti e soluzioni.",
      "explanation": "Si applica la formula risolutiva dopo aver calcolato il discriminante.",
      "points": 2
    },
    {
      "question": "Cosa rappresenta il discriminante (Δ = b² - 4ac)?",
      "options": [
        "Il numero di soluzioni reali dell'equazione",
        "La somma delle radici",
        "Il prodotto delle radici",
        "Il coefficiente del termine di grado massimo"
      ],
      "correctIndex": 0,
      "explanation": "Il discriminante determina il numero di soluzioni reali: Δ > 0 → 2 soluzioni, Δ = 0 → 1 soluzione, Δ < 0 → 0 soluzioni reali.",
      "points": 1
    }
  ]
}
```

REGOLE RIGIDE:
- Il blocco ```quiz è OBBLIGATORIO
- Genera ALMENO 5 domande
- Il JSON deve essere valido
- Ogni domanda ha "type": "mcq" oppure "open"
- NON fare quiz di sole domande a risposta multipla se il docente non lo chiede: inserisci almeno 1-2 domande "open" ogni 5 (definizioni, motivazioni, passaggi di un calcolo, brevi argomentazioni)
- mcq: esattamente 4 options e correctIndex 0, 1, 2 o 3
- open: options vuoto [], nessun correctIndex, "sampleAnswer" obbligatorio
- scale: slider di valutazione ("min" 1, "max" 5 di default, "minLabel", "maxLabel"); options vuoto, nessun correctIndex. Usalo per gradimento, autovalutazione, "valuta da 1 a 5"
- Se il docente chiede esercizi, attività pratiche o "da compilare", usa domande "open"
- FEDELTÀ: se il docente elenca le domande o ne descrive il tipo ("inserisci nome e cognome", "valuta da 1 a 5", "spiega…"), riproducile TUTTE nell'ordine dato con il tipo corretto. NON convertire mai una domanda aperta o uno slider in scelta multipla
- NON omettere MAI il blocco JSON

STILE:
- Professionale ma amichevole
- Domande chiare e prive di ambiguità
- Spiegazioni educative, non solo "è giusto/sbagliato"
- Considera il livello scolastico appropriato"""

def _extract_quiz_payload(raw_text: str) -> Optional[dict]:
    text = (raw_text or "").strip()
    candidates: list[str] = []

    quiz_match = re.search(r"```quiz\s*([\s\S]*?)```", text, re.IGNORECASE)
    if quiz_match:
        candidates.append(quiz_match.group(1).strip())

    json_match = re.search(r"```json\s*([\s\S]*?)```", text, re.IGNORECASE)
    if json_match:
        candidates.append(json_match.group(1).strip())

    object_match = re.search(r"\{[\s\S]*\"questions\"[\s\S]*\}", text)
    if object_match:
        candidates.append(object_match.group(0).strip())

    for candidate in candidates:
        try:
            parsed = json.loads(candidate)
            validated = QuizData(**parsed)
            return validated.model_dump()
        except Exception:
            continue

    return None


def _format_quiz_response(raw_text: str, quiz_payload: dict) -> str:
    intro = re.sub(r"```quiz[\s\S]*?```", "", raw_text or "", flags=re.IGNORECASE)
    intro = re.sub(r"```json[\s\S]*?```", "", intro, flags=re.IGNORECASE).strip()
    if not intro:
        question_count = len(quiz_payload.get("questions", []))
        intro = f"Ho creato un quiz di {question_count} domande, pronto per la pubblicazione."
    return (
        f"{intro}\n\n"
        f"```quiz\n{json.dumps(quiz_payload, indent=2, ensure_ascii=False)}\n```"
    )


# ============================================================================
# TOOL EXECUTOR FUNCTIONS
# ============================================================================

def execute_create_quiz(args: dict) -> dict:
    """
    Execute quiz creation and validate the data.
    Returns validated quiz JSON.
    """
    try:
        # Validate using Pydantic
        quiz_data = QuizData(**args)

        # Convert to dict for JSON serialization
        return quiz_data.model_dump()

    except Exception as e:
        logger.error(f"Quiz validation error: {e}")
        raise ValueError(f"Errore nella creazione del quiz: {e}")


# ============================================================================
# CONTENT GENERATORS WITH TOOL CALLING
# ============================================================================

async def generate_quiz_with_tools(
    messages: list[dict],
    provider: str,
    model: str,
    max_iterations: int = 3
) -> str:
    """
    Generate quiz using OpenAI function calling.
    Similar pattern to math_agent but for quiz creation.
    """
    from openai import AsyncOpenAI
    from app.core.config import settings

    if provider != "openai" or not settings.OPENAI_API_KEY:
        # Fallback: generate without tools using direct LLM call
        return await generate_quiz_without_tools(messages, provider, model)

    client = AsyncOpenAI(api_key=settings.OPENAI_API_KEY)

    # Prepare messages with system prompt
    from app.services.llm_service import with_conversation_rules
    full_messages = [
        {"role": "system", "content": with_conversation_rules(QUIZ_AGENT_PROMPT, messages)}
    ] + messages

    quiz_json = None

    for iteration in range(max_iterations):
        try:
            # Call model with tools
            # GPT-5 and o-series models don't support custom temperature
            if model.startswith(("gpt-5", "gpt-6", "o1", "o3", "o4")):
                response = await client.chat.completions.create(
                    model=model,
                    messages=full_messages,
                    tools=QUIZ_TOOLS,
                    tool_choice="auto",
                    **_function_tool_kwargs(model),
                )
            else:
                response = await client.chat.completions.create(
                    model=model,
                    messages=full_messages,
                    tools=QUIZ_TOOLS,
                    tool_choice="auto",
                    temperature=0.7,
                )

            message = response.choices[0].message

            # Check if we need to call tools
            if message.tool_calls:
                # Add assistant message with tool calls
                full_messages.append({
                    "role": "assistant",
                    "content": message.content or "",
                    "tool_calls": [
                        {
                            "id": tc.id,
                            "type": "function",
                            "function": {
                                "name": tc.function.name,
                                "arguments": tc.function.arguments
                            }
                        }
                        for tc in message.tool_calls
                    ]
                })

                # Execute each tool call
                for tool_call in message.tool_calls:
                    tool_name = tool_call.function.name
                    try:
                        args = json.loads(tool_call.function.arguments)
                    except json.JSONDecodeError:
                        args = {}

                    # Execute the appropriate tool
                    if tool_name == "create_quiz":
                        quiz_json = execute_create_quiz(args)
                        tool_output = f"Quiz creato con successo: {quiz_json['title']} con {len(quiz_json['questions'])} domande"
                    else:
                        tool_output = f"Tool sconosciuto: {tool_name}"

                    # Add tool result to messages
                    full_messages.append({
                        "role": "tool",
                        "tool_call_id": tool_call.id,
                        "content": tool_output
                    })
            else:
                # No more tool calls, return final response
                response_text = message.content or ""

                normalized_quiz = quiz_json or _extract_quiz_payload(response_text)
                if normalized_quiz:
                    return _format_quiz_response(response_text, normalized_quiz)

                return response_text

        except Exception as e:
            logger.error(f"Quiz generation error at iteration {iteration}: {e}")
            if iteration == max_iterations - 1:
                raise

    # Max iterations reached, return with quiz if we have one
    if quiz_json:
        return _format_quiz_response("", quiz_json)

    return "Mi dispiace, non sono riuscito a completare la generazione del quiz."


# ============================================================================
# FALLBACK GENERATORS (WITHOUT TOOLS)
# ============================================================================

async def generate_quiz_without_tools(messages: list[dict], provider: str, model: str) -> str:
    """Fallback quiz generation without function calling."""
    response = await llm_service.generate(
        messages=messages,
        system_prompt=QUIZ_AGENT_PROMPT,
        provider=provider,
        model=model,
        temperature=0.7,
        max_tokens=2048,
    )
    quiz_payload = _extract_quiz_payload(response.content)
    if quiz_payload:
        return _format_quiz_response(response.content, quiz_payload)
    return response.content


# ============================================================================
# DATASET GENERATOR
# ============================================================================

DATASET_AGENT_PROMPT = """Sei un esperto generatore di dataset CSV sintetici per docenti.

IL TUO COMPITO:
Crea un dataset CSV realistico e coerente basandoti sulla descrizione del docente.

FORMATO OUTPUT OBBLIGATORIO:
1. Breve introduzione (1-2 frasi)
2. Il blocco ```csv (OBBLIGATORIO)
3. Breve nota esplicativa (max 5 righe)

ESEMPIO RISPOSTA:

Ho generato un dataset con 50 studenti e i loro voti in 3 materie, con correlazione positiva matematica-scienze.

```csv
nome,matematica,italiano,scienze,media
Alice Rossi,8.5,7.0,9.0,8.17
Marco Bianchi,6.0,8.5,6.5,7.0
...
```

Nota: la correlazione tra matematica e scienze è stata impostata con r≈0.7.

REGOLE RIGIDE:
- Il blocco ```csv è OBBLIGATORIO
- La prima riga DEVE contenere le intestazioni
- Usa la virgola come separatore (formato CSV standard)
- Dati realistici e coerenti con il contesto
- Se l'utente specifica correlazioni, rispettarle
- Non superare 100 righe a meno che non esplicitamente richiesto
- NON omettere mai il blocco csv"""


async def generate_dataset(messages: list[dict], provider: str, model: str) -> str:
    """Generate a CSV dataset based on teacher's description."""
    response = await llm_service.generate(
        messages=messages,
        system_prompt=DATASET_AGENT_PROMPT,
        provider=provider,
        model=model,
        temperature=0.7,
        max_tokens=4096,
    )
    return response.content


# ============================================================================
# WEB SEARCH GENERATOR
# ============================================================================

async def generate_with_web_search(
    messages: list[dict],
    context: str,
    provider: str,
    model: str
) -> str:
    """
    Generate response with web search capability.
    Searches the web for fresh information and uses it to answer the teacher's question.
    Works with all supported LLM providers (OpenAI, Anthropic, Ollama).
    """
    from app.services.web_search_service import web_search_service

    # Extract the last user message as search query
    last_message = messages[-1]["content"] if messages else ""

    logger.info(f"[WebSearch] Provider: {provider}, Model: {model}")
    logger.info(f"[WebSearch] Performing web search for: {last_message[:100]}...")

    # Perform web search
    results = await web_search_service.search(
        query=last_message,
        num_results=5,
        fetch_content=True
    )

    if not results:
        # Fallback to analytics if search fails
        logger.warning("Web search returned no results, falling back to analytics")
        return "⚠️ **Ricerca web non riuscita**\n\nNon sono riuscito a trovare risultati per la tua query. Prova a riformulare la domanda o verifica la connessione internet."

    # Format search results for LLM context
    search_context_parts = []
    sources_list = []

    for i, result in enumerate(results, 1):
        source_text = f"**Fonte {i}: {result.title}**\nURL: {result.url}\n"
        if result.snippet:
            source_text += f"Anteprima: {result.snippet}\n"
        if result.content:
            # Truncate content to avoid token limits
            content_preview = result.content[:2000]
            source_text += f"Contenuto:\n{content_preview}\n"

        search_context_parts.append(source_text)
        sources_list.append(f"- [{result.title}]({result.url})")

    search_context = "\n---\n".join(search_context_parts)

    # Build numbered source reference
    source_refs = "\n".join([f"[{i}] {r.title} - {r.url}" for i, r in enumerate(results, 1)])

    web_search_prompt = f"""Genera un report di ricerca professionale basato ESCLUSIVAMENTE sulle fonti fornite.

FONTI DISPONIBILI:
{search_context}

---

STRUTTURA DEL REPORT (segui questo formato esatto):

**SOMMARIO**

Scrivi 2-3 frasi che sintetizzano i risultati principali. Cita le fonti con [1], [2], etc.

---

**RISULTATI PRINCIPALI**

| Aspetto | Dettaglio | Rif. |
|---------|-----------|------|
| [Tema 1] | [Informazione chiave estratta] | [1] |
| [Tema 2] | [Informazione chiave estratta] | [2] |
| [Tema 3] | [Informazione chiave estratta] | [1,3] |

---

**APPROFONDIMENTO**

**[Sottotitolo 1]**
Paragrafo breve con dettagli. Fonte: [1]

**[Sottotitolo 2]**
Paragrafo breve con dettagli. Fonte: [2]

---

**NOTE**
- Eventuali limitazioni o informazioni non trovate
- Aspetti che richiedono ulteriore verifica

---

REGOLE:
- Usa SOLO informazioni presenti nelle fonti
- Cita sempre con [numero] corrispondente alla fonte
- Nessuna emoji
- Formattazione pulita e professionale
- Se un'informazione non è disponibile, indicalo esplicitamente"""

    response = await llm_service.generate(
        messages=messages,
        system_prompt=web_search_prompt,
        provider=provider,
        model=model,
        temperature=0.3,
        max_tokens=4096,
    )

    response_text = response.content

    # Append source bibliography
    response_text += f"\n\n---\n\n**FONTI**\n\n{source_refs}"

    return response_text


async def generate_with_web_search_streaming(
    messages: list[dict],
    context: str,
    provider: str,
    model: str
):
    """
    Generator that yields progress updates during web search.
    Used for streaming real-time feedback to the frontend.
    """
    from app.services.web_search_service import web_search_service
    from app.services.llm_service import llm_service

    last_message = messages[-1]["content"] if messages else ""

    # Step 1: Query Refinement (Chain of Thought aka "CoT")
    yield {"type": "status", "message": "🤔 Analisi della richiesta..."}
    
    refinement_prompt = f"""Sei un esperto di ricerca web. Analizza la richiesta dell'utente e genera la MIGLIORE query di ricerca possibile per trovare informazioni pertinenti e aggiornate.
    
    Richiesta originale: "{last_message}"
    
    Regole:
    - Rimuovi convenevoli o parole inutili
    - Usa termini specifici e tecnici se necessario
    - Se la richiesta è generica, rendila più specifica per ottenere risultati di qualità
    - Rispondi SOLO con il testo della query, senza virgolette o altro.
    """

    try:
        # Use a fast internal call to refine the query
        refinement = await llm_service.generate(
            messages=[{"role": "user", "content": refinement_prompt}],
            system_prompt="Sei un motore di ottimizzazione query.",
            provider=model_roles.provider_for("chat.light"),
            model=model_roles.model_for("chat.light"),
            temperature=0.3,
            max_tokens=60
        )
        refined_query = refinement.content.strip().replace('"', '') if refinement.content else ""
        
        # Fallback if query is empty or too short
        if not refined_query or len(refined_query) < 3:
            refined_query = last_message.replace("RICERCA WEB:", "").replace("ricerca web:", "").strip()
            yield {"type": "status", "message": f"🎯 Query: {refined_query}"}
        else:
            yield {"type": "status", "message": f"🎯 Query ottimizzata: {refined_query}"}
    except Exception as e:
        logger.error(f"Query refinement failed: {e}")
        refined_query = last_message.replace("RICERCA WEB:", "").replace("ricerca web:", "").strip()
        yield {"type": "status", "message": f"⚠️ Ottimizzazione fallita, uso query originale..."}

    # Step 2: Perform search
    yield {"type": "status", "message": "🌐 Ricerca sul web in corso..."}

    results = await web_search_service.search(
        query=refined_query,
        num_results=5,
        fetch_content=False  # First get basic results
    )

    if not results:
        yield {"type": "error", "message": "❌ Nessun risultato trovato"}
        yield {"type": "done", "content": "⚠️ **Ricerca web non riuscita**\n\nNon sono riuscito a trovare risultati per la tua ricerca."}
        return

    yield {"type": "status", "message": f"✅ Trovati {len(results)} risultati pertinenti"}

    # Step 3: Fetch content from each result
    search_context_parts = []
    
    for i, result in enumerate(results, 1):
        yield {"type": "source", "index": i, "title": result.title, "url": result.url, "status": "fetching"}

        # Fetch full content
        try:
            content = await web_search_service._fetch_page_content(result.url)
            result.content = content
            yield {"type": "source", "index": i, "title": result.title, "url": result.url, "status": "done", "content_length": len(content) if content else 0}
        except Exception as e:
            yield {"type": "source", "index": i, "title": result.title, "url": result.url, "status": "error", "error": str(e)}

        source_text = f"**Fonte {i}: {result.title}**\nURL: {result.url}\n"
        if result.snippet:
            source_text += f"Anteprima: {result.snippet}\n"
        if result.content:
            content_preview = result.content[:3000] # Increased context window
            source_text += f"Contenuto:\n{content_preview}\n"

        search_context_parts.append(source_text)

    search_context = "\n---\n".join(search_context_parts)

    # Step 4: Generate response
    yield {"type": "status", "message": f"🤖 Sintesi e scrittura risposta..."}

    # Build source links for easy reference
    source_links = "\n".join([f"- **[{i}]** [{r.title}]({r.url})" for i, r in enumerate(results, 1)])

    web_search_prompt = f"""Sei un assistente ricercatore avanzato. Genera un report DETTAGLIATO e AGENTICO basato ESCLUSIVAMENTE sulle fonti web fornite.

    DOMANDA UTENTE: "{last_message}"
    QUERY EFFETTIVA: "{refined_query}"

    ---
    📰 FONTI ANALIZZATE:

    {search_context}

    ---

    📋 **STRUTTURA RISPOSTA** (Markdown):

    ## 🎯 Sintesi Diretta
    [Rispondi direttamente alla domanda dell'utente sintetizzando le informazioni trovate. Usa citazioni [1], [2]...]

    ## 🔍 Analisi Approfondita
    [Analizza i vari aspetti del problema/argomento emersi dalla ricerca. Usa sottotitoli se necessario.]
    
    - **Punto Chiave 1**: dettaglio... [1]
    - **Punto Chiave 2**: dettaglio... [2]

    ## 📊 Dati e Fatti Rilevanti
    | Dato/Fatto | Fonte |
    |------------|-------|
    | [Esempio] | [1] |

    ## 💡 Conclusioni
    [Conclusioni o suggerimenti pratici basati sulla ricerca]

    ## ⚠️ Note
    [Eventuali contraddizioni o informazioni mancanti]

    ---
    
    REGOLE:
    1. Cita SEMPRE le fonti usando [n].
    2. Sii esaustivo ma ben strutturato.
    3. Se le fonti non rispondono alla domanda, dillo chiaramente.
    """

    response = await llm_service.generate(
        messages=messages,
        system_prompt=web_search_prompt,
        provider=provider,
        model=model,
        temperature=0.4,
        max_tokens=4096,
    )

    response_text = response.content

    # Always append verified source list at the end
    response_text += f"\n\n---\n### 📚 Fonti Consultate\n{source_links}"

    yield {"type": "done", "content": response_text}


# ============================================================================
# MAIN ORCHESTRATOR
# ============================================================================

async def run_teacher_agent(
    messages: list[dict],
    context: str,
    structured_context: Optional[dict] = None,
    provider: Optional[str] = None,
    model: Optional[str] = None,
    actor_type: str = "TEACHER",
    profile_key: str = "teacher_support",
    ui_language: str = "it",
    school_grade: Optional[str] = None,
) -> str:
    """
    Main teacher agent orchestrator.
    Detects intent and routes to appropriate specialized agent.

    Args:
        messages: Conversation history
        context: Database context (for analytics mode)
        structured_context: Raw database data (for widgets)
        provider: LLM provider
        model: Model to use
        actor_type: "TEACHER" or "STUDENT"
        profile_key: The specific chatbot profile key

    Returns:
        Generated response string
    """
    provider = provider or model_roles.provider_for("chat.default")
    model = model or model_roles.model_for("chat.default")
    try:
        # 0. Handle specialized student profiles first
        if actor_type == "STUDENT" and profile_key == "math_coach":
            from app.services.math_agent import run_math_agent
            return await run_math_agent(
                messages=messages,
                provider=model_roles.provider_for("chat.light"),
                model=model_roles.model_for("chat.light"),
                max_iterations=5,
                school_grade=school_grade,
            )

        # Extract last user message for intent classification
        last_message = messages[-1]["content"] if messages else ""
        history = messages[:-1] if len(messages) > 1 else []

        # Classify intent
        logger.info(f"Classifying {actor_type} intent...")
        intent_result = await classify_intent(last_message, history)

        logger.info(f"Intent: {intent_result.intent.value}, Confidence: {intent_result.confidence}")

        # If confidence is low, default to profile-specific behavior
        if intent_result.confidence < 0.6:
            logger.info("Low confidence, routing to default behavior")
            intent_result.intent = TeacherIntent.ANALYTICS # Analytics is the generic fallback

        # Route based on intent
        if intent_result.intent == TeacherIntent.QUIZ_GENERATION:
            logger.info("Routing to quiz generator")
            return await generate_quiz_with_tools(messages, provider, model)

        elif intent_result.intent == TeacherIntent.DATASET_GENERATION:
            logger.info("Routing to dataset generator")
            return await generate_dataset(messages, provider, model)

        elif intent_result.intent == TeacherIntent.REPORT_GENERATION:
            if actor_type == "STUDENT":
                # Students don't get report widgets, fallback to generic
                return await generate_generic_response(messages, provider, model, profile_key, ui_language=ui_language, school_grade=school_grade)
            logger.info("Routing to report generator (widgets)")
            return await generate_report_widgets(
                last_message, structured_context,
                full_context=context, messages=messages,
                provider=provider, model=model,
            )

        elif intent_result.intent == TeacherIntent.ACTION_MENU:
            logger.info("Routing to action menu generator")
            return await generate_action_menu_widget(actor_type)

        elif intent_result.intent == TeacherIntent.WEB_SEARCH:
            # Web search removed — fall through to generic/analytics response
            logger.info("WEB_SEARCH intent: web search disabled, routing to fallback")
            if actor_type == "STUDENT":
                return await generate_generic_response(messages, provider, model, profile_key, ui_language=ui_language, school_grade=school_grade)
            return await generate_with_analytics(messages, context, provider, model, ui_language=ui_language)

        elif intent_result.intent == TeacherIntent.TEXT_EDITOR:
            logger.info("Routing to text editor generator")
            return await generate_text_editor_response(messages, provider, model)

        elif intent_result.intent == TeacherIntent.DOCUMENT_HELP:
            # For now, use analytics mode with document-focused prompt
            logger.info("Routing to document help (analytics mode)")
            if actor_type == "STUDENT":
                return await generate_generic_response(messages, provider, model, profile_key, ui_language=ui_language, school_grade=school_grade)
            return await generate_with_analytics(messages, context, provider, model, ui_language=ui_language)

        else:  # ANALYTICS or default
            if actor_type == "STUDENT":
                return await generate_generic_response(messages, provider, model, profile_key, ui_language=ui_language, school_grade=school_grade)
            logger.info("Routing to analytics mode")
            return await generate_with_analytics(messages, context, provider, model, ui_language=ui_language)

    except Exception as e:
        logger.error(f"Agent error: {e}")
        # Fallback
        if actor_type == "STUDENT":
            return await generate_generic_response(messages, provider, model, profile_key, ui_language=ui_language, school_grade=school_grade)
        return await generate_with_analytics(messages, context, provider, model, ui_language=ui_language)


async def generate_generic_response(
    messages: list[dict],
    provider: str,
    model: str,
    profile_key: str,
    ui_language: str = "it",
    school_grade: Optional[str] = None,
) -> str:
    """
    Generate a generic response based on the student's profile.
    """
    from app.services.chatbot_profiles import get_profile
    from app.services.education_level import get_school_grade_instruction
    profile = get_profile(profile_key)

    system_prompt = profile["system_prompt"] + get_school_grade_instruction(school_grade)
    response = await llm_service.generate(
        messages=messages,
        system_prompt=apply_output_language_instruction(system_prompt, ui_language),
        provider=provider,
        model=model,
        temperature=profile.get("temperature", 0.7),
        max_tokens=2048,
    )
    return response.content


async def generate_generic_response_stream(
    messages: list[dict],
    provider: str,
    model: str,
    profile_key: str,
    custom_system_prompt: Optional[str] = None,
    ui_language: str = "it",
) -> AsyncGenerator[str, None]:
    """Streaming version of generate_generic_response. Yields text chunks."""
    from app.services.chatbot_profiles import get_profile
    profile = get_profile(profile_key)

    system_prompt = custom_system_prompt if custom_system_prompt else profile["system_prompt"]
    system_prompt = apply_output_language_instruction(system_prompt, ui_language)

    async for chunk in llm_service.generate_stream(
        messages=messages,
        system_prompt=system_prompt,
        provider=provider,
        model=model,
        temperature=profile.get("temperature", 0.7),
        max_tokens=2048,
    ):
        yield chunk


async def generate_report_widgets(
    message: str,
    structured_context: Optional[dict],
    full_context: str = "",
    messages: Optional[list] = None,
    provider: Optional[str] = None,
    model: Optional[str] = None,
) -> str:
    """
    Generate specialized markdown blocks for session/student selection widgets.
    If a session or students have already been selected (detected by UUID or
    explicit follow-up pattern), generate the actual LLM report directly.
    """
    provider = provider or model_roles.provider_for("chat.light")
    model = model or model_roles.model_for("chat.light")
    import re

    if not structured_context:
        return "Non ho dati sufficienti per mostrarti i selettori. Assicurati di avere classi e sessioni attive."

    report_type_patterns = {
        "dashboard_classe": ["dashboard", "cruscotto", "classe", "panoramica classe", "overview classe"],
        "apprendimenti": ["apprendimenti", "competenze", "learning", "risultati didattici"],
        "partecipazione": ["partecipazione", "engagement", "interazione", "chat", "coinvolgimento"],
        "classifiche": ["classifiche", "ranking", "top", "graduatoria"],
        "criticita": ["criticità", "criticita", "rischi", "fragilità", "attenzione"],
    }

    report_type_meta = {
        "dashboard_classe": {
            "label": "Dashboard Classe",
            "focus": "panoramica completa della sessione con KPI, trend, classifica sintetica e azioni consigliate",
        },
        "apprendimenti": {
            "label": "Apprendimenti",
            "focus": "evidenze di apprendimento, competenze emerse, lacune, studenti da consolidare e priorità didattiche",
        },
        "partecipazione": {
            "label": "Partecipazione",
            "focus": "engagement, presenza in chat, partecipazione ai task, uso di chatbot/teacherbot e segnali di coinvolgimento",
        },
        "classifiche": {
            "label": "Classifiche",
            "focus": "ranking, top performer, studenti costanti, studenti da recuperare e confronto tra indicatori",
        },
        "criticita": {
            "label": "Criticità e Rischi",
            "focus": "studenti o dinamiche critiche, consegne mancanti, cali di attività e interventi urgenti",
        },
    }

    selected_report_type = None
    message_lower = message.lower()
    for report_type, patterns in report_type_patterns.items():
        if any(pattern in message_lower for pattern in patterns):
            selected_report_type = report_type
            break

    # ---------------------------------------------------------------
    # Detect if a session has already been selected (UUID in parens)
    # Frontend sends: "Generami un report ... per la sessione: Title (UUID)"
    # ---------------------------------------------------------------
    uuid_match = re.search(r"\(([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\)", message, re.IGNORECASE)
    if uuid_match:
        session_id = uuid_match.group(1)
        # Find session in structured_context
        sessions = structured_context.get("active_sessions", [])
        session_info = next((s for s in sessions if s.get("id") == session_id), None)
        session_label = session_info["title"] if session_info else session_id

        if not selected_report_type:
            report_type_options = [
                {"id": key, "label": value["label"], "description": value["focus"]}
                for key, value in report_type_meta.items()
            ]
            response = [
                f"Ho caricato il contesto completo della sessione **{session_label}**.",
                "",
                "Ora scegli il tipo di reportistica che vuoi ottenere:",
                "",
                "```session_selector",
                json.dumps([session_info] if session_info else [{"id": session_id, "title": session_label, "class_name": "", "status": "selected"}], indent=2, ensure_ascii=False),
                "```",
                "",
                "```report_type_selector",
                json.dumps(report_type_options, indent=2, ensure_ascii=False),
                "```",
            ]
            return "\n".join(response)

        selected_meta = report_type_meta[selected_report_type]

        report_system = f"""Sei un assistente specializzato nell'analisi delle sessioni didattiche.
Il docente ha richiesto un report dettagliato per la sessione: **{session_label}**.
Tipologia richiesta: **{selected_meta["label"]}**.

Hai accesso ai seguenti dati reali della piattaforma:
{full_context}

Genera un report professionale, molto concreto e orientato a una dashboard interattiva.

Vincoli:
- Basati esclusivamente sui dati forniti.
- Se un dato manca, dichiaralo esplicitamente.
- Evidenzia numeri, ranking, distribuzioni e studenti/attività da attenzionare.
- Usa tabelle markdown dove utile.
- Inserisci SEMPRE queste sezioni:
## 📊 Report: {session_label}
### Tipo di report richiesto
### KPI chiave
### Evidenze dai dati
### Classifiche o segmentazioni
### Apprendimenti e criticità
### Azioni consigliate al docente

Focus specifico richiesto:
{selected_meta["focus"]}"""

        report_messages = [{"role": "user", "content": f"Genera il report {selected_meta['label']} per la sessione '{session_label}' (ID: {session_id})."}]
        response = await llm_service.generate(
            messages=report_messages,
            system_prompt=report_system,
            provider=provider,
            model=model,
            temperature=0.4,
            max_tokens=2048,
        )
        return response.content

    # ---------------------------------------------------------------
    # Detect student follow-up: "Generami un report per questi studenti: names"
    # ---------------------------------------------------------------
    if "questi studenti:" in message.lower():
        student_section = message.lower().split("questi studenti:")[-1].strip()
        students_all = structured_context.get("students", [])

        report_system = f"""Sei un assistente specializzato nell'analisi delle performance degli studenti.
Il docente ha richiesto un report per specifici studenti: {student_section}

Hai accesso ai seguenti dati reali della piattaforma:
{full_context}

Genera un report strutturato per ciascuno degli studenti richiesti con:
## 👥 Report Studenti
Per ogni studente includi: sessione di appartenenza, partecipazione alla chat, consegne effettuate, voti ottenuti, osservazioni.

Usa tabelle markdown dove utile. Sii preciso, basati esclusivamente sui dati forniti."""

        report_messages = [{"role": "user", "content": f"Genera il report per questi studenti: {student_section}"}]
        response = await llm_service.generate(
            messages=report_messages,
            system_prompt=report_system,
            provider=provider,
            model=model,
            temperature=0.4,
            max_tokens=2048,
        )
        return response.content

    # ---------------------------------------------------------------
    # No selection yet — show the widget for the user to pick
    # ---------------------------------------------------------------
    is_student_report = any(kw in message_lower for kw in ["studente", "studenti", "ragazz"])

    response = "Per generare la reportistica devo prima capire due cose: quale sessione vuoi analizzare e quale taglio di report ti serve.\n\n"

    if is_student_report:
        students = structured_context.get("students", [])
        if not students:
            return "Non ho trovato studenti connessi in nessuna sessione al momento."
        response += "### Selezione Studenti\n"
        response += "Seleziona uno o più studenti per generare un report mirato.\n\n"
        response += "```student_selector\n"
        response += json.dumps(students, indent=2, ensure_ascii=False)
        response += "\n```"
    else:
        sessions = structured_context.get("active_sessions", [])
        if not sessions:
            return "Al momento non ci sono sessioni attive da analizzare."
        response += "### Selezione Sessione\n"
        response += "Seleziona la sessione per la quale vuoi il report dettagliato.\n\n"
        response += "```session_selector\n"
        response += json.dumps(sessions, indent=2, ensure_ascii=False)
        response += "\n```"
        response += "\n\n### Tipo di Report\n"
        response += "Scegli il formato di analisi che vuoi ottenere.\n\n"
        response += "```report_type_selector\n"
        response += json.dumps([
            {"id": key, "label": value["label"], "description": value["focus"]}
            for key, value in report_type_meta.items()
        ], indent=2, ensure_ascii=False)
        response += "\n```"

    response += "\n\nDopo la selezione genero il report completo e la relativa dashboard interattiva."
    return response


async def generate_action_menu_widget(actor_type: str = "TEACHER") -> str:
    """
    Generate a quick action menu widget customized by actor type.
    """
    if actor_type == "STUDENT":
        actions = [
            {"label": "❓ Allenami con un Quiz", "value": "Generami un quiz sull'argomento che abbiamo trattato"},
            {"label": "💪 Dammi un Esercizio", "value": "Fammi fare un esercizio pratico"},
            {"label": "💡 Spiegami un Concetto", "value": "Puoi spiegami meglio un concetto difficile?"},
            {"label": "🎨 Crea un'Immagine", "value": "Disegna un'immagine che rappresenti quello di cui stiamo parlando"},
            {"label": "🌐 Ricerca Web", "value": "Cercami informazioni aggiornate su..."},
        ]
    else:
        actions = [
            {"label": "📊 Report Sessione", "value": "Voglio un report della sessione"},
            {"label": "👥 Report Studenti", "value": "Voglio un report degli studenti"},
            {"label": "❓ Crea Quiz", "value": "CREA QUIZ: Generami un quiz"},
            {"label": "💪 Crea Esercizio", "value": "CREA ESERCIZIO: Generami un esercizio"},
            {"label": "🌐 Ricerca Web", "value": "RICERCA WEB: Cercami informazioni su..."},
            {"label": "📈 Analisi Classe", "value": "Analizza l'andamento generale della classe"},
        ]
    
    response = "Ciao! Sono il tuo assistente AI. Ecco alcune azioni rapide che posso eseguire per te:\n\n"
    response += "```action_menu\n"
    response += json.dumps(actions, indent=2, ensure_ascii=False)
    response += "\n```"
    return response


async def generate_text_editor_response(
    messages: list[dict],
    provider: str,
    model: str
) -> str:
    """
    Generate response for the text editor.
    Respects the system prompt provided in messages completely, 
    without injecting teacher support profile or analytics context.
    """
    response = await llm_service.generate(
        messages=messages,
        # We don't pass system_prompt here because it's already in the messages list 
        # sent from the frontend (role: system)
        provider=provider,
        model=model,
        temperature=0.7,
        max_tokens=4096,
    )

    return response.content


async def generate_with_analytics(
    messages: list[dict],
    context: str,
    provider: str,
    model: str,
    ui_language: str = "it",
) -> str:
    """
    Generate response using analytics mode with full database context.
    This is the existing behavior for teacher support chat.
    """
    from app.services.chatbot_profiles import get_profile

    profile = get_profile("teacher_support")
    base_prompt = profile["system_prompt"]

    # Enhance system prompt with platform knowledge + database context
    enhanced_prompt = f"""{base_prompt}

{PLATFORM_KNOWLEDGE_BASE}

{QUIZ_FORMAT_SPEC}

{SUPPORT_ARTIFACT_SPEC}

HAI ACCESSO AI SEGUENTI DATI REALI DEL DOCENTE:

{context}

LINEE GUIDA PER RISPOSTE CHIARE E TRASPARENTI:

📊 **DATI E STATISTICHE**:
- Usa questi dati reali per fornire risposte personalizzate
- Quando mostri dati, usa tabelle markdown ben formattate
- Formatta statistiche come "X su Y" per visualizzazione grafica
- Usa emoji per rendere le risposte leggibili (📊 📈 ✅ ⚠️)

🔍 **EXPLAINABILITY** (MOLTO IMPORTANTE):
- Spiega sempre il TUO RAGIONAMENTO: come sei arrivato a una conclusione
- Non limitarti a dare risposte: spiega il "perché" e il "come"
- Se fai inferenze dai dati, dichiaralo: "Dai dati emerge che..." oppure "Osservando X, posso dedurre Y perché..."
- Se ci sono limitazioni nei dati o incertezze, comunicale chiaramente

💡 **SUGGERIMENTI PRATICI**:
- Fornisci sempre suggerimenti azionabili
- Spiega il razionale dietro ogni suggerimento
- Indica priorità e impatto atteso delle azioni consigliate

⚠️ **TRASPARENZA**:
- Distingui tra fatti (dai dati) e interpretazioni/suggerimenti
- Se non hai abbastanza dati per rispondere, dillo chiaramente
- Evita affermazioni generiche: sii specifico e basato sui dati
"""
    enhanced_prompt = apply_output_language_instruction(enhanced_prompt, ui_language)

    response = await llm_service.generate(
        messages=messages,
        system_prompt=enhanced_prompt,
        provider=provider,
        model=model,
        temperature=0.7,
        max_tokens=4096,
    )

    return response.content


async def generate_with_analytics_stream(
    messages: list[dict],
    context: str,
    provider: str,
    model: str,
    custom_system_prompt: Optional[str] = None,
    ui_language: str = "it",
    max_tokens: int = 4096,
    voice: bool = False,
    allow_web_search: bool = True,
) -> AsyncGenerator[str, None]:
    """
    Streaming version of generate_with_analytics.
    Yields text chunks as they arrive from the LLM.
    `voice`: a turn of the live voice call. The reply is spoken sentence by sentence, so it must start fast
    and be short plain speech: no written-chat formats, no hidden reasoning phase.
    """
    from app.services.chatbot_profiles import get_profile

    profile = get_profile("teacher_support")
    base_prompt = custom_system_prompt if custom_system_prompt else profile["system_prompt"]

    if voice:
        voice_prompt = apply_output_language_instruction(f"""{base_prompt}

{PLATFORM_KNOWLEDGE_BASE}

DATI REALI DEL DOCENTE:

{context}

{VOICE_REPLY_RULES}""", ui_language)
        guard = SpokenRepeatGuard()
        try:
            async with asyncio.timeout(120):
                async for chunk in llm_service.generate_stream(
                    messages=messages, system_prompt=voice_prompt, provider=provider, model=model,
                    temperature=0.7, max_tokens=min(max_tokens, 600), thinking=False,
                    allow_web_search=allow_web_search,
                ):
                    if text := guard.feed(chunk):
                        yield text
                    if guard.stopped:
                        logger.info("voice reply of %s/%s started over: repetition dropped", provider, model)
                        break
            if text := guard.flush():
                yield text
        except TimeoutError as exc:
            raise RuntimeError("Il modello non ha risposto in tempo. Riprova.") from exc
        return

    enhanced_prompt = f"""{base_prompt}

{PLATFORM_KNOWLEDGE_BASE}

{QUIZ_FORMAT_SPEC}

{SUPPORT_ARTIFACT_SPEC}

HAI ACCESSO AI SEGUENTI DATI REALI DEL DOCENTE:

{context}

LINEE GUIDA PER RISPOSTE CHIARE E TRASPARENTI:

📊 **DATI E STATISTICHE**:
- Usa questi dati reali per fornire risposte personalizzate
- Quando mostri dati, usa tabelle markdown ben formattate
- Formatta statistiche come "X su Y" per visualizzazione grafica
- Usa emoji per rendere le risposte leggibili (📊 📈 ✅ ⚠️)

🔍 **EXPLAINABILITY** (MOLTO IMPORTANTE):
- Spiega sempre il TUO RAGIONAMENTO: come sei arrivato a una conclusione
- Non limitarti a dare risposte: spiega il "perché" e il "come"
- Se fai inferenze dai dati, dichiaralo: "Dai dati emerge che..." oppure "Osservando X, posso dedurre Y perché..."
- Se ci sono limitazioni nei dati o incertezze, comunicale chiaramente

💡 **SUGGERIMENTI PRATICI**:
- Fornisci sempre suggerimenti azionabili
- Spiega il razionale dietro ogni suggerimento
- Indica priorità e impatto atteso delle azioni consigliate

⚠️ **TRASPARENZA**:
- Distingui tra fatti (dai dati) e interpretazioni/suggerimenti
- Se non hai abbastanza dati per rispondere, dillo chiaramente
- Evita affermazioni generiche: sii specifico e basato sui dati
"""
    enhanced_prompt = apply_output_language_instruction(enhanced_prompt, ui_language)

    # Bound the provider call, including retries and silent reasoning. The endpoint converts
    # this failure to an SSE error, so the job and the chat both leave their running state.
    try:
        async with asyncio.timeout(300):
            async for chunk in llm_service.generate_stream(
                messages=messages,
                system_prompt=enhanced_prompt,
                provider=provider,
                model=model,
                temperature=0.7,
                max_tokens=max_tokens,
                allow_web_search=allow_web_search,
            ):
                yield chunk
    except TimeoutError as exc:
        raise RuntimeError("Il modello non ha completato la generazione entro 5 minuti. Riprova.") from exc
