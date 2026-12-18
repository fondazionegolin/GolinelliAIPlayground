import { NavbarMusicButton } from '@/components/voice-lab/BackgroundAudio'
import { queryClient } from '@/lib/queryClient'
import { useState, useRef, useEffect, type CSSProperties } from 'react'
import { useNavigate } from 'react-router-dom'
import { MessageSquarePlus, User, Settings, LogOut, ChevronDown, Brain, Award, FileEdit, FileText, Menu, X, MessageSquare, Mic, FileCode2, MonitorPlay, Eye, BookOpen, Code2, KanbanSquare, FolderOpen, GitBranch } from '@/components/icons'
import { MushroomIcon, Cube3DIcon, CanvasEaselIcon } from '@/components/icons/CustomIcons'
import { AcademicAiIcon } from '@/components/icons/AcademicAiIcon'
import { Button } from './ui/button'
import { LogoMark } from './LogoMark'
import { studentApi } from '@/lib/api'
import { DEFAULT_STUDENT_ACCENT, getStudentAccentTheme, saveStudentAccent, type StudentAccentId } from '@/lib/studentAccent'
import { NavTab } from '@/components/ui/NavTab'
import { useTranslation } from 'react-i18next'
import { LanguageSwitcher } from '@/components/LanguageSwitcher'
import { useAuthStore } from '@/stores/auth'
import { NavbarCalendarClock } from './NavbarCalendarClock'
import { SessionCodePill } from './SessionCodePill'
import WhatsNewModal from './WhatsNewModal'
import { buildAccentNavbarStyle, buildAccentNavClusterStyle } from '@/lib/navbarGlass'
import { CreditBalancePill } from './CreditBalancePill'
import BackgroundJobsIndicator from './BackgroundJobsIndicator'
import { StudentNotificationBell } from './StudentNotificationBell'
import { ServerHealthIndicator } from './ServerHealthIndicator'
import { openFeedback } from '@/components/FloatingHelper'
import { ThemeToggleMenuItem } from './ThemeToggleMenuItem'
import { useUiThemeStore } from '@/stores/uiTheme'
import { PLATFORM_REALTIME_EVENT, type PlatformRealtimeDetail } from '@/lib/realtimeEvents'
import { ShellNavHandle, shellNavPeekProps } from '@/components/ShellFullscreen'
import { NavbarUserIdentity } from '@/design'
import { tl } from '@/i18n/tl'

interface StudentProfile {
  id?: string
  nickname: string
  avatarUrl?: string
  uiAccent?: StudentAccentId
}

interface StudentNavbarProps {
  activeModule?: string | null
  onNavigate?: (module: string | null) => void
  sessionTitle?: string
  sessionId?: string
  joinCode?: string
  chatSidebarOpen?: boolean
  onToggleChatSidebar?: () => void
  onIncomingClassChat?: () => void
  accent?: StudentAccentId
  onAccentChange?: (accent: StudentAccentId) => void
  enabledModules?: string[]
  chatAvailable?: boolean
  pendingTasksCount?: number
  /** Teachers watching this student's screen right now (subjective view). */
  observingTeachers?: string[]
}

export function StudentNavbar({
  activeModule,
  onNavigate,
  sessionTitle,
  sessionId,
  joinCode,
  chatSidebarOpen = false,
  onToggleChatSidebar,
  onIncomingClassChat,
  accent = DEFAULT_STUDENT_ACCENT,
  onAccentChange,
  enabledModules,
  chatAvailable = true,
  pendingTasksCount = 0,
  observingTeachers = [],
}: StudentNavbarProps) {
  const navigate = useNavigate()
  const logout = useAuthStore((s) => s.logout)
  const sessionNickname = useAuthStore((s) => s.studentSession?.nickname)
  const isPreviewMode = localStorage.getItem('_preview_mode') === 'true'
  const subjectiveMode = (() => {
    try {
      const raw = localStorage.getItem('_subjective_mode')
      return raw ? JSON.parse(raw) as { studentId: string; nickname: string; returnPath?: string } : null
    } catch {
      return null
    }
  })()
  const hasTeacherModeBanner = isPreviewMode || Boolean(subjectiveMode)

  const handleExitPreview = () => {
    const tokenBackup = localStorage.getItem('_teacher_token_backup')
    const userBackup = localStorage.getItem('_teacher_user_backup')
    if (tokenBackup && userBackup) {
      try {
        const user = JSON.parse(userBackup)
        useAuthStore.getState().setUser(user, tokenBackup)
      } catch {
        // fallback: just navigate
      }
    }
    const returnPath = subjectiveMode?.returnPath || '/teacher/demo'
    localStorage.removeItem('_preview_mode')
    localStorage.removeItem('_subjective_mode')
    localStorage.removeItem('_teacher_token_backup')
    localStorage.removeItem('_teacher_user_backup')
    localStorage.removeItem('student_token')
    navigate(returnPath)
  }
  const [showDropdown, setShowDropdown] = useState(false)
  const [showSettings, setShowSettings] = useState(false)
  const [showMobileMenu, setShowMobileMenu] = useState(false)
  const [showWhatsNew, setShowWhatsNew] = useState(false)
  const [voiceActive, setVoiceActive] = useState(false)
  const [chatBadge, setChatBadge] = useState(0)
  const [documentsBadge, setDocumentsBadge] = useState(0)
  const dropdownRef = useRef<HTMLDivElement>(null)
  const mobileMenuRef = useRef<HTMLDivElement>(null)
  const activeModuleRef = useRef<string | null | undefined>(activeModule)
  const chatSidebarOpenRef = useRef(chatSidebarOpen)
  const onIncomingClassChatRef = useRef(onIncomingClassChat)
  const profileIdRef = useRef<string | undefined>(undefined)
  const processedRealtimeIdsRef = useRef<Set<string>>(new Set())

  useEffect(() => {
    activeModuleRef.current = activeModule
  }, [activeModule])

  useEffect(() => {
    chatSidebarOpenRef.current = chatSidebarOpen
  }, [chatSidebarOpen])

  useEffect(() => { onIncomingClassChatRef.current = onIncomingClassChat }, [onIncomingClassChat])

  useEffect(() => {
    if (chatSidebarOpen) setChatBadge(0)
  }, [chatSidebarOpen])

  useEffect(() => {
    const handleRealtime = (event: Event) => {
      const detail = (event as CustomEvent<PlatformRealtimeDetail>).detail
      if (!detail) return
      const { type, payload } = detail

      if (type === 'chat_message') {
        if (payload.room_type !== 'PUBLIC' || chatSidebarOpenRef.current) return
        if (payload.message?.sender_id && payload.message.sender_id === profileIdRef.current) return
        if (processedRealtimeIdsRef.current.has(detail.id)) return
        processedRealtimeIdsRef.current.add(detail.id)
        setChatBadge((count) => count + 1)
        onIncomingClassChatRef.current?.()
        return
      }

      const taskData = payload.data || payload
      const taskId = payload.task_id || payload.entity_id
      const isPublishedTask = type === 'task_published' || (type === 'platform_change' && payload.entity === 'task' && payload.action === 'published')
      const isDocumentTask = isPublishedTask && ['lesson', 'presentation', 'document', 'document_v1', 'presentation_v2'].includes(String(taskData.task_type || '').toLowerCase())
      if (type === 'document_uploaded' || isDocumentTask) {
        if (activeModuleRef.current === 'documents') return
        const notificationId = `document-${payload.document_id || taskId}`
        if (processedRealtimeIdsRef.current.has(notificationId)) return
        processedRealtimeIdsRef.current.add(notificationId)
        setDocumentsBadge((count) => count + 1)
      }
    }

    window.addEventListener(PLATFORM_REALTIME_EVENT, handleRealtime)
    return () => window.removeEventListener(PLATFORM_REALTIME_EVENT, handleRealtime)
  }, [])

  useEffect(() => {
    if (activeModule === 'documents') setDocumentsBadge(0)
  }, [activeModule])

  const { t } = useTranslation()
  const [profile, setProfile] = useState<StudentProfile>({
    nickname: sessionNickname || t('navbar.profile')
  })
  const accentTheme = getStudentAccentTheme(accent)
  // The fixed brand accent ink is dark slate; on dark surfaces use the primary text tone.
  const uiDark = useUiThemeStore((s) => s.theme === 'dark')
  const accentText = uiDark ? 'var(--text-primary)' : accentTheme.text
  const accentVars = buildAccentNavbarStyle(accentTheme, {
    '--student-accent': accentTheme.accent,
    '--student-accent-soft': accentTheme.soft,
    '--student-accent-soft-strong': accentTheme.softStrong,
    '--student-accent-border': accentTheme.border,
    '--student-accent-text': accentText,
  }) as CSSProperties

  useEffect(() => {
    const root = document.documentElement
    root.style.setProperty('--app-accent', accentTheme.accent)
    root.style.setProperty('--app-accent-text', accentText)
    root.style.setProperty('--app-accent-soft', accentTheme.soft)
    root.style.setProperty('--app-accent-soft-strong', accentTheme.softStrong)
    root.style.setProperty('--app-accent-border', accentTheme.border)
    if (uiDark) {
      root.style.removeProperty('--app-body-bg')
      root.style.removeProperty('--surface-page')
    } else {
      root.style.setProperty('--app-body-bg', '#f1f3f5')
      root.style.setProperty('--surface-page', '#f1f3f5')
    }
  }, [accentTheme, accentText, uiDark])

  useEffect(() => {
    setVoiceActive(false)
    if (!sessionId) return

    const handleVoiceState = (event: Event) => {
      const detail = (event as CustomEvent<{ sessionId?: string; active?: boolean }>).detail
      if (detail?.sessionId === sessionId) {
        setVoiceActive(Boolean(detail.active))
      }
    }

    window.addEventListener('golinelli:voice-room-state', handleVoiceState)
    return () => window.removeEventListener('golinelli:voice-room-state', handleVoiceState)
  }, [sessionId])

  // Load profile from API
  useEffect(() => {
    const loadProfile = async () => {
      try {
        const response = await studentApi.getProfile()
        const data = response.data
        setProfile({
          id: data.id,
          nickname: data.nickname || sessionNickname || t('navbar.profile'),
          avatarUrl: data.avatar_url || undefined,
          uiAccent: data.ui_accent || undefined,
        })
        profileIdRef.current = data.id
        if (data.ui_theme === 'light' || data.ui_theme === 'dark') {
          useUiThemeStore.getState().setTheme(data.ui_theme)
        }
        if (data.ui_accent && onAccentChange) {
          const serverAccent = data.ui_accent as StudentAccentId
          onAccentChange(serverAccent)
          saveStudentAccent(serverAccent)
        }
      } catch (err) {
        console.error('Failed to load profile:', err)
      }
    }
    loadProfile()
  }, [onAccentChange, sessionNickname])

  // Close dropdown when clicking outside
  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setShowDropdown(false)
      }
      if (mobileMenuRef.current && !mobileMenuRef.current.contains(event.target as Node)) {
        setShowMobileMenu(false)
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [])

  // Generate avatar with initials
  const getInitials = () => {
    const words = profile.nickname.split(' ')
    if (words.length > 1) {
      return (words[0].charAt(0) + words[words.length - 1].charAt(0)).toUpperCase()
    }
    return profile.nickname.substring(0, 2).toUpperCase()
  }

  // Generate random color based on nickname (consistent)
  const getAvatarColor = () => {
    const colors = [
      'bg-[var(--logo-pink)]',
      'bg-[var(--logo-blue)]',
      'bg-[var(--logo-violet)]'
    ]
    const hash = profile.nickname.split('').reduce((acc, char) => acc + char.charCodeAt(0), 0)
    return colors[hash % colors.length]
  }

  const handleLogout = () => {
    logout()
    queryClient.clear()
    localStorage.removeItem('student_nickname')
    navigate('/join')
  }

  const ALL_NAV_ITEMS = [
    { key: 'chatbot', label: t('navbar.nav_chatbot'), icon: AcademicAiIcon },
    { key: 'classification', label: t('navbar.nav_ml_lab'), icon: Brain },
    { key: 'documents', label: t('navbar.nav_documents'), icon: FileEdit },
    { key: 'files', label: t('navbar.nav_files'), icon: FolderOpen },
    { key: 'self_assessment', label: t('navbar.nav_tasks'), icon: Award },
    { key: 'notebook', label: t('navbar.nav_notebook'), icon: FileCode2 },
    { key: 'coding', label: t('navbar.nav_coding_lab'), icon: Code2 },
    { key: 'boards', label: 'Board', icon: KanbanSquare },
    { key: 'models3d', label: '3D Lab', icon: Cube3DIcon },
    { key: 'models3d_ai', label: tl("AI 3D"), icon: MushroomIcon },
    { key: 'smart_canvas', label: tl("Lavagne"), icon: CanvasEaselIcon },
    { key: 'dataflow', label: 'Dataflow', icon: GitBranch },
  ]
  // Always show core modules; filter optional modules by session settings
  const ALWAYS_SHOWN = new Set(['chatbot', 'documents', 'files'])
  const navItems = enabledModules
    ? ALL_NAV_ITEMS.filter(item => ALWAYS_SHOWN.has(item.key) || enabledModules.includes(item.key))
    : ALL_NAV_ITEMS
  const getNavBadge = (key: string) => {
    if (key === 'self_assessment') return pendingTasksCount
    if (key === 'documents') return documentsBadge
    return 0
  }
  const handleNavigate = (key: string) => {
    if (key === 'documents') setDocumentsBadge(0)
    onNavigate?.(key)
  }

  const isObserved = !hasTeacherModeBanner && observingTeachers.length > 0

  return (
    <>
      {/* Student side of the subjective view: a teacher is watching this screen */}
      {isObserved && (
        <div role="status" aria-live="polite" className="fixed left-0 right-0 top-16 z-[60] flex items-center justify-center gap-2 bg-[var(--logo-violet)] px-4 py-1.5 text-xs font-semibold text-white">
          <Eye className="h-3.5 w-3.5 flex-shrink-0" />
          <span>{t('navbar.observed_banner', { teachers: observingTeachers.join(', ') })}</span>
        </div>
      )}
      {/* Teacher preview / subjective-view banner */}
      {hasTeacherModeBanner && (
        <div className={`fixed left-0 right-0 z-[60] bg-[var(--logo-violet)] px-4 py-1.5 text-xs font-semibold text-white ${subjectiveMode ? 'top-16' : 'top-0'} flex items-center justify-center gap-3`}>
          <MonitorPlay className="h-3.5 w-3.5 flex-shrink-0" />
          <span>
            {subjectiveMode
              ? t('navbar.subjective_banner', { nickname: subjectiveMode.nickname })
              : t('navbar.preview_banner')}
          </span>
          <button
            onClick={handleExitPreview}
            className="ml-2 underline hover:no-underline font-semibold"
          >
            {subjectiveMode ? t('navbar.subjective_exit') : t('navbar.preview_exit')}
          </button>
        </div>
      )}
      <ShellNavHandle accent={accentTheme.accent} />
      <nav
        {...shellNavPeekProps}
        className={`shell-nav fixed left-0 right-0 z-50 border-b ${isPreviewMode && !subjectiveMode ? 'top-8' : 'top-0'}`}
        style={accentVars}
      >
        <div className="max-w-screen-2xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex items-center justify-between h-16">
            {/* Logo/Brand */}
            <div className="flex items-center gap-3 cursor-pointer" onClick={() => onNavigate?.(null)}>
              <div className="relative shrink-0">
                <LogoMark className="h-9 w-9" />
                <button
                  type="button"
                  onClick={(event) => { event.stopPropagation(); setShowWhatsNew(true) }}
                  className="brand-beta-pill absolute -bottom-1 -right-2 rounded-full border-0 px-1.5 py-0.5 text-[6px] font-semibold leading-none tracking-[0.06em] shadow-[var(--ds-shadow-1)] transition hover:brightness-110"
                  aria-label={tl("Scopri le novità della versione beta")}
                >
                  BETA
                </button>
              </div>
              <div className="flex items-center gap-1.5 pt-0.5">
                <span className="brand-wordmark">
                  Golinelli<span className="brand-wordmark-ai">.ai</span>
                </span>
                <ServerHealthIndicator />
              </div>
            </div>

            {/* Mobile Menu Button - Hidden since MobileNav handles navigation */}
            {onNavigate && (
              <div className="hidden">
                <button
                  onClick={() => setShowMobileMenu(!showMobileMenu)}
                  className="p-2 rounded-lg hover:bg-[var(--student-accent-soft)] transition-colors"
                >
                  {showMobileMenu ? <X className="h-5 w-5 text-[var(--student-accent-text)]" /> : <Menu className="h-5 w-5 text-[var(--student-accent-text)]" />}
                </button>
              </div>
            )}

            {/* Desktop Navigation */}
            {onNavigate && (
              <div className="hidden xl:flex items-center gap-1 h-11 rounded-[var(--selection-radius)] border p-1" style={buildAccentNavClusterStyle(accentTheme)}>
                {(() => {
                  const activeIdx = navItems.findIndex(item => activeModule === item.key)
                  return navItems.map((item, idx) => (
                    <NavTab
                      key={item.label}
                      icon={item.icon}
                      label={item.label}
                      isActive={activeModule === item.key}
                      isAdjacent={Math.abs(idx - activeIdx) === 1}
                      onClick={() => handleNavigate(item.key)}
                      accentTextClass="text-[var(--student-accent-text)]"
                      badgeCount={getNavBadge(item.key)}
                    />
                  ))
                })()}
              </div>
            )}

            <div className="flex min-w-0 items-center gap-1.5 sm:gap-3">
              <div className="flex h-11 min-w-0 items-center gap-1 rounded-[var(--selection-radius)] border p-1" style={buildAccentNavClusterStyle(accentTheme)}>
                {/* Date/time + mini calendar */}
                <NavbarCalendarClock
                  sessionId={sessionId}
                  accentColor={accentTheme.accent}
                  inNavCluster
                  role="student"
                />

                {/* Session Info - Always visible */}
                {sessionTitle && (
                  <div
                    className="navbar-inline-control flex h-9 items-center gap-2 rounded-[var(--selection-radius)] px-2.5 md:px-3"
                    style={{ '--btn-tone': accentTheme.accent } as CSSProperties}
                  >
                    <div className="w-2 h-2 rounded-full bg-green-500" />
                    <div className="hidden text-left min-w-0 md:block">
                      <span className="block max-w-[150px] truncate text-[11px] font-semibold leading-tight text-[var(--student-accent-text)]">{sessionTitle}</span>
                    </div>
                    {joinCode && <SessionCodePill size="sm" code={joinCode} className="hidden sm:flex" />}
                  </div>
                )}

                {chatAvailable && onToggleChatSidebar && (
                  <button
                    className={`navbar-inline-control relative flex h-9 w-9 items-center justify-center rounded-[var(--selection-radius)] p-0 ${chatSidebarOpen ? 'navbar-inline-control-active' : ''}`}
                    style={{ '--btn-tone': accentTheme.accent } as CSSProperties}
                    onClick={onToggleChatSidebar}
                    title={chatSidebarOpen ? t('navbar.hide_class_chat') : t('navbar.show_class_chat')}
                  >
                    <MessageSquare className="h-4 w-4 flex-shrink-0" />
                    {chatBadge > 0 ? (
                      <span
                        className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-semibold text-white ring-2 ring-white"
                        style={{ backgroundColor: accentTheme.accent }}
                      >
                        {chatBadge > 9 ? '9+' : chatBadge}
                      </span>
                    ) : voiceActive ? (
                      <span
                        className="absolute -right-1 -top-1 flex h-4 w-4 items-center justify-center rounded-full text-white ring-2 ring-white"
                        style={{ backgroundColor: accentTheme.accent }}
                      >
                        <span
                          className="absolute inline-flex h-full w-full animate-ping rounded-full opacity-40"
                          style={{ backgroundColor: accentTheme.accent }}
                        />
                        <Mic className="relative h-2.5 w-2.5" />
                      </span>
                    ) : null}
                  </button>
                )}

                <StudentNotificationBell accentColor={accentTheme.accent} onNavigate={onNavigate} />

                <NavbarMusicButton sessionId={sessionId} />
                <BackgroundJobsIndicator accentColor={accentTheme.accent} student />
                <CreditBalancePill audience="student" accentColor={accentTheme.accent} />
              </div>

              <div className="flex items-center gap-1 lg:hidden">
                <NavbarMusicButton sessionId={sessionId} />
                <BackgroundJobsIndicator accentColor={accentTheme.accent} student />
                <CreditBalancePill audience="student" accentColor={accentTheme.accent} />
              </div>

              {/* Avatar Dropdown */}
              <div className="relative" ref={dropdownRef}>
                <button
                  onClick={() => setShowDropdown(!showDropdown)}
                  className="group flex items-center gap-1 rounded-full border border-transparent p-1 transition-colors hover:bg-slate-100"
                  title={profile.nickname}
                >
                  {profile.avatarUrl ? (
                    <img
                      src={profile.avatarUrl}
                      alt="Avatar"
                      className="h-10 w-10 rounded-full object-cover transition-transform duration-200 group-hover:scale-110"
                      style={{ boxShadow: `0 0 0 2px ${accentTheme.accent}` }}
                    />
                  ) : (
                    <div
                      className={`h-10 w-10 rounded-full ${getAvatarColor()} flex items-center justify-center text-sm font-semibold text-white transition-transform duration-200 group-hover:scale-110`}
                      style={{ boxShadow: `0 0 0 2px ${accentTheme.accent}` }}
                    >
                      {getInitials()}
                    </div>
                  )}
                  <NavbarUserIdentity name={profile.nickname} role="student" label={t('navbar.role_student')} />
                  <ChevronDown className={`h-3 w-3 text-slate-400 transition-transform ${showDropdown ? 'rotate-180' : ''}`} />
                </button>

                {/* Dropdown Menu - Modern Floating Style */}
                {showDropdown && (
                  <div className="absolute right-0 mt-2 ds-popover nav-cluster-unroll z-50 w-64 overflow-hidden rounded-[var(--ds-radius-panel)] py-2">
                    <div className="px-4 py-3 border-b border-slate-50 mb-1">
                      <p className="text-sm font-semibold text-slate-900">{profile.nickname}</p>
                      <p className="text-xs text-slate-500 mt-0.5">{t('navbar.role_student')}</p>
                    </div>
                    <ThemeToggleMenuItem persist={(ui_theme) => studentApi.updateProfile({ ui_theme })} />
                    <button
                      onClick={() => {
                        openFeedback()
                        setShowDropdown(false)
                      }}
                      className="w-full flex items-center gap-3 px-4 py-2.5 text-sm text-slate-600 hover:bg-slate-50 hover:text-[var(--student-accent-text)] transition-colors"
                    >
                      <MessageSquarePlus className="h-4 w-4" />
                      Feedback
                    </button>
                    <button
                      onClick={() => {
                        setShowSettings(true)
                        setShowDropdown(false)
                      }}
                      className="w-full flex items-center gap-3 px-4 py-2.5 text-sm text-slate-600 hover:bg-slate-50 hover:text-[var(--student-accent-text)] transition-colors"
                    >
                      <Settings className="h-4 w-4" />
                      {t('navbar.settings')}
                    </button>
                    <button
                      onClick={() => {
                        setShowDropdown(false)
                        if (onNavigate) {
                          onNavigate('wiki')
                        } else {
                          navigate('/student/wiki')
                        }
                      }}
                      className="w-full flex items-center gap-3 px-4 py-2.5 text-sm text-slate-600 hover:bg-slate-50 hover:text-[var(--student-accent-text)] transition-colors"
                    >
                      <BookOpen className="h-4 w-4" />
                      {t('navbar.nav_wiki')}
                    </button>
                    <button
                      onClick={() => {
                        setShowDropdown(false)
                        navigate('/privacy')
                      }}
                      className="w-full flex items-center gap-3 px-4 py-2.5 text-sm text-slate-600 hover:bg-slate-50 hover:text-[var(--student-accent-text)] transition-colors"
                    >
                      <FileText className="h-4 w-4" />
                      {tl("Informativa privacy")}
                    </button>
                    <button
                      onClick={() => {
                        setShowDropdown(false)
                        navigate('/terms')
                      }}
                      className="w-full flex items-center gap-3 px-4 py-2.5 text-sm text-slate-600 hover:bg-slate-50 hover:text-[var(--student-accent-text)] transition-colors"
                    >
                      <FileText className="h-4 w-4" />
                      {tl("Termini e condizioni")}
                    </button>
                    <div className="h-px bg-slate-50 my-1"></div>
                    <button
                      onClick={handleLogout}
                      className="w-full flex items-center gap-3 px-4 py-2.5 text-sm text-red-600 hover:bg-red-50 transition-colors"
                    >
                      <LogOut className="h-4 w-4" />
                      {t('navbar.logout')}
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Mobile Menu Dropdown */}
          {showMobileMenu && (
            <div ref={mobileMenuRef} className="md:hidden absolute top-full left-0 right-0 bg-white border-b border-slate-200 shadow-lg animate-in slide-in-from-top-2 duration-200">
              <div className="px-4 py-3 space-y-1">
                {navItems.map((item) => (
                  <button
                    key={item.label}
                    onClick={() => {
                      handleNavigate(item.key)
                      setShowMobileMenu(false)
                    }}
                    className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium transition-colors ${activeModule === item.key
                        ? 'bg-[var(--student-accent-soft)] text-[var(--student-accent-text)]'
                        : 'text-slate-600 hover:bg-[var(--student-accent-soft)] hover:text-[var(--student-accent-text)]'
                      }`}
                  >
                    <span className="relative">
                      <item.icon className="h-4 w-4" />
                      {getNavBadge(item.key) > 0 && (
                        <span className="absolute -right-2 -top-2 flex h-4 min-w-4 items-center justify-center rounded-full bg-[#fe004d] px-1 text-[10px] font-semibold leading-none text-white ring-2 ring-white">
                          {getNavBadge(item.key) > 9 ? '9+' : getNavBadge(item.key)}
                        </span>
                      )}
                    </span>
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </nav>

      {onNavigate && (
        <aside
          {...shellNavPeekProps}
          className={`shell-nav fixed left-0 bottom-0 z-40 hidden w-16 border-r px-2 py-3 md:flex xl:hidden ${hasTeacherModeBanner ? 'top-24' : 'top-16'}`}
          style={accentVars}
          aria-label={t('navbar.nav_desktop')}
        >
          <div className="flex w-full flex-col items-center gap-1.5">
            {navItems.map((item) => {
              const Icon = item.icon
              const isActiveItem = activeModule === item.key
              return (
                <button
                  key={item.key}
                  onClick={() => handleNavigate(item.key)}
                  aria-label={item.label}
                  className="relative flex h-11 w-11 items-center justify-center rounded-full border text-slate-600 transition-colors hover:bg-white/70 hover:text-[var(--student-accent-text)]"
                  style={isActiveItem
                    ? {
                        backgroundColor: accentTheme.accent,
                        borderColor: `${accentTheme.accent}45`,
                        color: '#fff',
                      }
                    : {
                        backgroundColor: 'rgb(var(--c-white) / 0.56)',
                        borderColor: 'rgba(255,255,255,0.34)',
                      }}
                >
                  <Icon className="h-5 w-5" />
                  {getNavBadge(item.key) > 0 && (
                    <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-[#fe004d] px-1 text-[10px] font-semibold leading-none text-white ring-2 ring-white">
                      {getNavBadge(item.key) > 9 ? '9+' : getNavBadge(item.key)}
                    </span>
                  )}
                </button>
              )
            })}
          </div>
        </aside>
      )}
      {showWhatsNew && <WhatsNewModal onClose={() => setShowWhatsNew(false)} />}

      {/* Settings Modal */}
      {showSettings && (
        <SettingsModal
          profile={profile}
          accent={accent}
          onSave={async (updated, nextAccent) => {
            // Optimistic Update
            setProfile(updated)
            onAccentChange?.(nextAccent)
            saveStudentAccent(nextAccent)
            window.dispatchEvent(new CustomEvent('studentAccentChanged'))
            setShowSettings(false)

            try {
              await studentApi.updateProfile({
                avatar_url: updated.avatarUrl,
                ui_accent: nextAccent,
              })
            } catch (err) {
              console.error('Failed to save profile:', err)
              // We could revert here, but for "fast" feeling, we'll just log
            }
          }}
          onClose={() => setShowSettings(false)}
        />
      )}
    </>
  )
}

// Settings Modal Component
interface SettingsModalProps {
  profile: StudentProfile
  accent: StudentAccentId
  onSave: (profile: StudentProfile, accent: StudentAccentId) => Promise<void> | void
  onClose: () => void
}

function SettingsModal({ profile, accent, onSave, onClose }: SettingsModalProps) {
  const { t } = useTranslation()
  const [formData, setFormData] = useState(profile)
  const [previewUrl, setPreviewUrl] = useState(profile.avatarUrl || '')
  const [selectedAccent] = useState<StudentAccentId>(accent)
  const selectedTheme = getStudentAccentTheme(selectedAccent)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (file) {
      if (!file.type.startsWith('image/')) {
        alert(t('navbar.image_only_error'))
        return
      }
      if (file.size > 5 * 1024 * 1024) {
        alert(t('navbar.image_max_5mb'))
        return
      }

      const reader = new FileReader()
      reader.onload = (ev) => {
        const dataUrl = ev.target?.result as string
        setPreviewUrl(dataUrl)
        setFormData({ ...formData, avatarUrl: dataUrl })
      }
      reader.readAsDataURL(file)
    }
  }

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    onSave(formData, selectedAccent)
  }

  // Generate initials for preview
  const getInitials = () => {
    const words = formData.nickname.split(' ')
    if (words.length > 1) {
      return (words[0].charAt(0) + words[words.length - 1].charAt(0)).toUpperCase()
    }
    return formData.nickname.substring(0, 2).toUpperCase()
  }

  return (
    <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-3xl w-full max-w-md shadow-2xl border border-slate-100 overflow-hidden animate-in zoom-in-95 duration-200">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-50 bg-slate-50/50">
          <h2 className="text-lg font-semibold text-slate-900">{t('navbar.settings_title')}</h2>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-600 transition-colors">
            ✕
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-5">
          {/* Avatar Upload */}
          <div className="flex flex-col items-center gap-4">
            <div className="relative group cursor-pointer" onClick={() => fileInputRef.current?.click()}>
              {previewUrl ? (
                <img src={previewUrl} alt="Avatar" className="w-24 h-24 rounded-full object-cover shadow-md ring-4 ring-white" />
              ) : (
                <div className="w-24 h-24 rounded-full bg-slate-100 flex items-center justify-center text-slate-400 text-3xl font-semibold shadow-inner">
                  {getInitials()}
                </div>
              )}
              <div className="absolute inset-0 bg-black/40 rounded-full flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">
                <User className="text-white w-8 h-8" />
              </div>
            </div>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              onChange={handleFileChange}
              className="hidden"
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => fileInputRef.current?.click()}
              className="text-xs rounded-xl"
            >
              {t('navbar.change_photo')}
            </Button>
          </div>

          {/* Nickname (read-only) */}
          <div>
            <label className="block text-xs font-semibold text-slate-500 mb-1.5">Nickname</label>
            <input
              type="text"
              value={formData.nickname}
              disabled
              className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-sm text-slate-500 cursor-not-allowed"
            />
            <p className="text-xs text-slate-400 mt-1">{t('navbar.nickname_locked')}</p>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-500 mb-1.5">{t('navbar.language_label')}</label>
            <LanguageSwitcher variant="full" />
          </div>

          {/* Accent-color picker removed: the app now uses a single fixed brand palette. */}

          {/* Actions */}
          <div className="flex gap-3 pt-2">
            <Button type="button" variant="ghost" onClick={onClose} className="flex-1 text-slate-500 hover:text-slate-700 hover:bg-slate-100 rounded-xl">
              {t('common.cancel')}
            </Button>
            <Button
              type="submit"
              className="flex-1 rounded-xl"
              style={{ '--btn-tone': selectedTheme.accent } as CSSProperties}
            >
              {t('common.save')}
            </Button>
          </div>
        </form>
      </div>
    </div>
  )
}
