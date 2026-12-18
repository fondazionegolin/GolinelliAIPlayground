import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Node, mergeAttributes } from '@tiptap/core'
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from '@tiptap/react'
import CodeMirror from '@uiw/react-codemirror'
import { Check, Loader2, Play, RotateCcw, Square, X } from '@/components/icons'
import { usePyodide, type CellOutput, type InputState } from '@/hooks/usePyodide'
import NotebookCellOutput from '@/components/notebook/NotebookCellOutput'
import { editorKeymap, getEditorExtensions } from '@/components/notebook/editorConfig'
import { buildCheckProgram, CHECK_MARKER, parseCheckOutput, parseTests, type CheckResult } from '@/lib/pythonExercise'
import { requestPaginationRelayout } from '@/lib/documentPagination'
import { tl } from '@/i18n/tl'
import { Button } from '@/design'
import { SegmentedControl } from '@/design/primitives/SegmentedControl'

/* ── One Python per document ────────────────────────────────────────────────────────────────────
 * Every exercise cell of a document shares the same Pyodide runtime (and namespace, like a notebook):
 * it starts on the first «Esegui»/«Verifica» and runs one cell at a time. */

interface DocPython {
  status: 'idle' | 'loading' | 'ready' | 'error'
  progress: string | null
  error: string | null
  runningCell: string | null
  inputState: InputState | null
  run: (cellId: string, code: string) => Promise<CellOutput[]>
  interrupt: () => void
}

const DocPythonContext = createContext<DocPython | null>(null)

export function DocPythonProvider({ children }: { children: ReactNode }) {
  const [enabled, setEnabled] = useState(false)
  const python = usePyodide(enabled)
  const [runningCell, setRunningCell] = useState<string | null>(null)
  const latest = useRef(python)
  latest.current = python
  const waiters = useRef<{ resolve: () => void; reject: (error: Error) => void }[]>([])
  const queue = useRef<Promise<unknown>>(Promise.resolve())

  useEffect(() => {
    if (python.status === 'ready') waiters.current.splice(0).forEach(waiter => waiter.resolve())
    if (python.status === 'error') waiters.current.splice(0).forEach(waiter => waiter.reject(new Error(python.error || tl('Python non disponibile'))))
  }, [python.status, python.error])

  const ready = useCallback(() => new Promise<void>((resolve, reject) => {
    if (latest.current.status === 'ready') { resolve(); return }
    waiters.current.push({ resolve, reject })
    setEnabled(true)
  }), [])

  const run = useCallback((cellId: string, code: string) => {
    const job = queue.current.then(async () => {
      try {
        await ready()
      } catch (error) {
        return [{ output_type: 'error', ename: 'PythonError', evalue: (error as Error).message, traceback: [] }] as CellOutput[]
      }
      setRunningCell(cellId)
      try {
        return await latest.current.runCell(code)
      } finally {
        setRunningCell(null)
      }
    })
    queue.current = job.catch(() => undefined)
    return job
  }, [ready])

  const value = useMemo<DocPython>(() => ({
    status: enabled ? python.status : 'idle',
    progress: python.progress,
    error: python.error,
    runningCell,
    inputState: python.inputState,
    run,
    interrupt: python.interrupt,
  }), [enabled, python.status, python.progress, python.error, python.inputState, python.interrupt, runningCell, run])

  return <DocPythonContext.Provider value={value}>{children}</DocPythonContext.Provider>
}

/* ── The TipTap node ────────────────────────────────────────────────────────────────────────────
 * Stored as <div data-type="python-exercise"> with <pre data-part="starter|solution|tests">: plain HTML that
 * survives save, export (starter only, see backend python_exercises.py) and generation by the assistant. */

function partText(element: HTMLElement, part: string): string {
  const pre = element.querySelector(`pre[data-part="${part}"]`)
  return (pre?.querySelector('code') ?? pre)?.textContent?.replace(/\n$/, '') ?? ''
}

export const PythonExercise = Node.create({
  name: 'pythonExercise',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: false,
  addAttributes() {
    return {
      starter: { default: '', parseHTML: element => partText(element, 'starter'), rendered: false },
      solution: { default: '', parseHTML: element => partText(element, 'solution'), rendered: false },
      tests: { default: '', parseHTML: element => partText(element, 'tests'), rendered: false },
      // '' = not checked yet · ok = the solution passes every test · fail = it does not
      check: { default: '', parseHTML: element => element.getAttribute('data-check') || '', rendered: false },
    }
  },
  parseHTML: () => [{ tag: 'div[data-type="python-exercise"]', priority: 1000 }],
  renderHTML({ node, HTMLAttributes }) {
    const part = (name: string, text: string) => ['pre', { 'data-part': name }, ['code', { class: 'language-python' }, text]]
    return ['div', mergeAttributes(HTMLAttributes, { 'data-type': 'python-exercise', ...(node.attrs.check ? { 'data-check': node.attrs.check } : {}) }),
      part('starter', node.attrs.starter), part('solution', node.attrs.solution), part('tests', node.attrs.tests)]
  },
  addNodeView() {
    return ReactNodeViewRenderer(PythonExerciseView, {
      // Everything typed or clicked inside the cell belongs to the cell (CodeMirror, buttons), never to the document.
      stopEvent: ({ event }) => !event.type.startsWith('drag') && event.type !== 'drop',
    })
  },
})

/* ── The cell ─────────────────────────────────────────────────────────────────────────────────── */

type Tab = 'starter' | 'solution' | 'tests'

const textOf = (outputs: CellOutput[]) => outputs.filter(o => o.output_type === 'stream').map(o => o.text || '').join('')

/** Hide the check's marker line from what the student sees. */
const withoutMarker = (outputs: CellOutput[]) => outputs
  .map(o => o.output_type === 'stream' && o.text?.includes(CHECK_MARKER)
    ? { ...o, text: o.text.split('\n').filter(line => !line.includes(CHECK_MARKER)).join('\n') }
    : o)
  .filter(o => o.output_type !== 'stream' || (o.text || '').trim())

let cellCounter = 0

function PythonExerciseView({ node, updateAttributes, editor }: NodeViewProps) {
  const python = useContext(DocPythonContext)
  const teacher = editor.isEditable
  const cellId = useMemo(() => `cell-${++cellCounter}`, [])
  const attrs = node.attrs as { starter: string; solution: string; tests: string; check: string }
  const [tab, setTab] = useState<Tab>('starter')
  const [studentCode, setStudentCode] = useState<string>(attrs.starter)
  const [outputs, setOutputs] = useState<CellOutput[]>([])
  const [count, setCount] = useState<number | null>(null)
  const [check, setCheck] = useState<CheckResult | null>(null)
  const [busy, setBusy] = useState<'run' | 'check' | 'solution' | null>(null)
  const [checkMode, setCheckMode] = useState<'check' | 'solution'>('check')
  const [inputValue, setInputValue] = useState('')
  const wrapper = useRef<HTMLDivElement>(null)
  const tests = useMemo(() => parseTests(attrs.tests), [attrs.tests])
  const running = python?.runningCell === cellId

  const code = teacher ? (tab === 'solution' ? attrs.solution : tab === 'tests' ? attrs.tests : attrs.starter) : studentCode
  const setCode = (value: string) => {
    if (!teacher) { setStudentCode(value); return }
    // Solution or tests changed: the stored check is no longer true.
    updateAttributes(tab === 'starter' ? { starter: value } : { [tab]: value, check: '' })
  }
  const runnableCode = teacher && tab === 'tests' ? attrs.solution : code

  const run = async () => {
    if (!python || busy) return
    setBusy('run'); setCheck(null)
    const result = await python.run(cellId, runnableCode)
    setOutputs(result); setCount(value => (value ?? 0) + 1); setBusy(null)
  }

  /** `silent`: the automatic check of a generated exercise only updates the ✓/✗ in the header. */
  const verify = async (source: string, shared: boolean, mode: 'check' | 'solution', silent = false) => {
    if (!python || busy) return null
    setBusy(mode); setCheck(null); setCheckMode(mode)
    const result = await python.run(cellId, buildCheckProgram(source, tests, shared))
    const parsed = parseCheckOutput(textOf(result))
    const failure = result.find(o => o.output_type === 'error')
    const outcome: CheckResult = parsed ?? { error: failure ? `${failure.ename}: ${failure.evalue}` : tl('Verifica non riuscita'), output: '', results: [] }
    if (silent) { setBusy(null); return outcome }
    setCheck(outcome)
    // What the code printed during the check is shown in the terminal, as after «Esegui».
    const printed: CellOutput[] = outcome.output.trim() ? [{ output_type: 'stream', text: outcome.output }] : []
    setOutputs([...printed, ...withoutMarker(result)]); setCount(value => (value ?? 0) + 1); setBusy(null)
    return outcome
  }

  const checkSolution = async (silent = false) => {
    const outcome = await verify(attrs.solution, false, 'solution', silent)
    if (outcome) updateAttributes({ check: !outcome.error && outcome.results.length > 0 && outcome.results.every(r => r.ok) ? 'ok' : 'fail' })
  }

  // A freshly generated exercise checks its own solution once, in the teacher's browser.
  const autoChecked = useRef(false)
  useEffect(() => {
    if (!teacher || autoChecked.current || attrs.check || !attrs.solution.trim() || !tests.length || !python) return
    autoChecked.current = true
    void checkSolution(true)
  }, [teacher, attrs.check, attrs.solution, tests.length, python])  // eslint-disable-line react-hooks/exhaustive-deps

  // Output and results change the cell's height: the paginated page must be measured again.
  useEffect(() => {
    const element = wrapper.current
    if (!element || typeof ResizeObserver === 'undefined') return
    let frame = 0
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => { if (!editor.isDestroyed) requestPaginationRelayout(editor.view) })
    })
    observer.observe(element)
    return () => { observer.disconnect(); cancelAnimationFrame(frame) }
  }, [editor])

  const extensions = useMemo(
    () => getEditorExtensions('python', 'light', 'jetbrains', editorKeymap(() => { void run() })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [runnableCode, busy, python],
  )

  const loading = python?.status === 'loading' && (busy !== null)
  const passed = check && !check.error && check.results.length > 0 && check.results.every(r => r.ok)

  return (
    <NodeViewWrapper ref={wrapper} className="python-exercise not-prose my-4" data-check={attrs.check || undefined} contentEditable={false}>
      <div className="overflow-hidden rounded-2xl bg-[var(--ds-field-bg,#f1f3f5)] ring-1 ring-black/5">
        <div className="flex flex-wrap items-center gap-2 px-3 py-2">
          <span className="text-xs font-semibold text-[var(--text-secondary)]">Python</span>
          {teacher && (
            <SegmentedControl density="compact" label={tl('Parte dell’esercizio')} value={tab} onChange={setTab}
              options={[{ value: 'starter', label: tl('Codice di partenza') }, { value: 'solution', label: tl('Soluzione') }, { value: 'tests', label: tl('Test') }]} />
          )}
          {teacher && attrs.check && (
            <span className={`inline-flex items-center gap-1 text-xs font-semibold ${attrs.check === 'ok' ? 'text-emerald-700' : 'text-rose-600'}`}>
              {attrs.check === 'ok' ? <Check className="h-3.5 w-3.5" /> : <X className="h-3.5 w-3.5" />}
              {attrs.check === 'ok' ? tl('La soluzione supera i test') : tl('La soluzione non supera i test')}
            </span>
          )}
          <span className="ml-auto flex items-center gap-1">
            {running ? (
              <CellButton onClick={() => python?.interrupt()} icon={<Square className="h-3.5 w-3.5" />} label={tl('Stop')} />
            ) : (
              <>
                {!teacher && studentCode !== attrs.starter && (
                  <CellButton onClick={() => { setStudentCode(attrs.starter); setOutputs([]); setCheck(null) }} icon={<RotateCcw className="h-3.5 w-3.5" />} label={tl('Ripristina')} />
                )}
                {teacher
                  ? <CellButton onClick={() => void checkSolution(false)} disabled={!tests.length || !attrs.solution.trim() || busy !== null} icon={<Check className="h-3.5 w-3.5" />} label={tl('Controlla soluzione')} />
                  : tests.length > 0 && <CellButton onClick={() => void verify(studentCode, true, 'check')} disabled={busy !== null} icon={<Check className="h-3.5 w-3.5" />} label={tl('Verifica')} />}
                <CellButton primary onClick={() => void run()} disabled={busy !== null} label={tl('Esegui')}
                  icon={busy === 'run' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />} />
              </>
            )}
          </span>
        </div>
        {teacher && tab === 'tests' && (
          <p className="px-3 pb-1 text-[11px] leading-4 text-[var(--text-secondary)]">
            {tl('Ogni test inizia con «# test: descrizione» seguito da assert. OUTPUT contiene ciò che il codice ha stampato. Gli studenti non vedono test e soluzione.')}
          </p>
        )}
        <div className="border-t border-black/5 bg-white">
          <CodeMirror
            value={code}
            onChange={setCode}
            extensions={extensions}
            minHeight="72px"
            maxHeight="420px"
            basicSetup={{ lineNumbers: true, foldGutter: false, highlightActiveLine: false, autocompletion: false, syntaxHighlighting: false }}
            style={{ fontSize: '14px' }}
          />
        </div>
        {loading && (
          <p className="flex items-center gap-2 border-t border-black/5 px-3 py-2 text-xs text-[var(--text-secondary)]">
            <Loader2 className="h-3.5 w-3.5 animate-spin" /> {python?.progress || tl('Preparo Python nel browser…')}
          </p>
        )}
        {python?.status === 'error' && busy === null && python.error && (
          <p className="border-t border-black/5 px-3 py-2 text-xs font-semibold text-rose-600">{python.error}</p>
        )}
        {running && python?.inputState && (
          <form className="flex items-center gap-2 border-t border-black/5 bg-white px-3 py-2" onSubmit={(event) => {
            event.preventDefault(); python.inputState?.submit(inputValue); setInputValue('')
          }}>
            <span className="text-xs text-[var(--text-secondary)]">{python.inputState.prompt || tl('Input:')}</span>
            <input autoFocus value={inputValue} onChange={(event) => setInputValue(event.target.value)}
              className="ds-field min-w-0 flex-1 rounded-xl px-3 py-1.5 text-sm" aria-label={tl('Risposta per input()')} />
          </form>
        )}
        {check && <CheckReport check={check} passed={Boolean(passed)} solution={checkMode === 'solution'} />}
        {outputs.length > 0 && <NotebookCellOutput outputs={outputs} executionCount={count} />}
      </div>
    </NodeViewWrapper>
  )
}

function CellButton({ onClick, icon, label, disabled, primary }: { onClick: () => void; icon: ReactNode; label: string; disabled?: boolean; primary?: boolean }) {
  return (
    <Button type="button" className="rounded-full" tone={primary ? 'accent' : 'neutral'} surface={primary ? 'solid' : 'ghost'} density="compact"
      onClick={onClick} disabled={disabled}>
      {icon}{label}
    </Button>
  )
}

function CheckReport({ check, passed, solution }: { check: CheckResult; passed: boolean; solution: boolean }) {
  return (
    <div className="space-y-1 border-t border-black/5 bg-white px-3 py-2 text-xs">
      {check.error ? (
        <p className="font-semibold text-rose-600">{tl('Il codice si ferma con un errore: {0}', check.error)}</p>
      ) : passed ? (
        <p className="font-semibold text-emerald-700">{solution ? tl('La soluzione supera tutti i test ({0}).', check.results.length) : tl('Ottimo: tutti i test superati ({0})!', check.results.length)}</p>
      ) : (
        <p className="font-semibold text-[var(--text-primary)]">{tl('Test superati: {0} su {1}', check.results.filter(r => r.ok).length, check.results.length)}</p>
      )}
      {!check.error && check.results.map((result, index) => (
        <p key={index} className="flex items-start gap-1.5">
          {result.ok ? <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" /> : <X className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-600" />}
          <span className="text-[var(--text-primary)]">{result.name}{!result.ok && result.detail ? <span className="text-[var(--text-secondary)]"> — {result.detail}</span> : null}</span>
        </p>
      ))}
    </div>
  )
}
