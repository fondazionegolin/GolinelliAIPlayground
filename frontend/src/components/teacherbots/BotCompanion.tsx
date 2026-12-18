import { memo, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { motion } from 'framer-motion'
import { IconButton } from '@/design'
import { Mic, MicOff, Palette, Pause, Phone, PhoneOff, Play, Square, X } from '@/components/icons'
import type { InlineVoiceState } from '@/components/student/RealtimeInterrogationPanel'
import { tl } from '@/i18n/tl'
import type { BotAvatarStyle } from '@/lib/botAvatar'
import { AVATAR_BUBBLE_GRID, AVATAR_BUBBLES, setAvatarBubble, useAvatarBubble } from '@/lib/avatarBubble'
import { BotAvatar } from './BotAvatar'
import { AVATAR_ACTIVITIES, type AvatarActivity } from './botAvatarMotion'
import type { AvatarCue } from './avatarDirector'
import type { MouthShape } from '@/lib/lipSync'
import './bot-companion.css'

const captions: Record<AvatarActivity, string> = {
  coffee: 'Sta preparando un caffè',
  juggle: 'Sta facendo il giocoliere',
  dance: 'Sta ballando',
  blackboard: 'Sta scrivendo alla lavagna',
  chemistry: 'Sta facendo un esperimento di chimica',
  art: 'Sta osservando un’opera d’arte',
  sing: 'Sta cantando',
  reading: 'Sta leggendo',
  wave: 'Sta salutando',
  computer: 'Sta scrivendo al computer',
  phone: 'Sta parlando al telefono',
  music: 'Sta ascoltando musica',
  notes: 'Sta scrivendo a mano',
  quiz: 'Prepara il quiz',
  paint: 'Sta dipingendo',
}

/** Mouth movement while a written answer streams in (no audio to follow): syllable-like, never perfectly regular. */
function babble(): MouthShape {
  const t = performance.now() / 1000
  const syllable = Math.abs(Math.sin(t * 10.5)) * (.55 + .45 * Math.abs(Math.sin(t * 2.3)))
  const pause = Math.sin(t * 1.1) > .82 ? .15 : 1
  return { open: (.12 + .5 * syllable) * pause, round: .35 + .3 * Math.sin(t * 3.1) }
}

type Bounds = { x: number; y: number; width: number; height: number }
const viewportMargin = 10

function keepOnPage(bounds: Bounds): Bounds {
  const width = Math.min(bounds.width, window.innerWidth - viewportMargin * 2)
  const height = Math.min(bounds.height, window.innerHeight - viewportMargin * 2)
  return {
    width,
    height,
    x: Math.max(viewportMargin, Math.min(bounds.x, window.innerWidth - width - viewportMargin)),
    y: Math.max(viewportMargin, Math.min(bounds.y, window.innerHeight - height - viewportMargin)),
  }
}

/** Memoised: the chat around it re-renders on every key typed, the 3D companion only when its own props change. */
export const BotCompanion = memo(function BotCompanion({ name, appearance, working, speaking = false, cue = null, onVoice, onConfigure, voiceDisabled, inquiry, compact = false, voiceActive = false, voice = null }: {
  name: string
  appearance?: BotAvatarStyle | null
  working: boolean
  /** The answer is streaming in: the avatar «talks» with a text-driven mouth. */
  speaking?: boolean
  /** Contextual gesture chosen from the conversation (see avatarDirector). */
  cue?: AvatarCue | null
  onVoice?: () => void
  onConfigure?: () => void
  voiceDisabled?: boolean
  inquiry?: boolean
  compact?: boolean
  voiceActive?: boolean
  voice?: InlineVoiceState | null
}) {
  const [floating, setFloating] = useState<{ from: Bounds; bounds: Bounds; returning: boolean } | null>(null)
  // Reuse the same canvas and WebGL model in the bubble and the expanded view.
  const [canvasSize] = useState(() => {
    const height = Math.min(compact ? 245 : 324, window.innerHeight * .55)
    return { width: Math.min(height * .85, window.innerWidth - viewportMargin * 2), height }
  })
  const [dragging, setDragging] = useState(false)
  const [transitioning, setTransitioning] = useState(false)
  const [paused, setPaused] = useState(false)
  const [attentive, setAttentive] = useState(false)
  const [reduced, setReduced] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  const [step, setStep] = useState(0)
  const [visible, setVisible] = useState(true)
  const [pickingBubble, setPickingBubble] = useState(false)
  const [moreColors, setMoreColors] = useState(false)
  const bubbleColor = useAvatarBubble()
  const bubble = useRef<HTMLDivElement>(null)
  const floatingSlot = useRef<HTMLDivElement>(null)
  const [avatarHost] = useState(() => {
    const host = document.createElement('div')
    host.className = 'bot-companion-avatar-host'
    return host
  })
  const trigger = useRef<HTMLButtonElement>(null)
  const drag = useRef<{ pointerId: number; x: number; y: number } | null>(null)
  const openedForCall = useRef(false)

  useEffect(() => {
    const preference = window.matchMedia('(prefers-reduced-motion: reduce)')
    const sync = () => setReduced(preference.matches)
    preference.addEventListener('change', sync)
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting))
    if (bubble.current) observer.observe(bubble.current)
    return () => { observer.disconnect(); preference.removeEventListener('change', sync) }
  }, [])

  useEffect(() => {
    if (paused || reduced || working || voiceActive || !visible) return
    const timer = window.setInterval(() => {
      if (!document.hidden) setStep(current => (current + 1) % AVATAR_ACTIVITIES.length)
    }, 10500)
    return () => window.clearInterval(timer)
  }, [paused, reduced, working, voiceActive, visible])

  // Move the existing DOM node, preserving the canvas, renderer and loaded model.
  useLayoutEffect(() => {
    const destination = floating && (visible || voiceActive) ? floatingSlot.current : bubble.current
    if (destination && avatarHost.parentNode !== destination) destination.prepend(avatarHost)
  }, [avatarHost, floating, visible, voiceActive])

  useEffect(() => () => avatarHost.remove(), [avatarHost])

  useEffect(() => {
    const onResize = () => setFloating(current => current && !current.returning
      ? { ...current, bounds: keepOnPage(current.bounds) } : current)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  const attentionPose = attentive && !floating && !voiceActive && !working && !speaking && !paused
  const activity = voiceActive || paused || reduced || speaking || attentionPose ? null : working ? 'computer' : AVATAR_ACTIVITIES[step]
  const lipSync = voiceActive ? voice?.lipSync ?? null : speaking && !paused ? babble : null
  const pose = voiceActive ? voice?.turn === 'recording' ? 'listening' : voice?.progress === 'speaking' ? 'speaking' : voice?.turn === 'responding' ? 'thinking' : 'idle' : speaking ? 'speaking' : working ? 'thinking' : attentionPose ? 'listening' : 'idle'
  const label = tl('Mascotte di {0}', name)
  const voiceLabel = tl(inquiry ? 'Avvia intervista vocale' : 'Avvia Voce live')
  const micLabel = tl(voice?.micMuted != null
    ? (voice.micMuted ? 'Attiva microfono' : 'Silenzia microfono')
    : (voice?.turn === 'recording' ? 'Invia la registrazione' : voice?.turn === 'responding' ? 'Interrompi e parla' : 'Parla'))
  const status = tl(speaking ? 'Sta rispondendo' : working ? 'Prepara la risposta' : activity ? captions[activity] : 'Pronto a conversare')
  const isFloating = Boolean(floating && (visible || voiceActive))

  function expand() {
    const rect = bubble.current?.getBoundingClientRect()
    if (!rect) return
    const bounds = keepOnPage({ x: rect.x, y: rect.bottom + 12, ...canvasSize })
    setTransitioning(!reduced)
    setFloating({ from: { x: rect.x, y: rect.y, width: rect.width, height: rect.height }, bounds, returning: false })
  }

  function dock() {
    setPickingBubble(false)
    const rect = bubble.current?.getBoundingClientRect()
    if (!rect || reduced) {
      setTransitioning(false)
      setFloating(null)
      requestAnimationFrame(() => trigger.current?.focus())
      return
    }
    drag.current = null
    setDragging(false)
    setTransitioning(true)
    setFloating(current => current && { ...current, bounds: rect, returning: true })
  }

  useEffect(() => {
    if (voiceActive) {
      if (!floating) { openedForCall.current = true; expand() }
    } else if (openedForCall.current) {
      openedForCall.current = false
      dock()
    }
    // The call transition, not drag/animation changes, controls expansion.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [voiceActive])

  useEffect(() => {
    if (cue?.scene && !floating && visible && !paused && !reduced && !voiceActive) expand()
    // Expand once per performance. The user can put the avatar back during the scene.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cue])

  function move(x: number, y: number) {
    setFloating(current => current && !current.returning
      ? { ...current, bounds: keepOnPage({ ...current.bounds, x, y }) } : current)
  }

  function finishDrag(event: PointerEvent<HTMLButtonElement>) {
    if (drag.current?.pointerId !== event.pointerId) return
    drag.current = null
    setDragging(false)
  }

  return <div data-tour="bot-companion" className={`bot-companion${compact ? ' bot-companion-compact' : ''}${onConfigure ? ' bot-companion-header-avatar' : ''}${attentive && !isFloating ? ' bot-companion-attentive' : ''}`}
    style={{ '--ds-avatar-bubble': bubbleColor.color, '--ds-avatar-bubble-ink': bubbleColor.ink } as CSSProperties}
    onPointerEnter={event => { if (event.pointerType !== 'touch') setAttentive(true) }}
    onPointerLeave={() => setAttentive(false)}
    onFocus={() => setAttentive(true)}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setAttentive(false) }}>
    <div ref={bubble} className={`bot-companion-bubble${isFloating ? ' bot-companion-bubble-docked' : ''}`}>
      <button ref={trigger} type="button" className="bot-companion-trigger" aria-label={onConfigure ? tl('Ingrandisci la mascotte') : label}
        title={tl('Ingrandisci la mascotte')} aria-expanded={isFloating} disabled={isFloating} onClick={expand} />
    </div>
    {!isFloating && onVoice && <div className="bot-companion-hover-pill bot-companion-pill ds-popover" role="toolbar" aria-label={tl('Controlli della mascotte')}>
      <IconButton type="button" size="sm" tone="neutral" surface="solid" className="bot-voice-control bot-voice-mic-ready"
        aria-label={voiceLabel} title={voiceLabel} disabled={voiceDisabled} tabIndex={attentive ? 0 : -1} onClick={onVoice}><Phone /></IconButton>
    </div>}
    {createPortal(<BotAvatar appearance={appearance} pose={pose} activity={activity} cue={voiceActive ? (voice?.turn === 'recording' ? null : voice?.cue) : attentionPose ? null : cue} analyser={voiceActive ? voice?.analyser : null} lipSync={lipSync} autoFace paused={transitioning || (!voiceActive && paused)} compact className="bot-companion-floating-avatar h-full w-full" />, avatarHost)}
    {floating && (visible || voiceActive) && createPortal(
      <motion.div
        className="bot-companion-floating"
        role="group"
        aria-label={label}
        style={{ width: canvasSize.width, height: canvasSize.height, transformOrigin: 'top left' }}
        initial={reduced ? false : { x: floating.from.x, y: floating.from.y, scaleX: floating.from.width / canvasSize.width, scaleY: floating.from.height / canvasSize.height }}
        animate={{
          x: floating.bounds.x, y: floating.bounds.y,
          scaleX: floating.bounds.width / canvasSize.width, scaleY: floating.bounds.height / canvasSize.height,
        }}
        transition={dragging || reduced ? { duration: 0 } : { duration: .24, ease: [0.22, 1, 0.36, 1] }}
        onAnimationComplete={() => {
          setTransitioning(false)
          if (!floating?.returning) return
          setFloating(null)
          requestAnimationFrame(() => trigger.current?.focus())
        }}
        onKeyDown={event => {
          if (event.key !== 'Escape') return
          event.preventDefault()
          event.stopPropagation()
          if (!voiceActive) dock()
        }}
      >
        <div ref={floatingSlot} className="bot-companion-avatar-slot" />
        {floating && !floating.returning && <>
          <button type="button" className="bot-companion-drag" aria-label={tl('Sposta la mascotte con le frecce')} title={status}
            onPointerDown={event => {
              if (event.button !== 0 || drag.current) return
              setTransitioning(false)
              drag.current = { pointerId: event.pointerId, x: event.clientX - floating.bounds.x, y: event.clientY - floating.bounds.y }
              event.currentTarget.setPointerCapture(event.pointerId)
              setDragging(true)
            }}
            onPointerMove={event => {
              const current = drag.current
              if (current?.pointerId === event.pointerId) move(event.clientX - current.x, event.clientY - current.y)
            }}
            onLostPointerCapture={finishDrag} onPointerUp={finishDrag} onPointerCancel={finishDrag}
            onKeyDown={event => {
              const direction = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key]
              if (!direction) return
              event.preventDefault()
              move(floating.bounds.x + direction[0] * 16, floating.bounds.y + direction[1] * 16)
            }} />
          {pickingBubble && !voiceActive && <div className="bot-companion-swatches ds-popover">
            <div className="bot-companion-swatch-row" role="radiogroup" aria-label={tl('Sfondo della bolla')}>
              {AVATAR_BUBBLES.map(option => <button key={option.id} type="button" role="radio" aria-checked={option.id === bubbleColor.id}
                className="bot-companion-swatch" style={{ background: option.color }} title={tl(option.label)} aria-label={tl(option.label)}
                onClick={() => setAvatarBubble(option.id)} />)}
            </div>
            <button type="button" className="bot-companion-more-colors" aria-expanded={moreColors}
              onClick={() => setMoreColors(value => !value)}>{tl(moreColors ? 'Meno colori' : 'Altri colori')}</button>
            {moreColors && <div className="bot-companion-color-grid" role="radiogroup" aria-label={tl('Altri colori')}>
              {AVATAR_BUBBLE_GRID.flat().map(color => <button key={color} type="button" role="radio" aria-checked={color === bubbleColor.id}
                className="bot-companion-grid-cell" style={{ background: color }} title={color} aria-label={color}
                onClick={() => setAvatarBubble(color)} />)}
            </div>}
          </div>}
          {voiceActive && <div className="bot-voice-status" role="status" aria-live="polite">{voice?.status || tl('Connessione in corso…')}</div>}
          {/* Every control follows the detached avatar. */}
          <div data-tour="call-controls" className="bot-companion-pill bot-companion-pill-open ds-popover" role="toolbar" aria-label={tl('Controlli della mascotte')}>
            <div className="bot-companion-pill-actions">
              {voiceActive ? <>
                <IconButton type="button" size="sm" tone="neutral" surface="solid"
                  className={`bot-voice-control bot-voice-mic ${voice?.turn === 'responding' && (voice.progress === 'speaking' || voice.progress === null) ? 'bot-voice-mic-speaking' : 'bot-voice-mic-ready'}`}
                  disabled={!voice || voice.phase !== 'live'}
                  aria-label={micLabel} title={micLabel} onClick={() => voice?.toggleTalk()}>
                  {voice?.micMuted ? <MicOff /> : voice?.micMuted == null && voice?.turn === 'recording' ? <Square /> : <Mic />}
                </IconButton>
                {voice?.audioBlocked && <IconButton type="button" size="sm" tone="neutral" surface="ghost" aria-label={tl('Attiva audio')} title={tl('Attiva audio')} onClick={voice.unlockAudio}><Play /></IconButton>}
                <IconButton type="button" size="sm" tone="neutral" surface="solid" data-tour="call-hangup" className="bot-voice-control bot-voice-hangup" aria-label={tl('Termina chiamata')} title={tl('Termina chiamata')} onClick={() => voice?.end()}><PhoneOff /></IconButton>
              </> : <>
              {onVoice && <IconButton type="button" size="sm" tone="neutral" surface="solid" className="bot-voice-control bot-voice-mic-ready" aria-label={voiceLabel} title={voiceLabel}
                disabled={voiceDisabled} onClick={onVoice}><Phone /></IconButton>}
              <IconButton type="button" size="sm" tone="neutral" surface={pickingBubble ? 'soft' : 'ghost'}
                title={tl('Sfondo della bolla')} aria-label={tl('Sfondo della bolla')} aria-expanded={pickingBubble}
                onClick={() => setPickingBubble(value => !value)}><Palette /></IconButton>
              {!reduced && <IconButton type="button" size="sm" tone="neutral" surface="ghost"
                title={tl(paused ? 'Riprendi animazioni' : 'Metti in pausa le animazioni')}
                aria-label={tl(paused ? 'Riprendi animazioni' : 'Metti in pausa le animazioni')} onClick={() => setPaused(value => !value)}>
                {paused ? <Play /> : <Pause />}
              </IconButton>}
              <IconButton autoFocus type="button" size="sm" tone="neutral" surface="ghost" title={tl('Riporta la mascotte nella bolla')}
                aria-label={tl('Riporta la mascotte nella bolla')} onClick={dock}><X /></IconButton>
              </>}
            </div>
          </div>
        </>}
      </motion.div>, bubble.current?.closest('[data-app-overlay-root]') ?? document.body)}
  </div>
})
