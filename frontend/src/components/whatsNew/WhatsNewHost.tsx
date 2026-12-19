import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useLocation, useNavigate } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Minus, Play, Sparkles, X } from '@/components/icons'
import { Button, Card, Dialog, DialogContent, DialogDescription, DialogTitle } from '@/design'
import { tl } from '@/i18n/tl'
import {
  TOUR_ACTION_EVENT, START_TOUR_EVENT, fetchPendingRelease, loadTourProgress, markReleaseSeen, onRoute,
  postponeForThisSession, postponedThisSession, resolveStepRoute, saveTourProgress, tourSectionsOf,
  type ChangelogRelease, type GuideStep, type TourAction, type TourSection,
} from '@/lib/whatsNewTour'

const PENDING_KEY = ['whats-new-pending']

interface TourState {
  release: ChangelogRelease
  sections: TourSection[]
  section: number
  step: number
  /** Card shrunk to a pill, so the teacher sees the whole page. */
  minimized: boolean
}

const sendAction = (action: TourAction) => window.dispatchEvent(new CustomEvent(TOUR_ACTION_EVENT, { detail: action }))

/**
 * Teacher «Novità»: at the first login after a release a welcome screen lists the guided sections; each section
 * opens the real page and walks the teacher through it, waiting for them to do each step. Seen once per teacher.
 */
export default function WhatsNewHost() {
  const queryClient = useQueryClient()
  const { data: pending } = useQuery({
    queryKey: PENDING_KEY,
    queryFn: fetchPendingRelease,
    staleTime: Infinity,
    retry: false,
    refetchOnWindowFocus: false,
  })
  const [welcome, setWelcome] = useState<ChangelogRelease | null>(null)
  const [tour, setTour] = useState<TourState | null>(() => {
    const saved = loadTourProgress()
    const sections = tourSectionsOf(saved?.release)
    return saved && sections[saved.section]?.steps[saved.step]
      ? { release: saved.release, sections, section: saved.section, step: saved.step, minimized: false }
      : null
  })

  useEffect(() => {
    if (pending && !tour && !postponedThisSession(pending.id)) setWelcome(pending)
    // Only when the pending release arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending])

  useEffect(() => {
    saveTourProgress(tour ? { release: tour.release, section: tour.section, step: tour.step } : null)
  }, [tour])

  const dismiss = useCallback((release: ChangelogRelease) => {
    void markReleaseSeen(release.id).catch(() => undefined)
    if (pending?.id === release.id) queryClient.setQueryData(PENDING_KEY, null)
  }, [pending?.id, queryClient])

  const start = useCallback((release: ChangelogRelease, section = 0) => {
    const sections = tourSectionsOf(release)
    setWelcome(null)
    if (!sections.length) { dismiss(release); return }
    setTour({ release, sections, section: Math.min(section, sections.length - 1), step: 0, minimized: false })
  }, [dismiss])

  // The changelog opened from the navbar replays the tour of a release.
  useEffect(() => {
    const onStart = (event: Event) => {
      const release = (event as CustomEvent<ChangelogRelease>).detail
      if (release) start(release)
    }
    window.addEventListener(START_TOUR_EVENT, onStart)
    return () => window.removeEventListener(START_TOUR_EVENT, onStart)
  }, [start])

  const end = useCallback(() => {
    setTour(current => {
      if (current) dismiss(current.release)
      return null
    })
  }, [dismiss])

  const advance = useCallback(() => {
    setTour(current => {
      if (!current) return current
      const steps = current.sections[current.section].steps
      if (current.step + 1 < steps.length) return { ...current, step: current.step + 1, minimized: false }
      if (current.section + 1 < current.sections.length) return { ...current, section: current.section + 1, step: 0, minimized: false }
      dismiss(current.release)
      return null
    })
  }, [dismiss])

  const skipSection = useCallback(() => {
    setTour(current => {
      if (!current) return current
      if (current.section + 1 < current.sections.length) return { ...current, section: current.section + 1, step: 0, minimized: false }
      dismiss(current.release)
      return null
    })
  }, [dismiss])

  return (
    <>
      {welcome && (
        <WelcomeDialog
          release={welcome}
          onStart={section => start(welcome, section)}
          onLater={() => { postponeForThisSession(welcome.id); setWelcome(null) }}
          onNever={() => { dismiss(welcome); setWelcome(null) }}
        />
      )}
      {tour && (
        <TourOverlay
          tour={tour}
          onAdvance={advance}
          onSkipSection={skipSection}
          onMinimize={minimized => setTour(current => current && { ...current, minimized })}
          onEnd={end}
        />
      )}
    </>
  )
}

const CATEGORY_LABEL: Record<string, string> = {
  new: 'Nuovo',
  improved: 'Migliorato',
  fixed: 'Corretto',
}

/** Same look as the support chat history: a recessed well of flat cards, one per guided section. */
function WelcomeDialog({ release, onStart, onLater, onNever }: {
  release: ChangelogRelease
  onStart: (section: number) => void
  onLater: () => void
  onNever: () => void
}) {
  const sections = tourSectionsOf(release)
  // Releases written without guided sections still announce their news: list them instead of an empty tour.
  const guided = sections.length > 0
  return (
    <Dialog open onOpenChange={open => { if (!open) onLater() }}>
      <DialogContent size="md" className="!gap-0 !p-0 overflow-hidden" showClose={false}>
        <div className="flex items-center gap-3 px-5 pb-1 pt-5">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-[var(--ds-well-tile)] text-[var(--text-primary)]">
            <Sparkles className="h-5 w-5" />
          </span>
          <div className="min-w-0 flex-1">
            <DialogTitle className="!text-sm !leading-tight">{release.title}</DialogTitle>
            <DialogDescription className="mt-0.5 !text-[11px] !leading-4">{tl("Novità della piattaforma")}</DialogDescription>
          </div>
          <Button type="button" tone="neutral" surface="ghost" density="icon" aria-label={tl("Più tardi")} title={tl("Più tardi")} onClick={onLater}><X /></Button>
        </div>

        {release.summary && <p className="px-5 pt-2 text-[13px] leading-5 text-[var(--text-secondary)]">{release.summary}</p>}

        {guided && <div className="px-4 pt-4">
          <button type="button" onClick={() => onStart(0)}
            className="flex min-h-[var(--selection-height)] w-full items-center justify-center gap-2 rounded-[var(--selection-radius)] border-0 bg-[image:var(--selection-active-bg)] px-3 text-xs font-semibold text-[var(--selection-active-text)] shadow-[var(--selection-shadow)] transition-colors hover:bg-[var(--ds-control-hover)] disabled:opacity-50">
            <Play className="h-3.5 w-3.5" /> {tl("Inizia il tour guidato")}
          </button>
        </div>}

        <div className="flex items-center justify-between px-5 pb-2 pt-5">
          <span className="text-[11px] font-semibold text-[var(--text-muted)]">{guided ? tl("Sezioni") : tl("Novità")}</span>
          <span className="text-[11px] font-semibold text-[var(--text-muted)]">{guided ? sections.length : release.items.length}</span>
        </div>

        <div className="ds-board-col mx-3 max-h-[50vh] space-y-2.5 overflow-y-auto rounded-2xl bg-[var(--ds-well-tile)] p-2.5">
          {!guided && release.items.map((item, index) => (
            <Card key={`${item.title}-${index}`} className="ds-board-card px-3.5 py-3">
              <span className="line-clamp-2 text-[13px] font-semibold leading-snug text-[var(--text-primary)]">{item.title}</span>
              <span className="mt-1 block text-[11px] leading-4 text-[var(--text-secondary)]">{item.description}</span>
              <span className="mt-2.5 inline-flex rounded-full bg-[var(--ds-well-tile)] px-2 py-0.5 text-[11px] font-semibold leading-4 text-[var(--text-secondary)]">
                {tl(CATEGORY_LABEL[item.category] ?? CATEGORY_LABEL.improved)}
              </span>
            </Card>
          ))}
          {sections.map((section, index) => (
            <Card key={section.key} className="ds-board-card group relative transition-colors">
              <button type="button" onClick={() => onStart(index)}
                className="block w-full rounded-[inherit] px-3.5 py-3 text-left focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2">
                <span className="line-clamp-2 text-[13px] font-semibold leading-snug text-[var(--text-primary)]">{section.title}</span>
                <span className="mt-1 line-clamp-2 block text-[11px] leading-4 text-[var(--text-secondary)]">{section.description}</span>
                <span className="mt-2.5 flex min-w-0 items-center justify-between gap-2 text-[11px] leading-4 text-[var(--text-secondary)]">
                  <span className="shrink-0 rounded-full bg-[var(--ds-well-tile)] px-2 py-0.5 font-semibold">
                    {tl("Guidato · {0} passi", section.steps.length)}
                  </span>
                  <span className="shrink-0 font-semibold opacity-0 transition-opacity group-hover:opacity-100">{tl("Inizia da qui")}</span>
                </span>
              </button>
            </Card>
          ))}
        </div>

        <div className="flex items-center justify-between gap-2 px-4 py-3">
          <Button type="button" tone="neutral" surface="ghost" density="compact" onClick={onNever}>{tl("Non mostrare più")}</Button>
          {guided
            ? <Button type="button" tone="neutral" surface="ghost" density="compact" onClick={onLater}>{tl("Più tardi")}</Button>
            : <Button type="button" tone="accent" surface="solid" density="compact" onClick={onNever}>{tl("Ho capito")}</Button>}
        </div>
      </DialogContent>
    </Dialog>
  )
}

interface Rect { top: number; left: number; width: number; height: number }

const POLL_MS = 180
const MISSING_AFTER_MS = 6000
const HOLE_PAD = 8
const GAP = 16
const EDGE = 16

function visible(node: Element): boolean {
  const box = node.getBoundingClientRect()
  return box.width > 0 && box.height > 0 && getComputedStyle(node).visibility !== 'hidden'
}

function findVisible(keys: string[] = []): HTMLElement | null {
  for (const key of keys) {
    for (const node of Array.from(document.querySelectorAll<HTMLElement>(`[data-tour="${key}"]`))) {
      if (visible(node)) return node
    }
  }
  return null
}

const anyVisible = (keys: string[] = []) => findVisible(keys) !== null

function stepDone(step: GuideStep, pathname: string): boolean {
  const until = step.until
  if (!until) return false
  if (until.path && until.path.test(pathname)) return true
  if (until.appear?.length && anyVisible(until.appear)) return true
  if (until.gone?.length && !anyVisible(until.gone)) return true
  return false
}

/** Where the card goes: next to the highlight where it fits, else in the bottom-right corner. */
function placeCard(hole: Rect | null, size: { width: number; height: number }): React.CSSProperties {
  const vw = window.innerWidth
  const vh = window.innerHeight
  const clampX = (x: number) => Math.min(Math.max(EDGE, x), vw - size.width - EDGE)
  const clampY = (y: number) => Math.min(Math.max(EDGE, y), vh - size.height - EDGE)
  if (!hole) return { top: clampY(vh / 2 - size.height / 2), left: clampX(vw / 2 - size.width / 2) }
  const centerX = clampX(hole.left + hole.width / 2 - size.width / 2)
  const centerY = clampY(hole.top + hole.height / 2 - size.height / 2)
  const below = hole.top + hole.height + GAP
  if (below + size.height <= vh - EDGE) return { top: below, left: centerX }
  const above = hole.top - GAP - size.height
  if (above >= EDGE) return { top: above, left: centerX }
  const right = hole.left + hole.width + GAP
  if (right + size.width <= vw - EDGE) return { top: centerY, left: right }
  const left = hole.left - GAP - size.width
  if (left >= EDGE) return { top: centerY, left }
  return { top: vh - size.height - 24, left: vw - size.width - 24 }
}

function TourOverlay({ tour, onAdvance, onSkipSection, onMinimize, onEnd }: {
  tour: TourState
  onAdvance: () => void
  onSkipSection: () => void
  onMinimize: (minimized: boolean) => void
  onEnd: () => void
}) {
  const navigate = useNavigate()
  const location = useLocation()
  const section = tour.sections[tour.section]
  const step = section.steps[tour.step]
  const lastStep = tour.step === section.steps.length - 1
  const lastSection = tour.section === tour.sections.length - 1
  const [rect, setRect] = useState<Rect | null>(null)
  const [missing, setMissing] = useState(false)
  const cardRef = useRef<HTMLDivElement>(null)
  const [cardSize, setCardSize] = useState({ width: 380, height: 240 })
  const pathRef = useRef(location.pathname)
  pathRef.current = location.pathname

  // The tour lives in its own layer: clicks on it must not count as "outside" for the page's menus and dialogs.
  const layer = useMemo(() => {
    const node = document.createElement('div')
    node.setAttribute('data-whats-new-layer', '')
    return node
  }, [])
  useEffect(() => {
    document.body.appendChild(layer)
    const stop = (event: Event) => event.stopPropagation()
    const kinds = ['mousedown', 'pointerdown', 'touchstart', 'focusin'] as const
    kinds.forEach(kind => layer.addEventListener(kind, stop))
    return () => {
      kinds.forEach(kind => layer.removeEventListener(kind, stop))
      layer.remove()
    }
  }, [layer])

  // Entering a step: open its page and run its preparation once.
  useEffect(() => {
    const route = resolveStepRoute(step)
    if (route && !onRoute(route, location.pathname, location.search)) navigate(route)
    if (step.onEnter) {
      const action = step.onEnter
      window.setTimeout(() => sendAction(action), route ? 350 : 0)
    }
    // Only when the step changes: the teacher moves freely inside it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step])

  // Follow the highlighted control and move on when the teacher has done the step.
  useEffect(() => {
    setRect(null)
    setMissing(false)
    const startedAt = Date.now()
    let scrolled = false
    let done = false
    const timer = window.setInterval(() => {
      if (done) return
      if (stepDone(step, pathRef.current)) { done = true; onAdvance(); return }
      if (tour.minimized) return
      const node = findVisible(step.targets)
      if (!node) {
        setRect(null)
        if (Date.now() - startedAt > MISSING_AFTER_MS) setMissing(true)
        return
      }
      if (!scrolled) { node.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' }); scrolled = true }
      const box = node.getBoundingClientRect()
      setMissing(false)
      setRect(current => current && current.top === box.top && current.left === box.left && current.width === box.width && current.height === box.height
        ? current
        : { top: box.top, left: box.left, width: box.width, height: box.height })
    }, POLL_MS)
    return () => window.clearInterval(timer)
  }, [step, tour.minimized, onAdvance])

  useLayoutEffect(() => {
    const card = cardRef.current
    if (card && (card.offsetWidth !== cardSize.width || card.offsetHeight !== cardSize.height)) {
      setCardSize({ width: card.offsetWidth, height: card.offsetHeight })
    }
  })

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' && !tour.minimized) onMinimize(true) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [tour.minimized, onMinimize])

  const sectionLabel = `${tl("Sezione")} ${tour.section + 1} ${tl("di")} ${tour.sections.length}`

  if (tour.minimized) {
    return createPortal(
      <div className="ds-popover fixed bottom-5 right-5 z-[150] flex items-center gap-2 !rounded-full py-1.5 pl-4 pr-1.5" role="status">
        <Sparkles className="h-4 w-4 text-[var(--text-secondary)]" />
        <span className="max-w-[260px] truncate text-xs font-semibold text-[var(--text-primary)]">{section.title} · {step.title}</span>
        <Button type="button" tone="accent" surface="solid" density="compact" onClick={() => onMinimize(false)}>{tl("Riprendi")}</Button>
        <Button type="button" tone="neutral" surface="ghost" density="icon" aria-label={tl("Chiudi il tour")} title={tl("Chiudi il tour")} onClick={onEnd}><X /></Button>
      </div>,
      layer,
    )
  }

  const hole = rect && { top: rect.top - HOLE_PAD, left: rect.left - HOLE_PAD, width: rect.width + HOLE_PAD * 2, height: rect.height + HOLE_PAD * 2 }
  const waiting = !!step.until
  const nextLabel = lastStep ? (lastSection ? tl("Fine") : tl("Prossima sezione")) : tl("Avanti")

  return createPortal(
    <div className="fixed inset-0 z-[150]" style={{ pointerEvents: 'none' }}>
      {hole ? (
        <div aria-hidden className="fixed rounded-2xl transition-all duration-300 ease-out motion-reduce:transition-none"
          style={{ ...hole, boxShadow: '0 0 0 3px rgba(255,255,255,0.92), 0 0 0 9999px rgba(10,12,16,0.5)' }} />
      ) : (
        <div aria-hidden className="fixed inset-0 bg-[rgba(10,12,16,0.35)]" />
      )}

      <div
        ref={cardRef}
        role="dialog"
        aria-label={`${section.title}: ${step.title}`}
        className="ds-popover fixed w-[min(380px,calc(100vw-32px))] p-4 transition-[top,left] duration-300 ease-out motion-reduce:transition-none"
        style={{ ...placeCard(hole, cardSize), pointerEvents: 'auto' }}
      >
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <p className="text-[11px] font-semibold text-[var(--text-muted)]">{sectionLabel} · {section.title}</p>
            <h2 className="mt-1 text-[15px] font-semibold leading-snug text-[var(--text-primary)]">{step.title}</h2>
          </div>
          <Button type="button" tone="neutral" surface="ghost" density="icon" aria-label={tl("Riduci")} title={tl("Riduci (Esc)")} onClick={() => onMinimize(true)}><Minus /></Button>
          <Button type="button" tone="neutral" surface="ghost" density="icon" aria-label={tl("Chiudi il tour")} title={tl("Chiudi il tour")} onClick={onEnd}><X /></Button>
        </div>

        <p className="mt-1.5 text-[13px] leading-5 text-[var(--text-secondary)]">{missing && step.missing ? step.missing : step.body}</p>

        <div className="mt-3 flex items-center gap-1" aria-hidden>
          {section.steps.map((_, index) => (
            <span key={index} className={`h-1.5 rounded-full transition-all ${index === tour.step ? 'w-5 bg-[var(--text-primary)]' : index < tour.step ? 'w-1.5 bg-[var(--text-primary)] opacity-60' : 'w-1.5 bg-[var(--text-secondary)] opacity-25'}`} />
          ))}
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          {waiting ? (
            <span className="inline-flex items-center gap-2 rounded-full bg-[var(--ds-well-tile)] px-2.5 py-1 text-[11px] font-semibold text-[var(--text-primary)]" role="status">
              <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-500 motion-reduce:animate-none" />
              {tl("Tocca a te")}
            </span>
          ) : (
            <Button type="button" tone="neutral" surface="ghost" density="compact" onClick={onSkipSection} className={lastStep ? 'invisible' : ''}>
              {tl("Salta la sezione")}
            </Button>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            {step.action && (
              <Button type="button" tone="accent" surface="soft" density="compact" onClick={() => sendAction(step.action!.event)}>{tl(step.action.label)}</Button>
            )}
            {waiting
              ? <Button type="button" tone="neutral" surface="ghost" density="compact" onClick={onAdvance}>{tl("Salta")}</Button>
              : <Button type="button" tone="accent" surface="solid" density="compact" onClick={onAdvance}>{nextLabel}</Button>}
          </div>
        </div>
      </div>
    </div>,
    layer,
  )
}
