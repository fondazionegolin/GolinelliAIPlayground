import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Button, IconButton } from '@/design'
import { ChevronDown, PanelRight } from '@/components/icons'
import { tl } from '@/i18n/tl'

export interface ModelTool {
  id: string
  label: string
  hint?: string
  icon: ReactNode
  run: () => void
  pressed?: boolean
  disabled?: boolean
  primitive?: number
}

export function ModelToolStrip({ tools, group, open, onToggle }: {
  tools: ModelTool[]
  group: string
  open: boolean
  onToggle: () => void
}) {
  const row = useRef<HTMLDivElement>(null)
  const more = useRef<HTMLDetailsElement>(null)
  const [visible, setVisible] = useState(Infinity)
  useLayoutEffect(() => {
    const strip = row.current
    if (!strip) return
    const buttons = Array.from(strip.querySelectorAll<HTMLElement>('[data-model-tool]'))
    const measure = () => {
      const right = strip.getBoundingClientRect().right
      const ends = buttons.map(b => b.getBoundingClientRect().right)
      setVisible(ends.every(x => x <= right) ? ends.length : ends.filter(x => x <= right - 90).length)
    }
    const observer = new ResizeObserver(measure)
    observer.observe(strip)
    buttons.forEach(b => observer.observe(b))
    measure()
    return () => observer.disconnect()
  }, [group, tools.length])
  const toolButton = (t: ModelTool, hidden = false) => (
    <Button key={t.id} data-model-tool={t.id} type="button" density="compact" surface="ghost"
      aria-pressed={t.pressed} title={t.hint ?? t.label} disabled={t.disabled}
      draggable={t.primitive != null}
      onDragStart={e => {
        if (t.primitive == null) return
        e.dataTransfer.setData('application/x-solid-primitive', String(t.primitive))
        e.dataTransfer.effectAllowed = 'copy'
      }}
      onDragEnd={() => { if (more.current) more.current.open = false }}
      onClick={() => { if (more.current) more.current.open = false; t.run() }}
      className={`h-14 min-w-[62px] shrink-0 flex-col gap-1 rounded-xl px-2 text-[11px] [&_svg]:h-5 [&_svg]:w-5 ${t.pressed ? 'ds-accent-selected' : ''} ${hidden ? 'invisible' : ''}`}>
      {t.icon}{t.label}
    </Button>
  )
  return (
    <div className="relative z-20 flex shrink-0 items-center gap-2 bg-[var(--ds-surface-raised)] px-3 pb-2 pt-1">
      <div ref={row} className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
        <div className={`flex shrink-0 gap-0.5 rounded-2xl p-1 ${visible >= 5 ? 'ds-well' : ''}`}>{tools.slice(0, 5).map((t, i) => toolButton(t, i >= visible))}</div>
        <div className="flex shrink-0 gap-0.5">{tools.slice(5).map((t, i) => toolButton(t, i + 5 >= visible))}</div>
      </div>
      {visible < tools.length && <details key={group} ref={more} className="absolute right-14"
        onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false }}
        onKeyDown={e => { if (e.key === 'Escape') { e.currentTarget.open = false; e.stopPropagation() } }}>
        <summary className="ds-chip flex cursor-pointer list-none items-center gap-1 rounded-full px-3 py-2 text-xs font-semibold" aria-label={tl("Altri strumenti 3D")}>
          {tl("Altri")} <ChevronDown className="h-4 w-4" />
        </summary>
        <div className="ds-popover absolute right-0 top-full mt-2 grid max-h-[60vh] w-[min(320px,78vw)] grid-cols-3 gap-1 overflow-y-auto rounded-2xl p-2">
          {tools.slice(visible).map(t => toolButton(t))}
        </div>
      </details>}
      <IconButton title={tl("Pannello laterale")} aria-label={tl("Pannello laterale")} aria-pressed={open}
        className={open ? 'ds-selected shrink-0' : 'shrink-0'} surface="ghost" onClick={onToggle}><PanelRight /></IconButton>
    </div>
  )
}
