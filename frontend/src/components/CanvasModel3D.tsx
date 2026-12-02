import { createElement, useEffect, useMemo, useRef, useState } from 'react'
import QRCode from 'qrcode'
import { Check, Copy, Loader2, QrCode, Smartphone, X } from '@/components/icons'
import { Dialog, DialogContent, DialogTitle, Button, Select } from '@/design'
import { tl } from '@/i18n/tl'
import api from '@/lib/api'
import { modelLabelPosition, type ModelBounds, type ModelLabel, type ModelLabelEdit, type ModelPoint } from './canvasModelLabels'
import './canvasMedia.css'
import type { ModelViewerElement } from '@google/model-viewer'
import '@google/model-viewer'

/** Public AR page for a model stored on a board. The path itself is the capability (unguessable file name). */
export type BoardModel = { src: string; poster?: string; usdz?: string; title?: string }

export function arPageUrl(model: BoardModel, annotatedSrc?: string): string {
  const params = new URLSearchParams({ m: annotatedSrc ?? model.src })
  if (model.title) params.set('t', model.title)
  if (annotatedSrc) params.set('labels', '1')
  else {
    if (model.poster) params.set('p', model.poster)
    if (model.usdz) params.set('u', model.usdz)
  }
  return `${window.location.origin}/ar?${params.toString()}`
}

/** Only models the board itself stored may be opened by the public AR page. */
export function isBoardModelPath(path: string | null, ext: 'glb' | 'png' | 'usdz' = 'glb'): path is string {
  return !!path && new RegExp(`^/uploads/smart_canvas/[0-9a-f-]{36}/[0-9a-f]{32}\\.${ext}$`).test(path)
}

const viewerStyle = { width: '100%', height: '100%', background: 'transparent', containerType: 'inline-size', ['--poster-color' as string]: 'transparent' }
const xyz = ({ x, y, z }: { x: number; y: number; z: number }): ModelPoint => [x, y, z]
const meters = (point: ModelPoint) => point.map(axis => `${axis}m`).join(' ')
const pointString = (point: ModelPoint) => point.join(' ')

/** Interactive viewer. In the board it only takes the pointer once the item is entered (double click), so it can still be moved. */
export function ModelViewer({ src, poster, iosSrc, interactive, autoRotate = true, ar = false, labels, onBounds, onPick, front = false }: {
  src: string; poster?: string; iosSrc?: string; interactive: boolean; autoRotate?: boolean; ar?: boolean
  labels?: ModelLabel[]; onBounds?: (bounds: ModelBounds) => void; onPick?: (edit: ModelLabelEdit) => void; front?: boolean
}) {
  const wrap = useRef<HTMLDivElement>(null)
  const viewer = useRef<ModelViewerElement>(null)
  const onBoundsRef = useRef(onBounds)
  onBoundsRef.current = onBounds
  const [dimensions, setDimensions] = useState<{ src: string; bounds: ModelBounds } | null>(null)
  const bounds = dimensions?.src === src ? dimensions.bounds : null
  useEffect(() => {
    const element = viewer.current
    if (!element) return
    const measure = () => setDimensions({ src, bounds: { center: xyz(element.getBoundingBoxCenter()), size: xyz(element.getDimensions()) } })
    element.addEventListener('load', measure)
    if (element.loaded) measure()
    return () => element.removeEventListener('load', measure)
  }, [src])
  useEffect(() => {
    if (bounds) onBoundsRef.current?.(bounds)
  }, [bounds])
  useEffect(() => {
    const el = wrap.current
    if (!el || !interactive) return
    // the board zooms on wheel: while exploring the model the wheel belongs to the model
    const stop = (e: WheelEvent) => e.stopPropagation()
    el.addEventListener('wheel', stop, { passive: true })
    return () => el.removeEventListener('wheel', stop)
  }, [interactive])
  return (
    <div ref={wrap} className={`h-full w-full ${onPick ? 'cursor-crosshair' : ''}`} style={{ pointerEvents: interactive ? 'auto' : 'none', touchAction: interactive ? 'none' : undefined }}
      onClick={onPick ? (event) => {
        const element = viewer.current
        if (!element?.loaded) return
        const hit = element.positionAndNormalFromPoint(event.clientX, event.clientY)
        if (hit) onPick({ position: xyz(hit.position), normal: xyz(hit.normal) })
      } : undefined}>
      {createElement('model-viewer', {
        ref: viewer,
        src,
        poster,
        'ios-src': iosSrc,
        loading: 'eager',
        'camera-controls': interactive ? '' : undefined,
        'auto-rotate': autoRotate ? '' : undefined,
        'camera-orbit': labels?.length ? '0deg 90deg 135%' : front ? '0deg 90deg 105%' : undefined,
        'disable-tap': onPick ? '' : undefined,
        'interaction-prompt': interactive ? 'auto' : 'none',
        'environment-image': 'neutral',
        'shadow-intensity': '1.2',
        'shadow-softness': '0.7',
        exposure: '1.05',
        ar: ar ? '' : undefined,
        'ar-modes': ar ? 'webxr scene-viewer quick-look' : undefined,
        style: viewerStyle,
      }, ar ? <Button slot="ar-button" type="button" className="absolute bottom-14 left-1/2 -translate-x-1/2 whitespace-nowrap" tone="accent" surface="solid">{tl("Vedi nello spazio")}</Button> : null,
      bounds && labels?.map(label => {
        const position = meters(modelLabelPosition(label, bounds))
        const normal = pointString(label.normal ?? [0, 0, 1])
        return (
          <div key={`${label.id}:${position}:${normal}`} slot={`hotspot-${label.id}`} data-position={position} data-normal={normal} data-visibility-attribute="visible" className="canvas-model-hotspot">
            <span className="canvas-label canvas-model-label" data-side={label.side}>{label.text}</span>
          </div>
        )
      }))}
    </div>
  )
}

/** QR code popover generated on the board: scanning it opens the model in AR on a phone. */
export function ModelQrPopover({ model, labels, bounds, onClose }: { model: BoardModel; labels?: ModelLabel[]; bounds?: ModelBounds | null; onClose: () => void }) {
  const annotations = useMemo(() => labels?.length && bounds ? JSON.stringify({
    ...bounds,
    labels: labels.map(label => ({ text: label.text, position: modelLabelPosition(label, bounds), side: label.side })),
  }) : '', [bounds, labels])
  const baseUrl = arPageUrl(model)
  const [attempt, setAttempt] = useState(0)
  const request = labels?.length && !annotations ? '' : `${baseUrl}:${annotations}:${attempt}`
  const [result, setResult] = useState<{ request: string; url: string; qr: string } | null>(null)
  const current = result?.request === request ? result : null
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!request) return
    let alive = true
    const prepare = async () => {
      let url = baseUrl
      if (annotations) {
        if (!isBoardModelPath(model.src)) throw new Error('Invalid board model path')
        const [, , , boardId, filename] = model.src.split('/')
        const { data } = await api.post<{ src: string }>(`/smart-canvases/${boardId}/models/${filename.slice(0, -4)}/labels`, JSON.parse(annotations))
        if (!isBoardModelPath(data.src)) throw new Error('Invalid annotated model path')
        url = arPageUrl(model, data.src)
      }
      const qr = await QRCode.toDataURL(url, { width: 360, margin: 1, errorCorrectionLevel: 'M', color: { dark: '#171717', light: '#ffffff' } })
      if (alive) setResult({ request, url, qr })
    }
    void prepare().catch(() => { if (alive) setResult({ request, url: '', qr: '' }) })
    return () => { alive = false }
  }, [annotations, baseUrl, model.src, model.title, request])
  const copy = async () => {
    if (!current?.url) return
    try { await navigator.clipboard.writeText(current.url); setCopied(true); window.setTimeout(() => setCopied(false), 1800) } catch { /* clipboard unavailable */ }
  }
  return (
    <div className="ds-popover w-56 rounded-2xl p-3 text-left" onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
      <div className="mb-2 flex items-center justify-between gap-2">
        <p className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]"><Smartphone className="h-3.5 w-3.5" />{tl("Guardalo in AR")}</p>
        <button type="button" onClick={onClose} aria-label={tl("Chiudi")} className="rounded-full p-1 text-[var(--text-secondary)] hover:bg-[var(--ds-control-hover)]"><X className="h-3.5 w-3.5" /></button>
      </div>
      <div className="flex aspect-square w-full flex-col items-center justify-center gap-2 rounded-xl bg-white p-3 text-center text-xs text-slate-700">
        {current?.qr ? <img src={current.qr} alt={tl("Codice QR per aprire il modello in realtà aumentata")} className="h-full w-full" draggable={false} />
          : current ? <><QrCode className="h-6 w-6" />{tl("Non riesco a preparare il modello per la realtà aumentata.")}<Button type="button" density="compact" surface="soft" onClick={() => setAttempt(value => value + 1)}>{tl("Riprova")}</Button></>
            : <span role="status" className="flex flex-col items-center gap-2"><Loader2 className="h-6 w-6 motion-safe:animate-spin" />{tl("Preparo il modello per la realtà aumentata…")}</span>}
      </div>
      <p className="mt-2 text-[11px] leading-4 text-[var(--text-secondary)]">{tl("Inquadra il codice con il telefono, poi tocca «Vedi nello spazio» e punta la fotocamera su un tavolo.")}</p>
      <Button type="button" surface="soft" density="compact" className="mt-2 w-full" disabled={!current?.url} onClick={() => void copy()}>
        {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}{copied ? tl("Copiato") : tl("Copia link")}
      </Button>
    </div>
  )
}

/** Large explorer (orbit, zoom, auto-rotate switch) with the QR code beside it. */
export function ModelExplorerDialog({ model, labels, imageOptions, sourceImageId, onSourceChange, onLabelEdit, onClose }: {
  model: BoardModel; labels: ModelLabel[]; imageOptions: { id: string; name: string }[]; sourceImageId?: string
  onSourceChange?: (id: string) => void; onLabelEdit?: (id: string, edit: ModelLabelEdit) => void; onClose: () => void
}) {
  const { src, poster, title } = model
  const [rotate, setRotate] = useState(!labels.length)
  const [bounds, setBounds] = useState<ModelBounds | null>(null)
  const [pickedLabelId, setPickedLabelId] = useState('')
  const [showQr, setShowQr] = useState(false)
  const pickedLabel = onLabelEdit && labels.find(label => label.id === pickedLabelId)
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent size="xl" className="!h-[min(78vh,720px)] grid-rows-[auto_1fr]">
        <DialogTitle className="truncate text-base font-semibold text-[var(--text-primary)]">{title || tl("Modello 3D")}</DialogTitle>
        <div className="grid min-h-0 gap-4 overflow-auto md:grid-cols-[1fr_15rem]">
          <div className="relative min-h-[260px] overflow-hidden rounded-2xl bg-[var(--ds-well)]">
            <ModelViewer src={src} poster={poster} interactive autoRotate={rotate && !pickedLabel} labels={labels} onBounds={setBounds}
              onPick={pickedLabel ? (edit) => { onLabelEdit?.(pickedLabel.id, edit); setPickedLabelId(''); setShowQr(false) } : undefined} />
            <div className="absolute bottom-3 left-3">
              <Button type="button" surface="soft" density="compact" aria-pressed={rotate} onClick={() => setRotate((v) => !v)}>{rotate ? tl("Ferma la rotazione") : tl("Fai ruotare")}</Button>
            </div>
          </div>
          <div className="grid content-start gap-3">
            {onSourceChange && imageOptions.length > 0 && (
              <label className="grid gap-1 text-xs font-semibold text-[var(--text-primary)]">
                {tl("Etichette dall’immagine 2D")}
                <Select value={sourceImageId ?? ''} onChange={(event) => { onSourceChange(event.target.value); setPickedLabelId(''); setRotate(false); setShowQr(false) }}>
                  <option value="" disabled>{tl("Scegli un’immagine")}</option>
                  {imageOptions.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}
                </Select>
              </label>
            )}
            {onLabelEdit && labels.length > 0 && (
              <label className="grid gap-1 text-xs font-semibold text-[var(--text-primary)]">
                {tl("Posiziona etichetta")}
                <Select value={pickedLabel?.id ?? ''} onChange={(event) => { setPickedLabelId(event.target.value); setRotate(false) }}>
                  <option value="">{tl("Scegli un’etichetta")}</option>
                  {labels.map(label => <option key={label.id} value={label.id}>{label.text}</option>)}
                </Select>
                {pickedLabel && <span className="font-normal text-[var(--text-secondary)]" role="status">{tl("Tocca il punto del modello a cui collegarla.")}</span>}
              </label>
            )}
            {showQr ? <ModelQrPopover model={model} labels={labels} bounds={bounds} onClose={() => setShowQr(false)} />
              : <Button type="button" density="compact" surface="soft" onClick={() => setShowQr(true)}>
                  <QrCode className="h-4 w-4" />{tl("Vedi in AR")}
                </Button>}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
