import { useEffect, useRef, useState } from 'react'
import api, { meshyApi, type MeshyGenerationOptions } from '@/lib/api'
import { imageToDataUrl } from '@/components/canvasAi'
import { Box, Loader2 } from '@/components/icons'
import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/design'
import { tl } from '@/i18n/tl'

type Phase = 'ready' | 'preparing' | 'generating' | 'saving' | 'error'
export type StoredModel = { src: string; poster?: string; usdz?: string; title: string }

const POLL_MS = 4000
const MAX_WAIT_MS = 15 * 60 * 1000
const MAX_POLL_ERRORS = 8

function errorText(err: unknown, fallback: string) {
  const detail = (err as { response?: { data?: { detail?: unknown } } }).response?.data?.detail
  return typeof detail === 'string' ? detail : fallback
}

/**
 * Image → 3D model on the board: an image-edit model first isolates the subject (clean background), then ONE Meshy
 * image-to-3D call with PBR textures. No visual review loop. The finished GLB is copied to the board's own storage.
 */
export function CanvasModelWizard({ boardId, getImageSrc, onDone, onClose }: {
  boardId: string
  getImageSrc: () => string | null
  onDone: (model: StoredModel) => void
  onClose: () => void
}) {
  const [phase, setPhase] = useState<Phase>('ready')
  const [progress, setProgress] = useState(0)
  const [message, setMessage] = useState('')
  const alive = useRef(true)
  const started = useRef(false)
  const getSrc = useRef(getImageSrc)
  getSrc.current = getImageSrc
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])

  const generate = async () => {
    if (started.current) return // one Meshy task per dialog, however many times the button is hit
    started.current = true
    try {
      const src = getSrc.current()
      const dataUrl = src ? await imageToDataUrl(src) : null
      if (!dataUrl) throw new Error(tl("Non riesco a leggere questa immagine."))
      setPhase('preparing'); setMessage('')
      // 1. clean the picture: the subject alone on a transparent background
      const prepared = await api.post<{ image: string; mime: string }>(`/smart-canvases/${boardId}/model-prepare`, { image: dataUrl }, { timeout: 170000 })
      if (!alive.current) return
      // 2. a single Meshy call
      setPhase('generating'); setProgress(0); setMessage(tl("In coda su Meshy…"))
      const started3d = await meshyApi.generate3D({
        image_data: prepared.data.image, image_mime: prepared.data.mime,
        // light enough for a phone: ~20k triangles, 2K textures; USDZ lets iOS open AR without converting on the device
        options: { should_texture: true, enable_pbr: true, texture_resolution: '2k', image_enhancement: false, should_remesh: true, topology: 'triangle', target_polycount: 20000, target_formats: ['glb', 'usdz'] } as unknown as MeshyGenerationOptions,
      })
      const taskId = started3d.data.task_id
      const deadline = Date.now() + MAX_WAIT_MS
      let failures = 0
      for (;;) {
        await new Promise((r) => window.setTimeout(r, POLL_MS))
        if (!alive.current) return
        if (Date.now() > deadline) throw new Error(tl("Meshy sta impiegando troppo: riprova più tardi."))
        let task
        try { task = (await meshyApi.getImageTo3DStatus(taskId)).data; failures = 0 } catch { if (++failures >= MAX_POLL_ERRORS) throw new Error(tl("Non riesco a leggere lo stato di Meshy: riprova più tardi.")); continue }
        setProgress(Math.round(task.progress || 0))
        setMessage(task.progress ? tl("Meshy sta modellando e applicando le texture…") : tl("In coda su Meshy…"))
        if (task.status === 'FAILED' || task.status === 'EXPIRED') throw new Error(task.error?.message || tl("Meshy non ha completato la generazione"))
        if (task.status === 'SUCCEEDED') {
          const glb = task.model_urls?.glb
          if (!glb) throw new Error(tl("Meshy non ha restituito un file GLB."))
          setPhase('saving')
          const { data } = await api.post<{ src: string; poster: string | null; usdz: string | null }>(`/smart-canvases/${boardId}/models`, { glb_url: glb, thumbnail_url: task.thumbnail_url || null, usdz_url: task.model_urls?.usdz || null }, { timeout: 150000 })
          if (!alive.current) return
          onDone({ src: data.src, poster: data.poster || undefined, usdz: data.usdz || undefined, title: tl("Modello 3D") })
          return
        }
      }
    } catch (err) {
      if (!alive.current) return
      setMessage(errorText(err, err instanceof Error && err.message ? err.message : tl("Generazione non riuscita."))); setPhase('error')
    }
  }

  const busy = phase === 'preparing' || phase === 'generating' || phase === 'saving'
  const closable = phase !== 'generating' && phase !== 'saving'
  return (
    <Dialog open onOpenChange={(open) => { if (!open && closable) onClose() }}>
      <DialogContent size="md" showClose={closable}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><Box className="h-4 w-4" />{tl("Crea un modello 3D")}</DialogTitle>
          <DialogDescription>{tl("L’AI isola il soggetto, poi Meshy ne ricava un modello con le texture.")}</DialogDescription>
        </DialogHeader>

        {phase === 'ready' && <p className="text-sm text-[var(--text-secondary)]">{tl("Prima pulisco l’immagine con l’AI, lasciando solo il soggetto; poi parte un’unica generazione su Meshy. Consuma crediti e può richiedere alcuni minuti: tieni aperta la lavagna finché non è pronto.")}</p>}
        {phase === 'preparing' && <p className="flex items-center gap-2 text-sm text-[var(--text-secondary)]"><Loader2 className="h-4 w-4 animate-spin" />{tl("Pulisco l’immagine e tolgo lo sfondo…")}</p>}

        {(phase === 'generating' || phase === 'saving') && (
          <div className="grid gap-2">
            <div className="h-2 overflow-hidden rounded-full bg-[var(--ds-well)]"><div className="h-full rounded-full bg-[#e85c8d] transition-all" style={{ width: `${phase === 'saving' ? 100 : Math.max(4, progress)}%` }} /></div>
            <p className="text-xs text-[var(--text-secondary)]">{phase === 'saving' ? tl("Salvo il modello sulla lavagna…") : `${progress}% · ${message}`}</p>
            <p className="text-xs text-[var(--text-secondary)]">{tl("Tieni aperta questa lavagna: il modello apparirà accanto all’immagine.")}</p>
          </div>
        )}

        {phase === 'error' && <p className="text-sm font-semibold text-rose-600">{message}</p>}

        <DialogFooter>
          {phase === 'ready' && (
            <>
              <Button type="button" surface="ghost" onClick={onClose}>{tl("Annulla")}</Button>
              <Button type="button" tone="accent" surface="solid" onClick={() => void generate()}>{tl("Crea il modello 3D")}</Button>
            </>
          )}
          {phase === 'error' && <Button type="button" surface="ghost" onClick={onClose}>{tl("Chiudi")}</Button>}
          {busy && closable && <Button type="button" surface="ghost" onClick={onClose}>{tl("Annulla")}</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
