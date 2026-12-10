import { useCallback, useEffect, useRef, useState } from 'react'
import { Loader2, Mic, RefreshCw, Smile } from '@/components/icons'
import {
  Button, Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from '@/design'
import { tl } from '@/i18n/tl'
import { DEFAULT_BOT_AVATAR } from '@/lib/botAvatar'
import { mouthAt, type VisemeSegment } from '@/lib/lipSync'
import { BotAvatar } from '@/components/teacherbots/BotAvatar'
import type { AvatarEmotion } from '@/components/teacherbots/livingFace'

const EMOTIONS: { value: AvatarEmotion; label: string }[] = [
  { value: 'neutral', label: 'Neutro' }, { value: 'happy', label: 'Felice' }, { value: 'laugh', label: 'Ride' },
  { value: 'sad', label: 'Triste' }, { value: 'surprised', label: 'Sorpreso' }, { value: 'angry', label: 'Arrabbiato' },
  { value: 'thinking', label: 'Pensa' }, { value: 'curious', label: 'Curioso' }, { value: 'wink', label: 'Occhiolino' },
  { value: 'sleepy', label: 'Assonnato' },
]

/** «Ciao! Sono il tuo assistente.» spelled as visemes with a natural rhythm, to try the lips without spending credits. */
function demoTimeline(): VisemeSegment[] {
  const text = 'ciao! sono il tuo assistente, come posso aiutarti oggi?'
  const codes: Record<string, string> = { a: 'A', e: 'E', i: 'I', o: 'O', u: 'U', m: 'M', b: 'M', p: 'M', f: 'F', v: 'F' }
  const segments: VisemeSegment[] = []
  let time = 0
  for (const char of text) {
    const code = /[a-z]/.test(char) ? codes[char] ?? 'C' : 'X'
    const length = code === 'X' ? (char === ' ' ? .06 : .32) : /[aeiou]/.test(char) ? .11 : .07
    segments.push([time, time + length, code])
    time += length
  }
  return segments
}

const DEMO = demoTimeline()
const DEMO_LENGTH = DEMO[DEMO.length - 1][1] + .6

export function AvatarFaceDialog({ modelId, version, state, onRetry }: {
  modelId: string
  version: number
  state: 'preparing' | 'ready' | 'error'
  onRetry: () => void
}) {
  const [emotion, setEmotion] = useState<AvatarEmotion>('happy')
  const [talking, setTalking] = useState(false)
  const started = useRef(0)
  const lipSync = useCallback(() => {
    if (!talking) return null
    const time = ((performance.now() - started.current) / 1000) % DEMO_LENGTH
    return mouthAt(DEMO, time)
  }, [talking])
  useEffect(() => { started.current = performance.now() }, [talking])

  return <Dialog>
    <DialogTrigger asChild>
      <Button type="button" tone="neutral" surface="ghost" density="compact" disabled={state === 'preparing'}>
        {state === 'preparing' ? <Loader2 className="animate-spin" /> : <Smile />}{tl('Volto')}
      </Button>
    </DialogTrigger>
    <DialogContent size="md">
      <DialogHeader>
        <DialogTitle>{tl('Volto vivo')}</DialogTitle>
        <DialogDescription>{tl('Occhi, sopracciglia e bocca animati: seguono le emozioni e il parlato del chatbot.')}</DialogDescription>
      </DialogHeader>
      {state === 'ready' && <div className="space-y-3">
        <BotAvatar key={`${modelId}-${version}`} appearance={{ ...DEFAULT_BOT_AVATAR, model_id: modelId }} portrait interactive
          pose={talking ? 'speaking' : 'idle'} expression={emotion} lipSync={talking ? lipSync : null}
          label={tl('Anteprima del volto')} className="h-80 w-full rounded-[var(--card-radius)] bg-[var(--ds-well)]" />
        <div className="flex flex-wrap gap-1" role="group" aria-label={tl('Emozione')}>
          {EMOTIONS.map(option => <Button key={option.value} type="button" density="compact" tone="neutral"
            surface="ghost" aria-pressed={emotion === option.value}
            className={emotion === option.value ? 'ds-selected' : undefined}
            onClick={() => setEmotion(option.value)}>{tl(option.label)}</Button>)}
        </div>
      </div>}
      {state === 'preparing' && <p role="status" className="flex items-center gap-2 text-sm text-[var(--text-secondary)]">
        <Loader2 className="h-4 w-4 animate-spin" />{tl('Preparo il volto…')}
      </p>}
      {state === 'error' && <p role="alert" className="text-sm text-[var(--brand-red-text)]">{tl('Non sono riuscito a preparare il volto.')}</p>}
      <DialogFooter>
        <Button type="button" tone="neutral" surface="ghost" onClick={onRetry} disabled={state === 'preparing'}>
          <RefreshCw />{tl('Rileva di nuovo')}
        </Button>
        {state === 'ready' && <Button type="button" tone="neutral" surface="outline" aria-pressed={talking} onClick={() => setTalking(value => !value)}>
          <Mic />{tl(talking ? 'Ferma' : 'Fai parlare')}
        </Button>}
        <DialogClose asChild><Button type="button" tone="accent" surface="solid">{tl('Chiudi')}</Button></DialogClose>
      </DialogFooter>
    </DialogContent>
  </Dialog>
}
