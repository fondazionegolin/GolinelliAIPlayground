"""«Eserciziario Python» / «Eserciziario JavaScript»: documents whose exercises are runnable code cells.

An exercise is stored in the document HTML (the same HTML the editor saves) as

    <div data-type="python-exercise">
      <pre data-part="starter"><code class="language-python">…code the student starts from…</code></pre>
      <pre data-part="solution"><code class="language-python">…reference solution…</code></pre>
      <pre data-part="tests"><code class="language-python"># test: somma_pari(10) restituisce 30
    assert somma_pari(10) == 30, f"somma_pari(10) ha restituito {somma_pari(10)}"</code></pre>
    </div>

The editor renders it as a small notebook cell (frontend `PythonExerciseNode`); the tests run in the browser.
JavaScript cells are the same block with ``data-lang="javascript"`` and ``data-mode="console|web"``; web cells also carry
``<pre data-part="html">`` (the page the code works on). They run in a sandboxed iframe (frontend `lib/jsExercise.ts`).
Exports (Word/PDF) keep only the starter code: solution, tests and page HTML are for the teacher and the automatic check.
"""
from __future__ import annotations

import re

from bs4 import BeautifulSoup

_LANGS = r"(?:python|javascript|js|coding|programmazione)"
_WORKBOOK = re.compile(r"\beserciziari[oa]?\b|\bworkbook\b|\besercizi\w*\b[^.\n]{0,60}\b" + _LANGS + r"\b"
                       r"|\b(?:python|javascript|js|coding)\b[^.\n]{0,60}\besercizi\w*\b|\bexercises?\b[^.\n]{0,40}\b(?:python|javascript|js)\b", re.I)
_CODING = re.compile(r"\b(?:python|javascript|js|coding|programm\w*|codice|algoritm\w*)\b", re.I)
_JAVASCRIPT = re.compile(r"\b(?:javascript|js|ecmascript|node\.?js|dom|html)\b", re.I)
_PYTHON = re.compile(r"\bpython\b", re.I)


def is_python_workbook(text: str) -> bool:
    """The brief asks for a coding workbook (runnable cells): «eserciziario Python», «esercizi di JavaScript», …"""
    text = text or ""
    return bool(_WORKBOOK.search(text)) and bool(_CODING.search(text))


def wants_javascript(text: str) -> bool:
    """The coding language asked is JavaScript (named, and Python not named): the cells are JavaScript ones."""
    text = text or ""
    return bool(_JAVASCRIPT.search(text)) and not _PYTHON.search(text)


def exercise_rules_for(text: str) -> str:
    return JS_EXERCISE_RULES if wants_javascript(text) else PY_EXERCISE_RULES


def outline_rules_for(text: str) -> str:
    return JS_OUTLINE_RULES if wants_javascript(text) else PY_OUTLINE_RULES


PY_EXERCISE_RULES = """ESERCIZI PYTHON ESEGUIBILI (questo documento è un «Eserciziario Python»: chi lo legge scrive ed esegue il codice nella pagina)
Ogni esercizio è: consegna nel testo (box <div data-callout="exercise"> con titolo «Esercizio N · …», cosa fare, esempio di input/output atteso),
SUBITO SEGUITA dal blocco eseguibile:
<div data-type="python-exercise">
<pre data-part="starter"><code class="language-python">def somma_pari(n):
    # Scrivi qui il tuo codice
    pass</code></pre>
<pre data-part="solution"><code class="language-python">def somma_pari(n):
    return sum(i for i in range(0, n + 1, 2))</code></pre>
<pre data-part="tests"><code class="language-python"># test: somma_pari(10) restituisce 30
assert somma_pari(10) == 30, f"somma_pari(10) ha restituito {somma_pari(10)}"
# test: funziona anche con n = 0
assert somma_pari(0) == 0, f"somma_pari(0) ha restituito {somma_pari(0)}"</code></pre>
</div>
Regole:
- starter: lo scheletro da completare (firma della funzione, commenti-guida, MAI la soluzione). Per i primissimi esercizi può essere vuoto o una riga.
- solution: soluzione corretta e semplice, al livello degli studenti; deve superare TUTTI i test.
- tests: 2-5 test; ognuno inizia con una riga «# test: descrizione in italiano di cosa si controlla» seguita da assert con messaggio
  (f-string) che spiega cosa è uscito. I test usano le funzioni/variabili definite dalla soluzione. Per esercizi che stampano, i test
  possono leggere OUTPUT (stringa con tutto ciò che il codice ha stampato), es. assert "Ciao" in OUTPUT, f"Ho stampato: {OUTPUT!r}".
- Solo Python standard (anche math, random con seed, statistics); niente file, rete o input() negli esercizi da verificare.
- Codice dentro <code>: escapa &lt; &gt; &amp;, a capo e rientri reali (4 spazi), nessun tag dentro il codice.
- Prima di ogni gruppo di esercizi spiega con esempi svolti in <pre><code class="language-python"> (non eseguibili) come si risolvono;
  difficoltà crescente; ogni esercizio verifica UNA abilità chiara."""

PY_OUTLINE_RULES = """Questo documento è un «Eserciziario Python»: ogni sezione alterna spiegazione (concetti, esempi svolti in codice)
ed esercizi eseguibili (in "elements" metti "python_exercise"); 2-4 esercizi per sezione, difficoltà crescente; l'ultima sezione può
contenere esercizi di riepilogo. Totale indicativo 6-15 esercizi."""

JS_EXERCISE_RULES = """ESERCIZI JAVASCRIPT ESEGUIBILI (questo documento è un «Eserciziario JavaScript»: chi lo legge scrive ed esegue il codice nella pagina)
Ogni esercizio è: consegna nel testo (box <div data-callout="exercise"> con titolo «Esercizio N · …», cosa fare, esempio di input/output atteso),
SUBITO SEGUITA dal blocco eseguibile. Due modalità:
1) CONSOLE (funzioni, array, stringhe, oggetti, cicli): il risultato si vede nella console (console.log).
<div data-type="python-exercise" data-lang="javascript" data-mode="console">
<pre data-part="starter"><code class="language-javascript">function sommaPari(n) {
  // Scrivi qui il tuo codice
}

console.log(sommaPari(10))</code></pre>
<pre data-part="solution"><code class="language-javascript">function sommaPari(n) {
  let totale = 0
  for (let i = 0; i &lt;= n; i += 2) totale += i
  return totale
}

console.log(sommaPari(10))</code></pre>
<pre data-part="tests"><code class="language-javascript">// test: sommaPari(10) restituisce 30
assertEqual(sommaPari(10), 30)
// test: funziona anche con n = 0
assertEqual(sommaPari(0), 0)</code></pre>
</div>
2) PAGINA WEB (DOM, eventi, pulsanti, testi che cambiano): il codice lavora su una pagina vera mostrata sotto al codice;
<pre data-part="html"> contiene l'HTML del body della pagina (escapato), i test possono usare document e simulare clic:
<div data-type="python-exercise" data-lang="javascript" data-mode="web">
<pre data-part="html"><code class="language-html">&lt;button id="piu"&gt;+1&lt;/button&gt;
&lt;p id="valore"&gt;0&lt;/p&gt;</code></pre>
<pre data-part="starter"><code class="language-javascript">const pulsante = document.querySelector("#piu")
// Al clic aumenta il numero mostrato in #valore</code></pre>
<pre data-part="solution"><code class="language-javascript">const pulsante = document.querySelector("#piu")
const valore = document.querySelector("#valore")
pulsante.addEventListener("click", () =&gt; {
  valore.textContent = Number(valore.textContent) + 1
})</code></pre>
<pre data-part="tests"><code class="language-javascript">// test: dopo un clic la pagina mostra 1
document.querySelector("#piu").click()
assertEqual(document.querySelector("#valore").textContent.trim(), "1")</code></pre>
</div>
Regole:
- starter: lo scheletro da completare (firma della funzione, commenti-guida, MAI la soluzione); può finire con un console.log di prova.
- solution: soluzione corretta e semplice, JavaScript moderno (let/const, arrow function, for...of, template literal), al livello
  degli studenti; deve superare TUTTI i test.
- tests: 2-5 test; ognuno inizia con una riga «// test: descrizione in italiano di cosa si controlla» seguita da
  assertEqual(valore, atteso) (confronta anche array e oggetti) o assert(condizione, "messaggio che spiega cosa è uscito").
  I test vedono funzioni e variabili globali del codice (anche let/const); OUTPUT è il testo scritto con console.log,
  es. assert(OUTPUT.includes("Ciao"), `Ho scritto: ${OUTPUT}`). Nella pagina web i test leggono e cliccano gli elementi.
- Niente rete (fetch), niente prompt()/alert() negli esercizi da verificare, niente librerie esterne o import.
- Codice dentro <code>: escapa &lt; &gt; &amp;, a capo e rientri reali (2 spazi), nessun tag dentro il codice.
- Prima di ogni gruppo di esercizi spiega con esempi svolti in <pre><code class="language-javascript"> (non eseguibili) come si
  risolvono; difficoltà crescente; ogni esercizio verifica UNA abilità chiara. Usa la pagina web solo quando l'abilità è sul DOM."""

JS_OUTLINE_RULES = """Questo documento è un «Eserciziario JavaScript»: ogni sezione alterna spiegazione (concetti, esempi svolti in codice)
ed esercizi eseguibili (in "elements" metti "javascript_exercise"); 2-4 esercizi per sezione, difficoltà crescente; le sezioni sul
DOM e sugli eventi usano esercizi con pagina web; l'ultima sezione può contenere esercizi di riepilogo. Totale indicativo 6-15 esercizi."""


def strip_exercise_secrets(html: str) -> str:
    """Solutions, tests and page HTML out, starter code kept as an ordinary code block (Word/PDF export, printouts)."""
    if "python-exercise" not in (html or ""):
        return html
    soup = BeautifulSoup(html, "html.parser")
    for block in soup.select('div[data-type="python-exercise"]'):
        for part in block.select('pre[data-part="solution"], pre[data-part="tests"], pre[data-part="html"]'):
            part.decompose()
        starter = block.select_one('pre[data-part="starter"]')
        if starter is not None and starter.get_text().strip():
            del starter["data-part"]
            block.replace_with(starter)
        else:
            block.decompose()
    return str(soup)


def exercise_count(html: str) -> int:
    return len(re.findall(r'data-type="python-exercise"', html or ""))
