import { useEffect, useMemo, useRef, useState } from 'react'

import { SlideEditor } from '@/components/SlideEditor'
import { ImagePlus, Loader2, Sparkles, X } from '@/components/icons'
import { useToast } from '@/components/ui/use-toast'
import { Button, IconButton, Select, Textarea } from '@/design'
import { tl } from '@/i18n/tl'
import {
  IMAGE_POSITION_LABELS, LAYOUT_CATEGORY_LABELS, presentationStudioApi, resolvePreviewImages,
  type DeckTheme, type ImagePosition, type LayoutCategory, type LayoutPreview, type StudioLayout, type StudioSlide,
} from '@/lib/presentationStudio'

type Dims = { width: number; height: number }

const errorDetail = (error: any): string => error?.response?.status === 402
  ? tl("Crediti IA esauriti per questo periodo.")
  : typeof error?.response?.data?.detail === 'string' ? error.response.data.detail : tl("Operazione non riuscita: riprova.")

const contentSignature = (slide: StudioSlide) => JSON.stringify([slide.id, slide.layout, slide.customized,
  slide.blocks.map(block => [block.id, block.type, block.content, Math.round(block.x), Math.round(block.y), Math.round(block.width), Math.round(block.height)])])

/** A slide drawn read-only at thumbnail size. */
function SlideThumb({ blocks, dims, width, background }: { blocks: StudioSlide['blocks']; dims: Dims; width: number; background?: string }) {
  const scale = width / dims.width
  return (
    <div className="relative overflow-hidden rounded-[10px] bg-white" style={{ width, height: dims.height * scale }}>
      <div className="pointer-events-none absolute left-0 top-0 origin-top-left" style={{ width: dims.width, height: dims.height, transform: `scale(${scale})` }}>
        <SlideEditor blocks={blocks} backgroundColor={background} onChange={() => undefined} selectedBlockId={null} onSelectBlock={() => undefined}
          readOnly slideWidth={dims.width} slideHeight={dims.height} />
      </div>
    </div>
  )
}

type Filter = 'consigliati' | LayoutCategory | 'tutti'

/** How many fitting layouts «Consigliati» shows. */
const RECOMMENDED = 8

/**
 * Per-slide layout editor: the slide's own content drawn in each layout (live previews from the server). By default
 * only the layouts the content fits («Consigliati»); a dropdown opens one family or all of them. A click re-renders
 * the slide deterministically; when the content does not fit, «Adatta con AI» rewrites it.
 */
export function SlideLayoutPanel({ slide, index, theme, dims, deckTitle, onApply, onClose }: {
  slide: StudioSlide
  index: number
  theme?: DeckTheme | null
  dims: Dims
  deckTitle: string
  onApply: (slide: StudioSlide) => void
  onClose: () => void
}) {
  const { toast } = useToast()
  const [filter, setFilter] = useState<Filter>('consigliati')
  const [previews, setPreviews] = useState<LayoutPreview[]>([])
  const [preferred, setPreferred] = useState<string[]>([])
  const [current, setCurrent] = useState<StudioLayout | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [pending, setPending] = useState<{ layout: StudioLayout; problems: string[] } | null>(null)
  const slideRef = useRef(slide)
  slideRef.current = slide
  const signature = contentSignature(slide)
  const themeKey = JSON.stringify(theme || null)

  useEffect(() => {
    const controller = new AbortController()
    const timer = window.setTimeout(async () => {
      setLoading(true); setError('')
      try {
        const { data } = await presentationStudioApi.layoutPreviews({ slide: slideRef.current, index, theme, dims }, controller.signal)
        setPreferred(data.preferred || [])
        setPreviews(data.previews.map(preview => ({ ...preview, blocks: resolvePreviewImages(preview.blocks, data.image_sources) })))
        setCurrent(data.current)
      } catch (err: any) {
        if (err?.name !== 'CanceledError' && err?.code !== 'ERR_CANCELED') setError(errorDetail(err))
      } finally {
        if (!controller.signal.aborted) setLoading(false)
      }
    }, 350)
    return () => { controller.abort(); window.clearTimeout(timer) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature, themeKey, index, dims.width, dims.height])

  const visible = useMemo(() => {
    if (filter === 'tutti') return previews
    if (filter !== 'consigliati') return previews.filter(preview => preview.category === filter)
    // Layouts the content fits as it is, one or two per family so the choice stays varied; the current one first,
    // then the theme's preferred layouts.
    const rank = (preview: LayoutPreview) => preview.id === current ? 0 : preferred.includes(preview.id) ? 1 : 2
    const fitting = previews.filter(preview => !preview.problems.length || preview.id === current)
    const perFamily = new Map<string, number>()
    const picked: LayoutPreview[] = []
    for (const preview of [...fitting].sort((a, b) => rank(a) - rank(b))) {
      const used = perFamily.get(preview.category) || 0
      if (used >= 2 && rank(preview) === 2) continue
      perFamily.set(preview.category, used + 1)
      picked.push(preview)
      if (picked.length >= RECOMMENDED) break
    }
    return picked
  }, [previews, filter, current, preferred])

  const apply = async (layout: StudioLayout, adapt = false) => {
    setBusy(layout + (adapt ? ':ai' : ''))
    try {
      const { data } = await presentationStudioApi.relayout({ slide: slideRef.current, layout, index, theme, dims, adapt, deck_title: deckTitle })
      onApply(data.slide)
      setCurrent(data.layout)
      setPending(!adapt && data.problems.length ? { layout, problems: data.problems } : null)
      if (adapt) toast({ title: tl("Contenuto adattato al layout") })
    } catch (err) {
      toast({ title: errorDetail(err), variant: 'destructive' })
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="flex h-full w-[300px] shrink-0 flex-col bg-[var(--ds-surface-raised)]">
      <div className="flex items-center gap-2 px-3 pb-2 pt-3">
        <p className="m-0 min-w-0 flex-1 truncate text-sm font-semibold text-[var(--text-primary)]">{tl("Layout")}</p>
        <IconButton variant="ghost" size="sm" aria-label={tl("Chiudi")} onClick={onClose}><X className="h-4 w-4" /></IconButton>
      </div>
      <div className="px-3 pb-3">
        <Select density="compact" value={filter} aria-label={tl("Quali layout mostrare")} onChange={(event) => setFilter(event.target.value as Filter)}>
          <option value="consigliati">{tl("Consigliati per questa slide")}</option>
          {(Object.keys(LAYOUT_CATEGORY_LABELS) as LayoutCategory[]).map(value => <option key={value} value={value}>{LAYOUT_CATEGORY_LABELS[value]}</option>)}
          <option value="tutti">{tl("Tutti i layout")}</option>
        </Select>
      </div>
      {pending && (
        <div className="mx-3 mb-3 rounded-[var(--control-radius)] bg-[var(--ds-well)] p-3 text-xs text-[var(--text-primary)]">
          <p className="m-0 font-semibold">{tl("Il contenuto non entra del tutto")}</p>
          <p className="m-0 mt-1 text-[var(--text-secondary)]">{pending.problems[0]} {tl("Il resto è nelle note del relatore.")}</p>
          <div className="mt-2 flex gap-2">
            <Button size="sm" disabled={Boolean(busy)} onClick={() => void apply(pending.layout, true)}>
              {busy === `${pending.layout}:ai` ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Sparkles className="mr-1.5 h-3.5 w-3.5" />}{tl("Adatta con AI")}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setPending(null)}>{tl("Va bene così")}</Button>
          </div>
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-4">
        {error && <p className="m-0 rounded-[var(--control-radius)] bg-[var(--ds-well)] p-3 text-xs text-[var(--text-secondary)]">{error}</p>}
        {loading && !previews.length && (
          <div className="flex items-center gap-2 py-6 text-xs text-[var(--text-secondary)]"><Loader2 className="h-4 w-4 animate-spin" />{tl("Preparo le anteprime…")}</div>
        )}
        {!loading && !error && previews.length > 0 && !visible.length && (
          <p className="m-0 py-4 text-xs text-[var(--text-secondary)]">{tl("Nessun layout si adatta al contenuto così com’è: scegline uno da una famiglia e usa «Adatta con AI».")}</p>
        )}
        <div className={`grid grid-cols-2 gap-x-2 gap-y-3 transition-opacity ${loading && previews.length ? 'opacity-60' : ''}`}>
          {visible.map(preview => {
            const selected = preview.id === current
            return (
              <button key={preview.id} type="button" disabled={Boolean(busy)} title={preview.label} aria-pressed={selected}
                onClick={() => void apply(preview.id)}
                className="group relative flex min-w-0 flex-col gap-1.5 text-left disabled:cursor-wait">
                <span className={`block rounded-[12px] p-1 transition-colors ${selected ? 'bg-[var(--ds-hl-bg)]' : 'bg-transparent group-hover:bg-[var(--ds-control-hover)]'}`}>
                  <SlideThumb blocks={preview.blocks} dims={dims} width={124} />
                </span>
                <span className={`truncate px-1 text-[11px] leading-tight ${selected ? 'font-semibold text-[var(--ds-hl-ink)]' : 'text-[var(--text-secondary)]'}`}>{preview.label}</span>
                {busy === preview.id && <span className="absolute inset-x-1 top-1 flex aspect-video items-center justify-center rounded-[10px] bg-white/70"><Loader2 className="h-4 w-4 animate-spin" /></span>}
              </button>
            )
          })}
        </div>
      </div>
    </div>
  )
}

const POSITIONS: ImagePosition[] = ['left', 'right', 'top', 'full', 'frame']

/** A tiny slide showing where the picture goes (filled area) and where the text stays (lines). */
export function PositionGlyph({ position, selected }: { position: ImagePosition; selected: boolean }) {
  const ink = selected ? 'var(--ds-hl-ink)' : 'var(--text-secondary)'
  const picture: Record<ImagePosition, { x: number; y: number; w: number; h: number }> = {
    left: { x: 0, y: 0, w: 15, h: 24 }, right: { x: 25, y: 0, w: 15, h: 24 }, top: { x: 0, y: 0, w: 40, h: 10 },
    full: { x: 0, y: 0, w: 40, h: 24 }, frame: { x: 22, y: 5, w: 14, h: 14 },
  }
  const lines: Record<ImagePosition, number[][]> = {
    left: [[19, 7, 17], [19, 12, 14], [19, 16, 12]], right: [[4, 7, 17], [4, 12, 14], [4, 16, 12]],
    top: [[4, 14, 24], [4, 18, 18]], full: [[6, 10, 22], [6, 15, 14]], frame: [[4, 8, 14], [4, 12, 12], [4, 16, 10]],
  }
  const box = picture[position]
  return (
    <svg viewBox="0 0 40 24" className="block h-auto w-full" aria-hidden="true">
      <rect x="0.5" y="0.5" width="39" height="23" rx="2.5" fill="var(--ds-surface-raised)" stroke={ink} strokeOpacity="0.35" />
      <rect x={box.x + 0.5} y={box.y + 0.5} width={box.w - 1} height={box.h - 1} rx="2" fill={ink} fillOpacity={position === 'full' ? 0.45 : 0.7} />
      {lines[position].map(([x, y, w]) => <rect key={`${x}-${y}`} x={x} y={y} width={w} height="2" rx="1" fill={position === 'full' ? '#fff' : ink} fillOpacity="0.9" />)}
    </svg>
  )
}

/**
 * The «+» on the slide: describe a picture and pick where it goes. The slide switches to the matching image layout
 * (text moves to make room) and the placeholder generates itself in the editor.
 */
export function SlideImageAdder({ slide, index, theme, dims, deckTitle, onApply, scale = 1 }: {
  slide: StudioSlide
  index: number
  theme?: DeckTheme | null
  dims: Dims
  deckTitle: string
  onApply: (slide: StudioSlide) => void
  /** Zoom of the slide canvas the button sits in: the button keeps its screen size. */
  scale?: number
}) {
  const { toast } = useToast()
  const [open, setOpen] = useState(false)
  const [prompt, setPrompt] = useState('')
  const [position, setPosition] = useState<ImagePosition>('right')
  const [busy, setBusy] = useState(false)
  const boxRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (event: MouseEvent) => { if (!boxRef.current?.contains(event.target as Node)) setOpen(false) }
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false) }
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('mousedown', onDown); window.removeEventListener('keydown', onKey) }
  }, [open])

  const submit = async () => {
    if (!prompt.trim()) return
    setBusy(true)
    try {
      const { data } = await presentationStudioApi.relayout({ slide, index, theme, dims, deck_title: deckTitle, image: { prompt: prompt.trim(), position } })
      onApply(data.slide)
      setOpen(false); setPrompt('')
      if (data.problems.length) toast({ title: tl("Ho fatto spazio all’immagine"), description: tl("Una parte del testo è passata nelle note del relatore.") })
    } catch (err) {
      toast({ title: errorDetail(err), variant: 'destructive' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div ref={boxRef} className="absolute right-3 top-3 z-30" style={{ transform: `scale(${1 / scale})`, transformOrigin: 'top right' }}
      onMouseDown={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()}>
      <IconButton size="sm" variant={open ? 'default' : 'secondary'} aria-label={tl("Aggiungi un’immagine generata")} title={tl("Aggiungi un’immagine generata")}
        aria-expanded={open} className="shadow-sm" onClick={() => setOpen(value => !value)}>
        <ImagePlus className="h-4 w-4" />
      </IconButton>
      {open && (
        <div className="ds-popover absolute right-0 top-full mt-2 w-[320px] rounded-2xl p-3" role="dialog" aria-label={tl("Nuova immagine")}>
          <p className="m-0 mb-2 text-sm font-semibold text-[var(--text-primary)]">{tl("Nuova immagine")}</p>
          <Textarea autoFocus rows={3} value={prompt} placeholder={tl("Descrivi l’immagine, ad esempio: una cellula vegetale al microscopio")}
            onChange={(event) => setPrompt(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) void submit() }} />
          <p className="m-0 mb-1.5 mt-3 text-xs text-[var(--text-secondary)]">{tl("Dove va")}</p>
          <div role="radiogroup" aria-label={tl("Posizione dell’immagine")} className="grid grid-cols-5 gap-1.5">
            {POSITIONS.map(value => {
              const selected = value === position
              return (
                <button key={value} type="button" role="radio" aria-checked={selected} title={IMAGE_POSITION_LABELS[value]} aria-label={IMAGE_POSITION_LABELS[value]}
                  onClick={() => setPosition(value)}
                  className={`rounded-[10px] p-1.5 transition-colors ${selected ? 'bg-[var(--ds-hl-bg)]' : 'bg-[var(--ds-well)] hover:bg-[var(--ds-control-hover)]'}`}>
                  <PositionGlyph position={value} selected={selected} />
                </button>
              )
            })}
          </div>
          <p className="m-0 mt-1.5 text-xs text-[var(--text-primary)]">{IMAGE_POSITION_LABELS[position]}</p>
          <p className="m-0 mt-2 text-xs text-[var(--text-secondary)]">{tl("Il testo si sposta per farle posto; l’immagine si genera nella slide.")}</p>
          <div className="mt-3 flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>{tl("Annulla")}</Button>
            <Button size="sm" disabled={busy || !prompt.trim()} onClick={() => void submit()}>
              {busy ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Sparkles className="mr-1.5 h-3.5 w-3.5" />}{tl("Genera")}
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}
