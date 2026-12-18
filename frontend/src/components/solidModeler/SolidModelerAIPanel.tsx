import { useEffect, useRef, useState } from 'react'
import { AskSupportButton } from '@/components/teacher/AskSupportButton'
import { useSupportContext, useSupportView, type SupportViewContext } from '@/lib/supportContext'
import { takeHandoff } from '@/lib/platformHandoff'
import { cancelJob, findActiveJob, followJobStream, notifyJobsChanged, readEventStream } from '@/lib/backgroundJobs'
import { AlertTriangle, CheckCircle2, Loader2, Sparkles, XCircle } from '@/components/icons'
import type { AgentStepEvent, SceneObject } from './types'
import { tl } from '@/i18n/tl'
import { formatInternalCredits } from '@/lib/credits'
import { AssistantBubble, AssistantComposer, AssistantHeader, AssistantIntro, AssistantLog } from '@/design'


const AGENT_STEPS = 10
const EXAMPLES = [
  [tl("Portatile con tastiera"), tl("Modella un portatile aperto con scocca in alluminio da 140 × 95 × 6 mm e angoli arrotondati. Collega lo schermo con due cerniere. Aggiungi cornice, webcam, tastiera scura in griglia da 12 × 4 tasti, barra spaziatrice e touchpad centrato. Verifica appoggi e spazi tra le parti.")],
  [tl("Staffa a L forata"), tl("Crea una staffa a L in acciaio da 80 × 50 × 45 mm, spessa 4 mm. Ricava due fori passanti Ø 6 mm a interasse 56 mm sulla base. Aggiungi due nervature triangolari laterali, lasciando spazio per le viti.")],
  [tl("Lampada da tavolo"), tl("Crea una lampada alta 145 mm con base circolare zavorrata Ø 60 mm, due bracci inclinati uniti da un perno in ottone e paralume cavo realizzato per rivoluzione. Verifica che ogni pezzo sia collegato e la lampada sia stabile.")],
]
const EDITS = [
  [tl("Rifinisci i bordi"), tl("Arrotonda i bordi esterni compatibili della selezione con un raggio proporzionato allo spessore. Conserva dimensioni, fori, appoggi e posizione.")],
  [tl("Crea una base su misura"), tl("Crea una base di appoggio per la selezione con margine di 5 mm per lato, spessore 3 mm e angoli raccordati. Appoggia la selezione sulla base conservando le distanze relative.")],
  [tl("Uniforma i materiali"), tl("Dai alla selezione una finitura industriale con metallo satinato, gomma scura sulle superfici di presa e un solo colore di accento per i comandi presenti. Mantieni intatta la geometria.")],
]

interface ChatTurn {
  prompt: string
  steps: AgentStepEvent[]
  status: 'running' | 'partial' | 'done' | 'error' | 'stopped'
  message?: string
  model?: string
  cost?: number
}

interface Props {
  active: boolean
  objects: SceneObject[]
  selection: string[]
  /** Record just the first scene update in the undo stack, including during job replay. */
  onScene: (objects: SceneObject[], firstUpdate: boolean) => void
  /** Session student: authenticate with the student token and hide the premium model. */
  student?: boolean
  /** Saved project shown in the editor: runs are tied to it so they can be resumed after a page change. */
  projectId?: string | null
  /** Save the scene if needed and return its project id (the agent saves its final scene there). */
  ensureProjectId?: () => Promise<string | null>
}

function authHeader(student: boolean): Record<string, string> {
  if (student) {
    const studentToken = localStorage.getItem('student_token')
    return studentToken ? { 'student-token': studentToken } : {}
  }
  try {
    const token = JSON.parse(localStorage.getItem('eduai-auth') || 'null')?.state?.accessToken
    return token ? { Authorization: `Bearer ${token}` } : {}
  } catch {
    return {}
  }
}

export default function SolidModelerAIPanel({ active, objects, selection, onScene, student = false, projectId = null, ensureProjectId }: Props) {
  // Agentic hand-off from the support chat (teachers): the first instruction arrives already written.
  const [prompt, setPrompt] = useState(() => (student ? null : takeHandoff(['models3d']))?.brief.slice(0, 2000) ?? '')
  const [turns, setTurns] = useState<ChatTurn[]>([])
  const [running, setRunning] = useState(false)
  const abortRef = useRef<AbortController | null>(null)
  const jobIdRef = useRef<string | null>(null)
  const logRef = useRef<HTMLDivElement>(null)

  const field = useRef<HTMLTextAreaElement>(null)
  const selected = objects.filter(o => selection.includes(o.id))
  const selectionText = selected.map(o => o.name).join(', ')
  const suggestions = selected.length ? EDITS : EXAMPLES
  const supportId = 'solid-' + (projectId ?? 'draft')
  const supportView: SupportViewContext | null = active && !student && !running ? {
    kind: 'prompt',
    label: tl('3D Lab · Modello'),
    prompt: { task: 'solid_model', projectId: supportId, draft: prompt, selection: selectionText.slice(0, 500) },
  } : null
  useSupportView(supportView)
  useEffect(() => () => {
    const support = useSupportContext.getState()
    if (support.active?.prompt?.projectId === supportId) support.detach()
  }, [supportId, active])
  const applied = useSupportContext(state => state.appliedPrompt)
  useEffect(() => {
    if (!active || student || running || applied?.target.task !== 'solid_model' || applied.target.projectId !== supportId) return
    useSupportContext.setState({ appliedPrompt: null })
    setPrompt(applied.text.slice(0, 2000))
    field.current?.focus()
  }, [active, student, running, applied, supportId])

  const patchLast = (fn: (t: ChatTurn) => ChatTurn) =>
    setTurns(prev => prev.map((t, i) => (i === prev.length - 1 ? fn(t) : t)))

  const scrollDown = () => requestAnimationFrame(() => logRef.current?.scrollTo({ top: logRef.current.scrollHeight, behavior: 'smooth' }))

  // Apply the agent's NDJSON events (a new run or the replay of a background job) to the last turn.
  async function consumeAgentStream(res: Response) {
    let started = false
    await readEventStream(res, 'ndjson', (ev) => {
      if (ev.scene) {
        onScene(ev.scene as SceneObject[], !started)
        started = true
      }
      if (ev.type === 'start') patchLast(t => ({ ...t, model: ev.model }))
      else if (ev.type === 'step') {
        patchLast(t => ({ ...t, steps: [...t.steps.filter(s => s.step !== ev.step), ev as AgentStepEvent] }))
        scrollDown()
      } else if (ev.type === 'done') patchLast(t => ({ ...t, status: ev.partial ? 'partial' : 'done', message: ev.message, cost: ev.cost }))
      else if (ev.type === 'error') patchLast(t => ({ ...t, status: 'error', message: ev.detail || ev.message }))
    })
    patchLast(t => (t.status === 'running' ? { ...t, status: 'error', message: tl("Connessione interrotta: l'agente continua in background, riapri il progetto tra poco.") } : t))
  }

  async function run(text = prompt) {
    const request = text.trim()
    if (!request || running) return
    setPrompt('')
    setRunning(true)
    setTurns(prev => [...prev, { prompt: request, steps: [], status: 'running' }])
    scrollDown()
    const controller = new AbortController()
    abortRef.current = controller
    try {
      const modelId = ensureProjectId ? await ensureProjectId().catch(() => null) : projectId
      const res = await fetch('/api/v1/solid-modeler/agent', {
        method: 'POST',
        credentials: 'include',
        signal: controller.signal,
        headers: { 'Content-Type': 'application/json', ...authHeader(student) },
        body: JSON.stringify({
          prompt: request,
          scene: objects,
          selection,
          // Platform default model (no picker in support panels, owner request 2026-12-02).
          max_steps: AGENT_STEPS,
          model_id: modelId || undefined,
        }),
      })
      if (!res.ok || !res.body) {
        const detail = await res.json().catch(() => null)
        throw new Error(detail?.detail || tl("Errore {0}", res.status))
      }
      jobIdRef.current = res.headers.get('X-Job-Id')
      notifyJobsChanged()
      await consumeAgentStream(res)
    } catch (err) {
      const aborted = (err as Error).name === 'AbortError'
      patchLast(t => ({ ...t, status: aborted ? 'stopped' : 'error', message: aborted ? tl("Interrotto: la scena resta all'ultimo passo.") : (err as Error).message }))
    } finally {
      setRunning(false)
      abortRef.current = null
      jobIdRef.current = null
      notifyJobsChanged()
      scrollDown()
    }
  }

  // Back on a project whose agent run is still going server-side: replay it and keep following.
  useEffect(() => {
    if (!projectId || abortRef.current) return
    let cancelled = false
    void findActiveJob('solid_modeler_agent', projectId).then(async (job) => {
      if (cancelled || !job || abortRef.current) return
      const controller = new AbortController()
      abortRef.current = controller
      jobIdRef.current = job.id
      setRunning(true)
      setTurns(prev => [...prev, { prompt: job.description || 'Richiesta in corso', steps: [], status: 'running' }])
      try {
        const res = await followJobStream(job.id, controller.signal)
        if (res.ok) await consumeAgentStream(res)
        else patchLast(t => ({ ...t, status: 'done', message: tl("L'agente ha finito mentre eri altrove: il modello salvato è già aggiornato.") }))
      } catch (err) {
        if ((err as Error).name !== 'AbortError') patchLast(t => ({ ...t, status: 'error', message: (err as Error).message }))
      } finally {
        if (abortRef.current === controller) { abortRef.current = null; jobIdRef.current = null }
        setRunning(false)
        scrollDown()
      }
    })
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId])

  const stop = () => {
    void cancelJob(jobIdRef.current)
    abortRef.current?.abort()
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <AssistantHeader icon={<Sparkles />} title={selected.length ? tl("Modifica la selezione") : tl("Crea un modello 3D")}
        subtitle={selected.length ? tl("Indica cosa cambiare e cosa conservare.") : tl("Descrivi il pezzo e le misure in mm.")} />
      <AssistantLog ref={logRef} className="px-3 pt-0">
        {turns.length === 0 && (
          <AssistantIntro title={tl("Esempi da personalizzare")}
            suggestions={suggestions.map(([label]) => label)} disabled={running}
            onSuggestion={label => {
              const example = suggestions.find(([name]) => name === label)
              if (example) setPrompt(example[1])
              field.current?.focus()
            }} />
        )}
        {turns.map((turn, i) => (
          <div key={i} className="space-y-2">
            <AssistantBubble role="user"><span className="whitespace-pre-wrap">{turn.prompt}</span></AssistantBubble>
            {turn.steps.map(step => (
              <AssistantBubble key={step.step} role="assistant" className="w-full text-xs">
                <details>
                  <summary className="cursor-pointer font-semibold">
                    {tl("Passo {0}", step.step)} · {step.actions.length === 1 ? tl("1 operazione") : tl("{0} operazioni", step.actions.length)}
                    {(step.errors.length > 0 || step.warnings.length > 0) && <AlertTriangle className="ml-1 inline h-3.5 w-3.5 text-amber-500" />}
                  </summary>
                  <ul className="mt-1.5 space-y-1 break-words text-[var(--text-secondary)]">
                    {step.actions.map((action, k) => <li key={k}>{action}</li>)}
                  </ul>
                  {step.errors.map((e, k) => <p key={`e${k}`} className="mt-1 flex gap-1 text-rose-700 dark:text-rose-300"><XCircle className="mt-0.5 h-3 w-3 shrink-0" />{e}</p>)}
                  {step.warnings.map((w, k) => <p key={`w${k}`} className="mt-1 flex gap-1 text-amber-700 dark:text-amber-300"><AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />{w}</p>)}
                </details>
              </AssistantBubble>
            ))}
            {turn.status === 'running' && (
              <p className="flex items-center gap-2 px-1 text-xs font-medium text-[var(--text-secondary)]" role="status">
                <Loader2 className="h-3.5 w-3.5 animate-spin" /> {turn.steps.length ? tl("Verifico il modello…") : tl("Progetto il modello…")}
              </p>
            )}
            {turn.status !== 'running' && turn.message && (
              <div className={`rounded-2xl px-3.5 py-2.5 text-xs leading-5 ${turn.status === 'done' ? 'bg-emerald-50 text-emerald-900 dark:bg-emerald-500/15 dark:text-emerald-100' : turn.status === 'partial' ? 'bg-amber-50 text-amber-900 dark:bg-amber-500/15 dark:text-amber-100' : 'bg-rose-50 text-rose-900 dark:bg-rose-500/15 dark:text-rose-100'}`}>
                <p className="flex gap-1.5">
                  {turn.status === 'done' ? <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" /> : <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />}
                  <span>{turn.message}</span>
                </p>
                {(turn.status === 'done' || turn.status === 'partial') && (
                  <p className="mt-1 text-[10px] opacity-75">
                    {turn.model} · {turn.steps.length} passi{turn.cost ? ` · ${formatInternalCredits(turn.cost, 2)}` : ''} {tl("· Ctrl+Z per annullare")}
                  </p>
                )}
              </div>
            )}
          </div>
        ))}
      </AssistantLog>
      <AssistantComposer value={prompt} onChange={setPrompt} onSubmit={() => run()} busy={running} onStop={stop}
        rows={4} maxLength={2000} canSubmit={prompt.trim().length >= 2} textareaRef={field}
        sendLabel={tl("Invia richiesta")} ariaLabel={tl("Richiesta per l’assistente 3D")}
        placeholder={selected.length ? tl("Cosa vuoi cambiare?") : tl("Descrivi forma, dimensioni e materiali…")}
        footer={supportView && <AskSupportButton view={supportView} label={tl("Aiutami a scrivere")} />}>
        {!!selected.length && !running && (
          <p className="truncate px-1 text-xs text-[var(--text-secondary)]" title={selectionText}>
            {tl("Selezione ({0}) · {1}", selected.length, selectionText)}
          </p>
        )}
      </AssistantComposer>
    </div>
  )
}
