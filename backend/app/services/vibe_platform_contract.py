"""The contract for managed Vibe Lab applications, supplied only in platform mode."""

MARKER = "[VIBE_PLATFORM]"

CONTRACT = """
PIATTAFORMA GOLINELLI.AI (progetto gestito)
Stai costruendo una vera piattaforma che usa i servizi interni di Golinelli.ai: accesso, dati, ruoli, progressi. Non è una demo.
- Due app React nello stesso progetto, entrambe con `export default function`:
  App.tsx = app degli STUDENTI della sessione. Admin.tsx = pannello DOCENTE (back-end), invisibile agli studenti, su misura
  del brief (esercizi, lezioni, classifica, report, gestione di un gioco, ecc.). Possono condividere componenti e stili.
- Ogni file importato con `import X from` deve avere `export default`; se usi `import { X }` l'export deve essere con nome. Non mescolare i due stili.
- Navigazione: niente BrowserRouter/HashRouter né window.location/history (l'app gira in un iframe isolato): usa uno stato React per le schermate o MemoryRouter.
- L'accesso lo gestisce Golinelli.ai (come «Accedi con Google»): lo studente apre il link e, se è già connesso, entra; altrimenti
  vede il login di piattaforma. Dentro le app l'utente è SEMPRE già autenticato. VIETATO: form di login o registrazione,
  campi password, utenti o credenziali demo, costanti DEMO_*, modalità demo, localStorage/sessionStorage. Nessun dato inventato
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
  Chiavi stabili [a-z][a-z0-9_-]{0,47}. Tipi: text, long_text, number, boolean, image, file. Modalità:
  content: il docente scrive, gli studenti leggono (ciò che il docente salva è visibile subito agli studenti);
  personal: ogni studente scrive e legge i propri record, il docente li legge tutti;
  community: record propri più quelli pubblicati dal docente. Non cambiare chiavi o tipi di raccolte in uso.
- API (unico canale: (window as any).GolinelliAI.platform; ogni metodo restituisce una Promise e può rifiutare con un messaggio
  «[codice] motivo»: mostralo all'utente, non ingoiarlo):
  me() → {role, mode}: role è owner|editor|reviewer|participant|viewer, mode è "app" o "admin".
  list(coll, {offset}) → {items:[{id, values, published, own, updated_at, author?}], has_more}
  save(coll, values, {id, requestId}) → record (senza id crea; riusa requestId UUID se ritenti)
  remove(coll, id); upload(coll, file) → {id, name, media_type}; mediaUrl(assetId) → URL blob (revocalo dopo l'uso)
  track(evento, {item, value}) per progressi e KPI: usa SOLO eventi dichiarati in "events" (es. tempo, punteggio, esercizio
  completato); il server registra anche aperture e salvataggi.
  Solo in Admin.tsx (permessi di gestione): list/save/remove operano su TUTTI i record e sulle bozze; publish(coll, id, visible);
  activity() → [{key, name, opens, events, last_at}] (chi è entrato e quando); events({offset, person, action}) → {items, has_more}
  (registro dettagliato). Costruisci con questi dati un cruscotto: accessi, ultimo accesso, completamenti, tempi, punteggi.
  Per preferenze e progressi privati anche GolinelliAI.loadData({key}), saveData({key,value}), deleteData({key}).
- Il docente che salva un record `content` lo rende subito visibile agli studenti: dopo le modifiche gli studenti vedono i
  cambiamenti ricaricando la lista (rileggila ogni ~10 secondi con setInterval mentre la pagina è visibile).
- Punteggi e stati inviati con track sono dichiarazioni dell'app. Non inserire credenziali, dati personali o soluzioni
  riservate negli eventi.
- Evita fetch esterni, iframe, CDN, font remoti o servizi AI dal browser: la piattaforma gira in una sandbox senza rete. Asset
  statici negli import del progetto; file caricati con upload e mediaUrl. Gestisci caricamento, errore e dati vuoti.
- Se il docente segnala che qualcosa non funziona (accesso, dati che non compaiono, pannello vuoto), controlla in ordine:
  1) platform.json dichiara la raccolta usata dal codice, con chiavi e tipi identici; 2) l'app legge/scrive la raccolta giusta
  e gestisce l'errore «[codice] motivo»; 3) Admin.tsx esiste e usa le API di gestione; 4) nessun login/demo/localStorage è
  rimasto nel codice. Correggi i file; l'accesso e la sessione si regolano dal menu Pubblica/Gestisci, non dal codice.
"""
