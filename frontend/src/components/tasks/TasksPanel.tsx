import { useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { teacherApi } from '@/lib/api'
import { Button, IconButton, Input, ProgressBar, SearchPill, StatusPill, contentKindOf, type StatusTone } from '@/design'
import { ContentKindIcon } from '@/components/ContentKindIcon'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/design/primitives/Dialog'
import { useToast } from '@/components/ui/use-toast'
import { ArrowLeft, Calendar, Check, ChevronDown, ChevronRight, Download, FileText, MoreHorizontal, Pencil, Plus, Sparkles, Trash2, X } from '@/components/icons'
import TaskBuilder from '@/components/TaskBuilder'
import { CodingToolbarMenu, type ToolbarMenuItem } from '@/components/coding/CodingToolbarMenu'
import { TaskContentView, splitPoints } from './TaskContentView'
import { PlatformPage, PlatformRow, type PlatformSummary } from './PlatformResults'
import { tl } from '@/i18n/tl'
import { DraftDialog } from '@/components/session/AuthenticatedWritingPanel'
import { readWritingTask, wordLimitLabel, wordCountState } from '@/lib/writingTask'
import {
  ExerciseCorrectionPanel,
  FORMATIVE_FLAG_LABEL,
  submissionText,
  toDateTimeLocalValue,
  type SubmissionData,
  type TaskAnalysisData,
  type TaskData,
} from './taskShared'

// ─── /results payload ───────────────────────────────────────────────────────

interface ResultQuestion {
  index: number
  type: 'mcq' | 'open' | 'scale'
  text: string
  options: string[]
  correct_index: number | null
  min: number
  max: number
}

interface ResultCell { display: string; value: unknown; correct: boolean | null; answered: boolean }

interface ResultRow {
  student_id: string
  student_nickname: string
  submitted: boolean
  submission_id: string | null
  submitted_at: string | null
  score: string | null
  answers: ResultCell[]
  text: string | null
}

interface QuestionStats { answered: number; submitted: number; distribution?: number[]; correct_percent?: number | null; average?: number | null }

interface TaskResults {
  task: { id: string; title: string; task_type: string }
  questions: ResultQuestion[]
  question_stats: QuestionStats[]
  rows: ResultRow[]
  totals: { students: number; submitted: number }
}

interface TaskInsights { analysis: TaskAnalysisData | null; submission_count: number; stale: boolean }

const TYPE_LABEL: Record<string, string> = {
  quiz: tl("Quiz"), exercise: tl("Esercizio"), reading: tl("Lettura"), discussion: tl("Discussione"),
  project: tl("Progetto"), lesson: tl("Lezione"), presentation: tl("Presentazione"), writing: tl("Tema"),
}

const dateTime = (value: string | null | undefined) =>
  value ? new Date(value).toLocaleString('it-IT', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : ''

const dueLabel = (due: string | null) => (due ? tl("scade {0}", dateTime(due)) : tl("senza scadenza"))

function scorePercent(score: string | null): number | null {
  const head = score?.split('+')[0].trim().split('/')
  if (!head || head.length !== 2 || !head.every(p => /^\d+$/.test(p.trim())) || Number(head[1]) <= 0) return null
  return Math.round(Number(head[0]) / Number(head[1]) * 100)
}

async function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

const safeName = (title: string, ext: string) =>
  `${title.normalize('NFKD').replace(/[^\w.-]+/g, '_').replace(/^_+|_+$/g, '') || 'compito'}.${ext}`

/** Hand-in progress: green (owner request 2026-12-01). */
function Bar({ percent, tone }: { percent: number; tone?: StatusTone | 'score' }) {
  return <ProgressBar value={percent} tone={tone ?? 'done'} />
}

function taskStatus(task: TaskData, delivered: number, students: number): { tone: StatusTone; label: string } {
  if (task.status === 'draft') return { tone: 'idle', label: tl("Bozza") }
  if (students > 0 && delivered >= students) return { tone: 'done', label: tl("Completato") }
  if (task.due_at && new Date(task.due_at).getTime() < Date.now()) return { tone: 'late', label: tl("Scaduto") }
  if (task.due_at && new Date(task.due_at).getTime() - Date.now() < 48 * 36e5) return { tone: 'attention', label: tl("In scadenza") }
  return { tone: 'progress', label: tl("In corso") }
}

function SectionTitle({ children, aside }: { children: React.ReactNode; aside?: React.ReactNode }) {
  return (
    <div className="mb-3 flex items-baseline justify-between gap-3">
      <h3 className="text-sm font-semibold text-[var(--text-primary)]">{children}</h3>
      {aside && <span className="text-xs text-[var(--text-secondary)]">{aside}</span>}
    </div>
  )
}

// ─── List ───────────────────────────────────────────────────────────────────

export default function TasksPanel({ sessionId, tasks, studentCount }: { sessionId: string; tasks: TaskData[] | undefined; studentCount: number }) {
  const queryClient = useQueryClient()
  const { toast } = useToast()
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [platformId, setPlatformId] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const { data: platforms } = useQuery<PlatformSummary[]>({
    queryKey: ['session-platforms', sessionId],
    queryFn: async () => (await teacherApi.getSessionPlatforms(sessionId)).data,
    refetchInterval: 60000,
  })
  const [search, setSearch] = useState('')

  const refresh = () => queryClient.invalidateQueries({ queryKey: ['session-tasks', sessionId] })
  const createTask = useMutation({
    mutationFn: (data: { title: string; description: string; task_type: string; content_json?: string; due_at?: string | null }) =>
      teacherApi.createTask(sessionId, data),
    onSuccess: () => { refresh(); setCreating(false); toast({ title: tl("Compito creato") }) },
  })

  const selected = tasks?.find(task => task.id === selectedId) ?? null
  useEffect(() => {
    if (selectedId && tasks && !selected) setSelectedId(null)
  }, [selectedId, selected, tasks])

  const { published, drafts } = useMemo(() => {
    const terms = search.toLowerCase().split(/\s+/).filter(Boolean)
    const visible = (tasks ?? []).filter(task => {
      const target = [task.title, TYPE_LABEL[task.task_type] || task.task_type].join(' ').toLowerCase()
      return terms.every(term => target.includes(term))
    })
    const byDate = (a: TaskData, b: TaskData) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
    return {
      published: visible.filter(task => task.status !== 'draft').sort(byDate),
      drafts: visible.filter(task => task.status === 'draft').sort(byDate),
    }
  }, [tasks, search])

  if (selected) {
    return <TaskPage key={selected.id} task={selected} sessionId={sessionId} onBack={() => setSelectedId(null)} />
  }
  if (platformId) {
    return <PlatformPage key={platformId} sessionId={sessionId} platformId={platformId} onBack={() => setPlatformId(null)} />
  }

  const terms = search.toLowerCase().split(/\s+/).filter(Boolean)
  const visiblePlatforms = (platforms ?? []).filter(p => terms.every(term => p.title.toLowerCase().includes(term)))
  const total = tasks?.length ?? 0
  return (
    <section className="ds-panel space-y-5 rounded-[var(--ds-radius-panel)] p-4 sm:p-5">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-lg font-semibold text-[var(--text-primary)]">{tl("Compiti")}</h2>
          <p className="text-sm text-[var(--text-secondary)]">
            {total ? tl("{0} compiti · {1} studenti nella sessione", total, studentCount) : tl("Assegna quiz ed esercizi alla classe e segui le consegne.")}
          </p>
        </div>
        {!creating && (
          <Button data-tour="tasks-new" tone="accent" surface="solid" onClick={() => setCreating(true)}>
            <Plus className="mr-1.5 h-4 w-4" />{tl("Nuovo compito")}
          </Button>
        )}
      </div>

      {creating && <TaskBuilder sessionId={sessionId} onSubmit={data => createTask.mutate(data)} onCancel={() => setCreating(false)} isLoading={createTask.isPending} />}

      {total + (platforms?.length ?? 0) > 4 && <SearchPill value={search} onValueChange={setSearch} placeholder={tl("Cerca compiti...")} className="max-w-sm" />}

      {total === 0 && !(platforms ?? []).length ? (
        !creating && <p className="py-10 text-center text-sm text-[var(--text-secondary)]">{tl("Nessun compito. Crea il primo con «Nuovo compito».")}</p>
      ) : published.length + drafts.length + visiblePlatforms.length === 0 ? (
        <p className="py-8 text-center text-sm text-[var(--text-secondary)]">{tl("Nessun compito corrisponde alla ricerca.")}</p>
      ) : (
        <>
          {published.length > 0 && (
            <div>
              <SectionTitle aside={tl("consegne")}>{tl("Assegnati")}</SectionTitle>
              <div className="ds-well space-y-2">
                {published.map(task => <TaskRow key={task.id} task={task} studentCount={studentCount} onOpen={() => setSelectedId(task.id)} />)}
              </div>
            </div>
          )}
          {visiblePlatforms.length > 0 && (
            <div>
              <SectionTitle aside={tl("valutate dalle risposte nell'app")}>{tl("Piattaforme Vibe Lab")}</SectionTitle>
              <div className="ds-well space-y-2">
                {visiblePlatforms.map(platform => <PlatformRow key={platform.id} platform={platform} onOpen={() => setPlatformId(platform.id)} />)}
              </div>
            </div>
          )}
          {drafts.length > 0 && (
            <div>
              <SectionTitle aside={tl("non visibili agli studenti")}>{tl("Bozze")}</SectionTitle>
              <div className="ds-well space-y-2">
                {drafts.map(task => <TaskRow key={task.id} task={task} studentCount={studentCount} onOpen={() => setSelectedId(task.id)} />)}
              </div>
            </div>
          )}
        </>
      )}
    </section>
  )
}

function TaskRow({ task, studentCount, onOpen }: { task: TaskData; studentCount: number; onOpen: () => void }) {
  const delivered = task.submission_count ?? 0
  const average = task.score_summary?.average_percent
  const draft = task.status === 'draft'
  const kind = contentKindOf(task.task_type)
  const status = taskStatus(task, delivered, studentCount)
  return (
    <button
      type="button"
      onClick={onOpen}
      className="ui-card ui-card-interactive grid w-full grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 p-3.5 text-left outline-none focus-visible:shadow-[var(--ds-shadow-focus)] sm:grid-cols-[auto_minmax(0,1fr)_200px_auto]"
    >
      <ContentKindIcon kind={kind} />
      <span className="min-w-0">
        <span className="block truncate text-sm font-semibold text-[var(--text-primary)]">{task.title}</span>
        <span className="mt-1 flex min-w-0 items-center gap-2 text-xs text-[var(--text-secondary)]">
          <StatusPill tone={status.tone}>{status.label}</StatusPill>
          <span className="truncate"><span className="font-semibold" style={{ color: `var(--ds-kind-${kind}-ink)` }}>{TYPE_LABEL[task.task_type] || task.task_type}</span> · {dueLabel(task.due_at)}</span>
        </span>
      </span>
      {draft ? (
        <span className="hidden sm:block" />
      ) : (
        <span className="hidden space-y-1.5 sm:block">
          <span className="flex justify-between text-xs">
            <span className="font-semibold text-[var(--text-primary)]">{tl("{0}/{1} consegne", delivered, studentCount || '—')}</span>
            {task.task_type === 'quiz' && average != null && <span className="text-[var(--text-secondary)]">{tl("media {0}%", average)}</span>}
          </span>
          <Bar percent={studentCount > 0 ? delivered / studentCount * 100 : 0} />
          {task.task_type === 'quiz' && average != null && <ProgressBar value={average} tone="score" size="xs" label={tl("Media corrette")} />}
        </span>
      )}
      <ChevronRight className="h-4 w-4 text-[var(--text-secondary)]" />
    </button>
  )
}

// ─── One task ───────────────────────────────────────────────────────────────

function TaskPage({ task, sessionId, onBack }: { task: TaskData; sessionId: string; onBack: () => void }) {
  const queryClient = useQueryClient()
  const { toast } = useToast()
  const published = task.status !== 'draft'
  const [editing, setEditing] = useState(false)
  const [dueOpen, setDueOpen] = useState(false)
  const [busy, setBusy] = useState<'csv' | 'pdf' | null>(null)
  const refreshTasks = () => queryClient.invalidateQueries({ queryKey: ['session-tasks', sessionId] })

  const update = useMutation({
    mutationFn: (payload: { title?: string; description?: string; due_at?: string | null; content_json?: string; new_status?: string }) =>
      teacherApi.updateTask(sessionId, task.id, payload),
    onSuccess: (_, payload) => {
      refreshTasks()
      setEditing(false)
      setDueOpen(false)
      toast({ title: payload.new_status === 'published' ? tl("Compito assegnato alla classe") : tl("Compito aggiornato") })
    },
    onError: () => toast({ title: tl("Aggiornamento non riuscito"), variant: 'destructive' }),
  })
  const remove = useMutation({
    mutationFn: () => teacherApi.deleteTask(sessionId, task.id),
    onSuccess: () => { refreshTasks(); onBack(); toast({ title: tl("Compito eliminato") }) },
  })

  const { data: results } = useQuery<TaskResults>({
    queryKey: ['task-results', sessionId, task.id],
    queryFn: async () => (await teacherApi.getTaskResults(sessionId, task.id)).data,
    enabled: published,
    refetchInterval: 30000,
  })

  const download = async (kind: 'csv' | 'pdf') => {
    setBusy(kind)
    try {
      const cached = queryClient.getQueryData<TaskInsights>(['task-insights', sessionId, task.id])
      const res = kind === 'csv'
        ? await teacherApi.downloadTaskResultsCsv(sessionId, task.id)
        : await teacherApi.downloadTaskReportPdf(sessionId, task.id, cached?.analysis ?? null)
      await saveBlob(res.data, safeName(task.title, kind))
    } catch {
      toast({ title: tl("Esportazione non riuscita"), variant: 'destructive' })
    } finally {
      setBusy(null)
    }
  }

  const menu: ToolbarMenuItem[] = [
    ...(published
      ? [{ key: 'due', icon: <Calendar className="h-4 w-4" />, label: tl("Cambia scadenza"), onSelect: () => setDueOpen(true) }]
      : [{ key: 'edit', icon: <Pencil className="h-4 w-4" />, label: tl("Modifica"), onSelect: () => setEditing(true) }]),
    ...(published ? [
      { key: 'csv', icon: <Download className="h-4 w-4" />, label: tl("Esporta risultati (CSV)"), disabled: busy !== null, onSelect: () => void download('csv') },
      { key: 'pdf', icon: <FileText className="h-4 w-4" />, label: tl("Report PDF"), hint: tl("Risultati e analisi AI"), disabled: busy !== null, onSelect: () => void download('pdf') },
    ] : []),
    {
      key: 'delete', icon: <Trash2 className="h-4 w-4" />, label: tl("Elimina compito"),
      onSelect: () => {
        if (window.confirm(tl("Eliminare definitivamente «{0}»? Le consegne andranno perse.", task.title))) remove.mutate()
      },
    },
  ]

  return (
    <section className="ds-panel rounded-[var(--ds-radius-panel)] p-4 sm:p-5">
      <header className="flex items-start gap-3">
        <IconButton size="sm" tone="neutral" surface="ghost" onClick={onBack} aria-label={tl("Torna ai compiti")} title={tl("Torna ai compiti")}>
          <ArrowLeft className="h-4 w-4" />
        </IconButton>
        <ContentKindIcon kind={contentKindOf(task.task_type)} size="lg" className="hidden sm:inline-flex" />
        <div className="min-w-0 flex-1">
          <h2 className="text-lg font-semibold leading-tight text-[var(--text-primary)]">{task.title}</h2>
          <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-[var(--text-secondary)]">
            <StatusPill tone={taskStatus(task, results?.totals.submitted ?? task.submission_count ?? 0, results?.totals.students ?? 0).tone}>
              {taskStatus(task, results?.totals.submitted ?? task.submission_count ?? 0, results?.totals.students ?? 0).label}
            </StatusPill>
            <span><span className="font-semibold" style={{ color: `var(--ds-kind-${contentKindOf(task.task_type)}-ink)` }}>{TYPE_LABEL[task.task_type] || task.task_type}</span> · {dueLabel(task.due_at)}{published ? '' : ` · ${tl("non visibile agli studenti")}`}</span>
          </p>
        </div>
        {!published && !editing && (
          <Button tone="accent" surface="solid" disabled={update.isPending} onClick={() => update.mutate({ new_status: 'published' })}>
            <Check className="mr-1.5 h-4 w-4" />{tl("Assegna alla classe")}
          </Button>
        )}
        <CodingToolbarMenu
          label={tl("Altre azioni")}
          items={menu}
          trigger={({ toggle }) => (
            <IconButton size="sm" tone="neutral" surface="ghost" onClick={toggle} aria-label={tl("Altre azioni")} title={tl("Altre azioni")}>
              <MoreHorizontal className="h-4 w-4" />
            </IconButton>
          )}
        />
      </header>

      <div className="mt-6 space-y-8">
        {editing ? (
          <TaskBuilder
            mode="edit"
            initialData={task}
            sessionId={sessionId}
            onSubmit={data => update.mutate({ title: data.title, description: data.description, due_at: data.due_at, content_json: data.content_json })}
            onCancel={() => setEditing(false)}
            isLoading={update.isPending}
          />
        ) : !published ? (
          <TaskContentView task={task} audience="teacher" />
        ) : !results ? (
          <p className="py-10 text-center text-sm text-[var(--text-secondary)]">{tl("Caricamento…")}</p>
        ) : (
          <>
            <Overview task={task} results={results} />
            <Insights task={task} sessionId={sessionId} submitted={results.totals.submitted} />
            {results.questions.some(q => q.type !== 'open') && <QuestionsSection results={results} />}
            <Submissions task={task} sessionId={sessionId} results={results} />
            <details className="group">
              <summary className="flex cursor-pointer list-none items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
                <ChevronDown className="h-4 w-4 -rotate-90 text-[var(--text-secondary)] transition-transform group-open:rotate-0" />
                {tl("Testo del compito")}
              </summary>
              <div className="mt-3"><TaskContentView task={task} audience="teacher" /></div>
            </details>
          </>
        )}
      </div>

      <DueDateDialog open={dueOpen} task={task} saving={update.isPending} onClose={() => setDueOpen(false)}
        onSave={due => update.mutate({ due_at: due })} />
    </section>
  )
}

function DueDateDialog({ open, task, saving, onClose, onSave }: { open: boolean; task: TaskData; saving: boolean; onClose: () => void; onSave: (due: string | null) => void }) {
  const [value, setValue] = useState(() => toDateTimeLocalValue(task.due_at))
  useEffect(() => { if (open) setValue(toDateTimeLocalValue(task.due_at)) }, [open, task.due_at])
  return (
    <Dialog open={open} onOpenChange={next => { if (!next) onClose() }}>
      <DialogContent size="sm" surface="base">
        <DialogHeader>
          <DialogTitle>{tl("Scadenza")}</DialogTitle>
          <DialogDescription>{tl("Gli studenti vedono la nuova scadenza subito. Lascia vuoto per nessuna scadenza.")}</DialogDescription>
        </DialogHeader>
        <Input type="datetime-local" value={value} onChange={event => setValue(event.target.value)} aria-label={tl("Scadenza")} />
        <DialogFooter>
          <Button tone="neutral" surface="ghost" onClick={onClose}>{tl("Annulla")}</Button>
          <Button tone="accent" surface="solid" disabled={saving} onClick={() => onSave(value ? new Date(value).toISOString() : null)}>{tl("Salva")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

// ─── Overview numbers ───────────────────────────────────────────────────────

function Overview({ task, results }: { task: TaskData; results: TaskResults }) {
  const { students, submitted } = results.totals
  const pcts = results.rows.map(row => scorePercent(row.score)).filter((value): value is number => value != null)
  const average = pcts.length ? Math.round(pcts.reduce((a, b) => a + b, 0) / pcts.length) : null
  const tiles = [
    { label: tl("Consegne"), value: `${submitted}/${students}`, bar: students ? submitted / students * 100 : 0 },
    { label: tl("Da consegnare"), value: String(Math.max(0, students - submitted)), bar: students ? (students - submitted) / students * 100 : 0, tone: 'attention' as const },
    ...(task.task_type === 'quiz' && average != null ? [{ label: tl("Risposte corrette in media"), value: `${average}%`, bar: average, tone: 'score' as const }] : []),
  ]
  return (
    <div className="ds-well grid gap-2 sm:grid-cols-3">
      {tiles.map(tile => (
        <div key={tile.label} className="ds-well-tile space-y-2 rounded-[var(--card-radius)] p-4">
          <p className="text-xs text-[var(--text-secondary)]">{tile.label}</p>
          <p className="text-2xl font-semibold tabular-nums text-[var(--text-primary)]">{tile.value}</p>
          {tile.bar !== undefined && <Bar percent={tile.bar} tone={'tone' in tile ? tile.tone : undefined} />}
        </div>
      ))}
    </div>
  )
}

// ─── Aggregated AI analysis, kept current as submissions arrive ─────────────

const AUTO_REFRESH_MS = 120000 // during a lesson submissions keep arriving: at most one automatic analysis every 2 minutes

function Insights({ task, sessionId, submitted }: { task: TaskData; sessionId: string; submitted: number }) {
  const queryClient = useQueryClient()
  const key = ['task-insights', sessionId, task.id]
  const { data } = useQuery<TaskInsights>({
    queryKey: key,
    queryFn: async () => (await teacherApi.getTaskInsights(sessionId, task.id)).data,
    refetchInterval: 30000,
  })
  const analyze = useMutation({
    mutationFn: async () => (await teacherApi.analyzeTask(sessionId, task.id)).data as TaskAnalysisData,
    onSuccess: analysis => queryClient.setQueryData<TaskInsights>(key, { analysis, submission_count: analysis.submission_count, stale: false }),
  })
  const lastRun = useRef(0)
  const timer = useRef<number | null>(null)

  const { mutate: runAnalysis, isPending: analyzing, isError: failed } = analyze

  // Dynamic: the analysis follows the submissions on its own. First run at once, later ones throttled.
  useEffect(() => {
    if (!data || !data.stale || data.submission_count === 0 || analyzing || failed) return
    const wait = data.analysis ? Math.max(0, lastRun.current + AUTO_REFRESH_MS - Date.now()) : 0
    timer.current = window.setTimeout(() => { lastRun.current = Date.now(); runAnalysis() }, wait)
    return () => { if (timer.current) window.clearTimeout(timer.current) }
  }, [data, analyzing, failed, runAnalysis])

  const analysis = data?.analysis
  const updating = analyzing || (data?.stale && !failed && submitted > 0)
  const flags = (analysis?.student_flags ?? []).flatMap(group => group.flags.map((flag, index) => ({ ...flag, name: group.student_nickname, key: `${group.student_id}:${index}` })))

  return (
    <section>
      <SectionTitle aside={analysis ? (analyzing ? tl("aggiornamento in corso…") : updating ? tl("nuove consegne: si aggiorna a breve") : tl("su {0} consegne · {1}", analysis.submission_count, dateTime(analysis.generated_at))) : undefined}>
        <span className="inline-flex items-center gap-2"><Sparkles className="h-4 w-4 text-[var(--logo-violet-strong)]" />{tl("Analisi della classe")}</span>
      </SectionTitle>
      <div className="ds-well">
        <div className="ds-well-tile space-y-5 rounded-[var(--card-radius)] p-5">
          {submitted === 0 ? (
            <p className="text-sm text-[var(--text-secondary)]">{tl("L'analisi compare da sola con le prime consegne e si aggiorna quando ne arrivano altre.")}</p>
          ) : analyze.isError && !analysis ? (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm text-[var(--text-secondary)]">{tl("Analisi non disponibile: controlla i crediti AI e riprova.")}</p>
              <Button size="sm" tone="neutral" surface="soft" onClick={() => { analyze.reset(); analyze.mutate() }}>{tl("Riprova")}</Button>
            </div>
          ) : !analysis ? (
            <div className="space-y-2" aria-busy="true">
              <p className="text-sm text-[var(--text-secondary)]">{tl("Leggo {0} consegne…", submitted)}</p>
              <div className="h-3 w-3/4 animate-pulse rounded-full bg-[var(--surface-muted)]" />
              <div className="h-3 w-1/2 animate-pulse rounded-full bg-[var(--surface-muted)]" />
            </div>
          ) : (
            <>
              <div className="space-y-2">
                {analysis.headline && <p className="text-base font-semibold leading-snug text-[var(--text-primary)]">{analysis.headline}</p>}
                <p className="text-sm leading-6 text-[var(--text-primary)]">{analysis.overview.summary}</p>
              </div>
              <div className="grid gap-5 md:grid-cols-3">
                <InsightList title={tl("Cosa hanno capito")} items={analysis.overview.strengths} />
                <InsightList title={tl("Dove sbagliano")} items={analysis.overview.gaps} />
                <InsightList title={tl("Alla prossima lezione")} items={analysis.overview.suggestions} />
              </div>
              {flags.length > 0 && (
                <div>
                  <p className="mb-2 text-xs font-semibold text-[var(--text-secondary)]">{tl("Da guardare da vicino")}</p>
                  <ul className="space-y-2">
                    {flags.map(flag => (
                      <li key={flag.key} className="text-sm leading-6 text-[var(--text-primary)]">
                        <span className="font-semibold">{flag.name}</span>
                        <span className="text-[var(--text-secondary)]"> · {FORMATIVE_FLAG_LABEL[flag.type]}</span>
                        {flag.reason && <span>: {flag.reason}</span>}
                        {flag.evidence && <span className="text-[var(--text-secondary)]"> «{flag.evidence}»</span>}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <p className="text-xs text-[var(--text-secondary)]">{tl("Generata dall'AI sulle risposte: verifica prima di usarla. Non assegna voti.")}</p>
            </>
          )}
        </div>
      </div>
    </section>
  )
}

function InsightList({ title, items }: { title: string; items: string[] }) {
  return (
    <div>
      <p className="mb-2 text-xs font-semibold text-[var(--text-secondary)]">{title}</p>
      {items.length ? (
        <ul className="space-y-2 text-sm leading-6 text-[var(--text-primary)]">{items.map((item, index) => <li key={index}>{item}</li>)}</ul>
      ) : <p className="text-sm text-[var(--text-secondary)]">{tl("Niente da segnalare.")}</p>}
    </div>
  )
}

// ─── Per-question results ───────────────────────────────────────────────────

function QuestionsSection({ results }: { results: TaskResults }) {
  return (
    <section>
      <SectionTitle>{tl("Domanda per domanda")}</SectionTitle>
      <ol className="ds-well space-y-2">
        {results.questions.map((question, i) => {
          const stats = results.question_stats[i]
          const { text } = splitPoints(question.text)
          let detail: React.ReactNode = null
          if (question.type === 'mcq' && stats.distribution) {
            const wrong = stats.distribution
              .map((count, option) => ({ count, option }))
              .filter(item => item.option !== question.correct_index && item.count > 0)
              .sort((a, b) => b.count - a.count)[0]
            detail = (
              <>
                {stats.correct_percent != null && <Bar percent={stats.correct_percent} tone="score" />}
                <p className="text-xs text-[var(--text-secondary)]">
                  {stats.correct_percent != null ? tl("{0}% corrette", stats.correct_percent) : tl("{0} risposte", stats.answered)}
                  {wrong && <> · {tl("errore più scelto")}: «{question.options[wrong.option]}» ({wrong.count})</>}
                </p>
              </>
            )
          } else if (question.type === 'scale') {
            detail = <p className="text-xs text-[var(--text-secondary)]">{tl("Media {0} su una scala {1}–{2}", stats.average ?? '—', question.min, question.max)}</p>
          } else {
            detail = <p className="text-xs text-[var(--text-secondary)]">{tl("{0} risposte aperte: le trovi nelle consegne e nell'analisi.", stats.answered)}</p>
          }
          return (
            <li key={question.index} className="ds-well-tile space-y-2 rounded-[var(--card-radius)] p-4">
              <p className="text-sm text-[var(--text-primary)]"><span className="font-semibold">D{question.index + 1}.</span> {text}</p>
              {detail}
            </li>
          )
        })}
      </ol>
    </section>
  )
}

// ─── Submissions: who handed in (open to read) and who did not ──────────────

function Submissions({ task, sessionId, results }: { task: TaskData; sessionId: string; results: TaskResults }) {
  const [openId, setOpenId] = useState<string | null>(null)
  const [showMissing, setShowMissing] = useState(false)
  const handed = results.rows.filter(row => row.submitted).sort((a, b) => new Date(b.submitted_at || 0).getTime() - new Date(a.submitted_at || 0).getTime())
  const missing = results.rows.filter(row => !row.submitted)

  return (
    <section>
      <SectionTitle aside={tl("{0} di {1}", handed.length, results.totals.students)}>{tl("Consegne")}</SectionTitle>
      {handed.length === 0 ? (
        <p className="text-sm text-[var(--text-secondary)]">{tl("Nessuna consegna finora.")}</p>
      ) : (
        <div className="ds-well space-y-2">
          {handed.map(row => {
            const open = openId === row.student_id
            const pct = scorePercent(row.score)
            return (
              <div key={row.student_id} className="ds-well-tile overflow-hidden rounded-[var(--card-radius)]">
                <button
                  type="button"
                  onClick={() => setOpenId(open ? null : row.student_id)}
                  aria-expanded={open}
                  className="flex w-full items-center gap-3 px-4 py-3 text-left outline-none hover:bg-[var(--ds-control-hover)] focus-visible:shadow-[var(--ds-shadow-focus)]"
                >
                  <span className="min-w-0 flex-1 truncate text-sm font-semibold text-[var(--text-primary)]">{row.student_nickname}</span>
                  {task.task_type === 'quiz' && row.score && (
                    <StatusPill tone={pct == null ? 'idle' : pct >= 70 ? 'done' : pct >= 40 ? 'attention' : 'late'}>
                      {row.score.split('+')[0].trim()}{pct != null ? ` · ${pct}%` : ''}
                    </StatusPill>
                  )}
                  <span className="hidden w-28 text-right text-xs text-[var(--text-secondary)] sm:block">{dateTime(row.submitted_at)}</span>
                  <ChevronDown className={`h-4 w-4 text-[var(--text-secondary)] transition-transform ${open ? 'rotate-180' : ''}`} />
                </button>
                {open && <SubmissionDetail task={task} sessionId={sessionId} row={row} results={results} />}
              </div>
            )
          })}
        </div>
      )}
      {missing.length > 0 && (
        <div className="mt-3">
          <button type="button" onClick={() => setShowMissing(value => !value)} className="inline-flex items-center gap-1.5 text-sm text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
            <ChevronDown className={`h-4 w-4 transition-transform ${showMissing ? '' : '-rotate-90'}`} />
            {tl("Non hanno ancora consegnato: {0}", missing.length)}
          </button>
          {showMissing && (
            <p className="mt-2 text-sm leading-7 text-[var(--text-primary)]">{missing.map(row => row.student_nickname).join(' · ')}</p>
          )}
        </div>
      )}
    </section>
  )
}

function SubmissionDetail({ task, sessionId, row, results }: { task: TaskData; sessionId: string; row: ResultRow; results: TaskResults }) {
  const { data: submissions } = useQuery<SubmissionData[]>({
    queryKey: ['task-submissions', sessionId, task.id],
    queryFn: async () => (await teacherApi.getTaskSubmissions(sessionId, task.id)).data,
    enabled: !results.questions.length,
  })
  const submission = submissions?.find(item => item.id === row.submission_id)

  if (results.questions.length) {
    return (
      <ol className="space-y-3 px-4 pb-4">
        {results.questions.map(question => {
          const cell = row.answers[question.index]
          return (
            <li key={question.index} className="grid grid-cols-[2rem_minmax(0,1fr)_1.25rem] gap-2 text-sm">
              <span className="text-[var(--text-secondary)]">D{question.index + 1}</span>
              <span className="min-w-0">
                <span className="block text-[var(--text-secondary)]">{splitPoints(question.text).text}</span>
                <span className="mt-0.5 block whitespace-pre-wrap text-[var(--text-primary)]">{cell?.answered ? cell.display : tl("Nessuna risposta")}</span>
                {cell?.correct === false && question.correct_index != null && (
                  <span className="mt-0.5 block text-xs text-[var(--text-secondary)]">{tl("Corretta")}: {question.options[question.correct_index]}</span>
                )}
              </span>
              <span className="pt-0.5" aria-label={cell?.correct === true ? tl("Corretta") : cell?.correct === false ? tl("Errata") : undefined}>
                {cell?.correct === true ? <Check className="h-4 w-4 text-[var(--logo-blue-strong)]" />
                  : cell?.correct === false ? <X className="h-4 w-4 text-[var(--logo-pink)]" /> : null}
              </span>
            </li>
          )
        })}
      </ol>
    )
  }

  if (task.task_type === 'writing') return <WritingSubmissionDetail task={task} sessionId={sessionId} row={row} submission={submission} />

  return (
    <div className="space-y-3 px-4 pb-4">
      <p className="whitespace-pre-wrap text-sm leading-6 text-[var(--text-primary)]">
        {(submission ? submissionText(submission) : row.text) || tl("Risposta vuota.")}
      </p>
      {submission && task.task_type === 'exercise' && <ExerciseCorrectionPanel submission={submission} taskId={task.id} sessionId={sessionId} />}
    </div>
  )
}

/** A tema handed in from Scrittura autenticata: sealed text, words against the limit, the writing metrics. */
function WritingSubmissionDetail({ task, sessionId, row, submission }: { task: TaskData; sessionId: string; row: ResultRow; submission?: SubmissionData }) {
  const [metricsOpen, setMetricsOpen] = useState(false)
  const meta = useMemo(() => {
    try { return JSON.parse(submission?.content_json || '{}') as { draft_id?: string; seal_code?: string; words?: number } } catch { return {} }
  }, [submission?.content_json])
  const { limit } = readWritingTask(task.content_json, task.description)
  const words = typeof meta.words === 'number' ? meta.words : null
  const state = words != null && limit ? wordCountState(words, limit) : null
  return (
    <div className="space-y-3 px-4 pb-4">
      <p className="flex flex-wrap items-center gap-2 text-xs text-[var(--text-secondary)]">
        {words != null && <span>{tl("{0} parole", words)}{limit ? ` · ${wordLimitLabel(limit)}` : ''}</span>}
        {state === 'over' && <StatusPill tone="late">{tl("Oltre il limite")}</StatusPill>}
        {state === 'under' && <StatusPill tone="attention">{tl("Sotto il minimo")}</StatusPill>}
        {meta.seal_code && <span>· {tl("sigillo {0}", meta.seal_code)}</span>}
      </p>
      <p className="whitespace-pre-wrap text-sm leading-6 text-[var(--text-primary)]">
        {(submission ? submission.content : row.text) || tl("Risposta vuota.")}
      </p>
      {meta.draft_id && (
        <Button size="sm" tone="neutral" surface="soft" onClick={() => setMetricsOpen(true)}>{tl("Metriche di scrittura")}</Button>
      )}
      {metricsOpen && meta.draft_id && <DraftDialog sessionId={sessionId} draftId={meta.draft_id} onClose={() => setMetricsOpen(false)} />}
    </div>
  )
}
