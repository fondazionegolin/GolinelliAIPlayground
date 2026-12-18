import { useMemo, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import { Layout, MessageCircle, Plus, Trash2 } from '@/components/icons'
import { SidebarCollapseButton, SidebarRail } from '@/components/SidebarRail'
import { Button, Card, IconButton } from '@/design'
import { tl } from '@/i18n/tl'

export interface ConversationHistoryItem {
  id: string
  title: string
  lastActivityAt: Date
  label: { name: string; icon?: ReactNode; color?: string }
  selected?: boolean
  hasDocument?: boolean
  onOpen?: () => void
  onDelete?: () => void
}

const MIN_WIDTH = 240
const MAX_WIDTH = 520
const DEFAULT_WIDTH = 300
const clampWidth = (width: number) => Math.round(Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, width)))

export function ConversationHistoryList({ items, locale, className = '' }: {
  items: ConversationHistoryItem[]
  locale: string
  className?: string
}) {
  const date = useMemo(() => new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short' }), [locale])
  const time = useMemo(() => new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' }), [locale])
  return (
    <div className={`ds-board-col min-h-0 flex-1 space-y-2.5 overflow-y-auto rounded-2xl bg-[var(--ds-well-tile)] p-2.5 ${className}`}>
      {items.length === 0 && <p className="px-3 py-3 text-center text-xs leading-5 text-[var(--text-muted)]">{tl('Nessuna conversazione.')}</p>}
      {items.map(({ id, title, selected, hasDocument, label, lastActivityAt, onOpen, onDelete }) => (
        <Card key={id} className="ds-board-card group relative transition-colors" style={selected ? { backgroundColor: 'var(--ds-selected)' } : undefined}>
          <button type="button" onClick={onOpen} disabled={!onOpen} aria-current={selected || undefined}
            className="block w-full rounded-[inherit] px-3.5 py-3 text-left focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 disabled:opacity-60">
            <span className={`flex items-start gap-1 text-[13px] font-semibold leading-snug text-[var(--text-primary)] ${onDelete ? 'pr-7' : ''}`}>
              <span className="line-clamp-2 min-w-0 break-words" title={title}>{title}</span>
              {hasDocument && <Layout className="mt-0.5 h-3 w-3 shrink-0 text-[var(--logo-pink)]" />}
            </span>
            <span className="mt-2.5 flex min-w-0 items-center justify-between gap-2 text-[11px] leading-4 text-[var(--text-secondary)]">
              <span className="inline-flex min-w-0 items-center gap-1 rounded-full bg-[var(--ds-well-tile)] px-2 py-0.5 font-semibold"
                style={label.color ? { backgroundColor: `color-mix(in srgb, ${label.color} 15%, transparent)`, color: label.color } : undefined} title={label.name}>
                {label.icon && <span className="shrink-0 [&_svg]:h-2.5 [&_svg]:w-2.5">{label.icon}</span>}
                <span className="truncate">{label.name}</span>
              </span>
              {Number.isFinite(lastActivityAt.getTime()) && (
                <time className="shrink-0 whitespace-nowrap tabular-nums" dateTime={lastActivityAt.toISOString()}>
                  {date.format(lastActivityAt)}
                  {' · '}
                  {time.format(lastActivityAt)}
                </time>
              )}
            </span>
          </button>
          {onDelete && (
            <IconButton type="button" size="sm" surface="ghost" tone="danger" onClick={onDelete} aria-label={tl('Elimina {0}', title)}
              className="absolute right-1 top-1 transition-opacity focus-visible:opacity-100 group-hover:opacity-100 [@media(hover:hover)]:opacity-0">
              <Trash2 />
            </IconButton>
          )}
        </Card>
      ))}
    </div>
  )
}

export function NewConversationButton({ onClick, label = tl('Nuova chat') }: { onClick: () => void; label?: string }) {
  return <Button type="button" tone="accent" surface="solid" density="compact" onClick={onClick} className="w-full justify-center"><Plus className="h-3.5 w-3.5" />{label}</Button>
}

export function ConversationHistorySidebar({ title, subtitle, items, locale, collapsed, onCollapse, widthStorageKey,
  onCreate, createLabel = tl('Nuova chat'), actions, listAction }: {
  title: string
  subtitle?: string
  items: ConversationHistoryItem[]
  locale: string
  collapsed: boolean
  onCollapse: (collapsed: boolean) => void
  widthStorageKey: string
  onCreate: () => void
  createLabel?: string
  actions?: ReactNode
  listAction?: ReactNode
}) {
  const [width, setWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem(widthStorageKey))
      if (Number.isFinite(saved) && saved >= MIN_WIDTH) return clampWidth(saved)
    } catch { /* storage unavailable */ }
    return DEFAULT_WIDTH
  })
  const drag = useRef<{ startX: number; width: number } | null>(null)
  const [resizing, setResizing] = useState(false)
  const commitWidth = (value: number) => {
    const next = clampWidth(value)
    setWidth(next)
    try { localStorage.setItem(widthStorageKey, String(next)) } catch { /* storage unavailable */ }
  }
  const finishResize = (event: PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return
    if (event.type === 'pointerup') commitWidth(drag.current.width + event.clientX - drag.current.startX)
    else commitWidth(width)
    drag.current = null
    setResizing(false)
  }

  return (
    <aside aria-label={tl('Cronologia chat')} className={`ds-frame-sidebar relative hidden min-h-0 shrink-0 flex-col overflow-hidden md:flex ${resizing ? '' : 'transition-[width] duration-300'}`}
      style={{ width: collapsed ? 64 : width }}>
      {collapsed ? (
        <SidebarRail bare expandLabel={tl('Espandi conversazioni')} onExpand={() => onCollapse(false)} onCreate={onCreate} createLabel={createLabel}
          items={items.flatMap(item => item.onOpen ? [{ id: item.id, title: item.title, selected: item.selected,
            icon: item.label.icon ? <span style={{ color: item.label.color }}>{item.label.icon}</span> : <MessageCircle className="h-4 w-4" />, onClick: item.onOpen }] : [])} />
      ) : (
        <>
          <div role="separator" aria-orientation="vertical" aria-label={tl('Ridimensiona conversazioni')} aria-valuemin={MIN_WIDTH}
            aria-valuemax={MAX_WIDTH} aria-valuenow={width} tabIndex={0} title={tl('Trascina per allargare o stringere')}
            onPointerDown={(event) => {
              if (event.button !== 0 || !event.isPrimary) return
              event.preventDefault()
              event.currentTarget.setPointerCapture(event.pointerId)
              drag.current = { startX: event.clientX, width }
              setResizing(true)
            }}
            onPointerMove={(event) => {
              if (drag.current && event.currentTarget.hasPointerCapture(event.pointerId)) setWidth(clampWidth(drag.current.width + event.clientX - drag.current.startX))
            }}
            onPointerUp={finishResize} onPointerCancel={finishResize} onLostPointerCapture={finishResize}
            onKeyDown={(event) => {
              if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
              event.preventDefault()
              commitWidth(width + (event.key === 'ArrowLeft' ? -16 : 16))
            }}
            onDoubleClick={() => commitWidth(DEFAULT_WIDTH)}
            className="group absolute inset-y-0 right-0 z-20 flex w-2 touch-none cursor-col-resize justify-center outline-none">
            <span className={`my-auto h-12 w-1 rounded-full transition-colors ${resizing ? 'bg-[var(--text-secondary)]' : 'bg-transparent group-hover:bg-[var(--text-muted)] group-focus-visible:bg-[var(--text-secondary)]'}`} />
          </div>
          <div className="flex shrink-0 items-center gap-3 px-5 py-4 shadow-[var(--ds-shadow-1)]">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--logo-violet-10)]">
              <MessageCircle className="h-[18px] w-[18px] text-[var(--logo-violet)]" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold leading-tight text-[var(--text-primary)]">{title}</p>
              {subtitle && <p className="mt-0.5 truncate text-[11px] text-[var(--text-muted)]">{subtitle}</p>}
            </div>
            <SidebarCollapseButton onClick={() => onCollapse(true)} label={tl('Comprimi conversazioni')} />
          </div>
          <div className="shrink-0 space-y-2 px-4 pt-4"><NewConversationButton label={createLabel} onClick={onCreate} />{actions}</div>
          <div className="flex shrink-0 items-center justify-between px-5 pb-2 pt-5 text-[11px] font-semibold text-[var(--text-muted)]">
            <span>{tl('Conversazioni')}</span>
            <span className="flex items-center gap-1.5"><span aria-live="polite">{items.length}</span>{listAction}</span>
          </div>
          <ConversationHistoryList className="mx-3 mb-3" items={items} locale={locale} />
        </>
      )}
    </aside>
  )
}
