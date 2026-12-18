/**
 * «Eserciziario Python»: helpers for the runnable exercise cells of a document.
 *
 * Tests are plain Python written by the teacher (or generated): each test starts with a `# test: description` line,
 * followed by asserts. The check runs the code, then every test in a copy of the resulting namespace, inside the
 * document's Python runtime (Pyodide, in the browser), and prints one marker line with the results.
 * `OUTPUT` holds what the code printed, so exercises that print can be checked too.
 */

export interface ExerciseTest { name: string; code: string }
export interface TestResult { name: string; ok: boolean; detail?: string }
export interface CheckResult { error: string | null; output: string; results: TestResult[] }

export const CHECK_MARKER = '@@GOLINELLI_CHECK@@'

/** `# test: …` blocks → [{name, code}]. Code before the first marker is a test of its own. */
export function parseTests(source: string): ExerciseTest[] {
  const tests: ExerciseTest[] = []
  let current: ExerciseTest | null = null
  for (const line of (source || '').replace(/\r\n?/g, '\n').split('\n')) {
    const header = /^\s*#\s*test\s*:\s*(.*)$/i.exec(line)
    if (header) {
      if (current && current.code.trim()) tests.push(current)
      current = { name: header[1].trim() || `Test ${tests.length + 1}`, code: '' }
      continue
    }
    if (!current) {
      if (!line.trim()) continue
      current = { name: `Test ${tests.length + 1}`, code: '' }
    }
    current.code += `${line}\n`
  }
  if (current && current.code.trim()) tests.push(current)
  return tests.map(test => ({ ...test, code: test.code.replace(/\s+$/, '') }))
}

function toBase64(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

/**
 * Python that runs `code` then the tests. `shared`: run the code in the document's namespace (like «Esegui», so the
 * functions stay available to the next cells); otherwise in a fresh namespace (checking the teacher's solution).
 * The code is compiled as "<cella>" so «Stop» can interrupt it.
 */
export function buildCheckProgram(code: string, tests: ExerciseTest[], shared: boolean): string {
  const payload = toBase64(JSON.stringify({ code, tests, shared }))
  // The runtime installs packages by reading the imports of the cell it runs: the code travels encoded, so its
  // imports are repeated here (guarded) for the runtime to see them.
  const imports = Array.from(new Set([code, ...tests.map(test => test.code)].join('\n').split('\n')
    .map(line => line.trim()).filter(line => /^(?:import\s+[\w., ]+|from\s+[\w.]+\s+import\s+[\w., ()*]+)$/.test(line))))
  const prelude = imports.map(line => `try:\n    ${line}\nexcept Exception:\n    pass\n`).join('')
  return `${prelude}def __golinelli_check(__payload):
    import base64, contextlib, io, json
    __data = json.loads(base64.b64decode(__payload).decode("utf-8"))
    __ns = globals() if __data["shared"] else {"__name__": "__main__"}
    if not __data["shared"]:
        __ns["input"] = lambda *a, **k: ""
    __buffer = io.StringIO()
    __error = None
    try:
        with contextlib.redirect_stdout(__buffer):
            exec(compile(__data["code"], "<cella>", "exec"), __ns)
    except Exception as e:
        __error = f"{type(e).__name__}: {e}"
    __results = []
    if __error is None:
        for __test in __data["tests"]:
            __env = dict(__ns)
            __env["OUTPUT"] = __buffer.getvalue()
            try:
                with contextlib.redirect_stdout(io.StringIO()):
                    exec(compile(__test["code"], "<cella>", "exec"), __env)
                __results.append({"name": __test["name"], "ok": True})
            except AssertionError as e:
                __results.append({"name": __test["name"], "ok": False, "detail": str(e)})
            except Exception as e:
                __results.append({"name": __test["name"], "ok": False, "detail": f"{type(e).__name__}: {e}"})
    print("${CHECK_MARKER}" + json.dumps({"error": __error, "output": __buffer.getvalue()[-4000:], "results": __results}))
__golinelli_check("${payload}")
del __golinelli_check
`
}

/** Finds the marker in the run's stdout. */
export function parseCheckOutput(text: string): CheckResult | null {
  const index = text.lastIndexOf(CHECK_MARKER)
  if (index < 0) return null
  const line = text.slice(index + CHECK_MARKER.length).split('\n')[0]
  try {
    const parsed = JSON.parse(line)
    return { error: parsed.error ?? null, output: String(parsed.output ?? ''), results: Array.isArray(parsed.results) ? parsed.results : [] }
  } catch {
    return null
  }
}

/** Exercise added from Inserisci → Esercizio Python: a complete, real example the teacher adapts. */
export const PYTHON_EXERCISE_TEMPLATE = (n = 1) => `<div data-callout="exercise"><p><strong>Esercizio ${n} · Conta le vocali</strong></p><p>Scrivi la funzione <code>conta_vocali(parola)</code> che restituisce quante vocali (a, e, i, o, u) contiene <code>parola</code>, contando anche le maiuscole.</p><p>Esempi: <code>conta_vocali("ciao")</code> restituisce <code>3</code>; <code>conta_vocali("Albero")</code> restituisce <code>3</code>; <code>conta_vocali("xyz")</code> restituisce <code>0</code>.</p></div>
<div data-type="python-exercise"><pre data-part="starter"><code class="language-python">def conta_vocali(parola):
    # Scorri le lettere con un ciclo for e conta quelle che sono vocali
    pass</code></pre><pre data-part="solution"><code class="language-python">def conta_vocali(parola):
    conteggio = 0
    for lettera in parola.lower():
        if lettera in "aeiou":
            conteggio += 1
    return conteggio</code></pre><pre data-part="tests"><code class="language-python"># test: conta_vocali("ciao") restituisce 3
assert conta_vocali("ciao") == 3, f"conta_vocali('ciao') ha restituito {conta_vocali('ciao')}"
# test: conta anche le maiuscole: conta_vocali("Albero") restituisce 3
assert conta_vocali("Albero") == 3, f"conta_vocali('Albero') ha restituito {conta_vocali('Albero')}"
# test: una parola senza vocali dà 0
assert conta_vocali("xyz") == 0, f"conta_vocali('xyz') ha restituito {conta_vocali('xyz')}"</code></pre></div>`

/** New «Eserciziario Python»: a short explanation with a worked example, then a first real exercise. */
export const PYTHON_WORKBOOK_TEMPLATE = `<h2>Eserciziario Python · Liste e cicli</h2>
<p>Leggi la spiegazione, poi scrivi il codice nella cella dell'esercizio: <strong>▶ Esegui</strong> lo prova, <strong>Verifica</strong> controlla se è corretto.</p>
<h3>Scorrere una lista con un ciclo for</h3>
<p>Il ciclo <code>for</code> prende gli elementi di una lista uno alla volta. Per calcolare un totale si usa un <em>accumulatore</em>: una variabile che parte da 0 e a ogni giro cresce.</p>
<pre><code class="language-python">voti = [6, 8, 7]
totale = 0
for voto in voti:
    totale = totale + voto
print(totale)  # 21</code></pre>
<div data-callout="exercise"><p><strong>Esercizio 1 · Somma di una lista</strong></p><p>Scrivi la funzione <code>somma_lista(numeri)</code> che riceve una lista di numeri e restituisce la loro somma, usando un ciclo <code>for</code> (senza la funzione <code>sum</code>).</p><p>Esempi: <code>somma_lista([2, 5, 3])</code> restituisce <code>10</code>; <code>somma_lista([])</code> restituisce <code>0</code>.</p></div>
<div data-type="python-exercise"><pre data-part="starter"><code class="language-python">def somma_lista(numeri):
    totale = 0
    # Aggiungi a totale ogni numero della lista
    return totale</code></pre><pre data-part="solution"><code class="language-python">def somma_lista(numeri):
    totale = 0
    for numero in numeri:
        totale = totale + numero
    return totale</code></pre><pre data-part="tests"><code class="language-python"># test: somma_lista([2, 5, 3]) restituisce 10
assert somma_lista([2, 5, 3]) == 10, f"somma_lista([2, 5, 3]) ha restituito {somma_lista([2, 5, 3])}"
# test: con i numeri negativi: somma_lista([4, -1]) restituisce 3
assert somma_lista([4, -1]) == 3, f"somma_lista([4, -1]) ha restituito {somma_lista([4, -1])}"
# test: una lista vuota dà 0
assert somma_lista([]) == 0, f"somma_lista([]) ha restituito {somma_lista([])}"</code></pre></div>
<p></p>`
