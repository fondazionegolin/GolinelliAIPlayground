import { SectionHeading } from '@/design/primitives/SectionHeading'
import { FrameFullscreenToggle } from '@/design/primitives/FrameFullscreen'
import { LibraryScopeFilter, type LibraryScope } from '@/design/primitives/ProjectLibrary'
import AchievementIcon, { ACHIEVEMENT_ICON_KEYS } from '@/components/live/AchievementIcon'
import { useState, useEffect, useRef } from 'react'
import { takeHandoff } from '@/lib/platformHandoff'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { motion, AnimatePresence, Reorder, useDragControls } from 'framer-motion'
import { liveInteractionApi, teacherApi, teacherbotsApi } from '@/lib/api'
import { useToast } from '@/components/ui/use-toast'
import { downloadLiveReport } from '@/lib/liveReport'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import LiveInteractionPublicShareModal from '@/components/teacher/LiveInteractionPublicShareModal'
import {
  Plus, Minus, Trash2, Play, ChevronDown,
  ListChecks, CloudLightning, MessageSquare, ThumbsUp, GripVertical,
  HelpCircle, X, SkipForward, BarChart2, Smartphone,
  ArrowRight, CheckCircle2, Zap, Pause, Sparkles, Loader2, FileUp, FileText, Bot, LockKeyhole,
  Copy, UsersRound,
} from '@/components/icons'
import LiveSessionList, { isOpenLobby } from '@/components/live/LiveSessionList'
import NewSessionDialog from '@/components/live/NewSessionDialog'
import EndSessionDialog from '@/components/live/EndSessionDialog'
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

const makeKey = (): string =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`

interface EditableSlide {
  key: string
  slide: Slide
}

const editableSlide = (slide: Slide): EditableSlide => ({ key: makeKey(), slide })

interface LiveInteractionItem {
  id: string
  title: string
  status: string
  slides_count: number
  slides_json?: Array<Slide | Record<string, unknown>>
  current_slide_index: number
  created_at: string
  interaction_type?: 'slides' | 'escape_room'
  public_enabled?: boolean
  started_at?: string | null
  updated_at?: string | null
  session_id?: string
  session_title?: string | null
  class_name?: string | null
}

interface EscapeTeacherbotItem {
  id: string
  name: string
  synopsis?: string | null
  enable_escape_room?: boolean
}

interface EscapeChallengeDraft {
  key: string
  false_statement: string
  is_true: boolean
  accepted_answers: string[]
  explanation: string
  achievement: { name: string; icon: string; description: string }
}

interface EscapeRoomDraft {
  title: string
  narrative_intro: string
  mission: string
  challenges: EscapeChallengeDraft[]
}

const emptyEscapeChallenge = (): EscapeChallengeDraft => ({
  key: makeKey(),
  false_statement: '',
  is_true: false,
  accepted_answers: [''],
  explanation: '',
  achievement: { name: 'Nuovo oggetto', icon: 'key', description: '' },
})

function normalizeEscapeDraft(raw: Record<string, unknown>): EscapeRoomDraft {
  const challenges = Array.isArray(raw.challenges) ? raw.challenges : []
  return {
    title: String(raw.title || 'Escape room'),
    narrative_intro: String(raw.narrative_intro || ''),
    mission: String(raw.mission || ''),
    challenges: challenges.map((item) => {
      const challenge = item as Record<string, unknown>
      const achievement = (challenge.achievement || {}) as Record<string, unknown>
      return {
        key: makeKey(),
        false_statement: String(challenge.false_statement || ''),
        is_true: challenge.is_true === true,
        accepted_answers: Array.isArray(challenge.accepted_answers) ? challenge.accepted_answers.map(String) : [''],
        explanation: String(challenge.explanation || ''),
        achievement: {
          name: String(achievement.name || tl("Oggetto misterioso")),
          icon: String(achievement.icon || 'key'),
          description: String(achievement.description || ''),
        },
      }
    }),
  }
}

const SLIDE_LABELS: Record<SlideType, string> = {
  mcq: tl("Risposta multipla"),
  wordwall: 'Word Wall',
  opinion: tl("Opinione libera"),
  feedback: tl("Feedback rapido"),
}

const SLIDE_ICONS: Record<SlideType, React.ElementType> = {
  mcq: ListChecks,
  wordwall: CloudLightning,
  opinion: MessageSquare,
  feedback: ThumbsUp,
}

const SLIDE_COLORS: Record<SlideType, string> = {
  mcq: 'bg-indigo-100 text-indigo-700 border-indigo-200',
  wordwall: 'bg-amber-100 text-amber-700 border-amber-200',
  opinion: 'bg-emerald-100 text-emerald-700 border-emerald-200',
  feedback: 'bg-rose-100 text-rose-700 border-rose-200',
}

function normalizeAiSlide(raw: Partial<Slide> & { type?: string }): Slide {
  const type: SlideType = (['mcq', 'wordwall', 'opinion', 'feedback'] as const).includes(raw?.type as SlideType)
    ? (raw.type as SlideType)
    : 'mcq'
  return { ...defaultSlide(type), ...raw, type }
}

function defaultSlide(type: SlideType): Slide {
  switch (type) {
    case 'mcq':      return { type, question: '', options: ['', '', '', ''], correct_option: null, max_seconds: 30, show_ranking: false }
    case 'wordwall': return { type, prompt: '', max_seconds: 60, max_words: 3 }
    case 'opinion':  return { type, prompt: '', max_seconds: 90 }
    case 'feedback': return { type, prompt: '', max_seconds: 30 }
  }
}

// ── Reference document (PDF) ──

interface ReferenceDoc {
  filename: string
  text: string
  charCount: number
  truncated: boolean
  pageCount: number
}

function ReferenceDocUploader({
  sessionId, value, onChange,
}: {
  sessionId: string
  value: ReferenceDoc | null
  onChange: (v: ReferenceDoc | null) => void
}) {
  const { toast } = useToast()
  const [uploading, setUploading] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  const handleFile = async (file: File) => {
    if (!file.name.toLowerCase().endsWith('.pdf')) {
      toast({ title: tl("Sono supportati solo file PDF"), variant: 'destructive' })
      return
    }
    setUploading(true)
    try {
      const res = await liveInteractionApi.extractReference(sessionId, file)
      onChange({
        filename: res.data.filename,
        text: res.data.reference_text,
        charCount: res.data.char_count,
        truncated: res.data.truncated,
        pageCount: res.data.page_count,
      })
      if (res.data.ocr_pages > 0) {
        toast({ title: `${tl("Pagine scansionate trascritte con OCR")}: ${res.data.ocr_pages}` })
      }
      if (res.data.ocr_skipped > 0) {
        toast({ title: `${tl("Pagine non trascritte")}: ${res.data.ocr_skipped}`, variant: 'destructive' })
      }
    } catch (err: unknown) {
      const detail = (err as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail
      toast({
        title: tl("Errore nel caricamento del PDF"),
        description: typeof detail === 'string' ? detail : undefined,
        variant: 'destructive',
      })
    } finally {
      setUploading(false)
    }
  }

  return (
    <div>
      <label className="text-xs font-medium text-slate-600 mb-1 block">{tl("Documento di riferimento (opzionale)")}</label>
      {!value ? (
        <>
          <input
            ref={inputRef}
            type="file"
            accept="application/pdf"
            className="hidden"
            onChange={e => {
              const f = e.target.files?.[0]
              if (f) handleFile(f)
              e.target.value = ''
            }}
          />
          <Button
            type="button" tone="neutral" surface="outline" density="compact"
            onClick={() => inputRef.current?.click()}
            disabled={uploading}
          >
            {uploading
              ? <><Loader2 className="h-3.5 w-3.5 animate-spin" /> {tl("Estraggo testo...")}</>
              : <><FileUp className="h-3.5 w-3.5" /> {tl("Carica PDF")}</>}
          </Button>
          <p className="text-[11px] text-slate-400 mt-1">{tl("L'AI ancorerà le proposte al contenuto del documento caricato.")}</p>
        </>
      ) : (
        <div className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs">
          <FileText className="h-3.5 w-3.5 text-indigo-600 flex-shrink-0" />
          <span className="flex-1 truncate text-slate-700 font-medium">{value.filename}</span>
          <span className="text-slate-400 flex-shrink-0">
            {value.pageCount ? `${value.pageCount} pag. · ` : ''}{value.charCount} car.{value.truncated ? ' (troncato)' : ''}
          </span>
          <button type="button" onClick={() => onChange(null)} className="text-slate-400 hover:text-red-500 flex-shrink-0">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </div>
  )
}

// ── Tutorial ──

const TUTORIAL_STEPS = [
  {
    num: 1,
    icon: Plus,
    grad: 'from-indigo-500 to-purple-600',
    ring: 'ring-indigo-400/40',
    glow: 'shadow-indigo-500/25',
    title: tl("Crea le slide"),
    desc: tl("Componi la tua sessione aggiungendo slide di 4 tipi: risposta multipla, word wall, opinione libera e feedback rapido. Ogni slide ha un timer personalizzabile."),
    visual: () => (
      <div className="space-y-2">
        {[
          { label: tl("Risposta multipla"), color: 'bg-indigo-400', text: 'bg-indigo-100 text-indigo-700' },
          { label: 'Word Wall',         color: 'bg-amber-400',  text: 'bg-amber-100 text-amber-700' },
          { label: tl("Opinione libera"),   color: 'bg-emerald-400',text: 'bg-emerald-100 text-emerald-700' },
          { label: tl("Feedback rapido"),   color: 'bg-rose-400',   text: 'bg-rose-100 text-rose-700' },
        ].map((item, i) => (
          <motion.div
            key={item.label}
            initial={{ opacity: 0, x: -14 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ delay: i * 0.12, type: 'spring', stiffness: 280 }}
            className="flex items-center gap-2.5 bg-white/10 rounded-xl px-3 py-2"
          >
            <div className={`w-2.5 h-2.5 rounded-full ${item.color} flex-shrink-0`} />
            <span className="text-sm text-white/90 font-medium">{item.label}</span>
            <div className="ml-auto flex gap-1">
              {[30, 40, 60, 20][i] > 0 && (
                <span className="text-xs text-white/40">{[30, 60, 90, 30][i]}s</span>
              )}
            </div>
          </motion.div>
        ))}
      </div>
    ),
  },
  {
    num: 2,
    icon: Play,
    grad: 'from-emerald-500 to-teal-600',
    ring: 'ring-emerald-400/40',
    glow: 'shadow-emerald-500/25',
    title: tl("Avvia in classe"),
    desc: tl("Con un click gli studenti connessi alla sessione vedono automaticamente la prima slide sul loro dispositivo — nessun codice da inserire."),
    visual: () => (
      <div className="flex items-center gap-4">
        {/* Teacher */}
        <div className="flex flex-col items-center gap-1.5">
          <div className="w-14 h-10 bg-white/15 rounded-xl flex items-center justify-center">
            <div className="w-9 h-6 bg-indigo-400/60 rounded-md" />
          </div>
          <span className="text-xs text-white/50">{tl("Docente")}</span>
          <motion.div
            animate={{ scale: [1, 1.08, 1] }}
            transition={{ repeat: Infinity, duration: 1.6, ease: 'easeInOut' }}
            className="flex items-center gap-1 bg-emerald-500/80 rounded-lg px-2 py-1"
          >
            <Play className="h-3 w-3 text-white" />
            <span className="text-xs text-white font-semibold">{tl("Avvia")}</span>
          </motion.div>
        </div>

        {/* Animated arrows */}
        <div className="flex flex-col gap-1.5">
          {[0, 1, 2].map(i => (
            <motion.div
              key={i}
              animate={{ x: [0, 5, 0], opacity: [0.4, 1, 0.4] }}
              transition={{ repeat: Infinity, duration: 1.2, delay: i * 0.2 }}
            >
              <ArrowRight className="h-4 w-4 text-emerald-400" />
            </motion.div>
          ))}
        </div>

        {/* Students */}
        <div className="flex flex-col gap-2 flex-1">
          {['Giulia', 'Marco', 'Sofia'].map((name, i) => (
            <motion.div
              key={name}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ delay: i * 0.25 + 0.3 }}
              className="flex items-center gap-2 bg-white/10 rounded-xl px-2.5 py-1.5"
            >
              <Smartphone className="h-3.5 w-3.5 text-white/60" />
              <span className="text-xs text-white/80">{name}</span>
              <motion.div
                animate={{ opacity: [0.4, 1, 0.4] }}
                transition={{ repeat: Infinity, duration: 2, delay: i * 0.4 }}
                className="ml-auto w-2 h-2 rounded-full bg-emerald-400"
              />
            </motion.div>
          ))}
        </div>
      </div>
    ),
  },
  {
    num: 3,
    icon: SkipForward,
    grad: 'from-amber-400 to-orange-500',
    ring: 'ring-amber-400/40',
    glow: 'shadow-amber-500/25',
    title: tl("Controlla live"),
    desc: tl("Dal pannello docente vedi le risposte aggiornarsi in tempo reale. Avanza slide per slide e monitora quanti studenti hanno risposto."),
    visual: () => {
      const bars = [
        { label: 'A', pct: 58, color: 'bg-indigo-400' },
        { label: 'B', pct: 25, color: 'bg-amber-400' },
        { label: 'C', pct: 12, color: 'bg-emerald-400' },
        { label: 'D', pct: 5,  color: 'bg-rose-400' },
      ]
      return (
        <div className="space-y-2.5">
          <div className="flex items-center gap-2 mb-1">
            <motion.div
              animate={{ opacity: [1, 0.4, 1] }}
              transition={{ repeat: Infinity, duration: 1.2 }}
              className="w-2 h-2 rounded-full bg-emerald-400"
            />
            <span className="text-xs text-white/60 font-medium">{tl("18 di 24 hanno risposto")}</span>
          </div>
          {bars.map((bar, i) => (
            <div key={bar.label} className="flex items-center gap-2">
              <span className="text-xs text-white/50 w-4 font-semibold">{bar.label}</span>
              <div className="flex-1 h-3.5 rounded-full bg-white/10 overflow-hidden">
                <motion.div
                  initial={{ width: 0 }}
                  animate={{ width: `${bar.pct}%` }}
                  transition={{ delay: i * 0.15, duration: 0.8, ease: 'easeOut' }}
                  className={`h-full rounded-full ${bar.color}`}
                />
              </div>
              <span className="text-xs text-white/40 tabular-nums w-7 text-right">{bar.pct}%</span>
            </div>
          ))}
        </div>
      )
    },
  },
  {
    num: 4,
    icon: BarChart2,
    grad: 'from-rose-500 to-pink-600',
    ring: 'ring-rose-400/40',
    glow: 'shadow-rose-500/25',
    title: tl("Leggi il report"),
    desc: 'A sessione conclusa trovi il report completo: grafici, word cloud, risposte testuali, classifica e tutti i dati esportati in JSON.',
    visual: () => (
      <div className="space-y-3">
        <motion.div
          initial={{ opacity: 0, y: -6 }}
          animate={{ opacity: 1, y: 0 }}
          className="flex items-center gap-2 bg-emerald-500/20 rounded-xl px-3 py-2"
        >
          <CheckCircle2 className="h-4 w-4 text-emerald-400 flex-shrink-0" />
          <span className="text-sm text-white/90 font-semibold">{tl("Sessione completata")}</span>
        </motion.div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {[
            { v: '24', l: tl("studenti") },
            { v: '4',  l: 'slide' },
            { v: '96', l: tl("risposte") },
          ].map(({ v, l }, i) => (
            <motion.div
              key={l}
              initial={{ opacity: 0, scale: 0.85 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ delay: i * 0.12 + 0.15, type: 'spring', stiffness: 260 }}
              className="bg-white/10 rounded-xl py-2.5 text-center"
            >
              <div className="text-xl font-semibold text-white">{v}</div>
              <div className="text-xs text-white/50">{l}</div>
            </motion.div>
          ))}
        </div>
        <div className="space-y-1.5">
          {[
            { e: '😊', pct: 62, color: 'bg-emerald-500' },
            { e: '😐', pct: 25, color: 'bg-amber-400' },
            { e: '😞', pct: 13, color: 'bg-red-400' },
          ].map((row, i) => (
            <div key={row.e} className="flex items-center gap-2">
              <span className="text-base w-6">{row.e}</span>
              <div className="flex-1 h-2.5 rounded-full bg-white/10 overflow-hidden">
                <motion.div
                  initial={{ width: 0 }}
                  animate={{ width: `${row.pct}%` }}
                  transition={{ delay: i * 0.15 + 0.4, duration: 0.7, ease: 'easeOut' }}
                  className={`h-full rounded-full ${row.color}`}
                />
              </div>
              <span className="text-xs text-white/40 w-7 text-right tabular-nums">{row.pct}%</span>
            </div>
          ))}
        </div>
      </div>
    ),
  },
]

function HowItWorks({ onDismiss }: { onDismiss: () => void }) {
  const [active, setActive] = useState(0)
  const [paused, setPaused] = useState(false)

  useEffect(() => {
    if (paused) return
    const id = setInterval(() => setActive(prev => (prev + 1) % TUTORIAL_STEPS.length), 3000)
    return () => clearInterval(id)
  }, [paused])

  const step = TUTORIAL_STEPS[active]
  const StepIcon = step.icon
  const Visual = step.visual

  return (
    <div
      className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-slate-900 via-slate-800 to-indigo-950 p-6 md:p-8 shadow-2xl mb-8"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      {/* Background decoration */}
      <div className="absolute top-0 right-0 w-72 h-72 bg-white/[0.02] rounded-full -translate-y-24 translate-x-20 pointer-events-none" />
      <div className="absolute bottom-0 left-0 w-48 h-48 bg-white/[0.02] rounded-full translate-y-16 -translate-x-10 pointer-events-none" />

      {/* Dismiss */}
      <button
        onClick={onDismiss}
        className="absolute top-4 right-4 w-8 h-8 rounded-full bg-white/10 hover:bg-white/20 flex items-center justify-center text-white/60 hover:text-white transition-colors"
        title={tl("Chiudi tutorial")}
      >
        <X className="h-4 w-4" />
      </button>
      <button
        onClick={() => setPaused(prev => !prev)}
        className="absolute top-4 right-14 w-8 h-8 rounded-full bg-white/10 hover:bg-white/20 flex items-center justify-center text-white/60 hover:text-white transition-colors"
        title={paused ? tl("Riprendi tutorial") : tl("Ferma tutorial")}
      >
        {paused ? <Play className="h-4 w-4" /> : <Pause className="h-4 w-4" />}
      </button>

      {/* Header */}
      <div className="mb-6">
        <div className="flex items-center gap-2 mb-1">
          <Zap className="h-4 w-4 text-indigo-400" />
          <span className="text-xs font-semibold text-indigo-400">Tutorial</span>
        </div>
        <h2 className="text-2xl font-semibold text-white leading-tight">
          {tl("Come funziona")}<br />Live Interaction
        </h2>
        <p className="text-white/50 text-sm mt-1">
          {tl("Coinvolgi la classe con domande interattive in tempo reale")}
        </p>
      </div>

      {/* Step indicators */}
      <div className="mb-6 grid grid-cols-2 gap-2 sm:grid-cols-4">
        {TUTORIAL_STEPS.map((s, i) => {
          const Icon = s.icon
          const isActive = i === active
          return (
            <button
              key={i}
              onClick={() => setActive(i)}
              className={`relative rounded-2xl p-3 flex flex-col items-center gap-2 transition duration-300 text-left ${
                isActive ? 'bg-white/15 ring-1 ' + s.ring : 'bg-white/5 hover:bg-white/10'
              }`}
            >
              <div className={`w-9 h-9 rounded-xl bg-gradient-to-br ${s.grad} flex items-center justify-center flex-shrink-0 ${isActive ? 'shadow-lg ' + s.glow : ''} transition duration-300`}>
                <Icon className="h-4.5 w-4.5 text-white" style={{ width: 18, height: 18 }} />
              </div>
              <span className={`text-xs font-semibold leading-tight text-center ${isActive ? 'text-white' : 'text-white/50'}`}>
                {s.title}
              </span>
              {isActive && (
                <motion.div
                  layoutId="step-indicator"
                  className={`absolute bottom-0 left-1/2 -translate-x-1/2 translate-y-px w-8 h-0.5 rounded-full bg-gradient-to-r ${s.grad}`}
                />
              )}
            </button>
          )
        })}
      </div>

      {/* Content area */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6 mb-6">
        {/* Description */}
        <AnimatePresence mode="wait">
          <motion.div
            key={`desc-${active}`}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.25 }}
            className="flex flex-col justify-center"
          >
            <div className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-gradient-to-r ${step.grad} mb-4 w-fit`}>
              <span className="text-xs font-semibold text-white">STEP {step.num}</span>
              <StepIcon className="h-3.5 w-3.5 text-white/80" />
            </div>
            <h3 className="text-xl font-semibold text-white mb-2">{step.title}</h3>
            <p className="text-white/60 text-sm leading-relaxed">{step.desc}</p>
          </motion.div>
        </AnimatePresence>

        {/* Mini visual */}
        <AnimatePresence mode="wait">
          <motion.div
            key={`visual-${active}`}
            initial={{ opacity: 0, scale: 0.96 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.96 }}
            transition={{ duration: 0.25 }}
            className="bg-white/5 rounded-2xl p-4 border border-white/10"
          >
            <Visual />
          </motion.div>
        </AnimatePresence>
      </div>

      {/* Footer */}
      <div className="flex items-center justify-between">
        {/* Progress dots */}
        <div className="flex gap-1.5">
          {TUTORIAL_STEPS.map((_, i) => (
            <button
              key={i}
              onClick={() => setActive(i)}
              className={`rounded-full transition duration-300 ${
                i === active ? 'w-5 h-1.5 bg-white/70' : 'w-1.5 h-1.5 bg-white/25 hover:bg-white/40'
              }`}
            />
          ))}
        </div>

        {/* Dismiss */}
        <button
          onClick={onDismiss}
          className="flex items-center gap-2 bg-white text-slate-800 font-semibold text-sm px-5 py-2.5 rounded-xl hover:bg-slate-100 transition-colors shadow-lg"
        >
          {tl("Ho capito, inizia. →")}
        </button>
      </div>
    </div>
  )
}

// ── Slide editor components ──

interface AssistProps {
  onAssist?: () => void
  assisting?: boolean
}

function AiAssistButton({ onAssist, assisting, disabled }: AssistProps & { disabled?: boolean }) {
  if (!onAssist) return null
  return (
    <button
      type="button"
      onClick={onAssist}
      disabled={assisting || disabled}
      className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:text-indigo-800 disabled:opacity-40 disabled:cursor-not-allowed"
      title={tl("Completa con l'aiuto dell'AI")}
    >
      {assisting ? <Loader2 className="h-3 w-3 animate-spin" /> : <Sparkles className="h-3 w-3" />}
      {assisting ? tl("Genero...") : tl("Aiuto AI")}
    </button>
  )
}

interface EditableOption {
  key: string
  value: string
}

function McqOptionRow({
  item, index, isCorrect, canDelete, onToggleCorrect, onChange, onDelete,
}: {
  item: EditableOption; index: number; isCorrect: boolean; canDelete: boolean
  onToggleCorrect: () => void; onChange: (v: string) => void; onDelete: () => void
}) {
  const dragControls = useDragControls()
  return (
    <Reorder.Item
      value={item}
      dragListener={false}
      dragControls={dragControls}
      whileDrag={{ scale: 1.02, boxShadow: '0 10px 24px rgba(23, 23, 23, 0.12)' }}
      className="relative z-0 list-none data-[dragging=true]:z-20"
    >
      <div className="flex items-center gap-2">
        <button
          type="button"
          aria-label={tl("Trascina per riordinare l'opzione {0}", index + 1)}
          title={tl("Trascina per cambiare posizione")}
          onPointerDown={event => { event.stopPropagation(); dragControls.start(event) }}
          className="flex h-6 w-5 flex-shrink-0 touch-none items-center justify-center text-slate-300 transition hover:bg-slate-100 hover:text-slate-600 rounded active:cursor-grabbing"
          style={{ cursor: 'grab' }}
        >
          <GripVertical className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={onToggleCorrect}
          className={`w-6 h-6 rounded-full border-2 flex-shrink-0 transition-colors ${isCorrect ? 'bg-emerald-500 border-emerald-500' : 'border-slate-300 hover:border-emerald-400'}`}
          title={tl("Segna come risposta corretta")}
        />
        <Input
          value={item.value}
          onChange={e => onChange(e.target.value)}
          placeholder={tl("Opzione {0}", String.fromCharCode(65 + index))}
          className="flex-1 h-8 text-sm"
        />
        {canDelete && (
          <button type="button" onClick={onDelete} className="text-slate-400 hover:text-red-500">
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
    </Reorder.Item>
  )
}

function McqEditor({ slide, onChange, onAssist, assisting }: { slide: Slide; onChange: (s: Slide) => void } & AssistProps) {
  const options = slide.options || ['', '', '', '']

  // Stable per-row identity for drag reordering, independent of (often duplicate/empty) option text.
  const keysRef = useRef<string[]>([])
  if (keysRef.current.length !== options.length) {
    keysRef.current = options.map((_, i) => keysRef.current[i] ?? makeKey())
  }
  const items: EditableOption[] = options.map((value, i) => ({ key: keysRef.current[i], value }))
  const correctKey = slide.correct_option != null ? items[slide.correct_option]?.key ?? null : null

  // correct_option is a plain index, so any add/remove/reorder must remap it to keep pointing at the same answer.
  const applyOptions = (newItems: EditableOption[], nextCorrectKey: string | null) => {
    keysRef.current = newItems.map(it => it.key)
    const newCorrect = nextCorrectKey != null ? newItems.findIndex(it => it.key === nextCorrectKey) : -1
    onChange({ ...slide, options: newItems.map(it => it.value), correct_option: newCorrect === -1 ? null : newCorrect })
  }

  return (
    <div className="space-y-3">
      <div>
        <div className="flex items-center justify-between mb-1">
          <label className="text-xs font-medium text-slate-600 block">{tl("Domanda")}</label>
          <AiAssistButton onAssist={onAssist} assisting={assisting} disabled={!(slide.question || '').trim()} />
        </div>
        <Textarea
          value={slide.question || ''}
          onChange={e => onChange({ ...slide, question: e.target.value })}
          placeholder={tl("Scrivi la domanda...")}
          className="resize-none"
          rows={2}
        />
      </div>
      <div>
        <label className="text-xs font-medium text-slate-600 mb-1 block">{tl("Opzioni di risposta")}</label>
        <Reorder.Group axis="y" values={items} onReorder={newItems => applyOptions(newItems, correctKey)} className="space-y-1.5">
          {items.map((item, i) => (
            <McqOptionRow
              key={item.key}
              item={item}
              index={i}
              isCorrect={correctKey === item.key}
              canDelete={items.length > 2}
              onToggleCorrect={() => applyOptions(items, correctKey === item.key ? null : item.key)}
              onChange={v => applyOptions(items.map((it, j) => j === i ? { ...it, value: v } : it), correctKey)}
              onDelete={() => applyOptions(items.filter((_, j) => j !== i), item.key === correctKey ? null : correctKey)}
            />
          ))}
        </Reorder.Group>
        {items.length < 6 && (
          <button
            type="button"
            onClick={() => applyOptions([...items, { key: makeKey(), value: '' }], correctKey)}
            className="mt-2 text-xs text-indigo-600 hover:text-indigo-800 flex items-center gap-1"
          >
            <Plus className="h-3 w-3" /> {tl("Aggiungi opzione")}
          </button>
        )}
      </div>
      <label className="flex items-center gap-2 text-xs text-slate-600 cursor-pointer">
        <input
          type="checkbox"
          checked={slide.show_ranking || false}
          onChange={e => onChange({ ...slide, show_ranking: e.target.checked })}
          className="rounded"
        />
        {tl("Mostra classifica velocità")}
      </label>
    </div>
  )
}

function WordwallEditor({ slide, onChange, onAssist, assisting }: { slide: Slide; onChange: (s: Slide) => void } & AssistProps) {
  return (
    <div className="space-y-3">
      <div>
        <div className="flex items-center justify-between mb-1">
          <label className="text-xs font-medium text-slate-600 block">Prompt</label>
          <AiAssistButton onAssist={onAssist} assisting={assisting} disabled={!(slide.prompt || '').trim()} />
        </div>
        <Textarea
          value={slide.prompt || ''}
          onChange={e => onChange({ ...slide, prompt: e.target.value })}
          placeholder={tl("Scrivi una parola che ti viene in mente quando pensi a...")}
          className="resize-none"
          rows={2}
        />
      </div>
      <div>
        <label className="text-xs font-medium text-slate-600 mb-1 block">{tl("Parole max per studente")}</label>
        <Input
          type="number" min={1} max={10}
          value={slide.max_words || 3}
          onChange={e => onChange({ ...slide, max_words: parseInt(e.target.value) || 3 })}
          className="w-24 h-8 text-sm"
        />
      </div>
    </div>
  )
}

function OpinionEditor({ slide, onChange, onAssist, assisting }: { slide: Slide; onChange: (s: Slide) => void } & AssistProps) {
  return (
    <div>
      <div className="flex items-center justify-between mb-1">
        <label className="text-xs font-medium text-slate-600 block">Prompt</label>
        <AiAssistButton onAssist={onAssist} assisting={assisting} disabled={!(slide.prompt || '').trim()} />
      </div>
      <Textarea
        value={slide.prompt || ''}
        onChange={e => onChange({ ...slide, prompt: e.target.value })}
        placeholder={tl("In una frase, cosa pensi di...")}
        className="resize-none"
        rows={2}
      />
    </div>
  )
}

function FeedbackEditor({ slide, onChange, onAssist, assisting }: { slide: Slide; onChange: (s: Slide) => void } & AssistProps) {
  return (
    <div>
      <div className="flex items-center justify-between mb-1">
        <label className="text-xs font-medium text-slate-600 block">{tl("Domanda")}</label>
        <AiAssistButton onAssist={onAssist} assisting={assisting} disabled={!(slide.prompt || '').trim()} />
      </div>
      <Textarea
        value={slide.prompt || ''}
        onChange={e => onChange({ ...slide, prompt: e.target.value })}
        placeholder={tl("Come hai trovato l'attività?")}
        className="resize-none"
        rows={2}
      />
    </div>
  )
}

function SlideCard({
  item, index, expanded, onToggle, onChange, onDelete, onDragStart, onAssist, assisting,
}: {
  item: EditableSlide; index: number; expanded: boolean
  onToggle: () => void; onChange: (s: Slide) => void; onDelete: () => void
  onDragStart: () => void
} & AssistProps) {
  const slide = item.slide
  const dragControls = useDragControls()
  const Icon = SLIDE_ICONS[slide.type]
  const colorCls = SLIDE_COLORS[slide.type]
  const title = slide.question || slide.prompt || `Slide ${index + 1}`

  return (
    <Reorder.Item
      value={item}
      dragListener={false}
      dragControls={dragControls}
      onDragStart={onDragStart}
      whileDrag={{ scale: 1.015, boxShadow: '0 18px 45px rgba(23, 23, 23, 0.16)' }}
      className="relative z-0 list-none rounded-xl data-[dragging=true]:z-20"
    >
    <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
      <div
        className="flex items-center gap-3 px-4 py-3 cursor-pointer hover:bg-slate-50 transition-colors"
        onClick={onToggle}
      >
        <button
          type="button"
          aria-label={tl("Trascina per riordinare la slide {0}", index + 1)}
          title={tl("Trascina per cambiare posizione")}
          onPointerDown={(event) => {
            event.stopPropagation()
            dragControls.start(event)
          }}
          onClick={event => event.stopPropagation()}
          className="-ml-1 flex h-8 w-7 flex-shrink-0 touch-none items-center justify-center rounded-lg text-slate-300 transition hover:bg-slate-100 hover:text-slate-600 active:cursor-grabbing"
          style={{ cursor: 'grab' }}
        >
          <GripVertical className="h-4 w-4" />
        </button>
        <span className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-xs font-medium border ${colorCls}`}>
          <Icon className="h-3 w-3" />
          {SLIDE_LABELS[slide.type]}
        </span>
        <span className="flex-1 text-sm text-slate-700 truncate">{title}</span>
        <span className="text-xs text-slate-400">{slide.max_seconds}s</span>
        <div className="flex items-center gap-1 ml-2" onClick={e => e.stopPropagation()}>
          <button onClick={onDelete} className="p-1 text-slate-400 hover:text-red-500">
            <Trash2 className="h-4 w-4" />
          </button>
        </div>
        <motion.span
          animate={{ rotate: expanded ? 180 : 0 }}
          transition={{ duration: 0.2, ease: 'easeInOut' }}
          className="flex h-4 w-4 items-center justify-center text-slate-400"
        >
          <ChevronDown className="h-4 w-4" />
        </motion.span>
      </div>

      <AnimatePresence initial={false}>
      {expanded && (
        <motion.div
          key="slide-editor"
          initial={{ height: 0, opacity: 0 }}
          animate={{ height: 'auto', opacity: 1 }}
          exit={{ height: 0, opacity: 0 }}
          transition={{
            height: { duration: 0.24, ease: [0.4, 0, 0.2, 1] },
            opacity: { duration: 0.16, ease: 'easeOut' },
          }}
          className="overflow-hidden"
        >
        <div className="border-t border-slate-100 bg-slate-50/50 px-4 py-4">
          <div className="space-y-4">
            {slide.type === 'mcq'      && <McqEditor slide={slide} onChange={onChange} onAssist={onAssist} assisting={assisting} />}
            {slide.type === 'wordwall' && <WordwallEditor slide={slide} onChange={onChange} onAssist={onAssist} assisting={assisting} />}
            {slide.type === 'opinion'  && <OpinionEditor slide={slide} onChange={onChange} onAssist={onAssist} assisting={assisting} />}
            {slide.type === 'feedback' && <FeedbackEditor slide={slide} onChange={onChange} onAssist={onAssist} assisting={assisting} />}
            <div>
              <label className="text-xs font-medium text-slate-600 mb-1 block">{tl("Tempo massimo (secondi)")}</label>
              <div className="inline-flex h-9 items-stretch overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
                <button
                  type="button"
                  onClick={() => onChange({ ...slide, max_seconds: Math.max(10, slide.max_seconds - 5) })}
                  disabled={slide.max_seconds <= 10}
                  className="flex w-9 items-center justify-center border-r border-slate-200 text-slate-500 transition hover:bg-slate-100 hover:text-slate-900 disabled:cursor-not-allowed disabled:opacity-35"
                  aria-label={tl("Riduci il tempo massimo di 5 secondi")}
                  title={tl("Riduci di 5 secondi")}
                >
                  <Minus className="h-3.5 w-3.5" />
                </button>
                <Input
                  type="number"
                  min={10}
                  max={600}
                  step={5}
                  value={slide.max_seconds}
                  onChange={event => {
                    const nextValue = Number.parseInt(event.target.value, 10)
                    if (Number.isFinite(nextValue)) {
                      onChange({ ...slide, max_seconds: Math.min(600, Math.max(10, nextValue)) })
                    }
                  }}
                  className="h-full w-16 rounded-none border-0 px-2 text-center text-sm shadow-none focus-visible:ring-0"
                  aria-label={tl("Tempo massimo in secondi")}
                />
                <button
                  type="button"
                  onClick={() => onChange({ ...slide, max_seconds: Math.min(600, slide.max_seconds + 5) })}
                  disabled={slide.max_seconds >= 600}
                  className="flex w-9 items-center justify-center border-l border-slate-200 text-slate-500 transition hover:bg-slate-100 hover:text-slate-900 disabled:cursor-not-allowed disabled:opacity-35"
                  aria-label={tl("Aumenta il tempo massimo di 5 secondi")}
                  title={tl("Aumenta di 5 secondi")}
                >
                  <Plus className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </div>
        </div>
        </motion.div>
      )}
      </AnimatePresence>
    </div>
    </Reorder.Item>
  )
}

// ── Editor panel ──

function InteractionEditor({
  sessionId, interactionId, onSaved, onCancel, prefillTitle, prefillSlides,
}: {
  sessionId: string; interactionId: string | null; onSaved: () => void; onCancel: () => void
  prefillTitle?: string; prefillSlides?: Slide[]
}) {
  const { toast } = useToast()
  const queryClient = useQueryClient()
  const navigate = useNavigate()

  const [title, setTitle] = useState(() => prefillTitle || '')
  const [slides, setSlides] = useState<EditableSlide[]>(() => (prefillSlides || []).map(editableSlide))
  const [expandedIdx, setExpandedIdx] = useState<number | null>(0)
  const [showTypeMenu, setShowTypeMenu] = useState(false)
  const [assistingKey, setAssistingKey] = useState<string | null>(null)
  const [reference, setReference] = useState<ReferenceDoc | null>(null)
  const [showRegen, setShowRegen] = useState(false)

  const { data: existing, isLoading } = useQuery({
    queryKey: ['live-interaction', interactionId],
    queryFn: () => liveInteractionApi.get(interactionId!).then(r => r.data),
    enabled: !!interactionId,
  })

  useEffect(() => {
    if (existing) {
      setTitle(existing.title)
      setSlides(((existing.slides_json || []) as Slide[]).map(editableSlide))
    }
  }, [existing])

  const saveMutation = useMutation({
    mutationFn: async () => {
      const slidesJson = slides.map(item => item.slide)
      if (interactionId) return liveInteractionApi.update(interactionId, { title, slides_json: slidesJson })
      return liveInteractionApi.create({ session_id: sessionId, title, slides_json: slidesJson })
    },
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['live-interactions', sessionId] })
      toast({ title: tl("Salvato") })
      onSaved()
      if (!interactionId) navigate(`/teacher/live-interaction/${res.data.id}/control`)
    },
    onError: () => toast({ title: tl("Errore durante il salvataggio"), variant: 'destructive' }),
  })

  const addSlide = (type: SlideType) => {
    setSlides(prev => [...prev, editableSlide(defaultSlide(type))])
    setExpandedIdx(slides.length)
    setShowTypeMenu(false)
  }
  const updateSlide = (i: number, s: Slide) => setSlides(prev => prev.map((item, j) => j === i ? { ...item, slide: s } : item))
  const deleteSlide = (i: number) => setSlides(prev => prev.filter((_, j) => j !== i))

  const handleAssist = async (i: number) => {
    const item = slides[i]
    const draftText = (item.slide.question || item.slide.prompt || '').trim()
    if (!draftText) return
    setAssistingKey(item.key)
    try {
      const res = await liveInteractionApi.assistSlide({
        slide_type: item.slide.type,
        draft_text: draftText,
        session_id: sessionId,
        other_slides: slides.map(s => s.slide),
        reference_text: reference?.text,
      })
      updateSlide(i, { ...item.slide, ...res.data })
    } catch {
      toast({ title: tl("Errore durante l'aiuto AI"), variant: 'destructive' })
    } finally {
      setAssistingKey(null)
    }
  }

  if (isLoading) return <div className="p-8 text-center text-slate-400">{tl("Caricamento...")}</div>

  return (
    <div className="space-y-6">
      <div>
        <label className="text-sm font-medium text-slate-700 mb-1 block">{tl("Titolo sessione")}</label>
        <Input
          value={title}
          onChange={e => setTitle(e.target.value)}
          placeholder={tl("Es. Quiz di storia dell'arte")}
          className="text-base"
        />
      </div>

      <ReferenceDocUploader sessionId={sessionId} value={reference} onChange={setReference} />

      <div className="flex items-center justify-between gap-3 rounded-2xl bg-violet-50/60 px-4 py-3">
        <p className="text-sm text-slate-600"><strong>{slides.length}</strong> {slides.length === 1 ? 'slide' : 'slide'} {tl("· puoi modificarle, aggiungerne o far rifare il set all’AI.")}</p>
        <Button tone="accent" surface="outline" density="compact" onClick={() => setShowRegen(true)}><Sparkles className="h-4 w-4" /> {slides.length ? tl("Rigenera con AI") : tl("Genera con AI")}</Button>
      </div>
      {showRegen && (
        <StructureAssistModal
          sessionId={sessionId}
          initialTopic={title}
          previousSlides={slides.length ? slides.map(item => item.slide) : undefined}
          onClose={() => setShowRegen(false)}
          onGenerated={(result, mode) => {
            const generated = (result.slides || []).map(editableSlide)
            setSlides(prev => mode === 'append' ? [...prev, ...generated] : generated)
            if (!title.trim() && result.title) setTitle(result.title)
            setExpandedIdx(null)
            setShowRegen(false)
          }}
        />
      )}

      <Reorder.Group axis="y" values={slides} onReorder={setSlides} className="space-y-2">
        {slides.map((item, i) => (
          <SlideCard
            key={item.key}
            item={item} index={i}
            expanded={expandedIdx === i}
            onToggle={() => setExpandedIdx(expandedIdx === i ? null : i)}
            onChange={s => updateSlide(i, s)}
            onDelete={() => deleteSlide(i)}
            onDragStart={() => setExpandedIdx(null)}
            onAssist={() => handleAssist(i)}
            assisting={assistingKey === item.key}
          />
        ))}
      </Reorder.Group>

      <div className="sticky bottom-0 z-30 space-y-3 border-t border-slate-100 bg-white/95 py-3 backdrop-blur">
      <div className="relative">
        <Button
          variant="outline"
          onClick={() => setShowTypeMenu(v => !v)}
          className="w-full border-dashed border-slate-300 text-slate-600 hover:border-indigo-400 hover:text-indigo-600"
        >
          <Plus className="h-4 w-4 mr-2" /> {tl("Aggiungi slide")}
        </Button>
        {showTypeMenu && (
          <div className="absolute bottom-full mb-1 left-0 right-0 bg-white rounded-xl shadow-lg border border-slate-200 z-20 p-2 grid grid-cols-2 gap-1">
            {(Object.keys(SLIDE_LABELS) as SlideType[]).map(type => {
              const Icon = SLIDE_ICONS[type]
              return (
                <button
                  key={type}
                  onClick={() => addSlide(type)}
                  className={`flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-medium border transition-colors ${SLIDE_COLORS[type]} hover:opacity-80`}
                >
                  <Icon className="h-4 w-4" /> {SLIDE_LABELS[type]}
                </button>
              )
            })}
          </div>
        )}
      </div>

      <div className="flex justify-end gap-3">
        <Button tone="neutral" surface="ghost" onClick={onCancel}>{tl("Annulla")}</Button>
        <Button
          tone="accent" surface="solid"
          onClick={() => saveMutation.mutate()}
          disabled={!title.trim() || slides.length === 0 || saveMutation.isPending}
        >
          {saveMutation.isPending ? tl("Salvataggio...") : interactionId ? tl("Salva modifiche") : tl("Salva e vai al pannello →")}
        </Button>
      </div>
      </div>
    </div>
  )
}

// ── AI structure suggestion modal ──

function StructureAssistModal({
  sessionId, onClose, onGenerated, initialTopic = '', previousSlides,
}: {
  sessionId: string; onClose: () => void
  onGenerated: (result: { title: string; slides: Slide[] }, mode: 'replace' | 'append') => void
  initialTopic?: string
  previousSlides?: Slide[]
}) {
  const { toast } = useToast()
  const [topic, setTopic] = useState(initialTopic)
  const [numSlides, setNumSlides] = useState(previousSlides?.length || 5)
  const [mode, setMode] = useState<'replace' | 'append'>('replace')
  const [loading, setLoading] = useState(false)
  const [reference, setReference] = useState<ReferenceDoc | null>(null)

  const handleGenerate = async () => {
    if (!topic.trim()) return
    setLoading(true)
    try {
      const res = await liveInteractionApi.assistStructure({
        session_id: sessionId,
        topic: topic.trim(),
        num_slides: numSlides,
        reference_text: reference?.text,
        previous_slides: previousSlides?.length ? previousSlides : undefined,
      })
      onGenerated(res.data, mode)
    } catch {
      toast({ title: tl("Errore durante la generazione"), variant: 'destructive' })
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-2xl w-full max-w-lg shadow-xl">
        <div className="flex items-center justify-between p-6 border-b border-slate-100">
          <div className="flex items-center gap-2">
            <Sparkles className="h-5 w-5 text-indigo-600" />
            <h2 className="text-lg font-semibold text-slate-800">{tl("Suggerisci struttura con AI")}</h2>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-600">
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="p-6 space-y-4">
          <div>
            <label className="text-xs font-medium text-slate-600 mb-1 block">{tl("Argomento della sessione")}</label>
            <Textarea
              value={topic}
              onChange={e => setTopic(e.target.value)}
              placeholder={tl("Es. La Rivoluzione Francese, i verbi irregolari inglesi, il ciclo dell'acqua...")}
              className="resize-none"
              rows={3}
              autoFocus
            />
          </div>
          <div>
            <label className="text-xs font-medium text-slate-600 mb-1 block">{tl("Numero di slide")}</label>
            <Input
              type="number" min={1} max={15}
              value={numSlides}
              onChange={e => setNumSlides(Math.min(15, Math.max(1, parseInt(e.target.value) || 5)))}
              className="w-24 h-8 text-sm"
            />
          </div>
          {previousSlides && previousSlides.length > 0 && (
            <div className="flex gap-2 text-sm">
              <button type="button" onClick={() => setMode('replace')} className={`flex-1 rounded-xl px-3 py-2 font-semibold ${mode === 'replace' ? 'ui-segment-active' : 'ds-control'}`}>{tl("Sostituisci le slide attuali")}</button>
              <button type="button" onClick={() => setMode('append')} className={`flex-1 rounded-xl px-3 py-2 font-semibold ${mode === 'append' ? 'ui-segment-active' : 'ds-control'}`}>{tl("Aggiungi in fondo")}</button>
            </div>
          )}
          <ReferenceDocUploader sessionId={sessionId} value={reference} onChange={setReference} />
          <p className="text-xs text-slate-400">
            {tl("L'AI proporrà titolo e sequenza di slide (tipi variati) tenendo conto delle altre sessioni live già svolte in questa classe")}{reference ? tl(" e del documento caricato") : ''}{tl(". Potrai modificare tutto prima di salvare.")}
          </p>
        </div>

        <div className="flex justify-end gap-3 p-6 border-t border-slate-100">
          <Button tone="neutral" surface="ghost" onClick={onClose}>{tl("Annulla")}</Button>
          <Button tone="accent" surface="solid" onClick={handleGenerate} disabled={!topic.trim() || loading}>
            {loading ? <><Loader2 className="h-4 w-4 animate-spin" /> {tl("Genero...")}</> : <><Sparkles className="h-4 w-4" /> {tl("Genera struttura")}</>}
          </Button>
        </div>
      </div>
    </div>
  )
}

interface AudienceOption {
  id: string
  title: string
  className: string
  status: string
}

function DuplicateForAudienceModal({
  item, currentSessionId, onClose, onDuplicated,
}: {
  item: LiveInteractionItem
  currentSessionId: string
  onClose: () => void
  onDuplicated: (targetSessionId: string) => void
}) {
  const { toast } = useToast()
  const [targetSessionId, setTargetSessionId] = useState('')
  const { data: audiences = [], isLoading } = useQuery<AudienceOption[]>({
    queryKey: ['live-interaction-audiences'],
    queryFn: async () => {
      const classes = (await teacherApi.getClasses()).data as Array<{ id: string; name: string }>
      const groups = await Promise.all(classes.map(async classroom => {
        const sessions = (await teacherApi.getSessions(classroom.id)).data as Array<{ id: string; title?: string; name?: string; status: string }>
        // The session the activity already lives in is always offered (even if paused): duplicating in place is a normal use.
        return sessions
          .filter(session => session.status === 'active' || session.id === currentSessionId)
          .map(session => ({ id: session.id, title: session.title || session.name || tl("Sessione"), className: classroom.name, status: session.status }))
      }))
      const all = groups.flat()
      return [...all.filter(a => a.id === currentSessionId), ...all.filter(a => a.id !== currentSessionId)]
    },
  })
  // Choose the current session by default, so «Duplica» works in one click.
  useEffect(() => { if (!targetSessionId && audiences.some(a => a.id === currentSessionId)) setTargetSessionId(currentSessionId) }, [audiences, currentSessionId, targetSessionId])
  const duplicate = useMutation({
    mutationFn: () => liveInteractionApi.duplicate(item.id, {
      target_session_id: targetSessionId,
      // Same session: tell the copy apart from the original.
      title: targetSessionId === currentSessionId ? `${item.title} (copia)` : undefined,
    }),
    onSuccess: () => {
      onDuplicated(targetSessionId)
      toast({ title: tl("Sessione duplicata come nuova bozza") })
      onClose()
    },
    onError: () => toast({ title: tl("Non è stato possibile duplicare il quiz"), variant: 'destructive' }),
  })

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-4 backdrop-blur-sm" onMouseDown={onClose}>
      <div className="w-full max-w-lg rounded-3xl bg-white p-6 shadow-2xl" onMouseDown={event => event.stopPropagation()}>
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="text-xs font-semibold text-violet-600">{tl("Duplica sessione")}</p>
            <h2 className="mt-1 text-xl font-semibold text-slate-900">{tl("Duplica “")}{item.title}”</h2>
            <p className="mt-1 text-sm text-slate-500">{tl("Contenuti e impostazioni verranno copiati in una nuova bozza, senza risposte o risultati precedenti.")}</p>
          </div>
          <button onClick={onClose} className="rounded-xl p-2 text-slate-400 hover:bg-slate-100" aria-label={tl("Chiudi")}><X className="h-5 w-5" /></button>
        </div>
        <div className="mt-5 max-h-64 space-y-2 overflow-y-auto">
          {isLoading && <div className="flex justify-center py-8"><Loader2 className="h-5 w-5 animate-spin text-violet-600" /></div>}
          {!isLoading && audiences.map(audience => (
            <button key={audience.id} type="button" onClick={() => setTargetSessionId(audience.id)} className={`flex w-full items-center gap-3 rounded-2xl border p-3.5 text-left transition ${targetSessionId === audience.id ? 'border-violet-400 bg-violet-50 ring-2 ring-violet-100' : 'border-slate-200 hover:border-violet-200'}`}>
              <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-slate-100 text-slate-600"><UsersRound className="h-5 w-5" /></span>
              <span className="min-w-0 flex-1"><span className="block break-words font-semibold text-slate-900">{audience.title}{audience.id === currentSessionId && <span className="ml-2 rounded-full bg-violet-100 px-2 py-0.5 text-[10px] font-semibold text-violet-700">{tl("Questa sessione")}</span>}</span><span className="mt-0.5 block break-words text-xs text-slate-500">{audience.className}</span></span>
            </button>
          ))}
          {!isLoading && audiences.length === 0 && <p className="rounded-2xl bg-slate-50 p-5 text-center text-sm text-slate-500">{tl("Non ci sono sessioni disponibili.")}</p>}
        </div>
        <div className="mt-6 flex items-center justify-center gap-3">
          <Button tone="neutral" surface="ghost" onClick={onClose}>{tl("Annulla")}</Button>
          <Button tone="accent" surface="solid" onClick={() => duplicate.mutate()} disabled={!targetSessionId || duplicate.isPending}>
            {duplicate.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Copy className="h-4 w-4" />}
            {duplicate.isPending ? tl("Duplicazione…") : tl("Crea bozza")}
          </Button>
        </div>
      </div>
    </div>
  )
}

function EscapeRoomDraftEditor({
  draft, onChange, onBack, onPublish, publishing, publishLabel, onRegenerate, regenerating,
}: {
  draft: EscapeRoomDraft
  onChange: (draft: EscapeRoomDraft) => void
  onBack?: () => void
  onPublish: () => void
  publishing: boolean
  publishLabel?: string
  onRegenerate?: (options: { count: number; instructions: string }) => void
  regenerating?: boolean
}) {
  const [regenCount, setRegenCount] = useState(Math.min(10, Math.max(1, draft.challenges.length || 5)))
  const [regenInstructions, setRegenInstructions] = useState('')
  const updateChallenge = (index: number, patch: Partial<EscapeChallengeDraft>) => {
    onChange({ ...draft, challenges: draft.challenges.map((challenge, current) => current === index ? { ...challenge, ...patch } : challenge) })
  }
  const valid = Boolean(
    draft.title.trim() && draft.challenges.length &&
    draft.challenges.every(challenge => challenge.false_statement.trim() && (challenge.is_true || challenge.accepted_answers.some(answer => answer.trim())))
  )

  return (
    <>
      <div className="mt-5 flex-1 space-y-5 overflow-y-auto border-y border-slate-100 px-6 py-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <label className="mb-1 block text-xs font-semibold text-slate-600">{tl("Titolo")}</label>
            <Input value={draft.title} onChange={event => onChange({ ...draft, title: event.target.value })} placeholder={tl("Titolo dell’escape room")} />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-600">{tl("Introduzione narrativa")}</label>
            <Textarea rows={4} value={draft.narrative_intro} onChange={event => onChange({ ...draft, narrative_intro: event.target.value })} placeholder={tl("L’ambientazione che accoglie gli studenti…")} />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-600">{tl("Missione")}</label>
            <Textarea rows={4} value={draft.mission} onChange={event => onChange({ ...draft, mission: event.target.value })} placeholder={tl("L’obiettivo da completare…")} />
          </div>
        </div>

        {onRegenerate && (
          <div className="rounded-2xl border border-violet-100 bg-violet-50/60 p-4">
            <p className="text-sm font-semibold text-violet-900">{tl("Rifai gli indizi con l’AI")}</p>
            <p className="mt-0.5 text-xs text-slate-500">{tl("Genera un nuovo set (diverso dall’attuale) con il numero di indizi che preferisci. Potrai ancora modificarlo.")}</p>
            <div className="mt-3 flex flex-wrap items-end gap-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600">{tl("Numero di indizi")}</label>
                <Input type="number" min={1} max={10} value={regenCount} onChange={event => setRegenCount(Math.min(10, Math.max(1, parseInt(event.target.value) || 5)))} className="h-9 w-24" />
              </div>
              <div className="min-w-[200px] flex-1">
                <label className="mb-1 block text-xs font-medium text-slate-600">{tl("Indicazioni (facoltative)")}</label>
                <Input value={regenInstructions} onChange={event => setRegenInstructions(event.target.value)} placeholder={tl("Es. più difficili, focus sul Rinascimento…")} className="h-9" />
              </div>
              <Button tone="accent" surface="solid" disabled={regenerating} onClick={() => {
                if (!draft.challenges.length || confirm(tl("Gli indizi attuali verranno sostituiti da un nuovo set. Continuare?"))) onRegenerate({ count: regenCount, instructions: regenInstructions })
              }}>
                {regenerating ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
                {regenerating ? tl("Genero…") : tl("Rigenera set")}
              </Button>
            </div>
          </div>
        )}

        <div className="flex items-center justify-between">
          <div>
            <h3 className="font-semibold text-slate-900">{tl("Indizi e ricompense ·")} {draft.challenges.length}</h3>
            <p className="text-xs text-slate-500">{tl("Puoi cambiare testi, soluzioni accettate e oggetti conquistati.")}</p>
          </div>
          <Button tone="neutral" surface="outline" density="compact" onClick={() => onChange({ ...draft, challenges: [...draft.challenges, emptyEscapeChallenge()] })}>
            <Plus className="h-3.5 w-3.5" /> {tl("Aggiungi indizio")}
          </Button>
        </div>

        <div className="space-y-4">
          {draft.challenges.map((challenge, index) => (
            <section key={challenge.key} className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4">
              <div className="mb-3 flex items-center justify-between">
                <span className="flex h-7 items-center rounded-full bg-violet-100 px-3 text-xs font-semibold text-violet-700">INDIZIO {index + 1}</span>
                <button type="button" disabled={draft.challenges.length === 1} onClick={() => onChange({ ...draft, challenges: draft.challenges.filter((_, current) => current !== index) })} className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-30" aria-label={tl("Elimina indizio {0}", index + 1)}><Trash2 className="h-4 w-4" /></button>
              </div>
              <div className="space-y-3">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600">{tl("Affermazione (con un dato alterato, oppure vera)")}</label>
                  <Textarea rows={3} value={challenge.false_statement} onChange={event => updateChallenge(index, { false_statement: event.target.value })} />
                </div>
                <label className="flex items-center gap-2 text-sm text-slate-700"><input type="checkbox" checked={challenge.is_true} onChange={event => updateChallenge(index, { is_true: event.target.checked })} className="h-4 w-4 rounded border-slate-300" /> {tl("L’affermazione è interamente vera")} <span className="text-xs text-slate-400">{tl("(lo studente deve scrivere «è vero»)")}</span></label>
                {!challenge.is_true && <div>
                  <div className="mb-1 flex items-center justify-between"><label className="text-xs font-medium text-slate-600">{tl("Soluzioni accettate")}</label><button type="button" onClick={() => updateChallenge(index, { accepted_answers: [...challenge.accepted_answers, ''] })} className="text-xs font-semibold text-violet-600 hover:text-violet-800">{tl("+ Variante")}</button></div>
                  <div className="space-y-2">
                    {challenge.accepted_answers.map((answer, answerIndex) => (
                      <div key={answerIndex} className="flex gap-2">
                        <Input value={answer} onChange={event => updateChallenge(index, { accepted_answers: challenge.accepted_answers.map((current, i) => i === answerIndex ? event.target.value : current) })} placeholder={answerIndex ? tl("Variante equivalente") : tl("Risposta corretta")} />
                        {challenge.accepted_answers.length > 1 && <button type="button" onClick={() => updateChallenge(index, { accepted_answers: challenge.accepted_answers.filter((_, i) => i !== answerIndex) })} className="text-slate-400 hover:text-rose-600"><X className="h-4 w-4" /></button>}
                      </div>
                    ))}
                  </div>
                </div>}
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600">{tl("Spiegazione dopo la risposta")}</label>
                  <Textarea rows={2} value={challenge.explanation} onChange={event => updateChallenge(index, { explanation: event.target.value })} />
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-[auto_1fr_1.5fr]">
                  <div><label className="mb-1 block text-xs font-medium text-slate-600">{tl("Icona")}</label><div className="flex flex-wrap gap-1">{ACHIEVEMENT_ICON_KEYS.map(key => <button key={key} type="button" onClick={() => updateChallenge(index, { achievement: { ...challenge.achievement, icon: key } })} className={`rounded-xl p-0.5 ${challenge.achievement.icon === key ? 'ring-2 ring-violet-500' : 'opacity-60 hover:opacity-100'}`}><AchievementIcon icon={key} size={26} /></button>)}</div></div>
                  <div><label className="mb-1 block text-xs font-medium text-slate-600">{tl("Ricompensa")}</label><Input value={challenge.achievement.name} onChange={event => updateChallenge(index, { achievement: { ...challenge.achievement, name: event.target.value } })} /></div>
                  <div className="col-span-2 sm:col-span-1"><label className="mb-1 block text-xs font-medium text-slate-600">{tl("Effetto narrativo")}</label><Input value={challenge.achievement.description} onChange={event => updateChallenge(index, { achievement: { ...challenge.achievement, description: event.target.value } })} /></div>
                </div>
              </div>
            </section>
          ))}
        </div>
      </div>
      <div className="flex items-center justify-between gap-3 p-6">
        {onBack ? <Button tone="neutral" surface="ghost" onClick={onBack}>{tl("← Cambia Teacherbot")}</Button> : <span />}
        <Button tone="accent" surface="solid" disabled={!valid || publishing} onClick={onPublish}>
          {publishing ? <Loader2 className="h-4 w-4 animate-spin" /> : <LockKeyhole className="h-4 w-4" />}
          {publishing ? (publishLabel ? tl("Salvataggio…") : tl("Pubblicazione…")) : tl("{0} · {1} indizi", publishLabel || 'Pubblica Escape room', draft.challenges.length)}
        </Button>
      </div>
    </>
  )
}

export function EscapeRoomEditDialog({ interactionId, onClose, onSaved }: {
  interactionId: string
  onClose: () => void
  onSaved?: () => void
}) {
  const { toast } = useToast()
  const queryClient = useQueryClient()
  const [draft, setDraft] = useState<EscapeRoomDraft | null>(null)

  const { data } = useQuery({
    queryKey: ['live-interaction', interactionId, 'escape-edit'],
    queryFn: () => liveInteractionApi.get(interactionId).then(r => r.data),
    staleTime: 0,
    gcTime: 0,
  })
  useEffect(() => {
    if (!data || draft) return
    const config = (data.escape_config || {}) as Record<string, unknown>
    setDraft(normalizeEscapeDraft({
      title: data.title,
      narrative_intro: config.narrative_intro,
      mission: config.mission,
      challenges: data.slides_json,
    }))
  }, [data]) // eslint-disable-line react-hooks/exhaustive-deps

  const errorToast = (fallback: string) => (error: unknown) => {
    const detail = (error as { response?: { data?: { detail?: string } } })?.response?.data?.detail
    toast({ title: detail || fallback, variant: 'destructive' })
  }

  const regenerate = useMutation({
    mutationFn: (options: { count: number; instructions: string }) => liveInteractionApi.regenerateEscape(interactionId, {
      num_steps: options.count,
      instructions: options.instructions.trim() || undefined,
      avoid_current: true,
    }),
    onSuccess: response => setDraft(prev => {
      const next = normalizeEscapeDraft(response.data)
      return prev ? { ...next, title: prev.title, narrative_intro: prev.narrative_intro || next.narrative_intro, mission: prev.mission || next.mission } : next
    }),
    onError: errorToast(tl("Impossibile rigenerare gli indizi")),
  })

  const save = useMutation({
    mutationFn: () => liveInteractionApi.update(interactionId, {
      title: draft!.title,
      narrative_intro: draft!.narrative_intro,
      mission: draft!.mission,
      challenges: draft!.challenges.map(({ key: _key, ...challenge }) => challenge),
    }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['live-interactions'] })
      queryClient.invalidateQueries({ queryKey: ['live-interaction', interactionId] })
      toast({ title: tl("Escape Room aggiornata") })
      onSaved?.()
      onClose()
    },
    onError: errorToast(tl("Impossibile salvare le modifiche")),
  })

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/45 p-4 backdrop-blur-sm" onMouseDown={onClose}>
      <div className="ds-popover flex max-h-[92vh] w-full max-w-3xl flex-col rounded-[var(--ds-radius-panel)]" onMouseDown={event => event.stopPropagation()}>
        <div className="flex items-start justify-between gap-4">
          <div className="px-6 pt-6">
            <p className="text-xs font-semibold text-violet-600">Live Escape Room</p>
            <h2 className="mt-1 text-xl font-semibold text-slate-900">{tl("Modifica escape room")}</h2>
            <p className="mt-1 text-sm text-slate-500">{tl("Fino all’avvio puoi cambiare testi, numero di indizi e rigenerare il set.")}</p>
          </div>
          <button onClick={onClose} className="mr-5 mt-5 rounded-lg p-1 text-slate-400 hover:bg-slate-100" aria-label={tl("Chiudi")}><X className="h-5 w-5" /></button>
        </div>
        {!draft ? (
          <div className="flex items-center justify-center gap-2 p-16 text-slate-400"><Loader2 className="h-5 w-5 animate-spin" /> {tl("Caricamento…")}</div>
        ) : (
          <EscapeRoomDraftEditor
            draft={draft}
            onChange={setDraft}
            onPublish={() => save.mutate()}
            publishing={save.isPending}
            publishLabel={tl("Salva modifiche")}
            onRegenerate={options => regenerate.mutate(options)}
            regenerating={regenerate.isPending}
          />
        )}
      </div>
    </div>
  )
}

// ── Main page ──

export default function LiveInteractionBuilderPage({ sessionId }: { sessionId?: string }) {
  const navigate = useNavigate()
  const { toast } = useToast()
  const queryClient = useQueryClient()

  const storedSession = (() => {
    try { return JSON.parse(localStorage.getItem('teacher_selected_session') || 'null') } catch { return null }
  })()
  const activeSessionId = sessionId || storedSession?.id || null

  const [editingId, setEditingId] = useState<string | null>(null)
  // Session of the item being edited (it may live in another session when browsing «Tutti i miei»).
  const [editingSessionId, setEditingSessionId] = useState<string | null>(null)
  // Teacher filter: this session's activities, or every activity they made in all classes and sessions.
  // The landing lists the teacher's modules (owner request 2026-12-11): each module keeps its runs in every class.
  const [scopeChoice, setScopeChoice] = useState<LibraryScope>(() => {
    try { return window.localStorage.getItem('live-library-scope-v2') === 'session' ? 'session' : 'mine' } catch { return 'mine' }
  })
  const scope: LibraryScope = activeSessionId ? scopeChoice : 'mine'
  const changeScope = (next: LibraryScope) => {
    setScopeChoice(next)
    try { window.localStorage.setItem('live-library-scope-v2', next) } catch { /* storage unavailable */ }
  }
  const [creating, setCreating] = useState(false)
  const [showTutorial, setShowTutorial] = useState(false) // on demand only: opened with the «?» button
  const [showNewSessionModal, setShowNewSessionModal] = useState(false)
  const [showStructureModal, setShowStructureModal] = useState(false)
  const [handoffTopic, setHandoffTopic] = useState('')
  // Agentic hand-off from the support chat: the AI structure dialog opens with the topic (and source text) already written.
  useEffect(() => {
    const handoff = takeHandoff(['live_interaction'])
    if (!handoff || !activeSessionId) return
    setHandoffTopic([handoff.brief, handoff.source ? `\n\nMateriale di partenza:\n${handoff.source.slice(0, 3500)}` : ''].join(''))
    setShowStructureModal(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const [showEscapeModal, setShowEscapeModal] = useState(false)
  const [selectedEscapeBot, setSelectedEscapeBot] = useState('')
  const [escapeDraft, setEscapeDraft] = useState<EscapeRoomDraft | null>(null)
  const [escapeStepCount, setEscapeStepCount] = useState(5)
  const [editingEscapeId, setEditingEscapeId] = useState<string | null>(null)
  const [shareTarget, setShareTarget] = useState<LiveInteractionItem | null>(null)
  const [duplicateTarget, setDuplicateTarget] = useState<LiveInteractionItem | null>(null)
  // «Modifica» from the module page: /teacher/live-interaction?edit=<id>.
  const [searchParams, setSearchParams] = useSearchParams()
  const editParam = searchParams.get('edit')
  useEffect(() => {
    if (!editParam) return
    setSearchParams(params => { params.delete('edit'); return params }, { replace: true })
    liveInteractionApi.get(editParam).then(({ data }) => {
      setEditingSessionId(data.session_id ?? null)
      if (data.interaction_type === 'escape_room') setEditingEscapeId(data.id)
      else setEditingId(data.id)
    }).catch(() => toast({ title: tl("Modulo non trovato"), variant: 'destructive' }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editParam])
  const [endTarget, setEndTarget] = useState<LiveInteractionItem | null>(null)
  const [prefill, setPrefill] = useState<{ title: string; slides: Slide[] } | null>(null)

  const { data: interactions, isLoading } = useQuery<LiveInteractionItem[]>({
    queryKey: ['live-interactions', scope === 'mine' ? 'mine' : activeSessionId],
    queryFn: () => liveInteractionApi.list(scope === 'mine' ? null : activeSessionId).then(r => r.data),
  })

  const { data: teacherbots = [] } = useQuery<EscapeTeacherbotItem[]>({
    queryKey: ['teacherbots', 'live-escape-picker'],
    queryFn: () => teacherbotsApi.list().then(r => r.data),
    enabled: showEscapeModal,
  })
  const escapeBots = teacherbots.filter(bot => bot.enable_escape_room)

  const previewEscapeMutation = useMutation({
    mutationFn: (options?: { count?: number; instructions?: string; avoid?: string[] }) => liveInteractionApi.createFromTeacherbot({
      session_id: activeSessionId!,
      teacherbot_id: selectedEscapeBot,
      preview_only: true,
      num_steps: options?.count ?? escapeStepCount,
      instructions: options?.instructions?.trim() || undefined,
      avoid_statements: options?.avoid?.length ? options.avoid : undefined,
    }),
    onSuccess: response => setEscapeDraft(prev => {
      const next = normalizeEscapeDraft(response.data)
      return prev ? { ...next, title: prev.title || next.title } : next
    }),
    onError: (error: unknown) => {
      const detail = (error as { response?: { data?: { detail?: string } } })?.response?.data?.detail
      toast({ title: detail || tl("Impossibile preparare l’escape room"), variant: 'destructive' })
    },
  })

  const publishEscapeMutation = useMutation({
    mutationFn: () => liveInteractionApi.createFromTeacherbot({
      session_id: activeSessionId!,
      teacherbot_id: selectedEscapeBot,
      title: escapeDraft!.title,
      narrative_intro: escapeDraft!.narrative_intro,
      mission: escapeDraft!.mission,
      challenges: escapeDraft!.challenges.map(({ key: _key, ...challenge }) => challenge),
    }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['live-interactions'] })
      setShowEscapeModal(false)
      setSelectedEscapeBot('')
      setEscapeDraft(null)
      toast({ title: tl("Escape Room pubblicata in Live") })
    },
    onError: (error: unknown) => {
      const detail = (error as { response?: { data?: { detail?: string } } })?.response?.data?.detail
      toast({ title: detail || tl("Impossibile pubblicare il Teacherbot"), variant: 'destructive' })
    },
  })

  const endMutation = useMutation({
    mutationFn: (item: LiveInteractionItem) => isOpenLobby(item) ? liveInteractionApi.disablePublicLink(item.id) : liveInteractionApi.end(item.id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['live-interactions'] })
      setEndTarget(null)
      toast({ title: tl("Sessione chiusa per tutti") })
    },
    onError: () => toast({ title: tl("Impossibile chiudere la sessione"), variant: 'destructive' }),
  })

  const deleteMutation = useMutation({
    mutationFn: (id: string) => liveInteractionApi.delete(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['live-interactions'] })
      toast({ title: tl("Eliminato") })
    },
    onError: () => toast({ title: tl("Errore durante l'eliminazione"), variant: 'destructive' }),
  })

  if (creating || editingId !== null) {
    return (
      <div className="max-w-2xl mx-auto px-4 py-8">
        <h2 className="text-xl font-semibold text-slate-800 mb-6">
          {editingId ? tl("Modifica modulo live") : tl("Nuovo modulo live")}
        </h2>
        <InteractionEditor
          sessionId={(editingId && editingSessionId) || activeSessionId!}
          interactionId={editingId}
          prefillTitle={editingId ? undefined : prefill?.title}
          prefillSlides={editingId ? undefined : prefill?.slides}
          onSaved={() => { setCreating(false); setEditingId(null); setPrefill(null) }}
          onCancel={() => { setCreating(false); setEditingId(null); setPrefill(null) }}
        />
      </div>
    )
  }

  return (
    <div className="mx-auto max-w-[1400px] px-5 py-7 md:px-8">

      {/* Header: same layout as the Video Lab library. */}
      <header className="mb-8 flex flex-wrap items-end gap-4">
        <div className="min-w-0 flex-1">
          <SectionHeading
            section="/teacher/live-interaction"
            className="text-2xl font-semibold tracking-tight text-[var(--text-primary)]"
            subtitle={<>
              {tl("Quiz, sondaggi, word wall ed escape room da proiettare in classe: gli studenti rispondono dal telefono e vedi i risultati in tempo reale.")}
              <span className="mt-1 flex items-center gap-2 font-semibold text-[var(--text-primary)]">
                {storedSession ? tl("Classe: {0}", storedSession.name) : tl("Seleziona una sessione dalla navbar")}
                <button
                  onClick={() => setShowTutorial(v => !v)}
                  className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold text-[var(--text-secondary)] hover:bg-black/5 hover:text-[var(--text-primary)]"
                  title={showTutorial ? tl("Nascondi il tutorial") : tl("Come funziona: mostra il tutorial")}
                  aria-pressed={showTutorial}
                >
                  <HelpCircle className="h-3.5 w-3.5" /> {tl("Come funziona")}
                </button>
              </span>
            </>}
            subtitleClassName="mt-3 max-w-2xl text-sm text-[var(--text-secondary)]"
          >Live Interaction</SectionHeading>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <FrameFullscreenToggle />
          {activeSessionId && (
            <Button tone="accent" surface="solid" density="roomy" onClick={() => setShowNewSessionModal(true)}>
              <Plus className="h-4 w-4" /> {tl("Nuovo modulo")}
            </Button>
          )}
        </div>
      </header>

      {showNewSessionModal && (
        <NewSessionDialog
          onClose={() => setShowNewSessionModal(false)}
          onManual={() => { setShowNewSessionModal(false); setCreating(true) }}
          onAi={() => { setShowNewSessionModal(false); setShowStructureModal(true) }}
          onEscape={() => { setShowNewSessionModal(false); setShowEscapeModal(true) }}
        />
      )}

      {showStructureModal && activeSessionId && (
        <StructureAssistModal
          sessionId={activeSessionId}
          initialTopic={handoffTopic}
          onClose={() => { setShowStructureModal(false); setHandoffTopic('') }}
          onGenerated={(result) => {
            setPrefill({ title: result.title, slides: (result.slides || []).map(normalizeAiSlide) })
            setShowStructureModal(false)
            setCreating(true)
          }}
        />
      )}

      {showEscapeModal && activeSessionId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-4 backdrop-blur-sm" onMouseDown={() => { setShowEscapeModal(false); setEscapeDraft(null) }}>
          <div className="ds-popover flex max-h-[92vh] w-full max-w-3xl flex-col rounded-[var(--ds-radius-panel)]" onMouseDown={event => event.stopPropagation()}>
            <div className="flex items-start justify-between gap-4">
              <div className="px-6 pt-6">
                <p className="text-xs font-semibold text-violet-600">Live Escape Room</p>
                <h2 className="mt-1 text-xl font-semibold text-slate-900">{escapeDraft ? tl("Personalizza il quiz") : tl("Scegli un Teacherbot")}</h2>
                <p className="mt-1 text-sm text-slate-500">{escapeDraft ? tl("Rivedi ogni testo, soluzione e premio prima di pubblicare.") : tl("Genera una bozza modificabile: nulla sarà pubblicato senza la tua conferma.")}</p>
              </div>
              <button onClick={() => { setShowEscapeModal(false); setEscapeDraft(null) }} className="mr-5 mt-5 rounded-lg p-1 text-slate-400 hover:bg-slate-100"><X className="h-5 w-5" /></button>
            </div>
            {!escapeDraft ? (
              <>
                <div className="mx-6 mt-5 max-h-72 space-y-2 overflow-y-auto">
                  {escapeBots.map(bot => (
                    <button key={bot.id} onClick={() => setSelectedEscapeBot(bot.id)} className={`flex w-full items-start gap-3 rounded-2xl border-0 p-4 text-left transition ${selectedEscapeBot === bot.id ? 'ui-segment-active' : 'ds-control'}`}>
                      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-violet-100 text-violet-700"><Bot className="h-5 w-5" /></span>
                      <span><span className="block font-semibold text-slate-800">{bot.name}</span><span className="mt-0.5 block text-xs leading-5 text-slate-500">{bot.synopsis || tl("Teacherbot configurato in modalità Escape Room")}</span></span>
                    </button>
                  ))}
                  {escapeBots.length === 0 && <p className="rounded-2xl bg-slate-50 p-5 text-center text-sm text-slate-500">{tl("Non ci sono Teacherbot con modalità Escape Room attiva.")}</p>}
                </div>
                <div className="p-6">
                  <div className="mb-4 flex items-center gap-3">
                    <label className="text-sm font-medium text-slate-700" htmlFor="escape-steps">{tl("Numero di indizi")}</label>
                    <Input id="escape-steps" type="number" min={1} max={10} value={escapeStepCount} onChange={event => setEscapeStepCount(Math.min(10, Math.max(1, parseInt(event.target.value) || 5)))} className="h-9 w-24" />
                  </div>
                  <Button className="w-full" tone="accent" surface="solid" disabled={!selectedEscapeBot || previewEscapeMutation.isPending} onClick={() => previewEscapeMutation.mutate(undefined)}>
                    {previewEscapeMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
                    {previewEscapeMutation.isPending ? tl("Genero la bozza…") : tl("Genera quiz modificabile")}
                  </Button>
                </div>
              </>
            ) : (
              <EscapeRoomDraftEditor
                draft={escapeDraft}
                onChange={setEscapeDraft}
                onBack={() => setEscapeDraft(null)}
                onPublish={() => publishEscapeMutation.mutate()}
                publishing={publishEscapeMutation.isPending}
                onRegenerate={options => previewEscapeMutation.mutate({
                  count: options.count,
                  instructions: options.instructions,
                  avoid: escapeDraft.challenges.map(challenge => challenge.false_statement).filter(Boolean),
                })}
                regenerating={previewEscapeMutation.isPending}
              />
            )}
          </div>
        </div>
      )}

      {/* Tutorial */}
      <AnimatePresence>
        {showTutorial && (
          <motion.div
            initial={{ opacity: 0, y: -12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -12, height: 0 }}
            transition={{ duration: 0.3 }}
          >
            <HowItWorks onDismiss={() => setShowTutorial(false)} />
          </motion.div>
        )}
      </AnimatePresence>

      {/* Empty states */}
      {!activeSessionId && (
        <div className="text-center py-16 text-slate-400">
          <CloudLightning className="h-12 w-12 mx-auto mb-3 opacity-40" />
          <p>{tl("Seleziona una sessione attiva dalla navbar per gestire le sessioni live.")}</p>
        </div>
      )}

      {isLoading && (
        <div className="text-center py-12 text-slate-400">{tl("Caricamento...")}</div>
      )}

      {!isLoading && interactions?.length === 0 && scope === 'mine' && (
        <div className="space-y-5">
          <LibraryScopeFilter value={scope} onChange={changeScope} sessionDisabled={!activeSessionId} />
          <p className="ui-card px-6 py-16 text-center text-sm text-[var(--text-secondary)]">{activeSessionId ? tl("Non hai ancora creato moduli live.") : tl("Non hai ancora creato moduli live. Seleziona una sessione dalla navbar per crearne uno.")}</p>
        </div>
      )}

      {activeSessionId && !isLoading && interactions?.length === 0 && scope === 'session' && (
        <button type="button" onClick={() => setShowNewSessionModal(true)} className="ui-card flex w-full flex-col items-center gap-3 px-6 py-20 text-center">
          <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--ds-surface-muted)] text-[var(--app-accent)]"><CloudLightning className="h-6 w-6" /></span>
          <span className="text-lg font-semibold text-[var(--text-primary)]">{tl("Crea la tua prima sessione live")}</span>
          <span className="max-w-md text-sm text-[var(--text-secondary)]">{tl("Scegli un quiz, un sondaggio o un’escape room e guarda l’anteprima prima di iniziare.")}</span>
        </button>
      )}

      {/* List */}
      {!isLoading && Boolean(interactions?.length) && (
        <LiveSessionList
          items={interactions || []}
          showPlace={scope === 'mine'}
          filters={<LibraryScopeFilter value={scope} onChange={changeScope} sessionDisabled={!activeSessionId} />}
          onNew={() => setShowNewSessionModal(true)}
          onOpen={item => navigate(`/teacher/live-interaction/${item.id}/control`)}
          onShare={item => setShareTarget(item as LiveInteractionItem)}
          onEdit={item => { setEditingSessionId(item.session_id ?? null); if (item.interaction_type === 'escape_room') setEditingEscapeId(item.id); else setEditingId(item.id) }}
          onDuplicate={item => setDuplicateTarget(item as LiveInteractionItem)}
          onEnd={item => setEndTarget(item as LiveInteractionItem)}
          onDownloadReport={item => { downloadLiveReport(item.id, item.title).catch(() => toast({ title: tl("Impossibile scaricare il report"), variant: 'destructive' })) }}
          onDelete={item => { if (confirm(tl("Eliminare questa sessione e tutte le risposte?"))) deleteMutation.mutate(item.id) }}
        />
      )}
      {endTarget && <EndSessionDialog title={endTarget.title} kind={endTarget.interaction_type} lobby={isOpenLobby(endTarget)} pending={endMutation.isPending} onConfirm={() => endMutation.mutate(endTarget)} onCancel={() => setEndTarget(null)} />}
      {editingEscapeId && <EscapeRoomEditDialog interactionId={editingEscapeId} onClose={() => setEditingEscapeId(null)} />}
      {shareTarget && <LiveInteractionPublicShareModal interactionId={shareTarget.id} title={shareTarget.title} onClose={() => setShareTarget(null)} />}
      {duplicateTarget && (duplicateTarget.session_id || activeSessionId) && (
        <DuplicateForAudienceModal
          item={duplicateTarget}
          currentSessionId={(duplicateTarget.session_id || activeSessionId)!}
          onClose={() => setDuplicateTarget(null)}
          onDuplicated={() => { queryClient.invalidateQueries({ queryKey: ['live-interactions'] }) }}
        />
      )}
    </div>
  )
}
