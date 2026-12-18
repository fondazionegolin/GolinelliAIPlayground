"""«Eserciziario Python»: documents whose exercises are runnable Python cells.

An exercise is stored in the document HTML (the same HTML the editor saves) as

    <div data-type="python-exercise">
      <pre data-part="starter"><code class="language-python">…code the student starts from…</code></pre>
      <pre data-part="solution"><code class="language-python">…reference solution…</code></pre>
      <pre data-part="tests"><code class="language-python"># test: somma_pari(10) restituisce 30
    assert somma_pari(10) == 30, f"somma_pari(10) ha restituito {somma_pari(10)}"</code></pre>
    </div>

The editor renders it as a small notebook cell (frontend `PythonExerciseNode`); the tests run in the browser.
Exports (Word/PDF) keep only the starter code: solution and tests are for the teacher and the automatic check.
"""
from __future__ import annotations

import re

from bs4 import BeautifulSoup

_WORKBOOK = re.compile(r"\beserciziari[oa]?\b|\bworkbook\b|\besercizi\w*\b[^.\n]{0,60}\b(?:python|coding|programmazione)\b"
                       r"|\b(?:python|coding)\b[^.\n]{0,60}\besercizi\w*\b|\bexercises?\b[^.\n]{0,40}\bpython\b", re.I)
_CODING = re.compile(r"\b(?:python|coding|programm\w*|codice|algoritm\w*)\b", re.I)


def is_python_workbook(text: str) -> bool:
    """The brief asks for a Python workbook: «eserciziario Python», «esercizi di coding in Python», …"""
    text = text or ""
    return bool(_WORKBOOK.search(text)) and bool(_CODING.search(text))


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


def strip_exercise_secrets(html: str) -> str:
    """Solutions and tests out, starter code kept as an ordinary code block (Word/PDF export, printouts)."""
    if "python-exercise" not in (html or ""):
        return html
    soup = BeautifulSoup(html, "html.parser")
    for block in soup.select('div[data-type="python-exercise"]'):
        for part in block.select('pre[data-part="solution"], pre[data-part="tests"]'):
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
