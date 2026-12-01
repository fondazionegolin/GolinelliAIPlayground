import { cn } from '@/lib/utils'
import type { ContentKind, StatusTone } from '@/design/tokens/contentKind'

/**
 * Coloured progress bar. `tone` is a status (done green, progress blue, attention amber, late red, idle grey)
 * or a content kind; `tone="score"` colours by the value itself (≥70 green, ≥40 amber, below red).
 */
export function ProgressBar({ value, tone = 'progress', size = 'sm', label, className }: {
  value: number
  tone?: StatusTone | ContentKind | 'score'
  size?: 'xs' | 'sm' | 'md'
  label?: string
  className?: string
}) {
  const pct = Math.max(0, Math.min(100, Number.isFinite(value) ? value : 0))
  const resolved = tone === 'score' ? (pct >= 70 ? 'done' : pct >= 40 ? 'attention' : 'late') : tone
  const statusTones = ['done', 'progress', 'attention', 'late', 'idle']
  const fill = statusTones.includes(resolved) ? `var(--ds-status-${resolved})` : `var(--ds-kind-${resolved})`
  return (
    <div
      role="progressbar"
      aria-valuenow={Math.round(pct)}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-label={label}
      className={cn('w-full overflow-hidden rounded-full bg-[var(--ds-progress-track)]', size === 'xs' ? 'h-1' : size === 'sm' ? 'h-1.5' : 'h-2.5', className)}
    >
      <div className="h-full rounded-full transition-[width] duration-300" style={{ width: `${pct}%`, backgroundColor: fill }} />
    </div>
  )
}
