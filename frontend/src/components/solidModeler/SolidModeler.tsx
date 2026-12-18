import { SectionIllustration } from '@/design/primitives/SectionHeading'
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Button } from '@/design/primitives/Button'
import { IconButton } from '@/design/primitives/IconButton'
import { Input, Select, SearchPill, SegmentedControl, ToolbarButton, ToolbarFullscreenButton } from '@/design'
import {
  Camera, ChevronDown, ChevronLeft, ChevronRight, Folder, AlignCenterHorizontal, AlignCenterVertical, AlignEndHorizontal, AlignEndVertical, AlignStartHorizontal, AlignStartVertical,
  ArrowDownToLine, Box, Circle, Cloud, CloudOff, Download, Grid3x3, Loader2, Share2, Smartphone, Cone, Copy, Cylinder, Donut, Eye, EyeOff, FileDown, FileUp, FlipHorizontal2, FlipVertical2,
  FolderOpen, Search, Group, History, Home, Layers, Maximize, MousePointer2, Move, RotateCw, PencilLine, PenTool, Pyramid, Redo2, Sparkles, Star, Torus, Trash2, Triangle, Type, Undo2, Ungroup,
  type LucideIcon,
} from '@/components/icons'
import { parseNumber } from './dimensionValue'
import { NumberField as NumField, NumericInput } from './NumericField'
import { shapePreviewUrl } from './shapePreview'
import SolidModelerViewport, { type FacePick, type PlanePick, type TransformMode, type ViewName, type ViewportApi } from './SolidModelerViewport'
import { makeSketchTube } from './sketch/tube'
import SketchEditor, { type ExtrudeRequest, type RevolveRequest } from './sketch/SketchEditor'
import {
  applySketchExtrusion, applySketchRevolve, coplanarSketchRefs, materializeFeatures, faceFrame, findSketchOnPlane, planeOfSketch, planeReferences, revolveFromSelection,
  sketchFromExtrusion, sketchRegionsOf, type RegionSel, smallestRegionAt, STANDARD_PLANES, toPlane, upsertSketch, type SketchPlane,
} from './sketch/plane'
import { analyzeSketch, interiorPoint, regionContains, type P, type SketchEntity } from './sketch/geom2d'
import SolidModelerAIPanel from './SolidModelerAIPanel'
import SolidModelShareDialog from './SolidModelShareDialog'
import SolidModelLibrary from './SolidModelLibrary'
import PresenceAvatars from '@/components/PresenceAvatars'
import { useResourcePresence } from '@/hooks/useResourcePresence'
import SolidModelArDialog from './SolidModelArDialog'
import SolidRenderDialog from './SolidRenderDialog'
import { MATERIALS } from './materials'
import { useSolidProject, type SaveStatus } from './useSolidProject'
import { editableEdges, edgeLength, resizeEdge, supportsEdgeFillet, exportSTL, worldBox } from './geometry'
import {
  alignObjects, createPrimitive, dropToPlate, duplicateObjects, groupObjects, mirrorObjects, uid, ungroupObject, type AlignMode,
} from './sceneOps'
import type { PrimitiveDef, PrimitiveKind, PrimitiveObject, SceneObject, Vec3 } from './types'
import { attachedFaceDepth, attachedFaceReferences, extrusionDepth, objectExtent, refreshParametricScene, resizeObject, sceneParent, setExtrusionDepth, updateSceneObject } from './parametricScene'
import { COLOR_SWATCHES, KIND_LABEL, PRIMITIVES } from './types'
import { ModelToolStrip, type ModelTool } from './ModelToolStrip'
import { tl } from '@/i18n/tl'

const ICONS: Record<PrimitiveKind | 'group', LucideIcon> = {
  polyhedron: Pyramid, box: Box, cylinder: Cylinder, sphere: Circle, cone: Cone, pyramid: Pyramid, hemisphere: Circle,
  wedge: Triangle, torus: Torus, tube: Donut, star: Star, text: Type, group: Group, extrusion: PenTool, sketch: PencilLine, revolve: Torus,
}

interface SketchSession {
  plane: SketchPlane
  refs: [P, P][]
  /** Edges of the solids on the plane: they close regions together with the strokes. */
  boundary: [P, P][]
  resume?: SketchEntity[]
  /** The sketch object that mirrors this session in the scene (created as soon as something is drawn). */
  sketchId?: string
  /** Open straight in the revolve tool. */
  startRevolve?: boolean
}

function canEditSketch(obj: PrimitiveObject): boolean {
  return !!obj.params.source || (obj.kind === 'extrusion' && (!!obj.params.sketch || !!obj.params.profile?.length))
}

/** Set (or clear) the parametric link of one feature, wherever it sits (top level or a group child). */
function withSource(objects: SceneObject[], id: string, source: NonNullable<PrimitiveObject['params']['source']>): SceneObject[] {
  const apply1 = (o: SceneObject): SceneObject => {
    if (o.kind === 'group') return { ...o, children: o.children.map(apply1) }
    return o.id === id ? { ...o, params: { ...o.params, source } } : o
  }
  return objects.map(apply1)
}

function download(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || tl("modello")

// ── Small inputs ───────────────────────────────────────────────────────────

/** Scale: a frame with a grab handle on each corner. */
const ScaleHandlesIcon = ({ className }: { className?: string }) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
    <rect x="5" y="5" width="14" height="14" />
    {[[2.5, 2.5], [18, 2.5], [2.5, 18], [18, 18]].map(([x, y]) => <rect key={`${x}-${y}`} x={x} y={y} width="3.5" height="3.5" rx="0.5" fill="currentColor" />)}
  </svg>
)
/** Extrude: wireframe cube with its top face selected. */
const ExtrudeFaceIcon = ({ className }: { className?: string }) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
    <path d="M12 12v9M4 16.5l8 4.5 8-4.5V7.5" opacity="0.85" />
    <path d="M4 7.5v9" opacity="0.85" />
    <path d="M12 3 20 7.5 12 12 4 7.5Z" fill="currentColor" fillOpacity="0.4" />
  </svg>
)

const MODE_BUTTONS = [
  ['select', MousePointer2, tl("Seleziona"), 'Esc'],
  ['move', Move, tl("Muovi: frecce sugli assi, dischi sulle facce"), 'M'],
  ['rotate', RotateCw, tl("Ruota: anelli sui tre assi (Shift = passi di 1°)"), 'R'],
  ['scale', ScaleHandlesIcon, tl("Scala: angoli proporzionali, facce simmetriche"), 'S'],
  ['extrude', ExtrudeFaceIcon, tl("Estrudi: clic su una faccia (solido, sketch o linea chiusa), poi scrivi la quota"), 'E'],
] as const

/** Always-visible, translucent list of the scene in the viewport: folders (3D bodies / holes / sketches) of small buttons, collapsible. */
function SceneOutliner({ objects, selection, onSelect, onToggleHidden }: { objects: SceneObject[]; selection: string[]; onSelect: (ids: string[]) => void; onToggleHidden: (ids: string[], hidden: boolean) => void }) {
  const [open, setOpen] = useState(false)
  const [closed, setClosed] = useState<Record<string, boolean>>({})
  const [searching, setSearching] = useState(false)
  const [query, setQuery] = useState('')
  const anchor = useRef<string | null>(null)
  const q = query.trim().toLocaleLowerCase('it')
  const matches = (o: SceneObject) => !q || o.name.toLocaleLowerCase('it').includes(q) || KIND_LABEL[o.kind as keyof typeof KIND_LABEL]?.toLocaleLowerCase('it').includes(q)
  const folders = [
    { id: 'bodies', label: tl("Corpi 3D"), items: objects.filter(o => o.kind !== 'sketch' && !o.hole && matches(o)) },
    { id: 'holes', label: tl("Fori"), items: objects.filter(o => o.kind !== 'sketch' && o.hole && matches(o)) },
    { id: 'sketches', label: tl("Sketch"), items: objects.filter(o => o.kind === 'sketch' && matches(o)) },
  ].filter(f => f.items.length)
  // Visible order (folders top to bottom): the range for Shift + click.
  const order = folders.filter(f => !closed[f.id]).flatMap(f => f.items.map(o => o.id))
  const visibleIds = folders.flatMap(f => f.items.map(o => o.id))
  const clickItem = (e: React.MouseEvent, id: string) => {
    const from = anchor.current ?? selection[0] ?? null
    if (e.shiftKey && from && order.includes(from) && order.includes(id)) {
      const a = order.indexOf(from), b = order.indexOf(id)
      const range = order.slice(Math.min(a, b), Math.max(a, b) + 1)
      onSelect(e.ctrlKey || e.metaKey ? [...new Set([...selection, ...range])] : range)
      return
    }
    anchor.current = id
    if (e.shiftKey || e.ctrlKey || e.metaKey) onSelect(selection.includes(id) ? selection.filter(x => x !== id) : [...selection, id])
    else onSelect([id])
  }
  const chip = 'pointer-events-auto bg-[rgba(255,255,255,0.72)] text-[#374151] backdrop-blur-sm'
  if (!objects.length) return null
  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} title={tl("Mostra gli oggetti")} aria-label={tl("Mostra gli oggetti")}
        className={`${chip} absolute left-3 top-14 z-10 flex items-center gap-1.5 rounded-full py-1 pl-2.5 pr-2 text-[11px] font-semibold text-[#4b5563] hover:bg-[rgba(255,255,255,0.92)]`}>
        <Layers className="h-3.5 w-3.5" /> {tl("Oggetti")} · {objects.length} <ChevronRight className="h-3.5 w-3.5" />
      </button>
    )
  }
  return (
    <div className="pointer-events-none absolute bottom-14 left-3 top-14 z-10 flex w-48 flex-col">
      <div className="mb-1 flex items-center justify-between">
        <p className={`${chip} flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[10px] font-semibold text-[#4b5563]`}><Layers className="h-3 w-3" /> {tl("Oggetti")} ({objects.length})</p>
        <button type="button" onClick={() => { setSearching(s => !s); if (searching) setQuery('') }} title={tl("Cerca tra gli oggetti")} aria-label={tl("Cerca tra gli oggetti")} aria-pressed={searching} className={`${chip} ml-auto mr-1 rounded-full p-1 text-[#4b5563] hover:bg-[rgba(255,255,255,0.92)] ${searching ? '!bg-[#2a2c33] !text-white' : ''}`}><Search className="h-3.5 w-3.5" /></button>
        <button type="button" onClick={() => setOpen(false)} title={tl("Comprimi gli oggetti")} aria-label={tl("Comprimi gli oggetti")} className={`${chip} rounded-full p-1 text-[#4b5563] hover:bg-[rgba(255,255,255,0.92)]`}><ChevronLeft className="h-3.5 w-3.5" /></button>
      </div>
      {searching && (
        <div className="pointer-events-auto mb-1 flex items-center gap-1">
          <SearchPill
            autoFocus
            value={query}
            onValueChange={setQuery}
            onKeyDown={e => { e.stopPropagation(); if (e.key === 'Escape') { setSearching(false); setQuery('') } }}
            placeholder={tl("Cerca oggetti…")}
            aria-label={tl("Cerca oggetti")}
            className="min-w-0 flex-1"
          />
          <button type="button" disabled={!visibleIds.length} onClick={() => onSelect(visibleIds)} title={tl("Seleziona tutti i risultati")} className={`${chip} shrink-0 rounded-full px-2 py-1 text-[10px] font-semibold text-[#4b5563] hover:bg-[rgba(255,255,255,0.92)] disabled:opacity-40`}>{tl("Tutti")} ({visibleIds.length})</button>
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto pb-2 pr-1">
        {q && !visibleIds.length && <p className={`${chip} rounded-xl px-2 py-1.5 text-[11px] text-[#4b5563]`}>{tl("Nessun oggetto trovato.")}</p>}
        {folders.map(f => {
          const allHidden = f.items.every(o => o.hidden)
          return (
            <div key={f.id} className="mb-1.5">
              <div className="flex items-center gap-1">
                <button type="button" onClick={() => setClosed(c => ({ ...c, [f.id]: !c[f.id] }))} aria-expanded={!closed[f.id]} className={`${chip} flex min-w-0 flex-1 items-center gap-1 rounded-full px-2 py-1 text-left text-[10px] font-semibold text-[#4b5563] hover:bg-[rgba(255,255,255,0.92)]`}>
                  {closed[f.id] ? <ChevronRight className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                  <Folder className="h-3 w-3" /> <span className="truncate">{f.label}</span> <span className="ml-auto font-normal text-[#4b5563]">{f.items.length}</span>
                </button>
                <button type="button" title={allHidden ? tl("Mostra tutti") : tl("Nascondi tutti")} aria-label={allHidden ? tl("Mostra tutti") : tl("Nascondi tutti")} onClick={() => onToggleHidden(f.items.map(o => o.id), !allHidden)} className={`${chip} rounded-full p-1 text-[#4b5563] hover:bg-[rgba(255,255,255,0.92)]`}>
                  {allHidden ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
                </button>
              </div>
              {!closed[f.id] && (
                <div className="mt-0.5 flex flex-col gap-0.5 pl-2">
                  {f.items.map(o => {
                    const Icon = ICONS[o.kind]
                    const sel = selection.includes(o.id)
                    return (
                      <div key={o.id} className={`pointer-events-auto flex items-center rounded-full backdrop-blur-sm ${sel ? 'bg-[#2a2c33] text-white' : 'bg-[rgba(255,255,255,0.72)] text-[#374151] hover:bg-[rgba(255,255,255,0.92)]'} ${o.hidden ? 'opacity-55' : ''}`}>
                        <button
                          type="button"
                          title={o.name}
                          onClick={e => clickItem(e, o.id)}
                          className={`flex min-w-0 flex-1 items-center gap-1.5 py-1 pl-2 text-left text-[11px] ${sel ? 'font-semibold' : ''}`}
                        >
                          <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: o.hole ? '#a3a3a3' : o.color }} />
                          <Icon className="h-3 w-3 shrink-0 opacity-70" />
                          <span className="truncate">{o.name}</span>
                        </button>
                        <button type="button" title={o.hidden ? tl("Mostra") : tl("Nascondi")} aria-label={o.hidden ? tl("Mostra") : tl("Nascondi")} aria-pressed={!!o.hidden} onClick={() => onToggleHidden([o.id], !o.hidden)} className={`rounded-full p-1.5 ${sel ? "text-white/80 hover:text-white" : "text-[#4b5563] hover:text-[#111827]"}`}>
                          {o.hidden ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
                        </button>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}

function ToolButton({ icon: Icon, label, onClick, disabled, shortcut }: {
  icon: LucideIcon; label: string; onClick: () => void; disabled?: boolean; shortcut?: string
}) {
  return (
    <IconButton
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={shortcut ? `${label} (${shortcut})` : label}
      aria-label={label}
      tone="neutral"
      surface="ghost"
      size="sm"
      className="shrink-0 rounded-full"
    >
      <Icon />
    </IconButton>
  )
}

// A group of controls on the darker well (owner standard 2026-12-01); the active tool is the lighter `ds-selected` item.
const WELL = 'ds-toolbar-well flex shrink-0 items-center gap-0.5 rounded-full p-1'

// ── Main ───────────────────────────────────────────────────────────────────

/** `student`: session-student editor (own projects, no class/public sharing). */
export default function SolidModeler({ leading, student = false }: { leading?: ReactNode; student?: boolean }) {
  const [hist, setHist] = useState<{ past: SceneObject[][]; present: SceneObject[]; future: SceneObject[][] }>(
    () => ({ past: [], present: [], future: [] }),
  )
  const objects = hist.present
  const [selection, setSelection] = useState<string[]>([])
  const [edgeMode, setEdgeMode] = useState(false)
  const [selectedEdge, setSelectedEdge] = useState<string | null>(null)
  const [snap, setSnap] = useState(1)
  const [panel, setPanel] = useState<'shape' | 'history' | 'ai'>('shape')
  const [toolGroup, setToolGroup] = useState<'create' | 'modify' | 'align'>('create')
  const [panelOpen, setPanelOpen] = useState(true)
  const [hover, setHover] = useState<string | null>(null)
  const [inLibrary, setInLibrary] = useState(true)
  const [shareId, setShareId] = useState<string | null>(null)
  const [arOpen, setArOpen] = useState<{ id: string | null } | null>(null)
  const [aiHighlight, setAiHighlight] = useState<string[]>([])
  const [sketch, setSketch] = useState<SketchSession | null>(null)
  const [pickingPlane, setPickingPlane] = useState(false)
  const [regionPick, setRegionPick] = useState<{ id: string; index: RegionSel } | null>(null)
  const [tubeDiameter, setTubeDiameter] = useState(4)
  const [extrudeDepth, setExtrudeDepth] = useState('10')
  const extrusionValue = parseNumber(extrudeDepth) ?? 0
  const [extrudeSym, setExtrudeSym] = useState(false)
  const [renderOpen, setRenderOpen] = useState(false)
  const [extrudeThrough, setExtrudeThrough] = useState(false)
  const [show3d, setShow3d] = useState(false)
  const [transformMode, setTransformMode] = useState<TransformMode>('select')
  const preview3d = useRef<ViewportApi | null>(null)
  const [revPreview, setRevPreview] = useState<RevolveRequest | null>(null)
  const lastSketchView = useRef<{ center: P; pxPerMm: number } | null>(null)
  const sketchBefore = useRef<SceneObject[] | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const sketchRef = useRef<SketchSession | null>(null)
  const [sketchPanelHost, setSketchPanelHost] = useState<HTMLDivElement | null>(null)
  const [sketchHeaderHost, setSketchHeaderHost] = useState<HTMLDivElement | null>(null)
  const [sketchPanelOpen, setSketchPanelOpen] = useState(true)
  const [sketchExtrusion, setSketchExtrusion] = useState<ExtrudeRequest | null>(null)
  const [sketchToolsHost, setSketchToolsHost] = useState<HTMLDivElement | null>(null)
  const viewport = useRef<ViewportApi | null>(null)
  const objectsRef = useRef(objects)
  objectsRef.current = objects
  const runStartIds = useRef<Set<string>>(new Set())
  const fileInput = useRef<HTMLInputElement>(null)

  // ── History (single pure state: safe under StrictMode double-invoked updaters) ──
  const apply = useCallback((next: SceneObject[], record = true, baseline?: SceneObject[], geometryBaseline?: SceneObject[]) => {
    const previous = objectsRef.current
    if (next === previous && !baseline) return
    const result = next === previous ? { objects: next, lost: [] } : refreshParametricScene(geometryBaseline ?? previous, next)
    if (result.lost.length) setNotice(tl("Quote da verificare. Geometria precedente mantenuta per: {0}", [...new Set(result.lost)].join(', ')))
    objectsRef.current = result.objects
    setHist(h => record
      ? { past: [...h.past.slice(-99), baseline ?? previous], present: result.objects, future: [] }
      : { ...h, present: result.objects })
  }, [])
  const undo = useCallback(() => {
    setHist(h => h.past.length
      ? { past: h.past.slice(0, -1), present: h.past[h.past.length - 1], future: [h.present, ...h.future] }
      : h)
  }, [])
  const redo = useCallback(() => {
    setHist(h => h.future.length
      ? { past: [...h.past, h.present], present: h.future[0], future: h.future.slice(1) }
      : h)
  }, [])
  const resetScene = useCallback((present: SceneObject[]) => {
    const scene = materializeFeatures(present)
    objectsRef.current = scene
    sketchBefore.current = null
    setSketch(null)
    setHist({ past: [], present: scene, future: [] })
    setSelection([])
    setTimeout(() => viewport.current?.setView('home'), 0)
  }, [])
  const snapshot = useCallback(() => viewport.current?.snapshot() ?? null, [])
  // Deep link (e.g. from the Files drive): ?model=<id> opens that project instead of the last one.
  const [searchParams, setSearchParams] = useSearchParams()
  const [initialId] = useState(() => searchParams.get('model'))
  useEffect(() => {
    if (!searchParams.has('model')) return
    const next = new URLSearchParams(searchParams)
    next.delete('model')
    setSearchParams(next, { replace: true })
  }, [searchParams, setSearchParams])
  const project = useSolidProject({ objects, resetScene, snapshot, student, initialId })
  // Landing = library of saved projects; a deep link (?model=) goes straight to the editor.
  useEffect(() => { if (initialId) setInLibrary(false) }, [initialId])
  const inLibraryRef = useRef(true)
  inLibraryRef.current = inLibrary
  const openFromLibrary = async (id: string) => {
    await project.openProject(id)
    setInLibrary(false)
  }
  const newFromLibrary = async () => {
    await project.newProject()
    setInLibrary(false)
  }
  const goLibrary = async () => {
    setSketch(null)
    setPickingPlane(false)
    await project.save()
    setInLibrary(true)
  }
  const modelPresence = useResourcePresence('model3d', project.projectId, student ? 'student' : 'teacher')

  // Drop selection ids that no longer exist (undo, AI edits).
  useEffect(() => {
    setSelection(sel => {
      const next = sel.filter(id => objects.some(o => o.id === id))
      return next.length === sel.length ? sel : next
    })
  }, [objects])

  const openShare = async () => {
    const id = await project.ensureSaved()
    if (id) setShareId(id)
  }

  // Teachers and students get a public QR code for any phone (the project is saved first).
  const openAr = async () => {
    const id = await project.ensureSaved()
    if (id) setArOpen({ id })
  }

  const selected = useMemo(() => objects.filter(o => selection.includes(o.id)), [objects, selection])
  const single = selected.length === 1 ? selected[0] : null

  useEffect(() => { if (!single || single.kind === 'sketch' || transformMode !== 'select') setEdgeMode(false) }, [single, transformMode])
  const activeEdge = edgeMode && selectedEdge && single ? editableEdges(single).find(e => e.id === selectedEdge) : undefined
  useEffect(() => { setSelectedEdge(null) }, [selection.join(',')])
  const commitEdgeLength = (id: string, value: number) => {
    if (!single) return
    const edge = editableEdges(single).find(e => e.id === id)
    if (edge) updateSelected(o => resizeEdge(o, edge, value))
  }

  // ── Operations ──
  const addPrimitive = useCallback((def: PrimitiveDef, at: [number, number] = [0, 0]) => {
    const obj = createPrimitive(def, at, objectsRef.current)
    apply([...objectsRef.current, obj])
    setSelection([obj.id])
    setPanel('shape')
  }, [apply])

  const updateSelected = (fn: (o: SceneObject) => SceneObject) =>
    apply(objectsRef.current.map(o => (selection.includes(o.id) ? fn(o) : o)))

  const doDelete = () => { if (selection.length) { apply(objects.filter(o => !selection.includes(o.id))); setSelection([]) } }
  const doDuplicate = () => {
    if (!selection.length) return
    const r = duplicateObjects(objects, selection)
    apply(r.objects); setSelection(r.newIds)
  }
  const doGroup = () => {
    const r = groupObjects(objects, selection)
    if (r.groupId) { apply(r.objects); setSelection([r.groupId]) }
  }
  const doUngroup = () => {
    if (!single || single.kind !== 'group') return
    const r = ungroupObject(objects, single.id)
    apply(r.objects); setSelection(r.newIds)
  }
  const doDrop = () => selection.length && apply(dropToPlate(objects, selection))
  const doAlign = (axis: 0 | 1 | 2, mode: AlignMode) => apply(alignObjects(objects, selection, axis, mode))
  const doMirror = (axis: 0 | 1 | 2) => selection.length && apply(mirrorObjects(objects, selection, axis))
  const nudge = (d: Vec3) => updateSelected(o => ({ ...o, position: o.position.map((v, i) => Math.round((v + d[i]) * 100) / 100) as Vec3 }))

  const exportJson = () => download(new Blob([JSON.stringify({ format: 'golinelli-solid-modeler', version: 1, name: project.name, objects }, null, 2)], { type: 'application/json' }), `${slug(project.name)}.json`)
  const importJson = async (file: File) => {
    try {
      const data = JSON.parse(await file.text())
      const list = Array.isArray(data) ? data : data.objects
      if (!Array.isArray(list)) throw new Error('formato')
      apply([...objects, ...list]); setSelection(list.map((o: SceneObject) => o.id))
    } catch {
      window.alert('File non valido: serve un JSON esportato dal modellatore.')
    }
  }
  const doExportSTL = () => {
    const targets = selected.length ? selected : objects
    if (!targets.some(o => !o.hole && o.kind !== 'sketch')) return
    download(exportSTL(targets), `${slug(project.name)}.stl`)
  }

  // ── Sketch ──
  const sketchRefs = (list: SceneObject[], plane: SketchPlane, sketchId?: string): [P, P][] =>
    [...planeReferences(list, plane), ...coplanarSketchRefs(list, plane, sketchId)]
  /** Reopen an existing sketch: its strokes come back fully editable. */
  const openSketchObject = useCallback((obj: PrimitiveObject, startRevolve = false) => {
    const plane = planeOfSketch(obj)
    setPickingPlane(false)
    setEdgeMode(false)
    sketchBefore.current = null
    const boundary = attachedFaceReferences(objectsRef.current, obj) ?? obj.params.sketch?.boundary ?? planeReferences(objectsRef.current, plane)
    setSketch({ plane, refs: [...boundary, ...sketchRefs(objectsRef.current, plane, obj.id)], boundary, resume: obj.params.sketch?.entities ?? [], sketchId: obj.id, startRevolve })
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const startSketch = useCallback((plane: SketchPlane) => {
    // One sketch per plane: drawing again on a plane that already has a sketch reopens it instead of stacking a new, empty one.
    const existing = findSketchOnPlane(objectsRef.current, plane)
    if (existing) {
      openSketchObject(existing)
      setNotice(tl("Su questo piano c'è già «{0}»: l'ho riaperto, puoi continuare a modificarlo.", existing.name))
      return
    }
    setPickingPlane(false)
    setSelection([])
    setEdgeMode(false)
    sketchBefore.current = null
    setSketch({ plane, refs: sketchRefs(objectsRef.current, plane), boundary: planeReferences(objectsRef.current, plane) })
  }, [openSketchObject]) // eslint-disable-line react-hooks/exhaustive-deps
  const onPickPlane = useCallback((pick: PlanePick) => {
    const obj = pick.objectId ? objectsRef.current.find(o => o.id === pick.objectId) : null
    startSketch(obj ? faceFrame(obj, pick.normal, pick.triangles) : STANDARD_PLANES.top)
  }, [startSketch])
  /** «Sketch 2D»: edit the selected sketch, otherwise choose a plane. */
  const sketchButton = () => {
    if (single?.kind === 'sketch') { openSketchObject(single); return }
    setSketch(null)
    setPickingPlane(p => !p)
  }
  const onSketchView = useCallback((center: P, pxPerMm: number) => {
    lastSketchView.current = { center, pxPerMm }
    if (sketch) viewport.current?.setSketchCamera({ plane: sketch.plane, center, pxPerMm })
  }, [sketch])
  useEffect(() => {
    if (!sketch) { viewport.current?.setSketchCamera(null); setRevPreview(null); setShow3d(false) }
  }, [sketch])
  useEffect(() => {
    if (!show3d) return
    const t = window.setTimeout(() => preview3d.current?.setView('home'), 60)
    return () => window.clearTimeout(t)
  }, [show3d])
  sketchRef.current = sketch
  useEffect(() => {
    if (!notice) return
    const t = setTimeout(() => setNotice(null), 7000)
    return () => clearTimeout(t)
  }, [notice])

  /** Keep sketch edits and all their dependent bodies in the same scene revision. */
  const autosaveSketch = useCallback((entities: SketchEntity[]) => {
    const sk = sketchRef.current
    if (!sk) return
    const previous = objectsRef.current
    const result = upsertSketch(previous, sk.plane, entities, sk.sketchId, sk.boundary)
    if (result.objects !== previous) {
      sketchBefore.current ??= previous
      apply(result.objects, false)
    }
    if (result.id && result.id !== sk.sketchId) {
      sketchRef.current = { ...sk, sketchId: result.id }
      setSketch(sketchRef.current)
    }
  }, [apply])

  const recordSketchRevision = () => {
    const before = sketchBefore.current
    sketchBefore.current = null
    if (before) apply(objectsRef.current, true, before)
  }

  const finishSketch = (entities: SketchEntity[]) => {
    if (!sketchRef.current) return
    autosaveSketch(entities)
    recordSketchRevision()
    const id = sketchRef.current.sketchId
    setSelection(id && objectsRef.current.some(o => o.id === id) ? [id] : [])
    setRegionPick(null)
    setSketch(null)
    setPanel('shape')
  }
  /** «Modifica sketch» on an extrusion / revolve: opens the sketch it was made from (older extrusions get one made from their stored outline). */
  const editFeatureSketch = (obj: PrimitiveObject) => {
    const src = obj.params.source
    const linked = src ? objects.find(o => o.id === src.sketchId && o.kind === 'sketch') as PrimitiveObject | undefined : undefined
    if (linked) { openSketchObject(linked); return }
    const t = sketchFromExtrusion(obj, sceneParent(objects, obj.id))
    if (!t) return
    const made = upsertSketch(objects, t.plane, t.entities)
    if (!made.id) return
    const linkedObjects = withSource(made.objects, obj.id, { sketchId: made.id, points: t.regionPoints, op: 'extrude', lo: t.lo, hi: t.hi })
    apply(linkedObjects)
    setPickingPlane(false)
    setEdgeMode(false)
    setSketch({ plane: t.plane, refs: planeReferences(linkedObjects, t.plane), boundary: planeReferences(linkedObjects, t.plane), resume: t.entities, sketchId: made.id })
  }
  const regionIndex = single && regionPick?.id === single.id ? regionPick.index : null
  /** One extrusion per selected sketch (all their closed profiles), same distance for all. */
  const extrudeMany = (t: number) => {
    let list = objects
    const made: string[] = []
    for (const o of selected) {
      if (o.kind !== 'sketch') continue
      const res = applySketchExtrusion(list, o.id, null, t, { symmetric: extrudeSym })
      if (res) { list = res.objects; made.push(...res.selectIds) }
    }
    if (!made.length) return
    apply(list)
    setSelection(made)
  }
  const revolveMessage = (error: string) => (error === 'crosses'
    ? tl("La forma attraversa l'asse: l'asse deve stare su un lato (o sul bordo) della forma.")
    : error === 'nothing' ? tl("Seleziona almeno un segmento o una curva da ruotare.") : tl("Impossibile creare il solido di rotazione."))
  const throughDepthOf = (sk: PrimitiveObject) => attachedFaceDepth(objects, sk)
  const runExtrude = (t: number) => {
    if (single?.kind !== 'sketch') return
    const throughDepth = extrudeThrough ? throughDepthOf(single) : null
    const res = applySketchExtrusion(objects, single.id, regionIndex, throughDepth === null ? t : -throughDepth, { symmetric: extrudeSym, through: throughDepth !== null })
    if (!res) return
    apply(res.objects)
    setSelection(res.selectIds)
  }
  const extrudeFromEditor = ({ indices, depth, symmetric }: ExtrudeRequest) => {
    const id = sketchRef.current?.sketchId
    if (!id) return false
    const result = applySketchExtrusion(objectsRef.current, id, indices, depth, { symmetric })
    if (!result) return false
    recordSketchRevision()
    apply(result.objects)
    setSelection(result.selectIds)
    setSketch(null)
    setRegionPick(null)
    setPanel('shape')
    return true
  }
  /** Revolve picked in the sketch editor: the solid is made and shown in 3D while the sketch stays open (hybrid mode). */
  const revolveFromEditor = (req: RevolveRequest): string | null => {
    const sk = sketchRef.current
    if (!sk) return null
    autosaveSketch(req.entities)
    const id = sketchRef.current?.sketchId
    if (!id) return tl("Lo sketch è vuoto.")
    const res = applySketchRevolve(objectsRef.current, id, req.ids, req.axis, req.angle, req.mode, req.axisId)
    if (!res) return tl("Impossibile creare il solido di rotazione.")
    if (res.error) return revolveMessage(res.error)
    recordSketchRevision()
    apply(res.objects)
    setRevPreview(null)
    setShow3d(true)
    setNotice(tl("Solido di rotazione creato e collegato allo sketch: lo vedi nell'anteprima 3D."))
    return null
  }
  /** Live 3D preview of the revolve being set up (hybrid mode). Returns an error text when it cannot be built. */
  const previewRevolve = useCallback((req: RevolveRequest | null): string | null => {
    setRevPreview(req)
    if (!req) return null
    const sk = sketchRef.current
    if (!sk) return null
    const probe = upsertSketch(objectsRef.current, sk.plane, req.entities, sk.sketchId, sk.boundary)
    const obj = probe.id ? probe.objects.find(o => o.id === probe.id) as PrimitiveObject | undefined : undefined
    if (!obj) return null
    const made = revolveFromSelection(obj, req.ids, req.axis, req.angle, req.mode === 'cut', '#7c3aed', tl("Anteprima"))
    return typeof made === 'string' ? revolveMessage(made) : null
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const previewObject = useMemo<PrimitiveObject | null>(() => {
    if (!revPreview || !sketch) return null
    const probe = upsertSketch(objects, sketch.plane, revPreview.entities, sketch.sketchId)
    const skObj = probe.id ? probe.objects.find(o => o.id === probe.id) as PrimitiveObject | undefined : undefined
    if (!skObj) return null
    const made = revolveFromSelection(skObj, revPreview.ids, revPreview.axis, revPreview.angle, revPreview.mode === 'cut', '#7c3aed', tl("Anteprima"))
    return typeof made === 'string' ? null : { ...made, id: 'revolve-preview', hole: false }
  }, [revPreview, sketch, objects])
  /** Live preview of the typed extrusion distance (while dragging the arrow the viewport previews it itself). */
  const extrudePreview = useMemo(() => {
    if (sketch?.sketchId && sketchExtrusion) {
      const { indices, depth, symmetric } = sketchExtrusion
      return applySketchExtrusion(objects, sketch.sketchId, indices, depth, { symmetric, preview: true, dragId: 'extrude-preview' })?.objects ?? null
    }
    if (transformMode !== 'extrude' || sketch || single?.kind !== 'sketch') return null
    if (objects.some(o => o.id === 'extrude-preview')) return null
    const t = extrusionValue
    if (!Number.isFinite(t) || Math.abs(t) < 0.05) return null
    return applySketchExtrusion(objects, single.id, regionIndex, t, { symmetric: extrudeSym, preview: true, dragId: 'extrude-preview' })?.objects ?? null
  }, [transformMode, sketch, sketchExtrusion, single, objects, extrusionValue, extrudeSym, regionIndex])
  const viewportObjects = useMemo(() => extrudePreview ?? (previewObject ? [...objects, previewObject] : objects), [objects, previewObject, extrudePreview])
  /** Extrude mode: any planar face of a solid becomes a (linked) sketch region ready to be extruded. */
  const onPickFace = useCallback((pick: FacePick) => {
    const list = objectsRef.current
    const obj = list.find(o => o.id === pick.objectId)
    if (!obj) return
    const facePlane = faceFrame(obj, pick.normal, pick.triangles)
    // A plane that already holds a sketch keeps ITS 2D frame: every coplanar face is expressed in that frame.
    const existing = findSketchOnPlane(list, facePlane)
    const plane = existing ? planeOfSketch(existing) : facePlane
    const at = toPlane(plane, pick.point).p
    const indexAt = (sk: PrimitiveObject) => {
      const r = smallestRegionAt(sketchRegionsOf(sk).regions, at)
      return r ? sketchRegionsOf(sk).regions.indexOf(r) : -1
    }
    // Shift / Ctrl + click: add (or remove) a coplanar face to the faces already picked, to extrude them together.
    const cur = regionPick ? list.find(o => o.id === regionPick.id && o.kind === 'sketch') as PrimitiveObject | undefined : undefined
    if (pick.additive && cur) {
      if (!existing || existing.id !== cur.id) { setNotice(tl("Per estrudere più facce insieme devono essere complanari (sullo stesso piano).")); return }
      const prevIdx = regionPick!.index == null ? [] : Array.isArray(regionPick!.index) ? regionPick!.index : [regionPick!.index]
      const prevPts = prevIdx.map(i => sketchRegionsOf(cur).regions[i]).filter(Boolean).map(r => interiorPoint(r.outer) as P)
      let sk = cur
      let work = list
      if (indexAt(sk) < 0) {
        const refs2 = planeReferences(list, plane)
        const flat2: SketchEntity[] = refs2.slice(0, 600).map(([a, b], i) => ({ id: `f${i}`, type: 'line', a, b }))
        const hit2 = smallestRegionAt(analyzeSketch(flat2).regions.filter(r => regionContains(r, at)), at)
        if (!hit2) { setNotice(tl("Questa faccia non ha un contorno chiuso che si possa estrudere.")); return }
        const add: SketchEntity[] = [hit2.outer, ...hit2.holes].map(pts => ({ id: uid('e'), type: 'polyline', pts: pts.map(q => [q[0], q[1]] as P), closed: true }) as SketchEntity)
        const made2 = upsertSketch(list, plane, [...(cur.params.sketch?.entities ?? []), ...add], cur.id, refs2)
        if (!made2.id) return
        work = made2.objects
        apply(work)
        sk = work.find(o => o.id === made2.id) as PrimitiveObject
      }
      const regs = sketchRegionsOf(sk).regions
      const idxOf = (pt: P) => { const r = smallestRegionAt(regs.filter(q => regionContains(q, pt)), pt); return r ? regs.indexOf(r) : -1 }
      const next = new Set(prevPts.map(idxOf).filter(i => i >= 0))
      const here = indexAt(sk)
      if (here >= 0) { if (next.has(here) && next.size > 1) next.delete(here); else next.add(here) }
      const arr = [...next].sort((a, b) => a - b)
      setSelection([sk.id])
      setRegionPick({ id: sk.id, index: arr.length === 1 ? arr[0] : arr })
      return
    }
    if (existing) {
      const i = indexAt(existing)
      if (i >= 0) { setSelection([existing.id]); setRegionPick({ id: existing.id, index: i }); return }
    }
    const refs = planeReferences(list, plane)
    const flat: SketchEntity[] = refs.slice(0, 600).map(([a, b], i) => ({ id: `f${i}`, type: 'line', a, b }))
    const hit = smallestRegionAt(analyzeSketch(flat).regions.filter(r => regionContains(r, at)), at)
    if (!hit) { setNotice(tl("Questa faccia non ha un contorno chiuso che si possa estrudere.")); return }
    const loops = [hit.outer, ...hit.holes]
    const entities: SketchEntity[] = loops.map(pts => ({ id: uid('e'), type: 'polyline', pts: pts.map(q => [q[0], q[1]] as P), closed: true }) as SketchEntity)
    const made = upsertSketch(list, plane, entities, undefined, refs)
    if (!made.id) return
    const next = made.objects.map(o => (o.id === made.id ? { ...(o as PrimitiveObject), name: tl("Faccia di {0}", obj.name), params: { sketch: { ...(o as PrimitiveObject).params.sketch!, projectedFace: true } } } : o))
    apply(next)
    setSelection([made.id])
    const sk = next.find(o => o.id === made.id) as PrimitiveObject
    setRegionPick({ id: made.id, index: Math.max(0, indexAt(sk)) })
  }, [apply, regionPick]) // eslint-disable-line react-hooks/exhaustive-deps
  // ── Keyboard ──
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (inLibraryRef.current) return
      if (pickingPlane && e.key === 'Escape') { setPickingPlane(false); return }
      if (sketch || pickingPlane) return
      const el = e.target as HTMLElement
      if (el.closest('input, textarea, select, [contenteditable="true"]')) return
      const mod = e.ctrlKey || e.metaKey
      const k = e.key.toLowerCase()
      const step = snap || 1
      if (mod && k === 'z' && !e.shiftKey) { e.preventDefault(); undo() }
      else if ((mod && k === 'y') || (mod && k === 'z' && e.shiftKey)) { e.preventDefault(); redo() }
      else if (mod && k === 'g' && e.shiftKey) { e.preventDefault(); doUngroup() }
      else if (mod && k === 'g') { e.preventDefault(); doGroup() }
      else if (mod && k === 'd') { e.preventDefault(); doDuplicate() }
      else if (mod && k === 'a') { e.preventDefault(); setSelection(objects.map(o => o.id)) }
      else if (k === 'delete' || k === 'backspace') { e.preventDefault(); doDelete() }
      else if (k === 'escape') {
        // Consumed Esc is marked handled; otherwise the platform «Tutta pagina» exits on it.
        if (edgeMode) { e.preventDefault(); setEdgeMode(false) }
        else if (transformMode !== 'select') { e.preventDefault(); setTransformMode('select') }
        else if (selection.length) { e.preventDefault(); setSelection([]) }
      }
      else if (e.key === 'Tab' && single && single.kind !== 'sketch') { e.preventDefault(); viewport.current?.focusDimensions() }
      else if (k === 'm' && !mod) setTransformMode(m => (m === 'move' ? 'select' : 'move'))
      else if (k === 'r' && !mod) setTransformMode(m => (m === 'rotate' ? 'select' : 'rotate'))
      else if (k === 's' && !mod) setTransformMode(m => (m === 'scale' ? 'select' : 'scale'))
      else if (k === 'e' && !mod) setTransformMode(m => (m === 'extrude' ? 'select' : 'extrude'))
      else if (k === 'd' && !mod) doDrop()
      else if (k === 'h' && !mod && selection.length) updateSelected(o => ({ ...o, hole: !o.hole }))
      else if (k === 'f' && !mod) viewport.current?.setView('fit')
      else if (e.key.startsWith('Arrow') && selection.length) {
        e.preventDefault()
        const s = e.shiftKey ? step * 10 : step
        const map: Record<string, Vec3> = mod
          ? { ArrowUp: [0, 0, s], ArrowDown: [0, 0, -s], ArrowLeft: [0, 0, 0], ArrowRight: [0, 0, 0] }
          : { ArrowUp: [0, s, 0], ArrowDown: [0, -s, 0], ArrowLeft: [-s, 0, 0], ArrowRight: [s, 0, 0] }
        nudge(map[e.key])
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const modes: ModelTool[] = MODE_BUTTONS.map(([id, Icon, description, key]) => ({
    id, icon: <Icon />, label: description.split(':')[0], hint: `${description} (${key})`, pressed: !edgeMode && transformMode === id,
    run: () => { setEdgeMode(false); setTransformMode(m => m === id ? 'select' : id) },
  }))
  const create: ModelTool[] = [
    { id: 'sketch', label: tl("Sketch 2D"), icon: <PencilLine />, pressed: pickingPlane, run: sketchButton },
    ...PRIMITIVES.map((def, i) => {
      const Icon = ICONS[def.kind]
      return {
        id: 'primitive-' + i, primitive: i, label: def.label, hint: tl("{0} · Clic per aggiungere o trascina sul piano", def.label),
        icon: <ShapeThumb def={def} className="pointer-events-none h-6 w-6" fallback={<Icon />} />,
        run: () => addPrimitive(def),
      }
    }),
  ]
  const modify: ModelTool[] = [
    { id: 'duplicate', label: tl("Duplica"), hint: tl("Duplica (Ctrl+D)"), icon: <Copy />, run: doDuplicate },
    { id: 'group', label: tl("Raggruppa"), icon: <Group />, run: doGroup, disabled: selection.length < 2 },
    { id: 'ungroup', label: tl("Separa"), icon: <Ungroup />, run: doUngroup, disabled: single?.kind !== 'group' },
    { id: 'edges', label: tl("Spigoli"), icon: <PenTool />, pressed: edgeMode, disabled: !single || single.kind === 'sketch',
      run: () => { setTransformMode('select'); setPanelOpen(true); setPanel('shape'); setEdgeMode(v => !v) } },
    { id: 'mirrorX', label: tl("Specchia X"), icon: <FlipHorizontal2 />, run: () => doMirror(0) },
    { id: 'mirrorY', label: tl("Specchia Y"), icon: <FlipVertical2 />, run: () => doMirror(1) },
    { id: 'drop', label: tl("Appoggia"), icon: <ArrowDownToLine />, run: doDrop },
    { id: 'delete', label: tl("Elimina"), icon: <Trash2 />, run: doDelete },
  ]
  const align: ModelTool[] = [
    { id: 'left', label: tl("Sinistra"), icon: <AlignStartVertical />, run: () => doAlign(0, 'min') },
    { id: 'centerX', label: tl("Centra X"), icon: <AlignCenterVertical />, run: () => doAlign(0, 'center') },
    { id: 'right', label: tl("Destra"), icon: <AlignEndVertical />, run: () => doAlign(0, 'max') },
    { id: 'front', label: tl("Fronte"), icon: <AlignStartHorizontal />, run: () => doAlign(1, 'min') },
    { id: 'centerY', label: tl("Centra Y"), icon: <AlignCenterHorizontal />, run: () => doAlign(1, 'center') },
    { id: 'back', label: tl("Retro"), icon: <AlignEndHorizontal />, run: () => doAlign(1, 'max') },
    { id: 'bottom', label: tl("Base"), icon: <AlignEndHorizontal />, run: () => doAlign(2, 'min') },
    { id: 'centerZ', label: tl("Centra Z"), icon: <AlignCenterHorizontal />, run: () => doAlign(2, 'center') },
    { id: 'top', label: tl("Alto"), icon: <AlignStartHorizontal />, run: () => doAlign(2, 'max') },
  ]
  const commands = toolGroup === 'create' ? create : toolGroup === 'modify'
    ? modify.map(t => ({ ...t, disabled: t.disabled ?? !selection.length }))
    : align.map(t => ({ ...t, disabled: selection.length < 2 }))
  const setView = (v: ViewName) => viewport.current?.setView(v)

  // ── Inspector values ──
  const singleExtent = useMemo(() => single ? objectExtent(single) : null, [single])
  const setExtent = (axis: number, value: number) => {
    if (single) apply(updateSceneObject(objectsRef.current, single.id, o => resizeObject(o, axis, value)))
  }

  const baseZ = single ? Math.round(worldBox(single).min.z * 100) / 100 : 0

  const setParam = (key: keyof PrimitiveObject['params'], value: number | string) =>
    updateSelected(o => (o.kind === 'group' ? o : { ...o, params: { ...o.params, [key]: value } }))

  return (
    <>
    {inLibrary && (
      <SolidModelLibrary
        projects={project.projects}
        loading={project.projectsLoading}
        onOpen={id => void openFromLibrary(id)}
        onNew={() => void newFromLibrary()}
        onDelete={p => { if (window.confirm(tl("Eliminare \"{0}\"? Anche i link condivisi smetteranno di funzionare.", p.name))) void project.deleteProject(p.id) }}
        legacyCount={project.legacy.length}
        onImportLegacy={() => void project.importLegacy()}
        onDismissLegacy={project.dismissLegacy}
        leading={leading}
      />
    )}
    <div className={`flex min-h-0 flex-col bg-slate-50 h-full ${inLibrary ? 'hidden' : ''}`}>
      {/* Toolbar: every group of controls is a darker well (platform control standard) */}
      <div className="relative z-10 flex flex-nowrap items-center gap-2 overflow-x-auto bg-[var(--ds-surface-raised)] px-3 py-2 shadow-[var(--ds-shadow-1)]">
        {leading && <div className="flex shrink-0 items-center gap-1">{leading}</div>}
        <div className="relative flex shrink-0 items-center gap-2">
          <ToolbarButton icon={<FolderOpen />} label={tl("Progetti")} onClick={() => void goLibrary()} />
          <SectionIllustration section="/teacher/3d-lab" compact />
          <input
            value={project.name}
            onChange={e => project.setName(e.target.value)}
            title={tl("Nome del progetto")}
            className="w-28 min-w-0 rounded-full border border-transparent bg-transparent px-2 py-1 text-sm font-semibold text-slate-900 hover:border-slate-200 focus:border-[color:var(--selection-border-hover)] focus:outline-none xl:w-44"
          />
          <SaveBadge status={project.status} />
        </div>
        {sketch ? <div ref={setSketchHeaderHost} className="flex shrink-0 items-center gap-3" /> : <>
        <div className={WELL}>
          <ToolButton icon={Undo2} label={tl("Annulla")} shortcut="Ctrl+Z" onClick={undo} disabled={!hist.past.length} />
          <ToolButton icon={Redo2} label={tl("Ripeti")} shortcut="Ctrl+Y" onClick={redo} disabled={!hist.future.length} />
        </div>
        <SegmentedControl label={tl("Strumenti 3D")} className="shrink-0 flex-nowrap [&>button]:px-2.5" density="compact" value={toolGroup} onChange={v => { setToolGroup(v); setEdgeMode(false) }}
          options={[{ value: 'create', label: tl("Crea") }, { value: 'modify', label: tl("Modifica") }, { value: 'align', label: tl("Allinea") }]} />
        </>}
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <input ref={fileInput} type="file" accept="application/json,.json" className="hidden" onChange={e => { const f = e.target.files?.[0]; if (f) importJson(f); e.target.value = '' }} />
          <div className={WELL}>
          {!sketch && <ToolButton icon={Camera} label={tl("Render")} onClick={() => setRenderOpen(true)} disabled={!objects.some(o => o.kind !== 'sketch' && !o.hole && !o.hidden)} />}
          <ToolbarFullscreenButton />
          <ToolButton icon={FileUp} label={tl("Importa JSON")} onClick={() => fileInput.current?.click()} />
          <ToolButton icon={FileDown} label={tl("Esporta JSON")} onClick={exportJson} disabled={!objects.length} />
          </div>
          {!sketch && <Button
            type="button"
            onClick={() => void openAr()}
            disabled={!objects.some(o => !o.hole && o.kind !== 'sketch')}
            title={tl("Guarda il modello nello spazio con il telefono (QR code)")}
            tone="accent"
            surface="solid"
            density="compact"
            className="ml-1 rounded-full"
          >
            <Smartphone /> AR
          </Button>}
          <PresenceAvatars people={modelPresence.others} className="ml-1" />
          {!student && <Button
            type="button"
            onClick={() => void openShare()}
            title={tl("Condividi con la classe o con un link / QR code")}
            tone="accent"
            surface={project.current && (project.current.public_enabled || project.current.shared_class_ids.length) ? 'soft' : 'outline'}
            density="compact"
            className="ml-1 rounded-full"
          >
            <Share2 /> <span className="max-lg:sr-only">{tl("Condividi")}</span>
          </Button>}
          {!sketch && <Button
            type="button"
            onClick={doExportSTL}
            disabled={!objects.some(o => !o.hole && o.kind !== 'sketch')}
            title={selected.length ? tl("Esporta STL della selezione") : tl("Esporta STL della scena")}
            tone="neutral"
            surface="solid"
            density="compact"
            className="rounded-full"
          >
            <Download /> STL
          </Button>}
        </div>
      </div>

      {sketch ? <div ref={setSketchToolsHost} className="min-w-0 shrink-0 bg-[var(--ds-surface-raised)]" /> :
        <ModelToolStrip tools={[...modes, ...commands]} group={toolGroup} open={panelOpen} onToggle={() => setPanelOpen(v => !v)} />}
      <div className="flex min-h-0 flex-1">
        {/* Viewport */}
        <main className="relative min-w-0 flex-1">
          <SolidModelerViewport
            edgeMode={edgeMode}
            selectedEdge={selectedEdge}
            onSelectEdge={id => { setSelectedEdge(id); setPanel('shape') }}
            onEdgeLength={commitEdgeLength}
            objects={objects}
            selection={selection}
            snap={snap}
            highlightIds={aiHighlight}
            onSelect={ids => { setSelection(ids); setAiHighlight([]) }}
            onChange={(next, record, start) => apply(next, record, undefined, start)}
            onPickFace={onPickFace}
            onExtrudeDepth={t => setExtrudeDepth(String(Math.round(t * 100) / 100))}
            onDropPrimitive={addPrimitive}
            onHover={info => setHover(h => (h === info ? h : info))}
            apiRef={viewport}
            pickPlane={pickingPlane}
            onPickPlane={onPickPlane}
            hiddenIds={sketch?.sketchId ? [sketch.sketchId] : undefined}
            onOpenSketch={id => { const o = objectsRef.current.find(x => x.id === id && x.kind === 'sketch'); if (o) openSketchObject(o as PrimitiveObject) }}
            sketchRegion={regionIndex}
            onSketchRegion={(id, index) => setRegionPick({ id, index })}
            transformMode={transformMode}
            dimensions={single && single.kind !== 'sketch' ? singleExtent : null}
            onDimension={(axis, value) => setExtent(axis, value)}
          />
          {sketch && (
            <SketchEditor
              key={`${sketch.plane.origin.join(',')}|${sketch.plane.n.join(',')}|${sketch.plane.x.join(',')}`}
              planeLabel={sketch.plane.label}
              refs={sketch.refs}
              boundary={sketch.boundary}
              resume={sketch.resume}
              panelHost={sketchPanelHost}
              onView={onSketchView}
              onChange={autosaveSketch}
              onFinish={finishSketch}
              onRevolve={revolveFromEditor}
              onPreview={previewRevolve}
              show3d={show3d}
              onShow3d={setShow3d}
              toolsHost={sketchToolsHost}
              headerHost={sketchHeaderHost}
              panelOpen={sketchPanelOpen}
              setPanelOpen={setSketchPanelOpen}
              onExtrude={extrudeFromEditor}
              onExtrudePreview={setSketchExtrusion}
              startRevolve={sketch.startRevolve}
            />
          )}
          {sketch && show3d && (
            <div className="absolute bottom-14 right-3 z-20 h-56 max-h-[45%] w-80 max-w-[42%] overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl">
              <SolidModelerViewport objects={viewportObjects} readOnly showSketches highlightIds={previewObject ? ['revolve-preview'] : []} apiRef={preview3d} />
              <div className="pointer-events-none absolute left-2 top-2 rounded-full bg-white/90 px-2 py-0.5 text-[10px] font-semibold text-slate-600 shadow-sm">{tl("Anteprima 3D · trascina per ruotare")}</div>
              <button type="button" onClick={() => setShow3d(false)} title={tl("Chiudi anteprima 3D")} className="absolute right-2 top-2 rounded-full bg-white/90 px-2 py-0.5 text-[11px] font-semibold text-slate-500 shadow-sm hover:text-slate-800">✕</button>
            </div>
          )}
          {notice && (
            <div className="absolute bottom-14 left-1/2 z-20 max-w-[calc(100%-24px)] -translate-x-1/2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-[11px] font-semibold text-slate-700 shadow-lg">{notice}</div>
          )}
          {pickingPlane && (
            <div className="absolute left-1/2 top-3 z-10 flex max-w-[calc(100%-24px)] -translate-x-1/2 flex-wrap items-center justify-center gap-1.5 rounded-2xl border border-blue-200 bg-white/95 px-3 py-2 text-[11px] text-slate-600 shadow-lg backdrop-blur-sm">
              <span className="font-semibold text-slate-800">{tl("Scegli il piano dello sketch:")}</span>
              <span>{tl("clicca sul piano di lavoro o sulla faccia di un oggetto, oppure")}</span>
              {(['top', 'front', 'right'] as const).map(k => (
                <Button key={k} type="button" tone="neutral" surface="soft" density="compact" className="rounded-full" onClick={() => startSketch(STANDARD_PLANES[k])}>
                  {k === 'top' ? tl("XY (pianta)") : k === 'front' ? tl("XZ (fronte)") : tl("YZ (lato)")}
                </Button>
              ))}
              <Button type="button" tone="neutral" surface="ghost" density="compact" className="rounded-full" onClick={() => setPickingPlane(false)}>{tl("Annulla (Esc)")}</Button>
            </div>
          )}
          {!sketch && <>
          <label className="ds-popover absolute left-3 top-3 flex items-center gap-1.5 rounded-full py-1 pl-3 pr-1 text-[11px] font-semibold">
            <Grid3x3 className="h-3.5 w-3.5" /> {tl("Griglia")}
            <Select aria-label={tl("Griglia")} density="compact" value={snap} onChange={e => setSnap(Number(e.target.value))} className="h-7 text-xs">
              {[0, 0.5, 1, 2, 5, 10].map(v => <option key={v} value={v}>{v === 0 ? 'libera' : `${v} mm`}</option>)}
            </Select>
          </label>
          <SceneOutliner objects={objects} selection={selection} onSelect={setSelection} onToggleHidden={(ids, hidden) => apply(objects.map(o => (ids.includes(o.id) ? { ...o, hidden: hidden || undefined } : o)))} />
          <div className="ds-popover absolute right-3 top-3 flex flex-col gap-1 rounded-full p-1">
            {([['home', Home, tl("Vista iniziale")], ['top', Eye, tl("Dall'alto")], ['front', Box, tl("Fronte")], ['right', Cylinder, tl("Lato")], ['fit', Maximize, tl("Inquadra (F)")]] as const).map(([v, Icon, label]) => (
              <IconButton key={v} type="button" title={label} aria-label={label} onClick={() => setView(v)} tone="neutral" surface="ghost" size="sm" className="rounded-full">
                <Icon />
              </IconButton>
            ))}
          </div>
          {transformMode === 'extrude' && (
            <div className="absolute bottom-14 left-1/2 z-10 flex -translate-x-1/2 items-center gap-2 rounded-2xl border border-slate-200 bg-white/95 px-3 py-2 text-[11px] shadow-md backdrop-blur-sm">
              {single?.kind === 'sketch' && sketchRegionsOf(single).regions.length > 0 ? (
                <>
                  <span className="font-semibold text-slate-700">{tl("Estrudi")}</span>
                  <NumericInput
                    value={extrudeDepth}
                    onValueChange={setExtrudeDepth}
                    fallback={10}
                    onKeyDown={e => { e.stopPropagation(); if (e.key === 'Enter') runExtrude(extrudeSym ? Math.abs(extrusionValue) : extrusionValue) }}
                    aria-label={tl("Quota di estrusione (negativa = verso il basso)")}
                    className="w-24"
                  />
                  <span className="text-slate-500">mm</span>
                  <label className="flex items-center gap-1 font-semibold text-slate-600">
                    <input type="checkbox" checked={extrudeSym} onChange={e => setExtrudeSym(e.target.checked)} /> {tl("Simmetrico")}
                  </label>
                  <Button type="button" tone="accent" surface="solid" density="compact" className="rounded-full" disabled={Math.abs(extrusionValue) < 0.05} onClick={() => runExtrude(extrusionValue)}>{tl("Estrudi")}</Button>
                  <span className="max-w-[170px] leading-3 text-slate-400">{tl("Valori negativi: verso il basso")}</span>
                </>
              ) : (
                <span className="font-semibold text-slate-600">{tl("Clicca una faccia di un solido, di uno sketch o una linea chiusa da estrudere (Maiusc + clic: aggiungi facce complanari)")}</span>
              )}
            </div>
          )}
          <div className="pointer-events-none absolute bottom-3 left-3 max-w-[calc(100%-140px)] rounded-lg bg-white/85 px-2.5 py-1.5 text-[10.5px] leading-4 text-slate-500 shadow-sm">
            {hover ? <span className="font-semibold text-slate-800">{hover}</span> : (
              <>{toolGroup === 'align' && selected.length < 2 ? tl("Seleziona almeno due oggetti con Maiusc + clic") : selected.length ? tl("M sposta · R ruota · S scala · Tab quote · Canc elimina") : tl("Trascina per ruotare · Rotella per lo zoom · F per inquadrare")}</>
            )}
          </div>
          </>}
        </main>

        {/* Right panel */}
        <aside className={`shrink-0 flex-col bg-[var(--ds-surface-raised)] shadow-[var(--ds-shadow-1)] ${sketch ? (sketchPanelOpen ? 'flex w-72 max-w-[46%]' : 'hidden') : panelOpen ? 'flex w-80 max-w-[48%]' : 'hidden'}`}>
          {sketch && <div ref={setSketchPanelHost} className="flex min-h-0 flex-1 flex-col" />}
          <div className={`px-3 pt-3 ${sketch ? 'hidden' : ''}`}>
            <SegmentedControl label={tl("Pannello")} value={panel} density="compact" onChange={setPanel} className="flex w-full flex-nowrap [&>button]:min-w-0 [&>button]:flex-auto [&>button]:gap-1 [&>button]:px-2 [&>button]:text-[11px]"
              options={[
                { value: 'shape', label: tl("Proprietà") },
                { value: 'history', label: tl("Cronologia") },
                { value: 'ai', label: tl("Assistente AI"), icon: <Sparkles /> },
              ]} />
          </div>

          <div className={`min-h-0 flex-1 ${panel === 'ai' && !sketch ? 'flex flex-col' : 'hidden'}`}>
            <SolidModelerAIPanel
              active={!inLibrary && !sketch && panelOpen && panel === 'ai'}
              student={student}
              projectId={project.projectId}
              ensureProjectId={project.ensureSaved}
              objects={objects}
              selection={selection}
              onScene={(scene, firstUpdate) => {
                if (firstUpdate) runStartIds.current = new Set(objectsRef.current.map(o => o.id))
                setAiHighlight(scene.filter(o => !runStartIds.current.has(o.id)).map(o => o.id))
                apply(materializeFeatures(scene), firstUpdate)
              }}
            />
          </div>

          {panel === 'history' && !sketch && (
            <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-3">
              {!objects.length && <p className="p-2 text-xs text-[var(--text-secondary)]">{tl("Aggiungi una forma o disegna uno sketch per iniziare.")}</p>}
              {(selected.length ? selected : objects).map(o => (
                <FeatureHistory key={o.id} nested={!selected.length && objects.length > 1} object={o} onEditSketch={editFeatureSketch} onOpenSketch={openSketchObject}
                  onUpdate={(id, update) => apply(updateSceneObject(objectsRef.current, id, update))} />
              ))}
            </div>
          )}

          {panel === 'shape' && !sketch && (
            <div key={selection.join(',')} className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3 text-xs text-[var(--text-primary)]">
              {!selected.length && (
                <div className="space-y-3 p-1">
                  <p className="font-semibold">{objects.length ? tl("Nessuna selezione") : tl("Scena vuota")}</p>
                  <p className="leading-5 text-[var(--text-secondary)]">{objects.length
                    ? tl("Scegli un oggetto per modificarlo. Usa Maiusc per selezionarne più di uno.")
                    : tl("Aggiungi una forma dalla barra Crea o disegna un profilo sul piano.")}</p>
                  <Button density="compact" surface="soft" onClick={sketchButton}><PencilLine />{tl("Nuovo sketch")}</Button>
                </div>
              )}
              {single && <Input aria-label={tl("Nome oggetto")} density="compact" value={single.name} className="font-semibold"
                onChange={e => apply(objects.map(o => o.id === single.id ? { ...o, name: e.target.value } : o), false)} />}
              {selected.length > 1 && <>
                <p className="font-semibold">{tl("{0} oggetti selezionati", selected.length)}</p>
                {!selected.some(o => o.kind === 'sketch') && (
                  <Button fullWidth tone="accent" surface="solid" density="compact" onClick={doGroup}><Group />{tl("Raggruppa")}</Button>
                )}
                {selected.some(o => o.kind === 'sketch') && <section className="ds-well space-y-2 rounded-2xl p-3">
                  <NumField label={tl("Distanza")} value={extrusionValue} suffix="mm" step={1} onCommit={v => setExtrudeDepth(String(v))} />
                  <label className="flex items-center gap-2">
                    <input type="checkbox" checked={extrudeSym} onChange={e => setExtrudeSym(e.target.checked)} />{tl("Simmetrico")}
                  </label>
                  <Button tone="accent" surface="solid" density="compact" fullWidth disabled={Math.abs(extrusionValue) < 0.05} onClick={() => extrudeMany(extrusionValue)}>{tl("Estrudi gli sketch")}</Button>
                </section>}
              </>}
              {single?.kind === 'sketch' && (() => {
                const { regions } = sketchRegionsOf(single)
                return <>
                  <p className="text-[var(--text-secondary)]">{planeOfSketch(single).label} · {tl("Profili chiusi · {0}", regions.length)}</p>
                  <Button fullWidth surface="soft" density="compact" onClick={() => openSketchObject(single)}>
                    <PencilLine /> {tl("Modifica sketch")}
                  </Button>
                  {regions.length > 0 ? <>
                    <section className="ds-well space-y-2 rounded-2xl p-3">
                      <p className="font-semibold">{regionIndex == null ? tl("Tutti i profili") : Array.isArray(regionIndex) ? tl("{0} facce", regionIndex.length) : tl("Profilo {0}", regionIndex + 1)}</p>
                      <NumField label={tl("Distanza di estrusione")} value={extrusionValue} suffix="mm" step={1} onCommit={v => setExtrudeDepth(String(v))} />
                      <div className="flex flex-wrap gap-3">
                        <label className="flex items-center gap-1">
                          <input type="checkbox" checked={extrudeSym} onChange={e => setExtrudeSym(e.target.checked)} />{tl("Simmetrico")}
                        </label>
                        {throughDepthOf(single) != null && <label className="flex items-center gap-1">
                          <input type="checkbox" checked={extrudeThrough} onChange={e => setExtrudeThrough(e.target.checked)} />{tl("Foro passante")}
                        </label>}
                      </div>
                      <Button tone="accent" surface="solid" density="compact" fullWidth disabled={Math.abs(extrusionValue) < 0.05} onClick={() => runExtrude(extrusionValue)}>{tl("Estrudi")}</Button>
                    </section>
                    <Button surface="soft" density="compact" fullWidth onClick={() => openSketchObject(single, true)}><RotateCw />{tl("Rivoluzione")}</Button>
                  </> : <p className="text-[var(--text-secondary)]">{tl("Chiudi un profilo per estruderlo.")}</p>}
                  <InspectorSection title={tl("Tubo da curve")} expanded={!regions.length}>
                    <NumField label={tl("Diametro")} value={tubeDiameter} min={0.1} suffix="mm" onCommit={setTubeDiameter} />
                    <Button tone="accent" surface="solid" density="compact" fullWidth onClick={() => {
                      const tube = makeSketchTube(single, tubeDiameter)
                      if (tube) { apply([...objectsRef.current, tube]); setSelection([tube.id]) }
                      else setNotice(tl("Disegna una curva o una linea per creare il tubo."))
                    }}>{tl("Crea tubo")}</Button>
                  </InspectorSection>
                </>
              })()}
              {selected.some(o => o.kind !== 'sketch') && <Appearance objects={selected.filter(o => o.kind !== 'sketch')}
                update={fn => updateSelected(o => o.kind === 'sketch' ? o : fn(o))} />}
              {single && singleExtent && single.kind !== 'sketch' && <>
                <section className="space-y-2">
                  <p className="flex justify-between font-semibold">{tl("Dimensioni")} <span className="font-normal text-[var(--text-secondary)]">mm</span></p>
                  <div className="grid grid-cols-3 gap-1.5">
                    {[tl("Larg. X"), tl("Prof. Y"), tl("Alt. Z")].map((l, i) => <NumField key={l} label={l} value={singleExtent[i]} min={0.1} onCommit={v => setExtent(i, v)} />)}
                  </div>
                </section>
                {single.kind !== 'group' && canEditSketch(single) &&
                  <Button fullWidth surface="soft" density="compact" onClick={() => editFeatureSketch(single)}><PencilLine />{tl("Modifica sketch")}</Button>}
                {single.kind === 'group' && <Button fullWidth surface="soft" density="compact" onClick={doUngroup}><Ungroup />{tl("Separa {0} parti", single.children.length)}</Button>}
                {(single.kind === 'group' || single.params.source) &&
                  <Button fullWidth surface="ghost" density="compact" onClick={() => setPanel('history')}><History />{tl("Modifica operazioni e parti")}</Button>}
                {edgeMode && <section className="ds-well space-y-2 rounded-2xl p-3">
                  <div className="flex items-center justify-between font-semibold">{tl("Spigoli")}
                    <Button surface="ghost" density="compact" onClick={() => setEdgeMode(false)}>{tl("Fine")}</Button>
                  </div>
                  {!activeEdge && <p>{tl("Scegli uno spigolo sul solido.")}</p>}
                    {edgeMode && activeEdge && <>
                      <NumField label={tl("Lunghezza spigolo")} value={edgeLength(single, activeEdge)} min={0.1} suffix="mm" onCommit={v => commitEdgeLength(activeEdge.id, v)} />
                      {single.kind !== 'group' && supportsEdgeFillet(single.kind) && !(single.params.radius) && <NumField label={tl("Raggio del raccordo")} value={single.params.edgeFillets?.[activeEdge.id] ?? 0} min={0} step={0.1} suffix="mm" onCommit={v => updateSelected(o => o.kind === 'group' ? o : ({ ...o, params: { ...o.params, edgeFillets: { ...o.params.edgeFillets, [activeEdge.id]: Math.min(v, Math.min(...o.size) * 0.2, edgeLength(o, activeEdge) * 0.2) } } }))} />}
                      {single.kind !== 'group' && supportsEdgeFillet(single.kind) && !single.params.radius && <p className="text-[10px] text-slate-500">{tl("Raggio massimo:")} {Math.min(Math.min(...single.size) * 0.2, edgeLength(single, activeEdge) * 0.2).toFixed(2)} {tl("mm. Imposta 0 per rimuoverlo.")}</p>}
                      {(single.kind === 'group' || !supportsEdgeFillet(single.kind) || !!single.params.radius) && <p className="text-[11px] text-slate-500">{tl("Per raccordare uno spigolo scegli un solido convesso senza raccordo globale.")}</p>}
                    </>}
                </section>}
                {single.kind !== 'group' && <ParamsEditor obj={single} onParam={setParam} />}
              </>}
              {single && <>
                <InspectorSection key={'position' + transformMode} title={tl("Posizione")} expanded={transformMode === 'move'}>
                  <div className="grid grid-cols-3 gap-1.5">{['X','Y','Z'].map((l, i) => <NumField key={l} label={l} aria-label={tl("Posizione {0}", l)} value={single.position[i]} suffix="mm" onCommit={v => updateSelected(o => { const position = [...o.position] as Vec3; position[i] = v; return { ...o, position } })} />)}</div>
                  {single.kind !== 'sketch' && Math.abs(baseZ) > 0.01 && <Button fullWidth surface="soft" density="compact" onClick={doDrop}><ArrowDownToLine />{tl("Appoggia sul piano")}</Button>}
                </InspectorSection>
                <InspectorSection key={'rotation' + transformMode} title={tl("Rotazione")} expanded={transformMode === 'rotate'}>
                  <div className="grid grid-cols-3 gap-1.5">{['X','Y','Z'].map((l, i) => <NumField key={l} label={l} aria-label={tl("Rotazione {0}", l)} value={single.rotation[i]} step={15} suffix="°" onCommit={v => updateSelected(o => { const rotation = [...o.rotation] as Vec3; rotation[i] = v; return { ...o, rotation } })} />)}</div>
                </InspectorSection>
                {single.kind === 'sketch' && <InspectorSection title={tl("Scala")} expanded={transformMode === 'scale'}>
                  <div className="grid grid-cols-2 gap-1.5">{['X','Y'].map((l, i) => <NumField key={l} label={l} value={single.size[i]} min={0.01} step={0.1} onCommit={v => updateSelected(o => { if (o.kind !== 'sketch') return o; const size = [...o.size] as Vec3; size[i] = v; return { ...o, size } })} />)}</div>
                </InspectorSection>}
              </>}
            </div>
          )}
        </aside>
      </div>
      {shareId && <SolidModelShareDialog modelId={shareId} name={project.name} onClose={() => setShareId(null)} />}
      {arOpen && <SolidModelArDialog modelId={arOpen.id} name={project.name} objects={objects} onClose={() => setArOpen(null)} />}
      <SolidRenderDialog open={renderOpen} onClose={() => setRenderOpen(false)} viewport={viewport} name={project.name} />
    </div>
    </>
  )
}

function SaveBadge({ status }: { status: SaveStatus }) {
  const map: Record<SaveStatus, { label: string; cls: string; icon: LucideIcon | null }> = {
    idle: { label: tl("Non salvato"), cls: 'text-slate-400', icon: null },
    dirty: { label: tl("Modifiche…"), cls: 'text-slate-400', icon: null },
    saving: { label: tl("Salvataggio…"), cls: 'text-slate-500', icon: Loader2 },
    saved: { label: tl("Salvato"), cls: 'text-emerald-600', icon: Cloud },
    error: { label: tl("Errore salvataggio"), cls: 'text-rose-600', icon: CloudOff },
  }
  const { label, cls, icon: Icon } = map[status]
  return (
    <span className={`hidden items-center gap-1 text-[10px] font-semibold lg:inline-flex ${cls}`}>
      {Icon && <Icon className={`h-3 w-3 ${status === 'saving' ? 'animate-spin' : ''}`} />} {label}
    </span>
  )
}

function InspectorSection({ title, children, expanded = false }: { title: string; children: ReactNode; expanded?: boolean }) {
  return (
    <details open={expanded || undefined} className="ds-well group rounded-2xl px-3 py-0 text-xs">
      <summary className="flex cursor-pointer list-none items-center justify-between py-2.5 font-semibold">
        {title}<ChevronDown className="h-4 w-4 transition-transform group-open:rotate-180" />
      </summary>
      <div className="space-y-2 pb-3">{children}</div>
    </details>
  )
}

function Appearance({ objects, update }: { objects: SceneObject[]; update: (fn: (o: SceneObject) => SceneObject) => void }) {
  const allHoles = objects.every(o => o.hole)
  const solids = objects.filter(o => !o.hole)
  const materials = new Set(solids.map(o => o.material ?? 'plastic'))
  const material = materials.size === 1 ? MATERIALS.find(m => m.id === [...materials][0]) : undefined
  const color = solids[0]?.color ?? '#ffffff'
  const setColor = (value: string) => update(o => o.hole ? o : { ...o, color: value })
  return <>
    <SegmentedControl label={tl("Tipo di corpo")} density="compact" className="flex w-full flex-nowrap [&>button]:flex-1"
      value={allHoles ? 'hole' : solids.length === objects.length ? 'solid' : 'mixed'}
      onChange={v => update(o => ({ ...o, hole: v === 'hole' }))}
      options={[{ value: 'solid', label: tl("Solido"), icon: <Box /> }, { value: 'hole', label: tl("Foro"), icon: <Circle /> }]} />
    {allHoles ? <p className="leading-5 text-[var(--text-secondary)]">{tl("Raggruppa il foro con il solido da scavare.")}</p> :
      <div className="space-y-2">
        <div className="flex items-end gap-2">
          <label className="min-w-0 flex-1 space-y-1">
            <span className="text-[11px] font-semibold">{tl("Materiale")}</span>
            <Select density="compact" aria-label={tl("Materiale")} className="text-xs" value={material?.id ?? ''}
              onChange={e => update(o => o.hole ? o : { ...o, material: e.target.value === 'plastic' ? undefined : e.target.value })}>
              {!material && <option disabled value="">{tl("Materiali diversi")}</option>}
              {MATERIALS.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}
            </Select>
          </label>
          {material?.color ? <span className="mb-1 h-7 w-7 rounded-full" title={material.label} style={{ background: material.swatch }} /> :
            <input type="color" aria-label={tl("Colore personalizzato")} title={tl("Colore personalizzato")} value={color}
              onChange={e => setColor(e.target.value)} className="h-9 w-9 cursor-pointer rounded-full bg-transparent p-0.5 [&::-webkit-color-swatch]:rounded-full [&::-webkit-color-swatch]:border-0" />}
        </div>
        {!material?.color && <div className="flex items-center justify-between" role="group" aria-label={tl("Colore")}>
          {COLOR_SWATCHES.map(c => <button key={c} title={c} aria-label={c} aria-pressed={solids.every(o => o.color === c)}
            type="button" onClick={() => setColor(c)} className="h-5 w-5 rounded-full p-0.5 aria-pressed:ring-1 aria-pressed:ring-[var(--text-primary)]">
            <span className="block h-full w-full rounded-full ring-1 ring-black/10" style={{ background: c }} />
          </button>)}
        </div>}
      </div>}
  </>
}

function ParamsEditor({ obj, onParam }: { obj: PrimitiveObject; onParam: (k: keyof PrimitiveObject['params'], v: number | string) => void }) {
  const p = obj.params
  const slider = (key: keyof PrimitiveObject['params'], label: string, min: number, max: number, step: number, def: number) => (
    <div key={key}>
      <NumField label={label} value={(p[key] as number | undefined) ?? def} min={min} max={max} step={step} onCommit={v => onParam(key, step === 1 ? Math.round(v) : v)} />
      <input type="range" aria-label={label} min={min} max={max} step={step} value={(p[key] as number | undefined) ?? def} onChange={e => onParam(key, Number(e.target.value))} className="w-full" />
    </div>
  )
  const rows: JSX.Element[] = []
  if (obj.kind === 'polyhedron') rows.push(<NumField key="faces" label={tl("Numero di facce")} value={p.faces ?? 7} min={4} onCommit={v => onParam('faces', Math.min(64, Math.max(4, Math.round(v))))} />)
  if (obj.kind === 'cylinder' || obj.kind === 'cone') rows.push(slider('sides', tl("Lati"), 3, 64, 1, 32))
  if (obj.kind === 'cone') rows.push(slider('topRatio', tl("Raggio superiore"), 0, 1, 0.05, 0))
  if (obj.kind === 'box') rows.push(slider('radius', tl("Raccordo spigoli"), 0, 0.49, 0.01, 0))
  if (obj.kind === 'torus') rows.push(slider('thickness', tl("Spessore anello"), 0.05, 0.45, 0.01, 0.2))
  if (obj.kind === 'tube' && !p.tubePath) rows.push(slider('wall', tl("Spessore parete"), 0.05, 0.45, 0.01, 0.12))
  if (obj.kind === 'star') rows.push(slider('points', tl("Punte"), 3, 12, 1, 5), slider('inner', tl("Raggio interno"), 0.2, 0.9, 0.05, 0.5))
  if (obj.kind === 'text') {
    rows.push(
      <label key="text" className="block">
        <span className="text-[10px] font-semibold text-slate-400">{tl("Testo")}</span>
        <Input density="compact" defaultValue={p.text ?? ''} maxLength={24} onBlur={e => onParam('text', e.target.value || 'Testo')} onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} className="mt-0.5 w-full rounded-lg border border-slate-200 px-2 py-1 text-xs font-semibold" />
      </label>,
    )
  }
  if (!rows.length) return null
  return (
    <InspectorSection title={tl("Dettagli forma")} expanded={obj.kind === 'text'}>{rows}</InspectorSection>
  )
}

/** 3D preview of a library shape, rendered from its real geometry (falls back to the icon without WebGL). */
function ShapeThumb({ def, className, fallback }: { def: PrimitiveDef; className: string; fallback: ReactNode }) {
  const url = useMemo(() => shapePreviewUrl(def), [def])
  return url ? <img src={url} alt="" draggable={false} className={`${className} select-none object-contain`} /> : <>{fallback}</>
}

function FeatureHistory({ object, onUpdate, onEditSketch, onOpenSketch, nested = false }: {
  object: SceneObject
  onUpdate: (id: string, update: (o: SceneObject) => SceneObject) => void
  onEditSketch: (o: PrimitiveObject) => void
  onOpenSketch: (o: PrimitiveObject) => void
  nested?: boolean
}) {
  const update = (fn: (o: SceneObject) => SceneObject) => onUpdate(object.id, fn)
  const source = object.kind !== 'group' ? object.params.source : undefined
  const setSource = (patch: typeof source) => update(o => o.kind === 'group' ? o : { ...o, params: { ...o.params, source: patch } })
  const kind = object.hole ? tl("Foro") : KIND_LABEL[object.kind]
  return (
    <details open={!nested || undefined} className="ds-well space-y-2 rounded-xl p-2.5 text-xs">
      <summary className="cursor-pointer break-words font-semibold text-[var(--text-primary)]">
        {object.name} <span className="font-normal text-[var(--text-secondary)]">· {kind}</span>
      </summary>
      {object.kind === 'sketch' ? (
        <Button type="button" tone="neutral" surface="soft" density="compact" className="w-full" onClick={() => onOpenSketch(object)}>
          <PencilLine /> {tl("Modifica sketch e quote")}
        </Button>
      ) : (
        <>
          {source?.op === 'extrude' && !source.through && (
            <NumField label={source.symmetric ? tl("Distanza per lato") : object.hole ? tl("Profondità foro") : tl("Distanza estrusione")} suffix="mm" min={0.1} step={0.5}
              value={extrusionDepth(source)} onCommit={v => setSource(setExtrusionDepth(source, v))} />
          )}
          {source?.through && (
            <label className="flex items-center gap-2 text-[var(--text-secondary)]">
              <input type="checkbox" checked onChange={() => setSource({ ...source, through: false })} /> {tl("Foro passante")}
            </label>
          )}
          {source?.op === 'revolve' && (
            <NumField label={tl("Angolo di rivoluzione")} suffix="°" min={1} max={360} step={1}
              value={source.angle ?? 360} onCommit={angle => setSource({ ...source, angle })} />
          )}
          {object.kind !== 'group' && canEditSketch(object) && (
            <Button type="button" tone="neutral" surface="soft" density="compact" className="w-full" onClick={() => onEditSketch(object)}>
              <PencilLine /> {tl("Modifica sketch di origine")}
            </Button>
          )}
          {object.kind !== 'group' && (
            <>
              <div className="grid grid-cols-3 gap-1">
                {[tl("Larg. X"), tl("Prof. Y"), tl("Alt. Z")].map((label, axis) => (
                  <NumField key={label} label={label} suffix="mm" min={0.1} step={0.5} value={object.size[axis]}
                    onCommit={v => update(o => resizeObject(o, axis, v))} />
                ))}
              </div>
              <ParamsEditor obj={object} onParam={(key, value) => update(o => o.kind === 'group' ? o : { ...o, params: { ...o.params, [key]: value } })} />
            </>
          )}
          {object.kind === 'group' && object.children.map(child => (
            <FeatureHistory key={child.id} object={child} onUpdate={onUpdate} onEditSketch={onEditSketch} onOpenSketch={onOpenSketch} nested />
          ))}
        </>
      )}
    </details>
  )
}
