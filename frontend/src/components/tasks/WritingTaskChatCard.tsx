import { Button } from '@/design'
import { Check, PencilLine, ShieldCheck } from '@/components/icons'
import { parseWordLimit, wordLimitLabel } from '@/lib/writingTask'
import { tl } from '@/i18n/tl'

export interface WritingTaskDraft { title: string; prompt: string; version?: number }

/**
 * The prompt of a «Tema» built in the support chat (mode «Tema»): the latest version is shown as a card with the
 * actions to assign it; the teacher keeps refining it by writing in the chat.
 */
export function WritingTaskChatCard({ task, latest, onAssign, onSaveDraft }: {
  task: WritingTaskDraft
  latest: boolean
  onAssign: () => void
  onSaveDraft: () => void
}) {
  const limit = parseWordLimit(task.prompt)
  return (
    <div className="mt-3 rounded-[var(--card-radius)] bg-[var(--ds-well-tile)] p-4 shadow-[var(--ds-shadow-1)]">
      <p className="mb-1 flex items-center gap-2 text-xs font-semibold text-[var(--text-secondary)]">
        <PencilLine className="h-3.5 w-3.5" />
        {tl("Tema")}{task.version ? ` · v${task.version}` : ''}{limit ? ` · ${wordLimitLabel(limit)}` : ''}
      </p>
      <p className="text-sm font-semibold text-[var(--text-primary)]">{task.title}</p>
      <p className="mt-2 whitespace-pre-wrap text-sm italic leading-6 text-[var(--text-primary)]">{task.prompt}</p>
      {latest ? (
        <>
          <div className="mt-4 flex flex-wrap gap-2">
            <Button tone="accent" surface="solid" density="compact" onClick={onAssign}>
              <Check className="mr-1.5 h-4 w-4" />{tl("Assegna alla classe")}
            </Button>
            <Button tone="neutral" surface="soft" density="compact" onClick={onSaveDraft}>{tl("Salva in bozza")}</Button>
          </div>
          <p className="mt-3 flex items-start gap-1.5 text-xs text-[var(--text-secondary)]">
            <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            {tl("Gli studenti lo scrivono in Scrittura autenticata, con la traccia fissa in alto. Per cambiarla scrivi qui sotto cosa modificare.")}
          </p>
        </>
      ) : (
        <p className="mt-2 text-xs text-[var(--text-secondary)]">{tl("Versione precedente")}</p>
      )}
    </div>
  )
}
