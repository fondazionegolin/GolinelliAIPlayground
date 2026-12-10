import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { motion } from 'framer-motion'
import { IconButton } from '@/design'
import { MoreHorizontal, Pause, Phone, Play, Settings, X } from '@/components/icons'
import { tl } from '@/i18n/tl'
import type { BotAvatarStyle } from '@/lib/botAvatar'
import { BotAvatar } from './BotAvatar'
import { AVATAR_ACTIVITIES, type AvatarActivity } from './botAvatarMotion'
import type { AvatarCue } from './avatarDirector'
import type { MouthShape } from '@/lib/lipSync'
import './bot-companion.css'

const captions: Record<AvatarActivity, string> = {
  coffee: 'Sta preparando un caffè',
  dance: 'Sta ballando',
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

export function BotCompanion({ name, appearance, working, speaking = false, cue = null, onVoice, onConfigure, voiceDisabled, inquiry, compact = false }: {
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
}) {
  const [floating, setFloating] = useState<{ from: Bounds; bounds: Bounds; returning: boolean } | null>(null)
  const [dragging, setDragging] = useState(false)
  const [paused, setPaused] = useState(false)
  const [reduced, setReduced] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  const [step, setStep] = useState(0)
  const [visible, setVisible] = useState(true)
  const [pillOpen, setPillOpen] = useState(false)
  const bubble = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const drag = useRef<{ pointerId: number; x: number; y: number } | null>(null)

  useEffect(() => {
    const preference = window.matchMedia('(prefers-reduced-motion: reduce)')
    const sync = () => setReduced(preference.matches)
    preference.addEventListener('change', sync)
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting))
    if (bubble.current) observer.observe(bubble.current)
    return () => { observer.disconnect(); preference.removeEventListener('change', sync) }
  }, [])

  useEffect(() => {
    if (paused || reduced || working || !visible) return
    const timer = window.setInterval(() => {
      if (!document.hidden) setStep(current => (current + 1) % AVATAR_ACTIVITIES.length)
    }, 6800)
    return () => window.clearInterval(timer)
  }, [paused, reduced, working, visible])

  useEffect(() => {
    const onResize = () => setFloating(current => current && !current.returning
      ? { ...current, bounds: keepOnPage(current.bounds) } : current)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  const activity = paused || reduced || speaking ? null : working ? 'computer' : AVATAR_ACTIVITIES[step]
  const lipSync = speaking && !paused ? babble : null
  const pose = speaking ? 'speaking' : working ? 'thinking' : 'idle'
  const label = tl('Mascotte di {0}', name)
  const voiceLabel = tl(inquiry ? 'Avvia intervista vocale' : 'Avvia Voce live')
  const status = tl(speaking ? 'Sta rispondendo' : working ? 'Prepara la risposta' : activity ? captions[activity] : 'Pronto a conversare')
  const isFloating = Boolean(floating && visible)

  function expand() {
    const rect = bubble.current?.getBoundingClientRect()
    if (!rect) return
    const from = { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
    const height = Math.min(compact ? 245 : 324, window.innerHeight * .55)
    const width = Math.min(height * .85, window.innerWidth - viewportMargin * 2)
    setFloating({ from, bounds: keepOnPage({ x: from.x, y: rect.bottom + 12, width, height }), returning: false })
  }

  function dock() {
    const rect = bubble.current?.getBoundingClientRect()
    if (!rect || reduced) {
      setFloating(null)
      requestAnimationFrame(() => trigger.current?.focus())
      return
    }
    drag.current = null
    setDragging(false)
    setFloating(current => current && { ...current, bounds: rect, returning: true })
  }

  function move(x: number, y: number) {
    setFloating(current => current && !current.returning
      ? { ...current, bounds: keepOnPage({ ...current.bounds, x, y }) } : current)
  }

  function finishDrag(event: PointerEvent<HTMLButtonElement>) {
    if (drag.current?.pointerId !== event.pointerId) return
    drag.current = null
    setDragging(false)
  }

  const voiceButton = (className?: string) => onVoice && <IconButton type="button" size="sm" tone="neutral" surface="solid"
    className={className} aria-label={voiceLabel} title={voiceLabel} disabled={voiceDisabled} onClick={onVoice}><Phone /></IconButton>

  return <div className={`bot-companion${compact ? ' bot-companion-compact' : ''}${onConfigure ? ' bot-companion-header-avatar' : ''}`}>
    <div ref={bubble} className={`bot-companion-bubble${isFloating ? ' bot-companion-bubble-docked' : ''}`}>
      {!isFloating && <BotAvatar appearance={appearance} pose={pose} activity={activity} cue={cue} lipSync={lipSync} autoFace bust={!!onConfigure} paused={paused} compact className="h-full w-full" />}
      <button ref={trigger} type="button" className="bot-companion-trigger" aria-label={onConfigure ? tl('Ingrandisci la mascotte') : label}
        title={tl('Ingrandisci la mascotte')} aria-expanded={isFloating} disabled={isFloating} onClick={expand} />
    </div>
    {onConfigure ? (
      <div className="bot-companion-header-actions" style={isFloating ? { visibility: 'hidden' } : undefined}>
        <IconButton type="button" size="sm" tone="neutral" surface="solid" aria-label={tl('Personalizza assistente')}
          title={tl('Personalizza assistente')} aria-haspopup="dialog" onClick={() => {
            drag.current = null
            setDragging(false)
            setFloating(null)
            onConfigure()
          }}><Settings /></IconButton>
        {voiceButton()}
      </div>
    ) : !isFloating && voiceButton('bot-companion-phone')}
    {floating && visible && createPortal(
      <motion.div
        className="bot-companion-floating"
        role="group"
        aria-label={label}
        initial={reduced ? false : floating.from}
        animate={{
          x: floating.bounds.x, y: floating.bounds.y,
          width: floating.bounds.width, height: floating.bounds.height,
        }}
        transition={dragging || reduced ? { duration: 0 } : { type: 'spring', stiffness: 350, damping: 32 }}
        onAnimationComplete={() => {
          if (!floating.returning) return
          setFloating(null)
          requestAnimationFrame(() => trigger.current?.focus())
        }}
        onKeyDown={event => {
          if (event.key !== 'Escape') return
          event.preventDefault()
          event.stopPropagation()
          dock()
        }}
      >
        <BotAvatar appearance={appearance} pose={pose} activity={activity} cue={cue} lipSync={lipSync} autoFace paused={paused} compact className="bot-companion-floating-avatar h-full w-full" />
        {!floating.returning && <>
          <button type="button" className="bot-companion-drag" aria-label={tl('Sposta la mascotte con le frecce')} title={status}
            onPointerDown={event => {
              if (event.button !== 0 || drag.current) return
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
          {/* Every control follows the detached avatar: a pill under it that opens on hover, keyboard focus or tap. */}
          <div className={`bot-companion-pill ds-popover${pillOpen ? ' bot-companion-pill-open' : ''}`} role="toolbar" aria-label={tl('Controlli della mascotte')}
            onMouseLeave={() => setPillOpen(false)}>
            <IconButton type="button" size="sm" tone="neutral" surface="ghost" className="bot-companion-pill-toggle"
              aria-label={tl('Mostra i controlli')} title={tl('Controlli')} aria-expanded={pillOpen} onClick={() => setPillOpen(open => !open)}>
              <MoreHorizontal />
            </IconButton>
            <div className="bot-companion-pill-actions">
              {onConfigure && <IconButton type="button" size="sm" tone="neutral" surface="ghost" aria-label={tl('Personalizza assistente')}
                title={tl('Personalizza assistente')} aria-haspopup="dialog" onClick={() => {
                  drag.current = null
                  setDragging(false)
                  setFloating(null)
                  onConfigure()
                }}><Settings /></IconButton>}
              {onVoice && <IconButton type="button" size="sm" tone="neutral" surface="ghost" aria-label={voiceLabel} title={voiceLabel}
                disabled={voiceDisabled} onClick={onVoice}><Phone /></IconButton>}
              {!reduced && <IconButton type="button" size="sm" tone="neutral" surface="ghost"
                title={tl(paused ? 'Riprendi animazioni' : 'Metti in pausa le animazioni')}
                aria-label={tl(paused ? 'Riprendi animazioni' : 'Metti in pausa le animazioni')} onClick={() => setPaused(value => !value)}>
                {paused ? <Play /> : <Pause />}
              </IconButton>}
              <IconButton autoFocus type="button" size="sm" tone="neutral" surface="ghost" title={tl('Riporta la mascotte nella bolla')}
                aria-label={tl('Riporta la mascotte nella bolla')} onClick={dock}><X /></IconButton>
            </div>
          </div>
        </>}
      </motion.div>, document.body)}
  </div>
}
