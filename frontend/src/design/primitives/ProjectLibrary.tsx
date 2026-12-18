import * as React from 'react'
import { createPortal } from 'react-dom'

import { Button } from '@/design/primitives/Button'
import { SearchPill } from '@/design/primitives/SearchPill'
import { SectionHeading } from '@/design/primitives/SectionHeading'
import { FrameFullscreenToggle } from '@/design/primitives/FrameFullscreen'
import { SegmentedControl } from '@/design/primitives/SegmentedControl'
import { Loader2, MoreVertical, Plus } from '@/components/icons'
import { cn } from '@/lib/utils'
import { tl } from '@/i18n/tl'

/**
 * Project library landing (owner request 2026-12-02: «uniform to the 3D Lab»). Every area that lists the user's
 * projects (3D Lab, Smart canvas, Vibe Lab, ML Lab, Notebook, Video Studio, Dataflow, Board, Teacherbot…) is built
 * from these parts, never hand-rolled:
 * `LibraryPage` → `LibraryHeader` (section illustration + title + one-line subtitle, accent solid «Nuovo» on the right)
 * → optional `LibraryNotice` → `LibrarySearch` (pill, ≤ 20rem, count inside) → `LibrarySection` (sentence-case label)
 * → `LibraryGrid` (`.ds-well`) of `LibraryCard`s (16:9 preview, black pills top-left, «⋮» menu top-right on hover,
 * title + one grey meta line) or `LibraryEmpty`.
 */
export function LibraryPage({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <div className="h-full min-h-0 flex-1 overflow-y-auto">
      <div className={cn('mx-auto max-w-[1400px] px-5 py-7 md:px-8', className)}>{children}</div>
    </div>
  )
}

export function LibraryHeader({ section, title, subtitle, actions, onNew, newLabel = tl("Nuovo"), newDisabled, newBusy }: {
  /** Route key of the section illustration (`SectionHeading section`). */
  section: string
  title: React.ReactNode
  subtitle?: React.ReactNode
  /** Extra controls left of «Nuovo» (secondary buttons). */
  actions?: React.ReactNode
  onNew?: () => void
  newLabel?: React.ReactNode
  newDisabled?: boolean
  newBusy?: boolean
}) {
  return (
    <header className="mb-6 flex flex-wrap items-end gap-4">
      <div className="min-w-0 flex-1">
        <SectionHeading section={section} className="text-2xl font-semibold tracking-tight text-[var(--text-primary)]"
          subtitle={subtitle} subtitleClassName="mt-3 max-w-2xl text-sm text-[var(--text-secondary)]">
          {title}
        </SectionHeading>
      </div>
      <div className="flex flex-wrap items-center gap-2">
          {actions}
          <FrameFullscreenToggle />
          {onNew && (
            <Button type="button" data-tour="library-new" tone="accent" surface="solid" density="roomy" onClick={onNew} disabled={newDisabled || newBusy}>
              {newBusy ? <Loader2 className="animate-spin" /> : <Plus />} {newLabel}
            </Button>
          )}
      </div>
    </header>
  )
}

/** A one-line strip above the grid (guide, import, warnings): icon, text, one action. */
export function LibraryNotice({ icon, title, children, action, className }: { icon?: React.ReactNode; title?: React.ReactNode; children?: React.ReactNode; action?: React.ReactNode; className?: string }) {
  return (
    <div className={cn('ds-well-tile mb-5 flex flex-wrap items-center gap-3 rounded-2xl px-4 py-3', className)}>
      {icon && <span className="ds-accent-soft flex h-9 w-9 shrink-0 items-center justify-center rounded-xl [&_svg]:h-4 [&_svg]:w-4">{icon}</span>}
      <div className="min-w-0 flex-1 text-xs text-[var(--text-secondary)]">
        {title && <p className="text-sm font-semibold text-[var(--text-primary)]">{title}</p>}
        {children}
      </div>
      {action}
    </div>
  )
}

export function LibrarySearch({ value, onValueChange, placeholder = tl("Cerca progetti…"), count, children, className }: {
  value: string
  onValueChange: (value: string) => void
  placeholder?: string
  /** Shown inside the field (how many items match). */
  count?: number
  /** Filters next to the search (segmented control, selects…). */
  children?: React.ReactNode
  className?: string
}) {
  return (
    <div className={cn('mb-5 flex flex-wrap items-center gap-3', className)}>
      <SearchPill value={value} onValueChange={onValueChange} placeholder={placeholder} className="w-full sm:w-80"
        endAdornment={count !== undefined ? <span className="shrink-0 text-xs font-semibold tabular-nums text-[var(--text-secondary)]">{count}</span> : undefined} />
      {children}
    </div>
  )
}

export type LibraryScope = 'session' | 'mine'

/**
 * Teacher filter beside the search of areas whose projects live in a session (owner request 2026-12-09):
 * «Questa sessione» or «Tutti i miei» (everything the teacher made, in every class and session).
 */
export function LibraryScopeFilter({ value, onChange, sessionDisabled }: { value: LibraryScope; onChange: (value: LibraryScope) => void; sessionDisabled?: boolean }) {
  return (
    <SegmentedControl label={tl("Quali progetti mostrare")} value={value} onChange={onChange} options={[
      { value: 'session', label: tl("Questa sessione"), disabled: sessionDisabled, title: sessionDisabled ? tl("Seleziona una sessione dalla navbar") : undefined },
      { value: 'mine', label: tl("Tutti i miei") , title: tl("Tutti i progetti che hai creato, in ogni classe e sessione") },
    ]} />
  )
}

/** Group label above a grid: sentence case, secondary ink (never uppercase tracked). */
export function LibrarySection({ title, actions, children, className }: { title?: React.ReactNode; actions?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <section className={cn('mb-8', className)}>
      {(title || actions) && (
        <div className="mb-3 flex items-center gap-3">
          {title && <h2 className="min-w-0 flex-1 truncate text-sm font-semibold text-[var(--text-secondary)]">{title}</h2>}
          {actions}
        </div>
      )}
      {children}
    </section>
  )
}

export function LibraryGrid({ children, className }: { children: React.ReactNode; className?: string }) {
  return <div className={cn('ds-well grid gap-5 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4', className)}>{children}</div>
}

export function LibraryLoading() {
  return <div className="flex h-64 items-center justify-center"><Loader2 className="h-6 w-6 animate-spin text-[var(--app-accent)]" /></div>
}

/** Empty library (a big card that creates the first project) or «no match» for a search. */
export function LibraryEmpty({ icon, title, children, onClick, query }: { icon?: React.ReactNode; title: React.ReactNode; children?: React.ReactNode; onClick?: () => void; query?: string }) {
  if (query) return <p className="py-16 text-center text-sm text-[var(--text-secondary)]">{tl("Nessun risultato per “{0}”.", query)}</p>
  const body = (
    <>
      {icon && <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--ds-surface-muted)] text-[var(--app-accent)] [&_svg]:h-6 [&_svg]:w-6">{icon}</span>}
      <span className="text-lg font-semibold text-[var(--text-primary)]">{title}</span>
      {children && <span className="max-w-md text-sm text-[var(--text-secondary)]">{children}</span>}
    </>
  )
  return onClick
    ? <button type="button" onClick={onClick} className="ui-card ui-card-interactive flex w-full flex-col items-center gap-3 px-6 py-20 text-center">{body}</button>
    : <div className="ui-card flex w-full flex-col items-center gap-3 px-6 py-20 text-center">{body}</div>
}

/** Small black pill on a card preview (top-left stack): «Condiviso», «Bozza», «Invito»… */
export function LibraryPill({ icon, children, tone = 'dark' }: { icon?: React.ReactNode; children: React.ReactNode; tone?: 'dark' | 'accent' }) {
  return (
    <span className={cn('inline-flex max-w-full items-center gap-1 rounded-full px-2.5 py-1 text-[10px] font-semibold text-white [&_svg]:h-3 [&_svg]:w-3 [&_svg]:shrink-0',
      tone === 'accent' ? 'bg-[var(--app-accent)]' : 'bg-black/60')}>
      {icon}<span className="truncate">{children}</span>
    </span>
  )
}

export interface LibraryAction {
  label: string
  icon?: React.ReactNode
  onClick: () => void
  danger?: boolean
  disabled?: boolean
  /** Thin divider above this item (groups: open · share · manage · delete). */
  separator?: boolean
}

export function LibraryCard({ title, meta, onOpen, openLabel, image, preview, fit = 'cover', fallbackIcon, pills, actions, children, className }: {
  title: React.ReactNode
  /** One grey line under the title (count · date, owner…). */
  meta?: React.ReactNode
  onOpen: () => void
  openLabel?: string
  /** Preview image (screenshot/thumbnail). */
  image?: string | null
  /** Custom preview content when there is no image (drawn cover, icon…). */
  preview?: React.ReactNode
  /** `contain` for drawings that must not be cropped (boards, documents). */
  fit?: 'cover' | 'contain'
  fallbackIcon?: React.ReactNode
  pills?: React.ReactNode
  actions?: LibraryAction[]
  /** Extra content under the meta line (kept short). */
  children?: React.ReactNode
  className?: string
}) {
  const [menu, setMenu] = React.useState<{ x: number; y: number; up?: boolean } | null>(null)
  const items = (actions || []).filter(Boolean)
  return (
    <article className={cn('ui-card ui-card-interactive group relative overflow-hidden', className)}>
      <button type="button" onClick={onOpen} className="block w-full text-left" aria-label={openLabel}>
        <div className="relative aspect-video overflow-hidden bg-[var(--ds-surface-muted)]">
          {image
            ? <img src={image} alt="" loading="lazy" className={cn('h-full w-full transition duration-300 group-hover:scale-[1.03]', fit === 'contain' ? 'bg-white object-contain p-2' : 'object-cover')} />
            : preview ?? <div className="flex h-full w-full items-center justify-center text-[var(--text-secondary)] [&_svg]:h-10 [&_svg]:w-10 [&_svg]:opacity-40">{fallbackIcon}</div>}
          {pills && <div className="absolute left-3 top-3 flex max-w-[75%] flex-wrap gap-1.5">{pills}</div>}
        </div>
        <div className="px-4 pb-4 pt-3">
          <h2 className="truncate text-sm font-semibold text-[var(--text-primary)]">{title}</h2>
          {meta && <p className="mt-1 truncate text-[11px] text-[var(--text-secondary)]">{meta}</p>}
          {children}
        </div>
      </button>
      {items.length > 0 && (
        <button
          type="button"
          title={tl("Altre azioni")}
          aria-label={tl("Altre azioni")}
          aria-expanded={!!menu}
          onClick={(event) => {
            const r = event.currentTarget.getBoundingClientRect()
            // Long menus open upwards near the bottom of the window.
            const below = window.innerHeight - r.bottom
            setMenu(menu ? null : below < 320 && r.top > below ? { x: r.right, y: r.top - 6, up: true } : { x: r.right, y: r.bottom + 6 })
          }}
          className={cn('absolute right-2 top-2 flex h-8 w-8 items-center justify-center rounded-full bg-black/60 text-white transition hover:bg-black/80 focus:opacity-100 group-hover:opacity-100',
            menu ? 'opacity-100' : 'opacity-0 [@media(hover:none)]:opacity-100')}
        >
          <MoreVertical className="h-4 w-4" />
        </button>
      )}
      {menu && createPortal(
        <>
          <div className="fixed inset-0 z-[9990]" onMouseDown={() => setMenu(null)} />
          <div role="menu" className={cn('ds-popover fixed z-[9991] w-64 -translate-x-full overflow-y-auto rounded-xl p-1', menu.up && '-translate-y-full')}
            style={{ left: menu.x, top: menu.y, maxHeight: menu.up ? menu.y - 12 : window.innerHeight - menu.y - 12 }}
            onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); setMenu(null) } }}>
            {items.map((item) => (
              <React.Fragment key={item.label}>
              {item.separator && <div role="separator" className="mx-2 my-1 h-px bg-[var(--border-subtle)]" />}
              <button type="button" role="menuitem" disabled={item.disabled}
                onClick={() => { setMenu(null); item.onClick() }}
                className={cn('flex min-h-9 w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm font-medium hover:bg-[var(--ds-control-hover)] disabled:opacity-50 [&_svg]:h-4 [&_svg]:w-4',
                  item.danger ? 'text-[var(--ds-danger-ink,#e11d48)]' : 'text-[var(--text-primary)]')}>
                {item.icon}<span className="min-w-0 flex-1">{item.label}</span>
              </button>
              </React.Fragment>
            ))}
          </div>
        </>,
        document.body,
      )}
    </article>
  )
}
