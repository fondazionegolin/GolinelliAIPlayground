"""Chunked editing of large text documents for Document Builder.

A single LLM call cannot rewrite a long document: the whole text must fit both in the prompt and
in the (much smaller) output budget. Instead the document HTML is split on top-level blocks into
chunks of bounded size, each chunk is edited independently with the same instruction, and the
results are concatenated. Embedded base64 images are swapped for short placeholders first, so they
neither burn tokens nor get mangled by the model.
"""
import asyncio
import json
import logging
import re
from dataclasses import dataclass, field
from typing import Any, Awaitable, Callable, Optional

import nh3
from bs4 import BeautifulSoup

from app.services import check_exercises, python_exercises, workbook_plan

logger = logging.getLogger(__name__)

# Size of one chunk sent to the model (characters of HTML / text, after image protection).
CHUNK_MAX_CHARS = 9000
# Hard ceiling on the whole document. ~60 chunks keeps latency and cost bounded.
DOCUMENT_MAX_CHARS = 540_000
MAX_CONCURRENCY = 3

_DATA_URI_RE = re.compile(r'(src\s*=\s*")(data:[^"]*)(")', re.IGNORECASE)

_DOC_TAGS = {
    "p", "h1", "h2", "h3", "h4", "h5", "h6", "strong", "b", "em", "i", "u", "s", "strike", "span",
    "br", "hr", "ul", "ol", "li", "blockquote", "pre", "code", "sub", "sup", "mark", "a", "img",
    "table", "thead", "tbody", "tfoot", "tr", "th", "td", "colgroup", "col", "div",
}
_DOC_ATTRIBUTES = {
    "*": {"style", "class", "data-type", "data-latex", "data-page-break", "data-callout", "data-part", "data-check", "data-layout"},
    "a": {"href", "title", "target"},
    "img": {"src", "alt", "title", "width", "height", "data-layout"},
    "td": {"colspan", "rowspan", "colwidth"},
    "th": {"colspan", "rowspan", "colwidth"},
    "col": {"span", "width"},
    "ol": {"start", "type"},
}
_DOC_STYLE_PROPERTIES = {
    "color", "background-color", "font-family", "font-size", "font-weight", "font-style",
    "text-decoration", "text-align", "line-height", "text-indent", "letter-spacing",
    "margin", "margin-top", "margin-bottom", "margin-left", "margin-right",
    "padding", "padding-top", "padding-bottom", "padding-left", "padding-right",
    "border", "border-top", "border-bottom", "border-left", "border-right", "border-collapse",
    "border-color", "border-width", "border-style", "width", "min-width", "height", "vertical-align",
    "list-style-type",
}
_STYLE_ATTR_RE = re.compile(r'style="([^"]*)"')
_UNSAFE_STYLE_VALUE_RE = re.compile(r"url\s*\(|expression\s*\(|javascript:|@import", re.IGNORECASE)


def _clean_style(style: str) -> str:
    declarations = []
    for declaration in style.split(";"):
        prop, sep, value = declaration.partition(":")
        prop, value = prop.strip().lower(), value.strip()
        if sep and prop in _DOC_STYLE_PROPERTIES and value and not _UNSAFE_STYLE_VALUE_RE.search(value):
            declarations.append(f"{prop}: {value}")
    return "; ".join(declarations)


def sanitize_document_html(raw: str) -> str:
    """Allowlist sanitization for word-processor HTML (richer than the slide text allowlist)."""
    cleaned = nh3.clean(
        raw or "",
        tags=_DOC_TAGS,
        attributes=_DOC_ATTRIBUTES,
        url_schemes={"http", "https", "mailto", "data"},
        strip_comments=True,
    )

    def _replace(match: "re.Match[str]") -> str:
        safe = _clean_style(match.group(1))
        return f'style="{safe}"' if safe else ""

    return _STYLE_ATTR_RE.sub(_replace, cleaned)


def protect_images(html: str) -> tuple[str, dict[str, str]]:
    """Replace inline data: URIs with short tokens; returns (html, token -> original src)."""
    originals: dict[str, str] = {}

    def _swap(match: "re.Match[str]") -> str:
        token = f"__IMG_{len(originals)}__"
        originals[token] = match.group(2)
        return f"{match.group(1)}{token}{match.group(3)}"

    return _DATA_URI_RE.sub(_swap, html), originals


def restore_images(html: str, originals: dict[str, str]) -> str:
    for token, src in originals.items():
        html = html.replace(token, src)
    return html


def split_html_blocks(html: str, max_chars: int = CHUNK_MAX_CHARS) -> list[str]:
    """Group top-level blocks into chunks of at most ``max_chars`` (an oversized block stays alone)."""
    soup = BeautifulSoup(html or "", "html.parser")
    chunks: list[str] = []
    current: list[str] = []
    size = 0
    for node in soup.contents:
        piece = str(node)
        if not piece.strip():
            continue
        if current and size + len(piece) > max_chars:
            chunks.append("".join(current))
            current, size = [], 0
        current.append(piece)
        size += len(piece)
    if current:
        chunks.append("".join(current))
    return chunks


def split_text_blocks(text: str, max_chars: int = CHUNK_MAX_CHARS) -> list[str]:
    """Same grouping for plain text, cutting only on line breaks (long lines are cut on spaces)."""
    chunks: list[str] = []
    current: list[str] = []
    size = 0
    for line in (text or "").split("\n"):
        while len(line) > max_chars:
            cut = line.rfind(" ", 0, max_chars)
            cut = cut if cut > max_chars // 2 else max_chars
            head, line = line[:cut], line[cut:].lstrip(" ")
            if current:
                chunks.append("\n".join(current))
                current, size = [], 0
            chunks.append(head)
        if current and size + len(line) + 1 > max_chars:
            chunks.append("\n".join(current))
            current, size = [], 0
        current.append(line)
        size += len(line) + 1
    if current:
        chunks.append("\n".join(current))
    return chunks


def strip_code_fence(raw: str) -> str:
    text = (raw or "").strip()
    if text.startswith("```"):
        text = re.sub(r"^```[a-zA-Z]*\s*", "", text)
        text = re.sub(r"\s*```$", "", text)
    return text.strip()


@dataclass
class ChunkedEditResult:
    text: str
    chunks: int
    prompt_tokens: int = 0
    completion_tokens: int = 0
    responses: list[Any] = field(default_factory=list)


GenerateFn = Callable[..., Awaitable[Any]]


async def edit_chunks(
    chunks: list[str],
    *,
    instruction: str,
    mode: str,
    generate: GenerateFn,
    language: str,
    document_title: str = "",
    scope_label: str = "documento",
    provider: Optional[str] = None,
    model: Optional[str] = None,
    on_progress: Optional[Callable[[int, int], None]] = None,
) -> ChunkedEditResult:
    """Edit every chunk with the same instruction and join the results in order.

    ``mode`` is ``html`` (document fragments) or ``text`` (a plain-text selection).
    Raises ValueError when any chunk comes back empty or cut off by the output limit.
    """
    total = len(chunks)
    semaphore = asyncio.Semaphore(MAX_CONCURRENCY)
    done = 0
    format_rule = (
        "Restituisci SOLO l'HTML del frammento (stessi tag e struttura, stili inline compresi, salvo ciò che "
        "l'istruzione chiede di cambiare). Conserva intatti attributi, tabelle, immagini (src con segnaposto "
        "__IMG_n__), formule (data-latex), blocchi di codice, box (data-callout) e link. Non aggiungere <html>/<body>, "
        "commenti o Markdown. Se l'istruzione chiede formattazione nuova usa solo questo vocabolario:\n" + RICH_HTML_RULES
        if mode == "html"
        else "Restituisci SOLO il testo sostitutivo, senza virgolette, commenti o Markdown, mantenendo gli a capo."
    )
    system_prompt = (
        "Sei Document Builder, assistente per un editor di testi didattico. Ricevi un frammento di un "
        "documento più lungo e applichi l'istruzione dell'utente SOLO a quel frammento, in modo coerente con "
        "gli altri frammenti (stessa lingua, tono e convenzioni di formattazione). Non riassumere né tagliare "
        "contenuto che l'istruzione non chiede di rimuovere. " + format_rule
    )

    async def run(index: int, chunk: str) -> tuple[str, Any]:
        nonlocal done
        # ~1 token / 3 chars, plus headroom for markup added by the edit; capped by provider limits.
        max_tokens = min(16000, max(2000, int(len(chunk) / 2.2) + 1200))
        user_prompt = (
            f"Lingua interfaccia: {language}\nDocumento: {document_title or 'senza titolo'}\n"
            f"Ambito: {scope_label} — frammento {index + 1} di {total}\n\n"
            f"Istruzione utente:\n{instruction}\n\nFrammento:\n{chunk}"
        )
        async with semaphore:
            response = await generate(
                messages=[{"role": "user", "content": user_prompt}],
                system_prompt=system_prompt,
                provider=provider,
                model=model,
                temperature=0.2,
                max_tokens=max_tokens,
                allow_web_search=False,
            )
        out = strip_code_fence(response.content)
        if not out:
            raise ValueError("Il modello non ha restituito testo per una parte del documento")
        if response.completion_tokens >= max_tokens - 8:
            logger.warning("Document chunk %s/%s hit the output limit (%s tokens)", index + 1, total, max_tokens)
            raise ValueError("Una parte del documento è troppo lunga per essere modificata in un solo passaggio: riprova selezionando una porzione più piccola")
        done += 1
        if on_progress:
            on_progress(done, total)
        return out, response

    results = await asyncio.gather(*(run(i, c) for i, c in enumerate(chunks)))
    separator = "" if mode == "html" else "\n"
    return ChunkedEditResult(
        text=separator.join(text for text, _ in results),
        chunks=total,
        prompt_tokens=sum(r.prompt_tokens for _, r in results),
        completion_tokens=sum(r.completion_tokens for _, r in results),
        responses=[r for _, r in results],
    )


# --- Interpretation ("plan") step ------------------------------------------------------------------
# Before touching the document the agent states what it understood; the user confirms. Formatting
# requests are translated into a small set of deterministic operations executed by the client.

PLAN_SYSTEM_PROMPT = """Sei Document Builder, co-autore e assistente di un editor di testi didattico. L'utente chiede qualcosa sul documento. \
NON modificare nulla ora: interpreta la richiesta nel contesto del documento e restituisci un piano.

Rispondi SOLO con un oggetto JSON valido, senza Markdown:
{"understanding":"1-3 frasi in italiano, concrete: cosa farai (con valori/lunghezza/posizione) e cosa NON toccherai","approach":"format|write|rewrite|analyze|ask","question":"solo se approach=ask","operations":[...],"write":{...}}

SCEGLI L'APPROCCIO
- format: cambia solo l'aspetto (spaziatura, interlinea, rientri, font, colore, titoli, righe vuote), mai le parole.
- write: PRODUCE TESTO NUOVO o ne aggiunge molto. Usalo per: espandere/ampliare/sviluppare/approfondire/arricchire/allungare/dettagliare/"scrivi di più"; continuare/proseguire/completare/finire/"vai avanti"/"scrivi il resto"; scrivere una bozza, una sezione, un'introduzione, una conclusione, un paragrafo, esempi, un riassunto breve da inserire; sintetizzare/riassumere.
  Se il documento ha un titolo e magari un incipit ma poco altro, e la richiesta è generica ("scrivi", "completa", "sviluppa"), tratta l'incipit come STIMOLO: il compito è sviluppare il documento (task draft), non chiudere la frase.
- rewrite: cambia le parole di un testo già scritto SENZA aggiungere molto contenuto: correggere, riformulare, tradurre, semplificare, cambiare tono/registro, accorciare leggermente.
- analyze: l'utente chiede un'ANALISI, una revisione, un parere o un controllo ("analizza", "rivedi", "valuta", "cosa posso migliorare", "controlla la formattazione", "è chiaro?", "dammi un feedback"). Non modifichi nulla: produci una diagnosi su formattazione, struttura, contenuto e lingua, con correzioni proposte.
- ask: solo se due letture darebbero risultati molto diversi. UNA domanda breve con le alternative.

CAMPO "write" (solo se approach=write):
{"task":"expand|continue|draft|insert|summarize","placement":"replace_selection|after_selection|at_cursor|end_of_document","target_words":N,"tone":"breve descrizione del registro da mantenere","structure":"paragraphs|sections|list|auto","merge_first_paragraph":true|false}
- expand: sviluppa il testo selezionato (placement replace_selection). target_words = 2–3 volte le parole della selezione (almeno +80), salvo diversa richiesta ("il doppio", "una pagina" ≈ 450).
- continue: prosegue da dove il testo si interrompe (at_cursor se c'è un cursore, altrimenti end_of_document). merge_first_paragraph=true se l'ultimo paragrafo prima del cursore è incompleto (non finisce con . ! ? : o è un incipit da proseguire).
- draft: sviluppa il documento/sezione da titolo e incipit (end_of_document o at_cursor). Documento lungo ⇒ structure sections con sottotitoli.
- insert: inserisce una parte nuova richiesta (introduzione → at_cursor o inizio; conclusione → end_of_document).
- summarize: riassume la selezione (replace_selection) o il documento (after_selection/end_of_document).
Lunghezze di riferimento se non indicate: una frase 25, un paragrafo 110, "più testo" 200–300, una sezione 300–400, una pagina 450, bozza completa 900–1500. Se l'utente chiede un documento lungo, completo, approfondito o un numero di pagine, calcola ~450 parole per pagina (max 8000): «10 pagine» ≈ 4500, «documento lungo/esaustivo» ≈ 3000–4000; usa structure sections.
Usa stat.cursor_at_end, stat.has_selection, stat.selection_words, stat.words, stat.outline, stat.last_block per decidere. Rispetta lingua, registro e livello del testo esistente.

VOCABOLARIO DI FORMATTAZIONE (per approach=format, sono cose diverse):
- "spaziatura/spazio tra i paragrafi" = space_after_px (predefinito del foglio: un rigo = 28; valori tipici 14-28). NON è l'interlinea.
- "interlinea", "righe più larghe/strette" = line_height (1.0-2.0).
- "rientro", "indentazione", "capoverso" = text_indent_px (24-36).
- righe vuote usate come distanza → normalize_spacing (gap_px 28 = un rigo). capitoli/titoli da riconoscere → detect_structure. rientri a mano → smart_indent.
- carattere, dimensione, colore, grassetto, corsivo → text_style. allineamento → paragraph_format.text_align.
OPERAZIONI (solo per format; campi opzionali tranne op). target: paragraphs|headings|h1|h2|h3|all (default all).
{"op":"paragraph_format","target":"paragraphs","space_before_px":0,"space_after_px":12,"line_height":1.5,"text_indent_px":28,"text_align":"left|center|right|justify"}
{"op":"text_style","target":"all","font_family":"Georgia","font_size_pt":12,"color":"#111111","bold":true,"italic":false}
{"op":"normalize_spacing","gap_px":14}
{"op":"detect_structure"}
{"op":"smart_indent","indent_px":28,"skip_after_heading":true}
Se stat.scope è "selection" le operazioni valgono per la selezione. Nell'understanding cita valori e posizione (es. «Sviluppo il paragrafo selezionato da 40 a circa 120 parole, mantenendo il tono formale»)."""

_TARGETS = {"paragraphs", "headings", "h1", "h2", "h3", "all"}
_ALIGNS = {"left", "center", "right", "justify"}
_COLOR_RE = re.compile(r"^(#[0-9a-fA-F]{3,8}|[a-zA-Z]{3,20}|rgba?\([\d\s.,%]+\))$")
_FONT_RE = re.compile(r"^[\w\s\-.,'\"]{1,60}$")


def _num(value: Any, low: float, high: float) -> Optional[float]:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return max(low, min(high, number))


def sanitize_operations(raw: Any) -> list[dict]:
    """Validate/clamp the model's operations so the client only ever receives well-formed ones."""
    result: list[dict] = []
    for item in raw if isinstance(raw, list) else []:
        if not isinstance(item, dict):
            continue
        op = item.get("op")
        target = item.get("target") if item.get("target") in _TARGETS else "all"
        if op == "paragraph_format":
            clean: dict = {"op": op, "target": target}
            for key, low, high in (("space_before_px", 0, 120), ("space_after_px", 0, 120), ("line_height", 0.8, 3), ("text_indent_px", 0, 160)):
                value = _num(item.get(key), low, high)
                if value is not None:
                    clean[key] = value
            if item.get("text_align") in _ALIGNS:
                clean["text_align"] = item["text_align"]
            if len(clean) > 2:
                result.append(clean)
        elif op == "text_style":
            clean = {"op": op, "target": target}
            family = item.get("font_family")
            if isinstance(family, str) and _FONT_RE.match(family):
                clean["font_family"] = family.strip()
            size = _num(item.get("font_size_pt"), 6, 96)
            if size is not None:
                clean["font_size_pt"] = size
            color = item.get("color")
            if isinstance(color, str) and _COLOR_RE.match(color.strip()):
                clean["color"] = color.strip()
            for flag in ("bold", "italic"):
                if isinstance(item.get(flag), bool):
                    clean[flag] = item[flag]
            if len(clean) > 2:
                result.append(clean)
        elif op == "normalize_spacing":
            result.append({"op": op, "gap_px": _num(item.get("gap_px"), 4, 48) or 14})
        elif op == "detect_structure":
            result.append({"op": op})
        elif op == "smart_indent":
            result.append({"op": op, "indent_px": _num(item.get("indent_px"), 8, 120) or 28, "skip_after_heading": item.get("skip_after_heading") is not False})
    return result[:8]


# Long documents are written section by section in parallel, so the ceiling is the outline, not one model call.
MAX_WRITE_WORDS = 8000
MAX_SECTIONS = 16
SECTION_CONCURRENCY = 8

_WRITE_TASKS = {"expand", "continue", "draft", "insert", "summarize"}
_PLACEMENTS = {"replace_selection", "after_selection", "at_cursor", "end_of_document"}
_STRUCTURES = {"paragraphs", "sections", "list", "auto"}


def sanitize_write_spec(raw: Any, *, has_selection: bool) -> dict:
    """Validate the planner's ``write`` spec; falls back to safe defaults."""
    value = raw if isinstance(raw, dict) else {}
    task = value.get("task") if value.get("task") in _WRITE_TASKS else "continue"
    placement = value.get("placement") if value.get("placement") in _PLACEMENTS else (
        "replace_selection" if has_selection and task in {"expand", "summarize"} else "at_cursor"
    )
    if placement in {"replace_selection", "after_selection"} and not has_selection:
        placement = "at_cursor"
    words = _num(value.get("target_words"), 20, MAX_WRITE_WORDS)
    return {
        "task": task,
        "placement": placement,
        "target_words": int(words) if words else {"expand": 200, "continue": 180, "draft": 600, "insert": 250, "summarize": 80}[task],
        "tone": str(value.get("tone") or "")[:160],
        "structure": value.get("structure") if value.get("structure") in _STRUCTURES else "auto",
        "merge_first_paragraph": value.get("merge_first_paragraph") is True,
    }


# --- Writing ("vibe writing") --------------------------------------------------------------------

# The formatting the Documents editor renders natively. Every writer/editor prompt uses the same vocabulary, so what the
# model produces becomes real code blocks, KaTeX formulas, coloured boxes and tables in the editor (not plain text).
RICH_HTML_RULES = """Formattazione disponibile (HTML che l'editor rende nativamente: usala quando serve al contenuto, senza esagerare)
- Struttura: <h2>/<h3>/<h4> (mai <h1>), <p>, <ul>/<ol>/<li> (anche annidati), <hr> tra parti nettamente diverse.
- Enfasi: <strong>, <em>, <u>, <s>; colore del testo <span style="color:#1d4ed8">…</span> per termini chiave (pochi colori coerenti:
  blu #1d4ed8, verde #047857, rosso #b91c1c, viola #6d28d9, arancio #c2410c); evidenziatore <mark style="background-color:#fef08a">…</mark>.
- Codice: nel testo <code>nome</code>; blocchi <pre><code class="language-python">…</code></pre> (language-python, language-javascript,
  language-html, language-css, language-java, language-c, language-cpp, language-sql, language-bash, language-json, …). Dentro il codice
  escapa &lt; &gt; &amp;, mantieni a capo e rientri reali, niente tag di formattazione. Ogni esempio di programmazione va in un blocco di codice.
- Formule (LaTeX, rese con KaTeX): nel testo <span data-type="inline-math" data-latex="x^2+1"></span>; formule in evidenza su una riga propria
  <div data-type="block-math" data-latex="\\frac{-b\\pm\\sqrt{b^2-4ac}}{2a}"></div>. Mai $…$ o \\(…\\) nel testo: sempre questi elementi.
  Nell'attributo data-latex scrivi LaTeX normale (un solo backslash per comando, es. \\frac, \\sqrt, \\alpha), usa &quot; per eventuali virgolette.
- Box colorati: <div data-callout="KIND"><p><strong>Titolo</strong></p><p>…</p></div> con KIND tra info (nota, approfondimento),
  tip (suggerimento, trucco), warning (attenzione, errore comune), definition (definizione, regola), example (esempio svolto),
  exercise (esercizio; la soluzione dopo, in un box example o in un paragrafo «Soluzione»). Dentro un box: paragrafi, elenchi, codice, formule.
- Tabelle: <table><thead><tr><th>…</th></tr></thead><tbody><tr><td>…</td></tr></tbody></table>; celle evidenziate con
  <td style="background-color:#eff6ff">.
- Citazioni testuali: <blockquote><p>…</p></blockquote>.
Per documenti tecnici o didattici (programmazione, matematica, fisica, chimica) codice, formule, box ed esempi sono ATTESI: un manuale di
programmazione senza blocchi di codice o una dispensa di matematica senza formule sono incompleti. In un testo didattico di più sezioni
metti in box le definizioni, i suggerimenti, gli errori comuni e gli esercizi: rendono la pagina leggibile a colpo d'occhio."""

WRITE_SYSTEM_PROMPT = """Sei Document Builder, co-autore di un editor di testi didattico. Scrivi testo PRONTO DA INSERIRE nel documento dell'utente.

Regole di scrittura
- Scrivi nella stessa lingua, persona, registro, lessico e livello del testo esistente; se è breve o assente, deduci dal titolo e dall'istruzione. Il testo deve sembrare scritto dalla stessa mano.
- Collega il nuovo testo a quello che c'è prima e dopo: niente ripetizioni di ciò che è già scritto, niente ripartenze («In questo documento…») se non servono, transizioni naturali.
- Sviluppa davvero: concetti, spiegazioni, esempi concreti, collegamenti, non frasi generiche. Rispetta la lunghezza obiettivo (±15%).
- Non inventare dati precisi, date, statistiche, citazioni o fonti che non sono nel documento: se servono, resta generale o formula in modo prudente.
- Output SOLO HTML (vedi sotto; titoli al livello sotto l'ultimo titolo che precede). Nessun Markdown (niente **, #, ``` o $), nessun commento o meta-testo («Ecco…»), nessun segnaposto, niente <html>/<body>/<style>/<script>.
- Mantieni la struttura del documento: se il testo esistente è fatto di paragrafi, non introdurre elenchi puntati a caso; usa sottotitoli solo se il documento ne ha o se la parte è lunga.

""" + RICH_HTML_RULES

_OUTLINE_PROMPT = """Pianifica le sezioni di un testo da scrivere. Rispondi SOLO con JSON valido:
{"sections":[{"heading":"titolo sezione","points":["punto chiave 1","punto chiave 2"],"subsections":["sottotitolo facoltativo"],"words":N}]}
Numero di sezioni proporzionato alla lunghezza: circa una ogni 400-600 parole (minimo 3, massimo 16). Coerenti con titolo e testo esistente,
senza ripetere ciò che c'è già, senza sovrapposizioni tra sezioni (ogni punto appartiene a UNA sola sezione); la somma di "words" ≈ lunghezza obiettivo.
Per sezioni oltre 700 parole indica 2-4 "subsections"."""


def plain_words(html: str) -> int:
    text = re.sub(r"<[^>]+>", " ", html or "")
    return len([word for word in re.split(r"\s+", text) if word])


def _context_block(context: dict) -> str:
    outline = context.get("outline") if isinstance(context.get("outline"), list) else []
    outline_text = "\n".join(
        f"{'  ' * (max(1, int(item.get('level') or 1)) - 1)}- {str(item.get('text') or '')[:120]}"
        for item in outline[:60]
        if isinstance(item, dict)
    )
    parts = [f"TITOLO DEL DOCUMENTO: {str(context.get('title') or 'senza titolo')[:200]}"]
    if outline_text:
        parts.append(f"STRUTTURA (titoli esistenti):\n{outline_text}")
    before = str(context.get("before") or "")[-7000:]
    after = str(context.get("after") or "")[:1500]
    if before.strip():
        parts.append(f"TESTO PRECEDENTE (fino al punto di inserimento):\n{before}")
    else:
        parts.append("TESTO PRECEDENTE: (nessuno: è l'inizio del documento)")
    if after.strip():
        parts.append(f"TESTO SEGUENTE (dopo il punto di inserimento):\n{after}")
    selection = str(context.get("selection") or "")[:6000]
    if selection.strip():
        parts.append(f"TESTO SELEZIONATO:\n{selection}")
    kinds = context.get("exercises") if isinstance(context.get("exercises"), dict) else {}
    python_count, checked_count = int(_num(kinds.get("python"), 0, 999) or 0), int(_num(kinds.get("checked"), 0, 999) or 0)
    js_count = int(_num(kinds.get("javascript"), 0, 999) or 0)
    if python_count or checked_count or js_count:
        code_cells = f"{python_count} celle Python eseguibili, " + (f"{js_count} celle JavaScript eseguibili, " if js_count else "")
        parts.append(
            f"ESERCIZI GIÀ NEL DOCUMENTO: {code_cells}{checked_count} esercizi verificati in pagina "
            "(nel testo sopra vedi solo le consegne). Ogni nuovo esercizio va scritto nello stesso modo: consegna nel box "
            "«Esercizio N · …» SUBITO SEGUITA dal suo blocco (python-exercise o check-exercise), mai solo testo. "
            "Continua la numerazione degli esercizi esistenti."
        )
    return "\n\n".join(parts)


@dataclass
class WriteResult:
    html: str
    words: int
    steps: list[str] = field(default_factory=list)
    prompt_tokens: int = 0
    completion_tokens: int = 0
    responses: list[Any] = field(default_factory=list)
    # Illustrations generated for the document (billed per image by the caller).
    images: int = 0

    def add(self, response: Any) -> None:
        self.responses.append(response)
        self.prompt_tokens += response.prompt_tokens
        self.completion_tokens += response.completion_tokens


def _task_brief(spec: dict, merge: bool) -> str:
    placement = {
        "replace_selection": "Il tuo testo SOSTITUISCE il testo selezionato: deve contenerne e sviluppare le idee, non solo aggiungerle.",
        "after_selection": "Il tuo testo viene inserito subito DOPO la selezione.",
        "at_cursor": "Il tuo testo viene inserito nel punto del cursore, tra TESTO PRECEDENTE e TESTO SEGUENTE.",
        "end_of_document": "Il tuo testo viene aggiunto IN FONDO al documento.",
    }[spec["placement"]]
    task = {
        "expand": "Espandi e approfondisci",
        "continue": "Prosegui il testo da dove si interrompe",
        "draft": "Sviluppa il documento a partire da titolo e incipit",
        "insert": "Scrivi la parte richiesta",
        "summarize": "Sintetizza",
    }[spec["task"]]
    extra = ""
    if merge:
        extra = " Il primo paragrafo CONTINUA direttamente la frase interrotta (non ripeterne l'inizio, non aprire con maiuscola se la frase è a metà)."
    return f"COMPITO: {task}. {placement}{extra} Lunghezza obiettivo: circa {spec['target_words']} parole. Struttura: {spec['structure']}. Registro: {spec['tone'] or 'come il testo esistente'}."


async def write_text(
    *,
    generate: GenerateFn,
    instruction: str,
    understanding: str,
    spec: dict,
    context: dict,
    language: str,
    provider: Optional[str] = None,
    model: Optional[str] = None,
    previous_draft: str = "",
) -> WriteResult:
    """Agentic text production: (outline →) draft → length check → one extension pass."""
    result = WriteResult(html="", words=0)
    target = int(spec["target_words"])
    merge = bool(spec.get("merge_first_paragraph"))
    base_context = _context_block(context)
    brief = _task_brief(spec, merge)
    header = (
        f"Lingua interfaccia: {language}\n\n{base_context}\n\nISTRUZIONE DELL'UTENTE:\n{instruction}\n"
        f"INTERPRETAZIONE CONFERMATA: {understanding}\n\n{brief}"
    )

    python_doc, workbook = exercise_mode(instruction, context)
    exercise_rules = check_exercises.exercise_rules(f"{instruction}{' ' + code_language(instruction, context) if python_doc else ''}") if workbook else ""
    default_system = WRITE_SYSTEM_PROMPT + ("\n\n" + exercise_rules if exercise_rules else "")
    if not workbook and _ASKS_MAPS.search(instruction or ""):
        default_system += "\n\n" + check_exercises.MAP_RULES

    async def call(prompt: str, max_words: int, system: str = default_system, temperature: float = 0.6) -> str:
        # Rich markup (code, formulas, coloured spans, boxes) costs tokens that are not words; runnable exercises even more.
        max_tokens = min(16000, int(max_words * (4.5 if workbook else 3.2)) + 800)
        response = await generate(
            messages=[{"role": "user", "content": prompt}],
            system_prompt=system,
            provider=provider,
            model=model,
            temperature=temperature,
            max_tokens=max_tokens,
            allow_web_search=False,
        )
        result.add(response)
        out = strip_code_fence(response.content)
        if not out:
            raise ValueError("Il modello non ha restituito testo")
        if response.completion_tokens >= max_tokens - 8:
            raise ValueError("Il testo generato è stato interrotto: chiedi una parte più breve o più mirata")
        return out

    if previous_draft.strip():
        # Refinement of a proposal the user has already seen ("più lungo", "più formale", …).
        result.steps.append("Rielaboro la bozza precedente secondo la tua richiesta")
        html = await call(f"{header}\n\nBOZZA PRECEDENTE DA MODIFICARE:\n{previous_draft[:20000]}\n\nApplica l'istruzione alla bozza e restituisci la versione completa aggiornata.", target)
    elif target >= 700 and spec["task"] in {"draft", "insert", "expand"}:
        result.steps.append("Pianifico le sezioni prima di scrivere")
        outline_raw = await call(f"{header}\n\nPianifica ora le sezioni.", 1200, system=_OUTLINE_PROMPT, temperature=0.3)
        try:
            sections = json.loads(outline_raw[outline_raw.index("{"): outline_raw.rindex("}") + 1]).get("sections") or []
        except (ValueError, json.JSONDecodeError):
            sections = []
        sections = [item for item in sections if isinstance(item, dict) and str(item.get("heading") or "").strip()][:MAX_SECTIONS]
        if len(sections) < 2:
            html = await call(header, target)
        else:
            outline_text = "\n".join(
                f"{n}. {str(item['heading'])[:100]} — " + "; ".join(str(point)[:100] for point in (item.get("points") or [])[:6])
                for n, item in enumerate(sections, 1)
            )
            # Sections are written in parallel (bounded): a long document stays within the request time,
            # and every writer sees the whole outline so they do not overlap.
            gate = asyncio.Semaphore(SECTION_CONCURRENCY)
            result.steps.append(f"Scrivo {len(sections)} sezioni in parallelo seguendo la scaletta")

            async def write_section(n: int, item: dict) -> str:
                words = int(_num(item.get("words"), 80, 1500) or max(120, target // len(sections)))
                subs = [str(sub)[:100] for sub in (item.get("subsections") or []) if str(sub).strip()][:4]
                sub_text = (" Articola la sezione con questi sottotitoli <h3>: " + "; ".join(f"«{sub}»" for sub in subs) + ".") if subs else ""
                position = "È la PRIMA sezione: apri il discorso." if n == 1 else ("È l'ULTIMA sezione: chiudi il discorso con una conclusione." if n == len(sections) else "È una sezione intermedia: non introdurre né concludere il documento.")
                prompt = (
                    f"{header}\n\nSCALETTA COMPLETA:\n{outline_text}\n\n"
                    f"Scrivi SOLO la sezione {n}: «{item['heading']}», con titolo <h2> e ~{words} parole. {position}{sub_text} "
                    "Tratta solo i punti di questa sezione: gli altri sono scritti da altri autori in parallelo."
                )
                async with gate:
                    try:
                        return await call(prompt, words)
                    except Exception:
                        # One retry with a looser budget; a section that still fails must not sink the whole document.
                        logger.warning("Document section %s failed, retrying", n, exc_info=True)
                        try:
                            return await call(prompt, int(words * 1.5))
                        except Exception:
                            logger.exception("Document section %s failed twice", n)
                            result.steps.append(f"La sezione {n} («{str(item['heading'])[:60]}») non è stata scritta: puoi chiederla di nuovo")
                            return ""

            written = [part for part in await asyncio.gather(*(write_section(n, item) for n, item in enumerate(sections, 1))) if part]
            if not written:
                raise ValueError("Non sono riuscito a scrivere le sezioni: riprova")
            html = "".join(written)
    else:
        result.steps.append("Scrivo la bozza usando titolo, struttura e testo circostante")
        html = await call(header, target)

    if workbook:
        html = await repair_written_exercises(generate, check_exercises.repair_specs(html), result, provider, model)
    words = plain_words(html)
    # Length check: an "expand"/"draft"/"continue" that came back far too short is extended once.
    if not previous_draft.strip() and spec["task"] in {"expand", "continue", "draft", "insert"} and words < target * 0.6 and 80 <= target <= 2500:
        result.steps.append(f"Il testo ({words} parole) è più corto dell'obiettivo ({target}): lo sviluppo ulteriormente")
        html = await call(
            f"{header}\n\nBOZZA ATTUALE ({words} parole, TROPPO BREVE):\n{html}\n\n"
            f"Riscrivi la bozza completa portandola a circa {target} parole: aggiungi spiegazioni, esempi concreti e collegamenti invece di ripetere. Restituisci l'intera versione.",
            target,
        )
        words = plain_words(html)
    if workbook:
        html = check_exercises.repair_specs(html)
    html = check_exercises.repair_maps(html)
    result.html = html
    result.words = words
    return result


# Asking for exercises, even with a typo («eservizi», «esrcizi»), or for a quiz / a check of what was learnt.
_ASKS_EXERCISES = re.compile(r"\bes\w{0,3}[cs]?izi\w*|\bquiz\w*|\bexercis\w*|\bcruciverba\b|\bimpiccato\b|\bsudoku\b|\bscacch\w*", re.I)


def code_language(instruction: str, context: dict) -> str:
    """«python» or «javascript» for the code cells of a write: the one the request names, else the one the document already uses."""
    if python_exercises.wants_javascript(instruction):
        return "javascript"
    if re.search(r"\bpython\b", instruction or "", re.I):
        return "python"
    kinds = context.get("exercises") if isinstance(context.get("exercises"), dict) else {}
    if int(_num(kinds.get("javascript"), 0, 999) or 0) > int(_num(kinds.get("python"), 0, 999) or 0):
        return "javascript"
    return "javascript" if python_exercises.wants_javascript(str(context.get("title") or "")) else "python"


def exercise_mode(instruction: str, context: dict) -> tuple[bool, bool]:
    """(python cells, checked exercises) for a Document Builder write.

    The document already holding exercises (`context.exercises`, counted by the editor), a workbook title or a request that
    asks for exercises all switch the exercise rules on: the writer then builds real checked blocks, never plain text."""
    kinds = context.get("exercises") if isinstance(context.get("exercises"), dict) else {}
    title = str(context.get("title") or "")
    signal = f"{title}\n{instruction}"
    context_text = json.dumps(context, ensure_ascii=False)
    python_doc = (bool(kinds.get("python")) or bool(kinds.get("javascript")) or "python-exercise" in context_text
                  or python_exercises.is_python_workbook(signal)
                  or (bool(_ASKS_EXERCISES.search(instruction)) and bool(re.search(r"\b(?:python|javascript|js|coding|programm\w*)\b", signal, re.I))))
    checked_doc = (python_doc or bool(kinds.get("checked")) or "check-exercise" in context_text
                   or check_exercises.is_workbook(signal) or bool(_ASKS_EXERCISES.search(instruction)))
    return python_doc, checked_doc


async def repair_written_exercises(generate: GenerateFn, html: str, result: "WriteResult", provider: Optional[str], model: Optional[str]) -> str:
    """Keys the writer got wrong (chess lines, equations…) get one correction pass, like the workbook generation."""
    broken = check_exercises.broken_specs(html)
    if not broken:
        return html
    listing = "\n\n".join(f"ESERCIZIO {i}\nCONSEGNA: {task}\nJSON: {spec}\nPROBLEMI: {'; '.join(issues)}"
                           for i, (task, spec, issues) in enumerate(broken, 1))
    try:
        response = await generate(
            messages=[{"role": "user", "content": listing}], system_prompt=check_exercises.REPAIR_PROMPT,
            provider=provider, model=model, temperature=0.2, max_tokens=4000, allow_web_search=False,
        )
        result.add(response)
        result.steps.append(f"Controllo le soluzioni di {len(broken)} esercizi e le correggo")
        raw = strip_code_fence(response.content or "")
        fixed = json.loads(raw[raw.index("["): raw.rindex("]") + 1])
        fixes = {spec: item for (_, spec, _), item in zip(broken, fixed) if isinstance(item, dict)}
        return check_exercises.replace_specs(html, fixes)
    except Exception:
        logger.warning("Document Builder: exercise repair failed", exc_info=True)
        return html


# --- Analysis ------------------------------------------------------------------------------------
# A review of the document (formatting, structure, content, language) that edits nothing: the user
# gets a diagnosis with concrete fixes, optional formatting operations and follow-up prompts.

ANALYZE_SYSTEM_PROMPT = """Sei Document Builder, revisore esperto di testi didattici e professionali. Analizza il documento dell'utente
in modo articolato e concreto, senza modificarlo. Ricevi: titolo, statistiche di formattazione (stat), struttura dei titoli e il testo.

Rispondi SOLO con JSON valido, nella lingua dell'utente:
{"summary":"3-5 frasi: che documento è, a chi si rivolge, giudizio complessivo",
 "scores":{"struttura":1-5,"formattazione":1-5,"chiarezza":1-5,"contenuto":1-5,"lingua":1-5},
 "strengths":["2-4 punti di forza specifici"],
 "formatting":[{"issue":"problema di formattazione o impaginazione, con dove si trova","fix":"come correggerlo, con valori"}],
 "structure":[{"issue":"...","fix":"..."}],
 "content":[{"issue":"lacune, passaggi poco chiari, ripetizioni, affermazioni da verificare, coerenza con titolo e pubblico","fix":"..."}],
 "language":[{"issue":"errori, registro, frasi troppo lunghe, termini ripetuti (cita il passaggio)","fix":"versione corretta o suggerimento"}],
 "priorities":["le 3 azioni più utili, in ordine"],
 "suggestions":["2-4 richieste brevi, all'imperativo, che l'utente può inviarti per applicare le correzioni (es. «Uniforma la spaziatura tra i paragrafi»)"],
 "operations":[...]}

Regole
- Sii specifico: cita titoli o brevi frammenti (max 12 parole) del testo; niente consigli generici validi per qualsiasi documento.
- Formattazione: gerarchia dei titoli (salti di livello, titoli troppo lunghi o non paralleli), paragrafi troppo lunghi o troppo brevi,
  spaziatura incoerente o righe vuote usate come spazio, elenchi scritti a mano invece che come elenchi, rientri irregolari, font e dimensioni miste,
  enfasi eccessiva (grassetti, maiuscole), tabelle e immagini senza didascalia.
- Contenuto: completezza rispetto al titolo, logica e progressione, esempi, definizioni mancanti, accuratezza (segnala ciò che va verificato, non inventare fonti).
- Max 6 voci per ciascuna lista; lista vuota se non c'è nulla da segnalare.
- "operations": SOLO correzioni di formattazione sicure e meccaniche, con lo stesso formato delle operazioni di formattazione
  (paragraph_format, text_style, normalize_spacing, detect_structure, smart_indent); lista vuota se non servono."""


def sanitize_analysis(raw: Any) -> dict:
    """Keep only well-formed analysis fields (the client renders them as-is)."""
    data = raw if isinstance(raw, dict) else {}

    def items(key: str) -> list[dict]:
        out = []
        for item in data.get(key) or []:
            if isinstance(item, dict) and str(item.get("issue") or "").strip():
                out.append({"issue": str(item["issue"]).strip()[:400], "fix": str(item.get("fix") or "").strip()[:500]})
        return out[:6]

    def strings(key: str, limit: int, size: int = 300) -> list[str]:
        return [str(item).strip()[:size] for item in (data.get(key) or []) if isinstance(item, str) and item.strip()][:limit]

    scores = {}
    for key, value in (data.get("scores") or {}).items() if isinstance(data.get("scores"), dict) else []:
        number = _num(value, 1, 5)
        if number is not None and isinstance(key, str):
            scores[key[:30]] = int(round(number))
    return {
        "summary": str(data.get("summary") or "").strip()[:1500],
        "scores": scores,
        "strengths": strings("strengths", 4),
        "formatting": items("formatting"),
        "structure": items("structure"),
        "content": items("content"),
        "language": items("language"),
        "priorities": strings("priorities", 4),
        "suggestions": strings("suggestions", 4, 160),
        "operations": sanitize_operations(data.get("operations")),
    }


# --- Whole-document generation (chat hand-off → Documenti) --------------------------------------
# The chat hands a request over («scrivimi un documento: guida Python per principianti»): the document is
# planned, then its sections are written in parallel and streamed IN ORDER into the editor as they are ready.
# Text already written in the chat travels as reference material: it is rewritten into a real document,
# never pasted verbatim.

GENERATE_OUTLINE_PROMPT = """Sei Document Builder. Progetta un documento NUOVO da scrivere nell'editor di testi di una piattaforma didattica.
Rispondi SOLO con JSON valido:
{"title":"titolo del documento","subtitle":"sottotitolo breve o stringa vuota","audience":"destinatari e livello",
 "total_words":N,"sections":[{"heading":"titolo sezione","points":["contenuto da trattare",...],"subsections":["sottotitolo facoltativo"],"words":N,
 "elements":["code"|"formula"|"table"|"callout"|"exercise"|"example"]}]}
Regole:
- Rispetta argomento, destinatari, lunghezza e vincoli della richiesta. «piccolo/breve» ≈ 900-1500 parole; senza indicazioni 1800-2500;
  «completo/approfondito» 3000-4500; N pagine ≈ 450 parole a pagina (massimo 7000).
- Da 3 a 12 sezioni, una ogni 300-600 parole; nessuna sovrapposizione tra sezioni; la somma di "words" ≈ total_words.
- Se c'è MATERIALE DI RIFERIMENTO (testo scritto prima in chat, documenti allegati), il documento deve coprirne tutti i contenuti
  utili, riorganizzati e migliorati: ignora codice HTML/CSS di impaginazione, saluti e meta-testo.
- "elements": cosa serve davvero alla sezione (codice per la programmazione, formule per matematica/fisica, tabelle per confronti,
  box per definizioni e avvertenze, esercizi con soluzioni per verificare)."""

GENERATE_SECTION_PROMPT = """Sei Document Builder e scrivi UNA sezione di un documento nuovo per l'editor di testi di una piattaforma didattica.
Il documento viene composto unendo le sezioni scritte in parallelo da più autori: scrivi solo la tua, coerente con la scaletta.
- Inizia con il titolo della sezione in <h2> (sottosezioni in <h3>). Niente <h1>: il titolo del documento c'è già.
- Sviluppa davvero: spiegazioni chiare, esempi concreti, passaggi, collegamenti. Rispetta la lunghezza indicata (±15%).
- Usa il materiale di riferimento come fonte per i contenuti, riscrivendolo in forma di documento (non copiare impaginazioni, HTML o meta-testo).
- Non inventare dati, date, statistiche o citazioni precise che non conosci con certezza.
- Output SOLO HTML (vocabolario sotto). Nessun Markdown (niente **, #, ``` o $), nessun commento, nessuna frase come «Ecco la sezione».

""" + RICH_HTML_RULES

MATERIAL_MAX_CHARS = 16000


def material_text(raw: str, max_chars: int = MATERIAL_MAX_CHARS) -> str:
    """Reference material as readable text: an HTML page from the chat loses its markup, scripts and styles."""
    text = (raw or "").strip()
    if not text:
        return ""
    # A chat message may wrap a page in a fenced block (```html_page …```): keep what is inside.
    text = re.sub(r"```[\w-]*\n?", "", text)
    if re.search(r"<(?:html|body|div|section|p|h[1-6]|style|script)\b", text, re.I):
        soup = BeautifulSoup(text, "html.parser")
        for node in soup(["script", "style", "noscript", "svg", "head"]):
            node.decompose()
        for code in soup.find_all(["pre", "code"]):
            code.replace_with(f"\n```\n{code.get_text()}\n```\n" if code.name == "pre" else f"`{code.get_text()}`")
        text = soup.get_text("\n")
        text = re.sub(r"\n[ \t]*\n(?:[ \t]*\n)+", "\n\n", text)
    return text.strip()[:max_chars]


IMAGE_RULES = """ILLUSTRAZIONI: il docente vuole immagini. Inserisci nella tua sezione AL MASSIMO 2 illustrazioni, solo dove aiutano davvero a
capire (un fenomeno, un oggetto, un ambiente, una scena storica, un'opera), MAI per mappe, grafici, schemi con scritte, formule o tabelle.
Ognuna è un blocco a sé:
<div data-type="ai-image" data-layout="wide"><pre data-part="prompt">descrizione IN INGLESE di cosa mostrare: soggetto, ambientazione, punto di vista; nessun testo nell'immagine</pre><p>Didascalia breve nella lingua del documento</p></div>
"data-layout": "wide" = immagine orizzontale a tutta larghezza (scene, paesaggi, ambienti, eventi), tra due paragrafi;
"side" = immagine affiancata al testo (un oggetto, un animale, una pianta, uno strumento, un ritratto): metti il blocco SUBITO PRIMA
del paragrafo che descrive il soggetto, un paragrafo lungo (almeno 60 parole), e il testo gli scorre accanto.
La piattaforma genera l'immagine al posto del blocco."""

MAX_IMAGES_PER_SECTION = 2
MAX_IMAGES_PER_DOCUMENT = 12
IMAGE_STYLE = ("Educational illustration for a school workbook, clear and accurate, clean modern flat style with soft colours, "
               "white background, absolutely no text, letters, numbers or labels in the image. Subject: ")

_ASKS_IMAGES = re.compile(r"\b(?:immagin[ei]|illustrazion[ei]|illustrat[oaie]|fotografi[ae]|figure illustrative|pictures?|images?|illustrations?)\b", re.I)
_NO_IMAGES = re.compile(r"\b(?:senza|niente|nessuna)\s+(?:immagin[ei]|illustrazion[ei]|foto)", re.I)
_ASKS_MAPS = re.compile(r"\b(?:geografi\w*|mapp[ae]|cartin[ae]|carta geografica|regioni italiane|province|continent\w*|capitali|esplorazion\w*"
                        r"|scoperte geografiche|imper[oi]|rotte?|migrazion\w*|stati (?:europei|del mondo)|confini)\b", re.I)


def wants_images(text: str) -> bool:
    """The brief asks for pictures (and does not refuse them)."""
    return bool(_ASKS_IMAGES.search(text or "")) and not _NO_IMAGES.search(text or "")


def _attr(value: str) -> str:
    return html_escape(value).replace('"', "&quot;")


async def generate_document_stream(
    *,
    generate: GenerateFn,
    brief: str,
    title_hint: str = "",
    material: str = "",
    language: str = "it",
    outline_provider: Optional[str] = None,
    outline_model: Optional[str] = None,
    provider: Optional[str] = None,
    model: Optional[str] = None,
    usage: Optional[WriteResult] = None,
    workbook: Optional[bool] = None,
    plan: Optional[dict] = None,
    lesson: str = "completa",
    images: Optional[bool] = None,
    make_image: Optional[Callable[[str, str], Awaitable[str]]] = None,
):
    """Yield events: status · outline · section (in document order) · done. ``usage`` accumulates every call for billing.
    ``workbook`` (default: detected from the brief) writes an «Eserciziario» in chapters: explanations, then exercises checked in
    the page (answers, graphs, geometry, logic games, Python cells) and a «Verifica delle competenze» closing each chapter.
    ``plan`` (from the guided studio, `workbook_plan`) is a structure the teacher approved: no outline call, each chapter is
    written with exactly its planned exercises.
    ``images`` (default: asked in the brief) lets the writers place illustrations that ``make_image`` (prompt → URL) draws; maps are
    drawn from data (no option) in workbooks and geography/history documents."""
    result = usage if usage is not None else WriteResult(html="", words=0)
    if plan:
        workbook = True
        if workbook_plan.uses_python(plan):
            brief = f"{brief}\nEsercizi di programmazione {workbook_plan.code_language(plan)}."
    if workbook is None:
        workbook = check_exercises.is_workbook(f"{title_hint}\n{brief}")
    python_doc = workbook and python_exercises.is_python_workbook(f"{title_hint}\n{brief}")
    outline_system = GENERATE_OUTLINE_PROMPT + (
        "\n" + check_exercises.WORKBOOK_OUTLINE_RULES
        + ("\n" + python_exercises.outline_rules_for(f"{title_hint}\n{brief}") if python_doc else "") if workbook else "")
    section_system = GENERATE_SECTION_PROMPT + (
        "\n\n" + check_exercises.exercise_rules(f"{title_hint}\n{brief}") + "\n\n" + check_exercises.WORKBOOK_SECTION_RULES if workbook else "")
    if images is None:
        images = wants_images(f"{title_hint}\n{brief}")
    images = bool(images and make_image)
    if images:
        section_system += "\n\n" + IMAGE_RULES
    if not workbook and _ASKS_MAPS.search(f"{title_hint}\n{brief}"):
        section_system += "\n\n" + check_exercises.MAP_RULES
    reference = material_text(material)
    header = (
        f"Lingua: {language}\n\nRICHIESTA DEL DOCENTE:\n{brief.strip()[:4000]}\n"
        + (f"\nTITOLO SUGGERITO: {title_hint.strip()[:120]}\n" if title_hint.strip() else "")
        + (f"\nMATERIALE DI RIFERIMENTO (da rielaborare, non da incollare):\n{reference}\n" if reference else "")
    )

    if plan:
        sections = workbook_plan.plan_sections(plan, lesson)
    else:
        yield {"type": "status", "text": "Progetto la struttura del documento…"}
        response = await generate(
            messages=[{"role": "user", "content": f"{header}\nProgetta ora il documento."}],
            system_prompt=outline_system, provider=outline_provider or provider, model=outline_model or model,
            temperature=0.3, max_tokens=3000, allow_web_search=False,
        )
        result.add(response)
        raw = strip_code_fence(response.content or "")
        try:
            outline = json.loads(raw[raw.index("{"): raw.rindex("}") + 1])
        except (ValueError, json.JSONDecodeError):
            outline = {}
        sections = [s for s in (outline.get("sections") or []) if isinstance(s, dict) and str(s.get("heading") or "").strip()][:12]
        if len(sections) < 2:
            sections = [{"heading": "Introduzione", "points": [], "words": 400}, {"heading": "Approfondimento", "points": [], "words": 700},
                        {"heading": "Esercizi e verifica", "points": [], "words": 400, "elements": ["exercise"]}]
    source = plan or outline
    title = str(source.get("title") or title_hint or "Documento").strip()[:140]
    subtitle = str(source.get("subtitle") or "").strip()[:200]
    total = int(_num(source.get("total_words"), 500, 7000) or sum(int(s.get("words") or 0) for s in sections) or 1800)
    outline_text = "\n".join(
        f"{n}. {str(s['heading'])[:100]} — " + "; ".join(str(p)[:120] for p in (s.get("points") or [])[:8])
        for n, s in enumerate(sections, 1)
    )
    yield {"type": "outline", "title": title, "subtitle": subtitle, "sections": [str(s["heading"])[:100] for s in sections],
           **({"variant": "workbook"} if workbook else {})}

    gate = asyncio.Semaphore(SECTION_CONCURRENCY)

    async def write(n: int, item: dict) -> str:
        words = int(_num(item.get("words"), 120, 1500) or max(200, total // len(sections)))
        subs = [str(sub)[:100] for sub in (item.get("subsections") or []) if str(sub).strip()][:4]
        elements = [str(e) for e in (item.get("elements") or []) if str(e).strip()][:6]
        position = ("È la PRIMA sezione: apri il documento (di cosa parla, a chi serve, cosa si impara)." if n == 1
                    else "È l'ULTIMA sezione: chiudi il documento (sintesi, prossimi passi o verifica finale)." if n == len(sections)
                    else "È una sezione intermedia: non introdurre né concludere il documento.")
        prompt = (
            f"{header}\nTITOLO DEL DOCUMENTO: {title}\nSCALETTA COMPLETA:\n{outline_text}\n\n"
            f"Scrivi SOLO la sezione {n}: «{item['heading']}», circa {words} parole. {position}"
            + (f" Sottosezioni <h3>: " + "; ".join(f"«{s}»" for s in subs) + "." if subs else "")
            + (f" Elementi attesi: {', '.join(elements)}." if elements else "")
            + " Gli altri punti della scaletta li scrivono altri autori."
            + (f"\n\n{workbook_plan.chapter_instructions(item)}" if plan else "")
        )
        max_tokens = min(16000, int(words * (4.5 if workbook else 3.2)) + (2500 if workbook else 800)
                         + 600 * (len(item.get("exercises") or []) + 2 * bool(item.get("check"))))
        for attempt in range(2):
            try:
                async with gate:
                    response = await generate(
                        messages=[{"role": "user", "content": prompt}], system_prompt=section_system,
                        provider=provider, model=model, temperature=0.6,
                        max_tokens=max_tokens if attempt == 0 else min(16000, int(max_tokens * 1.5)), allow_web_search=False,
                    )
                result.add(response)
                html = sanitize_document_html(strip_code_fence(response.content or ""))
                if workbook:
                    html = await repair_exercises(check_exercises.repair_specs(html))
                if plain_words(html):
                    return await place_images(check_exercises.repair_maps(html))
            except Exception:
                logger.warning("Document generation: section %s failed (attempt %s)", n, attempt + 1, exc_info=True)
        return f"<h2>{html_escape(str(item['heading']))}</h2><p><em>Questa sezione non è stata scritta: chiedila di nuovo all'Assistente.</em></p>"

    image_gate = asyncio.Semaphore(3)
    image_budget = [MAX_IMAGES_PER_DOCUMENT]

    async def place_images(html: str) -> str:
        """Illustration blocks the writer placed become generated pictures (or disappear when they cannot be drawn)."""
        if "ai-image" not in html:
            return html
        soup = BeautifulSoup(html, "html.parser")
        jobs = []
        for index, block in enumerate(soup.select('div[data-type="ai-image"]')):
            prompt_node = block.find("pre")
            prompt = (prompt_node.get_text(" ", strip=True) if prompt_node else "")[:900]
            if prompt_node:
                prompt_node.decompose()
            caption = block.get_text(" ", strip=True)[:240]
            if not images or index >= MAX_IMAGES_PER_SECTION or image_budget[0] <= 0 or len(prompt) < 8:
                block.decompose()
                continue
            image_budget[0] -= 1
            # A picture beside the text needs a long paragraph right after it to flow around; otherwise it goes full width.
            beside = block.find_next_sibling()
            side = (str(block.get("data-layout") or "") == "side" and beside is not None and beside.name == "p"
                    and beside.find("img") is None and len(beside.get_text(" ", strip=True).split()) >= 40)
            jobs.append((block, prompt, caption, beside if side else None))

        async def draw(prompt: str, size: str) -> str:
            async with image_gate:
                return await asyncio.wait_for(make_image(IMAGE_STYLE + prompt, size), timeout=150)

        urls = await asyncio.gather(*(draw(prompt, "1024x1024" if beside is not None else "1536x1024") for _, prompt, _, beside in jobs),
                                    return_exceptions=True)
        for (block, prompt, caption, beside), url in zip(jobs, urls):
            if isinstance(url, BaseException) or not url:
                logger.warning("Document illustration not generated (%s): %s", prompt[:80], url)
                block.decompose()
                continue
            result.images += 1
            if beside is not None:
                # Floated at the start of the paragraph it illustrates (the page keeps the two together).
                image = BeautifulSoup(f'<img src="{_attr(str(url))}" alt="{_attr(caption)}" title="{_attr(caption)}" width="280" data-layout="side">',
                                      "html.parser")
                beside.insert(0, image)
                block.decompose()
                continue
            picture = f'<p style="text-align: center"><img src="{_attr(str(url))}" alt="{_attr(caption)}" data-layout="wide"></p>'
            if caption:
                picture += f'<p style="text-align: center"><em>{html_escape(caption)}</em></p>'
            block.replace_with(BeautifulSoup(picture, "html.parser"))
        return str(soup)

    async def repair_exercises(html: str) -> str:
        """Generated keys are checked (chess lines, equations…); the broken ones get one correction pass."""
        broken = check_exercises.broken_specs(html)
        if not broken:
            return html
        listing = "\n\n".join(f"ESERCIZIO {i}\nCONSEGNA: {task}\nJSON: {spec}\nPROBLEMI: {'; '.join(issues)}"
                               for i, (task, spec, issues) in enumerate(broken, 1))
        try:
            async with gate:
                response = await generate(
                    messages=[{"role": "user", "content": listing}], system_prompt=check_exercises.REPAIR_PROMPT,
                    provider=provider, model=model, temperature=0.2, max_tokens=4000, allow_web_search=False,
                )
            result.add(response)
            raw = strip_code_fence(response.content or "")
            fixed = json.loads(raw[raw.index("["): raw.rindex("]") + 1])
            fixes = {spec: item for (_, spec, _), item in zip(broken, fixed) if isinstance(item, dict)}
            return check_exercises.replace_specs(html, fixes)
        except Exception:
            logger.warning("Workbook: exercise repair failed", exc_info=True)
            return html

    tasks = [asyncio.create_task(write(n, item)) for n, item in enumerate(sections, 1)]
    next_exercise = 1
    try:
        for n, task in enumerate(tasks, 1):
            yield {"type": "status", "text": f"Scrivo la sezione {n} di {len(tasks)}: {str(sections[n - 1]['heading'])[:80]}"}
            html = await task
            # Sections are written in parallel: their exercises are numbered again in reading order.
            html, next_exercise = check_exercises.renumber_exercises(html, next_exercise)
            result.words += plain_words(html)
            yield {"type": "section", "index": n, "html": html}
    finally:
        for task in tasks:
            task.cancel()
    yield {"type": "done", "words": result.words, "title": title, **({"variant": "workbook"} if workbook else {})}


def html_escape(value: str) -> str:
    return value.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
