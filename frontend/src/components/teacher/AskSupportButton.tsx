import { MessageSquareText } from '@/components/icons'
import { Button } from '@/design'
import { tl } from '@/i18n/tl'
import { useSupportContext, type SupportViewContext } from '@/lib/supportContext'

/**
 * «Chiedi al supporto» in report/observation views: opens the support chat as the right-hand column, attached to the
 * view on screen. Same treatment as the area assistant buttons: solid accent when closed, soft while the column is open.
 */
export function AskSupportButton({ view, className = '', label }: { view: SupportViewContext | null; className?: string; label?: string }) {
  const open = useSupportContext(state => state.open)
  const active = useSupportContext(state => state.active)
  const openWith = useSupportContext(state => state.openWith)
  const setOpen = useSupportContext(state => state.setOpen)
  const isAttached = open && (view?.kind !== 'prompt' || active?.prompt?.projectId === view.prompt?.projectId)
  return (
    <Button
      type="button"
      tone="accent"
      surface={isAttached ? 'soft' : 'solid'}
      density="compact"
      className={`shrink-0 gap-1.5 rounded-full px-3.5 ${className}`}
      disabled={!view}
      aria-pressed={isAttached}
      title={isAttached ? tl('Chiudi il supporto') : label || tl('Apri il supporto su questa vista: analisi, aspetti critici, report')}
      onClick={() => (isAttached ? setOpen(false) : view && openWith(view))}
    >
      <MessageSquareText className="h-4 w-4" />
      {label || tl('Chiedi al supporto')}
    </Button>
  )
}
