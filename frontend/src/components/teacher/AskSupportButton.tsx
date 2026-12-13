import { MessageSquareText } from '@/components/icons'
import { Button } from '@/design'
import { tl } from '@/i18n/tl'
import { useSupportContext, type SupportViewContext } from '@/lib/supportContext'

/**
 * «Chiedi al supporto» in report/observation views: opens the support chat as the right-hand column, attached to the
 * view on screen. Same treatment as the area assistant buttons: solid accent when closed, soft while the column is open.
 */
export function AskSupportButton({ view, className = '' }: { view: SupportViewContext | null; className?: string }) {
  const open = useSupportContext(state => state.open)
  const openWith = useSupportContext(state => state.openWith)
  const setOpen = useSupportContext(state => state.setOpen)
  return (
    <Button
      type="button"
      tone="accent"
      surface={open ? 'soft' : 'solid'}
      density="compact"
      className={`shrink-0 gap-1.5 rounded-full px-3.5 ${className}`}
      disabled={!view}
      aria-pressed={open}
      title={open ? tl('Chiudi il supporto') : tl('Apri il supporto su questa vista: analisi, aspetti critici, report')}
      onClick={() => (open ? setOpen(false) : view && openWith(view))}
    >
      <MessageSquareText className="h-4 w-4" />
      {tl('Chiedi al supporto')}
    </Button>
  )
}
