"""«Eserciziario»: documents with exercises checked in the page (math, graphs, geometry, logic), beside the Python cells.

An exercise is stored in the document HTML, right after the callout that states the task, as

    <div data-type="check-exercise"><pre data-part="spec">{"kind": "answer", "fields": [...]}</pre></div>

The JSON (schema in the frontend `lib/checkExercise.ts`) says what the student does and what is right; the editor renders
it (`CheckExerciseNode`) and checks the answer in the browser. Exports (Word) turn it into a printable task without keys.
"""
from __future__ import annotations

import json
import logging
import re
import unicodedata
from functools import lru_cache
from pathlib import Path

from bs4 import BeautifulSoup

from app.services import python_exercises

logger = logging.getLogger(__name__)

_WORKBOOK = re.compile(
    r"\beserciziari[oa]?\b|\bworkbook\b|\beserciz\w*\s+(?:interattiv|verificat|verificabil|autocorrett|da\s+verificare)\w*"
    r"|\b(?:cruciverba|sudoku|scacchier\w*|scacchi)\b|\bschede?\s+(?:di\s+)?eserciz\w*", re.I)


def is_workbook(text: str) -> bool:
    """The brief asks for a workbook with checked exercises (any subject), or for a logic game the editor can check."""
    return bool(_WORKBOOK.search(text or "")) or python_exercises.is_python_workbook(text or "")


CHECK_EXERCISE_RULES = """ESERCIZI VERIFICATI IN PAGINA (questo documento è un «Eserciziario»: chi lo legge risponde nella pagina e la pagina corregge)
Ogni esercizio è: consegna nel box <div data-callout="exercise"><p><strong>Esercizio N · titolo</strong></p><p>cosa fare</p></div>
SUBITO SEGUITO dal blocco verificabile, con un JSON valido (doppi apici, niente commenti) dentro <pre data-part="spec">:
<div data-type="check-exercise"><pre data-part="spec">{"kind":"answer","fields":[{"label":"x =","answer":"2; 3","type":"equation","equation":"x^2-5x+6=0"}],"hint":"…"}</pre></div>
Tipi ("kind"), scegli quello che verifica davvero l'abilità:
- answer: campi di risposta. fields: [{"label","answer","type","unit"?,"tolerance"?,"form"?,"equation"?,"from"?}]
  type: number (accetta 3/4, 0,75, √2: usa "tolerance" per gli arrotondamenti), expression (equivalenza algebrica; "form":
  "expanded" | "factored" | "simplified" se conta la forma), equation (soluzioni separate da «;», «x = 1; y = 2» per i sistemi,
  «impossibile», «indeterminata»), text (UNA parola o un nome, confrontati alla lettera; alternative con «|»). Per frasi,
  conclusioni e ragionamenti usa SEMPRE choice: una frase scritta dallo studente non si può confrontare.
  AUTOVERIFICA OBBLIGATORIA quando possibile: "equation" = l'equazione/sistema da risolvere (es. "2x+3=7" o "x+y=3; x-y=1"),
  "from" = l'espressione di partenza da calcolare/sviluppare (es. "(x+1)^2", "3/4+1/2"); la piattaforma controlla che "answer" la rispetti.
  Scrittura matematica nei campi: 2x^2 - 3x + 1, sqrt(2), pi, (a+b)(a-b), 3/4 (niente LaTeX).
- choice: {"options":["…"],"correct":[indici da 0],"explain":"…"}; più indici = più risposte giuste. Ottimo per logica e concetti.
- order: {"items":["primo","secondo",…]} nell'ordine GIUSTO (la pagina li mescola).
- graph: piano cartesiano. {"x":[-6,6],"y":[-6,6],"functions":[{"fn":"x^2","label":"f"}],"plot":{"answer":"2x+1","label":"y"},
  "place":[{"at":[1,2]}],"fields":[…]}: "plot" = lo studente scrive la funzione e la vede; "place" = punti da segnare con un clic
  (coordinate multiple di 0,5); "functions" = grafici già disegnati da leggere. Almeno uno tra plot, place, fields.
- geometry: figura con righello e goniometro. {"points":{"A":[0,0],"B":[4,0],"C":[0,3]},"segments":["AB"],"polygons":["ABC"],
  "circles":[{"center":"A","radius":2}],"angles":["BAC"],"place":[{"name":"M","at":[2,0]}],"fields":[…]}; unità = cm, misure
  ricavabili dalla figura (lati misurabili, coordinate intere o mezze).
- crossword: {"words":[{"answer":"parola","clue":"definizione"}],"reveal":"first","bank":true}: parole del capitolo che si
  incrociano (lettere in comune), senza spazi; la griglia si genera da sola. TARALO SULLA CLASSE, deve essere FACILE:
  primaria 4-6 parole comuni di 3-7 lettere, definizioni concrete e dirette, "reveal":"first" e "bank":true;
  secondaria di primo grado 5-7 parole fino a 9 lettere, definizioni chiare con le parole del capitolo, "reveal":"first";
  superiori 6-9 parole. Mai definizioni-indovinello, giochi di parole o termini rari: lo studente deve riconoscere la parola
  appena letta la definizione. "reveal":"first" scrive la prima lettera di ogni parola, "bank":true elenca le parole.
- chess: {"fen":"…","moves":["e2e4","e7e5",…],"goal":"mate"|"best"}: posizione FEN valida, soluzione in UCI alternando mosse dello
  studente e risposte; solo posizioni semplici e sicure (matto in 1-2 classici), mai inventare analisi incerte. Nella consegna niente
  notazione da digitare né istruzioni d'uso (lo studente muove i pezzi sulla scacchiera) e nessun indizio sulla mossa.
- sudoku: {"size":4|6|9,"seed":N}: si genera da solo.
- cloze: testo da completare. {"text":"Ieri i ragazzi gioc[avano] in cortile e il [sole] tramont[ava].","bank":false,"distractors":[]}:
  tra [ ] la parte nascosta; attaccata a una parola nasconde la DESINENZA (gioc[avano]: si vede «gioc»), da sola una PAROLA
  INTERA ([sole]); alternative con | ([classe|aula]). "bank": true mostra le parole da usare (con "distractors" in più).
  Ottimo per grammatica (desinenze, coniugazioni, articoli, preposizioni), lessico, lingue straniere, definizioni.
- hangman: impiccato. {"word":"fotosintesi","clue":"definizione o indizio","lives":6}: una parola chiave del capitolo da indovinare
  lettera per lettera (anche con spazi o apostrofi).
- map: esercizio sulla carta geografica (vedi MAPPE per "base", nomi e coordinate).
  "mode":"find" → {"kind":"map","base":"italy","mode":"find","targets":["Lombardia","Veneto"]}: lo studente clicca le aree nell'ordine;
  "mode":"name" → stessi "targets": le aree compaiono numerate e lo studente ne scrive il nome (alternative con «|»);
  "mode":"place" → {"kind":"map","base":"europe","mode":"place","places":[{"name":"Parigi","at":[2.35,48.86]}],"tolerance":150}:
  clicca dove si trova ogni luogo (tolleranza in km, facoltativa). Può avere points/routes/areas/highlight di contesto, ma senza svelare
  la risposta (niente highlight sui targets, niente points sui places). 3-8 targets o places.
Campi comuni: "hint" (suggerimento mostrato dopo due errori, senza dare la risposta), "explain" (perché è giusto, mostrato a risposta esatta).
Nei testi di label, options, items, clue, hint, explain le formule vanno tra $…$ (es. "$x^2$").
Regole: le risposte attese devono essere CORRETTE (svolgi i calcoli prima di scriverle); un esercizio verifica UNA abilità;
difficoltà crescente; nessuna soluzione scritta nel testo della consegna.
LA CONSEGNA NON SVELA MAI LA RISPOSTA: non nominare nella consegna (né nel titolo, negli indizi, nelle definizioni) ciò che lo
studente deve trovare. Sbagliato: «Seleziona le coppie giuste: una per l'Italia e una per la Francia» con le opzioni «🇮🇹 Italia»,
«🇩🇪 Spagna» (basta leggere i nomi). Giusto: «Seleziona le coppie in cui bandiera e Stato corrispondono», con distrattori plausibili
che usano gli stessi nomi abbinati male. Prima di scrivere un esercizio chiediti: «si può rispondere senza sapere nulla, solo
rileggendo la consegna?»; se sì, riscrivilo.
OGNI DISTRATTORE DEVE ESSERE SICURAMENTE SBAGLIATO e ogni opzione giusta va in "correct": prima di chiudere una scelta rileggi
le opzioni una per una («è vera?»). Se più risposte sono vere (es. croce bianca su rosso: Svizzera E Danimarca) mettile tutte in
"correct" o rendi la domanda più precisa. Niente emoji nel testo (le bandiere-emoji solo se l'esercizio è proprio sulle bandiere)."""

MAP_RULES = """MAPPE (geografia, storia, scienze della Terra, viaggi…): quando servono luoghi usa una MAPPA VERA, disegnata dai dati con i confini esatti
(mai immagini generate di mappe). Va come blocco a sé, con un JSON valido:
<div data-type="doc-map"><pre data-part="spec">{"base":"italy","title":"Le regioni del Nord","highlight":[{"name":"Lombardia"},{"name":"Veneto","color":"verde"}],
"points":[{"name":"Milano","at":[9.19,45.46]}],"caption":"…"}</pre></div>
- "base": world | europe | africa | asia | north-america | south-america | oceania | middle-east | mediterranean (paesi del mondo),
  italy (regioni) | italy-provinces (province).
- "highlight": paesi, regioni o province con il NOME ITALIANO ufficiale (Francia, Regno Unito, Paesi Bassi, Emilia-Romagna, Friuli-Venezia
  Giulia, Trentino-Alto Adige); "color" facoltativo (blu, rosso, verde, giallo, viola, arancione) e "label" per scrivere altro sull'area.
- "points": città e luoghi con coordinate REALI "at":[longitudine, latitudine] (prima la longitudine: Roma = [12.50, 41.90]).
- "routes": percorsi (viaggi, spedizioni, rotte, migrazioni) [{"label":"Primo viaggio di Colombo (1492)","path":[[lon,lat],…]}].
- "areas": territori disegnati (imperi, regni, zone climatiche) [{"label":"Impero romano nel 117 d.C.","path":[[lon,lat],… 8-24 punti]}].
- "focus": ["Grecia","Turchia"] o [ovest,sud,est,nord] per inquadrare una parte della base.
I confini disegnati sono quelli di OGGI: per stati e imperi del passato usa "areas" o "routes" e dillo nella didascalia ("caption").
Quando la spiegazione parla di luoghi (geografia, storia, viaggi, fenomeni naturali localizzati) metti SEMPRE nella spiegazione una
mappa che li mostra, prima degli esercizi: 1-2 per capitolo, mai la soluzione di un esercizio sulla mappa che lo segue."""

WORKBOOK_OUTLINE_RULES = """Questo documento è un «Eserciziario» a capitoli che verifica le competenze di chi lo usa:
- Ogni sezione è un capitolo («Capitolo N · titolo»): breve spiegazione con esempi svolti, poi esercizi verificati in pagina
  (in "elements" metti "exercise" e i tipi adatti tra answer, choice, order, graph, geometry, crossword, chess, sudoku, cloze, hangman, python_exercise, javascript_exercise),
  dal più facile al più difficile; 3-6 esercizi per capitolo.
- Chiudi ogni capitolo con la sottosezione «Verifica delle competenze»: un box con le competenze verificate («So …») e 2-3 esercizi di sintesi.
- Una sezione = un capitolo completo (spiegazione + esercizi + verifica): MAI sezioni separate solo per gli esercizi; 3-6 capitoli.
- Matematica: risposte, equazioni, grafici, geometria; logica: scelta, ordine, cruciverba, scacchi, sudoku; lingue e storia: completamento
  (cloze: desinenze e parole mancanti), impiccato, scelta, ordine, cruciverba, risposte brevi; geografia e storia: mappe (map) per trovare,
  nominare e collocare luoghi; programmazione: celle Python. Totale indicativo 10-30 esercizi."""


WORKBOOK_SECTION_RULES = """LA TUA SEZIONE È UN CAPITOLO DELL'ESERCIZIARIO. Struttura obbligatoria:
1. <h2>Capitolo N · titolo</h2>, spiegazione essenziale con 1-2 esempi svolti (box example);
2. <h3>Esercizi</h3> con ALMENO 3 esercizi verificati, dal più facile al più difficile, di tipi diversi quando ha senso
   (rette, parabole e funzioni → graph con "plot" o "place"; triangoli, aree, angoli → geometry; concetti e logica → choice/order;
   lessico del capitolo → crossword, hangman o cloze; grammatica e lingue → cloze; luoghi, regioni, stati, viaggi → map);
   gli esercizi dello stesso eserciziario non si ripetono: posizioni, parole e dati diversi in ogni capitolo;
3. <h3>Verifica delle competenze</h3>: box <div data-callout="info"><p><strong>Competenze</strong></p><ul><li>So …</li></ul></div>
   con 2-4 competenze, poi 2 esercizi verificati di sintesi che le mettono alla prova.
Le parole indicate valgono per la spiegazione: gli esercizi si aggiungono.
TIPOGRAFIA (il quaderno deve sembrare un buon libro di testo):
- subito dopo <h2> un paragrafo d'apertura di 1-2 frasi in corsivo (<p><em>…</em></p>) che dice di cosa parla il capitolo;
- termini nuovi in <strong> la prima volta che li definisci; corsivo (<em>) per parole straniere, titoli di opere, esempi citati
  e per mettere in rilievo un concetto; mai frasi intere in grassetto, mai MAIUSCOLO per enfasi, niente emoji;
- paragrafi brevi (3-5 frasi), un'idea per paragrafo; elenchi solo per passaggi o elementi davvero paralleli;
- nei titoli «Esercizio N · titolo» il titolo è breve e non contiene la risposta; i numeri li sistema la piattaforma."""


def exercise_rules(brief: str) -> str:
    """Rules for the section writer: checked exercises and maps, plus the Python cells when the workbook is about coding."""
    rules = CHECK_EXERCISE_RULES + "\n\n" + MAP_RULES
    if python_exercises.is_python_workbook(brief or "") or re.search(r"\b(?:python|javascript|js|coding|programmazione)\b", brief or "", re.I):
        language = "JavaScript" if python_exercises.wants_javascript(brief or "") else "Python"
        rules += (f"\n\nPer la programmazione usa le celle {language} (non check-exercise):\n"
                  + python_exercises.exercise_rules_for(brief or ""))
    return rules


def _first_object(text: str) -> str:
    """The first balanced {…} of the text (generated JSON sometimes carries a stray bracket or a trailing comment)."""
    start = text.find("{")
    depth, quoted, escaped = 0, False, False
    for index in range(max(start, 0), len(text)):
        char = text[index]
        if quoted:
            if escaped:
                escaped = False
            elif char == "\\":
                escaped = True
            elif char == '"':
                quoted = False
            continue
        if char == '"':
            quoted = True
        elif char == "{":
            depth += 1
        elif char == "}":
            depth -= 1
            if depth == 0:
                return text[start:index + 1]
    return text


def load_spec(text: str) -> dict | None:
    for candidate in (text, _first_object(text), re.sub(r",\s*([}\]])", r"\1", _first_object(text))):
        try:
            value = json.loads(candidate)
        except (ValueError, TypeError):
            continue
        if isinstance(value, dict) and value.get("kind"):
            return value
    return None


def repair_specs(html: str) -> str:
    """Generated sections: every spec rewritten as clean JSON when it can be read (stray brackets, trailing commas)."""
    if "check-exercise" not in (html or ""):
        return html
    soup = BeautifulSoup(html, "html.parser")
    for pre in soup.select('div[data-type="check-exercise"] pre[data-part="spec"]'):
        spec = load_spec(pre.get_text())
        if spec is not None:
            pre.string = json.dumps(spec, ensure_ascii=False)
    return str(soup)


# ── Checking generated keys on the server (the browser checks them again for the teacher) ─────────────────────────────

def _sympy(text: str):
    from sympy.parsing.sympy_parser import convert_xor, implicit_multiplication_application, parse_expr, standard_transformations

    source = (str(text).replace("√", "sqrt").replace("π", "pi").replace("·", "*").replace("×", "*").replace(":", "/")
              .replace("−", "-").replace("²", "^2").replace("³", "^3"))
    source = re.sub(r"(\d),(?=\d)", r"\1.", source)
    return parse_expr(source, transformations=standard_transformations + (implicit_multiplication_application, convert_xor))


def _solution_values(answer: str) -> list[tuple[str, float]] | None:
    text = str(answer or "").strip()
    if re.fullmatch(r"(?i)impossibile|nessuna(?: soluzione)?|indeterminata|r|ℝ|infinite(?: soluzioni)?", text):
        return None
    out = []
    for part in re.split(r";|,(?!\d)|\s+o\s+|\s+e\s+", re.sub(r"(\d),(?=\d)", r"\1.", text)):
        if part.strip():
            name, _, value = part.rpartition("=")
            out.append((name.strip().lower(), float(_sympy(value).evalf())))
    return out


def _field_issue(field: dict) -> str | None:
    answer = str(field.get("answer") or "")
    if not answer.strip():
        return "risposta mancante"
    try:
        if field.get("equation"):
            values = _solution_values(answer)
            equations = [eq.split("=") for eq in str(field["equation"]).split(";") if eq.count("=") == 1]
            if values and equations:
                exprs = [_sympy(left) - _sympy(right) for left, right in equations]
                symbols = sorted({s for e in exprs for s in e.free_symbols}, key=str)
                if all(name for name, _ in values):
                    assignments = [{s: dict(values).get(str(s)) for s in symbols}]
                else:
                    assignments = [{symbols[0]: value} for _, value in values] if symbols else []
                for assignment in assignments:
                    if any(v is None for v in assignment.values()):
                        return f"variabili della risposta diverse da quelle dell'equazione {field['equation']}"
                    if any(abs(complex(e.subs(assignment).evalf())) > 1e-6 for e in exprs):
                        return f"«{answer}» non risolve {field['equation']}"
        if field.get("from"):
            expected = _sympy(re.sub(r"^\s*[a-z]\s*=", "", answer))
            if abs(complex((expected - _sympy(field["from"])).evalf(subs={s: 1.37 for s in expected.free_symbols | _sympy(field["from"]).free_symbols}))) > 1e-6:
                return f"«{answer}» non è uguale a {field['from']}"
    except Exception as error:  # unreadable for sympy: the browser check decides
        logger.debug("Field self-check skipped: %s", error)
    return None


def spec_issues(spec: dict | None) -> list[str]:
    """What is wrong with a generated exercise (illegal chess lines, keys that do not solve their equation, …)."""
    if not spec:
        return ["JSON non leggibile"]
    kind = spec.get("kind")
    issues: list[str] = []
    fields = spec.get("fields") or []
    for index, field in enumerate(fields if isinstance(fields, list) else []):
        issue = _field_issue(field) if isinstance(field, dict) else "campo non valido"
        if issue:
            issues.append(f"campo {index + 1}: {issue}")
    if kind == "answer" and not fields:
        issues.append("nessun campo di risposta")
    if kind == "choice":
        options, correct = spec.get("options") or [], spec.get("correct") or []
        if len(options) < 2 or not correct or any(not isinstance(i, int) or i < 0 or i >= len(options) for i in correct):
            issues.append("opzioni o risposta corretta non valide")
    if kind == "cloze" and not re.search(r"\[[^\]]+\]", str(spec.get("text") or "")):
        issues.append("nessuna parte da completare tra [ ]")
    if kind == "hangman" and len(re.sub(r"[^\w]|\d|_", "", str(spec.get("word") or ""))) < 3:
        issues.append("la parola deve avere almeno tre lettere")
    if kind == "crossword" and len(spec.get("words") or []) < 3:
        issues.append("servono almeno tre parole")
    if kind == "map":
        issues += map_issues(spec, exercise=True)
    if kind == "chess":
        import chess

        try:
            board = chess.Board(spec.get("fen") or "")
            moves = spec.get("moves") or []
            if not moves:
                issues.append("manca la soluzione")
            for index, step in enumerate(moves):
                first = str(step).split("|")[0].strip().lower()
                move = chess.Move.from_uci(first)
                if move not in board.legal_moves:
                    issues.append(f"la mossa {index + 1} ({first}) non è legale nella posizione")
                    break
                board.push(move)
            else:
                if spec.get("goal") == "mate" and not board.is_checkmate():
                    issues.append("la soluzione non porta allo scacco matto")
        except ValueError as error:
            issues.append(f"posizione o mossa non valida ({error})")
    return issues


# ── Maps ──────────────────────────────────────────────────────────────────────────────────────────────────────────

MAP_BASES = {"world", "europe", "africa", "asia", "north-america", "south-america", "oceania", "middle-east", "mediterranean", "italy", "italy-provinces"}


def fold_name(name: str) -> str:
    """Same folding as the frontend `lib/geoMap.ts`: case, accents and punctuation do not matter."""
    text = unicodedata.normalize("NFD", str(name or "")).encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9]+", " ", text.replace("’", "'")).strip()


@lru_cache(maxsize=1)
def _geo_names() -> dict[str, set[str]]:
    """Names (and aliases) of the features of every map source, built with the frontend data (scripts/build_geo_data.py)."""
    try:
        data = json.loads((Path(__file__).with_name("geo_names.json")).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        logger.warning("geo_names.json missing: map names are not checked")
        return {}
    return {source: {fold_name(name) for names in entries for name in names} for source, entries in data.items()}


def _source(base: str) -> str:
    return base if base in ("italy", "italy-provinces") else "world"


def _lonlat(value) -> bool:
    return (isinstance(value, (list, tuple)) and len(value) == 2 and all(isinstance(n, (int, float)) for n in value)
            and abs(value[0]) <= 180 and abs(value[1]) <= 90)


def map_issues(spec: dict, exercise: bool = False) -> list[str]:
    """What is wrong with a map or a map exercise: unknown base, names the map does not know, coordinates out of range."""
    issues: list[str] = []
    base = spec.get("base")
    if base not in MAP_BASES:
        return [f"base sconosciuta «{base}» (usa {', '.join(sorted(MAP_BASES))})"]
    known = _geo_names().get(_source(base))
    names = [str((item or {}).get("name") or "") for item in spec.get("highlight") or [] if isinstance(item, dict)]
    focus = spec.get("focus")
    if isinstance(focus, list) and focus and all(isinstance(item, str) for item in focus):
        names += focus
    if exercise:
        mode = spec.get("mode")
        if mode not in ("find", "name", "place"):
            issues.append("mode deve essere find, name o place")
        elif mode == "place":
            places = spec.get("places") or []
            if not places:
                issues.append("nessun luogo in places")
            for place in places:
                if not isinstance(place, dict) or not place.get("name") or not _lonlat(place.get("at")):
                    issues.append("ogni luogo vuole name e at [longitudine, latitudine]")
                    break
        else:
            targets = [str(item) for item in spec.get("targets") or [] if str(item).strip()]
            if not targets:
                issues.append("nessuna area in targets")
            names += targets
    if known:
        unknown = [name for name in names if name and not any(fold_name(option) in known for option in name.split("|"))]
        if unknown:
            issues.append("nomi che la mappa non conosce (usa il nome italiano ufficiale): " + ", ".join(unknown[:6]))
    for key in ("points",):
        if any(not isinstance(item, dict) or not _lonlat(item.get("at")) for item in spec.get(key) or []):
            issues.append("points: ogni luogo vuole at [longitudine, latitudine]")
    for key in ("routes", "areas"):
        for item in spec.get(key) or []:
            path = (item or {}).get("path") if isinstance(item, dict) else None
            if not isinstance(path, list) or len(path) < (3 if key == "areas" else 2) or not all(_lonlat(p) for p in path):
                issues.append(f"{key}: path vuole una lista di punti [longitudine, latitudine]")
                break
    return issues


def load_map(text: str) -> dict | None:
    for candidate in (text, _first_object(text), re.sub(r",\s*([}\]])", r"\1", _first_object(text))):
        try:
            value = json.loads(candidate)
        except (ValueError, TypeError):
            continue
        if isinstance(value, dict) and value.get("base"):
            return value
    return None


def repair_maps(html: str) -> str:
    """Generated maps: clean JSON, and maps with unknown names or bad coordinates lose only the broken parts."""
    if "doc-map" not in (html or ""):
        return html
    soup = BeautifulSoup(html, "html.parser")
    for block in soup.select('div[data-type="doc-map"]'):
        spec = load_map(block.get_text())
        if spec is None or spec.get("base") not in MAP_BASES:
            block.decompose()
            continue
        known = _geo_names().get(_source(spec["base"]))
        if known:
            spec["highlight"] = [h for h in spec.get("highlight") or [] if isinstance(h, dict) and fold_name(h.get("name")) in known]
            if isinstance(spec.get("focus"), list) and spec["focus"] and all(isinstance(f, str) for f in spec["focus"]):
                spec["focus"] = [f for f in spec["focus"] if fold_name(f) in known] or None
        spec["points"] = [p for p in spec.get("points") or [] if isinstance(p, dict) and _lonlat(p.get("at"))]
        for key, least in (("routes", 2), ("areas", 3)):
            spec[key] = [item for item in spec.get(key) or [] if isinstance(item, dict) and isinstance(item.get("path"), list)
                         and len(item["path"]) >= least and all(_lonlat(p) for p in item["path"])]
        spec = {key: value for key, value in spec.items() if value not in (None, [], "")}
        pre = block.find("pre") or soup.new_tag("pre", attrs={"data-part": "spec"})
        pre.string = json.dumps(spec, ensure_ascii=False)
        if not pre.parent:
            block.append(pre)
    return str(soup)


def _printable_map(spec: dict) -> str:
    esc = lambda value: str(value).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")  # noqa: E731
    parts = [f"<p><strong>{esc(spec.get('title'))}</strong></p>" if spec.get("title") else "",
             "<p><em>Mappa interattiva: apri la versione online.</em></p>"]
    shown = [h.get("label") or h.get("name") for h in spec.get("highlight") or [] if isinstance(h, dict)]
    shown += [p.get("label") or p.get("name") for p in spec.get("points") or [] if isinstance(p, dict)]
    shown += [r.get("label") for r in (spec.get("routes") or []) + (spec.get("areas") or []) if isinstance(r, dict) and r.get("label")]
    if shown:
        parts.append("<p>Sulla mappa: " + esc(", ".join(str(item) for item in shown if item)) + "</p>")
    if spec.get("caption"):
        parts.append(f"<p><em>{esc(spec['caption'])}</em></p>")
    return "".join(parts)


def strip_doc_maps(html: str) -> str:
    """Exports and printouts: every map becomes its title, what it shows and its caption."""
    if "doc-map" not in (html or ""):
        return html
    soup = BeautifulSoup(html, "html.parser")
    for block in soup.select('div[data-type="doc-map"]'):
        block.replace_with(BeautifulSoup(_printable_map(load_map(block.get_text()) or {}), "html.parser"))
    return str(soup)


# ── Answers given away by the task ───────────────────────────────────────────────────────────────────────────────
# «Seleziona le coppie giuste: una per l'Italia e una per la Francia» with the options «🇮🇹 Italia», «🇫🇷 Francia», «🇩🇪 Spagna»…:
# the student picks the names read in the task without knowing a single flag. These checks catch the common shapes.

_STOPWORDS = {
    "della", "delle", "dello", "degli", "dalla", "dalle", "dallo", "dagli", "nella", "nelle", "nello", "negli", "sulla", "sulle",
    "sullo", "sugli", "alla", "alle", "allo", "agli", "questo", "questa", "questi", "queste", "quello", "quella", "quelli", "quelle",
    "sono", "come", "anche", "perche", "quale", "quali", "quando", "dove", "ogni", "tutti", "tutte", "tutto", "tutta", "senza",
    "sempre", "molto", "poco", "tanto", "loro", "suoi", "sue", "essere", "avere", "fare", "solo", "dopo", "prima", "mentre",
    "with", "that", "this", "from", "which", "what", "there", "their", "have",
}


def _content_words(text: str) -> set[str]:
    plain = re.sub(r"\$[^$]*\$|['’`]", " ", str(text or ""))  # «l’Italia» → «l Italia»
    return {word for word in fold_name(plain).split() if len(word) >= 4 and not word.isdigit() and word not in _STOPWORDS}


def _alternatives(answer: str) -> list[str]:
    return [fold_name(part) for part in re.split(r"[|;]", str(answer or "")) if len(fold_name(part)) >= 4]


def leak_issues(task: str, spec: dict | None) -> list[str]:
    """The task (or a clue) states the answer the exercise asks for."""
    if not spec:
        return []
    kind = spec.get("kind")
    task_words = _content_words(task)
    folded_task = " " + fold_name(re.sub(r"['’`]", " ", task or "")) + " "
    issues: list[str] = []
    if kind == "choice":
        options = [str(option) for option in (spec.get("options") or [])]
        correct = {index for index in (spec.get("correct") or []) if isinstance(index, int) and 0 <= index < len(options)}
        if options and 0 < len(correct) < len(options):
            words = [_content_words(option) for option in options]
            common = set.intersection(*words) if words else set()
            named = [bool((option_words - common) & task_words) for option_words in words]
            if all(named[index] for index in correct) and not any(named[index] for index in range(len(options)) if index not in correct):
                shown = ", ".join(sorted({word for index in correct for word in (words[index] - common) & task_words}))
                issues.append(f"la consegna nomina proprio le risposte giuste ({shown}): riscrivila senza svelarle")
    for field in spec.get("fields") or []:
        if isinstance(field, dict) and field.get("type") == "text":
            if any(f" {alternative} " in folded_task for alternative in _alternatives(field.get("answer"))):
                issues.append(f"la consegna contiene la risposta «{field.get('answer')}»")
    if kind == "hangman":
        word = fold_name(spec.get("word"))
        if len(word) >= 4 and (f" {word} " in folded_task or f" {word} " in f" {fold_name(spec.get('clue'))} "):
            issues.append("la consegna o l'indizio contengono la parola da indovinare")
    if kind == "crossword":
        for entry in spec.get("words") or []:
            if isinstance(entry, dict):
                answer = fold_name(entry.get("answer"))
                if len(answer) >= 4 and f" {answer} " in f" {fold_name(entry.get('clue'))} ":
                    issues.append(f"la definizione di «{entry.get('answer')}» contiene la parola stessa")
    if kind == "map" and spec.get("mode") == "name":
        for target in spec.get("targets") or []:
            if any(f" {alternative} " in folded_task for alternative in _alternatives(target)):
                issues.append(f"la consegna nomina «{target}», che lo studente deve scrivere")
                break
    return issues


def _task_of(block) -> "BeautifulSoup | None":
    return block.find_previous_sibling("div", attrs={"data-callout": "exercise"})


def broken_specs(html: str) -> list[tuple[str, str, list[str]]]:
    """(task text, spec text, issues) of every exercise of a section that does not pass the checks."""
    soup = BeautifulSoup(html or "", "html.parser")
    out = []
    for block in soup.select('div[data-type="check-exercise"]'):
        text = block.get_text()
        spec = load_spec(text)
        task = _task_of(block)
        task_text = task.get_text(" ", strip=True)[:600] if task else ""
        issues = spec_issues(spec) + leak_issues(task_text, spec)
        if issues:
            out.append((task_text, text, issues))
    return out


REPAIR_PROMPT = """Correggi esercizi di un eserciziario che non superano i controlli automatici. Per ognuno ricevi la consegna,
il JSON e i problemi trovati. Restituisci SOLO un array JSON con un oggetto corretto per ogni esercizio, nello stesso ordine.
Mantieni tipo e consegna; correggi le risposte con calcoli rigorosi. Scacchi: FEN valida e mosse UCI LEGALI (verifica casa per casa
che il pezzo ci sia e possa muovere; per «matto» la posizione finale deve essere scacco matto); se non sei sicuro usa una posizione
classica semplice coerente con la consegna (es. matto del corridoio: 6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1, mossa a1a8).
Se la consegna (o un indizio) SVELA LA RISPOSTA, aggiungi all'oggetto "_task": la nuova consegna (solo il testo di cosa fare,
senza «Esercizio N · titolo») che chiede la stessa abilità senza nominare le risposte giuste (es. non «una per l'Italia e una per
la Francia» ma «Seleziona le due coppie in cui bandiera e Stato corrispondono»); se serve cambia anche opzioni, indizi e definizioni."""


def replace_specs(html: str, fixes: dict[str, dict]) -> str:
    """Puts corrected specs in place of the broken ones (keyed by the original spec text) when they pass the checks.

    A fix may carry "_task", the rewritten task of an exercise that gave its answer away: it replaces the task paragraphs
    of the exercise box (its title stays)."""
    soup = BeautifulSoup(html or "", "html.parser")
    for pre in soup.select('div[data-type="check-exercise"] pre[data-part="spec"]'):
        fixed = fixes.get(pre.get_text())
        if not isinstance(fixed, dict):
            continue
        fixed = dict(fixed)
        new_task = str(fixed.pop("_task", "") or "").strip()
        if spec_issues(fixed):
            continue
        block = pre.find_parent("div", attrs={"data-type": "check-exercise"})
        task = _task_of(block) if block else None
        title = task.find("p") if task else None
        if new_task and task is not None:
            title_text = title.get_text(" ", strip=True) if title else ""
            if leak_issues(f"{title_text} {new_task}", fixed):
                continue
            for paragraph in list(task.children)[1 if title else 0:]:
                paragraph.extract()
            paragraph = soup.new_tag("p")
            paragraph.string = new_task[:600]
            task.append(paragraph)
        elif task is not None and leak_issues(task.get_text(" ", strip=True), fixed):
            continue
        pre.string = json.dumps(fixed, ensure_ascii=False)
    return str(soup)


_EXERCISE_TITLE = re.compile(r"^(\s*(?:Esercizio|Exercise)\s+)(\d+(?:\.\d+)?)(?=\s*(?:[·\-–—:.]|$))", re.I)


def renumber_exercises(html: str, start: int = 1) -> tuple[str, int]:
    """«Esercizio N · …» numbered in reading order from ``start`` (sections are written in parallel, each restarting or guessing
    its numbers). Returns the html and the next number."""
    number = start
    if "data-callout" not in (html or ""):
        return html, number
    soup = BeautifulSoup(html, "html.parser")
    changed = False
    for box in soup.select('div[data-callout="exercise"]'):
        first = box.find("p")
        label = first.find(["strong", "b"]) if first else None
        node = label or first
        if node is None:
            continue
        for text in node.find_all(string=True):
            match = _EXERCISE_TITLE.match(str(text))
            if match:
                text.replace_with(f"{match.group(1)}{number}{str(text)[match.end():]}")
                number += 1
                changed = True
            break
    return (str(soup) if changed else html), number


def _printable(spec: dict) -> str:
    """A task the printed copy can still be solved on: blanks, options, clues; never the keys."""
    kind = spec.get("kind")
    esc = lambda value: str(value).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")  # noqa: E731
    blank = "<p>{label} ______________ {unit}</p>"
    fields = "".join(blank.format(label=esc(f.get("label") or "Risposta:"), unit=esc(f.get("unit") or "")) for f in spec.get("fields") or [])
    if kind == "answer":
        return fields
    if kind == "choice":
        return "<ul>" + "".join(f"<li>☐ {esc(o)}</li>" for o in spec.get("options") or []) + "</ul>"
    if kind == "order":
        items = sorted(spec.get("items") or [], key=lambda item: str(item).lower())
        return "<p>Metti in ordine:</p><ul>" + "".join(f"<li>___ {esc(i)}</li>" for i in items) + "</ul>"
    if kind in ("graph", "geometry"):
        parts = ["<p><em>Figura interattiva: apri la versione online.</em></p>"]
        if spec.get("plot"):
            parts.append(f"<p>{esc(spec['plot'].get('label') or 'y')} = ______________</p>")
        for target in spec.get("place") or []:
            parts.append(f"<p>Punto {esc(target.get('name') or '')} ( ____ ; ____ )</p>")
        return "".join(parts) + fields
    if kind == "crossword":
        return "<p><em>Cruciverba: apri la versione online.</em></p><ol>" + "".join(
            f"<li>{esc(w.get('clue', ''))} ({len(re.sub(r'[^A-Za-zÀ-ÿ]', '', str(w.get('answer', ''))))})</li>" for w in spec.get("words") or []) + "</ol>"
    if kind == "chess":
        return f"<p><em>Posizione (FEN): {esc(spec.get('fen', ''))}</em></p><p>Mossa: ______________</p>"
    if kind == "cloze":
        def blank(match: "re.Match[str]") -> str:
            answer = match.group(2).split("|")[0]
            return f"{match.group(1)}{'_' * max(4, len(answer) + 2)}"
        text = re.sub(r"(\w*)\[([^\]]+)\]", blank, str(spec.get("text") or ""))
        bank = ""
        if spec.get("bank"):
            words = [m.split("|")[0] for m in re.findall(r"\[([^\]]+)\]", str(spec.get("text") or ""))] + list(spec.get("distractors") or [])
            bank = "<p><em>Parole da usare: " + esc(", ".join(sorted(words, key=str.lower))) + "</em></p>"
        return f"<p>{esc(text)}</p>{bank}"
    if kind == "hangman":
        letters = " ".join("_" if ch.isalpha() else ch for ch in str(spec.get("word") or ""))
        clue = f"<p>{esc(spec.get('clue'))}</p>" if spec.get("clue") else ""
        return f"{clue}<p style=\"letter-spacing:4px\">{esc(letters)}</p>"
    if kind == "map":
        lines = ["<p><em>Esercizio sulla mappa: apri la versione online.</em></p>"]
        if spec.get("mode") == "place":
            lines.append("<p>Luoghi da collocare: " + esc(", ".join(str(p.get("name")) for p in spec.get("places") or [] if isinstance(p, dict))) + "</p>")
        elif spec.get("mode") == "find":
            lines.append("<p>Da trovare: " + esc(", ".join(str(t).split("|")[0] for t in spec.get("targets") or [])) + "</p>")
        else:
            lines += [f"<p>{n}. ______________</p>" for n in range(1, len(spec.get("targets") or []) + 1)]
        return "".join(lines)
    if kind == "sudoku":
        return f"<p><em>Sudoku {esc(spec.get('size') or 9)}×{esc(spec.get('size') or 9)}: apri la versione online.</em></p>"
    return ""


def strip_check_exercises(html: str) -> str:
    """Exports and printouts: every checked exercise becomes a printable task, keys removed."""
    if "check-exercise" not in (html or ""):
        return html
    soup = BeautifulSoup(html, "html.parser")
    for block in soup.select('div[data-type="check-exercise"]'):
        spec = load_spec(block.get_text()) or {}
        replacement = BeautifulSoup(_printable(spec), "html.parser")
        block.replace_with(replacement)
    return str(soup)


def exercise_count(html: str) -> int:
    return len(re.findall(r'data-type="check-exercise"', html or ""))
