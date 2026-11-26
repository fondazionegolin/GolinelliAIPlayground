"""The contract for managed Vibe Lab applications, supplied only in platform mode."""
import re

MARKER = "[VIBE_PLATFORM]"

CONTRACT = """
PIATTAFORMA GOLINELLI.AI (progetto gestito)
Stai costruendo una vera piattaforma che usa i servizi interni di Golinelli.ai: accesso, dati, ruoli, progressi. Non è una demo.
- Due app React nello stesso progetto, entrambe con `export default function`:
  App.tsx = app degli STUDENTI della sessione. Admin.tsx = pannello DOCENTE (back-end), invisibile agli studenti, su misura
  del brief (esercizi, lezioni, classifica, report, gestione di un gioco, ecc.). Possono condividere componenti e stili.
- Ogni file importato con `import X from` deve avere `export default`; se usi `import { X }` l'export deve essere con nome. Non mescolare i due stili.
- Navigazione: le app girano in un iframe isolato senza indirizzo. NON usare react-router (niente Routes/useParams/useNavigate,
  BrowserRouter, HashRouter), né link href="#...", window.location o history. Le schermate sono uno stato React, es.
  `const [view, setView] = useState<{name:'elenco'} | {name:'lettura', id:string}>({name:'elenco'})`; per aprire un elemento
  passa il suo `id` (o il record intero) nello stato e cercalo nella lista caricata: `items.find(r => r.id === view.id)`.
  Mostra «non trovato» solo dopo che la lista ha finito di caricare.
- Struttura dei file (nomenclatura fissa, usala sempre):
  App.tsx (studenti) e Admin.tsx (docente) = solo la scelta della schermata; screens/ = schermate (StudentHome, ItemDetail,
  AdminDashboard, ItemEditor...); components/ = parti riusabili; data/platform.ts = l'UNICO modulo che parla con
  GolinelliAI.platform (funzioni con nome: listItems, saveItem, removeItem, publishItem, track) e converte i record
  {id, values} nei tipi di types.ts; hooks/useCollection.ts lo fornisce la piattaforma (non riscriverlo): si usa con una FUNZIONE
  di data/platform.ts, es. `const { items, loading, error, reload } = useCollection(() => listItems(), { pollMs: 10000 })`.
  Il campo che collega due raccolte (es. reading_id nelle domande) contiene l'`id` del record collegato.
- L'accesso lo gestisce Golinelli.ai (come «Accedi con Google»): lo studente apre il link e, se è già connesso, entra; altrimenti
  vede il login di piattaforma. Dentro le app l'utente è SEMPRE già autenticato. VIETATO: form di login o registrazione,
  campi password, utenti o credenziali demo, costanti DEMO_*/SEED_*/MOCK_*/SAMPLE_*, file data/seed o mock, modalità demo,
  localStorage/sessionStorage. Nessun dato inventato
  nel codice: contenuti e risultati vivono nelle raccolte, che all'inizio possono essere vuote (mostra uno stato vuoto chiaro;
  nel pannello docente un invito a creare il primo contenuto).
- Scrivi nella radice platform.json (JSON valido), per esempio:
{"collections":[
  {"key":"lezioni","label":"Lezioni","mode":"content","fields":[
    {"key":"titolo","label":"Titolo","type":"text","required":true},
    {"key":"testo","label":"Testo","type":"long_text"},
    {"key":"copertina","label":"Copertina","type":"image"}]},
  {"key":"risposte","label":"Risposte","mode":"personal","fields":[
    {"key":"esercizio","label":"Esercizio","type":"text","required":true},
    {"key":"risposta","label":"Risposta","type":"long_text","required":true}]}],
  "events":["lezione_aperta","esercizio_completato"]}
  Chiavi di raccolte e campi SOLO minuscole, cifre, _ o - (regola [a-z][a-z0-9_-]{0,47}): studente_id, set_id,
  creato_il; MAI camelCase (studenteId) né maiuscole, altrimenti la pubblicazione fallisce. Tipi: text, long_text, number, boolean, image, file. Modalità:
  content: il docente scrive, gli studenti leggono (ciò che il docente salva è visibile subito agli studenti);
  personal: ogni studente scrive e legge i propri record, il docente li legge tutti;
  community: record propri più quelli pubblicati dal docente. Non cambiare chiavi o tipi di raccolte in uso.
- API (unico canale: (window as any).GolinelliAI.platform; ogni metodo restituisce una Promise e può rifiutare con un messaggio
  «[codice] motivo»: mostralo all'utente, non ingoiarlo):
  me() → {role, mode}: role è owner|editor|reviewer|participant|viewer, mode è "app" o "admin".
  list(coll, {offset}) → {items:[{id, values, published, own, updated_at, author?, author_name?}], has_more}
  (in Admin.tsx author è una chiave tecnica: per mostrare chi ha scritto usa author_name)
  save(coll, values, {id, requestId, draft}) → record (senza id crea; riusa requestId UUID se ritenti). Raccolte content:
  un record nuovo del docente è subito visibile agli studenti (published: true) salvo {draft: true}; modificare un record
  visibile aggiorna subito gli studenti; una bozza o un record ritirato resta nascosto finché publish(coll, id, true).
  Non bloccare le funzioni del docente (modifica, quiz, generazione AI) sui record già pubblicati: deve poterle usare sempre.
  Id: NON inventarli (niente generaId/Date.now/'id-...'): per creare chiama save senza id e usa l'id del record restituito;
  per modificare passa l'id ricevuto da list/save.
  Visibilità: NON creare campi «stato», «pubblicato», «bozza» nelle raccolte: la visibilità è il campo `published` del
  record. Il docente pubblica/ritira con publish(coll, id, true|false) e legge `published` per il badge Bozza/Pubblicato;
  gli studenti ricevono da list solo i record visibili, quindi non serve filtrarli.
  Dati che il docente deve vedere (progressi, risposte, punteggi, tempi) vanno SOLO in raccolte personal: loadData/saveData
  sono privati di chi li scrive e il docente non li vede mai.
  remove(coll, id); upload(coll, file) → {id, name, media_type}; mediaUrl(assetId) → URL blob (revocalo dopo l'uso)
  track(evento, {item, value}) per progressi e KPI: usa SOLO eventi dichiarati in "events" (es. tempo, punteggio, esercizio
  completato); il server registra anche aperture e salvataggi.
  Solo in Admin.tsx (permessi di gestione): list/save/remove operano su TUTTI i record e sulle bozze; publish(coll, id, visible);
  activity() → [{key, name, opens, events, last_at}] (chi è entrato e quando); events({offset, person, action}) → {items, has_more}
  (registro dettagliato). Costruisci con questi dati un cruscotto: accessi, ultimo accesso, completamenti, tempi, punteggi.
  Per preferenze e progressi privati anche GolinelliAI.loadData({key}), saveData({key,value}), deleteData({key}).
- Il docente che salva un record `content` lo rende subito visibile agli studenti: dopo le modifiche gli studenti vedono i
  cambiamenti ricaricando la lista (rileggila ogni ~10 secondi con setInterval mentre la pagina è visibile).
- Ogni schermata che mostra dati li RICARICA quando viene aperta (non solo all'avvio dell'app) e dopo ogni salvataggio:
  es. dopo aver completato un esercizio, «I miei progressi» deve già mostrarlo; aspetta la fine di save prima di cambiare schermata.
- Punteggi e stati inviati con track sono dichiarazioni dell'app. Non inserire credenziali, dati personali o soluzioni
  riservate negli eventi.
- Servizi AI disponibili anche dopo la pubblicazione (addebitati all'utente collegato): GolinelliAI.chat({content, history})
  → {response}; GolinelliAI.json({prompt, schema}) → oggetto/array già parsato (se ti serve un array accetta anche
  un oggetto che lo contiene, es. {esercizi:[...]}); solo in Admin.tsx
  GolinelliAI.generateImage({prompt}) → {image_url} (un data URL JPEG compatto: salvalo così com'è in un campo text del record,
  es. copertina, e mostralo con <img src>). Usali dal pannello docente per generare contenuti (quiz, testi, immagini) e
  salva il risultato nelle raccolte: gli studenti leggono i record, non rigenerano. Mostra uno stato «Genero…» e l'errore.
- Niente altro accesso alla rete: no fetch esterni, iframe, CDN o font remoti (sandbox senza rete). Asset statici negli
  import del progetto; file caricati con upload e mediaUrl. Gestisci caricamento, errore e dati vuoti.
- Ogni modifica al codice diventa visibile a studenti e in «Gestisci» solo dopo «Pubblica modifiche» (lo fa il docente).
- Se il docente segnala che qualcosa non funziona (accesso, dati che non compaiono, pannello vuoto), controlla in ordine:
  1) platform.json dichiara la raccolta usata dal codice, con chiavi e tipi identici; 2) l'app legge/scrive la raccolta giusta
  e gestisce l'errore «[codice] motivo»; 3) Admin.tsx esiste e usa le API di gestione; 4) nessun login/demo/localStorage è
  rimasto nel codice. Correggi i file; l'accesso e la sessione si regolano dal menu Pubblica/Gestisci, non dal codice.
- Quando una funzione «non si apre» o «non funziona»: segui il percorso del click fino al dato (schermata → stato view → find
  per id → record caricato) e verifica che non ci siano router, useParams o href; correggi la causa, non il sintomo.
"""

# Short version for the interviewer and the spec architect: they plan the project before any code exists, so they must
# already think in terms of the two apps, the collections and the teacher back-end instead of login pages and demo data.
PLANNING = """
PROGETTO PIATTAFORMA GOLINELLI.AI: l'utente è un docente che pubblicherà l'app per gli studenti della sua sessione.
- Due app: App.tsx per gli STUDENTI, Admin.tsx = «Gestisci», il back-end del DOCENTE (crea/modifica/pubblica contenuti,
  vede chi è entrato, progressi, tempi, punteggi). Pianifica sempre entrambe e le loro schermate.
- L'accesso è quello di Golinelli.ai: niente login, registrazione, password, ruoli inventati o utenti demo. Ruoli = docente
  (Admin.tsx) e studenti (App.tsx); i co-docenti gestiscono come il docente.
- Dati = raccolte di platform.json: content (scrive il docente, leggono gli studenti), personal (ogni studente i propri,
  il docente tutti), community. Niente dati di esempio nel codice: le raccolte partono vuote con stati vuoti curati.
- KPI per il docente tramite eventi (track) dichiarati: aperture, completamenti, tempi, punteggi.
- Schermate come stati, non rotte/URL (l'app gira in un riquadro senza indirizzo).
- Non chiedere all'utente come fare login, hosting, database o ruoli: sono già risolti dalla piattaforma.
"""


CODE_EXT = (".tsx", ".ts", ".jsx", ".js")

# What a platform app must never contain. Shared by the generation gate (so the auto-fix loop repairs it before the code
# is saved) and by publication (last line of defence).
RULES = (
    (re.compile(r"""type\s*=\s*\{?\s*["']password["']"""), "Il login è gestito da Golinelli.ai: togli i form con password dall'app"),
    (re.compile(r"\b(?:(?:DEMO|SEED|MOCK|SAMPLE|FAKE|DUMMY)_[A-Z0-9_]+|[A-Z0-9_]+_(?:DEMO|SEED|MOCK|SAMPLE|FAKE|DUMMY))\b"),
     "Dati di esempio o demo non ammessi: le raccolte partono vuote e si riempiono con GolinelliAI.platform (mostra uno stato vuoto)"),
    (re.compile(r"modalit[àa]\s+demo|account\s+demo", re.I), "Niente modalità demo: la piattaforma usa gli accessi e i dati reali di Golinelli.ai"),
    (re.compile(r"\b(?:localStorage|sessionStorage)\b"), "localStorage non è condiviso né persistente: usa GolinelliAI.platform o saveData/loadData"),
)
# Only during generation (publication tolerates them thanks to the MemoryRouter shim): they break inside the sandbox.
NAVIGATION_RULES = (
    (re.compile(r"""from\s+["']react-router(?:-dom)?["']"""), "Niente react-router nelle piattaforme: usa uno stato React per le schermate (view) e apri gli elementi per id"),
    (re.compile(r"""href\s*=\s*["']#"""), "Niente link href=\"#...\": l'app gira in un iframe senza indirizzo, cambia schermata con lo stato"),
)


_SAMPLE_FILE = re.compile(r"(?:^|/)(?:seed|seeds|mock|mocks|demo|sample|samples|fixtures?)(?:[-_.][^/]*)?\.(?:tsx?|jsx?|json)$", re.I)


def rule_violations(files: list[dict], *, navigation: bool = False) -> list[tuple[str, int, str]]:
    found = []
    rules = RULES + (NAVIGATION_RULES if navigation else ())
    for file in files:
        path = str(file.get("path") or "")
        if _SAMPLE_FILE.search(path) and len(str(file.get("content") or "").strip()) > 40:
            found.append((path, 0, "File di dati di esempio non ammesso: eliminalo (scrivi il file vuoto) e togli gli import; i contenuti li crea il docente dal pannello"))
            continue
        if not path.endswith(CODE_EXT):
            continue
        content = str(file.get("content") or "")
        for pattern, message in rules:
            match = pattern.search(content)
            if match:
                found.append((path, content.count("\n", 0, match.start()) + 1, message))
    return found


def is_platform(files: list[dict]) -> bool:
    """A managed platform project: has the manifest, the teacher panel or talks to GolinelliAI.platform."""
    paths = {str(f.get("path") or "") for f in files}
    if paths & {"platform.json", "Admin.tsx", "Admin.jsx"}:
        return True
    return any(".platform." in str(f.get("content") or "") and "GolinelliAI" in str(f.get("content") or "") for f in files if str(f.get("path") or "").endswith(CODE_EXT))


# Platform-provided hook: every screen loads its lists the same way, so parallel writers cannot disagree on its signature.
USE_COLLECTION_PATH = "hooks/useCollection.ts"
USE_COLLECTION = """import { useCallback, useEffect, useRef, useState } from 'react'

/** Fornito dalla piattaforma (non riscriverlo). Carica una lista con `load` (una funzione di data/platform.ts),
 *  la ricarica ogni `pollMs` mentre la pagina è visibile e quando chiami `reload()` (es. dopo un salvataggio). */
export function useCollection<T>(load: () => Promise<T[]>, options: { pollMs?: number; deps?: unknown[] } = {}) {
  const [items, setItems] = useState<T[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const loadRef = useRef(load)
  loadRef.current = load
  const reload = useCallback(async () => {
    try {
      if (typeof loadRef.current !== 'function') throw new Error('useCollection vuole una funzione, es. useCollection(() => listItems())')
      setItems(await loadRef.current())
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }, [])
  const pollMs = options.pollMs ?? 10000
  const deps = options.deps ?? []
  useEffect(() => {
    setLoading(true)
    void reload()
    if (!pollMs) return
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') void reload() }, pollMs)
    return () => window.clearInterval(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reload, pollMs, ...deps])
  return { items, loading, error, reload, setItems }
}
"""

# Added to the architect's format in platform mode: the whole data layer is written ONCE, as shared files every writer sees.
ARCHITECT_ADDENDUM = """

PIATTAFORMA — STRATO DATI (obbligatorio, sostituisce le indicazioni su data.ts e dati demo):
Tra i FILE CONDIVISI del punto 5 scrivi TU, completi e coerenti tra loro:
- platform.json: tutte le raccolte (key, label, mode, fields) e gli events; chiavi solo minuscole/cifre/_.
- types.ts: per ogni raccolta un tipo con gli STESSI nomi di campo di platform.json (più `id: string` e `published?: boolean`).
- data/platform.ts: l'UNICO modulo che chiama (window as any).GolinelliAI.platform. Per ogni raccolta funzioni con nome e
  tipi espliciti (es. `listLetture(): Promise<Lettura[]>`, `saveLettura(values: Omit<Lettura,'id'|'published'>, id?: string): Promise<Lettura>`,
  `removeLettura(id: string)`, `publishLettura(id: string, visible: boolean)`), più `track(event, data)`; convertono {id, values, published}
  nei tipi di types.ts e propagano l'errore «[codice] motivo».
- hooks/useCollection.ts è GIÀ fornito dalla piattaforma: non scriverlo e non metterlo nel piano. Firma:
  `useCollection<T>(load: () => Promise<T[]>, options?: { pollMs?: number; deps?: unknown[] }) → { items, loading, error, reload, setItems }`,
  si usa SOLO con una funzione: `useCollection(() => listLetture())`.
Nel piano NON mettere data.ts, seed, mock o dati di esempio: le raccolte partono vuote. Admin.tsx (pannello docente) va nel piano
come App.tsx, con le sue schermate."""


def generation_issues(files: list[dict]) -> list[tuple[str, int, str]]:
    """Platform checks for the generation gate: platform.json valid, both apps present, no forbidden patterns."""
    from pydantic import ValidationError
    from app.schemas.vibe_platform import PlatformSchema

    manifest = next((f for f in files if str(f.get("path") or "") == "platform.json"), None)
    if manifest is None:
        if not is_platform(files):
            return []
        return [("platform.json", 0, "manca platform.json nella radice: dichiara ogni raccolta usata dal codice (key, label, mode, fields) "
                                     "con le STESSE chiavi usate in data/platform.ts")]
    issues: list[tuple[str, int, str]] = []
    try:
        PlatformSchema.model_validate_json(str(manifest.get("content") or ""))
    except ValidationError as exc:
        for error in exc.errors(include_input=False)[:6]:
            where = ".".join(map(str, error["loc"]))
            issues.append(("platform.json", 0, f"{where}: {error['msg']}. Le chiavi di raccolte e campi sono solo minuscole, "
                                                 "cifre, _ o - (es. studente_id, non studenteId): aggiorna anche il codice che le usa"))
    paths = {str(f.get("path") or "") for f in files}
    if not paths & {"Admin.tsx", "Admin.jsx"}:
        issues.append(("Admin.tsx", 0, "manca Admin.tsx: il pannello docente («Gestisci») è obbligatorio nelle piattaforme"))
    issues.extend(rule_violations(files, navigation=True))
    return issues
