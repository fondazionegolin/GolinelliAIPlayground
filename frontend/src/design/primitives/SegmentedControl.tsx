import type { ReactNode } from 'react'

import { Button } from '@/design/primitives/Button'
import { cn } from '@/lib/utils'

export interface SegmentedOption<T extends string> {
  value: T
  label: ReactNode
  icon?: ReactNode
  title?: string
  disabled?: boolean
}

/** Switch (standard since 2026-12-01): one rounded group on the darker `--ds-well` (`ds-toolbar-well`) with neutral ghost buttons and a lighter flat `ds-selected` item, so the choice reads against any bar or panel. */
export function SegmentedControl<T extends string>({ value, onChange, options, label, className, density = 'default', activeLabelOnly = false }: {
  value: T
  onChange: (value: T) => void
  options: readonly SegmentedOption<T>[]
  label: string
  className?: string
  density?: 'compact' | 'default' | 'roomy'
  /** Compact variant (owner request 2026-12-01): the selected item shows icon + text, the others only their icon (text kept in the tooltip / for screen readers). Needs an icon on every option. */
  activeLabelOnly?: boolean
}) {
  return (
    <div role="group" aria-label={label} className={cn('ds-cluster ds-toolbar-well inline-flex max-w-full items-center gap-1 rounded-[var(--selection-radius)] p-1', activeLabelOnly ? 'flex-nowrap' : 'flex-wrap', className)}>
      {options.map((option) => {
        const selected = value === option.value
        const collapsed = activeLabelOnly && !selected && !!option.icon
        const name = option.title ?? (typeof option.label === 'string' ? option.label : undefined)
        return (
          <Button key={option.value} type="button" variant="ghost" density={density} title={name} aria-label={collapsed ? name : undefined} disabled={option.disabled}
            aria-pressed={selected} className={cn(selected ? 'ds-selected' : '', collapsed && '!px-2.5')} onClick={() => onChange(option.value)}>
            {option.icon}{collapsed ? null : option.label}
          </Button>
        )
      })}
    </div>
  )
}
