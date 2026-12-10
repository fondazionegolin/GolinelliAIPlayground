import { useQuery } from '@tanstack/react-query'
import { Button, Dialog, DialogContent, DialogDescription, DialogTitle } from '@/design'
import { voiceLabApi } from '@/lib/voiceLab'
import { tl } from '@/i18n/tl'

export type TrackPrompt = { title: string; itemId?: string; text?: string }

export function TrackPromptDialog({ track, onClose }: { track: TrackPrompt | null; onClose: () => void }) {
  const item = useQuery({
    queryKey: ['voice-lab-item', track?.itemId],
    queryFn: async () => (await voiceLabApi.item(track!.itemId!)).data,
    enabled: !!track?.itemId && track.text === undefined,
    retry: false,
  })
  const prompt = track?.text ?? (item.data?.service === 'music' ? item.data.details.text : undefined)
  const status = (item.error as { response?: { status?: number } })?.response?.status
  const fetchFailed = item.isError && status !== 404 && status !== 403
  return <Dialog open={!!track} onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent size="md" className="max-h-[85dvh] overflow-y-auto">
      <div className="space-y-1 pr-9">
        <DialogTitle>{tl('Prompt di generazione')}</DialogTitle>
        <DialogDescription className="break-words">{track?.title}</DialogDescription>
      </div>
      {prompt?.trim() ? <p className="ds-well select-text whitespace-pre-wrap break-words !rounded-2xl text-sm leading-6">{prompt}</p>
        : item.isLoading ? <p role="status">{tl('Caricamento…')}</p>
          : fetchFailed ? <div role="alert" className="space-y-2 text-sm"><p>{tl('Impossibile caricare il prompt.')}</p><Button density="compact" surface="outline" onClick={() => void item.refetch()}>{tl('Riprova')}</Button></div>
            : <p className="text-sm text-[var(--text-secondary)]">{tl('Nessun prompt di generazione disponibile per questo brano.')}</p>}
    </DialogContent>
  </Dialog>
}
