import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import rehypeKatex from 'rehype-katex'
import 'katex/dist/katex.min.css'
import { studentApi } from '@/lib/api'
import { useToast } from '@/components/ui/use-toast'
import { Button, CONTENT_KIND_LABEL, ProgressBar, SearchPill, SegmentedControl, StatusPill, Textarea, contentKindOf, type StatusTone } from '@/design'
import { ContentKindIcon } from '@/components/ContentKindIcon'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/design/primitives/Dialog'
import { ChevronLeft, ChevronRight, LayoutGrid, Lightbulb, List, Loader2, Send, Check } from '@/components/icons'
import { InteractiveHtmlFrame } from '@/components/documents/InteractiveHtmlFrame'
import { markdownCodeComponents } from '@/components/CodeBlock'
import { TrackedCorrectionText } from '@/components/tasks/TrackedCorrectionText'
import { TaskContentView, parseContent, splitPoints, type ReviewAnswer } from '@/components/tasks/TaskContentView'
import { tl } from '@/i18n/tl'

// ─── Data ───────────────────────────────────────────────────────────────────

interface QuizQuestion {
  question: string
  type?: 'mcq' | 'open' | 'scale'
  options: string[]
  min?: number
  max?: number
  minLabel?: string
  maxLabel?: string
}

type QuizAnswer = number | string
const isOpen = (q: QuizQuestion) => q.type === 'open'
const isScale = (q: QuizQuestion) => q.type === 'scale'
const answered = (q: QuizQuestion, a: QuizAnswer | undefined) => (isOpen(q) ? typeof a === 'string' && a.trim() !== '' : typeof a === 'number')

interface TaskContent {
  questions?: QuizQuestion[]
  text?: string
  hint?: string
  instructions?: string
  examples?: string[]
  title?: string
  description?: string
  response_mode?: 'free_text' | 'inline_blanks'
  htmlContent?: string
  html?: string
}

interface TaskData {
  id: string
  title: string
  description: string | null
  task_type: string
  due_at: string | null
  points: string | null
  content_json: string | null
  created_at: string
  author_name?: string
  uda_folder?: string
  submission: {
    id: string
    content: string
    content_json?: string
    submitted_at: string
    score: string | null
    correction?: {
      kind: 'exercise_inline'
      status: 'pending' | 'read'
      original_content: string
      suggested_content: string
      updated_at: string
      read_at?: string | null
    } | null
  } | null
}

interface Draft { response?: string; exerciseResponse?: string; quizAnswers?: Record<number, QuizAnswer>; quizIndex?: number; updatedAt: string }

const draftKey = (studentId: string, taskId: string) => `student-task-draft:${studentId}:${taskId}`
const hasDraftContent = (d: Draft) => Boolean(d.response?.trim() || d.exerciseResponse?.trim() || Object.keys(d.quizAnswers || {}).length)
function loadDraft(studentId: string, taskId: string): Draft | null {
  try { const raw = localStorage.getItem(draftKey(studentId, taskId)); return raw ? JSON.parse(raw) as Draft : null } catch { return null }
}
function saveDraft(studentId: string, taskId: string, draft: Draft) {
  try {
    if (hasDraftContent(draft)) localStorage.setItem(draftKey(studentId, taskId), JSON.stringify(draft))
    else localStorage.removeItem(draftKey(studentId, taskId))
  } catch { /* storage unavailable: the draft lives only in this window */ }
}

// Written answers are typed, not pasted (same rule as before the redesign).
const blockPaste = (event: React.ClipboardEvent) => event.preventDefault()

const TYPE_LABEL: Record<string, string> = {
  quiz: tl("Quiz"), exercise: tl("Esercizio"), lesson: tl("Documento"), presentation: tl("Presentazione"),
  discussion: tl("Discussione"), reading: tl("Lettura"), project: tl("Progetto"), writing: tl("Tema"),
}

/** Label on cards and rows: the content kind, except a «Tema» that keeps its own name. */
const kindLabel = (task: TaskData) => (task.task_type === 'writing' ? tl("Tema") : CONTENT_KIND_LABEL[contentKindOf(task.task_type)])

/** Documents, presentations and temi open in the Documents editor (a tema in Scrittura autenticata). */
const opensInEditor = (task: TaskData) => ['lesson', 'presentation', 'writing'].includes(task.task_type)

const shortDate = (value: string) => new Date(value).toLocaleString('it-IT', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

function dueText(due: string | null): { text: string; soon: boolean } | null {
  if (!due) return null
  const ms = new Date(due).getTime() - Date.now()
  if (ms < 0) return { text: tl("scaduto il {0}", shortDate(due)), soon: true }
  const hours = ms / 36e5
  return { text: hours < 48 ? tl("scade {0}", shortDate(due)) : tl("entro il {0}", shortDate(due)), soon: hours < 48 }
}

function quizOutcome(score: string | null): { correct: number; total: number } | null {
  const parts = score?.split('+')[0].trim().split('/')
  if (!parts || parts.length !== 2 || !parts.every(p => /^\d+$/.test(p.trim()))) return null
  return { correct: Number(parts[0]), total: Number(parts[1]) }
}

/** One coloured status per task: late red, due soon amber, started blue, to do grey, handed in green. */
function taskStatus(task: TaskData, hasDraft: boolean): { tone: StatusTone; label: string; detail: string } {
  if (task.submission) {
    if (task.submission.correction?.status === 'pending') return { tone: 'attention', label: tl("Correzione da leggere"), detail: tl("consegnato") }
    const outcome = task.task_type === 'quiz' ? quizOutcome(task.submission.score) : null
    return { tone: 'done', label: outcome ? tl("{0}/{1} corrette", outcome.correct, outcome.total) : tl("Consegnato"), detail: shortDate(task.submission.submitted_at) }
  }
  const due = dueText(task.due_at)
  const overdue = !!task.due_at && new Date(task.due_at).getTime() < Date.now()
  if (overdue) return { tone: 'late', label: tl("Scaduto"), detail: due?.text || '' }
  if (due?.soon) return { tone: 'attention', label: tl("In scadenza"), detail: due.text }
  if (hasDraft) return { tone: 'progress', label: tl("Iniziato"), detail: due?.text || tl("senza scadenza") }
  return { tone: 'idle', label: tl("Da fare"), detail: due?.text || tl("senza scadenza") }
}

/** How far the student is: 100 when handed in; for a started quiz the share of answered questions; a started text ~ half. */
function taskProgress(task: TaskData, studentId: string): number {
  if (task.submission) return 100
  const draft = loadDraft(studentId, task.id)
  if (!draft || !hasDraftContent(draft)) return 0
  const questions = (parseContent(task.content_json) as TaskContent | null)?.questions
  if (task.task_type === 'quiz' && questions?.length) {
    const done = questions.filter((q, i) => answered(q, draft.quizAnswers?.[i])).length
    return Math.round(done / questions.length * 100)
  }
  return 50
}

type ViewMode = 'grid' | 'list'
const VIEW_KEY = 'student_tasks_view'

// ─── Module ─────────────────────────────────────────────────────────────────

export default function TasksModule({ openTaskId, studentId = 'anonymous', onOpenDocument, readOnly = false }: {
  openTaskId?: string | null
  studentId?: string
  onOpenDocument?: (taskId: string) => void
  readOnly?: boolean
}) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const { toast } = useToast()
  const [selectedId, setSelectedId] = useState<string | null>(openTaskId || null)
  const [search, setSearch] = useState('')
  const [drafts, setDrafts] = useState<Set<string>>(new Set())
  const [view, setView] = useState<ViewMode>(() => { try { return localStorage.getItem(VIEW_KEY) === 'list' ? 'list' : 'grid' } catch { return 'grid' } })
  useEffect(() => { try { localStorage.setItem(VIEW_KEY, view) } catch { /* ignore */ } }, [view])

  const { data: tasks, isLoading, refetch } = useQuery<TaskData[]>({
    queryKey: ['student-tasks'],
    queryFn: async () => (await studentApi.getTasks()).data,
  })

  useEffect(() => {
    if (!tasks) return
    setDrafts(new Set(tasks.filter(task => { const d = loadDraft(studentId, task.id); return !task.submission && d && hasDraftContent(d) }).map(task => task.id)))
  }, [studentId, tasks])

  const onDraftChange = useCallback((taskId: string, has: boolean) => {
    setDrafts(current => { const next = new Set(current); if (has) next.add(taskId); else next.delete(taskId); return next })
  }, [])

  useEffect(() => {
    const onCorrection = (event: Event) => {
      const detail = (event as CustomEvent<{ task_id?: string }>).detail
      queryClient.invalidateQueries({ queryKey: ['student-tasks'] })
      if (detail?.task_id) setSelectedId(detail.task_id)
      toast({ title: tl("Il docente ha corretto un tuo esercizio"), description: tl("Apri il compito per vedere le modifiche.") })
    }
    window.addEventListener('student-task-correction', onCorrection)
    return () => window.removeEventListener('student-task-correction', onCorrection)
  }, [queryClient, toast])

  useEffect(() => { if (openTaskId) setSelectedId(openTaskId) }, [openTaskId])
  useEffect(() => {
    if (selectedId && !isLoading && tasks && !tasks.find(task => task.id === selectedId)) refetch()
  }, [selectedId, tasks, isLoading, refetch])

  const selected = useMemo(() => tasks?.find(task => task.id === selectedId), [tasks, selectedId])

  const { todo, done } = useMemo(() => {
    const terms = search.toLowerCase().split(/\s+/).filter(Boolean)
    const visible = (tasks || []).filter(task => terms.every(term => `${task.title} ${TYPE_LABEL[task.task_type] || ''}`.toLowerCase().includes(term)))
    const dueTime = (task: TaskData) => (task.due_at ? new Date(task.due_at).getTime() : Number.POSITIVE_INFINITY)
    return {
      todo: visible.filter(task => !task.submission).sort((a, b) => dueTime(a) - dueTime(b) || Number(drafts.has(b.id)) - Number(drafts.has(a.id))),
      done: visible.filter(task => task.submission).sort((a, b) => new Date(b.submission!.submitted_at).getTime() - new Date(a.submission!.submitted_at).getTime()),
    }
  }, [tasks, search, drafts])

  // Recomputed when drafts change (answers saved while a task is open).
  const progress = useMemo(() => new Map((tasks || []).map(task => [task.id, taskProgress(task, studentId)])), [tasks, studentId, drafts, selectedId])

  const open = (task: TaskData) => {
    if (opensInEditor(task) && onOpenDocument && !readOnly) onOpenDocument(task.id)
    else setSelectedId(task.id)
  }

  // A notification that opens a tema goes straight to its editor too.
  useEffect(() => {
    if (selected?.task_type === 'writing' && onOpenDocument && !readOnly) {
      setSelectedId(null)
      onOpenDocument(selected.id)
    }
  }, [selected, onOpenDocument, readOnly])

  if (isLoading) {
    return <div className="flex h-full items-center justify-center p-12"><Loader2 className="h-6 w-6 animate-spin text-[var(--text-secondary)]" /></div>
  }

  const total = tasks?.length ?? 0
  return (
    <div className="h-full overflow-y-auto px-4 pb-24 pt-6 md:px-6 md:pb-10">
      <div className={`mx-auto w-full space-y-8 ${view === 'grid' ? 'max-w-6xl' : 'max-w-3xl'}`}>
        <header className="space-y-4">
          <div>
            <h2 className="text-2xl font-semibold text-[var(--text-primary)]">{t('tasks.title')}</h2>
            <p className="mt-1 text-sm text-[var(--text-secondary)]">
              {total === 0 ? t('tasks.empty_body')
                : readOnly ? tl("Consulta attività e istruzioni in sola lettura.")
                : todo.length ? tl("{0} da fare · {1} consegnati", todo.length, done.length) : tl("Hai consegnato tutto.")}
            </p>
          </div>
          {total > 0 && !readOnly && (
            <ProgressBar value={((tasks || []).filter(task => task.submission).length / total) * 100} tone="done" size="md" label={tl("Compiti consegnati")} className="max-w-md" />
          )}
          {total > 0 && (
            <div className="flex flex-wrap items-center gap-3">
              {total > 5 && <SearchPill value={search} placeholder={tl("Cerca compiti...")} onValueChange={setSearch} className="min-w-0 max-w-md flex-1" />}
              <SegmentedControl<ViewMode> label={tl("Vista")} value={view} onChange={setView} density="compact" className="ml-auto"
                options={[{ value: 'grid', label: '', icon: <LayoutGrid className="h-4 w-4" />, title: tl("Card") }, { value: 'list', label: '', icon: <List className="h-4 w-4" />, title: tl("Lista") }]} />
            </div>
          )}
        </header>

        {total > 0 && (
          <>
            <TaskGroup title={tl("Da fare")} empty={search ? tl("Nessun compito da fare corrisponde alla ricerca.") : tl("Niente da consegnare.")}
              tasks={todo} drafts={drafts} progress={progress} view={view} onOpen={open} />
            {done.length > 0 && <TaskGroup title={tl("Consegnati")} tasks={done} drafts={drafts} progress={progress} view={view} onOpen={open} />}
          </>
        )}
      </div>

      {selected && (
        <TaskDialog
          key={selected.id}
          task={selected}
          studentId={studentId}
          readOnly={readOnly}
          onClose={() => setSelectedId(null)}
          onChanged={() => queryClient.invalidateQueries({ queryKey: ['student-tasks'] })}
          onDraftChange={onDraftChange}
        />
      )}
    </div>
  )
}

function TaskGroup({ title, tasks, drafts, progress, empty, view, onOpen }: { title: string; tasks: TaskData[]; drafts: Set<string>; progress: Map<string, number>; empty?: string; view: ViewMode; onOpen: (task: TaskData) => void }) {
  return (
    <section>
      <h3 className="mb-3 text-sm font-semibold text-[var(--text-primary)]">{title} <span className="font-normal text-[var(--text-secondary)]">· {tasks.length}</span></h3>
      {tasks.length === 0 ? (
        <p className="text-sm text-[var(--text-secondary)]">{empty}</p>
      ) : view === 'grid' ? (
        <div className="ds-well grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
          {tasks.map(task => <TaskCard key={task.id} task={task} hasDraft={drafts.has(task.id)} progress={progress.get(task.id) ?? 0} onOpen={() => onOpen(task)} />)}
        </div>
      ) : (
        <div className="ds-well space-y-2">
          {tasks.map(task => <TaskRow key={task.id} task={task} hasDraft={drafts.has(task.id)} progress={progress.get(task.id) ?? 0} onOpen={() => onOpen(task)} />)}
        </div>
      )}
    </section>
  )
}

function TaskCard({ task, hasDraft, progress, onOpen }: { task: TaskData; hasDraft: boolean; progress: number; onOpen: () => void }) {
  const kind = contentKindOf(task.task_type)
  const status = taskStatus(task, hasDraft)
  return (
    <button type="button" onClick={onOpen}
      className="ui-card ui-card-interactive flex aspect-square min-h-0 w-full flex-col gap-2 overflow-hidden p-3.5 text-left outline-none focus-visible:shadow-[var(--ds-shadow-focus)]">
      <span className="flex items-start justify-between gap-2">
        <ContentKindIcon kind={kind} />
        <span className="truncate text-[11px] font-semibold" style={{ color: `var(--ds-kind-${kind}-ink)` }}>{kindLabel(task)}</span>
      </span>
      <span className="line-clamp-3 text-sm font-semibold leading-5 text-[var(--text-primary)]">{task.title}</span>
      <span className="mt-auto space-y-2">
        <ProgressBar value={progress} tone="done" size="sm" label={tl("Avanzamento {0}%", progress)} />
        <StatusPill tone={status.tone}>{status.label}</StatusPill>
        {status.detail && <span className="block truncate text-[11px] text-[var(--text-secondary)]">{status.detail}</span>}
      </span>
    </button>
  )
}

function TaskRow({ task, hasDraft, progress, onOpen }: { task: TaskData; hasDraft: boolean; progress: number; onOpen: () => void }) {
  const kind = contentKindOf(task.task_type)
  const status = taskStatus(task, hasDraft)
  return (
    <button type="button" onClick={onOpen}
      className="ui-card ui-card-interactive flex w-full items-center gap-3 p-3.5 text-left outline-none focus-visible:shadow-[var(--ds-shadow-focus)]">
      <ContentKindIcon kind={kind} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-semibold text-[var(--text-primary)]">{task.title}</span>
        <span className="mt-0.5 block truncate text-xs text-[var(--text-secondary)]">
          <span style={{ color: `var(--ds-kind-${kind}-ink)` }} className="font-semibold">{kindLabel(task)}</span>
          {task.uda_folder ? ` · ${task.uda_folder}` : ''}{status.detail ? ` · ${status.detail}` : ''}
        </span>
      </span>
      <ProgressBar value={progress} tone="done" size="sm" className="hidden w-24 sm:block" label={tl("Avanzamento {0}%", progress)} />
      <StatusPill tone={status.tone}>{status.label}</StatusPill>
      <ChevronRight className="hidden h-4 w-4 shrink-0 text-[var(--text-secondary)] sm:block" />
    </button>
  )
}

// ─── One task ───────────────────────────────────────────────────────────────

function TaskDialog({ task, studentId, readOnly, onClose, onChanged, onDraftChange }: {
  task: TaskData
  studentId: string
  readOnly: boolean
  onClose: () => void
  onChanged: () => void
  onDraftChange: (taskId: string, has: boolean) => void
}) {
  const { t } = useTranslation()
  const { toast } = useToast()
  const submitted = !!task.submission
  const content = useMemo(() => parseContent(task.content_json) as TaskContent | null, [task.content_json])
  const [draft, setDraft] = useState<Draft>(() => loadDraft(studentId, task.id) || { updatedAt: new Date().toISOString() })
  const update = useCallback((patch: Partial<Draft>) => setDraft(current => ({ ...current, ...patch, updatedAt: new Date().toISOString() })), [])

  useEffect(() => {
    if (submitted || readOnly) return
    saveDraft(studentId, task.id, draft)
    onDraftChange(task.id, hasDraftContent(draft))
  }, [draft, submitted, readOnly, studentId, task.id, onDraftChange])

  const submit = useMutation({
    mutationFn: ({ text, json }: { text?: string; json?: string }) => studentApi.submitTask(task.id, text, json),
    onSuccess: () => {
      try { localStorage.removeItem(draftKey(studentId, task.id)) } catch { /* ignore */ }
      onDraftChange(task.id, false)
      onChanged()
      toast({ title: t('tasks.submitted_title'), description: t('tasks.submitted_body') })
    },
    onError: (error: any) => toast({
      variant: 'destructive',
      title: t('tasks.submit_error_title'),
      description: error?.response?.status === 409 ? tl("Hai già consegnato questo quiz.") : t('tasks.submit_error_body'),
    }),
  })

  const due = dueText(task.due_at)
  const meta = [TYPE_LABEL[task.task_type] || task.task_type, task.author_name,
    submitted ? tl("consegnato il {0}", shortDate(task.submission!.submitted_at)) : due?.text].filter(Boolean).join(' · ')

  const body = (() => {
    if (task.task_type === 'writing') {
      return (
        <div className="space-y-3">
          <TaskContentView task={task} audience="student" />
          <p className="text-sm text-[var(--text-secondary)]">{tl("Il tema si scrive e si consegna in Documenti, con Scrittura autenticata.")}</p>
        </div>
      )
    }
    if (submitted) return <Review task={task} />
    if (readOnly) return <TaskContentView task={task} audience="student" />
    const intro = task.description ? <Instructions text={task.description} /> : null
    const html = content?.htmlContent || content?.html
    if (task.task_type === 'quiz' && content?.questions?.length) {
      return (
        <div className="space-y-5">
          {intro}
          <Quiz
            questions={content.questions}
            busy={submit.isPending}
            initialAnswers={draft.quizAnswers || {}}
            initialIndex={draft.quizIndex || 0}
            onDraftChange={(quizAnswers, quizIndex) => update({ quizAnswers, quizIndex })}
            onSubmit={answers => submit.mutate({
              text: tl("Quiz consegnato"),
              json: JSON.stringify({
                answers: Object.entries(answers).map(([key, value]) => {
                  const index = Number(key)
                  if (typeof value === 'string') return { questionIndex: index, text: value.trim() }
                  return isScale(content.questions![index]) ? { questionIndex: index, value } : { questionIndex: index, selectedIndex: value }
                }),
              }),
            })}
          />
        </div>
      )
    }
    if (task.task_type === 'exercise') {
      return (
        <div className="space-y-5">
          {intro}
          <Exercise content={content} busy={submit.isPending} response={draft.exerciseResponse || ''}
            onResponseChange={exerciseResponse => update({ exerciseResponse })} onSubmit={text => submit.mutate({ text })} />
        </div>
      )
    }
    return (
      <div className="space-y-5">
        {intro}
        {html && <InteractiveHtmlFrame srcDoc={html} title={task.title} className="h-[60dvh] min-h-80 w-full rounded-[var(--card-radius)] border-0 bg-white" />}
        <Textarea value={draft.response || ''} onChange={event => update({ response: event.target.value })} rows={7} onPaste={blockPaste}
          placeholder={t('tasks.answer_placeholder')} aria-label={tl("La tua risposta")} />
        <div className="flex justify-end">
          <Button tone="accent" surface="solid" disabled={!draft.response?.trim() || submit.isPending} onClick={() => submit.mutate({ text: draft.response || '' })}>
            <Send className="mr-1.5 h-4 w-4" />{submit.isPending ? t('tasks.submitting') : t('tasks.submit_answer')}
          </Button>
        </div>
      </div>
    )
  })()

  return (
    <Dialog open onOpenChange={next => { if (!next && !submit.isPending) onClose() }}>
      <DialogContent size="lg" surface="base" className="!grid max-h-[92dvh] grid-rows-[auto_minmax(0,1fr)] gap-0 overflow-hidden p-0">
        <div className="flex items-start gap-3 px-5 pb-4 pr-14 pt-5 sm:px-6">
          <ContentKindIcon kind={contentKindOf(task.task_type)} />
          <div className="min-w-0 space-y-1">
            <DialogTitle className="text-lg font-semibold leading-snug text-[var(--text-primary)]">{task.title}</DialogTitle>
            <DialogDescription className="text-sm text-[var(--text-secondary)]">{meta}</DialogDescription>
            {!submitted && !readOnly && hasDraftContent(draft) && <p className="text-xs text-[var(--text-secondary)]">{tl("Le risposte restano salvate su questo dispositivo finché non consegni.")}</p>}
          </div>
        </div>
        <div className="min-h-0 overflow-y-auto px-5 pb-6 sm:px-6">{body}</div>
      </DialogContent>
    </Dialog>
  )
}

function Instructions({ text }: { text: string }) {
  return (
    <div className="rounded-[var(--card-radius)] bg-[var(--surface-muted)] p-4">
      <div className="chat-markdown prose prose-sm max-w-none text-[var(--text-primary)]">
        <ReactMarkdown remarkPlugins={[remarkGfm, remarkMath]} rehypePlugins={[rehypeKatex]} components={markdownCodeComponents(false)}>{text}</ReactMarkdown>
      </div>
    </div>
  )
}

function Markdown({ children }: { children: string }) {
  return (
    <div className="chat-markdown prose prose-sm max-w-none text-[var(--text-primary)]">
      <ReactMarkdown remarkPlugins={[remarkGfm, remarkMath]} rehypePlugins={[rehypeKatex]} components={markdownCodeComponents(false)}>{children}</ReactMarkdown>
    </div>
  )
}

// ─── Quiz: one question at a time ───────────────────────────────────────────

function Quiz({ questions, busy, initialAnswers, initialIndex, onDraftChange, onSubmit }: {
  questions: QuizQuestion[]
  busy: boolean
  initialAnswers: Record<number, QuizAnswer>
  initialIndex: number
  onDraftChange: (answers: Record<number, QuizAnswer>, index: number) => void
  onSubmit: (answers: Record<number, QuizAnswer>) => void
}) {
  const [index, setIndex] = useState(Math.min(initialIndex, Math.max(questions.length - 1, 0)))
  const [answers, setAnswers] = useState<Record<number, QuizAnswer>>(initialAnswers)
  const question = questions[index]
  const missing = questions.filter((q, i) => !answered(q, answers[i])).length
  const { points, text } = splitPoints(question.question || '')

  const answer = (value: QuizAnswer) => { const next = { ...answers, [index]: value }; setAnswers(next); onDraftChange(next, index) }
  const go = (next: number) => { setIndex(next); onDraftChange(answers, next) }

  return (
    <div className="space-y-5">
      <ProgressBar value={(questions.length - missing) / questions.length * 100} tone="done" label={tl("Risposte date")} />
      <div className="flex flex-wrap gap-1.5" role="tablist" aria-label={tl("Domande")}>
        {questions.map((q, i) => (
          <button key={i} type="button" role="tab" aria-selected={i === index} onClick={() => go(i)}
            aria-label={tl("Domanda {0}", i + 1)}
            className={`h-8 min-w-8 rounded-full px-2 text-xs font-semibold tabular-nums ${i === index ? 'ds-accent-selected' : answered(q, answers[i]) ? 'bg-[var(--surface-muted)] text-[var(--text-primary)]' : 'text-[var(--text-secondary)] hover:bg-[var(--ds-control-hover)]'}`}>
            {i + 1}
          </button>
        ))}
      </div>

      <div className="space-y-4">
        <p className="text-xs text-[var(--text-secondary)]">{tl("Domanda {0} di {1}", index + 1, questions.length)}{points ? ` · ${points}` : ''}</p>
        <div className="text-base font-medium"><Markdown>{text}</Markdown></div>

        {isOpen(question) ? (
          <Textarea value={typeof answers[index] === 'string' ? answers[index] as string : ''} onChange={event => answer(event.target.value)}
            rows={5} placeholder={tl("Scrivi qui la tua risposta…")} aria-label={tl("Risposta alla domanda {0}", index + 1)} />
        ) : isScale(question) ? (
          <ScaleInput question={question} value={typeof answers[index] === 'number' ? answers[index] as number : undefined} onChange={answer} />
        ) : (
          <div className="space-y-2" role="radiogroup" aria-label={tl("Risposte possibili")}>
            {(question.options || []).map((option, optionIndex) => {
              const selected = answers[index] === optionIndex
              return (
                <button key={optionIndex} type="button" role="radio" aria-checked={selected} onClick={() => answer(optionIndex)}
                  className={`flex w-full items-start gap-3 rounded-[var(--control-radius)] px-4 py-3 text-left text-sm ${selected ? 'ds-accent-selected' : 'ds-control hover:bg-[var(--ds-control-hover)]'}`}>
                  <span className="mt-px w-4 shrink-0 font-semibold">{String.fromCharCode(65 + optionIndex)}</span>
                  <span className="min-w-0 flex-1"><Markdown>{option}</Markdown></span>
                  {selected && <Check className="mt-0.5 h-4 w-4 shrink-0" />}
                </button>
              )
            })}
          </div>
        )}
      </div>

      <div className="flex items-center justify-between gap-3 pt-2">
        <Button tone="neutral" surface="ghost" disabled={index === 0} onClick={() => go(index - 1)}>
          <ChevronLeft className="mr-1 h-4 w-4" />{tl("Indietro")}
        </Button>
        {index < questions.length - 1 ? (
          <Button tone="neutral" surface="soft" onClick={() => go(index + 1)}>{tl("Avanti")}<ChevronRight className="ml-1 h-4 w-4" /></Button>
        ) : (
          <Button tone="accent" surface="solid" disabled={missing > 0 || busy} onClick={() => onSubmit(answers)}
            title={missing ? tl("Mancano {0} risposte", missing) : undefined}>
            <Send className="mr-1.5 h-4 w-4" />{busy ? tl("Invio…") : missing ? tl("Mancano {0} risposte", missing) : tl("Consegna il quiz")}
          </Button>
        )}
      </div>
    </div>
  )
}

function ScaleInput({ question, value, onChange }: { question: QuizQuestion; value: number | undefined; onChange: (value: number) => void }) {
  const min = question.min ?? 1
  const max = question.max ?? 5
  return (
    <div className="space-y-3 rounded-[var(--card-radius)] bg-[var(--surface-muted)] p-4">
      <p className="text-center text-3xl font-semibold tabular-nums text-[var(--text-primary)]">{value ?? '–'}</p>
      <input type="range" min={min} max={max} step={1} value={value ?? Math.round((min + max) / 2)}
        onChange={event => onChange(Number(event.target.value))}
        onPointerUp={event => { if (value === undefined) onChange(Number((event.target as HTMLInputElement).value)) }}
        className="w-full" aria-label={question.question} />
      <div className="flex justify-between text-xs text-[var(--text-secondary)]">
        <span>{min}{question.minLabel ? ` · ${question.minLabel}` : ''}</span>
        <span>{question.maxLabel ? `${question.maxLabel} · ` : ''}{max}</span>
      </div>
    </div>
  )
}

// ─── Exercise (free text or fill-in blanks) ─────────────────────────────────

function Exercise({ content, busy, response, onResponseChange, onSubmit }: {
  content: TaskContent | null
  busy: boolean
  response: string
  onResponseChange: (value: string) => void
  onSubmit: (text: string) => void
}) {
  const text = content?.instructions || content?.text || ''
  const examples = Array.isArray(content?.examples) ? content!.examples.filter(Boolean) : []
  const blankPattern = /\[([^\]]*)\]\(#blank-([^)]+)\)/g
  const blankIds = Array.from(text.matchAll(blankPattern), match => match[2])
  const inline = content?.response_mode === 'inline_blanks' && blankIds.length > 0
  const [blanks, setBlanks] = useState<Record<string, string>>(() => {
    try { const parsed = JSON.parse(response); return parsed?.kind === 'inline_blanks_v1' ? parsed.answers || {} : {} } catch { return {} }
  })
  const setBlank = (id: string, value: string) => {
    const next = { ...blanks, [id]: value }
    setBlanks(next)
    onResponseChange(JSON.stringify({ kind: 'inline_blanks_v1', answers: next }))
  }
  const filled = () => text.replace(blankPattern, (_m, label: string, id: string) => blanks[id]?.trim() || label || '________')
  const ready = inline ? blankIds.every(id => blanks[id]?.trim()) : !!response.trim()
  const components = {
    ...markdownCodeComponents(false),
    a: ({ href, children }: { href?: string; children?: React.ReactNode }) => {
      if (!href?.startsWith('#blank-')) return <a href={href}>{children}</a>
      const id = href.slice('#blank-'.length)
      return <input type="text" value={blanks[id] || ''} onChange={event => setBlank(id, event.target.value)} onPaste={blockPaste} placeholder={String(children || '________')}
        aria-label={tl("Parola mancante {0}", id)} className="ds-field mx-1 inline-block w-36 rounded-[var(--control-radius)] px-2 py-0.5 text-center text-sm" />
    },
  }

  return (
    <div className="space-y-5">
      {text && (
        <div className="rounded-[var(--card-radius)] bg-[var(--surface-muted)] p-4">
          {content?.title && <p className="mb-2 font-semibold text-[var(--text-primary)]">{content.title}</p>}
          <div className="chat-markdown prose prose-sm max-w-none text-[var(--text-primary)]">
            <ReactMarkdown remarkPlugins={[remarkGfm, remarkMath]} rehypePlugins={[rehypeKatex]} components={components}>{text}</ReactMarkdown>
          </div>
          {examples.length > 0 && (
            <div className="mt-3">
              <p className="mb-1 text-xs font-semibold text-[var(--text-secondary)]">{tl("Esempi")}</p>
              <ul className="list-disc space-y-1 pl-5 text-sm">{examples.map((example, i) => <li key={i}><Markdown>{example}</Markdown></li>)}</ul>
            </div>
          )}
          {content?.hint && <p className="mt-3 flex items-start gap-2 text-sm text-[var(--text-secondary)]"><Lightbulb className="mt-0.5 h-4 w-4 shrink-0" />{content.hint}</p>}
        </div>
      )}
      {!inline && (
        <Textarea value={response} onChange={event => onResponseChange(event.target.value)} rows={7} onPaste={blockPaste}
          placeholder={tl("Scrivi qui la tua risposta…")} aria-label={tl("La tua risposta")} />
      )}
      <div className="flex justify-end">
        <Button tone="accent" surface="solid" disabled={!ready || busy} onClick={() => onSubmit(inline ? filled() : response)}>
          <Send className="mr-1.5 h-4 w-4" />{busy ? tl("Invio…") : tl("Consegna")}
        </Button>
      </div>
    </div>
  )
}

// ─── After submission ───────────────────────────────────────────────────────

function Review({ task }: { task: TaskData }) {
  const queryClient = useQueryClient()
  const { toast } = useToast()
  const submission = task.submission!
  const correction = submission.correction?.kind === 'exercise_inline' ? submission.correction : null
  const outcome = task.task_type === 'quiz' ? quizOutcome(submission.score) : null
  const acknowledge = useMutation({
    mutationFn: () => studentApi.acknowledgeTaskCorrection(task.id),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['student-tasks'] }); toast({ title: tl("Il docente vedrà che hai letto la correzione.") }) },
    onError: () => toast({ title: tl("Conferma non inviata, riprova."), variant: 'destructive' }),
  })

  const answers = useMemo(() => {
    const data = parseContent(submission.content_json)
    const out: Record<number, ReviewAnswer> = {}
    for (const item of Array.isArray(data?.answers) ? data!.answers : []) {
      const index = Number(item?.questionIndex)
      if (Number.isFinite(index)) out[index] = { selectedIndex: item.selectedIndex, text: item.text, value: item.value }
    }
    return out
  }, [submission.content_json])

  if (task.task_type === 'quiz') {
    return (
      <div className="space-y-5">
        <div className="rounded-[var(--card-radius)] bg-[var(--surface-muted)] p-4">
          <p className="text-base font-semibold text-[var(--text-primary)]">
            {outcome ? tl("{0} risposte corrette su {1}", outcome.correct, outcome.total) : tl("Quiz consegnato")}
          </p>
          {outcome && outcome.total > 0 && <ProgressBar value={outcome.correct / outcome.total * 100} tone="score" size="md" className="mt-3" label={tl("Risposte corrette")} />}
          <p className="mt-1 text-sm text-[var(--text-secondary)]">{tl("Qui sotto trovi le tue risposte con quelle corrette e la spiegazione. Le risposte aperte le valuta il docente.")}</p>
        </div>
        <TaskContentView task={{ ...task, description: null }} audience="student" answers={answers} />
      </div>
    )
  }

  return (
    <div className="space-y-5">
      <div>
        <p className="mb-2 text-xs font-semibold text-[var(--text-secondary)]">{tl("La tua consegna")}</p>
        <p className="whitespace-pre-wrap rounded-[var(--card-radius)] bg-[var(--surface-muted)] p-4 text-sm leading-6 text-[var(--text-primary)]">{submission.content || tl("Consegna vuota.")}</p>
      </div>
      {correction && (
        <div>
          <p className="mb-2 text-xs font-semibold text-[var(--text-secondary)]">{tl("Correzione del docente · le parti modificate sono evidenziate")}</p>
          <div className="rounded-[var(--card-radius)] bg-[var(--surface-muted)] p-4">
            <TrackedCorrectionText original={correction.original_content || submission.content || ''} corrected={correction.suggested_content} />
          </div>
          {correction.status === 'pending' && (
            <div className="mt-3 flex justify-end">
              <Button tone="accent" surface="solid" disabled={acknowledge.isPending} onClick={() => acknowledge.mutate()}>
                <Check className="mr-1.5 h-4 w-4" />{tl("Ho letto")}
              </Button>
            </div>
          )}
        </div>
      )}
      <details className="group">
        <summary className="cursor-pointer list-none text-sm font-semibold text-[var(--text-primary)]">{tl("Rivedi il testo del compito")}</summary>
        <div className="mt-3"><TaskContentView task={task} audience="student" /></div>
      </details>
    </div>
  )
}
