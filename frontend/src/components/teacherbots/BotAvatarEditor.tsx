import { useEffect, useId, useRef, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { Button, Select, Textarea } from '@/design'
import { Box, Loader2, RotateCcw, Sparkles } from '@/components/icons'
import { BOT_MASCOTS, DEFAULT_BOT_AVATAR, MARINO_AVATAR, MARINO_ID, generateBotAvatar, listBotAvatars, styleBotAvatar, type BotAvatarStyle } from '@/lib/botAvatar'
import { jobsApi } from '@/lib/api'
import { cancelJob, notifyJobsChanged } from '@/lib/backgroundJobs'
import { tl } from '@/i18n/tl'
import { useNavigate } from 'react-router-dom'
import { BotAvatar } from './BotAvatar'

const labels = { robot: 'Robot', fox: 'Volpe', alien: 'Alieno' } as const

export function BotAvatarEditor({ appearance, onChange, styling, onStylingChange, draftKey, compact = false }: {
  appearance: BotAvatarStyle | null
  onChange: (style: BotAvatarStyle | null) => void
  styling: boolean
  onStylingChange: (pending: boolean) => void
  draftKey: string
  compact?: boolean
}) {
  const navigate = useNavigate()
  const [instructions, setInstructions] = useState('')
  const instructionId = useId()
  const applied = useRef<string>()
  const library = useQuery({ queryKey: ['bot-avatar-library'], queryFn: async () => (await listBotAvatars()).data })
  const reloadLibrary = library.refetch
  const jobs = useQuery({
    queryKey: ['bot-avatar-meshy', draftKey],
    queryFn: async () => (await jobsApi.list({ kind: 'bot_avatar_meshy', resource_id: draftKey })).data,
    refetchInterval: query => query.state.data?.some(item => item.status === 'running') ? 1600 : false,
  })
  const job = jobs.data?.find(item => !item.seen_at)
  const readyModel = job?.status === 'succeeded' && typeof job.result?.model_id === 'string' ? job.result.model_id : null
  useEffect(() => {
    if (!job || !readyModel || applied.current === job.id) return
    applied.current = job.id
    onChange({ ...(appearance ?? DEFAULT_BOT_AVATAR), model_id: readyModel })
    void jobsApi.markSeen([job.id]).then(() => jobs.refetch()).catch(() => undefined)
    void reloadLibrary()
    notifyJobsChanged()
  }, [job, readyModel, appearance, onChange, jobs, reloadLibrary])

  const generate = useMutation({
    mutationFn: () => generateBotAvatar(instructions.trim(), draftKey),
    onSuccess: async () => { notifyJobsChanged(); await jobs.refetch() },
  })
  const style = useMutation({
    mutationFn: () => styleBotAvatar(instructions.trim(), appearance ?? DEFAULT_BOT_AVATAR),
    onMutate: () => onStylingChange(true),
    onSuccess: ({ data }) => onChange(data),
    onSettled: () => onStylingChange(false),
  })
  const error = (style.error || generate.error) as { response?: { status?: number; data?: { detail?: unknown } } } | null
  const detail = error?.response?.data?.detail
  const busy = styling || style.isPending
  const generating = generate.isPending || job?.status === 'running'
  const currentMascot = appearance?.model_id ? null : appearance?.mascot ?? 'robot'

  return <section className={`grid items-start gap-4 rounded-[var(--card-radius)] bg-[var(--ds-well)] p-4 text-[var(--text-primary)] ${compact ? 'sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]' : 'mb-5 xl:grid-cols-2'}`}>
    <BotAvatar appearance={appearance} pose={busy ? 'thinking' : 'idle'} interactive
      label={tl('Anteprima avatar 3D')} className={`w-full rounded-2xl bg-[var(--ds-well-tile)] ${compact ? 'h-40 sm:h-60' : 'h-[clamp(16rem,39dvh,23rem)]'}`} />
    <div className="min-w-0 space-y-3">
      <h3 className="text-base font-semibold">{tl('Mascotte 3D')}</h3>
      <div role="group" aria-label={tl('Scegli una mascotte')} className="flex flex-wrap gap-1">
        <Button type="button" density="compact" tone="neutral" surface="ghost" aria-pressed={appearance?.model_id === MARINO_ID}
          className={appearance?.model_id === MARINO_ID ? 'ds-selected' : ''} disabled={busy || generating}
          onClick={() => onChange(MARINO_AVATAR)}>Marino</Button>
        {Object.keys(labels).map(key => {
          const mascot = key as keyof typeof labels
          return <Button key={key} type="button" density="compact" tone="neutral" surface="ghost" aria-pressed={currentMascot === mascot}
            className={currentMascot === mascot ? 'ds-selected' : ''} disabled={busy || generating}
            onClick={() => { style.reset(); generate.reset(); onChange(BOT_MASCOTS[mascot]) }}>{tl(labels[mascot])}</Button>
        })}
        {appearance?.model_id && appearance.model_id !== MARINO_ID && <span className="inline-flex items-center gap-1.5 px-2 text-sm"><Box className="h-4 w-4" />Meshy</span>}
      </div>
      {!!library.data?.length && <label className="block space-y-1 text-sm">
        <span>{tl('Mascotte create con Meshy')}</span>
        <Select value={appearance?.model_id ?? ''} disabled={busy || generating} onChange={event => {
          if (event.target.value) onChange({ ...(appearance ?? DEFAULT_BOT_AVATAR), model_id: event.target.value })
        }}>
          <option value="" disabled>{tl('Scegli un modello')}</option>
          {library.data.map(model => <option key={model.id} value={model.id}>{model.name}</option>)}
        </Select>
      </label>}
      <label htmlFor={instructionId} className="block text-sm text-[var(--text-secondary)]">{tl('Descrivi la mascotte che vuoi')}</label>
      <Textarea id={instructionId} rows={3} maxLength={600} value={instructions} disabled={busy || generating} onChange={event => {
        setInstructions(event.target.value)
        if (style.isError || style.isSuccess) style.reset()
        if (generate.isError) generate.reset()
      }} placeholder={tl('Es. una volpe spaziale con una tuta turchese e cuffie gialle')} />
      <div className="flex flex-wrap gap-2">
        <Button type="button" density="compact" tone="accent" surface="solid" disabled={busy || generating || !!appearance?.model_id || instructions.trim().length < 3}
          onClick={() => style.mutate()}>
          {busy ? <Loader2 className="animate-spin" /> : <Sparkles />}
          {tl(busy ? 'Sto stilizzando…' : 'Stilizza')}
        </Button>
        <Button type="button" density="compact" tone="neutral" surface="outline" disabled={busy || generating}
          onClick={() => navigate('/teacher/ai-3d?avatar=1')}><Box />{tl('Crea in AI 3D')}</Button>
        <Button type="button" density="compact" tone="neutral" surface="ghost" disabled={!appearance || busy || generating} onClick={() => {
          style.reset()
          onChange(null)
        }}><RotateCcw />{tl('Ripristina')}</Button>
      </div>
      <p className="text-xs leading-5 text-[var(--text-secondary)]">{tl('Crea e gestisci il modello in AI 3D, poi selezionalo dalla libreria delle mascotte.')}</p>
      {generating && <div className="space-y-2">
        <p role="status" className="flex items-center gap-2 text-sm"><Loader2 className="h-4 w-4 animate-spin" />{job?.progress_label || tl('Avvio la generazione…')}</p>
        {job && <Button type="button" density="compact" tone="neutral" surface="ghost" onClick={() => void cancelJob(job.id).then(() => jobs.refetch())}>{tl('Annulla generazione')}</Button>}
      </div>}
      {job?.status === 'failed' && <p role="status" className="text-sm text-[var(--brand-red-text)]">{job.error || tl('Meshy non ha completato la mascotte.')}</p>}
      {style.isSuccess && <p role="status" className="text-xs text-[var(--text-secondary)]">{tl('Anteprima aggiornata. Salva le modifiche per applicare lo stile.')}</p>}
      {error && <p role="alert" className="text-sm text-[var(--brand-red-text)]">
        {error.response?.status === 402 ? tl('Crediti insufficienti.') : typeof detail === 'string' ? detail : tl('Impossibile elaborare lo stile dell’avatar. Riprova.')}
      </p>}
    </div>
  </section>
}
