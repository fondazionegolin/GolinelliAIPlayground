import * as React from 'react'

import { Button, type ButtonProps } from '@/design/primitives/Button'
import { cn } from '@/lib/utils'
import { ToolbarFullscreenButton } from '@/design/primitives/FrameFullscreen'

/**
 * Control bar of an area (editors, libraries): ONE full-width bar with three zones — `start` (where I am: back + title),
 * `center` (what I look at: the switches) and the children on the right (what I do). Only the start zone gives way
 * (it truncates), so zones never overlap or wrap. Standard since 2026-12-01 (owner request): every area's bar is built from
 * `Toolbar`, `ToolbarButton` and `SegmentedControl`, all on the darker `--ds-well` chips so controls never melt into the bar.
 */
export function Toolbar({ start, center, children, className, fullscreen = true }: {
  start?: React.ReactNode
  center?: React.ReactNode
  /** Right zone: actions. */
  children?: React.ReactNode
  className?: string
  /** «Tutta pagina» chip at the far right (every area has it; pass false only when the area renders its own). */
  fullscreen?: boolean
}) {
  return (
    <div className={cn('relative z-10 flex shrink-0 items-center gap-3 bg-[var(--ds-surface-raised)] px-3 py-2 shadow-[var(--ds-shadow-1)] md:gap-4 md:px-4', className)}>
      {start !== undefined && <div className="flex min-w-0 flex-1 basis-0 items-center gap-3">{start}</div>}
      {center !== undefined && <div className="flex shrink-0 items-center gap-2">{center}</div>}
      <div className="ml-auto flex shrink-0 items-center justify-end gap-1.5">{children}{fullscreen && <ToolbarFullscreenButton />}</div>
    </div>
  )
}

export interface ToolbarButtonProps extends Omit<ButtonProps, 'density' | 'surface' | 'tone' | 'children'> {
  icon?: React.ReactNode
  label: string
  /** Icon only (fullscreen, more…): the label stays in the tooltip and for screen readers. */
  iconOnly?: boolean
  /** Icon only below 2xl, label from 2xl up (secondary controls). */
  collapse?: boolean
  /** Selected / menu open. */
  active?: boolean
  tone?: 'neutral' | 'success'
}

/** Control button of a bar: shared ghost `Button` on a `ds-toolbar-chip` (darker well, lighter when hovered / active). */
export const ToolbarButton = React.forwardRef<HTMLButtonElement, ToolbarButtonProps>(
  ({ icon, label, iconOnly = false, collapse = false, active = false, tone = 'neutral', className, title, ...props }, ref) => (
    <Button
      ref={ref}
      type="button"
      tone={tone}
      surface="ghost"
      density={iconOnly ? 'icon' : 'default'}
      className={cn('ds-toolbar-chip shrink-0', active && 'ds-selected', !iconOnly && collapse && 'max-2xl:!w-[var(--button-height-icon)] max-2xl:!px-0', className)}
      title={title || label}
      aria-label={title || label}
      {...props}
    >
      {icon}
      {!iconOnly && <span className={collapse ? 'hidden 2xl:inline' : ''}>{label}</span>}
    </Button>
  ),
)
ToolbarButton.displayName = 'ToolbarButton'
