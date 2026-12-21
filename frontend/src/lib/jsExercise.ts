/**
 * «Eserciziario JavaScript»: runnable JavaScript exercise cells of a document (same block as the Python cells,
 * `<div data-type="python-exercise" data-lang="javascript">`, see `PythonExerciseNode`).
 *
 * The code runs in the browser, in a sandboxed iframe with an opaque origin (no access to the platform, its cookies
 * or its API):
 * - «console» mode: inside a Web Worker started by that iframe, so a runaway loop never blocks the page and «Stop»
 *   ends it; what the code logs goes to the cell's terminal;
 * - «web» mode: in the iframe page itself, shown in the cell, so the code can build or change a real web page
 *   (the teacher can give the page's HTML); the console is shown below it.
 *
 * Tests are plain JavaScript: each starts with a `// test: description` line, followed by `assert(condition, message)`
 * / `assertEqual(actual, expected, message)` calls. They see the code's global functions and variables (also `let` /
 * `const`), `OUTPUT` (what the code printed with console.log) and, in web mode, the page's `document`.
 */
import type { CellOutput } from '@/hooks/usePyodide'
import type { CheckResult, ExerciseTest } from '@/lib/pythonExercise'

export type JsMode = 'console' | 'web'

/** `// test: …` blocks → [{name, code}]. Code before the first marker is a test of its own. */
export function parseJsTests(source: string): ExerciseTest[] {
  const tests: ExerciseTest[] = []
  let current: ExerciseTest | null = null
  for (const line of (source || '').replace(/\r\n?/g, '\n').split('\n')) {
    const header = /^\s*\/\/\s*test\s*:\s*(.*)$/i.exec(line)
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

/* ── Runtime (runs inside the sandbox) ─────────────────────────────────────────────────────────────
 * Plain ES2017 in a string: no bundler helpers, no template placeholders. `__SEND` is defined by the host. */

export const JS_RUNTIME = String.raw`
var __out = [];
var __quiet = false;
var __loading = false;
function __fmt(v, d, seen) {
  if (v === null) return 'null';
  if (v === undefined) return 'undefined';
  var t = typeof v;
  if (t === 'string') return d ? JSON.stringify(v) : v;
  if (t === 'number') return Object.is(v, -0) ? '-0' : String(v);
  if (t === 'boolean') return String(v);
  if (t === 'bigint') return String(v) + 'n';
  if (t === 'symbol') return v.toString();
  if (t === 'function') return (/^class\s/.test(Function.prototype.toString.call(v)) ? 'class ' : '\u0192 ') + (v.name || 'anonima') + '()';
  if (v instanceof Error) return (v.name || 'Error') + ': ' + v.message;
  if (seen.indexOf(v) >= 0) return '[Circolare]';
  if (typeof Element !== 'undefined' && v instanceof Element) return '<' + v.tagName.toLowerCase() + (v.id ? '#' + v.id : '') + (v.className && typeof v.className === 'string' ? '.' + v.className.trim().split(/\s+/).join('.') : '') + '>';
  if (v instanceof Date) return isNaN(v) ? 'Invalid Date' : v.toISOString();
  if (v instanceof RegExp) return String(v);
  if (v instanceof Promise) return 'Promise {\u2026}';
  if (d > 3) return Array.isArray(v) ? '[\u2026]' : '{\u2026}';
  seen = seen.concat([v]);
  if (Array.isArray(v)) {
    return '[' + v.slice(0, 100).map(function (x) { return __fmt(x, d + 1, seen); }).join(', ') + (v.length > 100 ? ', \u2026 altri ' + (v.length - 100) : '') + ']';
  }
  if (v instanceof Map) return 'Map(' + v.size + ') {' + Array.from(v).slice(0, 50).map(function (e) { return __fmt(e[0], d + 1, seen) + ' => ' + __fmt(e[1], d + 1, seen); }).join(', ') + '}';
  if (v instanceof Set) return 'Set(' + v.size + ') {' + Array.from(v).slice(0, 50).map(function (x) { return __fmt(x, d + 1, seen); }).join(', ') + '}';
  var keys = Object.keys(v);
  var ctor = v.constructor && v.constructor !== Object && v.constructor.name ? v.constructor.name + ' ' : '';
  if (!keys.length) return ctor + '{}';
  return ctor + '{ ' + keys.slice(0, 50).map(function (k) {
    return (/^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k)) + ': ' + __fmt(v[k], d + 1, seen);
  }).join(', ') + (keys.length > 50 ? ', \u2026' : '') + ' }';
}
function __line(e) {
  var m = /cella\.js:(\d+)(?::\d+)?/.exec(String(e && e.stack || ''));
  if (m) return Number(m[1]);
  if (e && e.__line) return e.__line;
  return e && typeof e.lineNumber === 'number' ? e.lineNumber : null;
}
function __errText(e) {
  if (!(e instanceof Error)) return 'Errore: ' + __fmt(e, 1, []);
  var line = __line(e);
  var message = String(e.message).replace(/^Failed to execute '\w+' on '\w+': /, '');
  return (e.name || 'Error') + ': ' + message + (line ? ' (riga ' + line + ')' : '');
}
function __emit(stream, args) {
  if (__quiet) return;
  var text = Array.prototype.map.call(args, function (a) { return typeof a === 'string' ? a : __fmt(a, 0, []); }).join(' ');
  if (stream === 'stdout') __out.push(text);
  __SEND({ type: 'out', stream: stream, text: text + '\n' });
}
var __counts = {};
var __timers = {};
console.log = function () { __emit('stdout', arguments); };
console.info = console.log;
console.debug = console.log;
console.warn = function () { __emit('stderr', arguments); };
console.error = function () { __emit('stderr', arguments); };
console.table = function (data) { __emit('stdout', [data]); };
console.dir = function (value) { __emit('stdout', [value]); };
console.count = function (label) { label = label === undefined ? 'default' : String(label); __counts[label] = (__counts[label] || 0) + 1; __emit('stdout', [label + ': ' + __counts[label]]); };
console.time = function (label) { __timers[label === undefined ? 'default' : String(label)] = Date.now(); };
console.timeEnd = function (label) { label = label === undefined ? 'default' : String(label); __emit('stdout', [label + ': ' + (Date.now() - (__timers[label] || Date.now())) + ' ms']); };
console.assert = function (ok) { if (!ok) __emit('stderr', ['Assertion failed'].concat(Array.prototype.slice.call(arguments, 1))); };
console.clear = function () {};
self.addEventListener('error', function (event) {
  if (event.__golinelliHandled || __loading) return;
  __emit('stderr', [__errText(event.error || new Error(event.message))]);
  event.preventDefault();
});
self.addEventListener('unhandledrejection', function (event) {
  __emit('stderr', ['Promise rifiutata: ' + __errText(event.reason)]);
  event.preventDefault();
});
function AssertionError(message) { this.name = 'AssertionError'; this.message = message; }
AssertionError.prototype = Object.create(Error.prototype);
function __eq(a, b) {
  if (Object.is(a, b)) return true;
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (a instanceof Map || a instanceof Set) return b instanceof a.constructor && __eq(Array.from(a), Array.from(b));
  var ka = Object.keys(a), kb = Object.keys(b);
  return ka.length === kb.length && ka.every(function (k) { return Object.prototype.hasOwnProperty.call(b, k) && __eq(a[k], b[k]); });
}
function assert(condition, message) { if (!condition) throw new AssertionError(message || 'condizione non verificata'); }
function assertEqual(actual, expected, message) {
  if (!__eq(actual, expected)) throw new AssertionError(message || ('atteso ' + __fmt(expected, 1, []) + ', ottenuto ' + __fmt(actual, 1, [])));
}
var __AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
function __loadWorker(code) {
  var url = URL.createObjectURL(new Blob([code + '\n//# sourceURL=cella.js'], { type: 'text/javascript' }));
  try { importScripts(url); } finally { URL.revokeObjectURL(url); }
}
function __loadPage(code) {
  var failure = null;
  var catcher = function (event) {
    failure = event.error || new Error(event.message);
    try { if (event.lineno && !__line(failure)) failure.__line = event.lineno; } catch (e) { /* frozen error */ }
    event.__golinelliHandled = true;
    event.preventDefault();
  };
  self.addEventListener('error', catcher, true);
  __loading = true;
  try {
    var script = document.createElement('script');
    script.textContent = code + '\n//# sourceURL=cella.js';
    document.body.appendChild(script);
  } finally {
    __loading = false;
    self.removeEventListener('error', catcher, true);
  }
  if (failure) throw failure;
}
async function __main(p, load) {
  var error = null;
  try { load(p.code); } catch (e) { error = e; }
  // Let promises and short timers of the code settle before reporting.
  await new Promise(function (resolve) { setTimeout(resolve, 60); });
  var results = null;
  if (p.tests) {
    results = [];
    if (!error) {
      __quiet = true;
      for (var i = 0; i < p.tests.length; i++) {
        var test = p.tests[i];
        try {
          await new __AsyncFunction('OUTPUT', test.code + '\n//# sourceURL=test.js')(__out.join('\n'));
          results.push({ name: test.name, ok: true });
        } catch (e) {
          results.push({ name: test.name, ok: false, detail: e instanceof AssertionError ? e.message : __errText(e) });
        }
      }
      __quiet = false;
    }
  }
  // A parse error has no line from importScripts: the host finds it (see the console boot).
  var syntax = !!error && error.name === 'SyntaxError' && !__line(error);
  __SEND({ type: 'done', error: error ? __errText(error) : null, syntax: syntax, output: __out.join('\n').slice(-4000), results: results });
}
`

/** JSON safe to embed in an inline <script> (no `</script>`, no U+2028/9 line breaks). */
function embed(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')
}

export interface JsRunPayload { code: string; tests: ExerciseTest[] | null; mode: JsMode; html: string }

/** The whole sandbox page for one run. */
export function buildSandboxDocument(payload: JsRunPayload): string {
  const host = (send: string) => `var __SEND = ${send};\n${JS_RUNTIME}`
  const workerSource = `${host('function (m) { postMessage(m); }')}\nself.prompt = function () { return null; };\nself.alert = function (m) { __emit('stdout', [m]); };\nself.onmessage = function (e) { __main(e.data, __loadWorker); };`
  const consoleBoot = `
var p = ${embed(payload)};
var started = false;
try {
  var worker = new Worker(URL.createObjectURL(new Blob([${embed(workerSource)}], { type: 'text/javascript' })));
  worker.onmessage = function (e) {
    var d = e.data;
    if (d && d.type === 'done' && d.syntax) {
      // The code does not parse, so it never runs: a worker made of the code alone reports where the error is.
      var sent = false;
      var probe = new Worker(URL.createObjectURL(new Blob([p.code], { type: 'text/javascript' })));
      var send = function (line) { if (sent) return; sent = true; probe.terminate(); if (line) d.error += ' (riga ' + line + ')'; parent.postMessage(d, '*'); };
      probe.onerror = function (ev) { ev.preventDefault(); send(ev.lineno); };
      setTimeout(function () { send(null); }, 1500);
      return;
    }
    parent.postMessage(d, '*');
  };
  worker.onerror = function (e) { e.preventDefault(); parent.postMessage({ type: 'done', error: e.message || 'Errore', output: '', results: p.tests ? [] : null }, '*'); };
  worker.postMessage(p);
  started = true;
} catch (e) { /* no workers here: run in the page */ }
if (!started) { (0, eval)(${embed(host("function (m) { parent.postMessage(m, '*'); }"))}); __main(p, __loadPage); }`
  const webBoot = `
var p = ${embed(payload)};
${host("function (m) { parent.postMessage(m, '*'); }")}
document.currentScript.remove();
var report = function () { parent.postMessage({ type: 'size', height: Math.ceil(document.documentElement.scrollHeight) }, '*'); };
if (typeof ResizeObserver !== 'undefined') new ResizeObserver(report).observe(document.documentElement);
window.addEventListener('load', report);
__main(p, __loadPage).then(report);`
  const style = 'html{color-scheme:light}body{margin:12px;font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;color:#111827;background:#fff}'
  return `<!doctype html><html lang="it"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${style}</style></head><body>${
    payload.mode === 'web' ? payload.html : ''
  }<script>${payload.mode === 'web' ? webBoot : consoleBoot}</script></body></html>`
}

/* ── Host side ────────────────────────────────────────────────────────────────────────────────── */

export type JsMessage =
  | { type: 'out'; stream: 'stdout' | 'stderr'; text: string }
  | { type: 'done'; error: string | null; output: string; results: CheckResult['results'] | null; syntax?: boolean }
  | { type: 'size'; height: number }

/** Appends a console chunk, merging it with the previous one of the same stream (stderr is wrapped in red). */
export function appendStream(outputs: CellOutput[], stream: 'stdout' | 'stderr', text: string): CellOutput[] {
  const last = outputs[outputs.length - 1]
  const isErr = (output: CellOutput) => (output.text || '').includes('\x1b[31m')
  if (last && last.output_type === 'stream' && isErr(last) === (stream === 'stderr')) {
    const merged = stream === 'stderr' ? `${last.text}\x1b[31m${text}` : `${last.text}${text}`
    return [...outputs.slice(0, -1), { ...last, text: merged.length > 20000 ? merged.slice(-20000) : merged }]
  }
  if (outputs.length > 400) return outputs
  return [...outputs, { output_type: 'stream', text: stream === 'stderr' ? `\x1b[31m${text}` : text }]
}

export const JS_TIMEOUT_MS = 10000

/** Exercise added from Inserisci → Esercizio verificato → JavaScript: a complete, real example the teacher adapts. */
export const JS_EXERCISE_TEMPLATE = (n = 1) => `<div data-callout="exercise"><p><strong>Esercizio ${n} · Conta le vocali</strong></p><p>Scrivi la funzione <code>contaVocali(parola)</code> che restituisce quante vocali (a, e, i, o, u) contiene <code>parola</code>, contando anche le maiuscole.</p><p>Esempi: <code>contaVocali("ciao")</code> restituisce <code>3</code>; <code>contaVocali("Albero")</code> restituisce <code>3</code>; <code>contaVocali("xyz")</code> restituisce <code>0</code>.</p></div>
<div data-type="python-exercise" data-lang="javascript" data-mode="console"><pre data-part="starter"><code class="language-javascript">function contaVocali(parola) {
  // Scorri le lettere con un ciclo for...of e conta quelle che sono vocali
}

console.log(contaVocali("ciao"))</code></pre><pre data-part="solution"><code class="language-javascript">function contaVocali(parola) {
  let conteggio = 0
  for (const lettera of parola.toLowerCase()) {
    if ("aeiou".includes(lettera)) conteggio++
  }
  return conteggio
}

console.log(contaVocali("ciao"))</code></pre><pre data-part="tests"><code class="language-javascript">// test: contaVocali("ciao") restituisce 3
assertEqual(contaVocali("ciao"), 3)
// test: conta anche le maiuscole: contaVocali("Albero") restituisce 3
assertEqual(contaVocali("Albero"), 3)
// test: una parola senza vocali dà 0
assertEqual(contaVocali("xyz"), 0)</code></pre></div>`

/** A web exercise: the code changes a real page the teacher prepared. */
export const JS_WEB_EXERCISE_TEMPLATE = (n = 1) => `<div data-callout="exercise"><p><strong>Esercizio ${n} · Il contatore</strong></p><p>Nella pagina ci sono un pulsante <code>#piu</code> e un paragrafo <code>#valore</code> che mostra 0. Fai in modo che ogni clic sul pulsante aumenti di 1 il numero mostrato.</p></div>
<div data-type="python-exercise" data-lang="javascript" data-mode="web"><pre data-part="html"><code class="language-html">&lt;button id="piu"&gt;+1&lt;/button&gt;
&lt;p id="valore"&gt;0&lt;/p&gt;</code></pre><pre data-part="starter"><code class="language-javascript">const pulsante = document.querySelector("#piu")
const valore = document.querySelector("#valore")
let conteggio = 0

// Aggiungi un ascoltatore per il clic che aumenta conteggio e aggiorna il testo di valore
</code></pre><pre data-part="solution"><code class="language-javascript">const pulsante = document.querySelector("#piu")
const valore = document.querySelector("#valore")
let conteggio = 0

pulsante.addEventListener("click", () =&gt; {
  conteggio++
  valore.textContent = conteggio
})</code></pre><pre data-part="tests"><code class="language-javascript">// test: all'inizio la pagina mostra 0
assertEqual(document.querySelector("#valore").textContent.trim(), "0")
// test: dopo un clic mostra 1
document.querySelector("#piu").click()
assertEqual(document.querySelector("#valore").textContent.trim(), "1")
// test: dopo altri due clic mostra 3
document.querySelector("#piu").click(); document.querySelector("#piu").click()
assertEqual(document.querySelector("#valore").textContent.trim(), "3")</code></pre></div>`

/** New «Eserciziario JavaScript»: a short explanation with a worked example, then a console and a web exercise. */
export const JS_WORKBOOK_TEMPLATE = `<h2>Eserciziario JavaScript · Array e cicli</h2>
<p>Leggi la spiegazione, poi scrivi il codice nella cella dell'esercizio: <strong>▶ Esegui</strong> lo prova e mostra la console, <strong>Verifica</strong> controlla se è corretto.</p>
<h3>Scorrere un array con un ciclo for...of</h3>
<p>Il ciclo <code>for...of</code> prende gli elementi di un array uno alla volta. Per calcolare un totale si usa un <em>accumulatore</em>: una variabile che parte da 0 e a ogni giro cresce.</p>
<pre><code class="language-javascript">const voti = [6, 8, 7]
let totale = 0
for (const voto of voti) {
  totale = totale + voto
}
console.log(totale) // 21</code></pre>
<div data-callout="exercise"><p><strong>Esercizio 1 · Somma di un array</strong></p><p>Scrivi la funzione <code>sommaArray(numeri)</code> che riceve un array di numeri e restituisce la loro somma, usando un ciclo <code>for...of</code> (senza <code>reduce</code>).</p><p>Esempi: <code>sommaArray([2, 5, 3])</code> restituisce <code>10</code>; <code>sommaArray([])</code> restituisce <code>0</code>.</p></div>
<div data-type="python-exercise" data-lang="javascript" data-mode="console"><pre data-part="starter"><code class="language-javascript">function sommaArray(numeri) {
  let totale = 0
  // Aggiungi a totale ogni numero dell'array
  return totale
}

console.log(sommaArray([2, 5, 3]))</code></pre><pre data-part="solution"><code class="language-javascript">function sommaArray(numeri) {
  let totale = 0
  for (const numero of numeri) {
    totale = totale + numero
  }
  return totale
}

console.log(sommaArray([2, 5, 3]))</code></pre><pre data-part="tests"><code class="language-javascript">// test: sommaArray([2, 5, 3]) restituisce 10
assertEqual(sommaArray([2, 5, 3]), 10)
// test: con i numeri negativi: sommaArray([4, -1]) restituisce 3
assertEqual(sommaArray([4, -1]), 3)
// test: un array vuoto dà 0
assertEqual(sommaArray([]), 0)</code></pre></div>
<h3>Cambiare una pagina web</h3>
<p>Con <code>document.querySelector</code> si prende un elemento della pagina; con <code>addEventListener("click", …)</code> si decide cosa succede quando lo si clicca.</p>
${JS_WEB_EXERCISE_TEMPLATE(2)}
<p></p>`
