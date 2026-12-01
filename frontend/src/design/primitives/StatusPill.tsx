import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { CONTENT_KIND_LABEL, type ContentKind, type StatusTone } from '@/design/tokens/contentKind'

/** Coloured status: soft tinted pill with a dot. done green · progress blue · attention amber · late red · idle grey. */
export function StatusPill({ tone, children, className }: { tone: StatusTone; children: ReactNode; className?: string }) {
  return (
    <span
      className={cn('inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-semibold', className)}
      style={{ backgroundColor: `var(--ds-status-${tone}-soft)`, color: `var(--ds-status-${tone}-ink)` }}
    >
      <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: `var(--ds-status-${tone})` }} aria-hidden="true" />
      {children}
    </span>
  )
}

/** The kind of a piece of content as a small tinted label (Quiz, Documento, Presentazione…). */
export function KindLabel({ kind, children, className }: { kind: ContentKind; children?: ReactNode; className?: string }) {
  return (
    <span
      className={cn('inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[11px] font-semibold', className)}
      style={{ backgroundColor: `var(--ds-kind-${kind}-soft)`, color: `var(--ds-kind-${kind}-ink)` }}
    >
      {children ?? CONTENT_KIND_LABEL[kind]}
    </span>
  )
}

/** Rounded square tinted with the kind colour, holding the kind icon. */
export function KindTile({ kind, children, size = 'md', className }: { kind: ContentKind; children: ReactNode; size?: 'sm' | 'md' | 'lg'; className?: string }) {
  return (
    <span
      className={cn('inline-flex shrink-0 items-center justify-center', size === 'sm' ? 'h-8 w-8 rounded-[10px]' : size === 'md' ? 'h-10 w-10 rounded-xl' : 'h-12 w-12 rounded-2xl', className)}
      style={{ backgroundColor: `var(--ds-kind-${kind}-soft)`, color: `var(--ds-kind-${kind}-ink)` }}
      aria-hidden="true"
    >
      {children}
    </span>
  )
}
