import { NavbarMusicButton } from '@/components/voice-lab/BackgroundAudio'
import BackgroundJobsIndicator from '@/components/BackgroundJobsIndicator'
import { NavbarCalendarClock } from '@/components/NavbarCalendarClock'
import { useEffect, useState, useCallback, useRef, lazy, memo, Suspense, type ComponentType, type SVGProps } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { useNavigate, useLocation } from 'react-router-dom'
import { motion, AnimatePresence } from 'framer-motion'
import { io } from 'socket.io-client'
import { acquireSocket, releaseSocket } from '@/hooks/useSocket'
import { useAuthStore } from '@/stores/auth'
import { useUiThemeScope } from '@/stores/uiTheme'
import { agenticSharingApi, boardsApi, solidModelerApi, studentApi } from '@/lib/api'
import { Card, CardContent } from '@/components/ui/card'
import { Bot, Brain, Award, Calculator, ListChecks, MessageSquare, MessageSquarePlus, FileEdit, Loader2, ChevronRight, Sparkles, ClipboardList, FileText, LayoutDashboard, Home, Menu, BookOpen, Code2, KanbanSquare, X, LogOut, Radio, Video, Wifi, FolderOpen, GitBranch, Wand2 } from '@/components/icons'
import { MushroomIcon, Cube3DIcon, CanvasEaselIcon } from '@/components/icons/CustomIcons'
import { AcademicAiIcon } from '@/components/icons/AcademicAiIcon'
const ChatbotModule         = lazy(() => import('./ChatbotModule'))
const TasksModule           = lazy(() => import('./TasksModule'))
const ClassificationModule  = lazy(() => import('./ClassificationModule'))
const StudentDocumentsModule = lazy(() => import('./StudentDocumentsModule'))
const StudentNotebookModule = lazy(() => import('../notebook/StudentNotebookModule'))
const StudentWikiPage       = lazy(() => import('./StudentWikiPage'))
const StudentSmartCanvasModule = lazy(() => import('./StudentSmartCanvasModule'))
const StudentDataflowModule = lazy(() => import('./StudentDataflowModule'))
const StudentCodingLabModule = lazy(() => import('./StudentCodingLabModule'))
const BoardManager = lazy(() => import('@/components/boards/BoardManager'))
const StudentSolidModelsModule = lazy(() => import('./StudentSolidModelsModule'))
const StudentMeshyLab = lazy(() => import('@/components/meshy/UnifiedMeshyLab'))
const DesktopPage           = lazy(() => import('../shared/DesktopPage'))
const StudentDriveBrowser   = lazy(() => import('@/components/drive/DriveBrowser').then((module) => ({ default: module.DriveBrowser })))
import ChatSidebar from '@/components/ChatSidebar'
import { ClassChatDock } from '@/components/ClassChatDock'

// Right padding (pr-4) around the class-chat card; added to the column width so the
// card edge tracks the cursor exactly while dragging the resize grip.
const CHAT_SIDEBAR_GUTTER = 28
const CHAT_DOCK_WIDTH = 52
import { LogoMark } from '@/components/LogoMark'
import { ShellFullscreenCorner } from '@/components/ShellFullscreen'
import { StudentNavbar } from '@/components/StudentNavbar'
import { NavbarUserIdentity } from '@/design'
import LiveInteractionStudentOverlay from '@/components/LiveInteractionStudentOverlay'
import { FloatingHelper } from '@/components/FloatingHelper'
import { FloatingClassChat } from '@/components/FloatingClassChat'
import { useClassChatSidebar } from '@/hooks/useClassChatSidebar'
import TuringTestPanel from '@/components/TuringTestPanel'
import { useIsIOS, useMobile } from '@/hooks/useMobile'
import { useSwipeBack } from '@/hooks/useSwipeBack'
import { AppBackground } from '@/components/ui/AppBackground'
import { PageFrame } from '@/components/ui/PageFrame'
import { getStudentAccentTheme, loadStudentAccent, type StudentAccentId } from '@/lib/studentAccent'
import { getAppBackgroundGradient } from '@/lib/theme'
import { publishRealtimeEvent, usePlatformRealtimeSync } from '@/lib/realtimeEvents'
import { tl } from '@/i18n/tl'

const VIEW_STATE_MIN_INTERVAL_MS = 1000

interface SessionInfo {
  session: {
    id: string
    title: string
    status: string
    join_code: string
  }
  student: {
    id: string
    nickname: string
    is_frozen: boolean
  }
  teacher?: {
    id: string
    name: string
  } | null
  enabled_modules: Array<{
    key: string
    is_enabled?: boolean
    config: Record<string, unknown>
  }>
}

type StudentTaskSummary = {
  task_type: string
  submission: { id: string } | null
}

const NON_SUBMITTABLE_TASK_TYPES = new Set(['lesson', 'presentation', 'student_submission'])

type ModuleConfig = {
  label: string
  description: string
  icon: ComponentType<SVGProps<SVGSVGElement>>
  colorClass: string
  bgClass: string
  borderClass: string
  shadowClass: string
}

function getModuleConfig(t: (key: string) => string): Record<string, ModuleConfig> {
  const chatEntry: ModuleConfig = {
    label: t('student_dashboard.chat_label'),
    description: t('student_dashboard.chat_desc'),
    icon: MessageSquare,
    colorClass: 'text-sky-700',
    bgClass: 'bg-sky-100',
    borderClass: 'border-sky-200/70',
    shadowClass: 'shadow-sky-100/40',
  }
  return {
    chatbot: {
      label: t('student_dashboard.chatbot_label'),
      description: t('student_dashboard.chatbot_desc'),
      icon: AcademicAiIcon,
      colorClass: 'text-indigo-700',
      bgClass: 'bg-indigo-100',
      borderClass: 'border-indigo-200/70',
      shadowClass: 'shadow-indigo-100/40',
    },
    classification: {
      label: t('student_dashboard.ml_label'),
      description: t('student_dashboard.ml_desc'),
      icon: Brain,
      colorClass: 'text-emerald-700',
      bgClass: 'bg-emerald-100',
      borderClass: 'border-emerald-200/70',
      shadowClass: 'shadow-emerald-100/40',
    },
    documents: {
      label: t('student_dashboard.docs_label'),
      description: t('student_dashboard.docs_desc'),
      icon: FileEdit,
      colorClass: 'text-violet-700',
      bgClass: 'bg-violet-100',
      borderClass: 'border-violet-200/70',
      shadowClass: 'shadow-violet-100/40',
    },
    self_assessment: {
      label: t('student_dashboard.quiz_label'),
      description: t('student_dashboard.quiz_desc'),
      icon: Award,
      colorClass: 'text-amber-700',
      bgClass: 'bg-amber-100',
      borderClass: 'border-amber-200/70',
      shadowClass: 'shadow-amber-100/40',
    },
    chat: chatEntry,
    classe: chatEntry,
    desktop: {
      label: t('student_nav.desktop_label'),
      description: t('student_nav.desktop_desc'),
      icon: LayoutDashboard,
      colorClass: 'text-indigo-700',
      bgClass: 'bg-indigo-100',
      borderClass: 'border-indigo-200/70',
      shadowClass: 'shadow-indigo-100/40',
    },
    wiki: {
      label: t('student_nav.wiki_label'),
      description: t('student_nav.wiki_desc'),
      icon: BookOpen,
      colorClass: 'text-cyan-800',
      bgClass: 'bg-cyan-100',
      borderClass: 'border-cyan-200/70',
      shadowClass: 'shadow-cyan-100/40',
    },
    coding: {
      label: t('navbar.nav_coding_lab'),
      description: t('student_nav.coding_desc'),
      icon: Code2,
      colorClass: 'text-slate-800',
      bgClass: 'bg-slate-100',
      borderClass: 'border-slate-200/80',
      shadowClass: 'shadow-slate-100/40',
    },
    models3d: {
      label: '3D Lab',
      description: tl("Modella oggetti 3D e guarda quelli condivisi dal docente"),
      icon: Cube3DIcon,
      colorClass: 'text-violet-800',
      bgClass: 'bg-violet-100',
      borderClass: 'border-violet-200/80',
      shadowClass: 'shadow-violet-100/40',
    },
    dataflow: {
      label: tl("Dataflow Studio"),
      description: tl("Costruisci flussi di dati, grafici e modelli collegando nodi"),
      icon: GitBranch,
      colorClass: 'text-violet-800',
      bgClass: 'bg-violet-100',
      borderClass: 'border-violet-200/80',
      shadowClass: 'shadow-violet-100/40',
    },
    smart_canvas: {
      label: tl("Lavagne intelligenti"),
      description: tl("Lavagne collaborative con un assistente che legge e disegna con te"),
      icon: CanvasEaselIcon,
      colorClass: 'text-pink-800',
      bgClass: 'bg-pink-100',
      borderClass: 'border-pink-200/80',
      shadowClass: 'shadow-pink-100/40',
    },
    models3d_ai: {
      label: tl("AI 3D"),
      description: tl("Genera modelli 3D da un testo o da un’immagine"),
      icon: MushroomIcon,
      colorClass: 'text-fuchsia-800',
      bgClass: 'bg-fuchsia-100',
      borderClass: 'border-fuchsia-200/80',
      shadowClass: 'shadow-fuchsia-100/40',
    },
    files: {
      label: 'Files',
      description: tl("Materiali e cartelle condivisi dal docente"),
      icon: FolderOpen,
      colorClass: 'text-blue-800',
      bgClass: 'bg-blue-100',
      borderClass: 'border-blue-200/80',
      shadowClass: 'shadow-blue-100/40',
    },
    boards: {
      label: 'Board',
      description: tl("Organizza task e idee con la classe"),
      icon: KanbanSquare,
      colorClass: 'text-sky-800',
      bgClass: 'bg-sky-100',
      borderClass: 'border-sky-200/80',
      shadowClass: 'shadow-sky-100/40',
    },
  }
}

// Animation variants for page transitions
const pageVariants = {
  initial: { opacity: 0, x: 20 },
  animate: { opacity: 1, x: 0 },
  exit: { opacity: 0, x: -20 },
}

const MOBILE_MODULE_ORDER: Array<string | null> = [
  null,
  'chatbot',
  'chatbot_studentbots',
  'chatbot_teacherbots',
  'live',
  'classe',
  'self_assessment',
  'documents',
  'files',
  'classification',
  'coding',
  'boards',
  'models3d',
  'models3d_ai',
  'smart_canvas',
  'dataflow',
]

export default function StudentDashboard() {
  const { studentSession, logout } = useAuthStore()
  useUiThemeScope()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  usePlatformRealtimeSync(queryClient)
  const location = useLocation()
  const [sessionInfo, setSessionInfo] = useState<SessionInfo | null>(null)
  const [loading, setLoading] = useState(true)
  const [activeModule, setActiveModule] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null
    // Reload/refresh should keep the student on the page they were on, not bounce them home.
    const stored = window.sessionStorage.getItem('student_active_module')
    if (stored !== null) return stored === '' ? null : stored
    return window.innerWidth < 768 ? null : 'chatbot'
  })
  // Teachers currently watching this student's view (subjective view), announced by the gateway.
  const [observingTeachers, setObservingTeachers] = useState<string[]>([])
  // The navbar background-job indicator opens the module a job belongs to.
  useEffect(() => {
    const open = (event: Event) => {
      const key = (event as CustomEvent<string>).detail
      if (typeof key === 'string' && key) setActiveModule(key)
    }
    window.addEventListener('student-open-module', open)
    return () => window.removeEventListener('student-open-module', open)
  }, [])
  const [openTaskId, setOpenTaskId] = useState<string | null>(null)
  const [openDocumentTaskId, setOpenDocumentTaskId] = useState<string | null>(null)
  const [lastDocument] = useState<string | null>(null)
  const [sidebarWidth, setSidebarWidth] = useState(380)
  const [isResizingChat, setIsResizingChat] = useState(false)
  const chatColumnRef = useRef<HTMLDivElement>(null)
  const previewChatWidth = useCallback((width: number) => {
    if (chatColumnRef.current) chatColumnRef.current.style.width = `${width + CHAT_SIDEBAR_GUTTER}px`
  }, [])
  const [selectedTeacherbotId, setSelectedTeacherbotId] = useState<string | null>(null)
  const [oggiImparoLesson, setOggiImparoLesson] = useState<string | null>(null)
  const [showSidebar, setShowSidebar] = useClassChatSidebar('student', studentSession?.student_id)
  const [studentAccent, setStudentAccent] = useState<StudentAccentId>(loadStudentAccent())
  const [sharedCodingProject, setSharedCodingProject] = useState<{ projectId: string; nonce: number } | null>(null)
  const [studentChatSidebarOpen, setStudentChatSidebarOpen] = useState(false)
  const studentRealtimeSocketRef = useRef<ReturnType<typeof io> | null>(null)
  const [studentRealtimeSocket, setStudentRealtimeSocket] = useState<ReturnType<typeof io> | null>(null)
  useEffect(() => {
    const socket = studentRealtimeSocket
    // The teacher's own subjective-view tab must not warn itself.
    if (!socket || localStorage.getItem('_subjective_mode')) return
    const onObserver = (payload: { active?: boolean; teachers?: string[] }) => {
      setObservingTeachers(payload?.active ? (payload.teachers || []) : [])
    }
    const onDisconnect = () => setObservingTeachers([])
    socket.on('subjective_observer_changed', onObserver)
    socket.on('disconnect', onDisconnect)
    return () => {
      socket.off('subjective_observer_changed', onObserver)
      socket.off('disconnect', onDisconnect)
    }
  }, [studentRealtimeSocket])
  const activeModuleRef = useRef<string | null>(activeModule)

  useEffect(() => {
    activeModuleRef.current = activeModule
    if (typeof window !== 'undefined') {
      window.sessionStorage.setItem('student_active_module', activeModule ?? '')
    }
    const socket = studentRealtimeSocketRef.current
    if (!socket?.connected) return
    if (localStorage.getItem('_subjective_mode')) {
      socket.emit('subjective_command', { module_key: activeModule, context: {} })
      return
    }
    // Students publish through the throttled, observer-gated path of the realtime effect.
    window.dispatchEvent(new CustomEvent('student-subjective-state', { detail: { module_key: activeModule, context: {} } }))
  }, [activeModule])

  const { data: studentTasks = [] } = useQuery<StudentTaskSummary[]>({
    queryKey: ['student-tasks'],
    queryFn: async () => (await studentApi.getTasks()).data,
    enabled: Boolean(studentSession),
  })
  const pendingTasksCount = studentTasks.filter(
    (task) => !task.submission && !NON_SUBMITTABLE_TASK_TYPES.has(task.task_type),
  ).length
  const { data: sharedBoards = [] } = useQuery<{ id: string; title: string; visibility: string }[]>({
    queryKey: ['student-shared-boards', sessionInfo?.session.id],
    queryFn: async () => (await boardsApi.list()).data,
    enabled: Boolean(sessionInfo?.session.id),
  })
  const { data: sharedSolidModels = [] } = useQuery({
    queryKey: ['student-solid-models', sessionInfo?.session.id],
    queryFn: async () => (await solidModelerApi.studentList()).data,
    enabled: Boolean(sessionInfo?.session.id),
    staleTime: 60_000,
  })

  const { data: sharedWorkflows = [] } = useQuery({
    queryKey: ['student-shared-workflows', sessionInfo?.session.id],
    queryFn: async () => (await agenticSharingApi.studentList()).data,
    enabled: Boolean(sessionInfo?.session.id),
    staleTime: 60_000,
  })

  const exitStudentSession = useCallback(() => {
    const subjectiveModeRaw = localStorage.getItem('_subjective_mode')
    const teacherToken = localStorage.getItem('_teacher_token_backup')
    const teacherUser = localStorage.getItem('_teacher_user_backup')
    if (subjectiveModeRaw && teacherToken && teacherUser) {
      try {
        const subjectiveMode = JSON.parse(subjectiveModeRaw) as { returnPath?: string }
        useAuthStore.getState().setUser(JSON.parse(teacherUser), teacherToken)
        localStorage.removeItem('_subjective_mode')
        localStorage.removeItem('_teacher_token_backup')
        localStorage.removeItem('_teacher_user_backup')
        localStorage.removeItem('student_token')
        navigate(subjectiveMode.returnPath || '/teacher')
        return
      } catch {
        // Fall through to the regular student logout flow.
      }
    }
    localStorage.removeItem('student_token')
    window.sessionStorage.removeItem('student_active_module')
    logout()
    navigate('/join')
  }, [logout, navigate])

  const { isMobile } = useMobile()
  const isIOS = useIsIOS()

  useEffect(() => {
    const handleOpenSharedProject = (event: Event) => {
      const detail = (event as CustomEvent<{ projectId?: string }>).detail
      if (!detail?.projectId) return
      setSharedCodingProject({ projectId: detail.projectId, nonce: Date.now() })
      setActiveModule('coding')
      setShowSidebar(false)
    }
    window.addEventListener('coding-lab-open-shared-project', handleOpenSharedProject)
    return () => window.removeEventListener('coding-lab-open-shared-project', handleOpenSharedProject)
  }, [])

  useEffect(() => {
    const params = new URLSearchParams(location.search)
    if (params.get('module') === 'coding' && params.get('project')) {
      setActiveModule('coding')
      setShowSidebar(false)
    }
    // A smart canvas opened from a Vibe Lab platform: /student?module=smart_canvas&board=<id>
    if (params.get('module') === 'smart_canvas' && params.get('board')) {
      setActiveModule('smart_canvas')
      setShowSidebar(false)
    }
  }, [location.search])

  // Handle swipe back on mobile
  const handleSwipeBack = useCallback(() => {
    if (activeModule) {
      setActiveModule(null)
    }
  }, [activeModule])

  const handleNotificationClick = useCallback((notification: any) => {
    try {
      const data = typeof notification.notification_data === 'string'
        ? JSON.parse(notification.notification_data)
        : notification.notification_data

      const notifType = (notification.notification_type || '').toString().toLowerCase()
      const taskType = (data?.task_type || '').toString().toLowerCase()
      const effectiveType = taskType || notifType

      // Teacherbot
      if (notifType === 'teacherbot_published') {
        const teacherbotId = data?.teacherbot_id
        if (teacherbotId) {
          // Re-select even when the same bot is clicked again (after leaving the chat), and refresh the list in
          // case the bot was published after the page loaded.
          queryClient.invalidateQueries({ queryKey: ['student-teacherbots'] })
          setSelectedTeacherbotId(null)
          setTimeout(() => setSelectedTeacherbotId(teacherbotId), 0)
          setActiveModule('chatbot')
        }
        return
      }

      const taskId = data?.task_id
      const DOCUMENT_TYPES = new Set(['lesson', 'presentation', 'presentation_v2', 'document_v1', 'document'])

      if (taskId) {
        if (DOCUMENT_TYPES.has(effectiveType)) {
          // lesson / presentation → Documents module
          queryClient.invalidateQueries({ queryKey: ['student-tasks'] })
          setOpenDocumentTaskId(null)
          setTimeout(() => setOpenDocumentTaskId(taskId), 0)
          setActiveModule('documents')
        } else {
          // quiz / exercise / discussion / any other task → Tasks module
          // Invalidate so the fresh task appears immediately after module mounts
          queryClient.invalidateQueries({ queryKey: ['student-tasks'] })
          setOpenTaskId(null)
          setTimeout(() => setOpenTaskId(taskId), 0)
          setActiveModule('self_assessment')
          navigate({ search: `?taskId=${taskId}&jump=${Date.now()}` }, { replace: false })
        }
        return
      }

      // Document upload notification (document_id without task_id)
      if (data?.document_id || effectiveType === 'document') {
        setActiveModule('documents')
      }
    } catch {
      // Ignore malformed notification data
    }
  }, [navigate, queryClient])

  const swipeState = useSwipeBack({
    onSwipeBack: handleSwipeBack,
    // Safari already owns the edge-back gesture. A non-passive document-level touch listener
    // delays normal taps on iPhone, especially while a heavy workspace is mounted.
    enabled: isMobile && !isIOS && activeModule !== null,
  })

  useEffect(() => {
    if (!studentSession) {
      navigate('/join')
      return
    }

    const fetchSession = async () => {
      try {
        const response = await studentApi.getSession()
        setSessionInfo(response.data)

        // Check for direct task link via query param
        const searchParams = new URLSearchParams(location.search)
        const taskId = searchParams.get('taskId')
        if (taskId) {
          setActiveModule('self_assessment')
          setOpenTaskId(taskId)
        }

      } catch {
        exitStudentSession()
      } finally {
        setLoading(false)
      }
    }

    fetchSession()

    const interval = setInterval(() => {
      studentApi.heartbeat(document.visibilityState === 'visible').catch((error: any) => {
        const status = error?.response?.status
        if (status === 401 || status === 403) {
          exitStudentSession()
        }
      })
    }, 30000)

    return () => clearInterval(interval)
  }, [studentSession, navigate, location.search, exitStudentSession])

  useEffect(() => {
    const handleSessionRevoked = () => exitStudentSession()
    window.addEventListener('studentSessionAccessRevoked', handleSessionRevoked)
    return () => window.removeEventListener('studentSessionAccessRevoked', handleSessionRevoked)
  }, [exitStudentSession])

  useEffect(() => {
    const handlePrivateChatDisabled = () => {}
    window.addEventListener('studentPrivateChatDisabled', handlePrivateChatDisabled)
    return () => window.removeEventListener('studentPrivateChatDisabled', handlePrivateChatDisabled)
  }, [])

  useEffect(() => {
    const refreshTasks = () => {
      queryClient.invalidateQueries({ queryKey: ['student-tasks'] })
    }
    window.addEventListener('student-task-published', refreshTasks)
    return () => window.removeEventListener('student-task-published', refreshTasks)
  }, [queryClient])

  useEffect(() => {
    const studentToken = localStorage.getItem('student_token')
    const studentId = studentSession?.student_id
    if (!studentToken || !studentId || !sessionInfo?.session?.id) return

    // The tab's shared socket (also used by the class chat): a second connection per student doubled the
    // gateway's sockets and every session broadcast.
    const socket = acquireSocket(studentToken)
    const listeners: Array<[string, (...args: any[]) => void]> = []
    const on = (event: string, handler: (...args: any[]) => void) => {
      listeners.push([event, handler])
      socket.on(event, handler)
    }
    studentRealtimeSocketRef.current = socket
    setStudentRealtimeSocket(socket)
    const isSubjectiveObserver = Boolean(localStorage.getItem('_subjective_mode'))

    const applySubjectiveState = (state: { module_key?: string | null; context?: Record<string, unknown> } | null | undefined) => {
      if (!state) return
      ;(window as any).__golinelliSubjectiveState = state
      if ('module_key' in state) setActiveModule(state.module_key || null)
      window.dispatchEvent(new CustomEvent('student-subjective-sync', { detail: state }))
      window.setTimeout(() => {
        window.dispatchEvent(new CustomEvent('student-subjective-sync', { detail: state }))
      }, 80)
    }

    // The student's workspace is mirrored only while a teacher is actually watching it, and at most once per
    // second: chat drafts and streamed replies change many times a second and are useless with no observer.
    let observed = false
    let latestViewState: { module_key?: string | null; context?: Record<string, unknown> } | null = null
    let lastViewStateAt = 0
    let viewStateTimer: number | undefined
    const publishCurrentState = () => {
      window.clearTimeout(viewStateTimer)
      viewStateTimer = undefined
      if (!observed || !socket.connected) return
      lastViewStateAt = Date.now()
      socket.emit('student_view_state', {
        module_key: latestViewState?.module_key ?? activeModuleRef.current,
        context: latestViewState?.context || {},
      })
    }
    const scheduleViewState = () => {
      if (!observed || viewStateTimer !== undefined) return
      viewStateTimer = window.setTimeout(publishCurrentState, Math.max(0, VIEW_STATE_MIN_INTERVAL_MS - (Date.now() - lastViewStateAt)))
    }

    const handleConnect = () => {
      if (isSubjectiveObserver) {
        socket.emit('subjective_observer_ready', {}, (response: { state?: { module_key?: string | null; context?: Record<string, unknown> } }) => {
          applySubjectiveState(response?.state)
        })
      }
      // A student learns from subjective_observer_changed (sent on connect) whether anyone is watching.
    }
    on('connect', handleConnect)
    if (!isSubjectiveObserver) {
      on('subjective_observer_changed', (payload: { active?: boolean }) => {
        observed = Boolean(payload?.active)
        if (observed) publishCurrentState()
        else {
          window.clearTimeout(viewStateTimer)
          viewStateTimer = undefined
        }
      })
      on('disconnect', () => { observed = false })
    }

    const handleLocalSubjectiveState = (event: Event) => {
      const detail = (event as CustomEvent<{ module_key?: string | null; context?: Record<string, unknown> }>).detail || {}
      const state = { module_key: detail.module_key ?? activeModuleRef.current, context: detail.context || {} }
      if (isSubjectiveObserver) {
        socket.emit('subjective_command', state)
        return
      }
      latestViewState = state
      scheduleViewState()
    }
    window.addEventListener('student-subjective-state', handleLocalSubjectiveState)

    on('student_view_state', (state: { module_key?: string | null; context?: Record<string, unknown> }) => {
      if (isSubjectiveObserver) applySubjectiveState(state)
    })
    on('subjective_command', (command: { module_key?: string | null; context?: Record<string, unknown> }) => {
      if (!isSubjectiveObserver) applySubjectiveState(command)
    })
    on('subjective_state_requested', () => {
      if (!isSubjectiveObserver) publishCurrentState()
    })

    on('session_access_revoked', () => exitStudentSession())
    on('document_uploaded', (data: { document_id: string; filename: string }) => {
      publishRealtimeEvent('document_uploaded', data)
      window.dispatchEvent(new CustomEvent('student-document-uploaded', { detail: data }))
    })
    on('task_published', (data: { task_id: string; title: string; task_type: string }) => {
      publishRealtimeEvent('task_published', data)
      window.dispatchEvent(new CustomEvent('student-task-published', { detail: data }))
    })
    on('board_shared', (data: Record<string, any>) => publishRealtimeEvent('board_shared', data))
    on('task_correction', (data: Record<string, any>) => {
      if (data.student_id === studentId) publishRealtimeEvent('task_correction', data)
    })
    on('task_feedback_published', (data: Record<string, any>) => {
      if (data.student_id === studentId) publishRealtimeEvent('task_feedback_published', data)
    })
    on('platform_change', (data: Record<string, any>) => publishRealtimeEvent('platform_change', data))
    on('share_chat_invite', (data: Record<string, any>) => publishRealtimeEvent('share_chat_invite', data))
    on('share_chat_mention', (data: Record<string, any>) => publishRealtimeEvent('share_chat_mention', data))
    on('module_toggled', (data: { module_key: string; is_enabled: boolean }) => {
      publishRealtimeEvent('module_toggled', data)
      setSessionInfo((previous) => {
        if (!previous) return previous
        const modules = previous.enabled_modules || []
        const existing = modules.find((module) => module.key === data.module_key)
        const enabled_modules = existing
          ? modules.map((module) => module.key === data.module_key ? { ...module, is_enabled: data.is_enabled } : module)
          : [...modules, { key: data.module_key, is_enabled: data.is_enabled, config: {} }]
        return { ...previous, enabled_modules }
      })
      if (data.module_key === 'chat' && !data.is_enabled) {
        window.dispatchEvent(new CustomEvent('studentPrivateChatDisabled', { detail: data }))
      }
    })
    if (socket.connected) {
      // The shared socket was already open (the chat got it first): its connect-time events are gone, ask again.
      handleConnect()
      if (!isSubjectiveObserver) socket.emit('subjective_observer_status')
    }

    return () => {
      window.removeEventListener('student-subjective-state', handleLocalSubjectiveState)
      window.clearTimeout(viewStateTimer)
      studentRealtimeSocketRef.current = null
      setStudentRealtimeSocket(null)
      for (const [event, handler] of listeners) socket.off(event, handler)
      releaseSocket(studentToken, socket)
    }
  }, [sessionInfo?.session?.id, studentSession?.student_id, exitStudentSession])

  // Listen for "Espandi" from OggiImparoWidget → navigate to chatbot with lesson context
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail as { lesson?: string; sessionName?: string }
      setOggiImparoLesson(detail.lesson ?? null)
      setActiveModule('chatbot')
    }
    window.addEventListener('oggi-imparo:expand', handler)
    return () => window.removeEventListener('oggi-imparo:expand', handler)
  }, [])

  const privateChatEnabled = sessionInfo?.enabled_modules?.some((m) => m.key === 'chat' && m.is_enabled !== false) ?? false
  const collaborationEnabled = sessionInfo?.enabled_modules?.some((m) => m.key === 'chat_collaboration' && m.is_enabled !== false) ?? false
  const sessionModules = sessionInfo?.enabled_modules?.filter((m) => m.is_enabled !== false).map(m => m.key).filter(k => k !== 'chat' && k !== 'chat_collaboration') ?? []
  const enabledModules = [...new Set([...sessionModules, 'classe', 'documents', 'files', ...(sharedBoards.length ? ['boards'] : []), ...(sharedSolidModels.length ? ['models3d'] : []), ...(sharedWorkflows.length ? ['dataflow'] : [])])]
  const chatbotEnabled = enabledModules.includes('chatbot')

  const dockStudentChat = () => {
    setStudentChatSidebarOpen(true)
    if (activeModule === 'chatbot') {
      setActiveModule(null)
    }
  }

  const expandStudentChat = () => {
    setStudentChatSidebarOpen(false)
    setActiveModule('chatbot')
  }

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-emerald-600" />
      </div>
    )
  }

  if (!sessionInfo) {
    return null
  }

  const studentTheme = getStudentAccentTheme(loadStudentAccent())
  const bgGradient = getAppBackgroundGradient(studentTheme)

  if (isMobile) {
    return (
      <>
        <StudentMobileShell
          sessionInfo={sessionInfo}
          enabledModules={enabledModules}
          activeModule={activeModule}
          onNavigate={setActiveModule}
          pendingTasksCount={pendingTasksCount}
          openTaskId={openTaskId}
          privateChatEnabled={privateChatEnabled}
          collaborationEnabled={collaborationEnabled}
          studentAccent={studentAccent}
          selectedTeacherbotId={selectedTeacherbotId}
          oggiImparoLesson={oggiImparoLesson}
          onOggiImparoLessonConsumed={() => setOggiImparoLesson(null)}
          openDocumentTaskId={openDocumentTaskId}
          onOpenDocument={(taskId) => {
            setOpenDocumentTaskId(taskId)
            setActiveModule('documents')
          }}
          onTeacherbotNotificationClick={handleNotificationClick}
          onLogout={() => {
            localStorage.removeItem('student_token')
            logout()
            navigate('/join')
          }}
          swipeState={swipeState}
        />
        <TuringTestPanel
          sessionId={sessionInfo.session.id}
          userType="student"
          socket={studentRealtimeSocket}
          onlineStudentCount={0}
          floatingTrigger
        />
      </>
    )
  }

  return (
    <AppBackground className="student-ui h-[100dvh] flex flex-col" gradient={bgGradient}>
      <ShellFullscreenCorner />
      {/* Desktop Navbar - hidden on mobile */}
      <div className={`shell-nav-spacer hidden md:block flex-shrink-0 ${localStorage.getItem('_preview_mode') === 'true' || localStorage.getItem('_subjective_mode') ? 'h-24' : 'h-16'}`}>
        <StudentNavbar
          activeModule={activeModule}
          onNavigate={setActiveModule}
          sessionTitle={sessionInfo.session.title}
          sessionId={sessionInfo.session.id}
          joinCode={sessionInfo.session.join_code}
          chatSidebarOpen={showSidebar}
          onToggleChatSidebar={() => setShowSidebar(v => !v)}
          accent={studentAccent}
          onAccentChange={setStudentAccent}
          enabledModules={enabledModules}
          pendingTasksCount={pendingTasksCount}
          observingTeachers={observingTeachers}
        />
      </div>

      {/* Main Layout with Chat Sidebar */}
      <div className="flex flex-1 overflow-hidden md:pl-16 xl:pl-0">
        {/* Main Content Area */}
        <main className={`shell-main min-h-0 min-w-0 relative overflow-hidden flex flex-col ${activeModule === 'chatbot' ? 'hidden' : 'ml-auto max-w-[calc(1800px+2*var(--ds-frame-gutter))] flex-1'}`}>
          <AnimatePresence mode="wait">
            <motion.div
              key={activeModule || 'home'}
              variants={pageVariants}
              initial="initial"
              animate="animate"
              exit="exit"
              transition={{ duration: 0.2, ease: 'easeInOut' }}
              className="h-full min-h-0"
              style={swipeState.isActive ? { transform: `translateX(${swipeState.x}px)` } : undefined}
            >
              <PageFrame scroll={!activeModule}>
              {!activeModule ? (
                <div className="p-4 md:p-6">
                <HomeView
                  sessionInfo={sessionInfo}
                  enabledModules={enabledModules}
                  onNavigate={setActiveModule}
                  pendingTasksCount={pendingTasksCount}
                  lastDocument={lastDocument}
                  isMobile={isMobile}
                />
                </div>
              ) : (
                <div className="h-full min-h-0 flex flex-col">
                  <Suspense fallback={
                    <div className="flex items-center justify-center h-full min-h-[40vh]">
                      <Loader2 className="h-6 w-6 animate-spin text-slate-400" />
                    </div>
                  }>
                    <ModuleView
                      moduleKey={activeModule}
                      sessionId={sessionInfo.session.id}
                      sessionName={sessionInfo.session.title}
                      openTaskId={openTaskId}
                      studentId={sessionInfo.student.id}
                      studentName={sessionInfo.student.nickname}
                      onTeacherbotNotificationClick={handleNotificationClick}
                      selectedTeacherbotId={selectedTeacherbotId}
                      oggiImparoLesson={oggiImparoLesson}
                      onOggiImparoLessonConsumed={() => setOggiImparoLesson(null)}
                      studentAccent={studentAccent}
                      openDocumentTaskId={openDocumentTaskId}
                      onOpenDocument={(taskId) => {
                        setOpenDocumentTaskId(taskId)
                        setActiveModule('documents')
                      }}
                      teacherTarget={sessionInfo.teacher ?? undefined}
                      privateChatEnabled={privateChatEnabled}
                      collaborationEnabled={collaborationEnabled}
                      sharedCodingProject={sharedCodingProject}
                      onModuleBack={() => setActiveModule(null)}
                      modelerEnabled={sessionModules.includes('models3d')}
                    />
                  </Suspense>
                </div>
              )}
              </PageFrame>
            </motion.div>
          </AnimatePresence>
        </main>

        {chatbotEnabled && sessionInfo && (
          <motion.div
            layout={!isResizingChat}
            transition={{ type: 'spring', stiffness: 420, damping: 38, mass: 0.9 }}
            className={`overflow-hidden ${
              activeModule === 'chatbot'
                ? 'relative flex-1 h-full border-l-0 bg-transparent opacity-100'
                : studentChatSidebarOpen
                  ? 'relative flex-shrink-0 h-full border-l border-slate-200 bg-white opacity-100'
                  : 'pointer-events-none flex-shrink-0 h-full border-l-0 bg-white opacity-0'
            }`}
            style={{
              width: activeModule === 'chatbot' ? 'auto' : studentChatSidebarOpen ? 460 : 0,
              transformOrigin: 'right bottom',
            }}
            aria-hidden={activeModule !== 'chatbot' && !studentChatSidebarOpen}
          >
            <Suspense fallback={<div className="flex h-full items-center justify-center"><Loader2 className="h-6 w-6 animate-spin text-slate-400" /></div>}>
              <ChatbotModule
                sessionId={sessionInfo.session.id}
                studentId={sessionInfo.student.id}
                initialTeacherbotId={selectedTeacherbotId}
                oggiImparoContext={oggiImparoLesson ?? undefined}
                onOggiImparoContextConsumed={() => setOggiImparoLesson(null)}
                studentAccent={studentAccent}
                collaborationEnabled={collaborationEnabled}
                onMinimize={dockStudentChat}
                onExpand={expandStudentChat}
                onClose={() => setStudentChatSidebarOpen(false)}
                sidebarMode={activeModule !== 'chatbot' && studentChatSidebarOpen}
                dockArmed={studentChatSidebarOpen}
                onOpenModule={setActiveModule}
              />
            </Suspense>
          </motion.div>
        )}
        {sessionInfo ? (
          <div
            ref={chatColumnRef}
            className={`hidden h-full flex-shrink-0 mr-auto bg-transparent box-border shell-chat-column lg:block ${showSidebar ? 'overflow-hidden' : 'z-30 overflow-visible'} ${
              isResizingChat ? '' : 'transition-[width] duration-200'
            } ${showSidebar ? 'relative py-4 pl-3 pr-4' : 'relative py-4 pr-4'}`}
            style={{ width: showSidebar ? `${sidebarWidth + CHAT_SIDEBAR_GUTTER}px` : CHAT_DOCK_WIDTH, height: '100%' }}
          >
            {!showSidebar && (
              <ClassChatDock
                userType="student"
                sessionId={sessionInfo.session.id}
                currentUserId={sessionInfo.student.id}
                accentColor={getStudentAccentTheme(studentAccent).accent}
                chatOpen={showSidebar}
                onOpen={() => setShowSidebar(true)}
              />
            )}
            <div
              className={`ds-page-frame h-full overflow-hidden ${showSidebar ? 'w-full' : 'invisible pointer-events-none [&_*]:!pointer-events-none absolute left-0 top-0 -z-10'}`}
              style={showSidebar ? undefined : { width: sidebarWidth }}
              aria-hidden={!showSidebar}
            >
              <ChatSidebar
                sessionId={sessionInfo.session.id}
                userType="student"
                currentUserId={sessionInfo.student.id}
                currentUserName={sessionInfo.student.nickname}
                studentAccent={studentAccent}
                isPinned={true}
                onPinToggle={() => setShowSidebar(false)}
                onToggle={() => { }}
                onWidthChange={setSidebarWidth}
                onResizingChange={setIsResizingChat}
                onResizePreview={previewChatWidth}
                initialWidth={sidebarWidth}
                className="h-full w-full !bg-white !shadow-none"
                onNotificationClick={handleNotificationClick}
                teacherTarget={sessionInfo.teacher ?? undefined}
                privateChatEnabled={privateChatEnabled}
              />
            </div>
          </div>
        ) : null}
      </div>
      <FloatingHelper module={activeModule} />
      {sessionInfo && (
        <LiveInteractionStudentOverlay sessionId={sessionInfo.session.id} />
      )}
      <TuringTestPanel
        sessionId={sessionInfo.session.id}
        userType="student"
        socket={studentRealtimeSocket}
        onlineStudentCount={0}
        floatingTrigger
      />
    </AppBackground>
  )
}

const MemoizedModuleView = memo(ModuleView)

function StudentMobileShell({
  sessionInfo,
  enabledModules,
  activeModule,
  onNavigate,
  pendingTasksCount,
  openTaskId,
  privateChatEnabled,
  collaborationEnabled,
  studentAccent,
  selectedTeacherbotId,
  oggiImparoLesson,
  onOggiImparoLessonConsumed,
  openDocumentTaskId,
  onOpenDocument,
  onTeacherbotNotificationClick,
  onLogout,
  swipeState,
}: {
  sessionInfo: SessionInfo
  enabledModules: string[]
  activeModule: string | null
  onNavigate: (module: string | null) => void
  pendingTasksCount: number
  openTaskId: string | null
  privateChatEnabled: boolean
  collaborationEnabled: boolean
  studentAccent: StudentAccentId
  selectedTeacherbotId: string | null
  oggiImparoLesson: string | null
  onOggiImparoLessonConsumed: () => void
  openDocumentTaskId: string | null
  onOpenDocument: (taskId: string) => void
  onTeacherbotNotificationClick: (notification: any) => void
  onLogout: () => void
  swipeState: ReturnType<typeof useSwipeBack>
}) {
  const { t } = useTranslation()
  const [menuOpen, setMenuOpen] = useState(false)
  const [studentChatSidebarOpen, setStudentChatSidebarOpen] = useState(false)
  const [classChatOpen, setClassChatOpen] = useState(false)
  const [classChatUnread, setClassChatUnread] = useState(0)
  const [feedbackOpen, setFeedbackOpen] = useState(false)
  // A teacherbot opened from a notification keeps its dedicated flow until the student picks a menu entry.
  const [botDeepLink, setBotDeepLink] = useState(false)
  useEffect(() => { if (selectedTeacherbotId) setBotDeepLink(true) }, [selectedTeacherbotId])
  const isChatModule = activeModule === 'chatbot' || activeModule === 'chatbot_studentbots' || activeModule === 'chatbot_teacherbots'
  const chatMobileSection: 'tutor' | 'studentbots' | 'teacherbots' | undefined =
    activeModule === 'chatbot_studentbots' ? 'studentbots' : activeModule === 'chatbot_teacherbots' ? 'teacherbots' : activeModule === 'chatbot' ? (botDeepLink ? 'teacherbots' : 'tutor') : undefined
  const studentTheme = getStudentAccentTheme(studentAccent)
  const bgGradient = getAppBackgroundGradient(studentTheme)
  const moduleConfig = getModuleConfig(t)
  const topNav = [
    { key: null as string | null, label: 'Home', detail: sessionInfo.session.title, icon: Home },
    { key: 'chatbot', label: tl("Tutor AI"), detail: tl("Il tuo chatbot personale"), icon: AcademicAiIcon },
    { key: 'chatbot_studentbots', label: 'Studentbot', detail: tl("I bot che crei tu"), icon: Sparkles },
    { key: 'chatbot_teacherbots', label: 'Teacherbot', detail: tl("Gli assistenti dei docenti"), icon: Wand2 },
    { key: 'live', label: tl("Sessione live"), detail: tl("Attività in tempo reale"), icon: Radio },
    { key: 'classe', label: tl("Classe"), detail: tl("Chat e videocall"), icon: Video },
    { key: 'self_assessment', label: t('navbar.nav_tasks'), detail: pendingTasksCount ? `${pendingTasksCount} assegnati` : tl("Tutto in ordine"), icon: ClipboardList },
    { key: 'documents', label: t('navbar.nav_documents'), detail: tl("Materiali in sola lettura"), icon: FileText },
    { key: 'files', label: t('navbar.nav_files'), detail: tl("Materiali condivisi dal docente"), icon: FolderOpen },
    { key: 'classification', label: 'ML Lab', detail: tl("Allena e prova modelli"), icon: Brain },
    { key: 'coding', label: 'Vibe Lab', detail: tl("Crea app con l’AI"), icon: Code2 },
    { key: 'boards', label: 'Board', detail: tl("Task e idee"), icon: KanbanSquare },
    { key: 'models3d', label: tl("Modelli 3D"), detail: tl("Guarda e scarica STL"), icon: Cube3DIcon },
    { key: 'models3d_ai', label: tl("AI 3D"), detail: tl("Genera modelli con l’AI"), icon: MushroomIcon },
    { key: 'smart_canvas', label: tl("Lavagne intelligenti"), detail: tl("Disegna e ragiona insieme"), icon: CanvasEaselIcon },
    { key: 'dataflow', label: tl("Dataflow Studio"), detail: tl("Collega nodi per analizzare i dati"), icon: GitBranch },
  ].filter((item) => item.key === null || item.key === 'live' || ['chatbot', 'chatbot_studentbots', 'chatbot_teacherbots', 'classe', 'documents', 'files'].includes(item.key) || enabledModules.includes(item.key))
  const activeItem = topNav.find((item) => item.key === activeModule)
  const activeTitle = activeItem?.label || moduleConfig[activeModule || '']?.label || 'Home'
  const isImmersiveModule = !!activeModule && activeModule !== 'live'
  const primaryTiles = topNav.filter((item) => item.key && item.key !== 'documents')

  useEffect(() => {
    if (activeModule && !MOBILE_MODULE_ORDER.includes(activeModule)) onNavigate(null)
  }, [activeModule, onNavigate])

  useEffect(() => {
    if (!menuOpen) return
    const previousOverflow = document.body.style.overflow
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false)
    }
    document.body.style.overflow = 'hidden'
    window.addEventListener('keydown', closeOnEscape)
    return () => {
      document.body.style.overflow = previousOverflow
      window.removeEventListener('keydown', closeOnEscape)
    }
  }, [menuOpen])

  const handleNavigate = useCallback((module: string | null) => {
    setBotDeepLink(false)
    onNavigate(module)
    setMenuOpen(false)
  }, [onNavigate])
  const handleModuleBack = useCallback(() => handleNavigate(null), [handleNavigate])

  const dockStudentChat = () => {
    setStudentChatSidebarOpen(true)
    if (isChatModule) {
      onNavigate(null)
    }
  }

  const expandStudentChat = () => {
    setStudentChatSidebarOpen(false)
    onNavigate('chatbot')
  }

  return (
    <AppBackground className="student-ui mobile-student-app h-[100dvh] flex flex-col overflow-hidden" gradient={bgGradient}>
      {swipeState.isActive && (
        <motion.div
          className="fixed inset-0 z-40 bg-slate-950/10 pointer-events-none"
          initial={{ opacity: 0 }}
          animate={{ opacity: swipeState.progress }}
        />
      )}

      <header className="fixed inset-x-0 top-0 z-50 border-b border-slate-200/80 bg-white/95 pt-[env(safe-area-inset-top)]">
        {/* Same layout as the teacher header: one flex row, nothing absolutely positioned: menu · session · tools · user */}
        <div className="mx-auto flex h-14 max-w-screen-sm items-center gap-1 px-2">
          <button
            onClick={() => setMenuOpen((value) => !value)}
            className="flex h-10 w-10 shrink-0 items-center justify-center text-slate-700 active:scale-95"
            aria-label={t('student_dashboard.explore')}
          >
            <Menu className="h-6 w-6" strokeWidth={2.5} />
          </button>
          <button type="button" onClick={() => handleNavigate(null)} className="hidden min-w-0 flex-1 text-left sm:block">
            <span className="block truncate text-[9px] font-semibold text-sky-700">{tl("Area studente")}</span>
            <span className="block truncate text-base font-semibold leading-tight text-slate-950">{activeTitle}</span>
          </button>
          <div className="min-w-0 flex-1 sm:flex-none">
            <button
              type="button"
              onClick={() => handleNavigate(null)}
              className="flex h-10 max-w-full items-center gap-2 rounded-full bg-emerald-50 px-3 text-left text-emerald-800 ring-1 ring-emerald-200 sm:max-w-[14rem]"
              title={sessionInfo.session.title}
            >
              <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-500 shadow-[0_0_0_3px_rgba(16,185,129,0.14)]" />
              <span className="min-w-0">
                <span className="block text-[8px] font-semibold leading-none text-emerald-600">Live</span>
                <span className="mt-0.5 block truncate text-[11px] font-semibold leading-tight">{sessionInfo.session.title}</span>
              </span>
            </button>
          </div>
          <div className="ml-auto flex shrink-0 items-center">
            <BackgroundJobsIndicator accentColor={studentTheme.accent} student />
            <NavbarMusicButton sessionId={sessionInfo.session.id} />
            <NavbarCalendarClock compact sessionId={sessionInfo.session.id} accentColor={studentTheme.accent} role="student" />
            <button
              type="button"
              onClick={() => setClassChatOpen(true)}
              className="flex h-10 shrink-0 items-center gap-1 text-[10px] font-semibold text-sky-800 active:scale-95"
              title={sessionInfo.student.nickname}
              aria-label={`${tl("Apri chat di classe · {0}", sessionInfo.student.nickname)} · ${t('navbar.role_student')}`}
            >
              <span className="relative flex h-8 w-8 shrink-0 items-center justify-center">
                <MessageSquare className="absolute inset-0 h-8 w-8 fill-white stroke-sky-700" strokeWidth={1.8} />
                <span className="relative -translate-y-px">{sessionInfo.student.nickname.slice(0, 2).toUpperCase()}</span>
                {classChatUnread > 0 && (
                  <span className="absolute -right-1.5 -top-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-rose-600 px-1 text-[9px] font-semibold text-white ring-2 ring-white">
                    {classChatUnread > 9 ? '9+' : classChatUnread}
                  </span>
                )}
              </span>
              <NavbarUserIdentity
                name={sessionInfo.student.nickname}
                role="student"
                label={t('navbar.role_student')}
                className="max-w-14 min-[400px]:max-w-24"
              />
            </button>
          </div>
        </div>
      </header>

      {menuOpen && (
          <>
            <div
              className="fixed inset-0 z-[60] bg-slate-950/45"
              onClick={() => setMenuOpen(false)}
            />
            <aside
              className="fixed inset-y-0 left-0 z-[70] flex w-[min(88vw,360px)] flex-col bg-white px-4 pb-[calc(1rem+env(safe-area-inset-bottom))] pt-[calc(1rem+env(safe-area-inset-top))] shadow-2xl"
            >
              <div className="mb-6 flex items-center gap-3 px-1">
                <LogoMark className="h-11 w-11" />
                <div className="min-w-0 flex-1">
                  <div className="brand-wordmark text-lg">Golinelli<span className="brand-wordmark-ai">.ai</span></div>
                  <p className="truncate text-xs font-semibold text-slate-500">{sessionInfo.student.nickname}</p>
                </div>
                <button onClick={() => setMenuOpen(false)} className="flex h-11 w-11 items-center justify-center rounded-2xl bg-slate-100 text-slate-700" aria-label={tl("Chiudi menu")}>
                  <X className="h-5 w-5" />
                </button>
              </div>
              <nav className="flex-1 space-y-2 overflow-y-auto" aria-label={tl("Navigazione studente")}>
                {topNav.map((item) => {
                  const Icon = item.icon
                  const isActive = activeModule === item.key || (item.key === null && activeModule === null)
                  return (
                    <button
                      key={item.label}
                      onClick={() => handleNavigate(item.key)}
                      className={`flex min-h-[64px] w-full items-center gap-4 rounded-[20px] px-4 py-3 text-left transition active:scale-[0.98] ${
                        isActive ? 'border border-transparent bg-[image:var(--selection-active-bg)] text-[var(--selection-active-text)] shadow-lg' : 'bg-slate-50 text-slate-800'
                      }`}
                    >
                      <span className={`relative flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl ${isActive ? 'bg-white/15' : 'bg-white text-sky-700 shadow-sm'}`}>
                        <Icon className="h-5 w-5" />
                        {item.key === 'self_assessment' && pendingTasksCount > 0 && (
                          <span className="absolute -right-2 -top-2 flex h-5 min-w-5 items-center justify-center rounded-full bg-[#fe004d] px-1 text-[10px] font-semibold text-white ring-2 ring-white">
                            {pendingTasksCount > 9 ? '9+' : pendingTasksCount}
                          </span>
                        )}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[15px] font-semibold">{item.label}</span>
                        <span className={`block truncate text-xs ${isActive ? 'text-[var(--selection-active-text)]/70' : 'text-slate-500'}`}>{item.detail}</span>
                      </span>
                      <ChevronRight className="h-5 w-5 opacity-40" />
                    </button>
                  )
                })}
              </nav>
              <div className="mt-4 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => { setFeedbackOpen(true); setMenuOpen(false) }}
                  className="flex min-h-[56px] flex-1 items-center justify-center gap-2 rounded-[20px] bg-orange-50 font-semibold text-orange-600 active:scale-[0.98]"
                >
                  <MessageSquarePlus className="h-5 w-5" /> Feedback
                </button>
                <button onClick={onLogout} className="flex min-h-[56px] flex-1 items-center justify-center gap-2 rounded-[20px] bg-rose-50 font-semibold text-rose-700 active:scale-[0.98]">
                  <LogOut className="h-5 w-5" /> {t('navbar.logout')}
                </button>
              </div>
            </aside>
          </>
      )}

      <main className="min-h-0 flex-1 pt-[calc(env(safe-area-inset-top)+3.5rem)]">
          <div
            key={activeModule || 'mobile-home'}
            className={`h-full min-h-0 ${isImmersiveModule ? 'px-0' : 'px-4 pb-[calc(1rem+env(safe-area-inset-bottom))]'}`}
            style={swipeState.isActive ? { transform: `translateX(${swipeState.x}px)` } : undefined}
          >
            {!activeModule ? (
              <div className="mx-auto h-full max-w-screen-sm overflow-y-auto overscroll-contain py-4">
                <section className="relative overflow-hidden rounded-[30px] bg-slate-950 p-6 text-white shadow-[0_22px_50px_rgba(23,23,23,0.22)]">
                  <div className="relative">
                    <div className="mb-8 flex items-center gap-2 text-xs font-semibold text-emerald-300">
                      <Wifi className="h-4 w-4" /> {tl("Sessione connessa")}
                    </div>
                    <p className="text-sm font-medium text-white/60">{sessionInfo.student.nickname}</p>
                    <h2 className="mt-1 line-clamp-2 text-3xl font-medium leading-tight tracking-tight">{sessionInfo.session.title}</h2>
                    <button onClick={() => handleNavigate('chatbot')} className="mt-6 flex min-h-[58px] w-full items-center justify-between rounded-[20px] bg-white px-5 text-left text-slate-950 shadow-lg active:scale-[0.98]">
                      <span className="flex items-center gap-3"><AcademicAiIcon className="h-6 w-6 text-sky-600" /><span className="font-semibold">{tl("Apri il Tutor AI")}</span></span>
                      <ChevronRight className="h-5 w-5" />
                    </button>
                  </div>
                </section>
                <section className="mt-4 grid grid-cols-2 gap-3 pb-4">
                  {primaryTiles.map((tile, index) => {
                    const Icon = tile.icon
                    return (
                      <button
                        key={tile.key}
                        onClick={() => handleNavigate(tile.key)}
                        className="mobile-card-standard group relative flex flex-col overflow-hidden rounded-[26px] border border-white/80 bg-white p-4 text-left shadow-[0_12px_30px_rgba(23,23,23,0.08)] active:scale-[0.98]"
                      >
                        <div className="flex items-start justify-between">
                          <div className={`flex h-12 w-12 items-center justify-center rounded-[18px] ${index === 1 ? 'bg-rose-50 text-rose-600' : 'bg-sky-50 text-sky-700'}`}>
                            <Icon className="h-6 w-6" />
                          </div>
                          {tile.key === 'self_assessment' && pendingTasksCount > 0 && <span className="rounded-full bg-[#fe004d] px-2.5 py-1 text-xs font-semibold text-white">{pendingTasksCount}</span>}
                        </div>
                        <div className="mt-auto line-clamp-2 text-base font-semibold leading-tight text-slate-950">{tile.label}</div>
                        <div className="mt-1 hidden text-sm font-medium text-slate-500 md:block">{tile.detail}</div>
                      </button>
                    )
                  })}
                  <button onClick={() => handleNavigate('documents')} className="mobile-card-standard relative flex flex-col overflow-hidden rounded-[26px] border border-violet-100 bg-violet-50/90 p-4 text-left active:scale-[0.98]">
                    <span className="flex h-12 w-12 items-center justify-center rounded-[18px] bg-white text-violet-700 shadow-sm"><FileText className="h-6 w-6" /></span>
                    <span className="mt-auto block text-base font-semibold text-slate-950">{t('navbar.nav_documents')}</span>
                  </button>
                </section>
              </div>
            ) : activeModule === 'live' ? (
              <div className="mx-auto flex h-full max-w-screen-sm items-center justify-center">
                <div className="w-full rounded-[30px] border border-white/80 bg-white p-7 text-center shadow-xl">
                  <div className="mx-auto flex h-20 w-20 items-center justify-center rounded-[28px] bg-rose-50 text-rose-600"><Radio className="h-9 w-9" /></div>
                  <h2 className="mt-6 text-2xl font-semibold text-slate-950">{tl("Sessione live")}</h2>
                  <p className="mx-auto mt-2 max-w-xs text-sm leading-6 text-slate-500">{tl("Quando il docente avvia un'attività, comparirà automaticamente qui a schermo intero.")}</p>
                  <div className="mt-6 inline-flex items-center gap-2 rounded-full bg-emerald-50 px-4 py-2 text-sm font-semibold text-emerald-700"><span className="h-2.5 w-2.5 rounded-full bg-emerald-500" /> {tl("In attesa del docente")}</div>
                </div>
              </div>
            ) : (
              <div className={`mx-auto flex h-full min-h-0 flex-col overflow-hidden ${isImmersiveModule ? 'w-full max-w-none rounded-none border-0 bg-transparent shadow-none' : 'max-w-screen-sm rounded-[16px] border border-slate-900/10 bg-white/90 shadow-[0_18px_48px_rgba(23,23,23,0.14)]'}`}>
                {!isImmersiveModule && (
                  <div className="flex items-center gap-3 border-b border-slate-200 px-3 py-2.5">
                    {activeModule !== 'self_assessment' && (
                      <button onClick={() => handleNavigate(null)} className="rounded-[12px] border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] font-semibold text-slate-700">
                        {t('student_dashboard.back_home')}
                      </button>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-semibold text-slate-900">{activeTitle}</div>
                      <div className="truncate text-[11px] text-slate-500">{sessionInfo.session.title}</div>
                    </div>
                  </div>
                )}
                <div className="flex-1 min-h-0 overflow-hidden">
                  <Suspense fallback={<div className="flex h-full items-center justify-center"><Loader2 className="h-6 w-6 animate-spin text-slate-500" /></div>}>
                    <MemoizedModuleView
                      moduleKey={activeModule}
                      sessionId={sessionInfo.session.id}
                      sessionName={sessionInfo.session.title}
                      openTaskId={openTaskId}
                      studentId={sessionInfo.student.id}
                      studentName={sessionInfo.student.nickname}
                      onTeacherbotNotificationClick={onTeacherbotNotificationClick}
                      selectedTeacherbotId={selectedTeacherbotId}
                      oggiImparoLesson={oggiImparoLesson}
                      onOggiImparoLessonConsumed={onOggiImparoLessonConsumed}
                      studentAccent={studentAccent}
                      openDocumentTaskId={openDocumentTaskId}
                      onOpenDocument={onOpenDocument}
                      teacherTarget={sessionInfo.teacher ?? undefined}
                      privateChatEnabled={privateChatEnabled}
                      collaborationEnabled={collaborationEnabled}
                      onModuleBack={handleModuleBack}
                      documentsReadOnly
                    />
                  </Suspense>
                </div>
              </div>
            )}
          </div>
      </main>

      <div
        className={
          isChatModule
            ? 'fixed inset-x-0 bottom-0 top-[calc(env(safe-area-inset-top)+3.6rem)] z-[60] overflow-hidden bg-white'
            : studentChatSidebarOpen
              ? 'fixed inset-y-0 right-0 z-40 w-[min(92vw,420px)] overflow-hidden border-l border-slate-200 bg-white shadow-2xl'
              : 'pointer-events-none fixed bottom-0 right-0 h-px w-px overflow-hidden opacity-0'
        }
        aria-hidden={!isChatModule && !studentChatSidebarOpen}
      >
        <Suspense fallback={<div className="flex h-full items-center justify-center"><Loader2 className="h-6 w-6 animate-spin text-slate-400" /></div>}>
          <ChatbotModule
            sessionId={sessionInfo.session.id}
            studentId={sessionInfo.student.id}
            mobileSection={chatMobileSection}
            initialTeacherbotId={botDeepLink ? selectedTeacherbotId : null}
            oggiImparoContext={oggiImparoLesson ?? undefined}
            onOggiImparoContextConsumed={onOggiImparoLessonConsumed}
            studentAccent={studentAccent}
            collaborationEnabled={collaborationEnabled}
            onMinimize={dockStudentChat}
            onExpand={expandStudentChat}
            onClose={() => setStudentChatSidebarOpen(false)}
            sidebarMode={!isChatModule && studentChatSidebarOpen}
            onOpenModule={handleNavigate}
          />
        </Suspense>
      </div>

      <FloatingHelper module={activeModule} hideTrigger open={feedbackOpen} onOpenChange={setFeedbackOpen} />
      <FloatingClassChat
        sessionId={sessionInfo.session.id}
        userType="student"
        currentUserId={sessionInfo.student.id}
        currentUserName={sessionInfo.student.nickname}
        studentAccent={studentAccent}
        teacherTarget={sessionInfo.teacher ?? undefined}
        privateChatEnabled={privateChatEnabled}
        onNotificationClick={onTeacherbotNotificationClick}
        hideTrigger
        open={classChatOpen}
        onOpenChange={setClassChatOpen}
        onUnreadCountChange={setClassChatUnread}
      />
      <LiveInteractionStudentOverlay sessionId={sessionInfo.session.id} />
    </AppBackground>
  )
}

// Home View Component
function HomeView({
  sessionInfo,
  enabledModules,
  onNavigate,
  pendingTasksCount,
  lastDocument,
  isMobile,
}: {
  sessionInfo: SessionInfo
  enabledModules: string[]
  onNavigate: (module: string | null) => void
  pendingTasksCount: number
  lastDocument: string | null
  isMobile: boolean
}) {
  const { t } = useTranslation()
  const moduleConfig = getModuleConfig(t)

  // Quick start AI profiles
  const quickStartProfiles = [
    { key: 'tutor', label: 'Tutor', icon: BookOpen },
    { key: 'quiz', label: tl("Quiz"), icon: ListChecks },
    { key: 'math_coach', label: 'Math', icon: Calculator },
  ]

  if (isMobile) {
    return (
      <div className="space-y-4 pb-20 animate-in fade-in slide-in-from-bottom-4 duration-300">
        {/* Welcome Banner */}
        <div className="rounded-2xl bg-slate-950 p-5 text-white">
          <p className="text-sm font-medium text-white/60">{sessionInfo.student.nickname}</p>
          <h2 className="mt-1 text-xl font-medium">{sessionInfo.session.title}</h2>
          <p className="mt-1 text-sm text-white/70">
            {t('student_dashboard.welcome_body_mobile')}
          </p>
        </div>

        {/* Tasks & Documents Cards */}
        <div className="grid grid-cols-2 gap-3">
          {/* Tasks Card */}
          <motion.button
            whileTap={{ scale: 0.97 }}
            onClick={() => onNavigate('self_assessment')}
            className="bg-white rounded-xl p-4 border border-orange-500/20 shadow-sm text-left group active:bg-orange-500/10 transition"
          >
            <div className="w-10 h-10 rounded-xl bg-orange-500/10 flex items-center justify-center mb-3 group-active:bg-orange-500/20 transition-colors">
              <ClipboardList className="h-5 w-5 text-orange-600" />
            </div>
            <h3 className="font-semibold text-slate-800 text-sm">{t('student_dashboard.tasks_label')}</h3>
            <p className="text-xs text-slate-500 mt-0.5">
              {pendingTasksCount > 0 ? (
                <span className="text-orange-600 font-medium">{t('student_dashboard.tasks_pending', { count: pendingTasksCount })}</span>
              ) : (
                t('student_dashboard.tasks_all_done')
              )}
            </p>
            <ChevronRight className="h-4 w-4 text-slate-300 absolute top-4 right-3" />
          </motion.button>

          {/* Documents Card */}
          <motion.button
            whileTap={{ scale: 0.97 }}
            onClick={() => onNavigate('documents')}
            className="bg-white rounded-xl p-4 border border-violet-500/20 shadow-sm text-left group active:bg-violet-500/10 transition relative"
          >
            <div className="w-10 h-10 rounded-xl bg-violet-500/10 flex items-center justify-center mb-3 group-active:bg-violet-500/20 transition-colors">
              <FileText className="h-5 w-5 text-violet-600" />
            </div>
            <h3 className="font-semibold text-slate-800 text-sm">{t('student_dashboard.docs_label')}</h3>
            <p className="text-xs text-slate-500 mt-0.5 truncate">
              {lastDocument || t('student_dashboard.docs_your_work')}
            </p>
            <ChevronRight className="h-4 w-4 text-slate-300 absolute top-4 right-3" />
          </motion.button>
        </div>

        {/* Quick Start AI */}
        <div className="bg-white rounded-xl p-4 border border-slate-100 shadow-sm">
          <div className="flex items-center gap-2 mb-3">
            <AcademicAiIcon className="h-4 w-4 text-slate-500" />
            <h3 className="font-semibold text-slate-800 text-sm">{tl("Inizia con il tutor")}</h3>
          </div>
          <div className="flex gap-2">
            {quickStartProfiles.map((profile) => (
              <motion.button
                key={profile.key}
                whileTap={{ scale: 0.95 }}
                onClick={() => onNavigate('chatbot')}
                className="flex flex-1 flex-col items-center gap-1 rounded-xl bg-slate-100 px-3 py-2.5 text-center transition-colors active:bg-slate-200"
              >
                <profile.icon className="h-4 w-4 text-slate-600" />
                <p className="text-xs font-medium text-slate-700">{profile.label}</p>
              </motion.button>
            ))}
          </div>
        </div>

        {/* Module Grid for remaining modules */}
        <div className="space-y-3">
          <h3 className="font-semibold text-slate-700 text-sm px-1">{t('student_dashboard.explore')}</h3>
          {enabledModules.filter(k => !['self_assessment', 'documents'].includes(k)).map((moduleKey) => {
            const config = moduleConfig[moduleKey] || {
              label: moduleKey,
              description: t('student_dashboard.module_active'),
              icon: Bot,
              colorClass: 'text-slate-600',
              bgClass: 'bg-white',
              borderClass: 'border-slate-200',
            }
            const Icon = config.icon

            return (
              <motion.button
                key={moduleKey}
                whileTap={{ scale: 0.98 }}
                onClick={() => onNavigate(moduleKey)}
                className={`w-full flex items-center gap-4 p-4 rounded-xl border bg-white transition shadow-sm active:scale-95 active:bg-white/90 ${config.borderClass} text-left`}
              >
                <div className={`w-11 h-11 rounded-xl ${config.bgClass} flex items-center justify-center ${config.colorClass} flex-shrink-0`}>
                  <Icon className="h-5 w-5" />
                </div>
                <div className="flex-1 min-w-0">
                  <h4 className="font-semibold text-slate-800 text-sm">{config.label}</h4>
                  <p className="text-xs text-slate-500 line-clamp-1 mt-0.5">{config.description}</p>
                </div>
                <ChevronRight className="h-4 w-4 text-slate-300 flex-shrink-0" />
              </motion.button>
            )
          })}
        </div>
      </div>
    )
  }

  // Desktop view
  return (
    <div className="animate-in fade-in slide-in-from-bottom-4 duration-500 w-full p-4 md:p-6">
      <div className="mb-6">
        <h1 className="text-2xl font-semibold text-slate-900">{t('student_dashboard.tools_title')}</h1>
        <p className="text-slate-500 text-sm mt-1">{t('student_dashboard.tools_subtitle')}</p>
      </div>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
        {enabledModules.map((moduleKey) => {
          const config = moduleConfig[moduleKey] || {
            label: moduleKey,
            description: t('student_dashboard.module_active'),
            icon: Bot,
            colorClass: 'text-slate-600',
            bgClass: 'bg-white',
            borderClass: 'border-slate-200',
            shadowClass: 'shadow-slate-100'
          }
          const Icon = config.icon

          return (
            <button
              key={moduleKey}
              onClick={() => onNavigate(moduleKey)}
              className={`group text-left bg-white rounded-xl border p-6 flex items-start gap-4 hover:shadow-md hover:bg-white transition duration-200 ${config.borderClass}`}
            >
              <div className={`w-12 h-12 rounded-xl ${config.bgClass} flex items-center justify-center ${config.colorClass} flex-shrink-0`}>
                <Icon className="h-6 w-6" />
              </div>
              <div className="flex-1 min-w-0">
                <h3 className={`font-semibold text-base ${config.colorClass} mb-1`}>{config.label}</h3>
                <p className="text-slate-500 text-sm leading-relaxed">{config.description}</p>
              </div>
              <ChevronRight className={`h-5 w-5 mt-0.5 flex-shrink-0 opacity-0 group-hover:opacity-100 transition ${config.colorClass}`} />
            </button>
          )
        })}
      </div>
    </div>
  )
}

function ModuleView({ moduleKey, sessionId, sessionName, openTaskId, studentId, studentName, onTeacherbotNotificationClick, studentAccent, openDocumentTaskId, onOpenDocument, teacherTarget, privateChatEnabled, sharedCodingProject, onModuleBack, documentsReadOnly = false, modelerEnabled = false }: {
  moduleKey: string;
  sessionId: string;
  sessionName?: string;
  openTaskId?: string | null;
  studentId?: string;
  studentName?: string;
  onTeacherbotNotificationClick?: (notification: any) => void;
  selectedTeacherbotId?: string | null;
  oggiImparoLesson?: string | null;
  onOggiImparoLessonConsumed?: () => void;
  studentAccent: StudentAccentId;
  openDocumentTaskId?: string | null;
  onOpenDocument?: (taskId: string) => void;
  teacherTarget?: { id: string; name: string };
  privateChatEnabled?: boolean;
  collaborationEnabled?: boolean;
  sharedCodingProject?: { projectId: string; nonce: number } | null;
  onModuleBack?: () => void;
  documentsReadOnly?: boolean;
  /** Session enables the 3D Lab module: students get their own solid modeler. */
  modelerEnabled?: boolean;
}) {
  const { t } = useTranslation()
  // Class chat module - full screen ChatSidebar
  if (moduleKey === 'classe' || moduleKey === 'chat') {
    return (
      <div className="h-full min-h-0 md:h-[calc(100vh-6rem)]">
        <ChatSidebar
          sessionId={sessionId}
          userType="student"
          currentUserId={studentId || ''}
          currentUserName={studentName || t('student_dashboard.student_default')}
          studentAccent={studentAccent}
          isMobileView={true}
          className="h-full"
          onNotificationClick={onTeacherbotNotificationClick}
          teacherTarget={teacherTarget}
          privateChatEnabled={privateChatEnabled}
        />
      </div>
    )
  }

  if (moduleKey === 'chatbot' || moduleKey.startsWith('chatbot_')) {
    return (
      <div className="h-[calc(100dvh-7rem)] md:h-full md:min-h-0 flex flex-col overflow-hidden bg-neutral-100">
        <div className="flex h-full items-center justify-center text-sm text-slate-400">
          {t('common.loading')}
        </div>
      </div>
    )
  }

  if (moduleKey === 'self_assessment') {
    return (
      <Card className="h-full border-0 rounded-none bg-transparent shadow-none">
        <CardContent className="h-full p-0">
          <TasksModule 
            openTaskId={openTaskId} 
            studentId={studentId}
            onOpenDocument={onOpenDocument}
          />
        </CardContent>
      </Card>
    )
  }

  if (moduleKey === 'classification') {
    return (
      <div className="h-full min-h-0 overflow-y-auto overscroll-contain">
        <ClassificationModule sessionId={sessionId} />
      </div>
    )
  }

  if (moduleKey === 'documents') {
    return (
      <div className="h-full min-h-0">
        <StudentDocumentsModule sessionId={sessionId} openLessonTaskId={openDocumentTaskId} readOnlyCatalog={documentsReadOnly} />
      </div>
    )
  }

  if (moduleKey === 'notebook') {
    return (
      <div className="h-full min-h-0 flex flex-col overflow-hidden">
        <StudentNotebookModule onBack={onModuleBack} />
      </div>
    )
  }

  if (moduleKey === 'desktop') {
    return (
      <div className="h-[calc(100dvh-7rem)] md:h-full flex flex-col overflow-hidden">
        <Suspense fallback={<div className="flex items-center justify-center h-full"><Loader2 className="h-6 w-6 animate-spin text-slate-400" /></div>}>
          <DesktopPage sessionId={sessionId} sessionName={sessionName} userType="student" accentColor={getStudentAccentTheme(loadStudentAccent()).accent} />
        </Suspense>
      </div>
    )
  }

  if (moduleKey === 'wiki') {
    return (
      <div className="h-full min-h-0 overflow-hidden">
        <StudentWikiPage />
      </div>
    )
  }

  if (moduleKey === 'coding') {
    return (
      <div className="h-full min-h-0 overflow-hidden">
        <StudentCodingLabModule sessionId={sessionId} sharedProject={sharedCodingProject} />
      </div>
    )
  }

  if (moduleKey === 'dataflow') {
    return (
      <div className="h-full min-h-0 overflow-hidden">
        <Suspense fallback={<div className="flex h-full items-center justify-center"><Loader2 className="h-6 w-6 animate-spin text-slate-400" /></div>}>
          <StudentDataflowModule sessionId={sessionId} />
        </Suspense>
      </div>
    )
  }

  if (moduleKey === 'smart_canvas') {
    return (
      <div className="h-full min-h-0 overflow-hidden">
        <Suspense fallback={<div className="flex h-full items-center justify-center"><Loader2 className="h-6 w-6 animate-spin text-slate-400" /></div>}>
          <StudentSmartCanvasModule />
        </Suspense>
      </div>
    )
  }

  if (moduleKey === 'models3d_ai') {
    return (
      <div className="h-full min-h-0 overflow-hidden">
        <Suspense fallback={<div className="flex h-full items-center justify-center"><Loader2 className="h-6 w-6 animate-spin text-slate-400" /></div>}>
          <StudentMeshyLab sessionId={sessionId} student />
        </Suspense>
      </div>
    )
  }

  if (moduleKey === 'models3d') {
    return (
      <div className="h-full min-h-0 overflow-hidden">
        <StudentSolidModelsModule canEdit={modelerEnabled} sessionId={sessionId} />
      </div>
    )
  }

  if (moduleKey === 'files') {
    return (
      <div className="h-full min-h-0 overflow-hidden">
        <StudentDriveBrowser mode="student" />
      </div>
    )
  }

  if (moduleKey === 'boards') {
    return (
      <div className="h-full min-h-0 overflow-hidden">
        <BoardManager sessionId={sessionId} isStudent />
      </div>
    )
  }

  return null
}
