import { SectionIllustration } from '@/design/primitives/SectionHeading'
import { lazy, Suspense, useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useParams, useNavigate } from 'react-router-dom'
import {
  AlertCircle, ArrowLeft, BookOpen, Bot, CheckCircle, ChevronDown, Cpu, FilePlus, Gamepad2, HelpCircle, History, Loader2,
  Brain, Maximize2, Minimize2, Music2, PackagePlus, Pause, PanelRight, Play, Plus, RotateCcw, Save, Send, Settings, Square, Terminal, Trash2, Wrench, X, Zap,
} from '@/components/icons'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { v4 as uuidv4 } from 'uuid'
import { getApiAuthHeaders, mlLabApi, notebooksApi, type MLLabProjectSummary } from '@/lib/api'
import { type MlRuntimeModel } from '@/lib/mlRuntimeStub'
import P5ModelsDialog from '@/components/notebook/P5ModelsDialog'
import { usePyodide } from '@/hooks/usePyodide'
import { markdownCodeComponents } from '@/components/CodeBlock'
import NotebookCell from '@/components/notebook/NotebookCell'
import { TERMINAL_FONT } from '@/components/notebook/NotebookCellOutput'
import NotebookMicrobitAgentChat from '@/components/notebook/NotebookMicrobitAgentChat'
import { p5NeedsCamera, stopP5SharedCamera } from '@/components/notebook/p5Camera'
import NotebookMicrobitSerialPanel from '@/components/notebook/NotebookMicrobitSerialPanel'
import CircuitPlaygroundPanel from '@/components/notebook/CircuitPlaygroundPanel'
import { useTranslation } from 'react-i18next'
import {
  PASTEL_ICON_BACKGROUNDS,
  PASTEL_ICON_TEXT,
  PASTEL_SURFACES,
  type PastelTone,
} from '@/design/themes/pastelSurfaces'
import type {
  Cell,
  NotebookCodeProposal,
  NotebookDetail,
  NotebookEditorSettings,
  NotebookFontFamily,
  NotebookProjectType,
  NotebookTheme,
} from '@/components/notebook/types'

// Tutor column beside the notebook: same bounds as the teacher support column.
const TUTOR_MIN_WIDTH = 340
const TUTOR_MAX_WIDTH = 760
const TUTOR_WIDTH_KEY = 'notebook-tutor-column-width'
const NotebookTutorChat = lazy(() => import('@/components/notebook/NotebookTutorChat'))
const NotebookP5Preview = lazy(() => import('@/components/notebook/NotebookP5Preview'))
const NotebookStrudelPreview = lazy(() => import('@/components/notebook/NotebookStrudelPreview'))
const NotebookGame2DPreview = lazy(() => import('@/components/notebook/NotebookGame2DPreview'))
import NotebookLibraryManager from '@/components/notebook/NotebookLibraryManager'
import NotebookVersionHistoryModal from '@/components/notebook/NotebookVersionHistoryModal'
import { Button } from '@/design/primitives/Button'
import { IconButton } from '@/design/primitives/IconButton'
import { ToolbarFullscreenButton } from '@/design/primitives/FrameFullscreen'
import { notifyJobsChanged, readEventStream } from '@/lib/backgroundJobs'
import { Select } from '@/design/primitives/Select'
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/design/primitives/Dialog'
import type { StrudelPreviewHandle } from '@/components/notebook/NotebookStrudelPreview'
import { tl } from '@/i18n/tl'

interface ConsoleEntry {
  id: string
  level: 'log' | 'warn' | 'error'
  args: string[]
  ts: number
}

function newCell(name?: string): Cell {
  return { id: uuidv4(), type: 'code', source: '', outputs: [], execution_count: null, name }
}

function isDeviceNotebook(projectType: NotebookProjectType) {
  return projectType === 'microbit' || projectType === 'circuitplayground'
}

function supportsAgentChat(projectType: NotebookProjectType) {
  return isDeviceNotebook(projectType) || projectType === 'python' || projectType === 'p5js'
}

function normalizeCells(projectType: NotebookProjectType, nextCells: Cell[]) {
  if (isDeviceNotebook(projectType)) {
    const cells = nextCells.length > 0 ? nextCells : [newCell('main.py')]
    return cells.slice(0, 1).map((cell) => ({
      ...cell,
      type: 'code' as const,
      name: cell.name ?? 'main.py',
    }))
  }
  if (projectType === 'game2d') {
    const cells = nextCells.length > 0 ? nextCells : [newCell('game.json')]
    return cells.slice(0, 1).map((cell) => ({
      ...cell,
      type: 'code' as const,
      name: cell.name ?? 'game.json',
    }))
  }
  if (projectType === 'p5js') {
    const cells = nextCells.length > 0 ? nextCells : [newCell('sketch.js')]
    return cells.map((cell, i) => ({
      ...cell,
      type: 'code' as const,
      name: cell.name ?? (i === 0 ? 'sketch.js' : `file${i}.js`),
    }))
  }
  if (projectType === 'strudel') {
    const cells = nextCells.length > 0 ? nextCells : [newCell()]
    return cells.slice(0, 1).map((cell) => ({ ...cell, type: 'code' as const }))
  }
  return nextCells.length > 0 ? nextCells : [newCell()]
}

interface Props {
  notebookIdOverride?: string
  onBack?: () => void
}

const STRUDEL_TEMPLATES = [
  {
    id: 'melodia',
    label: 'Melodia semplice',
    description: 'Melodia in do maggiore con onde triangolari',
    code: `note("c4 e4 g4 b4 a4 g4 e4 d4")
  .sound("triangle")
  .slow(2)
  .gain(0.7)`,
  },
  {
    id: 'arpeggio',
    label: 'Arpeggio ascendente',
    description: 'Note arpeggiate che salgono e scendono',
    code: `note("c4 e4 g4 c5 b4 g4 e4 c4")
  .sound("sine")
  .fast(1.5)
  .gain(0.6)`,
  },
  {
    id: 'accordi',
    label: 'Accordi lenti',
    description: 'Progressione armonica con accordi sovrapposti',
    code: `note("<[c3,e3,g3] [f3,a3,c4] [g3,b3,d4] [c3,e3,g3]>")
  .sound("triangle")
  .slow(4)
  .gain(0.5)`,
  },
  {
    id: 'basso-melodia',
    label: 'Basso + melodia',
    description: 'Due strati sovrapposti: linea di basso e melodia',
    code: `stack(
  note("c2 ~ f2 ~ g2 ~ f2 ~")
    .sound("sawtooth")
    .gain(0.4),
  note("c4 e4 g4 a4 g4 e4 d4 c4")
    .sound("triangle")
    .gain(0.6)
).slow(2)`,
  },
  {
    id: 'canone',
    label: 'Canone a due voci',
    description: 'Due voci che si inseguono a distanza di mezza battuta',
    code: `stack(
  note("c4 d4 e4 f4 g4 a4 b4 c5")
    .sound("sine")
    .slow(3),
  note("c4 d4 e4 f4 g4 a4 b4 c5")
    .sound("sine")
    .slow(3)
    .early(0.5)
    .gain(0.6)
)`,
  },
  {
    id: 'ritmo',
    label: 'Ritmo percussivo',
    description: 'Pattern ritmico con cassa, rullante e hi-hat',
    code: `s("bd ~ sd ~ bd bd sd ~, hh hh hh hh hh hh hh hh")
  .gain(0.8)`,
  },
]

const previewFallback = (
  <div className={`flex h-full min-h-[260px] items-center justify-center rounded-xl shadow-sm ${PASTEL_SURFACES.indigo}`}>
    <Loader2 className="h-6 w-6 animate-spin text-indigo-400" />
  </div>
)

export default function NotebookPage({ notebookIdOverride, onBack }: Props = {}) {
  const { i18n } = useTranslation()
  const isEnglish = i18n.resolvedLanguage?.startsWith('en') ?? false
  const { notebookId: notebookIdParam } = useParams<{ notebookId: string }>()
  const notebookId = notebookIdOverride ?? notebookIdParam
  const navigate = useNavigate()
  const queryClient = useQueryClient()

  const [cells, setCells] = useState<Cell[]>([])
  const [projectType, setProjectType] = useState<NotebookProjectType>('python')
  const [editorSettings, setEditorSettings] = useState<NotebookEditorSettings>({
    theme: 'dark',
    font_size: 14,
    font_family: 'jetbrains',
    live_preview: false,
    font_weight: 400,
  })
  const [activeCellId, setActiveCellId] = useState<string | null>(null)
  const [runningCellId, setRunningCellId] = useState<string | null>(null)
  const [execCounter, setExecCounter] = useState(0)
  const [title, setTitle] = useState('')
  const [editingTitle, setEditingTitle] = useState(false)
  const [saveStatus, setSaveStatus] = useState<'saved' | 'unsaved' | 'saving'>('saved')
  const [inputValue, setInputValue] = useState('')
  const [previewNonce, setPreviewNonce] = useState(0)
  const [previewRuntimeError, setPreviewRuntimeError] = useState<string | null>(null)
  const [consoleEntries, setConsoleEntries] = useState<ConsoleEntry[]>([])
  const [consoleOpen, setConsoleOpen] = useState(false)
  const [consoleAiLoading, setConsoleAiLoading] = useState(false)
  const [consoleAiResponse, setConsoleAiResponse] = useState<string | null>(null)
  const [, setAssistantSummary] = useState('')
  const [assistantLoading, setAssistantLoading] = useState(false)
  const [assistantProposals, setAssistantProposals] = useState<Record<string, NotebookCodeProposal[]>>({})
  const [p5SplitRatio, setP5SplitRatio] = useState(0.58)
  const [p5Playing, setP5Playing] = useState(true)
  // Full-screen play uses the browser Fullscreen API on the existing preview wrapper: the iframe is never
  // re-mounted or reloaded, so switching in and out is instant and the sketch keeps running.
  const p5PreviewWrapRef = useRef<HTMLDivElement | null>(null)
  const p5FilesRef = useRef<{ source: string }[]>([])
  const editorSettingsRef = useRef<{ libraries?: string[] }>({})
  const mlModelsRef = useRef<unknown[]>([])
  const [p5Fullscreen, setP5Fullscreen] = useState(false)
  useEffect(() => {
    const onChange = () => {
      const active = document.fullscreenElement === p5PreviewWrapRef.current
      setP5Fullscreen(active)
      // Restart the sketch once the browser has settled on the new window size (entering or leaving), so
      // setup() / createCanvas() measure the real area instead of the old one.
      window.setTimeout(() => setPreviewNonce((n) => n + 1), 120)
    }
    document.addEventListener('fullscreenchange', onChange)
    return () => document.removeEventListener('fullscreenchange', onChange)
  }, [])
  // The camera is released when leaving the notebook (it is kept open across restarts/full screen).
  useEffect(() => () => stopP5SharedCamera(), [])
  const toggleP5Fullscreen = useCallback(async () => {
    if (document.fullscreenElement) { void document.exitFullscreen(); return }
    // A browser permission prompt would drop full screen: ask for the camera first, while still in the editor.
    if (p5NeedsCamera(p5FilesRef.current, editorSettingsRef.current.libraries ?? [], mlModelsRef.current)) {
      try {
        const warmup = await navigator.mediaDevices.getUserMedia({ video: true })
        warmup.getTracks().forEach((t) => t.stop())
      } catch { /* denied: the sketch reports it itself */ }
    }
    void p5PreviewWrapRef.current?.requestFullscreen?.()
  }, [])
  const [gameSplitRatio, setGameSplitRatio] = useState(0.48)
  const [gamePlaying, setGamePlaying] = useState(true)
  const [strudelSplitRatio, setStrudelSplitRatio] = useState(0.58)
  const [strudelPlaying, setStrudelPlaying] = useState(false)
  const [strudelError, setStrudelError] = useState<string | null>(null)
  const [isStrudelResizing, setIsStrudelResizing] = useState(false)
  const [strudelTemplatesOpen, setStrudelTemplatesOpen] = useState(false)
  const [chatSidebarOpen, setChatSidebarOpen] = useState(true)
  const [versionsOpen, setVersionsOpen] = useState(false)
  const [microbitManualOpen, setMicrobitManualOpen] = useState(false)
  const lastSnapshotRef = useRef(0)
  const [tutorSidebarWidth, setTutorSidebarWidth] = useState(() => {
    const stored = Number(typeof window !== 'undefined' ? window.localStorage.getItem(TUTOR_WIDTH_KEY) : NaN)
    return Number.isFinite(stored) && stored > 0 ? Math.min(TUTOR_MAX_WIDTH, Math.max(TUTOR_MIN_WIDTH, stored)) : 380
  })
  const [isP5Resizing, setIsP5Resizing] = useState(false)
  const [isGameResizing, setIsGameResizing] = useState(false)
  const [isTutorResizing, setIsTutorResizing] = useState(false)
  const [renamingCellId, setRenamingCellId] = useState<string | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [libraryManagerOpen, setLibraryManagerOpen] = useState(false)
  const [modelsOpen, setModelsOpen] = useState(false)
  const [appearanceOpen, setAppearanceOpen] = useState(false)
  const [mlModels, setMlModels] = useState<MlRuntimeModel[]>([])
  const [mlLoadedKey, setMlLoadedKey] = useState<string | null>(null) // ids whose models have been fetched (successfully or not)
  const [onboardingStep, setOnboardingStep] = useState<number | null>(null)
  const [submitNotice, setSubmitNotice] = useState<string | null>(null)
  const p5IframeWindowRef = useRef<Window | null>(null)
  const gameIframeWindowRef = useRef<Window | null>(null)
  const strudelRef = useRef<StrudelPreviewHandle>(null)

  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  // Ultimo payload di salvataggio pendente (già normalizzato): serve a poterlo scaricare
  // subito su navigazione/chiusura, invece di perderlo quando il timer di debounce viene
  // azzerato — è la causa del "resta indietro di qualche versione".
  const pendingSaveRef = useRef<{ title: string; cells: Cell[]; editor_settings: NotebookEditorSettings } | null>(null)
  const previewTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const strudelAutoEvalTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const strudelPreviewTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    if (!localStorage.getItem('notebook-onboarding-v1')) setOnboardingStep(0)
  }, [])
  const titleRef = useRef<HTMLInputElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const renameRef = useRef<HTMLInputElement>(null)
  // True whenever there are local edits not yet confirmed saved — prevents
  // any background refetch from overwriting in-progress work.
  const isDirtyRef = useRef(false)

  const pyodideEnabled = projectType === 'python'
  const { status: pyStatus, error: pyError, progress: pyProgress, runCell: pyRunCell, restartKernel, interrupt: pyInterrupt, inputState } = usePyodide(pyodideEnabled)

  const { isLoading, data: notebookData } = useQuery({
    queryKey: ['notebook', notebookId],
    queryFn: async () => {
      const res = await notebooksApi.get(notebookId!)
      return res.data as NotebookDetail
    },
    enabled: !!notebookId,
    // Never auto-refetch while the editor is open — we own the source of truth.
    // Refetch only happens on initial mount (staleTime: 0 is fine for that).
    refetchOnWindowFocus: false,
    refetchOnMount: true,
    staleTime: Infinity,
  })

  const { data: notebookAssignments = [] } = useQuery({
    queryKey: ['notebook-assignments'],
    queryFn: async () => (await notebooksApi.listAssignments()).data,
    enabled: !!notebookId,
  })
  const assignedCopy = notebookAssignments.find(assignment => assignment.fork_notebook_id === notebookId)
  const isResubmittingAssignedCopy = Boolean(assignedCopy?.submitted_at)

  const submitMutation = useMutation({
    mutationFn: async () => {
      const pending = pendingSaveRef.current
      if (pending && notebookId) {
        await notebooksApi.update(notebookId, {
          title: pending.title,
          cells: pending.cells,
          editor_settings: pending.editor_settings as unknown as Record<string, unknown>,
        })
        isDirtyRef.current = false
        pendingSaveRef.current = null
      }
      return notebooksApi.submit(notebookId!)
    },
    onSuccess: () => {
      setSubmitNotice(isResubmittingAssignedCopy
        ? (isEnglish ? 'A new version was shared with your teacher.' : 'Una nuova versione è stata ricondivisa con il docente.')
        : (isEnglish ? 'Notebook submitted to your teacher.' : 'Notebook consegnato al docente.'))
      queryClient.invalidateQueries({ queryKey: ['notebook-assignments'] })
      queryClient.invalidateQueries({ queryKey: ['notebook-versions', notebookId] })
      window.setTimeout(() => setSubmitNotice(null), 3500)
    },
  })

  useEffect(() => {
    if (!notebookData) return
    // Skip if the user has unsaved edits — server data is older than local state.
    if (isDirtyRef.current) return
    const nextProjectType = notebookData.project_type ?? 'python'
    const nextCells = normalizeCells(nextProjectType, notebookData.cells ?? [])
    const nextEditorSettings: NotebookEditorSettings = {
      theme: notebookData.editor_settings?.theme ?? (nextProjectType === 'p5js' ? 'dracula' : 'dark'),
      font_size: notebookData.editor_settings?.font_size ?? 14,
      font_family: notebookData.editor_settings?.font_family ?? 'jetbrains',
      live_preview: notebookData.editor_settings?.live_preview ?? (nextProjectType === 'p5js'),
      font_weight: notebookData.editor_settings?.font_weight ?? 400,
      libraries: notebookData.editor_settings?.libraries ?? [],
      microbit_language: notebookData.editor_settings?.microbit_language ?? 'python',
      device_language: notebookData.editor_settings?.device_language ?? notebookData.editor_settings?.microbit_language ?? 'python',
      // ML Lab models attached to the sketch: must survive a reload, or window.GolinelliML is never defined.
      ml_model_ids: Array.isArray(notebookData.editor_settings?.ml_model_ids) ? notebookData.editor_settings.ml_model_ids : [],
    }
    setTitle(notebookData.title)
    setProjectType(nextProjectType)
    setEditorSettings(nextEditorSettings)
    setCells(nextCells)
    setActiveCellId((prev) => (prev && nextCells.some((cell) => cell.id === prev) ? prev : nextCells[0]?.id ?? null))
  }, [notebookData])

  useEffect(() => () => {
    document.body.style.userSelect = ''
    document.body.style.cursor = ''
  }, [])

  const saveMutation = useMutation({
    mutationFn: (data: { title?: string; cells?: Cell[]; editor_settings?: NotebookEditorSettings }) =>
      notebooksApi.update(notebookId!, {
        ...data,
        editor_settings: data.editor_settings as unknown as Record<string, unknown> | undefined,
      }),
    onSuccess: () => {
      isDirtyRef.current = false
      pendingSaveRef.current = null
      setSaveStatus('saved')
      // Only invalidate the list so the sidebar/list page stays fresh.
      // Do NOT invalidate ['notebook', notebookId] — that would re-fetch and
      // overwrite cells with server data while the user is still editing.
      queryClient.invalidateQueries({ queryKey: ['notebooks'] })
      // Checkpoint automatico (throttle interno a 3 minuti) sullo stato salvato.
      maybeAutoSnapshot()
    },
    onError: () => setSaveStatus('unsaved'),
  })

  const scheduleSave = useCallback((updatedCells: Cell[], updatedTitle = title, updatedSettings = editorSettings) => {
    isDirtyRef.current = true
    setSaveStatus('unsaved')
    // Memorizza SEMPRE il payload più fresco: così un flush immediato (navigazione,
    // chiusura tab, unmount) salva l'ultima versione anche se il debounce non è scattato.
    pendingSaveRef.current = {
      cells: normalizeCells(projectType, updatedCells),
      title: updatedTitle,
      editor_settings: updatedSettings,
    }
    if (saveTimer.current) clearTimeout(saveTimer.current)
    // Debounce più corto (900ms) così l'autosave resta al passo con le modifiche.
    saveTimer.current = setTimeout(() => {
      if (!pendingSaveRef.current) return
      setSaveStatus('saving')
      saveMutation.mutate(pendingSaveRef.current)
    }, 900)
  }, [editorSettings, projectType, saveMutation, title])

  // Salva SUBITO l'eventuale payload pendente (navigazione via tasto Indietro, unmount,
  // chiusura tab): evita di perdere l'ultima modifica quando il debounce non è ancora scattato.
  const flushSave = useCallback(() => {
    if (!isDirtyRef.current || !pendingSaveRef.current || !notebookId) return
    if (saveTimer.current) clearTimeout(saveTimer.current)
    setSaveStatus('saving')
    saveMutation.mutate(pendingSaveRef.current)
  }, [notebookId, saveMutation])

  // Lo studente passa onBack; il docente apre il notebook via router senza prop, quindi
  // ripieghiamo sulla lista notebook del docente — così il tasto Indietro c'è per entrambi.
  // In ogni caso salviamo SUBITO prima di uscire.
  const handleBack = useCallback(() => {
    flushSave()
    if (onBack) onBack()
    else navigate('/teacher/notebooks')
  }, [flushSave, onBack, navigate])

  // Salvataggio finale garantito: chiusura tab (beforeunload), cambio tab
  // (visibilitychange) e uscita dalla pagina (unmount). Usa l'API diretta per non
  // dipendere dal ciclo di vita di react-query durante lo smontaggio del componente.
  useEffect(() => {
    const persistNow = () => {
      const p = pendingSaveRef.current
      if (!isDirtyRef.current || !p || !notebookId) return
      notebooksApi.update(notebookId, {
        title: p.title,
        cells: p.cells,
        editor_settings: p.editor_settings as unknown as Record<string, unknown>,
      }).catch(() => { /* best-effort */ })
    }
    const onHide = () => { if (document.visibilityState === 'hidden') persistNow() }
    window.addEventListener('beforeunload', persistNow)
    document.addEventListener('visibilitychange', onHide)
    return () => {
      window.removeEventListener('beforeunload', persistNow)
      document.removeEventListener('visibilitychange', onHide)
      persistNow()
    }
  }, [notebookId])

  // ── Version history ────────────────────────────────────────────────────────
  // Crea uno snapshot del notebook. Best-effort: non blocca l'editor se fallisce.
  const createSnapshot = useCallback((label: string, source: 'manual' | 'ai' | 'auto' | 'rollback') => {
    if (!notebookId) return
    lastSnapshotRef.current = Date.now()
    notebooksApi.createVersion(notebookId, { label, source })
      .then(() => queryClient.invalidateQueries({ queryKey: ['notebook-versions', notebookId] }))
      .catch(() => { /* lo snapshot è un extra: un errore non deve interrompere il lavoro */ })
  }, [notebookId, queryClient])

  // Checkpoint automatico al massimo ogni 3 minuti, così la cronologia non si
  // riempie a ogni autosave ma traccia comunque l'evoluzione del lavoro.
  const maybeAutoSnapshot = useCallback(() => {
    if (Date.now() - lastSnapshotRef.current > 180_000) {
      createSnapshot(tl("Checkpoint automatico"), 'auto')
    }
  }, [createSnapshot])

  // Ripristina lo stato del notebook dopo un rollback dal modale/chatbot.
  const handleRestored = useCallback((detail: NotebookDetail) => {
    if (saveTimer.current) clearTimeout(saveTimer.current)
    isDirtyRef.current = false
    lastSnapshotRef.current = Date.now()
    queryClient.setQueryData(['notebook', notebookId], detail)
    setSaveStatus('saved')
  }, [notebookId, queryClient])

  const updateCell = useCallback((id: string, patch: Partial<Cell>) => {
    setCells((prev) => {
      const next = prev.map((cell) => (cell.id === id ? { ...cell, ...patch } : cell))
      if (patch.source !== undefined) scheduleSave(next)
      return next
    })
  }, [scheduleSave])

  const updateEditorSettings = useCallback((patch: Partial<NotebookEditorSettings>) => {
    setEditorSettings((prev) => {
      const next = { ...prev, ...patch }
      scheduleSave(cells, title, next)
      return next
    })
  }, [cells, scheduleSave, title])

  // ML Lab models attached to the sketch live in the notebook's editor settings (saved with it).
  const mlIdsKey = (editorSettings.ml_model_ids ?? []).join(',')
  useEffect(() => {
    const ids = mlIdsKey ? mlIdsKey.split(',') : []
    if (ids.length === 0) { setMlModels([]); setMlLoadedKey(''); return }
    let cancelled = false
    Promise.all(ids.map((id) => mlLabApi.runtimeModel(id).then((response) => response.data as MlRuntimeModel).catch(() => null)))
      .then((loaded) => { if (!cancelled) { setMlModels(loaded.filter((model): model is MlRuntimeModel => Boolean(model))); setMlLoadedKey(mlIdsKey) } })
    return () => { cancelled = true }
  }, [mlIdsKey])

  // True from the first render with attached models until they are fetched: the sketch must not start before that.
  const mlLoading = mlIdsKey !== '' && mlLoadedKey !== mlIdsKey
  const mlMissing = mlLoading ? 0 : Math.max(0, (editorSettings.ml_model_ids ?? []).length - mlModels.length)
  const attachMlModel = useCallback((project: MLLabProjectSummary) => {
    const current = editorSettings.ml_model_ids ?? []
    if (!current.includes(project.id)) updateEditorSettings({ ml_model_ids: [...current, project.id] })
  }, [editorSettings.ml_model_ids, updateEditorSettings])
  const detachMlModel = useCallback((id: string) => {
    updateEditorSettings({ ml_model_ids: (editorSettings.ml_model_ids ?? []).filter((item) => item !== id) })
  }, [editorSettings.ml_model_ids, updateEditorSettings])

  const replaceLineRange = useCallback((source: string, lineStart: number, lineEnd: number, replacement: string) => {
    const lines = source.split('\n')
    const replacementLines = replacement.replace(/\r\n/g, '\n').split('\n')
    lines.splice(Math.max(0, lineStart - 1), Math.max(1, lineEnd - lineStart + 1), ...replacementLines)
    return lines.join('\n')
  }, [])

  const insertCellBelow = useCallback((afterId?: string) => {
    if (projectType === 'p5js' || projectType === 'strudel' || isDeviceNotebook(projectType)) return
    const cell = newCell()
    setCells((prev) => {
      if (!afterId) {
        const next = [...prev, cell]
        scheduleSave(next)
        return next
      }
      const idx = prev.findIndex((c) => c.id === afterId)
      const next = [...prev]
      next.splice(idx + 1, 0, cell)
      scheduleSave(next)
      return next
    })
    setActiveCellId(cell.id)
  }, [projectType, scheduleSave])

  const deleteCell = useCallback((id: string) => {
    if (projectType === 'p5js' || projectType === 'strudel' || isDeviceNotebook(projectType)) return
    setCells((prev) => {
      const next = prev.length <= 1 ? [newCell()] : prev.filter((cell) => cell.id !== id)
      scheduleSave(next)
      return next
    })
  }, [projectType, scheduleSave])

  const moveCell = useCallback((id: string, dir: 'up' | 'down') => {
    if (projectType === 'p5js' || projectType === 'strudel' || isDeviceNotebook(projectType)) return
    setCells((prev) => {
      const idx = prev.findIndex((c) => c.id === id)
      if (idx < 0) return prev
      if (dir === 'up' && idx === 0) return prev
      if (dir === 'down' && idx === prev.length - 1) return prev
      const next = [...prev]
      const swap = dir === 'up' ? idx - 1 : idx + 1
      ;[next[idx], next[swap]] = [next[swap], next[idx]]
      scheduleSave(next)
      return next
    })
  }, [projectType, scheduleSave])

  // p5js file management
  const addP5File = useCallback(() => {
    const idx = cells.length
    const cell = newCell(`file${idx}.js`)
    setCells((prev) => {
      const next = [...prev, cell]
      scheduleSave(next)
      return next
    })
    setActiveCellId(cell.id)
  }, [cells.length, scheduleSave])

  const deleteP5File = useCallback((id: string) => {
    setCells((prev) => {
      if (prev.length <= 1) return prev
      const next = prev.filter((c) => c.id !== id)
      scheduleSave(next)
      return next
    })
    setActiveCellId((prev) => {
      if (prev === id) return cells.find((c) => c.id !== id)?.id ?? null
      return prev
    })
  }, [cells, scheduleSave])

  const commitRename = useCallback(() => {
    if (!renamingCellId || !renameValue.trim()) {
      setRenamingCellId(null)
      return
    }
    const name = renameValue.trim().endsWith('.js') ? renameValue.trim() : `${renameValue.trim()}.js`
    setCells((prev) => {
      const next = prev.map((c) => c.id === renamingCellId ? { ...c, name } : c)
      scheduleSave(next)
      return next
    })
    setRenamingCellId(null)
  }, [renamingCellId, renameValue, scheduleSave])

  const activeCell = cells.find((cell) => cell.id === activeCellId) ?? cells[0]
  const insertModelCode = useCallback((code: string, replace: boolean) => {
    if (!activeCell) return
    updateCell(activeCell.id, { source: replace ? code : `${activeCell.source.replace(/\s+$/, '')}\n${code}` })
    setModelsOpen(false)
    setPreviewNonce((value) => value + 1)
  }, [activeCell, updateCell])
  const p5Files = cells.map((c) => ({ name: c.name ?? 'sketch.js', source: c.source }))
  p5FilesRef.current = p5Files
  editorSettingsRef.current = editorSettings
  mlModelsRef.current = mlModels
  const p5SourceKey = p5Files.map((f) => f.source).join('\n')
  const gameSource = activeCell?.source ?? ''

  const lastOutput = projectType === 'python'
    ? (activeCell?.outputs
      .map((output) => output.text || `${output.ename}: ${output.evalue}`)
      .filter(Boolean)
      .join('\n') || '')
    : (previewRuntimeError || '')

  const runPythonCell = useCallback(async (id: string) => {
    if (pyStatus !== 'ready' || runningCellId) return
    const cell = cells.find((item) => item.id === id)
    if (!cell || !cell.source.trim()) return

    setRunningCellId(id)
    const outputs = await pyRunCell(cell.source)
    const count = execCounter + 1
    setExecCounter(count)

    setCells((prev) => {
      const next = prev.map((item) => (item.id === id ? { ...item, outputs, execution_count: count } : item))
      scheduleSave(next)
      return next
    })
    setRunningCellId(null)
  }, [cells, execCounter, pyRunCell, pyStatus, runningCellId, scheduleSave])

  const handleP5Play = useCallback(() => {
    setP5Playing(true)
    setPreviewRuntimeError(null)
    setConsoleEntries([])
    setPreviewNonce((v) => v + 1)
  }, [])

  const handleP5Stop = useCallback(() => {
    stopP5SharedCamera()
    p5IframeWindowRef.current?.postMessage({ source: 'p5-control', action: 'stop' }, '*')
    setP5Playing(false)
  }, [])

  const handleGamePlay = useCallback(() => {
    setGamePlaying(true)
    setPreviewRuntimeError(null)
    setPreviewNonce((value) => value + 1)
  }, [])

  const handleGameStop = useCallback(() => {
    gameIframeWindowRef.current?.postMessage({ source: 'game2d-control', action: 'stop' }, '*')
    setGamePlaying(false)
  }, [])

  const handleStrudelPlay = useCallback(() => {
    if (!activeCell?.source.trim()) return
    setStrudelError(null)
    strudelRef.current?.evaluate(activeCell.source)
  }, [activeCell])

  const handleStrudelStop = useCallback(() => {
    strudelRef.current?.stop()
    setStrudelPlaying(false)
  }, [])

  const runAll = useCallback(async () => {
    if (projectType === 'p5js') {
      handleP5Play()
      return
    }
    if (projectType === 'strudel') {
      handleStrudelPlay()
      return
    }
    if (projectType === 'game2d') {
      handleGamePlay()
      return
    }
    if (pyStatus !== 'ready') return
    let counter = execCounter
    for (const cell of cells) {
      if (!cell.source.trim()) continue
      setRunningCellId(cell.id)
      const outputs = await pyRunCell(cell.source)
      counter += 1
      const currentCount = counter
      setCells((prev) => prev.map((item) =>
        item.id === cell.id ? { ...item, outputs, execution_count: currentCount } : item,
      ))
      setRunningCellId(null)
    }
    setExecCounter(counter)
    setCells((prev) => {
      scheduleSave(prev)
      return prev
    })
  }, [cells, execCounter, handleGamePlay, handleP5Play, projectType, pyRunCell, pyStatus, scheduleSave])

  const runCell = useCallback(async (id: string) => {
    if (projectType === 'p5js') {
      setActiveCellId(id)
      handleP5Play()
      return
    }
    if (projectType === 'game2d') {
      setActiveCellId(id)
      handleGamePlay()
      return
    }
    if (projectType === 'strudel') {
      setActiveCellId(id)
      handleStrudelPlay()
      return
    }
    await runPythonCell(id)
  }, [handleGamePlay, handleP5Play, handleStrudelPlay, projectType, runPythonCell])

  useEffect(() => {
    if (projectType !== 'p5js' || !editorSettings.live_preview || !p5Playing) return
    if (previewTimer.current) clearTimeout(previewTimer.current)
    previewTimer.current = setTimeout(() => {
      setPreviewRuntimeError(null)
      setConsoleEntries([])
      setPreviewNonce((value) => value + 1)
    }, 220)
    return () => {
      if (previewTimer.current) clearTimeout(previewTimer.current)
    }
  }, [editorSettings.live_preview, p5Playing, p5SourceKey, projectType])  // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (projectType !== 'game2d' || !editorSettings.live_preview || !gamePlaying) return
    if (previewTimer.current) clearTimeout(previewTimer.current)
    previewTimer.current = setTimeout(() => {
      setPreviewRuntimeError(null)
      setPreviewNonce((value) => value + 1)
    }, 320)
    return () => {
      if (previewTimer.current) clearTimeout(previewTimer.current)
    }
  }, [editorSettings.live_preview, gamePlaying, gameSource, projectType])

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (!event.data) return
      if (event.data.source === 'p5-preview') {
        if (event.data.type === 'runtime-error') {
          const message = String(event.data.payload || (isEnglish ? 'Runtime error' : 'Errore di runtime'))
          setPreviewRuntimeError(message)
          // L'errore va anche nel log persistente della console: il banner in fondo
          // sparisce al prossimo "ready" (nuova esecuzione), il log no — così lo
          // studente può sempre scorrere indietro e vedere cosa si è rotto e quando.
          setConsoleEntries((prev) => [...prev, { id: uuidv4(), level: 'error', args: [message], ts: Date.now() }])
          setConsoleOpen(true)
        }
        if (event.data.type === 'ready') setPreviewRuntimeError(null)
        if (event.data.type === 'console') {
          const { level, args } = event.data.payload as { level: 'log' | 'warn' | 'error'; args: string[] }
          setConsoleEntries((prev) => [...prev, { id: uuidv4(), level, args, ts: Date.now() }])
          setConsoleOpen(true)
        }
      }
      if (event.data.source === 'strudel-preview') {
        if (event.data.type === 'error') setStrudelError(event.data.payload?.message || tl("Errore"))
        if (event.data.type === 'status') {
          setStrudelPlaying(event.data.payload?.playing || false)
          if (event.data.payload?.playing) setStrudelError(null)
        }
      }
      if (event.data.source === 'game2d-preview') {
        if (event.data.type === 'runtime-error') setPreviewRuntimeError(String(event.data.payload || (isEnglish ? 'Runtime error' : 'Errore di runtime')))
        if (event.data.type === 'ready') setPreviewRuntimeError(null)
        if (event.data.type === 'status' && typeof event.data.payload?.playing === 'boolean') {
          setGamePlaying(event.data.payload.playing)
        }
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [])

  // Auto-eval strudel: when source changes while playing, queue eval at next bar boundary
  useEffect(() => {
    if (!strudelPlaying || !activeCell?.source.trim()) return
    if (strudelAutoEvalTimer.current) clearTimeout(strudelAutoEvalTimer.current)
    strudelAutoEvalTimer.current = setTimeout(() => {
      strudelRef.current?.evaluate(activeCell.source)
    }, 600)
    return () => {
      if (strudelAutoEvalTimer.current) clearTimeout(strudelAutoEvalTimer.current)
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeCell?.source])

  // Fast visual preview: update PROSSIMA bar within 150ms of typing while playing
  useEffect(() => {
    if (!strudelPlaying || !activeCell?.source.trim()) return
    if (strudelPreviewTimer.current) clearTimeout(strudelPreviewTimer.current)
    strudelPreviewTimer.current = setTimeout(() => {
      strudelRef.current?.preview(activeCell.source)
    }, 150)
    return () => {
      if (strudelPreviewTimer.current) clearTimeout(strudelPreviewTimer.current)
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeCell?.source])

  useEffect(() => {
    if (inputState) {
      setInputValue('')
      setTimeout(() => inputRef.current?.focus(), 50)
    }
  }, [inputState])

  useEffect(() => {
    if (renamingCellId) setTimeout(() => renameRef.current?.focus(), 30)
  }, [renamingCellId])

  const handleRestart = () => {
    restartKernel()
    setExecCounter(0)
    setRunningCellId(null)
    setCells((prev) => prev.map((cell) => ({ ...cell, outputs: [], execution_count: null })))
  }

  // «Stop» interrupts the running cell (KeyboardInterrupt, variables kept); the runtime restarts only if the
  // code does not answer (usePyodide HARD_STOP_MS). The cell's own run settles runningCellId.
  const handleStop = () => {
    pyInterrupt()
  }

  const handleTitleSave = () => {
    setEditingTitle(false)
    scheduleSave(cells, title)
  }

  const applyProposal = useCallback((cellId: string, proposalId: string) => {
    const proposal = (assistantProposals[cellId] || []).find((item) => item.id === proposalId)
    if (!proposal) return
    // Snapshot dello stato attuale: così la modifica dell'AI è sempre annullabile.
    createSnapshot(tl("Prima della proposta AI"), 'ai')
    setCells((prev) => {
      const next = prev.map((cell) => {
        if (cell.id !== cellId) return cell
        return {
          ...cell,
          source: replaceLineRange(cell.source, proposal.line_start, proposal.line_end, proposal.replacement),
        }
      })
      scheduleSave(next)
      return next
    })
    // Le altre proposte pendenti sulla stessa cella hanno line_start/line_end calcolati
    // sulla sorgente ORIGINALE (tutte generate dalla stessa risposta LLM). Applicandone una
    // il numero di righe della cella cambia: senza ribasare le altre, il prossimo "Applica"
    // sostituirebbe le righe sbagliate e romperebbe lo script. Ricalcoliamo l'offset e
    // scartiamo le proposte che si sovrappongono a quella appena applicata (ormai stale).
    const oldLineCount = proposal.line_end - proposal.line_start + 1
    const newLineCount = proposal.replacement.replace(/\r\n/g, '\n').split('\n').length
    const delta = newLineCount - oldLineCount
    setAssistantProposals((prev) => {
      const rebased = (prev[cellId] || [])
        .filter((item) => item.id !== proposalId)
        .filter((item) => item.line_end < proposal.line_start || item.line_start > proposal.line_end)
        .map((item) => (
          item.line_start > proposal.line_end
            ? { ...item, line_start: item.line_start + delta, line_end: item.line_end + delta }
            : item
        ))
      return { ...prev, [cellId]: rebased }
    })
    if (proposal.required_libraries && proposal.required_libraries.length > 0) {
      const current = editorSettings.libraries ?? []
      const missing = proposal.required_libraries.filter((id) => !current.includes(id))
      if (missing.length > 0) {
        updateEditorSettings({ libraries: [...current, ...missing] })
      }
    }
    setAssistantSummary(tl("Ho preparato una proposta didattica applicata al codice. Se vuoi, chiedimi nel tutor perché questa modifica è utile."))
  }, [assistantProposals, createSnapshot, editorSettings.libraries, replaceLineRange, scheduleSave, updateEditorSettings])

  /** p5.js: the agent's edit is applied straight away; the editor shows it as an inline diff (cell id → source before the edit). */
  const [agentDiffs, setAgentDiffs] = useState<Record<string, string>>({})
  const dismissAgentDiff = useCallback((cellId: string) => setAgentDiffs((prev) => { const { [cellId]: _gone, ...rest } = prev; return rest }), [])
  const revertAgentDiff = useCallback((cellId: string) => {
    const before = agentDiffs[cellId]
    if (before == null) return
    setCells((prev) => { const next = prev.map((cell) => (cell.id === cellId ? { ...cell, source: before } : cell)); scheduleSave(next); return next })
    dismissAgentDiff(cellId)
  }, [agentDiffs, dismissAgentDiff, scheduleSave])
  const applyAgentProposalsInline = useCallback((cellId: string, proposals: NotebookCodeProposal[]) => {
    const cell = cells.find((item) => item.id === cellId)
    if (!cell || proposals.length === 0) return false
    createSnapshot(tl("Prima della proposta AI"), 'ai')
    // Ranges refer to the ORIGINAL source: apply from the bottom up so earlier ranges stay valid.
    const source = [...proposals].sort((a, b) => b.line_start - a.line_start)
      .reduce((text, proposal) => replaceLineRange(text, proposal.line_start, proposal.line_end, proposal.replacement), cell.source)
    setCells((prev) => { const next = prev.map((item) => (item.id === cellId ? { ...item, source } : item)); scheduleSave(next); return next })
    setAgentDiffs((prev) => ({ ...prev, [cellId]: prev[cellId] ?? cell.source }))
    setAssistantProposals((prev) => ({ ...prev, [cellId]: [] }))
    const current = editorSettings.libraries ?? []
    const missing = Array.from(new Set(proposals.flatMap((proposal) => proposal.required_libraries ?? []))).filter((id) => !current.includes(id))
    if (missing.length > 0) updateEditorSettings({ libraries: [...current, ...missing] })
    return true
  }, [cells, createSnapshot, editorSettings.libraries, replaceLineRange, scheduleSave, updateEditorSettings])

  const rejectProposal = useCallback((cellId: string, proposalId: string) => {
    setAssistantProposals((prev) => ({
      ...prev,
      [cellId]: (prev[cellId] || []).filter((item) => item.id !== proposalId),
    }))
  }, [])

  const analyzeConsoleError = useCallback(async () => {
    if (!notebookId || !activeCell) return
    const errorLines = [
      previewRuntimeError,
      ...consoleEntries.filter((e) => e.level === 'error').map((e) => e.args.join(' ')),
    ].filter(Boolean).join('\n')
    if (!errorLines) return
    setConsoleAiLoading(true)
    setConsoleAiResponse(null)
    setConsoleOpen(true)
    try {
      const res = await notebooksApi.tutorChat(notebookId, {
        message: projectType === 'game2d'
          ? (isEnglish
              ? `Analyze this error in the Game 2D JSON schema or Phaser runner and explain the cause in a didactic way.\n\nError:\n${errorLines}\n\nJSON:\n${activeCell.source}`
              : `Analizza questo errore nello schema JSON Game 2D o nel runner Phaser e spiega la causa in modo didattico.\n\nErrore:\n${errorLines}\n\nJSON:\n${activeCell.source}`)
          : (isEnglish
              ? `Analyze this error in the p5.js code and explain the cause in a didactic way.\n\nError:\n${errorLines}\n\nCode:\n${activeCell.source}`
              : `Analizza questo errore nel codice p5.js e spiega la causa in modo didattico.\n\nErrore:\n${errorLines}\n\nCodice:\n${activeCell.source}`),
        current_cell_source: activeCell.source,
        last_output: errorLines,
        pending_proposals: [],
      })
      setConsoleAiResponse(res.data.response)
    } catch {
      setConsoleAiResponse(isEnglish ? 'I cannot analyze the error right now.' : 'Non riesco ad analizzare l\'errore in questo momento.')
    } finally {
      setConsoleAiLoading(false)
    }
  }, [activeCell, consoleEntries, isEnglish, notebookId, previewRuntimeError, projectType])

  const proposeConsoleFix = useCallback(async () => {
    if (!notebookId || !activeCell) return
    setAssistantLoading(true)
    const errorLines = [
      previewRuntimeError,
      ...consoleEntries.filter((e) => e.level === 'error').map((e) => e.args.join(' ')),
    ].filter(Boolean).join('\n')
    try {
      const res = await notebooksApi.assist(notebookId, {
        current_cell_source: activeCell.source,
        last_output: errorLines,
      })
      setAssistantSummary(res.data.summary || '')
      setAssistantProposals((prev) => ({
        ...prev,
        [activeCell.id]: res.data.proposals || [],
      }))
    } catch {
      setAssistantSummary(tl("Non riesco a proporre modifiche in questo momento."))
    } finally {
      setAssistantLoading(false)
    }
  }, [activeCell, consoleEntries, notebookId, previewRuntimeError])

  const beginHorizontalResize = useCallback((
    startEvent: ReactPointerEvent<HTMLDivElement>,
    onMove: (clientX: number) => void,
    onResizeStart: () => void,
    onResizeEnd: () => void,
  ) => {
    if (startEvent.button !== 0) return
    startEvent.preventDefault()

    const handle = startEvent.currentTarget
    let finished = false

    const handlePointerMove = (event: PointerEvent) => {
      onMove(event.clientX)
    }

    const finish = () => {
      if (finished) return
      finished = true
      document.body.style.userSelect = ''
      document.body.style.cursor = ''
      onResizeEnd()
      handle.removeEventListener('pointermove', handlePointerMove)
      handle.removeEventListener('pointerup', finish)
      handle.removeEventListener('pointercancel', finish)
      handle.removeEventListener('lostpointercapture', finish)
      window.removeEventListener('blur', finish)
      if (handle.hasPointerCapture?.(startEvent.pointerId)) {
        handle.releasePointerCapture(startEvent.pointerId)
      }
    }

    onResizeStart()
    document.body.style.userSelect = 'none'
    document.body.style.cursor = 'col-resize'
    handle.setPointerCapture?.(startEvent.pointerId)
    handle.addEventListener('pointermove', handlePointerMove)
    handle.addEventListener('pointerup', finish)
    handle.addEventListener('pointercancel', finish)
    handle.addEventListener('lostpointercapture', finish)
    window.addEventListener('blur', finish)
  }, [])

  const startStrudelResize = useCallback((startEvent: ReactPointerEvent<HTMLDivElement>) => {
    const startX = startEvent.clientX
    const startRatio = strudelSplitRatio

    beginHorizontalResize(
      startEvent,
      (clientX) => {
        const delta = (clientX - startX) / window.innerWidth
        setStrudelSplitRatio(Math.min(0.72, Math.max(0.34, startRatio + delta)))
      },
      () => setIsStrudelResizing(true),
      () => setIsStrudelResizing(false),
    )
  }, [beginHorizontalResize, strudelSplitRatio])

  const startP5Resize = useCallback((startEvent: ReactPointerEvent<HTMLDivElement>) => {
    const startX = startEvent.clientX
    const startRatio = p5SplitRatio

    beginHorizontalResize(
      startEvent,
      (clientX) => {
        const delta = (clientX - startX) / window.innerWidth
        setP5SplitRatio(Math.min(0.72, Math.max(0.34, startRatio + delta)))
      },
      () => setIsP5Resizing(true),
      () => setIsP5Resizing(false),
    )
  }, [beginHorizontalResize, p5SplitRatio])

  const startGameResize = useCallback((startEvent: ReactPointerEvent<HTMLDivElement>) => {
    const startX = startEvent.clientX
    const startRatio = gameSplitRatio

    beginHorizontalResize(
      startEvent,
      (clientX) => {
        const delta = (clientX - startX) / window.innerWidth
        setGameSplitRatio(Math.min(0.68, Math.max(0.32, startRatio + delta)))
      },
      () => setIsGameResizing(true),
      () => setIsGameResizing(false),
    )
  }, [beginHorizontalResize, gameSplitRatio])

  const startTutorResize = useCallback((startEvent: ReactPointerEvent<HTMLDivElement>) => {
    const startX = startEvent.clientX
    const startWidth = tutorSidebarWidth

    beginHorizontalResize(
      startEvent,
      (clientX) => {
        const delta = startX - clientX
        const width = Math.min(TUTOR_MAX_WIDTH, Math.max(TUTOR_MIN_WIDTH, startWidth + delta))
        setTutorSidebarWidth(width)
        try { window.localStorage.setItem(TUTOR_WIDTH_KEY, String(Math.round(width))) } catch { /* storage unavailable */ }
      },
      () => setIsTutorResizing(true),
      () => setIsTutorResizing(false),
    )
  }, [beginHorizontalResize, tutorSidebarWidth])

  const pyStatusIcon = {
    idle: <Cpu className="h-3 w-3 text-slate-500" />,
    loading: <Loader2 className="h-3 w-3 animate-spin text-amber-400" />,
    ready: <Zap className="h-3 w-3 text-emerald-400" />,
    error: <AlertCircle className="h-3 w-3 text-red-400" />,
  }[pyStatus]

  const pyStatusText = {
    idle: tl("Kernel fermo"),
    loading: tl("Avvio kernel Python…"),
    ready: tl("Kernel pronto"),
    error: pyError || tl("Errore kernel"),
  }[pyStatus]

  if (isLoading) {
    return (
      <div className="flex h-full items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-indigo-400" />
      </div>
    )
  }

  const fontWeight = editorSettings.font_weight ?? 400
  const deviceLanguage = editorSettings.device_language ?? editorSettings.microbit_language ?? 'python'
  const deviceLabel = projectType === 'circuitplayground' ? 'Circuit Playground Express' : 'micro:bit'
  const deviceShortLabel = projectType === 'circuitplayground' ? 'Circuit Playground' : 'micro:bit'
  const deviceKind = projectType === 'circuitplayground' ? 'circuitplayground' : 'microbit'

  // Python sits on the neutral surface: the pink brand tint read as an error background (owner request 2026-12-14).
  const projectTone: PastelTone = projectType === 'python'
    ? 'slate'
    : isDeviceNotebook(projectType)
      ? 'slate'
    : projectType === 'strudel'
      ? 'violet'
      : projectType === 'game2d'
        ? 'cyan'
        : 'emerald'

  return (
    <>
    <div className="flex h-full min-h-0 gap-3 bg-slate-100 p-4">
      {/* ── Main notebook card ───────────────────────────────────────────── */}
      <div className={`flex min-h-0 flex-1 flex-col overflow-hidden rounded-[var(--ds-radius-frame)] text-slate-900 shadow-[0_18px_60px_rgba(23,23,23,0.10)] ${PASTEL_SURFACES[projectTone]}`}>
        {/* Unified toolbar — riga singola, scorre in orizzontale su finestre strette */}
        <div className="flex flex-nowrap items-center gap-3 overflow-x-auto bg-[var(--ds-surface-raised)] px-3 py-1.5 shadow-[var(--ds-shadow-1)] [scrollbar-width:none] [&_.app-icon]:!h-4 [&_.app-icon]:!w-4 [&_svg]:!h-4 [&_svg]:!w-4 [&_button]:!text-xs">
          <IconButton
            type="button"
            size="sm"
            surface="soft"
            tone="neutral"
            className="shrink-0"
            onClick={handleBack}
            title={isEnglish ? 'Back to notebooks' : 'Torna ai notebook'}
          >
            <ArrowLeft />
          </IconButton>
          <SectionIllustration section="/teacher/notebooks" compact />
          {editingTitle ? (
            <input
              ref={titleRef}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              onBlur={handleTitleSave}
              onKeyDown={(e) => e.key === 'Enter' && handleTitleSave()}
              className="w-40 shrink-0 rounded-lg border border-slate-300/80 bg-white/80 px-2 py-1 text-xs font-semibold text-slate-900 outline-none"
              autoFocus
            />
          ) : (
            <Button
              type="button"
              surface="ghost"
              tone="neutral"
              density="compact"
              onClick={() => setEditingTitle(true)}
              className="max-w-[150px] shrink-0 justify-start truncate px-1.5 text-xs font-semibold"
              title={isEnglish ? 'Edit title' : 'Modifica titolo'}
            >
              {title || (isEnglish ? 'Untitled' : 'Senza titolo')}
            </Button>
          )}

          <span className={`shrink-0 rounded-full px-2 py-0.5 text-[9px] font-semibold ${
`${PASTEL_ICON_BACKGROUNDS[projectTone]} ${PASTEL_ICON_TEXT[projectTone]}`
          }`}>
            {projectType}
          </span>

          <div className="flex shrink-0 items-center gap-1.5">
            {isDeviceNotebook(projectType) && projectType === 'circuitplayground' ? (
              <span className="ds-toolbar-chip rounded-full px-2.5 py-1 text-[11px] font-semibold text-[var(--text-primary)]">CircuitPython</span>
            ) : isDeviceNotebook(projectType) && (
              <Select
                value={deviceLanguage}
                onChange={(e) => updateEditorSettings({ device_language: e.target.value as 'python' | 'javascript' })}
                density="compact"
                surface="glass"
                className="h-8 w-[100px] px-2 pr-6 text-[11px]"
                title={isEnglish ? 'Language' : 'Linguaggio'}
              >
                <option value="python">Python</option>
                <option value="javascript">JavaScript</option>
              </Select>
            )}

            {projectType === 'microbit' && (
              <IconButton type="button" size="sm" tone="neutral" surface="soft" onClick={() => setMicrobitManualOpen(true)} title={tl("Manuale micro:bit")}>
                <BookOpen />
              </IconButton>
            )}

            {(projectType === 'p5js' || projectType === 'game2d') && (
              <label
                className={`ds-toolbar-chip flex h-8 cursor-pointer items-center gap-2 rounded-full px-3 text-[11px] font-semibold text-[var(--text-primary)] ${editorSettings.live_preview ? 'ds-selected' : ''}`}
                title={isEnglish ? 'Live preview: the sketch updates while you type' : 'Anteprima live: lo sketch si aggiorna mentre scrivi'}
              >
                <span className={`h-2 w-2 rounded-full ${editorSettings.live_preview ? 'bg-emerald-500' : 'bg-slate-300'}`} />
                Live
                <input
                  type="checkbox"
                  checked={editorSettings.live_preview}
                  onChange={(e) => updateEditorSettings({ live_preview: e.target.checked })}
                  className="sr-only"
                />
              </label>
            )}
          </div>

          <div className="ml-auto shrink-0" />
          <ToolbarFullscreenButton />

          <div className="flex shrink-0 items-center gap-2">
            {projectType === 'strudel' && (
              <>
                <div className="relative">
                  <Button
                    type="button"
                    density="compact"
                    tone="warning"
                    surface="soft"
                    onClick={() => setStrudelTemplatesOpen((v) => !v)}
                    title={isEnglish ? 'Ready-made patterns' : 'Modelli pronti'}
                  >
                    <BookOpen />
                    {isEnglish ? 'Templates' : 'Modelli'}
                    <ChevronDown className={`transition-transform ${strudelTemplatesOpen ? 'rotate-180' : ''}`} />
                  </Button>
                  {strudelTemplatesOpen && (
                    <>
                      <div className="fixed inset-0 z-40" onClick={() => setStrudelTemplatesOpen(false)} />
                      <div className="absolute left-0 top-full z-50 mt-1 w-60 overflow-hidden rounded-xl border border-violet-200 bg-white shadow-lg">
                        {STRUDEL_TEMPLATES.map((tpl) => (
                          <Button
                            key={tpl.id}
                            type="button"
                            tone="neutral"
                            surface="ghost"
                            className="h-auto w-full flex-col items-start gap-0.5 rounded-none px-3 py-2.5 text-left"
                            onClick={() => {
                              if (activeCell) updateCell(activeCell.id, { source: tpl.code })
                              setStrudelTemplatesOpen(false)
                            }}
                          >
                            <span className="text-xs font-semibold text-slate-800">{tpl.label}</span>
                            <span className="text-[10px] text-slate-500">{tpl.description}</span>
                          </Button>
                        ))}
                      </div>
                    </>
                  )}
                </div>
                <Button type="button" density="compact" tone="accent" surface="solid" onClick={handleStrudelPlay} title={isEnglish ? 'Play (Shift+Enter)' : 'Suona (Shift+Enter)'}>
                  <Play />
                  Play
                </Button>
                <Button type="button" density="compact" tone="danger" surface="soft" onClick={handleStrudelStop} disabled={!strudelPlaying} title={isEnglish ? 'Stop' : 'Ferma'}>
                  <Pause />
                  Stop
                </Button>
              </>
            )}
            {projectType === 'game2d' && (
              <>
                <Button type="button" density="compact" tone="accent" surface="solid" onClick={handleGamePlay} title={isEnglish ? 'Run game' : 'Esegui gioco'}>
                  <Play />
                  Play
                </Button>
                <Button type="button" density="compact" tone="danger" surface="soft" onClick={handleGameStop} disabled={!gamePlaying} title={isEnglish ? 'Pause game' : 'Pausa gioco'}>
                  <Pause />
                  {tl("Pausa")}
                </Button>
              </>
            )}
            {projectType === 'p5js' && (
              <>
                <Button type="button" density="compact" tone={mlModels.length ? 'accent' : 'neutral'} surface="soft" onClick={() => setModelsOpen(true)} title={isEnglish ? 'Use a model trained in the ML Lab (hands, pose, images)' : 'Usa un modello addestrato nel Lab ML (mani, pose, immagini)'}>
                  <Brain />
                  {tl("Modelli")}
                  {mlModels.length > 0 && <span className="ml-0.5 rounded-full bg-violet-600 px-1.5 py-0.5 text-[9px] font-semibold text-white">{mlModels.length}</span>}
                </Button>
                <Button type="button" density="compact" tone="neutral" surface="soft" onClick={() => setLibraryManagerOpen((v) => !v)} title={isEnglish ? 'Manage extra libraries' : 'Gestisci librerie aggiuntive'}>
                  <PackagePlus />
                  {tl("Librerie")}
                  {(editorSettings.libraries ?? []).length > 0 && (
                    <span className="ml-0.5 rounded-full bg-indigo-600 px-1.5 py-0.5 text-[9px] font-semibold text-white">
                      {(editorSettings.libraries ?? []).length}
                    </span>
                  )}
                </Button>
                <span className="mx-1.5 h-5 w-px bg-slate-200" />
                <IconButton type="button" size="sm" tone="neutral" surface="soft" onClick={toggleP5Fullscreen} title={isEnglish ? 'Full-screen preview (Esc to exit)' : 'Anteprima a schermo intero (Esc per uscire)'}>
                  <Maximize2 />
                </IconButton>
                <Button type="button" density="compact" tone="accent" surface="solid" onClick={handleP5Play} title={isEnglish ? 'Run sketch' : 'Esegui sketch'}>
                  <Play />
                  Play
                </Button>
                <IconButton type="button" size="sm" tone="danger" surface="soft" onClick={handleP5Stop} disabled={!p5Playing} title={isEnglish ? 'Stop sketch' : 'Ferma sketch'}>
                  <Square className="fill-current" />
                </IconButton>
              </>
            )}
            {projectType === 'python' && (
              <>
                <Button type="button" density="compact" tone="accent" surface="solid" onClick={runAll} disabled={pyStatus !== 'ready' || !!runningCellId}>
                  <Play />
                  {isEnglish ? 'Run all' : 'Esegui tutto'}
                </Button>
                {runningCellId ? (
                  <Button type="button" density="compact" tone="danger" surface="soft" onClick={handleStop}>
                    <Square className="fill-current" />
                    Stop
                  </Button>
                ) : (
                  <Button type="button" density="compact" tone="neutral" surface="soft" onClick={handleRestart} disabled={pyStatus !== 'ready'}>
                    <RotateCcw />
                    Restart
                  </Button>
                )}
              </>
            )}
          </div>

          {projectType === 'python' ? (
            <div className="flex shrink-0 items-center gap-1 text-[11px] text-slate-500" title={pyStatusText}>
              {pyStatusIcon}
              {pyStatus === 'ready' && pyProgress && <span className="max-w-40 truncate">{pyProgress}</span>}
            </div>
          ) : isDeviceNotebook(projectType) ? (
            <div className="flex shrink-0 items-center gap-1 text-[11px] text-slate-600" title={`${deviceShortLabel} · Web Serial`}>
              <Cpu className="h-3.5 w-3.5" />
            </div>
          ) : projectType === 'strudel' ? (
            <div className={`flex shrink-0 items-center gap-1 text-[11px] ${strudelPlaying ? 'text-violet-600' : 'text-slate-500'}`} title={strudelPlaying ? tl("Suonando") : 'Live Music'}>
              <Music2 className="h-3.5 w-3.5" />
            </div>
          ) : projectType === 'game2d' ? (
            <div className={`flex shrink-0 items-center gap-1 text-[11px] ${gamePlaying ? 'text-cyan-700' : 'text-slate-500'}`} title={isEnglish ? 'Phaser runner' : 'Runner Phaser'}>
              <Gamepad2 className="h-3.5 w-3.5" />
            </div>
          ) : null}

          <div className="flex shrink-0 items-center text-[11px]" title={saveStatus === 'saving' ? (isEnglish ? 'Saving…' : 'Salvataggio…') : saveStatus === 'saved' ? (isEnglish ? 'Saved' : 'Salvato') : (isEnglish ? 'Unsaved' : 'Da salvare')}>
            {saveStatus === 'saving' && <Loader2 className="h-3.5 w-3.5 animate-spin text-slate-400" />}
            {saveStatus === 'saved' && <CheckCircle className="h-3.5 w-3.5 text-emerald-500" />}
            {saveStatus === 'unsaved' && <Save className="h-3.5 w-3.5 text-amber-400" />}
          </div>

          <AppearanceMenu open={appearanceOpen} onToggle={() => setAppearanceOpen((value) => !value)} onClose={() => setAppearanceOpen(false)} settings={editorSettings} onChange={updateEditorSettings} isEnglish={isEnglish} />

          {notebookId && (
            <IconButton
              type="button"
              size="sm"
              tone="neutral"
              surface="ghost"
              className="shrink-0"
              onClick={() => setVersionsOpen(true)}
              title={isEnglish ? 'Version history' : 'Cronologia versioni'}
            >
              <History />
            </IconButton>
          )}

          <IconButton
            type="button"
            size="sm"
            tone="neutral"
            surface="ghost"
            className="shrink-0"
            onClick={() => setOnboardingStep(0)}
            title={isEnglish ? 'Review the tutorial' : 'Rivedi tutorial'}
          >
            <HelpCircle />
          </IconButton>

          {assignedCopy && (
            <Button
              type="button"
              density="compact"
              tone="accent"
              surface="soft"
              disabled={submitMutation.isPending}
              onClick={() => submitMutation.mutate()}
              title={isResubmittingAssignedCopy
                ? (isEnglish ? 'Share a new version with your teacher' : 'Ricondividi una nuova versione con il docente')
                : (isEnglish ? 'Submit this notebook to your teacher' : 'Consegna questo notebook al docente')}
            >
              {submitMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send />}
              {isResubmittingAssignedCopy
                ? (isEnglish ? 'Share again' : 'Ricondividi')
                : (isEnglish ? 'Submit' : 'Consegna')}
            </Button>
          )}

          {notebookId && (
            <IconButton
              type="button"
              size="sm"
              tone={chatSidebarOpen ? 'accent' : 'neutral'}
              surface={chatSidebarOpen ? 'soft' : 'ghost'}
              className="shrink-0"
              onClick={() => setChatSidebarOpen((v) => !v)}
              title={chatSidebarOpen
                ? (isEnglish ? 'Close tutor sidebar' : 'Chiudi sidebar tutor')
                : (isEnglish ? 'Open tutor as sidebar' : 'Apri tutor come sidebar')}
            >
              <PanelRight />
            </IconButton>
          )}
        </div>

        {projectType === 'python' && pyStatus === 'loading' && (
          <div className="px-4 py-2 text-xs text-slate-600 shadow-[inset_0_-1px_0_var(--ds-frame-divider)]">
            {pyProgress ? `${pyProgress} ` : ''}
            {isEnglish
              ? 'Python runs on this computer: the first start downloads it once, then it opens straight away.'
              : 'Python gira su questo computer: la prima volta viene scaricato, poi parte subito.'}
          </div>
        )}
        {projectType === 'python' && pyStatus === 'error' && (
          <div className="px-4 py-2 text-xs text-red-700 shadow-[inset_0_-1px_0_var(--ds-frame-divider)]">
            {pyError}
          </div>
        )}

        <div className="flex min-h-0 flex-1 flex-col">
          {isDeviceNotebook(projectType) ? (
            <div className="flex min-h-0 flex-1 overflow-hidden">
              <div className={`flex min-h-0 flex-1 overflow-hidden ${PASTEL_SURFACES.slate}`}>
                <div className="flex min-h-0 min-w-0 flex-[1.15] flex-col overflow-hidden bg-slate-950">
                  <div className="flex flex-shrink-0 items-center gap-2 border-b border-slate-800 bg-slate-900 px-3 py-1.5">
                    <Cpu className="h-3 w-3 text-slate-300" />
                    <span className="font-mono text-[10px] text-slate-300/70">
                      {deviceLanguage === 'javascript' ? 'main.js' : 'main.py'} · {deviceLabel}
                    </span>
                    <div className="flex-1" />
                    <span className="rounded-full bg-slate-800 px-2 py-0.5 text-[10px] font-semibold text-slate-400">
                      single page
                    </span>
                  </div>
                  {activeCell && (
                    <NotebookCell
                      cell={activeCell}
                      projectType={projectType}
                      theme={editorSettings.theme}
                      fontSize={editorSettings.font_size}
                      fontFamily={editorSettings.font_family}
                      fontWeight={fontWeight}
                      isRunning={false}
                      isActive
                      isCompact
                      showOutputs={false}
                      proposals={assistantProposals[activeCell.id] || []}
                      onActivate={() => setActiveCellId(activeCell.id)}
                      onChange={(source) => updateCell(activeCell.id, { source })}
                      onRun={() => undefined}
                      onApplyProposal={(proposalId) => applyProposal(activeCell.id, proposalId)}
                      onRejectProposal={(proposalId) => rejectProposal(activeCell.id, proposalId)}
                      agentDiffBefore={agentDiffs[activeCell.id]}
                      onDismissAgentDiff={() => dismissAgentDiff(activeCell.id)}
                      onRevertAgentDiff={() => revertAgentDiff(activeCell.id)}
                    />
                  )}
                </div>

                <div className="w-px flex-shrink-0 bg-slate-300" />

                <div className="min-h-0 min-w-[320px] flex-1 overflow-hidden">
                  {deviceKind === 'circuitplayground' ? (
                    <CircuitPlaygroundPanel
                      source={activeCell?.source ?? ''}
                      onReplaceSource={(source) => {
                        if (activeCell) updateCell(activeCell.id, { source })
                      }}
                    />
                  ) : (
                    <NotebookMicrobitSerialPanel
                      device={deviceKind}
                      source={activeCell?.source ?? ''}
                      onReplaceSource={(source) => {
                        if (activeCell) updateCell(activeCell.id, { source })
                      }}
                    />
                  )}
                </div>
              </div>
            </div>
          ) : projectType === 'strudel' ? (
            <div className="flex min-h-0 flex-1 p-4 gap-0 overflow-hidden">
              <div className={`flex min-h-0 flex-1 overflow-hidden rounded-xl shadow-sm ${PASTEL_SURFACES.slate}`}>
                {/* Left: editor */}
                <div
                  className="flex min-h-0 min-w-0 flex-col overflow-hidden bg-slate-950"
                  style={{ flexBasis: `${strudelSplitRatio * 100}%` }}
                >
                  {/* Strudel header bar */}
                  <div className="flex flex-shrink-0 items-center gap-2 border-b border-slate-800 bg-slate-900 px-3 py-1.5">
                    <Music2 className="h-3 w-3 text-violet-400" />
                    <span className="font-mono text-[10px] text-violet-300/60">strudel pattern</span>
                  </div>
                  {activeCell && (
                    <NotebookCell
                      cell={activeCell}
                      projectType="strudel"
                      theme={editorSettings.theme}
                      fontSize={editorSettings.font_size}
                      fontFamily={editorSettings.font_family}
                      fontWeight={fontWeight}
                      isRunning={false}
                      isActive
                      isCompact
                      showOutputs={false}
                      proposals={[]}
                      onActivate={() => setActiveCellId(activeCell.id)}
                      onChange={(source) => updateCell(activeCell.id, { source })}
                      onRun={handleStrudelPlay}
                    />
                  )}
                </div>

                {/* Resize handle */}
                <div
                  onPointerDown={startStrudelResize}
                  className={`group relative w-2 flex-shrink-0 cursor-col-resize touch-none ${isStrudelResizing ? 'bg-violet-200' : 'bg-slate-200 hover:bg-violet-200'}`}
                  title={isEnglish ? 'Resize editor and preview' : 'Ridimensiona editor e preview'}
                >
                  <div className={`absolute inset-0 m-auto h-14 w-1 rounded-full transition ${isStrudelResizing ? 'bg-violet-500' : 'bg-slate-400 group-hover:bg-violet-500'}`} />
                </div>

                {/* Right: Strudel preview */}
                <div className={`relative min-h-0 min-w-0 flex-1 ${isStrudelResizing ? 'pointer-events-none' : ''}`}>
                  <Suspense fallback={previewFallback}>
                    <NotebookStrudelPreview
                      ref={strudelRef}
                      runtimeError={strudelError}
                    />
                  </Suspense>
                </div>
              </div>
            </div>
          ) : projectType === 'game2d' ? (
            <div className="flex min-h-0 flex-1 flex-col gap-2 p-4">
              <div className={`flex min-h-0 flex-1 overflow-hidden rounded-xl shadow-sm ${PASTEL_SURFACES.slate}`}>
                <div
                  className="flex min-h-0 min-w-0 flex-col overflow-hidden bg-slate-950"
                  style={{ flexBasis: `${gameSplitRatio * 100}%` }}
                >
                  <div className="flex flex-shrink-0 items-center gap-2 border-b border-slate-800 bg-slate-900 px-3 py-1.5">
                    <Gamepad2 className="h-3 w-3 text-cyan-300" />
                    <span className="font-mono text-[10px] text-cyan-200/70">game.json · schema driven</span>
                  </div>
                  {activeCell && (
                    <NotebookCell
                      cell={activeCell}
                      projectType="game2d"
                      theme={editorSettings.theme}
                      fontSize={editorSettings.font_size}
                      fontFamily={editorSettings.font_family}
                      fontWeight={fontWeight}
                      isRunning={false}
                      isActive
                      isCompact
                      showOutputs={false}
                      proposals={assistantProposals[activeCell.id] || []}
                      onActivate={() => setActiveCellId(activeCell.id)}
                      onChange={(source) => updateCell(activeCell.id, { source })}
                      onRun={() => runCell(activeCell.id)}
                      onApplyProposal={(proposalId) => applyProposal(activeCell.id, proposalId)}
                      onRejectProposal={(proposalId) => rejectProposal(activeCell.id, proposalId)}
                    />
                  )}
                </div>

                <div
                  onPointerDown={startGameResize}
                  className={`group relative w-2 flex-shrink-0 cursor-col-resize touch-none ${isGameResizing ? 'bg-cyan-200' : 'bg-slate-200 hover:bg-cyan-200'}`}
                  title={isEnglish ? 'Resize schema and game preview' : 'Ridimensiona schema e anteprima gioco'}
                >
                  <div className={`absolute inset-0 m-auto h-14 w-1 rounded-full transition ${isGameResizing ? 'bg-cyan-500' : 'bg-slate-400 group-hover:bg-cyan-500'}`} />
                </div>

                <div className={`relative min-h-0 min-w-0 flex-1 p-4 ${isGameResizing ? 'pointer-events-none' : ''}`}>
                  <Suspense fallback={previewFallback}>
                    <NotebookGame2DPreview
                      source={gameSource}
                      livePreview={editorSettings.live_preview}
                      previewNonce={previewNonce}
                      runtimeError={previewRuntimeError}
                      onRuntimeMessage={setPreviewRuntimeError}
                      onIframeLoad={(win) => { gameIframeWindowRef.current = win }}
                    />
                  </Suspense>
                </div>
              </div>

              {previewRuntimeError && (
                <div className="flex-shrink-0 overflow-hidden rounded-xl border border-slate-200 bg-slate-950">
                  <div className="flex items-center gap-2 px-4 py-2">
                    <Terminal className="h-3.5 w-3.5 text-slate-400" />
                    <span className="text-xs font-semibold text-slate-400">{isEnglish ? 'Runner diagnostics' : 'Diagnostica runner'}</span>
                    <span className="rounded-full bg-red-600 px-1.5 py-0.5 text-[10px] font-semibold text-white">
                      runtime error
                    </span>
                    <div className="flex-1" />
                    <button
                      onClick={(e) => { e.stopPropagation(); analyzeConsoleError() }}
                      disabled={consoleAiLoading}
                      className="flex items-center gap-1 rounded-lg bg-cyan-600 px-2.5 py-1 text-[11px] font-semibold text-white transition hover:bg-cyan-500 disabled:opacity-50"
                    >
                      {consoleAiLoading ? <Loader2 className="h-3 w-3 animate-spin" /> : <Bot className="h-3 w-3" />}
                      {isEnglish ? 'Analyze' : 'Analizza'}
                    </button>
                    <button
                      onClick={(e) => { e.stopPropagation(); proposeConsoleFix() }}
                      disabled={assistantLoading}
                      className="flex items-center gap-1 rounded-lg border border-emerald-700 bg-emerald-900/40 px-2.5 py-1 text-[11px] font-semibold text-emerald-300 transition hover:bg-emerald-800/50 disabled:opacity-50"
                    >
                      {assistantLoading ? <Loader2 className="h-3 w-3 animate-spin" /> : <Wrench className="h-3 w-3" />}
                      {isEnglish ? 'Fix JSON' : 'Correggi JSON'}
                    </button>
                  </div>
                  <div className="border-t border-slate-800 px-4 py-2 font-mono text-xs text-red-400">
                    {previewRuntimeError}
                  </div>
                </div>
              )}
            </div>
          ) : projectType === 'p5js' ? (
            <div className="relative flex min-h-0 flex-1 flex-col p-4 gap-2">
              <div className={`flex min-h-0 flex-1 overflow-hidden rounded-xl shadow-sm ${PASTEL_SURFACES.slate}`}>
                {/* Left panel: file tabs + editor */}
                <div
                  className="flex min-h-0 min-w-0 flex-col overflow-hidden bg-slate-950"
                  style={{ flexBasis: `${p5SplitRatio * 100}%` }}
                >
                  {/* File tabs */}
                  <div className="flex flex-shrink-0 items-center gap-1 overflow-x-auto border-b border-slate-800 bg-slate-900 px-2 py-1">
                    {cells.map((cell) => (
                      <div key={cell.id} className="flex flex-shrink-0 items-center">
                        {renamingCellId === cell.id ? (
                          <input
                            ref={renameRef}
                            value={renameValue}
                            onChange={(e) => setRenameValue(e.target.value)}
                            onBlur={commitRename}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') commitRename()
                              if (e.key === 'Escape') setRenamingCellId(null)
                            }}
                            className="w-28 rounded bg-slate-700 px-2 py-0.5 font-mono text-xs text-slate-100 outline-none focus:ring-1 focus:ring-indigo-400"
                          />
                        ) : (
                          <button
                            onClick={() => setActiveCellId(cell.id)}
                            onDoubleClick={() => {
                              setRenamingCellId(cell.id)
                              setRenameValue(cell.name ?? 'sketch.js')
                            }}
                            className={`rounded-t px-3 py-1 font-mono text-xs transition-colors ${
                              cell.id === (activeCellId ?? cells[0]?.id)
                                ? 'bg-slate-950 text-teal-300'
                                : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'
                            }`}
                            title={isEnglish ? 'Click to open · Double click to rename' : 'Click per aprire · Doppio click per rinominare'}
                          >
                            {cell.name ?? 'sketch.js'}
                          </button>
                        )}
                        {cells.length > 1 && cell.id === (activeCellId ?? cells[0]?.id) && (
                          <button
                            onClick={() => deleteP5File(cell.id)}
                            className="ml-0.5 rounded p-0.5 text-slate-500 transition-colors hover:text-red-400"
                            title={isEnglish ? 'Delete file' : 'Elimina file'}
                          >
                            <Trash2 className="h-2.5 w-2.5" />
                          </button>
                        )}
                      </div>
                    ))}
                    <button
                      onClick={addP5File}
                      className="ml-1 rounded p-1 text-slate-500 transition-colors hover:text-teal-300"
                      title={isEnglish ? 'New file' : 'Nuovo file'}
                    >
                      <FilePlus className="h-3 w-3" />
                    </button>
                  </div>

                  {/* Editor */}
                  {activeCell && (
                    <NotebookCell
                      cell={activeCell}
                      projectType={projectType}
                      theme={editorSettings.theme}
                      fontSize={editorSettings.font_size}
                      fontFamily={editorSettings.font_family}
                      fontWeight={fontWeight}
                      isRunning={false}
                      isActive
                      isCompact
                      showOutputs={false}
                      proposalsInChatOnDesktop
                      proposals={assistantProposals[activeCell.id] || []}
                      onActivate={() => setActiveCellId(activeCell.id)}
                      onChange={(source) => updateCell(activeCell.id, { source })}
                      onRun={() => runCell(activeCell.id)}
                      onApplyProposal={(proposalId) => applyProposal(activeCell.id, proposalId)}
                      onRejectProposal={(proposalId) => rejectProposal(activeCell.id, proposalId)}
                      agentDiffBefore={agentDiffs[activeCell.id]}
                      onDismissAgentDiff={() => dismissAgentDiff(activeCell.id)}
                      onRevertAgentDiff={() => revertAgentDiff(activeCell.id)}
                    />
                  )}
                </div>

                {/* Resize handle */}
                <div
                  onPointerDown={startP5Resize}
                  className={`group relative w-2 flex-shrink-0 cursor-col-resize touch-none ${isP5Resizing ? 'bg-indigo-200' : 'bg-slate-200 hover:bg-indigo-200'}`}
                  title={isEnglish ? 'Resize editor and preview' : 'Ridimensiona editor e preview'}
                >
                  <div className={`absolute inset-0 m-auto h-14 w-1 rounded-full transition ${isP5Resizing ? 'bg-indigo-500' : 'bg-slate-400 group-hover:bg-indigo-500'}`} />
                </div>

                {/* Right panel: preview */}
                <div ref={p5PreviewWrapRef} className={`relative min-h-0 min-w-0 flex-1 ${p5Fullscreen ? 'bg-black' : 'p-4'} ${isP5Resizing ? 'pointer-events-none' : ''}`}>
                  {p5Fullscreen && (
                    <IconButton type="button" size="sm" tone="neutral" surface="glass" onClick={toggleP5Fullscreen} className="absolute right-3 top-3 z-20 opacity-40 transition hover:opacity-100" title={isEnglish ? 'Back to editor (Esc)' : 'Torna all\'editor (Esc)'}>
                      <Minimize2 />
                    </IconButton>
                  )}
                  <Suspense fallback={previewFallback}>
                    <NotebookP5Preview
                      fullscreen={p5Fullscreen}
                      files={p5Files}
                      livePreview={editorSettings.live_preview}
                      previewNonce={previewNonce}
                      runtimeError={previewRuntimeError}
                      onRuntimeMessage={setPreviewRuntimeError}
                      onIframeLoad={(win) => { p5IframeWindowRef.current = win; if (document.fullscreenElement) win?.focus() }}
                      activeLibraries={editorSettings.libraries ?? []}
                      mlModels={mlModels}
                      mlLoading={mlLoading}
                      mlMissing={mlMissing}
                    />
                  </Suspense>
                </div>
              </div>

              {/* Console panel */}
              {!consoleOpen && (
                <button
                  type="button"
                  onClick={() => setConsoleOpen(true)}
                  className="absolute bottom-3 left-6 z-10 flex h-8 items-center gap-1.5 rounded-full bg-slate-900/90 px-2.5 text-slate-300 shadow-md transition hover:bg-slate-800"
                  title={isEnglish ? 'Show console' : 'Mostra console'}
                  aria-label={isEnglish ? 'Show console' : 'Mostra console'}
                >
                  <Terminal className="h-4 w-4" />
                  {consoleEntries.length > 0 && (
                    <span className="text-[10px] font-semibold tabular-nums">{consoleEntries.length}</span>
                  )}
                </button>
              )}
              {consoleOpen && (() => {
                const hasErrors = !!previewRuntimeError || consoleEntries.some((e) => e.level === 'error')
                return (
	                  <div className="flex-shrink-0 overflow-hidden rounded-xl bg-slate-950">
                    {/* Header row */}
                    <div className="flex items-center gap-2 px-4 py-2">
                      <button
                        onClick={() => setConsoleOpen(false)}
                        className="flex flex-1 items-center gap-2 text-left"
                        title={isEnglish ? 'Minimize console' : 'Riduci console'}
                      >
                        <Terminal className="h-3.5 w-3.5 text-slate-400" />
                        <span className="text-xs font-semibold text-slate-400">{isEnglish ? 'Console' : 'Console'}</span>
                        {consoleEntries.length > 0 && (
                          <span className={`rounded-full px-1.5 py-0.5 text-[10px] font-semibold text-white ${hasErrors ? 'bg-[#BA68C8]' : 'bg-[#E91E63]'}`}>
                            {consoleEntries.length}
                          </span>
                        )}
                        {previewRuntimeError && (
                          <span className="rounded-full bg-red-600 px-1.5 py-0.5 text-[10px] font-semibold text-white">
                            runtime error
                          </span>
                        )}
                        <div className="flex-1" />
                        <ChevronDown className="h-3.5 w-3.5 text-slate-500" />
                      </button>
                      {hasErrors && (
                        <button
                          onClick={(e) => { e.stopPropagation(); analyzeConsoleError() }}
                          disabled={consoleAiLoading}
                          title={isEnglish ? 'Ask AI why this error happened' : 'Chiedi all\'AI perché c\'è l\'errore'}
                          className="flex items-center gap-1 rounded-lg bg-[#E91E63] px-2.5 py-1 text-[11px] font-semibold text-white transition hover:bg-[#d61b5b] disabled:opacity-50"
                        >
                          {consoleAiLoading ? <Loader2 className="h-3 w-3 animate-spin" /> : <Bot className="h-3 w-3" />}
                          {isEnglish ? 'Analyze' : 'Analizza'}
                        </button>
                      )}
                      {consoleEntries.length > 0 && (
                        <button
                          onClick={(e) => { e.stopPropagation(); setConsoleEntries([]); setConsoleAiResponse(null); setConsoleOpen(false) }}
                          className="text-[10px] text-slate-500 hover:text-slate-300"
                        >
                          {isEnglish ? 'Clear' : 'Pulisci'}
                        </button>
                      )}
                    </div>

                    {(
                      <div className="border-t border-slate-800/60">
                        {/* Log entries */}
                        <div className="max-h-36 overflow-y-auto px-4 py-2 font-mono text-xs">
                          {previewRuntimeError && (
                            <div className="flex gap-2 py-0.5 text-red-400">
                              <span className="shrink-0 text-slate-600">runtime</span>
                              <span className="break-all">{previewRuntimeError}</span>
                            </div>
                          )}
                          {consoleEntries.length === 0 && !previewRuntimeError ? (
                            <p className="text-slate-600">{isEnglish ? 'No console output.' : 'Nessun output console.'}</p>
                          ) : (
                            consoleEntries.map((entry) => (
                              <div
                                key={entry.id}
                                className={`flex gap-2 py-0.5 ${
                                  entry.level === 'warn' ? 'text-amber-400' :
                                  entry.level === 'error' ? 'text-red-400' :
                                  'text-slate-300'
                                }`}
                              >
                                <span className="shrink-0 text-slate-600">{new Date(entry.ts).toLocaleTimeString()}</span>
                                <span className="break-all">{entry.args.join(' ')}</span>
                              </div>
                            ))
                          )}
                        </div>

                        {/* AI analysis response */}
                        {(consoleAiLoading || consoleAiResponse) && (
                          <div className="border-t border-slate-800 px-4 py-3">
                            <div className="mb-2 flex items-center gap-2 text-[10px] font-semibold text-indigo-400">
                              <Bot className="h-3 w-3" />
                              {isEnglish ? 'AI Analysis' : 'Analisi AI'}
                            </div>
                            {consoleAiLoading ? (
                              <div className="flex items-center gap-2 text-xs text-slate-400">
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                {isEnglish ? 'Analyzing the error…' : 'Analizzo l\'errore…'}
                              </div>
                            ) : (
                              <div className="prose prose-invert prose-sm max-w-none prose-p:my-1 prose-code:text-indigo-300 text-slate-300">
                                <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownCodeComponents(false)}>
                                  {consoleAiResponse!}
                                </ReactMarkdown>
                              </div>
                            )}
                            {consoleAiResponse && (
                              <p className="mt-3 text-[11px] text-slate-500">
                                {isEnglish
                                  ? 'Ask the tutor on the right to fix it — corrections now happen only through the chat.'
                                  : 'Chiedi al tutor a destra di correggerlo — le correzioni ora avvengono solo tramite la chat.'}
                              </p>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )
              })()}
            </div>
          ) : (
            <div className="min-h-0 flex-1 overflow-y-auto p-4">
              <div className="space-y-4">
                {cells.map((cell) => (
                  <NotebookCell
                    key={cell.id}
                    cell={cell}
                    projectType={projectType}
                    theme={editorSettings.theme}
                    fontSize={editorSettings.font_size}
                    fontFamily={editorSettings.font_family}
                    fontWeight={fontWeight}
                    isRunning={runningCellId === cell.id}
                    isActive={activeCellId === cell.id}
                    proposals={assistantProposals[cell.id] || []}
                    onActivate={() => setActiveCellId(cell.id)}
                    onChange={(source) => updateCell(cell.id, { source })}
                    onRun={() => runCell(cell.id)}
                    onApplyProposal={(proposalId) => applyProposal(cell.id, proposalId)}
                    onRejectProposal={(proposalId) => rejectProposal(cell.id, proposalId)}
                    agentDiffBefore={agentDiffs[cell.id]}
                    onDismissAgentDiff={() => dismissAgentDiff(cell.id)}
                    onRevertAgentDiff={() => revertAgentDiff(cell.id)}
                    onDelete={() => deleteCell(cell.id)}
                    onInsertBelow={() => insertCellBelow(cell.id)}
                    onMoveUp={() => moveCell(cell.id, 'up')}
                    onMoveDown={() => moveCell(cell.id, 'down')}
                  />
                ))}

                {inputState && (
                    <div className="sticky bottom-4 mx-auto flex max-w-xl flex-col gap-2 rounded-xl bg-[#050605] p-4 text-[#4ade80] shadow-[var(--ds-shadow-2)]" style={{ fontFamily: TERMINAL_FONT }}>
                    <div className="flex items-center gap-2 text-[15px] text-[#4ade80]/60">
                      <Terminal className="h-3.5 w-3.5" />
                      {isEnglish ? 'The program is asking for a value' : 'Il programma chiede un valore'}
                    </div>
                    <form
                      className="flex items-center gap-2 text-[18px]"
                      onSubmit={(e) => {
                        e.preventDefault()
                        inputState.submit(inputValue)
                        setInputValue('')
                      }}
                    >
                      {inputState.prompt ? <span className="shrink-0 whitespace-pre">{inputState.prompt}</span> : <span className="shrink-0">&gt;</span>}
                      <input
                        ref={inputRef}
                        type="text"
                        value={inputValue}
                        onChange={(e) => setInputValue(e.target.value)}
                        placeholder={isEnglish ? 'type and press Enter' : 'scrivi e premi Invio'}
                        className="min-w-0 flex-1 bg-transparent text-[#4ade80] caret-[#4ade80] outline-none placeholder:text-[#4ade80]/35"
                        style={{ fontFamily: 'inherit' }}
                      />
                      <Button type="submit" density="compact" tone="neutral" surface="soft">
                        {isEnglish ? 'Send' : 'Invia'}
                      </Button>
                    </form>
                  </div>
                )}

                <button
                  onClick={() => insertCellBelow(cells[cells.length - 1]?.id)}
	                  className="flex w-full items-center justify-center gap-1 rounded-xl border-2 border-dashed border-slate-300 py-4 text-xs text-slate-500 transition-colors hover:border-indigo-400 hover:text-indigo-500"
                >
                  <Plus className="h-3.5 w-3.5" />
                  {isEnglish ? 'Add cell' : 'Aggiungi cella'}
                </button>
              </div>
            </div>
          )}
        </div>

      </div>

      {/* ── Right sidebar panel ──────────────────────────────────────────── */}
      {chatSidebarOpen && notebookId && (
        // Detached rounded column, twin of the class chat / support column: own ds-page-frame card and a centred
        // grip on its left edge (340–760px, remembered per browser).
        <div className="relative hidden min-h-0 shrink-0 lg:flex" style={{ width: tutorSidebarWidth }}>
          <div
            onPointerDown={startTutorResize}
            className="group absolute -left-3 top-1/2 z-20 flex h-20 w-4 -translate-y-1/2 cursor-ew-resize touch-none items-center justify-center"
            title={isEnglish ? 'Drag to resize' : 'Trascina per ridimensionare'}
          >
            <span className={`h-full rounded-full transition ${isTutorResizing ? 'w-1.5 bg-[#181b1e]' : 'w-1 bg-slate-300/80 group-hover:w-1.5 group-hover:bg-[#181b1e]'}`} />
          </div>
          <div className="ds-page-frame flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden p-3">
            {supportsAgentChat(projectType) && activeCell ? (
              <NotebookMicrobitAgentChat
                notebookId={notebookId}
                device={isDeviceNotebook(projectType) ? deviceKind : (projectType as 'python' | 'p5js')}
                currentCellSource={activeCell.source}
                lastOutput={lastOutput}
                pendingProposals={assistantProposals[activeCell.id] || []}
                initialMessages={notebookData?.tutor_messages || []}
                onProposals={(summary, proposals) => {
                  setAssistantSummary(summary)
                  // p5.js: no approval step. A verified edit goes straight into the code and is shown as a diff there;
                  // one the hidden run could not fix stays as a proposal for the learner to judge.
                  if (projectType === 'p5js' && proposals.length > 0 && proposals.every((proposal) => proposal.verification?.status !== 'failed') && applyAgentProposalsInline(activeCell.id, proposals)) return
                  setAssistantProposals((prev) => ({ ...prev, [activeCell.id]: proposals }))
                }}
                onApplyProposal={(proposalId) => applyProposal(activeCell.id, proposalId)}
                onRejectProposal={(proposalId) => rejectProposal(activeCell.id, proposalId)}
                onOpenVersions={() => setVersionsOpen(true)}
                verify={projectType === 'p5js' ? {
                  buildFiles: (candidate) => cells.map((c) => ({ name: c.name ?? 'sketch.js', source: c.id === activeCell.id ? candidate : c.source })),
                  libraries: editorSettings.libraries ?? [],
                  mlModels,
                } : undefined}
              />
            ) : (
              <Suspense fallback={null}>
                <NotebookTutorChat
                  notebookId={notebookId}
                  notebookTitle={title}
                  projectType={projectType}
                  currentCellSource={activeCell?.source}
                  lastOutput={lastOutput}
                  pendingProposals={activeCell ? (assistantProposals[activeCell.id] || []) : []}
                  initialMessages={notebookData?.tutor_messages || []}
                  variant="sidebar"
                  onOpenVersions={() => setVersionsOpen(true)}
                />
              </Suspense>
            )}
          </div>
        </div>
      )}

    </div>
    {modelsOpen && (
      <P5ModelsDialog
        attachedIds={editorSettings.ml_model_ids ?? []}
        onAttach={attachMlModel}
        onDetach={detachMlModel}
        onInsert={insertModelCode}
        onClose={() => setModelsOpen(false)}
      />
    )}
    <NotebookLibraryManager
      open={libraryManagerOpen}
      onClose={() => setLibraryManagerOpen(false)}
      selectedLibraries={editorSettings.libraries ?? []}
      onToggleLibrary={(id) => {
        const current = editorSettings.libraries ?? []
        const next = current.includes(id) ? current.filter((l) => l !== id) : [...current, id]
        updateEditorSettings({ libraries: next })
        setPreviewNonce((n) => n + 1)
      }}
      onInsertTemplate={(code, meta) => {
        setLibraryManagerOpen(false)
        if (!activeCell) return
        const cellId = activeCell.id
        // Empty cell: just insert. Otherwise the template is merged additively into the existing code by the agent
        // and shown as a diff to approve (never a silent overwrite).
        if (!activeCell.source.trim() || !notebookId) {
          updateCell(cellId, { source: code })
          setPreviewNonce((n) => n + 1)
          return
        }
        setSubmitNotice(isEnglish ? 'Merging the template into your sketch…' : 'Integro il template nel tuo sketch…')
        void (async () => {
          try {
            const response = await fetch(notebooksApi.mergeTemplateUrl(notebookId), {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', ...getApiAuthHeaders() },
              credentials: 'include',
              body: JSON.stringify({
                template_code: code,
                template_name: meta.name,
                library_id: meta.libraryId,
                current_cell_source: activeCell.source,
              }),
            })
            if (response.status === 402) throw new Error(isEnglish ? 'AI credits exhausted.' : 'Crediti AI esauriti.')
            if (!response.ok || !response.body) throw new Error(isEnglish ? 'Could not start the merge.' : 'Integrazione non avviata.')
            notifyJobsChanged() // the job shows up in the navbar progress widget
            let finished = false
            await readEventStream(response, 'sse', (event) => {
              if (event.type === 'active' && event.label) {
                setSubmitNotice(String(event.label))
              } else if (event.type === 'done') {
                setAssistantSummary(String(event.summary || ''))
                setAssistantProposals((prev) => ({ ...prev, [cellId]: (event.proposals || []) as NotebookCodeProposal[] }))
                setSubmitNotice(isEnglish ? 'Template merged: review the diff in the tutor panel and apply.' : 'Template integrato: controlla il diff nel pannello del tutor e premi Applica.')
                finished = true
                return true
              } else if (event.type === 'error') {
                throw new Error(String(event.message || tl("Integrazione non riuscita.")))
              }
            })
            if (!finished) throw new Error(isEnglish ? 'Merge interrupted.' : 'Integrazione interrotta.')
          } catch (error) {
            // Never touch the sketch on failure: show why and leave the code as it was.
            setSubmitNotice(error instanceof Error && error.message ? error.message : (isEnglish ? 'Could not merge the template: your sketch was left unchanged.' : 'Integrazione non riuscita: lo sketch è rimasto invariato.'))
          } finally {
            notifyJobsChanged()
            window.setTimeout(() => setSubmitNotice(null), 6000)
          }
        })()
      }}
    />
    <Dialog open={microbitManualOpen} onOpenChange={setMicrobitManualOpen}>
      <DialogContent size="xl" surface="base" className="max-h-[calc(100vh-2rem)] overflow-hidden p-0">
        <DialogHeader className="border-b border-[var(--border-subtle)] px-6 py-5">
          <DialogTitle>{tl("Manuale micro:bit")}</DialogTitle>
          <DialogDescription>
            {tl("Guida indicizzata a MicroPython, sensori integrati, pin e sensori esterni, con esercizi pratici per ogni sezione.")}
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="max-h-[calc(100vh-10rem)] overflow-y-auto px-6 py-5">
          <div className="grid gap-5 lg:grid-cols-[220px_minmax(0,1fr)]">
            <nav className="rounded-lg border border-slate-200 bg-slate-50 p-4 text-xs lg:sticky lg:top-0 lg:self-start">
              <p className="mb-3 font-semibold text-slate-500">{tl("Indice")}</p>
              <div className="grid gap-2">
                <a href="#mb-base" className="text-slate-700 hover:text-slate-950">{tl("1. Base del programma")}</a>
                <a href="#mb-vars" className="text-slate-700 hover:text-slate-950">{tl("2. Variabili e tipi")}</a>
                <a href="#mb-print" className="text-slate-700 hover:text-slate-950">{tl("3. Print e seriale")}</a>
                <a href="#mb-if" className="text-slate-700 hover:text-slate-950">{tl("4. Condizioni")}</a>
                <a href="#mb-loops" className="text-slate-700 hover:text-slate-950">{tl("5. Cicli e tempo")}</a>
                <a href="#mb-display" className="text-slate-700 hover:text-slate-950">6. Display LED</a>
                <a href="#mb-buttons" className="text-slate-700 hover:text-slate-950">{tl("7. Pulsanti e touch")}</a>
                <a href="#mb-sensors" className="text-slate-700 hover:text-slate-950">{tl("8. Sensori integrati")}</a>
                <a href="#mb-sound" className="text-slate-700 hover:text-slate-950">{tl("9. Suono")}</a>
                <a href="#mb-pins" className="text-slate-700 hover:text-slate-950">{tl("10. Pin e sensori esterni")}</a>
                <a href="#mb-projects" className="text-slate-700 hover:text-slate-950">{tl("11. Progetti guidati")}</a>
              </div>
            </nav>

            <div className="grid gap-4">
              <section id="mb-base" className="rounded-lg border border-slate-200 bg-white p-4">
                <h3 className="text-sm font-semibold text-slate-900">{tl("1. Base del programma")}</h3>
                <p className="mt-2 text-xs leading-5 text-slate-600">
                  {tl("Un programma micro:bit usa MicroPython. Importa le API della scheda, poi descrive cosa deve fare una volta o in un ciclo continuo.")}
                </p>
                <pre className="mt-3 overflow-auto rounded-lg bg-slate-950 p-3 text-xs text-slate-100">{`from microbit import *

display.show(Image.HEART)
sleep(1000)
display.clear()`}</pre>
                <div className="mt-3 rounded-lg bg-slate-50 p-3 text-xs leading-5 text-slate-700">
                  <strong>{tl("Esercizio.")}</strong> {tl("Mostra il tuo nome con `display.scroll`, poi mostra un'icona diversa.")}
                </div>
              </section>

              <section id="mb-vars" className="rounded-lg border border-slate-200 bg-white p-4">
                <h3 className="text-sm font-semibold text-slate-900">{tl("2. Variabili e tipi")}</h3>
                <p className="mt-2 text-xs leading-5 text-slate-600">
                  {tl("Le variabili salvano numeri, testi e stati booleani. Usa nomi brevi ma leggibili: `temp`, `passi`, `acceso`.")}
                </p>
                <pre className="mt-3 overflow-auto rounded-lg bg-slate-950 p-3 text-xs text-slate-100">{`from microbit import *

passi = 0
nome = "Ada"
acceso = True

display.scroll(nome)
display.show(str(passi))`}</pre>
                <div className="mt-3 rounded-lg bg-slate-50 p-3 text-xs leading-5 text-slate-700">
                  <strong>{tl("Esercizio.")}</strong> {tl("Crea una variabile `punteggio`, aumentala quando premi A e mostrala sul display.")}
                </div>
              </section>

              <section id="mb-print" className="rounded-lg border border-slate-200 bg-white p-4">
                <h3 className="text-sm font-semibold text-slate-900">{tl("3. Print e seriale")}</h3>
                <p className="mt-2 text-xs leading-5 text-slate-600">
                  {tl("`print()` invia testo al monitor seriale. Il cruscotto live legge bene righe nel formato `chiave=valore`. Evita f-string: usa `.format()` per compatibilita con MicroPython micro:bit.")}
                </p>
                <pre className="mt-3 overflow-auto rounded-lg bg-slate-950 p-3 text-xs text-slate-100">{`from microbit import *

while True:
    temp = temperature()
    luce = display.read_light_level()
    print("temp={} light={}".format(temp, luce))
    sleep(200)`}</pre>
                <div className="mt-3 rounded-lg bg-slate-50 p-3 text-xs leading-5 text-slate-700">
                  <strong>{tl("Esercizio.")}</strong> {tl("Aggiungi alla riga seriale `a=1` quando il pulsante A e premuto, altrimenti `a=0`.")}
                </div>
              </section>

              <section id="mb-if" className="rounded-lg border border-slate-200 bg-white p-4">
                <h3 className="text-sm font-semibold text-slate-900">{tl("4. Condizioni")}</h3>
                <p className="mt-2 text-xs leading-5 text-slate-600">
                  {tl("`if`, `elif`, `else` permettono di prendere decisioni. L'indentazione e parte della sintassi: le righe del blocco devono essere rientrate.")}
                </p>
                <pre className="mt-3 overflow-auto rounded-lg bg-slate-950 p-3 text-xs text-slate-100">{`from microbit import *

while True:
    luce = display.read_light_level()
    if luce < 30:
        display.show(Image.MOON)
    elif luce > 180:
        display.show(Image.SUN)
    else:
        display.clear()
    sleep(100)`}</pre>
                <div className="mt-3 rounded-lg bg-slate-50 p-3 text-xs leading-5 text-slate-700">
                  <strong>{tl("Esercizio.")}</strong> {tl("Se la temperatura supera 28 gradi mostra `!`, altrimenti mostra un segno di spunta.")}
                </div>
              </section>

              <section id="mb-loops" className="rounded-lg border border-slate-200 bg-white p-4">
                <h3 className="text-sm font-semibold text-slate-900">{tl("5. Cicli e tempo")}</h3>
                <p className="mt-2 text-xs leading-5 text-slate-600">
                  {tl("`while True` ripete per sempre. `for` ripete un numero definito di volte. `sleep(ms)` mette in pausa senza consumare troppe risorse.")}
                </p>
                <pre className="mt-3 overflow-auto rounded-lg bg-slate-950 p-3 text-xs text-slate-100">{`from microbit import *

for numero in range(5):
    display.show(str(numero))
    sleep(500)

while True:
    display.show(Image.HEART)
    sleep(300)
    display.clear()
    sleep(300)`}</pre>
                <div className="mt-3 rounded-lg bg-slate-50 p-3 text-xs leading-5 text-slate-700">
                  <strong>{tl("Esercizio.")}</strong> {tl("Crea un conto alla rovescia da 9 a 0 e poi mostra `GO`.")}
                </div>
              </section>

              <section id="mb-display" className="rounded-lg border border-slate-200 bg-white p-4">
                <h3 className="text-sm font-semibold text-slate-900">6. Display LED</h3>
                <p className="mt-2 text-xs leading-5 text-slate-600">
                  {tl("Il display e una matrice 5x5. Puoi mostrare immagini predefinite, testo o creare immagini personalizzate con luminosita da 0 a 9.")}
                </p>
                <pre className="mt-3 overflow-auto rounded-lg bg-slate-950 p-3 text-xs text-slate-100">{`from microbit import *

freccia = Image("00900:"
                "09990:"
                "90909:"
                "00900:"
                "00900")

display.show(freccia)
sleep(1000)
display.scroll("N S E O")`}</pre>
                <div className="mt-3 rounded-lg bg-slate-50 p-3 text-xs leading-5 text-slate-700">
                  <strong>{tl("Esercizio.")}</strong> {tl("Disegna una linea verticale nord-sud e falla lampeggiare ogni mezzo secondo.")}
                </div>
              </section>

              <section id="mb-buttons" className="rounded-lg border border-slate-200 bg-white p-4">
                <h3 className="text-sm font-semibold text-slate-900">{tl("7. Pulsanti e touch")}</h3>
                <p className="mt-2 text-xs leading-5 text-slate-600">
                  {tl("`button_a` e `button_b` leggono i pulsanti frontali. Su micro:bit V2 puoi usare anche il logo touch con `pin_logo`.")}
                </p>
                <pre className="mt-3 overflow-auto rounded-lg bg-slate-950 p-3 text-xs text-slate-100">{`from microbit import *

contatore = 0

while True:
    if button_a.was_pressed():
        contatore = contatore + 1
    if button_b.was_pressed():
        contatore = 0
    display.show(str(contatore % 10))
    sleep(50)`}</pre>
                <div className="mt-3 rounded-lg bg-slate-50 p-3 text-xs leading-5 text-slate-700">
                  <strong>{tl("Esercizio.")}</strong> {tl("Usa A per aumentare un valore, B per diminuirlo e stampa `value=...` nel monitor seriale.")}
                </div>
              </section>

              <section id="mb-sensors" className="rounded-lg border border-slate-200 bg-white p-4">
                <h3 className="text-sm font-semibold text-slate-900">{tl("8. Sensori integrati")}</h3>
                <div className="mt-3 grid gap-2 text-xs leading-5 text-slate-700 md:grid-cols-2">
                  <div className="rounded-lg bg-slate-50 p-3"><strong>{tl("Temperatura:")}</strong> {tl("`temperature()` restituisce gradi Celsius approssimati.")}</div>
                  <div className="rounded-lg bg-slate-50 p-3"><strong>{tl("Luce:")}</strong> {tl("`display.read_light_level()` restituisce 0-255.")}</div>
                  <div className="rounded-lg bg-slate-50 p-3"><strong>{tl("Accelerometro:")}</strong> {tl("`get_x()`, `get_y()`, `get_z()`, gesture come `shake`.")}</div>
                  <div className="rounded-lg bg-slate-50 p-3"><strong>{tl("Bussola:")}</strong> {tl("`compass.heading()` restituisce 0-359 gradi.")}</div>
                  <div className="rounded-lg bg-slate-50 p-3"><strong>{tl("Microfono V2:")}</strong> {tl("`microphone.sound_level()` restituisce 0-255.")}</div>
                  <div className="rounded-lg bg-slate-50 p-3"><strong>{tl("Tempo:")}</strong> {tl("`running_time()` restituisce millisecondi dall'avvio.")}</div>
                </div>
                <pre className="mt-3 overflow-auto rounded-lg bg-slate-950 p-3 text-xs text-slate-100">{`from microbit import *

while True:
    print("temp={} light={} compass={} accx={} accy={} accz={}".format(
        temperature(),
        display.read_light_level(),
        compass.heading(),
        accelerometer.get_x(),
        accelerometer.get_y(),
        accelerometer.get_z()
    ))
    sleep(200)`}</pre>
                <div className="mt-3 rounded-lg bg-slate-50 p-3 text-xs leading-5 text-slate-700">
                  <strong>{tl("Esercizio.")}</strong> {tl("Costruisci una bussola: mostra N, E, S, O sul display e stampa `direction=...`.")}
                </div>
              </section>

              <section id="mb-sound" className="rounded-lg border border-slate-200 bg-white p-4">
                <h3 className="text-sm font-semibold text-slate-900">{tl("9. Suono")}</h3>
                <p className="mt-2 text-xs leading-5 text-slate-600">
                  {tl("Per riprodurre note importa il modulo `music`. Non importare `music` da `microbit`: usa `import music` su una riga separata.")}
                </p>
                <pre className="mt-3 overflow-auto rounded-lg bg-slate-950 p-3 text-xs text-slate-100">{`from microbit import *
import music

while True:
    if accelerometer.was_gesture("shake"):
        music.play(["C4:2", "E4:2", "G4:2"])
    sleep(50)`}</pre>
                <div className="mt-3 rounded-lg bg-slate-50 p-3 text-xs leading-5 text-slate-700">
                  <strong>{tl("Esercizio.")}</strong> {tl("Crea un allarme: se la luce scende sotto 20, suona tre note e mostra una X.")}
                </div>
              </section>

              <section id="mb-pins" className="rounded-lg border border-slate-200 bg-white p-4">
                <h3 className="text-sm font-semibold text-slate-900">{tl("10. Pin e sensori esterni")}</h3>
                <p className="mt-2 text-xs leading-5 text-slate-600">
                  {tl("I pin permettono di collegare LED, pulsanti, potenziometri e sensori. Collega sempre GND in comune e rispetta 3V. Evita sensori che richiedono 5V sui pin dati della micro:bit.")}
                </p>
                <div className="mt-3 grid gap-2 text-xs leading-5 text-slate-700 md:grid-cols-2">
                  <div className="rounded-lg bg-slate-50 p-3"><strong>{tl("Digitale:")}</strong> `pin0.read_digital()`, `pin0.write_digital(1)`.</div>
                  <div className="rounded-lg bg-slate-50 p-3"><strong>{tl("Analogico:")}</strong> {tl("`pin1.read_analog()` restituisce 0-1023.")}</div>
                  <div className="rounded-lg bg-slate-50 p-3"><strong>Touch:</strong> {tl("`pin0.is_touched()` su pin compatibili.")}</div>
                  <div className="rounded-lg bg-slate-50 p-3"><strong>Servo/PWM:</strong> {tl("`pin0.write_analog(value)` e `set_analog_period()`.")}</div>
                  <div className="rounded-lg bg-slate-50 p-3"><strong>I2C:</strong> `i2c.init()`, `i2c.read(addr, n)`, `i2c.write(addr, bytes)`.</div>
                  <div className="rounded-lg bg-slate-50 p-3"><strong>UART:</strong> `uart.init()`, `uart.read()`, `uart.write()`.</div>
                </div>
                <pre className="mt-3 overflow-auto rounded-lg bg-slate-950 p-3 text-xs text-slate-100">{`from microbit import *

while True:
    pot = pin1.read_analog()
    soglia = 500
    if pot > soglia:
        pin0.write_digital(1)
    else:
        pin0.write_digital(0)
    print("pot={} led={}".format(pot, 1 if pot > soglia else 0))
    sleep(100)`}</pre>
                <div className="mt-3 rounded-lg bg-slate-50 p-3 text-xs leading-5 text-slate-700">
                  <strong>{tl("Esercizio.")}</strong> {tl("Collega un potenziometro a P1 e un LED a P0: il LED si accende sopra meta scala e il cruscotto mostra `pot=...`.")}
                </div>
              </section>

              <section id="mb-projects" className="rounded-lg border border-slate-200 bg-white p-4">
                <h3 className="text-sm font-semibold text-slate-900">{tl("11. Progetti guidati")}</h3>
                <div className="mt-3 grid gap-3 text-xs leading-5 text-slate-700">
                  <div className="rounded-lg bg-slate-50 p-3">
                    <strong>{tl("Data logger ambientale.")}</strong> {tl("Stampa ogni secondo temperatura e luce; quando premi A cambia frequenza di lettura.")}
                  </div>
                  <div className="rounded-lg bg-slate-50 p-3">
                    <strong>{tl("Contapassi.")}</strong> {tl("Usa `was_gesture(\"shake\")`, incrementa un contatore e invia `steps=...` al monitor seriale.")}
                  </div>
                  <div className="rounded-lg bg-slate-50 p-3">
                    <strong>{tl("Bussola cardinale.")}</strong> {tl("Converte `compass.heading()` in N, E, S, O e mostra la lettera sul display.")}
                  </div>
                  <div className="rounded-lg bg-slate-50 p-3">
                    <strong>{tl("Allarme con sensore esterno.")}</strong> {tl("Legge un valore analogico su P1 e accende LED/suono quando supera una soglia.")}
                  </div>
                </div>
                <pre className="mt-3 overflow-auto rounded-lg bg-slate-950 p-3 text-xs text-slate-100">{`from microbit import *

passi = 0

while True:
    if accelerometer.was_gesture("shake"):
        passi = passi + 1
        display.show(str(passi % 10))
    print("steps={} temp={}".format(passi, temperature()))
    sleep(200)`}</pre>
              </section>
            </div>
          </div>
        </DialogBody>
      </DialogContent>
    </Dialog>
    {submitNotice && (
      <div className="fixed bottom-5 left-1/2 z-[70] -translate-x-1/2 rounded-full bg-emerald-600 px-4 py-2 text-sm font-semibold text-white shadow-lg">
        {submitNotice}
      </div>
    )}
    {submitMutation.isError && (
      <div className="fixed bottom-5 left-1/2 z-[70] -translate-x-1/2 rounded-full bg-red-600 px-4 py-2 text-sm font-semibold text-white shadow-lg">
        {isResubmittingAssignedCopy
          ? (isEnglish ? 'Sharing failed. Try again.' : 'Ricondivisione non riuscita. Riprova.')
          : (isEnglish ? 'Submission failed. Try again.' : 'Consegna non riuscita. Riprova.')}
      </div>
    )}
    {onboardingStep !== null && (() => {
      const steps = isEnglish
        ? [
            ['Write your code', 'Use the central editor. Each block is an independent cell.'],
            ['Run and inspect', 'Run one cell or the whole notebook and read the output directly below the code.'],
            ['Add cells', 'Use “Add cell” at the bottom to extend the notebook in a clear order.'],
            ['Ask the tutor', 'Open the tutor sidebar for explanations or a proposed change you can review before applying.'],
          ]
        : [
            ['Scrivi il codice', 'Usa l’editor centrale. Ogni blocco è una cella indipendente.'],
            ['Esegui e controlla', 'Esegui una cella o tutto il notebook e leggi il risultato direttamente sotto il codice.'],
            ['Aggiungi celle', 'Usa “Aggiungi cella” in fondo per estendere il notebook in modo ordinato.'],
            ['Chiedi al tutor', 'Apri la sidebar del tutor per ricevere spiegazioni o una modifica da controllare prima di applicarla.'],
          ]
      const step = steps[onboardingStep]
      const finish = () => {
        localStorage.setItem('notebook-onboarding-v1', 'done')
        setOnboardingStep(null)
      }
      return (
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-950/55 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl">
            <div className="flex items-center justify-between gap-4">
              <span className="text-xs font-semibold text-indigo-500">
                {onboardingStep + 1} / {steps.length}
              </span>
              <button onClick={finish} className="rounded-lg p-1 text-slate-400 hover:bg-slate-100"><X className="h-4 w-4" /></button>
            </div>
            <h3 className="mt-4 text-xl font-semibold text-slate-950">{step[0]}</h3>
            <p className="mt-2 text-sm leading-6 text-slate-600">{step[1]}</p>
            <div className="mt-6 flex items-center justify-between">
              <Button type="button" tone="neutral" surface="ghost" disabled={onboardingStep === 0} onClick={() => setOnboardingStep(value => Math.max(0, (value ?? 1) - 1))}>
                {isEnglish ? 'Back' : 'Indietro'}
              </Button>
              <Button type="button" tone="accent" surface="solid" onClick={() => onboardingStep === steps.length - 1 ? finish() : setOnboardingStep(onboardingStep + 1)}>
                {onboardingStep === steps.length - 1 ? (isEnglish ? 'Start' : 'Inizia') : (isEnglish ? 'Next' : 'Avanti')}
              </Button>
            </div>
          </div>
        </div>
      )
    })()}
    {notebookId && (
      <NotebookVersionHistoryModal
        notebookId={notebookId}
        open={versionsOpen}
        onOpenChange={setVersionsOpen}
        onRestored={handleRestored}
        isEnglish={isEnglish}
      />
    )}
    </>
  )
}


/** Editor look (theme, font, size, weight) in one popover. Rendered in a portal: the toolbar scrolls, so an absolutely
 *  positioned child would be clipped (or open on a hidden second row). */
function AppearanceMenu({ open, onToggle, onClose, settings, onChange, isEnglish }: {
  open: boolean
  onToggle: () => void
  onClose: () => void
  settings: NotebookEditorSettings
  onChange: (patch: Partial<NotebookEditorSettings>) => void
  isEnglish: boolean
}) {
  const anchor = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState<{ top: number; right: number } | null>(null)
  useEffect(() => {
    if (!open || !anchor.current) return
    const place = () => {
      const rect = anchor.current!.getBoundingClientRect()
      setPosition({ top: rect.bottom + 8, right: Math.max(8, window.innerWidth - rect.right) })
    }
    place()
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
  }, [open])
  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])
  const weight = settings.font_weight ?? 400
  return (
    <div className="shrink-0" ref={anchor}>
      <IconButton type="button" size="sm" tone={open ? 'accent' : 'neutral'} surface={open ? 'soft' : 'ghost'} onClick={onToggle} title={isEnglish ? 'Editor appearance' : 'Aspetto dell’editor'} aria-expanded={open}>
        <Settings />
      </IconButton>
      {open && position && createPortal(
        <>
          <div className="fixed inset-0 z-[200]" onClick={onClose} />
          <div className="fixed z-[201] w-64 space-y-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-xl dark:border-white/10 dark:bg-slate-900" style={{ top: position.top, right: position.right }}>
            <p className="text-[10px] font-semibold text-slate-400">{isEnglish ? 'Editor appearance' : 'Aspetto dell’editor'}</p>
            <label className="block text-xs font-semibold text-slate-600">
              {isEnglish ? 'Theme' : 'Tema'}
              <Select value={settings.theme} onChange={(e) => onChange({ theme: e.target.value as NotebookTheme })} density="compact" surface="glass" className="mt-1 h-8 w-full px-2 pr-6 text-[11px]">
                <option value="dark">{isEnglish ? 'Dark' : 'Scuro'}</option>
                <option value="light">{isEnglish ? 'Light' : 'Chiaro'}</option>
                <option value="fancy">Fancy</option>
                <option value="dracula">Dracula</option>
                <option value="p5js">P5.js</option>
              </Select>
            </label>
            <label className="block text-xs font-semibold text-slate-600">
              Font
              <Select value={settings.font_family} onChange={(e) => onChange({ font_family: e.target.value as NotebookFontFamily })} density="compact" surface="glass" className="mt-1 h-8 w-full px-2 pr-6 text-[11px]">
                <option value="jetbrains">JetBrains Mono</option>
                <option value="space">Space Mono</option>
                <option value="courier">Courier Prime</option>
                <option value="victor">Victor Mono</option>
                <option value="plex">IBM Plex Mono</option>
              </Select>
            </label>
            <label className="block text-xs font-semibold text-slate-600">
              {isEnglish ? 'Size' : 'Dimensione'}
              <Select value={settings.font_size} onChange={(e) => onChange({ font_size: Number(e.target.value) })} density="compact" surface="glass" className="mt-1 h-8 w-full px-2 pr-6 text-[11px]">
                {[12, 14, 16, 18, 20].map((size) => <option key={size} value={size}>{size}px</option>)}
              </Select>
            </label>
            <label className="block text-xs font-semibold text-slate-600">
              {isEnglish ? 'Weight' : 'Spessore'} <span className="font-normal text-slate-400">{weight}</span>
              <input type="range" min={100} max={900} step={100} value={weight} onChange={(e) => onChange({ font_weight: Number(e.target.value) })} className="mt-2 w-full accent-[var(--selection-border-hover)]" />
            </label>
          </div>
        </>,
        document.body,
      )}
    </div>
  )
}
