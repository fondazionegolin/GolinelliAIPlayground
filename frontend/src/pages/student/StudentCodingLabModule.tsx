import { SectionHeading, SectionIllustration } from '@/design/primitives/SectionHeading'
import inspectorSparkles from '@/components/icons/inspector-sparkles.generated'
import { imageToDataUrl, extractDocument, isImageFile, isVibeProjectAttachment, VIBE_DOC_ACCEPT, VIBE_MAX_DOCS, VIBE_MAX_IMAGES, type VibeDocument, type VibeProjectImage } from '@/lib/vibeAttachments'
import { vibeValidationLabel, observationVerdict, type VibeValidation } from '@/lib/vibeValidation'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { needsSession, platformError, platformRequestId, validatePlatformValues, vibePlatformApi, type PlatformCollection, type PlatformRecord, type PlatformValues } from '@/lib/vibePlatform'
import type { ReactNode } from 'react'
import { EditorView } from '@codemirror/view'
import CodeMirror, { type ReactCodeMirrorRef } from '@uiw/react-codemirror'
import { AnimatePresence, motion } from 'framer-motion'
import {
  ArrowRight,
  Bot,
  Brush,
  Check,
  CheckCircle2,
  ChevronRight,
  Code2,
  Download,
  Eye,
  FileCode2,
  Globe,
  Copy,
  Lightbulb,
  ListChecks,
  Loader2,
  Maximize2,
  MessageSquare,
  LayoutDashboard,
  MonitorPlay,
  Palette,
  Paperclip,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  RefreshCw,
  RotateCcw,
  GitBranch,
  MoreHorizontal,
  Send,
  Share2,
  Users,
  Sparkles,
  Smartphone,
  Wand2,
  X, Brain, ArrowLeft, History,
} from '@/components/icons'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import api, { codingApi, getApiAuthHeaders, llmApi, studentApi } from '@/lib/api'
import { cancelJob, findActiveJob, followJobStream, notifyJobsChanged } from '@/lib/backgroundJobs'
import { editorKeymap, getEditorExtensions } from '@/components/notebook/editorConfig'
import { Button } from '@/components/ui/button'
import RefineDialog from '@/components/coding/RefineDialog'
import DesignSystemStudio from '@/components/coding/DesignSystemStudio'
import CodingSandpackPreview, { type SandpackRuntimeError } from '@/components/coding/CodingSandpackPreview'
import { useScopedModels } from '@/components/models/ScopedModelSelect'
import VibeLabLibrary from '@/components/coding/VibeLabLibrary'
import { CodingCollaboratorsDialog, CodingInviteDialog } from '@/components/coding/CodingCollaboratorsDialog'
import { ProposeChangesDialog, PullRequestsPanel } from '@/components/coding/CodingPullRequests'
import { CodingToolbarMenu } from '@/components/coding/CodingToolbarMenu'
import { CodingTeamAvatars, type TeamMember } from '@/components/coding/CodingTeamAvatars'
import { PLATFORM_REALTIME_EVENT } from '@/lib/realtimeEvents'
import StyleDirectionPicker, { type StyleOption } from '@/components/coding/StyleDirectionPicker'
import MlModelPicker, { ML_MODELS_PATH, buildMlModelsMarkdown } from '@/components/coding/MlModelPicker'
import { buildMlStub, mlModelIdsFrom, type MlRuntimeModel } from '@/lib/mlRuntimeStub'
import { mlLabApi, voiceCallsApi, type MLLabProjectSummary, type ShareTarget } from '@/lib/api'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/design/primitives/Dialog'
import { SegmentedControl } from '@/design/primitives/SegmentedControl'
import PlatformStudentPreview from '@/components/coding/PlatformStudentPreview'
import { compactImage } from '@/components/coding/VibePlatformFrame'
import { useMobile } from '@/hooks/useMobile'
import { useAuthStore } from '@/stores/auth'
import { TEACHER_PROFILE_KEY, type TeacherProfileData } from '@/hooks/useTeacherProfile'
import { useQueryClient } from '@tanstack/react-query'
import { tl } from '@/i18n/tl'
import { takeHandoff } from '@/lib/platformHandoff'

// Compact markdown renderer for the agent's reasoning (headings, lists, bold, inline code).
// `dark` renders light text in a Courier monospace face for the live generation console.
function ReasoningMarkdown({ children, dark = false }: { children: string; dark?: boolean }) {
  return (
    <div
      className={`prose prose-sm max-w-none text-sm leading-relaxed [&_code]:rounded [&_code]:px-1 [&_h1]:mb-1 [&_h1]:mt-2 [&_h1]:text-base [&_h2]:mb-1 [&_h2]:mt-2 [&_h2]:text-base [&_h3]:mb-1 [&_h3]:mt-1.5 [&_h3]:text-sm [&_li]:my-0.5 [&_ol]:my-1 [&_ol]:pl-4 [&_p]:my-1 [&_strong]:font-semibold [&_ul]:my-1 [&_ul]:pl-4 ${
        dark
          ? 'prose-invert font-code [&_code]:bg-white/10'
          : 'prose-slate [&_code]:bg-black/5'
      }`}
    >
      <ReactMarkdown remarkPlugins={[remarkGfm]}>{children}</ReactMarkdown>
    </div>
  )
}

type CodingProject = {
  id: string
  title: string
  slug: string
  template_key: string
  status: string
  visibility: string
  owner_display_name?: string | null
  owner_kind?: string | null
  is_owned_by_current_user?: boolean
  my_role?: string | null
  collaborator_count?: number
  main_project_id?: string | null
  open_pr_count?: number
  current_version_id?: string | null
  thumbnail?: string | null
  created_at: string
  updated_at: string
}

type CodingMessage = {
  id: string
  actor_type: string
  agent_name?: string | null
  role: string
  content: string
  metadata_json?: Record<string, unknown>
  created_at: string
}

type CodingVersion = {
  artifact_manifest_json?: { validation?: VibeValidation }
  id: string
  version_number: number
  source_manifest_json?: {
    files?: GeneratedFile[]
    summary?: string
    collaboration?: {
      source_project_id?: string
      source_version_id?: string
      creator_student_id?: string | null
      forked_by_student_id?: string
    }
  }
  build_status: string
  review_status: string
  created_at: string
}

type CodingProjectDetail = CodingProject & {
  messages: CodingMessage[]
  versions: CodingVersion[]
}

type GeneratedFile = {
  path: string
  content: string
  language?: string
}

type CodingCommit = {
  id: string
  content: string
  status: string
  contributor_name: string
  files: GeneratedFile[]
  summary?: {
    total_lines?: number
    added?: number
    modified?: number
    removed?: number
  }
  created_at: string
}

type UpstreamStatus = {
  is_fork: boolean
  update_available: boolean
  source_project_id?: string
  source_title?: string
  source_version_id?: string
  source_version_number?: number
  known_source_version_id?: string
  file_count?: number
  total_lines?: number
  summary?: string
  source_missing?: boolean
}

type PreviewApiRequest = {
  source?: 'golinelli-coding-preview'
  id?: string
  action?: 'chat' | 'chatStream' | 'json' | 'vision' | 'places' | 'me' | 'sharedGet' | 'sharedSet' | 'sharedAppend' | 'captureResult' | 'mediaStatus' | 'mlStatus' | 'generateImage' | 'saveData' | 'loadData' | 'deleteData' | 'askAgent' | 'openExternalLink' | 'reportError' | 'platformPreview' | 'teacherbotPreview'
  payload?: Record<string, unknown>
}

type InterviewTurn = { role: 'user' | 'assistant'; content: string; suggestions?: string[]; kind?: 'question' | 'confirm' | 'style'; styleOptions?: StyleOption[] }
const BUILD_PLAN_DATA_KEY = '_golinelli_build_plan'
type BuildMilestone = { title: string; goal: string; features: string[] }
type BuildPlan = { projectId: string; milestones: BuildMilestone[]; next: number }
// Ideas longer than this are always analysed into spec.md + milestones instead of fed raw to codegen.
const SPEC_PROMPT_THRESHOLD = 700
const CODING_TUTORIAL_STORAGE_KEY = 'coding_lab_tutorial_seen_v1'
const MOBILE_PAGE_CONSTRAINT = `VINCOLI MOBILE OBBLIGATORI:
- genera esclusivamente una pagina pensata per smartphone (viewport di riferimento 390px);
- usa un layout a colonna singola, controlli touch e testi leggibili senza zoom;
- la pagina deve crescere in altezza e consentire sempre lo scroll verticale;
- non creare varianti desktop, sidebar desktop o layout a larghezza fissa.`

function interviewAnswersText(turns: InterviewTurn[]) {
  return turns
    .filter((turn) => turn.content.trim())
    .map((turn) => `- **${turn.role === 'assistant' ? (turn.kind === 'confirm' ? 'Piano concordato' : 'Domanda') : 'Risposta'}:** ${turn.content.replace(/\s+/g, ' ').trim().slice(0, 700)}`)
    .join('\n')
}

function composeDescription(title: string, prompt: string, answersText: string) {
  const spec = answersText ? `\n## Specifiche dal colloquio\n${answersText}\n` : ''
  return `# ${title || 'Progetto'}\n\n## Istruzioni di progetto\n${prompt || 'Descrivi qui obiettivo e regole del progetto.'}\n${spec}\n## Richieste\n`
}

function DeepSeekDisclaimer({ consent, onAccept, className = '' }: {
  consent: { source_url: string; accept_label: string }
  onAccept: () => void
  className?: string
}) {
  return (
    <div className={`rounded-2xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 ${className}`}>
      <p className="mb-2 leading-snug">
        {tl("Stai usando un modello")} <strong>DeepSeek</strong>{tl(": i tuoi messaggi vengono inviati ai server di DeepSeek per generare il codice.")}{' '}
        <a href={consent.source_url} target="_blank" rel="noreferrer" className="font-semibold underline">{tl("Leggi l'informativa privacy di DeepSeek")}</a>.
      </p>
      <button
        type="button"
        onClick={onAccept}
        className="rounded-full bg-amber-600 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-amber-700"
      >
        {consent.accept_label}
      </button>
    </div>
  )
}

export default function StudentCodingLabModule({ sessionId, sharedProject, isTeacher = false }: { sessionId: string; sharedProject?: { projectId: string; nonce: number } | null; isTeacher?: boolean }) {
  const { isMobile } = useMobile()
  const navigate = useNavigate()
  const [projects, setProjects] = useState<CodingProject[]>([])
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null)
  // Kept in sync below so the message-bridge handler (mounted once, deps []) always reads the
  // currently active project instead of a stale closure value.
  const selectedProjectIdRef = useRef<string | null>(null)
  useEffect(() => { selectedProjectIdRef.current = selectedProjectId }, [selectedProjectId])
  // Server-side job of the generation currently shown (it keeps running if the page is left).
  const generationJobIdRef = useRef<string | null>(null)
  const [projectDetail, setProjectDetail] = useState<CodingProjectDetail | null>(null)
  const [title, setTitle] = useState('')
  const [prompt, setPrompt] = useState('')
  const [platformMode, setPlatformMode] = useState(false)
  const platformPreview = useRef({ records: new Map<string, PlatformRecord[]>(), assets: new Map<string, File>() })
  useEffect(() => { platformPreview.current = { records: new Map(), assets: new Map() } }, [selectedProjectId])
  // Draft preview: one teacher conversation per embedded teacherbot.
  const previewBotConversations = useRef(new Map<string, string>())
  const [message, setMessage] = useState('')
  // Screenshots (data URLs) and documents (extracted text) attached to the next chat request.
  const [attachedImages, setAttachedImages] = useState<string[]>([])
  const [attachedDocs, setAttachedDocs] = useState<VibeDocument[]>([])
  const [attaching, setAttaching] = useState(false)
  const attachInputRef = useRef<HTMLInputElement>(null)
  const [projectDocuments, setProjectDocuments] = useState<VibeDocument[]>([])
  const [projectImages, setProjectImages] = useState<VibeProjectImage[]>([])
  const [readingProjectFiles, setReadingProjectFiles] = useState(false)
  const projectFilesInput = useRef<HTMLInputElement>(null)
  const projectAttachmentRun = useRef<{ active: boolean }>({ active: false })
  const [files, setFiles] = useState<GeneratedFile[]>([])
  const queryClient = useQueryClient()
  // Identity exposed to generated apps through GolinelliAI.me(): display name + role only. Read from
  // what the app already knows (teacher profile cache / student session) — never an extra request.
  const bridgeIdentity = (): { name: string; role: 'student' | 'teacher' } => {
    if (!isTeacher) return { name: useAuthStore.getState().studentSession?.nickname || tl("Studente"), role: 'student' }
    const profile = queryClient.getQueryData<TeacherProfileData>(TEACHER_PROFILE_KEY)
    const fullName = [profile?.firstName, profile?.lastName].filter(Boolean).join(' ')
    return { name: fullName || useAuthStore.getState().user?.email?.split('@')[0] || tl("Docente"), role: 'teacher' }
  }
  const bridgeIdentityRef = useRef(bridgeIdentity)
  bridgeIdentityRef.current = bridgeIdentity
  // Latest files for async flows (observe→fix timers) that outlive the render that started them.
  const filesRef = useRef<GeneratedFile[]>([])
  filesRef.current = files
  const [selectedPath, setSelectedPath] = useState('index.html')
  const [loading, setLoading] = useState(true)
  const [creating, setCreating] = useState(false)
  const [generating, setGenerating] = useState(false)
  const [sending, setSending] = useState(false)
  const [draftDirty, setDraftDirty] = useState(false)
  const [draftSaving, setDraftSaving] = useState(false)
  const [draftSavedAt, setDraftSavedAt] = useState<Date | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [projectListSearch, setProjectListSearch] = useState('')
  const [promptPanelOpen, setPromptPanelOpen] = useState(true)
  const [mobilePane, setMobilePane] = useState<'prompt' | 'workbench'>('prompt')
  const [activeWorkbench, setActiveWorkbench] = useState<'code' | 'preview'>('preview')
  const [previewFullscreen, setPreviewFullscreen] = useState(false)
  const [previewDevice, setPreviewDevice] = useState<'desktop' | 'mobile'>(() => isMobile ? 'mobile' : 'desktop')
  const [previewLoading, setPreviewLoading] = useState(false)
  const [createPanelOpen, setCreatePanelOpen] = useState(false)
  const [publishing, setPublishing] = useState(false)
  const [downloadingZip, setDownloadingZip] = useState(false)
  const [shareUrl, setShareUrl] = useState<string | null>(null)
  const [collaboratorsOpen, setCollaboratorsOpen] = useState(false)
  const [proposeOpen, setProposeOpen] = useState(false)
  const [proposalsOpen, setProposalsOpen] = useState(false)
  const [team, setTeam] = useState<TeamMember[]>([])
  const [inviteProject, setInviteProject] = useState<CodingProject | null>(null)
  const [inviteBusy, setInviteBusy] = useState(false)
  const [pendingCommits, setPendingCommits] = useState<CodingCommit[]>([])
  const [previewingCommitId, setPreviewingCommitId] = useState<string | null>(null)
  const [previewingVersionId, setPreviewingVersionId] = useState<string | null>(null)
  const [upstreamStatus, setUpstreamStatus] = useState<UpstreamStatus | null>(null)
  // Static (non-React) previews now render through Sandpack (CodingSandpackPreview), which owns
  // its own iframe/origin and doesn't need the old srcDoc self-navigation remount guard.
  const [previewNonce] = useState(0)
  const [fullscreenNonce, setFullscreenNonce] = useState(0)
  const previewLoads = useRef(0)
  const previewResets = useRef(0)
  const fullscreenLoads = useRef(0)
  const fullscreenResets = useRef(0)
  const previewLoadingTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const detailLoadSeq = useRef(0)
  const [chatTurns, setChatTurns] = useState<InterviewTurn[] | null>(null)
  const [chatInput, setChatInput] = useState('')
  const [chatStep, setChatStep] = useState({ n: 1, max: 5 })
  const [specBusy, setSpecBusy] = useState(false)
  const [buildPlan, setBuildPlan] = useState<BuildPlan | null>(null)
  const [interviewing, setInterviewing] = useState(false)
  const applyingSubjectiveStateRef = useRef(false)

  // Agentic hand-off from the chat: the new-project form opens with the brief already written.
  // Kept in a ref and applied after the mount-time reset (`startNewProject`), which would otherwise wipe it.
  const handoffRef = useRef<ReturnType<typeof takeHandoff>>(null)
  if (handoffRef.current === null && !(handoffRef as any).taken) {
    handoffRef.current = takeHandoff(['vibe_lab'])
    ;(handoffRef as any).taken = true
  }
  const applyHandoff = () => {
    const handoff = handoffRef.current
    if (!handoff) return
    setPrompt(handoff.brief)
    if (handoff.title) setTitle(handoff.title)
    setPromptPanelOpen(true)
    setMobilePane('prompt')
    setSelectedProjectId(null)
    setCreatePanelOpen(true)
    window.setTimeout(() => { handoffRef.current = null }, 3000)
  }

  useEffect(() => {
    const applySyncedDraft = (state: { module_key?: string | null; context?: Record<string, unknown> } | null | undefined) => {
      if (state?.module_key !== 'coding') return
      const hasSyncedValue = typeof state.context?.title === 'string'
        || typeof state.context?.prompt === 'string'
        || typeof state.context?.message === 'string'
        || typeof state.context?.selectedProjectId === 'string'
        || state.context?.selectedProjectId === null
        || typeof state.context?.selectedPath === 'string'
        || state.context?.activeWorkbench === 'code'
        || state.context?.activeWorkbench === 'preview'
      if (!hasSyncedValue) return
      applyingSubjectiveStateRef.current = true
      if (typeof state.context?.title === 'string') setTitle(state.context.title)
      if (typeof state.context?.prompt === 'string') setPrompt(state.context.prompt)
      if (typeof state.context?.message === 'string') setMessage(state.context.message)
      if (typeof state.context?.selectedProjectId === 'string' || state.context?.selectedProjectId === null) {
        setSelectedProjectId(state.context.selectedProjectId as string | null)
      }
      if (typeof state.context?.selectedPath === 'string') setSelectedPath(state.context.selectedPath)
      if (state.context?.activeWorkbench === 'code' || state.context?.activeWorkbench === 'preview') {
        setActiveWorkbench(state.context.activeWorkbench)
      }
    }
    const handleSync = (event: Event) => applySyncedDraft((event as CustomEvent).detail)
    applySyncedDraft((window as any).__golinelliSubjectiveState)
    window.addEventListener('student-subjective-sync', handleSync)
    return () => window.removeEventListener('student-subjective-sync', handleSync)
  }, [])

  useEffect(() => {
    if (applyingSubjectiveStateRef.current) {
      applyingSubjectiveStateRef.current = false
      return
    }
    const timer = window.setTimeout(() => {
      window.dispatchEvent(new CustomEvent('student-subjective-state', {
        detail: {
          module_key: 'coding',
          context: { title, prompt, message, selectedProjectId, selectedPath, activeWorkbench },
        },
      }))
    }, 120)
    return () => window.clearTimeout(timer)
  }, [activeWorkbench, message, prompt, selectedPath, selectedProjectId, title])
  // Agentic observe→fix loop: after every generation the running app is watched for a few seconds;
  // real compile/runtime/console errors go back to the agent as a patch-only fix turn, until the app
  // runs clean or the budget is spent (so a stubborn error can't loop forever / burn credits).
  const [autoFixing, setAutoFixing] = useState(false)
  const [verifyState, setVerifyState] = useState<'idle' | 'observing' | 'clean' | 'failed' | 'unverified'>('idle')
  const [validation, setValidation] = useState<VibeValidation | null>(null)
  const verificationRef = useRef<{ projectId: string; versionId: string; hash: string } | null>(null)
  const generationNeedsReview = useRef(false)
  const [verifyErrors, setVerifyErrors] = useState<SandpackRuntimeError[]>([])
  const autoFixAttempts = useRef(0)
  // Blocking errors must always get resolved: generous budget, escalating strategy server-side (full rewrites, stronger model).
  const MAX_AUTO_FIX = 3
  const lastFixErrorsRef = useRef<SandpackRuntimeError[]>([])
  const pitfallTriesRef = useRef<Map<string, number>>(new Map())
  const budgetProjectRef = useRef<string | null>(null)
  const observeRef = useRef<{ errors: Map<string, SandpackRuntimeError>; timer: number | null; ready: boolean; snapshot: string; target: { projectId: string; versionId: string; hash: string } | null } | null>(null)
  const generationAbortRef = useRef<AbortController | null>(null)
  // Visual review: screenshot of the running app → vision model → one-click polish turn.
  const previewFrameRef = useRef<HTMLDivElement>(null)
  const captureWaitersRef = useRef(new Map<string, (result: { ok?: boolean; image?: string; error?: string }) => void>())
  const [visualReview, setVisualReview] = useState<{ status: 'reviewing' | 'done' | 'error'; score?: number | null; summary?: string; issues?: { severity: string; area: string; problem: string; fix: string }[]; error?: string } | null>(null)
  const [publication, setPublication] = useState<{ url: string } | null>(null)
  const [platformSessions, setPlatformSessions] = useState<ShareTarget[] | null>(null)
  // Published managed platform of the open project: shows the «Gestisci» back-end button in the toolbar.
  const [platformPublished, setPlatformPublished] = useState(false)
  // The code changed after the last publication: students and the Gestisci panel still run the old version.
  const [platformOutdated, setPlatformOutdated] = useState(false)
  // Id of the published platform: its preview is the real student app run as the «Studente di test».
  const [platformId, setPlatformId] = useState<string | null>(null)
  // Bumped after every publication so the student preview reloads the newest published version.
  const [studentPreviewNonce, setStudentPreviewNonce] = useState(0)
  // Camera/microphone state reported by the running app: the real browser prompt appears next to the
  // address bar, far from the preview, so the page explains it (and how to undo a refusal).
  const [mediaStatus, setMediaStatus] = useState<{ kind: string; state: string; error: string } | null>(null)
  const [mediaReloadNonce, setMediaReloadNonce] = useState(0)
  const [hostMediaBlocked, setHostMediaBlocked] = useState(false)
  const [visionError, setVisionError] = useState<{ context: string; error: string } | null>(null)
  // The browser's camera/mic prompt is far more reliable when raised by the top-level page than from inside
  // the cross-origin preview iframe (mobile Safari/Chrome often refuse or silently drop the iframe's one).
  // Granting it here also covers the iframe, which inherits the permission through `allow="camera; microphone"`.
  const requestHostMedia = async () => {
    const kind = mediaStatus?.kind || 'camera'
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: kind !== 'microphone', audio: kind !== 'camera' })
      stream.getTracks().forEach((track) => track.stop())
      setHostMediaBlocked(false)
      setMediaStatus(null)
      setMediaReloadNonce((value) => value + 1)
      setFullscreenNonce((value) => value + 1)
    } catch (err: any) {
      if (err?.name === 'NotAllowedError' || err?.name === 'SecurityError') setHostMediaBlocked(true)
      else setMediaStatus((prev) => prev ? { ...prev, state: 'error', error: String(err?.name || 'Error') } : prev)
    }
  }
  const activeWorkbenchRef = useRef<string>('preview')
  const [generationMode, setGenerationMode] = useState<'build' | 'fix' | 'refine'>('build')
  const [refineOpen, setRefineOpen] = useState(false)
  const [diffView, setDiffView] = useState<{ path: string; oldContent: string; newContent: string } | null>(null)
  const openPreviewFullscreen = () => {
    fullscreenLoads.current = 0
    fullscreenResets.current = 0
    setFullscreenNonce((value) => value + 1)
    setPreviewFullscreen(true)
    // Real browser fullscreen where it exists (Android/desktop); iOS Safari has none, the overlay covers the page.
    if (isMobile) {
      try { void document.documentElement.requestFullscreen?.({ navigationUI: 'hide' } as FullscreenOptions)?.catch?.(() => {}) } catch { /* unsupported */ }
    }
  }
  const closePreviewFullscreen = () => {
    setPreviewFullscreen(false)
    try { if (document.fullscreenElement) void document.exitFullscreen() } catch { /* already out */ }
  }
  useEffect(() => {
    if (!previewFullscreen) return
    // System back gesture / ESC leaves browser fullscreen: close the overlay too.
    const onChange = () => { if (!document.fullscreenElement) setPreviewFullscreen(false) }
    document.addEventListener('fullscreenchange', onChange)
    return () => document.removeEventListener('fullscreenchange', onChange)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewFullscreen])
  const { data: scopedModels } = useScopedModels(isTeacher ? 'vibelab' : 'vibelab_students')
  const [consents, setConsents] = useState<Array<{ key: string; title: string; version: string; source_url: string; accept_label: string; accepted: boolean }>>([])
  useEffect(() => {
    if (isTeacher) return
    studentApi.listConsents().then((res) => setConsents(res.data)).catch(() => {})
  }, [isTeacher])
  const deepSeekConsent = consents.find((item) => item.key === 'deepseek_privacy')
  const showDeepSeekDisclaimer = !isTeacher && (scopedModels?.default_provider === 'deepseek' || scopedModels?.models?.some(m => m.provider === 'deepseek')) && !!deepSeekConsent && !deepSeekConsent.accepted
  const acceptDeepSeekConsent = async () => {
    try {
      await studentApi.acceptConsent('deepseek_privacy')
      setConsents((prev) => prev.map((item) => item.key === 'deepseek_privacy' ? { ...item, accepted: true } : item))
    } catch { /* the disclaimer stays visible and can be retried */ }
  }
  const constrainGenerationPrompt = useCallback((value: string) => {
    if (!isMobile || value.includes('VINCOLI MOBILE OBBLIGATORI:')) return value
    return `${value.trim()}\n\n${MOBILE_PAGE_CONSTRAINT}`
  }, [isMobile])

  useEffect(() => {
    if (isMobile) setPreviewDevice('mobile')
  }, [isMobile])
  // Live generation feedback (streamed): reasoning chain, planned files, and per-file progress.
  const [liveReasoning, setLiveReasoning] = useState('')
  const [livePlan, setLivePlan] = useState<{ path: string; purpose: string }[]>([])
  const [liveFiles, setLiveFiles] = useState<LiveFile[]>([])
  // Text of the files while the writer agents produce them: the code inspector shows them live.
  const [liveContents, setLiveContents] = useState<Record<string, string>>({})
  const [liveThinking, setLiveThinking] = useState('')
  const [liveQuality, setLiveQuality] = useState<LiveQuality | null>(null)
  const [liveSelectedPath, setLiveSelectedPath] = useState<string | null>(null)
  const liveFollowRef = useRef(true)
  // Files being written right now: with several writer agents the status line must say so.
  const writingPaths = useRef<Set<string>>(new Set())
  const writingStatus = (single: string) => writingPaths.current.size > 1
    ? tl("{0} agenti scrivono {0} file in parallelo…", writingPaths.current.size)
    : single
  const [liveStatus, setLiveStatus] = useState('')
  const [showDesignStudio, setShowDesignStudio] = useState(false)
  const [designNotice, setDesignNotice] = useState<string | null>(null)
  const [imageJobStatus, setImageJobStatus] = useState<{ status: 'generating' | 'optimizing' | 'ready' | 'error'; message: string } | null>(null)
  const [showTutorial, setShowTutorial] = useState(false)
  const conversationEndRef = useRef<HTMLDivElement>(null)
  const draftSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const draftRevision = useRef(0)

  const markDraftDirty = () => {
    draftRevision.current += 1
    setDraftDirty(true)
  }



  useEffect(() => {
    if (localStorage.getItem(CODING_TUTORIAL_STORAGE_KEY) !== 'seen') {
      setShowTutorial(true)
    }
  }, [])

  const closeTutorial = () => {
    localStorage.setItem(CODING_TUTORIAL_STORAGE_KEY, 'seen')
    setShowTutorial(false)
  }

  const selectedProject = useMemo(
    () => projects.find((project) => project.id === selectedProjectId) ?? null,
    [projects, selectedProjectId],
  )
  const [versionsOpen, setVersionsOpen] = useState(false)
  const liveCodeActive = generating && Object.keys(liveContents).length > 0
  const inspectorFiles = useMemo(() => {
    if (!liveCodeActive) return files
    const merged = files.map((file) => liveContents[file.path] !== undefined ? { ...file, content: liveContents[file.path] } : file)
    for (const [path, content] of Object.entries(liveContents)) {
      if (!merged.some((file) => file.path === path)) merged.push({ path, content })
    }
    return merged
  }, [files, liveContents, liveCodeActive])
  const inLibrary = !selectedProjectId && !createPanelOpen
  const selectedFile = liveCodeActive
    ? (inspectorFiles.find((file) => file.path === liveSelectedPath) ?? inspectorFiles.find((file) => file.path === selectedPath) ?? inspectorFiles[0] ?? null)
    : (files.find((file) => file.path === selectedPath) ?? files[0] ?? null)
  const selectedFileIsGeneratedDescription = selectedFile?.path === 'description.md'
  const isReactPreview = useMemo(() => isReactProject(files), [files])
  activeWorkbenchRef.current = activeWorkbench
  // ML Lab models attached to this project (ml-models.md lists their ids); fetched once per set of ids.
  const [mlModels, setMlModels] = useState<MlRuntimeModel[]>([])
  const [mlPickerOpen, setMlPickerOpen] = useState(false)
  const mlIdsKey = mlModelIdsFrom(files.find((file) => file.path === ML_MODELS_PATH)?.content).join(',')
  useEffect(() => {
    const ids = mlIdsKey ? mlIdsKey.split(',') : []
    if (ids.length === 0) { setMlModels([]); return }
    let cancelled = false
    Promise.all(ids.map((id) => mlLabApi.runtimeModel(id).then((response) => response.data as MlRuntimeModel).catch(() => null)))
      .then((loaded) => { if (!cancelled) setMlModels(loaded.filter((model): model is MlRuntimeModel => Boolean(model))) })
    return () => { cancelled = true }
  }, [mlIdsKey])
  const previewHtml = useMemo(() => (isReactPreview ? '' : buildPreviewHtml(files, { enableInspector: true, mlModels })), [files, isReactPreview, mlModels])
  const fullscreenPreviewHtml = useMemo(() => (isReactPreview ? '' : buildPreviewHtml(files, { enableInspector: false, mlModels })), [files, isReactPreview, mlModels])
  const hasPreview = isReactPreview ? files.length > 0 : Boolean(previewHtml)
  const latestVersion = useMemo(() => [...(projectDetail?.versions || [])].sort((a, b) => b.version_number - a.version_number)[0], [projectDetail])
  const sortedVersions = useMemo(() => [...(projectDetail?.versions || [])].sort((a, b) => b.version_number - a.version_number), [projectDetail])
  const isFork = selectedProject?.status === 'fork' || Boolean(latestVersion?.source_manifest_json?.collaboration?.source_project_id)
  const filesSignature = useMemo(
    () => files.map((file) => `${file.path}:${file.content.length}:${file.content.charCodeAt(0) || 0}:${file.content.charCodeAt(file.content.length - 1) || 0}`).join('|'),
    [files],
  )
  const previewKey = `${selectedProjectId || 'new'}:${latestVersion?.id || selectedProject?.current_version_id || 'draft'}:${previewingCommitId || ''}:${previewingVersionId || ''}:${filesSignature}`
  // Identity key for the live Sandpack bundler: deliberately excludes filesSignature. Sandpack already
  // applies file-content changes reactively (see CodingSandpackPreview's `files` prop + recompileMode:
  // 'delayed'), so keying on content would force a full bundler/iframe remount on every keystroke —
  // wiping in-memory state and any data the generated app persisted. Only remount for a genuinely
  // different project/version/commit.
  const previewIdentityKey = `${selectedProjectId || 'new'}:${latestVersion?.id || selectedProject?.current_version_id || 'draft'}:${previewingCommitId || ''}:${previewingVersionId || ''}`

  useEffect(() => {
    if (draftDirty) { verificationRef.current = null; setValidation(null); cancelObservation(); setVerifyState('idle') }
  }, [draftDirty])

  // New preview content (or forced remount) resets the per-mount load counters.
  useEffect(() => { previewLoads.current = 0 }, [previewNonce])
  useEffect(() => { previewLoads.current = 0; previewResets.current = 0 }, [previewHtml])
  useEffect(() => {
    previewLoads.current = 0
    previewResets.current = 0
    fullscreenLoads.current = 0
    fullscreenResets.current = 0
  }, [previewKey])
  useEffect(() => { fullscreenLoads.current = 0 }, [fullscreenNonce])
  useEffect(() => { fullscreenLoads.current = 0; fullscreenResets.current = 0 }, [fullscreenPreviewHtml])
  useEffect(() => {
    if (previewLoadingTimer.current) clearTimeout(previewLoadingTimer.current)
    if (activeWorkbench !== 'preview' || !hasPreview) {
      setPreviewLoading(false)
      return
    }
    setPreviewLoading(true)
    previewLoadingTimer.current = setTimeout(() => setPreviewLoading(false), isReactPreview ? 4500 : 1800)
    return () => {
      if (previewLoadingTimer.current) clearTimeout(previewLoadingTimer.current)
    }
  }, [activeWorkbench, files, hasPreview, isReactPreview, previewNonce])


  const startNewProject = () => {
    detailLoadSeq.current += 1
    projectAttachmentRun.current = { active: false }
    setReadingProjectFiles(false)
    setProjectDocuments([])
    setProjectImages([])
    setSelectedProjectId(null)
    setProjectDetail(null)
    setFiles([])
    setSelectedPath('')
    setMessage('')
    setTitle('')
    setPrompt('')
    setPlatformMode(false)
    setCreatePanelOpen(true)
    setPromptPanelOpen(true)
    setActiveWorkbench('code')
    setShareUrl(null)
    setPendingCommits([])
    setPreviewingCommitId(null)
    setPreviewingVersionId(null)
    setUpstreamStatus(null)
    setChatTurns(null)
    setChatInput('')
    setBuildPlan(null)
    setDraftDirty(false)
    setDraftSaving(false)
    setDraftSavedAt(null)
  }

  // Back to the library: from the editor (saving the draft first) or from the new-project panel.
  const goToLibrary = async () => {
    if (selectedProjectId) await handleStartNewProject(true)
    else { startNewProject(); setCreatePanelOpen(false) }
  }

  const handleStartNewProject = async (toLibrary = false) => {
    if (!selectedProjectId || creating || generating || draftSaving) return
    if (draftDirty && files.length > 0 && !previewingCommitId && !previewingVersionId) {
      if (draftSaveTimer.current) clearTimeout(draftSaveTimer.current)
      setDraftSaving(true)
      try {
        const projectId = selectedProjectId
        const collaboration = latestVersion?.source_manifest_json?.collaboration
        const response = await codingApi.saveDraft(projectId, {
          parent_version_id: selectedProject?.current_version_id || null,
          source_manifest_json: {
            files,
            summary: tl("Bozza salvata prima di creare un nuovo progetto."),
            ...(collaboration ? { collaboration } : {}),
          },
          artifact_manifest_json: {},
          build_status: 'ready',
          review_status: 'pending',
        })
        const versionId = response.data?.id
        const now = new Date().toISOString()
        setProjects((prev) => prev.map((project) => (
          project.id === projectId
            ? { ...project, current_version_id: versionId || project.current_version_id, updated_at: now }
            : project
        )))
      } catch (err: any) {
        setError(err?.response?.data?.detail || tl("Salvataggio del progetto non riuscito. Riprova prima di crearne uno nuovo."))
        return
      } finally {
        setDraftSaving(false)
      }
    }
    startNewProject()
    if (toLibrary) setCreatePanelOpen(false)
  }

  const teamProjectId = selectedProject?.main_project_id || selectedProject?.id || null
  const loadTeam = useCallback(async (projectId: string | null) => {
    if (!projectId) { setTeam([]); return }
    try {
      const response = await codingApi.getTeam(projectId)
      const data = response.data as { owner: { id: string; name: string; role: 'teacher' | 'student' }; members: { id: string; name: string; status: string; role: 'student' }[] }
      setTeam([
        { id: data.owner.id, name: data.owner.name, role: data.owner.role, owner: true },
        ...data.members.map((member) => ({ id: member.id, name: member.name, role: member.role, pending: member.status !== 'active' })),
      ])
    } catch {
      setTeam([])
    }
  }, [])
  useEffect(() => { void loadTeam(selectedProject ? teamProjectId : null) }, [teamProjectId, selectedProject?.id, selectedProject?.collaborator_count, loadTeam])

  // Live: invitations answered, proposals sent/decided -> refresh counters, avatars and the list quietly.
  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ type?: string; payload?: Record<string, any> }>).detail
      if (!detail?.type || !['coding_pr_opened', 'coding_pr_updated', 'coding_collaborator_update'].includes(detail.type)) return
      codingApi.listProjects(sessionId).then((response) => setProjects(response.data as CodingProject[])).catch(() => { /* noop */ })
      void loadTeam(teamProjectId)
      const who = detail.payload?.from || detail.payload?.student
      if (detail.type === 'coding_pr_opened') setShareUrl(tl("{0} ha inviato una proposta per «{1}»", who || '', detail.payload?.project_title || ''))
    }
    window.addEventListener(PLATFORM_REALTIME_EVENT, handler)
    return () => window.removeEventListener(PLATFORM_REALTIME_EVENT, handler)
  }, [sessionId, teamProjectId, loadTeam])

  const loadProjects = async () => {
    setError(null)
    setLoading(true)
    try {
      const response = await codingApi.listProjects(sessionId)
      const nextProjects = response.data as CodingProject[]
      const urlProjectId = new URLSearchParams(window.location.search).get('project')
      setProjects(nextProjects)
      if (urlProjectId) {
        setSelectedProjectId(urlProjectId)
        setCreatePanelOpen(false)
        setActiveWorkbench('preview')
      } else if (selectedProjectId && !nextProjects.some((project) => project.id === selectedProjectId)) {
        startNewProject()
      }
    } catch (err: any) {
      setError(err?.response?.data?.detail || tl("Impossibile caricare i progetti."))
    } finally {
      setLoading(false)
    }
  }

  const loadProjectDetail = async (projectId: string) => {
    const seq = ++detailLoadSeq.current
    if (budgetProjectRef.current !== projectId) {
      // Opening a different project: it gets its own fix budget and observation.
      budgetProjectRef.current = projectId
      autoFixAttempts.current = 0
      pitfallTriesRef.current.clear()
      cancelObservation()
    }
    setError(null)
    setProjectDetail(null)
    setFiles([])
    setSelectedPath('index.html')
    setPreviewingCommitId(null)
    setPreviewingVersionId(null)
    try {
      const [response, planResponse] = await Promise.all([
        codingApi.getProject(projectId),
        codingApi.getProjectData(projectId, BUILD_PLAN_DATA_KEY).catch(() => null),
      ])
      if (seq !== detailLoadSeq.current) return
      const savedPlan = planResponse?.data?.value ?? planResponse?.data
      if (savedPlan && Array.isArray(savedPlan.milestones) && savedPlan.milestones.length && Number(savedPlan.next) < savedPlan.milestones.length) {
        setBuildPlan({ projectId, milestones: savedPlan.milestones as BuildMilestone[], next: Number(savedPlan.next) || 0 })
      } else if (!generationAbortRef.current) {
        setBuildPlan((prev) => (prev && prev.projectId === projectId ? null : prev))
      }
      const detail = response.data as CodingProjectDetail
      setProjectDetail(detail)
      const current = detail.versions.find(v => v.id === detail.current_version_id) || [...detail.versions].sort((a, b) => b.version_number - a.version_number)[0]
      const verdict = current?.artifact_manifest_json?.validation
      setValidation(verdict || null)
      verificationRef.current = verdict ? { projectId, versionId: current.id, hash: verdict.source_hash } : null
      const latestFiles = [...(detail.versions || [])]
        .sort((a, b) => b.version_number - a.version_number)
        .find((version) => version.source_manifest_json?.files?.length)
        ?.source_manifest_json?.files
      if (latestFiles?.length) {
        setFiles(latestFiles)
        filesRef.current = latestFiles
        setSelectedPath(latestFiles.some((file) => file.path === selectedPath) ? selectedPath : latestFiles[0].path)
      } else {
        setFiles([])
      }
      setDraftDirty(false)
      setDraftSaving(false)
      setDraftSavedAt(null)
      setPreviewingCommitId(null)
      setPreviewingVersionId(null)
    } catch (err: any) {
      if (seq === detailLoadSeq.current) {
        setError(err?.response?.data?.detail || tl("Impossibile caricare il progetto."))
      }
    }
  }

  const openProjectFromList = async (project: CodingProject) => {
    setCreatePanelOpen(false)
    setShareUrl(null)
    if (project.my_role === 'invited') {
      setInviteProject(project)
      return
    }
    if (!project.is_owned_by_current_user && !project.my_role && project.visibility === 'class_shared' && !isTeacher) {
      setLoading(true)
      setError(null)
      try {
        const response = await codingApi.forkProject(project.id)
        const forked = response.data as CodingProject
        setProjects((prev) => [forked, ...prev.filter((item) => item.id !== forked.id)])
        setSelectedProjectId(forked.id)
        setActiveWorkbench('preview')
        setShareUrl(tl("Copia personale creata dal progetto condiviso."))
      } catch (err: any) {
        setError(err?.response?.data?.detail || tl("Impossibile aprire il progetto condiviso."))
      } finally {
        setLoading(false)
      }
      return
    }
    if (project.id !== selectedProjectId) {
      detailLoadSeq.current += 1
      setProjectDetail(null)
      setFiles([])
      setSelectedPath('index.html')
      setPreviewingCommitId(null)
      setPreviewingVersionId(null)
    }
    setSelectedProjectId(project.id)
    setActiveWorkbench('preview')
  }

  const loadProjectCommits = async (projectId: string) => {
    try {
      const response = await codingApi.listCommits(projectId)
      setPendingCommits((response.data || []) as CodingCommit[])
    } catch {
      setPendingCommits([])
    }
  }

  const loadUpstreamStatus = async (projectId: string) => {
    try {
      const response = await codingApi.getUpstreamStatus(projectId)
      setUpstreamStatus(response.data as UpstreamStatus)
    } catch {
      setUpstreamStatus(null)
    }
  }

  useEffect(() => {
    setProjects([])
    startNewProject()
    // Open on the project library; a platform handoff (below) reopens the new-project panel itself.
    setCreatePanelOpen(false)
    applyHandoff()
    loadProjects()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId])

  useEffect(() => {
    if (!selectedProjectId || generationAbortRef.current) return
    let cancelled = false
    void findActiveJob('vibe_generate', selectedProjectId).then((job) => {
      if (!cancelled && job && selectedProjectIdRef.current === selectedProjectId) void resumeGeneration(selectedProjectId, job.id)
    })
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedProjectId])

  useEffect(() => {
    if (selectedProjectId) {
      loadProjectDetail(selectedProjectId)
      loadProjectCommits(selectedProjectId)
      loadUpstreamStatus(selectedProjectId)
    } else {
      setProjectDetail(null)
      setPendingCommits([])
      setUpstreamStatus(null)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedProjectId])

  useEffect(() => {
    if (!selectedProjectId || isFork) return
    const interval = window.setInterval(() => {
      loadProjectCommits(selectedProjectId)
    }, 8000)
    return () => window.clearInterval(interval)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedProjectId, isFork])

  useEffect(() => {
    if (!selectedProjectId || !isFork) return
    const interval = window.setInterval(() => {
      loadUpstreamStatus(selectedProjectId)
    }, 10000)
    return () => window.clearInterval(interval)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedProjectId, isFork])

  useEffect(() => {
    return () => {
      if (draftSaveTimer.current) clearTimeout(draftSaveTimer.current)
    }
  }, [])

  useEffect(() => {
    if (!draftDirty || !selectedProjectId || files.length === 0 || generating || previewingCommitId || previewingVersionId) return
    if (draftSaveTimer.current) clearTimeout(draftSaveTimer.current)

    const projectId = selectedProjectId
    const filesSnapshot = files
    const revision = draftRevision.current
    const collaboration = latestVersion?.source_manifest_json?.collaboration
    draftSaveTimer.current = setTimeout(async () => {
      setDraftSaving(true)
      try {
        const response = await codingApi.saveDraft(projectId, {
          parent_version_id: selectedProject?.current_version_id || null,
          source_manifest_json: {
            files: filesSnapshot,
            summary: tl("Bozza salvata automaticamente."),
            ...(collaboration ? { collaboration } : {}),
          },
          artifact_manifest_json: {},
          build_status: 'ready',
          review_status: 'pending',
        })
        const versionId = response.data?.id
        const now = new Date()
        setDraftSavedAt(now)
        if (revision === draftRevision.current) {
          setDraftDirty(false)
        }
        if (versionId) {
          setProjects((prev) => prev.map((project) => (
            project.id === projectId
              ? { ...project, current_version_id: versionId, updated_at: now.toISOString() }
              : project
          )))
        }
      } catch (err: any) {
        setError(err?.response?.data?.detail || tl("Salvataggio bozza non riuscito."))
      } finally {
        setDraftSaving(false)
      }
    }, 1200)

    return () => {
      if (draftSaveTimer.current) clearTimeout(draftSaveTimer.current)
    }
  }, [draftDirty, files, selectedProjectId, generating, previewingCommitId, previewingVersionId, selectedProject?.current_version_id, latestVersion?.id])

  useEffect(() => {
    if (!sharedProject?.projectId) return
    let cancelled = false
    const openSharedProject = async () => {
      setError(null)
      setLoading(true)
      try {
        const response = await codingApi.forkProject(sharedProject.projectId)
        if (cancelled) return
        const project = response.data as CodingProject
        setProjects((prev) => [project, ...prev.filter((item) => item.id !== project.id)])
        detailLoadSeq.current += 1
        setProjectDetail(null)
        setFiles([])
        setSelectedPath('index.html')
        setPreviewingCommitId(null)
        setPreviewingVersionId(null)
        setCreatePanelOpen(false)
        setPromptPanelOpen(true)
        setSelectedProjectId(project.id)
        setActiveWorkbench('preview')
        setShareUrl(project.status === 'fork' ? tl("Copia personale creata. Puoi modificarla e inviare un commit al creatore.") : tl("Hai aperto il tuo progetto condiviso."))
      } catch (err: any) {
        if (!cancelled) setError(err?.response?.data?.detail || tl("Impossibile aprire il progetto condiviso."))
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    openSharedProject()
    return () => {
      cancelled = true
    }
  }, [sharedProject?.nonce])

  // Keep the conversation pinned to the latest message as it grows / while generating.
  useEffect(() => {
    conversationEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [projectDetail?.messages.length, generating])

  useEffect(() => {
    const handlePreviewApi = async (event: MessageEvent<PreviewApiRequest>) => {
      const data = event.data
      if (data?.source !== 'golinelli-coding-preview' || !data.id || !data.action) return
      // Only frames embedded in this page (our previews) may drive the bridge: a message from any
      // other window (another tab, an opener, a frame of a frame) is ignored.
      const fromOwnPreview = Array.from(document.querySelectorAll('iframe')).some((frame) => frame.contentWindow === event.source)
      if (!fromOwnPreview) return
      const replyOrigin = event.origin && event.origin !== 'null' ? event.origin : '*'

      const reply = (payload: Record<string, unknown>) => {
        event.source?.postMessage({
          source: 'golinelli-coding-host',
          id: data.id,
          ...payload,
        }, { targetOrigin: replyOrigin })
      }

      if (data.action === 'mediaStatus') {
        const payload = (data.payload || {}) as { kind?: string; state?: string; error?: string }
        setMediaStatus(payload.state === 'granted' ? null : { kind: String(payload.kind || 'camera'), state: String(payload.state || 'error'), error: String(payload.error || '') })
        return
      }

      if (data.action === 'mlStatus') {
        // The vision engine reports its real failure: the generated app often hides it behind a friendly message.
        const payload = (data.payload || {}) as { context?: string; error?: string }
        setVisionError({ context: String(payload.context || ''), error: String(payload.error || '') })
        return
      }

      if (data.action === 'captureResult') {
        captureWaitersRef.current.get(data.id)?.((data.payload || {}) as { ok?: boolean; image?: string; error?: string })
        return
      }

      try {
        if (data.action === 'teacherbotPreview') {
          const payload = data.payload || {}
          const bot = String(payload.bot || '')
          if (!/^[a-f0-9-]{36}$/i.test(bot)) throw new Error(tl('Teacherbot non valido'))
          let result: unknown = null
          if (payload.action === 'info') result = (await api.get(`/teacher/teacherbots/${bot}/chat-info`)).data
          else if (payload.action === 'reset') previewBotConversations.current.delete(bot)
          else {
            const { data: answer } = await api.post(`/teacher/teacherbots/${bot}/chat`, { content: String(payload.content || ''), conversation_id: previewBotConversations.current.get(bot) }, { timeout: 120000 })
            previewBotConversations.current.set(bot, answer.conversation_id)
            result = { response: answer.content }
          }
          reply({ ok: true, result })
          return
        }
        if (data.action === 'platformPreview') {
          const payload = data.payload || {}
          const state = platformPreview.current
          const key = String(payload.collection || '')
          const id = String(payload.id || '')
          const rows = state.records.get(key) ?? []
          let result: unknown = null
          if (payload.action === 'list') {
            const offset = Math.max(0, Number(payload.offset) || 0)
            result = { items: rows.slice(offset, offset + 50), has_more: rows.length > offset + 50 }
          } else if (payload.action === 'save') {
            // Same rule as the published platform: a new record is live unless saved as a draft; edits keep visibility.
            const existing = id ? rows.find((item) => item.id === id) : undefined
            const published = existing ? existing.published : payload.draft !== true
            // Checked against platform.json with the server's rules, so a value the published platform would refuse fails here too.
            const manifest = filesRef.current.find((file) => file.path === 'platform.json')
            let collection: PlatformCollection | undefined
            try { collection = (JSON.parse(manifest?.content || '{}').collections as PlatformCollection[] | undefined)?.find((item) => item.key === key) } catch { throw new Error('[422] platform.json non è JSON valido') }
            if (!collection) throw new Error(`[404] Raccolta non dichiarata in platform.json: ${key}`)
            const values = { ...((payload.values as Record<string, unknown>) ?? {}) }
            validatePlatformValues(collection, values, collection.mode === 'personal')
            for (const field of collection.fields) {
              const value = values[field.key]
              if (field.type === 'json' && typeof value === 'string' && value.trim()) values[field.key] = JSON.parse(value)
            }
            const record: PlatformRecord = { id: id || platformRequestId(), values: values as PlatformValues, published, draft_changed: false, own: true, updated_at: new Date().toISOString() }
            state.records.set(key, [record, ...rows.filter((item) => item.id !== record.id)].slice(0, 100))
            result = record
          } else if (payload.action === 'publish') {
            const row = rows.find((item) => item.id === id)
            if (!row) throw new Error(tl('Record non disponibile'))
            row.published = payload.visible !== false
            result = row
          } else if (payload.action === 'remove') {
            state.records.set(key, rows.filter((item) => item.id !== id))
          } else if (payload.action === 'upload' && payload.file instanceof File && payload.file.size <= 10 * 1024 * 1024 && state.assets.size < 10) {
            const assetId = platformRequestId()
            state.assets.set(assetId, payload.file)
            result = { id: assetId, name: payload.file.name, media_type: payload.file.type }
          } else if (payload.action === 'asset' && state.assets.has(id)) {
            result = state.assets.get(id)
          } else {
            throw new Error(tl('Operazione non disponibile in anteprima.'))
          }
          reply({ ok: true, result })
          return
        }
        if (data.action === 'chat') {
          const payload = data.payload || {}
          const response = await codingApi.aiChat({
            content: String(payload.content || ''),
            history: Array.isArray(payload.history) ? payload.history as { role: string; content: string }[] : [],
            profileKey: typeof payload.profileKey === 'string' ? payload.profileKey : 'tutor',
            provider: typeof payload.provider === 'string' ? payload.provider : undefined,
            model: typeof payload.model === 'string' ? payload.model : undefined,
          })
          reply({ ok: true, result: response.data })
          return
        }

        if (data.action === 'generateImage') {
          const payload = data.payload || {}
          // Vibe Lab always uses the OpenAI gpt-image model (same as the platform chatbots),
          // ignoring any provider the generated mini-app may pass.
          setImageJobStatus({ status: 'generating', message: tl("Genero l’immagine sul server…") })
          const response = await llmApi.generateImage(String(payload.prompt || ''), 'gpt-image-2-2026-04-21')
          const result = response.data
          // The backend returns a path relative to the platform's own origin (e.g.
          // /uploads/generated/xxx.png). That resolves fine in the main app, but the sandboxed
          // preview iframe runs on a different origin (Sandpack's external bundler domain, or a
          // null origin for the legacy srcDoc preview) — a relative <img src> there 404s silently.
          // Resolve it against the platform's origin before handing it back to the sandbox.
          const imageUrl = typeof result?.image_url === 'string' && result.image_url.startsWith('/')
            ? `${window.location.origin}${result.image_url}`
            : result?.image_url
          setImageJobStatus({ status: 'optimizing', message: tl("Ottimizzo e preparo il file…") })
          if (typeof imageUrl === 'string') {
            await waitForImageUrl(imageUrl)
          }
          // Platforms get what the published platform returns (compact data URL), so saving it in an `image` field behaves the same.
          const platformImage = typeof imageUrl === 'string' && filesRef.current.some((file) => file.path === 'platform.json')
            ? await compactImage(imageUrl).catch(() => imageUrl) : imageUrl
          setImageJobStatus({ status: 'ready', message: tl("Immagine pronta.") })
          window.setTimeout(() => setImageJobStatus(null), 1800)
          reply({ ok: true, result: { ...result, image_url: platformImage } })
          return
        }

        if (data.action === 'saveData' || data.action === 'loadData' || data.action === 'deleteData') {
          const projectId = selectedProjectIdRef.current
          if (!projectId) { reply({ ok: false, error: tl("Nessun progetto attivo.") }); return }
          const key = String(data.payload?.key || '').trim()
          if (!key) { reply({ ok: false, error: tl("Chiave dati mancante.") }); return }

          if (data.action === 'saveData') {
            const response = await codingApi.putProjectData(projectId, key, data.payload?.value ?? null)
            reply({ ok: true, result: response.data })
            return
          }
          if (data.action === 'deleteData') {
            await codingApi.deleteProjectData(projectId, key)
            reply({ ok: true, result: {} })
            return
          }
          try {
            const response = await codingApi.getProjectData(projectId, key)
            reply({ ok: true, result: response.data })
          } catch (err: any) {
            if (err?.response?.status === 404) { reply({ ok: true, result: { key, value: null } }); return }
            throw err
          }
          return
        }

        if (data.action === 'askAgent') {
          const payload = data.payload || {}
          const selector = String(payload.selector || '').trim()
          const tagName = String(payload.tagName || '').trim()
          const text = String(payload.text || '').trim()
          // Show only a readable reference in the prompt box — never the raw HTML.
          const label = text ? `«${text.slice(0, 120)}»` : (tagName ? `<${tagName}>` : tl("elemento selezionato"))
          const where = tagName ? tl("elemento <{0}>{1}", tagName, selector ? `, ${selector}` : '') : selector
          const reference = where ? tl("Migliora questa sezione: {0} ({1})", label, where) : tl("Migliora questa sezione: {0}", label)
          setMessage((prev) => prev.trim() ? `${reference}\n${prev.trim()}` : reference)
          reply({ ok: true, result: { inserted: true } })
          return
        }

        if (data.action === 'sharedGet' || data.action === 'sharedSet' || data.action === 'sharedAppend') {
          const projectId = selectedProjectIdRef.current
          const key = String(data.payload?.key || '').trim()
          if (!projectId || !key) { reply({ ok: false, error: tl("Chiave condivisa mancante.") }); return }
          const response = data.action === 'sharedGet'
            ? await codingApi.getSharedData(projectId, key)
            : data.action === 'sharedSet'
              ? await codingApi.putSharedData(projectId, key, data.payload?.value ?? null)
              : await codingApi.appendSharedData(projectId, key, data.payload?.value ?? null)
          reply({ ok: true, result: response.data })
          return
        }

        if (data.action === 'me') {
          reply({ ok: true, result: bridgeIdentityRef.current() })
          return
        }

        if (data.action === 'chatStream') {
          const payload = data.payload || {}
          const response = await fetch(codingApi.aiChatStreamUrl(), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...getApiAuthHeaders() },
            credentials: 'include',
            body: JSON.stringify({
              content: String(payload.content || ''),
              history: Array.isArray(payload.history) ? payload.history : [],
              system: typeof payload.system === 'string' ? payload.system : undefined,
            }),
          })
          if (!response.ok || !response.body) throw new Error(tl("Chat non disponibile."))
          const reader = response.body.getReader()
          const decoder = new TextDecoder()
          let buffer = ''
          let full = ''
          for (;;) {
            const { done, value } = await reader.read()
            if (done) break
            buffer += decoder.decode(value, { stream: true })
            let sep: number
            while ((sep = buffer.indexOf('\n\n')) >= 0) {
              const line = buffer.slice(0, sep).split('\n').find((item) => item.startsWith('data: '))
              buffer = buffer.slice(sep + 2)
              if (!line) continue
              let frame: any
              try { frame = JSON.parse(line.slice(6)) } catch { continue }
              if (frame.type === 'delta' && typeof frame.text === 'string') {
                full += frame.text
                event.source?.postMessage({ source: 'golinelli-coding-host', id: data.id, partial: true, delta: frame.text }, { targetOrigin: replyOrigin })
              } else if (frame.type === 'error') {
                throw new Error(frame.message || tl("Chat non riuscita."))
              } else if (frame.type === 'done' && typeof frame.response === 'string') {
                full = frame.response
              }
            }
          }
          reply({ ok: true, result: { response: full } })
          return
        }

        if (data.action === 'json') {
          const payload = data.payload || {}
          const schema = payload.schema === undefined ? '' : (typeof payload.schema === 'string' ? payload.schema : JSON.stringify(payload.schema))
          const instruction = `${String(payload.prompt || '')}\n\nRispondi SOLO con JSON valido${schema ? `, con esattamente questa struttura (schema o esempio): ${schema}` : ''}. Nessun testo, commento o markdown fuori dal JSON. Dentro le stringhe solo testo semplice leggibile: niente LaTeX (\\frac, $...$) né markdown; frazioni come 3/4.`
          const history = Array.isArray(payload.history) ? payload.history as { role: string; content: string }[] : []
          let lastError = ''
          for (let attempt = 0; attempt < 2; attempt++) {
            const content = attempt === 0 ? instruction : `${instruction}\n\nIl tentativo precedente non era JSON valido (${lastError}). Restituisci solo il JSON.`
            const response = await codingApi.aiChat({ content, history })
            const parsed = parseLooseJson(String(response.data?.response || ''))
            if (parsed.ok) { reply({ ok: true, result: parsed.value }); return }
            lastError = parsed.error
          }
          throw new Error('Il modello non ha restituito JSON valido.')
        }

        if (data.action === 'vision') {
          const payload = data.payload || {}
          const response = await codingApi.aiVision({ image: String(payload.image || ''), prompt: typeof payload.prompt === 'string' ? payload.prompt : undefined })
          reply({ ok: true, result: response.data })
          return
        }

        if (data.action === 'places') {
          const payload = data.payload || {}
          const response = await codingApi.aiPlaces({
            query: typeof payload.query === 'string' ? payload.query : undefined,
            lat: typeof payload.lat === 'number' ? payload.lat : undefined,
            lon: typeof payload.lon === 'number' ? payload.lon : undefined,
            limit: typeof payload.limit === 'number' ? payload.limit : undefined,
            country: typeof payload.country === 'string' ? payload.country : undefined,
            zoom: typeof payload.zoom === 'number' ? payload.zoom : undefined,
          })
          reply({ ok: true, result: response.data })
          return
        }

        if (data.action === 'reportError') {
          const message = String(data.payload?.message || '').trim()
          if (message) previewErrorsHandlerRef.current?.([{ message: message.slice(0, 600), kind: 'runtime' }])
          reply({ ok: true, result: {} })
          return
        }

        if (data.action === 'openExternalLink') {
          const url = String(data.payload?.url || '')
          if (/^https?:\/\//i.test(url)) window.open(url, '_blank', 'noopener,noreferrer')
          reply({ ok: true, result: {} })
          return
        }
      } catch (err: any) {
        if (data.action === 'generateImage') {
          setImageJobStatus({ status: 'error', message: err?.response?.data?.detail || err?.message || tl("Generazione immagine non riuscita.") })
          window.setTimeout(() => setImageJobStatus(null), 5000)
        }
        reply({
          ok: false,
          error: err?.response?.data?.detail || err?.message || tl("Chiamata AI non riuscita."),
        })
      }
    }

    window.addEventListener('message', handlePreviewApi)
    return () => window.removeEventListener('message', handlePreviewApi)
  }, [])

  // Step 1: conversational interview. A failure is surfaced (retry / explicit "generate anyway"),
  // never silently turned into a blind generation.
  const planningAttachments = () => ({
    documents: projectDocuments.length ? projectDocuments : undefined,
    image_names: projectImages.length ? projectImages.map(({ name }) => name) : undefined,
  })

  const addProjectFiles = async (incoming: File[]) => {
    const run = projectAttachmentRun.current
    if (!incoming.length || run.active || creating || interviewing) return
    run.active = true
    setReadingProjectFiles(true)
    setError(null)
    const documents = [...projectDocuments]
    const images = [...projectImages]
    try {
      for (const file of incoming) {
        if (projectAttachmentRun.current !== run) return
        try {
          if (isImageFile(file)) {
            if (images.length >= VIBE_MAX_IMAGES) throw new Error(tl("Puoi allegare fino a {0} immagini.", VIBE_MAX_IMAGES))
            if (file.size > 15 * 1024 * 1024) throw new Error(tl("L’immagine supera 15 MB."))
            images.push({ name: file.name.slice(0, 200), data_url: await imageToDataUrl(file, true) })
          } else {
            if (documents.length >= VIBE_MAX_DOCS) throw new Error(tl("Puoi allegare fino a {0} documenti.", VIBE_MAX_DOCS))
            documents.push(await extractDocument(file))
          }
        } catch (err: any) {
          if (projectAttachmentRun.current === run) setError(err?.response?.data?.detail || err?.message || tl("Impossibile allegare {0}.", file.name))
        }
      }
    } finally {
      if (projectAttachmentRun.current === run) {
        run.active = false
        setProjectDocuments(documents)
        setProjectImages(images)
        setReadingProjectFiles(false)
      }
    }
  }

  const askInterviewer = async (turns: InterviewTurn[], forceConfirm = false) => {
    const projectTitle = title.trim() || prompt.trim().slice(0, 56)
    setInterviewing(true)
    setError(null)
    setChatTurns(turns)
    try {
      const response = await codingApi.interviewChat({
        title: projectTitle,
        prompt: platformMode ? `[VIBE_PLATFORM] ${prompt.trim()}` : prompt.trim(),
        force_confirm: forceConfirm || undefined,
        messages: turns.map(({ role, content, kind }) => ({ role, content, kind })),
        ...planningAttachments(),
      })
      const data = response.data || {}
      const phase: 'question' | 'confirm' = data.phase === 'confirm' ? 'confirm' : 'question'
      const isStyle = data.kind === 'style' && Array.isArray(data.style_options) && data.style_options.length > 0
      setChatTurns([...turns, {
        role: 'assistant', content: String(data.text || data.reply || ''),
        suggestions: phase === 'question' && !isStyle ? (data.options || data.suggestions || []) : [],
        kind: isStyle ? 'style' : phase, ...(isStyle ? { styleOptions: data.style_options as StyleOption[] } : {}),
      }])
      setChatStep({ n: Number(data.question_number) || 1, max: Number(data.max_questions) || 5 })
    } catch (err: any) {
      setError(err?.response?.data?.detail || tl("Intervista non disponibile, riprova."))
    } finally {
      setInterviewing(false)
    }
  }

  const handleStartInterview = async () => {
    if (!prompt.trim() || projectAttachmentRun.current.active) return
    if (!title.trim()) setTitle(prompt.trim().slice(0, 56))
    setChatInput('')
    setChatStep({ n: 1, max: 5 })
    await askInterviewer([])
  }

  const sendChatAnswer = async (text: string) => {
    const value = text.trim()
    if (!value || interviewing || projectAttachmentRun.current.active || !chatTurns) return
    setChatInput('')
    await askInterviewer([...chatTurns, { role: 'user', content: value }])
  }

  // Streamed spec (heartbeats survive the proxy timeout). Never throws: any failure returns null and the caller
  // builds the project from the idea + interview verbatim, so an approved plan always starts.
  const fetchSpec = async (projectTitle: string, idea: string, turns: InterviewTurn[]) => {
    const controller = new AbortController()
    const timer = window.setTimeout(() => controller.abort(), 170000)
    try {
      const response = await fetch(codingApi.specStreamUrl(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...getApiAuthHeaders() },
        credentials: 'include',
        signal: controller.signal,
        body: JSON.stringify({ title: projectTitle, prompt: idea, messages: turns.map(({ role, content }) => ({ role, content })), ...planningAttachments() }),
      })
      if (!response.ok || !response.body) return null
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      for (;;) {
        const { done, value } = await reader.read()
        if (done) return null
        buffer += decoder.decode(value, { stream: true })
        let sep: number
        while ((sep = buffer.indexOf('\n\n')) >= 0) {
          const frame = buffer.slice(0, sep)
          buffer = buffer.slice(sep + 2)
          const line = frame.split('\n').find((l) => l.startsWith('data: '))
          if (!line) continue
          try {
            const event = JSON.parse(line.slice(6))
            if (event.type === 'done' && event.spec_md) return { specMd: String(event.spec_md), milestones: (event.milestones || []) as BuildMilestone[] }
            if (event.type === 'error') return null
          } catch { /* ignore malformed frame */ }
        }
      }
    } catch {
      return null
    } finally {
      window.clearTimeout(timer)
    }
  }

  const milestonePrompt = (plan: BuildMilestone[], index: number, hasSpec: boolean) => {
    const m = plan[index]
    const features = m.features.length ? `\nFunzioni da completare: ${m.features.join(', ')}.` : ''
    return [
      `MILESTONE ${index + 1} di ${plan.length}: ${m.title}`,
      `Obiettivo: ${m.goal}${features}`,
      hasSpec ? 'La fonte di verità è spec.md (knowledge base): rispettala senza ridurre i requisiti.' : '',
      index === 0
        ? (platformMode || filesRef.current.some((file) => file.path === 'platform.json')
          // Platforms: real data lives in the collections, which start empty: example data would be rejected at publish.
          ? 'Crea lo scheletro funzionante di App.tsx (studenti) e Admin.tsx (docente) con platform.json, schermate e la funzione principale; nessun dato di esempio nel codice, stati vuoti curati. Mantieni i file compatti.'
          : 'Crea lo scheletro funzionante: struttura file, navigazione, dati di esempio e la funzione principale. Mantieni i file compatti.')
        : 'Estendi il progetto esistente: modifica solo i file necessari e non riscrivere ciò che già funziona.',
    ].filter(Boolean).join('\n')
  }

  const runMilestones = async (projectId: string, milestones: BuildMilestone[], startIndex: number, firstFiles?: GeneratedFile[]) => {
    for (let i = startIndex; i < milestones.length; i += 1) {
      setBuildPlan({ projectId, milestones, next: i })
      // Persisted so an interrupted build (reload, network) can be resumed from the same milestone.
      void codingApi.putProjectData(projectId, BUILD_PLAN_DATA_KEY, { milestones, next: i }).catch(() => undefined)
      const ok = await generateCode(projectId, milestonePrompt(milestones, i, true), i === startIndex ? firstFiles : undefined)
      if (!ok) return false
    }
    setBuildPlan(null)
    void codingApi.deleteProjectData(projectId, BUILD_PLAN_DATA_KEY).catch(() => undefined)
    return true
  }

  const createAndGenerate = async (turns: InterviewTurn[] = []) => {
    if (!prompt.trim() || projectAttachmentRun.current.active || creating) return
    const idea = platformMode ? `[VIBE_PLATFORM] ${prompt.trim()}` : prompt.trim()
    const projectTitle = title.trim() || prompt.trim().slice(0, 56)
    const needsSpec = platformMode || turns.length > 0 || idea.length > SPEC_PROMPT_THRESHOLD || projectDocuments.length > 0 || projectImages.length > 0
    setCreating(true)
    setError(null)
    try {
      // Analyse the idea (+ interview) into a structured spec and a milestone plan first, so even a
      // very long, detailed brief is decomposed instead of overflowing a single generation.
      let specMd = ''
      let milestones: BuildMilestone[] = []
      if (needsSpec) {
        setSpecBusy(true)
        try {
          const result = await fetchSpec(projectTitle, idea, turns)
          if (result) { specMd = result.specMd; milestones = result.milestones }
        } finally {
          setSpecBusy(false)
        }
      }
      // The brief is built here and persisted WITH the project: description.md always carries the user's own
      // words plus the interview answers (even if the architect failed), spec.md when available.
      const shortIdea = specMd && idea.length > 1500 ? `${idea.slice(0, 1500)}…\n\n(Brief completo analizzato in spec.md)` : idea
      const description = composeDescription(projectTitle, constrainGenerationPrompt(shortIdea), specMd ? '' : interviewAnswersText(turns))
      const kbFiles = [
        { path: 'description.md', content: description },
        ...(specMd ? [{ path: 'spec.md', content: specMd }] : []),
      ]
      const response = await codingApi.createProject({
        title: projectTitle,
        session_id: sessionId,
        template_key: 'vite-react',
        initial_prompt: constrainGenerationPrompt(idea),
        kb_files: kbFiles,
        documents: projectDocuments,
        images: projectImages,
      })
      const project = response.data as CodingProject
      setProjects((prev) => [project, ...prev.filter((item) => item.id !== project.id)])
      setSelectedProjectId(project.id)
      setCreatePanelOpen(false)
      setChatTurns(null)
      setProjectDocuments([])
      setProjectImages([])
      // Keep any context files the student added with "+ File"; refresh description.md and spec.md.
      const initialFiles: GeneratedFile[] = [
        { path: 'description.md', content: description, language: 'markdown' },
        ...(specMd ? [{ path: 'spec.md', content: specMd, language: 'markdown' }] : []),
        ...files.filter((file) => file.path !== 'description.md' && file.path !== 'spec.md'),
      ]
      setFiles(initialFiles)
      if (milestones.length) await runMilestones(project.id, milestones, 0, initialFiles)
      else await generateCode(project.id, idea, initialFiles)
      if (isMobile) setMobilePane('workbench')
    } catch (err: any) {
      setError(err?.response?.data?.detail || tl("Impossibile creare il progetto."))
    } finally {
      setCreating(false)
    }
  }

  const resumeBuildPlan = async () => {
    if (!buildPlan || generating) return
    await runMilestones(buildPlan.projectId, buildPlan.milestones, buildPlan.next)
  }

  // Parse the generation SSE stream (new run or a replay of a background job) into the live UI.
  // Returns the generated files on success; throws with the server's message on error.
  const consumeGenerationStream = async (response: Response): Promise<GeneratedFile[] | null> => {
    if (!response.body) throw new Error(tl("La generazione non è partita."))
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let generatedFiles: GeneratedFile[] | null = null
    let streamError: string | null = null
    let finished = false

    while (!finished) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      // SSE frames are separated by a blank line; each frame is a single `data: {json}` line.
      let sep: number
      while ((sep = buffer.indexOf('\n\n')) >= 0) {
        const frame = buffer.slice(0, sep)
        buffer = buffer.slice(sep + 2)
        const dataLine = frame.split('\n').find((line) => line.startsWith('data: '))
        if (!dataLine) continue
        let event: any
        try {
          event = JSON.parse(dataLine.slice(6))
        } catch {
          continue
        }
        if (event.type === 'quality') {
          // Real-browser quality check: score + the defects found, so the wait shows what the system is improving.
          setLiveQuality({
            round: Number(event.round) || 1, rounds: Number(event.rounds) || 1, overall: Number(event.score?.overall ?? 0), css: String(event.score?.css_coverage || ''),
            visual: event.score?.visual ?? null, counts: event.score?.defects || { blocker: 0, major: 0, minor: 0 },
            defects: Array.isArray(event.defects) ? event.defects : [], verdict: String(event.verdict || ''), screenshot: event.screenshot || null,
          })
          setLiveStatus(tl("Controllo qualità, giro {0}/{1}: punteggio {2}/100", Number(event.round) || 1, Number(event.rounds) || 1, Number(event.score?.overall ?? 0)))
        } else if (event.type === 'thinking') {
          // Hidden reasoning of the architect, streamed so the wait is never a silent timer.
          setLiveThinking((prev) => (prev + (event.content || '')).slice(-6000))
        } else if (event.type === 'reasoning') {
          setLiveStatus(tl("L’architetto sta definendo struttura e modifiche…"))
          setLiveReasoning((prev) => prev + (event.content || ''))
        } else if (event.type === 'status') {
          setLiveStatus(String(event.message || tl("Elaborazione in corso…")))
        } else if (event.type === 'plan') {
          setLiveStatus(tl("Piano pronto: {0} file da elaborare.", event.files?.length || 0))
          setLivePlan((event.files || []) as { path: string; purpose: string }[])
          setLiveFiles((event.files || []).map((file: any) => ({ path: String(file.path), lines: 0, status: 'queued' as const })))
        } else if (event.type === 'file_start') {
          if (event.op !== 'patch') {
            const path = String(event.path)
            setLiveContents((prev) => ({ ...prev, [path]: '' }))
            if (liveFollowRef.current) setLiveSelectedPath(path)
            if (!files.length) setActiveWorkbench('code')
          }
          writingPaths.current.add(String(event.path))
          setLiveStatus(writingStatus(event.op === 'patch' ? tl("Modifico {0}…", String(event.path)) : tl("Scrittura di {0}…", String(event.path))))
          setLiveFiles((prev) => prev.some((file) => file.path === event.path)
            ? prev.map((file) => file.path === event.path ? { ...file, op: event.op, status: 'writing' as const } : file)
            : [...prev, { path: String(event.path), lines: 0, status: 'writing' as const, op: event.op }])
        } else if (event.type === 'file_progress') {
          writingPaths.current.add(String(event.path))
          setLiveStatus(writingStatus(tl("Scrittura di {0}: {1} righe…", String(event.path), event.lines || 0)))
          setLiveFiles((prev) => prev.map((file) => file.path === event.path ? { ...file, lines: event.lines || file.lines, status: 'writing' as const } : file))
          if (typeof event.append === 'string') {
            const path = String(event.path)
            setLiveContents((prev) => ({ ...prev, [path]: (prev[path] || '') + event.append }))
          }
        } else if (event.type === 'file_done') {
          writingPaths.current.delete(String(event.path))
          if (typeof event.content === 'string') {
            const path = String(event.path)
            setLiveContents((prev) => ({ ...prev, [path]: event.content }))
          }
          setLiveStatus(event.op === 'delete' ? `${String(event.path)} eliminato.` : event.op === 'patch' ? tl("Modifica pronta per {0}.", String(event.path)) : `${String(event.path)} completato (${event.lines || 0} righe).`)
          setLiveFiles((prev) => {
            const next = { path: String(event.path), lines: event.lines || 0, status: 'done' as const, op: event.op }
            return prev.some((file) => file.path === event.path)
              ? prev.map((file) => file.path === event.path ? { ...file, ...next, lines: event.lines || file.lines } : file)
              : [...prev, next]
          })
        } else if (event.type === 'done') {
          generationNeedsReview.current = !!event.needs_review
          setValidation(event.validation || null)
          setLiveStatus(tl(event.needs_review ? "Codice salvato: restano controlli da completare." : "Codice generato. Verifico l’anteprima…"))
          generatedFiles = (event.files || []) as GeneratedFile[]
          finished = true
        } else if (event.type === 'error') {
          streamError = event.message || tl("Generazione non riuscita.")
          finished = true
        }
        // 'chunk' events only keep the connection alive; visible progress is carried by status,
        // reasoning and per-file events.
      }
    }

    if (streamError) throw new Error(streamError)
    if (!generatedFiles) throw new Error(tl("Connessione interrotta: la generazione prosegue in background, riapri il progetto tra poco."))
    return generatedFiles
  }

  const generateCode = async (projectId: string, nextPrompt?: string, filesOverride?: GeneratedFile[], fix?: { errors: string[]; mode?: 'fix' | 'visual'; attempt?: number }, extras?: { attachments?: string[]; documents?: VibeDocument[]; refine?: { focus: string } }) => {
    if (generationAbortRef.current) return false
    const controller = new AbortController()
    generationAbortRef.current = controller
    generationNeedsReview.current = false
    setGenerating(true)
    setGenerationMode(fix ? 'fix' : extras?.refine ? 'refine' : 'build')
    if (!fix || fix.mode === 'visual') setVisualReview(null)
    setError(null)
    setLiveReasoning(''); setLiveThinking(''); setLiveContents({}); setLiveSelectedPath(null); liveFollowRef.current = true; writingPaths.current.clear(); setLiveQuality(null)
    setLivePlan([])
    setLiveFiles([])
    setLiveStatus(fix ? tl("Leggo gli errori dell’anteprima e preparo una correzione mirata…") : extras?.refine ? tl("Avvio la rifinitura: confronto il progetto con la specifica…") : tl("Preparo il progetto e il contesto della richiesta…"))
    // A fresh user-driven generation starts a new fix budget; an auto-fix iteration spends from it.
    if (!fix) {
      autoFixAttempts.current = 0
      setVerifyErrors([])
    }
    cancelObservation()
    setVerifyState('idle')
    try {
      const baseFiles = (filesOverride ?? filesRef.current).filter((file) => !isVibeProjectAttachment(file.path))
      // Streamed (SSE) generation: keeps the connection alive while the LLM writes the app,
      // so a 90-180s generation survives the Cloudflare ~100s proxy timeout.
      const response = await fetch(codingApi.generateProjectStreamUrl(projectId), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...getApiAuthHeaders(),
        },
        credentials: 'include',
        signal: controller.signal,
        body: JSON.stringify(extras?.refine
          ? { mode: 'refine', prompt: extras.refine.focus.trim() || undefined, files: baseFiles.length ? baseFiles : undefined }
          : fix
          ? { mode: fix.mode || 'fix', errors: fix.errors, attempt: fix.attempt, files: baseFiles.length ? baseFiles : undefined }
          : {
              prompt: nextPrompt ? constrainGenerationPrompt(nextPrompt) : nextPrompt,
              files: baseFiles.length ? baseFiles : undefined,
              attachments: extras?.attachments?.length ? extras.attachments : undefined,
              documents: extras?.documents?.length ? extras.documents.map((d) => ({ name: d.name, text: d.text })) : undefined,
            }),
      })
      if (!response.ok || !response.body) {
        const payload = await response.json().catch(() => ({}))
        throw new Error(payload.detail?.message || (typeof payload.detail === 'string' ? payload.detail : tl("La generazione non è partita.")))
      }
      generationJobIdRef.current = response.headers.get('X-Job-Id')
      notifyJobsChanged()
      const generatedFiles = await consumeGenerationStream(response)
      if (generatedFiles) {
        setFiles(generatedFiles)
        filesRef.current = generatedFiles
        const preferred = generatedFiles.find((f) => f.path === 'App.tsx' || f.path === 'index.html')
        setSelectedPath(preferred?.path || generatedFiles[0]?.path || 'App.tsx')
        // Observe the new version running before declaring it done (React projects only).
      }
      await loadProjectDetail(projectId)
      if (generatedFiles && isReactProject(generatedFiles)) startObservation()
      if (generationNeedsReview.current) { setError(tl("Codice salvato, ma restano controlli da completare. Correggi i problemi prima del prossimo milestone.")); return false }
      return true
    } catch (err: any) {
      if (err?.name === 'AbortError') setError(tl("Generazione interrotta: il progetto è rimasto alla versione precedente."))
      else {
        const failure = err?.message || tl("Generazione codice non riuscita.")
        setError(failure)
        // Server recovery already spent the bounded retry budget; don't repeat a failed call endlessly.
        if (fix && fix.mode !== 'visual') setVerifyState('failed')
      }
      return false
    } finally {
      if (generationAbortRef.current === controller) {
        generationAbortRef.current = null
        generationJobIdRef.current = null
        notifyJobsChanged()
      }
      setGenerating(false)
      setLiveReasoning(''); setLiveThinking(''); setLiveContents({}); setLiveSelectedPath(null); liveFollowRef.current = true; writingPaths.current.clear(); setLiveQuality(null)
      setLivePlan([])
      setLiveFiles([])
      setLiveStatus('')
    }
  }

  // Feed real errors back to the agent as a patch-only fix turn (capped retry budget).
  const runAutoFix = async (errs: SandpackRuntimeError[]) => {
    const projectId = selectedProjectIdRef.current
    if (!projectId || generationAbortRef.current) return
    autoFixAttempts.current += 1
    lastFixErrorsRef.current = errs
    setAutoFixing(true)
    try {
      await generateCode(projectId, undefined, undefined, { errors: errs.slice(0, 8).map(describeRuntimeError), attempt: autoFixAttempts.current })
    } finally {
      setAutoFixing(false)
    }
  }
  const runAutoFixRef = useRef(runAutoFix)
  runAutoFixRef.current = runAutoFix

  function cancelObservation() {
    if (observeRef.current?.timer) window.clearTimeout(observeRef.current.timer)
    observeRef.current = null
  }
  // Decide once the preview has been quiet for a moment: clean, fix again, or hand over.
  function concludeObservation() {
    const state = observeRef.current
    if (!state) return
    observeRef.current = null
    const errs = [...state.errors.values()]
    setVerifyErrors(errs)
    const verdict = observationVerdict(state.ready, errs.length, state.snapshot === JSON.stringify(filesRef.current))
    if (verdict === 'stale') { setVerifyState('idle'); return }
    if (verdict === 'unverified') { setVerifyState('unverified'); return }
    if (state.target) {
      const target = state.target
      void codingApi.verifyPreview(target.projectId, target.versionId, { source_hash: target.hash, status: errs.length ? 'failed' : 'observed', errors: errs.map(describeRuntimeError).slice(0, 12) })
        .then(({ data }) => { if (verificationRef.current?.hash === target.hash && selectedProjectIdRef.current === target.projectId) setValidation(data.artifact_manifest_json?.validation || null) })
        .catch(() => undefined)
    }
    if (!errs.length) {
      const pitfalls = detectMediaPitfalls(filesRef.current)
      const signature = pitfalls.map((item) => item.path).join('|')
      if (pitfalls.length && autoFixAttempts.current < MAX_AUTO_FIX && (pitfallTriesRef.current.get(signature) || 0) < 2) {
        pitfallTriesRef.current.set(signature, (pitfallTriesRef.current.get(signature) || 0) + 1)
        setVerifyErrors(pitfalls)
        setVerifyState('idle')
        void runAutoFixRef.current(pitfalls)
        return
      }
      setVerifyState('clean')
      window.setTimeout(() => setVerifyState((value) => value === 'clean' ? 'idle' : value), 4000)
      return
    }
    if (autoFixAttempts.current >= MAX_AUTO_FIX) { setVerifyState('failed'); return }
    setVerifyState('idle')
    void runAutoFixRef.current(errs)
  }
  function scheduleVerdict(delayMs: number) {
    const state = observeRef.current
    if (!state) return
    if (state.timer) window.clearTimeout(state.timer)
    state.timer = window.setTimeout(concludeObservation, delayMs)
  }
  function startObservation() {
    cancelObservation()
    observeRef.current = { errors: new Map(), timer: null, ready: false, snapshot: JSON.stringify(filesRef.current), target: verificationRef.current }
    setVerifyState('observing')
    // Hard cap in case the bundler never reports back (e.g. dependency download stalls).
    scheduleVerdict(15000)
  }

  const handlePreviewErrors = (errs: SandpackRuntimeError[]) => {
    if (!observeRef.current) {
      // A project that is already broken when it is opened/shown (nothing was generated this session):
      // start the same observe -> fix loop instead of leaving the student with a dead canvas.
      const blocking = errs.filter(isActionableRuntimeError)
      if (
        !blocking.length
        || generationAbortRef.current
        || !selectedProjectIdRef.current
        || activeWorkbenchRef.current !== 'preview'
        || autoFixAttempts.current >= MAX_AUTO_FIX
        || !isReactProject(filesRef.current)
      ) return
      startObservation()
    }
    const state = observeRef.current
    if (!state) return
    for (const item of errs.filter(isActionableRuntimeError)) state.errors.set(`${item.kind}:${item.path || ''}:${item.message}`, item)
    // Debounce: errors often arrive in bursts (compile then console echo).
    scheduleVerdict(2000)
  }
  const previewErrorsHandlerRef = useRef(handlePreviewErrors)
  previewErrorsHandlerRef.current = handlePreviewErrors

  // Ask the bridge inside the preview iframe for a screenshot (the host cannot read a cross-origin frame).
  const capturePreview = () => new Promise<string>((resolve, reject) => {
    const frame = previewFrameRef.current?.querySelector('iframe')
    if (!frame?.contentWindow) { reject(new Error(tl("Anteprima non disponibile."))); return }
    const id = `capture_${Date.now()}`
    const timer = window.setTimeout(() => { captureWaitersRef.current.delete(id); reject(new Error(tl("Screenshot non riuscito (tempo scaduto)."))) }, 20000)
    captureWaitersRef.current.set(id, (result) => {
      window.clearTimeout(timer)
      captureWaitersRef.current.delete(id)
      if (result.ok && result.image) resolve(result.image)
      else reject(new Error(result.error || 'Screenshot non riuscito.'))
    })
    frame.contentWindow.postMessage({ source: 'golinelli-coding-host', action: 'capture', id }, '*')
  })

  const runVisualReview = async () => {
    const projectId = selectedProjectIdRef.current
    if (!projectId || generationAbortRef.current) return
    setVisualReview({ status: 'reviewing' })
    try {
      const image = await capturePreview()
      const response = await codingApi.visualReview(projectId, image)
      setVisualReview({ status: 'done', ...response.data })
      await loadProjectDetail(projectId)
    } catch (err: any) {
      setVisualReview({ status: 'error', error: err?.response?.data?.detail || err?.message || tl("Revisione visiva non riuscita.") })
    }
  }

  const applyVisualFixes = () => {
    const projectId = selectedProjectIdRef.current
    const issues = visualReview?.issues || []
    if (!projectId || !issues.length) return
    autoFixAttempts.current = 0
    void generateCode(projectId, undefined, undefined, {
      mode: 'visual',
      errors: issues.map((item) => `[${item.severity}] ${item.area}: ${item.problem} → ${item.fix}`),
    })
  }

  const handlePublishProject = async () => {
    if (!selectedProjectId) return
    setPublishing(true)
    setError(null)
    try {
      await saveCurrentFilesVersion(tl("Versione salvata prima della pubblicazione."))
      const response = await codingApi.publishProject(selectedProjectId)
      setPublication({ url: `${window.location.origin}${response.data.url_path}` })
    } catch (err: any) {
      setError(err?.response?.data?.detail || tl("Pubblicazione non riuscita."))
    } finally {
      setPublishing(false)
    }
  }

  /** One button: builds student app + teacher back-end. Without a session it asks which one to publish to. */
  const handlePlatformPublish = async (chosen?: string) => {
    if (!selectedProjectId) return
    setPublishing(true)
    setError(null)
    try {
      await saveCurrentFilesVersion(tl('Versione salvata prima della pubblicazione.'))
      let response
      try {
        response = await vibePlatformApi.publish(selectedProjectId, chosen)
      } catch (cause) {
        if (!needsSession(cause)) throw cause
        if (chosen || !sessionId) {
          setPlatformSessions((await voiceCallsApi.shareTargets()).data)
          return
        }
        response = await vibePlatformApi.publish(selectedProjectId, sessionId)
      }
      setPlatformSessions(null)
      setPlatformPublished(true)
      setPlatformOutdated(false)
      setPlatformId(response.data.id)
      setStudentPreviewNonce((value) => value + 1)
      setPublication({ url: `${window.location.origin}${response.data.url_path}` })
    } catch (cause) {
      setError(platformError(cause, tl('Pubblicazione non riuscita.')))
    } finally {
      setPublishing(false)
    }
  }

  const isPlatformProject = files.some((file) => file.path === 'platform.json')
  const canManagePlatform = Boolean(isTeacher && selectedProject && (selectedProject.is_owned_by_current_user || selectedProject.my_role === 'collaborator'))
  // Student preview only for the platform's managers, once published; the draft Sandpack stays mounted (hidden) for verification.
  const showStudentPreview = activeWorkbench === 'preview' && isPlatformProject && canManagePlatform && platformPublished && !!platformId
  useEffect(() => {
    setPlatformPublished(false)
    setPlatformOutdated(false)
    setPlatformId(null)
  }, [selectedProjectId])
  // A published platform follows the code: when a generation ends with new code, republish it automatically so
  // students and «Gestisci» run the latest version. On failure the «Pubblica modifiche» button stays as fallback.
  const wasGeneratingRef = useRef(false)
  useEffect(() => {
    const finished = wasGeneratingRef.current && !generating
    wasGeneratingRef.current = generating
    if (!finished || !selectedProjectId || !platformPublished || !canManagePlatform) return
    const projectId = selectedProjectId
    const timer = window.setTimeout(() => {
      vibePlatformApi.forProject(projectId)
        .then(async (response) => {
          if (!response.data?.outdated || selectedProjectIdRef.current !== projectId) return
          setPublishing(true)
          try {
            await vibePlatformApi.publish(projectId)
            setPlatformOutdated(false)
            setStudentPreviewNonce((value) => value + 1)
            setShareUrl(tl('Piattaforma aggiornata: studenti e «Gestisci» usano l’ultima versione.'))
          } catch (cause) {
            setPlatformOutdated(true)
            setError(platformError(cause, tl('Aggiornamento della piattaforma non riuscito.')))
          } finally {
            setPublishing(false)
          }
        })
        .catch(() => undefined)
    }, 2500)
    return () => window.clearTimeout(timer)
  }, [generating, selectedProjectId, platformPublished, canManagePlatform])
  useEffect(() => {
    if (!selectedProjectId || !isPlatformProject || !canManagePlatform || generating) return
    let alive = true
    // Re-checked after every saved change (debounced): the server compares the current code with the published one.
    const timer = window.setTimeout(() => {
      vibePlatformApi.forProject(selectedProjectId)
        .then((response) => {
          if (!alive) return
          setPlatformPublished(Boolean(response.data))
          setPlatformId(response.data?.id ?? null)
          setPlatformOutdated(Boolean(response.data?.outdated))
        })
        .catch(() => undefined)
    }, 1500)
    return () => { alive = false; window.clearTimeout(timer) }
  }, [selectedProjectId, isPlatformProject, canManagePlatform, generating, files, draftSavedAt])

  const handleManagedPlatform = async (publish: boolean) => {
    if (!selectedProjectId) return
    const projectId = selectedProjectId
    setPublishing(true)
    setError(null)
    try {
      if (publish) await saveCurrentFilesVersion(tl('Versione salvata prima della pubblicazione.'))
      const response = publish ? await vibePlatformApi.publish(projectId) : await vibePlatformApi.forProject(projectId)
      if (response.data) navigate(response.data.admin_path)
      else setError(tl('Pubblica prima il progetto come piattaforma.'))
    } catch (cause) {
      setError(platformError(cause, tl('Piattaforma non disponibile.')))
    } finally {
      setPublishing(false)
    }
  }

  // Back on a project whose generation is still running server-side: follow it from the start.
  const resumeGeneration = async (projectId: string, jobId: string) => {
    if (generationAbortRef.current) return
    const controller = new AbortController()
    generationAbortRef.current = controller
    generationJobIdRef.current = jobId
    setGenerating(true)
    setGenerationMode('build')
    setError(null)
    setLiveReasoning(''); setLiveThinking(''); setLiveContents({}); setLiveSelectedPath(null); liveFollowRef.current = true; writingPaths.current.clear(); setLiveQuality(null)
    setLivePlan([])
    setLiveFiles([])
    setLiveStatus(tl("Generazione in corso in background: riprendo da dove era arrivata…"))
    try {
      const response = await followJobStream(jobId, controller.signal)
      if (!response.ok) {
        // The job ended meanwhile (stream no longer kept): just show the saved result.
        await loadProjectDetail(projectId)
        return
      }
      const generatedFiles = await consumeGenerationStream(response)
      if (selectedProjectIdRef.current !== projectId) return
      if (generatedFiles) {
        setFiles(generatedFiles)
        filesRef.current = generatedFiles
        const preferred = generatedFiles.find((f) => f.path === 'App.tsx' || f.path === 'index.html')
        setSelectedPath(preferred?.path || generatedFiles[0]?.path || 'App.tsx')
      }
      await loadProjectDetail(projectId)
    } catch (err: any) {
      if (err?.name !== 'AbortError') setError(err?.message || tl("Generazione codice non riuscita."))
    } finally {
      if (generationAbortRef.current === controller) {
        generationAbortRef.current = null
        generationJobIdRef.current = null
      }
      setGenerating(false)
      setLiveReasoning(''); setLiveThinking(''); setLiveContents({}); setLiveSelectedPath(null); liveFollowRef.current = true; writingPaths.current.clear(); setLiveQuality(null)
      setLivePlan([])
      setLiveFiles([])
      setLiveStatus('')
    }
  }

  const stopGeneration = () => {
    void cancelJob(generationJobIdRef.current)
    generationAbortRef.current?.abort()
    cancelObservation()
    setVerifyState('idle')
  }

  const retryAutoFix = () => {
    autoFixAttempts.current = 0
    setVerifyState('idle')
    void runAutoFix(verifyErrors)
  }

  // Library card image: a small screenshot of the running app, taken once per version of the code.
  const thumbSignatureRef = useRef<Map<string, string>>(new Map())
  const captureThumbnail = async () => {
    const projectId = selectedProjectIdRef.current
    if (!projectId || generationAbortRef.current || activeWorkbenchRef.current !== 'preview' || document.hidden) return
    const signature = filesRef.current.map((file) => `${file.path}:${file.content.length}`).join('|')
    if (!signature || thumbSignatureRef.current.get(projectId) === signature) return
    thumbSignatureRef.current.set(projectId, signature)
    try {
      const image = await shrinkToThumbnail(await capturePreview())
      await codingApi.setThumbnail(projectId, image)
      setProjects((prev) => prev.map((project) => project.id === projectId ? { ...project, thumbnail: image } : project))
    } catch {
      thumbSignatureRef.current.delete(projectId) // try again on the next ready preview
    }
  }

  const handlePreviewReady = () => {
    window.setTimeout(() => void captureThumbnail(), 6000)
    // The platform bootstrap confirmed an actual visible render, not merely bundle completion.
    if (!observeRef.current && !generationAbortRef.current && selectedProjectIdRef.current && activeWorkbenchRef.current === 'preview' && isReactProject(filesRef.current)) startObservation()
    if (observeRef.current) { observeRef.current.ready = true; scheduleVerdict(3000) }
    setPreviewLoading(false)
  }

  const addAttachments = async (incoming: File[]) => {
    if (incoming.length === 0) return
    setAttaching(true)
    setError(null)
    try {
      for (const file of incoming) {
        try {
          if (isImageFile(file)) {
            if (attachedImagesRef.current.length >= VIBE_MAX_IMAGES) { setError(tl("Massimo {0} screenshot per richiesta.", VIBE_MAX_IMAGES)); continue }
            const url = await imageToDataUrl(file)
            attachedImagesRef.current = [...attachedImagesRef.current, url]
            setAttachedImages(attachedImagesRef.current)
          } else {
            if (attachedDocsRef.current.length >= VIBE_MAX_DOCS) { setError(tl("Massimo {0} documenti per richiesta.", VIBE_MAX_DOCS)); continue }
            const doc = await extractDocument(file)
            attachedDocsRef.current = [...attachedDocsRef.current, doc]
            setAttachedDocs(attachedDocsRef.current)
          }
        } catch (err: any) {
          setError(err?.response?.data?.detail || err?.message || tl("Impossibile allegare {0}.", file.name))
        }
      }
    } finally {
      setAttaching(false)
    }
  }
  const attachedImagesRef = useRef<string[]>([])
  const attachedDocsRef = useRef<VibeDocument[]>([])
  const clearAttachments = () => {
    attachedImagesRef.current = []
    attachedDocsRef.current = []
    setAttachedImages([])
    setAttachedDocs([])
  }
  const handleComposerPaste = (event: React.ClipboardEvent) => {
    const images = Array.from(event.clipboardData?.files || []).filter(isImageFile)
    if (images.length === 0) return
    event.preventDefault()
    void addAttachments(images)
  }
  const handleComposerDrop = (event: React.DragEvent) => {
    const dropped = Array.from(event.dataTransfer?.files || [])
    if (dropped.length === 0) return
    event.preventDefault()
    void addAttachments(dropped)
  }

  const handleSendMessage = async () => {
    if (!selectedProjectId || sending || attaching) return
    const hasAttachments = attachedImages.length > 0 || attachedDocs.length > 0
    if (!message.trim() && !hasAttachments) return
    setSending(true)
    setError(null)
    try {
      const nextPrompt = message.trim() || (attachedImages.length > 0
        ? tl("Guarda gli screenshot allegati e correggi i problemi che mostrano.")
        : tl("Applica le istruzioni dei documenti allegati al progetto."))
      const extras = { attachments: attachedImages, documents: attachedDocs }
      setMessage('')
      clearAttachments()
      // Show the student's message immediately; the generate-stream endpoint persists it as the
      // codegen request, and loadProjectDetail reconciles this optimistic bubble afterwards.
      const optimistic: CodingMessage = {
        id: `tmp-${Date.now()}`,
        actor_type: isTeacher ? 'teacher' : 'student',
        role: 'user',
        content: nextPrompt,
        metadata_json: {
          ...(extras.attachments.length ? { attachments: extras.attachments } : {}),
          ...(extras.documents.length ? { documents: extras.documents.map((d) => d.name) } : {}),
        },
        created_at: new Date().toISOString(),
      }
      setProjectDetail((prev) => prev ? { ...prev, messages: [...prev.messages, optimistic] } : prev)
      await generateCode(selectedProjectId, nextPrompt, undefined, undefined, extras)
    } catch (err: any) {
      setError(err?.response?.data?.detail || tl("Impossibile salvare il messaggio."))
    } finally {
      setSending(false)
    }
  }

  const saveCurrentFilesVersion = async (reason: string) => {
    if (!selectedProjectId || files.length === 0 || previewingCommitId || previewingVersionId) return
    const collaboration = latestVersion?.source_manifest_json?.collaboration
    const response = await codingApi.createVersion(selectedProjectId, {
      parent_version_id: selectedProject?.current_version_id || null,
      source_manifest_json: {
        files,
        summary: reason,
        ...(collaboration ? { collaboration } : {}),
      },
      artifact_manifest_json: {},
      build_status: 'ready',
      review_status: 'pending',
    })
    const versionId = response.data?.id
    setProjects((prev) => prev.map((project) => (
      project.id === selectedProjectId ? { ...project, current_version_id: versionId || project.current_version_id } : project
    )))
  }

  const handleShareProject = async () => {
    if (!selectedProjectId) return
    setPublishing(true)
    setError(null)
    try {
      await saveCurrentFilesVersion(tl("Versione salvata prima della condivisione in classe."))
      await codingApi.shareToClass(selectedProjectId)
      setShareUrl(tl("Progetto condiviso nella chat di classe. I compagni lo aprono nel Vibe Lab e lavorano su una copia."))
      await loadProjects()
    } catch (err: any) {
      setError(err?.response?.data?.detail || tl("Condivisione non riuscita."))
    } finally {
      setPublishing(false)
    }
  }

  const handleDownloadZip = async () => {
    if (!selectedProjectId) return
    setDownloadingZip(true)
    setError(null)
    try {
      await saveCurrentFilesVersion(tl("Versione salvata prima del download ZIP."))
      const response = await codingApi.downloadProjectZip(selectedProjectId)
      const blob = new Blob([response.data], { type: 'application/zip' })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      const safeTitle = (selectedProject?.title || 'coding-lab-app')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '') || 'coding-lab-app'
      link.href = url
      link.download = `${safeTitle}.zip`
      document.body.appendChild(link)
      link.click()
      link.remove()
      URL.revokeObjectURL(url)
      setShareUrl(tl("ZIP pronto: include sorgenti, Dockerfile, docker-compose.yml e README."))
    } catch (err: any) {
      setError(err?.response?.data?.detail || tl("Download ZIP non riuscito."))
    } finally {
      setDownloadingZip(false)
    }
  }

  const handleCommitToCreator = async () => {
    if (!selectedProjectId) return
    setPublishing(true)
    setError(null)
    try {
      await saveCurrentFilesVersion(tl("Versione salvata prima del commit al creatore."))
      await codingApi.commitToCreator(selectedProjectId)
      setShareUrl(tl("Commit inviato al creatore. Potra provarlo e mergiarlo nel suo progetto."))
    } catch (err: any) {
      setError(err?.response?.data?.detail || tl("Invio commit non riuscito."))
    } finally {
      setPublishing(false)
    }
  }

  const handleMergeCommit = async (commitId: string) => {
    if (!selectedProjectId) return
    setPublishing(true)
    setError(null)
    try {
      await codingApi.mergeCommit(selectedProjectId, commitId)
      await loadProjectDetail(selectedProjectId)
      await loadProjectCommits(selectedProjectId)
      setShareUrl(tl("Commit mergiato nel progetto."))
    } catch (err: any) {
      setError(err?.response?.data?.detail || tl("Merge non riuscito."))
    } finally {
      setPublishing(false)
    }
  }

  const handleRollbackVersion = async (versionId: string) => {
    if (!selectedProjectId) return
    setPublishing(true)
    setError(null)
    try {
      await codingApi.rollbackVersion(selectedProjectId, versionId)
      await loadProjectDetail(selectedProjectId)
      await loadUpstreamStatus(selectedProjectId)
      setShareUrl(tl("Rollback completato. La versione scelta e` diventata una nuova versione corrente."))
    } catch (err: any) {
      setError(err?.response?.data?.detail || tl("Rollback non riuscito."))
    } finally {
      setPublishing(false)
    }
  }

  const handlePullUpstream = async () => {
    if (!selectedProjectId) return
    setPublishing(true)
    setError(null)
    try {
      await codingApi.pullUpstream(selectedProjectId)
      await loadProjectDetail(selectedProjectId)
      await loadUpstreamStatus(selectedProjectId)
      setShareUrl(tl("Copia aggiornata alla nuova versione del creatore. La tua versione precedente resta nello storico."))
    } catch (err: any) {
      setError(err?.response?.data?.detail || tl("Aggiornamento dal creatore non riuscito."))
    } finally {
      setPublishing(false)
    }
  }

  // Show a red/green line diff of a changed file: old = previous saved version, new = latest.
  const handleShowFileDiff = (path: string) => {
    const newContent = sortedVersions[0]?.source_manifest_json?.files?.find((file) => file.path === path)?.content
      ?? files.find((file) => file.path === path)?.content
      ?? ''
    const oldContent = sortedVersions[1]?.source_manifest_json?.files?.find((file) => file.path === path)?.content ?? ''
    setDiffView({ path, oldContent, newContent })
  }

  const updateSelectedFile = (content: string) => {
    if (!selectedFile) return
    if (selectedFile.path === 'description.md') return
    setFiles((prev) => prev.map((file) => file.path === selectedFile.path ? { ...file, content } : file))
    if (selectedProjectId && !previewingCommitId && !previewingVersionId) markDraftDirty()
  }

  // Applies a design system from the studio to the open project: writes design-system.md into the
  // editor files (knowledge base → always fed to codegen as a binding visual contract).
  const applyDesignSystem = async (file: { path: string; content: string; language: string }, name: string) => {
    if (selectedProjectId || createPanelOpen) {
      // Apply to the open project / setup: replace or add design-system.md in the editor files.
      const nextFiles = [...files.filter((f) => f.path !== file.path), file]
      setFiles(nextFiles)
      // Safety net: persist the contract to the project NOW (a dedicated version) so it survives
      // reloads and is guaranteed to be fed to the next generation + design-system review pass —
      // not just held in local state.
      if (selectedProjectId && !previewingCommitId && !previewingVersionId) {
        try {
          const collaboration = latestVersion?.source_manifest_json?.collaboration
          const response = await codingApi.createVersion(selectedProjectId, {
            parent_version_id: selectedProject?.current_version_id || null,
            source_manifest_json: { files: nextFiles, summary: tl("Design system “{0}” applicato.", name), ...(collaboration ? { collaboration } : {}) },
            artifact_manifest_json: {},
            build_status: 'ready',
            review_status: 'pending',
          })
          const versionId = response.data?.id
          if (versionId) {
            setProjects((prev) => prev.map((p) => (p.id === selectedProjectId ? { ...p, current_version_id: versionId } : p)))
          }
        } catch {
          // Non-blocking: it will still be sent with the next generation from local state.
        }
      }
    } else {
      // No project context yet: start a fresh project pre-loaded with this design system.
      startNewProject()
      setFiles([file])
    }
    setSelectedPath(file.path)
    setActiveWorkbench('code')
    setError(null)
    setDesignNotice(`Design system “${name}” applicato: la prossima generazione rispetterà palette, font e forme.`)
    window.setTimeout(() => setDesignNotice(null), 6000)
  }

  // Attaches (or detaches) ML Lab models: writes ml-models.md into the knowledge base, so the code generator knows
  // they exist and how to call window.GolinelliML, and the preview gets the model payloads.
  const applyMlModels = (projects: MLLabProjectSummary[]) => {
    setMlPickerOpen(false)
    const others = files.filter((file) => file.path !== ML_MODELS_PATH)
    if (projects.length === 0) { setFiles(others); setDesignNotice(tl("Modelli ML scollegati dal progetto.")); window.setTimeout(() => setDesignNotice(null), 5000); return }
    setFiles([...others, { path: ML_MODELS_PATH, language: 'markdown', content: buildMlModelsMarkdown(projects) }])
    setSelectedPath(ML_MODELS_PATH)
    if (selectedProjectId && !previewingCommitId && !previewingVersionId) markDraftDirty()
    setDesignNotice(tl("{0}: la prossima generazione li userà con window.GolinelliML.", projects.length === 1 ? 'Modello ML collegato' : `${projects.length} modelli ML collegati`))
    window.setTimeout(() => setDesignNotice(null), 6000)
  }

  const addNewFile = () => {
    const raw = window.prompt('Nome del nuovo file (es. struttura.md, note.md). I file .md diventano knowledge base di progetto.')
    if (!raw) return
    const path = raw.trim().replace(/^\/+/, '')
    if (!path || path.includes('..')) return
    if (files.some((file) => file.path === path)) {
      setSelectedPath(path)
      setActiveWorkbench('code')
      return
    }
    const language = path.endsWith('.md') ? 'markdown'
      : path.endsWith('.css') ? 'css'
      : path.endsWith('.js') ? 'javascript'
      : path.endsWith('.html') ? 'html'
      : 'text'
    setFiles((prev) => [...prev, { path, content: '', language }])
    if (selectedProjectId && !previewingCommitId && !previewingVersionId) markDraftDirty()
    setSelectedPath(path)
    setActiveWorkbench('code')
  }

  return (
    <div className="relative flex h-full min-h-0 flex-col bg-slate-100 lg:flex-row lg:bg-transparent">
      {showDesignStudio && (
        <DesignSystemStudio
          onClose={() => setShowDesignStudio(false)}
          onApply={applyDesignSystem}
        />
      )}
      <AnimatePresence>
        {showTutorial && !isMobile && (
          <CodingLabTutorialModal
            onClose={closeTutorial}
            onCreateProject={() => {
              closeTutorial()
              startNewProject()
              setCreatePanelOpen(true)
            }}
            onOpenDesignSystem={() => {
              closeTutorial()
              setShowDesignStudio(true)
            }}
          />
        )}
      </AnimatePresence>
      {designNotice && (
        <div className="fixed bottom-4 left-1/2 z-[80] -translate-x-1/2 rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white shadow-lg">
          {designNotice}
        </div>
      )}
      {inLibrary && (
        <VibeLabLibrary
          projects={projects}
          loading={loading}
          search={projectListSearch}
          onSearch={setProjectListSearch}
          onOpen={(project) => void openProjectFromList(project as CodingProject)}
          onNew={() => startNewProject()}
          onTutorial={() => setShowTutorial(true)}
          creating={creating}
        />
      )}
      {selectedProject && selectedProject.is_owned_by_current_user && (
        <CodingCollaboratorsDialog
          open={collaboratorsOpen}
          projectId={selectedProject.id}
          onClose={() => setCollaboratorsOpen(false)}
          onSaved={() => { void loadProjects() }}
        />
      )}
      {selectedProject && (selectedProject.is_owned_by_current_user || selectedProject.my_role === 'collaborator') && (
        <>
          {selectedProject.my_role === 'collaborator' && selectedProject.main_project_id && (
            <ProposeChangesDialog
              open={proposeOpen}
              mainProjectId={selectedProject.main_project_id}
              onClose={() => setProposeOpen(false)}
              onCreated={() => { setShareUrl(tl("Proposta inviata. Chi ha creato il progetto la vedrà e potrà provarla.")); setProposalsOpen(true) }}
            />
          )}
          <PullRequestsPanel
            open={proposalsOpen}
            mainProjectId={selectedProject.main_project_id || selectedProject.id}
            isOwner={Boolean(selectedProject.is_owned_by_current_user)}
            onClose={() => setProposalsOpen(false)}
            onPreview={(prFiles, prId) => {
              setFiles(prFiles as GeneratedFile[])
              setSelectedPath(prFiles[0]?.path || 'index.html')
              setPreviewingCommitId(prId)
              setPreviewingVersionId(null)
              setActiveWorkbench('preview')
              setProposalsOpen(false)
            }}
            onMerged={() => {
              setShareUrl(tl("Proposta unita nel progetto principale. Se qualcosa non va puoi tornare indietro dalle Versioni."))
              if (selectedProjectId) void loadProjectDetail(selectedProjectId)
              void loadProjects()
            }}
            onRollback={handleRollbackVersion}
          />
        </>
      )}
      <CodingInviteDialog
        open={Boolean(inviteProject)}
        title={inviteProject?.title || ''}
        owner={inviteProject?.owner_display_name || tl("Un compagno")}
        busy={inviteBusy}
        onClose={() => setInviteProject(null)}
        onAnswer={async (decision) => {
          if (!inviteProject) return
          setInviteBusy(true)
          try {
            const response = await codingApi.answerInvitation(inviteProject.id, decision)
            const answered = response.data as CodingProject
            setInviteProject(null)
            await loadProjects()
            if (decision === 'accept') void openProjectFromList(answered)
          } catch (err: any) {
            setError(err?.response?.data?.detail || tl("Impossibile rispondere all'invito."))
            setInviteProject(null)
          } finally {
            setInviteBusy(false)
          }
        }}
      />
      {selectedProject && (
        <RefineDialog
          open={refineOpen}
          projectId={selectedProject.id}
          files={files}
          onClose={() => setRefineOpen(false)}
          onGo={(focus) => { setRefineOpen(false); if (selectedProjectId) void generateCode(selectedProjectId, undefined, undefined, undefined, { refine: { focus } }) }}
        />
      )}
      {versionsOpen && selectedProject && (
        <div className="fixed inset-0 z-[70] flex items-start justify-end bg-black/30 p-3 sm:p-4" onClick={() => setVersionsOpen(false)}>
          <div
            className="mt-12 flex h-[min(78vh,640px)] w-[400px] max-w-full flex-col overflow-hidden rounded-2xl bg-[var(--ds-popover-solid)] shadow-2xl"
            onClick={(event) => event.stopPropagation()}
            role="dialog"
            aria-label={tl("Versioni del progetto")}
          >
            <div className="flex shrink-0 items-center justify-between px-4 pt-3">
              <p className="truncate text-sm font-semibold text-[var(--text-primary)]">{selectedProject.title}</p>
              <button type="button" onClick={() => setVersionsOpen(false)} className="rounded-full p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700" aria-label={tl("Chiudi")}><X className="h-4 w-4" /></button>
            </div>
            <SidebarVersioningPanel
              className="flex min-h-0 flex-1 flex-col p-3 text-[13px]"
          selectedProject={selectedProject}
          isFork={isFork}
          upstreamStatus={upstreamStatus}
          sortedVersions={sortedVersions}
          pendingCommits={pendingCommits}
          publishing={publishing}
          onPullUpstream={handlePullUpstream}
          onRefreshCommits={() => selectedProjectId && loadProjectCommits(selectedProjectId)}
          onOpenVersion={(version) => {
            const versionFiles = version.source_manifest_json?.files || []
            setFiles(versionFiles)
            setSelectedPath(versionFiles[0]?.path || 'index.html')
            setPreviewingVersionId(version.id)
            setPreviewingCommitId(null)
            setActiveWorkbench('preview')
            setVersionsOpen(false)
          }}
          onRollbackVersion={handleRollbackVersion}
          onOpenCommit={(commit) => {
            setFiles(commit.files)
            setSelectedPath(commit.files[0]?.path || 'index.html')
            setPreviewingCommitId(commit.id)
            setPreviewingVersionId(null)
            setActiveWorkbench('preview')
            setVersionsOpen(false)
          }}
          onMergeCommit={handleMergeCommit}
            />
          </div>
        </div>
      )}

      {!inLibrary && <main className="flex min-h-0 min-w-0 flex-1 flex-col">
        {isMobile && (
          <div className="shrink-0 border-b border-slate-200 bg-white px-3 py-2">
            <div className="flex items-center gap-2">
              <SectionIllustration section="/teacher/coding" compact />
              <select
                value={selectedProjectId || ''}
                onChange={(event) => {
                  const project = projects.find((item) => item.id === event.target.value)
                  if (project) {
                    void openProjectFromList(project)
                    setMobilePane('workbench')
                  }
                }}
                className="h-11 min-w-0 flex-1 rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm font-semibold text-slate-800 outline-none focus:border-sky-400"
                aria-label={tl("Progetto Vibe Lab")}
              >
                <option value="">{loading ? tl("Caricamento…") : tl("Scegli un progetto")}</option>
                {projects.map((project) => (
                  <option key={project.id} value={project.id}>{project.title}</option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => {
                  void handleStartNewProject()
                  setMobilePane('prompt')
                }}
                disabled={creating || generating || draftSaving}
                className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-transparent bg-[image:var(--selection-active-bg)] text-[var(--selection-active-text)] disabled:opacity-40"
                aria-label={tl("Nuovo progetto")}
              >
                <Plus className="h-5 w-5" />
              </button>
            </div>
            {!createPanelOpen && (
              <div className="mt-2 grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1" role="tablist" aria-label={tl("Vista Vibe Lab")}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={mobilePane === 'prompt'}
                  onClick={() => setMobilePane('prompt')}
                  className={`min-h-10 rounded-lg text-xs font-semibold ${mobilePane === 'prompt' ? 'bg-white text-slate-950 shadow-sm' : 'text-slate-500'}`}
                >
                  Prompt
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={mobilePane === 'workbench'}
                  onClick={() => setMobilePane('workbench')}
                  className={`min-h-10 rounded-lg text-xs font-semibold ${mobilePane === 'workbench' ? 'bg-white text-slate-950 shadow-sm' : 'text-slate-500'}`}
                >
                  {tl("Codice e anteprima")}
                </button>
              </div>
            )}
          </div>
        )}
        {error && (
          <div className="border-b border-slate-200 bg-white px-4 py-2">
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700">
              {error}
            </div>
          </div>
        )}

        <div className={createPanelOpen
          ? 'flex min-h-0 flex-1 items-center justify-center overflow-y-auto bg-[var(--surface-subtle)] p-4 sm:p-8'
          : `${promptPanelOpen ? 'lg:grid-cols-[minmax(300px,0.7fr)_minmax(520px,1.3fr)]' : 'lg:grid-cols-[3.5rem_minmax(520px,1fr)]'} grid min-h-0 flex-1 grid-cols-1 overflow-hidden transition-[grid-template-columns]`
        }>
          <section className={createPanelOpen
            ? 'ui-card flex w-full max-w-2xl flex-col'
            : `${isMobile && mobilePane !== 'prompt' ? 'hidden' : 'flex'} min-h-0 flex-col bg-white shadow-[var(--ds-shadow-1)] lg:flex`
          }>
            {!createPanelOpen && <PanelHeader
              icon={MessageSquare}
              title="Prompt"
              action={(
                <button
                  type="button"
                  onClick={() => setPromptPanelOpen((value) => !value)}
                  className="hidden rounded-lg p-2 text-slate-400 hover:bg-slate-50 hover:text-slate-700 lg:block"
                  title={promptPanelOpen ? tl("Comprimi prompt") : tl("Espandi prompt")}
                >
                  {promptPanelOpen ? <PanelLeftClose className="h-4 w-4" /> : <PanelLeftOpen className="h-4 w-4" />}
                </button>
              )}
              compact={!promptPanelOpen}
            />}
            {promptPanelOpen ? (
            <>
            {createPanelOpen && (
              <div className="px-5 pt-4 sm:px-8">
                <Button type="button" variant="ghost" density="compact" onClick={() => void goToLibrary()} disabled={creating || generating} title={tl("Torna ai progetti")}>
                  <ArrowLeft className="h-4 w-4" /> {tl("Progetti")}
                </Button>
              </div>
            )}
            <div className={createPanelOpen ? 'space-y-3 p-5 sm:p-8' : 'flex-1 space-y-3 overflow-y-auto p-3'}>
              {createPanelOpen && (
              <div>
                <div className="mb-8 text-center">
                  <SectionHeading section="/teacher/coding" as="h2" className="justify-center text-xl font-semibold text-[var(--text-primary)]" subtitle={<>{tl("Descrivi cosa vuoi realizzare: Vibe Lab preparerà il progetto per te.")}</>} subtitleClassName="mt-1 hidden text-sm text-[var(--text-muted)] md:block">{tl("Cosa vuoi creare?")}</SectionHeading>
                </div>
                {selectedProject && (
                  <div className="mb-3 flex items-center justify-between gap-3">
                    <div>
                      <p className="text-xs font-semibold text-slate-700">{tl("Nuovo progetto")}</p>
                      <p className="text-xs text-slate-500">{tl("Il progetto corrente resta nello storico.")}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setCreatePanelOpen(false)}
                      className="rounded-lg p-2 text-slate-400 hover:bg-white hover:text-slate-700"
                      title={tl("Chiudi")}
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                )}
                <div>
                  <label htmlFor="vibe-project-title" className="mb-2 block text-sm font-semibold text-slate-700">{tl("Dai un nome al progetto")}</label>
                  <input
                    id="vibe-project-title"
                    value={title}
                    onChange={(event) => setTitle(event.target.value)}
                    placeholder={tl("Dai un nome al progetto")}
                    className="h-12 w-full rounded-xl border border-slate-200 bg-white px-4 text-sm font-medium text-slate-900 shadow-sm outline-none transition placeholder:text-slate-400 hover:border-slate-300 focus:border-[var(--logo-violet)] focus:shadow-[var(--ds-shadow-focus)]"
                  />
                </div>
                <div className="mt-6">
                  <label htmlFor="vibe-project-prompt" className="mb-2 block text-sm font-semibold text-slate-700">{tl("Descrivi cosa vuoi creare")}</label>
                  <textarea
                    id="vibe-project-prompt"
                    value={prompt}
                    onChange={(event) => setPrompt(event.target.value)}
                    maxLength={20000}
                    rows={7}
                    placeholder={tl("Per esempio: crea un quiz interattivo sul sistema solare…")}
                    className="min-h-40 w-full resize-none rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3 text-base text-slate-900 shadow-inner outline-none transition placeholder:text-slate-400 hover:border-slate-300 focus:border-[var(--logo-violet)] focus:bg-white focus:shadow-[var(--ds-shadow-focus)] md:text-sm"
                  />
                </div>
                <div
                  className="mt-3 space-y-2"
                  onDragOver={(event) => { if (event.dataTransfer.types.includes('Files')) event.preventDefault() }}
                  onDrop={(event) => {
                    const incoming = Array.from(event.dataTransfer.files)
                    if (incoming.length) { event.preventDefault(); void addProjectFiles(incoming) }
                  }}
                >
                  <input
                    ref={projectFilesInput}
                    type="file"
                    multiple
                    accept={`image/*,${VIBE_DOC_ACCEPT}`}
                    className="hidden"
                    onChange={(event) => { void addProjectFiles(Array.from(event.target.files || [])); event.target.value = '' }}
                  />
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <Button type="button" variant="ghost" density="compact" disabled={readingProjectFiles || creating || interviewing} onClick={() => projectFilesInput.current?.click()}>
                      {readingProjectFiles ? <Loader2 className="h-4 w-4 animate-spin" /> : <Paperclip className="h-4 w-4" />}
                      {readingProjectFiles ? tl("Leggo gli allegati…") : tl("Allega documenti e immagini")}
                    </Button>
                    <p className="text-xs text-[var(--text-secondary)]">{tl("I documenti fanno da riferimento. Indica nel brief come usare le immagini.")}</p>
                  </div>
                  {(projectDocuments.length > 0 || projectImages.length > 0) && (
                    <ul aria-label={tl("Allegati del progetto")} className="flex flex-wrap gap-2">
                      {projectDocuments.map((doc, index) => (
                        <li key={`doc-${index}`} className="ds-well flex max-w-full items-center gap-2 rounded-xl px-2 py-1 text-xs text-[var(--text-primary)]">
                          <FileCode2 className="h-4 w-4 shrink-0 text-[var(--text-secondary)]" />
                          <span className="min-w-0"><span className="block truncate" title={doc.name}>{doc.name}</span>{doc.truncated && <small className="block text-[var(--text-secondary)]">{tl("Testo letto parzialmente")}</small>}</span>
                          <Button type="button" variant="ghost" density="compact" disabled={readingProjectFiles || creating || interviewing} aria-label={tl("Rimuovi {0}", doc.name)} onClick={() => setProjectDocuments((current) => current.filter((_, i) => i !== index))}>
                            <X className="h-3 w-3" />
                          </Button>
                        </li>
                      ))}
                      {projectImages.map((image, index) => (
                        <li key={`image-${index}`} className="ds-well flex max-w-full items-center gap-2 rounded-xl px-2 py-1 text-xs text-[var(--text-primary)]">
                          <img src={image.data_url} alt="" className="h-8 w-8 shrink-0 rounded-md object-contain" />
                          <span className="min-w-0 truncate" title={image.name}>{image.name}</span>
                          <Button type="button" variant="ghost" density="compact" disabled={readingProjectFiles || creating || interviewing} aria-label={tl("Rimuovi {0}", image.name)} onClick={() => setProjectImages((current) => current.filter((_, i) => i !== index))}>
                            <X className="h-3 w-3" />
                          </Button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                {showDeepSeekDisclaimer && deepSeekConsent && (
                  <DeepSeekDisclaimer consent={deepSeekConsent} onAccept={acceptDeepSeekConsent} className="mt-3" />
                )}
                {isTeacher && !chatTurns && <div className="mt-3 space-y-3">
                  <SegmentedControl
                    label={tl('Tipo di progetto')}
                    value={platformMode ? 'platform' : 'app'}
                    onChange={(value) => setPlatformMode(value === 'platform')}
                    options={[
                      { value: 'app', label: tl('App o pagina statica'), icon: <Code2 className="h-4 w-4" />, disabled: creating || interviewing },
                      { value: 'platform', label: tl('Mini-piattaforma'), icon: <LayoutDashboard className="h-4 w-4" />, disabled: creating || interviewing },
                    ]}
                  />
                  <div className="ds-well space-y-2 rounded-2xl px-4 py-3 text-sm leading-relaxed text-[var(--text-secondary)]" aria-live="polite">
                    {platformMode ? <>
                      <p className="font-semibold text-[var(--text-primary)]">{tl('Una mini-piattaforma ha due facce collegate')}</p>
                      <ul className="list-disc space-y-1 pl-5">
                        <li><strong className="text-[var(--text-primary)]">{tl('Area docente, privata:')}</strong> ci entri solo tu (e chi inviti) dal pulsante «Gestisci». Da lì aggiungi e modifichi i contenuti e vedi attività e progressi degli studenti.</li>
                        <li><strong className="text-[var(--text-primary)]">{tl('App degli studenti:')}</strong> è ciò che vedono gli studenti della sessione che scegli. Mostra i contenuti dell’area docente: le tue modifiche li raggiungono dopo la pubblicazione.</li>
                        <li><strong className="text-[var(--text-primary)]">{tl('Anteprima reale:')}</strong> nel Vibe Lab la vedi come uno studente di test, con gli stessi dati e le stesse regole della piattaforma pubblicata.</li>
                      </ul>
                    </> : <>
                      <p className="font-semibold text-[var(--text-primary)]">{tl('Una singola app o pagina')}</p>
                      <p>{tl('Un’app o una pagina statica con tutto il contenuto scritto nel codice: la provi qui e la condividi con la classe o con un link pubblico. Non ha un’area docente né contenuti da gestire a parte: per cambiarla la modifichi o la rigeneri. Se ti serve un’area privata per aggiornare i contenuti, scegli «Mini-piattaforma».')}</p>
                    </>}
                  </div>
                </div>}
                {!chatTurns ? (
                  <div className="mt-6 flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={handleStartInterview}
                      disabled={interviewing || creating || readingProjectFiles || !prompt.trim()}
                      className="ui-cta inline-flex min-h-12 flex-1 items-center justify-center gap-2 rounded-full px-5 text-sm font-semibold transition disabled:opacity-40 md:h-11 md:min-h-0 md:flex-none"
                    >
                      {interviewing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Wand2 className="h-4 w-4" />}
                      {interviewing ? tl("Apro l'intervista...") : tl("Crea con intervista")}
                    </button>
                    <button
                      type="button"
                      onClick={() => createAndGenerate([])}
                      disabled={interviewing || creating || readingProjectFiles || !prompt.trim()}
                      className="inline-flex h-11 items-center justify-center rounded-full border border-slate-300 bg-white px-4 text-xs font-semibold text-slate-600 transition hover:border-slate-400 disabled:opacity-40"
                      title={tl("Il brief viene comunque analizzato e scomposto in milestone se è lungo")}
                    >
                      {tl("Salta intervista")}
                    </button>
                  </div>
                ) : (
                  <div className="mt-4 space-y-3 rounded-xl border border-indigo-200 bg-indigo-50/60 p-3">
                    {(() => {
                      const last = chatTurns[chatTurns.length - 1]
                      const confirming = last?.role === 'assistant' && last.kind === 'confirm'
                      const history = chatTurns.slice(0, confirming || last?.role === 'assistant' ? -1 : undefined)
                      const options = !interviewing && last?.role === 'assistant' && last.kind !== 'confirm' ? (last.suggestions || []) : []
                      return (
                        <>
                          <div className="flex items-center justify-between gap-2">
                            <p className="text-xs font-semibold text-indigo-900">
                              {confirming ? tl("Ecco cosa sto per fare") : tl("Domanda {0} di {1}", Math.min(chatStep.n, chatStep.max), chatStep.max)}
                            </p>
                            {!confirming && !interviewing && chatTurns.length > 0 && (
                              <button
                                type="button"
                                onClick={() => void askInterviewer(chatTurns, true)}
                                className="text-[11px] font-semibold text-indigo-700 underline-offset-2 hover:underline"
                              >
                                {tl("Salta e vedi il piano")}
                              </button>
                            )}
                          </div>
                          {history.length > 0 && (
                            <div className="max-h-24 space-y-1 overflow-y-auto pr-1">
                              {history.filter((turn) => turn.role === 'user').map((turn, index) => (
                                <p key={index} className="truncate rounded-lg bg-white/70 px-2 py-1 text-[11px] text-slate-600">✓ {turn.content}</p>
                              ))}
                            </div>
                          )}
                          {last?.role === 'assistant' && (
                            <div className="whitespace-pre-wrap rounded-2xl border border-indigo-100 bg-white px-3 py-2.5 text-xs leading-relaxed text-slate-800">
                              {last.content}
                            </div>
                          )}
                          {interviewing && (
                            <div className="flex items-center gap-2 text-xs text-indigo-700"><Loader2 className="h-3.5 w-3.5 animate-spin" />{tl("Sto pensando…")}</div>
                          )}
                          {!interviewing && (chatTurns.length === 0 || last?.role === 'user') && (
                            <button
                              type="button"
                              onClick={() => void askInterviewer(chatTurns)}
                              className="rounded-full border border-indigo-300 bg-white px-3 py-1 text-[11px] font-semibold text-indigo-700"
                            >
                              {tl("Riprova")}
                            </button>
                          )}
                          {!interviewing && last?.role === 'assistant' && last.kind === 'style' && last.styleOptions && (
                            <StyleDirectionPicker
                              options={last.styleOptions}
                              onPick={(option) => void sendChatAnswer(option.answer)}
                              onSurprise={() => void sendChatAnswer(tl("Scegli tu la direzione visiva: deve essere specifica per questo soggetto e questo pubblico, non generica."))}
                            />
                          )}
                          {options.length > 0 && (
                            <div className="flex flex-wrap gap-1.5">
                              {options.map((option) => (
                                <button
                                  key={option}
                                  type="button"
                                  onClick={() => void sendChatAnswer(option)}
                                  className="rounded-full border border-indigo-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-indigo-700 transition hover:border-indigo-400"
                                >
                                  {option}
                                </button>
                              ))}
                            </div>
                          )}
                          {confirming ? (
                            <div className="space-y-2">
                              <div className="flex gap-2">
                                <button
                                  type="button"
                                  onClick={() => createAndGenerate(chatTurns)}
                                  disabled={creating || generating || interviewing || readingProjectFiles}
                                  className="inline-flex h-10 flex-1 items-center justify-center gap-2 rounded-full border border-transparent bg-[image:var(--selection-active-bg)] px-3 text-xs font-semibold text-[var(--selection-active-text)] transition disabled:opacity-40"
                                >
                                  {creating || generating ? <Loader2 className="h-4 w-4 animate-spin" /> : <Wand2 className="h-4 w-4" />}
                                  {specBusy ? tl("Scrivo le specifiche…") : tl("Sì, parti")}
                                </button>
                              </div>
                              <div className="flex gap-2">
                                <input
                                  value={chatInput}
                                  onChange={(event) => setChatInput(event.target.value)}
                                  onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void sendChatAnswer(chatInput) } }}
                                  disabled={interviewing || creating}
                                  placeholder={tl("Vuoi cambiare qualcosa? Scrivilo qui…")}
                                  className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs outline-none focus:border-indigo-400"
                                />
                                <button
                                  type="button"
                                  onClick={() => void sendChatAnswer(chatInput)}
                                  disabled={interviewing || creating || !chatInput.trim()}
                                  className="inline-flex h-9 items-center justify-center rounded-lg bg-indigo-600 px-3 text-xs font-semibold text-white disabled:opacity-40"
                                >
                                  {tl("Modifica")}
                                </button>
                              </div>
                            </div>
                          ) : (
                            <div className="flex gap-2">
                              <input
                                value={chatInput}
                                onChange={(event) => setChatInput(event.target.value)}
                                onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void sendChatAnswer(chatInput) } }}
                                disabled={interviewing || creating}
                                placeholder={tl("Rispondi con parole tue…")}
                                className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs outline-none focus:border-indigo-400"
                              />
                              <button
                                type="button"
                                onClick={() => void sendChatAnswer(chatInput)}
                                disabled={interviewing || creating || !chatInput.trim()}
                                className="inline-flex h-9 items-center justify-center rounded-lg bg-indigo-600 px-3 text-xs font-semibold text-white disabled:opacity-40"
                              >
                                {tl("Invia")}
                              </button>
                            </div>
                          )}
                        </>
                      )
                    })()}
                  </div>
                )}
              </div>
              )}

              {projectDetail && (
                <div className="space-y-2">
                  <h3 className="text-xs font-semibold text-[var(--text-muted)]">{tl("Conversazione")}</h3>
                  {projectDetail.messages.length === 0 ? (
                    <p className="rounded-lg border border-slate-200 bg-white p-2 text-sm text-slate-400">{tl("Nessun messaggio.")}</p>
                  ) : (
                    projectDetail.messages.map((item) => (
                      <ConversationBubble
                        key={item.id}
                        item={item}
                        onShowFileDiff={handleShowFileDiff}
                      />
                    ))
                  )}
                  {buildPlan && buildPlan.projectId === selectedProjectId && buildPlan.milestones.length > 1 && (
                    <div className="rounded-2xl border border-indigo-200 bg-indigo-50 p-3 text-xs text-indigo-900">
                      <p className="font-semibold">
                        {tl("Progetto a tappe")} · {generating ? tl("in corso") : tl("interrotto")} · {tl("tappa")} {buildPlan.next + 1} {tl("di")} {buildPlan.milestones.length}
                      </p>
                      <ol className="mt-1 list-decimal space-y-0.5 pl-4">
                        {buildPlan.milestones.map((m, i) => (
                          <li key={i} className={i < buildPlan.next ? 'text-slate-400 line-through' : i === buildPlan.next ? 'font-semibold' : ''}>{m.title}</li>
                        ))}
                      </ol>
                      {!generating && (
                        <button type="button" onClick={() => void resumeBuildPlan()} className="mt-2 rounded-full bg-indigo-600 px-3 py-1 font-semibold text-white">
                          {tl("Continua dalla tappa")} {buildPlan.next + 1}
                        </button>
                      )}
                    </div>
                  )}
                  {generating && (
                    <div className="sticky bottom-0 z-20 rounded-2xl border border-[color:var(--border-subtle)] bg-white/95 p-2 shadow-[var(--shadow-lg)] backdrop-blur-xl">
                      <LiveGenerationPanel status={liveStatus} reasoning={liveReasoning} thinking={liveThinking} quality={liveQuality} plan={livePlan} files={liveFiles} mode={generationMode} onStop={stopGeneration} />
                    </div>
                  )}
                  <div ref={conversationEndRef} />
                </div>
              )}
            </div>
            {!createPanelOpen && <div className="border-t border-slate-100 bg-white/90 p-3">
              {showDeepSeekDisclaimer && deepSeekConsent && (
                <DeepSeekDisclaimer consent={deepSeekConsent} onAccept={acceptDeepSeekConsent} className="mb-2" />
              )}
              <div
                className="ui-search rounded-[24px] px-3 py-2"
                onDrop={handleComposerDrop}
                onDragOver={(event) => { if (event.dataTransfer?.types?.includes('Files')) event.preventDefault() }}
              >
                {(attachedImages.length > 0 || attachedDocs.length > 0 || attaching) && (
                  <div className="mb-2 flex flex-wrap items-center gap-1.5">
                    {attachedImages.map((src, index) => (
                      <span key={`img-${index}`} className="relative inline-block">
                        <img src={src} alt={tl("Allegato {0}", index + 1)} className="h-12 w-12 rounded-lg object-cover" />
                        <button
                          type="button"
                          aria-label={tl("Rimuovi allegato")}
                          onClick={() => { attachedImagesRef.current = attachedImagesRef.current.filter((_, i) => i !== index); setAttachedImages(attachedImagesRef.current) }}
                          className="absolute -right-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-slate-800 text-white"
                        ><X className="h-3 w-3" /></button>
                      </span>
                    ))}
                    {attachedDocs.map((doc, index) => (
                      <span key={`doc-${index}`} className="inline-flex max-w-[11rem] items-center gap-1 rounded-full bg-[var(--logo-violet-10)] py-1 pl-2.5 pr-1 text-[11px] font-semibold text-[var(--logo-violet-strong)]" title={doc.truncated ? tl("Documento lungo: letto solo l’inizio") : doc.name}>
                        <FileCode2 className="h-3 w-3 shrink-0" />
                        <span className="truncate">{doc.name}</span>
                        <button
                          type="button"
                          aria-label={tl("Rimuovi allegato")}
                          onClick={() => { attachedDocsRef.current = attachedDocsRef.current.filter((_, i) => i !== index); setAttachedDocs(attachedDocsRef.current) }}
                          className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full hover:bg-[var(--logo-violet-22)]"
                        ><X className="h-3 w-3" /></button>
                      </span>
                    ))}
                    {attaching && <Loader2 className="h-4 w-4 animate-spin text-slate-400" />}
                  </div>
                )}
                <div className="flex items-center gap-2">
                <input
                  ref={attachInputRef}
                  type="file"
                  multiple
                  accept={`image/*,${VIBE_DOC_ACCEPT}`}
                  className="hidden"
                  onChange={(event) => { void addAttachments(Array.from(event.target.files || [])); event.target.value = '' }}
                />
                <button
                  type="button"
                  onClick={() => attachInputRef.current?.click()}
                  disabled={!selectedProjectId || attaching}
                  title={tl("Allega screenshot o documenti (PDF, Word…) — puoi anche incollare o trascinare")}
                  aria-label={tl("Allega file")}
                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl text-slate-500 transition-colors hover:bg-[var(--logo-violet-10)] disabled:opacity-40"
                >
                  <Paperclip className="h-4 w-4" />
                </button>
                <textarea
                  value={message}
                  onChange={(event) => setMessage(event.target.value)}
                  onPaste={handleComposerPaste}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && !event.shiftKey) {
                      event.preventDefault()
                      handleSendMessage()
                    }
                  }}
                  disabled={!selectedProjectId}
                  rows={2}
                  placeholder={tl("Chiedi una modifica al progetto…")}
                  className="min-w-0 flex-1 resize-none border-0 bg-transparent px-1 py-2 text-sm leading-snug text-slate-700 outline-none placeholder:text-slate-400 disabled:cursor-not-allowed disabled:text-slate-400"
                />
                <button
                  type="button"
                  onClick={handleSendMessage}
                  disabled={sending || attaching || !selectedProjectId || (!message.trim() && attachedImages.length === 0 && attachedDocs.length === 0)}
                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl border border-[var(--logo-violet-22)] bg-[var(--logo-violet-10)] text-[var(--logo-violet-strong)] transition-colors hover:bg-[var(--logo-violet-22)] disabled:opacity-40"
                >
                  {sending || generating ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                </button>
                </div>
              </div>
            </div>}
            </>
            ) : (
              <div className="hidden flex-1 items-center justify-center lg:flex">
                <button
                  type="button"
                  onClick={() => setPromptPanelOpen(true)}
                  className="rounded-lg p-2 text-slate-400 hover:bg-slate-50 hover:text-slate-700"
                  title={tl("Espandi prompt")}
                >
                  <MessageSquare className="h-4 w-4" />
                </button>
              </div>
            )}
          </section>

          {!createPanelOpen && <section className={`${isMobile && mobilePane !== 'workbench' ? 'hidden' : 'flex'} min-h-0 flex-col lg:flex ${activeWorkbench === 'code' ? 'bg-slate-950 text-slate-100' : 'bg-white text-slate-900'}`}>
            <div className={`flex min-h-12 items-center gap-2 overflow-x-auto border-b px-2 md:gap-3 md:px-4 ${activeWorkbench === 'code' ? 'border-white/10 bg-slate-900' : 'border-slate-100 bg-white'}`}>
              {!isMobile && (
                <>
                  <CodingToolbarIconButton
                    icon={<ArrowLeft className="h-4 w-4" />}
                    label={tl("Progetti")}
                    onClick={() => void goToLibrary()}
                    disabled={creating || generating || draftSaving}
                    title={generating ? tl("Attendi la fine della generazione") : tl("Torna ai progetti")}
                    dark={activeWorkbench === 'code'}
                  />
                  {selectedProject && (
                    <span className={`max-w-[14rem] shrink truncate text-sm font-semibold ${activeWorkbench === 'code' ? 'text-slate-100' : 'text-[var(--text-primary)]'}`} title={selectedProject.title}>
                      {selectedProject.title}
                    </span>
                  )}
                </>
              )}
              <div className="ml-auto flex min-w-0 items-center gap-2">
                <div className={`inline-flex shrink-0 rounded-[var(--selection-radius)] border p-1 ${activeWorkbench === 'code' ? 'border-white/10 bg-white/5' : 'border-slate-200 bg-slate-100'}`}>
                  <CodingToolbarIconButton
                    icon={<FileCode2 className="h-4 w-4" />}
                    label={tl("Codice")}
                    active={activeWorkbench === 'code'}
                    onClick={() => setActiveWorkbench('code')}
                    dark={activeWorkbench === 'code'}
                  />
                  <CodingToolbarIconButton
                    icon={<Eye className="h-4 w-4" />}
                    label={tl("Anteprima")}
                    active={activeWorkbench === 'preview'}
                    onClick={() => setActiveWorkbench('preview')}
                    dark={activeWorkbench === 'code'}
                  />
                </div>
              {activeWorkbench === 'code' && selectedProjectId && (
                <div className="text-[11px] font-semibold text-slate-400">
                  {draftSaving
                    ? tl("Salvataggio...")
                    : draftDirty
                      ? tl("Modifiche non salvate")
                      : draftSavedAt
                        ? tl("Salvato {0}", draftSavedAt.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' }))
                        : tl("Salvato sul server")}
                </div>
              )}
              {activeWorkbench === 'preview' && hasPreview && (
                <div className="flex min-w-0 items-center gap-2 overflow-x-auto py-1">
                  <div className="inline-flex shrink-0 rounded-[var(--selection-radius)] border border-slate-200 bg-slate-100 p-1">
                    {!isMobile && <CodingToolbarIconButton
                      icon={<MonitorPlay className="h-4 w-4" />}
                      label="Desktop"
                      active={previewDevice === 'desktop'}
                      onClick={() => setPreviewDevice('desktop')}
                      title={tl("Anteprima desktop")}
                    />}
                    <CodingToolbarIconButton
                      icon={<Smartphone className="h-4 w-4" />}
                      label="Mobile"
                      active={previewDevice === 'mobile'}
                      onClick={() => setPreviewDevice('mobile')}
                      title={tl("Anteprima mobile")}
                    />
                  </div>
                  {isFork && selectedProject?.my_role !== 'collaborator' && (
                    <CodingToolbarIconButton
                      icon={publishing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Share2 className="h-4 w-4" />}
                      label="Commit"
                      onClick={handleCommitToCreator}
                      disabled={!selectedProjectId || publishing}
                      tone="success"
                      title="Commit to creator"
                    />
                  )}
                  {isReactPreview && (
                    <CodingToolbarIconButton
                      icon={visualReview?.status === 'reviewing' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Eye className="h-4 w-4" />}
                      label={tl("Revisione")}
                      onClick={() => { void runVisualReview() }}
                      disabled={!selectedProjectId || generating || visualReview?.status === 'reviewing'}
                      title={tl("Revisione visiva con screenshot")}
                    />
                  )}
                  <CodingToolbarMenu
                    label={tl("Condividi")}
                    items={[
                      { key: 'class', icon: <Users className="h-4 w-4" />, label: tl("Condividi in classe"), hint: tl("I compagni possono aprirlo e copiarlo"), disabled: !selectedProjectId || publishing, onSelect: () => void handleShareProject() },
                      ...(!files.some((file) => file.path === 'platform.json') ? [
                        { key: 'publish', icon: <Globe className="h-4 w-4" />, label: tl("Pubblica con un link"), hint: tl("Link pubblico e codice da incorporare"), disabled: !selectedProjectId || publishing, onSelect: () => void handlePublishProject() },
                      ] : []),
                      ...(isTeacher && selectedProject?.is_owned_by_current_user ? [
                        ...(files.some((file) => file.path === 'platform.json') ? [
                          { key: 'platform-publish', icon: <Globe className="h-4 w-4" />, label: tl('Pubblica'), hint: tl("App studenti e pannello docente, sulla sessione scelta"), disabled: publishing || generating, onSelect: () => void handlePlatformPublish() },
                          { key: 'platform-admin', icon: <Code2 className="h-4 w-4" />, label: tl('Gestisci'), hint: tl("Pannello docente, dati e progressi"), disabled: publishing, onSelect: () => void handleManagedPlatform(false) },
                        ] : [
                          { key: 'platform-prepare', icon: <Wand2 className="h-4 w-4" />, label: tl('Prepara come piattaforma'), disabled: publishing || generating || !files.length, onSelect: () => void generateCode(selectedProjectId!, '[VIBE_PLATFORM] Trasforma il progetto in una piattaforma Golinelli.ai: App.tsx per gli studenti, Admin.tsx per il docente, platform.json per i dati. Niente login, niente dati demo; conserva le funzioni esistenti.') },
                        ]),
                      ] : []),
                      { key: 'zip', icon: <Download className="h-4 w-4" />, label: tl("Scarica ZIP"), hint: tl("Sorgenti e Docker compose"), disabled: !selectedProjectId || downloadingZip || publishing, onSelect: () => void handleDownloadZip() },
                    ]}
                    trigger={({ open, toggle }) => (
                      <CodingToolbarIconButton
                        icon={publishing || downloadingZip ? <Loader2 className="h-4 w-4 animate-spin" /> : <Share2 className="h-4 w-4" />}
                        label={tl("Condividi")}
                        active={open}
                        onClick={toggle}
                        disabled={!selectedProjectId}
                        title={tl("Condividi, pubblica o scarica")}
                      />
                    )}
                  />
                  <CodingToolbarIconButton
                    icon={<Maximize2 className="h-4 w-4" />}
                    label={tl("Schermo")}
                    onClick={openPreviewFullscreen}
                    title={tl("Pagina intera")}
                  />
                </div>
              )}
              {platformPublished && platformOutdated && (
                <Button tone="accent" surface="soft" size="sm" className="shrink-0 gap-1.5" disabled={publishing || generating}
                  onClick={() => void handlePlatformPublish()}
                  title={tl("Le ultime modifiche non sono ancora visibili agli studenti né in Gestisci: pubblicale")}>
                  {publishing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Globe className="h-4 w-4" />}{tl("Pubblica modifiche")}
                </Button>
              )}
              {isPlatformProject && !platformPublished && isTeacher && selectedProject?.is_owned_by_current_user && (
                <Button tone="accent" surface="solid" size="sm" className="shrink-0 gap-1.5" disabled={publishing || generating || !files.length}
                  onClick={() => void handlePlatformPublish()}
                  title={tl("Pubblica la piattaforma: gli studenti della sessione potranno aprirla e tu potrai gestirne i contenuti")}>
                  {publishing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Globe className="h-4 w-4" />}{tl("Pubblica")}
                </Button>
              )}
              {platformPublished && (
                <Button tone="accent" surface="solid" size="sm" className="shrink-0 gap-1.5" disabled={publishing}
                  onClick={() => void handleManagedPlatform(false)}
                  title={tl("Area docente privata: aggiungi e modifica i contenuti che gli studenti vedono dopo la pubblicazione")}>
                  <LayoutDashboard className="h-4 w-4" />{tl("Gestisci contenuti")}
                </Button>
              )}
              {selectedProject && (
                <div className="flex shrink-0 items-center gap-1.5">
                  <CodingTeamAvatars
                    members={team}
                    dark={activeWorkbench === 'code'}
                    onClick={selectedProject.is_owned_by_current_user ? () => setCollaboratorsOpen(true) : undefined}
                  />
                  {selectedProject.is_owned_by_current_user && (
                    <CodingToolbarIconButton
                      icon={<Users className="h-4 w-4" />}
                      label={tl("Collabora")}
                      onClick={() => setCollaboratorsOpen(true)}
                      disabled={!selectedProjectId}
                      title={tl("Invita compagni a lavorare con te")}
                      dark={activeWorkbench === 'code'}
                    />
                  )}
                  {selectedProject.is_owned_by_current_user && (selectedProject.collaborator_count ?? 0) > 0 && (
                    <CodingToolbarIconButton
                      icon={<GitBranch className="h-4 w-4" />}
                      label={(selectedProject.open_pr_count ?? 0) > 0 ? tl("Proposte · {0}", selectedProject.open_pr_count) : tl("Proposte")}
                      onClick={() => setProposalsOpen(true)}
                      title={tl("Rivedi le modifiche proposte dai collaboratori")}
                      dark={activeWorkbench === 'code'}
                    />
                  )}
                  {selectedProject.my_role === 'collaborator' && selectedProject.main_project_id && (
                    <>
                      <CodingToolbarIconButton
                        icon={<GitBranch className="h-4 w-4" />}
                        label={tl("Proponi")}
                        onClick={() => setProposeOpen(true)}
                        disabled={!selectedProjectId || draftDirty || draftSaving}
                        tone="success"
                        title={tl("Proponi le modifiche a chi ha creato il progetto")}
                      />
                      <CodingToolbarIconButton
                        icon={<RotateCcw className="h-4 w-4" />}
                        label={tl("Proposte")}
                        onClick={() => setProposalsOpen(true)}
                        title={tl("Le mie proposte")}
                        dark={activeWorkbench === 'code'}
                      />
                    </>
                  )}
                  <CodingToolbarIconButton
                    icon={<History className="h-4 w-4" />}
                    label={`${tl("Versioni")}${sortedVersions.length ? ` · ${sortedVersions.length}` : ''}${pendingCommits.length ? ` · ${pendingCommits.length} commit` : ''}`}
                    onClick={() => setVersionsOpen(true)}
                    title={tl("Versioni, commit e aggiornamenti")}
                    dark={activeWorkbench === 'code'}
                  />
                  {files.length > 0 && isReactProject(files) && (
                    <CodingToolbarMenu
                      label={tl("Altro")}
                      items={[
                        { key: 'refine', icon: <Wand2 className="h-4 w-4" />, label: tl("Rifinisci"), hint: tl("Completa le funzioni mancanti e corregge i difetti"), disabled: generating || creating || draftSaving, onSelect: () => setRefineOpen(true) },
                      ]}
                      trigger={({ open, toggle }) => (
                        <CodingToolbarIconButton
                          icon={<MoreHorizontal className="h-4 w-4" />}
                          label={tl("Altro")}
                          active={open}
                          onClick={toggle}
                          dark={activeWorkbench === 'code'}
                        />
                      )}
                    />
                  )}
                </div>
              )}
              </div>
            </div>
            {activeWorkbench === 'preview' && publication && (
              <PublicationBanner url={publication.url} onClose={() => setPublication(null)} />
            )}
            <Dialog open={!!platformSessions} onOpenChange={(open) => { if (!open) setPlatformSessions(null) }}>
              <DialogContent size="md" surface="base" className="max-h-[80vh] overflow-y-auto">
                <DialogHeader><DialogTitle>{tl("Su quale sessione pubblichi?")}</DialogTitle></DialogHeader>
                <p className="text-sm text-[var(--text-secondary)]">{tl("Solo gli studenti della sessione scelta potranno aprire la piattaforma.")}</p>
                <div className="mt-3 flex flex-col gap-2">
                  {(platformSessions ?? []).length === 0 && <p className="text-sm text-[var(--text-secondary)]">{tl("Non hai sessioni attive: creane una dalla sezione Classi.")}</p>}
                  {(platformSessions ?? []).map((target) => (
                    <button key={target.id} type="button" disabled={publishing} onClick={() => void handlePlatformPublish(target.id)}
                      className="ds-control flex flex-col items-start gap-0.5 rounded-2xl px-4 py-3 text-left disabled:opacity-60">
                      <span className="text-sm font-semibold">{target.title}</span>
                      {target.class_name && <span className="text-xs text-[var(--text-secondary)]">{target.class_name}</span>}
                    </button>
                  ))}
                </div>
              </DialogContent>
            </Dialog>
            {activeWorkbench === 'preview' && shareUrl && (
              <div className="border-b border-[rgba(62,169,244,0.18)] bg-[rgba(62,169,244,0.075)] px-4 py-2 text-xs font-semibold text-[var(--logo-blue-strong)]">
                {shareUrl}
              </div>
            )}
            {activeWorkbench === 'preview' && previewingCommitId && (
              <div className="border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs font-semibold text-amber-900">
                <span>{tl("Stai provando una proposta: il progetto principale non è cambiato finché non premi «Unisci al principale».")}</span>
                <button type="button" onClick={() => { if (selectedProjectId) void loadProjectDetail(selectedProjectId) }} className="ml-3 font-semibold underline">{tl("Esci dalla prova")}</button>
              </div>
            )}
            {activeWorkbench === 'preview' && previewingVersionId && !previewingCommitId && (
              <div className="border-b border-sky-200 bg-sky-50 px-4 py-2 text-xs font-semibold text-sky-900">
                {tl("Stai visualizzando una versione storica. Usa Rollback per renderla la versione corrente.")}
              </div>
            )}
            {/* Both panels stay mounted and are toggled via CSS (not conditional rendering) so
                switching Code <-> Preview never tears down the live Sandpack bundler/iframe. */}
            <div className={activeWorkbench === 'code' ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}>
              <div className="flex items-center gap-1 overflow-x-auto border-b border-white/10 bg-slate-900 p-2 md:hidden">
                {files.length === 0 && (
                  <span className="px-2 py-1 text-xs text-slate-500">{tl("Nessun file — aggiungi contesto o genera")}</span>
                )}
                {files.map((file) => (
                  <button
                    key={file.path}
                    type="button"
                    onClick={() => setSelectedPath(file.path)}
                    className={`shrink-0 rounded-lg px-3 py-1.5 text-xs font-semibold ${
                      selectedFile?.path === file.path ? 'bg-white text-slate-950' : 'bg-white/5 text-slate-300 hover:bg-white/10'
                    }`}
                  >
                    <span>{file.path}</span>
                    {file.path === 'description.md' && (
                      <span className={`ml-2 rounded-full px-1.5 py-0.5 text-[9px] font-semibold ${
 selectedFile?.path === file.path ? 'bg-slate-200 text-slate-700': 'bg-white/10 text-slate-400'
 }`}>
                        auto
                      </span>
                    )}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={addNewFile}
                  title={tl("Aggiungi file di contesto (knowledge base di progetto)")}
                  className="ml-1 inline-flex shrink-0 items-center gap-1 rounded-lg border border-dashed border-white/20 bg-white/5 px-2 py-1.5 text-xs font-semibold text-slate-300 hover:bg-white/10"
                >
                  <Plus className="h-3.5 w-3.5" />
                  {tl("File")}
                </button>
                <button
                  type="button"
                  onClick={() => setMlPickerOpen(true)}
                  title={tl("Collega modelli del Lab ML (pose, gesti delle mani, immagini) a questo progetto")}
                  className={`ml-1 inline-flex shrink-0 items-center gap-1 rounded-lg border px-2 py-1.5 text-xs font-semibold hover:bg-white/10 ${mlModels.length ? 'border-violet-400/60 bg-violet-500/15 text-violet-200' : 'border-dashed border-white/20 bg-white/5 text-slate-300'}`}
                >
                  <Brain className="h-3.5 w-3.5" />
                  {tl("Modelli ML")}{mlModels.length ? ` · ${mlModels.length}` : ''}
                </button>
              </div>
              <div className="flex min-h-0 flex-1">
              <ProjectFileTree
                files={inspectorFiles}
                selectedPath={selectedFile?.path}
                onSelect={(path) => {
                  if (liveCodeActive) {
                    // A click while the agents write pins that file instead of following the writer.
                    liveFollowRef.current = false
                    setLiveSelectedPath(path)
                  }
                  setSelectedPath(path)
                }}
                onAddFile={addNewFile}
                writingPaths={liveCodeActive ? new Set(liveFiles.filter((file) => file.status === 'writing').map((file) => file.path)) : undefined}
              />
              <div className="min-h-0 min-w-0 flex-1 p-3">
                {selectedFile ? (
                  selectedFileIsGeneratedDescription ? (
                    <GeneratedDescriptionPreview file={selectedFile} />
                  ) : (
                    <HighlightedCodeEditor file={selectedFile} onChange={updateSelectedFile} live={liveCodeActive && liveContents[selectedFile.path] !== undefined} />
                  )
                ) : (
                  <div className="flex h-full items-center justify-center rounded-xl border border-dashed border-white/10 text-sm text-slate-500">
                    {tl("Crea un progetto per vedere il codice.")}
                  </div>
                )}
              </div>
              </div>
            </div>
            {selectedProjectId && files.length > 0 && <p role="status" className="px-3 py-1 text-xs text-[var(--text-secondary)]">{tl(vibeValidationLabel(draftDirty ? null : validation))}</p>}
            {showStudentPreview && platformId && (
              <div className={`flex min-h-0 flex-1 flex-col bg-white ${previewDevice === 'mobile' && !isMobile ? 'mx-auto my-4 h-[844px] max-h-full w-[390px] max-w-full flex-none overflow-hidden rounded-[32px] border-[10px] border-slate-950 shadow-2xl ring-1 ring-slate-900/20' : ''}`}>
                <PlatformStudentPreview platformId={platformId} reloadKey={studentPreviewNonce} />
              </div>
            )}
            <div className={activeWorkbench === 'preview' && !showStudentPreview ? `flex min-h-0 flex-1 bg-slate-100 ${previewDevice === 'mobile' && !isMobile ? 'items-start justify-center overflow-auto p-4' : ''}` : 'hidden'}>
            {isReactPreview && files.length > 0 ? (
              <div ref={previewFrameRef} className={`relative flex min-h-0 ${previewDevice === 'mobile' && !isMobile ? 'h-[844px] max-h-full w-[390px] max-w-full shrink-0 overflow-hidden rounded-[32px] border-[10px] border-slate-950 bg-white shadow-2xl ring-1 ring-slate-900/20' : 'flex-1'}`}>
                <CodingSandpackPreview
                  key={`${previewIdentityKey}:${mediaReloadNonce}`}
                  files={files}
                  mlModels={mlModels}
                  enableInspector
                  forceVerticalScroll={isMobile}
                  className="h-full w-full"
                  onErrors={handlePreviewErrors}
                  onReady={handlePreviewReady}
                />
                <VerifyStatusPill
                  state={autoFixing || (generating && generationMode === 'fix') ? 'fixing' : verifyState}
                  attempt={autoFixAttempts.current}
                  maxAttempts={MAX_AUTO_FIX}
                  errors={verifyErrors}
                  onRetry={retryAutoFix}
                  onDismiss={() => setVerifyState('idle')}
                />
                {mediaStatus && (
                  <MediaPermissionBanner
                    status={mediaStatus}
                    onReload={() => { setMediaStatus(null); setMediaReloadNonce((value) => value + 1) }}
                    onAllow={() => { void requestHostMedia() }}
                    hostBlocked={hostMediaBlocked}
                    onClose={() => setMediaStatus(null)}
                  />
                )}
{visionError && (
                  <div className="pointer-events-none absolute inset-x-0 bottom-14 z-20 flex justify-center p-2">
                    <div className="pointer-events-auto flex w-full max-w-lg items-start gap-2 rounded-2xl bg-white/95 p-3 text-xs text-slate-700 shadow-2xl ring-1 ring-amber-200 backdrop-blur" role="alert">
                      <span className="mt-0.5 h-2.5 w-2.5 shrink-0 rounded-full bg-amber-500" />
                      <div className="min-w-0 flex-1">
                        <p className="font-semibold text-slate-900">{tl("Riconoscimento visivo:")} {visionError.context || tl("errore")}</p>
                        <p className="mt-1 break-words font-mono leading-5">{visionError.error}</p>
                      </div>
                      <button type="button" onClick={() => setVisionError(null)} className="rounded-full p-1 text-slate-400 hover:bg-slate-100" aria-label={tl("Chiudi")}><X className="h-3.5 w-3.5" /></button>
                    </div>
                  </div>
                )}
                {isMobile && (
                  <button
                    type="button"
                    onClick={openPreviewFullscreen}
                    className="absolute bottom-3 right-3 z-10 inline-flex h-11 items-center gap-1.5 rounded-full bg-slate-900/85 px-4 text-xs font-semibold text-white shadow-lg backdrop-blur active:scale-95"
                    aria-label={tl("Apri l’app a schermo intero")}
                  >
                    <Maximize2 className="h-4 w-4" /> {tl("Schermo intero")}
                  </button>
                )}
                {verifyState === 'idle' && !generating && visualReview && (
                  <VisualReviewCard review={visualReview} onApply={applyVisualFixes} onClose={() => setVisualReview(null)} />
                )}
                {imageJobStatus && <ImageJobStatusOverlay status={imageJobStatus.status} message={imageJobStatus.message} />}
                {previewLoading && <PreviewLoadingSplash />}
              </div>
            ) : previewHtml ? (
              <div className={`relative flex min-h-0 ${previewDevice === 'mobile' && !isMobile ? 'h-[844px] max-h-full w-[390px] max-w-full shrink-0 overflow-hidden rounded-[32px] border-[10px] border-slate-950 bg-white shadow-2xl ring-1 ring-slate-900/20' : 'flex-1'}`}>
                <CodingSandpackPreview
                  key={`${previewKey}:${previewNonce}`}
                  staticHtml={previewHtml}
                  forceVerticalScroll={isMobile}
                  className="h-full w-full"
                />
                {imageJobStatus && <ImageJobStatusOverlay status={imageJobStatus.status} message={imageJobStatus.message} />}
                {previewLoading && <PreviewLoadingSplash />}
              </div>
            ) : (
            <div className="flex flex-1 items-center justify-center p-6">
              <div className="w-full max-w-sm rounded-2xl border border-dashed border-slate-300 bg-slate-50 p-6 text-center">
                <Bot className="mx-auto h-8 w-8 text-slate-400" />
                <h3 className="mt-3 text-sm font-semibold text-slate-800">{tl("Preview non ancora generata")}</h3>
                <p className="mt-2 text-xs leading-relaxed text-slate-500">
                  {tl("Scrivi un prompt e genera una mini app. L'anteprima interattiva apparira qui.")}
                </p>
                {projectDetail?.versions?.[0] && (
                  <div className="mt-4 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-500">
                    {tl("Versione")} {projectDetail.versions[0].version_number} · build {projectDetail.versions[0].build_status}
                  </div>
                )}
              </div>
            </div>
            )}
            </div>
          </section>}
        </div>
      </main>}
      {previewFullscreen && hasPreview && (
        <div className="fixed inset-0 z-50 flex flex-col bg-white" style={{ height: '100dvh' }}>
          {isMobile ? (
            // Standalone-app look: the generated app owns the whole screen; only two small floating controls remain.
            <div className="pointer-events-none absolute right-2 z-30 flex gap-2" style={{ top: 'max(env(safe-area-inset-top), 8px)' }}>
              <button
                type="button"
                onClick={() => { setMediaStatus(null); setMediaReloadNonce((value) => value + 1); setFullscreenNonce((value) => value + 1) }}
                className="pointer-events-auto flex h-10 w-10 items-center justify-center rounded-full bg-slate-900/70 text-white shadow-lg backdrop-blur active:scale-95"
                aria-label={tl("Ricarica app")}
              >
                <RefreshCw className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={closePreviewFullscreen}
                className="pointer-events-auto flex h-10 w-10 items-center justify-center rounded-full bg-slate-900/70 text-white shadow-lg backdrop-blur active:scale-95"
                aria-label={tl("Esci dalla schermata intera")}
              >
                <X className="h-5 w-5" />
              </button>
            </div>
          ) : (
            <div className="flex h-12 shrink-0 items-center justify-between border-b border-slate-200 bg-white px-4">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                <Eye className="h-4 w-4" />
                {tl("Anteprima")}
              </div>
              <button
                type="button"
                onClick={closePreviewFullscreen}
                className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                title={tl("Chiudi anteprima")}
              >
                <X className="h-5 w-5" />
              </button>
            </div>
          )}
          <div className="relative flex min-h-0 flex-1 flex-col" style={isMobile ? { paddingBottom: 'env(safe-area-inset-bottom)' } : undefined}>
            {isReactPreview ? (
              <CodingSandpackPreview key={`fullscreen:${previewIdentityKey}:${mediaReloadNonce}:${fullscreenNonce}`} files={files} mlModels={mlModels} enableInspector={false} forceVerticalScroll={isMobile} className="min-h-0 flex-1" />
            ) : (
              <CodingSandpackPreview
                key={`fullscreen:${previewKey}:${fullscreenNonce}:${mediaReloadNonce}`}
                staticHtml={fullscreenPreviewHtml}
                forceVerticalScroll={isMobile}
                className="min-h-0 flex-1"
              />
            )}
            {mediaStatus && (
              <MediaPermissionBanner
                status={mediaStatus}
                onReload={() => { setMediaStatus(null); setMediaReloadNonce((value) => value + 1); setFullscreenNonce((value) => value + 1) }}
                onAllow={() => { void requestHostMedia() }}
                hostBlocked={hostMediaBlocked}
                onClose={() => setMediaStatus(null)}
              />
            )}
          </div>
        </div>
      )}
      {mlPickerOpen && (
        <MlModelPicker
          attachedIds={mlModelIdsFrom(files.find((file) => file.path === ML_MODELS_PATH)?.content)}
          onApply={applyMlModels}
          onClose={() => setMlPickerOpen(false)}
        />
      )}
      {diffView && (
        <DiffViewer
          path={diffView.path}
          oldContent={diffView.oldContent}
          newContent={diffView.newContent}
          onClose={() => setDiffView(null)}
          onOpenInEditor={() => {
            setSelectedPath(diffView.path)
            setActiveWorkbench('code')
            setDiffView(null)
          }}
        />
      )}
    </div>
  )
}

const CODING_TUTORIAL_STEPS = [
  {
    num: 0,
    icon: Code2,
    grad: 'from-sky-500 to-indigo-600',
    ring: 'ring-sky-300/40',
    glow: 'shadow-sky-500/25',
    label: tl("Panoramica"),
    title: tl("Benvenuto nel Vibe Lab"),
    desc: tl("Qui trasformi un’idea in una mini app: descrivi il progetto, scegli uno stile, guarda l’anteprima e chiedi modifiche al chatbot finché il risultato funziona."),
    tips: [tl("Prompt e cronologia stanno al centro"), tl("I progetti e le versioni restano nella sidebar"), tl("Codice e anteprima si alternano a destra")],
    visual: () => (
      <div className="grid grid-cols-[0.72fr_1fr] gap-3">
        <div className="space-y-2 rounded-2xl bg-white/10 p-3">
          <div className="h-7 rounded-xl bg-white/20" />
          <div className="h-7 rounded-xl bg-sky-400/70" />
          <div className="h-16 rounded-xl border border-white/10 bg-white/10" />
        </div>
        <div className="space-y-3 rounded-2xl bg-white/10 p-3">
          <div className="flex gap-1.5">
            <div className="h-6 w-16 rounded-lg bg-indigo-400" />
            <div className="h-6 w-20 rounded-lg bg-white/15" />
          </div>
          <motion.div
            animate={{ scale: [1, 1.02, 1] }}
            transition={{ repeat: Infinity, duration: 2.2, ease: 'easeInOut' }}
            className="h-28 rounded-2xl border border-white/10 bg-gradient-to-br from-white/20 to-white/5"
          />
        </div>
      </div>
    ),
  },
  {
    num: 1,
    icon: Plus,
    grad: 'from-fuchsia-500 to-rose-500',
    ring: 'ring-fuchsia-300/40',
    glow: 'shadow-fuchsia-500/25',
    label: tl("Crea"),
    title: tl("Crea il primo progetto"),
    desc: tl("Premi Nuovo, dai un titolo chiaro e descrivi cosa deve fare la mini app. Il colloquio iniziale serve a chiarire obiettivo, interazioni e vincoli."),
    tips: [tl("Usa un titolo breve e riconoscibile"), tl("Descrivi l’utente finale"), tl("Indica cosa deve succedere al click, all’input o al download")],
    visual: () => (
      <div className="space-y-3">
        {['Titolo del progetto', 'Prompt iniziale', 'Domande di chiarimento'].map((item, index) => (
          <motion.div
            key={item}
            initial={{ opacity: 0, x: -12 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ delay: index * 0.12, type: 'spring', stiffness: 260 }}
            className="flex items-center gap-3 rounded-2xl bg-white/10 px-3 py-2.5"
          >
            <span className={`flex h-7 w-7 items-center justify-center rounded-xl bg-gradient-to-br ${index === 0 ? 'from-fuchsia-400 to-rose-400' : index === 1 ? 'from-sky-400 to-indigo-400' : 'from-emerald-400 to-teal-400'} text-xs font-semibold text-white`}>
              {index + 1}
            </span>
            <span className="text-sm font-semibold text-white/85">{item}</span>
          </motion.div>
        ))}
      </div>
    ),
  },
  {
    num: 2,
    icon: Lightbulb,
    grad: 'from-amber-400 to-orange-500',
    ring: 'ring-amber-300/40',
    glow: 'shadow-amber-500/25',
    label: 'Prompt',
    title: tl("Scrivi prompt efficaci"),
    desc: tl("Un buon prompt non dice solo “fammi una pagina bella”: specifica obiettivo, pubblico, contenuti, comportamento, stile e criteri di successo."),
    tips: [tl("Formula: obiettivo + utenti + schermate + dati + azioni + stile"), tl("Aggiungi esempi concreti di contenuto"), tl("Chiedi output verificabili: pulsanti, stati vuoti, errori, responsive")],
    visual: () => (
      <div className="space-y-2.5">
        {[
          [tl("Obiettivo"), tl("Crea un simulatore per...")],
          [tl("Interazioni"), tl("Input, bottone, risultato, reset")],
          [tl("Stile"), tl("Colori, tono, layout, accessibilità")],
          [tl("Vincoli"), tl("Niente login, funziona mobile")],
        ].map(([label, text], index) => (
          <motion.div
            key={label}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: index * 0.1 }}
            className="rounded-xl border border-white/10 bg-white/10 p-2.5"
          >
            <p className="text-xs font-semibold text-amber-200">{label}</p>
            <p className="mt-0.5 text-sm text-white/75">{text}</p>
          </motion.div>
        ))}
      </div>
    ),
  },
  {
    num: 3,
    icon: Brush,
    grad: 'from-violet-500 to-purple-600',
    ring: 'ring-violet-300/40',
    glow: 'shadow-violet-500/25',
    label: 'Design',
    title: tl("Gestisci il Design System"),
    desc: tl("Il Design System crea regole condivise per palette, tipografia, bottoni, superfici e priorità visive. Applicalo prima di generare o durante l’iterazione."),
    tips: [tl("Scegli palette e tono in base al dominio del progetto"), tl("Mantieni contrasto e leggibilità"), tl("Salva il contratto di stile nel progetto")],
    visual: () => (
      <div className="space-y-3">
        <div className="grid grid-cols-5 gap-2">
          {['bg-fuchsia-400', 'bg-sky-400', 'bg-amber-300', 'bg-emerald-400', 'bg-violet-400'].map((color, index) => (
            <motion.div
              key={color}
              animate={{ y: [0, -3, 0] }}
              transition={{ repeat: Infinity, duration: 1.8, delay: index * 0.08 }}
              className={`h-9 rounded-xl ${color} shadow-lg`}
            />
          ))}
        </div>
        <div className="rounded-2xl bg-white/10 p-3">
          <div className="mb-2 h-3 w-24 rounded-full bg-white/35" />
          <div className="h-8 rounded-xl border border-white/15 bg-white/15" />
        </div>
      </div>
    ),
  },
  {
    num: 4,
    icon: MonitorPlay,
    grad: 'from-emerald-500 to-teal-600',
    ring: 'ring-emerald-300/40',
    glow: 'shadow-emerald-500/25',
    label: 'Test',
    title: tl("Testa codice e anteprima"),
    desc: tl("Apri Anteprima per provare l’app come utente. Se serve, passa a Codice per controllare i file o usa Pagina intera per testare layout e interazioni."),
    tips: [tl("Controlla mobile e desktop"), tl("Prova stati vuoti, errori e casi limite"), tl("Usa le versioni per tornare indietro se una modifica non convince")],
    visual: () => (
      <div className="rounded-2xl bg-white/10 p-3">
        <div className="mb-3 flex gap-2">
          <span className="rounded-lg bg-white/15 px-3 py-1 text-xs font-semibold text-white/55">{tl("Codice")}</span>
          <span className="rounded-lg bg-emerald-400 px-3 py-1 text-xs font-semibold text-white">{tl("Anteprima")}</span>
        </div>
        <motion.div
          animate={{ opacity: [0.75, 1, 0.75] }}
          transition={{ repeat: Infinity, duration: 1.8 }}
          className="flex h-32 items-center justify-center rounded-2xl border border-white/10 bg-white/10"
        >
          <MonitorPlay className="h-10 w-10 text-emerald-200" />
        </motion.div>
      </div>
    ),
  },
  {
    num: 5,
    icon: MessageSquare,
    grad: 'from-blue-500 to-cyan-500',
    ring: 'ring-blue-300/40',
    glow: 'shadow-blue-500/25',
    label: tl("Itera"),
    title: tl("Itera con il chatbot"),
    desc: tl("Dopo la prima generazione chiedi modifiche piccole e verificabili. Il chatbot aggiorna i file, mostra il lavoro degli agenti e salva nuove versioni."),
    tips: [tl("Una richiesta per volta funziona meglio"), tl("Scrivi cosa non va e come dovrebbe comportarsi"), tl("Esempio: “riduci il testo, aggiungi stato loading, migliora il contrasto del bottone”")],
    visual: () => (
      <div className="space-y-2">
        <div className="ml-auto max-w-[82%] rounded-2xl border border-sky-300/50 bg-sky-400/15 px-3 py-2 text-sm font-semibold text-sky-100">
          {tl("Aggiungi un filtro per categoria e uno stato vuoto.")}
        </div>
        <div className="max-w-[82%] rounded-2xl bg-white/10 px-3 py-2 text-sm text-white/75">
          {tl("Aggiorno componenti, stato e preview.")}
        </div>
        <div className="rounded-2xl border border-emerald-300/25 bg-emerald-400/15 p-2.5 text-xs font-semibold text-emerald-100">
          {tl("File Writer: 4/4 file aggiornati")}
        </div>
      </div>
    ),
  },
]

function CodingLabTutorialModal({
  onClose,
  onCreateProject,
  onOpenDesignSystem,
}: {
  onClose: () => void
  onCreateProject: () => void
  onOpenDesignSystem: () => void
}) {
  const [active, setActive] = useState(0)
  const step = CODING_TUTORIAL_STEPS[active]
  const StepIcon = step.icon
  const Visual = step.visual
  const isLast = active === CODING_TUTORIAL_STEPS.length - 1

  const next = () => setActive((value) => Math.min(value + 1, CODING_TUTORIAL_STEPS.length - 1))
  const prev = () => setActive((value) => Math.max(value - 1, 0))

  return (
    <motion.div
      className="fixed inset-0 z-[90] flex items-center justify-center bg-slate-950/72 p-4 backdrop-blur-md"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
    >
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-label="Tutorial Vibe Lab"
        initial={{ opacity: 0, y: 18, scale: 0.97 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 18, scale: 0.97 }}
        transition={{ duration: 0.24 }}
        className="relative max-h-[92vh] w-full max-w-5xl overflow-hidden rounded-3xl bg-gradient-to-br from-slate-950 via-slate-900 to-indigo-950 shadow-2xl"
      >
        <div className="pointer-events-none absolute right-0 top-0 h-80 w-80 translate-x-20 -translate-y-24 rounded-full bg-sky-400/10 blur-2xl" />
        <div className="pointer-events-none absolute bottom-0 left-0 h-72 w-72 -translate-x-16 translate-y-20 rounded-full bg-fuchsia-400/10 blur-2xl" />

        <button
          type="button"
          onClick={onClose}
          className="absolute right-4 top-4 z-10 flex h-9 w-9 items-center justify-center rounded-full bg-white/10 text-white/60 transition hover:bg-white/20 hover:text-white"
          title={tl("Chiudi tutorial")}
        >
          <X className="h-4 w-4" />
        </button>

        <div className="relative grid max-h-[92vh] grid-cols-1 overflow-y-auto lg:grid-cols-[0.92fr_1.08fr]">
          <div className="flex flex-col p-6 md:p-8">
            <div className="mb-6">
              <div className="mb-2 flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-sky-300" />
                <span className="text-xs font-semibold text-sky-300">Tutorial Vibe Lab</span>
              </div>
              <h2 className="text-3xl font-semibold leading-tight text-white">
                {tl("Costruisci mini app con metodo")}
              </h2>
              <p className="mt-2 max-w-md text-sm leading-relaxed text-white/55">
                {tl("Una guida rapida per partire, progettare lo stile, testare l’anteprima e iterare con richieste precise.")}
              </p>
            </div>

            <div className="grid grid-cols-3 gap-2 sm:grid-cols-6 lg:grid-cols-3">
              {CODING_TUTORIAL_STEPS.map((item, index) => {
                const Icon = item.icon
                const selected = index === active
                return (
                  <button
                    key={item.label}
                    type="button"
                    onClick={() => setActive(index)}
                    className={`relative rounded-2xl p-3 text-left transition ${
                      selected ? `bg-white/15 ring-1 ${item.ring}` : 'bg-white/5 hover:bg-white/10'
                    }`}
                  >
                    <div className={`mb-2 flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br ${item.grad} ${selected ? `shadow-lg ${item.glow}` : ''}`}>
                      <Icon className="text-white" style={{ width: 18, height: 18 }} />
                    </div>
                    <p className={`text-xs font-semibold ${selected ? 'text-white' : 'text-white/50'}`}>{item.label}</p>
                    {selected && (
                      <motion.div
                        layoutId="coding-tutorial-step"
                        className={`absolute bottom-0 left-3 right-3 h-0.5 rounded-full bg-gradient-to-r ${item.grad}`}
                      />
                    )}
                  </button>
                )
              })}
            </div>

            <div className="mt-6 rounded-2xl border border-white/10 bg-white/5 p-4">
              <p className="mb-3 text-xs font-semibold text-white/45">{tl("Prompting efficace")}</p>
              <div className="grid gap-2">
                {[tl("Obiettivo"), tl("Pubblico"), tl("Interazioni"), tl("Stile"), tl("Vincoli")].map((item, index) => (
                  <div key={item} className="flex items-center gap-2 text-sm text-white/70">
                    <CheckCircle2 className={`h-4 w-4 ${index < 2 ? 'text-sky-300' : index < 4 ? 'text-amber-300' : 'text-emerald-300'}`} />
                    <span>{item}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div className="flex min-h-[560px] flex-col border-t border-white/10 bg-white/[0.035] p-6 md:p-8 lg:border-l lg:border-t-0">
            <AnimatePresence mode="wait">
              <motion.div
                key={active}
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -10 }}
                transition={{ duration: 0.22 }}
                className="flex flex-1 flex-col"
              >
                <div className={`mb-5 inline-flex w-fit items-center gap-2 rounded-full bg-gradient-to-r ${step.grad} px-3 py-1.5`}>
                  <span className="text-xs font-semibold text-white">{step.num === 0 ? 'SPLASH' : `STEP ${step.num}`}</span>
                  <StepIcon className="h-3.5 w-3.5 text-white/85" />
                </div>

                <h3 className="text-2xl font-semibold text-white">{step.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-white/60">{step.desc}</p>

                <div className="my-6 rounded-3xl border border-white/10 bg-white/5 p-4">
                  <Visual />
                </div>

                <div className="grid gap-2">
                  {step.tips.map((tip) => (
                    <div key={tip} className="flex items-start gap-2 rounded-2xl bg-white/[0.07] px-3 py-2.5">
                      <ListChecks className="mt-0.5 h-4 w-4 shrink-0 text-emerald-300" />
                      <p className="text-sm leading-snug text-white/72">{tip}</p>
                    </div>
                  ))}
                </div>
              </motion.div>
            </AnimatePresence>

            <div className="mt-6 flex flex-col gap-3 border-t border-white/10 pt-5 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex gap-1.5">
                {CODING_TUTORIAL_STEPS.map((_, index) => (
                  <button
                    key={index}
                    type="button"
                    onClick={() => setActive(index)}
                    className={`h-2 rounded-full transition ${index === active ? 'w-8 bg-white' : 'w-2 bg-white/25 hover:bg-white/45'}`}
                    title={tl("Vai allo step {0}", index + 1)}
                  />
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={prev}
                  disabled={active === 0}
                  className="inline-flex h-10 items-center justify-center rounded-xl border border-white/10 bg-white/5 px-4 text-sm font-semibold text-white/65 transition hover:bg-white/10 disabled:opacity-35"
                >
                  {tl("Indietro")}
                </button>
                {step.num === 3 ? (
                  <button
                    type="button"
                    onClick={onOpenDesignSystem}
                    className={`inline-flex h-10 items-center justify-center gap-2 rounded-xl bg-gradient-to-r ${step.grad} px-4 text-sm font-semibold text-white shadow-lg`}
                  >
                    {tl("Apri Design System")}
                    <Palette className="h-4 w-4" />
                  </button>
                ) : isLast ? (
                  <button
                    type="button"
                    onClick={onCreateProject}
                    className={`inline-flex h-10 items-center justify-center gap-2 rounded-xl bg-gradient-to-r ${step.grad} px-4 text-sm font-semibold text-white shadow-lg`}
                  >
                    {tl("Crea progetto")}
                    <Wand2 className="h-4 w-4" />
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={next}
                    className={`inline-flex h-10 items-center justify-center gap-2 rounded-xl bg-gradient-to-r ${step.grad} px-4 text-sm font-semibold text-white shadow-lg`}
                  >
                    {tl("Continua")}
                    <ArrowRight className="h-4 w-4" />
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </motion.div>
    </motion.div>
  )
}

function PreviewLoadingSplash() {
  return (
    <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center bg-[rgba(251,250,252,0.82)] backdrop-blur-sm">
      <div className="flex flex-col items-center gap-4 rounded-2xl border border-white/70 bg-white/90 px-8 py-7 text-center shadow-[var(--shadow-xl)]">
        <div className="coding-preview-cube" aria-hidden="true">
          <span />
          <span />
          <span />
        </div>
        <div>
          <p className="text-sm font-semibold text-[var(--text-primary)]">{tl("Caricamento anteprima")}</p>
          <p className="mt-1 text-xs font-semibold text-[var(--text-muted)]">{tl("Preparo il sandbox del progetto")}</p>
        </div>
      </div>
    </div>
  )
}

function ImageJobStatusOverlay({ status, message }: { status: 'generating' | 'optimizing' | 'ready' | 'error'; message: string }) {
  const done = status === 'ready'
  const failed = status === 'error'
  return (
    <div className="pointer-events-none absolute inset-x-0 top-3 z-30 flex justify-center px-3">
      <div className={`pointer-events-auto flex max-w-[min(92%,420px)] items-center gap-2 rounded-full border px-3 py-2 text-xs font-semibold shadow-lg backdrop-blur-xl ${
        failed
          ? 'border-rose-200 bg-rose-50/95 text-rose-700'
          : done
            ? 'border-emerald-200 bg-emerald-50/95 text-emerald-700'
            : 'border-sky-200 bg-white/95 text-sky-700'
      }`}>
        {failed ? (
          <X className="h-3.5 w-3.5 shrink-0" />
        ) : done ? (
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
        ) : (
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
        )}
        <span className="truncate">{message}</span>
      </div>
    </div>
  )
}

function SidebarVersioningPanel({
  className,
  selectedProject,
  isFork,
  upstreamStatus,
  sortedVersions,
  pendingCommits,
  publishing,
  onPullUpstream,
  onRefreshCommits,
  onOpenVersion,
  onRollbackVersion,
  onOpenCommit,
  onMergeCommit,
}: {
  className?: string
  selectedProject: CodingProject | null
  isFork: boolean
  upstreamStatus: UpstreamStatus | null
  sortedVersions: CodingVersion[]
  pendingCommits: CodingCommit[]
  publishing: boolean
  onPullUpstream: () => void
  onRefreshCommits: () => void
  onOpenVersion: (version: CodingVersion) => void
  onRollbackVersion: (versionId: string) => void
  onOpenCommit: (commit: CodingCommit) => void
  onMergeCommit: (commitId: string) => void
}) {
  if (!selectedProject) {
    return null
  }

  return (
    <div className={className ?? "hidden h-[34vh] min-h-[240px] max-h-[420px] shrink-0 flex-col border-t border-[color:var(--border-subtle)] bg-[var(--surface-muted)] p-3 text-[13px] lg:flex"}>
      <div className="mb-3 flex items-center justify-between">
        <div>
          <h3 className="text-xs font-semibold text-[var(--text-secondary)]">Versioning</h3>
          <p className="text-xs text-[var(--text-secondary)]">{sortedVersions.length} {tl("versioni ·")} {pendingCommits.length} commit</p>
        </div>
        <Button
          type="button"
          onClick={onRefreshCommits}
          variant="ghost"
          size="icon"
          title={tl("Aggiorna commit")}
        >
          <RefreshCw className="h-3.5 w-3.5" />
        </Button>
      </div>

      {isFork && upstreamStatus?.update_available && (
        <div className="mb-2 rounded-lg border border-[color:var(--border-subtle)] bg-[var(--surface-card)] p-2.5 shadow-sm">
          <p className="text-xs font-semibold text-amber-950">{tl("Nuova v")}{upstreamStatus.source_version_number} {tl("del creatore")}</p>
          <p className="mt-0.5 text-[11px] text-amber-900/75">
            {upstreamStatus.file_count ?? 0} {tl("file ·")} {upstreamStatus.total_lines ?? 0} righe
          </p>
          <Button
            type="button"
            onClick={onPullUpstream}
            disabled={publishing}
            tone="warning"
            surface="soft"
            density="compact"
            fullWidth
            className="mt-2 text-xs font-semibold"
          >
            {tl("Aggiorna copia")}
          </Button>
        </div>
      )}

      {pendingCommits.length > 0 && (
        <div className="mb-3 shrink-0">
          <div className="mb-1 flex items-center justify-between">
            <h4 className="text-xs font-semibold text-[var(--logo-blue-strong)]">Commit</h4>
            <span className="rounded-full bg-sky-100 px-1.5 py-0.5 text-[9px] font-semibold text-sky-700">{pendingCommits.length}</span>
          </div>
          <div className="max-h-60 space-y-1.5 overflow-y-auto pr-1">
            {pendingCommits.map((commit) => (
              <div key={commit.id} className="rounded-lg border border-[color:var(--border-subtle)] bg-[var(--surface-card)] p-2.5 shadow-sm">
                <div className="flex items-center justify-between gap-2">
                  <p className="min-w-0 truncate text-xs font-semibold text-slate-900">{commit.contributor_name}</p>
                  <span className={`shrink-0 rounded-full px-1.5 py-0.5 text-[8px] font-semibold ${commit.status === 'merged'? 'bg-emerald-100 text-emerald-700': 'bg-amber-100 text-amber-700'}`}>
                    {commit.status}
                  </span>
                </div>
                <p className="mt-0.5 text-[11px] text-slate-500">{commit.files.length} {tl("file ·")} {commit.summary?.total_lines ?? 0} righe</p>
                <div className="mt-2 flex gap-1">
                  <Button
                    type="button"
                    onClick={() => onOpenCommit(commit)}
                    variant="outline"
                    density="compact"
                    className="h-8 flex-1 text-[11px] font-semibold"
                  >
                    {tl("Testa")}
                  </Button>
                  <Button
                    type="button"
                    onClick={() => onMergeCommit(commit.id)}
                    disabled={publishing || commit.status === 'merged'}
                    density="compact"
                    className="h-8 flex-1 text-[11px] font-semibold"
                  >
                    Merge
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {sortedVersions.length > 0 && (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="mb-1 flex items-center justify-between">
            <h4 className="text-xs font-semibold text-[var(--text-secondary)]">{tl("Versioni")}</h4>
            <span className="rounded-full bg-slate-200 px-1.5 py-0.5 text-[9px] font-semibold text-slate-600">{sortedVersions.length}</span>
          </div>
          <div className="min-h-0 flex-1 space-y-1 overflow-y-auto pr-1">
            {sortedVersions.map((version) => (
              <CollapsibleVersionRow
                key={version.id}
                version={version}
                isCurrent={version.id === selectedProject.current_version_id}
                publishing={publishing}
                onOpen={() => onOpenVersion(version)}
                onRollback={() => onRollbackVersion(version.id)}
              />
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

function CollapsibleVersionRow({
  version,
  isCurrent,
  publishing,
  onOpen,
  onRollback,
}: {
  version: CodingVersion
  isCurrent: boolean
  publishing: boolean
  onOpen: () => void
  onRollback: () => void
}) {
  const [open, setOpen] = useState(false)
  const versionFiles = version.source_manifest_json?.files || []
  const totalLines = versionFiles.reduce((sum, file) => sum + (file.content ? file.content.split('\n').length : 0), 0)

  return (
    <div className={`rounded-lg border shadow-sm ${isCurrent ? 'border-[color:var(--app-accent,var(--primary))] bg-[var(--surface-card)]' : 'border-[color:var(--border-subtle)] bg-[var(--surface-card)]'}`}>
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-center gap-1.5 px-2 py-1.5 text-left"
      >
        <ChevronRight className={`h-3.5 w-3.5 shrink-0 text-slate-400 transition-transform ${open ? 'rotate-90' : ''}`} />
        <span className="text-xs font-semibold text-slate-900">v{version.version_number}</span>
        {isCurrent && <span className="rounded-full bg-[var(--app-accent,var(--primary))] px-1.5 py-0.5 text-[8px] font-semibold text-white">corrente</span>}
        <span className="ml-auto truncate text-[10px] text-slate-400">{versionFiles.length} {tl("file ·")} {totalLines} righe</span>
      </button>
      {open && (
        <div className="px-2.5 pb-2.5">
          <p className="line-clamp-4 text-xs text-[var(--text-secondary)]">{version.source_manifest_json?.summary || tl("Versione salvata")}</p>
          <div className="mt-2 flex gap-1">
            <Button
              type="button"
              onClick={onOpen}
              disabled={versionFiles.length === 0}
              variant="outline"
              density="compact"
              className="h-8 flex-1 text-[11px] font-semibold"
            >
              {tl("Apri")}
            </Button>
            <Button
              type="button"
              onClick={onRollback}
              disabled={publishing || isCurrent || versionFiles.length === 0}
              density="compact"
              className="h-8 flex-1 text-[11px] font-semibold"
            >
              <RotateCcw className="mr-1 inline h-3 w-3" />
              Rollback
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}

type FileTreeNode = { name: string; path: string; children: FileTreeNode[]; file?: GeneratedFile }

function buildFileTree(files: GeneratedFile[]): FileTreeNode[] {
  const root: FileTreeNode = { name: '', path: '', children: [] }
  for (const file of files) {
    const parts = file.path.replace(/^\/+/, '').split('/')
    let node = root
    parts.forEach((part, index) => {
      const path = parts.slice(0, index + 1).join('/')
      let child = node.children.find((item) => item.name === part)
      if (!child) { child = { name: part, path, children: [] }; node.children.push(child) }
      if (index === parts.length - 1) child.file = file
      node = child
    })
  }
  // Folders first, then files; both alphabetical — like any code editor.
  const sort = (nodes: FileTreeNode[]): FileTreeNode[] => nodes
    .sort((a, b) => Number(!!a.file && !a.children.length) - Number(!!b.file && !b.children.length) || a.name.localeCompare(b.name))
    .map((node) => ({ ...node, children: sort(node.children) }))
  return sort(root.children)
}

// Explorer-style file tree for the code workbench (desktop); mobile keeps the compact tab strip.
function ProjectFileTree({ files, selectedPath, onSelect, onAddFile, writingPaths }: { files: GeneratedFile[]; selectedPath?: string; onSelect: (path: string) => void; onAddFile: () => void; writingPaths?: Set<string> }) {
  const tree = useMemo(() => buildFileTree(files), [files])
  const [closed, setClosed] = useState<Set<string>>(() => new Set())
  const renderNodes = (nodes: FileTreeNode[], depth: number): ReactNode => nodes.map((node) => {
    const isFolder = node.children.length > 0 && !node.file
    if (isFolder) {
      const open = !closed.has(node.path)
      return (
        <div key={node.path}>
          <button
            type="button"
            onClick={() => setClosed((prev) => { const next = new Set(prev); if (next.has(node.path)) next.delete(node.path); else next.add(node.path); return next })}
            className="flex w-full items-center gap-1.5 rounded-md py-1 pr-2 text-left text-xs font-semibold text-slate-300 hover:bg-white/5"
            style={{ paddingLeft: 8 + depth * 12 }}
            aria-expanded={open}
          >
            <ChevronRight className={`h-3 w-3 shrink-0 text-slate-500 transition-transform ${open ? 'rotate-90' : ''}`} />
            <span className="truncate">{node.name}</span>
          </button>
          {open && renderNodes(node.children, depth + 1)}
        </div>
      )
    }
    const active = node.path === selectedPath
    return (
      <button
        key={node.path}
        type="button"
        onClick={() => onSelect(node.file?.path || node.path)}
        className={`flex w-full items-center gap-1.5 rounded-md py-1 pr-2 text-left text-xs ${active ? 'bg-white/10 font-semibold text-white' : 'text-slate-400 hover:bg-white/5 hover:text-slate-200'}`}
        style={{ paddingLeft: 20 + depth * 12 }}
        title={node.path}
      >
        {writingPaths?.has(node.file?.path || node.path)
          ? <Loader2 className="h-3 w-3 shrink-0 animate-spin text-amber-300" aria-label={tl("In scrittura")} />
          : <FileCode2 className="h-3 w-3 shrink-0 opacity-70" />}
        <span className="truncate">{node.name}</span>
        {node.path === 'description.md' && <span className="ml-auto rounded-full bg-white/10 px-1.5 text-[9px] font-semibold text-slate-400">auto</span>}
      </button>
    )
  })
  return (
    <aside className="hidden w-56 shrink-0 flex-col border-r border-white/10 bg-slate-900/60 md:flex">
      <div className="flex items-center justify-between px-3 py-2 text-[10px] font-semibold text-slate-500">
        <span>{tl("File ·")} {files.length}</span>
        <button type="button" onClick={onAddFile} className="rounded-md p-1 text-slate-400 hover:bg-white/10 hover:text-white" title={tl("Aggiungi file di contesto (knowledge base di progetto)")}><Plus className="h-3.5 w-3.5" /></button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-3">
        {files.length ? renderNodes(tree, 0) : <p className="px-2 py-4 text-xs text-slate-500">{tl("Nessun file ancora.")}</p>}
      </div>
    </aside>
  )
}

// Screenshot data URL -> small JPEG card cover (top of the page, 16:10) that stays well under the upload limit.
function shrinkToThumbnail(dataUrl: string, width = 480): Promise<string> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => {
      const scale = width / image.naturalWidth
      const height = Math.round(width * 0.625)
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const context = canvas.getContext('2d')
      if (!context) { reject(new Error('canvas')); return }
      context.fillStyle = '#ffffff'
      context.fillRect(0, 0, width, height)
      context.drawImage(image, 0, 0, image.naturalWidth * scale, image.naturalHeight * scale)
      let quality = 0.62
      let out = canvas.toDataURL('image/jpeg', quality)
      while (out.length > 150000 && quality > 0.3) { quality -= 0.12; out = canvas.toDataURL('image/jpeg', quality) }
      resolve(out)
    }
    image.onerror = () => reject(new Error('image'))
    image.src = dataUrl
  })
}

// Tolerant JSON extraction for model output: strips code fences and surrounding prose.
function parseLooseJson(text: string): { ok: true; value: unknown } | { ok: false; error: string } {
  const cleaned = text.replace(/```(?:json)?/gi, '').trim()
  const starts = [cleaned.indexOf('{'), cleaned.indexOf('[')].filter((index) => index >= 0)
  if (!starts.length) return { ok: false, error: 'nessun oggetto JSON trovato' }
  const start = Math.min(...starts)
  const end = Math.max(cleaned.lastIndexOf('}'), cleaned.lastIndexOf(']'))
  try {
    return { ok: true, value: JSON.parse(cleaned.slice(start, end + 1)) }
  } catch (error: any) {
    return { ok: false, error: error?.message || 'JSON non valido' }
  }
}

function VisualReviewCard({ review, onApply, onClose }: {
  review: { status: 'reviewing' | 'done' | 'error'; score?: number | null; summary?: string; issues?: { severity: string; area: string; problem: string; fix: string }[]; error?: string }
  onApply: () => void
  onClose: () => void
}) {
  const issues = review.issues || []
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 flex justify-center p-3">
      <div className="pointer-events-auto w-full max-w-md rounded-2xl bg-white/95 p-3 text-xs text-slate-700 shadow-2xl ring-1 ring-slate-200 backdrop-blur" role="status" aria-live="polite">
        <div className="flex items-center gap-2">
          {review.status === 'reviewing' ? <Loader2 className="h-4 w-4 animate-spin text-slate-500" /> : <Eye className="h-4 w-4 text-slate-500" />}
          <p className="flex-1 font-semibold text-slate-900">
            {review.status === 'reviewing' ? tl("Revisione visiva in corso…") : review.status === 'error' ? tl("Revisione visiva non riuscita") : tl("Revisione visiva{0}", review.score ? ` · ${review.score}/10` : '')}
          </p>
          {review.status !== 'reviewing' && <button type="button" onClick={onClose} className="rounded-full p-1 text-slate-400 hover:bg-slate-100" aria-label={tl("Chiudi")}><X className="h-3.5 w-3.5" /></button>}
        </div>
        {review.status === 'error' && <p className="mt-1 text-rose-600">{review.error}</p>}
        {review.status === 'done' && (
          <>
            {review.summary && <p className="mt-1 text-slate-600">{review.summary}</p>}
            {issues.length > 0 ? (
              <ul className="mt-2 max-h-40 space-y-1.5 overflow-y-auto">
                {issues.map((item, index) => (
                  <li key={index} className="flex gap-2">
                    <span className={`mt-0.5 h-2 w-2 shrink-0 rounded-full ${item.severity === 'alta' ? 'bg-rose-500' : item.severity === 'media' ? 'bg-orange-400' : 'bg-slate-300'}`} />
                    <span><b className="text-slate-800">{item.area}</b> — {item.problem}</span>
                  </li>
                ))}
              </ul>
            ) : <p className="mt-1 text-emerald-700">{tl("Nessun difetto visivo rilevante.")}</p>}
            {issues.length > 0 && (
              <button type="button" onClick={onApply} className="mt-3 inline-flex h-8 items-center gap-1.5 rounded-full bg-slate-900 px-3 text-xs font-semibold text-white hover:bg-slate-700">
                <Wand2 className="h-3.5 w-3.5" /> {tl("Correggi questi difetti")}
              </button>
            )}
          </>
        )}
      </div>
    </div>
  )
}

function PublicationBanner({ url, onClose }: { url: string; onClose: () => void }) {
  const [copied, setCopied] = useState<'link' | 'embed' | null>(null)
  const embed = `<iframe src="${url}" width="100%" height="640" style="border:0;border-radius:16px" allow="camera; microphone; clipboard-write" loading="lazy"></iframe>`
  const copy = async (kind: 'link' | 'embed') => {
    try { await navigator.clipboard.writeText(kind === 'link' ? url : embed); setCopied(kind); window.setTimeout(() => setCopied(null), 1500) } catch { /* clipboard blocked */ }
  }
  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-emerald-200 bg-emerald-50 px-4 py-2 text-xs text-emerald-900">
      <Globe className="h-3.5 w-3.5 shrink-0" />
      <span className="font-semibold">{tl("Pubblicata:")}</span>
      <a href={url} target="_blank" rel="noreferrer" className="min-w-0 max-w-[40ch] truncate font-semibold underline">{url}</a>
      <button type="button" onClick={() => copy('link')} className="inline-flex items-center gap-1 rounded-full bg-white px-2 py-0.5 font-semibold ring-1 ring-emerald-200 hover:bg-emerald-100">{copied === 'link' ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />} {tl("Link")}</button>
      <button type="button" onClick={() => copy('embed')} className="inline-flex items-center gap-1 rounded-full bg-white px-2 py-0.5 font-semibold ring-1 ring-emerald-200 hover:bg-emerald-100">{copied === 'embed' ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />} {tl("Codice incorporamento")}</button>
      <span className="text-emerald-700">{tl("Le funzioni AI dell'app restano disponibili solo dentro Golinelli.ai.")}</span>
      <button type="button" onClick={onClose} className="ml-auto rounded-full p-1 hover:bg-emerald-100" aria-label={tl("Chiudi")}><X className="h-3.5 w-3.5" /></button>
    </div>
  )
}

type LiveQuality = {
  round: number; rounds: number; overall: number; css: string; visual: number | null
  counts: { blocker: number; major: number; minor: number }
  defects: { severity: string; kind: string; message: string; file?: string }[]
  verdict: string; screenshot?: string | null
}

type LiveFile = { path: string; lines: number; status: 'queued' | 'writing' | 'done'; op?: 'file' | 'patch' | 'delete' }

// Console chatter that is not a bug in the student's app: never worth a fix turn.
const RUNTIME_NOISE = [/NotAllowedError|Permission denied|Permesso negato|getUserMedia|NotFoundError: Requested device/i, /^Warning:/i, /React DevTools/i, /Download the React/i, /ResizeObserver loop/i, /\[HMR\]/i, /sandpack/i, /favicon/i]
function isActionableRuntimeError(error: SandpackRuntimeError) {
  if (!error.message?.trim()) return false
  // Bundler boot failures (TIME_OUT) are retried by the preview itself; the model cannot fix the network.
  if (error.kind === 'infra') return false
  // A refused camera/mic permission is the user's or the browser's choice, never a code bug to "fix".
  // (Compile errors are never permission refusals: they always block the app and must always be fixed.)
  if (error.kind === 'compile') return true
  if (/NotAllowedError|Permission denied|Permesso negato|non permette l.accesso a fotocamera/i.test(error.message)) return false
  return !(error.kind === 'console' && RUNTIME_NOISE.some((pattern) => pattern.test(error.message)))
}

function browserPermissionHint(): string {
  const agent = navigator.userAgent
  if (/Firefox\//.test(agent)) return tl("Firefox: clicca l’icona della fotocamera/microfono barrata a sinistra dell’indirizzo e rimuovi il blocco, poi ricarica l’anteprima.")
  if (/Safari\//.test(agent) && !/Chrome\//.test(agent)) return tl("Safari: menu Safari › Impostazioni per questo sito web › Fotocamera/Microfono › Consenti, poi ricarica l’anteprima.")
  return tl("Chrome/Edge: clicca l’icona a sinistra dell’indirizzo (lucchetto o impostazioni sito), imposta Fotocamera e Microfono su Consenti, poi ricarica l’anteprima.")
}

function MediaPermissionBanner({ status, onReload, onAllow, hostBlocked, onClose }: { status: { kind: string; state: string; error: string }; onReload: () => void; onAllow: () => void; hostBlocked: boolean; onClose: () => void }) {
  const device = status.kind === 'microphone' ? tl("il microfono") : status.kind === 'camera' ? tl("la webcam") : tl("webcam e microfono")
  if (status.state === 'prompt') {
    return (
      <div className="pointer-events-none absolute inset-x-0 top-12 z-20 flex justify-center p-2">
        <div className="pointer-events-auto flex items-center gap-2 rounded-full bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white shadow-lg" role="status">
          <Loader2 className="h-3.5 w-3.5 animate-spin" /> {tl("L’app chiede di usare")} {device}{tl(": rispondi alla richiesta del browser in alto, accanto all’indirizzo.")}
        </div>
      </div>
    )
  }
  const title = status.state === 'denied' ? tl("Il browser ha bloccato {0}", device)
    : status.state === 'unsupported' ? tl("Questo browser non supporta webcam e microfono")
      : status.error === 'NotFoundError' ? tl("Nessun dispositivo trovato")
        : status.error === 'NotReadableError' ? tl("Dispositivo già in uso")
          : tl("Non riesco ad accedere a {0}", device)
  // Until the top-level page has itself been refused, the fix is one tap: ask the browser from here.
  const canAskFromHost = status.state === 'denied' && !hostBlocked
  const hint = canAskFromHost ? tl("Tocca “Consenti” e rispondi alla richiesta del browser: poi l’app riparte da sola.")
    : status.state === 'denied' ? browserPermissionHint()
    : status.error === 'NotFoundError' ? tl("Collega una webcam o un microfono, poi ricarica l’anteprima.")
      : status.error === 'NotReadableError' ? tl("Chiudi le altre app o schede che usano la webcam (videochiamate, altre anteprime) e ricarica.")
        : tl("Usa un browser aggiornato (Chrome, Edge, Firefox o Safari) e ricarica l’anteprima.")
  return (
    <div className="pointer-events-none absolute inset-x-0 top-12 z-20 flex justify-center p-2">
      <div className="pointer-events-auto w-full max-w-lg rounded-2xl bg-white/95 p-3 text-xs text-slate-700 shadow-2xl ring-1 ring-amber-200 backdrop-blur" role="alert">
        <div className="flex items-start gap-2">
          <span className="mt-0.5 h-2.5 w-2.5 shrink-0 rounded-full bg-amber-500" />
          <div className="min-w-0 flex-1">
            <p className="font-semibold text-slate-900">{title}</p>
            <p className="mt-1 leading-5">{hint}</p>
            <div className="mt-2 flex flex-wrap gap-2">
              {canAskFromHost && (
                <button type="button" onClick={onAllow} className="inline-flex h-9 items-center gap-1.5 rounded-full bg-emerald-600 px-4 font-semibold text-white hover:bg-emerald-500">
                  {tl("Consenti")} {device}
                </button>
              )}
              <button type="button" onClick={onReload} className="inline-flex h-9 items-center gap-1.5 rounded-full bg-slate-900 px-3 font-semibold text-white hover:bg-slate-700">
                <RefreshCw className="h-3.5 w-3.5" /> {tl("Ricarica anteprima")}
              </button>
            </div>
          </div>
          <button type="button" onClick={onClose} className="rounded-full p-1 text-slate-400 hover:bg-slate-100" aria-label={tl("Chiudi")}><X className="h-3.5 w-3.5" /></button>
        </div>
      </div>
    </div>
  )
}
function describeRuntimeError(error: SandpackRuntimeError) {
  const kind = error.kind === 'compile' ? tl("Compilazione") : error.kind === 'runtime' ? 'Runtime' : error.kind === 'infra' ? tl("Anteprima") : 'Console'
  const where = error.path ? ` ${error.path}${error.line ? `:${error.line}` : ''}` : ''
  return `${kind}${where}: ${error.message.slice(0, 500)}`
}

function VerifyStatusPill({ state, attempt, maxAttempts, errors, onRetry, onDismiss }: {
  state: 'idle' | 'observing' | 'fixing' | 'clean' | 'failed' | 'unverified'
  attempt: number
  maxAttempts: number
  errors: SandpackRuntimeError[]
  onRetry: () => void
  onDismiss: () => void
}) {
  if (state === 'idle') return null
  const tone = state === 'clean' ? 'bg-emerald-600 text-white' : state === 'failed' ? 'bg-amber-500 text-white' : state === 'fixing' ? 'bg-slate-900 text-white' : 'bg-white text-slate-700 ring-1 ring-slate-200'
  return (
    <div className="pointer-events-none absolute inset-x-0 top-0 z-10 flex justify-center p-2">
      <div className={`pointer-events-auto flex max-w-[92%] items-center gap-2 rounded-full px-3 py-1.5 text-xs font-semibold shadow-lg ${tone}`} role="status"aria-live="polite"title={errors.map(describeRuntimeError).join('\n')}>
 {state === 'observing'&& <><Loader2 className="h-3.5 w-3.5 animate-spin"/> {tl("Verifico l’app in esecuzione…")}</>}
 {state === 'fixing'&& <><Loader2 className="h-3.5 w-3.5 animate-spin"/> {tl("Correggo gli errori trovati (tentativo")} {Math.max(1, attempt)}/{maxAttempts})…</>}
 {state === 'clean'&& <><Check className="h-3.5 w-3.5"/> {tl("Anteprima avviata senza errori rilevati")}</>}
 {state === 'unverified'&& <span>{tl('Anteprima non verificata: avvio non confermato.')}</span>}
 {state === 'failed'&& (
 <>
 <X className="h-3.5 w-3.5 shrink-0"/>
 <span className="truncate">{tl("Restano")} {errors.length} errori: {errors[0] ? describeRuntimeError(errors[0]) : ''}</span>
 <button type="button"onClick={onRetry} className="shrink-0 rounded-full bg-white/25 px-2 py-0.5 font-semibold hover:bg-white/40">{tl("Riprova")}</button>
 <button type="button"onClick={onDismiss} className="shrink-0 rounded-full p-0.5 hover:bg-white/25"aria-label={tl("Chiudi")}><X className="h-3 w-3"/></button>
 </>
 )}
 </div>
 </div>
 )
}

function LiveGenerationPanel({
 status,
 reasoning,
 thinking = '',
 quality = null,
 plan,
 files,
 mode,
 onStop,
}: {
 status: string
 reasoning: string
 thinking?: string
 quality?: LiveQuality | null
 plan: { path: string; purpose: string }[]
 files: LiveFile[]
 mode: 'build'| 'fix'| 'refine'
 onStop: () => void
}) {
 const reasoningRef = useRef<HTMLDivElement>(null)
 const thinkingRef = useRef<HTMLDivElement>(null)
 useEffect(() => {
 reasoningRef.current?.scrollTo({ top: reasoningRef.current.scrollHeight })
 }, [reasoning])
 useEffect(() => {
 thinkingRef.current?.scrollTo({ top: thinkingRef.current.scrollHeight })
 }, [thinking])

 const doneCount = files.filter((file) => file.status === 'done').length
 const writingCount = files.filter((file) => file.status === 'writing').length

 return (
 <div className="space-y-2">
 <div className="flex items-start gap-2 rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-2.5 text-xs font-semibold leading-5 text-indigo-900"role="status"aria-live="polite">
 <Loader2 className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin"/>
 <span className="min-w-0 flex-1">{status || tl("Avvio della generazione…")}</span>
 <button type="button"onClick={onStop} className="shrink-0 rounded-full bg-white px-2.5 py-0.5 text-[11px] font-semibold text-rose-600 ring-1 ring-rose-200 hover:bg-rose-50">Stop</button>
 </div>
 <div className="rounded-2xl border border-amber-300/55 bg-amber-50/85 p-3 shadow-sm ring-1 ring-amber-100/80">
 <div className="mb-2 flex items-center gap-2 text-xs font-semibold text-amber-800">
 <Loader2 className="h-3.5 w-3.5 animate-spin"/>
 {mode === 'refine'? tl("Revisore") : mode === 'fix'? tl("Verificatore") : reasoning || thinking ? tl("Architetto") : tl("Sto progettando la struttura...")}
 </div>
 {thinking && !reasoning && (
 <div ref={thinkingRef} className="mb-2 max-h-28 overflow-y-auto whitespace-pre-wrap rounded-xl border border-amber-200/80 bg-white/[0.6] p-2.5 font-mono text-[11px] leading-4 text-slate-600"aria-label={tl("Ragionamento dell'architetto")}>
 {thinking}
 </div>
 )}
 {reasoning && (
 <div ref={reasoningRef} className="h-48 overflow-y-auto rounded-xl border border-amber-200/80 bg-white/[0.82] p-3 text-slate-800">
 <ReasoningMarkdown>{reasoning}</ReasoningMarkdown>
 </div>
 )}
 </div>

 {quality && (
 <div className="rounded-2xl border border-emerald-300/60 bg-emerald-50/90 p-3 shadow-sm ring-1 ring-emerald-100/80"role="status"aria-live="polite">
 <div className="mb-2 flex items-center justify-between text-xs font-semibold text-emerald-800">
 <span>{tl("Controllo qualità")} · {tl("giro")} {quality.round}/{quality.rounds}</span>
 <span className="text-base">{quality.overall}<span className="text-[10px] font-semibold">/100</span></span>
 </div>
 <div className="flex gap-3">
 {quality.screenshot && <img src={quality.screenshot} alt=""className="hidden h-24 w-32 shrink-0 rounded-lg object-cover object-top ring-1 ring-emerald-200 sm:block"/>}
 <div className="min-w-0 flex-1 space-y-1.5">
 <div className="flex flex-wrap gap-1.5 text-[10px] font-semibold">
 {quality.counts.blocker + quality.counts.major > 0
 ? <span className="rounded-full bg-rose-100 px-2 py-0.5 text-rose-700">{quality.counts.blocker + quality.counts.major} {tl("gravi")}</span>
 : <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-emerald-700">{tl("nessun difetto grave")}</span>}
 {quality.counts.minor > 0 && <span className="rounded-full bg-slate-100 px-2 py-0.5 text-slate-600">{quality.counts.minor} {tl("lievi")}</span>}
 {quality.visual != null && <span className="rounded-full bg-violet-100 px-2 py-0.5 text-violet-700">{tl("aspetto")} {quality.visual}</span>}
 {quality.css && <span className="rounded-full bg-sky-100 px-2 py-0.5 text-sky-700">CSS {quality.css}</span>}
 </div>
 {quality.verdict && <p className="text-[11px] leading-snug text-slate-700">{quality.verdict}</p>}
 <ul className="space-y-0.5 text-[11px] leading-snug text-slate-600">
 {quality.defects.slice(0, 4).map((defect, index) => (
 <li key={index} className="flex gap-1.5"><span className={defect.severity === 'minor'? 'text-slate-400': 'text-rose-500'}>●</span><span className="min-w-0 break-words">{defect.message}</span></li>
 ))}
 </ul>
 </div>
 </div>
 </div>
 )}

 {files.length > 0 && (
 <div className="rounded-2xl border border-sky-300/60 bg-sky-50/90 p-3 shadow-sm ring-1 ring-sky-100/80">
 <div className="mb-2 flex items-center justify-between text-xs font-semibold text-sky-700">
 <span>{mode === 'fix'? tl("Correzioni") : tl("Piano di lavoro")}</span>
 <span>{writingCount > 0 ?`${writingCount} ${tl("in scrittura")} · ` : ''}{doneCount}/{files.length} {tl("file")}</span>
          </div>
          <div className="h-36 space-y-1 overflow-y-auto rounded-xl border border-sky-200/75 bg-white/[0.82] p-2 font-code">
            {files.map((file) => {
              const purpose = plan.find((item) => item.path === file.path)?.purpose
              return (
                <div key={file.path} className="flex items-start gap-2 text-sm text-slate-700">
                  {file.status === 'done'
                    ? <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-sky-700" />
                    : file.status === 'queued'
                      ? <span className="mx-1 mt-1.5 h-2 w-2 shrink-0 rounded-full bg-sky-200" aria-label={tl("In attesa")} />
                      : <Loader2 className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin text-sky-500" />}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{file.path}</span>
                    {purpose && <span className="block truncate font-sans text-[11px] text-slate-500">{purpose}</span>}
                  </span>
                  <span className="shrink-0 text-xs font-semibold text-sky-700">{file.op === 'patch' ? tl("modifica") : file.op === 'delete' ? tl("eliminato") : `${file.lines} ln`}</span>
                </div>
              )
            })}
          </div>
        </div>
      )}

      {plan.length === 0 && files.length === 0 && reasoning && (
        <p className="px-1 text-xs text-slate-500">{tl("Sto definendo i file da creare...")}</p>
      )}
    </div>
  )
}

function ConversationBubble({ item, onShowFileDiff }: { item: CodingMessage; onShowFileDiff: (path: string) => void }) {
  const isUser = item.role === 'user' || item.actor_type === 'student' || item.actor_type === 'teacher'
  const kind = item.metadata_json?.kind
  const isFeedback = kind === 'agent_feedback' || kind === 'agent_progress' || kind === 'file_write_summary' || kind === 'agent_reasoning'
  const label = isUser ? 'Tu' : item.agent_name || tl("Agente")

  if (isFeedback) {
    const isFileSummary = kind === 'file_write_summary'
    const isReasoning = kind === 'agent_reasoning'
    const changedFiles = Array.isArray(item.metadata_json?.files)
      ? item.metadata_json.files.filter((file: any) => file?.path && file?.status !== 'invariato' && file?.status !== 'rimosso')
      : []
    const tone = isFileSummary
      ? { border: 'border-sky-300/60 bg-sky-50/90 ring-1 ring-sky-100/80', label: 'text-sky-700', text: 'text-slate-700', inner: 'border-sky-200/75 bg-white/[0.82]' }
      : isReasoning
        ? { border: 'border-amber-300/55 bg-amber-50/85 ring-1 ring-amber-100/80', label: 'text-amber-800', text: 'text-slate-800', inner: 'border-amber-200/80 bg-white/[0.82]' }
        : { border: 'border-[color:var(--border-subtle)] bg-[var(--surface-muted)]', label: 'text-[color:var(--text-secondary)]', text: 'text-[color:var(--text-primary)]', inner: 'border-white/70 bg-white/70' }
    return (
      <div className={`rounded-xl border px-3 py-2.5 shadow-sm ${tone.border}`}>
        <div className={`mb-1.5 text-xs font-semibold uppercase tracking-wide ${tone.label}`}>
          {label}
        </div>
        {isReasoning ? (
          <div className={`h-48 overflow-y-auto rounded-xl border p-3 ${tone.inner} ${tone.text}`}>
            <ReasoningMarkdown>{item.content}</ReasoningMarkdown>
          </div>
        ) : (
          <p className={`max-h-48 overflow-y-auto whitespace-pre-wrap text-xs leading-relaxed ${tone.text}`}>
            {item.content}
          </p>
        )}
        {isFileSummary && changedFiles.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {changedFiles.map((file: any) => (
              <button
                key={file.path}
                type="button"
                onClick={() => onShowFileDiff(String(file.path))}
                className="rounded-full border border-[rgba(62,169,244,0.24)] bg-white/75 px-2 py-1 text-xs font-semibold text-[var(--logo-blue-strong)] hover:border-[rgba(62,169,244,0.42)]"
                title={tl("Mostra modifiche (rosso = prima, celeste = dopo)")}
              >
                {file.path} · {file.lines} righe
              </button>
            ))}
          </div>
        )}
      </div>
    )
  }

  return (
    <div className={`flex ${isUser ? 'justify-end' : 'justify-start'}`}>
      <div className={`max-w-[92%] rounded-2xl px-3.5 py-3 shadow-sm ${
        isUser
          ? 'coding-user-bubble rounded-br-md text-[var(--logo-blue-strong)]'
          : 'rounded-bl-md border border-[color:var(--border-subtle)] bg-white text-[color:var(--text-primary)]'
      }`}>
        <div className={`mb-1 text-[11px] font-semibold uppercase tracking-wide ${isUser ? 'text-[var(--logo-blue-strong)]/70' : 'text-[color:var(--text-secondary)]'}`}>
          {label}
        </div>
        {Array.isArray(item.metadata_json?.attachments) && item.metadata_json.attachments.length > 0 && (
          <div className="mb-2 flex flex-wrap gap-1.5">
            {item.metadata_json.attachments.map((src: string, idx: number) => (
              <img key={idx} src={src} alt={tl("Allegato {0}", idx + 1)} className="h-14 w-14 rounded-lg border border-white/40 object-cover" />
            ))}
          </div>
        )}
        {Array.isArray(item.metadata_json?.documents) && item.metadata_json.documents.length > 0 && (
          <div className="mb-2 flex flex-wrap gap-1.5">
            {item.metadata_json.documents.map((name: string, idx: number) => (
              <span key={idx} className="inline-flex max-w-[12rem] items-center gap-1 rounded-full bg-white/50 px-2 py-0.5 text-[10px] font-semibold"><Paperclip className="h-3 w-3 shrink-0" /><span className="truncate">{name}</span></span>
            ))}
          </div>
        )}
        <p className="whitespace-pre-wrap text-xs leading-relaxed">{item.content}</p>
      </div>
    </div>
  )
}

// The preview iframe has no network: strip external resources so older projects (saved before the
// server-side sanitizer) don't spam CORS/500/connection errors. External fonts/scripts are removed,
// external <img> get an inline placeholder, external CSS url()/@import are neutralised.
const PREVIEW_PLACEHOLDER_IMG = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='400' height='300'%3E%3Crect width='400' height='300' fill='%23e2e8f0'/%3E%3C/svg%3E"
function stripExternalRefs(content: string, kind: 'html' | 'css'): string {
  if (kind === 'html') {
    return content
      .replace(/<link\b[^>]*href=["']https?:\/\/[^"']+["'][^>]*>/gi, '')
      .replace(/<script\b[^>]*\bsrc=["']https?:\/\/[^"']+["'][^>]*>\s*<\/script>/gi, '')
      .replace(/(<img\b[^>]*?\bsrc=)["']https?:\/\/[^"']*["']/gi, `$1"${PREVIEW_PLACEHOLDER_IMG}"`)
  }
  return content
    .replace(/@import[^;]*https?:\/\/[^;]*;/gi, '')
    .replace(/url\(\s*["']?https?:\/\/[^)]*\)/gi, 'none')
}

// New projects are real React/Vite apps (rendered by Sandpack); legacy projects are static
// index.html/styles.css/script.js (rendered by the srcDoc preview). Detect by file shape.
// Static check for the classic webcam bug of generated apps: the <video> is mounted only once the camera is
// "active", but the state becomes active only after the stream is attached to videoRef.current — which is still
// null — so the app spins on "Attivazione webcam…" forever and no error is ever raised for the fix loop to see.
function detectMediaPitfalls(files: GeneratedFile[]): SandpackRuntimeError[] {
  const found: SandpackRuntimeError[] = []
  for (const file of files) {
    if (!/\.(tsx|jsx)$/.test(file.path)) continue
    const code = file.content || ''
    if (/@mediapipe\/(face_mesh|hands|pose|camera_utils|holistic)|face-api\.js\/dist|cdn\.jsdelivr\.net\/npm\/@mediapipe/.test(code)) {
      found.push({
        kind: 'runtime',
        path: `/${file.path}`,
        message: tl("Il riconoscimento di volto/mani/corpo carica uno script legacy da CDN (MediaPipe face_mesh/hands/pose), fragile nel sandbox. ")
          + tl("Sostituiscilo con il motore della piattaforma: const tracker = await window.GolinelliAI.ml.face() (oppure .hand() / .pose()); ")
          + 'poi tracker.start(videoElement, { onResult }) o await tracker.detect(videoElement). Risultato: { detected, faces[i].landmarks (478 punti normalizzati 0..1), '
          + 'faces[i].features: leftEye, rightEye, nose, mouthTop, mouthBottom, eyeDistance, roll, mouthOpen, smile, eyesClosed }. '
          + tl("Rimuovi loadScript/CDN e l'uso di window.FaceMesh."),
      })
      continue
    }
    if (!/media\.(camera|cameraAndMicrophone)|getUserMedia|srcObject/.test(code)) continue
    const videoTag = /<video\b/g
    let match: RegExpExecArray | null
    while ((match = videoTag.exec(code))) {
      const before = code.slice(Math.max(0, match.index - 200), match.index)
      if (/(&&|\?)\s*\(?\s*(<[A-Za-z][^<>]*>\s*){0,2}$/.test(before)) {
        found.push({
          kind: 'runtime',
          path: `/${file.path}`,
          message: tl("La webcam non mostra mai il video: <video> è montato solo in modo condizionale (es. status === 'active' && <video …>), ")
            + tl("quindi videoRef.current è null quando si chiama media.attach() e lo stato non diventa mai \"attivo\" (la schermata resta su \"Attivazione webcam…\"). ")
            + tl("Correzione: il <video ref={videoRef} playsInline muted autoPlay> deve essere SEMPRE nel JSX (nascondilo con className/stile finché non è attivo), ")
            + tl("poi dopo aver ottenuto lo stream chiama media.attach(videoRef.current, stream) e SOLO DOPO imposta lo stato su \"attivo\"."),
        })
        break
      }
    }
  }
  return found
}

function isReactProject(files: GeneratedFile[]): boolean {
  if (files.some((f) => /\.(tsx|jsx)$/i.test(f.path))) return true
  const pkg = files.find((f) => f.path.replace(/^\.?\//, '') === 'package.json')
  if (pkg && /"react"\s*:/.test(pkg.content)) return true
  return false
}

async function waitForImageUrl(url: string, timeoutMs = 12000): Promise<void> {
  if (!/^https?:\/\//i.test(url) && !url.startsWith('/')) return
  const started = Date.now()
  let delay = 250
  while (Date.now() - started < timeoutMs) {
    try {
      let response = await fetch(url, { method: 'HEAD', cache: 'no-store' })
      if (response.status === 405 || response.status === 501) {
        response = await fetch(url, { method: 'GET', cache: 'no-store' })
      }
      const contentType = response.headers.get('content-type') || ''
      if (response.ok && contentType.startsWith('image/')) return
    } catch {
      // Static files can lag behind the API response briefly; retry below.
    }
    await new Promise((resolve) => window.setTimeout(resolve, delay))
    delay = Math.min(delay + 250, 1500)
  }
}

function buildPreviewHtml(files: GeneratedFile[], options: { enableInspector?: boolean; mlModels?: MlRuntimeModel[] } = {}) {
  if (!files.length) return ''
  const clean = (file: GeneratedFile) => {
    const low = file.path.toLowerCase()
    if (low.endsWith('.css')) return stripExternalRefs(file.content, 'css')
    if (low.endsWith('.html') || low.endsWith('.htm')) return stripExternalRefs(file.content, 'html')
    return file.content
  }
  const byPath = new Map(files.map((file) => [file.path, clean(file)]))
  const html = byPath.get('index.html') || '<!doctype html><html><head></head><body><main id="app"></main></body></html>'
  const css = byPath.get('styles.css') || ''
  const js = byPath.get('script.js') || ''
  const htmlFiles = Object.fromEntries(
    files
      .filter((file) => file.path.endsWith('.html'))
      .map((file) => [file.path, stripExternalRefs(file.content, 'html')]),
  )
  const safeCss = css.replace(/<\/style/gi, '<\\/style')
  const safeJs = js.replace(/<\/script/gi, '<\\/script')
  const wrappedJs = safeJs ? `<script>(() => {\n${safeJs}\n})();<\/script>` : ''

  let output = html
    .replace(/<link[^>]+href=["']styles\.css["'][^>]*>/i, `<style data-golinelli-shared-css>${safeCss}</style>`)
    .replace(/<script[^>]+src=["']script\.js["'][^>]*>\s*<\/script>/i, wrappedJs)

  if (!/<style[\s>]/i.test(output) && safeCss) {
    output = output.replace(/<\/head>/i, `<style data-golinelli-shared-css>${safeCss}</style></head>`)
  }
  if (!/<script[\s>]/i.test(output) && wrappedJs) {
    output = output.replace(/<\/body>/i, `${wrappedJs}</body>`)
  }
  // ML Lab models: define window.GolinelliML first, so the sketch's own scripts can call it straight away.
  if (options.mlModels?.length) {
    const stub = `<script>${buildMlStub(options.mlModels, window.location.origin).replace(/<\/script/gi, '<\\/script')}</script>`
    output = /<head[^>]*>/i.test(output) ? output.replace(/<head[^>]*>/i, (tag) => `${tag}${stub}`) : `${stub}${output}`
  }
  return injectPreviewRuntime(output, htmlFiles, safeCss, safeJs, options)
}

function injectPreviewRuntime(html: string, htmlFiles: Record<string, string>, css: string, js: string, options: { enableInspector?: boolean; mlModels?: MlRuntimeModel[] } = {}) {
  const sitePayload = JSON.stringify({ htmlFiles, css, js, enableInspector: options.enableInspector !== false }).replace(/</g, '\\u003c')
  const runtime = `<script>
(() => {
  const site = ${sitePayload};
  const pending = new Map();
  window.addEventListener('message', (event) => {
    const data = event.data || {};
    if (data.source !== 'golinelli-coding-host' || !pending.has(data.id)) return;
    const { resolve, reject } = pending.get(data.id);
    pending.delete(data.id);
    data.ok ? resolve(data.result) : reject(new Error(data.error || 'Chiamata AI non riuscita.'));
  });
  function callHost(action, payload, timeoutMs = 60000) {
    return new Promise((resolve, reject) => {
      const id = 'coding_' + Date.now() + '_' + Math.random().toString(36).slice(2);
      pending.set(id, { resolve, reject });
      window.parent.postMessage({ source: 'golinelli-coding-preview', id, action, payload }, '*');
      setTimeout(() => {
        if (!pending.has(id)) return;
        pending.delete(id);
        reject(new Error('La chiamata AI ha impiegato troppo tempo.'));
      }, timeoutMs);
    });
  }
  window.GolinelliAI = {
    chat: ({ content, history = [], profileKey = 'tutor', provider, model } = {}) =>
      callHost('chat', { content, history, profileKey, provider, model }),
    generateImage: (args = {}) => {
      const payload = typeof args === 'string'
        ? { prompt: args, provider: 'gpt-image-2-2026-04-21' }
        : { prompt: args.prompt, provider: args.provider || 'gpt-image-2-2026-04-21' };
      const notify = (status, message, result) => {
        if (typeof args === 'object' && typeof args.onStatus === 'function') args.onStatus({ status, message, result });
        window.dispatchEvent(new CustomEvent('golinelli:image-status', { detail: { status, message, result } }));
      };
      notify('generating', 'Genero l’immagine…');
      return callHost('generateImage', payload, 180000)
        .then((result) => {
          notify('ready', 'Immagine pronta.', result);
          return result;
        })
        .catch((error) => {
          notify('error', error && error.message ? error.message : 'Generazione immagine non riuscita.');
          throw error;
        });
    },
    saveData: ({ key, value } = {}) => callHost('saveData', { key, value }),
    loadData: ({ key } = {}) => callHost('loadData', { key }),
    deleteData: ({ key } = {}) => callHost('deleteData', { key }),
  };
  function cssPathFor(node) {
    if (!node || node.nodeType !== 1) return '';
    const parts = [];
    let current = node;
    while (current && current.nodeType === 1 && current !== document.body) {
      let part = current.tagName.toLowerCase();
      if (current.id) {
        part += '#' + current.id;
        parts.unshift(part);
        break;
      }
      const className = String(current.className || '').trim().split(/\\s+/).filter(Boolean).slice(0, 2).join('.');
      if (className) part += '.' + className;
      const parent = current.parentElement;
      if (parent) {
        const siblings = Array.from(parent.children).filter((child) => child.tagName === current.tagName);
        if (siblings.length > 1) part += ':nth-of-type(' + (siblings.indexOf(current) + 1) + ')';
      }
      parts.unshift(part);
      current = current.parentElement;
    }
    return parts.join(' > ');
  }
  function initInspector() {
    if (!site.enableInspector || document.querySelector('.golinelli-agent-button')) return;
    if (!document.body) return;
    if (!document.getElementById('golinelli-agent-style')) {
      const style = document.createElement('style');
      style.id = 'golinelli-agent-style';
      style.textContent = '.golinelli-agent-target{outline:2px solid #2563eb!important;outline-offset:2px!important}.golinelli-agent-button{position:fixed;z-index:2147483647;display:none;align-items:center;gap:4px;border:none;border-radius:999px;background:#2563eb;color:#fff;box-shadow:0 6px 18px rgba(37,99,235,.45);padding:5px 9px;font:700 11px/1 system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;cursor:pointer}.golinelli-agent-button:hover{background:#1d4ed8}';
      document.head.appendChild(style);
    }
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'golinelli-agent-button';
    button.title = "Chiedi all'AI di migliorare questa sezione";
    button.innerHTML = ${JSON.stringify(inspectorSparkles + '<span>AI</span>')};
    document.body.appendChild(button);
    let target = null;
    const pickTarget = (node) => {
      const element = node?.closest?.('section, article, main, header, footer, nav, form, aside, div');
      if (!element || element === document.body || element === document.documentElement || element === button) return null;
      if (element.closest?.('.golinelli-agent-button')) return null;
      return element;
    };
    document.addEventListener('mousemove', (event) => {
      // While hovering the button itself, keep it (and the current target) visible so it
      // can actually be clicked — otherwise it hides the instant the cursor reaches it.
      if (event.target === button || event.target?.closest?.('.golinelli-agent-button')) return;
      const next = pickTarget(event.target);
      if (target && target !== next) target.classList.remove('golinelli-agent-target');
      target = next;
      if (!target) {
        button.style.display = 'none';
        return;
      }
      target.classList.add('golinelli-agent-target');
      // Pin the icon to the element's top-right corner so it stays put and is easy to click.
      button.style.display = 'inline-flex';
      const rect = target.getBoundingClientRect();
      const bw = button.offsetWidth || 52;
      const bh = button.offsetHeight || 24;
      let left = rect.right - bw - 6;
      let top = rect.top + 6;
      left = Math.max(6, Math.min(left, window.innerWidth - bw - 6));
      top = Math.max(6, Math.min(top, window.innerHeight - bh - 6));
      button.style.left = left + 'px';
      button.style.top = top + 'px';
    }, true);
    document.addEventListener('mouseleave', () => {
      if (target) target.classList.remove('golinelli-agent-target');
      target = null;
      button.style.display = 'none';
    });
    button.addEventListener('click', async (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (!target) return;
      const original = button.innerHTML;
      try {
        await callHost('askAgent', {
          selector: cssPathFor(target),
          tagName: target.tagName.toLowerCase(),
          text: (target.innerText || '').trim(),
          html: target.outerHTML || ''
        });
        button.textContent = '✓ Inserito';
        setTimeout(() => { button.innerHTML = original; }, 1200);
      } catch (err) {}
    });
  }
  function scheduleInspector() {
    if (!site.enableInspector) return;
    if (document.body) {
      requestAnimationFrame(initInspector);
      return;
    }
    document.addEventListener('DOMContentLoaded', initInspector, { once: true });
  }
  function previewPageCandidate(value) {
    const clean = String(value || '').replace(/^#/, '').replace(/^\\.\\//, '').split('#')[0].split('?')[0].replace(/^\\//, '');
    if (!clean || clean === '/') return '';
    return clean.endsWith('.html') ? clean : clean + '.html';
  }
  function normalizePreviewPath(raw) {
    let hashCandidate = '';
    let pathCandidate = '';
    try {
      const url = new URL(raw, window.location.href);
      hashCandidate = previewPageCandidate(url.hash.slice(1));
      pathCandidate = previewPageCandidate(url.pathname.split('/').pop() || '');
    } catch {}
    const rawHash = String(raw || '').split('#')[1] || '';
    hashCandidate = hashCandidate || previewPageCandidate(rawHash);
    pathCandidate = pathCandidate || previewPageCandidate(String(raw || '').split('#')[0]);
    if (hashCandidate && site.htmlFiles[hashCandidate]) return hashCandidate;
    if (pathCandidate && site.htmlFiles[pathCandidate]) return pathCandidate;
    return pathCandidate || '';
  }
  function runSharedScript() {
    if (!site.js) return;
    const script = document.createElement('script');
    script.textContent = '(() => {\\n' + site.js + '\\n})();';
    document.body.appendChild(script);
  }
  function runInlineScript(source) {
    if (!source) return;
    const script = document.createElement('script');
    script.textContent = source;
    document.body.appendChild(script);
  }
  function renderLinkedPreviewPage(path) {
    const nextPath = normalizePreviewPath(path);
    const nextHtml = site.htmlFiles[nextPath];
    if (!nextHtml) return false;
    const parser = new DOMParser();
    const doc = parser.parseFromString(nextHtml, 'text/html');
    document.title = doc.querySelector('title')?.textContent || document.title;
    document.querySelectorAll('[data-golinelli-page-head]').forEach((node) => node.remove());
    doc.head.querySelectorAll('style').forEach((node) => {
      const style = document.createElement('style');
      style.setAttribute('data-golinelli-page-head', 'true');
      style.textContent = node.textContent || '';
      document.head.appendChild(style);
    });
    if (site.css) {
      document.querySelector('style[data-golinelli-shared-css]')?.remove();
      const style = document.createElement('style');
      style.setAttribute('data-golinelli-shared-css', 'true');
      style.textContent = site.css;
      document.head.appendChild(style);
    }
    const inlineScripts = [];
    doc.querySelectorAll('script').forEach((node) => {
      const src = node.getAttribute('src') || '';
      if (/script\\.js$/i.test(src)) return;
      if (node.textContent) inlineScripts.push(node.textContent);
      node.remove();
    });
    document.body.innerHTML = doc.body.innerHTML;
    runSharedScript();
    inlineScripts.forEach(runInlineScript);
    initInspector();
    return true;
  }
  document.addEventListener('click', (event) => {
    const link = event.target?.closest?.('a[href]');
    if (!link) return;
    const href = link.getAttribute('href') || '';
    if (href.startsWith('mailto:') || href.startsWith('tel:')) return;
    if (href.startsWith('http://') || href.startsWith('https://')) {
      event.preventDefault();
      callHost('openExternalLink', { url: href }).catch(() => {});
      return;
    }
    // In-page hash navigation. A srcdoc iframe resolves an <a href="#x"> against the PARENT page
    // URL, so the default click would navigate the iframe to the platform (CORS/sessionStorage
    // spam). Prevent that and set the hash programmatically — that stays on about:srcdoc and still
    // fires hashchange, so hash-based routers keep working inside the sandbox.
    if (href.startsWith('#')) {
      event.preventDefault();
      const id = href.slice(1);
      if (id) {
        try { window.location.hash = id; } catch (e) {}
        const el = document.getElementById(id);
        if (el && el.scrollIntoView) el.scrollIntoView({ behavior: 'smooth' });
      }
      return;
    }
    // Any other relative link: never let it navigate out of the sandbox.
    event.preventDefault();
    const nextPath = normalizePreviewPath(href);
    if (nextPath && site.htmlFiles[nextPath]) renderLinkedPreviewPage(nextPath);
  }, true);
  document.addEventListener('submit', (event) => { event.preventDefault(); }, true);
  // SPA routers using the History API with a path (e.g. pushState('/view')) would set the URL to
  // the parent origin and can trigger a navigation to the platform. Keep history hash-only.
  try {
    const _push = history.pushState.bind(history);
    const _replace = history.replaceState.bind(history);
    const safeUrl = (u) => (typeof u === 'string' && u.indexOf('#') === 0) ? u : null;
    history.pushState = function (s, t, u) { try { return _push(s, t, safeUrl(u)); } catch (e) {} };
    history.replaceState = function (s, t, u) { try { return _replace(s, t, safeUrl(u)); } catch (e) {} };
  } catch (e) {}
  const nativeOpen = window.open;
  window.open = function (url) {
    const target = typeof url === 'string' ? url : '';
    if (target.startsWith('http://') || target.startsWith('https://')) {
      callHost('openExternalLink', { url: target }).catch(() => {});
    }
    return null;
  };
  void nativeOpen;
  scheduleInspector();
})();
<\/script>`

  if (/<\/head>/i.test(html)) {
    return html.replace(/<\/head>/i, `${runtime}</head>`)
  }
  return `${runtime}${html}`
}

function GeneratedDescriptionPreview({ file }: { file: GeneratedFile }) {
 const lineCount = file.content.split('\n').length
 return (
 <div className="flex h-full min-h-0 flex-col overflow-hidden rounded-xl border border-white/10 bg-neutral-900">
 <div className="flex shrink-0 items-center justify-between gap-3 border-b border-white/10 bg-slate-900 px-3 py-2">
 <span className="rounded-full border border-emerald-400/30 bg-emerald-400/10 px-2 py-0.5 font-mono text-[10px] font-semibold text-emerald-100">
 {tl("markdown generato ·")} {lineCount} ln
 </span>
 <span className="truncate text-[10px] font-semibold text-slate-500">
 {tl("Compilato dal prompt")}
 </span>
 </div>
 <div className="min-h-0 flex-1 overflow-auto p-4">
 <div className="mb-3 rounded-lg border border-emerald-400/20 bg-emerald-400/10 px-3 py-2 text-xs font-semibold leading-relaxed text-emerald-50">
 {tl("Questo documento si aggiorna automaticamente dal prompt e dalle risposte alle domande. Per cambiare il progetto, usa il prompt a sinistra.")}
 </div>
 <div className="rounded-lg border border-white/10 bg-slate-950/70 px-4 py-3 text-slate-100">
 <ReasoningMarkdown dark>{file.content}</ReasoningMarkdown>
 </div>
 </div>
 </div>
 )
}

function HighlightedCodeEditor({ file, onChange, live = false }: { file: GeneratedFile; onChange: (content: string) => void; live?: boolean }) {
 const language = languageForFile(file)
 const editorRef = useRef<ReactCodeMirrorRef>(null)
 // While an agent writes the file, keep its newest lines in view.
 useEffect(() => {
 const scroller = live ? editorRef.current?.view?.scrollDOM : null
 if (scroller) scroller.scrollTop = scroller.scrollHeight
 }, [file.content, live])
 const lineCount = file.content.split('\n').length
 const extensions = useMemo(() => [
 ...getEditorExtensions('p5js', 'dark', 'jetbrains', editorKeymap(() => undefined), 450),
 EditorView.theme({
 '&': { height: '100%'},
 '.cm-editor': { height: '100%'},
 '.cm-scroller': { minHeight: '100%', overflow: 'auto'},
 '.cm-content': {
 minHeight: '100%',
 padding: '14px 0',
 },
 '.cm-line': {
 padding: '0 14px',
 },
 }),
 ], [])

 return (
 <div className="flex h-full min-h-0 flex-col overflow-hidden rounded-xl border border-white/10 bg-neutral-900">
 <div className="flex shrink-0 items-center justify-between border-b border-white/10 bg-slate-900 px-3 py-2">
 <span className="rounded-full border border-sky-400/30 bg-sky-400/10 px-2 py-0.5 font-mono text-[10px] font-semibold text-sky-100">
 {language} · {lineCount} ln
 </span>
 {live ? (
 <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-amber-300">
 <Loader2 className="h-3 w-3 animate-spin"/> {tl("In scrittura")}
 </span>
 ) : (
 <span className="text-[10px] font-semibold text-slate-500">CodeMirror</span>
 )}
 </div>
 <CodeMirror
 ref={editorRef}
 value={file.content}
 onChange={live ? undefined : onChange}
 editable={!live}
 extensions={extensions}
 height="100%"
 basicSetup={{
 lineNumbers: true,
 highlightActiveLineGutter: true,
 highlightSpecialChars: true,
 foldGutter: false,
 drawSelection: true,
 dropCursor: true,
 allowMultipleSelections: true,
 indentOnInput: true,
 syntaxHighlighting: false,
 bracketMatching: true,
 closeBrackets: true,
 autocompletion: true,
 rectangularSelection: true,
 crosshairCursor: false,
 highlightActiveLine: true,
 highlightSelectionMatches: true,
 closeBracketsKeymap: true,
 defaultKeymap: true,
 searchKeymap: true,
 historyKeymap: true,
 foldKeymap: false,
 completionKeymap: true,
 lintKeymap: false,
 }}
 className="min-h-0 flex-1 text-[13px]"
 aria-label={tl("Modifica {0}", file.path)}
 />
 </div>
 )
}

function languageForFile(file: GeneratedFile) {
 const language = (file.language || '').toLowerCase()
 if (language === 'javascript'|| language === 'js') return 'javascript'
 if (language === 'typescript'|| language === 'ts') return 'typescript'
 if (language === 'css') return 'css'
 if (language === 'html'|| language === 'markup') return 'markup'
 if (language === 'json') return 'json'
 if (file.path.endsWith('.js')) return 'javascript'
 if (file.path.endsWith('.ts')) return 'typescript'
 if (file.path.endsWith('.css')) return 'css'
 if (file.path.endsWith('.html')) return 'markup'
 if (file.path.endsWith('.json')) return 'json'
 return 'text'
}

type DiffRow =
 | { collapsed: true; count: number }
 | { collapsed?: false; type: 'same'| 'add'| 'del'; text: string }

// Line-level diff (LCS) between the previous and latest version of a file.
function computeLineDiff(oldText: string, newText: string): { type: 'same'| 'add'| 'del'; text: string }[] {
 const a = oldText.split('\n')
 const b = newText.split('\n')
 const n = a.length
 const m = b.length
 // Guard against pathological O(n*m) blow-ups on very large files.
 if (n > 2000 || m > 2000) {
 return [
 ...a.map((text) => ({ type: 'del'as const, text })),
 ...b.map((text) => ({ type: 'add'as const, text })),
 ]
 }
 const dp: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0))
 for (let i = n - 1; i >= 0; i--) {
 for (let j = m - 1; j >= 0; j--) {
 dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
 }
 }
 const out: { type: 'same'| 'add'| 'del'; text: string }[] = []
 let i = 0
 let j = 0
 while (i < n && j < m) {
 if (a[i] === b[j]) {
 out.push({ type: 'same', text: a[i] })
 i++
 j++
 } else if (dp[i + 1][j] >= dp[i][j + 1]) {
 out.push({ type: 'del', text: a[i] })
 i++
 } else {
 out.push({ type: 'add', text: b[j] })
 j++
 }
 }
 while (i < n) out.push({ type: 'del', text: a[i++] })
 while (j < m) out.push({ type: 'add', text: b[j++] })
 return out
}

// Collapse long runs of unchanged lines, keeping a few lines of context around each change.
function buildDiffRows(oldText: string, newText: string): DiffRow[] {
 const diff = computeLineDiff(oldText, newText)
 const CONTEXT = 3
 const keep = new Array(diff.length).fill(false)
 diff.forEach((entry, index) => {
 if (entry.type !== 'same') {
 for (let k = Math.max(0, index - CONTEXT); k <= Math.min(diff.length - 1, index + CONTEXT); k++) keep[k] = true
 }
 })
 const rows: DiffRow[] = []
 let i = 0
 while (i < diff.length) {
 if (diff[i].type === 'same'&& !keep[i]) {
 let count = 0
 while (i < diff.length && diff[i].type === 'same'&& !keep[i]) {
 count++
 i++
 }
 rows.push({ collapsed: true, count })
 } else {
 rows.push({ type: diff[i].type, text: diff[i].text })
 i++
 }
 }
 return rows
}

function DiffViewer({
 path,
 oldContent,
 newContent,
 onClose,
 onOpenInEditor,
}: {
 path: string
 oldContent: string
 newContent: string
 onClose: () => void
 onOpenInEditor: () => void
}) {
 const rows = useMemo(() => buildDiffRows(oldContent, newContent), [oldContent, newContent])
 const hasChanges = rows.some((row) => !row.collapsed && row.type !== 'same')

 return (
 <div className="fixed inset-0 z-50 flex flex-col bg-slate-950/50 p-4 backdrop-blur-sm">
 <div className="mx-auto flex h-full w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
 <header className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-slate-200 px-4">
 <div className="flex min-w-0 items-center gap-2 text-sm font-semibold text-slate-900">
 <FileCode2 className="h-4 w-4 shrink-0"/>
 <span className="truncate">{path}</span>
 </div>
 <div className="flex shrink-0 items-center gap-2">
 <Button
 type="button"
 onClick={onOpenInEditor}
 variant="outline"
 density="compact"
 className="text-xs font-semibold"
 >
 {tl("Apri nel codice")}
 </Button>
 <button
 type="button"
 onClick={onClose}
 className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
 title={tl("Chiudi")}
 >
 <X className="h-5 w-5"/>
 </button>
 </div>
 </header>
 <div className="min-h-0 flex-1 overflow-auto bg-neutral-900 py-2 font-mono text-[12px] leading-relaxed">
 {!hasChanges && (
 <div className="px-4 py-6 text-center text-xs text-slate-400">{tl("Nessuna differenza rispetto alla versione precedente.")}</div>
 )}
 {rows.map((row, index) =>
 row.collapsed ? (
 <div key={index} className="px-3 py-1 text-center text-[10px] text-slate-500">
 ··· {row.count} {tl("righe invariate ···")}
 </div>
 ) : (
 <div
 key={index}
 className={`flex ${row.type === 'add' ? 'bg-sky-500/15' : row.type === 'del' ? 'bg-rose-500/15' : ''}`}
              >
                <span
                  className={`w-5 shrink-0 select-none text-center ${row.type === 'add' ? 'text-sky-400' : row.type === 'del' ? 'text-rose-400' : 'text-slate-600'}`}
                >
                  {row.type === 'add' ? '+' : row.type === 'del' ? '-' : ' '}
                </span>
                <span
                  className={`whitespace-pre-wrap break-words ${row.type === 'add' ? 'text-sky-200' : row.type === 'del' ? 'text-rose-300' : 'text-slate-300'}`}
                >
                  {row.text || ' '}
                </span>
              </div>
            ),
          )}
        </div>
        <footer className="flex shrink-0 items-center gap-4 border-t border-slate-200 px-4 py-2 text-[11px] font-semibold">
          <span className="flex items-center gap-1.5 text-rose-600">
            <span className="h-2.5 w-2.5 rounded bg-rose-400" />
            {tl("Prima")}
          </span>
          <span className="flex items-center gap-1.5 text-sky-600">
            <span className="h-2.5 w-2.5 rounded bg-sky-400" />
            {tl("Dopo")}
          </span>
        </footer>
      </div>
    </div>
  )
}

function CodingToolbarIconButton({
  icon,
  label,
  active = false,
  disabled = false,
  onClick,
  title,
  tone = 'neutral',
  dark = false,
}: {
  icon: ReactNode
  label: string
  active?: boolean
  disabled?: boolean
  onClick: () => void
  title?: string
  tone?: 'neutral' | 'success'
  dark?: boolean
}) {
  const toneClasses = tone === 'success'
    ? 'text-emerald-700 hover:bg-emerald-50 hover:text-emerald-800 focus-visible:bg-emerald-50'
    : dark
      ? 'text-slate-300 hover:bg-white/10 hover:text-white focus-visible:bg-white/10'
      : 'text-slate-500 hover:bg-white hover:text-slate-950 focus-visible:bg-white'
  const activeClasses = dark ? 'bg-white text-slate-950 shadow-sm' : 'bg-white text-slate-950 shadow-sm'

  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title || label}
      aria-label={title || label}
      className={`group inline-flex h-8 min-w-8 shrink-0 items-center justify-center overflow-hidden rounded-[var(--selection-radius)] text-xs font-semibold transition-[max-width,padding,background-color,color,box-shadow] duration-300 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[rgba(62,169,244,0.45)] ${
        active
          ? `max-w-[11rem] px-3 ${activeClasses}`
          : `max-w-8 px-0 hover:max-w-[11rem] hover:px-3 focus-visible:max-w-[11rem] focus-visible:px-3 ${toneClasses}`
      } disabled:pointer-events-none disabled:max-w-8 disabled:px-0 disabled:opacity-45`}
    >
      <span className="flex h-4 w-4 shrink-0 items-center justify-center">{icon}</span>
      <span
        className={`overflow-hidden whitespace-nowrap transition-[max-width,margin,opacity] duration-300 ease-out ${
          active
            ? 'ml-2 max-w-[9rem] opacity-100'
            : 'ml-0 max-w-0 opacity-0 group-hover:ml-2 group-hover:max-w-[9rem] group-hover:opacity-100 group-focus-visible:ml-2 group-focus-visible:max-w-[9rem] group-focus-visible:opacity-100'
        }`}
      >
        {label}
      </span>
    </button>
  )
}

function PanelHeader({
  icon: Icon,
  title,
  dark = false,
  action,
  compact = false,
}: {
  icon: typeof Code2
  title: string
  dark?: boolean
  action?: ReactNode
  compact?: boolean
}) {
  return (
    <div className={`flex h-12 items-center gap-2 border-b ${compact ? 'justify-center px-2' : 'justify-between px-4'} ${dark ? 'border-white/10 bg-slate-900 text-white' : 'border-slate-100 bg-white text-slate-900'}`}>
      <div className={`flex min-w-0 items-center gap-2 ${compact ? 'sr-only' : ''}`}>
        <Icon className="h-4 w-4" />
        <h2 className="truncate text-sm font-semibold">{title}</h2>
      </div>
      {action}
    </div>
  )
}
