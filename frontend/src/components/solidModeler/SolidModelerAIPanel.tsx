import { useEffect, useRef, useState } from 'react'
import { takeHandoff } from '@/lib/platformHandoff'
import { cancelJob, findActiveJob, followJobStream, notifyJobsChanged, readEventStream } from '@/lib/backgroundJobs'
import { AlertTriangle, Bot, CheckCircle2, Loader2, Sparkles, XCircle } from '@/components/icons'
import type { AgentStepEvent, SceneObject } from './types'
import { tl } from '@/i18n/tl'
import { formatInternalCredits } from '@/lib/credits'
import { AssistantBubble, AssistantComposer, AssistantHeader, AssistantIntro, AssistantLog } from '@/design'


const AGENT_STEPS = 10
const SUGGESTIONS = [
  tl("Un tavolo con piano rettangolare e quattro gambe cilindriche"),
  tl("Un portapenne esagonale cavo con base piena"),
  tl("Una casetta con tetto a spiovente, porta e due finestre"),
  tl("Un castello con quattro torri merlate agli angoli"),
  tl("Un portachiavi a stella con foro per l'anello"),
  tl("Un razzo con tre alette"),
]

interface ChatTurn {
  prompt: string
  steps: AgentStepEvent[]
  status: 'running' | 'done' | 'error' | 'stopped'
  message?: string
  model?: string
  cost?: number
}

interface Props {
  objects: SceneObject[]
  selection: string[]
  /** Called once before the first scene update of a run (push undo snapshot). */
  onRunStart: () => void
  /** Live scene updates from the agent (no history entry). */
  onScene: (objects: SceneObject[]) => void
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

export default function SolidModelerAIPanel({ objects, selection, onRunStart, onScene, student = false, projectId = null, ensureProjectId }: Props) {
  // Agentic hand-off from the support chat (teachers): the first instruction arrives already written.
  const [prompt, setPrompt] = useState(() => (student ? null : takeHandoff(['models3d']))?.brief.slice(0, 1500) ?? '')
  const [turns, setTurns] = useState<ChatTurn[]>([])
  const [running, setRunning] = useState(false)
  const abortRef = useRef<AbortController | null>(null)
  const jobIdRef = useRef<string | null>(null)
  const logRef = useRef<HTMLDivElement>(null)

  const patchLast = (fn: (t: ChatTurn) => ChatTurn) =>
    setTurns(prev => prev.map((t, i) => (i === prev.length - 1 ? fn(t) : t)))

  const scrollDown = () => requestAnimationFrame(() => logRef.current?.scrollTo({ top: logRef.current.scrollHeight, behavior: 'smooth' }))

  // Apply the agent's NDJSON events (a new run or the replay of a background job) to the last turn.
  async function consumeAgentStream(res: Response) {
    let started = false
    await readEventStream(res, 'ndjson', (ev) => {
      if (ev.scene) {
        if (!started) { onRunStart(); started = true }
        onScene(ev.scene as SceneObject[])
      }
      if (ev.type === 'start') patchLast(t => ({ ...t, model: ev.model }))
      else if (ev.type === 'step') {
        patchLast(t => ({ ...t, steps: [...t.steps.filter(s => s.step !== ev.step), ev as AgentStepEvent] }))
        scrollDown()
      } else if (ev.type === 'done') patchLast(t => ({ ...t, status: 'done', message: ev.message, cost: ev.cost }))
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
      <AssistantHeader icon={<Sparkles />} title={tl("Assistente 3D")} subtitle={tl("Costruisce e modifica il modello in più passi, verificando il risultato.")} />
      <AssistantLog ref={logRef} className="px-3 pt-0">
        {turns.length === 0 && (
          <AssistantIntro title={tl("Costruttore agentico")} suggestions={SUGGESTIONS} onSuggestion={s => run(s)} disabled={running}>
            <p>{tl("Descrivi un oggetto: l'agente lo scompone in primitive, le posiziona, verifica contatti e fori sui bounding box reali e si corregge in più passi. Puoi anche selezionare oggetti e chiedere modifiche.")}</p>
          </AssistantIntro>
        )}
        {turns.map((turn, i) => (
          <div key={i} className="space-y-2">
            <AssistantBubble role="user"><span className="whitespace-pre-wrap">{turn.prompt}</span></AssistantBubble>
            {turn.steps.map(step => (
              <AssistantBubble key={step.step} role="assistant" className="w-full text-xs">
                <p className="mb-1 flex items-center gap-1.5 text-[11px] font-semibold text-[var(--text-secondary)]">
                  <Bot className="h-3 w-3" /> {tl("Passo")} {step.step}
                </p>
                {step.thought && <p className="whitespace-pre-wrap">{step.thought}</p>}
                {step.actions.length > 0 && (
                  <ul className="mt-1.5 space-y-0.5 font-mono text-[10.5px] text-[var(--text-secondary)]">
                    {step.actions.slice(0, 14).map((a, k) => <li key={k} className="truncate">{a}</li>)}
                    {step.actions.length > 14 && <li>… +{step.actions.length - 14} azioni</li>}
                  </ul>
                )}
                {step.errors.map((e, k) => <p key={`e${k}`} className="mt-1 flex gap-1 text-rose-700 dark:text-rose-300"><XCircle className="mt-0.5 h-3 w-3 shrink-0" />{e}</p>)}
                {step.warnings.map((w, k) => <p key={`w${k}`} className="mt-1 flex gap-1 text-amber-700 dark:text-amber-300"><AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />{w}</p>)}
              </AssistantBubble>
            ))}
            {turn.status === 'running' && (
              <p className="flex items-center gap-2 px-1 text-xs font-medium text-[var(--text-secondary)]" role="status">
                <Loader2 className="h-3.5 w-3.5 animate-spin" /> {tl("L'agente sta")} {turn.steps.length ? tl("verificando e correggendo") : 'progettando'}…
              </p>
            )}
            {turn.status !== 'running' && turn.message && (
              <div className={`rounded-2xl px-3.5 py-2.5 text-xs leading-5 ${turn.status === 'done' ? 'bg-emerald-50 text-emerald-900 dark:bg-emerald-500/15 dark:text-emerald-100' : 'bg-rose-50 text-rose-900 dark:bg-rose-500/15 dark:text-rose-100'}`}>
                <p className="flex gap-1.5">
                  {turn.status === 'done' ? <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" /> : <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />}
                  <span>{turn.message}</span>
                </p>
                {turn.status === 'done' && (
                  <p className="mt-1 text-[10px] opacity-75">
                    {turn.model} · {turn.steps.length} passi{turn.cost ? ` · ${formatInternalCredits(turn.cost, 2)}` : ''} {tl("· Ctrl+Z per annullare")}
                  </p>
                )}
              </div>
            )}
          </div>
        ))}
      </AssistantLog>
      <AssistantComposer value={prompt} onChange={setPrompt} onSubmit={() => run()} busy={running} onStop={stop} rows={3} sendLabel={tl("Crea")}
        placeholder={selection.length ? tl("Cosa cambio negli oggetti selezionati?") : tl("Descrivi cosa costruire: l'agente usa primitive e sketch (estrusioni, rivoluzioni, fori)…")} />
    </div>
  )
}
