import { useEffect, useId, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Button, Input, SegmentedControl, Select, Textarea } from '@/design'
import { Loader2, Music, Wand2 } from '@/components/icons'
import { useToast } from '@/components/ui/use-toast'
import { jobsApi, type BackgroundJob } from '@/lib/api'
import { cancelJob, notifyJobsChanged, waitForJob } from '@/lib/backgroundJobs'
import { voiceLabApi, type LabItem } from '@/lib/voiceLab'
import { tl } from '@/i18n/tl'
import { MusicPromptEditor } from './MusicPromptEditor'
import { useVoiceLabQuote } from './useVoiceLabQuote'
import { AudioCover } from './AudioCover'

export function MusicComposer({ compact = false, initialPrompt = '', initialTitle = '', onPlay, onGenerated }: {
  compact?: boolean; initialPrompt?: string; initialTitle?: string
  onPlay: (item: LabItem) => void; onGenerated?: (item: LabItem) => void
}) {
  const lyricsId = useId()
  const [title, setTitle] = useState(initialTitle), [prompt, setPrompt] = useState(initialPrompt)
  const [duration, setDuration] = useState(30)
  const [aiCover, setAiCover] = useState(true)
  const [sung, setSung] = useState(false), [lyrics, setLyrics] = useState(''), [language, setLanguage] = useState('it')
  const [brief, setBrief] = useState(''), [mood, setMood] = useState(''), [structure, setStructure] = useState('classic'), [instruction, setInstruction] = useState('')
  const [drafting, setDrafting] = useState(false)
  const [pending, setPending] = useState(true), [job, setJob] = useState<BackgroundJob | null>(null)
  const [result, setResult] = useState<LabItem | null>(null)
  const controller = useRef(new AbortController())
  const qc = useQueryClient(), { toast } = useToast()
  const config = useQuery({ queryKey: ['voice-lab-config'], queryFn: async () => (await voiceLabApi.config()).data })
  const music = config.data?.music_model
  const maxSeconds = music?.max_seconds ?? 600
  const minSeconds = music?.min_seconds ?? 3
  const seconds = music?.fixed_seconds ?? duration
  const quote = useVoiceLabQuote({ tool: 'music', text: prompt, seconds, model: '', dialogue: [], file: null, previewText: '', enabled: !!config.data?.configured })
  const textLength = (prompt.trim() + (sung && lyrics.trim() ? '\n\nLyrics:\n' + lyrics.trim() : '')).length
  const addTag = (tag: string) => setLyrics(v => `${v.trimEnd()}${v.trim() ? '\n\n' : ''}[${tag}]\n`.slice(0, 3000))
  const writeLyrics = async () => {
    if (drafting || brief.trim().length < 3) return
    setDrafting(true)
    try {
      const { data } = await voiceLabApi.draftLyrics({ brief: brief.trim(), language, mood, structure, seconds: Number.isFinite(seconds) ? seconds : 30, current: lyrics, instruction })
      setLyrics(data.lyrics); setInstruction('')
      void qc.invalidateQueries({ queryKey: ['credit-balance'] })
    } catch (error) {
      const detail = (error as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail
      toast({ variant: 'destructive', title: tl('Testo non creato'), description: typeof detail === 'string' ? detail : tl('Riprova tra poco.') })
    } finally { setDrafting(false) }
  }
  const fail = (error: unknown) => {
    if (controller.current.signal.aborted) return
    const detail = (error as { response?: { data?: { detail?: unknown } }; message?: string })?.response?.data?.detail
    toast({ variant: 'destructive', title: tl('Musica non creata'), description: typeof detail === 'string' ? detail : (error as Error)?.message || tl('Riprova tra poco.') })
  }
  const showResult = (finished: BackgroundJob, addToPlaylist: boolean) => {
    notifyJobsChanged()
    if (finished.status === 'cancelled') return
    const item = finished.result?.item as LabItem | undefined
    if (finished.status !== 'succeeded' || !item) throw new Error(finished.error || tl('La generazione non è stata completata.'))
    setResult(item)
    if (addToPlaylist) onGenerated?.(item)
    for (const key of ['voice-lab-items', 'audio-files', 'drive', 'credit-balance']) void qc.invalidateQueries({ queryKey: [key] })
    void jobsApi.markSeen([finished.id])
    toast({ title: tl('Brano salvato nella libreria e nei Files') })
    const coverError = (item.details as { cover_error?: string }).cover_error
    if (coverError) toast({ variant: 'destructive', title: tl('Copertina non creata'), description: coverError })
  }
  const follow = async (id: string, signal: AbortSignal, addToPlaylist: boolean) => {
    const finished = await waitForJob(id, update => { if (!signal.aborted) setJob(update) }, { signal, intervalMs: 1500 })
    if (!signal.aborted) showResult(finished, addToPlaylist)
  }
  useEffect(() => {
    const current = controller.current = new AbortController()
    void (async () => {
      try {
        const jobs = (await jobsApi.list({ kind: 'audio_lab_music' })).data
        if (current.signal.aborted) return
        const running = jobs.find(j => j.status === 'running' && j.live)
        if (running) await follow(running.id, current.signal, true)
        else {
          const finished = jobs.find(j => j.status === 'succeeded' && !j.seen_at && j.result?.item)
          if (finished) showResult(finished, false)
        }
      } catch (error) { if (!current.signal.aborted) fail(error) }
      finally { if (!current.signal.aborted) { setPending(false); setJob(null) } }
    })()
    return () => current.abort()
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const generate = async () => {
    if (pending) return
    setPending(true); setResult(null)
    const signal = controller.current.signal
    try {
      const { data } = await voiceLabApi.generate({ action: 'music', title: title.trim() || (compact ? prompt.trim().slice(0, 80) : tl('Nuovo brano')), text: prompt.trim(), seconds, instrumental: !sung, lyrics: sung ? lyrics.trim() : '', language, cover: aiCover ? 'ai' : 'none' })
      notifyJobsChanged()
      await follow(data.job_id, signal, true)
    } catch (error) { if (!signal.aborted) fail(error) }
    finally { if (!signal.aborted) { setPending(false); setJob(null) } }
  }
  return <div className={compact ? 'space-y-3 pt-2' : 'space-y-5'}>
    <fieldset disabled={pending} className={`min-w-0 ${compact ? 'space-y-3' : 'space-y-5'}`}>
      <div className="grid items-start gap-3 sm:grid-cols-[minmax(0,1fr)_9rem]">
        <label className="block space-y-2 text-sm font-semibold">{tl('Titolo (facoltativo)')}<Input maxLength={200} value={title} onChange={e => setTitle(e.target.value)} placeholder={tl('Nuovo brano')} /></label>
        <label className="block space-y-2 text-sm font-semibold">{tl('Durata in secondi')}<Input type="number" min={minSeconds} max={maxSeconds} step={1} disabled={!!music?.fixed_seconds} value={Number.isFinite(seconds) ? seconds : ''} onChange={e => setDuration(e.target.valueAsNumber)} /></label>
      </div>
      <MusicPromptEditor value={prompt} onChange={setPrompt} disabled={pending} compact={compact} />
      <div className="space-y-2">
        <SegmentedControl<'instrumental' | 'sung'> label={tl('Tipo di brano')} value={sung ? 'sung' : 'instrumental'} onChange={value => setSung(value === 'sung')}
          options={[{ value: 'instrumental', label: tl('Strumentale'), disabled: pending }, { value: 'sung', label: tl('Cantato'), disabled: pending }]} />
        {sung && <div className={`grid items-start gap-4 rounded-2xl bg-[var(--ds-well)] ${compact ? 'p-3' : 'grid-cols-[repeat(auto-fit,minmax(min(100%,16rem),1fr))] p-4 sm:p-5'}`}>
          <div className="min-w-0 space-y-2">
            <label className="block text-sm font-semibold" htmlFor={lyricsId}>{tl('Testo della canzone')}</label>
            <Textarea id={lyricsId} className={compact ? 'min-h-40' : 'min-h-52'} maxLength={3000} placeholder={tl('Scrivi il testo qui oppure fallo preparare dall\'assistente. Usa [Strofa], [Ritornello] per guidare la struttura.')} value={lyrics} onChange={e => setLyrics(e.target.value)} />
            <div className="flex flex-wrap items-center gap-1">
              {['Strofa', 'Ritornello', 'Bridge', 'Finale'].map(tag => <Button key={tag} type="button" tone="neutral" surface="ghost" density="compact" onClick={() => addTag(tag)}>+ {tl(tag)}</Button>)}
              {textLength > 4100 && <span role="alert" className="text-xs text-[var(--brand-red-text)]">{tl('Descrizione e testo insieme possono contenere al massimo 4100 caratteri.')}</span>}
            </div>
          </div>
          <div className="min-w-0 space-y-2">
            <h3 className="text-sm font-semibold">{tl('Assistente testi')}</h3>
            <Input aria-label={tl('Di cosa parla la canzone')} placeholder={tl('Tema della canzone')} maxLength={800} value={brief} onChange={e => setBrief(e.target.value)} />
            <div className="grid gap-2 sm:grid-cols-2">
              <Select aria-label={tl('Lingua del testo')} density="compact" value={language} onChange={e => setLanguage(e.target.value)}>
                {[['it', 'Italiano'], ['en', 'Inglese'], ['es', 'Spagnolo'], ['fr', 'Francese'], ['de', 'Tedesco']].map(([id, name]) => <option key={id} value={id}>{tl(name)}</option>)}
              </Select>
              <Select aria-label={tl('Struttura')} density="compact" value={structure} onChange={e => setStructure(e.target.value)}>
                {[['classic', 'Strofe e ritornello'], ['short', 'Breve: strofa e ritornello'], ['ballad', 'Ballata'], ['rap', 'Rap'], ['nursery', 'Filastrocca'], ['anthem', 'Inno corale']].map(([id, name]) => <option key={id} value={id}>{tl(name)}</option>)}
              </Select>
            </div>
            <Input aria-label={tl('Atmosfera del testo')} placeholder={tl('Atmosfera (facoltativa)')} maxLength={300} value={mood} onChange={e => setMood(e.target.value)} />
            {lyrics.trim() && <Input aria-label={tl('Cosa cambiare nel testo')} placeholder={tl('Cosa cambiare nel testo')} maxLength={400} value={instruction} onChange={e => setInstruction(e.target.value)} />}
            <Button type="button" tone="neutral" surface="solid" density="compact" disabled={drafting || brief.trim().length < 3} onClick={() => void writeLyrics()}>
              {drafting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Wand2 className="h-4 w-4" />}{tl(drafting ? 'Scrivo il testo…' : lyrics.trim() ? 'Riscrivi il testo' : 'Scrivi il testo')}
            </Button>
          </div>
        </div>}
      </div>
      <details className="text-sm"><summary className="cursor-pointer text-[var(--text-secondary)]">{tl('Opzioni')}</summary>
        <label className="mt-2 flex items-center gap-2"><input type="checkbox" checked={aiCover} onChange={e => setAiCover(e.target.checked)} />{tl('Genera copertina')}</label>
        {music && <p className="mt-2 text-xs text-[var(--text-secondary)]">{tl('Modello: {0} · {1}', music.label, music.price_note)}{music.fixed_seconds ? ` · ${tl('durata fissa {0} s', music.fixed_seconds)}` : ''}</p>}
      </details>
    </fieldset>
    {!config.isLoading && !config.isError && !config.data?.configured && <p role="status" className="text-xs">{tl('La generazione musicale non è ancora configurata.')}</p>}
    {config.isError && <Button tone="neutral" surface="ghost" density="compact" onClick={() => void config.refetch()}>{tl('Riprova connessione')}</Button>}
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p aria-live="polite" className="text-sm text-[var(--text-secondary)]">{quote.loading ? tl('Calcolo dei crediti…') : quote.error || (quote.data ? tl('Costo stimato{0}: {1} crediti', aiCover ? tl(' con copertina') : '', (quote.data.credits + (aiCover ? config.data?.cover_credits || 0 : 0)).toLocaleString('it-IT', { maximumFractionDigits: 2 })) : '')}</p>
      <Button tone="accent" surface="solid" className="ml-auto" disabled={pending || drafting || !config.data?.configured || !prompt.trim() || (sung && !lyrics.trim()) || textLength > 4100 || !Number.isInteger(seconds) || seconds < minSeconds || seconds > maxSeconds || !quote.data || quote.loading || !!quote.error} onClick={() => void generate()}>
        {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Music className="h-4 w-4" />}{tl(pending ? 'Generazione in corso…' : 'Genera musica')}
      </Button>
    </div>
    {pending && <p role="status" className="text-xs text-[var(--text-secondary)]">{job?.progress_label || tl('Verifico le generazioni in corso…')} {job && tl('Il brano sarà salvato nella libreria anche se esci.')}</p>}
    {job && <Button tone="neutral" surface="ghost" density="compact" onClick={() => void cancelJob(job.id)}>{tl('Annulla generazione')}</Button>}
    {result && <div className="flex items-center gap-2"><AudioCover url={result.cover_url} className="h-12 w-12 rounded-xl" /><span className="min-w-0 flex-1 truncate text-xs">{result.title}</span><Button tone="neutral" surface="ghost" density="compact" onClick={() => onPlay(result)}>{tl('Ascolta')}</Button></div>}
  </div>
}
