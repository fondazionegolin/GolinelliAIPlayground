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
Campi comuni: "hint" (suggerimento mostrato dopo due errori, senza dare la risposta), "explain" (perché è giusto, mostrato a risposta esatta).
Nei testi di label, options, items, clue, hint, explain le formule vanno tra $…$ (es. "$x^2$").
Regole: le risposte attese devono essere CORRETTE (svolgi i calcoli prima di scriverle); un esercizio verifica UNA abilità;
difficoltà crescente; nessuna soluzione scritta nel testo della consegna."""

WORKBOOK_OUTLINE_RULES = """Questo documento è un «Eserciziario» a capitoli che verifica le competenze di chi lo usa:
- Ogni sezione è un capitolo («Capitolo N · titolo»): breve spiegazione con esempi svolti, poi esercizi verificati in pagina
  (in "elements" metti "exercise" e i tipi adatti tra answer, choice, order, graph, geometry, crossword, chess, sudoku, cloze, hangman, python_exercise),
  dal più facile al più difficile; 3-6 esercizi per capitolo.
- Chiudi ogni capitolo con la sottosezione «Verifica delle competenze»: un box con le competenze verificate («So …») e 2-3 esercizi di sintesi.
- Una sezione = un capitolo completo (spiegazione + esercizi + verifica): MAI sezioni separate solo per gli esercizi; 3-6 capitoli.
- Matematica: risposte, equazioni, grafici, geometria; logica: scelta, ordine, cruciverba, scacchi, sudoku; lingue e storia: completamento
  (cloze: desinenze e parole mancanti), impiccato, scelta, ordine, cruciverba, risposte brevi; programmazione: celle Python. Totale indicativo 10-30 esercizi."""


WORKBOOK_SECTION_RULES = """LA TUA SEZIONE È UN CAPITOLO DELL'ESERCIZIARIO. Struttura obbligatoria:
1. <h2>Capitolo N · titolo</h2>, spiegazione essenziale con 1-2 esempi svolti (box example);
2. <h3>Esercizi</h3> con ALMENO 3 esercizi verificati, dal più facile al più difficile, di tipi diversi quando ha senso
   (rette, parabole e funzioni → graph con "plot" o "place"; triangoli, aree, angoli → geometry; concetti e logica → choice/order;
   lessico del capitolo → crossword, hangman o cloze; grammatica e lingue → cloze);
3. <h3>Verifica delle competenze</h3>: box <div data-callout="info"><p><strong>Competenze</strong></p><ul><li>So …</li></ul></div>
   con 2-4 competenze, poi 2 esercizi verificati di sintesi che le mettono alla prova.
Le parole indicate valgono per la spiegazione: gli esercizi si aggiungono."""


def exercise_rules(brief: str) -> str:
    """Rules for the section writer: checked exercises, plus the Python cells when the workbook is about coding."""
    rules = CHECK_EXERCISE_RULES
    if python_exercises.is_python_workbook(brief or "") or re.search(r"\b(?:python|coding|programmazione)\b", brief or "", re.I):
        rules += "\n\nPer la programmazione usa le celle Python (non check-exercise):\n" + python_exercises.PY_EXERCISE_RULES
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


def broken_specs(html: str) -> list[tuple[str, str, list[str]]]:
    """(task text, spec text, issues) of every exercise of a section that does not pass the checks."""
    soup = BeautifulSoup(html or "", "html.parser")
    out = []
    for block in soup.select('div[data-type="check-exercise"]'):
        text = block.get_text()
        issues = spec_issues(load_spec(text))
        if issues:
            task = block.find_previous_sibling("div", attrs={"data-callout": "exercise"})
            out.append((task.get_text(" ", strip=True)[:600] if task else "", text, issues))
    return out


REPAIR_PROMPT = """Correggi esercizi di un eserciziario che non superano i controlli automatici. Per ognuno ricevi la consegna,
il JSON e i problemi trovati. Restituisci SOLO un array JSON con un oggetto corretto per ogni esercizio, nello stesso ordine.
Mantieni tipo e consegna; correggi le risposte con calcoli rigorosi. Scacchi: FEN valida e mosse UCI LEGALI (verifica casa per casa
che il pezzo ci sia e possa muovere; per «matto» la posizione finale deve essere scacco matto); se non sei sicuro usa una posizione
classica semplice coerente con la consegna (es. matto del corridoio: 6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1, mossa a1a8)."""


def replace_specs(html: str, fixes: dict[str, dict]) -> str:
    """Puts corrected specs in place of the broken ones (keyed by the original spec text) when they pass the checks."""
    soup = BeautifulSoup(html or "", "html.parser")
    for pre in soup.select('div[data-type="check-exercise"] pre[data-part="spec"]'):
        fixed = fixes.get(pre.get_text())
        if fixed is not None and not spec_issues(fixed):
            pre.string = json.dumps(fixed, ensure_ascii=False)
    return str(soup)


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
