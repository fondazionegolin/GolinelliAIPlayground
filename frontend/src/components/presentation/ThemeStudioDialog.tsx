import { useEffect, useMemo, useRef, useState } from 'react'

import { ColorPicker } from '@/components/ui/ColorPicker'
import { useToast } from '@/components/ui/use-toast'
import { FileText, ImagePlus, Image as ImageIcon, Loader2, Presentation, Trash2, Upload, X } from '@/components/icons'
import { StudioSlidePreview } from './StudioSlidePreview'
import {
  Button, Dialog, DialogContent, DialogDescription, DialogTitle, Input, SearchPill, SegmentedControl, Select,
} from '@/design'
import { tl } from '@/i18n/tl'
import { ensureFontFamily } from '@/lib/slideFonts'
import {
  EMPTY_THEME_SPEC, LAYOUT_CATEGORY, LAYOUT_CATEGORY_LABELS, LAYOUT_LABELS, themesApi,
  type DeckTheme, type LayoutCategory, type StudioLayout, type StudioSlide, type ThemeCorners, type ThemeMotif, type ThemeSpec,
  type ThemeVisibility, type UserTheme,
} from '@/lib/presentationStudio'

type Dims = { width: number; height: number }

const FONTS = ['Inter', 'Plus Jakarta Sans', 'Lexend', 'Montserrat', 'Poppins', 'Nunito', 'Roboto', 'Open Sans', 'Source Sans 3',
  'Atkinson Hyperlegible', 'Georgia', 'Merriweather', 'Lora', 'Playfair Display', 'Roboto Slab', 'Source Serif 4', 'Fira Sans', 'Comic Neue']

const MOTIFS: { value: ThemeMotif; label: string }[] = [
  { value: 'underline', label: tl("Linea sotto il titolo") }, { value: 'bar', label: tl("Barra laterale") },
  { value: 'band', label: tl("Fascia in alto") }, { value: 'none', label: tl("Nessuna") },
]
const CORNERS: { value: ThemeCorners; label: string }[] = [
  { value: 'square', label: tl("Squadrati") }, { value: 'soft', label: tl("Morbidi") }, { value: 'round', label: tl("Arrotondati") },
]
const MAIN_COLORS: { key: keyof ThemeSpec['colors']; label: string }[] = [
  { key: 'background', label: tl("Sfondo") }, { key: 'text', label: tl("Testo") },
  { key: 'primary', label: tl("Primario") }, { key: 'accent', label: tl("Accento") },
]
const EXTRA_COLORS: { key: keyof ThemeSpec['colors']; label: string }[] = [
  { key: 'surface', label: tl("Schede") }, { key: 'muted', label: tl("Testo secondario") }, { key: 'border', label: tl("Bordi") },
]

const errorDetail = (error: any, fallback: string) => error?.response?.status === 402
  ? tl("Crediti IA esauriti per questo periodo.")
  : typeof error?.response?.data?.detail === 'string' ? error.response.data.detail : fallback

/**
 * Theme studio: create or edit a full user theme (palette, fonts, motif, corners, type scale, logo, preferred
 * layouts, sharing) with a live preview of four sample slides. A theme can start from the open deck, a
 * PowerPoint, a picture or a logo.
 */
export function ThemeStudioDialog({ open, theme, deck, onClose, onSaved, onDeleted }: {
  open: boolean
  /** Theme to edit (own) — or null to create one. */
  theme: UserTheme | null
  /** The open deck, for «Parti da questa presentazione». */
  deck?: { slides: StudioSlide[]; theme?: DeckTheme | null; dims: Dims; title: string } | null
  onClose: () => void
  onSaved: (theme: UserTheme) => void
  onDeleted?: (id: string) => void
}) {
  const { toast } = useToast()
  const [spec, setSpec] = useState<ThemeSpec>(theme?.spec || EMPTY_THEME_SPEC)
  const [visibility, setVisibility] = useState<ThemeVisibility>(theme?.visibility || 'private')
  const [sharedIds, setSharedIds] = useState<string[]>(theme?.shared_user_ids || [])
  const [colleagues, setColleagues] = useState<{ id: string; name: string; email: string }[]>([])
  const [colleagueQuery, setColleagueQuery] = useState('')
  const [canShare, setCanShare] = useState(false)
  const [preview, setPreview] = useState<StudioSlide[]>([])
  const [previewError, setPreviewError] = useState('')
  const [busy, setBusy] = useState<null | 'source' | 'logo' | 'save' | 'delete'>(null)
  const [showExtra, setShowExtra] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const logoRef = useRef<HTMLInputElement>(null)
  const [fileKind, setFileKind] = useState<'pptx' | 'image' | 'logo'>('image')
  const dims = deck?.dims || { width: 960, height: 540 }

  useEffect(() => {
    if (!open) return
    setSpec(theme?.spec || EMPTY_THEME_SPEC)
    setVisibility(theme?.visibility || 'private')
    setSharedIds(theme?.shared_user_ids || [])
    themesApi.list().then(({ data }) => setCanShare(data.can_share)).catch(() => undefined)
  }, [open, theme])

  useEffect(() => {
    if (!open || !canShare || colleagues.length) return
    themesApi.colleagues().then(({ data }) => setColleagues(data.teachers)).catch(() => undefined)
  }, [open, canShare, colleagues.length])

  useEffect(() => { [spec.fonts.heading, spec.fonts.body].forEach(font => font && ensureFontFamily(font)) }, [spec.fonts.heading, spec.fonts.body])

  // Live preview, debounced (deterministic server render of four sample slides).
  const specKey = JSON.stringify(spec)
  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    const timer = window.setTimeout(async () => {
      try {
        const { data } = await themesApi.preview({ spec, dims, title: deck?.title || undefined }, controller.signal)
        setPreview(data.slides)
        setPreviewError('')
      } catch (error: any) {
        if (error?.code !== 'ERR_CANCELED') setPreviewError(errorDetail(error, tl("Anteprima non disponibile")))
      }
    }, 300)
    return () => { controller.abort(); window.clearTimeout(timer) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, specKey, dims.width, dims.height])

  const patch = (next: Partial<ThemeSpec>) => setSpec(current => ({ ...current, ...next }))
  const setColor = (key: keyof ThemeSpec['colors'], value: string) => setSpec(current => ({ ...current, colors: { ...current.colors, [key]: value } }))

  const adopt = (incoming: ThemeSpec) => setSpec(current => ({
    ...EMPTY_THEME_SPEC, ...incoming,
    // Keep what the user already chose that the source does not carry.
    logo: incoming.logo ?? current.logo, logo_ratio: incoming.logo ? incoming.logo_ratio : current.logo_ratio,
  }))

  const fromDeck = async () => {
    if (!deck) return
    setBusy('source')
    try {
      const { data } = await themesApi.derive({ slides: deck.slides, theme: deck.theme, dims: deck.dims, name: deck.title ? tl("Tema di «{0}»", deck.title) : '' })
      adopt(data.spec)
    } catch (error) {
      toast({ title: errorDetail(error, tl("Non riesco a ricavare il tema dalla presentazione")), variant: 'destructive' })
    } finally { setBusy(null) }
  }

  const pickFile = (kind: 'pptx' | 'image' | 'logo') => { setFileKind(kind); window.setTimeout(() => fileRef.current?.click(), 0) }
  const fromFile = async (file: File | undefined) => {
    if (!file) return
    setBusy('source')
    try {
      const { data } = await themesApi.fromFile(file, fileKind)
      adopt(data.spec)
    } catch (error) {
      toast({ title: errorDetail(error, tl("Non riesco a ricavare un tema da questo file")), variant: 'destructive' })
    } finally { setBusy(null); if (fileRef.current) fileRef.current.value = '' }
  }
  const uploadLogo = async (file: File | undefined) => {
    if (!file) return
    setBusy('logo')
    try {
      const { data } = await themesApi.uploadLogo(file)
      patch({ logo: data.logo, logo_ratio: data.logo_ratio })
    } catch (error) {
      toast({ title: errorDetail(error, tl("Logo non caricato")), variant: 'destructive' })
    } finally { setBusy(null); if (logoRef.current) logoRef.current.value = '' }
  }

  const toggleLayout = (layout: StudioLayout) => setSpec(current => ({
    ...current,
    layouts: current.layouts.includes(layout) ? current.layouts.filter(item => item !== layout) : [...current.layouts, layout].slice(0, 12),
  }))

  const save = async () => {
    setBusy('save')
    const body = { name: spec.name.trim() || tl("Il mio tema"), spec, visibility, shared_user_ids: visibility === 'colleagues' ? sharedIds : [] }
    try {
      const { data } = theme ? await themesApi.update(theme.id, body) : await themesApi.create(body)
      toast({ title: theme ? tl("Tema aggiornato") : tl("Tema salvato") })
      onSaved(data)
    } catch (error) {
      toast({ title: errorDetail(error, tl("Tema non salvato")), variant: 'destructive' })
    } finally { setBusy(null) }
  }
  const remove = async () => {
    if (!theme || !window.confirm(tl("Eliminare il tema «{0}»? Le presentazioni che lo usano mantengono il loro aspetto.", theme.name))) return
    setBusy('delete')
    try {
      await themesApi.remove(theme.id)
      onDeleted?.(theme.id)
    } catch (error) {
      toast({ title: errorDetail(error, tl("Tema non eliminato")), variant: 'destructive' })
    } finally { setBusy(null) }
  }

  const filteredColleagues = useMemo(() => {
    const query = colleagueQuery.trim().toLowerCase()
    return query ? colleagues.filter(c => `${c.name} ${c.email}`.toLowerCase().includes(query)) : colleagues
  }, [colleagues, colleagueQuery])
  const format = dims.width / dims.height < 1.5 ? '4:3' : '16:9'
  const label = 'mb-1.5 block text-xs font-semibold text-[var(--text-secondary)]'

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose() }}>
      <DialogContent size="xl" className="max-h-[92vh] grid-rows-[auto_1fr_auto] overflow-hidden p-0" showClose={false}>
        <div className="flex items-start gap-3 px-6 pt-5">
          <div className="min-w-0">
            <DialogTitle>{theme ? tl("Modifica tema") : tl("Nuovo tema")}</DialogTitle>
            <DialogDescription>{tl("Colori, caratteri, decorazioni, logo e layout preferiti. Lo trovi tra i template quando crei o cambi stile a una presentazione.")}</DialogDescription>
          </div>
          <Button variant="ghost" size="icon" className="ml-auto shrink-0" aria-label={tl("Chiudi")} onClick={onClose}><X className="h-4 w-4" /></Button>
        </div>

        <div className="grid min-h-0 gap-6 overflow-y-auto px-6 pb-2 md:grid-cols-[minmax(0,1fr)_380px]">
          <div className="space-y-5">
            <section>
              <span className={label}>{tl("Parti da")}</span>
              <div className="flex flex-wrap gap-2">
                {deck && <Button size="sm" variant="secondary" disabled={Boolean(busy)} onClick={() => void fromDeck()}><Presentation className="mr-1.5 h-4 w-4" />{tl("Questa presentazione")}</Button>}
                <Button size="sm" variant="secondary" disabled={Boolean(busy)} onClick={() => pickFile('pptx')}><FileText className="mr-1.5 h-4 w-4" />{tl("Un PowerPoint")}</Button>
                <Button size="sm" variant="secondary" disabled={Boolean(busy)} onClick={() => pickFile('image')}><ImageIcon className="mr-1.5 h-4 w-4" />{tl("Un’immagine")}</Button>
                <Button size="sm" variant="secondary" disabled={Boolean(busy)} onClick={() => pickFile('logo')}><ImagePlus className="mr-1.5 h-4 w-4" />{tl("Un logo")}</Button>
                {busy === 'source' && <span className="flex items-center gap-1.5 text-xs text-[var(--text-secondary)]"><Loader2 className="h-3.5 w-3.5 animate-spin" />{tl("Leggo colori e caratteri…")}</span>}
              </div>
              <input ref={fileRef} type="file" hidden accept={fileKind === 'pptx' ? '.pptx,.potx' : 'image/png,image/jpeg,image/webp'} onChange={(event) => void fromFile(event.target.files?.[0])} />
            </section>

            <section>
              <label className={label} htmlFor="theme-name">{tl("Nome")}</label>
              <Input id="theme-name" density="compact" value={spec.name} maxLength={80} onChange={(event) => patch({ name: event.target.value })} />
            </section>

            <section>
              <span className={label}>{tl("Colori")}</span>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {MAIN_COLORS.map(item => (
                  <div key={item.key} className="flex items-center gap-2 rounded-[var(--control-radius)] bg-[var(--ds-well)] px-2.5 py-2">
                    <ColorPicker value={spec.colors[item.key] || '#FFFFFF'} onChange={(color) => setColor(item.key, color)} title={item.label} />
                    <span className="min-w-0 text-xs text-[var(--text-primary)]">{item.label}</span>
                  </div>
                ))}
              </div>
              <button type="button" className="mt-2 text-xs font-semibold text-[var(--ds-hl-ink)]" onClick={() => setShowExtra(value => !value)}>
                {showExtra ? tl("Meno colori") : tl("Altri colori")}
              </button>
              {showExtra && (
                <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
                  {EXTRA_COLORS.map(item => (
                    <div key={item.key} className="flex items-center gap-2 rounded-[var(--control-radius)] bg-[var(--ds-well)] px-2.5 py-2">
                      <ColorPicker value={spec.colors[item.key] || spec.colors.background} onChange={(color) => setColor(item.key, color)} title={item.label} />
                      <span className="min-w-0 text-xs text-[var(--text-primary)]">{item.label}</span>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className={label} htmlFor="theme-heading-font">{tl("Carattere dei titoli")}</label>
                <Select id="theme-heading-font" density="compact" value={spec.fonts.heading} onChange={(event) => patch({ fonts: { ...spec.fonts, heading: event.target.value } })}>
                  {[...new Set([spec.fonts.heading, ...FONTS])].map(font => <option key={font} value={font}>{font}</option>)}
                </Select>
                <ScaleSlider label={tl("Dimensione titoli")} value={spec.type_scale.heading} onChange={(heading) => patch({ type_scale: { ...spec.type_scale, heading } })} />
              </div>
              <div>
                <label className={label} htmlFor="theme-body-font">{tl("Carattere del testo")}</label>
                <Select id="theme-body-font" density="compact" value={spec.fonts.body} onChange={(event) => patch({ fonts: { ...spec.fonts, body: event.target.value } })}>
                  {[...new Set([spec.fonts.body, ...FONTS])].map(font => <option key={font} value={font}>{font}</option>)}
                </Select>
                <ScaleSlider label={tl("Dimensione testo")} value={spec.type_scale.body} onChange={(body) => patch({ type_scale: { ...spec.type_scale, body } })} />
              </div>
            </section>

            <section className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className={label} htmlFor="theme-motif">{tl("Decorazione")}</label>
                <Select id="theme-motif" density="compact" value={spec.motif} onChange={(event) => patch({ motif: event.target.value as ThemeMotif })}>
                  {MOTIFS.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
                </Select>
              </div>
              <div>
                <span className={label}>{tl("Angoli")}</span>
                <SegmentedControl<ThemeCorners> value={spec.corners} onChange={(corners) => patch({ corners })} label={tl("Angoli")} density="compact" options={CORNERS} />
              </div>
            </section>

            <section>
              <span className={label}>{tl("Logo")}</span>
              <div className="flex items-center gap-3 rounded-[var(--control-radius)] bg-[var(--ds-well)] p-2.5">
                <div className="flex h-12 w-28 shrink-0 items-center justify-center rounded-[10px] bg-white p-1.5">
                  {spec.logo ? <img src={spec.logo} alt={tl("Logo del tema")} className="max-h-full max-w-full object-contain" /> : <span className="text-[11px] text-slate-400">{tl("Nessun logo")}</span>}
                </div>
                <p className="m-0 min-w-0 flex-1 text-xs text-[var(--text-secondary)]">{tl("In alto a destra su ogni slide, più grande in copertina.")}</p>
                <Button size="sm" variant="secondary" disabled={Boolean(busy)} onClick={() => logoRef.current?.click()}>
                  {busy === 'logo' ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Upload className="mr-1.5 h-3.5 w-3.5" />}{spec.logo ? tl("Cambia") : tl("Carica")}
                </Button>
                {spec.logo && <Button size="icon" variant="ghost" aria-label={tl("Togli il logo")} onClick={() => patch({ logo: null })}><Trash2 className="h-4 w-4" /></Button>}
                <input ref={logoRef} type="file" hidden accept="image/png,image/jpeg,image/webp" onChange={(event) => void uploadLogo(event.target.files?.[0])} />
              </div>
            </section>

            <section>
              <span className={label}>{tl("Layout preferiti")} <span className="font-normal">· {tl("l’assistente e il pannello Layout li propongono per primi")}</span></span>
              <div className="space-y-2">
                {(Object.keys(LAYOUT_CATEGORY_LABELS) as LayoutCategory[]).map(category => (
                  <div key={category} className="flex flex-wrap items-center gap-1.5">
                    <span className="w-20 shrink-0 text-[11px] text-[var(--text-secondary)]">{LAYOUT_CATEGORY_LABELS[category]}</span>
                    {(Object.keys(LAYOUT_LABELS) as StudioLayout[]).filter(key => LAYOUT_CATEGORY[key] === category && key !== 'cover').map(key => {
                      const on = spec.layouts.includes(key)
                      return (
                        <button key={key} type="button" aria-pressed={on} onClick={() => toggleLayout(key)}
                          className={`rounded-full px-2.5 py-1 text-[11px] transition-colors ${on ? 'bg-[var(--ds-hl-bg)] font-semibold text-[var(--ds-hl-ink)]' : 'bg-[var(--ds-well)] text-[var(--text-primary)] hover:bg-[var(--ds-control-hover)]'}`}>
                          {LAYOUT_LABELS[key]}
                        </button>
                      )
                    })}
                  </div>
                ))}
              </div>
            </section>

            {canShare && (
              <section>
                <label className={label} htmlFor="theme-visibility">{tl("Chi lo può usare")}</label>
                <Select id="theme-visibility" density="compact" value={visibility} onChange={(event) => setVisibility(event.target.value as ThemeVisibility)}>
                  <option value="private">{tl("Solo io")}</option>
                  <option value="colleagues">{tl("Io e i colleghi che scelgo")}</option>
                  <option value="school">{tl("Tutta la scuola (docenti e studenti)")}</option>
                </Select>
                {visibility === 'colleagues' && (
                  <div className="mt-2 rounded-[var(--control-radius)] bg-[var(--ds-well)] p-2">
                    <SearchPill value={colleagueQuery} onValueChange={setColleagueQuery} placeholder={tl("Cerca un collega")} />
                    <div className="mt-2 max-h-40 space-y-0.5 overflow-y-auto">
                      {filteredColleagues.map(colleague => {
                        const on = sharedIds.includes(colleague.id)
                        return (
                          <label key={colleague.id} className="flex min-h-9 cursor-pointer items-center gap-2 rounded-[var(--control-radius)] px-2 text-xs hover:bg-[var(--ds-control-hover)]">
                            <input type="checkbox" checked={on} className="h-4 w-4 accent-[var(--ds-hl-ink)]"
                              onChange={() => setSharedIds(ids => on ? ids.filter(id => id !== colleague.id) : [...ids, colleague.id])} />
                            <span className="min-w-0 flex-1 truncate text-[var(--text-primary)]">{colleague.name}</span>
                            <span className="truncate text-[var(--text-secondary)]">{colleague.email}</span>
                          </label>
                        )
                      })}
                      {!filteredColleagues.length && <p className="m-0 px-2 py-2 text-xs text-[var(--text-secondary)]">{tl("Nessun collega trovato")}</p>}
                    </div>
                  </div>
                )}
              </section>
            )}
          </div>

          <aside className="md:sticky md:top-0 md:self-start">
            <span className={label}>{tl("Anteprima")}</span>
            <div className="grid grid-cols-2 gap-2 rounded-[var(--control-radius)] bg-[var(--ds-well)] p-2">
              {preview.length ? preview.map(slide => <StudioSlidePreview key={slide.id} slide={slide} format={format} />)
                : <div className="col-span-2 flex aspect-video items-center justify-center text-xs text-[var(--text-secondary)]">
                  {previewError || <Loader2 className="h-4 w-4 animate-spin" />}
                </div>}
            </div>
            {previewError && preview.length > 0 && <p className="mt-2 text-xs text-[var(--text-secondary)]">{previewError}</p>}
            <p className="mt-2 text-[11px] text-[var(--text-secondary)]">{tl("I contrasti sono controllati in automatico: se un colore non si legge, il testo viene ricolorato.")}</p>
          </aside>
        </div>

        <div className="flex items-center gap-2 px-6 pb-5 pt-2">
          {theme?.mine && <Button variant="ghost" disabled={Boolean(busy)} onClick={() => void remove()}><Trash2 className="mr-1.5 h-4 w-4" />{tl("Elimina")}</Button>}
          <Button variant="ghost" className="ml-auto" onClick={onClose}>{tl("Annulla")}</Button>
          <Button disabled={Boolean(busy) || !spec.name.trim()} onClick={() => void save()}>
            {busy === 'save' && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}{theme ? tl("Salva modifiche") : tl("Salva tema")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

function ScaleSlider({ label, value, onChange }: { label: string; value: number; onChange: (value: number) => void }) {
  return (
    <label className="mt-2 flex items-center gap-2 text-[11px] text-[var(--text-secondary)]">
      <span className="w-28 shrink-0">{label}</span>
      <input type="range" min={85} max={125} step={5} value={Math.round(value * 100)} onChange={(event) => onChange(Number(event.target.value) / 100)} className="min-w-0 flex-1" />
      <span className="w-9 text-right tabular-nums text-[var(--text-primary)]">{Math.round(value * 100)}%</span>
    </label>
  )
}
