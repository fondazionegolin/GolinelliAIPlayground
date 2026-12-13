import { useEffect, useMemo, useRef, useState } from 'react'
import { MessageSquare, Mic } from '@/components/icons'
import { useSocket } from '@/hooks/useSocket'
import { tl } from '@/i18n/tl'

const PREVIEW_COUNT = 4
const PEEK_MS = 6000

type DockMessage = { sender_type?: string; is_notification?: boolean }
const isFromTeacher = (m: DockMessage) => String(m.sender_type || '').toUpperCase() === 'TEACHER' || Boolean(m.is_notification)

/**
 * Slim bar docked to the right of the page frame while the class chat is collapsed.
 * Hover shows a miniature of the latest messages; click opens the full chat panel.
 * A new message opens the same miniature by itself for a few seconds, with a small jump (students: only the
 * teacher's messages and notices).
 */
export function ClassChatDock({
  sessionId,
  currentUserId,
  accentColor,
  chatOpen,
  onOpen,
  userType = 'teacher',
}: {
  sessionId?: string | null
  currentUserId?: string
  accentColor: string
  chatOpen: boolean
  onOpen: () => void
  userType?: 'teacher' | 'student'
}) {
  const readKey = `class-chat:last-read:${userType}:${sessionId || 'none'}`
  const [readAt, setReadAt] = useState(() => Number(localStorage.getItem(readKey) || 0))
  const [hover, setHover] = useState(false)
  const [peek, setPeek] = useState(false)
  const [peekKey, setPeekKey] = useState(0)
  const peekBaseline = useRef<number | null>(null)
  const peekTimer = useRef<number>()
  const [voiceActive, setVoiceActive] = useState(false)
  const closeTimer = useRef<number>()
  const { messages, loadingInitialMessages } = useSocket(sessionId || '')

  const incoming = useMemo(
    () => messages.filter((m) => m.sender_id !== currentUserId),
    [messages, currentUserId],
  )
  const latestTs = incoming.reduce((latest, m) => Math.max(latest, Date.parse(m.created_at) || 0), 0)
  const unread = incoming.filter((m) => (Date.parse(m.created_at) || 0) > readAt).length
  const preview = messages.slice(-PREVIEW_COUNT)

  useEffect(() => { setReadAt(Number(localStorage.getItem(readKey) || 0)) }, [readKey])

  // Messages already there when the page loads do not jump; later ones do.
  useEffect(() => { peekBaseline.current = null; setPeek(false) }, [sessionId])
  useEffect(() => {
    if (loadingInitialMessages) return
    if (peekBaseline.current === null) { peekBaseline.current = latestTs; return }
    if (!latestTs || latestTs <= peekBaseline.current) return
    const fresh = incoming.filter((m) => (Date.parse(m.created_at) || 0) > (peekBaseline.current || 0))
    peekBaseline.current = latestTs
    if (chatOpen) return
    if (userType === 'student' && !fresh.some(isFromTeacher)) return
    window.clearTimeout(peekTimer.current)
    setPeek(true)
    setPeekKey((value) => value + 1)
    peekTimer.current = window.setTimeout(() => setPeek(false), PEEK_MS)
  }, [chatOpen, incoming, latestTs, loadingInitialMessages, userType])
  useEffect(() => { if (chatOpen) setPeek(false) }, [chatOpen])
  useEffect(() => () => window.clearTimeout(peekTimer.current), [])
  const expanded = hover || peek
  const newestId = messages[messages.length - 1]?.id

  // First load: nothing is "new" yet. Afterwards, an open chat marks everything read.
  useEffect(() => {
    if (!latestTs || loadingInitialMessages) return
    if (readAt && !chatOpen) return
    if (latestTs <= readAt) return
    setReadAt(latestTs)
    try { localStorage.setItem(readKey, String(latestTs)) } catch { /* storage unavailable */ }
  }, [latestTs, loadingInitialMessages, readAt, chatOpen, readKey])

  useEffect(() => {
    setVoiceActive(false)
    if (!sessionId) return
    const onVoice = (event: Event) => {
      const detail = (event as CustomEvent<{ sessionId?: string; active?: boolean }>).detail
      if (detail?.sessionId === sessionId) setVoiceActive(Boolean(detail.active))
    }
    window.addEventListener('golinelli:voice-room-state', onVoice)
    return () => window.removeEventListener('golinelli:voice-room-state', onVoice)
  }, [sessionId])

  useEffect(() => () => window.clearTimeout(closeTimer.current), [])

  const show = () => { window.clearTimeout(closeTimer.current); setHover(true) }
  const hide = () => { closeTimer.current = window.setTimeout(() => setHover(false), 100) }

  return (
    <div className="relative flex h-full w-full items-center justify-center">
      <div
        role="button"
        tabIndex={0}
        onClick={() => { setHover(false); setPeek(false); onOpen() }}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setHover(false); setPeek(false); onOpen() } }}
        onMouseEnter={show}
        onMouseLeave={hide}
        onFocus={show}
        onBlur={hide}
        className={`ds-control absolute right-0 top-1/2 ${peek ? (peekKey % 2 ? 'class-chat-dock-peek' : 'class-chat-dock-peek-again') : ''} cursor-pointer overflow-hidden text-left transition-[width,height,margin-top,border-radius,box-shadow] duration-150 ease-out focus-visible:outline-none ${expanded ? 'z-50 shadow-[var(--ds-shadow-3)]' : 'z-10'}`}
        style={{ width: expanded ? 296 : 36, height: expanded ? 300 : 160, marginTop: expanded ? -150 : -80, transform: 'none', borderRadius: expanded ? 'var(--ds-radius-panel)' : 9999 }}
        aria-label={tl("Apri chat di classe")}
        title={expanded ? undefined : tl("Chat di classe")}
      >
        {/* Collapsed face: icon + vertical label */}
        <div
          className={`absolute inset-0 flex flex-col items-center justify-center gap-3 transition-opacity duration-75 ${expanded ? 'pointer-events-none opacity-0' : 'opacity-100 delay-75'}`}
        >
          <MessageSquare className="h-4 w-4 text-slate-600" />
          <span className="text-[10px] font-semibold text-slate-500 [writing-mode:vertical-rl]">{tl("Chat di classe")}</span>
        </div>

        {/* Expanded face: miniature of the latest messages */}
        <div
          className={`absolute right-0 top-0 flex h-[300px] w-[296px] flex-col transition-opacity duration-100 ${expanded ? 'opacity-100 delay-75' : 'pointer-events-none opacity-0'}`}
          aria-hidden={!expanded}
        >
          <div className="flex items-center gap-2 px-4 pb-2 pt-3.5 text-xs font-semibold text-slate-800">
            <MessageSquare className="h-3.5 w-3.5 text-slate-600" />
            {tl("Chat di classe")}
          </div>
          <div className="min-h-0 flex-1 space-y-2.5 overflow-hidden px-4 pb-3">
            {!sessionId ? (
              <p className="py-2 text-xs text-slate-400">{tl("Seleziona una sessione per vedere la chat.")}</p>
            ) : preview.length === 0 ? (
              <p className="py-2 text-xs text-slate-400">{tl("Nessun messaggio ancora.")}</p>
            ) : preview.map((m) => (
              <div key={m.id} className={`min-w-0 ${peek && m.id === newestId ? 'rounded-lg bg-[var(--ds-control-hover)] px-2 py-1 -mx-2' : ''}`}>
                <p className="truncate text-[11px] font-semibold text-slate-700">{m.sender_name || (m.sender_type === 'TEACHER' ? tl("Docente") : tl("Studente"))}</p>
                <p className="line-clamp-3 text-[11px] leading-snug text-slate-500">{m.text || tl("Allegato")}</p>
              </div>
            ))}
          </div>
        </div>

        {unread > 0 && (
          <span
            className="absolute left-1 top-1 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-semibold text-white shadow-[var(--ds-shadow-1)]"
            style={{ backgroundColor: accentColor }}
          >
            {unread > 9 ? '9+' : unread}
          </span>
        )}
        {voiceActive && unread === 0 && (
          <span className="absolute left-1 top-1 flex h-4 w-4 items-center justify-center rounded-full text-white shadow-[var(--ds-shadow-1)]" style={{ backgroundColor: accentColor }}>
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full opacity-40" style={{ backgroundColor: accentColor }} />
            <Mic className="relative h-2.5 w-2.5" />
          </span>
        )}
      </div>
    </div>
  )
}
