import { ToolbarButton } from '@/design'
import { SectionHeading } from '@/design/primitives/SectionHeading'
import { useState, useEffect, useRef } from 'react'
import { useParams, useNavigate, useSearchParams } from 'react-router-dom'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { io, Socket } from 'socket.io-client'
import { motion } from 'framer-motion'
import { useAuthStore } from '@/stores/auth'
import { liveInteractionApi } from '@/lib/api'
import { useToast } from '@/components/ui/use-toast'
import { downloadLiveReport } from '@/lib/liveReport'
import EndSessionDialog from '@/components/live/EndSessionDialog'
import LiveEscapeRoomControl from '@/components/teacher/LiveEscapeRoomControl'
import { LiveRunHistory, LiveRunLauncher, runDate, runPlace, useLiveRuns } from '@/components/live/LiveRuns'
import { AskSupportButton } from '@/components/teacher/AskSupportButton'
import { useSupportView, type SupportViewContext } from '@/lib/supportContext'
import {
  SkipForward, Square, Users, Clock, CheckCircle2,
  ListChecks, CloudLightning, MessageSquare, ThumbsUp, Zap, ArrowLeft, Trophy, FileDown, Loader2,
} from '@/components/icons'
import { tl } from '@/i18n/tl'

// ── Types ──

type SlideType = 'mcq' | 'wordwall' | 'opinion' | 'feedback'

interface Slide {
  type: SlideType
  question?: string
  prompt?: string
  options?: string[]
  correct_option?: number | null
  max_seconds: number
  show_ranking?: boolean
  max_words?: number
}

interface LiveState {
  live_interaction_id: string
  title: string
  status: 'ACTIVE' | 'CLOSED'
  current_slide_index: number
  total_slides: number
  current_slide: Slide | null
  current_slide_started_at: string | null
  response_count: number
  total_students: number
}

interface ResponseItem {
  student_nickname: string
  response: Record<string, unknown>
  created_at: string
}

interface ResultsData {
  live_interaction_id: string
  title: string
  status: string
  slides: Slide[]
  results: Array<{
    slide_index: number
    slide_config: Slide
    responses: ResponseItem[]
  }>
}

// ── Visual constants ──

const SLIDE_GRAD: Record<SlideType, string> = {
  mcq:      'from-indigo-500 to-purple-600',
  wordwall: 'from-amber-400 to-orange-500',
  opinion:  'from-emerald-500 to-teal-600',
  feedback: 'from-rose-500 to-pink-600',
}

const SLIDE_LABEL: Record<SlideType, string> = {
  mcq: tl("Risposta multipla"), wordwall: 'Word Wall', opinion: tl("Opinione libera"), feedback: tl("Feedback rapido"),
}

const SLIDE_ICON: Record<SlideType, React.ElementType> = {
  mcq: ListChecks, wordwall: CloudLightning, opinion: MessageSquare, feedback: ThumbsUp,
}

const MCQ_COLORS = ['#6366f1', '#f59e0b', '#10b981', '#ef4444', '#8b5cf6', '#06b6d4']

const WW_TAGS = [
  'bg-indigo-100 text-indigo-700',
  'bg-amber-100 text-amber-700',
  'bg-rose-100 text-rose-700',
  'bg-emerald-100 text-emerald-700',
  'bg-purple-100 text-purple-700',
  'bg-cyan-100 text-cyan-700',
  'bg-orange-100 text-orange-700',
  'bg-teal-100 text-teal-700',
]

const AVATAR_COLORS = [
  'bg-indigo-500', 'bg-purple-500', 'bg-emerald-500',
  'bg-rose-500', 'bg-amber-500', 'bg-cyan-500', 'bg-orange-500', 'bg-teal-500',
]

// ── SVG Ring gauge (timer + response count) ──

function RingGauge({ value, max, topLabel, bottomLabel, urgent = false, success = false }: {
  value: number | null; max: number; topLabel: React.ReactNode; bottomLabel: string
  urgent?: boolean; success?: boolean
}) {
  const r = 38
  const circ = 2 * Math.PI * r
  const pct = value !== null && max > 0 ? Math.min(1, value / max) : (value !== null ? 1 : 0)
  const dash = circ * pct
  const stroke = urgent ? '#ef4444' : success ? '#10b981' : '#6366f1'
  const track = urgent ? '#fee2e2' : success ? '#d1fae5' : '#e0e7ff'
  return (
    <div className="relative w-28 h-28">
      <svg className="absolute inset-0 -rotate-90 w-full h-full" viewBox="0 0 84 84">
        <circle cx="42" cy="42" r={r} fill="none" stroke={track} strokeWidth="7" />
        <circle
          cx="42" cy="42" r={r} fill="none"
          stroke={stroke} strokeWidth="7" strokeLinecap="round"
          strokeDasharray={`${dash} ${circ}`}
          style={{ transition: 'stroke-dasharray 0.9s ease, stroke 0.4s ease' }}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center gap-0.5">
        <div className={`text-[28px] font-semibold tabular-nums leading-none ${
          urgent ? 'text-red-600' : success ? 'text-emerald-600' : 'text-slate-800'
        }`}>
          {topLabel}
        </div>
        <div className="text-[11px] text-slate-400 font-medium">{bottomLabel}</div>
      </div>
    </div>
  )
}

// ── Charts ──

function McqBars({ responses, options, correctOption }: {
  responses: ResponseItem[]; options: string[]; correctOption?: number | null
}) {
  const total = responses.length || 1
  const counts = options.map((opt, i) => ({
    label: String.fromCharCode(65 + i),
    name: opt || tl("Opzione {0}", String.fromCharCode(65 + i)),
    value: responses.filter(r => r.response.selected_option === i).length,
    isCorrect: correctOption !== null && correctOption !== undefined && correctOption === i,
    color: (correctOption !== null && correctOption !== undefined)
      ? (correctOption === i ? '#10b981' : '#a3a3a3')
      : MCQ_COLORS[i % MCQ_COLORS.length],
  }))
  if (responses.length === 0) {
    return <p className="text-sm text-slate-400 py-4 text-center">{tl("In attesa delle risposte...")}</p>
  }
  return (
    <div className="space-y-3">
      {counts.map((item, i) => (
        <div key={i} className="flex items-center gap-3">
          <div className={`w-9 h-9 rounded-xl flex items-center justify-center text-sm font-semibold flex-shrink-0 shadow-sm ${
            item.isCorrect ? 'bg-emerald-500 text-white' : 'bg-slate-100 text-slate-600'
          }`}>
            {item.label}
          </div>
          <div className="flex-1">
            <div className="flex justify-between items-center text-sm mb-1.5">
              <span className="text-slate-700 truncate max-w-[190px] font-medium">{item.name}</span>
              <span className="font-semibold text-slate-800 tabular-nums ml-2 flex-shrink-0">
                {item.value}
                <span className="text-xs text-slate-400 font-normal ml-1">
                  ({Math.round((item.value / total) * 100)}%)
                </span>
              </span>
            </div>
            <div className="h-4 rounded-full bg-slate-100 overflow-hidden shadow-inner">
              <div
                className="h-full rounded-full transition duration-700"
                style={{
                  width: `${Math.max(item.value > 0 ? 4 : 0, (item.value / total) * 100)}%`,
                  backgroundColor: item.color,
                }}
              />
            </div>
          </div>
          {item.isCorrect && <CheckCircle2 className="h-4 w-4 text-emerald-500 flex-shrink-0" />}
        </div>
      ))}
    </div>
  )
}

function SlideLeaderboard({ responses, slide }: { responses: ResponseItem[]; slide: Slide }) {
  const hasCorrectAnswer = slide.type === 'mcq' && slide.correct_option !== null && slide.correct_option !== undefined
  const ranked = [...responses]
    .sort((left, right) => {
      if (hasCorrectAnswer) {
        const leftCorrect = left.response.selected_option === slide.correct_option
        const rightCorrect = right.response.selected_option === slide.correct_option
        if (leftCorrect !== rightCorrect) return leftCorrect ? -1 : 1
      }
      return new Date(left.created_at).getTime() - new Date(right.created_at).getTime()
    })
    .slice(0, 10)

  const podiumStyle = [
    'from-yellow-50 to-amber-50 border-amber-300',
    'from-slate-50 to-gray-100 border-slate-300',
    'from-orange-50 to-amber-50 border-orange-200',
  ]
  const medals = ['🥇', '🥈', '🥉']

  if (ranked.length === 0) {
    return (
      <div className="text-center py-5 text-slate-400 text-sm">
        <Trophy className="h-8 w-8 mx-auto mb-2 opacity-25" />
        {tl("Nessuna risposta ricevuta")}
      </div>
    )
  }
  return (
    <div className="space-y-2">
      {ranked.map((r, i) => {
        const isCorrect = hasCorrectAnswer && r.response.selected_option === slide.correct_option
        return (
        <motion.div
          key={`${r.student_nickname}-${i}`}
          initial={{ opacity: 0, x: -20 }}
          animate={{ opacity: 1, x: 0 }}
          transition={{ delay: i * 0.07, duration: 0.3, type: 'spring', stiffness: 200 }}
          className={`flex items-center gap-3 px-4 py-2.5 rounded-xl border bg-gradient-to-r ${podiumStyle[i] || 'from-white to-slate-50 border-slate-200'}`}
        >
          <span className="text-xl w-8 text-center flex-shrink-0">
            {i < 3 ? medals[i] : <span className="text-sm font-semibold text-slate-500">{i + 1}°</span>}
          </span>
          <span className="font-semibold text-slate-800 flex-1 truncate">{r.student_nickname}</span>
          {hasCorrectAnswer && (
            <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${isCorrect ? 'bg-emerald-100 text-emerald-700': 'bg-rose-50 text-rose-600'}`}>
              {isCorrect ? tl("Corretta") : tl("Errata")}
            </span>
          )}
          <span className="text-xs text-slate-400 flex-shrink-0 tabular-nums">
            {new Date(r.created_at).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
          </span>
        </motion.div>
        )
      })}
      <p className="text-xs text-slate-400 text-center pt-1">
        {tl("Nickname reali della sessione ·")} {responses.length} {responses.length === 1 ? tl("partecipante") : tl("partecipanti")}
      </p>
    </div>
  )
}

function WordwallCloud({ responses }: { responses: ResponseItem[] }) {
  const counts: Record<string, number> = {}
  responses.forEach(r => {
    ((r.response.words as string[]) || []).forEach(w => {
      const n = w.toLowerCase().trim()
      if (n) counts[n] = (counts[n] || 0) + 1
    })
  })
  const data = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 24)
  const maxCount = data[0]?.[1] || 1
  if (data.length === 0) return <p className="text-sm text-slate-400 py-4 text-center">{tl("In attesa delle parole...")}</p>
  return (
    <div className="flex flex-wrap gap-2.5 py-2">
      {data.map(([word, count], i) => (
        <motion.span
          key={word}
          initial={{ opacity: 0, scale: 0.7 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ delay: i * 0.04, type: 'spring', stiffness: 260, damping: 20 }}
          className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full font-semibold shadow-sm ${WW_TAGS[i % WW_TAGS.length]}`}
          style={{ fontSize: `${Math.max(13, Math.min(28, 13 + (count / maxCount) * 15))}px` }}
        >
          {word}
          {count > 1 && <span className="text-xs opacity-50 font-normal">×{count}</span>}
        </motion.span>
      ))}
    </div>
  )
}

function OpinionBubbles({ responses }: { responses: ResponseItem[] }) {
  if (responses.length === 0) return <p className="text-sm text-slate-400 py-4 text-center">{tl("In attesa delle opinioni...")}</p>
  return (
    <div className="space-y-3 max-h-64 overflow-y-auto pr-1">
      {responses.map((r, i) => (
        <div key={i} className="flex gap-3 items-start">
          <div className={`w-9 h-9 rounded-full ${AVATAR_COLORS[i % AVATAR_COLORS.length]} flex items-center justify-center text-white text-sm font-semibold flex-shrink-0 shadow-sm`}>
            {(r.student_nickname || '?')[0].toUpperCase()}
          </div>
          <div className="flex-1 bg-slate-50 rounded-2xl rounded-tl-sm px-4 py-3 border border-slate-100">
            <div className="text-xs font-semibold text-slate-500 mb-1">{r.student_nickname}</div>
            <div className="text-sm text-slate-800 leading-relaxed">{r.response.text as string}</div>
          </div>
        </div>
      ))}
    </div>
  )
}

function FeedbackBars({ responses }: { responses: ResponseItem[] }) {
  const counts = {
    positive: responses.filter(r => r.response.sentiment === 'positive').length,
    neutral:  responses.filter(r => r.response.sentiment === 'neutral').length,
    negative: responses.filter(r => r.response.sentiment === 'negative').length,
  }
  const total = responses.length || 1
  const items = [
    { key: 'positive' as const, emoji: '😊', label: tl("Positivo"), color: 'bg-emerald-500' },
    { key: 'neutral'  as const, emoji: '😐', label: tl("Neutro"),   color: 'bg-amber-400' },
    { key: 'negative' as const, emoji: '😞', label: tl("Negativo"), color: 'bg-red-400' },
  ]
  return (
    <div className="space-y-5">
      {items.map(({ key, emoji, label, color }) => {
        const pct = Math.round((counts[key] / total) * 100)
        return (
          <div key={key} className="flex items-center gap-4">
            <span className="text-4xl w-12 text-center flex-shrink-0">{emoji}</span>
            <div className="flex-1">
              <div className="flex justify-between text-sm mb-2">
                <span className="font-semibold text-slate-700">{label}</span>
                <span className="font-semibold text-slate-800 tabular-nums">
                  {counts[key]}
                  <span className="text-xs text-slate-400 font-normal ml-1">({pct}%)</span>
                </span>
              </div>
              <div className="h-5 rounded-full bg-slate-100 overflow-hidden shadow-inner">
                <div
                  className={`h-full rounded-full ${color} transition duration-700 shadow-sm`}
                  style={{ width: `${Math.max(counts[key] > 0 ? 5 : 0, pct)}%` }}
                />
              </div>
            </div>
          </div>
        )
      })}
      {responses.length === 0 && (
        <p className="text-sm text-slate-400 text-center py-2">{tl("In attesa dei feedback...")}</p>
      )}
    </div>
  )
}

// ── Timer hook ──

function useTimer(startedAt: string | null | undefined, maxSeconds: number, active: boolean) {
  const [remaining, setRemaining] = useState<number | null>(null)
  useEffect(() => {
    if (!startedAt || !active) { setRemaining(null); return }
    const tick = () => {
      const elapsed = (Date.now() - new Date(startedAt).getTime()) / 1000
      setRemaining(Math.max(0, Math.round(maxSeconds - elapsed)))
    }
    tick()
    const id = setInterval(tick, 1000)
    return () => clearInterval(id)
  }, [startedAt, maxSeconds, active])
  return remaining
}

// ── Slide chart dispatcher ──

function SlideChart({ slide, responses, isComplete }: { slide: Slide; responses: ResponseItem[]; isComplete: boolean }) {
  let chart: React.ReactNode = null
  if (slide.type === 'mcq') {
    chart = <McqBars responses={responses} options={slide.options || []} correctOption={slide.correct_option} />
  }
  if (slide.type === 'wordwall') chart = <WordwallCloud responses={responses} />
  if (slide.type === 'opinion') chart = <OpinionBubbles responses={responses} />
  if (slide.type === 'feedback') chart = <FeedbackBars responses={responses} />
  return (
    <div className="space-y-5">
      {chart}
      {isComplete && (
        <motion.div initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} className="border-t border-slate-100 pt-5">
          <div className="mb-3 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Trophy className="h-4 w-4 text-amber-500" />
              <h4 className="text-sm font-semibold text-slate-700">{tl("Classifica della slide")}</h4>
            </div>
            <span className="rounded-full bg-emerald-50 px-2.5 py-1 text-[10px] font-semibold text-emerald-700">{tl("Slide conclusa")}</span>
          </div>
          <SlideLeaderboard responses={responses} slide={slide} />
        </motion.div>
      )}
    </div>
  )
}

// ── Main page ──

export default function LiveInteractionControlPage() {
  const { interactionId } = useParams<{ interactionId: string }>()
  const navigate = useNavigate()
  const { toast } = useToast()
  const queryClient = useQueryClient()
  const socketRef = useRef<Socket | null>(null)

  const [liveState, setLiveState] = useState<LiveState | null>(null)
  const [answerCount, setAnswerCount] = useState<{ count: number; total: number } | null>(null)
  const [confirmEnd, setConfirmEnd] = useState(false)
  const [downloadingReport, setDownloadingReport] = useState(false)
  const [searchParams, setSearchParams] = useSearchParams()
  const runParam = searchParams.get('run')

  const { data: interaction, isLoading } = useQuery({
    queryKey: ['live-interaction', interactionId],
    queryFn: () => liveInteractionApi.get(interactionId!).then(r => r.data),
    enabled: !!interactionId,
  })
  const { data: runs = [] } = useLiveRuns(interactionId)
  const moduleActive = (liveState?.status || interaction?.status) === 'ACTIVE'
  // While a run is live the page follows it; otherwise the chosen past run (default: the latest).
  const resultsRunId: string | null = moduleActive
    ? (interaction?.current_run_id ?? null)
    : (runParam && runs.some(run => run.id === runParam) ? runParam : runs[0]?.id ?? null)
  const selectedRun = runs.find(run => run.id === resultsRunId) ?? null
  const selectRun = (runId: string) => setSearchParams(params => { params.set('run', runId); return params }, { replace: true })

  const { data: results, refetch: refetchResults } = useQuery<ResultsData>({
    queryKey: ['live-interaction-results', interactionId, resultsRunId],
    queryFn: () => liveInteractionApi.results(interactionId!, resultsRunId).then(r => r.data),
    enabled: !!interactionId && !!resultsRunId,
    staleTime: 0,
  })

  const supportView: SupportViewContext | null = interaction ? (selectedRun
    ? { kind: 'live_run', label: `Live · ${interaction.title} · ${runPlace(selectedRun)} ${runDate(selectedRun.started_at)}`, liveInteractionId: interaction.id, liveRunId: selectedRun.id, sessionId: selectedRun.session_id }
    : { kind: 'live', label: `Live · ${interaction.title}`, liveInteractionId: interaction.id }) : null
  useSupportView(supportView)
  const refreshRuns = () => {
    queryClient.invalidateQueries({ queryKey: ['live-interaction-runs', interactionId] })
    queryClient.invalidateQueries({ queryKey: ['live-interactions'] })
  }

  useEffect(() => {
    if (!interaction?.session_id) return
    const { accessToken } = useAuthStore.getState()
    if (!accessToken) return

    const socket = io(window.location.origin, {
      path: '/socket.io',
      auth: { token: accessToken },
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionDelay: 2000,
    })
    socketRef.current = socket

    socket.on('connect', () => {
      socket.emit('join_session', { session_id: interaction.session_id })
    })

    socket.on('live_interaction_state', (data: LiveState) => {
      if (data.live_interaction_id !== interactionId) return
      setLiveState(data)
      setAnswerCount({ count: data.response_count, total: data.total_students })
      if (data.status === 'CLOSED') {
        refetchResults()
        queryClient.invalidateQueries({ queryKey: ['live-interaction', interactionId] })
        refreshRuns()
      }
    })

    socket.on('live_interaction_answer_count', (data: {
      live_interaction_id: string; slide_index: number
      response_count: number; total_students: number; all_answered: boolean
    }) => {
      if (data.live_interaction_id !== interactionId) return
      setAnswerCount({ count: data.response_count, total: data.total_students })
      refetchResults()
      if (data.all_answered) toast({ title: tl("✓ Tutti gli studenti hanno risposto") })
    })

    return () => { socket.disconnect(); socketRef.current = null }
  }, [interaction?.session_id, interactionId])

  // ── Mutations ──

  const startMutation = useMutation({
    mutationFn: (sessionId: string | null) => liveInteractionApi.start(interactionId!, sessionId),
    onSuccess: async (res) => {
      setSearchParams(params => { params.delete('run'); return params }, { replace: true })
      await queryClient.invalidateQueries({ queryKey: ['live-interaction', interactionId] })
      refreshRuns()
      setLiveState(prev => ({
        live_interaction_id: interactionId!,
        title: interaction?.title || '',
        status: 'ACTIVE',
        current_slide_index: res.data.current_slide_index,
        total_slides: interaction?.slides_json?.length || 0,
        current_slide: interaction?.slides_json?.[res.data.current_slide_index] || null,
        current_slide_started_at: new Date().toISOString(),
        response_count: 0,
        total_students: prev?.total_students || 0,
      }))
      setAnswerCount(prev => ({ count: 0, total: prev?.total || 0 }))
    },
    onError: (err: unknown) => {
      const msg = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail
      toast({ title: typeof msg === 'string' ? msg : tl("Errore nell'avvio"), variant: 'destructive' })
    },
  })

  const nextMutation = useMutation({
    mutationFn: () => liveInteractionApi.next(interactionId!),
    onSuccess: (res) => {
      if (res.data.status === 'CLOSED') {
        setLiveState(prev => prev ? { ...prev, status: 'CLOSED' } : null)
        refetchResults()
        refreshRuns()
      } else {
        const nextIdx = res.data.current_slide_index
        setLiveState(prev => prev ? {
          ...prev,
          current_slide_index: nextIdx,
          current_slide: interaction?.slides_json?.[nextIdx] || null,
          current_slide_started_at: new Date().toISOString(),
          response_count: 0,
        } : null)
        setAnswerCount(prev => ({ count: 0, total: prev?.total || 0 }))
        refetchResults()
      }
    },
    onError: (err: unknown) => {
      const msg = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail
      toast({ title: msg || tl("Errore durante l'avanzamento"), variant: 'destructive' })
    },
  })

  const endMutation = useMutation({
    mutationFn: () => liveInteractionApi.end(interactionId!),
    onSuccess: () => {
      setConfirmEnd(false)
      setLiveState(prev => prev ? { ...prev, status: 'CLOSED' } : null)
      refetchResults()
      refreshRuns()
    },
    onError: () => toast({ title: tl("Errore"), variant: 'destructive' }),
  })

  // ── Derived state ──

  const status = liveState?.status || interaction?.status
  const currentSlide: Slide | null = liveState?.current_slide
    || (interaction?.slides_json?.[liveState?.current_slide_index ?? interaction?.current_slide_index ?? 0]) || null
  const slideIndex     = liveState?.current_slide_index ?? interaction?.current_slide_index ?? 0
  const totalSlides    = liveState?.total_slides ?? interaction?.slides_json?.length ?? 0
  const responseCount  = answerCount?.count ?? liveState?.response_count ?? 0
  const totalStudents  = answerCount?.total ?? liveState?.total_students ?? 0
  const startedAt      = liveState?.current_slide_started_at
  const isLastSlide    = slideIndex >= totalSlides - 1
  const isActive       = status === 'ACTIVE'
  // A finished run is shown as a report; the module itself is always ready for a new run.
  const isClosed       = !isActive && selectedRun?.status === 'CLOSED'
  const remaining      = useTimer(startedAt, currentSlide?.max_seconds || 60, isActive)
  const timerUrgent    = remaining !== null && remaining <= 10
  const allAnswered    = totalStudents > 0 && responseCount >= totalStudents
  const slideComplete  = allAnswered || remaining === 0

  const currentSlideResults = results?.results?.find(r => r.slide_index === slideIndex)?.responses || []

  if (isLoading) return (
    <div className="flex items-center justify-center h-full">
      <div className="text-slate-400">{tl("Caricamento...")}</div>
    </div>
  )

  if (!interaction) return (
    <div className="flex items-center justify-center h-full">
      <div className="text-center">
        <p className="text-slate-500 mb-4">{tl("Sessione non trovata.")}</p>
        <button onClick={() => navigate('/teacher/live-interaction')} className="text-indigo-600 hover:underline text-sm">
          {tl("← Torna alla lista")}
        </button>
      </div>
    </div>
  )

  if (interaction.interaction_type === 'escape_room') {
    return <LiveEscapeRoomControl interaction={interaction} supportView={supportView} runs={runs} selectedRunId={resultsRunId} onSelectRun={selectRun} onRunsChanged={refreshRuns} onBack={() => navigate('/teacher/live-interaction')} />
  }

  const SlideIcon = currentSlide ? SLIDE_ICON[currentSlide.type] : Zap
  const slideGrad  = currentSlide ? SLIDE_GRAD[currentSlide.type] : 'from-indigo-500 to-purple-600'

  return (
    <div className="max-w-5xl mx-auto px-4 py-6 space-y-6">

      {/* ── Header ── */}
      <div className="flex items-center gap-3">
        <ToolbarButton icon={<ArrowLeft />} label={tl("Lista")} onClick={() => navigate('/teacher/live-interaction')} />
        <SectionHeading section="/teacher/live-interaction" compact className="flex-1 text-xl font-semibold text-slate-800 truncate">{interaction.title}</SectionHeading>
        {isActive && (
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-100 text-emerald-700 text-sm font-semibold flex-shrink-0">
            <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" /> LIVE
          </span>
        )}
        {!isActive && (
          <span className="flex-shrink-0 text-sm text-[var(--text-secondary)]">
            {runs.length ? (runs.length === 1 ? tl("1 sessione") : tl("{0} sessioni", runs.length)) : tl("Mai avviato")}
          </span>
        )}
        <AskSupportButton view={supportView} className="h-9" />
      </div>

      {/* ── Not running: open a new run, then explore the past ones ── */}
      {!isActive && (
        <div className="space-y-5">
          <LiveRunLauncher
            lastSessionId={interaction.session_id ?? null}
            hasRuns={runs.length > 0}
            pending={startMutation.isPending}
            onStart={sessionId => startMutation.mutate(sessionId)}
            onEdit={() => navigate(`/teacher/live-interaction?edit=${interaction.id}`)}
            startLabel={tl("Avvia sessione live")}
          />
          {!runs.length && (
            <p className="text-sm text-[var(--text-secondary)]">
              {totalSlides} {totalSlides === 1 ? tl("domanda") : tl("domande")} {tl("· Gli studenti vedranno la prima slide non appena premi Avvia. Ogni avvio è una nuova sessione: il quiz resta lo stesso e lo storico si conserva qui.")}
            </p>
          )}
          <LiveRunHistory interactionId={interaction.id} title={interaction.title} runs={runs} selectedRunId={resultsRunId} onSelect={selectRun} />
        </div>
      )}

      {/* ── ACTIVE: control panel ── */}
      {isActive && currentSlide && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">

          {/* Left: slide card + chart */}
          <div className="lg:col-span-2 space-y-4">

            {/* Slide card */}
            <div className="bg-white rounded-2xl shadow-sm overflow-hidden border border-slate-100">
              <div className={`bg-gradient-to-r ${slideGrad} px-5 py-3.5 flex items-center gap-2`}>
                <SlideIcon className="h-4 w-4 text-white/80" />
                <span className="text-white/90 text-sm font-semibold">{SLIDE_LABEL[currentSlide.type]}</span>
                <span className="ml-auto text-white/70 text-sm font-medium">
                  Slide {slideIndex + 1} / {totalSlides}
                </span>
              </div>
              <div className="px-6 py-5">
                <p className="text-xl font-semibold text-slate-800 leading-snug">
                  {currentSlide.question || currentSlide.prompt}
                </p>
                {currentSlide.type === 'mcq' && currentSlide.options && (
                  <div className="mt-4 grid grid-cols-2 gap-2">
                    {currentSlide.options.map((opt, i) => (
                      <div key={i} className={`px-3 py-2 rounded-xl text-sm border font-medium ${
                        currentSlide.correct_option === i
                          ? 'border-emerald-300 bg-emerald-50 text-emerald-700'
                          : 'border-slate-200 bg-slate-50 text-slate-600'
                      }`}>
                        <span className="font-semibold mr-1.5">{String.fromCharCode(65 + i)}.</span>{opt}
                      </div>
                    ))}
                  </div>
                )}
                {currentSlide.type === 'feedback' && (
                  <div className="mt-4 flex gap-3">
                    {[{ e: '😊', l: tl("Positivo") }, { e: '😐', l: tl("Neutro") }, { e: '😞', l: tl("Negativo") }].map(({ e, l }) => (
                      <div key={l} className="flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 text-sm text-slate-600">
                        <span>{e}</span> {l}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Live chart */}
            <div className="bg-white rounded-2xl shadow-sm border border-slate-100 px-6 py-5">
              <div className="flex items-center justify-between mb-5">
                <h3 className="text-sm font-semibold text-slate-700">{tl("Risposte in tempo reale")}</h3>
                <span className="flex items-center gap-1.5 text-xs text-emerald-600 font-semibold">
                  <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" /> live
                </span>
              </div>
              <SlideChart slide={currentSlide} responses={currentSlideResults} isComplete={slideComplete} />
            </div>
          </div>

          {/* Right: rings + controls */}
          <div className="flex flex-col gap-4">

            {/* Rings */}
            <div className="bg-white rounded-2xl shadow-sm border border-slate-100 px-4 py-5">
              <div className="flex justify-around items-start">
                <div className="flex flex-col items-center gap-2">
                  <RingGauge
                    value={remaining}
                    max={currentSlide.max_seconds || 60}
                    topLabel={remaining ?? '—'}
                    bottomLabel="sec"
                    urgent={timerUrgent}
                  />
                  <div className="flex items-center gap-1 text-xs text-slate-500 font-medium">
                    <Clock className="h-3 w-3" /> {tl("Tempo")}
                  </div>
                </div>
                <div className="flex flex-col items-center gap-2">
                  <RingGauge
                    value={responseCount}
                    max={totalStudents || 1}
                    topLabel={responseCount}
                    bottomLabel={totalStudents > 0 ? `di ${totalStudents}` : 'risp.'}
                    success={allAnswered}
                  />
                  <div className="flex items-center gap-1 text-xs text-slate-500 font-medium">
                    <Users className="h-3 w-3" /> {tl("Risposte")}
                  </div>
                  {allAnswered && (
                    <span className="text-xs text-emerald-600 font-semibold -mt-1">{tl("Tutti pronti. ✓")}</span>
                  )}
                </div>
              </div>
            </div>

            {/* Navigation buttons */}
            <div className="bg-white rounded-2xl shadow-sm border border-slate-100 p-4 space-y-3">
              <button
                onClick={() => { if (isLastSlide) setConfirmEnd(true); else nextMutation.mutate() }}
                disabled={nextMutation.isPending || endMutation.isPending}
                className={`w-full flex items-center justify-center gap-2 font-semibold py-4 rounded-xl text-white transition duration-200 shadow-lg hover:shadow-xl hover:scale-[1.02] active:scale-[0.98] disabled:opacity-60 disabled:cursor-not-allowed text-base ${
                  isLastSlide
                    ? 'bg-gradient-to-r from-emerald-500 to-teal-600'
                    : 'bg-gradient-to-r from-indigo-500 to-purple-600'
                }`}
              >
                {isLastSlide ? <CheckCircle2 className="h-5 w-5" /> : <SkipForward className="h-5 w-5" />}
                {nextMutation.isPending ? tl("Avanzamento...") : isLastSlide ? tl("Termina sessione") : tl("Prossima slide →")}
              </button>
              <button
                onClick={() => setConfirmEnd(true)}
                disabled={endMutation.isPending}
                className="w-full flex items-center justify-center gap-2 font-medium py-2.5 rounded-xl border border-red-200 text-red-600 bg-red-50 hover:bg-red-100 transition duration-200 disabled:opacity-60 text-sm"
              >
                <Square className="h-4 w-4" /> {tl("Termina ora")}
              </button>
            </div>
          </div>
        </div>
      )}

      {confirmEnd && (
        <EndSessionDialog title={interaction?.title || liveState?.title || ''} pending={endMutation.isPending} onConfirm={() => endMutation.mutate()} onCancel={() => setConfirmEnd(false)} />
      )}

      {/* ── CLOSED: full report ── */}
      {isClosed && (
        <div className="space-y-5">

          {/* Banner */}
          <div className="relative overflow-hidden bg-gradient-to-r from-emerald-500 to-teal-600 rounded-2xl p-8 text-white text-center shadow-xl">
            <div className="absolute top-0 right-0 w-40 h-40 bg-white/10 rounded-full -translate-y-10 translate-x-10" />
            <div className="w-16 h-16 rounded-2xl bg-white/20 flex items-center justify-center mx-auto mb-4">
              <CheckCircle2 className="h-9 w-9 text-white" />
            </div>
            <h2 className="text-2xl font-semibold mb-1">{selectedRun ? runPlace(selectedRun) : tl("Sessione completata")}</h2>
            <p className="text-white/80 text-sm">
              {selectedRun ? `${runDate(selectedRun.started_at)} · ` : ''}{results?.results?.length || totalSlides} slide · {selectedRun?.participants ?? totalStudents} {tl("studenti partecipanti")}
            </p>
            {selectedRun?.edited_since && <p className="mt-1 text-xs text-white/70">{tl("Il quiz è stato modificato dopo questa sessione: qui vedi le domande com'erano allora.")}</p>}
            <button
              type="button"
              disabled={downloadingReport}
              onClick={async () => {
                setDownloadingReport(true)
                try { await downloadLiveReport(interactionId!, interaction?.title || results?.title || '', resultsRunId) }
                catch { toast({ title: tl("Impossibile scaricare il report"), variant: 'destructive' }) }
                finally { setDownloadingReport(false) }
              }}
              className="mt-5 inline-flex items-center gap-2 rounded-xl bg-white px-5 py-2.5 text-sm font-semibold text-emerald-700 shadow-sm hover:bg-emerald-50 disabled:opacity-60"
            >
              {downloadingReport ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileDown className="h-4 w-4" />}
              {tl("Scarica report PDF")}
            </button>
          </div>

          {/* Per-slide cards */}
          {results?.results.map(slideResult => {
            const slide = slideResult.slide_config
            const type  = slide.type as SlideType
            const SIcon = SLIDE_ICON[type] || Zap
            const grad  = SLIDE_GRAD[type] || 'from-indigo-500 to-purple-600'
            return (
              <div key={slideResult.slide_index} className="bg-white rounded-2xl shadow-sm border border-slate-100 overflow-hidden">
                <div className={`bg-gradient-to-r ${grad} px-5 py-3.5 flex items-center gap-2`}>
                  <SIcon className="h-4 w-4 text-white/80" />
                  <span className="text-white/90 text-sm font-semibold">{SLIDE_LABEL[type]}</span>
                  <span className="ml-auto text-white/80 text-sm font-semibold">
                    {slideResult.responses.length} {slideResult.responses.length === 1 ? tl("risposta") : tl("risposte")}
                  </span>
                </div>
                <div className="px-6 py-5">
                  <p className="font-semibold text-slate-800 text-lg mb-5">{slide.question || slide.prompt}</p>
                  <SlideChart slide={slide} responses={slideResult.responses} isComplete />
                </div>
              </div>
            )
          })}

          {(!results || results.results.length === 0) && (
            <div className="text-center py-16 text-slate-400">
              <Zap className="h-14 w-14 mx-auto mb-4 opacity-15" />
              <p className="text-sm">{tl("Nessuna risposta raccolta.")}</p>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
