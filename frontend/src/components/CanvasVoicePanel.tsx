import { useEffect, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import rehypeKatex from 'rehype-katex'
import { BookOpen, Mic, MicOff } from '@/components/icons'
import { AssistantHeader, AssistantPanel, AssistantStatus, Button, KindLabel, SegmentedControl, Select, Textarea } from '@/design'
import type { ContentKind } from '@/design/tokens/contentKind'
import { AskSupportButton } from '@/components/teacher/AskSupportButton'
import api from '@/lib/api'
import { planCanvasSpeech, useCanvasTranscription, type CanvasSpeech, type CanvasVoiceIntent, type CanvasVoiceRequest } from '@/lib/canvasVoice'
import { useSupportContext, useSupportView, type SupportViewContext } from '@/lib/supportContext'
import { tl, tlDyn } from '@/i18n/tl'

type WorkResult = { applied: number; message: string; focus: string[] }
type VoiceWork = { speech?: CanvasSpeech; request?: CanvasVoiceRequest; selection?: string[]; error?: string }
type Recording = { id: string; title: string; started_at: string | null }
type Session = { id: string; title: string; class_name: string }

function IntentTags({ intents }: { intents: CanvasVoiceIntent[] }) {
  const tags: Record<CanvasVoiceIntent, [string, ContentKind]> = {
    image: [tl('Immagine'), 'vibe'],
    animation: [tl('Animazione'), 'presentation'],
    layout: [tl('Riordino'), 'sheet'],
    template: [tl('Template'), 'exercise'],
    flow: [tl('Diagramma e flusso'), 'notebook'],
    notes: [tl('Appunti'), 'document'],
    chart: [tl('Grafico e dati'), 'sheet'],
    activity: [tl('Attività interattiva'), 'quiz'],
    annotation: [tl('Annotazione'), 'vibe'],
    edit: [tl('Modifica'), 'other'],
    answer: [tl('Risposta'), 'other'],
  }
  if (!intents.length) return null
  return <div className="flex flex-wrap gap-1">
    {intents.map(intent => {
      const [label, kind] = tags[intent]
      return <KindLabel key={intent} kind={kind}>{label}</KindLabel>
    })}
  </div>
}

export function CanvasVoicePanel({ boardId, title, shared, visible, sessions, busy, phase, getSelection, onClose, onRun, onFocus }: {
  boardId: string
  title: string
  shared: boolean
  visible: boolean
  sessions?: Session[]
  busy: boolean
  phase: string
  onClose: () => void
  getSelection: () => string[]
  onRun: (request: CanvasVoiceRequest, selection?: string[]) => Promise<WorkResult | false>
  onFocus: (ids: string[]) => void
}) {
  const [tab, setTab] = useState<'live' | 'recordings'>('live')
  const [mode, setMode] = useState<'auto' | 'commands'>('auto')
  const [transcript, setTranscript] = useState<string[]>([])
  const [queue, setQueue] = useState<VoiceWork[]>([])
  const [working, setWorking] = useState(false)
  const [result, setResult] = useState<(WorkResult & { intents: CanvasVoiceIntent[] }) | null>(null)
  const log = useRef<HTMLDivElement>(null)
  const recent = useRef('')
  const batch = useRef('')
  const batchSelection = useRef<string[]>([])
  const timer = useRef<number | undefined>(undefined)
  const running = useRef(false)
  const recognition = useRef<AbortController | null>(null)
  const run = useRef(onRun)
  run.current = onRun

  function flush() {
    window.clearTimeout(timer.current)
    timer.current = undefined
    if (!batch.current) return
    const speech = { transcript: batch.current, context: recent.current, commands_only: mode === 'commands' }
    const selection = batchSelection.current
    recent.current = [recent.current, batch.current].filter(Boolean).join('\n').slice(-6000)
    batch.current = ''
    setQueue(pending => [...pending, { speech, selection }])
  }

  const voice = useCanvasTranscription(boardId, text => {
    setTranscript(lines => [...lines, text])
    const selection = getSelection()
    if (batch.current.length + text.length + 1 > 4000 || selection.join(',') !== batchSelection.current.join(',')) flush()
    batchSelection.current = selection
    batch.current = [batch.current, text.slice(0, 4000)].filter(Boolean).join('\n')
    if (!timer.current) timer.current = window.setTimeout(flush, 1000)
  })

  useEffect(() => {
    if (voice.phase === 'idle') flush()
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [voice.phase])
  useEffect(() => {
    if (!visible) voice.stop()
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible])
  useEffect(() => () => {
    window.clearTimeout(timer.current)
    recognition.current?.abort()
  }, [])
  useEffect(() => { if (log.current) log.current.scrollTop = log.current.scrollHeight }, [transcript, voice.partial, visible])

  useEffect(() => {
    const item = queue.find(work => !work.request)
    if (!item?.speech || item.error || recognition.current) return
    const controller = new AbortController()
    recognition.current = controller
    // Recognition can continue while another turn is generating media.
    void planCanvasSpeech(boardId, item.speech, controller.signal).then(request => {
      if (controller.signal.aborted) return
      setQueue(pending => request
        ? pending.map(work => work === item ? { request, selection: item.selection } : work)
        : pending.filter(work => work !== item))
    }).catch(error => {
      if (controller.signal.aborted) return
      const detail = error?.response?.data?.detail
      const message = typeof detail === 'string' ? tlDyn(detail) : tl('Non riesco a riconoscere la richiesta vocale.')
      setQueue(pending => pending.map(work => work === item ? { ...work, error: message } : work))
    }).finally(() => {
      if (recognition.current === controller) recognition.current = null
    })
  }, [boardId, queue])

  const current = queue[0]
  useEffect(() => {
    if (busy || working || current?.error || !current?.request || running.current) return
    const request = current.request
    running.current = true
    setWorking(true)
    void run.current(request, current.selection).then(outcome => {
      if (!outcome) throw new Error(tl('La lavagna è occupata. Riprendi l’aggiornamento fra poco.'))
      if (outcome.applied || request.mode !== 'live') setResult({ ...outcome, intents: request.intents })
      setQueue(pending => pending.filter(item => item !== current))
    }).catch(error => {
      const message = error instanceof Error ? error.message : tl('Non sono riuscito ad aggiornare la lavagna.')
      setQueue(pending => pending.map(item => item === current ? { ...item, error: message } : item))
    }).finally(() => {
      running.current = false
      setWorking(false)
    })
  }, [busy, current, working])

  function changeTab(value: 'live' | 'recordings') {
    if (value === 'recordings') voice.stop()
    setTab(value)
  }

  if (!visible) return null
  return <AssistantPanel label={tl('Lavagna vocale')} className="w-[380px] max-w-[55vw] shrink-0">
    <AssistantHeader icon={<Mic />} title={tl('Lavagna vocale')} onClose={onClose} closeLabel={tl('Chiudi')} />
    {sessions && <div className="px-3 pb-2">
      <SegmentedControl value={tab} onChange={changeTab} label={tl('Sorgente vocale')} density="compact"
        options={[{ value: 'live', label: tl('In diretta'), icon: <Mic /> }, { value: 'recordings', label: tl('Registrazioni'), icon: <BookOpen /> }]} />
    </div>}
    {tab === 'live' && <div className="flex shrink-0 flex-wrap items-center gap-2 px-3 pb-2">
      {voice.phase === 'idle'
        ? <Button type="button" tone="accent" surface="solid" density="compact" onClick={() => void voice.start()}>
            <Mic />{transcript.length ? tl('Riattiva microfono') : tl('Attiva microfono')}
          </Button>
        : <Button type="button" tone="neutral" surface="soft" density="compact" onClick={voice.stop} disabled={voice.phase === 'stopping'}>
            <MicOff />{voice.phase === 'stopping' ? tl('Microfono spento') : tl('Spegni microfono')}
          </Button>}
      <span role="status" className="text-xs font-medium text-[var(--text-secondary)]">
        {voice.phase === 'idle' ? tl('Microfono spento')
          : voice.phase === 'connecting' ? tl('Connessione…')
          : voice.phase === 'stopping' ? tl('Ultima frase…') : tl('Microfono attivo')}
      </span>
    </div>}
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
      {tab === 'live' ? <>
        <SegmentedControl value={mode} onChange={value => { flush(); setMode(value) }} label={tl('Aggiornamento della lavagna')} density="compact"
          options={[{ value: 'auto', label: tl('Automatico') }, { value: 'commands', label: tl('Solo comandi') }]} />
        <p className="text-sm text-[var(--text-secondary)]">
          {mode === 'auto'
            ? tl('La lavagna segue la spiegazione e risponde alle richieste. Puoi chiederle un’immagine, un’animazione o di riordinare gli elementi.')
            : tl('Si attiva sulle richieste che rivolgi alla lavagna. Puoi dire «Questi elementi sono disordinati» o «Crea un modello a tre colonne».')}
        </p>
        {voice.error && <p role="alert" className="text-sm text-[var(--text-primary)]">{voice.error}</p>}
        <div ref={log} className="ds-well min-h-28 flex-1 space-y-2 overflow-y-auto rounded-xl p-3 text-sm text-[var(--text-primary)]"
          tabIndex={0} role="region" aria-label={tl('Trascrizione in diretta')}>
          {!transcript.length && !voice.partial && <p className="text-[var(--text-secondary)]">{tl('La trascrizione compare qui mentre parli.')}</p>}
          {transcript.map((line, index) => <p key={index}>{line}</p>)}
          {voice.partial && <p className="text-[var(--text-secondary)]">{voice.partial}</p>}
        </div>
      </> : sessions && <RecordingSource boardId={boardId} title={title} sessions={sessions} shared={shared}
        busy={queue.length > 0} onGenerate={request => setQueue(pending => [...pending, { request }])} />}
    </div>
    {(current || result) && <div className="shrink-0 p-3 pt-0">
      <div className="ds-well max-h-[34vh] space-y-2 overflow-auto rounded-xl p-3 text-sm text-[var(--text-primary)]">
        {current ? <>
          {current.request && <IntentTags intents={current.request.intents} />}
          {current.request?.mode === 'command' && <p className="line-clamp-2" title={current.request.text}>{current.request.text}</p>}
          {current.error ? <>
            <p role="alert">{current.error}</p>
            <div className="flex flex-wrap gap-2">
              <Button type="button" tone="neutral" surface="soft" density="compact"
                onClick={() => setQueue(pending => pending.map(item => item === current ? { ...item, error: undefined } : item))}>{tl('Riprova')}</Button>
              <Button type="button" tone="neutral" surface="soft" density="compact"
                onClick={() => setQueue(pending => pending.filter(item => item !== current))}>{tl('Ignora richiesta')}</Button>
            </div>
          </> : working || !current.request
            ? <AssistantStatus>{working ? phase || tl('Aggiorno la lavagna…') : tl('Riconosco la richiesta…')}</AssistantStatus>
            : <p role="status" className="text-xs text-[var(--text-secondary)]">{tl('In attesa')}</p>}
          {queue.length > 1 && <div className="space-y-1">
            <p className="text-xs text-[var(--text-secondary)]">{tl('In coda: {0}', String(queue.length - 1))}</p>
            <IntentTags intents={[...new Set(queue.slice(1).flatMap(item => item.request?.intents || []))]} />
          </div>}
        </> : result && <>
          <IntentTags intents={result.intents} />
          <div role="status" className="prose prose-sm max-w-none text-[var(--text-primary)] prose-p:my-1 dark:prose-invert">
            <ReactMarkdown remarkPlugins={[remarkGfm, remarkMath]} rehypePlugins={[rehypeKatex]} disallowedElements={['img']} skipHtml>
              {result.message}
            </ReactMarkdown>
          </div>
          {!!result.focus.length && <Button type="button" tone="neutral" surface="soft" density="compact"
            onClick={() => onFocus(result.focus)}>{tl('Mostra sulla lavagna')}</Button>}
        </>}
      </div>
    </div>}
  </AssistantPanel>
}

function RecordingSource({ boardId, title, sessions, shared, busy, onGenerate }: {
  boardId: string
  title: string
  sessions: Session[]
  shared: boolean
  busy: boolean
  onGenerate: (request: CanvasVoiceRequest) => void
}) {
  const [session, setSession] = useState('')
  const [recordings, setRecordings] = useState<Recording[] | null>(null)
  const [selected, setSelected] = useState('')
  const [instructions, setInstructions] = useState('')
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  const recording = recordings?.find(item => item.id === selected)
  const view: SupportViewContext | null = recording ? {
    kind: 'prompt',
    label: tl('Canvas Intelligente · Registrazione'),
    prompt: { task: 'canvas_recording', projectId: boardId, recordingId: recording.id, draft: instructions },
  } : null
  useSupportView(view)
  useEffect(() => () => {
    const support = useSupportContext.getState()
    if (support.active?.prompt?.projectId === boardId) support.detach()
  }, [boardId])
  const proposed = useSupportContext(state => state.appliedPrompt)
  useEffect(() => {
    if (proposed?.target.task !== 'canvas_recording' || proposed.target.projectId !== boardId
      || proposed.target.recordingId !== selected) return
    useSupportContext.setState({ appliedPrompt: null })
    setInstructions(proposed.text.slice(0, 3800))
  }, [proposed, boardId, selected])

  useEffect(() => {
    const controller = new AbortController()
    setRecordings(null); setSelected(''); setError('')
    void api.get<Recording[]>(`/smart-canvases/${boardId}/voice-recordings`, {
      params: { session_id: session || undefined }, signal: controller.signal,
    }).then(({ data }) => { if (!controller.signal.aborted) setRecordings(data) }).catch(() => {
      if (!controller.signal.aborted) setError(tl('Impossibile caricare le registrazioni.'))
    })
    return () => controller.abort()
  }, [boardId, session, reload])

  return <>
    <label className="block space-y-1 text-sm font-medium">
      <span>{tl('Raccolta')}</span>
      <Select value={session} onChange={event => setSession(event.target.value)} disabled={busy}>
        <option value="">{tl('Le mie registrazioni')}</option>
        {sessions.map(item => <option key={item.id} value={item.id}>{item.class_name} · {item.title}</option>)}
      </Select>
    </label>
    {error ? <div role="alert" className="space-y-2 text-sm"><p>{error}</p>
      <Button type="button" tone="neutral" surface="soft" density="compact" onClick={() => setReload(value => value + 1)}>{tl('Riprova')}</Button>
    </div> : !recordings ? <AssistantStatus>{tl('Carico le registrazioni…')}</AssistantStatus>
      : !recordings.length ? <p className="text-sm text-[var(--text-secondary)]">{tl('Nessuna registrazione trascritta in questa raccolta.')}</p>
      : <label className="block space-y-1 text-sm font-medium">
        <span>{tl('Registrazione')}</span>
        <Select value={selected} onChange={event => setSelected(event.target.value)} disabled={busy}>
          <option value="">{tl('Seleziona una registrazione')}</option>
          {recordings.map(item => <option key={item.id} value={item.id}>{item.title}{item.started_at ? ` · ${new Date(item.started_at).toLocaleDateString()}` : ''}</option>)}
        </Select>
      </label>}
    {recording && <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label htmlFor="canvas-voice-instructions" className="text-sm font-medium">{tl('Indicazioni facoltative')}</label>
        <AskSupportButton view={busy ? null : view} label={tl('Aiutami a scrivere')} />
      </div>
      <Textarea id="canvas-voice-instructions" rows={3} value={instructions} maxLength={3800}
        placeholder={tl('Es. Crea una mappa mentale e metti le decisioni in post-it.')}
        disabled={busy} onChange={event => setInstructions(event.target.value)} />
      {shared && <p className="text-xs text-[var(--text-secondary)]">{tl('Gli elementi generati saranno visibili sulla lavagna condivisa «{0}».', title)}</p>}
      <Button type="button" tone="accent" surface="solid" disabled={busy} onClick={() => onGenerate({
        mode: 'recording', recordingId: recording.id, intents: [],
        text: instructions.trim() || tl('Sviluppa la registrazione in una mappa mentale con schemi e post-it per le idee principali.'),
      })}>{tl('Sviluppa sulla lavagna')}</Button>
    </>}
  </>
}
