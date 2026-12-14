import { dispensaPayloadToDocumentHtml, generatedDocAgentSource } from '@/lib/generatedDocConvert'
import { PublishSessionPicker, defaultPublishSessionId } from '@/components/teacher/PublishSessionPicker'
import { SectionHeading, SectionIllustration } from '@/design/primitives/SectionHeading'
import { badgeVariants, Card, FrameFullscreenToggle, IconButton } from '@/design'
import { SearchableSelect } from '@/components/ui/searchable-select'
import TeacherbotLibraryDialog, { type TeacherbotChoice } from '@/components/teacher/TeacherbotLibraryDialog'
import { TeacherbotGlyph, teacherbotHue } from '@/lib/teacherbotIcons'
import { BotCompanion } from '@/components/teacherbots/BotCompanion'
import { cue, cueForReply, cueForUser, cueForWork, type AvatarCue } from '@/components/teacherbots/avatarDirector'
import { SupportAssistantSettingsDialog, type SupportAssistantTab } from '@/components/teacher/SupportAssistantSettingsDialog'
import type { InlineVoiceState, VoiceSessionSource } from '@/components/student/RealtimeInterrogationPanel'
import { AVATAR_CUSTOMIZATION_ENABLED, avatarName, MARINO_AVATAR, MARINO_ID, visibleBotAvatar, type BotAvatarStyle } from '@/lib/botAvatar'
import { clipboardFiles } from '@/lib/clipboardFiles'
import { normalizeMathMarkdown } from '@/lib/mathMarkdown'
import { PodcastPanel } from '@/components/chat/PodcastPanel'
import { SupportStarterHints } from '@/components/chat/SupportStarterHints'
import { TeachingProtocolPanel } from '@/components/chat/TeachingProtocolPanel'
import { isProtocolRequest, protocolApi, type ProtocolMessage, type ProtocolState } from '@/lib/teachingProtocol'
import { CalendarAgentCard } from '@/components/calendar/CalendarAgentCard'
import { PlatformHandoffCard } from '@/components/chat/PlatformHandoffCard'
import { HANDOFF_TARGETS, TEACHER_ONLY_TARGETS, isHandoffTarget, stashHandoff, type PlatformHandoff } from '@/lib/platformHandoff'
import { useNavigate } from 'react-router-dom'
import { calendarApi, companionScenesApi, jobsApi, type CalendarAgentState, type CompanionScene } from '@/lib/api'
import { openCalendarAt } from '@/components/calendar/calendarUtils'
import { publishRealtimeEvent } from '@/lib/realtimeEvents'
import { isPodcastRequest, podcastApi, type PodcastState, type PodcastMessage } from '@/lib/podcasts'
import { isDeepResearchRequest } from '@/lib/research'
import { extractHtmlPage, requestsCodeOnly } from '@/lib/supportChatArtifacts'
import { consumeSupportChatStream as consumeSseStream } from '@/lib/supportChatStream'
import { supportContextPayload, useSupportContext } from '@/lib/supportContext'
import { SupportViewStrip } from '@/components/teacher/SupportViewStrip'
import { mediaKind } from '@/lib/media'
import { attachmentsFromContentJson } from '@/lib/chatAttachments'
import { MessageAttachments } from '@/components/chat/MessageAttachments'
import { MessageLinkPreviews, messageTextWithoutPreviewLinks } from '@/components/chat/MessageLinkPreviews'
import { buildMessageAttachments, implicitEditImage, type MessageAttachment } from '@/lib/chatAttachments'
import { useFileDropHighlight } from '@/hooks/useFileDropHighlight'
import { DropOverlay } from '@/components/ui/DropOverlay'
import { getResponseLength, setResponseLength, type ResponseLength } from '@/lib/responseLength'
import { DRIVE_ITEM_MIME, filesFromUniversalDrag } from '@/lib/dragFiles'
import { lazy, memo, Suspense, useState, useRef, useEffect, useMemo, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { usePromptHistory } from '@/hooks/usePromptHistory'
import { useAutoGrow } from '@/hooks/useAutoGrow'
import { ToolRoutingChip, type ToolRouting } from '@/components/chat/ToolRoutingChip'
import { GenerationProgressCard, type GenerationProgress } from '@/components/chat/GenerationProgressCard'
import { useMobile } from '@/hooks/useMobile'
import { Button } from '@/components/ui/button'
import {
  Send, Paperclip, X, Trash2, Plus, File, Image as ImageIcon, Loader2,
  Headphones, Database, Download, ChevronDown, ChevronRight, Edit3, Check, MessageCircle,
  FileText, CheckSquare, PencilLine, MessageSquare, Settings, BarChart2, Layout,
  Video, ScanText, Youtube, PanelRightClose, Square, History, Brain, Globe, Bot, Phone
} from '@/components/icons'
import TeacherMemoryModal from '@/components/teacher/TeacherMemoryModal'
import DocumentCanvas, { type ConvertedDoc, type GeneratedDoc } from '@/components/teacher/DocumentCanvas'
import api, { llmApi, teacherApi } from '@/lib/api'
import { confirmAttachments } from '@/components/privacy/AttachmentPrivacyGuard'
import { notifyJobsChanged, cancelJob } from '@/lib/backgroundJobs'
import ResearchPanel, { EMPTY_RESEARCH_RUN, applyResearchEvent, type ResearchRun } from '@/components/teacher/ResearchPanel'
import ResearchPlanCard, { type ResearchPlan } from '@/components/teacher/ResearchPlanCard'
import { useToast } from '@/components/ui/use-toast'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import rehypeKatex from 'rehype-katex'
import { markdownCodeComponents } from '@/components/CodeBlock'
import 'katex/dist/katex.min.css'
import { ContentEditorModal } from '@/components/ContentEditorModal'
import DataFileCard from '@/components/DataFileCard'
import { DataVisualizationPanel } from '@/components/DataVisualizationPanel'
import { DEFAULT_TEACHER_ACCENT, getTeacherAccentTheme } from '@/lib/teacherAccent'
import { useTeacherProfile } from '@/hooks/useTeacherProfile'
import { VoiceRecorder } from '@/components/VoiceRecorder'
import { useTranslation } from 'react-i18next'
import EnvironmentalImpactPill from '@/components/chat/EnvironmentalImpactPill'
import TeacherNotebookPicker, { loadAttachedNotebooks, saveAttachedNotebooks, type AttachedNotebook } from '@/components/teacher/TeacherNotebookPicker'
import TeacherRagWorkspaceView from '@/components/teacher/TeacherRagWorkspaceView'
import { teacherRagApi } from '@/lib/api'
import type { TokenUsageJson } from '@/lib/environmentalImpact'
import { AcademicAiIcon } from '@/components/icons/AcademicAiIcon'
import {
  parseBrochurePayload,
  parseDispensaPayload,
  parseReportPayload,
  type DispensaPayload,
  type DispensaSection,
  type DispensaExercise,
} from '@/components/teacher/reportTemplates'
import { PASTEL_SURFACES } from '@/design/themes/pastelSurfaces'
import { useUiThemeStore } from '@/stores/uiTheme'
import { useAuthStore } from '@/stores/auth'
import { SidebarCollapseButton, SidebarRail } from '@/components/SidebarRail'
import { tl } from '@/i18n/tl'
import { WritingTaskChatCard, type WritingTaskDraft } from '@/components/tasks/WritingTaskChatCard'
import { authenticatedWritingApi } from '@/lib/authenticatedWriting'
import { parseWordLimit } from '@/lib/writingTask'
import { imagesPromptHint, lessonMarkdownToHtml } from '@/lib/docMarkdown'

// Constants

const AGENT_MODES = [
  { id: 'default', label: tl("Chat") },
  { id: 'protocol', label: tl('Modalità agentica') },
  { id: 'podcast', label: 'Podcast' },
  // { id: 'web_search', label: 'Web Search' },  // Hidden - not mature yet
  { id: 'report', label: 'Report' },
  { id: 'quiz', label: tl("Quiz") },
  { id: 'tema', label: tl("Tema") },
  { id: 'image', label: tl("Immagine") },
  { id: 'ocr', label: 'OCR' },
  { id: 'dataset', label: 'Dataset' },
  { id: 'analysis', label: tl("Analisi") },
  { id: 'brochure', label: 'Brochure' },
  { id: 'dispensa', label: tl("Dispensa") },
  { id: 'html_page', label: tl("Pagina Interattiva") },
  { id: 'deep_research', label: 'Deep Research' },
] as const

// Explicitly include hidden modes in type even though they're hidden from UI
type AgentMode = typeof AGENT_MODES[number]['id'] | 'web_search' | 'brochure' | 'dispensa'
type PublishContentType = 'quiz' | 'dataset' | 'lesson' | 'writing'
type EditableContentType = 'quiz' | 'lesson'
// Width below which the chat history sidebar auto-collapses.
// Increase this value if you want earlier collapse.
const CHAT_HISTORY_COLLAPSE_BREAKPOINT = 1360

interface AvailableModel {
  id: string
  name: string
  provider: string
}

interface QuizQuestion {
  question: string
  type?: 'mcq' | 'open' | 'scale'
  options: string[]
  correctIndex?: number
  sampleAnswer?: string
  min?: number
  max?: number
  minLabel?: string
  maxLabel?: string
  explanation?: string
  points?: number
}

interface QuizData {
  title: string
  description?: string
  questions: QuizQuestion[]
  total_points?: number
  time_limit_minutes?: number
}

interface LessonData {
  title: string
  description?: string
  content: string
}

interface PresentationDocumentData {
  draft_id: string
  title: string
  slide_count: number
  /** Editable copy saved in Documenti: a slide deck (default) or a text document converted from a page. */
  kind?: 'presentation' | 'document'
}

interface ExerciseData {
  title: string
  description?: string
  instructions: string
  examples?: string[]
  difficulty?: 'easy' | 'medium' | 'hard'
  hint?: string
  response_mode?: 'free_text' | 'inline_blanks'
}

interface Message {
  id: string
  role: 'user' | 'assistant' | 'system'
  content: string
  attachments?: MessageAttachment[]
  podcast?: PodcastState
  protocol?: ProtocolState
  calendar?: CalendarAgentState
  handoff?: PlatformHandoff
  /** «Tema» mode: the prompt as it stands after this answer. */
  writingTask?: WritingTaskDraft
  timestamp: Date
  provider?: string
  model?: string
  token_usage_json?: TokenUsageJson | null
  routing?: ToolRouting
}

interface ChatSubmission {
  controller: AbortController
  message: Message
  committed: boolean
  restoreDraft: () => void
}

type CompanionSceneKind = CompanionScene['kind']
type SceneJob = { id: string; kind: CompanionSceneKind; turn?: { conversationId: string; userMessageId: string } }
type CompanionReply = { content: string; gesture: AvatarCue; job?: SceneJob }

const sceneName = (kind: CompanionSceneKind) => kind === 'paint' ? tl('Marino pittore') : tl('Marino giocoliere')
const sceneCue = (scene: CompanionScene): AvatarCue => ({ ...cue(scene.kind, 'happy'), scene })

const RealtimeInterrogationPanel = lazy(() => import('@/components/student/RealtimeInterrogationPanel'))

interface ConversationBot {
  id: string
  name: string
  color?: string | null
  icon?: string | null
  avatar_style?: BotAvatarStyle | null
  enable_live_voice?: boolean
  enable_inquiry?: boolean
  available?: boolean
}

interface Conversation {
  id: string
  title: string
  agentMode?: AgentMode
  messages: Message[]
  lastActivityAt: Date
  /** Set when the chat runs with an activated teacherbot instead of the support assistant. */
  teacherbot?: ConversationBot | null
}

interface AttachedFile {
  file: globalThis.File
  preview?: string
  type: 'image' | 'document' | 'data'
  dataPreview?: import('@/components/DataFileCard').DataFilePreview
}

interface OcrOverlayLine {
  text: string
  confidence?: number | null
  bbox?: {
    left: number
    top: number
    width: number
    height: number
  } | null
}

interface OcrOverlayData {
  imageUrl: string
  filename: string
  engine: string
  lines: OcrOverlayLine[]
}

interface AttachedYouTube {
  videoId: string
  url: string
  thumbnail: string
  title?: string | null
  transcript?: string
  status: 'loading' | 'ready' | 'error'
  errorMsg?: string
}

interface DispensaPlanSection {
  id: string
  title: string
  focus: string
}

interface DispensaPlan {
  title: string
  subtitle: string
  objectives: string[]
  sections: DispensaPlanSection[]
  estimatedPages?: string
  notes?: string[]
}

interface DispensaMetaPayload {
  title: string
  subtitle?: string
  abstract: string
  objectives?: string[]
}

interface DispensaAppendixPayload {
  exercises?: DispensaExercise[]
  references?: string[]
}

function parseDispensaPlan(raw: string): DispensaPlan | null {
  const match = raw.match(/```dispensa_plan\s*([\s\S]*?)```/i)
  const candidate = (match ? match[1] : raw).trim()
  try {
    const parsed = JSON.parse(candidate) as Partial<DispensaPlan>
    if (!parsed.title || !Array.isArray(parsed.sections) || parsed.sections.length === 0) return null
    return {
      title: parsed.title,
      subtitle: parsed.subtitle || parsed.title,
      objectives: Array.isArray(parsed.objectives) ? parsed.objectives.slice(0, 8).map(String) : [],
      sections: parsed.sections.slice(0, 10).map((section, index) => ({
        id: section.id || `s${index + 1}`,
        title: section.title || tl("Sezione {0}", index + 1),
        focus: section.focus || '',
      })),
      estimatedPages: parsed.estimatedPages,
      notes: Array.isArray(parsed.notes) ? parsed.notes.slice(0, 6).map(String) : [],
    }
  } catch {
    return null
  }
}

function parseJsonBlockLoose<T>(raw: string, blockName: string): T | null {
  const fenceRe = new RegExp("```" + blockName + "\\s*([\\s\\S]*?)(?:```|$)", 'i')
  const match = raw.match(fenceRe)
  const candidate = (match ? match[1] : raw)
    .replace(/```+$/g, '')
    .trim()
  try {
    return JSON.parse(candidate) as T
  } catch {
    return null
  }
}

function isAgentMode(value: string | null | undefined): value is AgentMode {
  if (!value) return false
  return AGENT_MODES.some((mode) => mode.id === value) || value === 'web_search'
}

function isAbortLikeError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const error = err as { name?: string; code?: string; message?: string }
  return error.name === 'AbortError' || error.code === 'ERR_CANCELED' || error.message === 'canceled'
}

function isPresentationCreationRequest(value: string): boolean {
  const normalized = value.toLocaleLowerCase('it-IT')
  const asksForPresentation = /\b(presentazione|presentazioni|slide|diapositive|deck)\b/.test(normalized)
  const asksToCreate = /\b(crea|creami|genera|generami|prepara|preparami|realizza|realizzami|costruisci|fammi|produce|build|create|generate)\b/.test(normalized)
  return asksForPresentation && asksToCreate
}

function OcrImageOverlay({ overlay }: { overlay: OcrOverlayData }) {
  const boxes = overlay.lines.filter((line) => line.bbox && line.text)
  if (boxes.length === 0) return null

  return (
    <div className="mt-3 overflow-hidden rounded-xl border border-cyan-200 bg-white shadow-sm">
      <div className="flex items-center justify-between gap-3 border-b border-cyan-100 bg-cyan-50 px-3 py-2">
        <div className="min-w-0">
          <div className="text-xs font-semibold text-cyan-900">Overlay OCR</div>
          <div className="truncate text-[11px] text-cyan-700">{overlay.filename} · {overlay.engine} · {boxes.length} elementi</div>
        </div>
        <ScanText className="h-4 w-4 flex-shrink-0 text-cyan-700" />
      </div>
      <div className="relative max-h-[420px] overflow-auto bg-slate-950">
        <div className="relative inline-block min-w-full">
          <img
            src={overlay.imageUrl}
            alt={overlay.filename}
            className="block h-auto w-full select-none"
            draggable={false}
          />
          {boxes.map((line, index) => {
            const bbox = line.bbox!
            const confidence = typeof line.confidence === 'number' ? `${Math.round(line.confidence * 100)}%` : undefined
            return (
              <div
                key={`${line.text}-${index}`}
                className="group absolute rounded-[3px] border border-cyan-300 bg-cyan-300/20 shadow-[0_0_0_1px_rgba(8,145,178,0.25)]"
                style={{
                  left: `${bbox.left * 100}%`,
                  top: `${bbox.top * 100}%`,
                  width: `${bbox.width * 100}%`,
                  height: `${bbox.height * 100}%`,
                }}
                title={confidence ? `${line.text} (${confidence})` : line.text}
              >
                <span className="pointer-events-none absolute -top-5 left-0 hidden max-w-48 truncate rounded bg-slate-950 px-1.5 py-0.5 text-[10px] font-semibold text-white shadow group-hover:block">
                  {line.text}{confidence ? ` · ${confidence}` : ''}
                </span>
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}

function normalizeOcrOverlayLines(rawLines: Array<Record<string, unknown>> | null | undefined): OcrOverlayLine[] {
  return (rawLines || []).flatMap((line) => {
    const rawBbox = line.bbox as Record<string, unknown> | null | undefined
    const text = typeof line.text === 'string' ? line.text.trim() : ''
    if (!text || !rawBbox) return []

    const left = Number(rawBbox.left)
    const top = Number(rawBbox.top)
    const width = Number(rawBbox.width)
    const height = Number(rawBbox.height)
    if (![left, top, width, height].every(Number.isFinite)) return []

    const confidence = typeof line.confidence === 'number' ? line.confidence : null
    return [{
      text,
      confidence,
      bbox: { left, top, width, height },
    }]
  })
}


function parseDispensaMetaPayload(raw: string): DispensaMetaPayload | null {
  const parsed = parseJsonBlockLoose<Partial<DispensaMetaPayload>>(raw, 'dispensa_meta')
  if (!parsed?.title || !parsed.abstract) return null
  return {
    title: parsed.title,
    subtitle: parsed.subtitle || parsed.title,
    abstract: parsed.abstract,
    objectives: Array.isArray(parsed.objectives) ? parsed.objectives.slice(0, 8).map(String) : [],
  }
}

function parseDispensaSectionPayload(raw: string): DispensaSection | null {
  const parsed = parseJsonBlockLoose<Partial<DispensaSection>>(raw, 'dispensa_section')
  if (!parsed?.title || !parsed.intro) return null
  return {
    id: parsed.id,
    title: parsed.title,
    intro: parsed.intro,
    blocks: Array.isArray(parsed.blocks)
      ? parsed.blocks.slice(0, 4).map((block) => ({
        kind: ['definition', 'theorem', 'example', 'warning', 'note'].includes(String(block.kind || ''))
          ? block.kind as 'definition' | 'theorem' | 'example' | 'warning' | 'note'
          : 'note',
        title: block.title || tl("Approfondimento"),
        content: block.content || '',
      }))
      : [],
    bulletPoints: Array.isArray(parsed.bulletPoints) ? parsed.bulletPoints.slice(0, 8).map(String) : [],
    summaryPoints: Array.isArray(parsed.summaryPoints) ? parsed.summaryPoints.slice(0, 6).map(String) : [],
    table: parsed.table && Array.isArray(parsed.table.columns) && Array.isArray(parsed.table.rows)
      ? {
          columns: parsed.table.columns.slice(0, 5).map(String),
          rows: parsed.table.rows.slice(0, 8).map((row) => Array.isArray(row) ? row.slice(0, 5).map(String) : []),
        }
      : undefined,
  }
}

function parseDispensaAppendixPayload(raw: string): DispensaAppendixPayload | null {
  const parsed = parseJsonBlockLoose<Partial<DispensaAppendixPayload>>(raw, 'dispensa_appendix')
  if (!parsed) return null
  return {
    exercises: Array.isArray(parsed.exercises)
      ? parsed.exercises.slice(0, 6).map((exercise) => ({
          title: exercise.title || tl("Esercizio"),
          prompt: exercise.prompt || '',
          solution: exercise.solution,
        }))
      : [],
    references: Array.isArray(parsed.references) ? parsed.references.slice(0, 10).map(String) : [],
  }
}

const REPORT_TYPE_OPTIONS = [
  {
    id: 'dashboard_classe',
    label: tl("Dashboard Classe"),
    description: tl("panoramica completa della sessione con KPI, trend, ranking e azioni consigliate"),
  },
  {
    id: 'apprendimenti',
    label: tl("Apprendimenti"),
    description: tl("competenze emerse, apprendimenti, lacune e priorità didattiche"),
  },
  {
    id: 'partecipazione',
    label: tl("Partecipazione"),
    description: tl("engagement, chat, task, chatbot e livelli di coinvolgimento"),
  },
  {
    id: 'classifiche',
    label: tl("Classifiche"),
    description: tl("ranking, top performer, studenti costanti e studenti da recuperare"),
  },
  {
    id: 'criticita',
    label: tl("Criticità e Rischi"),
    description: tl("consegne mancanti, cali di attività, fragilità e interventi urgenti"),
  },
] as const



/** Explicit calendar wording: skips the router so the calendar agent answers immediately. */
/**
 * A short reply that approves the plan on screen («va bene», «ok, procedi», «sì generala», «Approva piano dispensa»).
 * A reply that also asks for changes («sì ma aggiungi…», «ok, togli la sezione 3») is a change to the plan, not approval.
 */
function isPlanApproval(text: string): boolean {
  const value = text.trim().toLocaleLowerCase('it').replace(/[!.…]+$/g, '')
  if (!value || value.length > 60) return false
  if (/(?:^|[^\p{L}])(?:ma|però|pero|invece|aggiung\p{L}*|togli\p{L}*|rimuov\p{L}*|cambi\p{L}*|modific\p{L}*|sostitu\p{L}*|sposta\p{L}*|meno|più|piu|senza|anche)(?=$|[^\p{L}])/u.test(value)) return false
  // «genera …» alone is not approval: «genera una dispensa sul sole» is a new request.
  return /^(?:s[iì]|ok(?:ay|ei)?|va\s+(?:bene|benissimo)|vai|procedi|prosegui|perfetto|ottimo|benissimo|bene|esatto|certo|d['’]accordo|approv\w*|conferm\w*|generala|scrivila|fallo|falla|yes|go)(?=$|[\s,;:])/.test(value)
}

function isCalendarRequest(text: string) {
  return /\b(?:in|nel|sul|al|dal|dentro il)\s+(?:mio\s+)?(?:calendario|agenda)\b/i.test(text)
    || /\b(?:calendarizza\w*|ripianifica\w*)\b/i.test(text)
}

/**
 * Asking for a «tema» (writing assignment) enters the «Tema» mode right away: «crea tema», «crea un tema
 * argomentativo», «compito di scrittura», «prepara una traccia per un tema», «modalità tema». «Il tema della
 * presentazione» / «sul tema di…» (topic, slide theme) does not.
 */
function isWritingTaskRequest(text: string) {
  const t = text.toLowerCase()
  if (/\bmodalit[àa]\s+tema\b/.test(t)) return true
  if (/\bcompit[oi]\s+(?:di\s+)?(?:scrittura|produzione\s+scritta)\b/.test(t)) return true
  if (/\btracci[ae]\s+(?:per|di)\s+(?:un\s+)?tema\b/.test(t)) return true
  return /\b(?:crea\w*|prepar\w*|gener\w*|assegn\w*|fammi|fai|propon\w*|scrivi(?:mi)?|imposta)\s+(?:(?:un|una|il|nuovo|breve|altro|piccolo)\s+){0,2}tem[ai]\b(?!\s+(?:del|dell|della|dello|dei|degli|delle|di)\b)/.test(t)
}

const HISTORY_WIDTH_KEY = 'teacher-chat-history-width'
const HISTORY_MIN_WIDTH = 240
const HISTORY_MAX_WIDTH = 520
const HISTORY_DEFAULT_WIDTH = 300

/** Width of the conversation history column, dragged from its right edge and remembered per browser. */
function useResizableHistoryWidth() {
  const [width, setWidth] = useState(() => {
    try {
      const stored = Number(window.localStorage.getItem(HISTORY_WIDTH_KEY))
      if (Number.isFinite(stored) && stored >= HISTORY_MIN_WIDTH) return Math.min(HISTORY_MAX_WIDTH, stored)
    } catch { /* storage unavailable */ }
    return HISTORY_DEFAULT_WIDTH
  })
  const [resizing, setResizing] = useState(false)
  const clamp = (value: number) => Math.round(Math.min(HISTORY_MAX_WIDTH, Math.max(HISTORY_MIN_WIDTH, value)))
  const commit = (value: number) => {
    const next = clamp(value)
    setWidth(next)
    try { window.localStorage.setItem(HISTORY_WIDTH_KEY, String(next)) } catch { /* storage unavailable */ }
  }
  return { width, resizing, setResizing, setWidth: (value: number) => setWidth(clamp(value)), commit }
}

/** Drag grip on the history column's right edge (double click restores the default width, arrows step by 16px). */
function HistoryResizeHandle({ history }: { history: ReturnType<typeof useResizableHistoryWidth> }) {
  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault()
    const startX = event.clientX
    const startWidth = history.width
    let latest = startWidth
    history.setResizing(true)
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
    const onMove = (move: PointerEvent) => { latest = startWidth + move.clientX - startX; history.setWidth(latest) }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
      history.setResizing(false)
      history.commit(latest)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowLeft') { event.preventDefault(); history.commit(history.width - 16) }
    if (event.key === 'ArrowRight') { event.preventDefault(); history.commit(history.width + 16) }
  }
  return (
    <div role="separator" aria-orientation="vertical" aria-label={tl("Ridimensiona conversazioni")} aria-valuemin={HISTORY_MIN_WIDTH}
      aria-valuemax={HISTORY_MAX_WIDTH} aria-valuenow={history.width} tabIndex={0} title={tl("Trascina per allargare o stringere")}
      onPointerDown={onPointerDown} onKeyDown={onKeyDown} onDoubleClick={() => history.commit(HISTORY_DEFAULT_WIDTH)}
      className="group absolute inset-y-0 right-0 z-20 flex w-2 cursor-col-resize justify-center outline-none">
      <span className={`my-auto h-12 w-1 rounded-full transition-colors ${history.resizing ? 'bg-[var(--text-secondary)]' : 'bg-transparent group-hover:bg-[var(--text-muted)] group-focus-visible:bg-[var(--text-secondary)]'}`} />
    </div>
  )
}

function ConversationHistoryCard({ conversation, selected, hasDocument, locale, onOpen, onDelete }: {
  conversation: Conversation
  selected: boolean
  hasDocument: boolean
  locale: string
  onOpen: () => void
  onDelete?: () => void
}) {
  const { teacherbot: bot, lastActivityAt, title } = conversation
  const hue = bot ? teacherbotHue(bot.color) : null
  const hasActivityDate = Number.isFinite(lastActivityAt.getTime())

  return (
    <Card className="ds-board-card group relative transition-colors" style={selected ? { backgroundColor: 'var(--ds-selected)' } : undefined}>
      <button type="button" onClick={onOpen} aria-current={selected || undefined}
        className="block w-full rounded-[inherit] px-3.5 py-3 text-left focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2">
        <span className={`flex items-start gap-1 text-[13px] font-semibold leading-snug text-[var(--text-primary)] ${onDelete ? 'pr-7' : ''}`}>
          <span className="line-clamp-2 min-w-0 break-words" title={title}>{title}</span>
          {hasDocument && <Layout className="mt-0.5 h-3 w-3 shrink-0 text-[var(--logo-pink)]" />}
        </span>
        <span className="mt-2.5 flex min-w-0 items-center justify-between gap-2 text-[11px] leading-4 text-[var(--text-secondary)]">
          {bot && hue ? (
            <span className="inline-flex min-w-0 items-center gap-1 rounded-full px-2 py-0.5 font-semibold"
              style={{ backgroundColor: `color-mix(in srgb, ${hue} 15%, transparent)`, color: hue }} title={bot.name}>
              <TeacherbotGlyph icon={bot.icon} className="h-2.5 w-2.5 shrink-0" />
              <span className="truncate">{bot.name}</span>
            </span>
          ) : (
            <span className="shrink-0 rounded-full bg-[var(--ds-well-tile)] px-2 py-0.5 font-semibold">{tl("Assistente")}</span>
          )}
          {hasActivityDate && (
            <time className="shrink-0 whitespace-nowrap tabular-nums" dateTime={lastActivityAt.toISOString()}>
              {lastActivityAt.toLocaleDateString(locale, { day: 'numeric', month: 'short' })}
              {' · '}
              {lastActivityAt.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })}
            </time>
          )}
        </span>
      </button>
      {onDelete && (
        <IconButton type="button" size="sm" surface="ghost" tone="danger" onClick={onDelete} aria-label={tl("Elimina {0}", title)}
          className="absolute right-1 top-1 opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100">
          <Trash2 />
        </IconButton>
      )}
    </Card>
  )
}

function TeacherSupportChatBase({ onMinimize, onClose, sidebarMode = false, dockArmed = false }: { onMinimize?: () => void; onClose?: () => void; sidebarMode?: boolean; dockArmed?: boolean }) {
  const { t, i18n } = useTranslation()
  const historyLocale = i18n.resolvedLanguage || i18n.language || 'it'
  const queryClient = useQueryClient()
  const { toast } = useToast()
  // Stable handlers for the (memoised) message list and avatar: typing in the composer re-renders this
  // component on every key, and the messages (Markdown, KaTeX, whole HTML pages) must not be parsed again each time.
  const latestRef = useRef<{ send: (text: string) => void; openVoice: () => void; configureAvatar: () => void }>({ send: () => {}, openVoice: () => {}, configureAvatar: () => {} })
  const messageHandlers = useMemo(() => ({
    onPublish: (type: PublishContentType, data: any) => { setPublishMode('published'); setPublishModal({ isOpen: true, type, data }) },
    onEdit: (type: EditableContentType, data: any) => setEditorModal({ isOpen: true, type, data }),
    onInput: (text: string) => latestRef.current.send(text),
    openVoice: () => latestRef.current.openVoice(),
    configureAvatar: () => latestRef.current.configureAvatar(),
  // eslint-disable-next-line react-hooks/exhaustive-deps -- setters are stable, the rest goes through latestRef
  }), [])
  const navigate = useNavigate()
  const { isMobile } = useMobile()
  // True once "Apri in sidebar" has been clicked but the panel is still full-page (route hasn't
  // changed yet) — the dock only takes effect on the next navigation, so the button pulses green
  // to confirm the click registered instead of appearing to do nothing.
  const isDockArmed = dockArmed && !sidebarMode
  const dockControlLabel = sidebarMode
    ? tl("Chiudi la colonna laterale della chat")
    : isDockArmed
      ? tl("Chat ancorata: comparirà nella colonna verticale a destra quando apri un’altra sezione.")
      : tl("Ancora la chat in una colonna verticale a destra. Comparirà quando apri un’altra sezione.")
  const [mobileHistoryOpen, setMobileHistoryOpen] = useState(false)
  const [messages, setMessages] = useState<Message[]>([])
  const messagesRef = useRef<Message[]>([])
  const [inputText, setInputText] = useState('')
  const [isLoading, setIsLoading] = useState(false)
  // Avatar gestures: a reaction to the request, what it «does» while a tool works, a reaction to the finished answer.
  const [avatarCue, setAvatarCue] = useState<AvatarCue | null>(null)
  const [sceneJobs, setSceneJobs] = useState<SceneJob[]>([])
  const latestCompanionTurn = useRef<string | null>(null)
  useEffect(() => {
    let mounted = true
    void jobsApi.list({ kind: 'companion_scene', active: true }).then(({ data }) => {
      if (!mounted) return
      const tracked = data.flatMap((job): SceneJob[] => {
        if (job.resource_id === 'painting') return [{ id: job.id, kind: 'paint' }]
        if (job.resource_id === 'juggling') return [{ id: job.id, kind: 'juggle' }]
        return []
      })
      setSceneJobs(current => [...current, ...tracked.filter(job => !current.some(other => other.id === job.id))])
    }).catch(() => {})
    return () => { mounted = false }
  }, [])
  useEffect(() => {
    if (!sceneJobs.length) return
    let cancelled = false
    let checking = false
    const check = async () => {
      if (checking) return
      checking = true
      try {
        const results = await Promise.allSettled(sceneJobs.map(job => jobsApi.get(job.id)))
        if (cancelled) return
        const finished = new Set<string>()
        results.forEach((result, index) => {
          if (result.status !== 'fulfilled' || result.value.data.status === 'running') return
          const { data } = result.value
          const job = sceneJobs[index]
          finished.add(job.id)
          const scene = data.result?.scene as CompanionScene | undefined
          if (data.status === 'succeeded' && scene?.kind === job.kind) {
            toast({ title: tl('Hai aggiunto un nuovo status per Marino'), description: sceneName(job.kind) })
            if (job.turn && job.turn.userMessageId === latestCompanionTurn.current
              && job.turn.conversationId === currentConversationId_ref.current) setAvatarCue(sceneCue(scene))
          } else {
            toast({ title: tl('Scena non disponibile'), description: sceneName(job.kind), variant: 'destructive' })
          }
        })
        if (finished.size) {
          setSceneJobs(current => current.filter(job => !finished.has(job.id)))
          notifyJobsChanged()
        }
      } finally { checking = false }
    }
    void check()
    const timer = window.setInterval(() => void check(), 2500)
    return () => { cancelled = true; window.clearInterval(timer) }
  }, [sceneJobs, toast])
  const avatarWorkRef = useRef(false)
  const avatarLoadingRef = useRef(false)
  useEffect(() => {
    const finished = avatarLoadingRef.current && !isLoading
    avatarLoadingRef.current = isLoading
    if (!finished) return
    const last = messages[messages.length - 1]
    const made = avatarWorkRef.current
    avatarWorkRef.current = false
    // Work gestures loop until replaced: always end them, with a reaction when the answer calls for one.
    setAvatarCue(current => (last?.role === 'assistant' ? cueForReply(last.content, made) : null)
      ?? (current?.loop ? cue(null) : current))
  }, [isLoading]) // eslint-disable-line react-hooks/exhaustive-deps
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [pendingUserMessage, setPendingUserMessage] = useState<Message | null>(null)
  const submissionRef = useRef<ChatSubmission | null>(null)
  const isBusy = isLoading || isSubmitting
  const latestWritingTaskId = [...messages].reverse().find(message => message.writingTask)?.id
  const visibleMessages = messages.filter(message => message.role !== 'assistant' || message.content.trim() || message.attachments?.length || message.podcast || message.protocol || message.calendar || message.handoff || message.writingTask)
  const displayedMessages = pendingUserMessage ? [...visibleMessages, pendingUserMessage] : visibleMessages
  const activeGenerationAbortRef = useRef<AbortController | null>(null)
  const lastEscapeKeyAtRef = useRef(0)
  // Model choice is derived, never copied: in-session pick → the teacher's explicitly pinned default → the platform default
  // set by the admin → first listed. No effect has to keep it in sync, so a change of the platform default always shows up.
  const [showMemory, setShowMemory] = useState(false)
  const [pickedModel, setSelectedModel] = useState<string | null>(null)
  const [pinnedModel, setPinnedModel] = useState<string | null>(() =>
    localStorage.getItem('default_model_pinned') === '1' ? localStorage.getItem('default_model') : null)
  const [showModeMenu, setShowModeMenu] = useState(false)
  const [showActionMenu, setShowActionMenu] = useState(false)
  const [conversations, setConversations] = useState<Conversation[]>([])
  const [loadingConversations, setLoadingConversations] = useState(true)
  const [loadingMessages, setLoadingMessages] = useState(false)
  const [hasMoreMessages, setHasMoreMessages] = useState(false)
  const [oldestMessageId, setOldestMessageId] = useState<string | null>(null)
  const [isLoadingOlder, setIsLoadingOlder] = useState(false)
  const chatScrollRef = useRef<HTMLDivElement>(null)
  const currentConversationId_ref = useRef<string | null>(null)
  const [currentConversationId, setCurrentConversationId] = useState<string | null>(null)
  // Teacherbot activated from the library whose first message has not been sent yet.
  const [pendingBot, setPendingBot] = useState<ConversationBot | null>(null)
  const [voiceSession, setVoiceSession] = useState<{ source: VoiceSessionSource; conversationId: string } | null>(null)
  const [inlineVoice, setInlineVoice] = useState<InlineVoiceState | null>(null)
  const inlineCall = !!voiceSession && voiceSession.source.kind !== 'inquiry'
    && (voiceSession.source.kind === 'interrogation' || voiceSession.source.showAvatar !== false)
  useEffect(() => {
    if (voiceSession && currentConversationId !== voiceSession.conversationId) {
      setVoiceSession(null)
      setInlineVoice(null)
    }
  }, [currentConversationId, voiceSession])
  const [openingVoice, setOpeningVoice] = useState(false)
  const voiceWrites = useRef(Promise.resolve())
  const [botLibraryOpen, setBotLibraryOpen] = useState(false)
  const [, setConversationCache] = useState<Record<string, Message[]>>({})
  const conversationCacheRef = useRef<Record<string, Message[]>>({})
  const justCreatedConvRef = useRef<Set<string>>(new Set())
  const [attachedFiles, setAttachedFiles] = useState<AttachedFile[]>([])
  const [ocrOverlays, setOcrOverlays] = useState<Record<string, OcrOverlayData>>({})
  const [agentMode, setAgentMode] = useState<AgentMode>('default')
  const composerRef = useRef<HTMLTextAreaElement>(null)
  // Opened from a report/observation view: the chat reads that view (sent as report_context with every request).
  const supportView = useSupportContext(state => state.active)
  const detachSupportView = useSupportContext(state => state.detach)
  const supportViewRef = useRef(supportView)
  supportViewRef.current = supportView
  useAutoGrow(composerRef, inputText)
  const { remember: rememberPrompt, onHistoryKey } = usePromptHistory('teacher_chat_prompt_history', inputText, setInputText)
  const [attachedNotebooks, setAttachedNotebooks] = useState<AttachedNotebook[]>(() => loadAttachedNotebooks())
  const [ragViewOpen, setRagViewOpen] = useState(false)
  const updateAttachedNotebooks = (next: AttachedNotebook[]) => {
    setAttachedNotebooks(next)
    saveAttachedNotebooks(next)
  }
  const { active: dropActive, dropHighlightProps } = useFileDropHighlight()
  const [responseLength, setResponseLengthState] = useState<ResponseLength>(() => getResponseLength())
  const [imageProvider, setImageProvider] = useState<'dall-e' | 'gpt-image-2-2026-04-21'>('gpt-image-2-2026-04-21')
  const [imageSize, setImageSize] = useState<string>('1024x1024')
  // Analysis mode: session/task picker
  const [analysisSessionId, setAnalysisSessionId] = useState<string>('')
  const [analysisTaskId, setAnalysisTaskId] = useState<string>('')
  const chatBg = ''
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(() => window.innerWidth < CHAT_HISTORY_COLLAPSE_BREAKPOINT)
  const historyColumn = useResizableHistoryWidth()
  const [activeDoc, setActiveDoc] = useState<GeneratedDoc | null>(null)
  const [showCanvas, setShowCanvas] = useState(false)
  const [isGeneratingDoc, setIsGeneratingDoc] = useState(false)
  const [convsWithDocs, setConvsWithDocs] = useState<Set<string>>(new Set())
  const docCacheRef = useRef<Record<string, GeneratedDoc>>({})
  const [pendingDispensaPlan, setPendingDispensaPlan] = useState<DispensaPlan | null>(null)
  const [pendingDispensaRequest, setPendingDispensaRequest] = useState<string | null>(null)
  // The plan belongs to the chat it was proposed in: another conversation must not approve it.
  const [pendingDispensaConvId, setPendingDispensaConvId] = useState<string | null>(null)
  const dispensaPlanActive = !!pendingDispensaPlan && pendingDispensaConvId === currentConversationId
  const [pendingDispensaFilesContext, setPendingDispensaFilesContext] = useState<string>('')
  // Deep research: plan awaiting the teacher's approval, and the live trace of the running sub-agents.
  const [pendingResearch, setPendingResearch] = useState<{ convId: string; request: string; plan: ResearchPlan } | null>(null)
  const [researchRun, setResearchRun] = useState<ResearchRun>(EMPTY_RESEARCH_RUN)
  const [researchRunConv, setResearchRunConv] = useState<string | null>(null)
  const researchJobIdRef = useRef<string | null>(null)
  const modeMenuRef = useRef<HTMLDivElement>(null)
  const linkModalRef = useRef<HTMLDivElement>(null)
  const [attachedYoutube, setAttachedYoutube] = useState<AttachedYouTube | null>(null)
  const [showLinkModal, setShowLinkModal] = useState(false)
  const [linkInputValue, setLinkInputValue] = useState('')
  const [showAttachMenu, setShowAttachMenu] = useState(false)
  const [linkKind, setLinkKind] = useState<'youtube' | 'web'>('youtube')

  const { data: availableModelsResponse } = useQuery({
    queryKey: ['llm-available-models'],
    queryFn: () => llmApi.getAvailableModels(),
    staleTime: 30_000,
    refetchInterval: 30_000,
  })
  const teacherProfileData = useTeacherProfile().data
  const teacherId = useAuthStore(state => state.user?.id)
  const supportSettingsKey = ['teacher-support-settings', teacherId]
  const supportSettingsQuery = useQuery({
    queryKey: supportSettingsKey,
    enabled: !!teacherId,
    queryFn: async () => (await teacherApi.getSupportChatSettings()).data,
  })
  const supportSettings = supportSettingsQuery.data
  const availableModels = useMemo<AvailableModel[]>(() => {
    const modelsFromApi = (availableModelsResponse?.data?.models || [])
      .filter((m: { model?: string; name?: string; provider?: string }) => m?.model && m?.provider)
      .map((m: { model: string; name?: string; provider: string }) => ({
        id: m.model,
        name: m.name || m.model,
        provider: m.provider,
      }))

    return modelsFromApi
  }, [availableModelsResponse])
  const accentTheme = useMemo(
    () => getTeacherAccentTheme(teacherProfileData?.uiAccent || DEFAULT_TEACHER_ACCENT),
    [teacherProfileData]
  )
  const teacherDisplayName = useMemo(() => {
    const first = teacherProfileData?.firstName?.trim() || ''
    const last = teacherProfileData?.lastName?.trim() || ''
    return [first, last].filter(Boolean).join(' ') || tl("Docente")
  }, [teacherProfileData])
  const accentVars = useMemo(() => ({
    '--teacher-accent': accentTheme.accent,
    '--teacher-accent-text': accentTheme.text,
    '--teacher-accent-soft': accentTheme.soft,
    '--teacher-accent-soft-strong': accentTheme.softStrong,
    '--teacher-accent-border': accentTheme.border,
  }) as CSSProperties, [accentTheme])
  const selectedSoftStyle = useMemo(() => ({
    backgroundColor: 'transparent',
    backgroundImage: 'var(--ds-choice-bg)',
    color: 'var(--ds-choice-ink)',
    borderColor: 'var(--ds-choice-border)',
    backdropFilter: 'blur(8px)',
    boxShadow: 'var(--ds-choice-shadow)',
  }) as CSSProperties, [accentTheme])
  const selectedSolidStyle = useMemo(() => ({
    backgroundColor: accentTheme.accent,
    color: '#ffffff',
  }) as CSSProperties, [accentTheme])
  // Soft material bubble: accent tint, internal light and no drawn outline.
  const userBubbleStyle = useMemo(() => ({
    backgroundColor: 'color-mix(in srgb, var(--teacher-accent) 7%, var(--mix-base))',
    backgroundImage: 'var(--ds-semantic-shading)',
    borderColor: 'transparent',
    color: '#6d28d9', // violet-700
    boxShadow: 'var(--ds-shadow-1)',
  }) as CSSProperties, [])
  const accentButtonStyle = useMemo(() => ({
    backgroundColor: 'transparent',
    backgroundImage: 'var(--ds-choice-bg)',
    color: 'var(--ds-choice-ink)',
    borderColor: 'var(--ds-choice-border)',
    boxShadow: 'var(--ds-choice-shadow)',
  }) as CSSProperties, [accentTheme])
  const selectedModeMeta = useMemo(
    () => AGENT_MODES.find(m => m.id === agentMode) || AGENT_MODES[0],
    [agentMode]
  )

  useEffect(() => {
    const handleResize = () => {
      setIsSidebarCollapsed(window.innerWidth < CHAT_HISTORY_COLLAPSE_BREAKPOINT)
    }
    window.addEventListener('resize', handleResize)
    return () => window.removeEventListener('resize', handleResize)
  }, [])

  const platformDefaultModel = availableModelsResponse?.data?.default_model as string | undefined
  const listed = (id?: string | null) => (id && availableModels.some(m => m.id === id) ? id : null)
  const defaultModel = listed(pinnedModel) ?? listed(platformDefaultModel) ?? availableModels[0]?.id ?? ''
  const selectedModel = listed(pickedModel) ?? defaultModel

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {

      if (modeMenuRef.current && !modeMenuRef.current.contains(event.target as Node)) {
        setShowModeMenu(false)
      }
      if (linkModalRef.current && !linkModalRef.current.contains(event.target as Node)) {
        setShowLinkModal(false)
        setShowAttachMenu(false)
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [])

  const handleSetDefaultModel = (id: string) => {
    setSelectedModel(selectedModel)
    setPinnedModel(id)
    localStorage.setItem('default_model', id)
    localStorage.setItem('default_model_pinned', '1')
    toast({
      title: t('teacher_chat.default_model_updated'),
      description: t('teacher_chat.default_model_now', { model: availableModels.find(m => m.id === id)?.name })
    })
  }

  const [streamingStatus, setStreamingStatus] = useState<string | null>(null)
  const [genProgress, setGenProgress] = useState<GenerationProgress | null>(null)
  const stickToBottomRef = useRef(true)
  const [supportSettingsTab, setSupportSettingsTab] = useState<SupportAssistantTab | null>(null)
  const [imageGenerationProgress, setImageGenerationProgress] = useState<{
    status: string
    step: 'connecting' | 'enhancing' | 'generating' | 'done' | 'error'
    provider?: string
    enhancedPrompt?: string
  } | null>(null)
  const messagesEndRef = useRef<HTMLDivElement>(null)


  const isDarkColor = (color: string) => {
    if (!color) return false
    if (color.startsWith('#')) {
      const hex = color.replace('#', '')
      const full = hex.length === 3
        ? hex.split('').map(c => c + c).join('')
        : hex
      const r = parseInt(full.substring(0, 2), 16) / 255
      const g = parseInt(full.substring(2, 4), 16) / 255
      const b = parseInt(full.substring(4, 6), 16) / 255
      const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b
      return luminance < 0.45
    }
    if (color.startsWith('hsl')) {
      const match = color.match(/hsl\\(\\s*([\\d.]+),\\s*([\\d.]+)%?,\\s*([\\d.]+)%?\\s*\\)/i)
      if (match) {
        const lightness = parseFloat(match[3])
        return lightness < 45
      }
    }
    return false
  }

  const chatBgIsDark = chatBg ? isDarkColor(chatBg) : false
  const uiDark = useUiThemeStore((st) => st.theme === 'dark')
  // Dark theme: a user-picked (usually pastel) chat colour becomes a faint tint of the dark surface.
  const chatSurface = chatBg && uiDark ? `color-mix(in srgb, ${chatBg} 12%, #202327)` : chatBg

  // The chat colour picker was removed: drop any colour stored by older versions.
  useEffect(() => {
    try { localStorage.removeItem('teacherChatBg'); localStorage.removeItem('teacherChatBgDefault') } catch { /* ignore */ }
  }, [])

  useEffect(() => {
    const handleResize = () => {
      // Keep collapsed by default on desktop; force collapsed on narrower layouts.
      setIsSidebarCollapsed((prev) =>
        window.innerWidth < CHAT_HISTORY_COLLAPSE_BREAKPOINT ? true : prev
      )
    }
    handleResize()
    window.addEventListener('resize', handleResize)
    return () => window.removeEventListener('resize', handleResize)
  }, [])

  const fileInputRef = useRef<HTMLInputElement>(null)

  const stopActiveGeneration = () => {
    const request = submissionRef.current
    request?.controller.abort()
    if (request && !request.committed) request.restoreDraft()
    submissionRef.current = null
    setIsSubmitting(false)
    setPendingUserMessage(null)
    activeGenerationAbortRef.current?.abort()
    activeGenerationAbortRef.current = null
    setIsLoading(false)
    setIsGeneratingDoc(false)
    setImageGenerationProgress(null)
    setStreamingStatus(null)
  }

  useEffect(() => {
    if (!isBusy) return

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      const now = Date.now()
      if (now - lastEscapeKeyAtRef.current <= 500) {
        event.preventDefault()
        stopActiveGeneration()
        lastEscapeKeyAtRef.current = 0
      } else {
        lastEscapeKeyAtRef.current = now
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [isBusy])

  // Publish Modal State
  const [publishModal, setPublishModal] = useState<{ isOpen: boolean, type: PublishContentType, data: any }>({
    isOpen: false,
    type: 'quiz',
    data: null
  })
  const [publishMode, setPublishMode] = useState<'published' | 'draft'>('published')

  // Editor Modal State (for editing generated content before publishing)
  const [editorModal, setEditorModal] = useState<{ isOpen: boolean, type: EditableContentType, data: any }>({
    isOpen: false,
    type: 'quiz',
    data: null
  })

  // Fetch classes/sessions for publishing
  const { data: classesData } = useQuery({
    queryKey: ['teacher-classes-publish'],
    queryFn: async () => {
      const classesRes = await teacherApi.getClasses()
      const classes = classesRes.data || []
      const allSessions: any[] = []
      for (const cls of classes) {
        try {
          const sessionsRes = await teacherApi.getSessions(cls.id)
          const sessions = sessionsRes.data || []
          sessions.forEach((s: any) => {
            allSessions.push({
              id: s.id,
              title: s.title || s.name || tl("Sessione senza titolo"),
              class_name: cls.name,
              class_join_code: cls.join_code || null,
              status: s.status || tl("attiva")
            })
          })
        } catch (e) { } // Ignore errors for individual session fetches
      }
      return allSessions
    },
  })

  // Tasks for selected analysis session
  const { data: analysisTasksData } = useQuery({
    queryKey: ['analysis-tasks', analysisSessionId],
    queryFn: async () => {
      const res = await teacherApi.getTasks(analysisSessionId)
      return (res.data || []) as Array<{ id: string; title: string; task_type: string; status: string }>
    },
    enabled: !!analysisSessionId && agentMode === 'analysis',
    staleTime: 30_000,
  })

  // Keep the chat pinned to the bottom while content grows (streaming, status cards, images loading).
  // Instant jumps instead of smooth scrolling: overlapping smooth animations were what made the view bounce.
  // Pinning is suspended while the user has scrolled up to read.
  useEffect(() => {
    const el = chatScrollRef.current
    if (!el) return
    let frame = 0
    const pin = () => {
      if (!stickToBottomRef.current) return
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => { el.scrollTop = el.scrollHeight })
    }
    const observer = new MutationObserver(pin)
    observer.observe(el, { childList: true, subtree: true, characterData: true })
    pin()
    return () => { observer.disconnect(); cancelAnimationFrame(frame) }
  }, [currentConversationId])

  useEffect(() => {
    if (stickToBottomRef.current) chatScrollRef.current?.scrollTo({ top: chatScrollRef.current.scrollHeight })
  }, [messages, pendingUserMessage, genProgress, streamingStatus])

  // Load conversations from server
  useEffect(() => {
    const loadConversations = async () => {
      try {
        const response = await teacherApi.getConversations()
        const serverConversations = response.data || []
        setConversations(serverConversations.map((c: any) => ({
          id: c.id,
          title: c.title || tl("Nuova conversazione"),
          agentMode: isAgentMode(c.agent_mode) ? c.agent_mode : 'default',
          messages: [], // Messages loaded on demand when selecting a conversation
          lastActivityAt: new Date(c.updated_at || c.created_at),
          teacherbot: c.teacherbot || null,
        })))

        const cached = localStorage.getItem('teacher_support_messages_cache')
        if (cached) {
          try {
            const parsed = JSON.parse(cached)
            const hydrated: Record<string, Message[]> = {}
            for (const [id, msgs] of Object.entries(parsed)) {
              hydrated[id] = (msgs as any[]).map(m => ({ ...m, timestamp: new Date(m.timestamp) }))
            }
            setConversationCache(hydrated)
            conversationCacheRef.current = hydrated
          } catch {
            // ignore cache parse errors
          }
        }

        // Load doc cache
        try {
          const docStored = localStorage.getItem('teacher_canvas_docs')
          if (docStored) {
            const parsed = JSON.parse(docStored) as Record<string, GeneratedDoc>
            docCacheRef.current = parsed
            setConvsWithDocs(new Set(Object.keys(parsed)))
          }
        } catch {
          // ignore
        }
      } catch (e) {
        console.error('Failed to load conversations from server:', e)
        // Fallback to localStorage for offline/error cases
        const saved = localStorage.getItem('teacher_support_conversations')
        if (saved) {
          try {
            const parsed = JSON.parse(saved)
            setConversations(parsed.map((c: Conversation & { createdAt?: string }) => ({
              ...c,
              agentMode: isAgentMode(c.agentMode) ? c.agentMode : 'default',
              lastActivityAt: new Date(c.lastActivityAt || c.createdAt || ''),
              messages: c.messages.map(m => ({ ...m, timestamp: new Date(m.timestamp) }))
            })))
          } catch (parseErr) { console.error(parseErr) }
        }
      } finally {
        setLoadingConversations(false)
      }
    }
    loadConversations()
  }, [])

  useEffect(() => {
    const savedCurrent = localStorage.getItem('teacher_support_current_conversation_id')
    if (savedCurrent) {
      setCurrentConversationId(savedCurrent)
    }
  }, [])

  useEffect(() => {
    if (currentConversationId) {
      localStorage.setItem('teacher_support_current_conversation_id', currentConversationId)
    } else {
      localStorage.removeItem('teacher_support_current_conversation_id')
    }
  }, [currentConversationId])

  // Load messages when selecting a conversation (last 30 only)
  useEffect(() => {
    currentConversationId_ref.current = currentConversationId
    if (!currentConversationId) {
      setHasMoreMessages(false)
      setOldestMessageId(null)
      setActiveDoc(null)
      setShowCanvas(false)
      return
    }
    // Restore canvas doc from local cache while we wait for server
    const localDoc = docCacheRef.current[currentConversationId]
    if (localDoc) {
      setActiveDoc(localDoc)
      setShowCanvas(true)
    } else {
      setActiveDoc(null)
      setShowCanvas(false)
    }
    const loadMessages = async () => {
      if (justCreatedConvRef.current.has(currentConversationId)) {
        justCreatedConvRef.current.delete(currentConversationId)
        setLoadingMessages(false)
        return
      }
      setLoadingMessages(true)
      setHasMoreMessages(false)
      setOldestMessageId(null)
      try {
        // Show cached while fetching
        const cachedMessages = conversationCacheRef.current[currentConversationId]
        if (cachedMessages && cachedMessages.length > 0) {
          setMessages(cachedMessages)
        }

        const response = await teacherApi.getConversation(currentConversationId)
        const conv = response.data
        if (conv?.messages && currentConversationId_ref.current === currentConversationId) {
          if (isAgentMode(conv.agent_mode)) {
            setAgentMode(conv.agent_mode)
          }
          const serverMessages = conv.messages.map((m: any) => ({
            id: m.id,
            role: m.role,
            content: m.content,
            timestamp: new Date(m.created_at),
            provider: m.provider,
            model: m.model,
            token_usage_json: m.token_usage_json,
            podcast: m.podcast,
            protocol: m.protocol,
            calendar: m.calendar || undefined,
            handoff: m.handoff || undefined,
            writingTask: m.writing_task || undefined,
            attachments: attachmentsFromContentJson(m.attachments_json),
          }))
          const localMessageCount = cachedMessages?.length || 0
          const hasLocalPendingMessages = localMessageCount > 0 && serverMessages.length <= localMessageCount
          if (hasLocalPendingMessages && serverMessages.some((message: Message) => message.podcast || message.protocol)) {
            // A podcast can finish while this chat is closed. Refresh its persisted state
            // even when the message count is unchanged, preserving any local pending turns.
            setMessages((previous) => previous.map((message) => {
              const saved = serverMessages.find((item: Message) => item.id === message.id && (item.podcast || item.protocol))
              return saved ? { ...message, ...saved } : message
            }))
          }
          if (!hasLocalPendingMessages) {
            setMessages(serverMessages)
            setHasMoreMessages(conv.has_more ?? false)
            setOldestMessageId(serverMessages[0]?.id ?? null)
            setConversations((prev) => prev.map((item) => (
              item.id === currentConversationId
                ? { ...item, title: conv.title || item.title, agentMode: isAgentMode(conv.agent_mode) ? conv.agent_mode : item.agentMode }
                : item
            )))
            setConversationCache(prev => {
              const next = { ...prev, [currentConversationId]: serverMessages }
              conversationCacheRef.current = next
              return next
            })
          }

          // Restore document from server (authoritative source)
          if (currentConversationId_ref.current === currentConversationId) {
            if (conv.document_json) {
              const serverDoc = conv.document_json as GeneratedDoc
              docCacheRef.current[currentConversationId] = serverDoc
              setConvsWithDocs(prev => new Set([...prev, currentConversationId]))
              setActiveDoc(serverDoc)
              setShowCanvas(true)
            } else if (!localDoc) {
              const candidate = [...serverMessages].reverse().find((message: Message) => message.role === 'assistant' && extractHtmlPage(message.content))
              const precedingUser = candidate ? serverMessages.slice(0, serverMessages.indexOf(candidate)).reverse().find((message: Message) => message.role === 'user') : null
              if (!candidate || !openResponseArtifact(candidate.content, currentConversationId, precedingUser?.content || '')) {
                setActiveDoc(null)
                setShowCanvas(false)
              }
            }
          }
        }
      } catch (e) {
        console.error('Failed to load messages:', e)
      } finally {
        if (currentConversationId_ref.current === currentConversationId) {
          setLoadingMessages(false)
        }
      }
    }
    loadMessages()
  }, [currentConversationId])

  // Load older messages when user scrolls to top
  const loadOlderMessages = async () => {
    if (!currentConversationId || !hasMoreMessages || isLoadingOlder || !oldestMessageId) return
    setIsLoadingOlder(true)
    try {
      const response = await teacherApi.getConversation(currentConversationId, oldestMessageId)
      const conv = response.data
      if (conv?.messages) {
        const older = conv.messages.map((m: any) => ({
          id: m.id,
          role: m.role,
          content: m.content,
          timestamp: new Date(m.created_at),
          provider: m.provider,
          model: m.model,
          token_usage_json: m.token_usage_json,
          podcast: m.podcast,
          protocol: m.protocol,
          calendar: m.calendar || undefined,
          handoff: m.handoff || undefined,
          writingTask: m.writing_task || undefined,
          attachments: attachmentsFromContentJson(m.attachments_json),
        }))
        setMessages(prev => [...older, ...prev])
        setHasMoreMessages(conv.has_more ?? false)
        setOldestMessageId(older[0]?.id ?? oldestMessageId)
      }
    } catch (e) {
      console.error('Failed to load older messages:', e)
    } finally {
      setIsLoadingOlder(false)
    }
  }

  useEffect(() => { messagesRef.current = messages }, [messages])

  useEffect(() => {
    if (!currentConversationId) return
    setConversationCache(prev => {
      const next = { ...prev, [currentConversationId]: messages }
      conversationCacheRef.current = next
      localStorage.setItem('teacher_support_messages_cache', JSON.stringify(next))
      return next
    })
  }, [messages, currentConversationId])

  useEffect(() => {
    localStorage.setItem('teacher_support_conversations', JSON.stringify(conversations))
  }, [conversations])

  // Privacy alert + anonymized-copy preview before anything is attached.
  const addFiles = (files: globalThis.File[]) => {
    void confirmAttachments(files).then(kept => { if (kept.length) addFilesNow(kept) })
  }

  const addFilesNow = (files: globalThis.File[]) => {
    files.forEach(file => {
      if (mediaKind(file.name, file.type)) {
        setAttachedFiles(prev => [...prev, { file, type: 'document' }])
        return // Media has its own player; do not upload it again for document thumbnail extraction.
      }
      const isImage = file.type.startsWith('image/')
      const isData = /\.(xlsx|xls|csv|json)$/i.test(file.name) ||
        file.type.includes('spreadsheet') || file.type.includes('excel') ||
        file.type === 'text/csv' || file.type === 'application/json'

      if (isImage) {
        setAttachedFiles(prev => [...prev, { file, type: 'image', preview: URL.createObjectURL(file) }])
        return
      }

      if (isData) {
        setAttachedFiles(prev => [...prev, { file, type: 'data' }])
        llmApi.filePreview(file)
          .then(res => {
            setAttachedFiles(prev =>
              prev.map(af => af.file === file ? { ...af, dataPreview: res.data } : af)
            )
          })
          .catch(() => {/* keep file without preview */})
        return
      }

      setAttachedFiles(prev => [...prev, { file, type: 'document' }])
      llmApi.filePreview(file)
        .then(res => setAttachedFiles(prev => prev.map(af => af.file === file ? { ...af, preview: res.data.thumbnail_url } : af)))
        .catch(() => { /* The file can still be sent without a preview. */ })
    })
  }

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files) addFiles(Array.from(e.target.files))
  }

  const handleInputPaste = (event: React.ClipboardEvent) => {
    const files = clipboardFiles(event.clipboardData)
    if (!files.length) return
    event.preventDefault()
    addFiles(files)
  }

  const extractYouTubeId = (url: string): string | null => {
    const match = url.match(/(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/)
    return match ? match[1] : null
  }

  const handleConfirmLink = async (url: string) => {
    const videoId = extractYouTubeId(url)
    if (!videoId) {
      setInputText(prev => prev ? `${prev} ${url}` : url)
      setShowLinkModal(false)
      setLinkInputValue('')
      return
    }
    const thumbnail = `https://img.youtube.com/vi/${videoId}/hqdefault.jpg`
    setAttachedYoutube({ videoId, url, thumbnail, status: 'loading' })
    setShowLinkModal(false)
    setLinkInputValue('')
    try {
      const res = await llmApi.getYoutubeTranscript(url)
      setAttachedYoutube(prev => prev
        ? { ...prev, title: res.data.title, transcript: res.data.transcript, status: 'ready' }
        : null
      )
    } catch (err: unknown) {
      const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail
      setAttachedYoutube(prev => prev
        ? { ...prev, status: 'error', errorMsg: detail || tl("Trascritto non disponibile") }
        : null
      )
    }
  }

  const removeFile = (index: number) => {
    setAttachedFiles(prev => {
      const newFiles = [...prev]
      if (newFiles[index].preview) {
        URL.revokeObjectURL(newFiles[index].preview!)
      }
      newFiles.splice(index, 1)
      return newFiles
    })
  }

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault()

    if (e.dataTransfer.types.includes(DRIVE_ITEM_MIME)) {
      void filesFromUniversalDrag(e.dataTransfer).then(addFiles).catch((err) => console.error('Failed to handle drive item drop', err))
      return
    }

    const sessionFileData = e.dataTransfer.getData('application/x-session-file')
    if (sessionFileData) {
      try {
        const data = JSON.parse(sessionFileData)
        let fileUrl = data.url as string
        const handleFile = (blob: Blob) => {
          const fileObj = new globalThis.File([blob], data.filename || 'file', {
            type: data.mime_type || blob.type || 'application/octet-stream'
          })
          addFiles([fileObj])
        }
        if (fileUrl.includes('/api/v1/files/') && fileUrl.endsWith('/download-url')) {
          fetch(fileUrl)
            .then(res => res.json())
            .then(json => fetch(json.download_url || json.url || fileUrl))
            .then(res => res.blob())
            .then(handleFile)
        } else {
          fetch(fileUrl)
            .then(res => res.blob())
            .then(handleFile)
        }
      } catch (err) {
        console.error('Failed to handle session file drop', err)
      }
      return
    }

    // Handle image from chatbot
    const imageData = e.dataTransfer.getData('application/x-chatbot-image')
    if (imageData) {
      const data = JSON.parse(imageData)
      fetch(data.url)
        .then(res => res.blob())
        .then(blob => {
          const fileObj = Object.assign(blob, {
            name: data.filename || `immagine_${Date.now()}.png`,
            lastModified: Date.now()
          }) as File
          setAttachedFiles(prev => [...prev, { file: fileObj, type: 'image' as const, preview: data.url }])
        })
      return
    }

    // Handle CSV from chatbot dataset generator
    const csvData = e.dataTransfer.getData('application/x-chatbot-csv')
    if (csvData) {
      const blob = new Blob([csvData], { type: 'text/csv' })
      const fileObj = Object.assign(blob, {
        name: `dataset_${Date.now()}.csv`,
        lastModified: Date.now()
      }) as File
      addFiles([fileObj])
      return
    }

    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      addFiles(Array.from(e.dataTransfer.files))
    }
  }

  const openConversation = (conversation: Conversation) => {
    setPendingBot(null)
    setCurrentConversationId(conversation.id)
    if (conversation.agentMode && isAgentMode(conversation.agentMode)) {
      setAgentMode(conversation.agentMode)
    }
  }

  useEffect(() => {
    const onRestore = (event: Event) => {
      const detail = (event as CustomEvent<{ conversationId?: string | null }>).detail
      if (!detail?.conversationId) return
      const conversation = conversations.find((item) => item.id === detail.conversationId)
      if (conversation) {
        openConversation(conversation)
      } else {
        setCurrentConversationId(detail.conversationId)
      }
    }

    window.addEventListener('golinelli:restore-teacher-support-chat', onRestore as EventListener)
    return () => window.removeEventListener('golinelli:restore-teacher-support-chat', onRestore as EventListener)
  }, [conversations])

  const handleDockOrClose = () => {
    if (sidebarMode) onClose?.()
    else onMinimize?.()
  }

  const syncConversationMode = async (conversationId: string, mode: AgentMode) => {
    setConversations((prev) => prev.map((conversation) => (
      conversation.id === conversationId
        ? { ...conversation, agentMode: mode }
        : conversation
    )))
    try {
      await teacherApi.updateConversation(conversationId, { agent_mode: mode })
    } catch (error) {
      console.error('Failed to persist conversation mode:', error)
    }
  }

  const ensureConversation = async (titleSeed: string, signal?: AbortSignal) => {
    signal?.throwIfAborted()
    if (currentConversationId) return currentConversationId
    try {
      const response = await teacherApi.createConversation({
        title: titleSeed.substring(0, 50) + (titleSeed.length > 50 ? '...' : ''),
        agent_mode: agentMode,
        teacherbot_id: activeBotRef.current?.id ?? null,
      }, signal)
      signal?.throwIfAborted()
      const convId = response.data.id
      justCreatedConvRef.current.add(convId)
      setCurrentConversationId(convId)
      setConversations(prev => [{
        id: convId,
        title: response.data.title || tl("Nuova conversazione"),
        agentMode: isAgentMode(response.data.agent_mode) ? response.data.agent_mode : agentMode,
        messages: [],
        lastActivityAt: new Date(response.data.updated_at || response.data.created_at || Date.now()),
        teacherbot: response.data.teacherbot || activeBotRef.current,
      }, ...prev])
      return convId
    } catch (e) {
      if (!signal?.aborted) console.error('Failed to create conversation:', e)
      return null
    }
  }

  // Helper: Save message to server
  const saveMessageToServer = async (
    conversationId: string | null,
    userMsg: Message,
    assistantMsg: Message,
    model?: string
  ): Promise<string> => {
    let convId: string | null = conversationId

    // At this point convId is guaranteed to be a string
    if (!convId) return ''

    // Save messages
    try {
      await teacherApi.addMessage(convId, {
        role: userMsg.role,
        content: userMsg.content,
        attachments_json: userMsg.attachments ? { files: userMsg.attachments } : undefined,
        model: model
      })
      const { data: saved } = await teacherApi.addMessage(convId, {
        role: assistantMsg.role,
        content: assistantMsg.content,
        model: assistantMsg.model || model,
        provider: assistantMsg.provider,
        token_usage_json: assistantMsg.token_usage_json ? { ...assistantMsg.token_usage_json } as Record<string, unknown> : undefined,
      })
      setConversations((previous) => {
        const conversation = previous.find((item) => item.id === convId)
        if (!conversation) return previous
        const lastActivityAt = new Date(saved?.created_at || Date.now())
        if (lastActivityAt <= conversation.lastActivityAt) return previous
        return [{ ...conversation, lastActivityAt }, ...previous.filter((item) => item.id !== convId)]
      })
    } catch (e) {
      console.error('Failed to save messages:', e)
    }

    return convId
  }

  const runStreamingRequest = async (
    content: string,
    history: Message[],
    opts?: {
      provider?: string
      model?: string
      mode?: AgentMode
      sessionId?: string
      signal?: AbortSignal
      /** Conversation to save the exchange into server-side if the teacher leaves before it ends. */
      conversationId?: string | null
      userMessage?: string
      onChunk?: (chunk: string) => void
      onStatus?: (status: string) => void
      onCalendarEvent?: (event: { id: string; title: string; event_date: string; event_time?: string; color: string }) => void
      onFallback?: () => void
      noFallbackAfterChunk?: boolean
    }
  ): Promise<{ content: string; provider?: string; model?: string; token_usage_json?: TokenUsageJson | null }> => {
    const modelInfo = availableModels.find(m => m.id === selectedModel)
    const primaryProvider = opts?.provider ?? modelInfo?.provider ?? 'openai'
    const primaryModel = opts?.model ?? selectedModel
    const fallbackProvider = 'anthropic'
    const fallbackModel = 'claude-haiku-4-5-20251001'
    let receivedChunk = false

    const executeRequest = async (provider: string, model: string) => {
      const response = await fetch('/api/v1/llm/teacher/chat-stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Response-Length': getResponseLength() },
        credentials: 'include',
        signal: opts?.signal,
        body: JSON.stringify({
          content,
          history: history.map(m => ({ role: m.role, content: m.content })),
          provider,
          model,
          agent_mode: opts?.mode ?? agentMode,
          session_id: opts?.sessionId ?? null,
          conversation_id: opts?.conversationId ?? null,
          user_message: opts?.userMessage,
          kb_project_ids: attachedNotebooks.map((n) => n.id),
          teacherbot_id: activeBotRef.current?.id ?? null,
          report_context: supportContextPayload(supportViewRef.current),
        })
      })
      notifyJobsChanged()

      if (!response.ok) {
        const error = new Error(`Stream request failed (${response.status})`) as Error & { status?: number }
        error.status = response.status
        throw error
      }

      const reader = response.body?.getReader()
      let finalContent = ''
      let finalProvider: string | undefined
      let finalModel: string | undefined
      let finalTokenUsage: TokenUsageJson | null = null
      let ragSources: Array<{ document_title?: string; page?: number; text?: string }> = []

      if (reader) {
        await consumeSseStream(reader, (data) => {
          if (data.type === 'rag_sources') {
            ragSources = Array.isArray(data.chunks) ? data.chunks : []
          } else if (data.type === 'chunk') {
            finalContent += data.content
            receivedChunk = true
            opts?.onChunk?.(data.content)
          } else if (data.type === 'done') {
            if (data.content) finalContent = data.content
            finalProvider = data.provider
            finalModel = data.model
            finalTokenUsage = data.token_usage || null
          } else if (data.type === 'status') {
            opts?.onStatus?.(data.message)
          } else if (data.type === 'calendar_event_created') {
            opts?.onCalendarEvent?.(data.event)
          } else if (data.type === 'error') {
            throw new Error(data.message || tl("Errore durante lo stream"))
          }
        })
      }

      if (!finalContent.trim()) {
        throw new Error(tl("Il modello non ha restituito alcun contenuto"))
      }

      // Footer listing the notebook fragments the answer was grounded on ([[n]] references).
      if (ragSources.length > 0 && /\[\[\d+\]\]/.test(finalContent)) {
        const lines = ragSources.map((c, i) => {
          const snippet = (c.text || '').replace(/\s+/g, ' ').trim().slice(0, 110)
          return `- **[[${i + 1}]]** ${c.document_title || 'Documento'}${c.page ? ` · p.${c.page}` : ''}${snippet ? ` — “${snippet}…”` : ''}`
        })
        finalContent += `\n\n---\n**Fonti dai notebook RAG**\n${lines.join('\n')}`
      }

      return {
        content: finalContent,
        provider: finalProvider || provider,
        model: finalModel || model,
        token_usage_json: finalTokenUsage,
      }
    }

    try {
      return await executeRequest(primaryProvider, primaryModel)
    } catch (error: any) {
      if (isAbortLikeError(error)) throw error
      const nonRetryableStatuses = new Set([400, 401, 402, 403, 413, 422])
      const alreadyUsingFallback = primaryProvider === fallbackProvider && primaryModel === fallbackModel
      if (alreadyUsingFallback || nonRetryableStatuses.has(error?.status) || (opts?.noFallbackAfterChunk && receivedChunk)) throw error

      opts?.onFallback?.()
      opts?.onStatus?.(tl("Modello temporaneamente non raggiungibile, passaggio a Claude Haiku…"))
      toast({
        title: tl("Modello temporaneamente non raggiungibile"),
        description: tl("La richiesta viene completata automaticamente con Claude Haiku 4.5."),
      })
      return executeRequest(fallbackProvider, fallbackModel)
    }
  }

  const generateDocument = async (
    mode: 'brochure' | 'dispensa' | 'report' | 'html_page',
    userRequest: string,
    chatHistory: Message[],
    filesContext: string,
    isEdit: boolean,
    currentDoc?: GeneratedDoc | null,
    approvedPlan?: DispensaPlan | null,
    signal?: AbortSignal,
    onProgress?: (info: { text: string; attempt: number; maxAttempts: number }) => void,
  ): Promise<string> => {
    const historyContext = chatHistory
      .filter(m => m.role !== 'system')
      .slice(-6)
      .map(m => `${m.role === 'user' ? 'Utente' : 'Assistente'}: ${m.content.substring(0, 400)}`)
      .join('\n')

    let prompt: string
    const contextSection = [
      chatHistory.length > 1 ? `\nContesto della chat:\n${historyContext}` : '',
      filesContext ? `\nMateriale allegato:\n${filesContext}` : '',
      imagesPromptHint(currentDoc?.images),
    ].filter(Boolean).join('\n')

    if (mode === 'report') {
      const matchedReportType = REPORT_TYPE_OPTIONS.find((option) =>
        userRequest.toLowerCase().includes(option.label.toLowerCase()) || userRequest.toLowerCase().includes(option.id.replace('_', ' '))
      )
      const templateId = matchedReportType?.id || 'dashboard_classe'
      prompt = [
        tl("Compila SOLO i dati variabili di un report didattico. Il layout HTML/CSS/JS viene applicato dal sistema tramite template locale."),
        '',
        tl("TEMPLATE SELEZIONATO:"),
        `- templateId: ${templateId}`,
        `- focus: ${matchedReportType?.description || 'panoramica completa della sessione con KPI, grafici, ranking e azioni'}`,
        '',
        tl("RISPOSTA OBBLIGATORIA:"),
        '- Rispondi SOLO con un blocco ```report_data contenente un JSON valido',
        '- Nessun commento prima o dopo',
        '- Non generare HTML',
        '',
        'SCHEMA JSON OBBLIGATORIO:',
        `{
  "templateId": "${templateId}",
  "title": "titolo report",
  "subtitle": "sottotitolo sintetico",
  "summary": "sintesi esecutiva breve",
  "metrics": [
    {"label": "KPI", "value": "numero o testo breve", "trend": "trend breve", "detail": "contesto"}
  ],
  "charts": [
    {"id": "partecipazione", "title": "Titolo grafico", "type": "bar|line|doughnut|radar", "labels": ["A","B"], "values": [1,2], "description": "cosa mostra"}
  ],
  "leaderboard": [
    {"name": "Studente o categoria", "score": "valore", "detail": "spiegazione", "badge": "tag"}
  ],
  "strengths": ["punto di forza"],
  "risks": ["criticità"],
  "recommendations": ["azione consigliata"],
  "tables": [
    {"title": "Tabella opzionale", "columns": ["col1","col2"], "rows": [["v1","v2"]]}
  ],
  "assumptions": ["eventuale assunzione o limite"],
  "methodology": "nota metodologica breve"
}`,
        '',
        tl("VINCOLI DI COMPILAZIONE:"),
        '- Massimo 6 KPI',
        '- Massimo 4 grafici',
        '- Massimo 10 righe in leaderboard',
        '- Ogni grafico deve avere labels e values della stessa lunghezza',
        '- Usa solo numeri realmente presenti o inferenze prudenti',
        '- Se un valore numerico non è disponibile, non inventarlo: usa tabelle, ranking qualitativi o KPI testuali',
        '- Inserisci in assumptions ciò che è stimato o incompleto',
        '',
        tl("DATI DA TRASFORMARE:"),
        userRequest,
        '',
        chatHistory.length > 0 ? `CONTESTO CONVERSAZIONALE:\n${historyContext}` : '',
        filesContext ? `MATERIALE AGGIUNTIVO:\n${filesContext}` : '',
      ].filter(Boolean).join('\n')
    } else if (mode === 'brochure') {
      const currentPayload = isEdit && currentDoc ? parseBrochurePayload(currentDoc.content) : null
      prompt = [
        tl("Compila SOLO i dati variabili di una brochure. Il layout HTML/CSS è applicato dal sistema tramite template locale."),
        '',
        tl("RISPOSTA OBBLIGATORIA:"),
        '- Rispondi SOLO con un blocco ```brochure_data contenente JSON valido',
        '- Nessun commento prima o dopo',
        '- Non generare HTML',
        '',
        'SCHEMA JSON OBBLIGATORIO:',
        `{
  "language": "codice lingua dei contenuti (it, en, ...)",
  "labels": {
    "overview": "Panoramica", "features": "Caratteristiche", "featuresTitle": "Elementi distintivi",
    "benefits": "Vantaggi", "benefitsTitle": "Perché conta", "benefit": "Beneficio",
    "method": "Metodo", "methodTitle": "Come funziona", "step": "Passaggio",
    "stats": "Indicatori", "statsTitle": "Numeri e segnali", "faq": "FAQ", "faqTitle": "Domande frequenti",
    "closing": "Prossimi passi", "footer": "Generato con AI · Fondazione Golinelli"
  },
  "title": "titolo brochure",
  "subtitle": "sottotitolo",
  "palette": ["#1a1a2e", "#d97745", "#2c6b8a", "#7aa65a", "#f6efe7"],
  "heroBadge": "categoria",
  "heroAccent": "parola chiave opzionale",
  "heroDescription": "descrizione hero",
  "ctaPrimary": "CTA principale",
  "ctaSecondary": "CTA secondaria",
  "overviewTitle": "titolo panoramica",
  "overviewLead": "testo intro",
  "keyPoints": ["punto chiave"],
  "features": [{"icon": "✨", "title": "feature", "description": "descrizione"}],
  "benefits": ["beneficio"],
  "steps": ["passaggio"],
  "stats": [{"value": "42%", "label": "indicatore", "description": "contesto"}],
  "faq": [{"question": "domanda", "answer": "risposta"}],
  "closingTitle": "titolo finale",
  "closingText": "testo finale",
  "closingQuote": "citazione opzionale",
  "closingAuthor": "autore citazione"
}`,
        '',
        tl("VINCOLI DI COMPILAZIONE:"),
        '- Tutti i testi, inclusi labels, intestazioni, pulsanti, prefissi e footer, seguono la lingua richiesta dall’utente; gli esempi italiani nello schema NON sono valori fissi.',
        '- Se traduci, aggiorna language e TUTTE le labels insieme al contenuto. Se il docente modifica un’intestazione, aggiorna la relativa label. Mantieni palette e sezioni non coinvolte.',
        '- Massimo 6 keyPoints',
        '- Massimo 6 features',
        '- Massimo 8 benefits',
        '- Massimo 5 steps',
        '- Massimo 4 stats',
        '- Massimo 6 FAQ',
        '- Testi densi ma sintetici: niente boilerplate di layout',
        '',
        isEdit && currentDoc ? 'BROCHURE ATTUALE:' : '',
        isEdit && currentDoc
          ? currentPayload
            ? `\`\`\`brochure_data\n${JSON.stringify(currentPayload, null, 2)}\n\`\`\``
            : `\`\`\`html\n${currentDoc.content.substring(0, 10000)}\n\`\`\``
          : '',
        isEdit ? tl("MODIFICA RICHIESTA: {0}", userRequest) : `TOPIC: ${userRequest}`,
        contextSection,
      ].filter(Boolean).join('\n')
    } else {
      const currentPayload = isEdit && currentDoc ? parseDispensaPayload(currentDoc.content) : null
      prompt = [
        tl("Compila SOLO i dati variabili di una dispensa universitaria destinata a composizione PDF in stile LaTeX. Il layout finale non va generato dal modello."),
        '',
        tl("RISPOSTA OBBLIGATORIA:"),
        '- Rispondi SOLO con un blocco ```dispensa_data contenente JSON valido',
        '- Nessun commento prima o dopo',
        '- Non generare HTML o LaTeX',
        '',
        'SCHEMA JSON OBBLIGATORIO:',
        `{
  "title": "titolo dispensa",
  "subtitle": "sottotitolo",
  "abstract": "abstract iniziale",
  "objectives": ["obiettivo"],
  "sections": [
    {
      "id": "s1",
      "title": "titolo sezione",
      "intro": "testo introduttivo",
      "blocks": [{"kind": "definition|theorem|example|warning|note", "title": "titolo blocco", "content": "contenuto"}],
      "bulletPoints": ["punto"],
      "summaryPoints": ["takeaway"],
      "table": {"columns": ["col1", "col2"], "rows": [["v1", "v2"]]}
    }
  ],
  "exercises": [{"title": "esercizio", "prompt": "traccia", "solution": "soluzione opzionale"}],
  "references": ["riferimento"]
}`,
        '',
        tl("VINCOLI DI COMPILAZIONE:"),
        '- Massimo 8 sections',
        '- Ogni section deve avere intro sostanziosa',
        '- Ogni section può avere fino a 4 blocks',
        '- Usa table solo se realmente utile',
        '- Massimo 6 exercises',
        '- Massimo 10 references',
        '- Non sprecare token in markup o boilerplate',
        '- Mantieni coerenza rigorosa con il planning approvato',
        '',
        approvedPlan ? tl("PLANNING APPROVATO:") : '',
        approvedPlan ? `\`\`\`json\n${JSON.stringify(approvedPlan, null, 2)}\n\`\`\`` : '',
        isEdit && currentDoc ? 'DISPENSA ATTUALE:' : '',
        isEdit && currentDoc
          ? currentPayload
            ? `\`\`\`dispensa_data\n${JSON.stringify(currentPayload, null, 2)}\n\`\`\``
            : `\`\`\`html\n${currentDoc.content.substring(0, 10000)}\n\`\`\``
          : '',
        isEdit ? tl("MODIFICA RICHIESTA: {0}", userRequest) : tl("ARGOMENTO: {0}", userRequest),
        contextSection,
      ].filter(Boolean).join('\n')
    }

    // Helper: stream a prompt and return the full content
    const streamPrompt = async (promptText: string, model = selectedModel, maxTokens = 4096, attempt = 0, maxAttempts = 1): Promise<string> => {
      const response = await fetch('/api/v1/llm/teacher/chat-stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Response-Length': getResponseLength() },
        credentials: 'include',
        signal,
        body: JSON.stringify({
          content: promptText,
          history: [],
          provider: availableModels.find(item => item.id === model)?.provider || 'openai',
          model,
          agent_mode: 'default',
          max_tokens: maxTokens,
        })
      })
      if (!response.ok) throw new Error(`Generazione non riuscita (${response.status})`)
      const reader = response.body?.getReader()
      let out = ''
      if (!reader) throw new Error(tl('Il modello non ha restituito alcun contenuto'))
      if (reader) {
        await consumeSseStream(reader, (data) => {
          if (data.type === 'chunk') { out += data.content || ''; onProgress?.({ text: out, attempt, maxAttempts }) }
          else if (data.type === 'done' && data.content) out = data.content
        })
      }
      if (!out.trim()) throw new Error(tl('Il modello non ha restituito alcun contenuto'))
      return out.trim()
    }

    const streamPromptValidated = async <T,>(
      promptText: string,
      parse: (raw: string) => T | null,
      label: string,
      model = selectedModel,
      maxAttempts = 3,
      maxTokens = 4096,
    ): Promise<T> => {
      let lastOutput = ''
      for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        const effectivePrompt = attempt === 0
          ? promptText
          : [
              promptText,
              '',
              'ATTENZIONE: la risposta precedente era troncata o non valida.',
              `Rigenera da zero l intero blocco ${label} completo e valido.`,
              label === 'html_page' ? 'Restituisci HTML completo con tutti i tag e script chiusi.' : 'Chiudi correttamente il JSON e il blocco markdown.',
              lastOutput ? `OUTPUT PRECEDENTE NON VALIDO:\n${lastOutput.slice(-6000)}` : '',
            ].filter(Boolean).join('\n')
        onProgress?.({ text: '', attempt, maxAttempts })
        lastOutput = (await streamPrompt(effectivePrompt, model, maxTokens, attempt, maxAttempts)).trim()
        const parsed = parse(lastOutput)
        if (parsed) return parsed
      }
      throw new Error(`Generazione ${label} non valida o troncata.`)
    }

    if (mode === 'dispensa' && approvedPlan && !isEdit) {
      const metaPrompt = [
        'Compila SOLO i metadati iniziali di una dispensa universitaria in JSON valido.',
        '',
        'RISPOSTA OBBLIGATORIA:',
        '- Rispondi SOLO con un blocco ```dispensa_meta contenente JSON valido',
        '- Nessun commento prima o dopo',
        '',
        'SCHEMA JSON OBBLIGATORIO:',
        `{
  "title": "titolo dispensa",
  "subtitle": "sottotitolo",
  "abstract": "abstract iniziale denso e completo",
  "objectives": ["obiettivo"]
}`,
        '',
        'VINCOLI:',
        '- Abstract ben scritto e completo ma entro 2200 caratteri',
        '- Obiettivi massimo 8',
        '- Se i token stanno finendo, chiudi sempre il JSON correttamente',
        '',
        `RICHIESTA: ${userRequest}`,
        `PLANNING APPROVATO:\n${JSON.stringify(approvedPlan, null, 2)}`,
        contextSection,
      ].filter(Boolean).join('\n')

      const meta = await streamPromptValidated(metaPrompt, parseDispensaMetaPayload, 'dispensa_meta')

      const sections: DispensaSection[] = []
      for (const [index, planSection] of approvedPlan.sections.entries()) {
        const sectionPrompt = [
          'Compila SOLO una sezione di dispensa universitaria in JSON valido.',
          '',
          'RISPOSTA OBBLIGATORIA:',
          '- Rispondi SOLO con un blocco ```dispensa_section contenente JSON valido',
          '- Nessun commento prima o dopo',
          '',
          'SCHEMA JSON OBBLIGATORIO:',
          `{
  "id": "${planSection.id || `s${index + 1}`}",
  "title": "titolo sezione",
  "intro": "testo introduttivo corposo",
  "blocks": [{"kind": "definition|theorem|example|warning|note", "title": "titolo blocco", "content": "contenuto"}],
  "bulletPoints": ["punto"],
  "summaryPoints": ["takeaway"],
  "table": {"columns": ["col1", "col2"], "rows": [["v1", "v2"]]}
}`,
          '',
          'VINCOLI:',
          '- Genera SOLO questa sezione',
          '- Intro sostanziosa e continua, niente placeholder',
          '- Massimo 4 blocks',
          '- Table solo se davvero utile',
          '- Non iniziare sezioni successive',
          '- Se i token stanno finendo, chiudi sempre il JSON correttamente',
          '',
          `TITOLO DISPENSA: ${approvedPlan.title}`,
          `SEZIONE DA GENERARE (${index + 1}/${approvedPlan.sections.length}): ${JSON.stringify(planSection, null, 2)}`,
          approvedPlan.notes?.length ? `NOTE EDITORIALI:\n${approvedPlan.notes.join('\n')}` : '',
          contextSection,
        ].filter(Boolean).join('\n')

        const section = await streamPromptValidated(sectionPrompt, parseDispensaSectionPayload, 'dispensa_section')
        sections.push({
          ...section,
          id: section.id || planSection.id || `s${index + 1}`,
          title: section.title || planSection.title,
        })
      }

      const appendixPrompt = [
        'Compila SOLO appendici finali di una dispensa universitaria in JSON valido.',
        '',
        'RISPOSTA OBBLIGATORIA:',
        '- Rispondi SOLO con un blocco ```dispensa_appendix contenente JSON valido',
        '- Nessun commento prima o dopo',
        '',
        'SCHEMA JSON OBBLIGATORIO:',
        `{
  "exercises": [{"title": "esercizio", "prompt": "traccia", "solution": "soluzione opzionale"}],
  "references": ["riferimento"]
}`,
        '',
        'VINCOLI:',
        '- Massimo 6 exercises',
        '- Massimo 10 references',
        '- Se non servono esercizi o riferimenti, restituisci array vuoti',
        '- Se i token stanno finendo, chiudi sempre il JSON correttamente',
        '',
        `RICHIESTA: ${userRequest}`,
        `TITOLO DISPENSA: ${approvedPlan.title}`,
        contextSection,
      ].filter(Boolean).join('\n')

      const appendix = await streamPromptValidated(appendixPrompt, parseDispensaAppendixPayload, 'dispensa_appendix')
      const fullPayload: DispensaPayload = {
        title: meta.title || approvedPlan.title,
        subtitle: meta.subtitle || approvedPlan.subtitle || approvedPlan.title,
        abstract: meta.abstract,
        objectives: meta.objectives?.length ? meta.objectives : approvedPlan.objectives,
        sections,
        exercises: appendix.exercises || [],
        references: appendix.references || [],
      }

      return `\`\`\`dispensa_data\n${JSON.stringify(fullPayload, null, 2)}\n\`\`\``
    }

    if (mode === 'html_page') {
      const currentHtml = isEdit && currentDoc ? currentDoc.content : null

      const htmlPrompt = [
        currentHtml
          ? 'Modifica la pagina HTML esistente secondo la richiesta. Preserva contenuti e funzionalità non interessati e restituisci il documento COMPLETO aggiornato, mai patch o sole promesse.'
          : 'Genera una pagina HTML5 interattiva e animata completa.',
        '',
        'REQUISITI TECNICI:',
        '- Pagina HTML5 completamente self-contained (CSS e JS inline)',
        '- NO librerie esterne, NO CDN, NO import: solo HTML/CSS/JS vanilla',
        '- Animazioni tramite CSS transitions/keyframes o canvas/requestAnimationFrame',
        '- Responsive (funziona su desktop e tablet)',
        '- Interattività reale: slider, pulsanti, animazioni dinamiche',
        '',
        'LIMITI DI DIMENSIONE (rispettali rigorosamente per evitare troncature):',
        '- CSS: max 120 righe compatte',
        '- JS: max 180 righe, logica essenziale',
        '- HTML struttura: max 50 righe',
        '',
        'FORMATO RISPOSTA:',
        '- Rispondi SOLO con il codice HTML completo racchiuso tra ```html e ```',
        '- Inizia con <!DOCTYPE html> e chiudi sempre con </body></html>',
        '- Nessun testo fuori dal blocco codice',
        '- Se stai per terminare i token, chiudi comunque correttamente </body></html>',
        '',
        currentHtml ? `PAGINA ATTUALE:\n${currentHtml}` : '',
        `${currentHtml ? 'MODIFICA RICHIESTA' : 'ARGOMENTO'}: ${userRequest}`,
        contextSection,
      ].filter(Boolean).join('\n')

      const html = await streamPromptValidated(htmlPrompt, extractHtmlPage, 'html_page', selectedModel, 2, 12000)
      return html
    }

    if (mode === 'brochure') {
      const payload = await streamPromptValidated(prompt, parseBrochurePayload, 'brochure_data')
      return `\`\`\`brochure_data\n${JSON.stringify(payload, null, 2)}\n\`\`\``
    }

    if (mode === 'dispensa') {
      const payload = await streamPromptValidated(prompt, parseDispensaPayload, 'dispensa_data')
      return `\`\`\`dispensa_data\n${JSON.stringify(payload, null, 2)}\n\`\`\``
    }

    return (await streamPrompt(prompt)).trim()
  }

  const generateDispensaPlan = async (
    userRequest: string,
    chatHistory: Message[],
    filesContext: string,
    signal?: AbortSignal
  ): Promise<DispensaPlan | null> => {
    const historyContext = chatHistory
      .filter(m => m.role !== 'system')
      .slice(-6)
      .map(m => `${m.role === 'user' ? 'Utente' : 'Assistente'}: ${m.content.substring(0, 300)}`)
      .join('\n')

    const prompt = [
      'Progetta il planning completo di una dispensa PDF ben formattata, destinata a impaginazione LaTeX.',
      '',
      'RISPOSTA OBBLIGATORIA:',
      '- Rispondi SOLO con un blocco ```dispensa_plan contenente JSON valido',
      '- Nessun commento prima o dopo',
      '',
      'SCHEMA JSON OBBLIGATORIO:',
      `{
  "title": "titolo dispensa",
  "subtitle": "sottotitolo",
  "objectives": ["obiettivo"],
  "sections": [
    {"id": "s1", "title": "titolo sezione", "focus": "cosa deve coprire"}
  ],
  "estimatedPages": "es. 8-10",
  "notes": ["vincolo editoriale o didattico"]
}`,
      '',
      'VINCOLI:',
      '- Struttura l intero documento',
      '- Pianifica una progressione didattica chiara',
      '- Prevedi sezioni adatte a formule, codice, box di definizione, esempi e tabelle quando servono',
      '- Massimo 10 sezioni',
      '',
      `RICHIESTA: ${userRequest}`,
      historyContext ? `CONTESTO CHAT:\n${historyContext}` : '',
      filesContext ? `MATERIALE ALLEGATO:\n${filesContext}` : '',
    ].filter(Boolean).join('\n')

    const response = await fetch('/api/v1/llm/teacher/chat-stream', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Response-Length': getResponseLength() },
      credentials: 'include',
      signal,
      body: JSON.stringify({
        content: prompt,
        history: [],
        provider: availableModels.find(item => item.id === selectedModel)?.provider || 'openai',
        model: selectedModel,
        agent_mode: 'default',
      })
    })
    if (!response.ok) throw new Error('Planning request failed')
    const reader = response.body?.getReader()
    let out = ''
    if (reader) {
      await consumeSseStream(reader, (data) => {
        if (data.type === 'chunk') out += data.content || ''
        if (data.type === 'done' && data.content) out = data.content
      })
    }
    return parseDispensaPlan(out)
  }

  // ── Deep research ──────────────────────────────────────────────────────────
  const researchDocFor = (convId: string): GeneratedDoc | null => {
    if (currentConversationId === convId && activeDoc?.type === 'research') return activeDoc
    const cached = docCacheRef.current[convId]
    return cached?.type === 'research' ? cached : null
  }

  const modelForResearch = () => {
    const info = availableModels.find((m) => m.id === selectedModel)
    return { provider: info?.provider || 'openai', model: selectedModel }
  }

  /** Step 1: ask the chatbot for the research topics (or a clarifying question) and show them for approval. */
  const proposeResearch = async (convId: string, userMessage: Message, request: string, signal: AbortSignal) => {
    const existing = researchDocFor(convId)
    setStreamingStatus(tl("Preparo il piano di ricerca…"))
    const { data } = await api.post('/llm/teacher/deep-research/plan', {
      content: request,
      history: messages.slice(-6).map((m) => ({ role: m.role, content: m.content })),
      existing_title: existing?.title,
      ...modelForResearch(),
    }, { signal })
    setStreamingStatus(null)
    let content: string
    if (data.plan?.subtopics?.length) {
      setPendingResearch({ convId, request, plan: data.plan })
      content = [
        existing ? tl("Per ampliare **{0}** propongo di cercare:", existing.title) : tl("Ecco come impostare la ricerca su **{0}**:", data.plan.title),
        '', ...data.plan.subtopics.map((s: { title: string }) => `- ${s.title}`), '',
        tl("Modifica argomenti e query nel riquadro qui sotto (o scrivimi cosa cambiare), poi premi **Approva e avvia**: la ricerca confronterà fonti originali, pertinenza e lacune, con citazioni cliccabili."),
      ].join('\n')
    } else {
      setPendingResearch(null)
      content = data.clarifying_question || tl("Puoi descrivere meglio cosa vuoi approfondire?")
    }
    const assistantMessage: Message = { id: `resp-${Date.now()}`, role: 'assistant', content, timestamp: new Date() }
    setMessages((prev) => [...prev, assistantMessage])
    await saveMessageToServer(convId, userMessage, assistantMessage, selectedModel)
  }

  /** Step 2: the approved plan runs as a background job; every sub-agent event updates the right-hand panel. */
  const startResearchRun = async () => {
    const pending = pendingResearch
    if (!pending || isLoading) return
    const { convId } = pending
    const existing = researchDocFor(convId)
    setPendingResearch(null)
    const userMessage: Message = { id: `msg-${Date.now()}`, role: 'user', content: tl("Approvo il piano di ricerca"), timestamp: new Date() }
    setMessages((prev) => [...prev, userMessage])
    setIsLoading(true)
    const abortController = new AbortController()
    activeGenerationAbortRef.current?.abort()
    activeGenerationAbortRef.current = abortController
    setResearchRun({ ...EMPTY_RESEARCH_RUN, status: 'running', statusText: tl("Avvio dei sub-agent…") })
    setResearchRunConv(convId)
    setShowCanvas(true)
    try {
      const response = await fetch('/api/v1/llm/teacher/deep-research/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Response-Length': getResponseLength() },
        credentials: 'include',
        signal: abortController.signal,
        body: JSON.stringify({
          plan: pending.plan,
          conversation_id: convId,
          existing_document: existing ? { title: existing.title, content: existing.content, version: existing.version } : null,
          ...modelForResearch(),
        }),
      })
      if (!response.ok || !response.body) throw new Error(tl("Impossibile avviare la ricerca"))
      researchJobIdRef.current = response.headers.get('X-Job-Id')
      notifyJobsChanged()
      let finalEvent: any = null
      await consumeSseStream(response.body.getReader(), (data) => {
        setResearchRun((prev) => applyResearchEvent(prev, data))
        if (data.type === 'done') finalEvent = data
        if (data.type === 'error') throw new Error(data.message || tl("Ricerca non riuscita"))
      }, { totalTimeoutMs: 3_600_000, idleTimeoutMs: 180_000 })
      if (!finalEvent) throw new Error(tl("La ricerca si è interrotta prima del termine"))
      const newDoc: GeneratedDoc = finalEvent.document
      setActiveDoc(newDoc)
      docCacheRef.current[convId] = newDoc
      localStorage.setItem('teacher_canvas_docs', JSON.stringify(docCacheRef.current))
      setConvsWithDocs((prev) => new Set([...prev, convId]))
      teacherApi.saveConversationDocument(convId, newDoc).catch((e) => console.warn('Failed to save research document:', e))
      const assistantMessage: Message = {
        id: `resp-${Date.now()}`, role: 'assistant', content: finalEvent.content, timestamp: new Date(),
        provider: finalEvent.provider, model: finalEvent.model, token_usage_json: finalEvent.token_usage,
      }
      setMessages((prev) => [...prev, assistantMessage])
      queryClient.invalidateQueries({ queryKey: ['llm-environmental-footprint'] })
      await saveMessageToServer(convId, userMessage, assistantMessage, selectedModel)
    } catch (e: any) {
      if (e?.name === 'AbortError') return
      setResearchRun((prev) => ({ ...prev, status: 'error', error: e?.message || tl("Ricerca non riuscita") }))
      setMessages((prev) => [...prev, { id: `err-${Date.now()}`, role: 'assistant', content: tl("La ricerca non è andata a buon fine: {0}", e?.message || 'errore sconosciuto'), timestamp: new Date() }])
    } finally {
      if (activeGenerationAbortRef.current === abortController) {
        activeGenerationAbortRef.current = null
        setIsLoading(false)
      }
    }
  }

  const stopResearch = () => {
    const jobId = researchJobIdRef.current
    researchJobIdRef.current = null
    activeGenerationAbortRef.current?.abort()
    activeGenerationAbortRef.current = null
    setIsLoading(false)
    setResearchRun((prev) => ({ ...prev, status: 'error', error: tl("Ricerca interrotta dal docente") }))
    cancelJob(jobId).catch(() => undefined)
  }

  const handleResearchDocEdit = (content: string) => {
    if (!activeDoc || activeDoc.type !== 'research' || !currentConversationId) return
    const edited = { ...activeDoc, content }
    setActiveDoc(edited)
    docCacheRef.current[currentConversationId] = edited
    localStorage.setItem('teacher_canvas_docs', JSON.stringify(docCacheRef.current))
    teacherApi.saveConversationDocument(currentConversationId, edited).catch((e) => console.warn('Failed to save research document:', e))
  }

  /** Edits made inside the canvas (inserted/removed images): keep the cache, local copy and server in sync. */
  const canvasSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const handleCanvasDocChange = (next: GeneratedDoc) => {
    if (!currentConversationId) return
    const changed = next.content !== activeDoc?.content
    const saved = changed ? { ...next, version: next.version + 1 } : next
    setActiveDoc(saved)
    docCacheRef.current[currentConversationId] = saved
    try { localStorage.setItem('teacher_canvas_docs', JSON.stringify(docCacheRef.current)) } catch { /* images may exceed the quota: the server copy is authoritative */ }
    const convId = currentConversationId
    if (canvasSaveTimerRef.current) clearTimeout(canvasSaveTimerRef.current)
    canvasSaveTimerRef.current = setTimeout(() => {
      teacherApi.saveConversationDocument(convId, saved).catch((e) => console.warn('Failed to save document images:', e))
    }, 700)
  }

  /**
   * «Converti → Dispensa di studio»: the page's content is the outline of a new handout written to study the topic
   * (planned, then section by section), saved as an editable document in Documenti.
   */
  const buildStudyDocument = async (source: { title: string; html: string }): Promise<ConvertedDoc> => {
    const material = generatedDocAgentSource(source.html, 8000)
    const request = [
      tl("Scrivi una dispensa di studio completa sul tema della lezione «{0}», per studenti che devono studiarlo o recuperarlo.", source.title),
      tl("Il materiale allegato è una pagina interattiva o una brochure usata in classe: NON descrivere la pagina, i pulsanti, le slide o le attività. Usa i suoi contenuti come traccia e AMPLIALI."),
      tl("Includi: contesto e premesse, spiegazioni distese, cause e conseguenze, persone, date e concetti chiave, esempi e documenti o fonti utili, collegamenti tra i fatti, punti chiave per sezione, esercizi e domande di verifica con soluzioni."),
      tl("Resta fedele ai fatti: quello che aggiungi deve essere corretto e verificabile."),
    ].join('\n')
    const plan = await generateDispensaPlan(request, [], material)
    if (!plan) throw new Error(tl("Non sono riuscito a progettare la dispensa: riprova."))
    const raw = await generateDocument('dispensa', request, [], material, false, null, plan)
    const payload = parseDispensaPayload(raw)
    if (!payload) throw new Error(tl("La dispensa generata non è valida: riprova."))
    const response = await teacherApi.createDocumentDraft({
      title: payload.title,
      doc_type: 'document',
      content_json: JSON.stringify({ type: 'document_v1', htmlContent: dispensaPayloadToDocumentHtml(payload) }),
    })
    const draftId = String(response.data?.id || '')
    if (!draftId) throw new Error(tl("Salvataggio nei Documenti non riuscito."))
    return { kind: 'document', draftId, title: payload.title }
  }

  /** A page converted from the canvas into Documenti gets its card in the chat, so the copy can be reopened later. */
  const handleCanvasConverted = (result: ConvertedDoc) => {
    const reference: PresentationDocumentData = { draft_id: result.draftId, title: result.title, slide_count: result.slideCount || 0, kind: result.kind }
    const content = [
      result.kind === 'document' ? tl("Il documento è pronto nei Documenti: puoi rivederlo, impaginarlo e pubblicarlo.") : tl("La presentazione di ripasso è pronta nei Documenti."),
      '',
      '```presentation_document',
      JSON.stringify(reference),
      '```',
    ].join('\n')
    const message: Message = { id: `converted-${result.draftId}`, role: 'assistant', content, timestamp: new Date() }
    setMessages(prev => [...prev, message])
    if (currentConversationId) {
      teacherApi.addMessage(currentConversationId, { role: 'assistant', content }).catch((e) => console.warn('Failed to save conversion message:', e))
    }
  }

  const openResponseArtifact = (content: string, convId: string, request: string): boolean => {
    if (requestsCodeOnly(request)) return false
    const html = extractHtmlPage(content)
    const type: GeneratedDoc['type'] | null = html ? 'html_page'
      : /```brochure_data\b/.test(content) && parseBrochurePayload(content) ? 'brochure'
      : /```dispensa_data\b/.test(content) && parseDispensaPayload(content) ? 'dispensa'
      : /```report_data\b/.test(content) && parseReportPayload(content) ? 'report' : null
    if (!type) return false
    const previous = docCacheRef.current[convId]
    const documentContent = html || content
    const doc: GeneratedDoc = {
      type, content: documentContent,
      title: previous?.type === type ? previous.title : request.slice(0, 60) || tl('Pagina interattiva'),
      version: previous?.type === type ? previous.version + (previous.content === documentContent ? 0 : 1) : 1,
      images: previous?.type === type ? previous.images : undefined,
    }
    docCacheRef.current[convId] = doc
    setActiveDoc(doc)
    setShowCanvas(true)
    setConvsWithDocs(prev => new Set([...prev, convId]))
    try { localStorage.setItem('teacher_canvas_docs', JSON.stringify(docCacheRef.current)) } catch { /* Server is authoritative. */ }
    teacherApi.saveConversationDocument(convId, doc).catch(error => console.warn('Failed to save generated artifact:', error))
    return true
  }

  const TOOL_TO_MODE: Record<string, AgentMode> = {
    image: 'image', brochure: 'brochure', dispensa: 'dispensa', html_page: 'html_page',
    quiz: 'quiz', dataset: 'dataset', deep_research: 'deep_research',
  }
  const DOC_TYPES: AgentMode[] = ['html_page', 'brochure', 'dispensa']

  /** The conversation's artifacts, oldest → newest, so the router can resolve "modificala" / "la pagina". */
  const collectRoutingArtifacts = (): { type: string; detail?: string }[] => {
    const found: { type: string; detail?: string }[] = []
    const push = (type: string, detail?: string) => {
      const i = found.findIndex(f => f.type === type)
      if (i >= 0) found.splice(i, 1) // keep only the latest of each kind, at its latest position
      found.push({ type, detail })
    }
    const cachedDoc = currentConversationId ? docCacheRef.current[currentConversationId] : null
    const doc = activeDoc ?? cachedDoc
    if (doc?.type === 'research') push('deep_research', doc.title)
    if (doc && DOC_TYPES.includes(doc.type as AgentMode)) push(doc.type, `v${doc.version ?? 1} · ${doc.title}`) // oldest guess, refined by messages below
    messages.forEach((m, idx) => {
      if (m.role !== 'assistant') return
      const ago = messages.length - idx
      const when = tl("{0} messaggi fa", ago)
      if (/!\[[^\]]*\]\(/.test(m.content) || m.content.includes('[IMMAGINE')) push('image', `generata ${when}`)
      if (m.content.includes('```presentation_document')) push('presentation', `creata ${when}`)
      if (extractHtmlPage(m.content)) push('html_page', when)
      if (/\*\*Pagina Interattiva (generata|aggiornata)/.test(m.content)) push('html_page', `${doc?.type === 'html_page' ? `v${doc.version} · ${doc.title} · ` : ''}${when}`)
      if (/\*\*Brochure (generata|aggiornata)/.test(m.content)) push('brochure', `${doc?.type === 'brochure' ? `${doc.title} · ` : ''}${when}`)
      if (/\*\*Dispensa (generata|aggiornata)/.test(m.content)) push('dispensa', `${doc?.type === 'dispensa' ? `${doc.title} · ` : ''}${when}`)
      if (m.content.includes('```quiz')) push('quiz', when)
      if (m.writingTask) push('writing_task', `v${m.writingTask.version ?? 1} · ${m.writingTask.title} · ${when}`)
    })
    return found
  }

  const updatePodcastMessage = (message: PodcastMessage, conversationId = currentConversationId) => {
    const update = (items: Message[]) => items.map(item => item.id === message.id ? { ...item, content: message.content, podcast: message.podcast } : item)
    if (currentConversationId_ref.current === conversationId) setMessages(update)
    if (conversationId) {
      const updated = update(conversationCacheRef.current[conversationId] || [])
      conversationCacheRef.current = { ...conversationCacheRef.current, [conversationId]: updated }
      setConversationCache(conversationCacheRef.current)
    }
  }

  const startPodcast = async (prompt: string, request: ChatSubmission) => {
    request.controller.signal.throwIfAborted()
    setIsLoading(true)
    try {
      const convId = await ensureConversation(prompt, request.controller.signal)
      if (!convId) throw new Error(tl('Non riesco ad aprire la conversazione. Riprova.'))
      const { data } = await podcastApi.configure(convId, prompt, attachedFiles.map(f => f.file), request.controller.signal)
      request.controller.signal.throwIfAborted()
      const newMessages: Message[] = [
        { ...data.user_message, role: 'user', timestamp: new Date(data.user_message.created_at) },
        { ...data.assistant_message, role: 'assistant', timestamp: new Date(data.assistant_message.created_at || Date.now()) },
      ]
      request.committed = true
      setPendingUserMessage(null)
      if (currentConversationId_ref.current === convId) setMessages(prev => [...prev, ...newMessages])
      conversationCacheRef.current = { ...conversationCacheRef.current, [convId]: [...(conversationCacheRef.current[convId] || []), ...newMessages] }
      setConversationCache(conversationCacheRef.current)
    } catch (error: any) {
      if (request.controller.signal.aborted) return
      toast({ title: 'Podcast', description: error?.response?.data?.detail || tl("Impossibile preparare il podcast. Riprova."), variant: 'destructive' })
    } finally { if (submissionRef.current === request) setIsLoading(false) }
  }

  const updateProtocolMessage = (message: ProtocolMessage, conversationId = currentConversationId) => {
    const update = (items: Message[]) => items.map(item => item.id === message.id
      ? { ...item, content: message.content, protocol: message.protocol } : item)
    if (currentConversationId_ref.current === conversationId) setMessages(update)
    if (conversationId) {
      conversationCacheRef.current = { ...conversationCacheRef.current,
        [conversationId]: update(conversationCacheRef.current[conversationId] || []) }
      setConversationCache(conversationCacheRef.current)
    }
  }

  const startProtocol = async (prompt: string, request: ChatSubmission) => {
    request.controller.signal.throwIfAborted()
    setIsLoading(true)
    setStreamingStatus(tl('Analizzo il protocollo e organizzo gli agenti…'))
    try {
      const convId = await ensureConversation(prompt, request.controller.signal)
      if (!convId) throw new Error(tl('Non riesco ad aprire la conversazione. Riprova.'))
      const { data } = await protocolApi.plan(convId, prompt, attachedFiles.map(f => f.file), request.controller.signal)
      request.controller.signal.throwIfAborted()
      const newMessages: Message[] = [
        { ...data.user_message, role: 'user', timestamp: new Date(data.user_message.created_at) },
        { ...data.assistant_message, role: 'assistant', timestamp: new Date(data.assistant_message.created_at) },
      ]
      request.committed = true
      setPendingUserMessage(null)
      if (currentConversationId_ref.current === convId) setMessages(prev => [...prev, ...newMessages])
      conversationCacheRef.current = { ...conversationCacheRef.current,
        [convId]: [...(conversationCacheRef.current[convId] || []), ...newMessages] }
      setConversationCache(conversationCacheRef.current)
    } catch (error: any) {
      if (request.controller.signal.aborted) return
      const detail = error?.response?.data?.detail
      toast({ title: tl('Modalità agentica'), description: typeof detail === 'string' ? detail : tl('Impossibile analizzare il protocollo. Controlla la lunghezza del testo e gli allegati, poi riprova.'), variant: 'destructive' })
    } finally { if (submissionRef.current === request) { setIsLoading(false); setStreamingStatus(null) } }
  }

  // Calendar agent: the Decisions router classified the message as a calendar edit (or it names the calendar).
  // It applies the changes right away and opens the calendar on the first touched day.
  const startCalendarAgent = async (prompt: string, request: ChatSubmission) => {
    request.controller.signal.throwIfAborted()
    setIsLoading(true)
    setStreamingStatus(tl('Aggiorno il calendario…'))
    try {
      const convId = await ensureConversation(prompt, request.controller.signal)
      if (!convId) throw new Error(tl('Non riesco ad aprire la conversazione. Riprova.'))
      let sessionId: string | null = null
      try { sessionId = JSON.parse(localStorage.getItem('teacher_selected_session') || 'null')?.id ?? null } catch { sessionId = null }
      const { data } = await calendarApi.agent(prompt, { conversationId: convId, sessionId, files: attachedFiles.map(f => f.file), signal: request.controller.signal })
      const now = new Date()
      request.controller.signal.throwIfAborted()
      const newMessages: Message[] = [
        data.user_message
          ? { id: data.user_message.id, role: 'user', content: data.user_message.content, timestamp: new Date(data.user_message.created_at) }
          : { id: `cal-u-${now.getTime()}`, role: 'user', content: prompt, timestamp: now },
        data.assistant_message
          ? { id: data.assistant_message.id, role: 'assistant', content: data.assistant_message.content, calendar: data.assistant_message.calendar, timestamp: new Date(data.assistant_message.created_at) }
          : { id: `cal-a-${now.getTime()}`, role: 'assistant', content: data.content, calendar: data.calendar, timestamp: now },
      ]
      request.committed = true
      setPendingUserMessage(null)
      if (currentConversationId_ref.current === convId) setMessages(prev => [...prev, ...newMessages])
      conversationCacheRef.current = { ...conversationCacheRef.current,
        [convId]: [...(conversationCacheRef.current[convId] || []), ...newMessages] }
      setConversationCache(conversationCacheRef.current)
      publishRealtimeEvent('calendar_changed', { event_id: `calendar-agent:${now.getTime()}`, action: 'agent' })
      if (data.calendar.created + data.calendar.updated > 0) openCalendarAt(data.calendar.focus_date, 'week')
    } catch (error: any) {
      if (request.controller.signal.aborted) return
      const detail = error?.response?.data?.detail
      toast({ title: tl('Calendario'), description: typeof detail === 'string' ? detail : tl('Non sono riuscito ad aggiornare il calendario. Riprova.'), variant: 'destructive' })
    } finally { if (submissionRef.current === request) { setIsLoading(false); setStreamingStatus(null) } }
  }

  // «Tema» mode: every message refines the prompt of a writing task (saved in the conversation); the card assigns it.
  const startWritingTask = async (prompt: string, request: ChatSubmission) => {
    request.controller.signal.throwIfAborted()
    setIsLoading(true)
    setStreamingStatus(tl('Preparo la traccia del tema…'))
    if (agentMode !== 'tema') setAgentMode('tema')
    try {
      const convId = await ensureConversation(prompt, request.controller.signal)
      if (!convId) throw new Error(tl('Non riesco ad aprire la conversazione. Riprova.'))
      const { data } = await authenticatedWritingApi.promptChat({ request: prompt, conversation_id: convId, session_id: activeTeacherSessionId() }, request.controller.signal)
      request.controller.signal.throwIfAborted()
      const now = new Date()
      const newMessages: Message[] = [
        data.user_message
          ? { id: data.user_message.id, role: 'user', content: data.user_message.content, timestamp: new Date(data.user_message.created_at) }
          : { id: request.message.id, role: 'user', content: prompt, timestamp: request.message.timestamp },
        data.assistant_message
          ? { id: data.assistant_message.id, role: 'assistant', content: data.assistant_message.content, writingTask: data.assistant_message.writing_task, timestamp: new Date(data.assistant_message.created_at) }
          : { id: `tema-a-${now.getTime()}`, role: 'assistant', content: data.content, writingTask: data.writing_task, timestamp: now },
      ]
      request.committed = true
      setPendingUserMessage(null)
      if (currentConversationId_ref.current === convId) setMessages(prev => [...prev, ...newMessages])
      conversationCacheRef.current = { ...conversationCacheRef.current, [convId]: [...(conversationCacheRef.current[convId] || []), ...newMessages] }
      setConversationCache(conversationCacheRef.current)
    } catch (error: any) {
      if (request.controller.signal.aborted) return
      const detail = error?.response?.data?.detail
      toast({ title: tl('Tema'), description: typeof detail === 'string' ? detail : tl('Non sono riuscito a preparare la traccia. Riprova.'), variant: 'destructive' })
    } finally { if (submissionRef.current === request) { setIsLoading(false); setStreamingStatus(null) } }
  }

  // Agentic hand-off: the request belongs to a platform section (Presentation Studio, Vibe Lab, ML Lab, notebooks...).
  // The chat shows a first reading of it with an "open" card instead of improvising the artifact in the conversation.
  const activeTeacherSessionId = () => {
    try { return JSON.parse(localStorage.getItem('teacher_selected_session') || 'null')?.id ?? null } catch { return null }
  }
  const handoffBlocker = (handoff: PlatformHandoff) =>
    handoff.needs_session && !activeTeacherSessionId() ? tl("Seleziona prima una sessione dalla barra in alto, poi riapri.") : undefined
  const openHandoff = (handoff: PlatformHandoff) => {
    if (!handoff.route) return
    stashHandoff(handoff)
    navigate(handoff.route)
  }
  const startHandoff = async (target: string, prompt: string, request: ChatSubmission) => {
    request.controller.signal.throwIfAborted()
    setIsLoading(true)
    setStreamingStatus(tl('Preparo il passaggio alla sezione giusta…'))
    try {
      const convId = await ensureConversation(prompt, request.controller.signal)
      if (!convId) throw new Error(tl('Non riesco ad aprire la conversazione. Riprova.'))
      // Attached documents travel as source material, and the last turns in full: that is where the real instructions are.
      const materials = await llmApi.handoffMaterials(attachedFiles.map(f => f.file), request.controller.signal).catch(() => [])
      const { data } = await llmApi.handoff(target, prompt, {
        conversationId: convId, recent: messages.slice(-6).map(m => ({ role: m.role, content: m.content })), materials, signal: request.controller.signal,
      })
      request.controller.signal.throwIfAborted()
      const now = new Date()
      const newMessages: Message[] = [
        data.user_message
          ? { id: data.user_message.id, role: 'user', content: data.user_message.content, timestamp: new Date(data.user_message.created_at) }
          : { id: request.message.id, role: 'user', content: prompt, timestamp: request.message.timestamp },
        data.assistant_message
          ? { id: data.assistant_message.id, role: 'assistant', content: data.assistant_message.content, handoff: data.assistant_message.handoff, timestamp: new Date(data.assistant_message.created_at) }
          : { id: `handoff-a-${now.getTime()}`, role: 'assistant', content: data.content, handoff: data.handoff, timestamp: now },
      ]
      request.committed = true
      setPendingUserMessage(null)
      if (currentConversationId_ref.current === convId) setMessages(prev => [...prev, ...newMessages])
      conversationCacheRef.current = { ...conversationCacheRef.current, [convId]: [...(conversationCacheRef.current[convId] || []), ...newMessages] }
      setConversationCache(conversationCacheRef.current)
    } catch (error: any) {
      if (request.controller.signal.aborted) return
      const detail = error?.response?.data?.detail
      toast({ title: tl('Apertura sezione'), description: typeof detail === 'string' ? detail : tl('Non sono riuscito a preparare il passaggio. Riprova.'), variant: 'destructive' })
    } finally { if (submissionRef.current === request) { setIsLoading(false); setStreamingStatus(null) } }
  }

  // Transparent intent routing: in plain Chat mode, OpenAI Decisions picks the action (create / edit / ask / chat)
  // and the artifact it targets (image, slides, page, ...), using what already exists in the conversation.
  const handleSend = async (overrideInput?: string) => {
    const text = (overrideInput ?? inputText).trim()
    if (submissionRef.current || isLoading || attachedYoutube?.status === 'loading') return
    if (!text && !attachedFiles.length && !attachedYoutube && !(agentMode === 'analysis' && analysisTaskId)) return
    avatarWorkRef.current = false
    setAvatarCue(cueForUser(text))

    const request: ChatSubmission = {
      controller: new AbortController(),
      message: {
        id: `user-${crypto.randomUUID()}`, role: 'user',
        content: text || attachedYoutube?.url || tl('Analizza questi documenti'), timestamp: new Date(),
      },
      committed: false,
      restoreDraft: () => {
        if (overrideInput === undefined) setInputText(current => current || inputText)
        setAttachedFiles(current => current.length ? current : attachedFiles)
        setAttachedYoutube(current => current || attachedYoutube)
      },
    }
    // Acquire synchronously: React state alone cannot guard two submissions in one render.
    submissionRef.current = request
    latestCompanionTurn.current = request.message.id
    activeGenerationAbortRef.current = request.controller
    stickToBottomRef.current = true
    setIsSubmitting(true)
    setPendingUserMessage(request.message)
    setStreamingStatus(tl('Richiesta ricevuta. Analizzo come aiutarti…'))
    if (overrideInput === undefined) {
      if (text) rememberPrompt(text)
      setInputText('')
    }
    setAttachedFiles([])
    setAttachedYoutube(null)

    const send = (mode: AgentMode, presentation = false, routing?: ToolRouting, intent?: 'create' | 'edit' | 'ask_about', artifact?: string) =>
      runSend(overrideInput, mode, presentation, routing, intent, artifact, request)
    try {
      // «va bene», «ok procedi», the banner's «Approva»: the handout plan shown in this chat is approved, so the
      // dispensa is written now. Without this the reply went to the router and the chat wrote the text in the page.
      if (dispensaPlanActive && text && isPlanApproval(text)) {
        return await send('dispensa', false, { tool: 'dispensa', action: 'create', top: 'dispensa', confidence: 1, alternatives: [], routed: true }, 'create', 'dispensa')
      }
      if (agentMode === 'default' && text && !attachedFiles.length && !attachedYoutube) {
        const reply = await resolveCompanionTurn(text, request.controller.signal)
        if (reply) return await runSend(overrideInput, 'default', false, undefined, undefined, undefined, request, reply)
      }
      if ((text || attachedFiles.length > 0) && (agentMode === 'protocol' || agentMode === 'default' && isProtocolRequest(text, attachedFiles.length > 0))) {
        return await startProtocol(text || tl('Analizza il protocollo allegato e prepara tutti i materiali necessari.'), request)
      }
      if ((text || attachedFiles.length > 0) && (agentMode === 'podcast' || agentMode === 'default' && isPodcastRequest(text))) {
        return await startPodcast(text || tl('Crea un podcast dai documenti allegati'), request)
      }
      if (agentMode === 'default' && text && isCalendarRequest(text)) return await startCalendarAgent(text, request)
      if (text && (agentMode === 'tema' || agentMode === 'default' && isWritingTaskRequest(text))) return await startWritingTask(text, request)
      if (agentMode === 'default' && isDeepResearchRequest(text)) {
        return await send('deep_research', false, { tool: 'deep_research', action: 'create', top: 'deep_research', confidence: 1, alternatives: [], routed: true })
      }
      const canRoute = overrideInput === undefined && agentMode === 'default' && !attachedYoutube && text.length > 0
      if (canRoute) {
        setStreamingStatus(tl('Richiesta ricevuta. Scelgo lo strumento più adatto…'))
        // Only decision errors fall back to chat. An execution error must never resend the prompt.
        let decision: Awaited<ReturnType<typeof llmApi.decideTool>>['data'] | undefined
        try {
          const response = await llmApi.decideTool(
            attachedFiles.length ? `${text}\nDocumenti allegati: ${attachedFiles.map(f => f.file.name).join(', ')}` : text,
            ['image', 'presentation', 'brochure', 'dispensa', 'html_page', 'quiz', 'dataset', 'podcast', 'deep_research', 'teaching_protocol', 'calendar', 'writing_task', ...HANDOFF_TARGETS, ...TEACHER_ONLY_TARGETS],
            collectRoutingArtifacts(),
            messages.slice(-4).map(m => ({ role: m.role, content: m.content })),
            request.controller.signal,
          )
          decision = response.data
        } catch (error) {
          if (request.controller.signal.aborted) return
          console.warn('Intent routing failed, using plain chat', error)
        }
        request.controller.signal.throwIfAborted()
        if (decision) {
          const data = decision
          const routing: ToolRouting = {
            tool: data.tool, action: data.action, top: data.top, confidence: data.confidence,
            alternatives: data.alternatives, actionAlternatives: data.action_alternatives, routed: data.routed,
          }
          setStreamingStatus(tl('Preparo la risposta…'))
          // Reuse the Decisions result for the companion, including requests handed to another section.
          if (data.routed && ['presentation', 'image', 'quiz', 'brochure', 'html_page', 'dispensa', 'dataset', 'deep_research', 'podcast', 'calendar', 'writing_task'].includes(data.tool)) {
            setAvatarCue(cueForWork(data.tool))
          }
          if (data.tool === 'calendar') return await startCalendarAgent(text, request)
          if (data.tool === 'writing_task' && data.action !== 'ask_about') return await startWritingTask(text, request)
          // New deck/document/lab project -> the section that does it. A deck built from attached files stays in the chat.
          if (isHandoffTarget(data.tool) && data.action === 'create' && !(data.tool === 'presentation' && attachedFiles.length > 0)) {
            return await startHandoff(data.tool, text, request)
          }
          if (data.tool === 'podcast' && data.action === 'create') return await startPodcast(text, request)
          if (data.tool === 'teaching_protocol' && data.action === 'create') return await startProtocol(text, request)
          const intent = data.action === 'create' || data.action === 'edit' || data.action === 'ask_about' ? data.action : undefined
          if (data.tool === 'chat' || !intent) return await send(agentMode, false, routing)
          if (data.tool === 'presentation') return await send('default', intent !== 'ask_about', routing, intent, data.tool)
          if (data.tool === 'image' && intent !== 'create' || intent === 'ask_about') return await send('default', false, routing, intent, data.tool)
          return await send(TOOL_TO_MODE[data.tool] || agentMode, false, routing, intent, data.tool)
        }
      }
      setStreamingStatus(tl('Preparo la risposta…'))
      return await send(agentMode)
    } catch (error: any) {
      if (!request.controller.signal.aborted) {
        toast({ title: tl('Invio non riuscito'), description: error?.message || tl('Riprova a inviare la richiesta.'), variant: 'destructive' })
      }
    } finally {
      if (submissionRef.current === request) {
        if (!request.committed) request.restoreDraft()
        submissionRef.current = null
        if (activeGenerationAbortRef.current === request.controller) activeGenerationAbortRef.current = null
        setPendingUserMessage(null)
        setIsSubmitting(false)
        setIsLoading(false)
        setStreamingStatus(null)
      }
    }
  }

  const runSend = async (overrideInput: string | undefined, routedMode: AgentMode, routedPresentation: boolean, routing: ToolRouting | undefined, intent: 'create' | 'edit' | 'ask_about' | undefined, artifact: string | undefined, request: ChatSubmission, companionReply?: CompanionReply) => {
    const abortController = request.controller
    const { signal } = abortController
    signal.throwIfAborted()
    stickToBottomRef.current = true // sending always brings the view back to the live bottom
    const agentMode = routedMode // shadows the selected mode: the Decisions router may pick a tool per message
    const userInput = (overrideInput ?? inputText).trim()

    const canSendAnalysis = agentMode === 'analysis' && analysisTaskId
    if ((!userInput && attachedFiles.length === 0 && !attachedYoutube && !canSendAnalysis) || attachedYoutube?.status === 'loading') return

    let attachments: MessageAttachment[] | undefined
    try { attachments = attachedFiles.length > 0 ? await buildMessageAttachments(attachedFiles.map(f => f.file)) : undefined }
    catch { toast({ title: tl("Caricamento non riuscito"), description: tl("Riprova a inviare il file multimediale."), variant: 'destructive' }); return }
    signal.throwIfAborted()
    const youtubeInfo = attachedYoutube ? `\n${attachedYoutube.url}` : ''
    let messageContent = userInput || (
      agentMode === 'analysis'
        ? tl("Analizza le risposte degli studenti")
        : agentMode === 'ocr'
          ? tl("Trascrivi elaborato con OCR")
        : attachedYoutube ? tl("Analizza questo video") : tl("Analizza questi documenti")
    )

    if (userInput && agentMode !== 'default' && agentMode !== 'image') {
      const prefixes: Partial<Record<AgentMode, string>> = {
        web_search: tl("RICERCA WEB:"),
        report: tl("GENERA REPORT:"),
        dataset: tl("GENERA DATASET:"),
        quiz: tl("GENERA QUIZ:"),
        ocr: 'OCR:',
      }
      const prefix = prefixes[agentMode]
      if (prefix && !messageContent.startsWith(prefix)) {
        messageContent = `${prefix} ${messageContent}`
      }
    }

    // When the Decisions router ran, its verdict replaces the keyword heuristics ("crea ... slide").
    const presentationRequested = !companionReply && (routing?.routed ? routedPresentation : (routedPresentation || isPresentationCreationRequest(messageContent)))
    const targetsPreviousImage = !!routing?.routed && artifact === 'image' && (intent === 'edit' || intent === 'ask_about')

    const convId = await ensureConversation(messageContent, signal)
    signal.throwIfAborted()
    if (!convId) throw new Error(tl('Non riesco ad aprire la conversazione. Riprova.'))

    if (routedMode === 'deep_research') {
      setAgentMode('deep_research')
      void syncConversationMode(convId, 'deep_research')
    }

    const userMessage: Message = {
      id: request.message.id,
      role: 'user',
      content: messageContent + youtubeInfo,
      attachments,
      timestamp: request.message.timestamp,
      routing,
    }

    request.committed = true
    setPendingUserMessage(null)
    setMessages(prev => [...prev, userMessage])

    const existingCachedMessages = conversationCacheRef.current[convId] || []
    const nextConversationMessages = [...existingCachedMessages, userMessage]
    const nextConversationCache = { ...conversationCacheRef.current, [convId]: nextConversationMessages }
    conversationCacheRef.current = nextConversationCache
    localStorage.setItem('teacher_support_messages_cache', JSON.stringify(nextConversationCache))
    setConversationCache(nextConversationCache)

    if (companionReply) {
      const assistantMessage: Message = {
        id: `resp-${crypto.randomUUID()}`,
        role: 'assistant',
        content: companionReply.content,
        timestamp: new Date(),
      }
      setMessages(previous => [...previous, assistantMessage])
      setAvatarCue(companionReply.gesture)
      if (companionReply.job) {
        const job = { ...companionReply.job, turn: { conversationId: convId, userMessageId: userMessage.id } }
        setSceneJobs(current => [...current.filter(other => other.id !== job.id), job])
        notifyJobsChanged()
      }
      await saveMessageToServer(convId, userMessage, assistantMessage)
      return
    }

    const currentMedia = attachedFiles.filter(f => mediaKind(f.file.name, f.file.type))
    const currentFiles = attachedFiles.filter(f => !mediaKind(f.file.name, f.file.type))
    // Follow-up edit of the image just generated ("togli lo sfondo"): re-attach it silently so img2img continues in line
    // When routing already ran, only re-attach the picture if the message really targets it.
    if (currentFiles.length === 0 && agentMode === 'default' && !presentationRequested && (!routing?.routed || targetsPreviousImage)) {
      const previous = await implicitEditImage(messages, userInput, targetsPreviousImage)
      if (previous) currentFiles.push({ file: previous, type: 'image' })
    }
    signal.throwIfAborted()
    const currentYoutube = attachedYoutube
    setIsLoading(true)
    if (agentMode !== 'default' || routedPresentation) {
      avatarWorkRef.current = true
      setAvatarCue(cueForWork(routedPresentation ? 'presentation' : agentMode))
    }

    // Build LLM content: append transcript if available
    let llmContent = messageContent + youtubeInfo
    if (currentMedia.length) llmContent += tl("\nSono allegati file audio/video riproducibili nel player. Non hai una trascrizione del loro contenuto: non inventarla.")
    if (currentYoutube?.status === 'ready' && currentYoutube.transcript) {
      const videoLabel = currentYoutube.title ? `"${currentYoutube.title}"` : currentYoutube.url
      llmContent = `${messageContent}\n\n---\nTRASCRITTO VIDEO YOUTUBE ${videoLabel}:\n${currentYoutube.transcript.substring(0, 25000)}`
    }

    // Questions about an existing page/brochure/handout: the chat model must actually see it.
    if (intent === 'ask_about' && artifact && DOC_TYPES.includes(artifact as AgentMode)) {
      const askedDoc = activeDoc?.type === artifact ? activeDoc : (docCacheRef.current[convId]?.type === artifact ? docCacheRef.current[convId] : null)
      if (askedDoc) llmContent += `\n\n--- ${artifact.toUpperCase()} ATTUALE (v${askedDoc.version ?? 1}) ---\n${askedDoc.content.substring(0, 12000)}\n--- FINE ---`
    }

    // Notebook RAG for generation paths that bypass the streaming chat endpoint (documents, slides).
    // Streaming modes (chat, quiz, exercise, dataset, report) are grounded server-side via kb_project_ids.
    const usesClientSideGeneration =
      agentMode === 'html_page' || agentMode === 'brochure' || agentMode === 'dispensa'
      || (agentMode === 'default' && presentationRequested)
    if (attachedNotebooks.length > 0 && usesClientSideGeneration) {
      try {
        setStreamingStatus(tl("Ricerca nei notebook RAG allegati…"))
        const results = await Promise.all(attachedNotebooks.map((nb) =>
          teacherRagApi.search(userInput || messageContent, undefined, 12, nb.id).then((r) => (r.data || []) as Array<{ document_title: string; page?: number; text: string; score?: number }>)))
        const fragments = results.flat().sort((a, b) => (b.score ?? 0) - (a.score ?? 0)).slice(0, 14)
        if (fragments.length > 0) {
          llmContent += '\n\n--- BASE DI CONOSCENZA (RAG) ---\nUsa questi frammenti dai notebook del docente come fonte primaria:\n\n'
            + fragments.map((f, i) => `[${i + 1}] ${f.document_title}${f.page ? ` (p.${f.page})` : ''}:\n${f.text}`).join('\n\n')
            + tl("\n--- FINE BASE DI CONOSCENZA ---")
        }
      } catch (kbError) {
        console.warn('Notebook RAG retrieval failed', kbError)
      } finally {
        if (submissionRef.current === request) setStreamingStatus(null)
      }
    }

    signal.throwIfAborted()
    try {
      if (currentMedia.length && !currentFiles.length && !userInput) {
        const assistantMessage: Message = { id: `media-${Date.now()}`, role: 'assistant', content: tl("I file sono pronti: usa il player per riprodurli. Per i video puoi scegliere finestra flottante, PiP e schermo intero."), timestamp: new Date() }
        setMessages(prev => [...prev, assistantMessage])
        await saveMessageToServer(convId, userMessage, assistantMessage)
        return
      }
      if (agentMode === 'default' && presentationRequested) {
        const assistantId = `presentation-${Date.now()}`
        setMessages(prev => [...prev, {
          id: assistantId,
          role: 'assistant' as const,
          content: intent === 'edit' ? tl("Sto aggiornando la presentazione…") : tl("Sto creando una presentazione editabile e la salverò nei Documenti…"),
          timestamp: new Date(),
        }])
        setStreamingStatus(intent === 'edit' ? tl("Aggiorno la presentazione esistente…") : tl("Creo una presentazione editabile…"))

        // Edit: load the deck created earlier in this chat so the agent changes it instead of starting over.
        let editingDraftId = ''
        let currentPresentation: Record<string, unknown> | undefined
        if (intent === 'edit') {
          const refs = [...messages].reverse().map(m => /```presentation_document\s*([\s\S]*?)```/.exec(m.content)?.[1]).filter(Boolean) as string[]
          try { editingDraftId = String(JSON.parse(refs[0] || '{}').draft_id || '') } catch { /* no reference */ }
          const drafts = editingDraftId ? ((await teacherApi.listDocumentDrafts()).data || []) as Array<{ id: string; content_json?: string }> : []
          const draft = drafts.find(d => String(d.id) === editingDraftId)
          try { currentPresentation = draft?.content_json ? JSON.parse(draft.content_json) : undefined } catch { /* unreadable */ }
          if (!currentPresentation) throw new Error(tl("Non trovo la presentazione da modificare: aprila dai Documenti oppure chiedimi di crearne una nuova."))
        }

        const attachmentContext = currentFiles.length > 0
          ? tl("\n\nMateriali allegati dal docente: {0}.", currentFiles.map(item => item.file.name).join(', '))
          : ''
        const response = await llmApi.presentationAgent({
          prompt: `${llmContent}${attachmentContext}`,
          mode: editingDraftId ? 'edit' : 'create',
          current_presentation: currentPresentation,
          format: '16:9',
          dims: { width: 960, height: 540 },
        }, signal)
        const presentation = response.data as {
          title?: string
          format?: string
          slides?: Array<Record<string, unknown>>
          theme?: Record<string, unknown>
        }
        if (!Array.isArray(presentation.slides) || presentation.slides.length === 0) {
          throw new Error(tl("La generazione non ha prodotto slide modificabili."))
        }

        const title = presentation.title?.trim() || tl("Nuova presentazione")
        const presentationDraft = {
          title,
          doc_type: 'presentation',
          content_json: JSON.stringify({
            type: 'presentation_v2',
            format: presentation.format || '16:9',
            title,
            slides: presentation.slides,
            ...(presentation.theme ? { theme: presentation.theme } : {}),
          }),
        }
        const draftResponse = editingDraftId
          ? await teacherApi.updateDocumentDraft(editingDraftId, presentationDraft)
          : await teacherApi.createDocumentDraft(presentationDraft)
        const draftId = String(draftResponse.data?.id || editingDraftId || '')
        if (!draftId) throw new Error(tl("La presentazione è stata generata, ma non è stato possibile salvarla nei Documenti."))

        const presentationReference: PresentationDocumentData = {
          draft_id: draftId,
          title,
          slide_count: presentation.slides.length,
        }
        const assistantContent = [
          editingDraftId ? tl("Presentazione aggiornata nella sezione Documenti.") : tl("Presentazione editabile pronta nella sezione Documenti."),
          '',
          '```presentation_document',
          JSON.stringify(presentationReference),
          '```',
        ].join('\n')
        setStreamingStatus(null)
        setMessages(prev => prev.map(message => (
          message.id === assistantId
            ? { ...message, content: assistantContent, provider: 'anthropic', model: 'presentation-agent' }
            : message
        )))
        const assistantMessage: Message = {
          id: assistantId,
          role: 'assistant',
          content: assistantContent,
          timestamp: new Date(),
          provider: 'anthropic',
          model: 'presentation-agent',
        }
        await saveMessageToServer(convId, userMessage, assistantMessage, 'presentation-agent')
        queryClient.invalidateQueries({ queryKey: ['teacher-document-drafts'] })

      } else if (agentMode === 'ocr') {
        const imageFile = currentFiles.find(f => f.type === 'image')?.file
        const imageAttachment = currentFiles.find(f => f.type === 'image')
        if (!imageFile) {
          throw new Error(tl("Allega una foto dell elaborato prima di avviare l OCR."))
        }

        const assistantId = `ocr-${Date.now()}`
        setMessages(prev => [...prev, {
          id: assistantId,
          role: 'assistant' as const,
          content: tl("Sto leggendo l immagine con OCR locale..."),
          timestamp: new Date()
        }])

        const response = await teacherApi.transcribeOcr(imageFile)
        const text = (response.data?.text || '').trim()
        const confidence = typeof response.data?.confidence === 'number'
          ? `\n\n**Confidenza media:** ${(response.data.confidence * 100).toFixed(1)}%`
          : ''
        const assistantContent = text
          ? [
              tl("**Trascrizione OCR**"),
              '',
              '```text',
              text,
              '```',
              '',
              tl("**Motore locale:** {0}{1}", response.data.engine, confidence),
            ].join('\n')
          : `**Trascrizione OCR**\n\nNon ho rilevato testo leggibile nell immagine.\n\n**Motore locale:** ${response.data.engine}`

        setMessages(prev => prev.map(m => m.id === assistantId ? { ...m, content: assistantContent } : m))
        setOcrOverlays(prev => ({
          ...prev,
          [assistantId]: {
            imageUrl: imageAttachment?.preview || URL.createObjectURL(imageFile),
            filename: imageFile.name,
            engine: response.data.engine,
            lines: normalizeOcrOverlayLines(response.data.lines),
          },
        }))
        const assistantMessage: Message = {
          id: assistantId,
          role: 'assistant',
          content: assistantContent,
          timestamp: new Date(),
          provider: 'local',
          model: response.data.engine,
        }
        await saveMessageToServer(convId, userMessage, assistantMessage, response.data.engine)

      } else if (agentMode === 'image') {
        // IMAGE GENERATION FLOW
        const providerLabel = imageProvider === 'dall-e' ? 'DALL-E 3' : 'GPT Image 1.5'

        // Step 1: Show connecting status
        setImageGenerationProgress({
          status: `Connessione al server ${providerLabel}...`,
          step: 'connecting',
          provider: providerLabel
        })

        // Step 2: Prompt Enhancement
        setImageGenerationProgress({
          status: 'Ottimizzazione del prompt...',
          step: 'enhancing',
          provider: providerLabel
        })

        const expansionPrompt = `Sei un esperto Prompt Engineer. Il tuo compito e' scrivere un prompt dettagliato e ottimizzato per generare un'immagine con il modello ${providerLabel}.

Basati sulla conversazione precedente per capire se l'utente sta chiedendo una nuova immagine o modifiche a una esistente.

Descrizione utente: "${llmContent}"

REGOLE IMPORTANTI:
- Scrivi SOLO il prompt in inglese, nient'altro.
- Sii molto descrittivo: specifica stile artistico, illuminazione, composizione, colori e dettagli tecnici.
- NON scrivere spiegazioni, commenti o altro testo.
- NON creare quiz, domande o contenuti didattici.
- Rispondi SOLO con il prompt ottimizzato per la generazione dell'immagine.`

        // Use actual history for context
        const expansionHistory = messages.map(m => ({ role: m.role, content: m.content }))

        const expansionResponse = await llmApi.teacherChat(
          expansionPrompt,
          expansionHistory,
          'tutor',  // NON usare 'teacher_support' - ha uses_agent:true che attiva intent classification
          availableModels.find(m => m.id === platformDefaultModel)?.provider || 'openai',
          platformDefaultModel || 'gpt-5.6-luna',
          undefined,
          undefined,
          signal
        )

        const enhancedPrompt = expansionResponse.data?.response?.trim() || llmContent

        // Step 3: Show enhanced prompt and start generation
        setImageGenerationProgress({
          status: `Generazione immagine con ${providerLabel}...`,
          step: 'generating',
          provider: providerLabel,
          enhancedPrompt: enhancedPrompt
        })

        console.log("Generating image with prompt:", enhancedPrompt, "Provider:", imageProvider)
        const genResponse = await llmApi.generateImage(enhancedPrompt, imageProvider, signal)
        const imageUrl = genResponse.data?.image_url
        console.log("Image URL received:", imageUrl ? imageUrl.substring(0, 50) + "..." : "None")

        // Clear progress
        setImageGenerationProgress(null)

        if (imageUrl) {
          const assistantMessage: Message = {
            id: `resp-${Date.now()}`,
            role: 'assistant',
            content: `**Immagine Generata**\n\n![Generata](${imageUrl})\n\n**Prompt Effettivo:**\n\`${enhancedPrompt}\``,
            timestamp: new Date(),
            provider: imageProvider === 'dall-e' || imageProvider === 'gpt-image-2-2026-04-21' ? 'openai' : 'flux',
            model: imageProvider === 'dall-e' ? 'dall-e-3' : imageProvider,
            token_usage_json: { image_count: 1 },
          }
          // IMPORTANTE: Aggiorna anche messages per mostrare subito l'immagine nella chat
          setMessages(prev => [...prev, assistantMessage])
          queryClient.invalidateQueries({ queryKey: ['llm-environmental-footprint'] })

          // Save to server
          await saveMessageToServer(convId, userMessage, assistantMessage, selectedModel)
        } else {
          throw new Error(tl("Nessuna URL immagine ricevuta"))
        }

      } else if (agentMode === 'analysis') {
        if (!analysisSessionId || !analysisTaskId) {
          throw new Error(tl("Seleziona una sessione e un compito prima di avviare l'analisi."))
        }
        const taskTitle = analysisTasksData?.find(t => t.id === analysisTaskId)?.title || tl("compito selezionato")
        const sessionTitle = (classesData || []).find((s: any) => s.id === analysisSessionId)?.title || tl("sessione")

        // Show status in the streaming slot
        const assistantId = `resp-${Date.now()}`
        setMessages(prev => [...prev, { id: assistantId, role: 'assistant' as const, content: '', timestamp: new Date() }])
        setStreamingStatus(tl("Caricamento risposte per «{0}»...", taskTitle))

        const res = await teacherApi.analyzeTask(analysisSessionId, analysisTaskId, userInput || undefined, signal)
        const data = res.data
        const submissionSummary = tl("*{0} su {1} studenti hanno consegnato «{2}» (sessione: {3})*\n\n", data.submission_count, data.total_students, data.task_title, sessionTitle)
        const fullContent = data.formatted_analysis
          || submissionSummary + (data.overview?.summary || tl("Nessuna analisi disponibile."))

        setStreamingStatus(null)
        setMessages(prev => prev.map(m => m.id === assistantId ? { ...m, content: fullContent } : m))
        const finalMsg: Message = { id: assistantId, role: 'assistant', content: fullContent, timestamp: new Date() }
        queryClient.invalidateQueries({ queryKey: ['llm-environmental-footprint'] })
        await saveMessageToServer(convId, userMessage, finalMsg, selectedModel)

      } else if (agentMode === 'html_page') {
        // HTML INTERACTIVE PAGE GENERATION
        setIsGeneratingDoc(true)
        const filesContext = currentFiles.map(f => f.file.name).join(', ')
        const cachedDoc = docCacheRef.current[convId]
        const recoveredHtml = [...messages].reverse().filter(message => message.role === 'assistant').map(message => extractHtmlPage(message.content)).find(Boolean)
        const recoveredDoc: GeneratedDoc | null = recoveredHtml ? { type: 'html_page', content: recoveredHtml, version: 1, title: tl('Pagina interattiva') } : null
        const baseDoc = activeDoc?.type === 'html_page' ? activeDoc : (cachedDoc?.type === 'html_page' ? cachedDoc : recoveredDoc)
        // Router verdict wins: "edit" modifies the existing page even with the canvas closed; "create" never overwrites it.
        const isEdit = intent === 'edit' ? !!baseDoc : intent === 'create' ? false : (showCanvas && activeDoc?.type === 'html_page')

        const phases = isEdit
          ? [tl("Analizzo la pagina attuale"), tl("Applico le modifiche richieste"), tl("Riscrivo l'interattività (JavaScript)"), tl("Controllo e salvo")]
          : [tl("Progetto layout e contenuti"), tl("Scrivo struttura e stile (HTML/CSS)"), tl("Aggiungo l'interattività (JavaScript)"), tl("Controllo e salvo")]
        const startedAt = Date.now()
        const progressId = `progress-${startedAt}`
        const title = isEdit ? tl("Aggiorno la tua pagina interattiva") : tl("Genero la tua pagina interattiva")
        setGenProgress(isEdit
          ? { title, phases, activeIndex: 0, note: tl("Invio la pagina attuale al modello per applicare le modifiche…"), startedAt }
          : { title, phases, activeIndex: 0, note: tl("Invio la richiesta al modello e attendo i primi token…"), startedAt })

        try {
          const htmlContent = await generateDocument(
            'html_page',
            llmContent,
            messages,
            filesContext,
            isEdit,
            baseDoc,
            null,
            signal,
            ({ text, attempt, maxAttempts }) => {
              const activeIndex = !text ? 0
                : /<\/html>/i.test(text) ? 3
                : /<script/i.test(text) ? 2
                : /<style|<body/i.test(text) ? 1
                : 0
              const note = !text
                ? (attempt > 0 ? tl("Tentativo {0}/{1}: l'output era incompleto, rigenero da capo…", attempt + 1, maxAttempts) : tl("Il modello sta ragionando sul progetto…"))
                : activeIndex === 1 ? tl("Sto scrivendo struttura e stile della pagina…")
                : activeIndex === 2 ? tl("Sto scrivendo la logica interattiva: è la parte più lunga…")
                : activeIndex === 3 ? tl("Codice completato, verifico che la pagina sia valida…")
                : tl("Sto definendo la struttura dei contenuti…")
              setGenProgress({ title, phases, activeIndex, note: attempt > 0 && text ? tl("Tentativo {0}/{1} · {2}", attempt + 1, maxAttempts, note) : note, chars: text.length, startedAt })
            }
          )
          if (isEdit && baseDoc && htmlContent.trim() === baseDoc.content.trim()) {
            throw new Error(tl("Il modello non ha applicato nessuna modifica alla pagina. Riprova descrivendo il cambiamento in modo più specifico."))
          }
          setGenProgress({ title, phases, activeIndex: 3, note: tl("Salvo la pagina nei tuoi documenti…"), startedAt })

          const newDoc: GeneratedDoc = {
            type: 'html_page',
            content: htmlContent,
            version: isEdit ? (baseDoc?.version ?? 0) + 1 : 1,
            title: isEdit && baseDoc ? baseDoc.title : messageContent.substring(0, 60),
            images: isEdit ? baseDoc?.images : undefined,
          }
          setActiveDoc(newDoc)
          setShowCanvas(true)
          docCacheRef.current[convId] = newDoc
          localStorage.setItem('teacher_canvas_docs', JSON.stringify(docCacheRef.current))
          setConvsWithDocs(prev => new Set([...prev, convId]))
          teacherApi.saveConversationDocument(convId, newDoc).catch((e) => {
            console.warn('Failed to save document to server:', e)
          })

          const finalContent = isEdit
            ? tl("**Pagina Interattiva aggiornata** (v{0}) — le modifiche sono visibili nel canvas a destra.", newDoc.version)
            : tl("**Pagina Interattiva generata** (v{0}) — il codice è aperto nel canvas. Puoi chiedere modifiche continuando la chat.", newDoc.version)
          const assistantMessage: Message = { id: progressId, role: 'assistant', content: finalContent, timestamp: new Date(), provider: availableModels.find(item => item.id === selectedModel)?.provider, model: selectedModel }
          setGenProgress(null)
          setMessages(prev => [...prev, assistantMessage])
          await saveMessageToServer(convId, userMessage, assistantMessage, selectedModel)
        } finally {
          setGenProgress(null)
          setIsGeneratingDoc(false)
        }
      } else if (agentMode === 'deep_research') {
        const pendingForConv = pendingResearch?.convId === convId ? pendingResearch : null
        const request = pendingForConv
          ? `${pendingForConv.request}\n\nModifiche richieste dal docente: ${userInput}`
          : userInput || messageContent
        await proposeResearch(convId, userMessage, request, signal)
      } else if (agentMode === 'brochure' || agentMode === 'dispensa') {
        // DOCUMENT GENERATION/EDITING FLOW
        setIsGeneratingDoc(true)
        const filesContext = currentFiles.map(f => f.file.name).join(', ')
        const cachedDoc = docCacheRef.current[convId]
        const baseDoc = activeDoc?.type === agentMode ? activeDoc : (cachedDoc?.type === agentMode ? cachedDoc : null)
        const isEdit = intent === 'edit' ? !!baseDoc : intent === 'create' ? false : (showCanvas && activeDoc?.type === agentMode)
        const docLabel = agentMode === 'brochure' ? 'Brochure' : tl("Dispensa")

        const planApproved = dispensaPlanActive && isPlanApproval(userInput)
        const shouldPlanDispensa = agentMode === 'dispensa' && !isEdit && !planApproved

        if (shouldPlanDispensa) {
          // A reply to a plan still on screen changes that plan: keep the original request and add the changes.
          const planRequest = dispensaPlanActive && pendingDispensaRequest
            ? `${pendingDispensaRequest}\n\n${tl("Modifiche richieste al piano:")} ${llmContent}`
            : llmContent
          const plan = await generateDispensaPlan(planRequest, messages, filesContext, signal)
          setIsGeneratingDoc(false)
          if (!plan) {
            throw new Error(tl("Planning dispensa non valido."))
          }
          setPendingDispensaPlan(plan)
          setPendingDispensaRequest(planRequest)
          setPendingDispensaConvId(convId)
          setPendingDispensaFilesContext(filesContext)
          const planSummary = [
            tl("## Piano dispensa"),
            tl("**Titolo:** {0}", plan.title),
            plan.subtitle ? tl("**Sottotitolo:** {0}", plan.subtitle) : '',
            plan.estimatedPages ? tl("**Stima pagine:** {0}", plan.estimatedPages) : '',
            plan.objectives.length ? tl("**Obiettivi:** {0}", plan.objectives.join(' · ')) : '',
            '',
            ...plan.sections.map((section, index) => `${index + 1}. **${section.title}**${section.focus ? ` — ${section.focus}` : ''}`),
          ].filter(Boolean).join('\n')
          const assistantMessage: Message = {
            id: `plan-${Date.now()}`,
            role: 'assistant',
            content: `${planSummary}\n\n${tl("Rispondi «va bene» (o premi «Approva e genera») per scrivere la dispensa, oppure dimmi cosa cambiare nel piano.")}`,
            timestamp: new Date(),
            provider: availableModels.find(item => item.id === selectedModel)?.provider,
            model: selectedModel,
          }
          setMessages(prev => [...prev, assistantMessage])
          await saveMessageToServer(convId, userMessage, assistantMessage, selectedModel)
          return
        }

        // Add live progress message
        const progressId = `progress-${Date.now()}`
        const progressSteps = isEdit
          ? [tl("Analizzando il documento corrente..."), tl("Applicando le modifiche richieste..."), tl("Rigenerando il contenuto..."), tl("Quasi pronto...")]
          : agentMode === 'brochure'
            ? [tl("Progettando il layout e la palette colori..."), tl("Generando le sezioni di contenuto..."), tl("Ottimizzando il design HTML..."), tl("Finalizzando la brochure...")]
            : [tl("Strutturando capitoli, box e layout HTML..."), tl("Generando contenuto accademico con formule..."), tl("Revisione critica del documento..."), tl("Migliorando e finalizzando la dispensa...")]
        setMessages(prev => [...prev, { id: progressId, role: 'assistant' as const, content: progressSteps[0], timestamp: new Date() }])

        // Advance progress steps during generation
        let stepIdx = 0
        const progressTimer = setInterval(() => {
          stepIdx = Math.min(stepIdx + 1, progressSteps.length - 1)
          setMessages(prev => prev.map(m => m.id === progressId ? { ...m, content: progressSteps[stepIdx] } : m))
        }, 4000)

        try {
          const docContent = await generateDocument(
            agentMode,
            planApproved && agentMode === 'dispensa' && !isEdit
              ? (pendingDispensaRequest || llmContent)
              : llmContent,
            messages,
            planApproved && agentMode === 'dispensa' && !isEdit ? pendingDispensaFilesContext : filesContext,
            isEdit,
            baseDoc,
            planApproved && agentMode === 'dispensa' && !isEdit ? pendingDispensaPlan : null,
            signal
          )

          clearInterval(progressTimer)

          const parsedDocPayload = agentMode === 'brochure'
            ? parseBrochurePayload(docContent)
            : parseDispensaPayload(docContent)

          const newDoc: GeneratedDoc = {
            type: agentMode,
            content: parsedDocPayload ? JSON.stringify(parsedDocPayload, null, 2) : docContent,
            version: isEdit ? (baseDoc?.version ?? 0) + 1 : 1,
            title: parsedDocPayload?.title || (isEdit && baseDoc ? baseDoc.title : agentMode === 'dispensa' && planApproved && pendingDispensaPlan ? pendingDispensaPlan.title : messageContent.substring(0, 60)),
            images: isEdit ? baseDoc?.images : undefined,
          }
          setActiveDoc(newDoc)
          setShowCanvas(true)
          if (agentMode === 'dispensa') {
            setPendingDispensaPlan(null)
            setPendingDispensaConvId(null)
            setPendingDispensaRequest(null)
            setPendingDispensaFilesContext('')
          }

          // Persist doc to server (primary) + localStorage (fallback/offline)
          docCacheRef.current[convId] = newDoc
          localStorage.setItem('teacher_canvas_docs', JSON.stringify(docCacheRef.current))
          setConvsWithDocs(prev => new Set([...prev, convId]))
          teacherApi.saveConversationDocument(convId, newDoc).catch((e) => {
            console.warn('Failed to save document to server:', e)
          })

          // Replace progress message with final result
          const finalContent = isEdit
            ? tl("**{0} aggiornata** (v{1}) — le modifiche sono visibili nel canvas a destra.", docLabel, newDoc.version)
            : tl("**{0} generata** (v{1}) — il documento è aperto nel canvas. Puoi chiedere modifiche continuando la chat.", docLabel, newDoc.version)
          setMessages(prev => prev.map(m => m.id === progressId ? { ...m, content: finalContent } : m))
          const assistantMessage: Message = { id: progressId, role: 'assistant', content: finalContent, timestamp: new Date(), provider: availableModels.find(item => item.id === selectedModel)?.provider, model: selectedModel }
          await saveMessageToServer(convId, userMessage, assistantMessage, selectedModel)
        } catch (e) {
          clearInterval(progressTimer)
          setMessages(prev => prev.filter(m => m.id !== progressId))
          throw e
        } finally {
          setIsGeneratingDoc(false)
        }
      } else if (agentMode === 'web_search' || agentMode === 'quiz' || agentMode === 'dataset' || agentMode === 'report') {
        const streamResult = await runStreamingRequest(llmContent, [...messages, userMessage], { signal, conversationId: convId, userMessage: userMessage.content })
        let assistantContent = streamResult.content
        const shouldBuildReportArtifact = agentMode === 'report'
          && !/```session_selector[\s\S]*?```/.test(streamResult.content)
          && !/```report_type_selector[\s\S]*?```/.test(streamResult.content)
          && !/```student_selector[\s\S]*?```/.test(streamResult.content)

        if (shouldBuildReportArtifact) {
          setIsGeneratingDoc(true)
          setStreamingStatus(tl("Generazione dashboard interattiva..."))
          try {
            const reportPayloadRaw = await generateDocument(
              'report',
              streamResult.content,
              [...messages, userMessage],
              '',
              false,
              null,
              null,
              signal
            )
            const parsedPayload = parseReportPayload(reportPayloadRaw)
            const reportDoc: GeneratedDoc = {
              type: 'report',
              content: parsedPayload ? JSON.stringify(parsedPayload, null, 2) : reportPayloadRaw,
              version: currentConversationId === convId && activeDoc?.type === 'report'
                ? (activeDoc.version ?? 0) + 1
                : ((docCacheRef.current[convId]?.type === 'report' ? docCacheRef.current[convId].version : 0) + 1),
              title: userInput.substring(0, 80) || tl("Report interattivo classe"),
            }
            setActiveDoc(reportDoc)
            setShowCanvas(true)
            docCacheRef.current[convId] = reportDoc
            localStorage.setItem('teacher_canvas_docs', JSON.stringify(docCacheRef.current))
            setConvsWithDocs(prev => new Set([...prev, convId]))
            teacherApi.saveConversationDocument(convId, reportDoc).catch((e) => {
              console.warn('Failed to save report document to server:', e)
            })
            assistantContent = `${streamResult.content}\n\n**Dashboard interattiva generata** — il report avanzato è aperto nel canvas.`
          } finally {
            setIsGeneratingDoc(false)
            setStreamingStatus(null)
          }
        }

        const assistantMessage: Message = {
          id: `resp-${Date.now()}`,
          role: 'assistant',
          content: assistantContent,
          timestamp: new Date(),
          provider: streamResult.provider,
          model: streamResult.model,
          token_usage_json: streamResult.token_usage_json,
        }
        setMessages(prev => [...prev, assistantMessage])
        queryClient.invalidateQueries({ queryKey: ['llm-environmental-footprint'] })
        await saveMessageToServer(convId, userMessage, assistantMessage, 'claude-haiku-4-5-20251001')
      } else {
        // STANDARD CHAT FLOW
        const history = messages.map(m => ({ role: m.role, content: m.content }))
        const modelInfo = availableModels.find(m => m.id === selectedModel)

        if (currentFiles.length > 0) {
          // Files: use non-streaming endpoint (files can't go over SSE JSON)
          const response = await llmApi.teacherChatWithFiles(
            llmContent,
            history,
            'teacher_support',
            modelInfo?.provider || 'openai',
            selectedModel,
            currentFiles.map(f => f.file),
            imageProvider,
            imageSize,
            signal,
            activeBotRef.current?.id,
          )
          const assistantMessage: Message = {
            id: `resp-${Date.now()}`,
            role: 'assistant',
            content: response.data?.response || tl("Errore nella risposta."),
            timestamp: new Date(),
            provider: response.data?.provider,
            model: response.data?.model,
            token_usage_json: {
              prompt_tokens: response.data?.prompt_tokens,
              completion_tokens: response.data?.completion_tokens,
              ...(response.data?.image_count ? { image_count: response.data.image_count } : {}),
            },
          }
          openResponseArtifact(assistantMessage.content, convId, userInput)
          setMessages(prev => [...prev, assistantMessage])
          queryClient.invalidateQueries({ queryKey: ['llm-environmental-footprint'] })
          await saveMessageToServer(convId, userMessage, assistantMessage, selectedModel)
        } else {
          // Text-only: use streaming endpoint for typewriter effect
          const assistantId = `resp-${Date.now()}`
          setMessages(prev => [...prev, { id: assistantId, role: 'assistant' as const, content: '', timestamp: new Date() }])

          const _sessionId = (() => {
            try { return JSON.parse(localStorage.getItem('teacher_selected_session') || 'null')?.id ?? undefined }
            catch { return undefined }
          })()

          // history already excludes the current user message — backend appends it via `content`
          const streamResult = await runStreamingRequest(llmContent, messages, {
            sessionId: _sessionId,
            signal,
            conversationId: convId,
            userMessage: userMessage.content,
            onChunk: (chunk) => {
              setMessages(prev => prev.map(m =>
                m.id === assistantId ? { ...m, content: m.content + chunk } : m
              ))
            },
            onStatus: (status) => {
              setStreamingStatus(status)
            },
            onFallback: () => {
              setMessages(prev => prev.map(message =>
                message.id === assistantId ? { ...message, content: '' } : message
              ))
            },
            onCalendarEvent: (evt) => {
              toast({
                title: tl("Evento creato"),
                description: `"${evt.title}" il ${evt.event_date}${evt.event_time ? ` alle ${evt.event_time.slice(0,5)}` : ''}`,
              })
            },
          })

          setStreamingStatus(null)

          openResponseArtifact(streamResult.content, convId, userInput)

          // Always replace with clean final content (strips any CALENDAR_EVENT tags)
          setMessages(prev => prev.map(m =>
            m.id === assistantId ? {
              ...m,
              content: streamResult.content || m.content,
              provider: streamResult.provider,
              model: streamResult.model,
              token_usage_json: streamResult.token_usage_json,
            } : m
          ))
          queryClient.invalidateQueries({ queryKey: ['llm-environmental-footprint'] })

          const finalMsg: Message = {
            id: assistantId,
            role: 'assistant',
            content: streamResult.content,
            timestamp: new Date(),
            provider: streamResult.provider,
            model: streamResult.model,
            token_usage_json: streamResult.token_usage_json,
          }
          await saveMessageToServer(convId, userMessage, finalMsg, selectedModel)
        }
      }
    } catch (e: any) {
      if (isAbortLikeError(e)) return
      console.error("Teacher support chat error:", e)
      if (e.response) {
        console.error("Server Error Data:", e.response.data)
        console.error("Server Error Status:", e.response.status)
        console.error("Server Error Headers:", e.response.headers)
      } else if (e.request) {
        console.error("No request response received:", e.request)
      } else {
        console.error("Error setting up request:", e.message)
      }
      
      setImageGenerationProgress(null)
      setStreamingStatus(null)
      toast({ title: tl("Errore"), description: tl("Impossibile completare la richiesta: {0}", e.response?.data?.detail || e.message), variant: "destructive" })
      const errorMsg: Message = {
        id: `err-${Date.now()}`,
        role: 'assistant',
        content: tl('Non è stato possibile completare la generazione: {0}', e.response?.data?.detail || e.message || tl('errore imprevisto')),
        timestamp: new Date()
      }
      setMessages(prev => [...prev, errorMsg])
    } finally {
      if (activeGenerationAbortRef.current === abortController) {
        activeGenerationAbortRef.current = null
        setIsLoading(false)
        setImageGenerationProgress(null)
      }
    }
  }

  const activeBot: ConversationBot | null = currentConversationId
    ? conversations.find((item) => item.id === currentConversationId)?.teacherbot || null
    : pendingBot
  // Read by the send paths (they may run after a re-render).
  const activeBotRef = useRef<ConversationBot | null>(null)
  activeBotRef.current = activeBot
  const supportName = tl('Supporto Docente AI')
  const supportAvatar = AVATAR_CUSTOMIZATION_ENABLED
    ? supportSettings?.avatar_enabled ? supportSettings.avatar_style : null
    : MARINO_AVATAR
  const visibleAvatar = activeBot
    ? activeBot.available !== false ? visibleBotAvatar(activeBot.avatar_style) : null
    : supportAvatar
  const companionName = visibleAvatar ? avatarName(visibleAvatar) ?? activeBot?.name : undefined

  async function resolveCompanionTurn(text: string, signal: AbortSignal): Promise<CompanionReply | undefined> {
    const addressesMarino = /^(?:(?:ciao|salve|ehi|buongiorno|buonasera|hey|hello|hi)[,\s]+)?marino\b/i.test(text)
    const mentionsScene = /\b(?:giocol\w*|goliere|juggli\w*|juggler|juggle)\b/i.test(text)
      || (addressesMarino && /\bpalline\b/i.test(text))
      || /\b(?:diping\w*|dipint\w*|paint\w*)\b/i.test(text)
    let style = visibleAvatar
    // The composer is usable before the settings request completes. Resolve the saved selection
    // for a possible scene rather than letting that first turn fall through to generic chat.
    if (AVATAR_CUSTOMIZATION_ENABLED && !activeBot && !supportSettings && (addressesMarino || mentionsScene)) {
      const { data } = await supportSettingsQuery.refetch()
      signal.throwIfAborted()
      if (!data) {
        return { content: tl('Non riesco a leggere le impostazioni dell’avatar. Riprova tra poco.'), gesture: cue(null) }
      }
      if (data.avatar_enabled) style = data.avatar_style
    }

    const name = style ? avatarName(style) ?? activeBot?.name : undefined
    const greeting = text.toLocaleLowerCase().replace(/[,!.?]+/g, ' ').trim().split(/\s+/)
    if (
      style &&
      /^(ciao|salve|buongiorno|buonasera|hey|hello|hi)$/.test(greeting[0]) &&
      (!greeting[1] || greeting.slice(1).join(' ') === name?.toLocaleLowerCase())
    ) {
      return {
        content: name ? tl('Ciao! Sono {0}. Come va?', name) : tl('Ciao! Come va?'),
        gesture: cue('hello', 'happy'),
      }
    }
    if (!mentionsScene) return

    try {
      const { data } = await companionScenesApi.resolve(text, style?.model_id === MARINO_ID, signal)
      signal.throwIfAborted()
      if (data.status === 'inactive') {
        return {
          content: tl('Per vedere questa scena, seleziona Marino e attiva l’avatar nelle impostazioni del Supporto.'),
          gesture: cue(null),
        }
      }
      if (data.status === 'ready') {
        return {
          content: data.scene.kind === 'paint'
            ? tl('Prendo il pennello. Guarda come si riempie la tela.')
            : tl('Sì, guarda! Lancio tre palline e le riprendo una dopo l’altra.'),
          gesture: sceneCue(data.scene),
        }
      }
      if (data.status === 'working') {
        const action = data.kind === 'paint' ? tl('dipingere') : tl('fare il giocoliere')
        return {
          content: data.started
            ? tl('Mi metto a imparare a {0}. Appena sono pronto, te lo mostro.', action)
            : tl('Sto ancora imparando a {0}. Ti mostro la scena appena è pronta.', action),
          gesture: cue('think', 'curious'),
          job: { id: data.job_id, kind: data.kind },
        }
      }
    } catch (error) {
      if (signal.aborted) throw error
      return {
        content: tl('Non sono riuscito a preparare la scena. Puoi chiedermelo di nuovo.'),
        gesture: cue(null, 'neutral'),
      }
    }
  }
  const voiceBusy = openingVoice || isLoading || loadingMessages
  async function openAssistantVoice() {
    if (voiceBusy || (activeBot && (activeBot.available === false || !activeBot.enable_live_voice))) return
    const source: VoiceSessionSource = activeBot ? {
      kind: activeBot.enable_inquiry ? 'inquiry' : 'teacherbot',
      teacherbotId: activeBot.id,
      botName: activeBot.name,
      avatarStyle: visibleAvatar,
      showAvatar: !!visibleAvatar,
    } : {
      kind: 'support',
      botName: supportName,
      avatarStyle: supportAvatar,
      showAvatar: !!supportAvatar,
    }
    setOpeningVoice(true)
    try {
      const conversationId = await ensureConversation(source.botName)
      if (!conversationId) {
        toast({ title: tl('Impossibile avviare Voce live'), variant: 'destructive' })
        return
      }
      setVoiceSession({ source, conversationId })
    } finally {
      setOpeningVoice(false)
    }
  }

  const lastMessage = messages[messages.length - 1]
  const avatarSpeaking = isLoading && lastMessage?.role === 'assistant' && !!lastMessage.content
  latestRef.current = {
    send: (text) => { void handleSend(text) },
    openVoice: () => { void openAssistantVoice() },
    configureAvatar: () => setSupportSettingsTab('avatar'),
  }
  const botCompanion = activeBot && activeBot.available !== false && visibleAvatar ? (
    <BotCompanion key={activeBot.id} name={activeBot.name} appearance={visibleAvatar}
      working={isLoading && !avatarSpeaking} speaking={avatarSpeaking} cue={avatarCue} onVoice={activeBot.enable_live_voice ? messageHandlers.openVoice : undefined}
      voiceDisabled={voiceBusy} inquiry={activeBot.enable_inquiry} compact={isMobile || sidebarMode} voiceActive={inlineCall} voice={inlineVoice} />
  ) : !activeBot && supportAvatar ? (
    <BotCompanion key="private-support" name={companionName ?? supportName} appearance={supportAvatar}
      working={isLoading && !avatarSpeaking} speaking={avatarSpeaking} cue={avatarCue} onVoice={messageHandlers.openVoice} voiceDisabled={voiceBusy}
      onConfigure={messageHandlers.configureAvatar} compact={isMobile || sidebarMode} voiceActive={inlineCall} voice={inlineVoice} />
  ) : !activeBot ? (
    <div className="relative shrink-0 pr-2">
      <Button type="button" density="icon" tone="neutral" surface="ghost" className="!h-auto !w-auto !p-0"
        aria-label={tl('Personalizza assistente')} title={tl('Personalizza assistente')} aria-haspopup="dialog"
        onClick={() => setSupportSettingsTab('avatar')}>
        <SectionIllustration section="/teacher" compact className={isMobile ? undefined : 'h-14 w-14'} />
      </Button>
      <IconButton type="button" size="sm" tone="neutral" surface="solid" className="absolute -bottom-1 right-0"
        aria-label={tl('Avvia Voce live')} title={tl('Avvia Voce live')} disabled={voiceBusy || supportSettingsQuery.isPending}
        onClick={() => void openAssistantVoice()}><Phone /></IconButton>
    </div>
  ) : activeBot?.available !== false && activeBot?.enable_live_voice ? (
    <IconButton type="button" size="sm" tone="neutral" surface="solid" disabled={voiceBusy}
      aria-label={tl('Avvia Voce live')} title={tl('Avvia Voce live')} onClick={messageHandlers.openVoice}><Phone /></IconButton>
  ) : null

  const botUnavailableMessage = activeBot?.available === false ? tl("non più disponibile: risponde l'assistente") : undefined
  const deactivateBotLabel = tl("Disattiva teacherbot")
  const deactivateBotButton = activeBot && !currentConversationId && (
    <IconButton type="button" size="sm" surface="ghost" onClick={() => setPendingBot(null)}
      className="shrink-0" aria-label={deactivateBotLabel} title={deactivateBotLabel}>
      <X />
    </IconButton>
  )

  const activateTeacherbot = (bot: TeacherbotChoice) => {
    handleNewChat()
    setPendingBot({ id: bot.id, name: bot.name, color: bot.color, icon: bot.icon, avatar_style: bot.avatar_style, enable_live_voice: bot.enable_live_voice, enable_inquiry: bot.enable_inquiry, available: true })
    setMobileHistoryOpen(false)
  }

  const handleNewChat = () => {
    setPendingBot(null)
    stopActiveGeneration()
    setAgentMode('default')
    setMessages([])
    setCurrentConversationId(null)
    setAttachedFiles([])
    setOcrOverlays({})
    setActiveDoc(null)
    setShowCanvas(false)
  }

  const handleDeleteConversation = async (id: string) => {
    if (!confirm(tl("Eliminare questa conversazione?"))) return
    try {
      await teacherApi.deleteConversation(id)
    } catch (error) {
      console.error('Failed to delete conv:', error)
    }
    setConversations(prev => prev.filter(c => c.id !== id))
    setConversationCache(prev => {
      const next = { ...prev }
      delete next[id]
      conversationCacheRef.current = next
      localStorage.setItem('teacher_support_messages_cache', JSON.stringify(next))
      return next
    })
    delete docCacheRef.current[id]
    localStorage.setItem('teacher_canvas_docs', JSON.stringify(docCacheRef.current))
    setConvsWithDocs(prev => { const next = new Set(prev); next.delete(id); return next })
    if (currentConversationId_ref.current === id) handleNewChat()
  }

  const handleClearAllConversations = async () => {
    if (!confirm(tl("Eliminare tutta la cronologia del chatbot docente?"))) return
    try {
      await teacherApi.deleteAllConversations()
      setConversations([])
      setMessages([])
      setCurrentConversationId(null)
      setActiveDoc(null)
      setShowCanvas(false)
      setOcrOverlays({})
      setConversationCache({})
      conversationCacheRef.current = {}
      docCacheRef.current = {}
      setConvsWithDocs(new Set())
      localStorage.removeItem('teacher_support_messages_cache')
      localStorage.removeItem('teacher_support_current_conversation_id')
      localStorage.removeItem('teacher_canvas_docs')
      toast({ title: tl("Cronologia eliminata"), description: tl("Tutte le conversazioni del docente sono state rimosse.") })
    } catch (e) {
      console.error(e)
      toast({ title: tl("Errore"), description: tl("Impossibile eliminare la cronologia completa."), variant: 'destructive' })
    }
  }

  const buildModeInvitation = (mode: AgentMode): string | null => {
    if (mode === 'protocol') {
      return tl('Sei in **modalità agentica**. Allega un protocollo didattico, incollalo qui oppure usa quello già scritto in questa chat. Ti proporrò un piano modificabile con quiz, teacherbot, documenti, fogli, presentazioni, dispense, immagini e pagine interattive. Dopo la tua approvazione, gli agenti lavoreranno in parallelo. Potrai rivedere, correggere o rigenerare ogni materiale prima di salvarlo o pubblicarlo.')
    }
    if (mode === 'podcast') {
      return tl("Sei in modalità **Podcast**. Descrivi l’argomento oppure allega PDF, documenti o appunti. Scegli voce, durata, lingua e tono, rivedi il copione e genera l’audio da ascoltare o scaricare in MP3.")
    }
    if (mode === 'dataset') {
      return tl("Sei in modalità **Dataset**. Descrivi il dataset che vuoi generare: argomento, numero di colonne e righe, tipo di dati, eventuale correlazione tra variabili.")
    }
    if (mode === 'image') {
      return tl("Sei in modalità **Immagine**. Descrivi l'immagine che vuoi generare: soggetto, azione, sfondo, stile visivo.")
    }
    if (mode === 'quiz') {
      return tl("Sei in modalità **Quiz**. Descrivi il quiz che vuoi generare: argomento, numero di domande, quante a risposta multipla e quante a risposta aperta, livello di difficoltà.")
    }
    if (mode === 'tema') {
      return tl("Sei in modalità **Tema**. Descrivi il tema da assegnare: argomento, classe, tipo di testo (narrativo, argomentativo…) ed eventuale lunghezza, per esempio «entro 300 parole». Preparo la traccia, la puoi modificare continuando a scrivere e poi assegnarla alla classe: gli studenti la svolgono in Scrittura autenticata.")
    }
    if (mode === 'ocr') {
      return tl("Sei in modalità **OCR**. Allega una foto nitida dell elaborato a mano: genererò una trascrizione automatica locale, pronta da copiare o usare come base per correzione e feedback.")
    }
    if (mode === 'report') {
      const sessions = classesData || []
      return [
        tl("Per generare la reportistica devo prima sapere quale sessione analizzare e quale formato vuoi ottenere."),
        '',
        '```session_selector',
        JSON.stringify(sessions, null, 2),
        '```',
        '',
        '```report_type_selector',
        JSON.stringify(REPORT_TYPE_OPTIONS, null, 2),
        '```',
      ].join('\n')
    }
    if (mode === 'brochure') {
      return tl("Sei in modalità **Brochure**. Descrivi il contenuto della brochure: argomento, punti chiave, pubblico target. Puoi allegare documenti o incollare link per arricchire il contenuto. Il documento sarà generato come file HTML graficamente ricco.")
    }
    if (mode === 'deep_research') {
      return'Sei in modalità **Deep Research**. Dimmi cosa vuoi approfondire: ti proporrò gli argomenti da cercare e tu li approvi o li modifichi. Poi più sub-agent cercheranno e leggeranno le fonti, in più giri, confrontando pertinenza, copertura e fonti originali, e produrranno un documento Markdown che potrai modificare o ampliare chiedendomi di aggiungere altri argomenti. Vedrai l\'attività di ogni sub-agent nel pannello a destra.'
    }
    if (mode === 'dispensa') {
      return tl("Sei in modalità **Dispensa**. Descrivi il contenuto della dispensa universitaria: argomento, capitoli principali, livello di dettaglio. Il documento sarà generato come HTML ricco con formule MathJax, box definizioni/teoremi/esempi, tabelle e colori. Dopo la generazione viene eseguita automaticamente una revisione critica per migliorare la qualità.")
    }
    return null
  }

  const handleChangeAgentMode = (mode: AgentMode) => {
    setShowModeMenu(false)
    if (mode === agentMode && mode !== 'default') {
      // Re-click: show invitation again
      const inviteMsg = buildModeInvitation(mode)
      if (inviteMsg) {
        setMessages(prev => [...prev, {
          id: `invite-${Date.now()}`,
          role: 'assistant',
          content: inviteMsg,
          timestamp: new Date()
        }])
      }
      return
    }

    setAgentMode(mode)
    if (currentConversationId) {
      void syncConversationMode(currentConversationId, mode)
    }
    if (mode === 'dataset' || mode === 'image' || mode === 'ocr' || mode === 'report' || mode === 'quiz') {
      setAttachedFiles([])
      setInputText('')
    }

    const inviteMsg = buildModeInvitation(mode)
    if (inviteMsg) {
      setMessages(prev => [...prev, {
        id: `invite-${Date.now()}`,
        role: 'assistant',
        content: inviteMsg,
        timestamp: new Date()
      }])
    }
  }

  const [publishSessionId, setPublishSessionId] = useState(defaultPublishSessionId)
  // Every publish starts from the current session; the teacher changes it only when needed.
  useEffect(() => { if (publishModal.isOpen) setPublishSessionId(defaultPublishSessionId()) }, [publishModal.isOpen])

  const handlePublish = async (sessionId: string) => {
    if (!publishModal.data) return

    try {
      let contentJson = ""
      let taskType = ""
      let title = ""
      let description = tl("Compito creato da AI Support ({0})", publishModal.type)

      if (publishModal.type === 'quiz') {
        if (!publishModal.data?.questions) {
          toast({ title: tl("Errore"), description: tl("Quiz non valido"), variant: "destructive" })
          return
        }
        contentJson = JSON.stringify({
          type: 'quiz',
          questions: publishModal.data.questions.map((q: any) => ({
            question: q.question,
            type: q.type === 'open' || q.type === 'scale' ? q.type : 'mcq',
            options: q.type === 'open' || q.type === 'scale' ? [] : q.options,
            correctIndex: q.type === 'open' || q.type === 'scale' ? undefined : q.correctIndex,
            sampleAnswer: q.type === 'open' ? q.sampleAnswer : undefined,
            ...(q.type === 'scale' ? { min: q.min ?? 1, max: q.max ?? 5, minLabel: q.minLabel, maxLabel: q.maxLabel } : {}),
            explanation: q.explanation
          }))
        })
        taskType = 'quiz'
        title = publishModal.data.title || tl("Nuovo Quiz")
        description = publishModal.data.description || description
      } else if (publishModal.type === 'writing') {
        const prompt = String(publishModal.data?.prompt || '').trim()
        contentJson = JSON.stringify({ type: 'writing', text: prompt, word_limit: parseWordLimit(prompt) })
        taskType = 'writing'
        title = publishModal.data?.title || tl("Tema")
        description = ''
      } else if (publishModal.type === 'lesson') {
        // Students read lessons in the Documents viewer: store formatted text, the markdown stays as the source.
        const markdown = String(publishModal.data?.content || '')
        contentJson = JSON.stringify({
          type: 'document_v1',
          htmlContent: lessonMarkdownToHtml(markdown),
          content: markdown,
        })
        taskType = 'lesson'
        title = publishModal.data?.title || tl("Nuova Lezione")
        description = publishModal.data?.description || description
      } else {
        contentJson = JSON.stringify({
          type: 'exercise',
          text: `Analizza il seguente dataset CSV:\n\n${publishModal.data}`
        })
        taskType = 'exercise'
        title = tl("Analisi Dataset CSV")
      }

      const taskRes = await teacherApi.createTask(sessionId, {
        title,
        description,
        task_type: taskType,
        content_json: contentJson,
        // Lessons are published on creation unless the teacher chose to keep them as a draft.
        ...(publishMode === 'draft' ? { status: 'draft' as const } : {}),
      })
      const createdTaskId = taskRes?.data?.id as string | undefined

      if (publishMode === 'published' && createdTaskId) {
        await teacherApi.updateTask(sessionId, createdTaskId, { new_status: 'published' })
      }

      toast({
        title: publishMode === 'published' ? tl("Compito pubblicato") : tl("Compito salvato in bozza"),
        description: publishMode === 'published' ? tl("Notifica automatica inviata agli studenti") : tl("Puoi pubblicarlo in seguito dal pannello sessione"),
        className: "bg-green-500 text-white"
      })
      setPublishModal({ isOpen: false, type: 'quiz', data: null })
      setPublishMode('published')
    } catch (e) {
      console.error(e)
      toast({ title: tl("Errore pubblicazione"), variant: "destructive" })
    }
  }


  return (
    <>
      {supportSettingsTab && <SupportAssistantSettingsDialog
        openTab={supportSettingsTab}
        settings={supportSettings}
        loadFailed={supportSettingsQuery.isError}
        onRetry={() => void supportSettingsQuery.refetch()}
        onClose={() => setSupportSettingsTab(null)}
        onSaved={settings => {
          queryClient.setQueryData(supportSettingsKey, settings)
          setSupportSettingsTab(null)
        }}
        responseLength={responseLength}
        onResponseLengthChange={value => { setResponseLengthState(value); setResponseLength(value) }}
      />}
      {voiceSession && <Suspense fallback={null}>
        <RealtimeInterrogationPanel
          language={i18n.language.startsWith('en') ? 'en' : 'it'}
          accent={accentTheme}
          sessionSource={voiceSession.source}
          autoStart={voiceSession.source.kind !== 'inquiry'}
          inline={inlineCall}
          onVoiceState={setInlineVoice}
          onTurnProgress={inlineCall ? (id, content) => {
            const messageId = `voice-live-${id}`
            setMessages(previous => {
              if (!content) return previous.filter(message => message.id !== messageId)
              const found = previous.some(message => message.id === messageId)
              return found ? previous.map(message => message.id === messageId ? { ...message, content } : message)
                : [...previous, { id: messageId, role: 'assistant', content, timestamp: new Date() }]
            })
          } : undefined}
          conversationHistory={messages.flatMap(message => message.role === 'system' ? [] : [{ role: message.role, content: message.content }])}
          answerVoiceTurn={voiceSession.source.kind === 'inquiry' ? undefined : async (text, history, signal, voiceOptions) => {
            const sessionId = (() => {
              try { return JSON.parse(localStorage.getItem('teacher_selected_session') || 'null')?.id ?? undefined }
              catch { return undefined }
            })()
            const result = await runStreamingRequest(text, history.map((turn, index) => ({
              id: `voice-history-${index}`, role: turn.role, content: turn.content, timestamp: new Date(),
            })), { signal, sessionId, mode: voiceOptions?.opening ? 'default' : undefined,
              onChunk: voiceOptions?.onChunk, onStatus: voiceOptions?.onStatus, noFallbackAfterChunk: true })
            return result.content
          }}
          onClose={() => { setVoiceSession(null); setInlineVoice(null) }}
          onTurn={(role, content, id) => {
            const conversationId = voiceSession.conversationId
            const message = { id: `voice-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, role, content, timestamp: new Date() }
            setMessages(previous => {
              const partialId = `voice-live-${id}`
              return inlineCall && id && previous.some(item => item.id === partialId)
                ? previous.map(item => item.id === partialId ? message : item)
                : [...previous, message]
            })
            voiceWrites.current = voiceWrites.current.then(async () => {
              const { data } = await teacherApi.addMessage(conversationId, { role, content })
              setMessages(previous => previous.map(item => item.id === message.id ? { ...item, id: data.id || item.id } : item))
              setConversations(previous => previous.map(item => item.id === conversationId ? { ...item, lastActivityAt: message.timestamp } : item))
            }).catch(() => { toast({ title: tl('Impossibile salvare un turno vocale'), variant: 'destructive' }) })
          }}
        />
      </Suspense>}
      {showMemory && <TeacherMemoryModal onClose={() => setShowMemory(false)} />}
      <TeacherbotLibraryDialog open={botLibraryOpen} onOpenChange={setBotLibraryOpen} onPick={activateTeacherbot} />
      <div className="teacher-support-shell relative h-full flex flex-col bg-transparent font-sans" style={accentVars} onDragOver={(e) => e.preventDefault()} onDrop={handleDrop} {...dropHighlightProps}>
      <DropOverlay active={dropActive} label={tl("Rilascia per allegare")} hint={tl("Il file verrà aggiunto al messaggio")} />
        


        {/* Mobile history slide-over */}
        {!sidebarMode && isMobile && mobileHistoryOpen && (
          <div className="fixed inset-0 z-50 flex" onClick={() => setMobileHistoryOpen(false)}>
            <div className="flex h-full w-72 flex-col bg-[var(--ds-surface-raised)] shadow-[var(--shadow-xl)]" onClick={e => e.stopPropagation()}>
              <div className="flex items-center justify-between p-4">
                <h2 className="text-sm font-semibold text-[var(--text-primary)]">{tl("Cronologia")}</h2>
                <div className="flex gap-1">
                  <Button variant="ghost" size="sm" onClick={handleNewChat} className="h-8 w-8 rounded-lg border p-0" style={accentButtonStyle}>
                    <Plus className="h-4 w-4" />
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => setBotLibraryOpen(true)} className="h-8 w-8 rounded-lg p-0" title={tl("Teacherbot")} aria-label={tl("Teacherbot")}>
                    <Bot className="h-4 w-4" />
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => setMobileHistoryOpen(false)} className="h-8 w-8 p-0 hover:bg-white/70">
                    <X className="h-4 w-4 text-slate-400" />
                  </Button>
                </div>
              </div>
              <div className="ds-board-col mx-2 mb-2 flex-1 space-y-2 overflow-y-auto rounded-2xl bg-[var(--ds-well-tile)] p-2">
                {conversations.map(conv => (
                  <ConversationHistoryCard
                    key={conv.id}
                    conversation={conv}
                    selected={currentConversationId === conv.id}
                    hasDocument={convsWithDocs.has(conv.id)}
                    locale={historyLocale}
                    onOpen={() => { openConversation(conv); setMobileHistoryOpen(false) }}
                  />
                ))}
                {conversations.length === 0 && (
                  <p className="py-8 text-center text-xs text-[var(--text-secondary)]">{tl("Nessuna conversazione")}</p>
                )}
              </div>
            </div>
            <div className="flex-1 bg-black/30 backdrop-blur-sm" />
          </div>
        )}

        {/* Main Content Area */}
        <div className={`flex-1 overflow-hidden ${sidebarMode ? 'p-0' : isMobile ? 'px-0 pb-0' : 'ds-page-frame-gutter'}`}>
              <div className={`flex h-full ${sidebarMode ? 'w-full' : isMobile ? '' : 'ds-page-frame-cap max-w-[1800px] mx-auto w-full'}`}>
                {/* Unified card: sidebar + chat together */}
                <div className={`teacher-support-frame flex-1 flex h-full overflow-hidden ${sidebarMode ? 'ds-page-frame' : isMobile ? '' : 'ds-page-frame'}`}>
                 {/* Sidebar — desktop only */}
                 <aside className={`teacher-support-history relative ${isMobile || sidebarMode ? 'hidden' : ''} ${isSidebarCollapsed ? 'w-16' : ''} flex shrink-0 flex-col overflow-hidden ${historyColumn.resizing ? '' : 'transition-[width] duration-300'}`}
                   style={isSidebarCollapsed ? undefined : { width: historyColumn.width }}>
                  {!isSidebarCollapsed && <HistoryResizeHandle history={historyColumn} />}
                  {isSidebarCollapsed ? (
                    <SidebarRail
                      bare
                      expandLabel={tl("Espandi conversazioni")}
                      onExpand={() => setIsSidebarCollapsed(false)}
                      onCreate={handleNewChat}
                      createLabel={tl("Nuova chat")}
                      items={conversations.map(conv => ({
                        id: conv.id,
                        title: conv.title,
                        icon: conv.teacherbot
                          ? <span style={{ color: teacherbotHue(conv.teacherbot.color) }}><TeacherbotGlyph icon={conv.teacherbot.icon} /></span>
                          : <MessageCircle className="h-4 w-4" />,
                        selected: currentConversationId === conv.id,
                        onClick: () => openConversation(conv),
                      }))}
                    />
                  ) : (
                    <>
                      <div className="flex shrink-0 items-center gap-3 px-5 py-4 shadow-[var(--ds-shadow-1)]">
                        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--logo-violet-10)] ring-1 ring-[var(--logo-violet-22)]">
                          <MessageCircle className="h-[18px] w-[18px] text-[var(--logo-violet)]" />
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-semibold leading-tight text-[var(--text-primary)]">{tl("Chatbot docente")}</p>
                          <p className="mt-0.5 truncate text-[11px] text-[var(--text-muted)]">{tl("Conversazioni e strumenti didattici")}</p>
                        </div>
                        <SidebarCollapseButton onClick={() => setIsSidebarCollapsed(true)} label={tl("Comprimi conversazioni")} />
                      </div>

                      <div className="shrink-0 space-y-2 px-4 pt-4">
                        <button type="button" onClick={handleNewChat} className="flex min-h-[var(--selection-height)] w-full items-center justify-center gap-2 rounded-[var(--selection-radius)] border-0 bg-[image:var(--selection-active-bg)] px-3 text-xs font-semibold text-[var(--selection-active-text)] shadow-[var(--selection-shadow)] transition-colors hover:bg-[var(--ds-control-hover)]">
                          <Plus className="h-3.5 w-3.5" /> {tl("Nuova chat")}
                        </button>
                        <button type="button" onClick={() => setBotLibraryOpen(true)} className="ds-control flex min-h-[var(--selection-height)] w-full items-center justify-center gap-2 rounded-[var(--selection-radius)] px-3 text-xs font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--ds-control-hover)]">
                          <Bot className="h-3.5 w-3.5" /> {tl("Teacherbot")}
                        </button>
                      </div>

                      <div className="flex shrink-0 items-center justify-between px-5 pb-2 pt-5">
                        <span className="text-[11px] font-semibold text-[var(--text-muted)]">{tl("Conversazioni")}</span>
                        <span className="flex items-center gap-1.5">
                          <span className="text-[11px] font-semibold text-[var(--text-muted)]" aria-live="polite">{conversations.length}</span>
                          {conversations.length > 0 && (
                            <button
                              type="button"
                              onClick={handleClearAllConversations}
                              className="rounded-md p-1 text-[var(--text-muted)] transition-colors hover:bg-red-50 hover:text-red-500"
                              title={tl("Pulisci cronologia")}
                              aria-label={tl("Pulisci cronologia")}
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          )}
                        </span>
                      </div>

                      <div className="ds-board-col mx-3 mb-3 flex-1 space-y-2.5 overflow-y-auto rounded-2xl bg-[var(--ds-well-tile)] p-2.5">
                        {conversations.map(conv => (
                          <ConversationHistoryCard
                            key={conv.id}
                            conversation={conv}
                            selected={currentConversationId === conv.id}
                            hasDocument={convsWithDocs.has(conv.id)}
                            locale={historyLocale}
                            onOpen={() => openConversation(conv)}
                            onDelete={() => void handleDeleteConversation(conv.id)}
                          />
                        ))}
                        {conversations.length === 0 && (
                          <p className="px-3 py-3 text-center text-xs leading-5 text-[var(--text-muted)]">{tl("Nessuna conversazione.")}</p>
                        )}
                      </div>
                    </>
                  )}
                </aside>

                 {/* Chat Main + Canvas split */}
                 <div className="flex-1 flex overflow-hidden min-w-0">
                 <main
                   className={`teacher-support-main relative flex min-w-0 flex-1 flex-col overflow-hidden ${sidebarMode ? '!bg-none !bg-transparent' : ''}`}
                   style={chatBg && !sidebarMode
                     ? { backgroundColor: chatSurface, backgroundImage: uiDark ? undefined : 'linear-gradient(145deg, rgba(255,255,255,0.30), transparent 52%, rgba(164,196,235,0.06))' }
                     : isMobile && !uiDark
                       ? { backgroundImage: 'radial-gradient(circle at 50% 0%, rgba(185, 215, 255, 0.16), transparent 42%), linear-gradient(150deg, rgba(255,255,255,0.98), rgba(246,250,255,0.94))' }
                       : undefined}
                 >
                  {ragViewOpen && (
                    <div className="absolute inset-0 z-40 flex flex-col bg-slate-50">
                      <TeacherRagWorkspaceView
                        theme={accentTheme}
                        onBack={() => setRagViewOpen(false)}
                      />
                    </div>
                  )}

                  <header className={`teacher-support-header sticky top-0 z-10 flex shrink-0 items-center justify-between ${sidebarMode
                    // Docked beside a page: the class chat's header (surface band, small shadow, no blur).
                    ? 'gap-2 !bg-none !bg-[var(--ds-surface)] px-4 py-3 !shadow-[var(--ds-shadow-1)]'
                    : 'px-3 py-2 backdrop-blur-sm'}`}>
                    {isMobile ? (
                      /* Mobile header — essential only */
                      <>
                        <button
                          onClick={() => !sidebarMode && setMobileHistoryOpen(true)}
                          className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl transition-colors ${sidebarMode ? 'invisible' : 'hover:bg-slate-100'}`}
                          aria-label={tl("Cronologia chat")}
                        >
                          <History className="h-5 w-5 text-slate-500" />
                        </button>

                        <div className={`flex min-w-0 items-center gap-1.5 ${botCompanion ? 'flex-1' : ''}`}>
                          {botCompanion ?? <SectionIllustration section="/teacher" compact />}
                          <div className="min-w-0">
                            <span className="line-clamp-2 break-words text-sm font-semibold leading-tight text-[var(--text-primary)]" title={activeBot?.name}>
                              {activeBot?.name ?? tl("Assistente")}
                            </span>
                            {botUnavailableMessage && <span className="block text-xs text-[var(--text-secondary)]">{botUnavailableMessage}</span>}
                            {sceneJobs.map(job => <span key={job.id} role="status" className={badgeVariants({ density: 'compact' })}>{tl('{0} · In lavorazione', sceneName(job.kind))}</span>)}
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-1">
                          {deactivateBotButton}
                          <button
                            onClick={() => setBotLibraryOpen(true)}
                            className="flex h-10 w-10 items-center justify-center rounded-xl transition-colors hover:bg-slate-100"
                            aria-label={tl("Teacherbot")}
                            title={tl("Teacherbot")}
                          >
                            <Bot className="h-5 w-5 text-slate-500" />
                          </button>
                          <button
                            onClick={handleNewChat}
                            className="flex h-10 w-10 items-center justify-center rounded-xl transition-colors hover:bg-slate-100"
                            aria-label={tl("Nuova chat")}
                          >
                            <Plus className="h-5 w-5 text-slate-500" />
                          </button>
                          {(onMinimize || onClose) && (
                            <button
                              onClick={handleDockOrClose}
                              className={`flex h-10 w-10 items-center justify-center rounded-xl transition-colors ${isDockArmed ? 'dock-armed-glow' : 'hover:bg-slate-100'}`}
                              title={dockControlLabel}
                              aria-label={dockControlLabel}
                            >
                              {sidebarMode ? <X className="h-5 w-5 text-slate-500" /> : <PanelRightClose className={`h-5 w-5 ${isDockArmed ? 'text-white' : 'text-slate-500'}`} />}
                            </button>
                          )}
                        </div>
                      </>
                    ) : (
                      /* Desktop header — full controls */
                      <>
                    <div className="flex min-w-0 items-center gap-3">
                      <div className="min-w-0">
                        <SectionHeading section="/teacher" compact illustration={botCompanion} title={activeBot?.name} className="truncate text-sm font-semibold text-slate-800" subtitle={botUnavailableMessage ?? <>
                          {sceneJobs.map(job => <span key={job.id} role="status" className={badgeVariants({ density: 'compact' })}>{tl('{0} · In lavorazione', sceneName(job.kind))}</span>)}
                          {(agentMode === 'brochure' || agentMode === 'dispensa' || agentMode === 'html_page')
                            ? 'Claude Sonnet 4.6'
                            : agentMode === 'ocr'
                              ? tl("OCR locale")
                            : (agentMode === 'quiz' || agentMode === 'dataset' || agentMode === 'web_search' || agentMode === 'report' || agentMode === 'analysis')
                            ? 'Claude Haiku'
                            : availableModels.find(m => m.id === selectedModel)?.name}
                        </>} subtitleClassName="truncate text-xs text-slate-500">{activeBot?.name ?? tl("Supporto Docente AI")}</SectionHeading>
                      </div>
                      {deactivateBotButton}
                      {/* Reopen canvas button — shown when a doc exists for this conversation but canvas is closed */}
                      {!sidebarMode && currentConversationId && convsWithDocs.has(currentConversationId) && !showCanvas && (
                        <button
                          onClick={() => {
                            const doc = docCacheRef.current[currentConversationId]
                            if (doc) { setActiveDoc(doc); setShowCanvas(true) }
                          }}
                          className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-semibold border border-violet-200 bg-violet-50 text-violet-700 hover:bg-violet-100 transition-colors"
                        >
                          <Layout className="h-3 w-3" />
                          {tl("Riapri documento")}
                        </button>
                      )}
                    </div>

                      <div className="flex items-center gap-4">
                        <div className="flex items-center gap-3 animate-in fade-in slide-in-from-right-4 duration-300">
                        {!sidebarMode && !isMobile && <FrameFullscreenToggle compact />}
                        {sidebarMode && (
                          <Button tone="neutral" surface="soft" size="sm" onClick={() => setBotLibraryOpen(true)} title={tl("Teacherbot")} aria-label={tl("Teacherbot")}>
                            <Bot className="h-4 w-4" />
                          </Button>
                        )}
                        {(onMinimize || onClose) && (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={handleDockOrClose}
                            className={isDockArmed
                              ? 'group/dock relative dock-armed-glow rounded-xl border border-emerald-300 text-white shadow-sm'
                              : `group/dock relative rounded-xl text-slate-500 shadow-sm hover:text-slate-700 ${PASTEL_SURFACES.slate}`}
                            title={dockControlLabel}
                            aria-label={dockControlLabel}
                          >
                            {sidebarMode ? <X className="h-4 w-4" /> : <PanelRightClose className={`h-4 w-4 ${isDockArmed ? 'text-white' : ''}`} />}
                            <span role="tooltip" className="pointer-events-none absolute right-0 top-full z-[90] mt-2 w-64 rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-left text-[11px] font-medium leading-relaxed text-white opacity-0 shadow-xl transition-opacity group-hover/dock:opacity-100 group-focus-visible/dock:opacity-100">
                              {dockControlLabel}
                            </span>
                          </Button>
                        )}
                        {/* Generatore */}
                        {!sidebarMode && agentMode === 'image' && (
                          <>
                            <div className="ui-segment flex items-center rounded-full p-1">
                              {([
                                { id:'dall-e', label:'DALL-E 3' },
                                { id:'gpt-image-2-2026-04-21', label:'GPT Image 2' },
                              ] as { id: 'dall-e' | 'gpt-image-2-2026-04-21'; label: string }[]).map((m) => (
                                <button
                                  key={m.id}
                                  onClick={() => setImageProvider(m.id)}
                                  className={`px-3 py-1 text-[10px] rounded-full transition flex items-center gap-1 ${imageProvider === m.id
                                    ? 'bg-white shadow-sm font-semibold'
                                    : 'text-slate-500 hover:text-slate-700'
                                    }`}
                                  style={imageProvider === m.id ? { color: accentTheme.text } : undefined}
                                >
                                  {m.label}
                                </button>
                              ))}
                            </div>

                            {/* Formato */}
                            <div className="relative">
                              <select
                                value={imageSize}
                                onChange={(e) => setImageSize(e.target.value)}
                                className="text-xs bg-slate-100/80 border border-slate-200 rounded-full px-3 py-1.5 text-slate-600 focus:ring-2 focus:border-transparent cursor-pointer hover:bg-slate-50 outline-none appearance-none pr-8"
                                style={{ ['--tw-ring-color' as string]: accentTheme.border }}
                              >
                                <option value="1024x1024">{tl("1:1 Quadrato")}</option>
                                <option value="1024x768">{tl("4:3 Orizzontale")}</option>
                                <option value="768x1024">{tl("3:4 Verticale")}</option>
                                <option value="1280x720">{tl("16:9 Panorama")}</option>
                                <option value="720x1280">9:16 Portrait</option>
                              </select>
                              <ChevronDown className="absolute right-2 top-1/2 -translate-y-1/2 h-3 w-3 text-slate-400 pointer-events-none" />
                            </div>
                          </>
                        )}


                        {!sidebarMode && (agentMode === 'brochure' || agentMode === 'dispensa' || agentMode === 'html_page') ? (
                          <span className="text-[10px] bg-violet-50 text-violet-700 px-2.5 py-1 rounded-lg font-medium flex items-center gap-1 border border-violet-100">
                            <img src="/icone_ai/anthropic.svg" className="h-3 w-3 object-contain" alt="Anthropic" />
                            Claude Sonnet 4.6
                          </span>
                        ) : !sidebarMode && (agentMode === 'quiz' || agentMode === 'dataset' || agentMode === 'web_search' || agentMode === 'report') ? (
                          <div className="text-xs rounded-lg px-3 py-1.5 font-medium border bg-slate-100 text-slate-700 border-slate-200">
                            {tl("Claude Haiku (fisso)")}
                          </div>
                        ) : (
                          (sidebarMode || agentMode !== 'image') && (
                            <div className="w-52 max-w-full">
                              <SearchableSelect value={selectedModel} label={tl("Seleziona modello")}
                                disabled={!availableModels.length} onChange={setSelectedModel}
                                favoriteValue={defaultModel} onFavoriteChange={handleSetDefaultModel}
                                options={availableModels.map((m) => ({ value: m.id, label: m.name, description: m.provider, searchText: m.id }))} />
                            </div>
                          )
                        )}
                      </div>

                      {!sidebarMode && <div className="hidden lg:flex items-center gap-2 relative">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => setSupportSettingsTab('prompt')}
                          className="text-slate-500 hover:text-slate-700"
                          title={tl('Impostazioni assistente')}
                          aria-label={tl('Impostazioni assistente')}
                        >
                          <Settings className="h-4 w-4" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => setShowMemory(true)}
                          className="text-slate-500 hover:text-slate-700"
                          title={tl("Memoria dell'assistente: cosa sa di te e di cosa fai")}
                        >
                          <Brain className="h-4 w-4" />
                        </Button>
                      </div>}
                    </div>
                      </>
                    )}
                  </header>

                  <div
                    ref={chatScrollRef}
                    className={`min-h-0 min-w-0 flex-1 overflow-y-auto ${isMobile ? 'px-3 py-3' : 'px-4 py-6'} ${chatBgIsDark ? 'text-white' : ''}`}
                    style={{ WebkitOverflowScrolling: 'touch', overflowAnchor: 'none' }}
                    onScroll={(e) => {
                      const target = e.currentTarget
                      stickToBottomRef.current = target.scrollHeight - target.scrollTop - target.clientHeight < 120
                      if (e.currentTarget.scrollTop < 80 && hasMoreMessages && !isLoadingOlder) {
                        loadOlderMessages()
                      }
                    }}
                  >
                    {/* Load older indicator */}
                    {isLoadingOlder && (
                      <div className="flex justify-center py-3">
                        <div className="flex items-center gap-2 text-xs text-slate-400 bg-white/80 px-3 py-1.5 rounded-full border border-slate-100 shadow-sm">
                          <span className="w-1.5 h-1.5 rounded-full bg-slate-300 animate-bounce" style={{ animationDelay: '0ms' }} />
                          <span className="w-1.5 h-1.5 rounded-full bg-slate-300 animate-bounce" style={{ animationDelay: '150ms' }} />
                          <span className="w-1.5 h-1.5 rounded-full bg-slate-300 animate-bounce" style={{ animationDelay: '300ms' }} />
                          <span className="ml-1">{tl("Caricamento messaggi precedenti")}</span>
                        </div>
                      </div>
                    )}
                    {hasMoreMessages && !isLoadingOlder && (
                      <div className="flex justify-center py-2">
                        <button onClick={loadOlderMessages} className="text-xs text-slate-400 hover:text-slate-600 underline">
                          {tl("Carica messaggi precedenti")}
                        </button>
                      </div>
                    )}
                    <div className="max-w-3xl mx-auto w-full space-y-3 md:space-y-6 min-h-full flex flex-col">
                    {displayedMessages.length === 0 ? (
                      (loadingConversations || loadingMessages) ? (
                        /* Buffering skeleton while conversations load */
                        <div className="h-full flex flex-col justify-end gap-4 pb-2 pointer-events-none select-none">
                          {/* Fake assistant messages */}
                          {[72, 52, 88, 44].map((w, i) => (
                            <div key={i} className={`flex gap-3 ${i % 2 === 1 ? 'justify-end' : 'justify-start'}`}>
                              {i % 2 === 0 && (
                                <div className="w-8 h-8 rounded-full bg-slate-100 animate-pulse flex-shrink-0" />
                              )}
                              <div className={`flex flex-col gap-1.5 ${i % 2 === 1 ? 'items-end' : 'items-start'}`}>
                                <div
                                  className="h-9 rounded-2xl bg-slate-100 animate-pulse"
                                  style={{ width: `${w * 3}px`, animationDelay: `${i * 120}ms` }}
                                />
                                <div
                                  className="h-3 rounded bg-slate-100 animate-pulse"
                                  style={{ width: `${w * 1.2}px`, animationDelay: `${i * 120 + 60}ms` }}
                                />
                              </div>
                              {i % 2 === 1 && (
                                <div className="w-8 h-8 rounded-full bg-slate-100 animate-pulse flex-shrink-0" />
                              )}
                            </div>
                          ))}
                          {/* Typing indicator */}
                          <div className="flex gap-3 justify-start">
                            <div className="w-8 h-8 rounded-full bg-slate-100 animate-pulse flex-shrink-0" />
                            <div className="bg-slate-100 rounded-2xl rounded-tl-sm px-4 py-3 flex items-center gap-1.5">
                              <span className="w-2 h-2 rounded-full bg-slate-300 animate-bounce" style={{ animationDelay: '0ms' }} />
                              <span className="w-2 h-2 rounded-full bg-slate-300 animate-bounce" style={{ animationDelay: '150ms' }} />
                              <span className="w-2 h-2 rounded-full bg-slate-300 animate-bounce" style={{ animationDelay: '300ms' }} />
                            </div>
                          </div>
                        </div>
                      ) : (
                        activeBot ? (
                          <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
                            <span className="flex h-14 w-14 items-center justify-center rounded-2xl" style={{ backgroundColor: `color-mix(in srgb, ${teacherbotHue(activeBot.color)} 16%, transparent)`, color: teacherbotHue(activeBot.color) }}>
                              <TeacherbotGlyph icon={activeBot.icon} className="h-7 w-7" />
                            </span>
                            <p className="max-w-md text-xs text-[var(--text-secondary)]">{tl("Teacherbot attivo: risponde con il suo ruolo e i suoi materiali. Allegati, modalità e strumenti dell'assistente restano disponibili.")}</p>
                          </div>
                        ) :
                        <div className="h-full flex flex-col items-center justify-center gap-3">
                          <span className="teacher-support-hero flex h-14 w-14 items-center justify-center rounded-2xl bg-white">
                            <AcademicAiIcon className="h-7 w-7" style={{ color: accentTheme.accent }} />
                          </span>
                          <p className="text-sm font-semibold text-slate-500">{tl("Cosa prepariamo?")}</p>
                          <SupportStarterHints onPick={(hint) => {
                            if (hint.mode) handleChangeAgentMode(hint.mode)
                            setInputText(hint.prompt)
                            requestAnimationFrame(() => composerRef.current?.focus())
                          }} />
                        </div>
                      )
                    ) : (
                      displayedMessages.map((msg) => (
                        <div key={msg.id} className={`flex ${isMobile ? 'gap-2' : 'gap-4'} ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                          {msg.role === 'assistant' && !isMobile && (
                            <div className="w-8 h-8 rounded-full bg-white border border-slate-200 flex items-center justify-center flex-shrink-0">
                              {activeBot
                                ? <span style={{ color: teacherbotHue(activeBot.color) }}><TeacherbotGlyph icon={activeBot.icon} /></span>
                                : <AcademicAiIcon className="h-4 w-4 text-red-500" />}
                            </div>
                          )}
                          <div className={`${isMobile ? 'max-w-[90%]' : 'max-w-[75%]'} space-y-1 ${msg.role === 'user' ? 'items-end flex flex-col' : 'items-start'}`}>
                            <div className={`teacher-support-message ${isMobile ? 'px-4' : 'px-5'} py-3 text-sm leading-relaxed backdrop-blur-md transition ${msg.role === 'user'
                              ? `${chatBgIsDark ? 'bg-white/20 text-white border border-white/20' : 'teacher-chat-bubble'} font-medium rounded-2xl rounded-tr-sm`
                              : `${chatBgIsDark ? 'bg-white/10 text-white border border-white/15' : 'teacher-chat-bubble teacher-chat-bubble-assistant text-slate-800'} rounded-2xl rounded-tl-sm ${chatBgIsDark ? 'prose prose-invert' : ''}`
                              }`}
                              style={msg.role === 'user' && !chatBgIsDark ? userBubbleStyle : undefined}
                            >
                              {msg.role === 'assistant' ? (
                                <MemoMessageContent
                                  content={msg.content}
                                  onPublish={messageHandlers.onPublish}
                                  onEdit={messageHandlers.onEdit}
                                  onInput={messageHandlers.onInput}
                                  toast={toast}
                                  darkMode={chatBgIsDark}
                                />
                              ) : (
                                <>
                                  <UserMessageBody content={msg.content} attachments={msg.attachments} />
                                </>
                              )}
                              {msg.podcast && <PodcastPanel messageId={msg.id} state={msg.podcast} onUpdate={message => updatePodcastMessage(message)} />}
                              {msg.calendar && <CalendarAgentCard state={msg.calendar} />}
                              {msg.writingTask && (
                                <WritingTaskChatCard
                                  task={msg.writingTask}
                                  latest={msg.id === latestWritingTaskId}
                                  onAssign={() => { setPublishMode('published'); setPublishModal({ isOpen: true, type: 'writing', data: msg.writingTask }) }}
                                  onSaveDraft={() => { setPublishMode('draft'); setPublishModal({ isOpen: true, type: 'writing', data: msg.writingTask }) }}
                                />
                              )}
                              {msg.handoff && <PlatformHandoffCard handoff={msg.handoff} onOpen={openHandoff} disabledReason={handoffBlocker(msg.handoff)} />}
                              {msg.protocol && <TeachingProtocolPanel messageId={msg.id} state={msg.protocol}
                                onUpdate={message => updateProtocolMessage(message)}
                                onPublishQuiz={data => { setPublishMode('draft'); setPublishModal({ isOpen: true, type: 'quiz', data }) }} />}
                              {msg.role === 'assistant' && ocrOverlays[msg.id] && (
                                <OcrImageOverlay overlay={ocrOverlays[msg.id]} />
                              )}
                              {/* Inline "Riapri documento" button for brochure/dispensa result messages */}
                              {msg.role === 'assistant' && /\*\*(Brochure|Dispensa|Pagina Interattiva|Dashboard|Deep Research)|Ho aggiunto al documento/.test(msg.content) && currentConversationId && convsWithDocs.has(currentConversationId) && (
                                <button
                                  onClick={() => {
                                    const doc = docCacheRef.current[currentConversationId!]
                                    if (doc) { setActiveDoc(doc); setShowCanvas(true) }
                                  }}
                                  className="mt-2 flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold border border-fuchsia-300 bg-fuchsia-50 text-fuchsia-700 hover:bg-fuchsia-100 transition-colors"
                                >
                                  <Layout className="h-3 w-3" />
                                  {showCanvas ? tl("Documento aperto →") : tl("Riapri documento")}
                                </button>
                              )}
                              {msg.role === 'assistant' && (
                                <EnvironmentalImpactPill
                                  darkMode={chatBgIsDark}
                                  className="mt-3"
                                  provider={msg.provider}
                                  model={msg.model}
                                  tokenUsage={msg.token_usage_json}
                                />
                              )}
                            </div>
                            {msg.role === 'user' && msg.routing && <ToolRoutingChip routing={msg.routing} dark={chatBgIsDark} />}
                            <span className={`text-[10px] px-1 ${chatBgIsDark ? 'text-white/70' : 'text-slate-400'}`}>{msg.timestamp.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                          </div>
                        </div>
                      ))
                    )}
                    {isLoading && isGeneratingDoc && !genProgress && !imageGenerationProgress && !streamingStatus && (
                      <div className="flex gap-3 items-start">
                        <div className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0" style={selectedSolidStyle ?? { backgroundColor: '#7c3aed' }}>
                          <Layout className="h-4 w-4 text-white" />
                        </div>
                        <div className="bg-white border border-slate-100 shadow-sm rounded-2xl px-4 py-3">
                          <div className="flex items-center gap-2">
                            <Loader2 className="h-4 w-4 animate-spin text-violet-600" />
                            <span className="text-sm text-slate-500">{tl("Generazione documento con Claude Sonnet 4.6...")}</span>
                          </div>
                        </div>
                      </div>
                    )}
                    {isBusy && !isGeneratingDoc && !genProgress && !imageGenerationProgress && !streamingStatus && ( // eslint-disable-line
                      <div className="flex gap-4 justify-start">
                        <div className="w-8 h-8 rounded-full bg-white border border-slate-200 flex items-center justify-center">
                          <AcademicAiIcon className="h-4 w-4 text-red-500" />
                        </div>
                        <div className={`${chatBgIsDark ? 'bg-white/10 border border-white/15' : 'bg-white border border-slate-200'} px-4 py-3 rounded-2xl rounded-tl-sm shadow-sm`}>
                          <Loader2 className={`h-4 w-4 animate-spin ${chatBgIsDark ? 'text-white' : 'text-red-500'}`} />
                        </div>
                      </div>
                    )}
                    {genProgress && (
                      <div className="flex gap-4 justify-start">
                        <div className="w-8 h-8 rounded-full bg-violet-100 border border-violet-200 flex items-center justify-center flex-shrink-0">
                          <Layout className="h-4 w-4 text-violet-600" />
                        </div>
                        <GenerationProgressCard progress={genProgress} dark={chatBgIsDark} />
                      </div>
                    )}
                    {streamingStatus && !genProgress && (
                      <div className="flex gap-4 justify-start" role="status" aria-live="polite" data-chat-stage>
                        <div className="w-8 h-8 rounded-full bg-white border border-slate-200 flex items-center justify-center flex-shrink-0">
                          <Loader2 className="h-4 w-4 animate-spin text-slate-400" />
                        </div>
                        <div className={`${chatBgIsDark ? 'bg-white/10 border border-white/15' : 'bg-white border border-slate-200'} px-3 py-2 rounded-2xl rounded-tl-sm shadow-sm`}>
                          <span className="text-xs text-slate-500">{streamingStatus}</span>
                        </div>
                      </div>
                    )}

                    {/* Image Generation Progress Panel */}
                    {imageGenerationProgress && (
                      <div className="flex gap-4 justify-start">
                        <div className="w-8 h-8 rounded-full bg-violet-100 border border-violet-200 flex items-center justify-center flex-shrink-0">
                          <ImageIcon className="h-4 w-4 text-violet-600" />
                        </div>
                        <div className="flex-1 max-w-[75%] bg-gradient-to-br from-violet-50 to-purple-50 border border-violet-200 px-5 py-4 rounded-2xl rounded-tl-sm shadow-sm">
                          <div className="flex items-center gap-2 mb-3">
                            <Loader2 className="h-4 w-4 animate-spin text-violet-600" />
                            <span className="font-medium text-violet-800 text-sm">{imageGenerationProgress.status}</span>
                          </div>

                          {/* Progress Steps */}
                          <div className="space-y-2 mb-3">
                            {/* Step 1: Connessione */}
                            <div className={`flex items-center gap-2 text-xs ${imageGenerationProgress.step === 'connecting'
                              ? 'text-violet-700 font-medium'
                              : 'text-green-600'
                              }`}>
                              {imageGenerationProgress.step === 'connecting' ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <Check className="h-3 w-3" />
                              )}
                              <span>{tl("Connessione al server")} {imageGenerationProgress.provider}</span>
                            </div>
                            {/* Step 2: Ottimizzazione */}
                            <div className={`flex items-center gap-2 text-xs ${imageGenerationProgress.step === 'enhancing'
                              ? 'text-violet-700 font-medium'
                              : imageGenerationProgress.step === 'generating' || imageGenerationProgress.step === 'done'
                                ? 'text-green-600'
                                : 'text-slate-400'
                              }`}>
                              {imageGenerationProgress.step === 'enhancing' ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : imageGenerationProgress.step === 'generating' || imageGenerationProgress.step === 'done' ? (
                                <Check className="h-3 w-3" />
                              ) : (
                                <div className="h-3 w-3 rounded-full border border-slate-300" />
                              )}
                              <span>{tl("Ottimizzazione prompt")}</span>
                            </div>
                            {/* Step 3: Generazione */}
                            <div className={`flex items-center gap-2 text-xs ${imageGenerationProgress.step === 'generating'
                              ? 'text-violet-700 font-medium'
                              : imageGenerationProgress.step === 'done'
                                ? 'text-green-600'
                                : 'text-slate-400'
                              }`}>
                              {imageGenerationProgress.step === 'generating' ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : imageGenerationProgress.step === 'done' ? (
                                <Check className="h-3 w-3" />
                              ) : (
                                <div className="h-3 w-3 rounded-full border border-slate-300" />
                              )}
                              <span>{tl("Generazione immagine")}</span>
                            </div>
                          </div>

                          {/* Enhanced Prompt Preview */}
                          {imageGenerationProgress.enhancedPrompt && (
                            <div className="mt-3 border-t border-violet-200 pt-3">
                              <div className="text-xs font-medium text-violet-700 mb-1">{tl("Prompt ottimizzato:")}</div>
                              <div className="text-xs text-violet-600 bg-violet-100 px-2 py-1.5 rounded italic">
                                "{imageGenerationProgress.enhancedPrompt.substring(0, 150)}{imageGenerationProgress.enhancedPrompt.length > 150 ? '...' : ''}"
                              </div>
                            </div>
                          )}
                        </div>
                      </div>
                    )}

                      <div ref={messagesEndRef} />
                    </div>
                  </div>

                  <div className={`teacher-support-composer ${isMobile ? 'p-2' : 'p-4'}`} style={isMobile ? { paddingBottom: 'calc(0.5rem + env(safe-area-inset-bottom))' } : undefined}>
                    <div className={`mx-auto ${activeBot ? 'max-w-5xl' : 'max-w-3xl'}`}>

                      {supportView && (
                        <SupportViewStrip
                          view={supportView}
                          showSuggestions={messages.length < 2}
                          disabled={isLoading}
                          onAsk={(prompt) => void handleSend(prompt)}
                          onDetach={detachSupportView}
                        />
                      )}

                      {agentMode === 'deep_research' && pendingResearch && pendingResearch.convId === currentConversationId && (
                        <ResearchPlanCard
                          plan={pendingResearch.plan}
                          extending={!!researchDocFor(pendingResearch.convId)}
                          disabled={isLoading}
                          onChange={(plan) => setPendingResearch({ ...pendingResearch, plan })}
                          onApprove={startResearchRun}
                          onCancel={() => setPendingResearch(null)}
                        />
                      )}

                      {dispensaPlanActive && pendingDispensaPlan && (
                        <div className="mb-3 rounded-2xl border border-amber-200 bg-amber-50 px-3 py-3">
                          <div className="flex items-start justify-between gap-3">
                            <div>
                              <div className="text-xs font-semibold text-amber-800">{tl("Piano dispensa pronto")}</div>
                              <div className="text-[11px] text-amber-700 mt-1">
                                {pendingDispensaPlan.title} · {pendingDispensaPlan.sections.length} {tl("sezioni")}{pendingDispensaPlan.estimatedPages ? tl(" · {0} pagine stimate", pendingDispensaPlan.estimatedPages) : ''}
                              </div>
                            </div>
                            <div className="flex items-center gap-2">
                              <button
                                onClick={() => {
                                  setPendingDispensaPlan(null)
                                  setPendingDispensaConvId(null)
                                  setPendingDispensaRequest(null)
                                  setPendingDispensaFilesContext('')
                                }}
                                className="px-2.5 py-1.5 rounded-lg border border-amber-300 text-[11px] font-semibold text-amber-800 hover:bg-amber-100"
                              >
                                Reset
                              </button>
                              <button
                                onClick={() => handleSend(tl("Approva piano dispensa"))}
                                disabled={isLoading}
                                className="px-2.5 py-1.5 rounded-lg bg-amber-600 text-white text-[11px] font-semibold hover:bg-amber-700 disabled:opacity-50"
                              >
                                {tl("Approva e genera")}
                              </button>
                            </div>
                          </div>
                        </div>
                      )}

                      <MessageLinkPreviews content={inputText} debounceMs={600} />
                      {attachedNotebooks.length > 0 && (
                        <div className="mb-2 flex flex-wrap items-center gap-1.5">
                          {attachedNotebooks.map((nb) => (
                            <span key={nb.id} className="inline-flex max-w-[220px] items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 py-1 pl-2 pr-1 text-[11px] font-semibold text-emerald-800"
                              title={tl("Notebook RAG: la chat recupera i frammenti pertinenti da questa knowledge base")}>
                              <Database className="h-3 w-3 shrink-0" />
                              <span className="truncate">{nb.name}</span>
                              <button type="button" onClick={() => updateAttachedNotebooks(attachedNotebooks.filter((n) => n.id !== nb.id))}
                                className="rounded-full p-0.5 text-emerald-500 hover:bg-emerald-100 hover:text-emerald-800" aria-label={tl("Scollega {0}", nb.name)}>
                                <X className="h-3 w-3" />
                              </button>
                            </span>
                          ))}
                        </div>
                      )}
                      {attachedYoutube && (
                        <div className="flex flex-wrap gap-2 mb-2">
                          <div className="relative group flex items-stretch gap-0 bg-red-50 border border-red-200 rounded-xl overflow-hidden shadow-sm">
                            <img
                              src={attachedYoutube.thumbnail}
                              alt="thumbnail"
                              className="w-16 h-11 object-cover flex-shrink-0"
                            />
                            <div className="flex items-center gap-2 px-2.5 py-1">
                              <Video className="h-3 w-3 text-red-500 flex-shrink-0" />
                              <div className="flex flex-col min-w-0">
                                <span className="text-[11px] font-semibold text-red-700 leading-tight truncate max-w-[140px]">
                                  {attachedYoutube.title || 'Video YouTube'}
                                </span>
                                <span className="text-[10px] text-red-400 leading-tight flex items-center gap-1">
                                  {attachedYoutube.status === 'loading' && (
                                    <><Loader2 className="h-2.5 w-2.5 animate-spin" />{tl("Caricamento trascritto...")}</>
                                  )}
                                  {attachedYoutube.status === 'ready' && (
                                    <><Check className="h-2.5 w-2.5 text-green-500" />{tl("Trascritto acquisito")}</>
                                  )}
                                  {attachedYoutube.status === 'error' && (
                                    <span className="text-red-500">{attachedYoutube.errorMsg || tl("Errore")}</span>
                                  )}
                                </span>
                              </div>
                              <button
                                onClick={() => setAttachedYoutube(null)}
                                className="ml-1 text-red-300 hover:text-red-600 flex-shrink-0"
                              >
                                <X className="h-3 w-3" />
                              </button>
                            </div>
                          </div>
                        </div>
                      )}

                      {attachedFiles.length > 0 && (
                        <div className="flex flex-wrap gap-2 mb-2">
                          {attachedFiles.map((f, i) => (
                            <div key={i} className="relative group">
                              {f.preview ? (
                                <div className="relative w-20 overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
                                  <img src={f.preview} alt={tl("Anteprima di {0}", f.file.name)} className="h-20 w-full object-contain" />
                                  <span className="block truncate px-1 text-[10px] text-slate-600">{f.file.name}</span>
                                  <button onClick={() => removeFile(i)} className="absolute right-0 top-0 rounded-bl bg-white/90 p-0.5 text-slate-500 hover:text-red-500"><X className="h-3 w-3" /></button>
                                </div>
                              ) : f.type === 'data' ? (
                                <div className={sidebarMode ? 'w-64' : 'w-64 md:w-80'}>
                                  {f.dataPreview
                                    ? <DataFileCard preview={f.dataPreview} compact />
                                    : <div className="flex items-center gap-2 bg-emerald-50 border border-emerald-200 rounded-full px-3 py-1.5 text-xs text-emerald-700">
                                        <Loader2 className="h-3 w-3 animate-spin" />
                                        <span className="truncate">{f.file.name}</span>
                                      </div>
                                  }
                                  <button onClick={() => removeFile(i)} className="absolute -top-1 -right-1 w-4 h-4 bg-red-500 text-white rounded-full flex items-center justify-center z-10">
                                    <X className="h-2.5 w-2.5" />
                                  </button>
                                </div>
                              ) : (
                                <div className="bg-slate-50/50 backdrop-blur-sm px-3 py-1.5 rounded-full text-xs flex items-center gap-2 text-slate-600 border border-slate-200 shadow-sm">
                                  <File className="h-3 w-3" />
                                  <span className="max-w-[120px] truncate">{f.file.name}</span>
                                  <button onClick={() => removeFile(i)} className="text-slate-400 hover:text-red-500"><X className="h-3 w-3" /></button>
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                      {!isMobile && attachedFiles.some(af => af.type === 'data' && af.dataPreview?.suggested_prompts?.length) && (
                        <div className="flex gap-1 mb-2 flex-wrap">
                          {attachedFiles
                            .filter(af => af.type === 'data' && af.dataPreview?.suggested_prompts?.length)
                            .flatMap(af => af.dataPreview!.suggested_prompts!.slice(0, 3))
                            .slice(0, 4)
                            .map((prompt, i) => (
                              <button
                                key={i}
                                onClick={() => setInputText(prompt)}
                                className="text-xs bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 rounded-full px-2.5 py-1 transition-colors"
                              >
                                {prompt}
                              </button>
                            ))}
                        </div>
                      )}

                      {/* Analysis mode: task picker */}
                      {agentMode === 'analysis' && (
                        <div className="mb-2 p-3 bg-violet-50 border border-violet-200 rounded-xl animate-in fade-in slide-in-from-bottom-2 duration-200">
                          <div className="flex items-center gap-2 mb-2">
                            <BarChart2 className="h-3.5 w-3.5 text-violet-600" />
                            <span className="text-xs font-semibold text-violet-700">{tl("Analisi risposte studenti")}</span>
                          </div>
                          <div className="flex flex-wrap gap-2">
                            <select
                              value={analysisSessionId}
                              onChange={e => { setAnalysisSessionId(e.target.value); setAnalysisTaskId('') }}
                              className="flex-1 min-w-[140px] text-xs border border-violet-200 rounded-lg px-2 py-1.5 bg-white text-slate-700 focus:outline-none focus:ring-1 focus:ring-violet-400"
                            >
                              <option value="">{tl("— Sessione —")}</option>
                              {(classesData || []).map((s: any) => (
                                <option key={s.id} value={s.id}>{s.class_name}: {s.title}</option>
                              ))}
                            </select>
                            <select
                              value={analysisTaskId}
                              onChange={e => setAnalysisTaskId(e.target.value)}
                              disabled={!analysisSessionId}
                              className="flex-1 min-w-[140px] text-xs border border-violet-200 rounded-lg px-2 py-1.5 bg-white text-slate-700 focus:outline-none focus:ring-1 focus:ring-violet-400 disabled:opacity-50"
                            >
                              <option value="">{tl("— Compito/Quiz —")}</option>
                              {(analysisTasksData || [])
                                .filter(t => t.status === 'published' || t.status === 'closed')
                                .map(t => (
                                  <option key={t.id} value={t.id}>[{t.task_type}] {t.title}</option>
                                ))}
                            </select>
                          </div>
                          {analysisTaskId && (
                            <p className="mt-1.5 text-[10px] text-violet-500">
                              {tl("Scrivi una domanda specifica oppure invia per un'analisi completa")}
                            </p>
                          )}
                        </div>
                      )}

                      {/* Input Pill */}
                      <div className="ui-search relative flex items-center gap-1.5 rounded-[24px] p-1.5">
                        <input type="file" ref={fileInputRef} className="hidden" multiple
                          accept={agentMode === 'ocr' ? 'image/*' : 'image/*,audio/*,video/*,.pdf,.doc,.docx,.ppt,.pptx,.txt,.csv,.xlsx,.xls,.json'}
                          onChange={handleFileSelect} />

                        {/* All secondary tools stay behind one control on mobile/sidebar. */}
                        {(sidebarMode || isMobile) && (
                          <div className="relative flex-shrink-0">
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-9 w-9 rounded-full bg-slate-950 text-white hover:bg-slate-800"
                              onClick={() => setShowActionMenu((prev) => !prev)}
                              title={tl("Strumenti chatbot")}
                            >
                              <Plus className="h-4 w-4" />
                            </Button>
                            {showActionMenu && (
                              <div className="absolute bottom-full left-0 z-50 mb-2 w-64 rounded-xl border border-slate-200 bg-white p-1.5 shadow-xl">
                                <div className="px-2 py-1 text-[10px] font-semibold text-slate-400">{tl("Strumenti")}</div>
                                <div className="flex items-center gap-1 rounded-lg px-2 py-1.5">
                                  <VoiceRecorder onInsertText={(text) => setInputText((prev) => prev ? prev + ' ' + text : text)} />
                                  <span className="text-xs font-medium text-slate-600">{tl("Dettatura vocale")}</span>
                                </div>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setShowActionMenu(false)
                                    fileInputRef.current?.click()
                                  }}
                                  className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-xs font-medium text-slate-600 hover:bg-slate-100"
                                >
                                  <Paperclip className="h-3.5 w-3.5" />
                                  {tl("Allegati")}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => { setShowActionMenu(false); setRagViewOpen(true) }}
                                  className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-xs font-medium text-slate-600 hover:bg-slate-100"
                                >
                                  <Database className="h-3.5 w-3.5" />
                                  Notebook RAG{attachedNotebooks.length > 0 ? ` (${attachedNotebooks.length} allegati)` : ''}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setShowLinkModal((prev) => !prev)}
                                  className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-xs font-medium text-slate-600 hover:bg-slate-100"
                                >
                                  <Youtube className="h-3.5 w-3.5" />
                                  Video YouTube
                                </button>
                                {showLinkModal && (
                                  <div className="mx-1 my-2 rounded-lg border border-slate-200 bg-slate-50 p-2">
                                    <input
                                      type="url"
                                      value={linkInputValue}
                                      onChange={e => setLinkInputValue(e.target.value)}
                                      onKeyDown={e => {
                                        if (e.key === 'Enter' && linkInputValue.trim()) {
                                          handleConfirmLink(linkInputValue.trim())
                                          setShowActionMenu(false)
                                        }
                                      }}
                                      placeholder={tl("Incolla link...")}
                                      className="w-full rounded-md border border-slate-200 px-2 py-1.5 text-xs focus:outline-none"
                                    />
                                    <Button
                                      size="sm"
                                      className="mt-2 h-7 w-full text-xs bg-slate-900 text-white"
                                      disabled={!linkInputValue.trim()}
                                      onClick={() => {
                                        if (!linkInputValue.trim()) return
                                        handleConfirmLink(linkInputValue.trim())
                                        setShowActionMenu(false)
                                      }}
                                    >
                                      {tl("Aggiungi")}
                                    </Button>
                                  </div>
                                )}
                                <div className="my-1 h-px bg-slate-100" />
                                {AGENT_MODES.map(m => {
                                  const icon = m.id === 'default'
                                    ? <MessageSquare className="h-3.5 w-3.5" />
                                    : m.id === 'podcast'
                                      ? <Headphones className="h-3.5 w-3.5" />
                                    : m.id === 'deep_research'
                                      ? <Globe className="h-3.5 w-3.5" />
                                    : m.id === 'report'
                                      ? <FileText className="h-3.5 w-3.5" />
                                      : m.id === 'quiz'
                                        ? <CheckSquare className="h-3.5 w-3.5" />
                                      : m.id === 'tema'
                                        ? <PencilLine className="h-3.5 w-3.5" />
                                          : m.id === 'image'
                                            ? <ImageIcon className="h-3.5 w-3.5" />
                                            : m.id === 'ocr'
                                              ? <ScanText className="h-3.5 w-3.5" />
                                              : m.id === 'analysis'
                                                ? <BarChart2 className="h-3.5 w-3.5" />
                                                : m.id === 'brochure'
                                                  ? <Layout className="h-3.5 w-3.5" />
                                                  : m.id === 'dispensa'
                                                    ? <FileText className="h-3.5 w-3.5" />
                                                    : <Database className="h-3.5 w-3.5" />
                                  const isSelected = agentMode === m.id
                                  return (
                                    <button
                                      key={m.id}
                                      onClick={() => {
                                        handleChangeAgentMode(m.id)
                                        setShowActionMenu(false)
                                      }}
                                      className={`flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-xs font-medium transition-colors ${isSelected ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'}`}
                                    >
                                      {icon}
                                      <span className="flex-1">{m.id === 'image' ? t('teacher_chat.mode_image') : m.label}</span>
                                      {isSelected && <Check className="h-3.5 w-3.5" />}
                                    </button>
                                  )
                                })}
                              </div>
                            )}
                          </div>
                        )}

                        {!isMobile && !sidebarMode && (
                          <div className="relative flex-shrink-0 mb-0.5" ref={modeMenuRef}>
                            <Button
                              variant="ghost"
                              size="sm"
                              className="h-8 rounded-full bg-transparent px-1.5 text-slate-500 hover:bg-slate-100 gap-1"
                              onClick={() => setShowModeMenu(v => !v)}
                              title={tl("Modalità attiva: cambia")}
                            >
                              <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                                selectedModeMeta.id === 'default'
                                  ? 'bg-slate-900 text-white'
                                  : selectedModeMeta.id === 'report'
                                    ? 'bg-blue-100 text-blue-700'
                                    : selectedModeMeta.id === 'quiz'
                                      ? 'bg-amber-100 text-amber-700'
                                        : selectedModeMeta.id === 'image'
                                          ? 'bg-fuchsia-100 text-fuchsia-700'
                                          : selectedModeMeta.id === 'ocr'
                                            ? 'bg-cyan-100 text-cyan-700'
                                          : selectedModeMeta.id === 'dataset'
                                            ? 'bg-emerald-100 text-emerald-700'
                                            : selectedModeMeta.id === 'analysis'
                                              ? 'bg-violet-100 text-violet-700'
                                              : selectedModeMeta.id === 'brochure'
                                                ? 'bg-rose-100 text-rose-700'
                                                : 'bg-orange-100 text-orange-700'
                              }`}>
                                {selectedModeMeta.label}
                              </span>
                              <ChevronDown className={`h-3 w-3 transition-transform ${showModeMenu ? 'rotate-180' : ''}`} />
                            </Button>
                            {showModeMenu && (
                              <div className="absolute bottom-10 left-0 z-40 w-48 rounded-xl border border-slate-200 bg-white/80 backdrop-blur-lg p-1.5 shadow-xl animate-in slide-in-from-bottom-2 fade-in duration-200">
                                {AGENT_MODES.map(m => {
                                  const icon = m.id === 'default'
                                    ? <MessageSquare className="h-3.5 w-3.5" />
                                    : m.id === 'podcast'
                                      ? <Headphones className="h-3.5 w-3.5" />
                                    : m.id === 'deep_research'
                                      ? <Globe className="h-3.5 w-3.5" />
                                    : m.id === 'report'
                                      ? <FileText className="h-3.5 w-3.5" />
                                      : m.id === 'quiz'
                                        ? <CheckSquare className="h-3.5 w-3.5" />
                                      : m.id === 'tema'
                                        ? <PencilLine className="h-3.5 w-3.5" />
                                          : m.id === 'image'
                                            ? <ImageIcon className="h-3.5 w-3.5" />
                                            : m.id === 'ocr'
                                              ? <ScanText className="h-3.5 w-3.5" />
                                  : m.id === 'analysis'
                                            ? <BarChart2 className="h-3.5 w-3.5" />
                                            : m.id === 'brochure'
                                              ? <Layout className="h-3.5 w-3.5" />
                                              : m.id === 'dispensa'
                                                ? <FileText className="h-3.5 w-3.5" />
                                            : <Database className="h-3.5 w-3.5" />
                                  const isSelected = agentMode === m.id
                                  return (
                                    <button
                                      key={m.id}
                                      onClick={() => handleChangeAgentMode(m.id)}
                                      className={`w-full flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium transition-colors ${isSelected ? '' : 'text-slate-600 hover:bg-slate-100'}`}
                                      style={isSelected ? selectedSoftStyle : undefined}
                                    >
                                      {icon}
                                      {m.id === 'image' ? t('teacher_chat.mode_image') : m.label}
                                    </button>
                                  )
                                })}
                              </div>
                            )}
                          </div>
                        )}

                        {/* One attach control: file, YouTube link or website link behind a small menu. */}
                        {!sidebarMode && !isMobile && <div className="relative flex-shrink-0" ref={linkModalRef}>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-8 w-8 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-full flex-shrink-0"
                            onClick={() => { setShowAttachMenu(v => !v); setShowLinkModal(false); setLinkInputValue('') }}
                            title={tl("Allega")}
                          >
                            <Paperclip className="h-4 w-4" />
                          </Button>

                          {showAttachMenu && !showLinkModal && (
                            <div className="absolute bottom-full left-0 z-50 mb-2 w-48 rounded-xl border border-slate-200 bg-white p-1.5 shadow-xl animate-in slide-in-from-bottom-2 fade-in duration-150">
                              <button
                                type="button"
                                onClick={() => { setShowAttachMenu(false); fileInputRef.current?.click() }}
                                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-slate-600 hover:bg-slate-100"
                              >
                                <Paperclip className="h-3.5 w-3.5" /> {tl("File")}
                              </button>
                              <button
                                type="button"
                                onClick={() => { setLinkKind('youtube'); setShowLinkModal(true) }}
                                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-slate-600 hover:bg-slate-100"
                              >
                                <Youtube className="h-3.5 w-3.5 text-red-500" /> {tl("Link YouTube")}
                              </button>
                              <button
                                type="button"
                                onClick={() => { setLinkKind('web'); setShowLinkModal(true) }}
                                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-slate-600 hover:bg-slate-100"
                              >
                                <Globe className="h-3.5 w-3.5" /> {tl("Link al sito web")}
                              </button>
                            </div>
                          )}

                          {showAttachMenu && showLinkModal && (
                            <div className="absolute bottom-full left-0 mb-2 w-80 rounded-xl border border-slate-200 bg-white shadow-xl p-3 z-50 animate-in slide-in-from-bottom-2 fade-in duration-150">
                              <p className="text-xs font-semibold text-slate-600 mb-2">{linkKind === 'youtube' ? tl("Link YouTube") : tl("Link al sito web")}</p>
                              <input
                                type="url"
                                value={linkInputValue}
                                onChange={e => setLinkInputValue(e.target.value)}
                                onKeyDown={e => { if (e.key === 'Enter' && linkInputValue.trim() && (linkKind === 'web' || extractYouTubeId(linkInputValue))) { handleConfirmLink(linkInputValue.trim()); setShowAttachMenu(false) } }}
                                placeholder={linkKind === 'youtube' ? 'https://youtube.com/watch?v=…' : 'https://…'}
                                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:ring-2 focus:ring-slate-300 focus:outline-none"
                                autoFocus
                              />

                              {linkKind === 'youtube' && extractYouTubeId(linkInputValue) && (
                                <div className="mt-2 flex items-start gap-2 bg-red-50 border border-red-100 rounded-lg overflow-hidden">
                                  <img
                                    src={`https://img.youtube.com/vi/${extractYouTubeId(linkInputValue)}/hqdefault.jpg`}
                                    alt="thumbnail"
                                    className="w-20 h-14 object-cover flex-shrink-0"
                                  />
                                  <div className="py-2 pr-2 flex flex-col justify-center min-w-0">
                                    <p className="text-xs font-semibold text-red-700 flex items-center gap-1">
                                      <Video className="h-3 w-3" />
                                      {tl("Video YouTube rilevato")}
                                    </p>
                                    <p className="text-[11px] text-slate-500 mt-0.5 leading-tight">
                                      {tl("Acquisirò il trascritto del video automaticamente")}
                                    </p>
                                  </div>
                                </div>
                              )}
                              {linkKind === 'youtube' && linkInputValue.trim() && !extractYouTubeId(linkInputValue) && (
                                <p className="mt-2 text-[11px] text-amber-600">{tl("Non sembra un link YouTube valido.")}</p>
                              )}

                              <div className="mt-2.5 flex justify-end gap-2">
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  className="h-7 text-xs"
                                  onClick={() => { setShowLinkModal(false); setLinkInputValue('') }}
                                >
                                  {tl("Indietro")}
                                </Button>
                                <Button
                                  size="sm"
                                  className="h-7 text-xs bg-slate-900 hover:bg-slate-800 text-white"
                                  disabled={!linkInputValue.trim() || (linkKind === 'youtube' && !extractYouTubeId(linkInputValue))}
                                  onClick={() => { handleConfirmLink(linkInputValue.trim()); setShowAttachMenu(false) }}
                                >
                                  {tl("Aggiungi")}
                                </Button>
                              </div>
                            </div>
                          )}
                        </div>}
                        {!sidebarMode && !isMobile && (
                          <TeacherNotebookPicker
                            attached={attachedNotebooks}
                            onChange={updateAttachedNotebooks}
                            onOpenWorkspace={() => setRagViewOpen(true)}
                          />
                        )}

                        <textarea
                          ref={composerRef}
                          value={inputText}
                          onChange={(e) => setInputText(e.target.value)}
                          onKeyDown={(e) => {
                            if (onHistoryKey(e)) return
                            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); if (!e.repeat) void handleSend(); }
                          }}
                          onPaste={handleInputPaste}
                          placeholder={
                            agentMode === 'analysis'
                              ? (analysisTaskId ? tl("Domanda specifica (opzionale)...") : tl("Seleziona prima sessione e compito..."))
                              : agentMode === 'protocol' ? tl('Allega il protocollo o chiedimi di produrre i materiali dell’attività…')
                              : agentMode === 'podcast' ? tl("Descrivi il podcast o allega i documenti da trasformare in audio…")
                              : isMobile ? tl("Scrivi...") : tl("Scrivi o trascina file qui...")
                          }
                          className="min-w-0 flex-1 bg-transparent border-none focus:ring-0 focus:outline-none outline-none resize-none py-2 px-2 text-sm text-slate-800 placeholder:text-slate-400 min-h-[36px] leading-relaxed"
                          rows={1}
                        />

                        {!sidebarMode && !isMobile && <VoiceRecorder
                          onInsertText={(text) => setInputText((prev) => prev ? prev + ' ' + text : text)}
                        />}

                        {isBusy ? (
                          <Button
                            onClick={stopActiveGeneration}
                            className="h-9 w-9 flex-shrink-0 rounded-full bg-red-50 text-red-600 shadow-sm ring-1 ring-red-200 transition hover:bg-red-100 hover:text-red-700"
                            size="icon"
                            title={tl("Interrompi generazione")}
                          >
                            <Square className="h-3.5 w-3.5 fill-current" />
                          </Button>
                        ) : (
                          <Button
                            onClick={() => { void handleSend() }}
                            disabled={((!inputText.trim() && attachedFiles.length === 0) && !(agentMode === 'analysis' && analysisTaskId))}
                            className={`h-9 w-9 rounded-full transition flex-shrink-0 ${((!inputText.trim() && attachedFiles.length === 0) && !(agentMode === 'analysis' && analysisTaskId))
                              ? 'bg-slate-100 text-slate-300'
                              : 'bg-slate-900 hover:bg-slate-800 text-white shadow-md'
                              }`}
                            size="icon"
                          >
                            <Send className="h-4 w-4 ml-0.5" />
                          </Button>
                        )}
                      </div>
                    </div>
                  </div>
                </main>
                {showCanvas && !isMobile && !sidebarMode && (researchRunConv === currentConversationId && researchRun.status !== 'idle' || activeDoc?.type === 'research') && (
                  <div className="w-[55%] shrink-0 overflow-hidden">
                    <ResearchPanel
                      doc={activeDoc?.type === 'research' ? activeDoc : null}
                      run={researchRunConv === currentConversationId ? researchRun : EMPTY_RESEARCH_RUN}
                      onClose={() => setShowCanvas(false)}
                      onStop={stopResearch}
                      onDocChange={handleResearchDocEdit}
                    />
                  </div>
                )}
                {showCanvas && activeDoc && activeDoc.type !== 'research' && !isMobile && !sidebarMode && !(researchRunConv === currentConversationId && researchRun.status !== 'idle') && (
                  <div className="w-[55%] shrink-0 border-l border-slate-200 overflow-hidden">
                    <DocumentCanvas
                      doc={activeDoc}
                      onClose={() => setShowCanvas(false)}
                      authorName={teacherDisplayName}
                      onDocChange={handleCanvasDocChange}
                      onConverted={handleCanvasConverted}
                      onBuildStudyDocument={buildStudyDocument}
                      sessions={(classesData || []).map((s: any) => ({ id: s.id, title: s.title, class_name: s.class_name }))}
                    />
                  </div>
                )}
                </div>{/* end chat+canvas flex */}
                </div>{/* end unified card */}
              </div>
        </div>
      </div>

      {/* Publish Task Modal */}
      {
        publishModal.isOpen && (
          <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-[70] p-4 backdrop-blur-sm">
            <div className="bg-white rounded-xl p-6 w-full max-w-md shadow-2xl animate-in zoom-in-95 duration-200">
              <div className="flex justify-between items-center mb-4">
                <h3 className="text-lg font-semibold text-slate-800">{tl("Pubblica come Compito")}</h3>
                <Button variant="ghost" size="icon" onClick={() => setPublishModal({ ...publishModal, isOpen: false })}>
                  <X className="h-5 w-5" />
                </Button>
              </div>

              <p className="text-sm text-slate-600 mb-6">
                {tl("Scegli la sessione e la modalita di pubblicazione per")} {publishModal.type === 'quiz' ? tl("questo quiz") : publishModal.type === 'writing' ? tl("questo tema") : publishModal.type === 'lesson' ? tl("questa lezione") : tl("questo dataset")}.
              </p>

              <div className="mb-5 rounded-lg border border-slate-200 p-3">
                <div className="text-xs font-semibold text-slate-700 mb-2">{tl("Modalita pubblicazione")}</div>
                <div className="flex gap-2">
                  <button
                    onClick={() => setPublishMode('published')}
                    className={`text-xs px-3 py-1.5 rounded-lg border ${publishMode === 'published' ? 'font-semibold' : 'text-slate-600 border-slate-200 hover:bg-slate-50'}`}
                    style={publishMode === 'published' ? selectedSoftStyle : undefined}
                  >
                    {tl("Pubblica subito")}
                  </button>
                  <button
                    onClick={() => setPublishMode('draft')}
                    className={`text-xs px-3 py-1.5 rounded-lg border ${publishMode === 'draft' ? 'font-semibold' : 'text-slate-600 border-slate-200 hover:bg-slate-50'}`}
                    style={publishMode === 'draft' ? selectedSoftStyle : undefined}
                  >
                    {tl("Tieni in bozza")}
                  </button>
                </div>
              </div>

              <div className="mb-6">
                <PublishSessionPicker value={publishSessionId} onChange={setPublishSessionId} />
              </div>

              <div className="flex justify-end gap-2">
                <Button variant="ghost" onClick={() => setPublishModal({ ...publishModal, isOpen: false })}>{tl("Annulla")}</Button>
                <Button disabled={!publishSessionId} onClick={() => void handlePublish(publishSessionId)}>
                  {publishMode === 'published' ? tl("Pubblica ora") : tl("Salva in bozza")}
                </Button>
              </div>
            </div>
          </div>
        )
      }

      {/* Editor Modal for editing quiz before publishing */}
      {
        editorModal.isOpen && editorModal.data && (
          <ContentEditorModal
            content={editorModal.data}
            type={editorModal.type}
            onSave={(editedData) => {
              // After editing, open publish modal with edited data
              setEditorModal({ isOpen: false, type: 'quiz', data: null })
              setPublishMode('published')
              setPublishModal({ isOpen: true, type: editorModal.type, data: editedData })
            }}
            onCancel={() => setEditorModal({ isOpen: false, type: 'quiz', data: null })}
          />
        )
      }
    </>
  )
}


// Helpers
const MemoMessageContent = memo(MessageContent)

function convertEmoticons(text: string): string {
  const emoticons: Record<string, string> = {
    ':)': '😊', ':-)': '😊', '(:': '😊',
    ':D': '😄', ':-D': '😄', 'XD': '😆', 'xD': '😆',
    ':(': '😢', ':-(': '😢', '):': '😢',
    ';)': '😉', ';-)': '😉',
    ':P': '😛', ':-P': '😛', ':p': '😛', ':-p': '😛',
    ':O': '😮', ':-O': '😮', ':o': '😮', ':-o': '😮',
    '<3': '❤️', '</3': '💔',
    ':*': '😘', ':-*': '😘',
    ":'(": '😢', ":'-": '😢',
    ':S': '😕', ':-S': '😕',
    'B)': '😎', 'B-)': '😎',
    ':/': '😕', ':-/': '😕',
    ':3': '😺',
    'O:)': '😇', 'O:-)': '😇',
    '>:(': '😠', '>:-(': '😠',
    ':@': '😡',
    '^^': '😊', '^_^': '😊',
    '-_-': '😑', '-.-': '😑',
    'T_T': '😭', 'T.T': '😭',
    ':thumbsup:': '👍', ':thumbsdown:': '👎',
    ':fire:': '🔥', ':heart:': '❤️', ':star:': '⭐',
    ':ok:': '👌', ':wave:': '👋', ':clap:': '👏',
    ':100:': '💯', ':rocket:': '🚀', ':sparkles:': '✨',
  }

  let result = text
  // Sort by length descending to match longer emoticons first
  const sortedEmoticons = Object.entries(emoticons).sort((a, b) => b[0].length - a[0].length)
  for (const [emoticon, emoji] of sortedEmoticons) {
    result = result.split(emoticon).join(emoji)
  }
  return result
}

function extractBase64Images(content: string): { cleanContent: string; images: string[] } {
  const images: string[] = []
  let cleanContent = content
  // Correct regex to match markdown images with data URI: ![...](data:image...)
  const startPattern = /!\[[^\]]*\]\(data:image/g
  let match
  const matches: { start: number, end: number, url: string }[] = []

  while ((match = startPattern.exec(content)) !== null) {
    const urlStart = match.index + match[0].length - 'data:image'.length
    let depth = 1
    let i = match.index + match[0].length
    while (i < content.length && depth > 0) {
      if (content[i] === '(') depth++
      else if (content[i] === ')') depth--
      i++
    }
    if (depth === 0) {
      const url = content.substring(urlStart, i - 1)
      matches.push({ start: match.index, end: i, url })
    }
  }

  for (let i = matches.length - 1; i >= 0; i--) {
    images.unshift(matches[i].url)
    cleanContent = cleanContent.substring(0, matches[i].start) + cleanContent.substring(matches[i].end)
  }

  return { cleanContent: cleanContent.trim(), images }
}

function parseContentBlocks(content: string): {
  quiz: QuizData | null;
  exerciseData: ExerciseData | null;
  lessonData: LessonData | null;
  presentationDocument: PresentationDocumentData | null;
  csv: string | null;
  textContent: string;
  isGenerating: boolean;
  generationType: string | null;
  sessionSelector: any[] | null;
  studentSelector: any[] | null;
  reportTypeSelector: any[] | null;
  actionMenu: any[] | null;
} {
  let textContent = content
  let quiz: QuizData | null = null
  let exerciseData: ExerciseData | null = null
  let lessonData: LessonData | null = null
  let presentationDocument: PresentationDocumentData | null = null
  let csv: string | null = null
  let sessionSelector: any[] | null = null
  let studentSelector: any[] | null = null
  let reportTypeSelector: any[] | null = null
  let actionMenu: any[] | null = null
  let isGenerating = false
  let generationType: string | null = null

  const tryParseQuizCandidate = (rawCandidate: string | undefined | null): QuizData | null => {
    if (!rawCandidate) return null
    try {
      const parsed = JSON.parse(rawCandidate.trim())
      if (parsed && Array.isArray(parsed.questions) && parsed.title) {
        return parsed as QuizData
      }
    } catch {
      return null
    }
    return null
  }

  const tryParseExerciseCandidate = (rawCandidate: string | undefined | null): ExerciseData | null => {
    if (!rawCandidate) return null
    try {
      const parsed = JSON.parse(rawCandidate.trim())
      if (parsed && parsed.title && parsed.instructions) {
        return {
          ...parsed,
          examples: Array.isArray(parsed.examples) ? parsed.examples.map(String) : [],
          difficulty: ['easy', 'medium', 'hard'].includes(parsed.difficulty) ? parsed.difficulty : 'medium'
        } as ExerciseData
      }
    } catch {
      return null
    }
    return null
  }

  // Check for generation indicators
  const generatingImagePattern = /(genero|creo|preparo|sto.*generando).*(immagine|image)|genera.*immagine/i
  const generatingCsvPattern = /(genero|creo|preparo|sto.*generando).*(dataset|csv)|genera.*(dataset|csv)/i
  const generatingQuizPattern = /(genero|creo|preparo|sto.*generando).*quiz|genera.*quiz/i
  const generatingExercisePattern = /(genero|creo|preparo|sto.*generando).*(esercizio|esercizi|attivita pratica|attività pratica)|genera.*(esercizio|esercizi)/i

  const hasBase64Image = content.includes('data:image') && content.includes('base64')
  if (hasBase64Image) {
    return { quiz, exerciseData, lessonData, presentationDocument, csv, textContent, isGenerating: false, generationType: null, sessionSelector, studentSelector, reportTypeSelector, actionMenu }
  }

  const hasIncompleteQuiz = content.includes('```quiz') && !content.includes('```quiz')
    ? false
    : (content.match(/```quiz/g)?.length || 0) > (content.match(/```quiz[\s\S]*?```/g)?.length || 0)
  const hasIncompleteExerciseData = (content.match(/```exercise_data/g)?.length || 0) > (content.match(/```exercise_data[\s\S]*?```/g)?.length || 0)
  const hasIncompleteCsv = (content.match(/```csv/g)?.length || 0) > (content.match(/```csv[\s\S]*?```/g)?.length || 0)
  const hasIncompleteLessonData = (content.match(/```lesson_data/g)?.length || 0) > (content.match(/```lesson_data[\s\S]*?```/g)?.length || 0)

  if (hasIncompleteQuiz || (generatingQuizPattern.test(content) && content.length < 200)) {
    isGenerating = true
    generationType = 'quiz'
    textContent = textContent.replace(/```quiz[\s\S]*$/, '').replace(/\{[\s\S]*$/, '').trim()
  } else if (hasIncompleteExerciseData || (generatingExercisePattern.test(content) && content.length < 200)) {
    isGenerating = true
    generationType = 'exercise'
    textContent = textContent.replace(/```exercise_data[\s\S]*$/, '').replace(/\{[\s\S]*$/, '').trim()
  } else if (hasIncompleteCsv || (generatingCsvPattern.test(content) && content.length < 200)) {
    isGenerating = true
    generationType = 'csv'
    textContent = textContent.replace(/```csv[\s\S]*$/, '').replace(/\{[\s\S]*$/, '').trim()
  } else if (hasIncompleteLessonData) {
    isGenerating = true
    generationType = 'lesson'
    textContent = textContent.replace(/```lesson_data[\s\S]*$/, '').trim()
  } else if (generatingImagePattern.test(content) && content.length < 200) {
    isGenerating = true
    generationType = 'image'
  }

  // Extract quiz
  const quizMatch = content.match(/```quiz\s*([\s\S]*?)```/)
  if (quizMatch) {
    const parsed = tryParseQuizCandidate(quizMatch[1])
    if (parsed) {
      quiz = parsed
      textContent = textContent.replace(/```quiz[\s\S]*?```/, '').trim()
      isGenerating = false
    } else {
      if (quizMatch[1].includes('{')) {
        isGenerating = true
        generationType = 'quiz'
      }
    }
  }

  if (!quiz) {
    const jsonQuizMatch = content.match(/```json\s*([\s\S]*?)```/)
    const parsed = tryParseQuizCandidate(jsonQuizMatch?.[1])
    if (parsed) {
      quiz = parsed
      textContent = textContent.replace(/```json[\s\S]*?```/, '').trim()
      isGenerating = false
    }
  }

  if (!quiz) {
    const rawJsonMatch = content.match(/\{[\s\S]*"questions"[\s\S]*\}/)
    const parsed = tryParseQuizCandidate(rawJsonMatch?.[0])
    if (parsed) {
      quiz = parsed
      textContent = rawJsonMatch?.[0]
        ? textContent.replace(rawJsonMatch[0], '').trim()
        : textContent
      isGenerating = false
    }
  }

  // Extract exercise_data
  const exerciseMatch = content.match(/```exercise_data\s*([\s\S]*?)```/)
  if (exerciseMatch) {
    const parsed = tryParseExerciseCandidate(exerciseMatch[1])
    if (parsed) {
      exerciseData = parsed
      textContent = textContent.replace(/```exercise_data[\s\S]*?```/, '').trim()
      isGenerating = false
    } else if (exerciseMatch[1].includes('{')) {
      isGenerating = true
      generationType = 'exercise'
    }
  }

  if (!exerciseData) {
    const rawExerciseMatch = content.match(/\{[\s\S]*"instructions"[\s\S]*\}/)
    const parsed = tryParseExerciseCandidate(rawExerciseMatch?.[0])
    if (parsed) {
      exerciseData = parsed
      textContent = rawExerciseMatch?.[0]
        ? textContent.replace(rawExerciseMatch[0], '').trim()
        : textContent
      isGenerating = false
    }
  }

  // Extract CSV
  const csvMatch = content.match(/```csv\s*([\s\S]*?)```/)
  if (csvMatch) {
    csv = csvMatch[1].trim()
    textContent = textContent.replace(/```csv[\s\S]*?```/, '').trim()
    isGenerating = false
  }

  // Extract lesson_data
  const lessonMatch = content.match(/```lesson_data\s*([\s\S]*?)```/)
  if (lessonMatch) {
    try {
      const parsed = JSON.parse(lessonMatch[1].trim())
      if (parsed && parsed.title && parsed.content) {
        lessonData = parsed as LessonData
        textContent = textContent.replace(/```lesson_data[\s\S]*?```/, '').trim()
        isGenerating = false
      }
    } catch (e) { console.error("Error parsing lesson_data", e) }
  }

  const presentationDocumentMatch = content.match(/```presentation_document\s*([\s\S]*?)```/)
  if (presentationDocumentMatch) {
    try {
      const parsed = JSON.parse(presentationDocumentMatch[1].trim()) as PresentationDocumentData
      if (parsed?.draft_id && parsed?.title) {
        presentationDocument = {
          draft_id: String(parsed.draft_id),
          title: String(parsed.title),
          slide_count: Number(parsed.slide_count || 0),
          kind: parsed.kind === 'document' ? 'document' : 'presentation',
        }
        textContent = textContent.replace(/```presentation_document[\s\S]*?```/, '').trim()
      }
    } catch (e) { console.error('Error parsing presentation_document', e) }
  }

  // Extract Session Selector
  const sessionMatch = content.match(/```session_selector\s*([\s\S]*?)```/)
  if (sessionMatch) {
    try {
      sessionSelector = JSON.parse(sessionMatch[1].trim())
      textContent = textContent.replace(/```session_selector[\s\S]*?```/, '').trim()
    } catch (e) { console.error("Error parsing session selector", e) }
  }

  // Extract Student Selector
  const studentMatch = content.match(/```student_selector\s*([\s\S]*?)```/)
  if (studentMatch) {
    try {
      studentSelector = JSON.parse(studentMatch[1].trim())
      textContent = textContent.replace(/```student_selector[\s\S]*?```/, '').trim()
    } catch (e) { console.error("Error parsing student selector", e) }
  }

  const reportTypeMatch = content.match(/```report_type_selector\s*([\s\S]*?)```/)
  if (reportTypeMatch) {
    try {
      reportTypeSelector = JSON.parse(reportTypeMatch[1].trim())
      textContent = textContent.replace(/```report_type_selector[\s\S]*?```/, '').trim()
    } catch (e) { console.error("Error parsing report type selector", e) }
  }

  // Extract Action Menu
  const actionMenuMatch = content.match(/```action_menu\s*([\s\S]*?)```/)
  if (actionMenuMatch) {
    try {
      actionMenu = JSON.parse(actionMenuMatch[1].trim())
      textContent = textContent.replace(/```action_menu[\s\S]*?```/, '').trim()
    } catch (e) { console.error("Error parsing action menu", e) }
  }

  return { quiz, exerciseData, lessonData, presentationDocument, csv, textContent, isGenerating, generationType, sessionSelector, studentSelector, reportTypeSelector, actionMenu }
}

function SessionSelector({ sessions, onSelect }: { sessions: any[], onSelect: (id: string) => void }) {
  return (
    <div className="bg-white border border-slate-200 rounded-xl overflow-hidden shadow-sm my-4 animate-in fade-in slide-in-from-bottom-2 duration-300">
      <div className="bg-slate-50 px-4 py-2 border-b border-slate-200 flex items-center justify-between">
        <span className="text-xs font-semibold text-slate-700">{tl("Seleziona Sessione")}</span>
        <span className="text-[10px] text-slate-400">{sessions.length} {tl("sessioni attive")}</span>
      </div>
      <div className="p-2 grid grid-cols-1 gap-1 max-h-60 overflow-y-auto">
        {sessions.map(s => (
          <button
            key={s.id}
            onClick={() => onSelect(s.id)}
            className="text-left px-3 py-2.5 rounded-lg hover:bg-red-50 hover:text-red-700 border border-transparent hover:border-red-200 transition group flex items-center justify-between"
          >
            <div>
              <div className="text-sm font-semibold">{s.title}</div>
              <div className="text-[10px] text-slate-400 group-hover:text-red-500">{s.class_name} • {s.status}</div>
            </div>
            <ChevronRight className="h-4 w-4 text-slate-300 group-hover:text-red-500" />
          </button>
        ))}
      </div>
    </div>
  )
}

function StudentSelector({ students, onSelect }: { students: any[], onSelect: (selectedIds: string[]) => void }) {
  const [selected, setSelected] = useState<string[]>([])
  
  const toggle = (id: string) => {
    setSelected(prev => prev.includes(id) ? prev.filter(i => i !== id) : [...prev, id])
  }

  return (
    <div className="bg-white border border-slate-200 rounded-xl overflow-hidden shadow-sm my-4 animate-in fade-in slide-in-from-bottom-2 duration-300">
      <div className="bg-slate-50 px-4 py-2 border-b border-slate-200 flex items-center justify-between">
        <span className="text-xs font-semibold text-slate-700">{tl("Seleziona Studenti")}</span>
        <span className="text-[10px] text-slate-400">{students.length} {tl("studenti")}</span>
      </div>
      <div className="p-2 grid grid-cols-2 gap-2 max-h-60 overflow-y-auto">
        {students.map(s => (
          <div
            key={s.id}
            onClick={() => toggle(s.id)}
            className={`flex items-center gap-2 p-2 rounded-lg border cursor-pointer transition ${
              selected.includes(s.id) ? 'bg-red-50 border-red-200 text-red-700' : 'bg-slate-50 border-slate-100 text-slate-600 hover:bg-slate-100'
            }`}
          >
            <div className={`w-4 h-4 rounded border flex items-center justify-center ${selected.includes(s.id) ? 'bg-red-500 border-red-500' : 'bg-white border-slate-300'}`}>
              {selected.includes(s.id) && <Check className="h-2.5 w-2.5 text-white" />}
            </div>
            <div className="text-xs font-medium truncate">{s.nickname}</div>
          </div>
        ))}
      </div>
      <div className="p-3 border-t border-slate-100 bg-slate-50 flex justify-end">
        <Button 
          size="sm" 
          disabled={selected.length === 0}
          className="text-xs bg-red-600 hover:bg-red-700 text-white"
          onClick={() => onSelect(selected)}
        >
          {tl("Genera Report per")} {selected.length} {selected.length === 1 ? tl("studente") : tl("studenti")}
        </Button>
      </div>
    </div>
  )
}

function ActionMenu({ actions, onSelect }: { actions: any[], onSelect: (value: string) => void }) {
  return (
    <div className="grid grid-cols-2 gap-2 my-4 animate-in fade-in slide-in-from-bottom-2 duration-300">
      {actions.map((action, idx) => (
        <button
          key={idx}
          onClick={() => onSelect(action.value)}
          className="flex items-center gap-2 px-3 py-2.5 bg-white border border-slate-200 rounded-xl hover:bg-red-50 hover:border-red-200 hover:text-red-700 text-sm font-medium transition shadow-sm group"
        >
          <span className="truncate">{action.label}</span>
        </button>
      ))}
    </div>
  )
}

function ReportConfigurator({
  sessions,
  reportTypes,
  onSubmit,
}: {
  sessions: any[]
  reportTypes: any[]
  onSubmit: (sessionId: string, reportTypeId: string) => void
}) {
  const [selectedSessionId, setSelectedSessionId] = useState('')
  const [selectedReportType, setSelectedReportType] = useState('')
  const selectedSession = sessions.find((s) => s.id === selectedSessionId)

  return (
    <div className="bg-white border border-slate-200 rounded-xl overflow-hidden shadow-sm my-4 animate-in fade-in slide-in-from-bottom-2 duration-300">
      <div className="bg-slate-50 px-4 py-2 border-b border-slate-200 flex items-center justify-between">
        <span className="text-xs font-semibold text-slate-700">{tl("Configurazione Report")}</span>
        <span className="text-[10px] text-slate-400">{tl("Sessione + tipologia")}</span>
      </div>
      <div className="p-4 space-y-4">
        <div>
          <div className="text-[11px] font-semibold text-slate-600 mb-2">{tl("Sessione")}</div>
          <div className="grid grid-cols-1 gap-2 max-h-52 overflow-y-auto">
            {sessions.map((s) => (
              <button
                key={s.id}
                onClick={() => setSelectedSessionId(s.id)}
                className={`rounded-lg border px-3 py-2 text-left transition ${selectedSessionId === s.id ? 'bg-red-50 border-red-200 text-red-700' : 'border-slate-200 hover:bg-slate-50 text-slate-700'}`}
              >
                <div className="text-sm font-semibold">{s.title}</div>
                <div className="text-[10px] text-slate-400">{s.class_name} • {s.status}</div>
              </button>
            ))}
          </div>
        </div>
        <div>
          <div className="text-[11px] font-semibold text-slate-600 mb-2">{tl("Tipo di report")}</div>
          <div className="grid grid-cols-1 gap-2">
            {reportTypes.map((option) => (
              <button
                key={option.id}
                onClick={() => setSelectedReportType(option.id)}
                className={`rounded-lg border px-3 py-2 text-left transition ${selectedReportType === option.id ? 'bg-blue-50 border-blue-200 text-blue-700' : 'border-slate-200 hover:bg-slate-50 text-slate-700'}`}
              >
                <div className="text-sm font-semibold">{option.label}</div>
                <div className="text-[11px] text-slate-500">{option.description}</div>
              </button>
            ))}
          </div>
        </div>
      </div>
      <div className="p-3 border-t border-slate-100 bg-slate-50 flex justify-end">
        <Button
          size="sm"
          disabled={!selectedSessionId || !selectedReportType || !selectedSession}
          className="text-xs bg-red-600 hover:bg-red-700 text-white"
          onClick={() => onSubmit(selectedSessionId, selectedReportType)}
        >
          {tl("Genera report avanzato")}
        </Button>
      </div>
    </div>
  )
}

/** User bubble body: memoised, so typing in the composer does not re-parse every message. */
const UserMessageBody = memo(function UserMessageBody({ content, attachments }: { content: string; attachments?: Message['attachments'] }) {
  return (
    <>
      <MessageAttachments attachments={attachments} className="mb-2" />
      <MessageLinkPreviews content={content} />
      <ReactMarkdown
        className="chat-markdown prose max-w-none prose-p:leading-relaxed prose-pre:bg-slate-800 prose-pre:text-slate-100 [&_strong]:font-semibold"
        components={markdownCodeComponents()}
      >
        {convertEmoticons(messageTextWithoutPreviewLinks(content))}
      </ReactMarkdown>
    </>
  )
})

function MessageContent({ content: rawContent, onPublish, onEdit, onInput, toast, darkMode = false }: {
  content: string;
  onPublish: (type: PublishContentType, data: any) => void;
  onEdit: (type: EditableContentType, data: any) => void;
  onInput: (text: string) => void;
  toast: any;
  darkMode?: boolean
}) {
  const content = useMemo(() => normalizeMathMarkdown(rawContent), [rawContent])
  const { quiz, lessonData, presentationDocument, csv, textContent, isGenerating, generationType, sessionSelector, studentSelector, reportTypeSelector, actionMenu } = useMemo(() => parseContentBlocks(content), [content])
  const [fullLessonOpen, setFullLessonOpen] = useState(false)
  const { cleanContent, images } = extractBase64Images(textContent)

  if (isGenerating) {
    return (
      <div className="flex flex-col items-center gap-3 py-4">
        <div className={`flex items-center gap-2 ${darkMode ? 'text-cyan-200' : 'text-cyan-600'}`}>
          <Loader2 className="h-5 w-5 animate-spin" />
          <span className="font-medium">
            {generationType === 'image' && tl("Generazione immagine in corso...")}
            {generationType === 'csv' && tl("Generazione dataset in corso...")}
            {generationType === 'quiz' && tl("Generazione quiz in corso...")}
            {generationType === 'exercise' && tl("Generazione esercizio in corso...")}
            {generationType === 'lesson' && tl("Generazione lezione in corso...")}
            {!generationType && tl("Elaborazione in corso...")}
          </span>
        </div>
      </div>
    )
  }

  const downloadCsv = (csvContent: string) => {
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `dataset_${Date.now()}.csv`
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    URL.revokeObjectURL(url)
  }

  return (
    <div className={`chat-markdown prose max-w-none ${darkMode ? 'prose-invert text-white' : 'text-slate-800'} ${darkMode ? '' : 'prose-p:text-slate-700'}`}>
      {cleanContent && <MessageLinkPreviews content={cleanContent} debounceMs={500} />}
      {cleanContent && (
        <ReactMarkdown
          remarkPlugins={[remarkGfm, remarkMath]}
          rehypePlugins={[rehypeKatex]}
          components={{
            p: ({ children }) => <p className="mb-2 last:mb-0">{children}</p>,
            ...markdownCodeComponents(darkMode),
            img: ({ src, alt, ...props }) => (
              <div
                className="relative group cursor-grab active:cursor-grabbing my-3 inline-block"
                draggable
                onDragStart={(e) => {
                  const imageData = JSON.stringify({
                    url: src,
                    filename: `immagine-generata-${Date.now()}.png`
                  })
                  e.dataTransfer.setData('text/plain', src || '')
                  e.dataTransfer.setData('application/x-chatbot-image', imageData)
                  e.dataTransfer.effectAllowed = 'copy'
                }}
              >
                <img
                  src={src}
                  alt={alt || tl("Immagine generata")}
                  className="max-w-full h-auto rounded-lg shadow-md"
                  {...props}
                />
                <div className="absolute top-2 right-2 flex gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                  <button
                    onClick={(e) => {
                      e.stopPropagation()
                      if (src) {
                        const link = document.createElement('a')
                        link.href = src
                        link.download = `immagine_${Date.now()}.png`
                        document.body.appendChild(link)
                        link.click()
                        document.body.removeChild(link)
                      }
                    }}
                    className="bg-white/90 hover:bg-white p-2 rounded-lg shadow-md"
                    title={tl("Scarica immagine")}
                  >
                    <Download className="h-4 w-4 text-slate-700" />
                  </button>
                </div>
                <div className="absolute bottom-2 left-2 bg-violet-600/90 text-white text-xs px-2 py-1 rounded opacity-0 group-hover:opacity-100 transition-opacity">
                  {tl("Trascina nella chat di classe")}
                </div>
              </div>
            ),
          }}
        >
          {normalizeMathMarkdown(cleanContent)}
        </ReactMarkdown>
      )}

      {images.length > 0 && (
        <div className="my-3 space-y-3">
          {images.map((imgSrc, idx) => (
            <div
              key={idx}
              className="relative group cursor-grab active:cursor-grabbing"
              draggable
              onDragStart={(e) => {
                const imageData = JSON.stringify({
                  url: imgSrc,
                  filename: `teacher-image-${Date.now()}.png`
                })
                e.dataTransfer.setData('text/plain', imgSrc)
                e.dataTransfer.setData('application/x-chatbot-image', imageData)
                e.dataTransfer.effectAllowed = 'copy'
              }}
            >
              <img src={imgSrc} alt={tl("Generata")} className="max-w-full h-auto rounded-lg shadow-md" />
              <button
                onClick={() => {
                  const link = document.createElement('a')
                  link.href = imgSrc
                  link.download = `immagine_${Date.now()}.png`
                  document.body.appendChild(link)
                  link.click()
                  document.body.removeChild(link)
                }}
                className="absolute top-2 right-2 bg-white/90 hover:bg-white p-2 rounded-lg shadow-md opacity-0 group-hover:opacity-100 transition-opacity"
              >
                <Download className="h-4 w-4 text-slate-700" />
              </button>
            </div>
          ))}
        </div>
      )}

      {csv && (
        <>
        <div
          className="mt-3 border border-purple-200 rounded-lg overflow-hidden cursor-grab"
          draggable
          onDragStart={(e) => {
            e.dataTransfer.setData('application/x-chatbot-csv', csv)
            e.dataTransfer.effectAllowed = 'copy'
          }}
        >
          <div className="bg-purple-50 px-3 py-2 flex items-center justify-between">
            <span className="text-sm font-medium text-purple-700 flex items-center gap-2">
              <Database className="h-4 w-4" />
              Dataset CSV ({csv.split('\n').length - 1} righe)
            </span>
            <div className="flex gap-2">
              <Button
                size="sm"
                variant="outline"
                className="h-7 text-xs border-purple-300 text-purple-700 hover:bg-purple-100"
                onClick={() => onPublish('dataset', csv)}
              >
                <Plus className="h-3 w-3 mr-1" />
                {tl("Pubblica")}
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="h-7 text-xs border-purple-300 text-purple-700 hover:bg-purple-100"
                onClick={() => downloadCsv(csv)}
              >
                <Download className="h-3 w-3 mr-1" />
                {tl("Scarica")}
              </Button>
            </div>
          </div>
          <pre className="bg-slate-900 text-slate-100 p-3 text-xs font-mono overflow-x-auto max-h-32">
            {csv.split('\n').slice(0, 6).join('\n')}
            {csv.split('\n').length > 6 && '\n...'}
          </pre>
        </div>
        <DataVisualizationPanel csvText={csv} />
        </>
      )}

      {quiz && (
        <div className="mt-3">
          <div className="bg-cyan-50 border border-cyan-200 rounded-t-lg px-4 py-2 flex items-center justify-between">
            <span className="text-sm font-medium text-cyan-700 flex items-center gap-2">
              {tl("Quiz:")} {quiz.title}
            </span>
            <div className="flex gap-2">
              <Button
                size="sm"
                variant="outline"
                className="h-7 text-xs border-cyan-300 text-cyan-700 hover:bg-cyan-100"
                onClick={() => onEdit('quiz', quiz)}
              >
                <Edit3 className="h-3 w-3 mr-1" />
                {tl("Modifica")}
              </Button>
              <Button
                size="sm"
                className="h-7 text-xs bg-cyan-600 hover:bg-cyan-700 text-white"
                onClick={() => onPublish('quiz', quiz)}
              >
                <Plus className="h-3 w-3 mr-1" />
                {tl("Pubblica")}
              </Button>
            </div>
          </div>
          <InteractiveQuiz quiz={quiz} onSubmitAnswers={(_ans) => {
            toast({ title: tl("Risposte verificate"), description: tl("Hai completato il quiz in anteprima.") })
          }} />
        </div>
      )}


      {presentationDocument && (
        <div
          className="mt-3 cursor-pointer overflow-hidden rounded-xl border border-indigo-200 bg-white transition hover:border-indigo-300 hover:shadow-md"
          role="link"
          tabIndex={0}
          onClick={() => window.location.assign(`/teacher/documents?open=${encodeURIComponent(presentationDocument.draft_id)}`)}
          onKeyDown={event => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              window.location.assign(`/teacher/documents?open=${encodeURIComponent(presentationDocument.draft_id)}`)
            }
          }}
        >
          <div className="flex items-center gap-3 bg-indigo-50 px-3 py-3">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-indigo-200 bg-white text-indigo-700">
              {presentationDocument.kind === 'document' ? <FileText className="h-4 w-4" /> : <Layout className="h-4 w-4" />}
            </span>
            <div className="min-w-0 flex-1">
              <p className="m-0 truncate text-sm font-semibold text-indigo-950">{presentationDocument.title}</p>
              <p className="m-0 text-xs text-indigo-600">{presentationDocument.kind === 'document' ? tl("Documento modificabile nei Documenti") : <>{tl("Presentazione editabile ·")} {presentationDocument.slide_count} slide</>}</p>
            </div>
          </div>
          <div className="flex justify-end gap-2 border-t border-indigo-100 px-3 py-2.5">
            <Button
              size="sm"
              variant="outline"
              className="h-8 border-indigo-200 text-xs text-indigo-700 hover:bg-indigo-50"
              onClick={event => {
                event.stopPropagation()
                window.location.assign(`/teacher/documents?open=${encodeURIComponent(presentationDocument.draft_id)}`)
              }}
            >
              <Edit3 className="mr-1 h-3.5 w-3.5" />
              {tl("Apri e modifica")}
            </Button>
            <Button
              size="sm"
              className="h-8 bg-indigo-600 text-xs text-white hover:bg-indigo-700"
              onClick={event => {
                event.stopPropagation()
                window.location.assign(`/teacher/documents?open=${encodeURIComponent(presentationDocument.draft_id)}&publish=1`)
              }}
            >
              <Plus className="mr-1 h-3.5 w-3.5" />
              {tl("Pubblica")}
            </Button>
          </div>
        </div>
      )}

      {lessonData && (
        <div className="mt-3 border border-emerald-200 rounded-lg overflow-hidden">
          <div className="bg-emerald-50 px-3 py-2 flex items-center justify-between">
            <span className="text-sm font-medium text-emerald-700 flex items-center gap-2">
              <FileText className="h-4 w-4" />
              {tl("Lezione:")} {lessonData.title}
            </span>
            <div className="flex shrink-0 gap-2">
              <Button
                size="sm"
                variant="outline"
                className="h-7 border-emerald-200 text-xs text-emerald-700 hover:bg-emerald-100"
                onClick={() => setFullLessonOpen(true)}
              >
                <FileText className="mr-1 h-3 w-3" />
                {tl("Apri")}
              </Button>
              <Button
                size="sm"
                className="h-7 text-xs bg-emerald-600 hover:bg-emerald-700 text-white"
                onClick={() => onPublish('lesson', lessonData)}
              >
                <Plus className="h-3 w-3 mr-1" />
                {tl("Pubblica")}
              </Button>
            </div>
          </div>
          {lessonData.description && (
            <div className="px-3 py-1.5 bg-emerald-50/50 border-b border-emerald-100 text-xs text-emerald-700 italic">
              {lessonData.description}
            </div>
          )}
          <div className="p-3 max-h-48 overflow-y-auto bg-white">
            <ReactMarkdown
              remarkPlugins={[remarkGfm]}
              className="prose prose-sm max-w-none text-slate-700"
            >
              {lessonData.content.length > 600
                ? lessonData.content.slice(0, 600) + tl("\n\n*...(anteprima troncata)*")
                : lessonData.content}
            </ReactMarkdown>
          </div>
        </div>
      )}

      {fullLessonOpen && lessonData && (
        <div className="fixed inset-0 z-[90] flex items-center justify-center bg-slate-950/55 p-4 backdrop-blur-sm" onClick={() => setFullLessonOpen(false)}>
          <div className="flex max-h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl" onClick={event => event.stopPropagation()}>
            <div className="flex items-center justify-between gap-4 border-b border-slate-200 bg-emerald-50 px-5 py-4">
              <div className="min-w-0">
                <p className="m-0 text-xs font-semibold text-emerald-600">{tl("Lezione completa")}</p>
                <h2 className="m-0 truncate text-lg font-semibold text-emerald-950">{lessonData.title}</h2>
              </div>
              <button type="button" onClick={() => setFullLessonOpen(false)} className="rounded-lg p-2 text-slate-500 hover:bg-white hover:text-slate-800" aria-label={tl("Chiudi lezione")}>
                <X className="h-5 w-5" />
              </button>
            </div>
            {lessonData.description && <p className="m-0 border-b border-slate-100 px-5 py-3 text-sm italic text-slate-600">{lessonData.description}</p>}
            <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
              <ReactMarkdown remarkPlugins={[remarkGfm, remarkMath]} rehypePlugins={[rehypeKatex]} className="prose prose-slate max-w-none">
                {lessonData.content}
              </ReactMarkdown>
            </div>
            <div className="flex justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3">
              <Button variant="outline" onClick={() => setFullLessonOpen(false)}>{tl("Chiudi")}</Button>
              <Button className="bg-emerald-600 text-white hover:bg-emerald-700" onClick={() => onPublish('lesson', lessonData)}>
                <Plus className="mr-1 h-4 w-4" /> {tl("Pubblica")}
              </Button>
            </div>
          </div>
        </div>
      )}

      {sessionSelector && reportTypeSelector && (
        <ReportConfigurator
          sessions={sessionSelector}
          reportTypes={reportTypeSelector}
          onSubmit={(sessionId, reportTypeId) => {
            const session = sessionSelector.find(s => s.id === sessionId)
            const reportType = reportTypeSelector.find(r => r.id === reportTypeId)
            onInput(tl("Generami il report {0} per la sessione: {1} ({2})", reportType?.label || reportTypeId, session?.title, sessionId))
          }}
        />
      )}

      {sessionSelector && !reportTypeSelector && (
        <SessionSelector 
          sessions={sessionSelector} 
          onSelect={(id) => {
            const session = sessionSelector.find(s => s.id === id);
            onInput(tl("Generami un report per la sessione: {0} ({1})", session?.title, id));
          }} 
        />
      )}

      {studentSelector && (
        <StudentSelector 
          students={studentSelector} 
          onSelect={(selectedIds) => {
            const names = studentSelector
              .filter(s => selectedIds.includes(s.id))
              .map(s => s.nickname)
              .join(', ');
            onInput(tl("Generami un report per questi studenti: {0}", names));
          }} 
        />
      )}

      {actionMenu && (
        <ActionMenu 
          actions={actionMenu} 
          onSelect={(value) => onInput(value)} 
        />
      )}
    </div>
  )
}

// Interactive Quiz Component
function InteractiveQuiz({ quiz, onSubmitAnswers }: { quiz: QuizData; onSubmitAnswers: (answers: string) => void }) {
  const [answers, setAnswers] = useState<Record<number, number>>({})
  const [openAnswers, setOpenAnswers] = useState<Record<number, string>>({})
  const [submitted, setSubmitted] = useState(false)
  const [showExplanations, setShowExplanations] = useState(false)

  if (!quiz || !quiz.questions || !Array.isArray(quiz.questions)) {
    return null
  }

  const handleSelect = (questionIndex: number, optionIndex: number) => {
    if (submitted) return
    setAnswers(prev => ({ ...prev, [questionIndex]: optionIndex }))
  }

  const handleSubmit = () => {
    setSubmitted(true)
    setShowExplanations(true)

    // Format answers for sending to chatbot
    const answerText = quiz.questions.map((q, idx) => {
      if (q.type === 'open') return `${idx + 1}"${(openAnswers[idx] || '').trim() || '?'}"`
      if (q.type === 'scale') return `${idx + 1}=${answers[idx] ?? '?'}`
      const selected = answers[idx]
      const letter = selected !== undefined ? String.fromCharCode(65 + selected) : '?'
      return `${idx + 1}${letter}`
    }).join(', ')

    onSubmitAnswers(tl("Le mie risposte: {0}", answerText))
  }

  const gradedCount = quiz.questions.filter(q => q.type !== 'open' && q.type !== 'scale').length
  const score = quiz.questions.reduce((acc, q, idx) => {
    return acc + (q.type !== 'open' && q.type !== 'scale' && answers[idx] === q.correctIndex ? 1 : 0)
  }, 0)

  const isAnswered = (q: QuizQuestion, idx: number) => q.type === 'scale' ? answers[idx] !== undefined : q.type === 'open' ? Boolean((openAnswers[idx] || '').trim()) : answers[idx] !== undefined
  const allAnswered = quiz.questions.every((q, idx) => isAnswered(q, idx))
  const answeredCount = quiz.questions.filter((q, idx) => isAnswered(q, idx)).length

  return (
    <div className="bg-gradient-to-br from-cyan-50 to-sky-50 rounded-xl p-4 border border-cyan-200 shadow-sm">
      <h3 className="font-semibold text-lg text-cyan-800 mb-4 flex items-center gap-2">
        {quiz.title}
      </h3>

      <div className="space-y-4">
        {quiz.questions.map((q, qIndex) => {
          const isOpen = q.type === 'open'
          const isScale = q.type === 'scale'
          const isCorrect = !isOpen && !isScale && answers[qIndex] === q.correctIndex
          const hasAnswered = isAnswered(q, qIndex)

          return (
            <div key={qIndex} className="bg-white rounded-lg p-4 shadow-sm border border-cyan-100">
              <p className="font-medium text-slate-800 mb-3">
                <span className="text-cyan-600 font-semibold">{qIndex + 1}.</span> {q.question}
              </p>

              {isOpen && (
                <div className="space-y-2">
                  <textarea
                    value={openAnswers[qIndex] || ''}
                    onChange={(event) => { if (!submitted) setOpenAnswers(prev => ({ ...prev, [qIndex]: event.target.value })) }}
                    disabled={submitted}
                    rows={3}
                    placeholder={tl("Scrivi qui la tua risposta…")}
                    className="w-full resize-y rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800 outline-none focus:border-cyan-400 focus:ring-2 focus:ring-cyan-100 disabled:bg-slate-50"
                  />
                  {submitted && q.sampleAnswer && (
                    <div className="rounded-lg border border-green-200 bg-green-50 px-3 py-2 text-xs text-green-800">
                      <span className="font-semibold tracking-tighter">{tl("Risposta di riferimento")}: </span>{q.sampleAnswer}
                    </div>
                  )}
                </div>
              )}

              {isScale && (() => {
                const min = q.min ?? 1
                const max = q.max ?? 5
                const current = answers[qIndex]
                return (
                  <div className="space-y-2 rounded-lg border border-slate-200 bg-white p-3">
                    <div className="text-center text-2xl font-semibold text-cyan-700">{current ?? '–'}</div>
                    <input
                      type="range"
                      min={min}
                      max={max}
                      step={1}
                      value={current ?? Math.round((min + max) / 2)}
                      disabled={submitted}
                      onChange={(event) => handleSelect(qIndex, Number(event.target.value))}
                      onPointerUp={(event) => { if (current === undefined) handleSelect(qIndex, Number((event.target as HTMLInputElement).value)) }}
                      className="w-full accent-cyan-600"
                    />
                    <div className="flex justify-between text-xs text-slate-500">
                      <span>{min}{q.minLabel ? ` · ${q.minLabel}` : ''}</span>
                      <span>{q.maxLabel ? `${q.maxLabel} · ` : ''}{max}</span>
                    </div>
                  </div>
                )
              })()}

              <div className="space-y-2">
                {!isOpen && !isScale && q.options.map((option, optIndex) => {
                  const isSelected = answers[qIndex] === optIndex
                  const isCorrectOption = q.correctIndex === optIndex

                  let buttonClass = "w-full text-left px-4 py-2.5 rounded-lg border transition text-sm "

                  if (submitted) {
                    if (isCorrectOption) {
                      buttonClass += "bg-green-100 border-green-400 text-green-800 font-medium"
                    } else if (isSelected && !isCorrectOption) {
                      buttonClass += "bg-red-100 border-red-400 text-red-800"
                    } else {
                      buttonClass += "bg-slate-50 border-slate-200 text-slate-500"
                    }
                  } else if (isSelected) {
                    buttonClass += "bg-cyan-100 border-cyan-400 text-cyan-800 font-medium"
                  } else {
                    buttonClass += "bg-white border-slate-200 hover:border-cyan-300 hover:bg-cyan-50"
                  }

                  return (
                    <button
                      key={optIndex}
                      onClick={() => handleSelect(qIndex, optIndex)}
                      disabled={submitted}
                      className={buttonClass}
                    >
                      <span className="font-semibold mr-3 text-xs opacity-60">{String.fromCharCode(65 + optIndex)})
                      </span>                      {option}
                      {submitted && isCorrectOption && <span className="ml-auto text-green-600 font-semibold">✓</span>}
                      {submitted && isSelected && !isCorrectOption && <span className="ml-auto font-semibold text-red-600">✗</span>}
                    </button>
                  )
                })}
              </div>

              {showExplanations && hasAnswered && (
                <div className={`mt-3 p-3 rounded-lg text-xs ${isCorrect ? 'bg-green-50 text-green-800 border border-green-100' : 'bg-cyan-50 text-cyan-800 border border-cyan-100'}`}>
                  <div className="flex items-center gap-1.5 mb-1">
                    {isCorrect ? <div className="font-semibold tracking-tighter">{tl("Corretto")}</div> : isOpen ? <div className="font-semibold tracking-tighter">{tl("Spunto di correzione")}</div> : <div className="font-semibold tracking-tighter">{tl("Spiegazione")}</div>}
                  </div>
                  {q.explanation}
                </div>
              )}
            </div>
          )
        })}
      </div>

      {!submitted ? (
        <Button
          onClick={handleSubmit}
          disabled={!allAnswered}
          className={`mt-6 w-full py-6 rounded-xl font-semibold text-base transition ${allAnswered
            ? 'bg-cyan-600 text-white hover:bg-cyan-700 shadow-lg shadow-cyan-200'
            : 'bg-slate-200 text-slate-400 cursor-not-allowed'
            }`}
        >
          {allAnswered ? tl("Verifica Risposte") : `Rispondi a tutte le domande (${answeredCount}/${quiz.questions.length})`}
        </Button>
      ) : (
        <div className="mt-6 p-6 bg-white rounded-2xl shadow-inner border-2 border-cyan-100 text-center animate-in zoom-in duration-300">
          <div className="text-4xl font-semibold text-cyan-600 mb-1">
            {score} / {gradedCount}
          </div>
          {gradedCount < quiz.questions.length && (
            <p className="mb-2 text-xs text-slate-500">{tl("Le domande aperte non sono incluse nel punteggio: vanno corrette dal docente.")}</p>
          )}
          <div className="text-sm font-semibold text-slate-500 mb-4">{tl("Punteggio Finale")}</div>
          <p className="text-slate-600 italic">
            {score === gradedCount ? tl("Risultato Perfetto. Ottimo lavoro.") : score >= gradedCount / 2 ? tl("Buon lavoro. Hai una buona base.") : tl("Ti consiglio di ripassare l'argomento.")}
          </p>
        </div>
      )}
    </div>
  )
}


type TeacherSupportProps = { onMinimize?: () => void; onClose?: () => void; sidebarMode?: boolean; dockArmed?: boolean }
export default function TeacherSupportChat(props: TeacherSupportProps) {
  return <TeacherSupportChatBase {...props} />
}
