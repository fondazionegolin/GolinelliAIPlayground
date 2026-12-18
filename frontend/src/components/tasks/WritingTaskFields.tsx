import { useEffect, useRef, useState } from 'react'
import { Button, Input, Spinner, Textarea } from '@/design'
import { useToast } from '@/components/ui/use-toast'
import { Send, ShieldCheck, Sparkles } from '@/components/icons'
import { authenticatedWritingApi } from '@/lib/authenticatedWriting'
import { parseWordLimit, wordLimitLabel, type WordLimit } from '@/lib/writingTask'
import { tl } from '@/i18n/tl'

type Turn = { role: 'teacher' | 'assistant'; text: string }

/**
 * The «Tema» part of the task builder: the prompt (traccia), the word limit read from it and a small assistant chat
 * that writes or rewrites the prompt. The students write the tema in «Scrittura autenticata».
 */
export default function WritingTaskFields({ prompt, onPromptChange, limit, onLimitChange, title, onTitleSuggestion, sessionId }: {
  prompt: string
  onPromptChange: (value: string) => void
  limit: WordLimit | null
  onLimitChange: (value: WordLimit | null) => void
  title: string
  onTitleSuggestion: (value: string) => void
  sessionId?: string
}) {
  const { toast } = useToast()
  // A stored limit that the prompt does not state was set by hand: keep it.
  const [manualLimit, setManualLimit] = useState(() => limit != null && JSON.stringify(limit) !== JSON.stringify(parseWordLimit(prompt)))
  const [turns, setTurns] = useState<Turn[]>([])
  const [request, setRequest] = useState('')
  const [asking, setAsking] = useState(false)
  const turnsEnd = useRef<HTMLDivElement | null>(null)

  // The limit follows the prompt until the teacher sets it by hand.
  useEffect(() => {
    if (!manualLimit) onLimitChange(parseWordLimit(prompt))
  }, [prompt, manualLimit, onLimitChange])

  useEffect(() => { turnsEnd.current?.scrollIntoView({ block: 'nearest' }) }, [turns.length])

  const ask = async () => {
    const text = request.trim()
    if (!text || asking) return
    setAsking(true)
    setTurns(current => [...current, { role: 'teacher', text }])
    setRequest('')
    try {
      const { data } = await authenticatedWritingApi.promptAssist({ request: text, prompt, title, history: turns, session_id: sessionId ?? null })
      onPromptChange(data.prompt)
      if (data.title && !title.trim()) onTitleSuggestion(data.title)
      setTurns(current => [...current, { role: 'assistant', text: data.reply || tl("Ho aggiornato la traccia.") }])
    } catch (error: any) {
      setTurns(current => current.slice(0, -1))
      setRequest(text)
      toast({ title: tl("Assistente non disponibile"), description: error?.response?.data?.detail || tl("Riprova tra poco."), variant: 'destructive' })
    } finally {
      setAsking(false)
    }
  }

  const setBound = (key: 'min' | 'max', raw: string) => {
    setManualLimit(true)
    const value = raw.trim() === '' ? undefined : Math.max(1, Math.round(Number(raw)))
    const next: WordLimit = { ...(limit ?? {}), [key]: Number.isFinite(value) ? value : undefined }
    onLimitChange(next.min == null && next.max == null ? null : next)
  }

  return (
    <div data-tour="writing-fields" className="space-y-4 pt-2">
      <p className="flex items-start gap-2 text-xs text-[var(--text-secondary)]">
        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" />
        {tl("Gli studenti svolgono il tema in Scrittura autenticata: solo tastiera, niente incolla e niente AI. La traccia resta fissa in alto mentre scrivono; consegnano sigillando il testo.")}
      </p>

      <div>
        <label className="mb-1 block text-sm font-medium text-[var(--text-primary)]" htmlFor="writing-task-prompt">{tl("Traccia")}</label>
        <Textarea
          id="writing-task-prompt"
          value={prompt}
          onChange={event => onPromptChange(event.target.value)}
          rows={5}
          placeholder={tl("Es: Racconta una giornata in cui hai imparato qualcosa di importante da un errore. Scrivi entro 300 parole.")}
        />
      </div>

      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-0 flex-1 text-sm text-[var(--text-secondary)]">
          {limit
            ? <>{tl("Conteggio parole per gli studenti")}: <span className="font-semibold text-[var(--text-primary)]">{wordLimitLabel(limit)}</span>{!manualLimit && ` · ${tl("letto dalla traccia")}`}</>
            : tl("Nessun limite di parole: scrivi nella traccia «entro 80 parole», «almeno 300 parole»… oppure impostalo qui.")}
        </div>
        <label className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
          {tl("Minimo")}
          <Input type="number" min={1} density="compact" className="w-24" value={limit?.min ?? ''} onChange={event => setBound('min', event.target.value)} aria-label={tl("Parole minime")} />
        </label>
        <label className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
          {tl("Massimo")}
          <Input type="number" min={1} density="compact" className="w-24" value={limit?.max ?? ''} onChange={event => setBound('max', event.target.value)} aria-label={tl("Parole massime")} />
        </label>
        {manualLimit && (
          <Button type="button" tone="neutral" surface="ghost" density="compact" onClick={() => setManualLimit(false)}>{tl("Dalla traccia")}</Button>
        )}
      </div>

      <div className="ds-well space-y-3 rounded-[var(--card-radius)] p-3">
        <p className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
          <Sparkles className="h-4 w-4 text-[var(--logo-violet-strong)]" />{tl("Scrivi la traccia con l'assistente")}
        </p>
        {turns.length > 0 && (
          <div className="max-h-48 space-y-2 overflow-y-auto">
            {turns.map((turn, index) => (
              <p key={index} className={`rounded-[var(--card-radius)] px-3 py-2 text-sm leading-6 ${turn.role === 'teacher' ? 'ml-8 bg-[var(--ds-well-tile)] text-[var(--text-primary)]' : 'mr-8 text-[var(--text-secondary)]'}`}>
                {turn.text}
              </p>
            ))}
            <div ref={turnsEnd} />
          </div>
        )}
        <div className="flex items-end gap-2">
          <Textarea
            value={request}
            onChange={event => setRequest(event.target.value)}
            onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void ask() } }}
            rows={2}
            density="compact"
            placeholder={prompt.trim()
              ? tl("Es: rendila più adatta a una seconda media, aggiungi «entro 200 parole»")
              : tl("Es: tema argomentativo sull'uso dello smartphone a scuola, terza superiore, almeno 300 parole")}
            aria-label={tl("Richiesta all'assistente")}
          />
          <Button type="button" tone="accent" surface="solid" disabled={!request.trim() || asking} onClick={() => void ask()} aria-label={tl("Invia all'assistente")}>
            {asking ? <Spinner className="h-4 w-4" /> : <Send className="h-4 w-4" />}
          </Button>
        </div>
      </div>
    </div>
  )
}
