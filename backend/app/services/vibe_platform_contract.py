"""The contract for managed Vibe Lab applications, supplied only in platform mode."""
import json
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
    {"key":"risposta","label":"Risposta","type":"long_text","required":true}]},
  {"key":"quiz","label":"Quiz","mode":"content","fields":[
    {"key":"titolo","label":"Titolo","type":"text","required":true},
    {"key":"domande","label":"Domande","type":"json"}]}],
  "events":["lezione_aperta","esercizio_completato"]}
  Chiavi di raccolte e campi SOLO minuscole, cifre, _ o - (regola [a-z][a-z0-9_-]{0,47}): studente_id, set_id,
  creato_il; MAI camelCase (studenteId) né maiuscole, altrimenti la pubblicazione fallisce. Tipi e limiti (il server RIFIUTA con [422] ciò che non rispetta):
  text = stringa breve ≤400 caratteri (titoli, nomi); long_text = testo ≤16000; number; boolean;
  json = array o oggetto (quiz, domande, opzioni, risposte, elenchi): passalo così com'è, MAI JSON.stringify, e rileggilo
  già come array/oggetto (niente JSON.parse); image = immagine: il data URL restituito da generateImage OPPURE l'id di upload
  — mostrala con <img src={valore}> se inizia con "data:", altrimenti con l'URL di mediaUrl(id); file = id di upload (PDF, testo).
  Mai mettere dati strutturati o immagini in un campo text.
  Un campo json può arrivare vuoto ({} o []) o di forma diversa da quella attesa: mai stamparlo direttamente in JSX ({valore} con oggetto/array = pagina bianca
  «Objects are not valid as a React child»); mostra proprietà o stringhe, e per gli elenchi usa Array.isArray(v) ? v : [] prima di .map().
  RICETTA FILE SCELTI DALL'UTENTE (foto, immagini, PDF, documenti): <input type="file" accept="image/png,image/jpeg,image/webp"
  (o "application/pdf,.txt,.csv")> con <label> visibile → const { id } = await uploadAsset(coll, file) (da hooks/useAsset.ts,
  fornito) → salva QUELL'id nel campo image/file del record. Per mostrarlo: const src = useAssetUrl(record.immagine). MAI salvare
  il risultato di mediaUrl (è un blob: temporaneo che il server rifiuta), MAI FileReader/base64 per file dell'utente, MAI URL
  esterni. Nomi dei campi senza «_url» (immagine, scheda_pdf). Mostra nome del file, stato «Caricamento…» ed eventuale errore.
  La raccolta che riceve allegati DEVE avere un campo type image o file.
  Formati accettati: PNG, JPEG, WebP, PDF, testo UTF-8, max 10 MB. Modalità:
  content: il docente scrive, gli studenti leggono (ciò che il docente salva è visibile subito agli studenti);
  personal: ogni studente scrive e legge i propri record, il docente li legge tutti;
  community: record propri più quelli pubblicati dal docente. Non cambiare chiavi o tipi di raccolte in uso.
- API (unico canale: (window as any).GolinelliAI.platform; ogni metodo restituisce una Promise e può rifiutare con un messaggio
  «[codice] motivo»: mostralo all'utente, non ingoiarlo):
  me() → {role, mode, name, key}: role è owner|editor|reviewer|participant|viewer, mode è "app" o "admin", name è il nome
  VERO di chi è collegato (nickname dello studente o nome del docente), key la sua chiave tecnica.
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
  track(evento, {item, value}) per progressi e KPI: usa SOLO eventi dichiarati in "events" (es. tempo, esercizio aperto)
  oppure i TRE EVENTI DI VALUTAZIONE standard, sempre accettati senza dichiararli; il server registra anche aperture e salvataggi.
  VALUTAZIONE (obbligatoria se l'app fa domande, quiz, esercizi o giochi con risposte giuste/sbagliate): il docente valuta la
  piattaforma come un compito, quindi registra OGNI risposta dello studente nel momento in cui viene data:
    track('risposta', {item: '<id o testo breve della domanda, max 100>', value: true|false})   ← true = corretta
    track('punteggio', {item: '<attività>', value: <0-100>})   ← a fine attività, se l'app calcola un punteggio
    track('completato', {item: '<attività>'})                  ← quando lo studente finisce un'attività
  Usa item stabili (lo stesso id per la stessa domanda) così il docente vede quali domande sono più difficili.
  Solo in Admin.tsx (permessi di gestione): list/save/remove operano su TUTTI i record e sulle bozze; publish(coll, id, visible);
  activity() → [{key, name, opens, events, last_at}] (chi è entrato e quando); events({offset, person, action}) → {items, has_more}
  (registro dettagliato). Costruisci con questi dati un cruscotto: accessi, ultimo accesso, completamenti, tempi, punteggi.
  Per preferenze e progressi privati anche GolinelliAI.loadData({key}), saveData({key,value}), deleteData({key}).
- IDENTITÀ E DOPPIO ACCESSO (regole fisse, non dimenticarle quando modifichi il progetto):
  * Lo stesso utente reale entra in App.tsx (studente) o in Admin.tsx (docente, da «Gestisci»). Chi è lo dice SOLO me():
    saluta e mostra l'utente con `(await me()).name`; non chiedere mai il nome con un campo, non usare «Studente» fisso
    (solo come ripiego mentre me() carica).
  * Nei record NON salvare nome o id dello studente in campi propri (studente_id, studente_nome…): il server registra già
    l'autore di ogni record. Nei report del docente il nome si legge da `author_name` (chi ha scritto), la persona si
    raggruppa con `author`; author è una chiave tecnica (es. «student:…»): MAI mostrarla a schermo.
  * Il registro attività (activity/events) riporta `name`: usalo, non `key`.
  * Se il docente chiede «mostra il nome dello studente», correggi tutti e due i lati: App.tsx (me().name) e i report di Admin.tsx (author_name).
- STRUMENTI GOLINELLI.AI DENTRO LA PIATTAFORMA (usali quando il docente li chiede):
  * Teacherbot in pagina: dichiara in platform.json `"teacherbots":[{"id":"<id dal catalogo>","label":"Tutor frazioni"}]`
    (SOLO id del CATALOGO TEACHERBOT del docente, se presente in questo messaggio; mai inventarli). Nella pagina:
    `GolinelliAI.teacherbot.info({bot: id})` → {name, synopsis, color, proactive_message} e
    `GolinelliAI.teacherbot.chat({bot: id, content})` → {response} (testo markdown; la conversazione continua da sola: per
    ricominciare `GolinelliAI.teacherbot.reset({bot: id})`). Costruisci un pannello chat vero nella pagina (elenco messaggi,
    casella di testo, invio, «sta scrivendo…», errori), con il nome del bot e il messaggio iniziale proactive_message se c'è.
    Il docente ritrova le conversazioni degli studenti nel teacherbot.
  * Canvas intelligente: `GolinelliAI.canvas.open({title, intro, items:[{question, answer, correct_answer, correct, note}]})`
    → {url, opened}: crea una lavagna dello studente (il docente è collaboratore) con gli esercizi e gli errori (quelli
    sbagliati in evidenza con una scheda «Riprova») e la apre in una nuova scheda di Golinelli.ai con lo stesso accesso.
    Chiamalo SOLO dal click di un pulsante (es. «Approfondisci nel Canvas intelligente» alla fine di un quiz), passando le
    domande vere e le risposte date. Se opened è false mostra «Il browser ha bloccato la nuova scheda: usa il link qui sopra».
- Il docente che salva un record `content` lo rende subito visibile agli studenti: dopo le modifiche gli studenti vedono i
  cambiamenti ricaricando la lista (rileggila ogni ~10 secondi con setInterval mentre la pagina è visibile).
- Ogni schermata che mostra dati li RICARICA quando viene aperta (non solo all'avvio dell'app) e dopo ogni salvataggio:
  es. dopo aver completato un esercizio, «I miei progressi» deve già mostrarlo; aspetta la fine di save prima di cambiare schermata.
- Punteggi e stati inviati con track sono dichiarazioni dell'app. Non inserire credenziali, dati personali o soluzioni
  riservate negli eventi.
- Servizi AI disponibili anche dopo la pubblicazione (addebitati all'utente collegato): GolinelliAI.chat({content, history})
  → {response}; GolinelliAI.json({prompt, schema}) → oggetto/array già parsato (se ti serve un array accetta anche
  un oggetto che lo contiene, es. {esercizi:[...]}); solo in Admin.tsx
  GolinelliAI.generateImage({prompt}) → {image_url} (un data URL JPEG compatto: salvalo così com'è in un campo di type image del
  record, es. copertina, e mostralo con <img src>; MAI in un campo text). Usali dal pannello docente per generare contenuti (quiz, testi, immagini) e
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
- Identità: il nome dell'utente collegato viene da me().name; l'autore dei record lo registra il server (author_name nei
  report): mai campi «nome studente» o «id studente» nelle raccolte.
- Strumenti di Golinelli.ai utilizzabili nella piattaforma: un teacherbot della libreria del docente come chat in pagina, e
  un Canvas intelligente (lavagna con esercizi ed errori) che lo studente apre in una nuova scheda.
- Due app: App.tsx per gli STUDENTI, Admin.tsx = «Gestisci», il back-end del DOCENTE (crea/modifica/pubblica contenuti,
  vede chi è entrato, progressi, tempi, punteggi). Pianifica sempre entrambe e le loro schermate.
- L'accesso è quello di Golinelli.ai: niente login, registrazione, password, ruoli inventati o utenti demo. Ruoli = docente
  (Admin.tsx) e studenti (App.tsx); i co-docenti gestiscono come il docente.
- Dati = raccolte di platform.json: content (scrive il docente, leggono gli studenti), personal (ogni studente i propri,
  il docente tutti), community. Niente dati di esempio nel codice: le raccolte partono vuote con stati vuoti curati.
- KPI per il docente tramite eventi (track): aperture, tempi e, per ogni domanda o esercizio, gli eventi di valutazione
  standard risposta / punteggio / completato (la piattaforma compare tra i Compiti della sessione con i risultati per studente).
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


# Identity mistakes seen in real projects: the technical author key shown as a name, or the student's identity stored by hand.
DATA_RULES = (
    (re.compile(r"(?:const|let)\s+(\w+)\s*=\s*await\s+[\w.()\s]*mediaUrl\([^)]*\)[\s\S]{0,240}?\b(?:set\w+|onChange|on\w+)\(\s*\1\s*\)"),
     "Dopo upload salva nel record l'id dell'asset, non l'URL di mediaUrl (blob: temporaneo, il server lo rifiuta): "
     "usa uploadAsset e useAssetUrl da hooks/useAsset.ts"),
    (re.compile(r"\b\w+\s*:\s*JSON\.stringify\("),
     "Non serializzare i dati con JSON.stringify nei record: dichiara il campo con type json in platform.json e passa l'array/oggetto così com'è"),
)

IDENTITY_RULES = (
    (re.compile(r"\b\w*(?:nome|name)\w*\s*:\s*[^,\n}]*\.author\b(?!_name)", re.I),
     "author è una chiave tecnica («student:…»): per il nome di chi ha scritto usa author_name, e me().name per l'utente collegato"),
    (re.compile(r"\bstudente_(?:id|nome)\s*:\s*[^,\n}]*\b(?:nome|name)\b"),
     "Non salvare nome o id dello studente nei record: il server registra l'autore (author/author_name)"),
)

_SAMPLE_FILE = re.compile(r"(?:^|/)(?:seed|seeds|mock|mocks|demo|sample|samples|fixtures?)(?:[-_.][^/]*)?\.(?:tsx?|jsx?|json)$", re.I)


def rule_violations(files: list[dict], *, navigation: bool = False) -> list[tuple[str, int, str]]:
    found = []
    rules = RULES + IDENTITY_RULES + (DATA_RULES + NAVIGATION_RULES if navigation else ())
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

USE_ASSET_PATH = "hooks/useAsset.ts"
USE_ASSET = """import { useEffect, useState } from 'react'

/** Fornito dalla piattaforma (non riscriverlo). Campi image/file: nel record si salva SEMPRE l'id restituito da
 *  uploadAsset (oppure il data URL di generateImage), MAI un URL. Per mostrarli: useAssetUrl(valore) → URL pronto per
 *  <img src> o <a href> (null mentre carica o se il valore è vuoto); fuori da React resolveAssetUrl(valore). */
const platform = () => {
  const api = (window as any)?.GolinelliAI?.platform
  if (!api) throw new Error('Piattaforma non disponibile: ricarica la pagina')
  return api
}

export async function uploadAsset(collection: string, file: File): Promise<{ id: string; name: string; media_type: string }> {
  return platform().upload(collection, file)
}

/** Id di upload (o data URL) → URL utilizzabile fuori da React, es. per scaricare il file. I blob: creati li revoca il chiamante. */
export async function resolveAssetUrl(value: string): Promise<string> {
  if (!value) throw new Error('Nessun file da aprire')
  if (value.startsWith('data:') || value.startsWith('blob:') || value.startsWith('http')) return value
  return await platform().mediaUrl(value)
}

export function useAssetUrl(value?: string | null): string | null {
  const [url, setUrl] = useState<string | null>(value && value.startsWith('data:') ? value : null)
  useEffect(() => {
    if (!value) { setUrl(null); return }
    if (value.startsWith('data:')) { setUrl(value); return }
    let alive = true
    let made: string | null = null
    setUrl(null)
    Promise.resolve(platform().mediaUrl(value)).then((next: string) => {
      if (alive) { made = next; setUrl(next) } else if (next.startsWith('blob:')) URL.revokeObjectURL(next)
    }).catch(() => { if (alive) setUrl(null) })
    return () => { alive = false; if (made && made.startsWith('blob:')) URL.revokeObjectURL(made) }
  }, [value])
  return url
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
- hooks/useAsset.ts è GIÀ fornito: `uploadAsset(coll, file) → {id, name, media_type}` per caricare (nel record salvi l'id) e
  `useAssetUrl(valore) → string | null` per mostrare un campo image/file (id o data URL); `resolveAssetUrl(valore) → Promise<string>`
  fuori da React (es. pulsante Scarica). Non usare mediaUrl direttamente e non riscrivere hooks/useAsset.ts.
  Nomi dei campi image/file senza «_url» (immagine, scheda_pdf): contengono un id, non un indirizzo.
Nel piano NON mettere data.ts, seed, mock o dati di esempio: le raccolte partono vuote. Admin.tsx (pannello docente) va nel piano
come App.tsx, con le sue schermate."""


_IMAGE_KEY = re.compile(r"(?:^|_)(?:image|immagine|img|foto|photo|picture|cover|copertina|thumbnail|avatar)(?:_url|_data)?(?:$|_)", re.I)
# foto_id, image_ids, cover_count… reference or count an image, they do not hold one: text is right for them.
_IMAGE_REF = re.compile(r"_(?:id|ids|ref|refs|key|keys|count|num|n|totale|total)$", re.I)
_STRUCTURED_KEY = re.compile(r"(?:^|_)(?:questions|domande|options|opzioni|answers|risposte|items|elementi|quiz|steps|passaggi|choices|scelte)(?:$|_)", re.I)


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
    else:
        # Field types that cannot hold what their name says (the server would refuse every real save with 422).
        schema = json.loads(str(manifest.get("content") or "{}"))
        for coll in schema.get("collections") or []:
            for field in coll.get("fields") or []:
                key, kind = str(field.get("key") or ""), field.get("type")
                if kind in {"text", "long_text"} and _IMAGE_KEY.search(key) and not _IMAGE_REF.search(key):
                    issues.append(("platform.json", 0, f"{coll.get('key')}.{key} è {kind} ma contiene un'immagine: dichiaralo type image "
                                                         "(accetta il data URL di generateImage o l'id di upload) e mostralo con <img src>"))
                elif kind == "text" and _STRUCTURED_KEY.search(key):
                    issues.append(("platform.json", 0, f"{coll.get('key')}.{key} è text (max 400 caratteri) ma contiene un elenco: dichiaralo "
                                                         "type json e salva l'array così com'è, senza JSON.stringify/JSON.parse"))
    paths = {str(f.get("path") or "") for f in files}
    if not paths & {"Admin.tsx", "Admin.jsx"}:
        issues.append(("Admin.tsx", 0, "manca Admin.tsx: il pannello docente («Gestisci») è obbligatorio nelle piattaforme"))
    issues.extend(rule_violations(files, navigation=True))
    return issues


async def teacherbot_catalog(db, actor) -> str:
    """The teacher's own teacherbots, so the assistant can embed one by its real id (never invented)."""
    if not getattr(actor, "is_teacher", False):
        return ""
    from sqlalchemy import select
    from app.models.teacherbot import Teacherbot, TeacherbotStatus
    bots = (await db.execute(select(Teacherbot).where(Teacherbot.teacher_id == actor.teacher.id,
        Teacherbot.status != TeacherbotStatus.ARCHIVED, Teacherbot.enable_escape_room.is_(False))
        .order_by(Teacherbot.updated_at.desc()).limit(30))).scalars().all()
    if not bots:
        return "\n\nCATALOGO TEACHERBOT DEL DOCENTE: vuoto (se chiede un teacherbot in pagina, spiega che va prima creato nella sua libreria)."
    lines = [f"- id {bot.id} · {bot.name}" + (f" — {bot.synopsis}" if bot.synopsis else "") for bot in bots]
    return "\n\nCATALOGO TEACHERBOT DEL DOCENTE (usa questi id in platform.json \"teacherbots\"):\n" + "\n".join(lines)
