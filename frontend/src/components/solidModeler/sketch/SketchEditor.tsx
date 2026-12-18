import { type ComponentProps, type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Button } from '@/design/primitives/Button'
import { IconButton } from '@/design/primitives/IconButton'
import { Box, Check, Grid3x3, Maximize, PanelRight, Redo2, Search, Trash2, Undo2, ZoomIn, ZoomOut } from '@/components/icons'
import DimensionFormulas from './DimensionFormulas'
import { resolveDimensions } from './dimensions'
import SketchCommandSearch from './SketchCommandSearch'
import { SegmentedControl } from '@/design/primitives/SegmentedControl'
import { Select } from '@/design/primitives/Select'
import { groups, common, groupIds, groupFor, isRelation, icons, labels, keys as TOOL_KEYS, type Group, type Tool } from './sketchTools'
import { relationNames, relationLinks, removeLinks, resolveRelations, withRelation, type RelationLink } from './relations'
import { identity, transformStroke } from './transform'
import { extendLine, splitStroke, cornerCandidates, dragVertex, entitiesOfRegion, entityInRect, entityVertices, filletCorner, moveVertexInEntity, pushEdge, mirrorEntity, segmentMidpoint, trimEntity, type MirrorAxis } from './edit2d'
import { DEFAULT_MODES, MODE_OPTIONS, drawNeed, drawPreview, type DrawModes, type DrawTool, type ModeTool } from './drawModes'
import { inferPoint } from './infer'
import { circularPattern, defaultStep, rectPattern, sourceCenter, MAX_COPIES, type PatternMode } from './pattern'
import { createSketchOperation, editSketchOperation, offsetProfile, regenerateSketchOperations, type SketchOperation } from './operations'
import { profileFromSelection, type RevolveAxis } from './revolve'
import { tl } from '@/i18n/tl'
import { buildAccentNavClusterStyle } from '@/lib/navbarGlass'
import { uid } from '../sceneOps'
import { parseNumber as parseNum } from '../dimensionValue'
import { NumberField, NumericInput } from '../NumericField'
import {
  add, analyzeSketch, chainFrom, closestOnSegment, dist, dot, entitiesBounds, keyPoints, len, mul,
  nearestOnEntity, norm, polar, rectCorners, regionContains, regionPerimeter, sub, tessellate,
  translateEntity, arcEnds, arcSweep, type P, type Region, type SketchEntity, type SnapKind,
} from './geom2d'

const DRAW_TOOLS: Tool[] = ['slot', 'line', 'arc', 'rect', 'circle', 'ellipse', 'polygon', 'curve']
const MODE_TOOLS = Object.keys(MODE_OPTIONS) as Tool[]

export interface RevolveRequest {
  entities: SketchEntity[]
  /** Ids of the picked segments / curves: the shape that is rotated. */
  ids: string[]
  axis: RevolveAxis
  angle: number
  axisId?: string
  mode: 'solid' | 'cut'
}

export interface ExtrudeRequest { indices: number[]; depth: number; symmetric: boolean }

interface Props {
  planeLabel: string
  /** Edges of the scene lying on the plane (snap / projection only). */
  refs: [P, P][]
  /** Solid edges on the plane: closed together with the strokes they bound extrudable regions. */
  boundary?: [P, P][]
  /** Sketch being resumed (the editor keeps it saved in the scene through `onChange`). */
  resume?: SketchEntity[]
  panelHost: HTMLElement | null
  onView: (center: P, pxPerMm: number) => void
  /** Every change of the sketch, so it stays in memory (saved in the scene) while drawing. */
  onChange: (entities: SketchEntity[]) => void
  onFinish: (entities: SketchEntity[]) => void
  /** Revolve the picked shape about an axis; returns an error message or null on success. */
  onRevolve: (req: RevolveRequest) => string | null
  /** Live 3D preview of the revolve (null clears it); returns an error message when it cannot be built. */
  onPreview: (req: RevolveRequest | null) => string | null
  onExtrude: (req: ExtrudeRequest) => boolean
  onExtrudePreview: (req: ExtrudeRequest | null) => void
  headerHost: HTMLElement | null
  panelOpen: boolean
  setPanelOpen: (open: boolean) => void
  toolsHost: HTMLElement | null
  /** Floating 3D preview of the scene (and of the revolve being set up) while sketching. */
  show3d: boolean
  onShow3d: (on: boolean) => void
  /** Open straight in the revolve tool (from the 3D panel). */
  startRevolve?: boolean
}

interface SnapResult { p: P; kind: SnapKind | 'grid' | 'free' | 'curve' | 'axis' | 'inferred'; guides: [P, P][]; label?: string; suggest?: P[]; sources?: P[] }

const DEG = Math.PI / 180
const fmt = (v: number, digits = 2) => {
  const r = Math.round(v * 10 ** digits) / 10 ** digits
  return (Object.is(r, -0) ? 0 : r).toLocaleString('it-IT', { maximumFractionDigits: digits })
}

const SNAP_LABEL: Record<SnapResult['kind'], string> = {
  end: tl("Estremo"), mid: tl("Punto medio"), center: tl("Centro"), quadrant: tl("Quadrante"), intersection: tl("Intersezione"),
  origin: tl("Origine"), reference: tl("Bordo della faccia"), grid: tl("Griglia"), free: tl("Libero"), curve: tl("Sulla curva"), axis: tl("Allineato"), inferred: tl("Vincolo"),
}

function isValid(e: SketchEntity): boolean {
  switch (e.type) {
    case 'line': return dist(e.a, e.b) > 1e-4
    case 'rect': return Math.abs(e.a[0] - e.b[0]) > 1e-4 && Math.abs(e.a[1] - e.b[1]) > 1e-4
    case 'circle': case 'arc': case 'polygon': return e.r > 1e-3
    case 'ellipse': return e.rx > 1e-3 && e.ry > 1e-3
    case 'polyline': return e.pts.length >= 2
    case 'bezier': return dist(e.pts[0], e.pts[3]) > 1e-4 || dist(e.pts[0], e.pts[1]) > 1e-4
    case 'spline': return e.pts.length >= 2
    case 'point': return true
  }
}

/** Draggable vertices of a selected entity (control points for curves). */
function handlesOf(e: SketchEntity): { key: string; p: P }[] {
  switch (e.type) {
    case 'line': case 'rect': return [{ key: 'a', p: e.a }, { key: 'b', p: e.b }]
    case 'circle': return [{ key: 'r', p: [e.c[0] + e.r, e.c[1]] }]
    case 'bezier': case 'spline': case 'polyline': return e.pts.map((p, i) => ({ key: String(i), p }))
    case 'point': return [{ key: 'p', p: e.p }]
    default: return []
  }
}
function applyHandle(e: SketchEntity, key: string, p: P): SketchEntity {
  switch (e.type) {
    case 'line': case 'rect': return key === 'a' ? { ...e, a: p } : { ...e, b: p }
    case 'circle': return { ...e, r: Math.max(0.001, dist(e.c, p)) }
    case 'bezier': return { ...e, pts: e.pts.map((q, i) => (String(i) === key ? p : q)) as [P, P, P, P] }
    case 'spline': case 'polyline': return { ...e, pts: e.pts.map((q, i) => (String(i) === key ? p : q)) }
    case 'point': return { ...e, p }
    default: return e
  }
}

interface QuickField { label: string; unit: string; value: number; set: (list: SketchEntity[], e: SketchEntity, v: number) => SketchEntity[] }

/** The main dimensions of a stroke, editable in place (Tab / double click). Lines keep their connections. */
function quickFields(e: SketchEntity): QuickField[] {
  const put = (list: SketchEntity[], next: SketchEntity) => replaceStroke(list, list.find(x => x.id === next.id) ?? e, next)
  switch (e.type) {
    case 'line': {
      const L = dist(e.a, e.b), ang = Math.atan2(e.b[1] - e.a[1], e.b[0] - e.a[0])
      return [
        { label: tl("Lunghezza"), unit: 'mm', value: L, set: (list, x, v) => { const l = x as typeof e; const a0 = Math.atan2(l.b[1] - l.a[1], l.b[0] - l.a[0]); return v > 0 ? dragVertex(list, l.b, polar(l.a, v, a0)) : list } },
        { label: tl("Angolo"), unit: '°', value: ang / DEG, set: (list, x, v) => { const l = x as typeof e; return dragVertex(list, l.b, polar(l.a, dist(l.a, l.b), v * DEG)) } },
      ]
    }
    case 'rect': {
      const [lo, , hi] = rectCorners(e.a, e.b)
      return [
        { label: tl("Larghezza"), unit: 'mm', value: hi[0] - lo[0], set: (list, x, v) => { const [a, , b] = rectCorners((x as typeof e).a, (x as typeof e).b); return v > 0 ? put(list, { ...(x as typeof e), a, b: [a[0] + v, b[1]] }) : list } },
        { label: tl("Altezza"), unit: 'mm', value: hi[1] - lo[1], set: (list, x, v) => { const [a, , b] = rectCorners((x as typeof e).a, (x as typeof e).b); return v > 0 ? put(list, { ...(x as typeof e), a, b: [b[0], a[1] + v] }) : list } },
      ]
    }
    case 'circle':
      return [{ label: tl("Diametro"), unit: 'mm', value: e.r * 2, set: (list, x, v) => (v > 0 ? put(list, { ...(x as typeof e), r: v / 2 }) : list) }]
    case 'arc':
      return [
        { label: tl("Raggio"), unit: 'mm', value: e.r, set: (list, x, v) => (v > 0 ? put(list, { ...(x as typeof e), r: v }) : list) },
        { label: tl("Ampiezza"), unit: '°', value: arcSweep(e.a0, e.a1) / DEG, set: (list, x, v) => (v > 0 ? put(list, { ...(x as typeof e), a1: (x as typeof e).a0 + Math.min(359.99, v) * DEG }) : list) },
      ]
    case 'ellipse':
      return [
        { label: tl("Larghezza"), unit: 'mm', value: e.rx * 2, set: (list, x, v) => (v > 0 ? put(list, { ...(x as typeof e), rx: v / 2 }) : list) },
        { label: tl("Altezza"), unit: 'mm', value: e.ry * 2, set: (list, x, v) => (v > 0 ? put(list, { ...(x as typeof e), ry: v / 2 }) : list) },
      ]
    case 'polygon':
      return [
        { label: tl("Raggio"), unit: 'mm', value: e.r, set: (list, x, v) => (v > 0 ? put(list, { ...(x as typeof e), r: v }) : list) },
        { label: tl("Lati"), unit: '', value: e.n, set: (list, x, v) => put(list, { ...(x as typeof e), n: Math.max(3, Math.min(64, Math.round(v))) }) },
      ]
    case 'polyline': {
      const bounds = entitiesBounds([e])
      if (!bounds) return []
      return ([tl("Larghezza"), tl("Altezza")]).flatMap((label, axis) => {
        const extent = bounds.max[axis] - bounds.min[axis]
        return extent > 1e-6 ? [{
          label, unit: 'mm', value: extent,
          set: (list: SketchEntity[], x: SketchEntity, v: number) => put(list, resizePolyline(x as typeof e, axis, v)),
        }] : []
      })
    }
    default:
      return []
  }
}

const POINT_SNAPS: SnapResult['kind'][] = ['end', 'center', 'quadrant', 'intersection', 'origin', 'reference']

const same = (a: P, b: P) => dist(a, b) < 1e-6

function resizePolyline(e: Extract<SketchEntity, { type: 'polyline' }>, axis: number, value: number): typeof e {
  const b = entitiesBounds([e])
  if (!b || value <= 0) return e
  const extent = b.max[axis] - b.min[axis]
  if (extent <= 1e-6) return e
  const min = b.min[axis]
  return { ...e, pts: e.pts.map(([x, y]) => axis === 0 ? [min + (x - min) * value / extent, y] : [x, min + (y - min) * value / extent]) }
}

function replaceStroke(entities: SketchEntity[], previous: SketchEntity, next: SketchEntity): SketchEntity[] {
  const oldVertices = entityVertices(previous)
  const newVertices = entityVertices(next)
  const moves = oldVertices.length === newVertices.length
    ? oldVertices.map((p, i) => ({ old: p, next: newVertices[i] })).filter(move => !same(move.old, move.next))
    : []
  return entities.map(e => e.id === previous.id ? next :
    moves.reduce((stroke, move) => moveVertexInEntity(stroke, move.old, move.next) ?? stroke, e))
}

// ── Offset ────────────────────────────────────────────────────────────────

interface OffsetUi { region?: boolean; ids: string[]; pts: P[]; closed: boolean; at: P; value: string; band: boolean; keep: boolean; source?: SketchEntity }

// ── Small field ────────────────────────────────────────────────────────────

function Num({ suffix = 'mm', step = 0.5, ...props }: ComponentProps<typeof NumberField>) {
  return <NumberField {...props} suffix={suffix} step={step} />
}

function Segmented<T extends string>({ value, options, onChange }: { value: T; options: [T, string, string?][]; onChange: (v: T) => void }) {
  return (
    <div className="grid gap-0.5 p-0.5" style={{ ...buildAccentNavClusterStyle(), gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}>
      {options.map(([id, label, title]) => (
        <Button
          key={id}
          type="button"
          title={title}
          aria-pressed={value === id}
          onClick={() => onChange(id)}
          tone="neutral"
          surface="ghost"
          density="compact"
          className={`min-w-0 rounded-full px-1 text-[11px] ${value === id ? 'ds-selected' : ''}`}
        >
          {label}
        </Button>
      ))}
    </div>
  )
}

function RevStep({ n, state, title, children }: { n: number; state: 'todo' | 'active' | 'done'; title: string; children?: ReactNode }) {
  return (
    <div className="ds-well-tile space-y-1.5 rounded-xl p-2">
      <p className="flex items-center gap-2 text-[11px] font-semibold text-slate-800">
        <span className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10px] font-semibold ${state === 'active' ? 'bg-violet-600 text-white' : state === 'done' ? 'bg-emerald-500 text-white' : 'bg-slate-200 text-slate-500'}`}>{state === 'done' ? '✓' : n}</span>
        {title}
      </p>
      {children}
    </div>
  )
}

// ── Editor ────────────────────────────────────────────────────────────────

export default function SketchEditor({ planeLabel, refs, boundary, resume, panelHost, onView, onChange, onFinish, onRevolve, onPreview, show3d, onShow3d, startRevolve, toolsHost, headerHost, panelOpen, setPanelOpen, onExtrude, onExtrudePreview }: Props) {
  const [hist, setHist] = useState<{ past: SketchEntity[][]; present: SketchEntity[]; future: SketchEntity[][] }>(
    () => ({ past: [], present: resume ?? [], future: [] }),
  )
  const entities = hist.present
  const parameters = useMemo(() => resolveDimensions(entities).values, [entities])
  const [warning, setWarning] = useState('')
  const commit = (next: SketchEntity[], active?: string) => {
    const { entities: solved, error } = resolveRelations(next, entities, active)
    if (error) {
      setWarning(error)
      return false
    }
    if (solved.some(e => e.type === 'line' && !isValid(e) && !entities.includes(e))) {
      setWarning(tl("La modifica annullerebbe la lunghezza di una linea."))
      return false
    }
    setWarning('')
    const present = regenerateSketchOperations(entities, solved, boundary)
    setHist(h => ({ past: [...h.past.slice(-199), h.present], present, future: [] }))
    return true
  }
  const clearPending = () => {
    setDraft([])
    setDimText([])
    setQuickEdit(null)
    setWarning('')
    setFilletUi(null)
    setOffsetUi(null)
  }
  const undo = () => { clearPending(); setHist(h => (h.past.length ? { past: h.past.slice(0, -1), present: h.past[h.past.length - 1], future: [h.present, ...h.future] } : h)) }
  const redo = () => { clearPending(); setHist(h => (h.future.length ? { past: [...h.past, h.present], present: h.future[0], future: h.future.slice(1) } : h)) }

  // The sketch stays in memory (saved in the scene) as it is drawn, whatever plane it is on.
  const firstRun = useRef(true)
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange
  useEffect(() => {
    if (firstRun.current) { firstRun.current = false; return }
    onChangeRef.current(entities)
  }, [entities])

  const [tool, setToolState] = useState<Tool>(startRevolve ? 'revolve' : resume?.length ? 'select' : 'line')
  const [modes, setModes] = useState<DrawModes>(DEFAULT_MODES)
  const [search, setSearch] = useState(false)
  const [group, setGroup] = useState<Group>(startRevolve ? 'solid' : 'create')
  const [construction, setConstruction] = useState(false)
  const [showGrid, setShowGrid] = useState(true)
  const [showProfiles, setShowProfiles] = useState(true)
  const [change, setChange] = useState(identity)
  const [copy, setCopy] = useState(false)
  const [pivot, setPivot] = useState<P | null>(null)
  const [depth, setDepth] = useState(10)
  const [symmetric, setSymmetric] = useState(false)
  const [draft, setDraft] = useState<P[]>([])
  const [cursor, setCursor] = useState<SnapResult | null>(null)
  const [selected, setSelected] = useState<string[]>([])
  const [regionSel, setRegionSel] = useState<string[]>([])
  const [view, setView] = useState<{ c: P; k: number }>({ c: [0, 0], k: 0 })
  const [grid, setGrid] = useState(1)
  const [ortho, setOrtho] = useState(false)
  const [constrained, setConstrained] = useState(true)
  const [showDims, setShowDims] = useState(true)
  const [sides, setSides] = useState(6)
  const [shift, setShift] = useState(false)
  const [dimText, setDimText] = useState<string[]>([])
  const [offsetUi, setOffsetUi] = useState<OffsetUi | null>(null)
  const [filletUi, setFilletUi] = useState<{ at: P; value: string; all: boolean } | null>(null)
  const [moveDrag, setMoveDrag] = useState<{ from: P; delta: P; ids: string[] } | null>(null)
  const [handleDrag, setHandleDrag] = useState<{ id: string; key: string; p: P } | null>(null)
  const [mirrorKeep, setMirrorKeep] = useState(true)
  const [pat, setPat] = useState<{ mode: PatternMode; nx: number; ny: number; dx: number | null; dy: number | null; count: number; angle: number; centre: P | null }>({ mode: 'rect', nx: 3, ny: 1, dx: null, dy: null, count: 6, angle: 360, centre: null })
  const [patDrag, setPatDrag] = useState<'x' | 'y' | null>(null)
  const [rev, setRev] = useState<{ axis: RevolveAxis | null; axisId?: string; label: string; angle: string; mode: 'solid' | 'cut'; error: string | null; step: 'shape' | 'axis' }>({ axis: null, label: '', angle: '360', mode: 'solid', error: null, step: 'shape' })
  const [marquee, setMarquee] = useState<{ a: P; b: P; moved: boolean } | null>(null)
  const [operationError, setOperationError] = useState<string | null>(null)
  const [quickEdit, setQuickEdit] = useState<{ id: string; text: string[] } | null>(null)
  const quickRefs = useRef<(HTMLInputElement | null)[]>([])
  const [editDrag, setEditDrag] = useState<{ kind: 'vertex' | 'edge'; id?: string; from: P; to: P } | null>(null)

  const hostRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const dimRefs = useRef<(HTMLInputElement | null)[]>([])
  const [size, setSize] = useState({ w: 1, h: 1 })
  const panRef = useRef<{ x: number; y: number; c: P } | null>(null)

  const analysis = useMemo(() => analyzeSketch(entities, boundary), [entities, boundary])

  const selection = useMemo(() => selected.flatMap(id => entities.find(e => e.id === id) ?? []), [selected, entities])
  const transformPreview = useMemo(() => {
    if (tool !== 'transform' || !selection.length) return []
    const center = pivot ?? sourceCenter(selection)
    return selection.map(e => transformStroke(e, center, change))
  }, [selection, tool, pivot, change])
  const applyTransform = (duplicate = copy) => {
    if (!selection.length) return
    if (!duplicate && selection.some(e => e.operation || e.id.includes(':') || e.relations?.formulas || relationNames(e.relations).length)) {
      setWarning(tl("Per trasformare tratti vincolati o generati, crea una copia indipendente."))
      return
    }
    const shapes = tool === 'transform' ? transformPreview : selection.map(e => translateEntity(e, [5, 5]))
    if (duplicate) {
      const copies = shapes.map(e => ({ ...e, id: uid('e'), operation: undefined, relations: undefined }))
      if (!commit([...entities, ...copies])) return
      setSelected(copies.map(e => e.id))
    } else if (!commit(entities.map(e => shapes.find(x => x.id === e.id) ?? e))) return
    setTool('select')
  }
  const extrusion = useMemo(() => {
    if (tool !== 'extrude' || Math.abs(depth) < 0.05) return null
    const indices = analysis.regions.flatMap((r, i) => regionSel.includes(r.key) ? [i] : [])
    return indices.length ? { indices, depth, symmetric } : null
  }, [tool, depth, symmetric, regionSel, analysis])
  useEffect(() => { onExtrudePreview(extrusion) }, [extrusion, onExtrudePreview])
  useEffect(() => () => onExtrudePreview(null), [onExtrudePreview])
  const applyExtrusion = () => {
    if (extrusion && !onExtrude(extrusion)) setWarning(tl("Impossibile estrudere questi profili. Verifica la selezione e la distanza."))
  }
  const [measureMode, setMeasureMode] = useState('distance')
  const measuringProfile = tool === 'measure' && measureMode === 'profile'
  const measured = measuringProfile && draft[0] ? smallestRegionAt(analysis.regions, draft[0]) : null
  const measureEnd = tool === 'measure' && !measuringProfile && draft.length ? draft[1] ?? cursor?.p : null
  const delta = measureEnd ? sub(measureEnd, draft[0]) : null
  const [angle, setAngle] = useState(45)
  const [spacing, setSpacing] = useState(20)
  const [highlight, setHighlight] = useState<string>()
  const links = useMemo(() => relationLinks(entities), [entities])
  const relationTarget = useMemo(() => isRelation(tool) ? withRelation(selection, tool, tool === 'angle' ? angle : spacing) : null, [tool, selection, angle, spacing])
  const proposal = useMemo(() => relationTarget ? resolveRelations(entities.map(e => e.id === relationTarget.id ? relationTarget : e), entities) : null, [entities, relationTarget])
  const changeLink = (link: RelationLink, value: number) => {
    commit(entities.map(e => {
      if (e.id !== link.owner) return e
      const r = e.relations
      if (link.kind === 'angle' && r?.direction?.kind === 'angle') {
        return { ...e, relations: { ...r, direction: { ...r.direction, degrees: value } } }
      }
      if (link.kind === 'spacing' && r?.center?.kind === 'spacing') {
        return { ...e, relations: { ...r, center: { ...r.center, distance: value } } }
      }
      return e
    }))
  }
  const applyRelation = () => {
    if (!relationTarget || proposal?.error) return
    if (commit(entities.map(e => e.id === relationTarget.id ? relationTarget : e))) {
      setSelected([relationTarget.id])
      setTool('select')
    }
  }
  useEffect(() => {
    setSelected(ids => ids.every(id => entities.some(e => e.id === id)) ? ids : ids.filter(id => entities.some(e => e.id === id)))
    setRegionSel(ids => ids.every(id => analysis.regions.some(r => r.key === id)) ? ids : [])
    setQuickEdit(null)
  }, [entities, analysis])

  // Parametric drag: the shape adapts live (vertex: connected strokes follow; edge: pushed parallel to itself).
  const dragSolution = useMemo(() => {
    if (moveDrag && len(moveDrag.delta) > 1e-9) {
      const ids = new Set(moveDrag.ids)
      const next = entities.map(e => ids.has(e.id) ? translateEntity(e, moveDrag.delta) : e)
      return resolveRelations(next, entities, moveDrag.ids[0])
    }
    if (handleDrag) {
      const ent = entities.find(x => x.id === handleDrag.id)
      const old = ent && handlesOf(ent).find(h => h.key === handleDrag.key)?.p
      if (!ent || !old || same(old, handleDrag.p)) return null
      const next = entities.map(x => x === ent ? applyHandle(x, handleDrag.key, handleDrag.p) : x)
      return resolveRelations(next, entities, ent.id)
    }
    if (!editDrag || same(editDrag.from, editDrag.to)) return null
    const next = editDrag.kind === 'vertex' ? dragVertex(entities, editDrag.from, editDrag.to, constrained) : pushEdge(entities, editDrag.id!, editDrag.from, editDrag.to)
    return resolveRelations(next, entities, editDrag.id)
  }, [editDrag, moveDrag, handleDrag, entities, constrained])
  const editPreview = dragSolution && !dragSolution.error ? dragSolution.entities : null
  const previewAnalysis = useMemo(() => (editPreview ? analyzeSketch(editPreview, boundary) : null), [editPreview, boundary])

  const setTool = (t: Tool) => {
    setHighlight(undefined)
    setToolState(t)
    clearPending()
    setHandleDrag(null)
    const target = groupFor(t)
    if (target) setGroup(target)
    if (MODE_TOOLS.includes(t) || target === 'solid' || target === 'constrain' || ['transform', 'pattern', 'mirror', 'measure'].includes(t)) setPanelOpen(true)
    if (target === 'create' || t === 'measure' || t === 'extrude') setSelected([])
    if (t === 'revolve') setSelected(selection.filter(e => !e.construction && e.type !== 'point').map(e => e.id))
    if (t === 'transform') { setChange(identity); setCopy(false); setPivot(null) }
    if (t === 'extrude') {
      const profiles = analysis.regions.filter(r => r.outerIds?.length && r.outerIds.every(id => selected.includes(id)))
      if (!regionSel.length) {
        if (analysis.regions.length === 1) setRegionSel([analysis.regions[0].key])
        else if (profiles.length === 1) setRegionSel([profiles[0].key])
      }
      onShow3d(true)
    } else if (tool === 'extrude') setRegionSel([])
    if (t === 'revolve') setRev(r => ({ ...r, step: 'shape', axis: null, error: null }))
    hostRef.current?.focus()
  }
  const modeTool = MODE_TOOLS.includes(tool) ? (tool as ModeTool) : null
  const isDrawTool = DRAW_TOOLS.includes(tool)
  const need = isDrawTool ? drawNeed(tool as DrawTool, modes) : 0

  const panelRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => { if (panelRef.current) panelRef.current.scrollTop = 0 }, [tool])
  // ── View ──
  useLayoutEffect(() => {
    const host = hostRef.current
    if (!host) return
    const ro = new ResizeObserver(() => setSize({ w: host.clientWidth || 1, h: host.clientHeight || 1 }))
    ro.observe(host)
    setSize({ w: host.clientWidth || 1, h: host.clientHeight || 1 })
    return () => ro.disconnect()
  }, [])

  const fit = useCallback(() => {
    const b = entitiesBounds(entities)
    let min: P = b ? b.min : [-50, -50], max: P = b ? b.max : [50, 50]
    if (!b) for (const [p, q] of refs) {
      min = [Math.min(min[0], p[0], q[0]), Math.min(min[1], p[1], q[1])]
      max = [Math.max(max[0], p[0], q[0]), Math.max(max[1], p[1], q[1])]
    }
    const span = Math.max(max[0] - min[0], max[1] - min[1], 20)
    const k = Math.max(0.3, Math.min(80, (Math.min(size.w, size.h) * 0.72) / span))
    setView({ c: [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2], k })
  }, [entities, refs, size])

  useEffect(() => { if (view.k === 0 && size.w > 1) fit() }, [size, view.k, fit])
  useEffect(() => { if (view.k > 0) onView(view.c, view.k) }, [view, onView])

  const toScreen = useCallback((p: P): P => [size.w / 2 + (p[0] - view.c[0]) * view.k, size.h / 2 - (p[1] - view.c[1]) * view.k], [size, view])
  const toSketch = useCallback((sx: number, sy: number): P => [view.c[0] + (sx - size.w / 2) / view.k, view.c[1] - (sy - size.h / 2) / view.k], [size, view])

  // ── Snapping ──
  /** Face / solid edges as straight strokes, so the inference (alignment, parallel, perpendicular) also works on them. */
  const refEntities = useMemo<SketchEntity[]>(() => refs.slice(0, 300).map(([a, b], i) => ({ id: `ref${i}`, type: 'line', a, b })), [refs])
  const snapPoint = useCallback((raw: P): SnapResult => {
    const k = view.k || 1
    const tol = 13 / k
    let best: { p: P; kind: SnapKind; d: number } | null = null
    const consider = (p: P, kind: SnapKind) => {
      const d = dist(p, raw)
      if (d < tol && (!best || d < best.d)) best = { p, kind, d }
    }
    for (const e of entities) for (const kp of keyPoints(e)) consider(kp.p, kp.kind)
    for (const v of analysis.vertices) consider(v, 'intersection')
    for (const [a, b] of refs) { consider(a, 'reference'); consider(b, 'reference'); consider(mul(add(a, b), 0.5), 'reference') }
    for (const p of draft) consider(p, 'end')
    consider([0, 0], 'origin')
    if (best) return { p: (best as { p: P }).p, kind: (best as { kind: SnapKind }).kind, guides: [] }

    const anchor = draft.length ? draft[draft.length - 1] : null
    // Magnetic edges: any stroke or face edge under the cursor attracts the point. When the horizontal / vertical
    // through the previous point crosses that edge close by, the point lands exactly there.
    if (isDrawTool || tool === 'measure' || tool === 'point') {
      const edgeTol = 9 / k
      let edge: { point: P; d: number; seg: [P, P] | null; ref: boolean } | null = null
      for (const e of entities) {
        const r = nearestOnEntity(e, raw)
        if (r.d < edgeTol && (!edge || r.d < edge.d)) {
          const t = tessellate(e)
          let seg: [P, P] | null = null
          if (e.type === 'line') seg = [e.a, e.b]
          else if (e.type === 'rect' || e.type === 'polygon' || e.type === 'polyline') {
            const n = t.closed ? t.pts.length : t.pts.length - 1
            for (let i = 0; i < n; i++) { const a = t.pts[i], b = t.pts[(i + 1) % t.pts.length]; if (closestOnSegment(raw, a, b).d < edgeTol * 0.5 + r.d) { seg = [a, b]; break } }
          }
          edge = { point: r.point, d: r.d, seg, ref: false }
        }
      }
      for (const [a, b] of refs) {
        const c = closestOnSegment(raw, a, b)
        if (c.d < edgeTol && (!edge || c.d < edge.d)) edge = { point: c.point, d: c.d, seg: [a, b], ref: true }
      }
      if (edge) {
        if (anchor && edge.seg) {
          const [a, b] = edge.seg
          const hit = (axis: 0 | 1): P | null => {
            const dv = b[axis] - a[axis]
            if (Math.abs(dv) < 1e-9) return null
            const t = (anchor[axis] - a[axis]) / dv
            if (t < -1e-6 || t > 1 + 1e-6) return null
            return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
          }
          for (const [axis, label] of [[0, tl("Verticale sul lato")], [1, tl("Orizzontale sul lato")]] as [0 | 1, string][]) {
            const q = hit(axis)
            if (q && dist(q, raw) < 14 / k && dist(q, anchor) > 1e-6) return { p: q, kind: 'inferred', guides: [[anchor, q]], label, sources: [q] }
          }
        }
        return { p: edge.point, kind: 'curve', guides: [], label: edge.ref ? tl("Sul bordo della faccia") : undefined }
      }
    }
    // Constrained mode: anchor points inferred from alignment with other vertices and edges.
    let suggest: P[] | undefined
    if (constrained && tool !== 'select') {
      const inf = inferPoint(raw, anchor, [...entities, ...refEntities], 12 / k)
      suggest = inf.suggestions
      if (inf.best) {
        const { guides, label, sources } = inf.best
        const p: P = [...inf.best.p]
        // A single horizontal or vertical guide still has one free coordinate.
        if (grid && guides.length === 1 && sources.length === 1) {
          const [a, b] = guides[0]
          if (same(a, sources[0]) && !same(a, b) && same(b, p)) {
            if (Math.abs(a[0] - b[0]) < 1e-8) p[1] = Math.round(p[1] / grid) * grid
            if (Math.abs(a[1] - b[1]) < 1e-8) p[0] = Math.round(p[0] / grid) * grid
          }
        }
        return { p, kind: 'inferred', guides, label, suggest, sources }
      }
    }
    if (anchor && (tool === 'line' || (tool === 'arc' && draft.length === 1))) {
      const v = sub(raw, anchor)
      if (len(v) > 1e-9) {
        const ang = Math.atan2(v[1], v[0])
        const stepA = shift ? 15 * DEG : 90 * DEG
        const snapped = Math.round(ang / stepA) * stepA
        if (ortho || shift || Math.abs(ang - snapped) < 3 * DEG) {
          const d: P = [Math.cos(snapped), Math.sin(snapped)]
          let L = dot(v, d)
          if (grid > 0) L = Math.round(L / grid) * grid
          const p = add(anchor, mul(d, L))
          return { p, kind: 'axis', guides: [[anchor, add(anchor, mul(d, L + Math.sign(L || 1) * 30 / k))]], suggest }
        }
      }
    }

    let curve: { point: P; d: number } | null = null
    for (const e of entities) {
      const r = nearestOnEntity(e, raw)
      if (r.d < 6 / k && (!curve || r.d < curve.d)) curve = r
    }
    if (curve) return { p: curve.point, kind: 'curve', guides: [], suggest }

    let p: P = grid > 0 ? [Math.round(raw[0] / grid) * grid, Math.round(raw[1] / grid) * grid] : raw
    if (!constrained) return { p, kind: grid ? 'grid' : 'free', guides: [] }
    const alignTol = 6 / k
    let ax: P | null = null, ay: P | null = null
    const pts: P[] = [...draft]
    for (const e of entities) for (const kp of keyPoints(e)) { pts.push(kp.p); if (pts.length > 600) break }
    for (const q of pts) {
      if (Math.abs(raw[0] - q[0]) < alignTol && (!ax || Math.abs(raw[1] - q[1]) < Math.abs(raw[1] - ax[1]))) ax = q
      if (Math.abs(raw[1] - q[1]) < alignTol && (!ay || Math.abs(raw[0] - q[0]) < Math.abs(raw[0] - ay[0]))) ay = q
    }
    if (ax) p = [ax[0], p[1]]
    if (ay) p = [p[0], ay[1]]
    const guides: [P, P][] = []
    if (ax) guides.push([ax, p])
    if (ay) guides.push([ay, p])
    return { p, kind: ax || ay ? 'axis' : grid > 0 ? 'grid' : 'free', guides, suggest }
  }, [view.k, entities, analysis, refs, refEntities, draft, tool, isDrawTool, shift, ortho, grid, constrained])

  // Re-snap when modifiers / tool change without a mouse move.
  const lastRaw = useRef<P | null>(null)
  useEffect(() => { if (lastRaw.current) setCursor(snapPoint(lastRaw.current)) }, [snapPoint])

  const locked = useMemo(() => [parseNum(dimText[0]), parseNum(dimText[1])], [dimText])
  const pv = useMemo(() => (cursor && isDrawTool ? drawPreview(tool as DrawTool, modes, draft, cursor.p, locked, sides) : null), [tool, isDrawTool, modes, draft, cursor, locked, sides])

  const resetDim = () => {
    setDimText([])
    dimRefs.current.forEach(i => i?.blur())
    hostRef.current?.focus()
  }

  const finishSpline = (pts: P[]) => {
    const clean = pts.filter((p, i) => i === 0 || dist(p, pts[i - 1]) > 1e-6)
    if (clean.length >= 2) commit([...entities, { id: uid('e'), type: 'spline', pts: clean, construction }])
    setDraft([])
    resetDim()
  }

  const commitStep = (point: P) => {
    if (!isDrawTool) return
    setWarning('')
    if (dimText.some((value, i) => value?.trim() && locked[i] == null)) {
      setWarning(tl("Correggi l’espressione della quota prima di continuare."))
      return
    }
    if (!draft.length) { setDraft([point]); resetDim(); return }
    if (tool === 'curve' && modes.curve === 'spline') {
      if (dist(point, draft[draft.length - 1]) < 1e-6) finishSpline(draft)
      else setDraft([...draft, point])
      return
    }
    const p = drawPreview(tool as DrawTool, modes, draft, point, locked, sides)
    if (!p) return
    if (tool === 'line') {
      const line = { ...(p.ents[0] as Extract<SketchEntity, { type: 'line' }>), id: uid('e'), construction }
      if (!isValid(line)) return
      const closes = draft.length >= 2 && same(line.b, draft[0])
      commit([...entities, line])
      setDraft(closes ? [] : [...draft, line.b])
    } else if (typeof need === 'number' && draft.length + 1 < need) {
      if (!p.ents.length) {
        setWarning(tl("Scegli tre punti distinti che definiscano un arco."))
        return
      }
      const next = p.end ?? point
      if (dist(next, draft[draft.length - 1]) > 1e-4) setDraft([...draft, next])
    } else {
      if ((tool === 'arc' || tool === 'circle') && p.ents[0]?.type === 'line') {
        setWarning(tl("Scegli un punto fuori dalla retta o un raggio maggiore."))
        return
      }
      const ents = p.ents.map(e => ({ ...e, id: uid('e'), construction })).filter(isValid)
      if (tool === 'slot' && ents.length !== 4) {
        setWarning(tl("Larghezza non valida. Controlla la distanza tra gli estremi."))
        return
      }
      if (!ents.length) return
      commit([...entities, ...ents])
      setDraft([])
    }
    resetDim()
  }

  const dimensionLabels = useRef<{ id: string; index: number; at: P; width: number }[]>([])
  const labelAt = (raw: P) => {
    const [x, y] = toScreen(raw)
    for (let i = dimensionLabels.current.length - 1; i >= 0; i--) {
      const item = dimensionLabels.current[i]
      if (Math.abs(x - item.at[0]) <= item.width / 2 && Math.abs(y - item.at[1]) <= 9) return item
    }
  }
  const openQuickEdit = (id: string, index = 0) => {
    const ent = entities.find(x => x.id === id)
    if (!ent || !quickFields(ent).length) return
    setSelected([id])
    if (ent.relations?.direction?.kind === 'horizontal' || ent.relations?.direction?.kind === 'vertical') {
      setPanelOpen(true)
      setWarning(tl("Modifica le quote libere nel pannello o rimuovi i vincoli."))
      return
    }
    if (ent.relations?.formulas || ent.relations?.fixed) {
      setPanelOpen(true)
      setWarning(ent.relations.fixed ? tl("Libera il tratto prima di modificarlo.") : tl("Modifica questa misura in Quote parametriche."))
      return
    }
    setQuickEdit({ id, text: [] })
    requestAnimationFrame(() => { const i = quickRefs.current[index]; if (i) { i.focus(); i.select() } })
  }
  const applyQuickEdit = () => {
    if (!quickEdit) return
    setWarning('')
    if (quickEdit.text.some(value => value != null && parseNum(value) == null)) {
      setWarning(tl("Correggi l’espressione della quota prima di continuare."))
      return
    }
    let list = entities
    const fields = quickFields(entities.find(x => x.id === quickEdit.id)!)
    fields.forEach((f, i) => {
      const v = parseNum(quickEdit.text[i])
      const cur = list.find(x => x.id === quickEdit.id)
      if (v == null || !cur || Math.abs(v - quickFields(cur)[i].value) < 1e-9) return
      list = f.set(list, cur, v)
    })
    if (list !== entities && !commit(list, quickEdit.id)) return
    setQuickEdit(null)
    hostRef.current?.focus()
  }
  const vertexAt = (raw: P): P | null => {
    let best: P | null = null, bd = 9 / (view.k || 1)
    for (const e of entities) for (const v of entityVertices(e)) { const d = dist(v, raw); if (d < bd) { bd = d; best = v } }
    return best
  }
  const hitEntity = (raw: P): SketchEntity | null => {
    let best: SketchEntity | null = null, bd = 7 / (view.k || 1)
    for (const e of entities) {
      const d = nearestOnEntity(e, raw).d
      if (d < bd) { bd = d; best = e }
    }
    return best
  }

  const openOffset = (raw: P) => {
    const hit = hitEntity(raw)
    if (hit?.type === 'point') return
    if (hit) {
      const chain = chainFrom(entities, hit.id)
      if (!chain) return
      const single = chain.ids.length === 1 ? hit : undefined
      setOffsetUi({ ids: chain.ids, pts: chain.pts, closed: chain.closed, at: raw, value: '2', band: !chain.closed, keep: chain.closed, source: single })
      return
    }
    const region = smallestRegionAt(analysis.regions, raw)
    if (region) setOffsetUi({ region: true, ids: region.outerIds ?? [], pts: region.outer, closed: true, at: raw, value: '2', band: false, keep: true })
  }

  const offsetValue = offsetUi ? parseNum(offsetUi.value) ?? 0 : 0
  const offsetPreview = useMemo(() => (offsetUi ? offsetProfile(offsetUi.pts, offsetUi.closed, offsetUi.band, offsetValue, offsetUi.source) : []), [offsetUi, offsetValue])
  const applyOffset = () => {
    if (!offsetUi || !offsetPreview.length) return
    const base = offsetUi.keep ? entities : entities.filter(e => !offsetUi.ids.includes(e.id))
    const outputs = createSketchOperation({
      kind: 'offset', distance: offsetValue, closed: offsetUi.closed, band: offsetUi.band,
      sourceIds: offsetUi.ids,
      point: offsetUi.region ? offsetUi.at : undefined,
      originals: offsetUi.keep ? undefined : entities.filter(e => offsetUi.ids.includes(e.id)),
    }, offsetPreview)
    if (!commit([...base, ...outputs])) return
    setSelected(outputs.map(e => e.id))
    setTool('select')
    setOffsetUi(null)
  }

  const filletRadius = filletUi ? parseNum(filletUi.value) ?? 0 : 0
  const filletPreview = useMemo(() => (filletUi && filletRadius > 0 ? filletCorner(entities, filletUi.at, filletRadius, filletUi.all, tool === 'chamfer') : null), [filletUi, filletRadius, entities, tool])
  const applyFillet = () => {
    if (!filletPreview) return
    if (!commit(filletPreview.entities)) return
    setFilletUi(null)
  }
  const nearestCorner = (raw: P): P | null => {
    let best: P | null = null, bd = 14 / (view.k || 1)
    for (const c of cornerCandidates(entities)) { const d = dist(c, raw); if (d < bd) { bd = d; best = c } }
    return best
  }
  const addPoint = (p: P) => {
    if (entities.some(e => e.type === 'point' && same(e.p, p))) return
    commit([...entities, { id: uid('e'), type: 'point', p }])
  }
  const midClick = (raw: P, snap: SnapResult) => {
    if (draft.length === 1) {
      if (dist(snap.p, draft[0]) > 1e-6) addPoint(mul(add(draft[0], snap.p), 0.5))
      setDraft([])
      return
    }
    if (POINT_SNAPS.includes(snap.kind)) { setDraft([snap.p]); return }
    const hit = hitEntity(raw)
    const mp = hit ? segmentMidpoint(hit, raw) : null
    if (mp) addPoint(mp)
  }

  // ── Pattern (rectangular / circular repetition of the selection) ──
  const patSrc = useMemo(() => (tool === 'pattern' ? entities.filter(e => selected.includes(e.id)) : []), [tool, entities, selected])
  const patC = useMemo(() => sourceCenter(patSrc), [patSrc])
  const patStep = useMemo(() => defaultStep(patSrc), [patSrc])
  const patDx = pat.dx ?? patStep[0]
  const patDy = pat.dy ?? patStep[1]
  const patCopies = useMemo(() => {
    if (tool !== 'pattern' || !patSrc.length) return []
    if (pat.mode === 'rect') return rectPattern(patSrc, pat.nx, pat.ny, patDx, patDy)
    return pat.centre ? circularPattern(patSrc, pat.centre, pat.count, pat.angle) : []
  }, [tool, patSrc, pat, patDx, patDy])
  /** Arrow handles of the rectangular pattern: they sit on the last copy of the row / column. */
  const patHandles = (): { x: P; y: P } => ({ x: [patC[0] + Math.max(pat.nx - 1, 1) * patDx, patC[1]], y: [patC[0], patC[1] + Math.max(pat.ny - 1, 1) * patDy] })
  /** Points of the source that can be the centre of a circular pattern (vertices, centres, quadrants, midpoints). */
  const patCandidates = useMemo(() => {
    const seen = new Set<string>(); const out: P[] = []
    for (const e of patSrc) for (const kp of keyPoints(e)) {
      const key = `${kp.p[0].toFixed(3)},${kp.p[1].toFixed(3)}`
      if (!seen.has(key)) { seen.add(key); out.push(kp.p) }
    }
    return out
  }, [patSrc])
  const patCandidateAt = (raw: P): P | null => {
    let best: P | null = null, bd = 16 / view.k
    for (const q of patCandidates) { const d = dist(q, raw); if (d < bd) { bd = d; best = q } }
    return best
  }
  const patHandleAt = (raw: P): 'x' | 'y' | null => {
    if (tool !== 'pattern' || pat.mode !== 'rect' || !patSrc.length) return null
    const h = patHandles()
    if (dist(h.x, raw) * view.k < 16) return 'x'
    if (dist(h.y, raw) * view.k < 16) return 'y'
    return null
  }
  const applyPattern = () => {
    if (!patCopies.length) return
    const sourceIds = patSrc.map(e => e.id)
    const operation: SketchOperation = pat.mode === 'rect'
      ? { kind: 'rectPattern', sourceIds, nx: pat.nx, ny: pat.ny, dx: patDx, dy: patDy }
      : { kind: 'circularPattern', sourceIds, centre: pat.centre!, count: pat.count, angle: pat.angle }
    const copies = createSketchOperation(operation, patCopies)
    if (!commit([...entities, ...copies])) return
    setSelected(copies.map(e => e.id))
    setTool('select')
  }

  // ── Mirror ──
  const mirrorAxisAt = (raw: P, snap: SnapResult): { axis: MirrorAxis; axisId?: string } | null => {
    const hit = hitEntity(raw)
    if (hit?.type === 'line' && !selected.includes(hit.id)) return { axis: { kind: 'line', a: hit.a, d: sub(hit.b, hit.a) }, axisId: hit.id }
    if (POINT_SNAPS.includes(snap.kind)) return { axis: { kind: 'point', p: snap.p } }
    return null
  }
  const applyMirror = (axis: MirrorAxis, exclude: string[] = []) => {
    const source = entities.filter(e => (!selected.length || selected.includes(e.id)) && !exclude.includes(e.id))
    if (!source.length) return
    const sourceIds = source.map(e => e.id)
    const copies = createSketchOperation({ kind: 'mirror', sourceIds, axis, axisId: exclude[0], originals: mirrorKeep ? undefined : source }, source.map(e => mirrorEntity(e, axis)))
    commit([...(mirrorKeep ? entities : entities.filter(e => !sourceIds.includes(e.id))), ...copies])
  }

  // ── Revolve (profile + axis; the solid is made in the scene) ──
  const revolving = tool === 'revolve'
  const revAngle = Math.max(1, Math.min(360, parseNum(rev.angle) ?? 360))
  const revProfile = useMemo(() => (revolving && rev.axis && selected.length ? profileFromSelection(entities, selected, rev.axis) : null), [revolving, rev.axis, selected, entities])
  const setRevolveAxis = (axis: RevolveAxis, label: string, axisId?: string) => setRev(r => ({ ...r, axis, axisId, label, error: null }))
  const revRequest = (): RevolveRequest | null => (rev.axis && selected.length ? { entities, ids: selected, axis: rev.axis, axisId: rev.axisId, angle: revAngle, mode: rev.mode } : null)
  // The 3D preview follows the picked shape, the axis and the angle.
  const onPreviewRef = useRef(onPreview)
  onPreviewRef.current = onPreview
  useEffect(() => {
    if (!revolving || !rev.axis || !selected.length) { onPreviewRef.current(null); return }
    const err = onPreviewRef.current({ entities, ids: selected, axis: rev.axis, axisId: rev.axisId, angle: revAngle, mode: rev.mode })
    setRev(r => (r.error === err ? r : { ...r, error: err }))
  }, [revolving, rev.axis, rev.mode, selected, entities, revAngle])
  useEffect(() => () => { onPreviewRef.current(null) }, [])
  const autoShown = useRef(false)
  useEffect(() => {
    if (revolving && rev.axis && selected.length && !autoShown.current) { autoShown.current = true; onShow3d(true) }
    if (!rev.axis) autoShown.current = false
  }, [revolving, rev.axis, selected.length, onShow3d])
  const doRevolve = () => {
    const req = revRequest()
    if (!req) return
    const err = onRevolve(req)
    if (err) setRev(r => ({ ...r, error: err }))
    else { setRev(r => ({ ...r, axis: null, label: '', step: 'shape', error: null })); setSelected([]) }
  }

  // ── Pointer ──
  const pointer = (e: React.PointerEvent) => {
    const r = canvasRef.current!.getBoundingClientRect()
    return toSketch(e.clientX - r.left, e.clientY - r.top)
  }
  const onPointerDown = (e: React.PointerEvent) => {
    if (view.k <= 0) return
    hostRef.current?.focus()
    if (e.button === 1 || e.button === 2) {
      panRef.current = { x: e.clientX, y: e.clientY, c: view.c }
      ;(e.target as Element).setPointerCapture(e.pointerId)
      return
    }
    if (e.button !== 0) return
    setQuickEdit(null)
    const raw = pointer(e)
    const snap = snapPoint(raw)
    setWarning('')
    if (tool === 'point') { addPoint(snap.p); return }
    if (measuringProfile) {
      setDraft([raw])
      if (!smallestRegionAt(analysis.regions, raw)) setWarning(tl("Clicca all’interno di un profilo chiuso."))
      return
    }
    if (tool === 'measure') { setDraft(draft.length === 1 ? [...draft, snap.p] : [snap.p]); return }
    if (tool === 'extrude') {
      const region = smallestRegionAt(analysis.regions, raw)
      if (region) setRegionSel(ids => ids.includes(region.key) ? ids.filter(k => k !== region.key) : [...ids, region.key])
      return
    }
    if (tool === 'dimension' || tool === 'extend' || tool === 'split') {
      const dim = tool === 'dimension' && labelAt(raw)
      if (dim) { openQuickEdit(dim.id, dim.index); return }
      const hit = hitEntity(raw)
      if (!hit) return
      if (tool === 'dimension') {
        if (quickFields(hit).length) openQuickEdit(hit.id)
        else { setSelected([hit.id]); setPanelOpen(true) }
      } else if (tool === 'extend') {
        const next = extendLine(hit, raw, [...entities, ...refEntities])
        if (next) commit(entities.map(x => x === hit ? next : x))
        else setWarning(tl("Scegli una linea che incontri un altro bordo nella direzione indicata."))
      } else {
        const pieces = splitStroke(hit, raw, entities)
        if (pieces.length) commit(entities.flatMap(x => x === hit ? pieces : [x]))
        else setWarning(tl("Scegli una linea, un arco, un cerchio o il bordo di un poligono."))
      }
      return
    }
    if (isRelation(tool)) {
      const hit = hitEntity(raw)
      const count = ['horizontal', 'vertical', 'fixed'].includes(tool) ? 1 : 2
      setSelected(ids => !hit ? [] : ids.includes(hit.id) ? ids.filter(id => id !== hit.id) : ids.length >= count ? [hit.id] : [...ids, hit.id])
      return
    }
    if ((tool === 'transform' || tool === 'pattern') && (!selected.length || e.shiftKey)) {
      const hit = hitEntity(raw)
      const region = smallestRegionAt(analysis.regions, raw)
      const ids = hit ? [hit.id] : region ? entitiesOfRegion(entities.filter(x => !x.construction), region.outer, region.holes) : []
      setSelected(prev => ids.every(id => prev.includes(id)) ? prev.filter(id => !ids.includes(id)) : [...new Set([...prev, ...ids])])
      return
    }
    if (tool === 'transform') { setPivot(snap.p); return }
    if (e.shiftKey && (tool === 'select' || tool === 'mirror' || (tool === 'revolve' && rev.step === 'shape'))) {
      const one = selected.length === 1 ? entities.find(x => x.id === selected[0]) : undefined
      const onHandle = tool === 'select' && one && handlesOf(one).some(h => dist(h.p, raw) < 9 / view.k)
      if (!onHandle) {
        setMarquee({ a: raw, b: raw, moved: false })
        ;(e.target as Element).setPointerCapture(e.pointerId)
        return
      }
    }
    if (tool === 'select') {
      const sel1 = selected.length === 1 ? entities.find(x => x.id === selected[0]) : undefined
      const grab = sel1 && (sel1.type === 'bezier' || sel1.type === 'circle') ? handlesOf(sel1).find(h => dist(h.p, raw) < 9 / view.k) : undefined
      if (sel1 && grab) {
        setHandleDrag({ id: sel1.id, key: grab.key, p: grab.p })
        ;(e.target as Element).setPointerCapture(e.pointerId)
        return
      }
      const v = vertexAt(raw)
      if (v) {
        const hit = hitEntity(raw)
        if (hit) setSelected([hit.id])
        setEditDrag({ kind: 'vertex', id: hit?.id, from: v, to: v })
        ;(e.target as Element).setPointerCapture(e.pointerId)
        return
      }
      const hit = hitEntity(raw)
      if (hit) {
        if (selected.length > 1 && selected.includes(hit.id)) {
          setMoveDrag({ from: raw, delta: [0, 0], ids: selected })
        } else {
          setSelected([hit.id])
          setEditDrag({ kind: 'edge', id: hit.id, from: raw, to: raw })
        }
        ;(e.target as Element).setPointerCapture(e.pointerId)
        return
      }
      const region = smallestRegionAt(analysis.regions, raw)
      if (region) {
        // Inside a closed shape: select all of it; dragging moves it rigidly.
        const ids = entitiesOfRegion(entities.filter(x => !x.construction), region.outer, region.holes)
        setSelected(ids)
        setMoveDrag({ from: raw, delta: [0, 0], ids })
        ;(e.target as Element).setPointerCapture(e.pointerId)
        return
      }
      setSelected([])
      setRegionSel([])
      setMarquee({ a: raw, b: raw, moved: false })
      ;(e.target as Element).setPointerCapture(e.pointerId)
      return
    }
    if (tool === 'offset') { openOffset(raw); return }
    if (tool === 'trim') {
      const hit = hitEntity(raw)
      const r = hit ? trimEntity(entities, hit.id, raw) : null
      if (r) {
        const old = new Set(entities.map(x => x.id))
        commit(hit?.construction ? r.entities.map(x => old.has(x.id) ? x : { ...x, construction: true }) : r.entities)
        setSelected([])
      }
      return
    }
    if ((tool === 'fillet' || tool === 'chamfer')) {
      const c = nearestCorner(raw)
      if (c) setFilletUi({ at: c, value: filletUi?.value ?? '2', all: filletUi?.all ?? false })
      return
    }
    if (tool === 'mid') { midClick(raw, snap); return }
    if (tool === 'mirror') {
      const c = mirrorAxisAt(raw, snap)
      if (c) applyMirror(c.axis, c.axisId ? [c.axisId] : [])
      return
    }
    if (tool === 'pattern') {
      if (pat.mode === 'rect' && patSrc.length) {
        const g = patHandleAt(raw)
        if (g) { setPatDrag(g); ;(e.target as Element).setPointerCapture(e.pointerId); return }
      } else if (pat.mode === 'circ' && patSrc.length) {
        setPat(p => ({ ...p, centre: patCandidateAt(raw) ?? snap.p }))
      }
      return
    }
    if (tool === 'revolve') {
      const hit = hitEntity(raw)
      if (rev.step === 'shape') {
        if (hit && !hit.construction && hit.type !== 'point') setSelected(sel => (sel.includes(hit.id) ? sel.filter(i => i !== hit.id) : [...sel, hit.id]))
        return
      }
      if (hit?.type === 'line' && !selected.includes(hit.id)) {
        setRevolveAxis({ a: hit.a, d: sub(hit.b, hit.a) }, tl("linea ({0}, {1}) → ({2}, {3})", fmt(hit.a[0]), fmt(hit.a[1]), fmt(hit.b[0]), fmt(hit.b[1])), hit.id)
      } else if (hit) setRev(r => ({ ...r, error: tl("L'asse non può far parte della forma da ruotare: clicca un'altra linea.") }))
      return
    }
    commitStep(snap.p)
  }
  const onPointerMove = (e: React.PointerEvent) => {
    if (panRef.current) {
      const p = panRef.current
      setView(v => ({ ...v, c: [p.c[0] - (e.clientX - p.x) / v.k, p.c[1] + (e.clientY - p.y) / v.k] }))
      return
    }
    if (view.k <= 0) return
    const raw = pointer(e)
    lastRaw.current = raw
    setShift(e.shiftKey)
    const snap = snapPoint(raw)
    setCursor(snap)
    if (patDrag) {
      const n = Math.max((patDrag === 'x' ? pat.nx : pat.ny) - 1, 1)
      let v = (patDrag === 'x' ? raw[0] - patC[0] : raw[1] - patC[1]) / n
      if (grid > 0) v = Math.round(v / grid) * grid
      v = Math.round(v * 100) / 100
      setPat(p => (patDrag === 'x' ? { ...p, dx: v } : { ...p, dy: v }))
    }
    if (marquee) setMarquee({ ...marquee, b: raw, moved: marquee.moved || dist(raw, marquee.a) * view.k > 3 })
    if (handleDrag) setHandleDrag({ ...handleDrag, p: snap.p })
    if (editDrag) {
      if (editDrag.kind === 'vertex') setEditDrag({ ...editDrag, to: snap.p })
      else {
        let d = sub(raw, editDrag.from)
        if (grid > 0) d = [Math.round(d[0] / grid) * grid, Math.round(d[1] / grid) * grid]
        setEditDrag({ ...editDrag, to: add(editDrag.from, d) })
      }
    }
    if (moveDrag) {
      let d = sub(raw, moveDrag.from)
      if (grid > 0) d = [Math.round(d[0] / grid) * grid, Math.round(d[1] / grid) * grid]
      setMoveDrag({ ...moveDrag, delta: d })
    }
  }
  const onPointerUp = (e: React.PointerEvent) => {
    if (panRef.current) { panRef.current = null; return }
    if (patDrag) {
      setPatDrag(null)
      try { (e.target as Element).releasePointerCapture(e.pointerId) } catch { /* not captured */ }
      return
    }
    if (editDrag || handleDrag || moveDrag) {
      if (dragSolution?.error) setWarning(dragSolution.error)
      else if (editPreview) commit(editPreview, editDrag?.id ?? handleDrag?.id ?? moveDrag?.ids[0])
      setEditDrag(null)
      setMoveDrag(null)
      setHandleDrag(null)
      try { (e.target as Element).releasePointerCapture(e.pointerId) } catch { /* not captured */ }
      return
    }
    if (marquee) {
      if (marquee.moved) {
        const rect = { min: [Math.min(marquee.a[0], marquee.b[0]), Math.min(marquee.a[1], marquee.b[1])] as P, max: [Math.max(marquee.a[0], marquee.b[0]), Math.max(marquee.a[1], marquee.b[1])] as P }
        const crossing = marquee.b[0] < marquee.a[0]
        const ids = entities.filter(x => (tool !== 'revolve' || (!x.construction && x.type !== 'point')) && entityInRect(x, rect, crossing)).map(x => x.id)
        setSelected(sel => [...new Set([...sel, ...ids])])
      } else {
        const hit = hitEntity(marquee.a)
        if (hit) setSelected(sel => (sel.includes(hit.id) ? sel.filter(i => i !== hit.id) : [...sel, hit.id]))
        else if (tool === 'select') {
          const region = smallestRegionAt(analysis.regions, marquee.a)
          if (region) setRegionSel(sel => (sel.includes(region.key) ? sel.filter(k => k !== region.key) : [...sel, region.key]))
        }
      }
      setMarquee(null)
      try { (e.target as Element).releasePointerCapture(e.pointerId) } catch { /* not captured */ }
      return
    }

  }

  useEffect(() => {
    const el = canvasRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const r = el.getBoundingClientRect()
      const sx = e.clientX - r.left, sy = e.clientY - r.top
      setView(v => {
        const k = Math.max(0.3, Math.min(200, v.k * Math.exp(-e.deltaY * 0.0015)))
        const before: P = [v.c[0] + (sx - size.w / 2) / v.k, v.c[1] - (sy - size.h / 2) / v.k]
        return { k, c: [before[0] - (sx - size.w / 2) / k, before[1] + (sy - size.h / 2) / k] }
      })
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [size])

  // ── Keyboard ──
  const deleteSelected = () => {
    if (!selected.length) return
    if (commit(entities.filter(e => !selected.includes(e.id)))) setSelected([])
  }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (search) return
      if (e.key === 'Shift') setShift(e.type === 'keydown')
      if (e.type !== 'keydown') return
      const el = e.target
      if (el instanceof Element && el.closest('input, textarea, select, [contenteditable="true"]')) return
      const mod = e.ctrlKey || e.metaKey
      const k = e.key.toLowerCase()
      e.stopPropagation()
      if ((mod && k === 'k') || k === '/') { e.preventDefault(); setSearch(true) }
      else if (mod && k === 'z' && !e.shiftKey) { e.preventDefault(); undo() }
      else if ((mod && k === 'y') || (mod && k === 'z' && e.shiftKey)) { e.preventDefault(); redo() }
      else if (mod && k === 'a' && tool !== 'extrude') { e.preventDefault(); setSelected(entities.map(x => x.id)) }
      else if (mod && k === 'd' && selected.length) { e.preventDefault(); applyTransform(true) }
      else if (e.key === 'Escape') {
        e.preventDefault()
        if (quickEdit) setQuickEdit(null)
        else if (offsetUi) setOffsetUi(null)
        else if (filletUi) setFilletUi(null)
        else if (draft.length) { setDraft([]); setDimText([]) }
        else if (selected.length || regionSel.length) { setSelected([]); setRegionSel([]) }
        else setTool('select')
      } else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); deleteSelected() }
      else if (e.key === 'Enter' && !(el instanceof HTMLButtonElement)) {
        if (tool === 'transform') applyTransform()
        else if (tool === 'extrude') applyExtrusion()
        else if (isRelation(tool)) applyRelation()
        else if (tool === 'revolve' && rev.step === 'shape' && selected.length) setRev(r => ({ ...r, step: 'axis', error: null }))
        else if (tool === 'curve' && modes.curve === 'spline' && draft.length) finishSpline(draft)
        else if (tool === 'line' && draft.length) setDraft([])
        else if (tool === 'pattern') applyPattern()
      }
      else if (e.key === 'Tab' && (pv?.labels.length || (selected.length === 1 && tool === 'select')) && !(el instanceof HTMLButtonElement)) {
        e.preventDefault()
        if (draft.length && pv && pv.labels.length) requestAnimationFrame(() => { const i = dimRefs.current[0]; if (i) { i.focus(); i.select() } })
        else if (selected.length === 1) openQuickEdit(selected[0])
      }
      else if (e.key === 'F8') { e.preventDefault(); setOrtho(o => !o) }
      else if (e.key === 'F9') { e.preventDefault(); setConstrained(c => !c) }
      else if (!mod && /^[0-9.,(+\-]$/.test(e.key) && draft.length && pv && pv.labels.length) {
        e.preventDefault()
        setDimText([e.key === ',' ? '.' : e.key])
        requestAnimationFrame(() => {
          const input = dimRefs.current[0]
          if (input) { input.focus(); input.setSelectionRange(input.value.length, input.value.length) }
        })
      } else if (!mod && k === 'f') fit()
      else if (!mod && k === 'q') setShowDims(v => !v)
      else if (!mod && e.key === '3' && !draft.length) onShow3d(!show3d)
      else if (!mod && TOOL_KEYS[k]) setTool(TOOL_KEYS[k])
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('keyup', onKey, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('keyup', onKey, true)
    }
  })

  // ── Drawing ──
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || view.k <= 0) return
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    if (canvas.width !== Math.round(size.w * dpr) || canvas.height !== Math.round(size.h * dpr)) {
      canvas.width = Math.round(size.w * dpr)
      canvas.height = Math.round(size.h * dpr)
    }
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, size.w, size.h)
    const k = view.k
    const S = toScreen
    const ents = editPreview ?? entities
    const an = previewAnalysis ?? analysis

    // Millimetre paper over the faded scene.
    ctx.fillStyle = 'rgba(250, 252, 255, 0.78)'
    ctx.fillRect(0, 0, size.w, size.h)
    const tl0 = toSketch(0, 0), br0 = toSketch(size.w, size.h)
    let base = grid || 1
    while (base * k < 8) base *= 2
    while (base * k > 28) base /= 2
    const drawGrid = (step: number, color: string, width: number) => {
      ctx.beginPath()
      ctx.strokeStyle = color
      ctx.lineWidth = width
      const x0 = Math.ceil(tl0[0] / step) * step
      const y0 = Math.ceil(br0[1] / step) * step
      for (let i = 0; i <= size.w / (step * k); i++) {
        const sx = Math.round(S([x0 + i * step, 0])[0]) + 0.5
        ctx.moveTo(sx, 0); ctx.lineTo(sx, size.h)
      }
      for (let i = 0; i <= size.h / (step * k); i++) {
        const sy = Math.round(S([0, y0 + i * step])[1]) + 0.5
        ctx.moveTo(0, sy); ctx.lineTo(size.w, sy)
      }
      ctx.stroke()
    }
    if (showGrid) {
      drawGrid(base, 'rgba(80, 120, 162, 0.11)', 1)
      drawGrid(base * 5, 'rgba(80, 120, 162, 0.21)', 1)
    }
    // Axes through the sketch origin.
    const o = S([0, 0])
    ctx.lineWidth = 1.5
    ctx.strokeStyle = 'rgba(239, 68, 68, 0.75)'
    ctx.beginPath(); ctx.moveTo(0, o[1]); ctx.lineTo(size.w, o[1]); ctx.stroke()
    ctx.strokeStyle = 'rgba(34, 160, 94, 0.75)'
    ctx.beginPath(); ctx.moveTo(o[0], 0); ctx.lineTo(o[0], size.h); ctx.stroke()

    // Scene edges on the plane.
    ctx.setLineDash([5, 4])
    ctx.strokeStyle = 'rgba(124, 58, 237, 0.7)'
    ctx.lineWidth = 1.2
    ctx.beginPath()
    for (const [a, b] of refs) { const sa = S(a), sb = S(b); ctx.moveTo(sa[0], sa[1]); ctx.lineTo(sb[0], sb[1]) }
    ctx.stroke()
    ctx.setLineDash([])

    // Closed profiles: faint fill; selected ones strong.
    const fillRegion = (r: Region, color: string) => {
      ctx.beginPath()
      for (const loop of [r.outer, ...r.holes]) loop.forEach((p, i) => { const s = S(p); if (i) ctx.lineTo(s[0], s[1]); else ctx.moveTo(s[0], s[1]) })
      ctx.closePath()
      ctx.fillStyle = color
      ctx.fill('evenodd')
    }
    const hoverRegion = (measuringProfile || tool === 'select' || tool === 'extrude') && cursor && !moveDrag ? smallestRegionAt(an.regions, lastRaw.current ?? cursor.p) : null
    for (const r of an.regions) {
      const sel = measured === r || regionSel.includes(r.key)
      if (showProfiles || sel || measuringProfile || tool === 'extrude') fillRegion(r, sel ? 'rgba(37, 99, 235, 0.32)' : r === hoverRegion ? 'rgba(37, 99, 235, 0.14)' : 'rgba(37, 99, 235, 0.06)')
    }

    const strokeEntity = (e: SketchEntity, color: string, width: number, dash: number[] = []) => {
      const { pts, closed } = tessellate(e)
      ctx.beginPath()
      pts.forEach((p, i) => { const s = S(p); if (i) ctx.lineTo(s[0], s[1]); else ctx.moveTo(s[0], s[1]) })
      if (closed) ctx.closePath()
      ctx.setLineDash(dash)
      ctx.strokeStyle = color
      ctx.lineWidth = width
      ctx.stroke()
      ctx.setLineDash([])
    }
    for (const e of ents) {
      const sel = selected.includes(e.id)
      const open = an.openEntityIds.has(e.id)
      strokeEntity(e, sel && tool === 'revolve' ? '#7c3aed' : sel ? '#2563eb' : e.relations?.fixed ? '#047857' : e.construction ? '#64748b' : open ? '#ea580c' : '#1e293b', sel ? (tool === 'revolve' ? 3.6 : 2.6) : 1.7, e.construction ? [9, 5] : [])
    }
    const label = (text: string, at: P, color = '#334155', bg = 'rgba(255,255,255,0.9)') => {
      ctx.font = '600 11px Inter, system-ui, sans-serif'
      const w = ctx.measureText(text).width + 8
      ctx.fillStyle = bg
      ctx.beginPath(); ctx.roundRect(at[0] - w / 2, at[1] - 9, w, 18, 6); ctx.fill()
      ctx.fillStyle = color
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
      ctx.fillText(text, at[0], at[1] + 0.5)
      return w
    }
    if (delta && measureEnd) {
      const a = S(draft[0]), b = S(measureEnd)
      ctx.strokeStyle = '#0f766e'
      ctx.lineWidth = 2
      ctx.beginPath(); ctx.moveTo(...a); ctx.lineTo(...b); ctx.stroke()
      ctx.setLineDash([4, 4])
      ctx.lineTo(b[0], a[1]); ctx.lineTo(...a); ctx.stroke()
      ctx.setLineDash([])
      label(`${fmt(len(delta), 3)} mm`, add(mul(add(a, b), 0.5), [0, -16]), '#0f766e')
    }
    if (tool === 'transform' && selection.length) {
      for (const e of transformPreview) strokeEntity(e, '#7c3aed', 2, [6, 4])
      const [x, y] = S(pivot ?? sourceCenter(selection))
      ctx.strokeStyle = '#7c3aed'
      ctx.beginPath(); ctx.moveTo(x - 7, y); ctx.lineTo(x + 7, y); ctx.moveTo(x, y - 7); ctx.lineTo(x, y + 7); ctx.stroke()
    }
    if (lastRaw.current && (isRelation(tool) || tool === 'extend' || tool === 'dimension' || tool === 'split')) {
      const hit = hitEntity(lastRaw.current)
      if (hit) {
        strokeEntity(hit, 'rgba(37,99,235,0.5)', 4)
        if (tool === 'extend') {
          const preview = extendLine(hit, lastRaw.current, [...entities, ...refEntities])
          if (preview) strokeEntity(preview, '#7c3aed', 2, [5, 3])
        }
      }
    }
    if (isRelation(tool)) {
      selection.forEach((e, i) => label(String(i + 1), add(S(sourceCenter([e])), [0, -22]), '#fff', '#2563eb'))
      if (proposal && !proposal.error && tool !== 'fixed') {
        proposal.entities.forEach((e, i) => { if (e !== entities[i]) strokeEntity(e, '#7c3aed', 2, [6, 4]) })
      }
    }
    if (highlight && (tool === 'select' || tool === 'dimension')) {
      const peer = ents.find(e => e.id === highlight)
      if (peer) strokeEntity(peer, '#7c3aed', 3)
    }
    // Vertex / control-point handles of the selected entity.
    if (tool === 'select' && selected.length === 1) {
      const shown = ents.find(x => x.id === selected[0])
      if (shown) {
        if (shown.type === 'bezier') {
          ctx.setLineDash([4, 3]); ctx.strokeStyle = 'rgba(37,99,235,0.6)'; ctx.lineWidth = 1
          for (const [i, j] of [[0, 1], [3, 2]]) { const a = S(shown.pts[i]), b = S(shown.pts[j]); ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke() }
          ctx.setLineDash([])
        }
        for (const h of handlesOf(shown)) {
          const sp = S(h.p)
          ctx.fillStyle = '#fff'; ctx.strokeStyle = '#2563eb'; ctx.lineWidth = 2
          ctx.beginPath()
          if (shown.type === 'bezier' && (h.key === '1' || h.key === '2')) ctx.arc(sp[0], sp[1], 4.5, 0, Math.PI * 2)
          else ctx.rect(sp[0] - 4.5, sp[1] - 4.5, 9, 9)
          ctx.fill(); ctx.stroke()
        }
      }
    }
    // Parametric editing hover: the vertex or edge that a drag will change.
    if (tool === 'select' && !editDrag && !moveDrag && !marquee && lastRaw.current) {
      const v = vertexAt(lastRaw.current)
      if (v) {
        const sp = S(v)
        ctx.beginPath(); ctx.arc(sp[0], sp[1], 6, 0, Math.PI * 2); ctx.fillStyle = 'rgba(37,99,235,0.18)'; ctx.fill()
        ctx.strokeStyle = '#2563eb'; ctx.lineWidth = 2; ctx.stroke()
      } else {
        const hit = hitEntity(lastRaw.current)
        if (hit && !(selected.length > 1 && selected.includes(hit.id))) strokeEntity(hit, 'rgba(37,99,235,0.45)', 5)
      }
    }
    if (editDrag?.kind === 'vertex') {
      const sp = S(editDrag.to)
      ctx.beginPath(); ctx.arc(sp[0], sp[1], 6, 0, Math.PI * 2); ctx.fillStyle = '#2563eb'; ctx.fill()
    }
    // Construction points.
    for (const e of ents) {
      if (e.type !== 'point') continue
      const sp = S(e.p), sel = selected.includes(e.id)
      ctx.strokeStyle = sel ? '#2563eb' : '#0d9488'; ctx.lineWidth = 2
      ctx.beginPath(); ctx.moveTo(sp[0] - 5, sp[1]); ctx.lineTo(sp[0] + 5, sp[1]); ctx.moveTo(sp[0], sp[1] - 5); ctx.lineTo(sp[0], sp[1] + 5); ctx.stroke()
      ctx.beginPath(); ctx.arc(sp[0], sp[1], 2.4, 0, Math.PI * 2); ctx.fillStyle = sel ? '#2563eb' : '#0d9488'; ctx.fill()
    }
    if (tool === 'trim' && lastRaw.current) {
      const hit = hitEntity(lastRaw.current)
      const r = hit ? trimEntity(entities, hit.id, lastRaw.current) : null
      if (r && r.removed.length) {
        ctx.beginPath()
        r.removed.forEach((p, i) => { const sp = S(p); if (i) ctx.lineTo(sp[0], sp[1]); else ctx.moveTo(sp[0], sp[1]) })
        ctx.strokeStyle = '#dc2626'; ctx.lineWidth = 4.5; ctx.lineCap = 'round'; ctx.stroke(); ctx.lineCap = 'butt'
      }
    }
    if ((tool === 'fillet' || tool === 'chamfer')) {
      const corner = filletUi ? filletUi.at : lastRaw.current ? nearestCorner(lastRaw.current) : null
      if (corner) { const sp = S(corner); ctx.beginPath(); ctx.arc(sp[0], sp[1], 8, 0, Math.PI * 2); ctx.strokeStyle = '#ea580c'; ctx.lineWidth = 2; ctx.stroke() }
      if (filletPreview) for (const e of filletPreview.entities) if (!entities.includes(e) && (e.type === 'arc' || tool === 'chamfer')) strokeEntity(e, '#7c3aed', 3)
    }
    if (tool === 'mid') {
      ctx.fillStyle = 'rgba(13, 148, 136, 0.9)'
      for (const e of entities) for (const kp of keyPoints(e)) {
        if (kp.kind !== 'mid') continue
        const sp = S(kp.p)
        ctx.beginPath(); ctx.moveTo(sp[0], sp[1] - 5); ctx.lineTo(sp[0] + 5, sp[1] + 4); ctx.lineTo(sp[0] - 5, sp[1] + 4); ctx.closePath(); ctx.fill()
      }
      if (draft.length === 1 && cursor) {
        const a = S(draft[0]), b = S(cursor.p), m = S(mul(add(draft[0], cursor.p), 0.5))
        ctx.setLineDash([5, 4]); ctx.strokeStyle = '#0d9488'; ctx.lineWidth = 1.5
        ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke(); ctx.setLineDash([])
        ctx.beginPath(); ctx.arc(m[0], m[1], 5, 0, Math.PI * 2); ctx.fillStyle = '#0d9488'; ctx.fill()
        label(fmt(dist(draft[0], cursor.p) / 2), [m[0], m[1] - 16], '#0f766e')
      }
    }

    // Free ends: where a profile does not close.
    for (const p of an.openPoints) {
      const s = S(p)
      ctx.beginPath(); ctx.arc(s[0], s[1], 4, 0, Math.PI * 2)
      ctx.fillStyle = '#dc2626'; ctx.fill()
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5; ctx.stroke()
    }

    // Dimensions.
    dimensionLabels.current = []
    const dimsOf = (e: SketchEntity, color?: string) => {
      const dimension = (text: string, at: P, index = 0) => {
        const width = label(text, at, color)
        dimensionLabels.current.push({ id: e.id, index, at, width })
      }
      switch (e.type) {
        case 'line': {
          const a = S(e.a), b = S(e.b)
          if (dist(a, b) < 36) return
          const n = norm([-(b[1] - a[1]), b[0] - a[0]])
          dimension(fmt(dist(e.a, e.b)), add(mul(add(a, b), 0.5), mul(n, 13)))
          return
        }
        case 'rect': {
          const c = rectCorners(e.a, e.b).map(S)
          if (Math.abs(c[1][0] - c[0][0]) > 36) dimension(fmt(Math.abs(e.b[0] - e.a[0])), [(c[0][0] + c[1][0]) / 2, c[0][1] + 13])
          if (Math.abs(c[2][1] - c[1][1]) > 30) dimension(fmt(Math.abs(e.b[1] - e.a[1])), [c[1][0] + 8 + ctx.measureText(fmt(Math.abs(e.b[1] - e.a[1]))).width / 2, (c[1][1] + c[2][1]) / 2], 1)
          return
        }
        case 'circle': if (e.r * k > 14) dimension(`Ø ${fmt(e.r * 2)}`, S(e.c)); return
        case 'arc': if (e.r * k > 14) dimension(`R ${fmt(e.r)}`, S(polar(e.c, e.r * 0.6, e.a0 + arcSweep(e.a0, e.a1) / 2))); return
        case 'ellipse': if (Math.min(e.rx, e.ry) * k > 14) dimension(`${fmt(e.rx * 2)} × ${fmt(e.ry * 2)}`, S(e.c)); return
        case 'polygon': if (e.r * k > 18) dimension(`${e.n} · R ${fmt(e.r)}`, S(e.c)); return
        default:
      }
    }
    if (showDims) for (const e of ents) dimsOf(e, e.relations?.formulas ? '#6d28d9' : undefined)

    // Display the dimensional links of the selection only, so other profiles stay legible.
    if (showDims && selected.length && (tool === 'select' || tool === 'dimension')) {
      for (const link of links) {
        if (link.value == null || !link.source || !(selected.includes(link.owner) || selected.includes(link.source))) continue
        const first = ents.find(e => e.id === link.source), second = ents.find(e => e.id === link.owner)
        if (!first || !second) continue
        const color = '#6d28d9'
        ctx.strokeStyle = color; ctx.lineWidth = 1.4
        if (link.kind === 'spacing' && 'c' in first && 'c' in second) {
          const a = S(first.c), b = S(second.c)
          const u = norm(sub(b, a)), offset = mul([-u[1], u[0]], 32)
          const p = add(a, offset), q = add(b, offset)
          ctx.setLineDash([3, 3])
          ctx.beginPath(); ctx.moveTo(...a); ctx.lineTo(...p); ctx.moveTo(...b); ctx.lineTo(...q); ctx.stroke()
          ctx.setLineDash([])
          ctx.beginPath(); ctx.moveTo(...p); ctx.lineTo(...q); ctx.stroke()
          for (const point of [p, q]) {
            ctx.beginPath(); ctx.arc(...point, 3, 0, Math.PI * 2); ctx.fillStyle = color; ctx.fill()
          }
          label(fmt(link.value) + ' mm', mul(add(p, q), 0.5), color)
        } else if (link.kind === 'angle' && first.type === 'line' && second.type === 'line') {
          const a = S(second.a)
          const start = Math.atan2(first.a[1] - first.b[1], first.b[0] - first.a[0])
          const end = start - link.value * DEG
          ctx.setLineDash([3, 3])
          ctx.beginPath(); ctx.moveTo(...polar(a, 45, start)); ctx.lineTo(...a); ctx.lineTo(...polar(a, 45, end)); ctx.stroke()
          ctx.setLineDash([])
          ctx.beginPath(); ctx.arc(...a, 31, start, end, link.value > 0); ctx.stroke()
          label(fmt(link.value) + '°', polar(a, 51, (start + end) / 2), color)
        }
      }
    }

    // Offset preview.
    if (offsetUi) {
      for (const e of offsetPreview) strokeEntity(e, '#7c3aed', 2, [6, 4])
      for (const id of offsetUi.ids) { const e = entities.find(x => x.id === id); if (e) strokeEntity(e, '#7c3aed', 2.6) }
    }

    // Mirror preview and revolve axis.
    if (tool === 'mirror' && lastRaw.current && cursor) {
      const cand = mirrorAxisAt(lastRaw.current, cursor)
      if (cand) {
        const src = (selected.length ? entities.filter(x => selected.includes(x.id)) : entities).filter(x => x.id !== cand.axisId)
        for (const x of src) strokeEntity(mirrorEntity(x, cand.axis, 'ghost'), '#7c3aed', 2, [6, 4])
        if (cand.axis.kind === 'line') {
          const a = S(add(cand.axis.a, mul(norm(cand.axis.d), -1e4))), b = S(add(cand.axis.a, mul(norm(cand.axis.d), 1e4)))
          ctx.setLineDash([9, 5]); ctx.strokeStyle = '#7c3aed'; ctx.lineWidth = 1.5
          ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke(); ctx.setLineDash([])
        } else {
          const c = S(cand.axis.p); ctx.beginPath(); ctx.arc(c[0], c[1], 8, 0, Math.PI * 2); ctx.strokeStyle = '#7c3aed'; ctx.lineWidth = 2; ctx.stroke()
        }
      }
    }
    if (tool === 'pattern' && patSrc.length) {
      for (const e of patCopies) strokeEntity(e, '#7c3aed', 2, [6, 4])
      for (const e of patSrc) strokeEntity(e, '#7c3aed', 2.6)
      // A real grip: white disc with violet rim and a double chevron; grows and fills violet under the pointer.
      const grip = (from: P, at: P, axis: 'x' | 'y', label: string, active: boolean) => {
        const a = S(from), b = S(at)
        ctx.setLineDash([]); ctx.strokeStyle = '#7c3aed'; ctx.lineWidth = 2
        ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke()
        ctx.fillStyle = '#7c3aed'; ctx.beginPath(); ctx.arc(a[0], a[1], 3.5, 0, Math.PI * 2); ctx.fill()
        const r = active ? 17 : 14
        ctx.save()
        ctx.shadowColor = 'rgba(76, 29, 149, 0.45)'; ctx.shadowBlur = active ? 14 : 8; ctx.shadowOffsetY = 2
        ctx.beginPath(); ctx.arc(b[0], b[1], r, 0, Math.PI * 2)
        ctx.fillStyle = active ? '#7c3aed' : '#ffffff'; ctx.fill()
        ctx.restore()
        ctx.lineWidth = 2.5; ctx.strokeStyle = '#7c3aed'; ctx.beginPath(); ctx.arc(b[0], b[1], r, 0, Math.PI * 2); ctx.stroke()
        ctx.strokeStyle = active ? '#ffffff' : '#7c3aed'; ctx.lineWidth = 2.4; ctx.lineCap = 'round'; ctx.lineJoin = 'round'
        const [ux, uy] = axis === 'x' ? [1, 0] : [0, -1]
        for (const sgn of [-1, 1]) {
          const tip: P = [b[0] + sgn * ux * 8, b[1] + sgn * uy * 8]
          const base: P = [b[0] + sgn * ux * 3.5, b[1] + sgn * uy * 3.5]
          ctx.beginPath()
          ctx.moveTo(base[0] - uy * 5, base[1] + ux * 5); ctx.lineTo(tip[0], tip[1]); ctx.lineTo(base[0] + uy * 5, base[1] - ux * 5)
          ctx.stroke()
        }
        // Value pill.
        ctx.font = '700 11px sans-serif'
        const w = ctx.measureText(label).width + 14
        const lx = b[0] + (axis === 'x' ? -w / 2 : r + 6), ly = b[1] + (axis === 'x' ? -r - 26 : -10)
        ctx.fillStyle = '#4c1d95'; ctx.beginPath(); ctx.roundRect(lx, ly, w, 20, 10); ctx.fill()
        ctx.fillStyle = '#ffffff'; ctx.textBaseline = 'middle'; ctx.fillText(label, lx + 7, ly + 10); ctx.textBaseline = 'alphabetic'
      }
      if (pat.mode === 'rect') {
        const h = patHandles()
        const over = patDrag ?? (lastRaw.current ? patHandleAt(lastRaw.current) : null)
        grip(patC, h.x, 'x', `${fmt(patDx)} mm`, over === 'x')
        grip(patC, h.y, 'y', `${fmt(patDy)} mm`, over === 'y')
      } else {
        // Candidate centres: every vertex / centre of the shape to duplicate, the pointed one lit up.
        const hot = lastRaw.current ? patCandidateAt(lastRaw.current) : null
        for (const q of patCandidates) {
          const c = S(q); const isHot = hot === q
          ctx.setLineDash([]); ctx.beginPath(); ctx.arc(c[0], c[1], isHot ? 10 : 7, 0, Math.PI * 2)
          ctx.fillStyle = isHot ? 'rgba(124, 58, 237, 0.85)' : 'rgba(255,255,255,0.9)'; ctx.fill()
          ctx.strokeStyle = '#7c3aed'; ctx.lineWidth = 2.2; ctx.stroke()
        }
        if (pat.centre) {
          const c = S(pat.centre)
          ctx.setLineDash([]); ctx.strokeStyle = '#4c1d95'; ctx.lineWidth = 2.4
          ctx.beginPath(); ctx.arc(c[0], c[1], 9, 0, Math.PI * 2); ctx.moveTo(c[0] - 15, c[1]); ctx.lineTo(c[0] + 15, c[1]); ctx.moveTo(c[0], c[1] - 15); ctx.lineTo(c[0], c[1] + 15); ctx.stroke()
          ctx.fillStyle = '#4c1d95'; ctx.beginPath(); ctx.arc(c[0], c[1], 3, 0, Math.PI * 2); ctx.fill()
        }
      }
    }
    if (tool === 'revolve') {
      // The exact shape that will rotate: picked closed shapes, plus open curves closed against the axis (dashed).
      if (revProfile) {
        for (const r of revProfile.regions) fillRegion(r, 'rgba(124, 58, 237, 0.22)')
        ctx.setLineDash([6, 4]); ctx.strokeStyle = '#7c3aed'; ctx.lineWidth = 2
        for (const [p, q] of revProfile.closing) { const a = S(p), b = S(q); ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke() }
        ctx.setLineDash([])
      }
      if (rev.axis) {
        const a = S(add(rev.axis.a, mul(norm(rev.axis.d), -1e4))), b = S(add(rev.axis.a, mul(norm(rev.axis.d), 1e4)))
        ctx.setLineDash([14, 5, 3, 5]); ctx.strokeStyle = '#ea580c'; ctx.lineWidth = 2.4
        ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke(); ctx.setLineDash([])
        const mid = S(add(rev.axis.a, mul(rev.axis.d, 0.5)))
        label(tl("ASSE"), [mid[0] + 22, mid[1] - 14], '#c2410c', 'rgba(255,237,213,0.95)')
      }
      if (lastRaw.current) {
        const hit = hitEntity(lastRaw.current)
        const ok = rev.step === 'shape' ? hit && hit.type !== 'point' : hit?.type === 'line' && !selected.includes(hit.id)
        if (hit && ok) strokeEntity(hit, rev.step === 'shape' ? '#7c3aed' : '#ea580c', 4)
      }
    }
    if (marquee?.moved) {
      const a = S(marquee.a), b = S(marquee.b)
      const crossing = marquee.b[0] < marquee.a[0]
      ctx.setLineDash([6, 4]); ctx.lineWidth = 1.5
      ctx.strokeStyle = crossing ? '#16a34a' : '#2563eb'; ctx.fillStyle = crossing ? 'rgba(22,163,74,0.12)' : 'rgba(37,99,235,0.12)'
      ctx.fillRect(Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]))
      ctx.strokeRect(Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]))
      ctx.setLineDash([])
    }

    // Shape being drawn.
    if (pv) {
      if (pv.guides) {
        ctx.setLineDash([3, 3]); ctx.strokeStyle = 'rgba(37,99,235,0.5)'; ctx.lineWidth = 1
        for (const [p, q] of pv.guides) { const sa = S(p), sb = S(q); ctx.beginPath(); ctx.moveTo(sa[0], sa[1]); ctx.lineTo(sb[0], sb[1]); ctx.stroke() }
        ctx.setLineDash([])
      }
      for (const e of pv.ents) strokeEntity(e, '#2563eb', 2, [7, 4])
    }
    for (const [i, p] of draft.entries()) {
      const sp = S(p)
      ctx.fillStyle = '#2563eb'
      if (tool === 'curve' && modes.curve !== 'spline' && ((modes.curve === 'bezier3' && (i === 1 || i === 2)) || (modes.curve === 'bezier2' && i === 1))) {
        ctx.beginPath(); ctx.arc(sp[0], sp[1], 4, 0, Math.PI * 2); ctx.fill()
      } else ctx.fillRect(sp[0] - 3, sp[1] - 3, 6, 6)
    }

    // Constrained mode: suggested anchors and the vertices that produced the inference.
    if (constrained && cursor && tool !== 'select' && cursor.suggest) {
      ctx.lineWidth = 1.4; ctx.strokeStyle = 'rgba(234, 88, 12, 0.75)'
      for (const p of cursor.suggest) { const sp = S(p); ctx.beginPath(); ctx.arc(sp[0], sp[1], 4, 0, Math.PI * 2); ctx.stroke() }
    }
    if (cursor?.sources) {
      ctx.fillStyle = 'rgba(234, 88, 12, 0.9)'
      for (const p of cursor.sources) { const sp = S(p); ctx.beginPath(); ctx.arc(sp[0], sp[1], 3, 0, Math.PI * 2); ctx.fill() }
    }

    // Snap guides and marker.
    if (cursor && tool !== 'select') {
      ctx.setLineDash([4, 4]); ctx.strokeStyle = 'rgba(234, 88, 12, 0.8)'; ctx.lineWidth = 1
      for (const [a, b] of cursor.guides) { const sa = S(a), sb = S(b); ctx.beginPath(); ctx.moveTo(sa[0], sa[1]); ctx.lineTo(sb[0], sb[1]); ctx.stroke() }
      ctx.setLineDash([])
      const s = S(cursor.p)
      ctx.strokeStyle = '#ea580c'; ctx.fillStyle = 'rgba(234, 88, 12, 0.18)'; ctx.lineWidth = 1.8
      ctx.beginPath()
      switch (cursor.kind) {
        case 'end': case 'reference': ctx.rect(s[0] - 5, s[1] - 5, 10, 10); break
        case 'mid': ctx.moveTo(s[0], s[1] - 6); ctx.lineTo(s[0] + 6, s[1] + 5); ctx.lineTo(s[0] - 6, s[1] + 5); ctx.closePath(); break
        case 'center': case 'origin': ctx.arc(s[0], s[1], 6, 0, Math.PI * 2); ctx.moveTo(s[0] - 3, s[1]); ctx.lineTo(s[0] + 3, s[1]); ctx.moveTo(s[0], s[1] - 3); ctx.lineTo(s[0], s[1] + 3); break
        case 'quadrant': ctx.moveTo(s[0], s[1] - 6); ctx.lineTo(s[0] + 6, s[1]); ctx.lineTo(s[0], s[1] + 6); ctx.lineTo(s[0] - 6, s[1]); ctx.closePath(); break
        case 'intersection': ctx.moveTo(s[0] - 5, s[1] - 5); ctx.lineTo(s[0] + 5, s[1] + 5); ctx.moveTo(s[0] + 5, s[1] - 5); ctx.lineTo(s[0] - 5, s[1] + 5); break
        case 'curve': ctx.arc(s[0], s[1], 4, 0, Math.PI * 2); break
        default: ctx.moveTo(s[0] - 6, s[1]); ctx.lineTo(s[0] + 6, s[1]); ctx.moveTo(s[0], s[1] - 6); ctx.lineTo(s[0], s[1] + 6)
      }
      if (cursor.kind !== 'intersection' && cursor.kind !== 'grid' && cursor.kind !== 'free' && cursor.kind !== 'axis') ctx.fill()
      ctx.stroke()
    }
  })

  // ── Inspector ──
  const single = selected.length === 1 ? entities.find(e => e.id === selected[0]) ?? null : null
  const related = single ? links.filter(l => l.owner === single.id || l.source === single.id) : []
  const updateEntity = (id: string, fn: (e: SketchEntity) => SketchEntity) => {
    const current = entities.find(e => e.id === id)
    if (!current) return
    const next = fn(current)
    if (next !== current) {
      if (current.relations?.formulas) {
        const before = quickFields(current), after = quickFields(next)
        const keys = current.type === 'rect' || current.type === 'ellipse' ? ['width', 'height'] as const : ['size'] as const
        if (keys.some((k, i) => current.relations?.formulas?.[k]?.trim() && Math.abs(before[i].value - after[i].value) > 1e-8)) {
          setWarning(tl("Modifica la formula in Quote parametriche per cambiare questa misura."))
          return
        }
      }
      commit(replaceStroke(entities, current, next), id)
    }
  }

  const updateOperation = (id: string, op: SketchOperation) => {
    const next = editSketchOperation(entities, id, op, boundary)
    setOperationError(next ? null : id)
    if (next) commit(next)
  }

  const projectRefs = () => {
    const existing = entities.filter((e): e is Extract<SketchEntity, { type: 'line' }> => e.type === 'line')
    const fresh = refs
      .filter(([a, b]) => dist(a, b) > 1e-4 && !existing.some(l => (same(l.a, a) && same(l.b, b)) || (same(l.a, b) && same(l.b, a))))
      .map(([a, b]): SketchEntity => ({ id: uid('e'), type: 'line', a, b }))
    if (fresh.length) commit([...entities, ...fresh])
  }

  const modeHint = modeTool ? MODE_OPTIONS[modeTool].find(o => o.id === modes[modeTool])?.hint ?? '' : ''
  const stepInfo = isDrawTool && typeof need === 'number' ? ` (${Math.min(draft.length + 1, need)}/${need})` : ''
  const hint = (() => {
    if (offsetUi) return tl("Offset: scrivi la distanza (positiva = verso l'esterno) e premi Invio")
    switch (tool) {
      case 'select': return tl("Trascina un lato o un vertice per modificarlo. Usa Maiusc per aggiungere tratti e doppio clic per le quote.")
      case 'point': return tl("Posiziona un punto di riferimento.")
      case 'dimension': return tl("Clicca su una quota o su un tratto e digita la misura. Premi Invio per confermare.")
      case 'measure': return measuringProfile ? tl("Scegli un profilo chiuso. Il perimetro comprende anche i bordi dei fori.") : draft.length === 2 ? tl("Scegli un nuovo punto per ripetere la misura.") : draft.length ? tl("Indica il secondo punto.") : tl("Indica il primo punto da misurare.")
      case 'extend': return tl("Clicca una linea vicino all’estremo da prolungare fino al primo bordo.")
      case 'split': return tl("Dividi alle intersezioni o nel punto cliccato. Rettangoli e poligoni si separano in lati.")
      case 'chamfer': return tl("Clicca un angolo e indica la distanza da togliere su entrambi i lati.")
      case 'transform': return selected.length ? tl("Clicca per impostare il centro di rotazione e scala. Maiusc aggiunge o rimuove tratti.") : tl("Scegli il tratto o il profilo da trasformare.")
      case 'horizontal': case 'vertical': return tl("Scegli una linea. L’inizio resta fermo e la lunghezza si conserva.")
      case 'fixed': return tl("Seleziona un tratto per bloccarlo o renderlo di nuovo modificabile.")
      case 'coincident': return tl("Scegli due linee per unire gli estremi più vicini. La seconda linea si sposta.")
      case 'collinear': return tl("Scegli una linea di riferimento, poi la linea da spostare sul suo prolungamento.")
      case 'parallel': case 'perpendicular': return tl("Scegli la linea di riferimento, poi la linea da orientare.")
      case 'angle': return tl("Scegli due linee. L’angolo va dalla prima alla seconda in senso antiorario.")
      case 'spacing': return tl("Scegli due cerchi, archi, ellissi o poligoni e imposta la distanza tra i centri.")
      case 'equal': return tl("Scegli due linee per uguagliare la lunghezza o due cerchi o archi per il raggio.")
      case 'concentric': return tl("Scegli prima il centro di riferimento, poi la forma da allineare.")
      case 'tangent': return tl("Scegli una linea o un cerchio, poi il cerchio da portare a contatto.")
      case 'extrude': return tl("Clicca dentro i profili da estrudere. Un secondo clic li esclude.")
      case 'line': return draft.length ? tl("Clic per il punto successivo · digita la lunghezza (Tab = angolo) · Shift = 15° · clic sul primo punto per chiudere · doppio clic/Esc termina") : tl("Clic per il primo punto della linea")
      case 'rect': case 'circle': case 'arc': case 'slot': case 'ellipse': case 'polygon': return `${modeHint}${stepInfo}${pv?.labels.length ? tl(" · digita le quote") : ''}`
      case 'curve': return `${modeHint}${stepInfo}`
      case 'offset': return tl("Clic su un tratto o dentro un profilo da copiare a distanza")
      case 'trim': return tl("Passa su un tratto: la parte rossa tra le intersezioni viene eliminata con un clic (senza intersezioni sparisce tutto il tratto)")
      case 'fillet': return filletUi ? tl("Scrivi il raggio e premi Invio · «Tutti gli angoli» raccorda l'intero contorno") : tl("Clic su un angolo tra due linee (rettangoli e poligoni inclusi) per arrotondarlo")
      case 'mid': return draft.length ? tl("Clic sul secondo punto: aggiungo il punto medio tra i due") : tl("Clic su un tratto per segnare il suo punto medio, oppure su due punti per trovare quello in mezzo")
      case 'mirror': return tl("Clic su una linea (asse di simmetria) o su un punto (simmetria centrale) · prima seleziona i tratti da specchiare, altrimenti vale tutto lo sketch")
      case 'pattern': return !selected.length ? tl("Scegli un profilo o un tratto da ripetere.") : pat.mode === 'rect' ? tl("Trascina le due frecce per distribuire le copie (verso destra/sinistra, alto/basso) o scrivi il passo nel pannello · Invio = applica") : pat.centre ? tl("Cambia il numero di copie o clicca un altro punto per spostare il centro · Invio = applica") : tl("Clicca il vertice (o il punto) attorno a cui ruotare le copie")
      case 'revolve': return rev.step === 'shape' ? tl("Passo 1: seleziona i segmenti e le curve da ruotare (clic, oppure Shift + trascina) · Invio = avanti") : rev.axis ? tl("Passo 3: regola l'angolo e premi «Rivoluziona»") : tl("Passo 2: clicca la linea che farà da asse di rotazione")
    }
  })()

  // Floating dimension inputs next to the shape being drawn.
  const dimAnchor = pv && cursor ? toScreen(cursor.p) : null
  const offsetAnchor = offsetUi ? toScreen(offsetUi.at) : null

  const sectionTitle = (text: string) => <p className="text-xs font-semibold">{text}</p>
  const toggle = (label: string, value: boolean, update: (v: boolean) => void, key?: string) => (
    <label className="flex min-h-7 cursor-pointer items-center gap-2 text-xs">
      <input type="checkbox" checked={value} onChange={e => update(e.target.checked)} />
      {label}{key && <kbd className="ml-auto text-[11px] text-[var(--text-secondary)]">{key}</kbd>}
    </label>
  )
  const showSelection = tool === 'select' || tool === 'dimension'
  const panel = (
    <div ref={panelRef} className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3 text-xs text-[var(--text-primary)]">
      <section key={tool} className="ds-well space-y-2 rounded-2xl p-3">
        <h3 className="flex items-center gap-2 text-sm font-semibold [&_svg]:h-5 [&_svg]:w-5">{icons[tool]}{labels[tool]}</h3>
        <p className="leading-5 text-[var(--text-secondary)]">{hint}</p>
        {modeTool && (
          <Select aria-label={tl("Metodo di disegno")} density="compact" className="text-xs" value={modes[modeTool]}
            onChange={e => { setModes({ ...modes, [modeTool]: e.target.value }); setTool(tool) }}>
            {MODE_OPTIONS[modeTool].map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
          </Select>
        )}
        {tool === 'polygon' && <Num label={tl("Lati del poligono")} value={sides} suffix="" step={1} min={3} max={64} onCommit={v => setSides(Math.round(v))} />}
        {isDrawTool && toggle(tl("Geometria di costruzione"), construction, setConstruction)}
        {isDrawTool && construction && <p className="text-[11px] text-[var(--text-secondary)]">{tl("I tratti tratteggiati servono da riferimento e non generano profili.")}</p>}
        {tool === 'measure' && (
          <Select aria-label={tl("Tipo di misura")} density="compact" className="text-xs" value={measureMode}
            onChange={e => { setMeasureMode(e.target.value); clearPending() }}>
            <option value="distance">{tl("Distanza tra due punti")}</option>
            <option value="profile">{tl("Area e perimetro")}</option>
          </Select>
        )}
        {measured && <div className="space-y-1 tabular-nums">
          <p className="text-base font-semibold">{tl("Area")} ≈ {fmt(measured.area, 2)} mm²</p>
          <p>{tl("Perimetro")} ≈ {fmt(regionPerimeter(measured), 2)} mm</p>
          <p>{tl("Fori")} · {measured.holes.length}</p>
        </div>}
        {delta && <div className="space-y-1 tabular-nums">
          <p className="text-base font-semibold">{fmt(len(delta), 3)} mm</p>
          <p>ΔX {fmt(delta[0])} mm · ΔY {fmt(delta[1])} mm</p>
          <p>{tl("Angolo")} {fmt(Math.atan2(delta[1], delta[0]) / DEG)}°</p>
        </div>}
        {isRelation(tool) && <>
          <p>{tl("Tratti selezionati · {0}", selected.length)}</p>
          {tool === 'angle' && <Num label={tl("Angolo tra le linee")} suffix="°" value={angle} step={5} min={-360} max={360} onCommit={setAngle} />}
          {tool === 'spacing' && <Num label={tl("Distanza tra i centri")} value={spacing} min={0.001} onCommit={setSpacing} />}
          {proposal?.error && <p role="alert" className="text-[11px] text-[var(--text-secondary)]">{proposal.error}</p>}
          {!relationTarget && selection.length >= (['horizontal', 'vertical', 'fixed'].includes(tool) ? 1 : 2) &&
            <p role="alert" className="text-[11px] text-[var(--text-secondary)]">{tl("Selezione incompatibile. Controlla il tipo di geometria e i vincoli già presenti. Clicca nel vuoto per ricominciare.")}</p>}
          <Button type="button" density="compact" tone="accent" surface="solid" fullWidth disabled={!relationTarget || !!proposal?.error} onClick={applyRelation}>
            <Check /> {tool === 'fixed' ? selection[0]?.relations?.fixed ? tl("Libera") : tl("Fissa") : tl("Applica vincolo")}
          </Button>
        </>}
        {tool === 'transform' && selection.length > 0 && <>
          <div className="grid grid-cols-2 gap-2">
            <Num label={tl("Sposta X")} value={change.dx} onCommit={dx => setChange({ ...change, dx })} />
            <Num label={tl("Sposta Y")} value={change.dy} onCommit={dy => setChange({ ...change, dy })} />
            <Num label={tl("Rotazione")} suffix="°" step={1} value={change.angle} onCommit={angle => setChange({ ...change, angle })} />
            <Num label={tl("Scala")} suffix="×" step={0.1} min={0.001} value={change.scale} onCommit={scale => setChange({ ...change, scale })} />
          </div>
          {pivot && <Button type="button" density="compact" surface="ghost" onClick={() => setPivot(null)}>{tl("Ripristina centro")}</Button>}
          {toggle(tl("Crea copia indipendente"), copy, setCopy)}
          <Button type="button" tone="accent" surface="solid" density="compact" fullWidth onClick={() => applyTransform()}><Check />{tl("Applica")}</Button>
        </>}
        {tool === 'extrude' && <>
          <div className="flex items-center justify-between">
            {tl("Profili selezionati · {0}", regionSel.length)}
            <Button type="button" density="compact" surface="ghost" onClick={() => setRegionSel(analysis.regions.map(r => r.key))}>{tl("Tutti")}</Button>
          </div>
          <Num label={symmetric ? tl("Distanza per lato") : tl("Distanza")} value={depth} onCommit={setDepth} />
          {toggle(tl("Simmetrica"), symmetric, setSymmetric)}
          <p className="text-[11px] text-[var(--text-secondary)]">{tl("Una distanza negativa o simmetrica scava i corpi attraversati.")}</p>
          <Button type="button" tone="accent" surface="solid" density="compact" fullWidth disabled={!extrusion} onClick={applyExtrusion}><Check />{tl("Conferma estrusione")}</Button>
        </>}
        {showSelection && selection.length > 0 && <>
          {toggle(tl("Geometria di costruzione"), selection.every(x => x.construction), value =>
            commit(entities.map(x => selected.includes(x.id) ? { ...x, construction: value } : x)))}
          {single && related.length > 0 && (
            <div className="space-y-1">
              <p className="font-semibold">{tl("Vincoli attivi · {0}", related.length)}</p>
              {related.map(link => {
                const peer = link.owner === single.id ? link.source : link.owner
                const remove = tl("Rimuovi vincolo {0}", labels[link.kind])
                return <div key={link.owner + link.kind} onMouseEnter={() => setHighlight(peer)} onMouseLeave={() => setHighlight(undefined)}>
                  <div className="flex items-center gap-1">
                    <Button type="button" density="compact" tone="neutral" surface="ghost" className="min-w-0 flex-1 justify-start px-1 text-[11px]"
                      title={peer ? tl("Seleziona la geometria collegata") : labels[link.kind]} disabled={!peer}
                      onClick={() => { if (peer) { setHighlight(undefined); setSelected([peer]) } }}>
                      {icons[link.kind]}{labels[link.kind]}{peer && <span className="ml-auto">↗</span>}
                    </Button>
                    <IconButton type="button" size="sm" tone="neutral" surface="ghost" title={remove} aria-label={remove}
                      onClick={() => { setHighlight(undefined); commit(removeLinks(entities, [link])) }}><Trash2 /></IconButton>
                  </div>
                  {link.value != null && <Num label={link.kind === 'angle' ? tl("Angolo tra le linee") : tl("Distanza tra i centri")}
                    value={link.value} suffix={link.kind === 'angle' ? '°' : 'mm'} min={link.kind === 'angle' ? -360 : 0.001}
                    max={link.kind === 'angle' ? 360 : undefined} onCommit={v => changeLink(link, v)} />}
                </div>
              })}
              <Button type="button" density="compact" surface="soft" onClick={() => { setHighlight(undefined); commit(removeLinks(entities, related)) }}>{tl("Rimuovi vincoli")}</Button>
            </div>
          )}
        </>}
      </section>

        {single && showSelection && (
          <div>
            <div className="mb-1 flex items-center justify-between">
              {sectionTitle(tl("Quote del tratto selezionato"))}
              <IconButton type="button" tone="neutral" surface="ghost" size="sm" onClick={deleteSelected} aria-label={tl("Elimina")} title={tl("Elimina (Canc)")}><Trash2 /></IconButton>
            </div>
            <fieldset disabled={single.relations?.fixed} className="min-w-0 disabled:opacity-70">
              <EntityInspector key={single.id} e={single} update={updateEntity} />
            </fieldset>
            <DimensionFormulas key={single.id + JSON.stringify(single.relations?.formulas)} entity={single} entities={entities} commit={commit} />
          </div>
        )}
        {selected.length > 1 && showSelection && (
          <div className="flex items-center justify-between ds-well rounded-2xl p-2 text-[11px] text-[var(--text-secondary)]">
            {tl("{0} tratti selezionati · trascina per spostarli", selected.length)}
            <IconButton type="button" tone="neutral" surface="ghost" size="sm" onClick={deleteSelected} aria-label={tl("Elimina")} title={tl("Elimina (Canc)")}><Trash2 /></IconButton>
          </div>
        )}

        {tool === 'pattern' && (
          <div className="space-y-2 ds-well rounded-2xl p-3">
            {sectionTitle(tl("Ripetizione"))}
            {!selected.length ? (
              <p className="text-[11px] leading-4 text-slate-600">{tl("Usa Maiusc per aggiungere altri tratti.")}</p>
            ) : (
              <>
                <p className="text-[11px] leading-4 text-slate-600">{tl("Ripeto {0} tratti selezionati.", selected.length)}</p>
                <Segmented<PatternMode>
                  value={pat.mode}
                  onChange={m => setPat(p => ({ ...p, mode: m }))}
                  options={[['rect', tl("Rettangolare"), tl("Griglia di colonne e righe")], ['circ', tl("Circolare"), tl("Copie equidistanti attorno a un vertice")]]}
                />
                {pat.mode === 'rect' ? (
                  <div className="grid grid-cols-2 gap-2">
                    <Num label={tl("Colonne")} value={pat.nx} suffix="" step={1} min={1} onCommit={v => setPat(p => ({ ...p, nx: Math.max(1, Math.min(50, Math.round(v))) }))} />
                    <Num label={tl("Righe")} value={pat.ny} suffix="" step={1} min={1} onCommit={v => setPat(p => ({ ...p, ny: Math.max(1, Math.min(50, Math.round(v))) }))} />
                    <Num label={tl("Passo X (− = sinistra)")} value={patDx} step={1} onCommit={v => setPat(p => ({ ...p, dx: v }))} />
                    <Num label={tl("Passo Y (− = basso)")} value={patDy} step={1} onCommit={v => setPat(p => ({ ...p, dy: v }))} />
                  </div>
                ) : (
                  <div className="space-y-2">
                    <p className="text-[11px] leading-4 text-slate-600">{pat.centre ? tl("Centro: ({0}, {1})", fmt(pat.centre[0]), fmt(pat.centre[1])) : tl("Clicca nello sketch il vertice attorno a cui ruotare.")}</p>
                    <div className="grid grid-cols-2 gap-2">
                      <Num label={tl("Copie totali")} value={pat.count} suffix="" step={1} min={2} onCommit={v => setPat(p => ({ ...p, count: Math.max(2, Math.min(MAX_COPIES, Math.round(v))) }))} />
                      <Num label={tl("Angolo totale")} value={pat.angle} suffix="°" step={15} onCommit={v => setPat(p => ({ ...p, angle: v }))} />
                    </div>
                    <p className="text-[10px] leading-4 text-slate-500">{tl("360° = copie equidistanti su tutto il giro; meno = distribuite tra la prima e l'ultima.")}</p>
                  </div>
                )}
                <Button type="button" tone="accent" surface="solid" density="compact" className="w-full rounded-full" disabled={!patCopies.length} onClick={applyPattern}><Check /> {tl("Applica ({0} copie)", patCopies.length / Math.max(patSrc.length, 1))}</Button>
              </>
            )}
          </div>
        )}

        {tool === 'mirror' && (
          <div className="space-y-2 ds-well rounded-2xl p-3">
            {sectionTitle(tl("Specchio"))}
            <p className="text-[11px] leading-4 text-slate-600">
              {selected.length ? tl("Specchio di {0} tratti selezionati.", selected.length) : tl("Nessun tratto selezionato: si specchia tutto lo sketch (la linea scelta come asse resta com'è).")}
            </p>
            <div className="grid grid-cols-2 gap-1.5">
              <Button type="button" tone="neutral" surface="solid" density="compact" className="rounded-full" onClick={() => applyMirror({ kind: 'line', a: [0, 0], d: [1, 0] })}>{tl("Asse X")}</Button>
              <Button type="button" tone="neutral" surface="solid" density="compact" className="rounded-full" onClick={() => applyMirror({ kind: 'line', a: [0, 0], d: [0, 1] })}>{tl("Asse Y")}</Button>
            </div>
            <label className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-600">
              <input type="checkbox" checked={mirrorKeep} onChange={e => setMirrorKeep(e.target.checked)} /> {tl("Mantieni l'originale")}
            </label>
            <p className="text-[10px] leading-4 text-slate-500">{tl("Oppure clicca nello sketch: su una linea = asse di simmetria, su un vertice/punto = simmetria rispetto a quel punto.")}</p>
          </div>
        )}

        {tool === 'revolve' && (
          <div className="space-y-2 ds-well rounded-2xl p-3">
            {sectionTitle(tl("Solido di rotazione"))}
            <RevStep n={1} state={rev.step === 'shape' ? 'active' : selected.length ? 'done' : 'todo'} title={tl("Seleziona i segmenti e le curve da ruotare")}>
              <p className="text-[11px] leading-4 text-slate-600">
                {tl("Clicca i tratti uno a uno oppure Shift + trascina per selezionarne molti. Una forma aperta (es. il profilo di un vaso) viene chiusa da sola contro l'asse.")}
              </p>
              <p className={`text-[11px] font-semibold ${selected.length ? 'text-violet-700' : 'text-slate-500'}`}>
                {selected.length === 0 ? tl("Nessun tratto selezionato") : selected.length === 1 ? tl("1 tratto selezionato") : tl("{0} tratti selezionati", selected.length)}
              </p>
              {rev.step === 'shape' && (
                <div className="grid grid-cols-3 gap-1.5">
                  <Button type="button" tone="neutral" surface="soft" density="compact" className="rounded-full" onClick={() => setSelected(entities.filter(x => !x.construction && x.type !== 'point').map(x => x.id))}>{tl("Tutti")}</Button>
                  <Button type="button" tone="neutral" surface="soft" density="compact" className="rounded-full" onClick={() => setSelected([])}>{tl("Nessuno")}</Button>
                  <Button type="button" tone="accent" surface="solid" density="compact" className="rounded-full" disabled={!selected.length} onClick={() => setRev(r => ({ ...r, step: 'axis', error: null }))}>{tl("Avanti")}</Button>
                </div>
              )}
            </RevStep>
            <RevStep n={2} state={rev.step === 'axis' ? (rev.axis ? 'done' : 'active') : 'todo'} title={tl("Scegli l'asse di rotazione")}>
              {rev.step === 'axis' ? (
                <>
                  <p className="text-[11px] leading-4 text-slate-600">{tl("Clicca una linea dello sketch che non fa parte della forma, oppure usa uno degli assi dello sketch.")}</p>
                  <p className={`text-[11px] font-semibold ${rev.axis ? 'text-orange-700' : 'text-slate-500'}`}>{rev.axis ? tl("Asse: {0}", rev.label) : tl("Nessun asse scelto")}</p>
                  <div className="grid grid-cols-3 gap-1.5">
                    <Button type="button" tone="neutral" surface="solid" density="compact" className="rounded-full" onClick={() => setRevolveAxis({ a: [0, 0], d: [1, 0] }, tl("asse X dello sketch"))}>{tl("Asse X")}</Button>
                    <Button type="button" tone="neutral" surface="solid" density="compact" className="rounded-full" onClick={() => setRevolveAxis({ a: [0, 0], d: [0, 1] }, tl("asse Y dello sketch"))}>{tl("Asse Y")}</Button>
                    <Button type="button" tone="neutral" surface="ghost" density="compact" className="rounded-full" onClick={() => setRev(r => ({ ...r, step: 'shape', axis: null, label: '' }))}>{tl("Indietro")}</Button>
                  </div>
                </>
              ) : <p className="text-[11px] text-slate-400">{tl("Dopo aver scelto la forma.")}</p>}
            </RevStep>
            <RevStep n={3} state={rev.step === 'axis' && rev.axis ? 'active' : 'todo'} title={tl("Ruota")}>
              {rev.step === 'axis' && rev.axis ? (
                <>
                  <div>
                    <Num label={tl("Angolo")} value={revAngle} suffix="°" min={1} max={360} step={1} onCommit={v => setRev(r => ({ ...r, angle: String(v) }))} />
                    <input type="range" min={1} max={360} step={1} aria-label={tl("Angolo di rivoluzione")} value={revAngle} onChange={e => setRev(r => ({ ...r, angle: e.target.value }))} className="w-full" />
                  </div>
                  <Segmented<'solid' | 'cut'>
                    value={rev.mode}
                    onChange={v => setRev(r => ({ ...r, mode: v }))}
                    options={[['solid', tl("Solido")], ['cut', tl("Foro"), tl("Scava gli oggetti che attraversa")]]}
                  />
                  <Button type="button" tone="accent" surface="solid" density="compact" className="w-full rounded-full" onClick={doRevolve}><Check /> {tl("Rivoluziona")}</Button>
                  <p className="text-[10px] leading-4 text-slate-500">{tl("L'anteprima viola si vede nella finestra 3D in basso a destra.")}</p>
                </>
              ) : <p className="text-[11px] text-slate-400">{tl("Angolo, anteprima 3D e conferma.")}</p>}
            </RevStep>
            {rev.error && <p className="rounded-lg bg-rose-50 p-2 text-[11px] leading-4 text-rose-700">{rev.error === 'crosses' ? tl("La forma attraversa l'asse: l'asse deve stare su un lato (o sul bordo) della forma.") : rev.error}</p>}
            <p className="text-[10px] leading-4 text-slate-500">{tl("Il solido resta collegato allo sketch: se lo modifichi si aggiorna.")}</p>
          </div>
        )}

      <section className="ds-well space-y-1 rounded-2xl p-3">
        <div className="flex items-center justify-between gap-2">
          <p className="font-semibold">{tl("Profili chiusi")} · {analysis.regions.length}</p>
          {analysis.regions.length > 0 && tool !== 'extrude' && <Button type="button" tone="neutral" surface="soft" density="compact" onClick={() => setTool('extrude')}><Box />{tl("Estrudi")}</Button>}
        </div>
        {!!analysis.openEntityIds.size && <p className="text-[11px] leading-4 text-orange-700">{tl("Tratti aperti · {0}. Unisci gli estremi rossi per chiudere il profilo.", analysis.openEntityIds.size)}</p>}
        {refs.length > 0 && <Button type="button" tone="neutral" density="compact" surface="soft" onClick={projectRefs}>{tl("Proietta bordi della faccia")}</Button>}
      </section>
      <section className="space-y-1 px-1">
        {sectionTitle(tl("Aiuti al disegno"))}
        <label className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5"><Grid3x3 className="h-4 w-4" /> {tl("Passo griglia")}</span>
          <span className="w-24">
            <Select value={grid} density="compact" onChange={e => setGrid(Number(e.target.value))} className="text-xs">
              {[0, 0.1, 0.5, 1, 2, 5, 10].map(v => <option key={v} value={v}>{v === 0 ? tl("Libero") : `${String(v).replace('.', ',')} mm`}</option>)}
            </Select>
          </span>
        </label>
        {toggle(tl("Allineamenti automatici"), constrained, setConstrained, 'F9')}
        {toggle(tl("Linee ortogonali"), ortho, setOrtho, 'F8')}
        {toggle(tl("Mostra griglia"), showGrid, setShowGrid)}
        {toggle(tl("Evidenzia profili"), showProfiles, setShowProfiles)}
        {toggle(tl("Mostra quote"), showDims, setShowDims, 'Q')}
      </section>
      {parameters.size > 0 && (
        <section className="ds-well space-y-1 rounded-2xl p-3">
          {sectionTitle(tl("Parametri dello sketch"))}
          {[...parameters].map(([name, value]) => <Button key={name} type="button" density="compact" tone="neutral" surface="ghost" fullWidth className="justify-between"
            onClick={() => {
              const owner = entities.find(e => Object.values(e.relations?.formulas ?? {}).some(expr => expr?.includes('=') && expr.split('=')[0].trim() === name))
              if (owner) { setTool('select'); setSelected([owner.id]); panelRef.current?.scrollTo(0, 0) }
            }}>
            <span className="truncate">{name}</span><span>{fmt(value, 4)} mm</span>
          </Button>)}
        </section>
      )}
        {entities.some(e => e.operation) && (
          <details className="space-y-2">
            <summary className="cursor-pointer font-semibold">{tl("Cronologia dello sketch")}</summary>
            {entities.flatMap(entity => entity.operation ? (
              <SketchOperationFields key={entity.id} operation={entity.operation} invalid={operationError === entity.id} onChange={op => updateOperation(entity.id, op)} />
            ) : [])}
          </details>
        )}

      <details className="space-y-2 px-1 text-[var(--text-secondary)]">
        <summary className="cursor-pointer font-semibold">{tl("Mouse e scorciatoie")}</summary>
        <p>{tl("Usa la rotella per lo zoom e il tasto destro o centrale per spostare la vista. Esc annulla il comando.")}</p>
        <p>{tl("Digita una quota o un calcolo come (60 + 4) / 2. Tab passa al campo successivo e Invio conferma.")}</p>
        <p>{tl("Ctrl+A seleziona tutto, Ctrl+D duplica, Canc elimina. Ctrl+Z e Ctrl+Y annullano e ripetono.")}</p>
        <div className="grid grid-cols-2 gap-2">
          {Object.entries(TOOL_KEYS).filter(([k]) => k !== 'v').map(([key, id]) => <span key={key}><kbd>{key.toUpperCase()}</kbd> · {labels[id]}</span>)}
        </div>
      </details>
    </div>
  )

  // Keep the entire label visible. Hidden items still participate in measurement
  // so resizing or loading a font can restore them without guessing their width.
  const row = useRef<HTMLDivElement>(null)
  const [visible, setVisible] = useState(Infinity)
  useLayoutEffect(() => {
    const strip = row.current
    if (!strip) return
    const buttons = Array.from(strip.querySelectorAll<HTMLElement>('[data-sketch-tool]'))
    const measure = () => {
      const end = strip.getBoundingClientRect().right
      const fits = buttons.every(b => b.getBoundingClientRect().right <= end - 1)
      setVisible(fits ? buttons.length : buttons.filter(b => b.getBoundingClientRect().right <= end - 92).length)
    }
    const observer = new ResizeObserver(measure)
    observer.observe(strip)
    buttons.forEach(b => observer.observe(b))
    measure()
    return () => observer.disconnect()
  }, [toolsHost, group])
  const overflow = [...common, ...groups[group].tools].slice(visible)
  const toolButton = (id: Tool, index: number) => {
    const key = Object.keys(TOOL_KEYS).find(k => TOOL_KEYS[k] === id)
    return (
      <Button key={id} type="button" data-sketch-tool={id} title={key ? `${labels[id]} (${key.toUpperCase()})` : labels[id]}
        aria-pressed={tool === id} tone="neutral" surface="ghost" density="compact"
        className={`h-14 min-w-[64px] shrink-0 flex-col gap-1 rounded-xl px-2 text-[11px] [&_svg]:h-5 [&_svg]:w-5 ${tool === id ? 'ds-accent-selected' : ''} ${index >= visible ? 'invisible' : ''}`}
        onClick={() => setTool(id)}>{icons[id]}{labels[id]}</Button>
    )
  }
  const header = <>
    <div className="ds-toolbar-well flex rounded-full p-0.5">
      <IconButton title={tl("Annulla (Ctrl+Z)")} aria-label={tl("Annulla")} onClick={undo} disabled={!hist.past.length} tone="neutral" surface="ghost" size="sm"><Undo2 /></IconButton>
      <IconButton title={tl("Ripeti (Ctrl+Y)")} aria-label={tl("Ripeti")} onClick={redo} disabled={!hist.future.length} tone="neutral" surface="ghost" size="sm"><Redo2 /></IconButton>
    </div>
    <SegmentedControl label={tl("Strumenti sketch")} density="compact" value={group} options={groupIds.map(value => ({ value, label: groups[value].label }))}
      onChange={value => { if (group !== value) { setTool('select'); setGroup(value) } }} />
  </>
  const toolsPanel = (
    <div className="flex items-center gap-2 px-3 pb-2 pt-1">
      <div ref={row} className="relative flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
        <div className={`flex shrink-0 gap-0.5 rounded-2xl p-1 ${visible >= common.length ? 'ds-well' : ''}`}>{common.map(toolButton)}</div>
        <div className="flex shrink-0 gap-0.5">{groups[group].tools.map((id, i) => toolButton(id, common.length + i))}</div>
        {!!overflow.length && (
          <div className="absolute right-0 w-[86px] max-w-full">
            <Select aria-label={tl("Altri strumenti")} density="compact" className="text-xs" value="" onChange={e => setTool(e.target.value as Tool)}>
              <option value="" disabled>{tl("Altri")}</option>
              {overflow.map(id => <option key={id} value={id}>{labels[id]}</option>)}
            </Select>
          </div>
        )}
      </div>
      <IconButton type="button" tone="neutral" surface="ghost" className="shrink-0" title={tl("Cerca strumento (/)")} aria-label={tl("Cerca strumento")} onClick={() => setSearch(true)}><Search /></IconButton>
      <Button type="button" tone="accent" surface="solid" className="shrink-0" onClick={() => onFinish(entities)}><Check />{tl("Fine sketch")}</Button>
      <IconButton type="button" tone="neutral" surface="ghost" className={panelOpen ? 'ds-selected shrink-0' : 'shrink-0'} title={tl("Proprietà sketch")} aria-label={tl("Proprietà sketch")} aria-pressed={panelOpen} onClick={() => setPanelOpen(!panelOpen)}><PanelRight /></IconButton>
    </div>
  )
  return (
    <>
      {search && <SketchCommandSearch close={() => { setSearch(false); hostRef.current?.focus() }} choose={(id, mode) => {
        if (mode) setModes({ ...modes, [id]: mode })
        setSearch(false)
        setTool(id)
      }} />}
      {headerHost && createPortal(header, headerHost)}
      {toolsHost && createPortal(toolsPanel, toolsHost)}
      <div ref={hostRef} tabIndex={-1} className="absolute inset-0 z-10 outline-none">
        <canvas
          ref={canvasRef}
          className="absolute inset-0 h-full w-full touch-none"
          style={{ cursor: panRef.current || editDrag || moveDrag || patDrag ? 'grabbing' : tool === 'pattern' ? (lastRaw.current && patHandleAt(lastRaw.current) ? 'grab' : 'crosshair') : tool === 'select' ? (lastRaw.current && (vertexAt(lastRaw.current) || hitEntity(lastRaw.current)) ? 'grab' : 'default') : 'none' }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={() => {
            panRef.current = null
            setMarquee(null)
            setPatDrag(null)
            setEditDrag(null)
            setHandleDrag(null)
            setMoveDrag(null)
          }}
          onPointerLeave={() => { if (!moveDrag && !draft.length) { setCursor(null); lastRaw.current = null } }}
          onDoubleClick={() => {
            if (tool === 'line') { setDraft([]); resetDim() }
            else if (tool === 'curve' && modes.curve === 'spline' && draft.length) finishSpline(draft)
            else if (tool === 'select' && lastRaw.current) {
              const dim = labelAt(lastRaw.current)
              const hit = dim ?? hitEntity(lastRaw.current)
              if (hit) openQuickEdit(hit.id, dim?.index)
            }
          }}
          onContextMenu={e => e.preventDefault()}
        />

        {/* In-place dimensions of the selected stroke (Tab / double click) */}
        {quickEdit && (() => {
          const ent = entities.find(x => x.id === quickEdit.id)
          if (!ent) return null
          const fields = quickFields(ent)
          const b = entitiesBounds([ent])
          if (!b || !fields.length) return null
          const anchor = toScreen([(b.min[0] + b.max[0]) / 2, b.max[1]])
          return (
            <div className="absolute z-20 flex -translate-x-1/2 gap-1 ds-popover rounded-2xl p-2" style={{ left: Math.max(150, Math.min(anchor[0], size.w - 150)), top: Math.max(8, anchor[1] - 64) }}>
              {fields.map((f, i) => (
                <label key={f.label} className="flex flex-col px-1">
                  <span className="text-[9px] font-semibold text-slate-400">{f.label}</span>
                  <span className="flex items-center gap-0.5">
                    <NumericInput
                      aria-label={tl("Quota · {0}", f.label)}
                      ref={el => { quickRefs.current[i] = el }}
                      step={f.unit === 'mm' ? 0.5 : 1}
                      value={quickEdit.text[i] ?? String(Math.round(f.value * 1000) / 1000)}
                      onFocus={e => e.currentTarget.select()}
                      onValueChange={text => setQuickEdit(q => (q ? { ...q, text: Object.assign([...q.text], { [i]: text }) } : q))}
                      onKeyDown={e => {
                        if (e.key === 'Enter') { e.preventDefault(); applyQuickEdit() }
                        else if (e.key === 'Escape') { e.preventDefault(); setQuickEdit(null); hostRef.current?.focus() }
                        else if (e.key === 'Tab') { e.preventDefault(); const n = quickRefs.current[(i + (e.shiftKey ? fields.length - 1 : 1)) % fields.length]; n?.focus() }
                      }}
                      className="w-20"
                    />
                    <span className="text-[10px] text-slate-400">{f.unit}</span>
                  </span>
                </label>
              ))}
              <Button type="button" tone="accent" surface="solid" density="compact" className="self-end" onClick={applyQuickEdit} title={tl("Applica (Invio)")}>OK</Button>
            </div>
          )
        })()}

        {/* Live dimension entry */}
        {dimAnchor && pv && pv.labels.length > 0 && !offsetUi && (
          <div className="pointer-events-auto absolute flex gap-1 ds-popover rounded-2xl p-2" style={{ left: Math.min(dimAnchor[0] + 18, size.w - Math.min(115 * pv.labels.length, size.w)), top: Math.min(dimAnchor[1] + 18, size.h - 60) }}>
            {pv.labels.map((l, i) => (
              <label key={l} className="flex flex-col px-1">
                <span className="text-[9px] font-semibold text-slate-400">{l}</span>
                <span className="flex items-center gap-0.5">
                  <NumericInput
                    ref={el => { dimRefs.current[i] = el }}
                    fallback={pv.values[i]}
                    step={pv.units[i] === 'mm' ? 0.5 : 1}
                    value={dimText[i] ?? ''}
                    placeholder={fmt(pv.values[i])}
                    onValueChange={text => setDimText(t => { const n = [...t]; n[i] = text; return n })}
                    onKeyDown={e => {
                      if (e.key === 'Tab') {
                        e.preventDefault()
                        dimRefs.current[(i + (e.shiftKey ? -1 : 1) + pv.labels.length) % pv.labels.length]?.focus()
                      } else if (e.key === 'Enter') {
                        e.preventDefault()
                        if (cursor) commitStep(cursor.p)
                      } else if (e.key === 'Escape') {
                        e.preventDefault()
                        resetDim()
                      }
                    }}
                    className="w-20"
                  />
                  <span className="text-[10px] text-slate-400">{pv.units[i]}</span>
                </span>
              </label>
            ))}
          </div>
        )}

        {/* Offset distance */}
        {offsetUi && offsetAnchor && (
          <div className="absolute z-20 w-60 space-y-2 ds-popover rounded-2xl p-3" style={{ left: Math.min(offsetAnchor[0] + 14, size.w - 250), top: Math.min(offsetAnchor[1] + 14, size.h - 170) }}>
            <p className="text-[11px] font-semibold text-slate-700">{offsetUi.closed ? tl("Offset del profilo chiuso") : tl("Offset del tratto aperto")}</p>
            {!offsetUi.closed && (
              <Segmented<'band' | 'line'>
                value={offsetUi.band ? 'band' : 'line'}
                onChange={v => setOffsetUi({ ...offsetUi, band: v === 'band', keep: v !== 'band' })}
                options={[['band', tl("Spessore chiuso")], ['line', tl("Parallela")]]}
              />
            )}
            <label className="flex items-center gap-2 text-[11px] font-semibold text-slate-600">
              {offsetUi.band ? tl("Spessore") : tl("Distanza")}
              <NumericInput
                autoFocus
                step={0.5}
                value={offsetUi.value}
                onValueChange={value => setOffsetUi(ui => ui && { ...ui, value })}
                onKeyDown={e => { if (e.key === 'Enter') applyOffset(); if (e.key === 'Escape') setOffsetUi(null) }}
                className="w-24"
              /> mm
            </label>
            {!offsetUi.band && <p className="text-[10px] leading-3 text-slate-400">{offsetUi.closed ? tl("Positivo = verso l'esterno, negativo = verso l'interno.") : tl("Positivo = a sinistra del verso di disegno, negativo = a destra.")}</p>}
            <label className="flex items-center gap-1.5 text-[11px] text-slate-600">
              <input type="checkbox" checked={offsetUi.keep} onChange={e => setOffsetUi({ ...offsetUi, keep: e.target.checked })} /> {tl("Mantieni la forma originale (crea una parete)")}
            </label>
            {!offsetPreview.length && <p className="text-[10px] text-rose-600">{tl("Distanza non valida per questa forma.")}</p>}
            <div className="flex justify-end gap-1">
              <Button type="button" tone="neutral" surface="ghost" density="compact" className="rounded-full" onClick={() => setOffsetUi(null)}>{tl("Annulla")}</Button>
              <Button type="button" tone="accent" surface="solid" density="compact" className="rounded-full" disabled={!offsetPreview.length} onClick={applyOffset}>{tl("Applica")}</Button>
            </div>
          </div>
        )}

        {/* Fillet radius */}
        {filletUi && (tool === 'fillet' || tool === 'chamfer') && (() => {
          const a = toScreen(filletUi.at)
          return (
            <div className="absolute z-20 w-60 space-y-2 ds-popover rounded-2xl p-3" style={{ left: Math.min(a[0] + 14, size.w - 250), top: Math.min(a[1] + 14, size.h - 170) }}>
              <p className="text-[11px] font-semibold text-slate-700">{labels[tool]}</p>
              <label className="flex items-center gap-2 text-[11px] font-semibold text-slate-600">
                {tool === 'chamfer' ? tl("Distanza") : tl("Raggio")}
                <NumericInput
                  autoFocus
                  min={0.01}
                  step={0.5}
                  value={filletUi.value}
                  onValueChange={value => setFilletUi(ui => ui && { ...ui, value })}
                  onKeyDown={e => { if (e.key === 'Enter') applyFillet(); if (e.key === 'Escape') setFilletUi(null) }}
                  className="w-24"
                /> mm
              </label>
              <label className="flex items-center gap-1.5 text-[11px] text-slate-600">
                <input type="checkbox" checked={filletUi.all} onChange={e => setFilletUi({ ...filletUi, all: e.target.checked })} /> {tl("Tutti gli angoli del contorno")}
              </label>
              {filletPreview?.clamped && <p className="text-[10px] leading-3 text-amber-700">{tl("Misura ridotta per rispettare la lunghezza del lato.")}</p>}
              {!filletPreview && <p className="text-[10px] text-rose-600">{tl("Servono due linee che si incontrano (non parallele) e una misura valida.")}</p>}
              {filletPreview && filletPreview.count > 1 && <p className="text-[10px] text-slate-500">{tl("{0} angoli modificati", filletPreview.count)}</p>}
              <div className="flex justify-end gap-1">
                <Button type="button" tone="neutral" surface="ghost" density="compact" className="rounded-full" onClick={() => setFilletUi(null)}>{tl("Annulla")}</Button>
                <Button type="button" tone="accent" surface="solid" density="compact" className="rounded-full" disabled={!filletPreview} onClick={applyFillet}>{tl("Applica")}</Button>
              </div>
            </div>
          )
        })()}

        <div className="pointer-events-none absolute left-3 top-3 flex max-w-[calc(100%-24px)] flex-col items-start gap-2 text-xs">
          <div className="ds-popover max-w-full truncate rounded-full px-3 py-2 font-semibold">{tl("Sketch 2D")} · {planeLabel}</div>
          {!panelOpen && <p className="ds-popover max-w-md rounded-2xl px-3 py-2">{labels[tool]} · {hint}</p>}
          {(dragSolution?.error || warning) && <p role="alert" className="ds-popover max-w-md rounded-2xl px-3 py-2 text-[var(--text-primary)]">{dragSolution?.error || warning}</p>}
        </div>
        <div className="pointer-events-none absolute inset-x-3 bottom-3 flex flex-wrap items-end justify-between gap-2">
          <div className="ds-popover flex items-center gap-2 rounded-full px-3 py-2 font-mono text-[11px] tabular-nums">
            {cursor ? <>X {fmt(cursor.p[0])} · Y {fmt(cursor.p[1])} mm
              <span className="font-sans font-semibold text-orange-600">{cursor.label ?? SNAP_LABEL[cursor.kind]}</span></> : tl("Unità · mm")}
          </div>
          <div className="ds-popover pointer-events-auto flex items-center gap-1 rounded-full p-1">
            <IconButton tone="neutral" surface="ghost" size="sm" title={tl("Riduci zoom")} aria-label={tl("Riduci zoom")} onClick={() => setView(v => ({ ...v, k: Math.max(0.3, v.k / 1.3) }))}><ZoomOut /></IconButton>
            <IconButton tone="neutral" surface="ghost" size="sm" title={tl("Inquadra (F)")} aria-label={tl("Inquadra")} onClick={fit}><Maximize /></IconButton>
            <IconButton tone="neutral" surface="ghost" size="sm" title={tl("Aumenta zoom")} aria-label={tl("Aumenta zoom")} onClick={() => setView(v => ({ ...v, k: Math.min(200, v.k * 1.3) }))}><ZoomIn /></IconButton>
            <Button tone="neutral" surface="ghost" density="compact" className={show3d ? 'ds-selected' : ''} title={tl("Anteprima 3D (3)")} aria-pressed={show3d} onClick={() => onShow3d(!show3d)}><Box />{tl("Anteprima 3D")}</Button>
          </div>
        </div>
      </div>
      {panelHost && createPortal(panel, panelHost)}
    </>
  )
}

function smallestRegionAt(regions: Region[], p: P): Region | null {
  let best: Region | null = null
  for (const r of regions) if (regionContains(r, p) && (!best || r.area < best.area)) best = r
  return best
}

// ── Exact parameters of the selected entity ───────────────────────────────

function EntityInspector({ e, update }: { e: SketchEntity; update: (id: string, fn: (e: SketchEntity) => SketchEntity) => void }) {
  const formulas = e.relations?.formulas
  const sizeLocked = !!formulas?.size?.trim()
  const grid = (children: ReactNode) => <div className="grid grid-cols-2 gap-1.5">{children}</div>
  switch (e.type) {
    case 'line': {
      const L = dist(e.a, e.b)
      const ang = Math.atan2(e.b[1] - e.a[1], e.b[0] - e.a[0]) / DEG
      const setB = (b: P) => update(e.id, x => ({ ...(x as typeof e), b }))
      const setA = (a: P) => update(e.id, x => ({ ...(x as typeof e), a }))
      return (
        <div className="space-y-1.5">
          {grid(<>
            <Num readOnly={sizeLocked} label={tl("Lunghezza")} value={L} min={0.01} onCommit={v => setB(polar(e.a, v, ang * DEG))} />
            <Num readOnly={e.relations?.direction?.kind === 'horizontal' || e.relations?.direction?.kind === 'vertical'} label={tl("Angolo")} value={ang} suffix="°" step={15} onCommit={v => setB(polar(e.a, L, v * DEG))} />
            <Num label={tl("Inizio X")} value={e.a[0]} onCommit={v => setA([v, e.a[1]])} />
            <Num label={tl("Inizio Y")} value={e.a[1]} onCommit={v => setA([e.a[0], v])} />
            <Num label={tl("Fine X")} value={e.b[0]} onCommit={v => setB([v, e.b[1]])} />
            <Num label={tl("Fine Y")} value={e.b[1]} onCommit={v => setB([e.b[0], v])} />
          </>)}
          <p className="text-[10px] text-slate-400">{tl("Le linee collegate seguono l'estremo modificato.")}</p>
        </div>
      )
    }
    case 'rect': {
      const [lo, , hi] = rectCorners(e.a, e.b)
      const set = (a: P, b: P) => update(e.id, x => ({ ...(x as typeof e), a, b }))
      return grid(<>
        <Num readOnly={!!formulas?.width?.trim()} label={tl("Larghezza")} value={hi[0] - lo[0]} min={0.01} onCommit={v => set(lo, [lo[0] + v, hi[1]])} />
        <Num readOnly={!!formulas?.height?.trim()} label={tl("Altezza")} value={hi[1] - lo[1]} min={0.01} onCommit={v => set(lo, [hi[0], lo[1] + v])} />
        <Num label={tl("Angolo X")} value={lo[0]} onCommit={v => set([v, lo[1]], [v + hi[0] - lo[0], hi[1]])} />
        <Num label={tl("Angolo Y")} value={lo[1]} onCommit={v => set([lo[0], v], [hi[0], v + hi[1] - lo[1]])} />
        <Num label={tl("Centro X")} value={(lo[0] + hi[0]) / 2} onCommit={v => { const d = v - (lo[0] + hi[0]) / 2; set([lo[0] + d, lo[1]], [hi[0] + d, hi[1]]) }} />
        <Num label={tl("Centro Y")} value={(lo[1] + hi[1]) / 2} onCommit={v => { const d = v - (lo[1] + hi[1]) / 2; set([lo[0], lo[1] + d], [hi[0], hi[1] + d]) }} />
      </>)
    }
    case 'circle':
      return grid(<>
        <Num readOnly={sizeLocked} label={tl("Diametro")} value={e.r * 2} min={0.01} onCommit={v => update(e.id, x => ({ ...(x as typeof e), r: v / 2 }))} />
        <Num readOnly={sizeLocked} label={tl("Raggio")} value={e.r} min={0.005} onCommit={v => update(e.id, x => ({ ...(x as typeof e), r: v }))} />
        <Num label={tl("Centro X")} value={e.c[0]} onCommit={v => update(e.id, x => ({ ...(x as typeof e), c: [v, e.c[1]] }))} />
        <Num label={tl("Centro Y")} value={e.c[1]} onCommit={v => update(e.id, x => ({ ...(x as typeof e), c: [e.c[0], v] }))} />
      </>)
    case 'arc': {
      const sweep = arcSweep(e.a0, e.a1)
      const [s, t] = arcEnds(e)
      return (
        <div className="space-y-1.5">
          {grid(<>
            <Num readOnly={sizeLocked} label={tl("Raggio")} value={e.r} min={0.01} onCommit={v => update(e.id, x => ({ ...(x as typeof e), r: v }))} />
            <Num label={tl("Ampiezza")} value={sweep / DEG} suffix="°" step={15} min={0.1} onCommit={v => update(e.id, x => ({ ...(x as typeof e), a1: e.a0 + Math.min(359.99, v) * DEG }))} />
            <Num label={tl("Angolo iniziale")} value={e.a0 / DEG} suffix="°" step={15} onCommit={v => update(e.id, x => ({ ...(x as typeof e), a0: v * DEG, a1: v * DEG + sweep }))} />
            <Num label={tl("Corda")} value={dist(s, t)} readOnly />
            <Num label={tl("Centro X")} value={e.c[0]} onCommit={v => update(e.id, x => ({ ...(x as typeof e), c: [v, e.c[1]] }))} />
            <Num label={tl("Centro Y")} value={e.c[1]} onCommit={v => update(e.id, x => ({ ...(x as typeof e), c: [e.c[0], v] }))} />
          </>)}
        </div>
      )
    }
    case 'ellipse':
      return grid(<>
        <Num readOnly={!!formulas?.width?.trim()} label={tl("Larghezza (2·a)")} value={e.rx * 2} min={0.01} onCommit={v => update(e.id, x => ({ ...(x as typeof e), rx: v / 2 }))} />
        <Num readOnly={!!formulas?.height?.trim()} label={tl("Altezza (2·b)")} value={e.ry * 2} min={0.01} onCommit={v => update(e.id, x => ({ ...(x as typeof e), ry: v / 2 }))} />
        <Num label={tl("Centro X")} value={e.c[0]} onCommit={v => update(e.id, x => ({ ...(x as typeof e), c: [v, e.c[1]] }))} />
        <Num label={tl("Centro Y")} value={e.c[1]} onCommit={v => update(e.id, x => ({ ...(x as typeof e), c: [e.c[0], v] }))} />
        <Num label={tl("Rotazione")} value={e.rot / DEG} suffix="°" step={15} onCommit={v => update(e.id, x => ({ ...(x as typeof e), rot: v * DEG }))} />
      </>)
    case 'polygon': {
      const side = 2 * e.r * Math.sin(Math.PI / e.n)
      return grid(<>
        <Num label={tl("Lati")} value={e.n} suffix="" step={1} min={3} onCommit={v => update(e.id, x => ({ ...(x as typeof e), n: Math.max(3, Math.min(64, Math.round(v))) }))} />
        <Num readOnly={sizeLocked} label={tl("Lato")} value={side} min={0.01} onCommit={v => update(e.id, x => ({ ...(x as typeof e), r: v / (2 * Math.sin(Math.PI / e.n)) }))} />
        <Num readOnly={sizeLocked} label={tl("Raggio esterno")} value={e.r} min={0.01} onCommit={v => update(e.id, x => ({ ...(x as typeof e), r: v }))} />
        <Num readOnly={sizeLocked} label={tl("Raggio interno")} value={e.r * Math.cos(Math.PI / e.n)} min={0.01} onCommit={v => update(e.id, x => ({ ...(x as typeof e), r: v / Math.cos(Math.PI / e.n) }))} />
        <Num label={tl("Centro X")} value={e.c[0]} onCommit={v => update(e.id, x => ({ ...(x as typeof e), c: [v, e.c[1]] }))} />
        <Num label={tl("Centro Y")} value={e.c[1]} onCommit={v => update(e.id, x => ({ ...(x as typeof e), c: [e.c[0], v] }))} />
        <Num label={tl("Rotazione")} value={e.rot / DEG} suffix="°" step={15} onCommit={v => update(e.id, x => ({ ...(x as typeof e), rot: v * DEG }))} />
      </>)
    }
    case 'bezier': case 'spline': {
      const names = e.type === 'bezier' ? [tl("Inizio"), tl("Controllo 1"), tl("Controllo 2"), tl("Fine")] : e.pts.map((_, i) => tl("Punto {0}", i + 1))
      return (
        <div className="space-y-1.5">
          {e.pts.map((p, i) => (
            <div key={i} className="grid grid-cols-2 gap-1.5">
              <Num label={`${names[i]} X`} value={p[0]} onCommit={v => update(e.id, x => ({ ...(x as typeof e), pts: (x as typeof e).pts.map((q, j) => (j === i ? [v, q[1]] : q)) } as SketchEntity))} />
              <Num label={`${names[i]} Y`} value={p[1]} onCommit={v => update(e.id, x => ({ ...(x as typeof e), pts: (x as typeof e).pts.map((q, j) => (j === i ? [q[0], v] : q)) } as SketchEntity))} />
            </div>
          ))}
        </div>
      )
    }
    case 'point':
      return grid(<>
        <Num label={tl("X")} value={e.p[0]} onCommit={v => update(e.id, x => ({ ...(x as typeof e), p: [v, e.p[1]] }))} />
        <Num label={tl("Y")} value={e.p[1]} onCommit={v => update(e.id, x => ({ ...(x as typeof e), p: [e.p[0], v] }))} />
      </>)
    case 'polyline': {
      const b = entitiesBounds([e])
      if (!b) return null
      return (
        <div className="space-y-1.5">
          <p className="text-[11px] text-slate-500">{tl("Contorno di {0} vertici ({1})", e.pts.length, e.closed ? tl("chiuso") : tl("aperto"))}</p>
          {grid(<>
            <Num label={tl("Ingombro X")} value={b.max[0] - b.min[0]} min={0.01} readOnly={b.max[0] - b.min[0] < 1e-6} onCommit={v => update(e.id, x => resizePolyline(x as typeof e, 0, v))} />
            <Num label={tl("Ingombro Y")} value={b.max[1] - b.min[1]} min={0.01} readOnly={b.max[1] - b.min[1] < 1e-6} onCommit={v => update(e.id, x => resizePolyline(x as typeof e, 1, v))} />
            <Num label={tl("Sposta a X (min)")} value={b.min[0]} onCommit={v => update(e.id, x => translateEntity(x, [v - b.min[0], 0]))} />
            <Num label={tl("Sposta a Y (min)")} value={b.min[1]} onCommit={v => update(e.id, x => translateEntity(x, [0, v - b.min[1]]))} />
          </>)}
        </div>
      )
    }
  }
}

function SketchOperationFields({ operation, onChange, invalid }: { operation: SketchOperation; onChange: (operation: SketchOperation) => void; invalid: boolean }) {
  const title = operation.kind === 'offset' ? tl("Offset")
    : operation.kind === 'mirror' ? tl("Specchia")
    : operation.kind === 'rectPattern' ? tl("Ripetizione rettangolare") : tl("Ripetizione circolare")
  const original = operation.originals?.length === 1 ? operation.originals[0] : undefined
  return (
    <details className="ds-well space-y-2 rounded-xl p-2 text-xs">
      <summary className="cursor-pointer font-semibold text-[var(--text-primary)]">{title}</summary>
      {operation.kind === 'offset' && (
        <Num label={operation.band ? tl("Spessore") : tl("Distanza")} value={operation.distance} onCommit={distance => onChange({ ...operation, distance })} />
      )}
      {operation.kind === 'rectPattern' && (
        <div className="grid grid-cols-2 gap-2">
          <Num label={tl("Colonne")} suffix="" min={1} max={50} step={1} value={operation.nx} onCommit={v => onChange({ ...operation, nx: Math.round(v) })} />
          <Num label={tl("Righe")} suffix="" min={1} max={50} step={1} value={operation.ny} onCommit={v => onChange({ ...operation, ny: Math.round(v) })} />
          <Num label={tl("Passo X")} value={operation.dx} onCommit={dx => onChange({ ...operation, dx })} />
          <Num label={tl("Passo Y")} value={operation.dy} onCommit={dy => onChange({ ...operation, dy })} />
        </div>
      )}
      {operation.kind === 'circularPattern' && (
        <div className="grid grid-cols-2 gap-2">
          <Num label={tl("Copie totali")} suffix="" min={2} max={MAX_COPIES} step={1} value={operation.count} onCommit={v => onChange({ ...operation, count: Math.round(v) })} />
          <Num label={tl("Angolo totale")} suffix="°" step={1} value={operation.angle} onCommit={angle => onChange({ ...operation, angle })} />
          <Num label={tl("Centro X")} value={operation.centre[0]} onCommit={x => onChange({ ...operation, centre: [x, operation.centre[1]] })} />
          <Num label={tl("Centro Y")} value={operation.centre[1]} onCommit={y => onChange({ ...operation, centre: [operation.centre[0], y] })} />
        </div>
      )}
      {operation.kind === 'mirror' && operation.axis.kind === 'point' && (
        <div className="grid grid-cols-2 gap-2">
          <Num label={tl("Centro X")} value={operation.axis.p[0]} onCommit={v => operation.axis.kind === 'point' && onChange({ ...operation, axis: { kind: 'point', p: [v, operation.axis.p[1]] } })} />
          <Num label={tl("Centro Y")} value={operation.axis.p[1]} onCommit={v => operation.axis.kind === 'point' && onChange({ ...operation, axis: { kind: 'point', p: [operation.axis.p[0], v] } })} />
        </div>
      )}
      {original && (
        <div className="space-y-1">
          <p className="text-[var(--text-secondary)]">{tl("Quote del profilo originale")}</p>
          <EntityInspector e={original} update={(_, update) => onChange({ ...operation, originals: [update(original)] })} />
        </div>
      )}
      {invalid && <p role="status" className="text-[var(--ds-status-attention-ink)]">{tl("Queste quote non producono una geometria valida.")}</p>}
    </details>
  )
}
