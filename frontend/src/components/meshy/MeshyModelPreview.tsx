import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Box, Download, Loader2, Sparkles } from '@/components/icons'
import {
  Button, Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader,
  DialogTitle, DialogTrigger, SegmentedControl,
} from '@/design'
import { tl } from '@/i18n/tl'
import { meshyApi, type BackgroundJob } from '@/lib/api'
import { cancelJob, notifyJobsChanged } from '@/lib/backgroundJobs'
import { AVATAR_CUSTOMIZATION_ENABLED, downloadBotAvatar } from '@/lib/botAvatar'
import { ensureAvatarFace } from '@/components/teacherbots/avatarFaceCapture'
import { AvatarFaceDialog } from './AvatarFaceDialog'

const clipLabels: Record<string, string> = {
  idle: 'Riposo',
  talk: 'Gesti',
  listening: 'Ascolto',
  wave: 'Saluto',
  walk: 'Camminata',
}

const remeshTargets = ['10000', '30000', '100000'].map(value => ({
  value,
  label: Number(value).toLocaleString('it-IT'),
}))

export function MeshyModelPreview({ taskId, glb, urls, label, onRemeshed }: {
  taskId: string
  glb: string
  urls: Record<string, string | undefined>
  label: string
  onRemeshed: (job: BackgroundJob) => void
}) {
  const client = useQueryClient()
  const [targetPolycount, setTargetPolycount] = useState('30000')
  const [remeshOpen, setRemeshOpen] = useState(false)
  const requestedRemesh = useRef<string>()
  const query = useQuery({
    queryKey: ['meshy-model-avatar', taskId],
    queryFn: async () => (await meshyApi.modelAvatar(taskId)).data,
    refetchInterval: query => {
      const state = query.state.data
      return state?.job?.status === 'running' || state?.remesh_job?.status === 'running' ? 2000 : false
    },
  })
  const remesh = useMutation({
    mutationFn: () => meshyApi.remeshModel(taskId, Number(targetPolycount)),
    onSuccess: async ({ data }) => {
      requestedRemesh.current = data.job_id
      setRemeshOpen(false)
      notifyJobsChanged()
      await query.refetch()
    },
  })
  const animate = useMutation({
    mutationFn: () => meshyApi.animateModel(taskId),
    onSuccess: async () => {
      notifyJobsChanged()
      await query.refetch()
    },
  })
  const modelId = query.data?.model_id
  const clips = query.data?.clips
  const [selectedClip, setSelectedClip] = useState('idle')
  const [preview, setPreview] = useState<{ url: string; animated: boolean } | null>(null)
  const [previewError, setPreviewError] = useState(false)
  // «Volto vivo» is part of making the avatar: prepared automatically once the model is animated.
  const [face, setFace] = useState<{ state: 'preparing' | 'ready' | 'error'; version: number; force: number }>({ state: 'preparing', version: 0, force: 0 })
  const animated = !!clips?.length
  const job = query.data?.job
  const running = job?.status === 'running'
  const remeshJob = query.data?.remesh_job
  const remeshing = remeshJob?.status === 'running'
  const remeshResult = remeshJob?.status === 'succeeded' && remeshJob.result?.model_urls?.glb ? remeshJob : null
  const remeshError = remesh.error as { response?: { data?: { detail?: unknown } } } | null
  const remeshDetail = remeshError?.response?.data?.detail
  const remeshMessage = remeshError
    ? typeof remeshDetail === 'string' ? remeshDetail : tl('Impossibile avviare la rimagliatura.')
    : remeshJob?.status === 'failed' || remeshJob?.status === 'interrupted' ? remeshJob.error : null
  const error = animate.error as { response?: { data?: { detail?: string } } } | null
  const jobError = job?.status === 'failed' || job?.status === 'interrupted' ? job.error : null
  const message = error?.response?.data?.detail || (error && tl('Impossibile avviare le animazioni.')) ||
    (previewError && tl('Impossibile caricare l’avatar dalla libreria.')) || jobError || query.data?.avatar_error

  useEffect(() => {
    if (!remeshResult || remeshResult.id !== requestedRemesh.current) return
    requestedRemesh.current = undefined
    onRemeshed(remeshResult)
    notifyJobsChanged()
  }, [remeshResult, onRemeshed])

  useEffect(() => {
    if (!modelId) return
    const abort = new AbortController()
    let url: string | undefined
    void downloadBotAvatar(modelId, abort.signal).then(({ data }) => {
      if (abort.signal.aborted) return
      url = URL.createObjectURL(new Blob([data], { type: 'model/gltf-binary' }))
      setPreview({ url, animated })
      setPreviewError(false)
      if (!animated || !AVATAR_CUSTOMIZATION_ENABLED) return
      setFace(current => ({ ...current, state: 'preparing' }))
      void ensureAvatarFace(modelId, data, face.force > 0).then(() => {
        if (!abort.signal.aborted) setFace(current => ({ ...current, state: 'ready', version: current.version + 1 }))
      }).catch(() => { if (!abort.signal.aborted) setFace(current => ({ ...current, state: 'error' })) })
    }).catch(() => {
      if (!abort.signal.aborted) setPreviewError(true)
    })
    void client.invalidateQueries({ queryKey: ['bot-avatar-library'] })
    return () => {
      abort.abort()
      if (url) URL.revokeObjectURL(url)
    }
  }, [modelId, animated, client, face.force]) // eslint-disable-line react-hooks/exhaustive-deps

  const readyPreview = preview?.animated === animated ? preview.url : null
  const source = readyPreview || meshyApi.proxyAssetUrl(glb)
  const busy = animate.isPending || running || remesh.isPending || remeshing
  const activeJob = running ? job : remeshing ? remeshJob : null
  const downloads = Object.entries(urls).filter((entry): entry is [string, string] => !!entry[1]).map(([format, url]) => ({
    format,
    title: format === 'glb' && animated ? tl('GLB di base') : format.toUpperCase(),
    url: format === 'glb' && readyPreview && !animated ? readyPreview : meshyApi.proxyAssetUrl(url),
    filename: `${label}.${format}`,
  }))
  if (animated && readyPreview) {
    downloads.unshift({ format: 'animated', title: tl('GLB animato'), url: readyPreview, filename: `${label}-animato.glb` })
  }

  return <div className="w-full">
    {/* @ts-expect-error model-viewer is a registered custom element */}
    <model-viewer key={source} src={source} alt={label} camera-controls="" auto-rotate={animated ? undefined : ''}
      animation-name={animated && readyPreview ? selectedClip : undefined} autoplay={animated && readyPreview ? '' : undefined}
      environment-image="neutral" shadow-intensity="1.4" shadow-softness="0.6" exposure="1.05"
      style={{ display: 'block', width: '100%', height: '420px', background: 'transparent' }} />
    <div className="space-y-2 bg-[var(--ds-popover-solid)] p-3 text-[var(--text-primary)]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {animated && <SegmentedControl label={tl('Animazioni del corpo')} density="compact"
          value={selectedClip} onChange={setSelectedClip}
          options={clips.map(clip => ({ value: clip, label: tl(clipLabels[clip] ?? clip), disabled: !readyPreview }))} />}
        {AVATAR_CUSTOMIZATION_ENABLED && query.data?.available && !animated && <div className="flex flex-wrap items-center gap-2">
          <Button type="button" tone="accent" surface="solid" density="compact" disabled={busy} onClick={() => animate.mutate()}>
            {animate.isPending || running ? <Loader2 className="animate-spin" /> : <Sparkles />}
            {tl('Anima')}
          </Button>
          {!running && !remeshing && <span className="text-xs text-[var(--text-secondary)]">{tl('Fino a 18 crediti Meshy')}</span>}
        </div>}
        <div className="ml-auto flex flex-wrap items-center gap-1">
          {AVATAR_CUSTOMIZATION_ENABLED && modelId && animated && <AvatarFaceDialog modelId={modelId} version={face.version} state={face.state}
            onRetry={() => setFace(current => ({ ...current, force: current.force + 1 }))} />}
          {query.data?.available && <Dialog open={remeshOpen} onOpenChange={open => {
            setRemeshOpen(open)
            if (open) remesh.reset()
          }}>
            <DialogTrigger asChild>
              <Button type="button" tone="neutral" surface="ghost" density="compact" disabled={busy}>
                {remesh.isPending || remeshing ? <Loader2 className="animate-spin" /> : <Box />}
                {tl('Rimaglia')}
              </Button>
            </DialogTrigger>
            <DialogContent size="sm">
              <DialogHeader>
                <DialogTitle>{tl('Rimaglia modello')}</DialogTitle>
                <DialogDescription>{tl('Crea una copia con meno poligoni. Costo 5 crediti Meshy.')}</DialogDescription>
              </DialogHeader>
              <div className="space-y-2">
                <p className="text-sm text-[var(--text-secondary)]">{tl('Triangoli obiettivo')}</p>
                <SegmentedControl label={tl('Triangoli obiettivo')} density="compact"
                  value={targetPolycount} onChange={setTargetPolycount}
                  options={remeshTargets.map(option => ({ ...option, disabled: busy }))} />
                {remeshError && remeshMessage && <p role="alert" className="text-sm text-[var(--brand-red-text)]">{remeshMessage}</p>}
              </div>
              <DialogFooter>
                <DialogClose asChild><Button type="button" tone="neutral" surface="ghost">{tl('Annulla')}</Button></DialogClose>
                <Button type="button" tone="accent" surface="solid" disabled={busy} onClick={() => remesh.mutate()}>
                  {remesh.isPending && <Loader2 className="animate-spin" />}{tl('Rimaglia')}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>}
          {downloads.length > 0 && <Dialog>
            <DialogTrigger asChild>
              <Button type="button" tone="neutral" surface="ghost" density="compact"><Download />{tl('Scarica')}</Button>
            </DialogTrigger>
            <DialogContent size="sm">
              <DialogHeader>
                <DialogTitle>{tl('Scarica modello')}</DialogTitle>
                <DialogDescription className="truncate">{label}</DialogDescription>
              </DialogHeader>
              <div className="grid gap-1 rounded-[var(--card-radius)] bg-[var(--ds-well)] p-1">
                {downloads.map(item => <DialogClose asChild key={item.format}>
                  <Button asChild tone="neutral" surface="ghost" className="justify-between">
                    <a href={item.url} target="_blank" rel="noreferrer" download={item.filename}>{item.title}<Download /></a>
                  </Button>
                </DialogClose>)}
              </div>
            </DialogContent>
          </Dialog>}
        </div>
      </div>
      {activeJob && <div className="flex flex-wrap items-center justify-between gap-2">
        <p role="status" className="text-xs text-[var(--text-secondary)]">{activeJob.progress_label}</p>
        <Button type="button" tone="neutral" density="compact" surface="ghost"
          onClick={() => void cancelJob(activeJob.id).then(() => query.refetch())}>{tl('Interrompi')}</Button>
      </div>}
      {(modelId || remeshResult) && <div className="flex flex-wrap items-center gap-x-3">
        {AVATAR_CUSTOMIZATION_ENABLED && modelId && <span role="status" className="text-xs text-[var(--text-secondary)]">
          {tl(animated ? (face.state === 'ready' ? 'Animazioni e volto vivo · In libreria avatar' : face.state === 'preparing' ? 'Animazioni del corpo · Preparo il volto…' : 'Animazioni del corpo · Volto non pronto') : 'In libreria avatar')}
        </span>}
        {remeshResult && <Button type="button" tone="neutral" density="compact" surface="ghost" onClick={() => onRemeshed(remeshResult)}>
          {tl('Apri copia rimagliata')}
        </Button>}
      </div>}
      {!remeshOpen && remeshMessage && <p role="alert" className="text-xs text-[var(--brand-red-text)]">{remeshMessage}</p>}
      {query.data?.available === false && <p className="text-xs text-[var(--text-secondary)]">
        {AVATAR_CUSTOMIZATION_ENABLED
          ? tl('Per rimagliare o animare questo modello, aprilo con l’account che lo ha generato.')
          : tl('Per rimagliare questo modello, aprilo con l’account che lo ha generato.')}
      </p>}
      {AVATAR_CUSTOMIZATION_ENABLED && message && <p role="alert" className="text-xs text-[var(--brand-red-text)]">{message}</p>}
    </div>
  </div>
}
