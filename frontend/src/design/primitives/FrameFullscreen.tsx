import * as React from 'react'

import { Button } from '@/design/primitives/Button'
import { IconButton } from '@/design/primitives/IconButton'
import { Maximize2, Minimize2 } from '@/components/icons'
import { useShellFullscreen } from '@/stores/shellFullscreen'
import { cn } from '@/lib/utils'
import { tl } from '@/i18n/tl'

/**
 * «Tutta pagina» (owner request 2026-12-09: every platform section has it, like Dataflow Studio). Put it in the
 * section's header or toolbar, right side. While one is mounted the page frame hides its fallback corner button.
 * Hidden on mobile, where pages already render edge to edge.
 */
export function FrameFullscreenToggle({ className, compact = false, label = true }: {
  className?: string
  /** Toolbar density (Dataflow-style bars); default matches `LibraryHeader` actions. */
  compact?: boolean
  /** Show the text label next to the icon (from xl up when compact). */
  label?: boolean
}) {
  const frame = useShellFullscreen((s) => s.frame)
  const toggleFrame = useShellFullscreen((s) => s.toggleFrame)
  const register = useShellFullscreen((s) => s.registerInlineToggle)
  React.useEffect(() => register(), [register])
  const title = frame ? tl("Esci da tutta pagina") : tl("Apri a tutta pagina")
  return (
    <Button type="button" onClick={toggleFrame} tone="neutral" surface="outline" density={compact ? 'compact' : 'roomy'}
      className={cn('hidden rounded-full md:inline-flex', className)} title={title} aria-label={title} aria-pressed={frame}>
      {frame ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
      {label && <span className={compact ? 'hidden xl:inline' : undefined}>{frame ? tl("Riduci") : tl("Tutta pagina")}</span>}
    </Button>
  )
}

/** Fallback used by `PageFrame` for sections without an inline toggle: a small round button in the frame's top-right corner. */
export function FrameFullscreenCornerButton() {
  const frame = useShellFullscreen((s) => s.frame)
  const toggleFrame = useShellFullscreen((s) => s.toggleFrame)
  const inline = useShellFullscreen((s) => s.inlineToggles)
  if (inline > 0) return null
  const title = frame ? tl("Esci da tutta pagina") : tl("Apri a tutta pagina")
  return (
    <IconButton type="button" size="sm" tone="neutral" surface="outline" onClick={toggleFrame} title={title} aria-label={title} aria-pressed={frame}
      className="absolute right-3 top-3 z-20 hidden rounded-full md:inline-flex">
      {frame ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
    </IconButton>
  )
}

/** Editor bars (`Toolbar` / `ToolbarButton` chips): the same toggle as an icon-only toolbar chip. */
export function ToolbarFullscreenButton({ className }: { className?: string }) {
  const frame = useShellFullscreen((s) => s.frame)
  const toggleFrame = useShellFullscreen((s) => s.toggleFrame)
  const register = useShellFullscreen((s) => s.registerInlineToggle)
  React.useEffect(() => register(), [register])
  const title = frame ? tl("Esci da tutta pagina") : tl("Apri a tutta pagina")
  return (
    <Button type="button" tone="neutral" surface="ghost" density="icon" onClick={toggleFrame} title={title} aria-label={title} aria-pressed={frame}
      className={cn('ds-toolbar-chip hidden shrink-0 md:inline-flex', frame && 'ds-selected', className)}>
      {frame ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
    </Button>
  )
}
