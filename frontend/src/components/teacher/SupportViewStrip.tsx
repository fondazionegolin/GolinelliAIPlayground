import { Eye, X } from '@/components/icons'
import { Button, IconButton } from '@/design'
import { AssistantSuggestions } from '@/design/primitives/AssistantPanel'
import { tl } from '@/i18n/tl'
import { supportSuggestions, type SupportViewContext } from '@/lib/supportContext'

/**
 * Context strip of the support chat when it was opened from a report view: a `.ds-well` card naming the view the
 * assistant reads, a detach action and, at the start of a conversation, neutral suggestion chips (assistant panel
 * standard, design README «Support assistant panels»).
 */
export function SupportViewStrip({ view, showSuggestions, disabled, onAsk, onDetach, onApplyPrompt }: {
  view: SupportViewContext
  showSuggestions: boolean
  disabled?: boolean
  onAsk: (prompt: string) => void
  onDetach: () => void
  onApplyPrompt?: () => void
}) {
  return (
    <div className="mb-2 space-y-2">
      <div className="ds-well flex items-center gap-2.5 rounded-2xl px-3 py-2">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[var(--ds-surface-raised)] text-[var(--text-primary)]">
          <Eye className="h-4 w-4" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold text-[var(--text-primary)]">{view.label}</p>
          <p className="truncate text-xs text-[var(--text-secondary)]">
            {view.prompt?.task === 'canvas_recording' ? tl('Il supporto ti aiuta a scrivere le indicazioni per la lavagna')
              : view.prompt?.task === 'solid_model' ? tl('Definisci misure e dettagli del modello 3D')
              : view.prompt?.task === 'workbook_brief' ? tl('Il supporto ti aiuta a descrivere l’eserciziario')
              : view.kind === 'prompt' ? tl('Il supporto ti aiuta a scrivere il brief') : tl('Il supporto legge i dati di questa vista')}
          </p>
        </div>
        <IconButton type="button" tone="neutral" surface="ghost" size="sm" className="shrink-0 rounded-full"
          aria-label={tl('Stacca il supporto da questa vista')} title={tl('Stacca il supporto da questa vista')} onClick={onDetach}>
          <X className="h-4 w-4" />
        </IconButton>
      </div>
      {onApplyPrompt && (
        <Button type="button" tone="neutral" surface="soft" density="compact" disabled={disabled} onClick={onApplyPrompt}>
          {tl('Usa questa proposta')}
        </Button>
      )}
      {showSuggestions && (
        <AssistantSuggestions
          disabled={disabled}
          items={supportSuggestions(view).map(prompt => ({ key: prompt, label: prompt, onClick: () => onAsk(prompt) }))}
        />
      )}
    </div>
  )
}
