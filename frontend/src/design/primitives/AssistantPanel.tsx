import * as React from 'react'

import { Button } from '@/design/primitives/Button'
import { IconButton } from '@/design/primitives/IconButton'
import { ArrowUp, Loader2, Square, X } from '@/components/icons'
import { cn } from '@/lib/utils'

/**
 * Support assistant panel (owner request 2026-12-02): ONE look for every area's AI side panel (Smart canvas, 3D Lab,
 * Vibe Lab, Document Builder). Built from these parts, never hand-rolled:
 * `AssistantPanel` (the aside) → `AssistantHeader` → optional context strip → `AssistantLog` with `AssistantIntro`
 * (empty state on a `.ds-well`), `AssistantBubble`s and `AssistantStatus` → `AssistantComposer` (suggestion chips above the
 * rounded `ui-search` field, accent send button inside it). No model picker in these panels.
 */
export function AssistantPanel({ label, className, children }: { label: string; className?: string; children: React.ReactNode }) {
  return (
    <aside aria-label={label} className={cn('flex min-h-0 flex-col bg-[var(--ds-surface-raised)] shadow-[var(--ds-shadow-1)]', className)}>
      {children}
    </aside>
  )
}

export function AssistantHeader({ icon, title, subtitle, actions, onClose, closeLabel = 'Chiudi' }: {
  icon: React.ReactNode
  title: React.ReactNode
  subtitle?: React.ReactNode
  /** Small controls next to the close button (e.g. a mode toggle). */
  actions?: React.ReactNode
  onClose?: () => void
  closeLabel?: string
}) {
  return (
    <header className="flex shrink-0 items-center gap-3 px-4 py-3">
      <span className="ds-accent-soft flex h-9 w-9 shrink-0 items-center justify-center rounded-xl [&_svg]:h-[18px] [&_svg]:w-[18px]">{icon}</span>
      <div className="min-w-0 flex-1">
        <h2 className="truncate text-sm font-semibold text-[var(--text-primary)]">{title}</h2>
        {subtitle && <p className="line-clamp-2 text-xs leading-snug text-[var(--text-secondary)]">{subtitle}</p>}
      </div>
      {actions}
      {onClose && (
        <IconButton type="button" tone="neutral" surface="ghost" size="sm" aria-label={closeLabel} title={closeLabel} onClick={onClose} className="shrink-0 rounded-full">
          <X />
        </IconButton>
      )}
    </header>
  )
}

export const AssistantLog = React.forwardRef<HTMLDivElement, { className?: string; children: React.ReactNode }>(({ className, children }, ref) => (
  <div ref={ref} className={cn('min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3', className)} role="log" aria-live="polite">
    {children}
  </div>
))
AssistantLog.displayName = 'AssistantLog'

/** Empty state: what the assistant does, plus optional starter suggestions. */
export function AssistantIntro({ title, children, suggestions, onSuggestion, disabled, action }: {
  title: React.ReactNode
  children?: React.ReactNode
  suggestions?: readonly string[]
  onSuggestion?: (text: string) => void
  disabled?: boolean
  /** A control above the title (e.g. «Apri la guida»). */
  action?: React.ReactNode
}) {
  return (
    <div className="ds-well space-y-2 rounded-2xl p-4 text-sm leading-relaxed text-[var(--text-secondary)]">
      {action}
      <p className="font-semibold text-[var(--text-primary)]">{title}</p>
      {children}
      {!!suggestions?.length && onSuggestion && (
        <AssistantSuggestions className="pt-1" items={suggestions.map((text) => ({ label: text, onClick: () => onSuggestion(text) }))} disabled={disabled} />
      )}
    </div>
  )
}

export function AssistantSuggestions({ items, label, disabled, className }: {
  items: readonly { label: React.ReactNode; onClick: () => void; icon?: React.ReactNode; key?: string }[]
  label?: React.ReactNode
  disabled?: boolean
  className?: string
}) {
  return (
    <div className={className} role="group">
      {label && <p className="mb-1.5 text-xs font-semibold text-[var(--text-secondary)]">{label}</p>}
      <div className="flex flex-wrap gap-1.5">
        {items.map((item, index) => (
          <Button key={item.key ?? (typeof item.label === 'string' ? item.label : index)} type="button" tone="neutral" surface="soft" density="compact"
            disabled={disabled} className="h-auto min-h-[var(--button-height-compact)] whitespace-normal py-1 text-left" onClick={item.onClick}>
            {item.icon}{item.label}
          </Button>
        ))}
      </div>
    </div>
  )
}

/** One chat turn: the user's on the right (accent tint), the assistant's on the left (muted surface). */
export function AssistantBubble({ role, author, children, className }: {
  role: 'user' | 'assistant'
  author?: React.ReactNode
  children: React.ReactNode
  className?: string
}) {
  const user = role === 'user'
  return (
    <div className={cn('flex', user ? 'justify-end' : 'justify-start')}>
      <div className={cn(
        'min-w-0 max-w-[92%] rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed',
        user ? 'ds-accent-soft rounded-br-md' : 'rounded-bl-md bg-[var(--ds-surface-muted)] text-[var(--text-primary)] shadow-[var(--ds-shadow-1)]',
        className,
      )}>
        {author && <span className="mb-0.5 block text-[11px] font-semibold opacity-75">{author}</span>}
        {children}
      </div>
    </div>
  )
}

export function AssistantStatus({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-2 text-xs font-medium text-[var(--text-secondary)]" role="status">
      <Loader2 className="h-3.5 w-3.5 animate-spin" />{children}
    </div>
  )
}

export interface AssistantComposerProps {
  value: string
  onChange: (value: string) => void
  onSubmit: () => void
  placeholder?: string
  disabled?: boolean
  /** Request running: the send button spins, or becomes «Stop» when `onStop` is given. */
  busy?: boolean
  onStop?: () => void
  /** Allow sending with an empty text (e.g. attachments only). */
  canSubmit?: boolean
  sendLabel?: string
  rows?: number
  maxLength?: number
  /** Inside the field, before the text (attach button…). */
  leading?: React.ReactNode
  /** Inside the field, just before the send button (mic…). */
  trailing?: React.ReactNode
  /** Runs before the composer's own Enter handling; call `preventDefault()` to stop it (prompt history…). */
  onKeyDown?: React.KeyboardEventHandler<HTMLTextAreaElement>
  /** Above the field (suggestion chips, attachments, notices). */
  children?: React.ReactNode
  /** Under the field (hints, secondary options). */
  footer?: React.ReactNode
  textareaRef?: React.Ref<HTMLTextAreaElement>
  onPaste?: React.ClipboardEventHandler<HTMLTextAreaElement>
  onDrop?: React.DragEventHandler<HTMLDivElement>
  onDragOver?: React.DragEventHandler<HTMLDivElement>
  className?: string
  ariaLabel?: string
}

export function AssistantComposer({
  value, onChange, onSubmit, placeholder, disabled, busy, onStop, canSubmit, sendLabel = 'Invia', rows = 2, maxLength,
  leading, trailing, onKeyDown, children, footer, textareaRef, onPaste, onDrop, onDragOver, className, ariaLabel,
}: AssistantComposerProps) {
  const ready = !disabled && !busy && (canSubmit ?? !!value.trim())
  return (
    <form className={cn('shrink-0 space-y-2 px-3 pb-3 pt-2', className)} onSubmit={(event) => { event.preventDefault(); if (ready) onSubmit() }}>
      {children}
      <div className="ui-search flex items-end gap-1.5 rounded-[24px] py-1.5 pl-2 pr-1.5" onDrop={onDrop} onDragOver={onDragOver}>
        {leading}
        <textarea
          ref={textareaRef}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onPaste={onPaste}
          onKeyDown={(event) => {
            onKeyDown?.(event)
            if (event.defaultPrevented) return
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault()
              if (ready) onSubmit()
            }
          }}
          rows={rows}
          maxLength={maxLength}
          disabled={disabled}
          placeholder={placeholder}
          aria-label={ariaLabel ?? placeholder}
          className="max-h-60 min-h-[40px] min-w-0 flex-1 resize-none border-0 bg-transparent px-1.5 py-2 text-sm leading-snug text-[var(--text-primary)] outline-none placeholder:text-[var(--text-secondary)] disabled:cursor-not-allowed"
        />
        {trailing}
        {busy && onStop ? (
          <IconButton type="button" tone="danger" surface="soft" aria-label="Stop" title="Stop" onClick={onStop} className="shrink-0 rounded-full">
            <Square className="!h-3.5 !w-3.5" />
          </IconButton>
        ) : (
          <IconButton type="submit" tone="accent" surface="solid" aria-label={sendLabel} title={sendLabel} disabled={!ready} className="shrink-0 rounded-full">
            {busy ? <Loader2 className="animate-spin" /> : <ArrowUp />}
          </IconButton>
        )}
      </div>
      {footer}
    </form>
  )
}
