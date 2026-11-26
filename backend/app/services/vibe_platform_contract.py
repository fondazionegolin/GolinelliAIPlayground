"""The contract for managed Vibe Lab applications, supplied only in platform mode."""

MARKER = "[VIBE_PLATFORM]"

CONTRACT = """
PUBBLICAZIONE COME PIATTAFORMA GESTITA GOLINELLI.AI
- Costruisci l'interfaccia utenti con React. Login e pannello amministrativo appartengono alla pagina Golinelli.ai che ospita l'app. Mostra i contenuti appena la sessione è disponibile e usa schermate di caricamento ed errore per il ripristino. Evita form di login, account dimostrativi e password nell'app generata.
- Scrivi nella radice platform.json (JSON valido, pubblicato separatamente dal codice app), per esempio:
{"collections":[
  {"key":"materiali","label":"Materiali","mode":"content","fields":[
    {"key":"titolo","label":"Titolo","type":"text","required":true},
    {"key":"descrizione","label":"Descrizione","type":"long_text"},
    {"key":"copertina","label":"Copertina","type":"image"},
    {"key":"dispensa","label":"Dispensa","type":"file"}]},
  {"key":"consegne","label":"Consegne","mode":"personal","fields":[
    {"key":"titolo","label":"Titolo","type":"text","required":true},
    {"key":"risposta","label":"Risposta","type":"long_text","required":true}]}],
  "events":["lezione_aperta","attivita_completata"]}
- Adatta raccolte, campi ed eventi al brief. Chiavi stabili: [a-z][a-z0-9_-]{0,47}. Tipi: text, long_text, number, boolean, image, file.
  content: il docente prepara bozze e pubblica; gli utenti leggono le versioni pubblicate. personal: ciascun
  partecipante legge e scrive i suoi record; l'amministratore può consultarli. community: consegne proprie
  più contenuti approvati e pubblicati dalla moderazione. Non cambiare chiavi o tipi delle raccolte in uso.
- Usa SOLO (window as any).GolinelliAI.platform per dati, file, ruolo ed eventi in modalità piattaforma:
  await platform.list("materiali", {offset: 0}) → {items: [{id, values, published, own, updated_at}], has_more}
  await platform.save("consegne", {titolo:"...", risposta:"..."}, {id: recordId, requestId})
    → record. Ometti id per creare, riusa requestId (UUID) se ritenti lo stesso salvataggio.
  await platform.remove("consegne", recordId); await platform.me() → {role}
  await platform.upload("consegne", file) → {id, name, media_type}; salva id in un campo file o image.
  await platform.mediaUrl(assetId) → URL blob per img o link di download. Revoca l'URL al termine.
  await platform.track("lezione_aperta", {item: id, value: "facoltativo"}); usa solo eventi dichiarati.
- I ruoli restituiti da platform.me() sono owner, editor, reviewer, participant e viewer. L'accesso amministrativo è nel pannello Golinelli.ai. Per preferenze e progressi privati sono disponibili anche GolinelliAI.loadData({key}), saveData({key,value}) e deleteData({key}).
- Il registro server conserva aperture e operazioni persistenti. I punteggi o stati registrati dall'app sono
  dichiarazioni dell'app. Non inserire credenziali, dati personali, soluzioni riservate o testi integrali negli eventi.
- Evita fetch esterni, iframe, CDN, font remoti o servizi AI dal browser. Gestisci dati vuoti, caricamento
  ed errori; i contenuti vengono normalmente aggiunti dal docente dopo la pubblicazione. Tieni eventuali asset
  statici negli import del progetto. Per file gestiti usa mediaUrl. Solo il runtime gestito abilita questi metodi.
"""
