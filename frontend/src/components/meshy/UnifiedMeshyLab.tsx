import { SectionHeading } from '@/design/primitives/SectionHeading'
import { useOpenParam } from '@/lib/useOpenParam'
import '@google/model-viewer'
import { useEffect, useRef, useState } from 'react'
import { takeHandoff } from '@/lib/platformHandoff'
import {
  AlertCircle, Box, CheckCircle2, ChevronDown, Download, ImagePlus,
  Loader2, RotateCcw, Share2, Sparkles, Square, Trash2, X,
} from '@/components/icons'
import {
  jobsApi, meshyApi, type BackgroundJob,
  type MeshyAiModel, type MeshyGenerationOptions,
} from '@/lib/api'
import { cancelJob, notifyJobsChanged, useTicker } from '@/lib/backgroundJobs'
import { AVATAR_CUSTOMIZATION_ENABLED } from '@/lib/botAvatar'
import { Button } from '@/design/primitives/Button'
import { Switch } from '@/components/ui/switch'
import { tl } from '@/i18n/tl'
import { MeshyModelPreview } from './MeshyModelPreview'

type TaskStatus = 'PENDING' | 'IN_PROGRESS' | 'SUCCEEDED' | 'FAILED' | 'EXPIRED'
type TaskType = 'text' | 'image'

interface Task3D {
  id: string
  status: TaskStatus
  progress: number
  model_urls?: Record<string, string | undefined>
  thumbnail_url?: string
  task_error?: { message?: string }
  error?: { message?: string }
}

interface ReferenceImage {
  base64: string
  mime: string
  preview: string
  name: string
}

interface Asset3D {
  id: string
  label: string
  mode: string
  glbUrl: string
  modelUrls?: Record<string, string | undefined>
  thumbnailUrl?: string
  createdAt: string
}

interface Props {
  sessionId?: string
  student?: boolean
}

const DEFAULT_OPTIONS: MeshyGenerationOptions = {
  ai_model: 'meshy-7.1',
  model_type: 'standard',
  geometry_resolution: 'standard',
  should_texture: true,
  enable_pbr: true,
  texture_resolution: '2k',
  should_remesh: false,
  topology: 'triangle',
  target_polycount: 30000,
  pose_mode: '',
  image_enhancement: true,
  auto_size: false,
  alpha_thumbnail: false,
  target_formats: ['glb', 'obj', 'fbx', 'stl', 'usdz'],
}

const MODEL_OPTIONS: Array<{ value: MeshyAiModel; label: string; note: string }> = [
  { value: 'meshy-7.1', label: 'Meshy 7.1', note: tl("modello stabile selezionato") },
  { value: 'latest', label: 'Latest', note: tl("oggi equivale a Meshy 7.1") },
  { value: 'meshy-6', label: 'Meshy 6', note: tl("generazione standard") },
  { value: 'meshy-6-lite', label: 'Meshy 6 Lite', note: tl("più rapido ed economico") },
]

// Light-blue photo studio: soft vignette plus a brighter floor pool, so the contact shadow reads and any model stands out.
const STAGE_BACKGROUND: React.CSSProperties = {
  background: 'radial-gradient(ellipse 62% 24% at 50% 80%, rgba(255,255,255,0.8), rgba(255,255,255,0) 72%), radial-gradient(ellipse 125% 105% at 50% 32%, #e6f3fc 0%, #c2e0f5 52%, #8dbfe3 100%)',
}
const FORMAT_OPTIONS = ['glb', 'obj', 'fbx', 'stl', 'usdz', '3mf'] as const
const INPUT_CLASS = 'h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-700 outline-none focus:border-violet-400 focus:ring-4 focus:ring-violet-100 disabled:bg-slate-100 disabled:text-slate-400'

function loadAssets(key: string): Asset3D[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(key) || '[]') as Asset3D[]
    return Array.isArray(parsed) ? parsed.filter(asset => asset.glbUrl) : []
  } catch {
    return []
  }
}

function saveAssets(key: string, assets: Asset3D[]) {
  localStorage.setItem(key, JSON.stringify(assets))
}

function errorMessage(error: unknown) {
  return (error as { response?: { data?: { detail?: string } } })?.response?.data?.detail || tl("Generazione non riuscita")
}

function assetFromJob(job: BackgroundJob, mode: 'txt23d' | 'img23d' | 'remesh'): Asset3D | null {
  const urls = job.result?.model_urls
  const id = job.result?.task_id || job.resource_id
  if (job.status !== 'succeeded' || typeof id !== 'string' || typeof urls?.glb !== 'string') return null
  return {
    id,
    label: job.description || tl('Modello 3D'),
    mode,
    glbUrl: urls.glb,
    modelUrls: urls,
    thumbnailUrl: job.result?.thumbnail_url ?? undefined,
    createdAt: job.finished_at || job.created_at,
  }
}

export default function UnifiedMeshyLab({ sessionId, student = false }: Props) {
  const assetKey = student ? `student_3d_assets_${sessionId || 'session'}` : 'teacher_3d_assets'
  const fileRef = useRef<HTMLInputElement>(null)
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const [prompt, setPrompt] = useState(() => (student ? null : takeHandoff(['models3d_ai']))?.brief.slice(0, 600) ?? '')
  const [reference, setReference] = useState<ReferenceImage | null>(null)
  const [options, setOptions] = useState<MeshyGenerationOptions>(DEFAULT_OPTIONS)
  const [asAvatar, setAsAvatar] = useState(() => AVATAR_CUSTOMIZATION_ENABLED
    && new URLSearchParams(window.location.search).get('avatar') === '1')
  const [task, setTask] = useState<Task3D | null>(null)
  const [taskId, setTaskId] = useState<string | null>(null)
  const [taskType, setTaskType] = useState<TaskType>('text')
  const [selectedModel, setSelectedModel] = useState('meshy-7.1')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [assets, setAssets] = useState<Asset3D[]>(() => loadAssets(assetKey))
  const linkedAsset = useOpenParam('asset')
  const [viewingAsset, setViewingAsset] = useState<Asset3D | null>(() => (linkedAsset ? loadAssets(assetKey).find(a => a.id === linkedAsset) ?? null : null))
  const [toast, setToast] = useState<string | null>(null)
  // Background job following the Meshy task: phase label, elapsed time and the stop button.
  const [jobId, setJobId] = useState<string | null>(null)
  const [jobInfo, setJobInfo] = useState<{ label?: string | null; startedAt: number } | null>(null)

  const actualModel = options.model_type === 'smart-topology' ? 'meshy-t2' : options.ai_model
  const estimatedCredits = (() => {
    let value = actualModel === 'meshy-6-lite' || actualModel === 'meshy-t2' ? 5 : 20
    if (reference && options.should_texture) value += options.texture_resolution === '8k' ? 15 : 10
    if (asAvatar && !reference) value += 10
    if (asAvatar) value += 18 // rig check, rig and up to four animation clips
    if (options.geometry_resolution !== 'standard') value += 5
    return value
  })()

  function setOption<K extends keyof MeshyGenerationOptions>(key: K, value: MeshyGenerationOptions[K]) {
    setOptions(current => ({ ...current, [key]: value }))
  }

  function resetResult() {
    if (pollRef.current) clearInterval(pollRef.current)
    setJobId(null)
    setJobInfo(null)
    setTask(null)
    setTaskId(null)
    setViewingAsset(null)
    setError(null)
  }

  function handleFile(file: File) {
    if (!['image/jpeg', 'image/png'].includes(file.type)) {
      setError(tl("Carica un file JPG o PNG"))
      return
    }
    if (file.size > 10 * 1024 * 1024) {
      setError(tl("L’immagine non può superare 10 MB"))
      return
    }
    const reader = new FileReader()
    reader.onload = event => {
      const preview = String(event.target?.result || '')
      setReference({ base64: preview.split(',')[1], mime: file.type, preview, name: file.name })
      setError(null)
    }
    reader.readAsDataURL(file)
  }

  function chooseModel(value: MeshyAiModel) {
    setOptions(current => ({
      ...current,
      ai_model: value,
      geometry_resolution: value === 'meshy-7.1' || value === 'latest' ? current.geometry_resolution : 'standard',
      texture_resolution: value === 'meshy-6-lite' ? '2k' : current.texture_resolution,
    }))
  }

  function chooseModelType(value: MeshyGenerationOptions['model_type']) {
    setOptions(current => ({
      ...current,
      model_type: value,
      geometry_resolution: value === 'smart-topology' ? 'standard' : current.geometry_resolution,
      topology: value === 'smart-topology' ? 'triangle' : current.topology,
      target_polycount: value === 'smart-topology' ? 4000 : Math.max(current.target_polycount, 30000),
      should_remesh: value === 'smart-topology' ? false : current.should_remesh,
    }))
  }

  async function generate() {
    if (!prompt.trim() && !reference) return
    resetResult()
    setLoading(true)
    try {
      const response = await meshyApi.generate3D({
        prompt: prompt.trim() || undefined,
        image_data: reference?.base64,
        image_mime: reference?.mime,
        as_avatar: asAvatar,
        options: asAvatar ? { ...options, target_polycount: 10000, topology: 'triangle',
          should_remesh: options.model_type === 'standard', pose_mode: options.pose_mode || 't-pose' } : options,
      })
      setTaskId(response.data.task_id)
      setTaskType(response.data.task_type)
      setSelectedModel(response.data.ai_model)
      setTask({ id: response.data.task_id, status: 'PENDING', progress: 0 })
      setJobId(response.data.job_id || null)
      setJobInfo({ startedAt: Date.now() })
      notifyJobsChanged()
    } catch (generationError) {
      setError(errorMessage(generationError))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (!taskId || ['SUCCEEDED', 'FAILED', 'EXPIRED'].includes(task?.status || '')) return
    const fetchStatus = taskType === 'image' ? meshyApi.getImageTo3DStatus : meshyApi.getTextTo3DStatus
    let active = true
    const poll = async () => {
      try {
        if (jobId) {
          const { data: job } = await jobsApi.get(jobId)
          if (!active) return
          setJobInfo({ startedAt: new Date(job.created_at).getTime(), label: job.progress_label })
          if (job.status === 'running') {
            setTask({ id: taskId, status: 'IN_PROGRESS', progress: Math.round((job.progress || 0) * 100) })
          } else if (job.status === 'succeeded') {
            setTask({ id: taskId, status: 'SUCCEEDED', progress: 100, model_urls: job.result?.model_urls, thumbnail_url: job.result?.thumbnail_url })
          } else {
            setTask({ id: taskId, status: 'FAILED', progress: 0, task_error: { message: job.error ?? undefined } })
          }
          return
        }
        const response = await fetchStatus(taskId)
        if (active) setTask(response.data as Task3D)
      } catch {
        // A temporary network error is retried on the next poll.
      }
    }
    void poll()
    pollRef.current = setInterval(poll, 5000)
    return () => {
      active = false
      if (pollRef.current) clearInterval(pollRef.current)
    }
  }, [taskId, taskType, task?.status, jobId])

  useEffect(() => {
    if (task?.status !== 'SUCCEEDED' || !task.model_urls?.glb) return
    const asset: Asset3D = {
      id: task.id,
      label: prompt.trim() || reference?.name || tl("Modello 3D"),
      mode: taskType === 'image' ? 'img23d' : 'txt23d',
      glbUrl: task.model_urls.glb,
      modelUrls: task.model_urls,
      thumbnailUrl: task.thumbnail_url,
      createdAt: new Date().toISOString(),
    }
    setAssets(current => {
      if (current.some(item => item.id === asset.id)) return current
      const next = [asset, ...current]
      saveAssets(assetKey, next)
      return next
    })
  }, [task?.status, task?.id, assetKey, prompt, reference?.name, taskType])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      for (const [kind, type] of [['meshy_text_to_3d', 'text'], ['meshy_image_to_3d', 'image'], ['meshy_remesh', 'remesh']] as const) {
        let jobs: BackgroundJob[] = []
        try { jobs = (await jobsApi.list({ kind })).data } catch { continue }
        if (cancelled) return
        const running = jobs.find(job => job.status === 'running' && job.resource_id)
        const runningTaskId = running?.resource_id
        if (runningTaskId && !taskId && type !== 'remesh') {
          setJobId(running.id)
          setJobInfo({ label: running.progress_label, startedAt: new Date(running.created_at).getTime() })
          setTaskId(runningTaskId)
          setTaskType(type)
          setTask({ id: runningTaskId, status: 'IN_PROGRESS', progress: Math.round((running.progress || 0) * 100) })
        }
        const mode = type === 'image' ? 'img23d' : type === 'text' ? 'txt23d' : 'remesh'
        const finished = jobs.map(job => assetFromJob(job, mode)).filter((asset): asset is Asset3D => !!asset)
        if (finished.length) {
          const linked = finished.find(asset => asset.id === linkedAsset)
          if (linked) setViewingAsset(current => current ?? linked)
          setAssets(current => {
            const fresh = finished.filter(asset => !current.some(item => item.id === asset.id))
            if (!fresh.length) return current
            const next = [...fresh, ...current]
            saveAssets(assetKey, next)
            return next
          })
        }
      }
    })()
    return () => { cancelled = true }
  }, [assetKey, linkedAsset, taskId])

  function openRemeshedAsset(job: BackgroundJob) {
    const asset = assetFromJob(job, 'remesh')
    if (!asset) return
    setAssets(current => {
      if (current.some(item => item.id === asset.id)) return current
      const next = [asset, ...current]
      saveAssets(assetKey, next)
      return next
    })
    setViewingAsset(asset)
  }

  function deleteAsset(id: string) {
    setAssets(current => {
      const next = current.filter(asset => asset.id !== id)
      saveAssets(assetKey, next)
      return next
    })
    if (viewingAsset?.id === id) setViewingAsset(null)
  }

  async function shareAsset(asset: Asset3D) {
    if (!sessionId) {
      showToast(tl("Nessuna sessione attiva"))
      return
    }
    showToast(tl("Condivisione in corso…"))
    try {
      await meshyApi.shareToChat({ session_id: sessionId, label: asset.label, thumbnail_url: asset.thumbnailUrl, glb_url: asset.glbUrl })
      showToast(tl("Condiviso nella chat di classe"))
    } catch (shareError) {
      showToast(errorMessage(shareError) || tl("Condivisione non riuscita"))
    }
  }

  async function stopGeneration() {
    if (!window.confirm(tl("Interrompere la generazione? Il modello non verrà completato."))) return
    await cancelJob(jobId)
    resetResult()
    showToast(tl("Generazione interrotta"))
  }

  function showToast(message: string) {
    setToast(message)
    window.setTimeout(() => setToast(null), 2600)
  }

  const activeUrls = viewingAsset?.modelUrls || (task?.status === 'SUCCEEDED' ? task.model_urls : undefined)
  const activeGlb = viewingAsset?.glbUrl || activeUrls?.glb
  const activeTaskId = viewingAsset?.id ?? task?.id
  const isRunning = loading || task?.status === 'PENDING' || task?.status === 'IN_PROGRESS'
  useTicker(isRunning, 1000)
  const elapsedSeconds = jobInfo ? Math.max(0, Math.round((Date.now() - jobInfo.startedAt) / 1000)) : 0
  const elapsedText = `${Math.floor(elapsedSeconds / 60)}:${String(elapsedSeconds % 60).padStart(2, '0')}`
  const taskError = task?.task_error?.message || task?.error?.message

  return (
    <div className="h-full overflow-y-auto bg-slate-50/40">
      <div className="mx-auto max-w-6xl px-4 py-5 lg:px-6 lg:py-7">
        <header className="mb-5 flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-[11px] font-semibold text-violet-600">{tl("AI generativa 3D")}</p>
            <SectionHeading section="/teacher/ai-3d" className="mt-1 text-2xl font-semibold tracking-tight text-slate-950" subtitle={<>{tl("Descrivi l’oggetto e, se vuoi, aggiungi un’immagine di riferimento.")}</>} subtitleClassName="mt-1 max-w-2xl text-sm text-slate-500">{tl("Crea un modello con Meshy")}</SectionHeading>
          </div>
          <div className="rounded-full border border-violet-200 bg-violet-50 px-3 py-1.5 text-xs font-semibold text-violet-800">
            {tl("Modello effettivo:")} {actualModel === 'latest' ? 'latest → Meshy 7.1' : actualModel}
          </div>
        </header>

        <div className="grid gap-5 lg:grid-cols-[minmax(0,1.05fr)_minmax(360px,.95fr)]">
          <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm lg:p-5">
            <label htmlFor="meshy-prompt" className="text-sm font-semibold text-slate-900">
              {reference ? tl("Descrizione della texture (facoltativa)") : tl("Descrivi il modello")}
            </label>
            <textarea
              id="meshy-prompt"
              value={prompt}
              maxLength={800}
              onChange={event => setPrompt(event.target.value)}
              placeholder={reference
                ? tl("Es. ceramica blu opaca con dettagli dorati…")
                : tl("Es. un piccolo robot educativo, forme morbide, vista completa…")}
              className="mt-2 min-h-32 w-full resize-y rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm leading-6 text-slate-900 outline-none transition focus:border-violet-400 focus:bg-white focus:ring-4 focus:ring-violet-100"
            />
            <div className="mt-1 flex justify-between text-[11px] text-slate-400">
              <span>{reference ? tl("Il testo guida la texture; l’immagine guida la geometria.") : tl("Il testo viene inviato a Meshy Text-to-3D v2.")}</span>
              <span>{prompt.length}/800</span>
            </div>

            <div className="mt-4">
              <div className="mb-2 flex items-center justify-between">
                <p className="text-sm font-semibold text-slate-900">{tl("Immagine di riferimento")} <span className="font-medium text-slate-400">opzionale</span></p>
                {reference && <button type="button" onClick={() => setReference(null)} className="inline-flex items-center gap-1 text-xs font-semibold text-slate-500 hover:text-rose-600"><X className="h-3.5 w-3.5" /> {tl("Rimuovi")}</button>}
              </div>
              <input ref={fileRef} type="file" accept="image/png,image/jpeg" className="hidden" onChange={event => event.target.files?.[0] && handleFile(event.target.files[0])} />
              {reference ? (
                <button type="button" onClick={() => fileRef.current?.click()} className="flex w-full items-center gap-3 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-left">
                  <img src={reference.preview} alt="Reference" className="h-20 w-20 rounded-lg object-cover" />
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-semibold text-slate-900">{reference.name}</span>
                    <span className="mt-1 block text-xs text-emerald-700">{tl("Image-to-3D · clicca per sostituire")}</span>
                  </span>
                </button>
              ) : (
                <button type="button" onClick={() => fileRef.current?.click()} className="flex min-h-24 w-full items-center justify-center gap-3 rounded-xl border border-dashed border-slate-300 bg-slate-50 text-sm font-semibold text-slate-600 transition hover:border-violet-400 hover:bg-violet-50 hover:text-violet-700">
                  <ImagePlus className="h-5 w-5" /> {tl("Carica JPG o PNG")}
                </button>
              )}
            </div>

            {AVATAR_CUSTOMIZATION_ENABLED && <div className="mt-4 flex items-center justify-between gap-3 rounded-[var(--control-radius)] bg-[var(--ds-well)] px-4 py-3">
              <div>
                <span id="meshy-avatar-label" className="text-sm font-semibold text-[var(--text-primary)]">{tl('Avatar per chatbot')}</span>
                <p className="text-xs text-[var(--text-secondary)]">{tl('Genera a circa 10.000 poligoni, applica rig e animazioni e salva nella libreria avatar.')}</p>
              </div>
              <Switch role="switch" aria-labelledby="meshy-avatar-label" checked={asAvatar} disabled={isRunning}
                onCheckedChange={checked => {
                  setAsAvatar(checked)
                }} />
            </div>}
            <details className="group mt-4 rounded-xl border border-slate-200 bg-slate-50/70">
              <summary className="flex cursor-pointer list-none items-center justify-between px-4 py-3 text-sm font-semibold text-slate-700">
                {tl("Opzioni avanzate Meshy")}
                <ChevronDown className="h-4 w-4 transition group-open:rotate-180" />
              </summary>
              <div className="grid gap-4 border-t border-slate-200 p-4 sm:grid-cols-2">
                <Field label={tl("Modello AI")}>
                  <select value={options.ai_model} disabled={options.model_type === 'smart-topology'} onChange={event => chooseModel(event.target.value as MeshyAiModel)} className={INPUT_CLASS}>
                    {MODEL_OPTIONS.map(model => <option key={model.value} value={model.value}>{model.label} — {model.note}</option>)}
                  </select>
                </Field>
                <Field label={tl("Tipo di mesh")}>
                  <select value={options.model_type} onChange={event => chooseModelType(event.target.value as MeshyGenerationOptions['model_type'])} className={INPUT_CLASS}>
                    <option value="standard">{tl("Standard, alto dettaglio")}</option>
                    <option value="smart-topology">Smart Topology · Meshy T2</option>
                  </select>
                </Field>
                <Field label={tl("Risoluzione geometria")}>
                  <select value={options.geometry_resolution} disabled={!['meshy-7.1', 'latest'].includes(options.ai_model) || options.model_type === 'smart-topology'} onChange={event => setOption('geometry_resolution', event.target.value as MeshyGenerationOptions['geometry_resolution'])} className={INPUT_CLASS}>
                    <option value="standard">Standard</option><option value="2k">{tl("2K Ultra (+5 crediti)")}</option><option value="4k">{tl("4K Ultra (+5 crediti)")}</option>
                  </select>
                </Field>
                <Field label={tl("Posa")}>
                  <select value={options.pose_mode} onChange={event => setOption('pose_mode', event.target.value as MeshyGenerationOptions['pose_mode'])} className={INPUT_CLASS}>
                    <option value="">{tl("Automatica")}</option><option value="a-pose">A-pose</option><option value="t-pose">T-pose</option>
                  </select>
                </Field>

                {reference && <>
                  <Field label="Texture">
                    <select value={options.should_texture ? options.texture_resolution : 'off'} onChange={event => {
                      const value = event.target.value
                      setOptions(current => ({ ...current, should_texture: value !== 'off', texture_resolution: value === 'off' ? current.texture_resolution : value as MeshyGenerationOptions['texture_resolution'] }))
                    }} className={INPUT_CLASS}>
                      <option value="off">{tl("Nessuna texture")}</option><option value="2k">2K</option><option value="4k" disabled={options.ai_model === 'meshy-6-lite'}>4K</option><option value="8k" disabled={options.ai_model === 'meshy-6-lite'}>{tl("8K (+5 crediti)")}</option>
                    </select>
                  </Field>
                  <Check label={tl("Mappe PBR")} checked={options.enable_pbr} disabled={!options.should_texture} onChange={value => setOption('enable_pbr', value)} />
                  <Check label={tl("Ottimizza immagine")} checked={options.image_enhancement} onChange={value => setOption('image_enhancement', value)} />
                </>}

                {asAvatar ? <p className="text-xs text-[var(--text-secondary)] sm:col-span-2">{tl('Per gli avatar: circa 10.000 poligoni, topologia triangolare e rig automatico.')}</p> : options.model_type === 'standard' ? <>
                  <Check label="Remesh" checked={options.should_remesh} onChange={value => setOption('should_remesh', value)} />
                  {options.should_remesh && <>
                    <Field label={tl("Topologia")}><select value={options.topology} onChange={event => setOption('topology', event.target.value as MeshyGenerationOptions['topology'])} className={INPUT_CLASS}><option value="triangle">{tl("Triangoli")}</option><option value="quad">Quad-dominant</option></select></Field>
                    <Field label={tl("Numero poligoni")}><input type="number" min={100} max={300000} value={options.target_polycount} onChange={event => setOption('target_polycount', Number(event.target.value))} className={INPUT_CLASS} /></Field>
                  </>}
                </> : <Field label={tl("Numero facce Smart Topology")}><input type="number" min={100} max={15000} value={options.target_polycount} onChange={event => setOption('target_polycount', Number(event.target.value))} className={INPUT_CLASS} /></Field>}
                <Check label={tl("Dimensione reale automatica")} checked={options.auto_size} onChange={value => setOption('auto_size', value)} />
                <Check label={tl("Anteprima trasparente")} checked={options.alpha_thumbnail} onChange={value => setOption('alpha_thumbnail', value)} />
                <div className="sm:col-span-2">
                  <p className="mb-2 text-xs font-semibold text-slate-500">{tl("Formati di output")}</p>
                  <div className="flex flex-wrap gap-2">
                    {FORMAT_OPTIONS.map(format => {
                      const active = options.target_formats.includes(format)
                      return <button key={format} type="button" disabled={asAvatar && format === 'glb'} onClick={() => {
                        if (active && options.target_formats.length === 1) return
                        setOption('target_formats', active ? options.target_formats.filter(item => item !== format) : [...options.target_formats, format])
                      }} className={`rounded-lg border px-2.5 py-1.5 text-xs font-semibold ${active || (asAvatar && format === 'glb') ? 'border-violet-300 bg-violet-100 text-violet-800': 'border-slate-200 bg-white text-slate-500'}`}>{format}</button>
                    })}
                  </div>
                </div>
              </div>
            </details>

            {error && <div className="mt-4 flex gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm font-semibold text-rose-700"><AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />{error}</div>}
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
              <p className="text-xs font-semibold text-slate-500">{tl(asAvatar ? 'Costo Meshy stimato (fino a):' : 'Costo Meshy stimato:')} <span className="font-semibold text-slate-800">{estimatedCredits} {tl("crediti")}</span></p>
              <Button onClick={generate} disabled={isRunning || (!prompt.trim() && !reference)} tone="accent" surface="solid" density="default">
                {isRunning ? <Loader2 className="animate-spin" /> : <Sparkles />}{tl(isRunning ? 'Generazione…' : asAvatar ? 'Genera avatar 3D' : 'Genera modello 3D')}
              </Button>
            </div>
          </section>

          <section className="ui-card min-h-[420px] overflow-hidden">
            <div className="flex items-center justify-between gap-3 px-4 py-3">
              <div className="min-w-0">
                <h2 className="text-sm font-semibold text-[var(--text-primary)]">{tl('Anteprima')}</h2>
                <p className="truncate text-xs text-[var(--text-secondary)]">{viewingAsset?.label || selectedModel}</p>
              </div>
              {(task || viewingAsset) && <Button type="button" tone="neutral" onClick={resetResult} density="compact" surface="ghost">
                <RotateCcw />{tl('Pulisci')}
              </Button>}
            </div>
            <div className="relative flex min-h-[360px] items-center justify-center" style={STAGE_BACKGROUND}>
              {!activeGlb && !isRunning && !taskError && <div className="max-w-xs px-8 text-center"><div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-white shadow-sm"><Box className="h-7 w-7 text-violet-400" /></div><p className="mt-4 text-sm font-semibold text-slate-700">{tl("Il modello apparirà qui")}</p><p className="mt-1 text-xs leading-5 text-slate-400">{tl("Puoi continuare a usare la piattaforma: la generazione resta visibile anche nella navbar.")}</p></div>}
              {isRunning && (
                <div className="w-full max-w-sm px-6 text-center">
                  <Loader2 className="mx-auto h-8 w-8 animate-spin text-violet-600" />
                  <p className="mt-3 text-sm font-semibold text-slate-800">{tl("Meshy sta creando il modello")}</p>
                  <div className="relative mt-3 h-2 overflow-hidden rounded-full bg-slate-200">
                    <div className="h-full rounded-full bg-gradient-to-r from-violet-400 to-violet-700 transition-all duration-700" style={{ width: `${Math.max(6, task?.progress || 0)}%` }} />
                    {/* Moving sheen: Meshy can hold one percentage for minutes, the bar must not look frozen. */}
                    <div className="absolute inset-y-0 w-1/3 animate-[meshy-sheen_1.8s_ease-in-out_infinite] bg-gradient-to-r from-transparent via-white/60 to-transparent" />
                  </div>
                  <p className="mt-2 text-xs font-semibold tabular-nums text-slate-500">{task?.progress || 0}% · {elapsedText}</p>
                  <p className="mt-1 text-[11px] leading-4 text-slate-400">{jobInfo?.label || tl("In coda su Meshy…")}</p>
                  <p className="mt-1 text-[11px] leading-4 text-slate-400">{tl("Puoi cambiare pagina: la generazione continua in background.")}</p>
                  {(jobId || task) && (
                    <button type="button" onClick={() => void stopGeneration()} className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-600 hover:bg-rose-100">
                      <Square className="h-3 w-3" /> {tl("Interrompi")}
                    </button>
                  )}
                  <style>{'@keyframes meshy-sheen { 0% { left: -35%; } 100% { left: 100%; } }'}</style>
                </div>
              )}
              {(task?.status === 'FAILED' || task?.status === 'EXPIRED') && <div className="max-w-sm p-6 text-center text-sm font-semibold text-rose-700"><AlertCircle className="mx-auto mb-2 h-7 w-7" />{taskError || tl("Meshy non ha completato la generazione")}</div>}
              {activeTaskId && activeGlb && <MeshyModelPreview key={activeTaskId} taskId={activeTaskId} glb={activeGlb}
                urls={activeUrls || { glb: activeGlb }} label={viewingAsset?.label || tl('Modello 3D')}
                onRemeshed={openRemeshedAsset} />}
            </div>
          </section>
        </div>

        {assets.length > 0 && <section className="mt-7">
          <div className="mb-3 flex items-center gap-2"><CheckCircle2 className="h-5 w-5 text-emerald-600" /><h2 className="text-base font-semibold text-slate-900">{tl("I tuoi modelli")}</h2><span className="text-xs font-semibold text-slate-400">{assets.length}</span></div>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-4">
            {assets.map(asset => <article key={asset.id} onClick={() => setViewingAsset(asset)} className="group cursor-pointer overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm transition hover:-translate-y-0.5 hover:shadow-md">
              <div className="aspect-[16/10] bg-slate-100">{asset.thumbnailUrl ? <img src={asset.thumbnailUrl} alt="" className="h-full w-full object-cover" /> : <div className="flex h-full items-center justify-center"><Box className="h-7 w-7 text-slate-300" /></div>}</div>
              <div className="p-3"><p className="truncate text-sm font-semibold text-slate-900">{asset.label}</p><p className="mt-0.5 text-[11px] text-slate-400">{new Date(asset.createdAt).toLocaleDateString('it-IT')}</p><div className="mt-3 flex gap-1.5"><button type="button" onClick={event => { event.stopPropagation(); void shareAsset(asset) }} className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg bg-slate-100 px-2 py-1.5 text-xs font-semibold text-slate-600"><Share2 className="h-3.5 w-3.5" />{tl("Chat")}</button><a href={asset.glbUrl} target="_blank" rel="noreferrer" download onClick={event => event.stopPropagation()} className="inline-flex items-center justify-center rounded-lg bg-violet-100 px-2 text-violet-700"><Download className="h-3.5 w-3.5" /></a><button type="button" onClick={event => { event.stopPropagation(); deleteAsset(asset.id) }} className="inline-flex items-center justify-center rounded-lg bg-rose-50 px-2 text-rose-600"><Trash2 className="h-3.5 w-3.5" /></button></div></div>
            </article>)}
          </div>
        </section>}
      </div>
      {toast && <div className="fixed bottom-6 left-1/2 z-50 -translate-x-1/2 rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white shadow-xl">{toast}</div>}
    </div>
  )
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <label><span className="mb-1.5 block text-xs font-semibold text-slate-500">{label}</span>{children}</label>
}

function Check({ label, checked, disabled = false, onChange }: { label: string; checked: boolean; disabled?: boolean; onChange: (value: boolean) => void }) {
  return <label className={`flex min-h-10 items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-700 ${disabled ? 'opacity-50' : ''}`}><input type="checkbox" checked={checked} disabled={disabled} onChange={event => onChange(event.target.checked)} className="h-4 w-4 accent-violet-600" />{label}</label>
}
