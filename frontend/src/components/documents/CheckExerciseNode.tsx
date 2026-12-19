import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react'
import { Node, mergeAttributes } from '@tiptap/core'
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from '@tiptap/react'
import katex from 'katex'
import 'katex/dist/katex.min.css'
import { Chess, type Square } from 'chess.js'
import { Check, ChevronDown, ChevronUp, GripVertical, Pencil, X } from '@/components/icons'
import { Button } from '@/design'
import { SegmentedControl } from '@/design/primitives/SegmentedControl'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/design/primitives/Dialog'
import { requestPaginationRelayout } from '@/lib/documentPagination'
import { checkField, compileFunction, inferAnswerType, inputToTex, parseMath, sameFunction, type AnswerField, type FieldCheck } from '@/lib/mathExpr'
import {
  KIND_COLOR_HEX, KIND_LABEL, checkGap, hangmanLetter, hangmanMissing, parseCloze, shuffled, hashString, chessAlternatives, crosswordSolution, describeSolution, layoutCrossword, makeSudoku, orderStart, parseSpec, specIssues, sudokuErrors, uci,
  type BoardSpec, type CheckSpec, type ChessSpec, type ChoiceSpec, type ClozeSpec, type HangmanSpec, type CrosswordSpec, type MapSpec, type OrderSpec, type Point, type SudokuSpec,
} from '@/lib/checkExercise'
import { GeoMap, type MapMarker } from '@/components/documents/GeoMap'
import { defaultTolerance, distanceKm, findFeature, foldName, nameMatches, unknownNames, type GeoFeature, type LonLat } from '@/lib/geoMap'
import { tl } from '@/i18n/tl'

/* ── The TipTap node ────────────────────────────────────────────────────────────────────────────
 * Stored as <div data-type="check-exercise"><pre data-part="spec">{JSON}</pre></div>: plain HTML that survives save,
 * export (backend check_exercises.py turns it into a printable task) and generation by the assistant. */

function specText(element: HTMLElement): string {
  const pre = element.querySelector('pre[data-part="spec"]')
  return (pre?.querySelector('code') ?? pre)?.textContent?.trim() ?? ''
}

export const CheckExercise = Node.create({
  name: 'checkExercise',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: false,
  addAttributes() {
    return { spec: { default: '', parseHTML: specText, rendered: false } }
  },
  parseHTML: () => [{ tag: 'div[data-type="check-exercise"]', priority: 1000 }],
  renderHTML({ node, HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-type': 'check-exercise' }), ['pre', { 'data-part': 'spec' }, node.attrs.spec]]
  },
  addNodeView() {
    // Everything typed, clicked or dragged inside the exercise belongs to it, never to the document.
    return ReactNodeViewRenderer(CheckExerciseView, { stopEvent: () => true })
  },
})

/* ── Shared pieces ───────────────────────────────────────────────────────────────────────────── */

export type Outcome = { ok: boolean; message?: string }
/** Each kind registers how it checks itself; chess reports by itself after every move. */
type KindProps<S> = { spec: S; register: (check: () => Outcome) => void; report: (outcome: Outcome) => void; reveal: boolean }

/** Text with $…$ formulas. */
export function MathText({ text, className }: { text: string; className?: string }) {
  const parts = useMemo(() => String(text ?? '').split(/(\$[^$]+\$)/g), [text])
  return (
    <span className={className}>
      {parts.map((part, i) => part.startsWith('$') && part.endsWith('$') && part.length > 2
        ? <span key={i} dangerouslySetInnerHTML={{ __html: katex.renderToString(part.slice(1, -1), { throwOnError: false }) }} />
        : <span key={i}>{part}</span>)}
    </span>
  )
}

function Tex({ tex }: { tex: string }) {
  const html = useMemo(() => katex.renderToString(tex, { throwOnError: false }), [tex])
  return <span dangerouslySetInnerHTML={{ __html: html }} />
}

const Mark = ({ ok }: { ok: boolean }) => (
  <span className={`inline-flex shrink-0 ${ok ? 'text-emerald-600' : 'text-rose-600'}`} aria-label={ok ? tl('Giusto') : tl('Sbagliato')}>
    {ok ? <Check className="h-4 w-4" /> : <X className="h-4 w-4" />}
  </span>
)

/* ── The exercise ────────────────────────────────────────────────────────────────────────────── */

function CheckExerciseView({ node, updateAttributes, editor }: NodeViewProps) {
  const teacher = editor.isEditable
  const source = String(node.attrs.spec || '')
  const spec = useMemo(() => parseSpec(source), [source])
  const issues = useMemo(() => (teacher ? specIssues(spec) : []), [teacher, spec])
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  const [misses, setMisses] = useState(0)
  const [reveal, setReveal] = useState(false)
  const [editing, setEditing] = useState(false)
  const checker = useRef<(() => Outcome) | null>(null)
  const wrapper = useRef<HTMLDivElement>(null)

  useEffect(() => { setOutcome(null); setMisses(0) }, [source])

  const report = useCallback((result: Outcome) => {
    setOutcome(result)
    if (!result.ok) setMisses(value => value + 1)
  }, [])
  const register = useCallback((check: () => Outcome) => { checker.current = check }, [])
  const verify = () => { if (checker.current) report(checker.current()) }

  // Feedback and boards change the block's height: the paginated page must be measured again.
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

  const hint = spec && 'hint' in spec ? spec.hint : undefined
  const explain = spec && 'explain' in spec ? spec.explain : undefined
  const selfReporting = spec?.kind === 'chess' || spec?.kind === 'hangman' || (spec?.kind === 'map' && spec.mode !== 'name')

  return (
    <NodeViewWrapper ref={wrapper} className="check-exercise not-prose my-4" contentEditable={false} data-kind={spec?.kind}>
      <div className="overflow-hidden rounded-2xl bg-[#f3f4f6]">
        <div className="flex min-h-10 flex-wrap items-center gap-2 px-4 pt-3">
            {/* The kind of exercise, in its own colour, for everyone. */}
            <span className="text-sm font-semibold" style={{ color: spec ? KIND_COLOR_HEX[spec.kind] : '#475569' }}>{spec ? tl(KIND_LABEL[spec.kind]) : tl('Esercizio')}</span>
            {teacher && <>
            {issues.length > 0 && (
              <span className="inline-flex min-w-0 items-center gap-1 text-xs font-semibold text-rose-600" title={issues.join('\n')}>
                <X className="h-3.5 w-3.5 shrink-0" /><span className="truncate">{tl('Da rivedere: {0}', issues[0])}</span>
              </span>
            )}
            <span className="ml-auto flex items-center gap-1">
              {spec && <SmallButton onClick={() => setReveal(value => !value)} label={reveal ? tl('Nascondi soluzione') : tl('Soluzione')} />}
              <SmallButton onClick={() => setEditing(true)} label={tl('Modifica')} icon={<Pencil className="h-3.5 w-3.5" />} />
            </span>
            </>}
        </div>
        <div className="px-4 py-3">
          {!spec ? (
            <p className="text-sm text-[var(--text-secondary)]">{tl('Esercizio non leggibile: aprilo con «Modifica».')}</p>
          ) : (
            <KindView key={source} spec={spec} register={register} report={report} reveal={teacher && reveal} />
          )}
          {teacher && reveal && spec && (
            <p className="mt-3 text-sm text-emerald-700"><span className="font-semibold">{tl('Soluzione')}: </span><MathText text={describeSolution(spec).join(' · ')} /></p>
          )}
        </div>
        {spec && (!selfReporting || outcome) && (
          <div className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 px-4 pb-3">
            <div className="min-w-0 flex-1 text-sm">
              {outcome && (outcome.ok ? (
                <p className="font-semibold text-emerald-700"><Check className="mr-1 inline h-4 w-4 align-[-3px]" />{outcome.message || tl('Esatto!')}
                  {explain && <span className="font-normal text-[var(--text-primary)]"> <MathText text={explain} /></span>}</p>
              ) : (
                <p className="text-[var(--text-primary)]"><span className="font-semibold text-rose-600">{outcome.message || tl('Non ancora: riprova.')}</span>
                  {hint && misses >= 2 && <span> {tl('Suggerimento')}: <MathText text={hint} /></span>}</p>
              ))}
            </div>
            {!selfReporting && (
              <button type="button" className={PRIMARY_BUTTON} onClick={verify}>
                <Check className="h-4 w-4" />{tl('Verifica')}
              </button>
            )}
          </div>
        )}
      </div>
      {editing && <EditDialog source={source} onClose={() => setEditing(false)} onSave={(text) => { updateAttributes({ spec: text }); setEditing(false) }} />}
    </NodeViewWrapper>
  )
}

/* Owner request 2026-12-17: contrasting controls on the soft grey exercise (the page is always light, see theme-keep). */
const PRIMARY_BUTTON = 'inline-flex items-center gap-1.5 rounded-full bg-slate-900 px-4 py-1.5 text-sm font-semibold text-white transition-colors hover:bg-slate-700 disabled:opacity-40'
const SECONDARY_BUTTON = 'inline-flex items-center gap-1.5 rounded-full bg-white px-3 py-1 text-xs font-semibold text-slate-800 shadow-sm transition-colors hover:bg-slate-50 disabled:opacity-40'
/** Fields on the grey exercise: white, no resting outline, visible focus. */
const FIELD = 'rounded-xl bg-white px-3 py-2 text-[15px] text-slate-900 shadow-sm outline-none placeholder:text-slate-400 focus:ring-2 focus:ring-blue-500/40'
function SmallButton({ onClick, label, icon }: { onClick: () => void; label: string; icon?: ReactNode }) {
  return <button type="button" className={SECONDARY_BUTTON} onClick={onClick}>{icon}{label}</button>
}

function KindView({ spec, ...props }: { spec: CheckSpec } & Omit<KindProps<CheckSpec>, 'spec'>) {
  switch (spec.kind) {
    case 'answer': return <AnswerFields fields={spec.fields || []} {...props} />
    case 'choice': return <ChoiceView spec={spec} {...props} />
    case 'order': return <OrderView spec={spec} {...props} />
    case 'graph':
    case 'geometry': return <BoardView spec={spec} {...props} />
    case 'crossword': return <CrosswordView spec={spec} {...props} />
    case 'chess': return <ChessView spec={spec} {...props} />
    case 'sudoku': return <SudokuView spec={spec} {...props} />
    case 'cloze': return <ClozeView spec={spec} {...props} />
    case 'hangman': return <HangmanView spec={spec} {...props} />
    case 'map': return <MapExerciseView spec={spec} {...props} />
  }
}

/* ── Answer fields (numbers, expressions, equations, words) ─────────────────────────────────── */

function AnswerFields({ fields, register, extraCheck }: { fields: AnswerField[]; register: (check: () => Outcome) => void; extraCheck?: () => Outcome | null }) {
  const [values, setValues] = useState<string[]>(() => fields.map(() => ''))
  const [results, setResults] = useState<(FieldCheck | null)[]>([])
  const latest = useRef(values)
  latest.current = values

  useEffect(() => {
    register(() => {
      const checks = fields.map((field, i) => checkField(field, latest.current[i] || ''))
      setResults(checks)
      const extra = extraCheck?.()
      const right = checks.filter(c => c.ok).length
      if (extra && !extra.ok) return extra
      if (right === checks.length) return extra ?? { ok: true }
      const message = checks.find(c => !c.ok && c.message)?.message
      return { ok: false, message: checks.length > 1 ? tl('Risposte giuste: {0} su {1}.', right, checks.length) + (message ? ` ${message}.` : '') : message }
    })
  }, [fields, register, extraCheck])

  if (!fields.length) return null
  return (
    <div className="space-y-3">
      {fields.map((field, i) => {
        const type = inferAnswerType(field)
        const tex = type === 'text' ? null : inputToTex(values[i] || '')
        const result = results[i]
        return (
          <div key={i} className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {field.label && <label htmlFor={`f-${i}`} className="text-sm font-semibold text-[var(--text-primary)]"><MathText text={field.label} /></label>}
            <input
              value={values[i] || ''}
              onChange={(event) => { const next = [...values]; next[i] = event.target.value; setValues(next); setResults(r => { const copy = [...r]; copy[i] = null; return copy }) }}
              data-field-appearance="plain" className={`${FIELD} min-w-[8rem] flex-1 sm:max-w-xs`}
              placeholder={type === 'equation' ? tl('es. x = 2; x = -3') : type === 'expression' ? tl('es. 2x^2 + 1') : tl('Risposta')}
              aria-label={field.label || tl('Risposta')}
              autoComplete="off" spellCheck={false}
            />
            {field.unit && <span className="text-sm text-[var(--text-secondary)]">{field.unit}</span>}
            {result && <Mark ok={result.ok} />}
            {tex && tex !== (values[i] || '').trim() && <span className="basis-full pl-1 text-[15px] text-[var(--text-secondary)] sm:basis-auto"><Tex tex={tex} /></span>}
          </div>
        )
      })}
    </div>
  )
}

/* ── Choice ──────────────────────────────────────────────────────────────────────────────────── */

function ChoiceView({ spec, register }: KindProps<ChoiceSpec>) {
  const multiple = (spec.correct || []).length > 1
  const [chosen, setChosen] = useState<number[]>([])
  const [checked, setChecked] = useState(false)
  const latest = useRef(chosen)
  latest.current = chosen
  useEffect(() => {
    register(() => {
      setChecked(true)
      const picked = latest.current
      if (!picked.length) return { ok: false, message: tl('Scegli una risposta') }
      const right = new Set(spec.correct)
      const ok = picked.length === right.size && picked.every(i => right.has(i))
      return ok ? { ok } : { ok, message: multiple && picked.every(i => right.has(i)) ? tl('Giuste, ma ne manca qualcuna.') : undefined }
    })
  }, [spec, register, multiple])

  return (
    <div className="space-y-2" role={multiple ? 'group' : 'radiogroup'}>
      {multiple && <p className="text-xs text-[var(--text-secondary)]">{tl('Più risposte giuste')}</p>}
      {(spec.options || []).map((option, i) => {
        const selected = chosen.includes(i)
        const wrong = checked && selected && !spec.correct.includes(i)
        return (
          <button key={i} type="button" role={multiple ? 'checkbox' : 'radio'} aria-checked={selected}
            onClick={() => { setChecked(false); setChosen(current => multiple ? (selected ? current.filter(v => v !== i) : [...current, i]) : [i]) }}
            className={`flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-[15px] font-normal transition-colors ${selected ? 'bg-slate-900 text-white' : 'bg-white text-slate-900 shadow-sm hover:bg-slate-50'}`}>
            <span className={`flex h-5 w-5 shrink-0 items-center justify-center ${multiple ? 'rounded-md' : 'rounded-full'} ${selected ? 'bg-white text-slate-900' : 'bg-slate-200'}`}>
              {selected && <Check className="h-3.5 w-3.5" />}
            </span>
            <MathText text={option} className="min-w-0 flex-1" />
            {wrong && <Mark ok={false} />}
          </button>
        )
      })}
    </div>
  )
}

/* ── Order ───────────────────────────────────────────────────────────────────────────────────── */

function OrderView({ spec, register }: KindProps<OrderSpec>) {
  const [order, setOrder] = useState<number[]>(() => orderStart(spec.items || []))
  const [checked, setChecked] = useState(false)
  const [dragging, setDragging] = useState<number | null>(null)
  const latest = useRef(order)
  latest.current = order
  useEffect(() => {
    register(() => {
      setChecked(true)
      const right = latest.current.filter((item, position) => item === position).length
      return right === latest.current.length ? { ok: true } : { ok: false, message: tl('{0} al posto giusto su {1}.', right, latest.current.length) }
    })
  }, [register])

  const move = (from: number, to: number) => {
    if (to < 0 || to >= order.length || from === to) return
    setChecked(false)
    setOrder(current => { const next = [...current]; const [item] = next.splice(from, 1); next.splice(to, 0, item); return next })
  }

  return (
    <ol className="space-y-1.5 !list-none !pl-0">
      {order.map((item, position) => (
        <li key={item} draggable
          onDragStart={(event) => { setDragging(position); event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/x-order', String(position)) }}
          onDragOver={(event) => { event.preventDefault(); if (dragging !== null && dragging !== position) { move(dragging, position); setDragging(position) } }}
          onDragEnd={() => setDragging(null)}
          className={`group flex cursor-grab items-center gap-2 rounded-xl bg-white px-2 py-2 text-[15px] text-slate-900 shadow-sm active:cursor-grabbing ${dragging === position ? 'opacity-60' : ''}`}>
          <GripVertical className="h-4 w-4 shrink-0 text-[var(--text-secondary)]" />
          <span className="w-5 shrink-0 text-xs font-semibold text-[var(--text-secondary)]">{position + 1}</span>
          <MathText text={spec.items[item]} className="min-w-0 flex-1" />
          {checked && <Mark ok={item === position} />}
          <span className="flex gap-1">
            <button type="button" aria-label={tl('Sposta su')} onClick={() => move(position, position - 1)} disabled={position === 0} className="rounded-full bg-slate-900 p-1 text-white transition-colors hover:bg-slate-700 disabled:bg-slate-200 disabled:text-slate-400"><ChevronUp className="h-4 w-4" /></button>
            <button type="button" aria-label={tl('Sposta giù')} onClick={() => move(position, position + 1)} disabled={position === order.length - 1} className="rounded-full bg-slate-900 p-1 text-white transition-colors hover:bg-slate-700 disabled:bg-slate-200 disabled:text-slate-400"><ChevronDown className="h-4 w-4" /></button>
          </span>
        </li>
      ))}
    </ol>
  )
}

/* ── Cartesian plane and geometry board (SVG) ───────────────────────────────────────────────── */

type Tool = 'point' | 'ruler' | 'angle'
const near = (a: Point, b: Point, d = 0.26) => Math.hypot(a[0] - b[0], a[1] - b[1]) <= d
const fmt = (n: number) => (Math.round(n * 100) / 100).toLocaleString('it-IT')

function boardRange(spec: BoardSpec): { x: [number, number]; y: [number, number] } {
  if (spec.x && spec.y) return { x: spec.x, y: spec.y }
  const pts = [...Object.values(spec.points || {}), ...(spec.place || []).map(p => p.at)]
  for (const circle of spec.circles || []) {
    const center = spec.points?.[circle.center]
    const through = circle.through ? spec.points?.[circle.through] : undefined
    const r = circle.radius ?? (center && through ? Math.hypot(through[0] - center[0], through[1] - center[1]) : 0)
    if (center) pts.push([center[0] - r, center[1] - r], [center[0] + r, center[1] + r])
  }
  if (spec.kind === 'graph' || !pts.length) return { x: spec.x ?? [-6, 6], y: spec.y ?? [-6, 6] }
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1])
  return { x: spec.x ?? [Math.floor(Math.min(...xs)) - 1, Math.ceil(Math.max(...xs)) + 1], y: spec.y ?? [Math.floor(Math.min(...ys)) - 1, Math.ceil(Math.max(...ys)) + 1] }
}

function BoardView({ spec, register }: KindProps<BoardSpec>) {
  const { x: [x0, x1], y: [y0, y1] } = useMemo(() => boardRange(spec), [spec])
  const geometry = spec.kind === 'geometry'
  const unit = Math.max(18, Math.min(72, 560 / (x1 - x0)))
  const width = (x1 - x0) * unit, height = (y1 - y0) * unit
  const sx = (x: number) => (x - x0) * unit, sy = (y: number) => (y1 - y) * unit
  const step = x1 - x0 > 24 ? 5 : x1 - x0 > 14 ? 2 : 1
  const snap = 0.5
  const named = spec.points || {}
  const tools = useMemo<Tool[]>(() => [
    ...(spec.place?.length ? ['point' as const] : []),
    ...(geometry && spec.tools !== false ? ['ruler' as const, 'angle' as const] : []),
  ], [spec.place, spec.tools, geometry])
  const [tool, setTool] = useState<Tool | null>(tools[0] ?? null)
  const [placed, setPlaced] = useState<{ name?: string; at: Point }[]>([])
  const [measure, setMeasure] = useState<Point[]>([])
  const [plot, setPlot] = useState('')
  const [placeChecked, setPlaceChecked] = useState(false)
  const svg = useRef<SVGSVGElement>(null)
  const latest = useRef({ placed, plot })
  latest.current = { placed, plot }

  const plotFn = useMemo(() => (plot.trim() ? compileFunction(plot) : null), [plot])
  const curves = useMemo(() => [
    ...(spec.functions || []).map(f => ({ fn: compileFunction(f.fn), label: f.label, mine: false })),
    ...(plotFn ? [{ fn: plotFn, label: spec.plot?.label, mine: true }] : []),
  ], [spec.functions, spec.plot, plotFn])

  const extraCheck = useCallback((): Outcome | null => {
    const { placed: points, plot: typed } = latest.current
    if (spec.plot) {
      if (!typed.trim()) return { ok: false, message: tl('Scrivi la funzione') }
      try {
        if (!sameFunction(parseMath(spec.plot.answer), parseMath(typed.replace(/^\s*(?:[fgh]\s*\(\s*x\s*\)|y)\s*=/i, '')), [x0, x1])) return { ok: false, message: tl('Il grafico non è quello giusto.') }
      } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : tl('Funzione non leggibile') }
      }
    }
    if (spec.place?.length) {
      setPlaceChecked(true)
      const expected = spec.place
      const missing = expected.length - points.length
      if (missing > 0) return { ok: false, message: missing === 1 ? tl('Manca un punto da segnare.') : tl('Mancano {0} punti da segnare.', missing) }
      const free = [...points]
      const right = expected.filter(target => {
        const index = free.findIndex(p => (!target.name || p.name === target.name) && near(p.at, target.at))
        if (index < 0) return false
        free.splice(index, 1)
        return true
      }).length
      if (right < expected.length) return { ok: false, message: tl('Punti giusti: {0} su {1}.', right, expected.length) }
    }
    return { ok: true }
  }, [spec.plot, spec.place, x0, x1])

  const toMath = (event: ReactMouseEvent): Point => {
    const box = svg.current!.getBoundingClientRect()
    const x = x0 + ((event.clientX - box.left) / box.width) * (x1 - x0)
    const y = y1 - ((event.clientY - box.top) / box.height) * (y1 - y0)
    return [x, y]
  }
  const snapped = (p: Point): Point => {
    const hit = Object.values(named).find(q => near(q, p, 0.35))
    return hit ?? [Math.round(p[0] / snap) * snap, Math.round(p[1] / snap) * snap]
  }

  const click = (event: ReactMouseEvent) => {
    if (!tool) return
    const p = snapped(toMath(event))
    if (tool === 'point') {
      setPlaceChecked(false)
      const existing = placed.findIndex(q => near(q.at, p, 0.3))
      if (existing >= 0) { setPlaced(current => current.filter((_, i) => i !== existing)); return }
      const expected = spec.place || []
      if (placed.length >= expected.length) return
      const name = expected.find(target => target.name && !placed.some(q => q.name === target.name))?.name
      setPlaced(current => [...current, { name, at: p }])
      return
    }
    const needed = tool === 'ruler' ? 2 : 3
    setMeasure(current => (current.length >= needed ? [p] : [...current, p]))
  }

  const measureText = (() => {
    if (tool === 'ruler' && measure.length === 2) return tl('Lunghezza: {0}', fmt(Math.hypot(measure[1][0] - measure[0][0], measure[1][1] - measure[0][1])))
    if (tool === 'angle' && measure.length === 3) return tl('Angolo: {0}°', fmt(angleAt(measure[0], measure[1], measure[2])))
    if (tool === 'ruler') return tl('Righello: clicca due punti')
    if (tool === 'angle') return tl('Goniometro: clicca un punto, il vertice, poi un altro punto')
    if (tool === 'point') {
      const next = (spec.place || []).find(target => target.name && !placed.some(q => q.name === target.name))?.name
      return next ? tl('Clicca per segnare il punto {0} (clic su un punto per toglierlo)', next) : tl('Clicca per segnare i punti (clic su un punto per toglierlo)')
    }
    return ''
  })()

  const label = (name: string) => named[name]
  const gridLines: ReactNode[] = []
  for (let x = Math.ceil(x0 / step) * step; x <= x1; x += step) gridLines.push(<line key={`gx${x}`} x1={sx(x)} x2={sx(x)} y1={0} y2={height} stroke="#e2e8f0" strokeWidth={1} />)
  for (let y = Math.ceil(y0 / step) * step; y <= y1; y += step) gridLines.push(<line key={`gy${y}`} x1={0} x2={width} y1={sy(y)} y2={sy(y)} stroke="#e2e8f0" strokeWidth={1} />)

  return (
    <div className="space-y-3">
      {spec.plot && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <label className="text-sm font-semibold text-[var(--text-primary)]">{spec.plot.label || 'y'} =</label>
          <input value={plot} onChange={(event) => setPlot(event.target.value)} data-field-appearance="plain" className={`${FIELD} min-w-[8rem] flex-1 sm:max-w-xs`}
            placeholder={tl('es. 2x + 1')} aria-label={tl('Funzione')} autoComplete="off" spellCheck={false} />
          {inputToTex(plot) && <span className="text-[15px] text-[var(--text-secondary)]"><Tex tex={inputToTex(plot)!} /></span>}
        </div>
      )}
      {tools.length > 1 && (
        <SegmentedControl density="compact" label={tl('Strumento')} value={tool ?? tools[0]} onChange={(value) => { setTool(value); setMeasure([]) }}
          options={tools.map(value => ({ value, label: value === 'point' ? tl('Punti') : value === 'ruler' ? tl('Righello') : tl('Goniometro') }))} />
      )}
      <div className="overflow-x-auto">
        <svg ref={svg} viewBox={`0 0 ${width} ${height}`} width={width} height={height} className={`max-w-full rounded-xl bg-white ${tool ? 'cursor-crosshair' : ''}`}
          style={{ height: 'auto' }} onClick={click} role="img" aria-label={geometry ? tl('Figura') : tl('Piano cartesiano')}>
          {gridLines}
          {!geometry && <>
            <line x1={0} x2={width} y1={sy(0)} y2={sy(0)} stroke="#475569" strokeWidth={1.4} />
            <line x1={sx(0)} x2={sx(0)} y1={0} y2={height} stroke="#475569" strokeWidth={1.4} />
            {Array.from({ length: Math.floor((x1 - x0) / step) + 1 }, (_, i) => Math.ceil(x0 / step) * step + i * step).filter(v => v !== 0 && v > x0 && v < x1)
              .map(v => <text key={`tx${v}`} x={sx(v)} y={Math.min(height - 4, Math.max(12, sy(0) + 14))} fontSize={11} textAnchor="middle" fill="#64748b">{v}</text>)}
            {Array.from({ length: Math.floor((y1 - y0) / step) + 1 }, (_, i) => Math.ceil(y0 / step) * step + i * step).filter(v => v !== 0 && v > y0 && v < y1)
              .map(v => <text key={`ty${v}`} x={Math.min(width - 4, Math.max(4, sx(0) - 6))} y={sy(v) + 4} fontSize={11} textAnchor="end" fill="#64748b">{v}</text>)}
            <text x={width - 6} y={sy(0) - 6} fontSize={12} textAnchor="end" fill="#475569" fontStyle="italic">x</text>
            <text x={sx(0) + 6} y={12} fontSize={12} fill="#475569" fontStyle="italic">y</text>
          </>}
          {curves.map((curve, i) => curve.fn && (
            <path key={`c${i}`} d={curvePath(curve.fn, x0, x1, y0, y1, sx, sy)} fill="none" stroke={curve.mine ? 'var(--logo-pink,#e85c8d)' : '#2563eb'} strokeWidth={2.2} />
          ))}
          {(spec.polygons || []).map(name => {
            const pts = (name.match(/[A-Z]'*/g) || []).map(label).filter(Boolean) as Point[]
            return <polygon key={`p${name}`} points={pts.map(p => `${sx(p[0])},${sy(p[1])}`).join(' ')} fill="rgba(37,99,235,0.08)" stroke="#2563eb" strokeWidth={2} />
          })}
          {(spec.segments || []).map(name => {
            const [a, b] = (name.match(/[A-Z]'*/g) || []).map(label)
            return a && b ? <line key={`s${name}`} x1={sx(a[0])} y1={sy(a[1])} x2={sx(b[0])} y2={sy(b[1])} stroke="#2563eb" strokeWidth={2} /> : null
          })}
          {(spec.circles || []).map((circle, i) => {
            const center = label(circle.center)
            const through = circle.through ? label(circle.through) : undefined
            const r = circle.radius ?? (center && through ? Math.hypot(through[0] - center[0], through[1] - center[1]) : 0)
            return center ? <circle key={`o${i}`} cx={sx(center[0])} cy={sy(center[1])} r={r * unit} fill="none" stroke="#2563eb" strokeWidth={2} /> : null
          })}
          {(spec.angles || []).map(name => {
            const [a, v, b] = (name.match(/[A-Z]'*/g) || []).map(label)
            return a && v && b ? <path key={`a${name}`} d={arcPath(a, v, b, sx, sy, 18)} fill="rgba(245,158,11,0.18)" stroke="#d97706" strokeWidth={1.5} /> : null
          })}
          {Object.entries(named).map(([name, p]) => {
            // The label sits outside the figure: away from the centre of its points.
            const all = Object.values(named)
            const cx = all.reduce((sum, q) => sum + q[0], 0) / all.length, cy = all.reduce((sum, q) => sum + q[1], 0) / all.length
            const dx = p[0] - cx, dy = p[1] - cy, length = Math.hypot(dx, dy) || 1
            return (
              <g key={`n${name}`}>
                <circle cx={sx(p[0])} cy={sy(p[1])} r={3.5} fill="#1e293b" />
                <text x={sx(p[0]) + (dx / length) * 14} y={sy(p[1]) - (dy / length) * 14 + 5} fontSize={14} fontWeight={600} fill="#1e293b" textAnchor="middle">{name}</text>
              </g>
            )
          })}
          {placed.map((p, i) => {
            const target = (spec.place || []).find(t => t.name === p.name)
            const right = placeChecked && (spec.place || []).some(t => (!t.name || t.name === p.name) && near(t.at, p.at))
            const color = placeChecked ? (right ? '#059669' : '#e11d48') : 'var(--logo-pink,#e85c8d)'
            return (
              <g key={`q${i}`}>
                <circle cx={sx(p.at[0])} cy={sy(p.at[1])} r={5} fill={color} />
                <text x={sx(p.at[0]) + 8} y={sy(p.at[1]) - 8} fontSize={13} fontWeight={600} fill={color}>
                  {p.name ?? ''}{target || !p.name ? ` (${fmt(p.at[0])}; ${fmt(p.at[1])})` : ''}
                </text>
              </g>
            )
          })}
          {measure.length > 0 && (
            <g>
              <polyline points={measure.map(p => `${sx(p[0])},${sy(p[1])}`).join(' ')} fill="none" stroke="#d97706" strokeWidth={1.8} strokeDasharray="5 4" />
              {measure.map((p, i) => <circle key={`m${i}`} cx={sx(p[0])} cy={sy(p[1])} r={3.5} fill="#d97706" />)}
              {tool === 'angle' && measure.length === 3 && <path d={arcPath(measure[0], measure[1], measure[2], sx, sy, 24)} fill="none" stroke="#d97706" strokeWidth={1.5} />}
            </g>
          )}
        </svg>
      </div>
      {measureText && <p className="text-xs text-[var(--text-secondary)]">{measureText}</p>}
      {/* Registers the check even without fields: the plot and the placed points are checked through extraCheck. */}
      <AnswerFields fields={spec.fields || []} register={register} extraCheck={extraCheck} />
    </div>
  )
}

function angleAt(a: Point, v: Point, b: Point): number {
  const a1 = Math.atan2(a[1] - v[1], a[0] - v[0]), a2 = Math.atan2(b[1] - v[1], b[0] - v[0])
  let degrees = Math.abs(a1 - a2) * 180 / Math.PI
  if (degrees > 180) degrees = 360 - degrees
  return degrees
}

function arcPath(a: Point, v: Point, b: Point, sx: (x: number) => number, sy: (y: number) => number, radius: number): string {
  const cx = sx(v[0]), cy = sy(v[1])
  const t1 = Math.atan2(sy(a[1]) - cy, sx(a[0]) - cx), t2 = Math.atan2(sy(b[1]) - cy, sx(b[0]) - cx)
  let delta = t2 - t1
  while (delta > Math.PI) delta -= 2 * Math.PI
  while (delta < -Math.PI) delta += 2 * Math.PI
  const p1 = [cx + radius * Math.cos(t1), cy + radius * Math.sin(t1)], p2 = [cx + radius * Math.cos(t1 + delta), cy + radius * Math.sin(t1 + delta)]
  return `M${cx},${cy} L${p1[0]},${p1[1]} A${radius},${radius} 0 0 ${delta > 0 ? 1 : 0} ${p2[0]},${p2[1]} Z`
}

function curvePath(fn: (x: number) => number, x0: number, x1: number, y0: number, y1: number, sx: (x: number) => number, sy: (y: number) => number): string {
  const samples = 480
  const span = y1 - y0
  let d = ''
  let pen = false
  let previous: number | null = null
  for (let i = 0; i <= samples; i++) {
    const x = x0 + (i / samples) * (x1 - x0)
    const y = fn(x)
    // Undefined or far outside: lift the pen (asymptotes, roots of negatives).
    if (!Number.isFinite(y) || y < y0 - span * 2 || y > y1 + span * 2 || (previous !== null && Math.abs(y - previous) > span)) { pen = false; previous = Number.isFinite(y) ? y : null; continue }
    d += `${pen ? 'L' : 'M'}${sx(x).toFixed(1)},${sy(Math.max(y0 - span, Math.min(y1 + span, y))).toFixed(1)}`
    pen = true
    previous = y
  }
  return d
}

/* ── Crossword ───────────────────────────────────────────────────────────────────────────────── */

function CrosswordView({ spec, register }: KindProps<CrosswordSpec>) {
  const layout = useMemo(() => layoutCrossword(spec.words || []), [spec.words])
  const solution = useMemo(() => crosswordSolution(layout), [layout])
  const numbers = useMemo(() => new Map(layout.entries.map(e => [`${e.row},${e.col}`, e.number])), [layout])
  // Easier grids start with the first letter of every word written (grey, not editable).
  const given = useMemo(() => new Set(spec.reveal === 'first' ? layout.entries.map(e => `${e.row},${e.col}`) : []), [spec.reveal, layout])
  const [letters, setLetters] = useState<Record<string, string>>(() => Object.fromEntries(Array.from(given).map(key => [key, solution.get(key) || ''])))
  const bank = useMemo(() => (spec.bank ? layout.entries.map(e => e.answer).sort() : []), [spec.bank, layout])
  const [dir, setDir] = useState<'across' | 'down'>('across')
  const [wrong, setWrong] = useState<Set<string> | null>(null)
  const cells = useRef(new Map<string, HTMLInputElement>())
  const latest = useRef(letters)
  latest.current = letters

  useEffect(() => {
    register(() => {
      const bad = new Set<string>()
      let empty = 0
      solution.forEach((letter, key) => {
        const typed = latest.current[key]
        if (!typed) empty++
        else if (typed !== letter) bad.add(key)
      })
      setWrong(bad)
      if (!bad.size && !empty) return { ok: true }
      const words = layout.entries.filter(entry => Array.from(entry.answer).every((letter, i) => latest.current[cellKey(entry, i)] === letter)).length
      return { ok: false, message: tl('Parole giuste: {0} su {1}.', words, layout.entries.length) + (bad.size ? ` ${tl('Le lettere in rosso sono sbagliate.')}` : '') }
    })
  }, [register, solution, layout])

  const focus = (r: number, c: number) => cells.current.get(`${r},${c}`)?.focus()
  const onKey = (event: ReactKeyboardEvent<HTMLInputElement>, r: number, c: number) => {
    const dr = dir === 'down' ? 1 : 0, dc = dir === 'across' ? 1 : 0
    if (event.key === 'Backspace' && !letters[`${r},${c}`]) { event.preventDefault(); focus(r - dr, c - dc); return }
    const arrows: Record<string, [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }
    if (arrows[event.key]) {
      event.preventDefault()
      setDir(event.key === 'ArrowUp' || event.key === 'ArrowDown' ? 'down' : 'across')
      focus(r + arrows[event.key][0], c + arrows[event.key][1])
    }
  }
  const type = (r: number, c: number, raw: string) => {
    const letter = raw.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z]/g, '').slice(-1)
    setWrong(null)
    setLetters(current => ({ ...current, [`${r},${c}`]: letter }))
    if (letter) {
      const dr = dir === 'down' ? 1 : 0, dc = dir === 'across' ? 1 : 0
      if (solution.has(`${r + dr},${c + dc}`)) focus(r + dr, c + dc)
    }
  }

  const size = layout.cols > 14 ? 28 : 34
  return (
    <div className="space-y-4">
      <div className="overflow-x-auto">
        <div className="inline-grid pl-px pt-px" style={{ gridTemplateColumns: `repeat(${layout.cols}, ${size}px)` }}>
          {Array.from({ length: layout.rows * layout.cols }, (_, index) => {
            const r = Math.floor(index / layout.cols), c = index % layout.cols
            const key = `${r},${c}`
            if (!solution.has(key)) return <span key={key} style={{ width: size, height: size }} />
            return (
              <span key={key} className={`relative -ml-px -mt-px shadow-[inset_0_0_0_1px_#64748b] ${given.has(key) ? 'bg-slate-200' : 'bg-white'}`} style={{ width: size + 1, height: size + 1 }}>
                {numbers.has(key) && <span className="pointer-events-none absolute left-0.5 top-0 text-[9px] font-semibold leading-3 text-slate-500">{numbers.get(key)}</span>}
                <input ref={(el) => { if (el) cells.current.set(key, el); else cells.current.delete(key) }}
                  value={letters[key] || ''} readOnly={given.has(key)} onChange={(event) => type(r, c, event.target.value)} onKeyDown={(event) => onKey(event, r, c)}
                  onClick={(event) => { if (document.activeElement === event.currentTarget) setDir(d => (d === 'across' ? 'down' : 'across')) }}
                  data-field-appearance="plain"
                  className={`h-full w-full bg-transparent p-0 pt-1 text-center text-base font-semibold uppercase caret-transparent outline-none focus:bg-amber-100 ${wrong?.has(key) ? 'text-rose-600' : 'text-slate-900'}`}
                  maxLength={2} aria-label={tl('Casella riga {0} colonna {1}', r + 1, c + 1)} autoComplete="off" spellCheck={false} />
              </span>
            )
          })}
        </div>
      </div>
      <div className="grid gap-4 text-sm sm:grid-cols-2">
        {(['across', 'down'] as const).map(direction => (
          <div key={direction}>
            <p className="mb-1 font-semibold text-[var(--text-primary)]">{direction === 'across' ? tl('Orizzontali') : tl('Verticali')}</p>
            <ol className="space-y-0.5 !list-none !pl-0">
              {layout.entries.filter(entry => entry.dir === direction).map(entry => (
                <li key={`${direction}${entry.number}`} className="cursor-pointer text-[var(--text-primary)]" onClick={() => { setDir(direction); focus(entry.row, entry.col) }}>
                  <span className="font-semibold">{entry.number}.</span> <MathText text={entry.clue} /> <span className="text-[var(--text-secondary)]">({entry.answer.length})</span>
                </li>
              ))}
            </ol>
          </div>
        ))}
      </div>
      {bank.length > 0 && (
        <p className="text-sm text-[var(--text-secondary)]"><span className="font-semibold text-[var(--text-primary)]">{tl('Parole da usare')}:</span> {bank.join(' · ')}</p>
      )}
    </div>
  )
}

const cellKey = (entry: { row: number; col: number; dir: 'across' | 'down' }, i: number) =>
  `${entry.row + (entry.dir === 'down' ? i : 0)},${entry.col + (entry.dir === 'across' ? i : 0)}`

/* ── Sudoku ──────────────────────────────────────────────────────────────────────────────────── */

function SudokuView({ spec, register, reveal }: KindProps<SudokuSpec>) {
  const puzzle = useMemo(() => makeSudoku(spec), [spec])
  const { size, box: [br, bc] } = puzzle
  const [grid, setGrid] = useState<(number | null)[][]>(() => puzzle.solution.map((row, r) => row.map((value, c) => (puzzle.givens[r][c] ? value : null))))
  const [wrong, setWrong] = useState<Set<string> | null>(null)
  const latest = useRef(grid)
  latest.current = grid

  useEffect(() => {
    register(() => {
      const errors = sudokuErrors(puzzle, latest.current)
      setWrong(errors)
      const empty = latest.current.flat().filter(value => !value).length
      if (errors.size) return { ok: false, message: tl('Ci sono numeri ripetuti: li vedi in rosso.') }
      if (empty) return { ok: false, message: tl('Per ora nessun errore: mancano {0} caselle.', empty) }
      return { ok: true }
    })
  }, [register, puzzle])

  const shown = reveal ? puzzle.solution : grid
  const cell = size > 6 ? 36 : 44
  return (
    <div className="overflow-x-auto">
      <div className="inline-grid overflow-hidden rounded-lg bg-slate-800 p-[2px]" style={{ gridTemplateColumns: `repeat(${size}, ${cell}px)`, gap: 1 }}>
        {shown.flatMap((row, r) => row.map((value, c) => {
          const given = puzzle.givens[r][c]
          const key = `${r},${c}`
          // Thicker lines between the boxes (the grid itself draws the thin ones).
          const style = { width: cell, height: cell, borderRight: (c + 1) % bc === 0 && c < size - 1 ? '2px solid #1e293b' : undefined, borderBottom: (r + 1) % br === 0 && r < size - 1 ? '2px solid #1e293b' : undefined }
          return given || reveal ? (
            <span key={key} style={style} className={`flex items-center justify-center text-lg ${given ? 'bg-slate-100 font-semibold text-slate-900' : 'bg-white text-emerald-700'}`}>{value}</span>
          ) : (
            <input key={key} style={style} value={value ?? ''} inputMode="numeric" maxLength={1} aria-label={tl('Casella riga {0} colonna {1}', r + 1, c + 1)}
              onChange={(event) => {
                const digit = Number(event.target.value.replace(/\D/g, '').slice(-1))
                setWrong(null)
                setGrid(current => current.map((line, rr) => line.map((v, cc) => (rr === r && cc === c ? (digit >= 1 && digit <= size ? digit : null) : v))))
              }}
              data-field-appearance="plain"
              className={`bg-white p-0 text-center text-lg outline-none focus:bg-amber-100 ${wrong?.has(key) ? 'text-rose-600' : 'text-[#2563eb]'}`} />
          )
        }))}
      </div>
    </div>
  )
}

/* ── Chess ───────────────────────────────────────────────────────────────────────────────────── */

const GLYPH: Record<string, string> = { k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟' }
const FILES = 'abcdefgh'

function ChessView({ spec, report }: KindProps<ChessSpec>) {
  const [game, setGame] = useState(() => { try { return new Chess(spec.fen) } catch { return null } })
  const [step, setStep] = useState(0)
  const [selected, setSelected] = useState<Square | null>(null)
  const [lastMove, setLastMove] = useState<[string, string] | null>(null)
  const [done, setDone] = useState(false)
  const player = useMemo(() => { try { return new Chess(spec.fen).turn() } catch { return 'w' } }, [spec.fen])
  if (!game) return <p className="text-sm text-rose-600">{tl('Posizione non valida')}</p>

  const board = game.board()
  const targets = selected ? new Set(game.moves({ square: selected, verbose: true }).map(m => m.to)) : new Set<string>()
  const rows = player === 'w' ? [0, 1, 2, 3, 4, 5, 6, 7] : [7, 6, 5, 4, 3, 2, 1, 0]
  const cols = player === 'w' ? [0, 1, 2, 3, 4, 5, 6, 7] : [7, 6, 5, 4, 3, 2, 1, 0]
  const moves = spec.moves || []

  const clickSquare = (square: Square) => {
    if (done) return
    const piece = game.get(square)
    if (!selected || (piece && piece.color === game.turn() && !targets.has(square))) {
      setSelected(piece && piece.color === game.turn() ? square : null)
      return
    }
    if (!targets.has(square)) { setSelected(null); return }
    const trial = new Chess(game.fen())
    const move = trial.move({ from: selected, to: square, promotion: 'q' })
    setSelected(null)
    const expected = chessAlternatives(moves[step] || '')
    const last = step >= moves.length - 1
    const right = expected.includes(uci(move)) || expected.includes(uci({ ...move, promotion: undefined })) || (spec.goal === 'mate' && last && trial.isCheckmate())
    if (!right) {
      // Show the move for a moment, then take it back.
      setGame(trial); setLastMove([move.from, move.to])
      report({ ok: false, message: tl('{0} non è la mossa giusta: riprova.', move.san) })
      window.setTimeout(() => { setGame(new Chess(game.fen())); setLastMove(null) }, 900)
      return
    }
    setGame(trial); setLastMove([move.from, move.to])
    if (last) { setDone(true); report({ ok: true, message: tl('{0}: esatto!', move.san) }); return }
    const reply = chessAlternatives(moves[step + 1])[0]
    report({ ok: true, message: tl('{0}: giusto, continua.', move.san) })
    window.setTimeout(() => {
      const next = new Chess(trial.fen())
      try { next.move({ from: reply.slice(0, 2), to: reply.slice(2, 4), promotion: reply[4] || undefined }) } catch { /* the teacher sees it under «Da rivedere» */ }
      setGame(next); setLastMove([reply.slice(0, 2), reply.slice(2, 4)]); setStep(step + 2)
      if (step + 2 >= moves.length) { setDone(true); report({ ok: true }) }
    }, 600)
  }

  const reset = () => { setGame(new Chess(spec.fen)); setStep(0); setDone(false); setSelected(null); setLastMove(null) }

  return (
    <div className="flex flex-wrap items-start gap-4">
      <div className="grid select-none overflow-hidden rounded-lg" style={{ gridTemplateColumns: 'repeat(8, 40px)' }} role="grid" aria-label={tl('Scacchiera')}>
        {rows.flatMap(r => cols.map(c => {
          const square = `${FILES[c]}${8 - r}` as Square
          const piece = board[r][c]
          const dark = (r + c) % 2 === 1
          const highlight = selected === square ? 'bg-amber-300' : lastMove?.includes(square) ? (dark ? 'bg-amber-400/70' : 'bg-amber-200') : dark ? 'bg-[#8ca2ad]' : 'bg-[#dee3e6]'
          return (
            <button key={square} type="button" onClick={() => clickSquare(square)} aria-label={`${square}${piece ? ` ${piece.color === 'w' ? tl('bianco') : tl('nero')} ${piece.type}` : ''}`}
              className={`relative flex h-10 w-10 items-center justify-center text-[30px] leading-none ${highlight}`}>
              {piece && <span style={piece.color === 'w' ? { color: '#fff', textShadow: '0 0 1px #000, 0 0 1px #000, 0 0 1px #000' } : { color: '#111827' }}>{GLYPH[piece.type]}</span>}
              {targets.has(square) && <span className={`absolute rounded-full bg-slate-900/30 ${piece ? 'inset-0.5 bg-transparent ring-2 ring-slate-900/30' : 'h-3 w-3'}`} />}
              {c === cols[0] && <span className="absolute left-0.5 top-0 text-[9px] font-semibold text-slate-700/70">{8 - r}</span>}
              {r === rows[7] && <span className="absolute bottom-0 right-0.5 text-[9px] font-semibold text-slate-700/70">{FILES[c]}</span>}
            </button>
          )
        }))}
      </div>
      <div className="min-w-[10rem] flex-1 space-y-2 text-sm">
        <p className="text-[var(--text-primary)]">{player === 'w' ? tl('Muove il bianco') : tl('Muove il nero')}{spec.goal === 'mate' ? ` · ${moves.length > 1 ? tl('matto in {0}', Math.ceil(moves.length / 2)) : tl('matto in 1')}` : ''}</p>
        <p className="text-xs text-[var(--text-secondary)]">{tl('Clicca un pezzo, poi la casa di arrivo.')}</p>
        {(step > 0 || done) && <button type="button" className={SECONDARY_BUTTON} onClick={reset}>{tl('Ricomincia')}</button>}
      </div>
    </div>
  )
}

/* ── Cloze: endings and whole words to fill in ──────────────────────────────────────────────── */

function ClozeView({ spec, register, reveal }: KindProps<ClozeSpec>) {
  const { parts, gaps } = useMemo(() => parseCloze(spec.text || ''), [spec.text])
  const [values, setValues] = useState<string[]>(() => gaps.map(() => ''))
  const [results, setResults] = useState<ReturnType<typeof checkGap>[] | null>(null)
  const inputs = useRef<(HTMLInputElement | null)[]>([])
  const focused = useRef(0)
  const latest = useRef(values)
  latest.current = values
  const bank = useMemo(() => (spec.bank
    ? shuffled([...gaps.map(answers => answers[0]), ...(spec.distractors || [])], hashString(spec.text || ''))
    : []), [spec.bank, spec.distractors, spec.text, gaps])

  useEffect(() => {
    register(() => {
      const checks = gaps.map((answers, i) => checkGap(answers, latest.current[i] || ''))
      setResults(checks)
      const right = checks.filter(c => c === 'right').length
      if (right === checks.length) return { ok: true }
      const empty = checks.filter(c => c === 'empty').length
      return {
        ok: false,
        message: tl('Giuste: {0} su {1}.', right, checks.length)
          + (checks.includes('accents') ? ` ${tl('Attenzione agli accenti.')}` : '')
          + (empty ? ` ${empty === 1 ? tl('Manca una parte.') : tl('Mancano {0} parti.', empty)}` : ''),
      }
    })
  }, [register, gaps])

  const set = (index: number, value: string) => {
    setResults(null)
    setValues(current => current.map((v, i) => (i === index ? value : v)))
  }
  const fromBank = (word: string) => {
    const target = values[focused.current] ? values.findIndex(v => !v) : focused.current
    if (target < 0) return
    set(target, word)
    const next = values.findIndex((v, i) => i > target && !v)
    if (next >= 0) { focused.current = next; inputs.current[next]?.focus() }
  }

  return (
    <div className="space-y-4">
      <p className="text-[16px] leading-[2.4rem] text-[var(--text-primary)]">
        {parts.map((part, index) => {
          if ('text' in part) return <MathText key={index} text={part.text} />
          const result = results?.[part.gap]
          const longest = Math.max(...part.answers.map(a => a.length), 2)
          // The field look is global (!important), so the outcome is a coloured line under the gap.
          const line = reveal || result === 'right' ? 'border-emerald-500' : result === 'wrong' || result === 'accents' ? 'border-rose-500' : 'border-transparent'
          return (
            <span key={index} className="whitespace-nowrap">
              {part.stem}
              <span className={`inline-block border-b-[3px] pb-0.5 ${line}`}>
              <input ref={(el) => { inputs.current[part.gap] = el }}
                value={reveal ? part.answers[0] : values[part.gap] || ''} readOnly={reveal}
                onFocus={() => { focused.current = part.gap }}
                onChange={(event) => set(part.gap, event.target.value)}
                onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); inputs.current[part.gap + 1]?.focus() } }}
                aria-label={part.stem ? tl('Completa «{0}…»', part.stem) : tl('Parola mancante {0}', part.gap + 1)}
                data-field-appearance="plain" className="mx-0.5 inline-block rounded-lg bg-white px-1.5 py-0.5 text-center text-[16px] text-slate-900 shadow-sm outline-none focus:ring-2 focus:ring-blue-500/40"
                style={{ width: `${longest + 2}ch` }} autoComplete="off" spellCheck={false} />
              </span>
            </span>
          )
        })}
      </p>
      {bank.length > 0 && (
        <div className="flex flex-wrap gap-1.5" aria-label={tl('Parole da usare')}>
          {bank.map((word, i) => {
            // The n-th chip of a word is used once the word sits in at least n gaps.
            const before = bank.slice(0, i).filter(w => tidyWord(w) === tidyWord(word)).length
            const used = values.filter(v => tidyWord(v) === tidyWord(word)).length > before
            return (
              <button key={`${word}${i}`} type="button" onClick={() => fromBank(word)}
                className={`rounded-full px-3 py-1 text-sm transition-colors ${used ? 'bg-transparent text-[var(--text-secondary)] line-through' : 'bg-white text-slate-900 shadow-sm hover:bg-slate-50'}`}>
                {word}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

const tidyWord = (value: string) => value.trim().toLowerCase()

/* ── Hangman ─────────────────────────────────────────────────────────────────────────────────── */

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('')

/* ── Map: find the areas, name the numbered ones, place the cities ──────────────────────────────── */

const FOUND = '#6ee7b7'
const MISSED = '#fda4af'
const ASKED = '#fde68a'

function MapExerciseView({ spec, register, report, reveal }: KindProps<MapSpec>) {
  const [features, setFeatures] = useState<GeoFeature[] | null>(null)
  const onReady = useCallback((loaded: GeoFeature[]) => setFeatures(loaded), [])
  const mode = spec.mode
  const targets = useMemo(() => (spec.targets || []).filter(Boolean), [spec.targets])
  const places = useMemo(() => (spec.places || []).filter(place => place?.name && Array.isArray(place.at)), [spec.places])
  const total = mode === 'place' ? places.length : targets.length
  const [step, setStep] = useState(0)
  const [found, setFound] = useState<string[]>([])
  const [wrong, setWrong] = useState<string | null>(null)
  const [markers, setMarkers] = useState<MapMarker[]>([])
  const [values, setValues] = useState<string[]>(() => targets.map(() => ''))
  const [results, setResults] = useState<boolean[] | null>(null)
  const latest = useRef(values)
  latest.current = values
  const done = mode !== 'name' && step >= total
  const tolerance = spec.tolerance && spec.tolerance > 0 ? spec.tolerance : defaultTolerance(spec.base)
  const unknown = useMemo(() => (features ? unknownNames(spec, features, mode === 'place' ? [] : targets) : []), [features, spec, mode, targets])

  useEffect(() => {
    if (mode !== 'name') return
    register(() => {
      if (!features) return { ok: false, message: tl('La mappa non è ancora pronta.') }
      const checks = targets.map((expected, i) => nameMatches(features, expected, latest.current[i] || ''))
      setResults(checks)
      const right = checks.filter(Boolean).length
      return right === checks.length ? { ok: true } : { ok: false, message: tl('Giuste: {0} su {1}.', right, checks.length) }
    })
  }, [mode, register, targets, features])

  const reset = () => { setStep(0); setFound([]); setWrong(null); setMarkers([]); setValues(targets.map(() => '')); setResults(null) }

  const clickFeature = (item: GeoFeature) => {
    if (mode !== 'find' || done || !features) return
    const expected = targets[step]
    const target = findFeature(features, expected.split('|')[0])
    if (target === item) {
      const next = step + 1
      setFound(list => [...list, item.name]); setWrong(null); setStep(next)
      report(next >= total ? { ok: true, message: tl('{0}: esatto! Le hai trovate tutte.', item.name) } : { ok: true, message: tl('{0}: giusto, continua.', item.name) })
    } else {
      setWrong(item.name)
      report({ ok: false, message: tl('Questa è {0}: riprova.', item.name) })
    }
  }

  const clickMap = (at: LonLat) => {
    if (mode !== 'place' || done) return
    const place = places[step]
    const km = Math.round(distanceKm(at, place.at))
    if (km <= tolerance) {
      const next = step + 1
      setMarkers(list => [...list.filter(m => m.tone !== 'wrong'), { at: place.at, label: place.name, tone: 'right' }]); setStep(next)
      report(next >= total ? { ok: true, message: tl('{0}: esatto! Li hai collocati tutti.', place.name) } : { ok: true, message: tl('{0}: giusto, continua.', place.name) })
    } else {
      setMarkers(list => [...list.filter(m => m.tone !== 'wrong'), { at, tone: 'wrong' }])
      report({ ok: false, message: tl('Sei a circa {0} km da {1}: riprova.', km, place.name) })
    }
  }

  const fillOf = (item: GeoFeature): string | undefined => {
    if (mode === 'find') {
      if (found.includes(item.name)) return FOUND
      if (reveal && targets.some(name => findFeature(features || [], name.split('|')[0]) === item)) return ASKED
      if (wrong === item.name) return MISSED
      return undefined
    }
    if (mode === 'name') {
      const index = targets.findIndex(name => findFeature(features || [], name.split('|')[0]) === item)
      if (index < 0) return undefined
      return results ? (results[index] ? FOUND : MISSED) : ASKED
    }
    return undefined
  }

  const numbers = mode === 'name' ? targets.map((name, i) => ({ name: name.split('|')[0], n: i + 1 })) : undefined
  const shownMarkers = reveal && mode === 'place'
    ? [...markers, ...places.map(place => ({ at: place.at as LonLat, label: place.name, tone: 'neutral' as const }))]
    : markers
  const prompt = mode === 'find'
    ? (done ? tl('Fatto: le hai trovate tutte.') : tl('Trova sulla carta: {0}', targets[step]?.split('|')[0] ?? ''))
    : mode === 'place'
      ? (done ? tl('Fatto: li hai collocati tutti.') : tl('Clicca dove si trova: {0}', places[step]?.name ?? ''))
      : tl('Scrivi il nome di ogni area numerata.')

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="font-semibold text-slate-900">{prompt}</span>
        {mode !== 'name' && total > 0 && <span className="text-xs text-slate-600">{Math.min(step, total)} / {total}</span>}
        {(step > 0 || markers.length > 0 || results) && <button type="button" className={`${SECONDARY_BUTTON} ml-auto`} onClick={reset}>{tl('Ricomincia')}</button>}
      </div>
      {unknown.length > 0 && <p className="text-xs font-semibold text-rose-600">{tl('Luoghi non trovati sulla mappa: {0}', unknown.join(', '))}</p>}
      <div className="overflow-hidden rounded-xl bg-white p-1 shadow-sm">
        <GeoMap drawing={spec} onReady={onReady} fillOf={fillOf} numbers={numbers} markers={shownMarkers}
          onFeatureClick={mode === 'find' && !done ? clickFeature : undefined} onMapClick={mode === 'place' && !done ? clickMap : undefined}
          showLabels={mode !== 'name'} />
      </div>
      {mode === 'name' && (
        <div className="grid gap-2 sm:grid-cols-2">
          {targets.map((expected, i) => (
            <label key={`${expected}-${i}`} className="flex items-center gap-2 text-sm text-slate-900">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-slate-900 text-xs font-bold text-white">{i + 1}</span>
              <input value={values[i] ?? ''} data-field-appearance="plain" aria-label={tl('Area {0}', i + 1)}
                onChange={(event) => { const next = [...values]; next[i] = event.target.value; setValues(next); setResults(null) }}
                className={`${FIELD} min-w-0 flex-1`} />
              {results && <Mark ok={results[i]} />}
              {reveal && <span className="text-xs text-emerald-700">{foldName(expected) ? expected.split('|')[0] : ''}</span>}
            </label>
          ))}
        </div>
      )}
    </div>
  )
}

function HangmanView({ spec, report, reveal }: KindProps<HangmanSpec>) {
  const word = (spec.word || '').trim()
  const lives = Math.max(3, Math.min(10, spec.lives ?? 6))
  const [guessed, setGuessed] = useState<Set<string>>(() => new Set())
  const wordLetters = useMemo(() => new Set(Array.from(word).filter(c => /\p{L}/u.test(c)).map(hangmanLetter)), [word])
  const misses = Array.from(guessed).filter(letter => !wordLetters.has(letter)).length
  const won = hangmanMissing(word, guessed) === 0
  const lost = misses >= lives
  const over = won || lost

  const guess = (letter: string) => {
    if (over || guessed.has(letter)) return
    const next = new Set(guessed).add(letter)
    setGuessed(next)
    const nextMisses = Array.from(next).filter(l => !wordLetters.has(l)).length
    if (hangmanMissing(word, next) === 0) report({ ok: true, message: tl('Hai indovinato: {0}!', word.toUpperCase()) })
    else if (nextMisses >= lives) report({ ok: false, message: tl('Errori finiti: la parola era {0}.', word.toUpperCase()) })
  }

  return (
    <div className="flex flex-wrap items-start gap-5 outline-none" tabIndex={0} aria-label={tl('Impiccato: premi una lettera')}
      onKeyDown={(event) => { const letter = hangmanLetter(event.key); if (event.key.length === 1 && /[A-Z]/.test(letter)) { event.preventDefault(); guess(letter) } }}>
      <Gallows step={Math.round((misses / lives) * 6)} />
      <div className="min-w-[14rem] flex-1 space-y-4">
        {spec.clue && <p className="text-sm text-[var(--text-secondary)]"><MathText text={spec.clue} /></p>}
        <p className="flex flex-wrap gap-x-3 gap-y-2 font-mono text-2xl font-semibold tracking-wide text-[var(--text-primary)]" aria-live="polite">
          {word.split(' ').map((part, w) => (
            <span key={w} className="flex gap-1.5">
              {Array.from(part).map((char, i) => {
                const letter = /\p{L}/u.test(char)
                const shown = !letter || guessed.has(hangmanLetter(char)) || over || reveal
                return (
                  <span key={i} className={`inline-flex w-6 justify-center ${letter ? 'border-b-2 border-slate-400' : ''} ${shown && letter && !guessed.has(hangmanLetter(char)) ? 'text-rose-600' : ''}`}>
                    {shown ? char.toUpperCase() : '\u00a0'}
                  </span>
                )
              })}
            </span>
          ))}
        </p>
        <div className="flex max-w-md flex-wrap gap-1">
          {ALPHABET.map(letter => {
            const used = guessed.has(letter)
            const hit = used && wordLetters.has(letter)
            return (
              <button key={letter} type="button" disabled={used || over} onClick={() => guess(letter)}
                className={`h-8 w-8 rounded-lg text-sm font-semibold transition-colors disabled:cursor-default ${hit ? 'bg-emerald-100 text-emerald-700' : used ? 'bg-transparent text-[var(--text-secondary)] line-through' : 'bg-white text-slate-900 shadow-sm hover:bg-slate-50'}`}>
                {letter}
              </button>
            )
          })}
        </div>
        <p className="text-xs text-[var(--text-secondary)]">
          {over ? '' : tl('Errori: {0} su {1}', misses, lives)}
          {over && <button type="button" className={SECONDARY_BUTTON} onClick={() => setGuessed(new Set())}>{tl('Gioca ancora')}</button>}
        </p>
      </div>
    </div>
  )
}

/** The classic drawing, one stroke per error (scaled to six steps). */
function Gallows({ step }: { step: number }) {
  const stroke = { stroke: '#334155', strokeWidth: 3, strokeLinecap: 'round' as const, fill: 'none' }
  return (
    <svg viewBox="0 0 120 140" width={120} height={140} aria-hidden="true" className="shrink-0">
      <path d="M10 132H90M30 132V10H80V24" {...stroke} stroke="#94a3b8" />
      {step >= 1 && <circle cx={80} cy={36} r={12} {...stroke} />}
      {step >= 2 && <path d="M80 48V88" {...stroke} />}
      {step >= 3 && <path d="M80 58L64 74" {...stroke} />}
      {step >= 4 && <path d="M80 58L96 74" {...stroke} />}
      {step >= 5 && <path d="M80 88L66 112" {...stroke} />}
      {step >= 6 && <path d="M80 88L94 112" {...stroke} />}
    </svg>
  )
}

/* ── Teacher editing: the exercise as JSON, checked while typing ─────────────────────────────── */

function EditDialog({ source, onClose, onSave }: { source: string; onClose: () => void; onSave: (text: string) => void }) {
  const pretty = useMemo(() => { try { return JSON.stringify(JSON.parse(source), null, 2) } catch { return source } }, [source])
  const [text, setText] = useState(pretty)
  const spec = useMemo(() => parseSpec(text), [text])
  const issues = useMemo(() => specIssues(spec), [spec])
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent size="lg" surface="base">
        <DialogHeader>
          <DialogTitle>{tl('Modifica esercizio')}</DialogTitle>
          <DialogDescription>{tl('Il contenuto dell\'esercizio: risposte, opzioni, figure. Per cambiarlo a parole puoi anche chiederlo all\'Assistente.')}</DialogDescription>
        </DialogHeader>
        <textarea value={text} onChange={(event) => setText(event.target.value)} spellCheck={false} aria-label={tl('Contenuto dell\'esercizio')}
          className="ds-field h-80 w-full resize-y rounded-2xl px-4 py-3 font-mono text-[13px] leading-5" />
        <p className={`text-sm ${issues.length ? 'text-rose-600' : 'text-emerald-700'}`}>
          {issues.length ? tl('Da rivedere: {0}', issues.join('; ')) : tl('L\'esercizio è valido.')}
        </p>
        <DialogFooter>
          <Button tone="neutral" surface="soft" onClick={onClose}>{tl('Annulla')}</Button>
          <Button tone="accent" surface="solid" disabled={!spec} onClick={() => onSave(JSON.stringify(spec))}>{tl('Salva')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
