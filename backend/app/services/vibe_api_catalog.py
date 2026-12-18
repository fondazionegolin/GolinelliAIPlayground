"""Single source of truth for `window.GolinelliAI`, the platform runtime generated Vibe Lab apps can call.

Three things used to drift apart: what the prompts promise, what the runtimes implement (Sandpack preview, published platform
frame, QA stub) and what the build gate checks. Models then called APIs that do not exist (`GolinelliAI.vision` in a published
platform, `analyzeImage`, `generateText`...) and the app broke at runtime. Now:

* the prompt reference block is GENERATED from CATALOG (`reference(platform)`),
* the gate rejects any `GolinelliAI.<name>` outside CATALOG, or not available in the runtime the project targets (`issues(files)`).

Runtimes: "draft" = ordinary Vibe Lab project (and the editor preview); "app" = student side of a published platform (App.tsx);
"admin" = teacher side (Admin.tsx). When a runtime changes, change ONLY this table (and the matching runtime code).
"""
from __future__ import annotations

import difflib
import re
from dataclasses import dataclass

from app.services.js_imports import code_mask


@dataclass(frozen=True)
class Api:
    name: str          # "vision", "platform.list", "ml.face"
    signature: str
    returns: str
    note: str = ""
    runtimes: frozenset = frozenset({"draft", "app", "admin"})
    group: str = "ai"  # ai | data | platform | device | voice | tools


_ALL = frozenset({"draft", "app", "admin"})
_DRAFT = frozenset({"draft"})
_PLATFORM = frozenset({"app", "admin"})
_ADMIN = frozenset({"admin", "draft"})

CATALOG: dict[str, Api] = {a.name: a for a in [
    # --- AI services (billed to the signed-in user) ---
    Api("chat", "chat({content, history?})", "{response: string}", "history = [{role:'user'|'assistant', content}] (ultimi 12 messaggi). Il ruolo/persona va scritto nel primo messaggio o in content.", _ALL),
    Api("chatStream", "chatStream({content, history?, system?, onToken?(testoCompleto, delta)})", "Promise<{response}>", "risposta a pezzi (nelle piattaforme pubblicate arriva in un unico pezzo).", _ALL),
    Api("json", "json({prompt, schema, history?})", "oggetto/array già parsato", "schema = esempio della forma attesa, per esempio {domande:[{testo:'',opzioni:['']}]}. Mai JSON.parse sul risultato.", _ALL),
    Api("vision", "vision({image, prompt?})", "{response: string}", "analizza/descrive/legge una foto: image = data URL (FileReader o canvas.toDataURL, meglio ≤1600px) oppure URL https.", _ALL),
    Api("generateImage", "generateImage({prompt})", "{image_url: string}", "nelle piattaforme pubblicate SOLO in Admin.tsx (docente): restituisce un data URL JPEG da salvare in un campo type image.", _ADMIN),
    Api("places", "places({query?, lat?, lon?, limit?, country?, zoom?})", "Array<{name,label,lat,lon,type}>", "ricerca luoghi e geocodifica inversa (OpenStreetMap). Le coordinate vengono sempre da qui.", _ALL),
    Api("map", "map(container, {center?:[lat,lon], zoom?, markers?:[{lat,lon,label,popup,color,icon}], route?:[[lat,lon]], fitBounds?, onclick?, onmarkerclick?})", "oggetto mappa (setView, setMarkers, addMarker, setRoute, fitBounds, destroy)", "mappa OpenStreetMap interattiva servita dalla piattaforma (nessuna libreria, funziona in bozza e pubblicato). Mai leaflet/tile esterni.", _ALL),
    Api("geo.get", "geo.get({highAccuracy?, maxAgeMs?})", "Promise<{lat,lon,accuracy,altitude,heading,speed,timestamp}>", "posizione GPS attuale (il browser chiede il permesso). Errori in italiano con istruzioni.", _ALL, "device"),
    Api("geo.watch", "geo.watch(cb, {intervalMs?, onError?})", "funzione di stop", "aggiorna la posizione ogni ~2 s. Helper: geo.distance(a,b) in metri, geo.bearing(a,b) in gradi.", _ALL, "device"),
    Api("geo.distance", "geo.distance({lat,lon}, {lat,lon})", "metri", "distanza tra due punti.", _ALL, "device"),
    Api("geo.bearing", "geo.bearing({lat,lon}, {lat,lon})", "gradi 0-360", "direzione dal primo al secondo punto.", _ALL, "device"),
    Api("sensors.orientation", "sensors.orientation.read() | sensors.orientation.watch(cb, {intervalMs?, onError?})", "{alpha,beta,gamma,heading} / funzione di stop", "bussola e inclinazione (solo telefoni/tablet; heading = gradi dal nord).", _ALL, "device"),
    Api("sensors.motion", "sensors.motion.read() | sensors.motion.watch(cb, {intervalMs?, onError?})", "{acceleration, accelerationIncludingGravity, rotationRate} / funzione di stop", "accelerometro e giroscopio.", _ALL, "device"),
    Api("camera.attach", "camera.attach(canvasEl, {facingMode?:'environment'|'user', fps?, mirror?, maxWidth?, onFrame?(ctx,canvas), onError?})", "Promise<{stop()}>", "mostra la fotocamera su un <canvas>; in onFrame disegni sopra (realta' aumentata, mirini, marker). Chiama stop() quando esci.", _ALL, "device"),
    Api("camera.frame", "camera.frame({maxWidth?, quality?})", "Promise<dataURL JPEG>", "un fotogramma (da passare a vision()).", _ALL, "device"),
    Api("camera.start", "camera.start({facingMode?})", "Promise", "", _ALL, "device"),
    Api("camera.stop", "camera.stop()", "Promise", "", _ALL, "device"),
    Api("permissions.request", "permissions.request(['geo','camera','sensors'])", "Promise<{geo?,camera?,sensors?}>", "mostra UN pulsante «Consenti» e chiede tutti i permessi insieme (necessario su iPhone per i sensori). Chiamala al clic su «Inizia».", _ALL, "device"),
    Api("me", "me()", "{name, role, key?}", "utente collegato.", _ALL),
    # --- persistence ---
    Api("saveData", "saveData({key, value})", "Promise", "stato privato dell'utente per questa app (valore JSON ≤200 KB).", _ALL, "data"),
    Api("loadData", "loadData({key})", "Promise<{key, value}>", "value è null se non esiste.", _ALL, "data"),
    Api("deleteData", "deleteData({key})", "Promise", "", _ALL, "data"),
    Api("auth.register", "auth.register({username, password, name?, profile?})", "Promise<user {id, username, name, profile}>", "account DEMO della pagina, salvato sul server: resta valido alle visite successive e su altri dispositivi. Dopo register/login l'utente è collegato e saveData/loadData/files diventano i SUOI dati. Errore 409 se il nome esiste già.", _DRAFT, "data"),
    Api("auth.login", "auth.login({username, password})", "Promise<user>", "errore con messaggio in italiano se le credenziali sono sbagliate.", _DRAFT, "data"),
    Api("auth.logout", "auth.logout()", "Promise<null>", "", _DRAFT, "data"),
    Api("auth.current", "auth.current()", "Promise<user|null>", "chiamala all'avvio: se l'utente si era già collegato in passato lo ritrovi qui (niente nuovo login).", _DRAFT, "data"),
    Api("auth.updateProfile", "auth.updateProfile({name?, profile?})", "Promise<user>", "profile = oggetto JSON ≤20 KB (unito al precedente).", _DRAFT, "data"),
    Api("files.upload", "files.upload(fileOrDataUrl, {name?})", "Promise<{id, url, name, media_type, size_bytes}>", "carica sul server un File (input type=file), un Blob o un data URL: PNG/JPEG/WebP, PDF, txt/csv fino a 8 MB. `url` è permanente e va direttamente in <img src>: salvalo con saveData.", _DRAFT, "data"),
    Api("files.list", "files.list()", "Promise<Array<{id, url, name, media_type, size_bytes}>>", "i file caricati da questo utente.", _DRAFT, "data"),
    Api("files.remove", "files.remove(id)", "Promise", "", _DRAFT, "data"),
    Api("shared.get", "shared.get(key)", "valore|null", "stato condiviso da TUTTI gli utenti dell'app.", _DRAFT, "data"),
    Api("shared.set", "shared.set(key, value)", "valore", "", _DRAFT, "data"),
    Api("shared.append", "shared.append(key, item)", "lista", "aggiunge a una lista lato server senza sovrascritture.", _DRAFT, "data"),
    Api("shared.subscribe", "shared.subscribe(key, cb, {intervalMs?})", "funzione di stop", "", _DRAFT, "data"),
    # --- platform data (managed platforms) ---
    Api("platform.list", "platform.list(collection, {offset?})", "{items, has_more}", "", _PLATFORM, "platform"),
    Api("platform.save", "platform.save(collection, values, {id?, draft?})", "record", "", _PLATFORM, "platform"),
    Api("platform.remove", "platform.remove(collection, id)", "", "", _PLATFORM, "platform"),
    Api("platform.upload", "platform.upload(collection, file)", "{id}", "", _PLATFORM, "platform"),
    Api("platform.mediaUrl", "platform.mediaUrl(id)", "Promise<string>", "", _PLATFORM, "platform"),
    Api("platform.track", "platform.track(action, {item?, value?})", "", "", _PLATFORM, "platform"),
    Api("platform.me", "platform.me()", "{role, mode, name, key}", "", _PLATFORM, "platform"),
    Api("platform.publish", "platform.publish(collection, id, visible?)", "", "solo Admin.tsx.", _PLATFORM, "platform"),
    Api("platform.activity", "platform.activity()", "", "solo Admin.tsx.", _PLATFORM, "platform"),
    Api("platform.events", "platform.events({offset?, person?, action?})", "", "solo Admin.tsx.", _PLATFORM, "platform"),
    # --- Golinelli tools ---
    Api("teacherbot.info", "teacherbot.info({bot})", "{...}", "bot = id dal catalogo teacherbot dichiarato in platform.json.", _ALL, "tools"),
    Api("teacherbot.chat", "teacherbot.chat({bot, content})", "{response}", "", _ALL, "tools"),
    Api("teacherbot.reset", "teacherbot.reset({bot})", "", "", _ALL, "tools"),
    Api("canvas.open", "canvas.open({title, intro?, items?})", "{url, opened}", "apre un Canvas intelligente (solo piattaforme pubblicate, da un click).", _PLATFORM, "tools"),
    # --- voice (browser, local, free) ---
    Api("speak", "speak(text, {lang?, rate?, pitch?})", "Promise<void>", "sintesi vocale del browser.", _ALL, "voice"),
    Api("stopSpeaking", "stopSpeaking()", "", "", _ALL, "voice"),
    Api("listen", "listen({lang?, onPartial?})", "Promise<string>", "dettatura del browser (Chrome/Edge).", _DRAFT, "voice"),
    # --- device / on-device ML ---
    Api("media.camera", "media.camera({facingMode?})", "Promise<MediaStream>", "", _DRAFT, "device"),
    Api("media.microphone", "media.microphone()", "Promise<MediaStream>", "", _DRAFT, "device"),
    Api("media.cameraAndMicrophone", "media.cameraAndMicrophone()", "Promise<MediaStream>", "", _DRAFT, "device"),
    Api("media.attach", "media.attach(videoEl, stream)", "Promise", "", _DRAFT, "device"),
    Api("media.stop", "media.stop(stream)", "", "", _DRAFT, "device"),
    Api("ml.face", "ml.face(options?)", "tracker", "volto e tratti del viso, in locale.", _DRAFT, "device"),
    Api("ml.hand", "ml.hand(options?)", "tracker", "mani, in locale.", _DRAFT, "device"),
    Api("ml.pose", "ml.pose(options?)", "tracker", "posa del corpo, in locale.", _DRAFT, "device"),
    Api("ml.tracker", "ml.tracker(kind, options?)", "tracker", "", _DRAFT, "device"),
]}

NAMESPACES = {"platform", "teacherbot", "canvas", "ml", "media", "shared", "auth", "files", "geo", "sensors", "camera", "permissions"}
TOP_LEVEL = {name.split(".")[0] for name in CATALOG}

# What models reach for first: the real API that does the job.
ALIASES: dict[str, str] = {
    "analyzeImage": "vision", "analyseImage": "vision", "describeImage": "vision", "recognizeImage": "vision", "imageAnalysis": "vision",
    "analyze": "vision", "ocr": "vision", "readImage": "vision", "classifyImage": "vision", "image": "generateImage",
    "createImage": "generateImage", "imagine": "generateImage", "draw": "generateImage", "generateImages": "generateImage", "dalle": "generateImage",
    "ask": "chat", "complete": "chat", "generateText": "chat", "llm": "chat", "ai": "chat", "prompt": "chat", "message": "chat", "chatbot": "chat",
    "stream": "chatStream", "streamChat": "chatStream", "structured": "json", "generateJson": "json", "generateJSON": "json", "parse": "json",
    "geocode": "places", "search": "places", "maps": "map", "createMap": "map", "showMap": "map", "renderMap": "map", "location": "places", "searchPlaces": "places",
    "tts": "speak", "say": "speak", "textToSpeech": "speak", "stt": "listen", "transcribe": "listen", "speechToText": "listen", "dictate": "listen",
    "user": "me", "currentUser": "me", "whoami": "me", "getUser": "me",
    "login": "auth.login", "signIn": "auth.login", "signin": "auth.login", "register": "auth.register", "signUp": "auth.register", "signup": "auth.register",
    "logout": "auth.logout", "signOut": "auth.logout", "upload": "files.upload", "uploadFile": "files.upload", "uploadImage": "files.upload",
    "storage": "saveData", "save": "saveData", "load": "loadData", "get": "loadData", "set": "saveData", "setData": "saveData", "getData": "loadData",
    "gps": "geo.get", "position": "geo.get", "geolocation": "geo.get", "compass": "sensors.orientation", "gyro": "sensors.orientation", "microphone": "media.microphone", "face": "ml.face", "hands": "ml.hand", "pose": "ml.pose",
    "bot": "teacherbot.chat", "tutor": "teacherbot.chat",
}

_USE = re.compile(r"\bGolinelliAI\s*(?:\?\.|\.)\s*([A-Za-z_$][\w$]*)(?:\s*(?:\?\.|\.)\s*([A-Za-z_$][\w$]*))?")
_DESTRUCTURE = re.compile(r"\{([^{}]*)\}\s*=\s*(?:window\s*\.\s*)?GolinelliAI\b(?!\s*\.)")


def _runtime_of(path: str, platform: bool, admin_files: set[str], app_files: set[str]) -> str | None:
    if not platform:
        return "draft"
    if path in admin_files and path not in app_files:
        return "admin"
    if path in app_files and path not in admin_files:
        return "app"
    return None  # shared by both sides (or unreachable): only runtime-independent checks apply


_IMPORT = re.compile(r"""(?:from|import)\s*\(?\s*['"](\.{1,2}/[^'"]+)['"]""")


def _resolve(from_path: str, spec: str, paths: set[str]) -> str | None:
    base = from_path.rsplit("/", 1)[0] if "/" in from_path else ""
    parts = [p for p in (base + "/" + spec).split("/") if p not in ("", ".")]
    out: list[str] = []
    for part in parts:
        if part == "..":
            if out:
                out.pop()
        else:
            out.append(part)
    target = "/".join(out)
    for candidate in (target, *(target + ext for ext in (".tsx", ".ts", ".jsx", ".js")), *(target + "/index" + ext for ext in (".tsx", ".ts", ".jsx", ".js"))):
        if candidate in paths:
            return candidate
    return None


def _reachable(entry: str, by_path: dict[str, str]) -> set[str]:
    paths = set(by_path)
    seen: set[str] = set()
    stack = [p for p in (entry, entry.replace(".tsx", ".jsx")) if p in paths]
    while stack:
        current = stack.pop()
        if current in seen:
            continue
        seen.add(current)
        for spec in _IMPORT.findall(by_path.get(current, "")):
            target = _resolve(current, spec, paths)
            if target and target not in seen:
                stack.append(target)
    return seen


def _hint(name: str, parent: str = "") -> str:
    if parent in NAMESPACES:
        options = [n.split(".", 1)[1] for n in CATALOG if n.startswith(parent + ".")]
        close = difflib.get_close_matches(name, options, n=2, cutoff=0.5)
        return f" Disponibili in {parent}: {', '.join(options)}" + (f" (forse intendevi {close[0]})" if close else "") + "."
    target = ALIASES.get(name) or ALIASES.get(name.lower())
    if not target:
        close = difflib.get_close_matches(name, sorted(TOP_LEVEL), n=1, cutoff=0.6)
        target = close[0] if close else None
    if target and target in CATALOG:
        api = CATALOG[target]
        return f" Per questo scopo esiste `GolinelliAI.{api.signature}`."
    return " Le API sono solo quelle dell'elenco «API DELLA PIATTAFORMA»: se manca una funzione, realizzala nel codice dell'app senza inventare chiamate."


_DIRECT_DEVICE = re.compile(r"navigator\s*\.\s*geolocation|\bDeviceOrientationEvent\b|\bDeviceMotionEvent\b|['\"]device(?:orientation|motion)(?:absolute)?['\"]")
_DIRECT_CAMERA = re.compile(r"getUserMedia")
_EXTERNAL_MAP = re.compile(r"""(?:from\s+['\"](?:react-)?leaflet(?:/[^'\"]*)?['\"]|require\(\s*['\"](?:react-)?leaflet|tile\.openstreetmap\.org|maps\.googleapis\.com|google\.com/maps/embed|openstreetmap\.org/export/embed)""")


def issues(files: list[dict], platform: bool = False) -> list[tuple[str, int, str]]:
    """(path, line, message) for every use of an API that does not exist, or does not exist in the runtime that file runs in."""
    by_path = {str(f.get("path") or ""): str(f.get("content") or "") for f in files}
    admin_files = _reachable("Admin.tsx", by_path) if platform else set()
    app_files = _reachable("App.tsx", by_path) if platform else set()
    found: list[tuple[str, int, str]] = []
    for path, content in by_path.items():
        if not path.lower().endswith((".ts", ".tsx", ".js", ".jsx")):
            continue
        if path not in {"hooks/useAsset.ts", "hooks/useCollection.ts"}:
            for match in _EXTERNAL_MAP.finditer(content):
                found.append((path, content.count("\n", 0, match.start()) + 1,
                              "Mappa con libreria/tile esterni (leaflet, Google Maps, tile.openstreetmap.org): nel sandbox i tile esterni sono bloccati e la mappa resta grigia. "
                              "Usa `window.GolinelliAI.map(containerEl, {center:[lat,lon], zoom, markers:[{lat,lon,label}], route, fitBounds})` e rimuovi leaflet/react-leaflet da package.json."))
                break
        if path not in {"hooks/useAsset.ts", "hooks/useCollection.ts"}:
            direct = _DIRECT_DEVICE.search(content) or (_DIRECT_CAMERA.search(content) if platform else None)
            if direct:
                found.append((path, content.count("\n", 0, direct.start()) + 1,
                              "Accesso diretto a GPS/sensori/fotocamera del browser: nel sandbox dell'app il browser lo rifiuta (\"non autorizzato\"). "
                              "Usa le API della piattaforma: `await GolinelliAI.permissions.request(['geo','camera','sensors'])` al clic su «Inizia», poi "
                              "`GolinelliAI.geo.get()/watch(cb)`, `GolinelliAI.sensors.orientation.watch(cb)`, `GolinelliAI.camera.attach(canvas, {onFrame})`."))
        if "GolinelliAI" not in content:
            continue
        if path in {"hooks/useAsset.ts", "hooks/useCollection.ts"}:
            continue
        masked = code_mask(content)
        runtime = _runtime_of(path, platform, admin_files, app_files)
        seen: set[str] = set()

        def check(name: str, parent: str, pos: int) -> None:
            full = f"{parent}.{name}" if parent else name
            if full in seen:
                return
            line = content.count("\n", 0, pos) + 1
            if parent:
                known = full in CATALOG
            else:
                known = name in TOP_LEVEL
            if not known:
                seen.add(full)
                found.append((path, line, f"`GolinelliAI.{full}` NON ESISTE nella piattaforma.{_hint(name, parent)}"))
                return
            api = CATALOG.get(full)
            if api is None:
                return  # namespace object itself (GolinelliAI.platform)
            effective = runtime if runtime else None
            if platform and effective is None:
                allowed = bool(api.runtimes & _PLATFORM)
            else:
                allowed = (effective or "draft") in api.runtimes
            if not allowed:
                seen.add(full)
                where = {"app": "nell'app studenti (App.tsx)", "admin": "nel pannello docente (Admin.tsx)", None: "nelle piattaforme pubblicate"}[effective]
                alt = {"shared": "usa le raccolte di platform.json con GolinelliAI.platform", "media": "in una piattaforma pubblicata usa GolinelliAI.camera.attach(canvas) (o camera.frame()) al posto di media.camera",
                       "ml": "il riconoscimento in tempo reale non è disponibile in una piattaforma pubblicata: per analizzare una foto usa GolinelliAI.vision({image, prompt})",
                       "listen": "la dettatura non è disponibile in una piattaforma pubblicata: usa un campo di testo",
                       "generateImage": "gli studenti non generano immagini: le genera il docente da Admin.tsx e le salva in un campo type image della raccolta (gli studenti leggono il record)",
                       "canvas": "il Canvas si apre solo dalle piattaforme pubblicate",
                       "auth": "nelle piattaforme l'identità c'è già: usa GolinelliAI.platform.me(), niente login proprio",
                       "files": "nelle piattaforme carica con GolinelliAI.platform.upload(collection, file) in un campo type image/file"}.get(full.split(".")[0], "usa un'altra API dell'elenco")
                found.append((path, line, f"`GolinelliAI.{full}` non è disponibile {where}: {alt}."))

        for m in _USE.finditer(masked):
            first, second = m.group(1), m.group(2)
            if first in NAMESPACES and second:
                check(second, first, m.start())
            else:
                check(first, "", m.start())
        for m in _DESTRUCTURE.finditer(masked):
            for part in m.group(1).split(","):
                name = part.split(":")[0].strip().split("=")[0].strip()
                if name and re.fullmatch(r"[A-Za-z_$][\w$]*", name):
                    check(name, "", m.start())
    return found


def _where(api: Api) -> str:
    r = api.runtimes
    if r == _ALL:
        return "[ovunque]"
    if r == _DRAFT:
        return "[solo progetti normali, NON nelle piattaforme pubblicate]"
    if r == _PLATFORM:
        return "[solo piattaforme pubblicate: App.tsx e Admin.tsx]"
    if r == _ADMIN:
        return "[progetti normali; nelle piattaforme SOLO in Admin.tsx (docente)]"
    return ""


def reference() -> str:
    """Prompt block listing every real API with signature and where it exists. Generated: it cannot drift from the gate.
    One block for every project kind (a model may be editing either), each line says where it is valid."""
    groups = [("ai", "AI (addebitate all'utente collegato)"), ("data", "Dati"), ("platform", "Dati della piattaforma"), ("tools", "Strumenti Golinelli"),
              ("voice", "Voce"), ("device", "Dispositivo")]
    lines = ["API DELLA PIATTAFORMA — ELENCO COMPLETO E UNICO di `window.GolinelliAI` (tutto il resto NON ESISTE: il controllo di build blocca ogni chiamata fuori elenco).",
             "Una PIATTAFORMA PUBBLICATA è un progetto con platform.json: lì valgono solo le API marcate [ovunque] o [solo piattaforme...]/Admin."]
    for key, title in groups:
        rows = [a for a in CATALOG.values() if a.group == key]
        if not rows:
            continue
        lines.append(f"{title}:")
        for api in rows:
            lines.append(f"- {api.signature} → {api.returns} {_where(api)}" + (f" — {api.note}" if api.note else ""))
    lines.append("Non esistono, per esempio: vision.analyze, analyzeImage, describeImage, generateText, ask, complete, image, search, geocode, tts, storage, getUser. "
                 "Usa i nomi esatti sopra. Ogni chiamata ha stato «in corso», errore con messaggio e «Riprova», dentro try/catch.")
    return "\n".join(lines)


def capabilities(platform: bool = False) -> str:
    """Short, non-technical list of what the platform can really do, for the interview and the spec (they must not promise more)."""
    base = ["generare immagini con l'AI" + (" (solo il docente dal pannello, gli studenti vedono il risultato)" if platform else ""),
            "analizzare/descrivere/leggere una foto caricata (visione AI)", "chatbot e assistenti AI (anche a flusso), risposte strutturate (quiz, schede, piani)",
            "ricerca luoghi e mappe (OpenStreetMap)", "sintesi vocale", "salvare dati dell'utente"] + ([] if platform else ["registrazione e login con account demo che restano validi alle visite successive", "caricare e conservare immagini e file dell'utente"])
    if platform:
        base += ["raccolte dati gestite dal docente, upload di file/immagini, teacherbot della libreria del docente, Canvas intelligente"]
        no = "NON disponibili: camera/microfono in diretta, riconoscimento viso/mani/posa in tempo reale, dettatura vocale, stato condiviso in tempo reale tra utenti (usa le raccolte), accesso a internet o API esterne."
    else:
        base += ["camera e microfono, riconoscimento viso/mani/posa in locale, dettatura vocale, stato condiviso in tempo reale tra più utenti"]
        no = "NON disponibili: accesso a internet o API esterne, servizi non elencati."
    return "CAPACITA' REALI DELLA PIATTAFORMA (non promettere funzioni oltre queste): " + "; ".join(base) + ". " + no
