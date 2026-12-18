import { SectionIllustration } from '@/design/primitives/SectionHeading'
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { v4 as uuid } from 'uuid'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import rehypeKatex from 'rehype-katex'
import 'katex/dist/katex.min.css'
import { useOpenParam } from '@/lib/useOpenParam'
import { Check, ChevronRight, Download, FileText, Loader2, Mic, Pencil, Sparkles, Trash2, Users, X } from '@/components/icons'
import { renderToStaticMarkup } from 'react-dom/server'
import { CanvasEaselIcon } from '@/components/icons/CustomIcons'
import { AssistantBubble, AssistantComposer, AssistantHeader, AssistantIntro, AssistantLog, AssistantPanel, AssistantStatus, AssistantSuggestions, Badge, Button, LibraryCard, LibraryEmpty, LibraryGrid, LibraryHeader, LibraryLoading, LibraryNotice, LibraryPage, LibraryPill, LibrarySearch, LibrarySection, ToolbarButton, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Input, Select } from '@/design'
import api from '@/lib/api'
import { waitForJob } from '@/lib/backgroundJobs'
import { useAuthStore } from '@/stores/auth'
import { CollaborativeCanvas, type CanvasHandle } from '@/components/CollaborativeCanvas'
import { changedIds, cropWithGrid, diffDocs, imageToDataUrl, renderPreview, unaliasOps, type AiOp } from '@/components/canvasAi'
import type { CanvasDoc } from '@/components/CollaborativeCanvas'
import { TUTORIAL_TITLE } from '@/components/canvasTutorial'
import { tl } from '@/i18n/tl'
import { BRAINSTORM_ACTIONS } from '@/components/canvasBrainstorm'
import { CanvasModelWizard } from '@/components/CanvasModelWizard'
import type { AreaLabelResult } from '@/components/canvasArea'
import { CanvasVoicePanel } from '@/components/CanvasVoicePanel'
import type { CanvasVoiceRequest } from '@/lib/canvasVoice'

const BASE = '/smart-canvases'
const SOCRATIC_SUGGESTIONS = [tl("Non so da dove iniziare"), tl("Dammi un indizio"), tl("Controlla il mio ragionamento"), tl("Aiutami a visualizzare il problema")]
const SUGGESTIONS = [tl("Cosa vedi sulla lavagna?"), tl("Fammi un'animazione della fotosintesi clorofilliana"), tl("Risolvi passo passo la formula selezionata"), tl("Annota l'immagine selezionata")]

type Role = 'teacher' | 'student'
type Board = {
  id: string; title: string; updated_at: string; message_count: number
  session_id: string | null; session_title: string | null; canvas_key: string | null; preview?: string | null
  students_can_write: boolean; shared: boolean; mine: boolean; can_edit?: boolean; owner_type: 'teacher' | 'student'; owner_name: string | null; can_chat: boolean
  content_json?: string; messages?: Stored[]; viewer_name?: string
}
type SessionOption = { id: string; title: string; class_name: string; status: string | null }
type Stored = { id: string; role: 'user' | 'assistant'; content: string; ops?: AiOp[]; author?: string }
type ChatMessage = { id: string; role: 'user' | 'assistant'; content: string; applied?: number; focus?: string[]; author?: string }

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))

/** Second look at highlights on small targets: a zoomed crop with its own grid lets the model tighten each box. */
async function refineOps(boardId: string, ops: AiOp[], doc: CanvasDoc, request: string, answer: string): Promise<AiOp[]> {
  const out = [...ops]
  const byImage = new Map<string, number[]>()
  ops.forEach((op, i) => {
    if (op.kind === 'shape' && op.on && op.w && op.h && op.w * op.h < 2500) byImage.set(op.on, [...(byImage.get(op.on) || []), i])
  })
  for (const [imageId, idxs] of byImage) {
    const image = doc.items.find(i => i.id === imageId)
    if (!image || image.type !== 'image') continue
    const x0 = Math.min(...idxs.map(i => ops[i].x!)), y0 = Math.min(...idxs.map(i => ops[i].y!))
    const x1 = Math.max(...idxs.map(i => ops[i].x! + ops[i].w!)), y1 = Math.max(...idxs.map(i => ops[i].y! + ops[i].h!))
    const pad = Math.max(x1 - x0, y1 - y0) * 0.6 + 4
    const w = clamp(x1 - x0 + 2 * pad, 25, 100), h = clamp(y1 - y0 + 2 * pad, 25, 100)
    const crop = { x: clamp((x0 + x1) / 2 - w / 2, 0, 100 - w), y: clamp((y0 + y1) / 2 - h / 2, 0, 100 - h), w, h }
    const dataUrl = await cropWithGrid(image.src, crop)
    if (!dataUrl) continue
    const boxes = idxs.map(i => ({ index: i, kind: ops[i].kind, x: ((ops[i].x! - crop.x) / crop.w) * 100, y: ((ops[i].y! - crop.y) / crop.h) * 100, w: (ops[i].w! / crop.w) * 100, h: (ops[i].h! / crop.h) * 100, text: ops[i].text || '' }))
    try {
      const { data } = await api.post<{ boxes: Array<{ index: number; x: number; y: number; w: number; h: number }> }>(`${BASE}/${boardId}/refine`, { content: request, answer, crop: dataUrl, boxes }, { timeout: 70000 })
      for (const b of data.boxes) {
        const next = { x: crop.x + (b.x / 100) * crop.w, y: crop.y + (b.y / 100) * crop.h, w: (b.w / 100) * crop.w, h: (b.h / 100) * crop.h }
        const ratio = (next.w * next.h) / (ops[b.index].w! * ops[b.index].h!)
        if (ratio > 0.25 && ratio < 4) out[b.index] = { ...out[b.index], ...next }  // a wild change is more likely a mistake than a fix
      }
    } catch { /* the first placement is still a valid answer */ }
  }
  return out
}

/** Hands every animation brief to the director; an op whose scene could not be built is dropped (and reported). */
async function directAnimations(boardId: string, ops: AiOp[], doc: CanvasDoc, request: string, onPhase?: (label: string) => void): Promise<{ ops: Array<AiOp | null>; failed: string[] }> {
  const failed: string[] = []
  const done = await Promise.all(ops.map(async (op): Promise<AiOp | null> => {
    if (!op.brief || !(op.kind === 'animation' || op.kind === 'game' || op.kind === 'update')) return op
    const existing = op.kind === 'update' ? doc.items.find(i => i.id === op.target) : undefined
    if (op.kind === 'update' && existing?.type !== 'animation' && existing?.type !== 'game') return op
    if (op.kind === 'game' || existing?.type === 'game') {
      // Server-side job (minutes): design → write → play in a real browser → review → repair. Progress labels come from the job.
      try {
        const { data } = await api.post<{ job_id: string }>(`${BASE}/${boardId}/game`, {
          brief: op.brief, content: request, width: Math.round(op.w ?? (existing?.type === 'game' ? existing.w : 760)), height: Math.round(op.h ?? (existing?.type === 'game' ? existing.h : 520)),
          previous: existing?.type === 'game' ? existing.html : undefined,
        }, { timeout: 30000 })
        const job = await waitForJob(data.job_id, (j) => { if (j.progress_label) onPhase?.(j.progress_label) }, { intervalMs: 2500 })
        const result = job.result as { title: string; html: string; verified?: boolean; checks?: { passed: number; total: number }; notes?: string[] } | null | undefined
        if (job.status !== 'succeeded' || !result?.html) throw new Error(job.error || tl("mini gioco non riuscito"))
        return { ...op, html: result.html, title: result.title, verified: !!result.verified, checks: result.checks, notes: result.notes }
      } catch (err) { failed.push(errorMessage(err, tl("mini gioco non riuscito"))); return null }
    }
    try {
      const { data } = await api.post<{ scene: NonNullable<AiOp['scene']> }>(`${BASE}/${boardId}/animate`, {
        brief: op.brief, content: request, previous: existing?.type === 'animation' ? existing.scene : undefined,
      }, { timeout: 190000 })
      return { ...op, scene: data.scene }
    } catch (err) { failed.push(errorMessage(err, tl("animazione non riuscita"))); return null }
  }))
  return { ops: done, failed }
}

/** Generates the image of every 'illustration' op from its visual brief (in parallel); a failed one is dropped and reported. */
async function illustrate(boardId: string, ops: AiOp[]): Promise<{ ops: Array<AiOp | null>; failed: string[] }> {
  const failed: string[] = []
  const done = await Promise.all(ops.map(async (op): Promise<AiOp | null> => {
    if (op.kind !== 'illustration') return op
    if (!op.brief) return null
    try {
      const { data } = await api.post<{ src: string }>(`${BASE}/${boardId}/illustrate`, { brief: op.brief, aspect: op.aspect || 'landscape' }, { timeout: 190000 })
      return { ...op, src: data.src }
    } catch (err) { failed.push(errorMessage(err, tl("illustrazione non riuscita"))); return null }
  }))
  return { ops: done, failed }
}

type Recognized = { subject: string; ops: AiOp[] }

/** Names and pinpoints the parts of an image on the board; the result is `callout` ops (point in % of the image + name). */
async function recognizeParts(boardId: string, doc: CanvasDoc, imageId: string, hint: string): Promise<Recognized> {
  const image = doc.items.find(i => i.id === imageId)
  if (!image || image.type !== 'image') throw new Error(tl("Seleziona un’immagine da etichettare."))
  const dataUrl = await imageToDataUrl(image.src)
  if (!dataUrl) throw new Error(tl("Non riesco a leggere questa immagine."))
  const { data } = await api.post<{ subject: string; labels: Array<{ name: string; x: number; y: number }> }>(`${BASE}/${boardId}/label-image`, { image: dataUrl, hint }, { timeout: 170000 })
  return { subject: data.subject, ops: data.labels.map((l, i) => ({ kind: 'callout' as const, id: `cl-${i}`, on: imageId, x: l.x, y: l.y, text: l.name })) }
}

function errorMessage(err: unknown, fallback: string) {
  const detail = (err as { response?: { data?: { detail?: unknown } } }).response?.data?.detail
  return typeof detail === 'string' ? detail : fallback
}


export default function SmartCanvasApp({ role }: { role: Role }) {
  const linkedBoard = useOpenParam('board')
  const userId = useAuthStore(s => s.user?.id) || useAuthStore.getState().studentSession?.student_id || 'me'
  const lastKey = `smart-canvas-open:${role}:${userId}`
  const [boards, setBoards] = useState<Board[]>([])
  const [sessions, setSessions] = useState<SessionOption[]>([])
  const [loading, setLoading] = useState(true)
  const [openId, setOpenId] = useState<string | null>(() => { try { return linkedBoard || localStorage.getItem(lastKey) } catch { return null } })
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [creating, setCreating] = useState(false)
  const [withTutorial, setWithTutorial] = useState(false)
  const [startingGuide, setStartingGuide] = useState(false)

  const refresh = useCallback(async () => {
    const { data } = await api.get<Board[]>(BASE)
    setBoards(data)
    return data
  }, [])

  useEffect(() => {
    let alive = true
    void (async () => {
      try {
        const list = await refresh()
        if (role === 'teacher') { const { data } = await api.get<SessionOption[]>(`${BASE}/sessions`); if (alive) setSessions(data) }
        if (alive && openId && !list.some(b => b.id === openId)) setOpenId(null)
      } catch (err) { if (alive) setError(errorMessage(err, tl("Impossibile caricare le lavagne."))) }
      finally { if (alive) setLoading(false) }
    })()
    return () => { alive = false }
  }, [role]) // eslint-disable-line react-hooks/exhaustive-deps

  const open = (id: string | null, tutorial = false) => {
    setWithTutorial(tutorial)
    setOpenId(id)
    try { if (id) localStorage.setItem(lastKey, id); else localStorage.removeItem(lastKey) } catch { /* optional */ }
    if (!id) void refresh().catch(() => undefined)
  }

  if (openId) return <Workspace key={openId} role={role} boardId={openId} sessions={sessions} autoTutorial={withTutorial} onBack={() => open(null)} onGone={() => { open(null) }} />

  const shown = boards.filter(b => !query.trim() || b.title.toLowerCase().includes(query.trim().toLowerCase()))
  const mine = shown.filter(b => b.mine)
  const others = shown.filter(b => !b.mine)
  const groups: Array<[string, Board[]]> = role === 'teacher'
    ? Object.entries(others.reduce<Record<string, Board[]>>((acc, b) => { const k = b.session_title || tl("Senza sessione"); (acc[k] ||= []).push(b); return acc }, {}))
    : [[tl("Condivise nella sessione"), others]]

  async function startGuide() {
    if (startingGuide) return
    setStartingGuide(true)
    try {
      const { data } = await api.post<Board>(BASE, { title: TUTORIAL_TITLE })
      void refresh()
      open(data.id, true)
    } catch (err) { setError(errorMessage(err, tl("Impossibile creare la lavagna."))) }
    finally { setStartingGuide(false) }
  }

  async function remove(board: Board) {
    if (!window.confirm(tl("Eliminare la lavagna “{0}”?", board.title))) return
    try { await api.delete(`${BASE}/${board.id}`); await refresh() } catch (err) { setError(errorMessage(err, tl("Impossibile eliminare la lavagna."))) }
  }

  async function rename(board: Board) {
    const title = window.prompt(tl("Nome della lavagna"), board.title)?.trim()
    if (!title || title === board.title) return
    try { await api.patch(`${BASE}/${board.id}`, { title: title.slice(0, 200) }); await refresh() } catch (err) { setError(errorMessage(err, tl("Impossibile rinominare la lavagna."))) }
  }

  const when = (iso: string) => new Date(iso).toLocaleString('it-IT', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })
  const renderCard = (board: Board) => (
    <LibraryCard key={board.id} title={board.title} onOpen={() => open(board.id)} openLabel={tl("Apri {0}", board.title)}
      image={board.preview} fit="contain" fallbackIcon={<CanvasEaselIcon />}
      meta={[!board.mine && board.owner_name ? tl("di {0}", board.owner_name) : board.shared ? tl("Con {0}", board.session_title || tl("la sessione")) : tl("Privata"),
        when(board.updated_at), `${board.message_count} ${tl("messaggi")}`].join(' · ')}
      pills={board.shared ? <>
        <LibraryPill icon={<Users />}>{tl("Condivisa")}</LibraryPill>
        {board.students_can_write && <LibraryPill>{board.owner_type === 'student' ? tl("Collaborativa") : tl("Studenti: modifica")}</LibraryPill>}
      </> : undefined}
      actions={board.mine ? [
        { label: tl("Rinomina"), icon: <Pencil />, onClick: () => void rename(board) },
        { label: tl("Elimina"), icon: <Trash2 />, danger: true, onClick: () => void remove(board) },
      ] : undefined} />
  )

  const empty = !mine.length && !others.length
  return <LibraryPage>
      <LibraryHeader section="/teacher/smart-canvas" onNew={() => setCreating(true)} newLabel={tl("Nuova lavagna")}
        title={<span className="inline-flex items-center gap-2">{tl("Lavagne intelligenti")}<Badge tone="accent" surface="soft" className="text-[11px]">{tl("Beta")}</Badge></span>}
        subtitle={role === 'teacher' ? tl("Crea una lavagna, condividila con una sessione e lavorate insieme in tempo reale, con l’assistente che legge tutto.") : tl("Le tue lavagne e quelle condivise nella sessione dal docente o dai compagni.")} />

      <LibraryNotice icon={<span className="text-sm font-bold">?</span>} title={tl("Nuovo qui? Impara in pochi minuti")}
        action={<Button type="button" tone="neutral" surface="soft" density="compact" onClick={() => void startGuide()} disabled={startingGuide}>{startingGuide && <Loader2 className="animate-spin" />}{tl("Apri la guida")}</Button>}>
        {tl("Una lavagna-guida con esempi veri: come allegare un’immagine, aprire l’assistente, che domande fare e cosa sanno fare spiegazioni e animazioni.")}
      </LibraryNotice>

      {(boards.length > 0 || query) && <LibrarySearch value={query} onValueChange={setQuery} placeholder={tl("Cerca nelle lavagne…")} count={shown.length} />}

      {error && <div className="mb-4 flex items-start gap-2 rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-700" role="alert"><span className="flex-1">{error}</span><button type="button" aria-label={tl("Chiudi errore")} onClick={() => setError('')}><X className="h-4 w-4" /></button></div>}

      {loading ? <LibraryLoading /> : empty ? (
        <LibraryEmpty icon={<CanvasEaselIcon />} title={tl("Crea la tua prima lavagna")} onClick={() => setCreating(true)} query={query.trim() || undefined}>
          {tl("Disegna, incolla immagini e formule e chiedi aiuto all’assistente.")}
        </LibraryEmpty>
      ) : <>
        {mine.length > 0 && <LibrarySection title={groups.some(([, items]) => items.length) ? tl("Le mie lavagne") : undefined}><LibraryGrid>{mine.map(renderCard)}</LibraryGrid></LibrarySection>}
        {groups.filter(([, items]) => items.length).map(([name, items]) => <LibrarySection key={name} title={role === 'teacher' ? `${tl("Degli studenti")} · ${name}` : name}><LibraryGrid>{items.map(renderCard)}</LibraryGrid></LibrarySection>)}
      </>}
    {creating && <CreateDialog role={role} sessions={sessions} onClose={() => setCreating(false)} onCreated={id => { setCreating(false); void refresh(); open(id) }} />}
  </LibraryPage>
}

function CreateDialog({ role, sessions, onClose, onCreated }: { role: Role; sessions: SessionOption[]; onClose: () => void; onCreated: (id: string) => void }) {
  const [title, setTitle] = useState('')
  const [sessionId, setSessionId] = useState('')
  const [canWrite, setCanWrite] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    setBusy(true); setError('')
    try {
      const { data } = await api.post<Board>(BASE, { title: title.trim() || tl("Nuova lavagna intelligente"), ...(role === 'teacher' && sessionId ? { session_id: sessionId, students_can_write: canWrite } : {}) })
      onCreated(data.id)
    } catch (err) { setError(errorMessage(err, tl("Impossibile creare la lavagna."))); setBusy(false) }
  }
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent size="sm" data-tour="canvas-create-dialog">
      <DialogHeader><DialogTitle>{tl("Nuova lavagna")}</DialogTitle>
        <DialogDescription>{role === 'teacher' ? tl("Scegli un nome e, se vuoi, condividila con una sessione.") : tl("Nasce privata: la vedete solo tu e i docenti della sessione. Potrai condividerla con la sessione quando vuoi, dal pulsante «Condividi».")}</DialogDescription></DialogHeader>
      <form onSubmit={submit} className="grid gap-4">
        <label className="grid gap-1.5 text-xs font-bold text-slate-600">{tl("Nome")}
          <Input autoFocus value={title} onChange={e => setTitle(e.target.value)} maxLength={200} placeholder={tl("Es. Le parabole")} />
        </label>
        {role === 'teacher' && <>
          <label className="grid gap-1.5 text-xs font-bold text-slate-600">{tl("Condividi con")}
            <Select value={sessionId} onChange={e => setSessionId(e.target.value)}>
              <option value="">{tl("Solo io (privata)")}</option>
              {sessions.map(s => <option key={s.id} value={s.id}>{s.title} · {s.class_name}</option>)}
            </Select>
          </label>
          {sessionId && <label className="ui-card flex cursor-pointer items-start gap-3 p-3 text-xs text-slate-600">
            <input type="checkbox" checked={canWrite} onChange={e => setCanWrite(e.target.checked)} className="mt-0.5" />
            <span><strong className="block text-slate-800">{tl("Gli studenti possono modificare")}</strong>{tl("Con la modifica attiva gli studenti usano anche l’assistente. Puoi cambiarlo quando vuoi.")}</span>
          </label>}
        </>}
        {error && <p className="text-xs font-semibold text-rose-600" role="alert">{error}</p>}
        <DialogFooter>
          <Button type="button" tone="neutral" surface="soft" onClick={onClose}>{tl("Annulla")}</Button>
          <Button type="submit" tone="accent" surface="solid" disabled={busy}>{busy && <Loader2 className="h-4 w-4 animate-spin" />}{tl("Crea")}</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>
}

function Workspace({ role, boardId, sessions, autoTutorial, onBack, onGone }: { role: Role; boardId: string; sessions: SessionOption[]; autoTutorial: boolean; onBack: () => void; onGone: () => void }) {
  const [board, setBoard] = useState<Board | null>(null)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [panelOpen, setPanelOpen] = useState(true)
  const [voiceOpen, setVoiceOpen] = useState(false)
  const [shareOpen, setShareOpen] = useState(false)
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState<'saved' | 'saving'>('saved')
  const [phase, setPhase] = useState('')
  const [liveCanWrite, setLiveCanWrite] = useState<boolean | null>(null)
  const [reportOpen, setReportOpen] = useState(false)
  const [labeling, setLabeling] = useState('')
  const [modelFor, setModelFor] = useState<string | null>(null)
  // Socratic tutor: always on for students (the server enforces it too); on by default for teachers too, who can turn it off (remembered).
  const [teacherSocratic, setTeacherSocratic] = useState(() => { try { return localStorage.getItem('smart_canvas_socratic') !== '0' } catch { return true } })
  const socratic = role === 'student' || teacherSocratic
  const toggleSocratic = () => setTeacherSocratic(v => { try { localStorage.setItem('smart_canvas_socratic', v ? '0' : '1') } catch { /* optional */ } return !v })
  const handle = useRef<CanvasHandle>(null)
  const history = useRef<HTMLDivElement>(null)
  const saveTimer = useRef<number | null>(null)
  const saveInFlight = useRef<Promise<void> | null>(null)
  const turnInFlight = useRef(false)
  const voiceTurn = useRef<AbortController | null>(null)
  const pending = useRef<string | null>(null)
  const savedJson = useRef('')
  const lastSeen = useRef('')
  const tutorialShown = useRef(false)
  const previewTimer = useRef<number | null>(null)
  const previewBase = useRef<string | null>(null)

  const load = useCallback(async () => {
    try {
      const { data } = await api.get<Board>(`${BASE}/${boardId}`)
      savedJson.current = data.content_json || ''
      lastSeen.current = data.content_json || ''
      setBoard(data)
      setLiveCanWrite(null)
      setMessages((data.messages || []).map(m => ({ id: m.id, role: m.role, content: m.content, applied: m.ops?.length || 0, author: m.author })))
    } catch (err) { setError(errorMessage(err, tl("Impossibile aprire la lavagna."))); onGone() }
  }, [boardId, onGone])

  useEffect(() => { void load() }, [load])
  useEffect(() => { if (history.current) history.current.scrollTop = history.current.scrollHeight }, [messages.length, busy])

  const flush = useCallback(async () => {
    if (saveTimer.current) { window.clearTimeout(saveTimer.current); saveTimer.current = null }
    while (saveInFlight.current) await saveInFlight.current
    const json = pending.current
    if (json === null || json === savedJson.current) return
    pending.current = null
    saveInFlight.current = api.patch(`${BASE}/${boardId}`, { content_json: json })
      .then(() => { savedJson.current = json; if (!pending.current) setSaving('saved') })
      .catch(() => { pending.current ??= json })
      .finally(() => { saveInFlight.current = null })
    await saveInFlight.current
  }, [boardId])
  useEffect(() => () => { void flush() }, [flush])
  useEffect(() => () => voiceTurn.current?.abort(), [])

  const shared = !!board?.shared
  const canWrite = liveCanWrite ?? board?.students_can_write ?? false
  // Teacher board: only the teacher who made and shared it (students never see the assistant there).
  // Student board: its owner while editable, and the session's teachers.
  const assistantAllowed = !!board?.can_chat
  const voiceAllowed = assistantAllowed && !!(board?.can_edit || board?.mine || (shared && role === 'teacher'))

  /** The landing page shows a small picture of the board: redrawn a few seconds after the last change, and when leaving. */
  const uploadPreview = useCallback(async () => {
    if (previewTimer.current) { window.clearTimeout(previewTimer.current); previewTimer.current = null }
    const doc = handle.current?.getDoc()
    const image = doc && await renderPreview(doc)
    if (image) await api.post(`${BASE}/${boardId}/preview`, { image }).catch(() => undefined)
  }, [boardId])

  function queuePreview(json: string) {
    if (previewBase.current === null) { previewBase.current = json; if (board?.preview) return }  // opening is not a change
    else if (json === previewBase.current) return
    previewBase.current = json
    if (previewTimer.current) window.clearTimeout(previewTimer.current)
    previewTimer.current = window.setTimeout(() => void uploadPreview(), 6000)
  }

  function onContentChange(json: string) {
    queuePreview(json)
    if (shared || json === savedJson.current) return
    pending.current = json
    setSaving('saving')
    if (saveTimer.current) window.clearTimeout(saveTimer.current)
    saveTimer.current = window.setTimeout(() => void flush(), 1200)
  }

  async function rename(title: string) {
    const clean = title.trim().slice(0, 200)
    if (!clean || !board?.mine) return
    setBoard(b => (b ? { ...b, title: clean } : b))
    try { await api.patch(`${BASE}/${boardId}`, { title: clean }) } catch { /* the next edit retries */ }
  }

  async function share(patch: { session_id?: string | null; students_can_write?: boolean }) {
    try {
      await flush()
      await api.post(`${BASE}/${boardId}/share`, patch)
      await load()
    } catch (err) { setError(errorMessage(err, tl("Impossibile aggiornare la condivisione."))) }
  }

  async function send(content = draft, ids?: string[], voice?: CanvasVoiceRequest) {
    const text = content.trim()
    const canvas = handle.current
    if (!text || !canvas || turnInFlight.current || !assistantAllowed) return false
    const controller = voice ? new AbortController() : null
    if (controller) voiceTurn.current = controller
    turnInFlight.current = true
    setBusy(true); setError('')
    if (!voice) setDraft('')
    const userMessage: ChatMessage = { id: uuid(), role: 'user', content: text }
    setMessages(m => [...m, userMessage])
    try {
      const snap = await canvas.snapshot({ includeImages: !voice || voice.mode === 'command', voice: !!voice, selection: ids })
      const before = JSON.parse(lastSeen.current || '{"type":"canvas_v1","items":[]}')
      const changes = diffDocs(before, snap.doc)
      // Where the user is working: what they selected, else what they just edited. New work is placed next to it.
      const toAlias = Object.fromEntries(Object.entries(snap.fromAlias).map(([alias, real]) => [real, alias]))
      const near = snap.selected.length ? snap.selected : changedIds(before, snap.doc).map(id => toAlias[id]).filter(Boolean)
      const { data } = await api.post<{ message: { id: string; content: string; ops?: AiOp[]; focus?: string[] } }>(`${BASE}/${boardId}/chat`, {
        request_id: userMessage.id, content: text, overview: snap.overview, images: snap.images, images_meta: snap.imagesMeta,
        items: snap.items, changes, selected: snap.selected.slice(0, 60), near: near.slice(0, 20), socratic,
        ...(voice ? { voice_mode: voice.mode, voice_context: voice.context, voice_intents: voice.intents, recording_id: voice.recordingId } : {}),
      }, { timeout: 190000, signal: controller?.signal })
      let ops = unaliasOps(data.message.ops || [], snap.fromAlias)
      if (ops.some(o => o.on && o.kind === 'shape')) { setPhase(tl("Preciso le posizioni sull’immagine…")); ops = await refineOps(boardId, ops, snap.doc, text, data.message.content) }
      let note = ''
      if (ops.some(o => o.kind === 'label_image')) {
        setPhase(tl("Riconosco i componenti dell’immagine…"))
        const expanded = await Promise.all(ops.map(async (op): Promise<AiOp[]> => {
          if (op.kind !== 'label_image') return [op]
          try { return (await recognizeParts(boardId, snap.doc, op.on || '', op.text || '')).ops } catch (err) { note = `\n\n⚠️ ${errorMessage(err, tl("Non sono riuscito a etichettare l’immagine."))}`; return [] }
        }))
        ops = expanded.flat()
      }
      const pictures = ops.filter(o => o.kind === 'illustration').length
      const animated = ops.some(o => o.brief && o.kind !== 'illustration')
      const gaming = ops.some(o => o.kind === 'game' || (o.kind === 'update' && snap.doc.items.find(i => i.id === o.target)?.type === 'game'))
      if (pictures || animated) {
        setPhase([gaming && tl("programmo il mini gioco"), animated && !gaming && tl("il regista costruisce l’animazione"), pictures && tl("disegno {0} illustrazioni", String(pictures))].filter(Boolean).join(' · ') + '… ' + tl("può richiedere un minuto"))
        // Director and illustrator work at the same time; each passes through the ops it does not handle, in the model's order.
        const [directed, drawn] = await Promise.all([
          animated ? directAnimations(boardId, ops, snap.doc, text, gaming ? (label) => setPhase(label) : undefined) : { ops: ops as Array<AiOp | null>, failed: [] as string[] },
          pictures ? illustrate(boardId, ops) : { ops: ops as Array<AiOp | null>, failed: [] as string[] },
        ])
        ops = ops.map((o, i) => (o.kind === 'illustration' ? drawn.ops[i] : directed.ops[i])).filter((o): o is AiOp => !!o)
        const failures = [...directed.failed, ...drawn.failed]
        if (failures.length) note = `\n\n⚠️ ${failures[0]}`
        const unsure = ops.find(o => o.kind !== 'illustration' && o.html && o.verified === false)
        if (unsure) note += `\n\n⚠️ ${tl("Il gioco non ha superato tutte le verifiche automatiche.")}${unsure.notes?.length ? ` ${tl("Da controllare:")} ${unsure.notes.join('; ')}` : ''}`
      }
      controller?.signal.throwIfAborted()
      const { created, idMap } = ops.length ? canvas.applyOps(ops) : { created: [], idMap: {} as Record<string, string> }
      const named = (data.message.focus || []).map(f => idMap[f] || snap.fromAlias[f]).filter((f): f is string => !!f)
      const moved = voice?.mode === 'command'
        ? ops.flatMap(op => op.kind === 'update' && op.target ? [op.target] : op.kind === 'cluster' && op.target ? [op.target] : [])
        : []
      const focus = named.length ? named : [...created, ...new Set(moved)]
      if (focus.length && (voice?.mode !== 'live' || !snap.doc.items.length)) {
        window.setTimeout(() => handle.current?.focusItems(focus), 60)
      }
      lastSeen.current = JSON.stringify(canvas.getDoc())
      setMessages(m => voice?.mode === 'live' && !ops.length ? m.filter(x => x.id !== userMessage.id)
        : [...m, { id: data.message.id, role: 'assistant', content: data.message.content + note, applied: ops.length, focus }])
      return { applied: ops.length, message: data.message.content + note, focus }
    } catch (err) {
      setMessages(m => m.filter(x => x.id !== userMessage.id))
      const message = errorMessage(err, tl("La richiesta non è riuscita. Puoi riprovare."))
      if (voice) throw new Error(message)
      setError(message)
      setDraft(text)
      return false
    } finally {
      turnInFlight.current = false
      if (controller === voiceTurn.current) voiceTurn.current = null
      setBusy(false); setPhase('')
    }
  }

  /** «Chiedi su un'area»: the answer goes to the conversation, the flags (name + note, pinpointed) go on the board. */
  async function askArea(question: string, area: { crop: string; context: string }): Promise<AreaLabelResult[]> {
    const userMessage: ChatMessage = { id: uuid(), role: 'user', content: tl("Area selezionata · {0}", question) }
    setVoiceOpen(false); setPanelOpen(true); setError('')
    setMessages(m => [...m, userMessage])
    try {
      const { data } = await api.post<{ message: { id: string; content: string }; labels: AreaLabelResult[] }>(`${BASE}/${boardId}/ask-area`,
        { request_id: userMessage.id, question, crop: area.crop, context: area.context, socratic }, { timeout: 190000 })
      setMessages(m => [...m, { id: data.message.id, role: 'assistant', content: data.message.content, applied: data.labels.length }])
      window.setTimeout(() => { if (handle.current) lastSeen.current = JSON.stringify(handle.current.getDoc()) }, 400)
      return data.labels
    } catch (err) {
      setMessages(m => m.filter(x => x.id !== userMessage.id))
      throw new Error(errorMessage(err, tl("Non sono riuscito a rispondere su quest’area. Puoi riprovare.")))
    }
  }

  async function runLabel(imageId: string, hint = '') {
    const canvas = handle.current
    if (!canvas || !assistantAllowed || labeling) return
    setLabeling(tl("Riconosco i componenti dell’immagine…")); setError('')
    try {
      const { subject, ops } = await recognizeParts(boardId, canvas.getDoc(), imageId, hint)
      if (!ops.length) {
        setMessages(m => [...m, { id: uuid(), role: 'assistant', content: subject ? tl("Non ho trovato componenti da etichettare: {0}", subject) : tl("Non ho trovato componenti da etichettare in questa immagine.") }])
        return
      }
      const { created } = canvas.applyOps(ops)
      window.setTimeout(() => canvas.focusItems([imageId, ...created]), 60)
      lastSeen.current = JSON.stringify(canvas.getDoc())
      setMessages(m => [...m, { id: uuid(), role: 'assistant', content: `${subject ? `**${subject}**\n\n` : ''}${tl("Ho messo {0} etichette sull’immagine: {1}. Puoi trascinarle o rinominarle con un doppio clic.", String(ops.length), ops.map(o => o.text).join(', '))}`, applied: created.length, focus: created }])
    } catch (err) { setError(errorMessage(err, tl("Non sono riuscito a etichettare l’immagine."))); setPanelOpen(true) } finally { setLabeling('') }
  }

  function assist(prompt: string, ids: string[]) {
    if (!assistantAllowed) return
    setVoiceOpen(false)
    setPanelOpen(true)
    if (ids.length) handle.current?.focusItems(ids)
    void send(prompt, ids)
  }

  const chrome = useMemo(() => <>
    <span className="mx-1 h-6 w-px shrink-0 bg-[var(--border-subtle)]" />
    {board?.mine && (
      <div className="relative shrink-0">
        <ToolbarButton icon={<Users />} aria-expanded={shareOpen} active={shareOpen} tone={shared ? 'success' : 'neutral'} onClick={() => setShareOpen(v => !v)} className="max-w-[200px] [&>span]:truncate"
          title={shared ? tl("Condivisa con {0}", board.session_title || tl("la sessione")) : (role === 'teacher' ? tl("Condividi con una sessione") : tl("Condividi con la tua sessione"))}
          label={shared ? tl("Condivisa · {0}", board.session_title || tl("sessione")) : tl("Condividi")} />
        {shareOpen && <div className="ds-popover absolute right-0 top-11 z-[10000] w-80 rounded-xl p-3">
          {role === 'teacher' ? (
            <label className="block text-[11px] font-semibold text-[var(--text-secondary)]">{tl("Sessione")}
              <Select density="compact" className="mt-1" value={shared ? (board.session_id || '') : ''} onChange={e => { void share({ session_id: e.target.value || null }) }}>
                <option value="">{tl("Solo io (privata)")}</option>
                {sessions.map(s => <option key={s.id} value={s.id}>{s.title} · {s.class_name}</option>)}
              </Select>
            </label>
          ) : (
            <label className="flex cursor-pointer items-start gap-2 text-xs text-[var(--text-primary)]">
              <input type="checkbox" className="mt-0.5" checked={shared} onChange={e => void share({ session_id: e.target.checked ? board.session_id : null })} />
              <span><strong className="block">{tl("Condividi con la mia sessione")}</strong>
                <span className="text-[11px] text-[var(--text-secondary)]">{tl("I compagni e i docenti della sessione la vedono in tempo reale.")}</span></span>
            </label>
          )}
          {shared && <label className="mt-3 flex cursor-pointer items-start gap-2 text-xs text-[var(--text-primary)]">
            <input type="checkbox" className="mt-0.5" checked={canWrite} onChange={e => void share({ students_can_write: e.target.checked })} />
            <span><strong className="block">{role === 'teacher' ? tl("Gli studenti possono modificare") : tl("Collaborativa: i compagni possono modificare")}</strong>
              <span className="text-[11px] text-[var(--text-secondary)]">{role === 'teacher' ? tl("Senza modifica la vedono in sola lettura. L’assistente resta solo tuo.") : tl("Senza modifica la vedono in sola lettura. Tu puoi sempre modificarla.")}</span></span>
          </label>}
          <div className="mt-3 rounded-lg bg-[var(--ds-surface-muted)] px-3 py-2 text-[11px] text-[var(--text-secondary)]">
            {shared
              ? tl("Condivisa con: {0} · {1}", board.session_title || tl("la sessione"), canWrite ? tl("tutti possono modificare") : tl("sola lettura per gli altri"))
              : role === 'teacher' ? tl("Non condivisa: la vedi solo tu.") : tl("Non condivisa: la vedete solo tu e i docenti della sessione.")}
          </div>
          {shared && role === 'teacher' && <p className="mt-2 text-[11px] leading-snug text-[var(--text-secondary)]">{tl("Tasto destro sulla lavagna: «Richiama gli studenti qui» sposta la vista di chi la sta guardando.")}</p>}
        </div>}
      </div>
    )}
    {board?.owner_name && !board.mine && <span className="flex h-[var(--button-height-default)] min-w-0 max-w-[220px] shrink items-center gap-1.5 whitespace-nowrap rounded-full bg-[var(--ds-well)] px-3 text-xs font-semibold text-[var(--text-primary)]" title={tl("Creatore della lavagna")}>
      <span className="shrink-0 text-[var(--text-secondary)]">{tl("Creata da")}</span><span className="truncate">{board.owner_name}</span>
    </span>}
    {!shared && <span className="flex w-5 shrink-0 items-center justify-center text-[var(--text-secondary)]" role="status" title={saving === 'saving' ? tl("Salvataggio…") : tl("Salvata")}>{saving === 'saving' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}</span>}
    {assistantAllowed && <ToolbarButton icon={<FileText />} label={tl("Report")} collapse title={tl("Racconto di chi ha fatto cosa, idee, necessità ed esiti dei quiz")} onClick={() => setReportOpen(true)} />}
    {voiceAllowed && <ToolbarButton icon={<Mic />} label={tl("Lavagna vocale")} active={voiceOpen} collapse onClick={() => { setVoiceOpen(open => !open); setPanelOpen(false) }} />}
    {assistantAllowed && <Button type="button" tone="accent" surface={panelOpen ? 'soft' : 'solid'} aria-pressed={panelOpen} className="shrink-0" onClick={() => { setVoiceOpen(false); setPanelOpen(v => !v) }}>
      <Sparkles />{tl("Assistente")}
    </Button>}
  </>, [assistantAllowed, board, canWrite, flush, onBack, panelOpen, role, saving, shareOpen, shared, sessions, voiceAllowed, voiceOpen]) // eslint-disable-line react-hooks/exhaustive-deps

  const cutout = useCallback(async (image: string) => {
    const { data } = await api.post<{ src: string; width: number; height: number }>(`${BASE}/${boardId}/cutout`, { image }, { timeout: 120000 })
    return data
  }, [boardId])

  const validateAnswer = useCallback(async (question: string, expected: string, answer: string) => {
    const { data } = await api.post<{ ok: boolean; feedback: string }>(`${BASE}/${boardId}/check`, { question, expected, answer }, { timeout: 50000 })
    return data
  }, [boardId])

  const leading = <ToolbarButton icon={<ChevronRight className="rotate-180" />} label={tl("Lavagne")} title={tl("Torna alle lavagne")} onClick={() => { void flush(); if (previewBase.current !== null) void uploadPreview(); onBack() }} />

  const assistantSide = panelOpen && !voiceOpen && assistantAllowed ? <AssistantPanel label={tl("Assistente della lavagna")} className="w-[380px] max-w-[45vw] shrink-0">
    <AssistantHeader icon={<Sparkles />} title={tl("Assistente della lavagna")}
      subtitle={socratic ? tl("Ti guida con domande e schemi: la soluzione la trovi tu.") : tl("Vede tutta la lavagna, le immagini e le modifiche.")}
      actions={role === 'teacher' ? <Button type="button" tone="neutral" surface="soft" density="compact" className={socratic ? 'ds-selected' : ''} aria-pressed={socratic} title={tl("Il tutor non dà risultati: guida con domande, indizi e supporti visivi")} onClick={toggleSocratic}>{tl("Socratico")}</Button> : undefined}
      onClose={() => setPanelOpen(false)} closeLabel={tl("Chiudi")} />
    <AssistantLog ref={history}>
      {!messages.length && <AssistantIntro title={tl("Disegna, incolla un’immagine, poi chiedi.")} suggestions={socratic ? SOCRATIC_SUGGESTIONS : SUGGESTIONS} onSuggestion={s => void send(s)} disabled={busy}
        action={<Button type="button" tone="accent" surface="soft" density="compact" fullWidth onClick={() => handle.current?.insertTutorial()}>{tl("Apri la guida sulla lavagna")}</Button>}>
        <p>{socratic ? tl("Scrivi il tuo ragionamento sulla lavagna: ti faccio domande, ti do indizi e schemi per capire meglio. Non ti dico il risultato.") : tl("Seleziona un elemento per indicare di cosa parli. Posso rispondere, annotare le immagini e creare forme, formule, grafici e schemi.")}</p>
      </AssistantIntro>}
      {messages.map(m => <AssistantBubble key={m.id} role={m.role} author={m.role === 'user' && shared ? m.author : undefined}>
        {m.role === 'user' ? <span className="whitespace-pre-wrap">{m.content}</span> : <div className="prose prose-sm max-w-none text-[var(--text-primary)] prose-p:my-1.5 dark:prose-invert">
          <ReactMarkdown remarkPlugins={[remarkGfm, remarkMath]} rehypePlugins={[rehypeKatex]} disallowedElements={['img']} skipHtml>{m.content}</ReactMarkdown></div>}
        {m.role === 'assistant' && !!m.applied && <div className="mt-2 flex items-center gap-2 pt-1 text-xs text-[var(--text-secondary)]">
          <Pencil className="h-3 w-3" />{tl("{0} modifiche alla lavagna", String(m.applied))}{m.focus && <> · {tl("Ctrl+Z per annullare")}</>}
          {!!m.focus?.length && <button type="button" className="ml-auto font-semibold text-[var(--ds-hl-ink)] hover:underline" onClick={() => handle.current?.focusItems(m.focus!)}>{tl("Mostra")}</button>}
        </div>}
      </AssistantBubble>)}
      {busy && <AssistantStatus>{phase || tl("Leggo la lavagna…")}</AssistantStatus>}
      {error && <div className="flex items-start gap-2 rounded-xl bg-red-50 px-3 py-2 text-xs text-red-700 dark:bg-red-500/15 dark:text-red-200" role="alert"><span className="flex-1">{error}</span><button type="button" aria-label={tl("Chiudi errore")} onClick={() => setError('')}><X className="h-3.5 w-3.5" /></button></div>}
    </AssistantLog>
    <AssistantComposer value={draft} onChange={setDraft} onSubmit={() => void send()} busy={busy} maxLength={4000}
      placeholder={tl("Chiedi qualcosa su questa lavagna…")} ariaLabel={tl("Messaggio all’assistente")} sendLabel={tl("Invia")}>
      <AssistantSuggestions label={tl("Brainstorming · sulla selezione o su tutta la lavagna")} disabled={busy}
        items={BRAINSTORM_ACTIONS.map(a => ({ key: a.key, label: a.label, onClick: () => void send(a.prompt) }))} />
    </AssistantComposer>
  </AssistantPanel> : null
  const side = <>{assistantSide}{voiceAllowed && <CanvasVoicePanel boardId={boardId} title={board?.title || ''} shared={shared}
    visible={voiceOpen} onClose={() => setVoiceOpen(false)} sessions={role === 'teacher' ? sessions : undefined} busy={busy} phase={phase}
    getSelection={() => handle.current?.getSelection() || []}
    onRun={(request, selection) => send(request.text, selection, request)} onFocus={ids => handle.current?.focusItems(ids)} />}</>

  if (!board) return <div className="flex h-full items-center justify-center text-sm text-slate-500"><Loader2 className="mr-2 h-4 w-4 animate-spin" />{error || tl("Apro la lavagna…")}</div>

  return <div className="flex h-full min-h-0 w-full bg-white">
    <div data-tour="canvas-board" className="relative min-w-0 flex-1">
      <CollaborativeCanvas key={`${board.id}:${shared ? 'live' : 'private'}`} ref={handle} fill role={role} title={board.title}
        onTitleChange={board.mine ? t => void rename(t) : undefined} readOnly={!shared && !(board.can_edit ?? board.mine)} ownerCanWrite={board.can_edit ?? board.mine}
        {...(shared ? { sessionId: board.session_id!, canvasName: board.canvas_key! } : { initialContent: board.content_json })}
        onContentChange={onContentChange} chrome={chrome} side={side} onCutout={cutout} leading={<>{leading}<SectionIllustration section="/teacher/smart-canvas" compact /></>} tutorial
        onHydrated={() => { if (autoTutorial && !tutorialShown.current) { tutorialShown.current = true; handle.current?.insertTutorial() } }} onAssist={assistantAllowed ? assist : undefined} onLabelImage={assistantAllowed ? id => void runLabel(id) : undefined} onAskArea={assistantAllowed ? askArea : undefined} onModelFromImage={board.mine && role === 'teacher' ? setModelFor : undefined}
        onPermissionChange={setLiveCanWrite}
        author={board.viewer_name} onValidateAnswer={validateAnswer} />
    </div>
    {labeling && <div className="pointer-events-none fixed bottom-6 left-1/2 z-[10000] flex -translate-x-1/2 items-center gap-2 rounded-full bg-[#1a1a2e] px-4 py-2 text-xs font-semibold text-white shadow-lg" role="status"><Loader2 className="h-3.5 w-3.5 animate-spin" />{labeling}</div>}
    {modelFor && <CanvasModelWizard key={modelFor} boardId={boardId}
      getImageSrc={() => { const image = handle.current?.getDoc().items.find(i => i.id === modelFor); return image?.type === 'image' ? image.src : null }}
      onDone={model => { handle.current?.addModel(modelFor, model); setModelFor(null) }} onClose={() => setModelFor(null)} />}
    {reportOpen && <ReportDialog boardId={boardId} title={board.title} beforeOpen={flush} onClose={() => setReportOpen(false)} />}
  </div>
}

function download(name: string, type: string, content: string) {
  const url = URL.createObjectURL(new Blob([content], { type }))
  const a = Object.assign(document.createElement('a'), { href: url, download: name })
  document.body.appendChild(a); a.click(); a.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

const REPORT_CSS = `body{font:15px/1.6 Inter,system-ui,sans-serif;color:#1f2937;max-width:780px;margin:40px auto;padding:0 20px}
h1{font-size:26px;margin:0 0 4px}h2{font-size:18px;margin:28px 0 8px;color:#1a1a2e;border-bottom:1px solid #e5e7eb;padding-bottom:4px}
table{border-collapse:collapse;width:100%;font-size:13px}th,td{border:1px solid #e5e7eb;padding:6px 8px;text-align:left;vertical-align:top}th{background:#f8fafc}
em{color:#64748b}@media print{body{margin:0}}`

/** The board report: written by the assistant from the board's authorship, answers and conversation; downloadable. */
function ReportDialog({ boardId, title, beforeOpen, onClose }: { boardId: string; title: string; beforeOpen: () => Promise<void>; onClose: () => void }) {
  const [markdown, setMarkdown] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const generate = useCallback(async () => {
    setBusy(true); setError('')
    try {
      await beforeOpen()
      const { data } = await api.post<{ markdown: string }>(`${BASE}/${boardId}/report`, {}, { timeout: 170000 })
      setMarkdown(data.markdown)
    } catch (err) { setError(errorMessage(err, tl("Impossibile generare il report."))) } finally { setBusy(false) }
  }, [beforeOpen, boardId])
  useEffect(() => { void generate() }, [generate])
  const file = (title || 'lavagna').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').toLowerCase() || 'lavagna'
  function asHtml() {
    const body = renderToStaticMarkup(<ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml>{markdown}</ReactMarkdown>)
    return `<!doctype html><html lang="it"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Report · ${title.replace(/[<&>]/g, '')}</title><style>${REPORT_CSS}</style></head><body>${body}</body></html>`
  }
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent size="lg">
      <DialogHeader><DialogTitle>{tl("Report della lavagna")}</DialogTitle>
        <DialogDescription>{tl("Il racconto di chi ha fatto cosa, le idee e le necessità in gioco, gli esiti di quiz e verifiche.")}</DialogDescription></DialogHeader>
      <div className="max-h-[60vh] min-h-[200px] overflow-y-auto rounded-xl bg-slate-50 px-4 py-3">
        {busy ? <div className="flex h-48 items-center justify-center gap-2 text-sm text-slate-500" role="status"><Loader2 className="h-4 w-4 animate-spin" />{tl("Rileggo la lavagna e scrivo il report…")}</div>
          : error ? <p className="text-sm font-semibold text-rose-600" role="alert">{error}</p>
          : <div className="prose prose-sm max-w-none"><ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml>{markdown}</ReactMarkdown></div>}
      </div>
      <DialogFooter>
        <Button type="button" tone="neutral" surface="soft" onClick={() => void generate()} disabled={busy}>{tl("Rigenera")}</Button>
        <Button type="button" tone="neutral" surface="soft" disabled={busy || !markdown} onClick={() => download(`report-${file}.md`, 'text/markdown;charset=utf-8', markdown)}><Download className="h-4 w-4" />{tl("Markdown")}</Button>
        <Button type="button" tone="accent" surface="solid" disabled={busy || !markdown} onClick={() => download(`report-${file}.html`, 'text/html;charset=utf-8', asHtml())}><Download className="h-4 w-4" />{tl("Scarica (HTML stampabile)")}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
}
