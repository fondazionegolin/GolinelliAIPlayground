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

/** Pill selector in the navbar style: one rounded `ds-cluster` group, neutral ghost buttons, flat `ds-selected` item. */
export function SegmentedControl<T extends string>({ value, onChange, options, label, className, density = 'default' }: {
  value: T
  onChange: (value: T) => void
  options: readonly SegmentedOption<T>[]
  label: string
  className?: string
  density?: 'compact' | 'default' | 'roomy'
}) {
  return (
    <div role="group" aria-label={label} className={cn('ds-cluster inline-flex max-w-full flex-wrap items-center gap-1 rounded-[var(--selection-radius)] p-1', className)}>
      {options.map((option) => (
        <Button key={option.value} type="button" variant="ghost" density={density} title={option.title} disabled={option.disabled}
          aria-pressed={value === option.value} className={value === option.value ? 'ds-selected' : ''} onClick={() => onChange(option.value)}>
          {option.icon}{option.label}
        </Button>
      ))}
    </div>
  )
}
