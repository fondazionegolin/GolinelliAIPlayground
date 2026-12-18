import { forwardRef, useRef, useState, type InputHTMLAttributes } from 'react'
import { GripHorizontal } from '@/components/icons'
import { Input } from '@/design'
import { tl } from '@/i18n/tl'
import { cn } from '@/lib/utils'
import { parseNumber } from './dimensionValue'

export { parseNumber }

interface NumericInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'value' | 'onChange' | 'step' | 'min' | 'max'> {
  value: string
  onValueChange: (text: string) => void
  onScrubEnd?: (value: number | null) => void
  fallback?: number
  step?: number
  min?: number
  max?: number
  suffix?: string
}

export const NumericInput = forwardRef<HTMLInputElement, NumericInputProps>(function NumericInput({
  value, onValueChange, onScrubEnd, fallback = 0, step = 1, min = -Infinity, max = Infinity, suffix,
  className, onKeyDown, readOnly, disabled, ...props
}, ref) {
  const drag = useRef<{ id: number; x: number; initial: string; start: number; last: number; moved: boolean } | null>(null)
  const [active, setActive] = useState(false)
  const invalid = !!value.trim() && parseNumber(value) == null
  const bound = (v: number) => Math.min(max, Math.max(min, v))
  const increment = (from: number, steps: number) => bound(Number((from + steps * step).toFixed(8)))
  const finish = (cancel: boolean) => {
    const current = drag.current
    if (!current) return
    drag.current = null
    setActive(false)
    if (!current.moved) return
    if (cancel || current.last === current.start) {
      onValueChange(current.initial)
      onScrubEnd?.(null)
    } else {
      onScrubEnd?.(current.last)
    }
  }

  return (
    <span className={cn('inline-flex min-w-0 items-center', className)}>
      <span className="relative flex min-w-0 flex-1">
        <Input
          {...props}
          ref={ref}
          inputMode="decimal"
          invalid={invalid}
          title={invalid ? tl("Espressione non valida") : props.title ?? (readOnly ? tl("Sola lettura") : tl("Puoi usare parentesi e operazioni, ad esempio (60 + 4) / 2"))}
          value={value}
          disabled={disabled}
          readOnly={readOnly}
          onChange={e => onValueChange(e.currentTarget.value)}
          onKeyDown={e => {
            onKeyDown?.(e)
            if (e.defaultPrevented || disabled || readOnly || e.altKey || e.ctrlKey || e.metaKey) return
            if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
            e.preventDefault()
            onValueChange(String(increment(parseNumber(value) ?? fallback, e.key === 'ArrowUp' ? 1 : -1)))
          }}
          className={cn('h-7 min-w-0 py-0 pl-2 text-xs tabular-nums', invalid && '!text-rose-600', readOnly || disabled ? 'pr-2' : 'pr-6')}
        />
        {!readOnly && !disabled && (
          <span
            aria-hidden="true"
            title={tl("Trascina per cambiare il valore")}
            className={cn('absolute inset-y-0 right-0 flex w-6 touch-none cursor-ew-resize select-none items-center justify-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--ds-control-hover)]', active && 'bg-[var(--ds-control-hover)] text-[var(--text-primary)]')}
            onClick={e => e.preventDefault()}
            onPointerDown={e => {
              if (e.button !== 0 || drag.current) return
              e.preventDefault()
              e.stopPropagation()
              const start = parseNumber(value) ?? fallback
              drag.current = { id: e.pointerId, x: e.clientX, initial: value, start, last: start, moved: false }
              e.currentTarget.setPointerCapture(e.pointerId)
              setActive(true)
            }}
            onPointerMove={e => {
              const current = drag.current
              if (current?.id !== e.pointerId) return
              const steps = Math.trunc((e.clientX - current.x) / 5)
              if (!steps && !current.moved) return
              const next = steps ? increment(current.start, steps) : current.start
              if (next === current.last) return
              current.moved = true
              current.last = next
              onValueChange(String(next))
            }}
            onPointerUp={e => { if (drag.current?.id === e.pointerId) finish(false) }}
            onPointerCancel={e => { if (drag.current?.id === e.pointerId) finish(true) }}
            onLostPointerCapture={e => { if (drag.current?.id === e.pointerId) finish(true) }}
          >
            <GripHorizontal className="h-4 w-4" />
          </span>
        )}
      </span>
      {suffix && <span className="ml-1 shrink-0 text-[10px] text-[var(--text-secondary)]">{suffix}</span>}
    </span>
  )
})

interface NumberFieldProps extends Omit<NumericInputProps, 'value' | 'onValueChange' | 'onScrubEnd' | 'fallback'> {
  label?: string
  value: number
  onCommit?: (value: number) => void
}

export const NumberField = forwardRef<HTMLInputElement, NumberFieldProps>(function NumberField({
  label, value, onCommit, className, onBlur, onKeyDown, min, max, ...props
}, ref) {
  const [draft, setDraft] = useState<string | null>(null)
  const commit = (next: number | null) => {
    setDraft(null)
    if (next === null || next === value) return
    const bounded = Math.min(max ?? Infinity, Math.max(min ?? -Infinity, next))
    if (bounded !== value) onCommit?.(bounded)
  }
  const input = (
    <NumericInput
      {...props}
      ref={ref}
      aria-label={props['aria-label'] ?? label}
      className={className}
      min={min}
      max={max}
      fallback={value}
      value={draft ?? String(Number(value.toFixed(4)))}
      onValueChange={setDraft}
      onScrubEnd={next => { if (next !== null) commit(next) }}
      onBlur={e => {
        if (draft !== null && draft !== String(Number(value.toFixed(4)))) commit(parseNumber(draft))
        else setDraft(null)
        onBlur?.(e)
      }}
      onKeyDown={e => {
        onKeyDown?.(e)
        if (e.defaultPrevented) return
        if (e.key === 'Enter') {
          e.preventDefault()
          if (draft === null || parseNumber(draft) !== null) e.currentTarget.blur()
          else e.currentTarget.select()
        }
        if (e.key === 'Escape') { e.preventDefault(); setDraft(null) }
      }}
    />
  )
  if (!label) return input
  return (
    <label className="flex min-w-0 flex-col gap-0.5">
      <span className="text-[10px] font-semibold text-[var(--text-secondary)]">{label}</span>
      {input}
    </label>
  )
})
