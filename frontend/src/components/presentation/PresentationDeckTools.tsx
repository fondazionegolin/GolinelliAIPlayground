import { useEffect, useMemo, useState } from 'react'
import { ColorPicker } from '@/components/ui/ColorPicker'
import { Button } from '@/components/ui/button'
import { useToast } from '@/components/ui/use-toast'
import { AlertTriangle, Check, Image as ImageIcon, Loader2, Palette, Pencil, Play, Plus, ShieldCheck, X } from '@/components/icons'
import { Dialog, DialogContent, DialogDescription, DialogTitle, Select } from '@/design'
import { ThemeStudioDialog } from './ThemeStudioDialog'
import PresentationPlayer from './PresentationPlayer'
import { HeaderIconButton } from '@/components/documents/DocumentEditorHeader'
import {
  DEFAULT_THEME_OPTIONS, QUALITY_LABELS, generateDeckImages, pendingImageSlots, presentationStudioApi,
  themesApi, type DeckTheme, type QualityIssue, type ResolvedTheme, type StudioSlide, type ThemeOptions, type UserTheme,
} from '@/lib/presentationStudio'
import { tl } from '@/i18n/tl'

type Props = {
  slides: StudioSlide[]
  theme?: DeckTheme | null
  dims: { width: number; height: number }
  onApply: (slides: StudioSlide[], theme?: DeckTheme) => void
  onJump: (slideIndex: number, blockId: string | null) => void
  /** Replace one image block's picture (patched on the latest deck, edits made meanwhile survive). */
  onPatchImage: (slideId: string, blockId: string, url: string) => void
  deckTitle: string
  format: '16:9' | '4:3'
  currentSlideIndex: number
  disabled?: boolean
}

const FONT_LABELS: Record<ThemeOptions['font'], string> = {
  theme: tl("Quelli del template"), leggibile: tl("Alta leggibilità (Lexend)"), serif: tl("Classico (titoli serif)"), moderno: tl("Moderno"),
}

/** Header tools for slide decks: theme switcher + quality check (both deterministic, no AI credits). */
export default function PresentationDeckTools({ slides, theme, dims, onApply, onJump, onPatchImage, deckTitle, format, currentSlideIndex, disabled }: Props) {
  const [presenting, setPresenting] = useState<number | null>(null)
  const { toast } = useToast()
  const [themeOpen, setThemeOpen] = useState(false)
  const [qualityOpen, setQualityOpen] = useState(false)
  const [issues, setIssues] = useState<QualityIssue[]>([])
  const [checking, setChecking] = useState(false)
  const [imageProgress, setImageProgress] = useState<{ done: number; total: number } | null>(null)
  const pendingImages = useMemo(() => pendingImageSlots(slides).length, [slides])

  const generateImages = async () => {
    const result = await generateDeckImages(slides, { deckTitle, theme }, (slot, url) => onPatchImage(slot.slideId, slot.blockId, url),
      (done, total) => setImageProgress({ done, total }))
    setImageProgress(null)
    toast({ title: tl("Immagini generate"), description: `${result.generated} pronte${result.failed ? `, ${result.failed} non riuscite` : ''}.` })
  }

  // Background check, debounced: keeps the badge current while the user edits.
  const signature = useMemo(() => JSON.stringify(slides.map(slide => slide.blocks)), [slides])
  useEffect(() => {
    if (disabled || slides.length === 0) { setIssues([]); return }
    let cancelled = false
    const timer = window.setTimeout(async () => {
      setChecking(true)
      try {
        const response = await presentationStudioApi.quality({ slides, theme, dims, fix: false })
        if (!cancelled) setIssues(response.data.issues)
      } catch { /* the badge simply stays as it was */ }
      finally { if (!cancelled) setChecking(false) }
    }, 1200)
    return () => { cancelled = true; window.clearTimeout(timer) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature, theme?.id, dims.width, dims.height, disabled])

  const fixAll = async () => {
    setChecking(true)
    try {
      const response = await presentationStudioApi.quality({ slides, theme, dims, fix: true })
      if (response.data.slides) onApply(response.data.slides)
      toast({ title: tl("Slide sistemate"), description: tl("{0} problemi corretti automaticamente.", response.data.issues.length) })
    } catch (error: any) {
      toast({ title: tl("Correzione non riuscita"), description: error?.response?.data?.detail || error?.message, variant: 'destructive' })
    } finally {
      setChecking(false)
    }
  }

  return (
    <>
      <HeaderIconButton label={tl("Presenta a schermo intero (dalla slide corrente)")} onClick={() => setPresenting(currentSlideIndex)} emphasis>
        <Play className="h-4 w-4" />
      </HeaderIconButton>
      {presenting !== null && <PresentationPlayer slides={slides} format={format} startIndex={presenting} onClose={() => setPresenting(null)} />}
      <HeaderIconButton label={tl("Tema della presentazione")} onClick={() => setThemeOpen(true)} active={themeOpen} disabled={disabled}>
        <Palette className="h-4 w-4" />
      </HeaderIconButton>
      <span className="relative">
        <HeaderIconButton label={issues.length ? tl("Controllo qualità: {0} problemi", issues.length) : tl("Controllo qualità")} onClick={() => setQualityOpen(value => !value)} active={qualityOpen} disabled={disabled}>
          <ShieldCheck className="h-4 w-4" />
        </HeaderIconButton>
        {issues.length + pendingImages > 0 && !disabled && (
          <span className="pointer-events-none absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-amber-500 px-1 text-[10px] font-semibold text-white">{issues.length + pendingImages}</span>
        )}
      </span>

      {qualityOpen && (
        <div className="fixed right-4 top-16 z-50 w-80 rounded-2xl border border-slate-200 bg-white shadow-2xl" role="dialog" aria-label={tl("Controllo qualità")}>
          <div className="flex items-center gap-2 border-b border-slate-100 px-4 py-3">
            <ShieldCheck className="h-4 w-4 text-emerald-600" />
            <span className="text-sm font-semibold text-slate-900">{tl("Controllo qualità")}</span>
            {checking && <Loader2 className="h-3.5 w-3.5 animate-spin text-slate-400" />}
            <button type="button" onClick={() => setQualityOpen(false)} className="ml-auto rounded p-1 text-slate-400 hover:bg-slate-100" aria-label={tl("Chiudi")}><X className="h-4 w-4" /></button>
          </div>
          {pendingImages > 0 && (
            <div className="flex items-center gap-2 border-b border-slate-100 px-4 py-3">
              <ImageIcon className="h-4 w-4 shrink-0 text-indigo-500" />
              <span className="flex-1 text-xs text-slate-700">{pendingImages} {pendingImages === 1 ? tl("spazio immagine da riempire") : tl("spazi immagine da riempire")}</span>
              <Button tone="accent" surface="soft" density="compact" disabled={Boolean(imageProgress)} onClick={() => void generateImages()}>
                {imageProgress ? `${imageProgress.done}/${imageProgress.total}` : tl("Genera con IA")}
              </Button>
            </div>
          )}
          {issues.length === 0 ? (
            <p className="flex items-center gap-2 px-4 py-5 text-sm text-slate-600"><Check className="h-4 w-4 text-emerald-600" /> {tl("Nessun problema: testi leggibili, nulla fuori dalla slide.")}</p>
          ) : (
            <>
              <ul className="max-h-80 overflow-y-auto px-2 py-2">
                {issues.map((issue, index) => (
                  <li key={`${issue.slide_index}-${issue.block_id}-${issue.code}-${index}`}>
                    <button type="button" onClick={() => onJump(issue.slide_index, issue.block_id)} className="flex w-full items-start gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-slate-50">
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-500" />
                      <span className="text-xs text-slate-700"><b>Slide {issue.slide_index + 1}</b> · {QUALITY_LABELS[issue.code] || issue.message}</span>
                    </button>
                  </li>
                ))}
              </ul>
              <div className="border-t border-slate-100 p-3">
                <Button tone="accent" density="compact" className="w-full" disabled={checking} onClick={() => void fixAll()}>{tl("Correggi tutto automaticamente")}</Button>
                <p className="mt-2 text-[11px] text-slate-500">{tl("Ricolora i testi illeggibili, riporta dentro la slide gli oggetti e rimuove le forme vuote. Puoi annullare con Ctrl+Z.")}</p>
              </div>
            </>
          )}
        </div>
      )}

      {themeOpen && (
        <ThemeDialog
          current={theme}
          deck={{ slides, theme, dims, title: deckTitle }}
          onClose={() => setThemeOpen(false)}
          onApply={async (themeId, options) => {
            try {
              const custom = themeId === 'custom' ? theme?.custom : undefined
              const response = await presentationStudioApi.retheme({ slides, theme_id: themeId, options, dims, custom, saved_id: custom ? theme?.saved_id : undefined })
              onApply(response.data.slides, response.data.theme)
              setThemeOpen(false)
              toast({ title: tl("Tema «{0}» applicato", response.data.resolved_theme.name), description: tl("Le modifiche fatte a mano sono state conservate.") })
            } catch (error: any) {
              toast({ title: tl("Tema non applicato"), description: error?.response?.data?.detail || error?.message, variant: 'destructive' })
            }
          }}
        />
      )}
    </>
  )
}

type ThemeChoice = { key: string; name: string; description: string; colors: Record<string, string>; fonts: { heading: string; body: string }; logo?: string | null; owner?: string | null; user?: UserTheme }

function ThemeSwatch({ choice, selected, onSelect, onEdit }: { choice: ThemeChoice; selected: boolean; onSelect: () => void; onEdit?: () => void }) {
  return (
    <div className={`group relative overflow-hidden rounded-[14px] transition-colors ${selected ? 'bg-[var(--ds-hl-bg)]' : 'bg-[var(--ds-well)] hover:bg-[var(--ds-control-hover)]'}`}>
      <button type="button" onClick={onSelect} aria-pressed={selected} className="block w-full p-1.5 text-left">
        <div className="relative flex aspect-video flex-col justify-center gap-1.5 rounded-[10px] px-4" style={{ background: choice.colors.background }}>
          {choice.logo && <img src={choice.logo} alt="" className="absolute right-2 top-2 h-4 max-w-[40%] object-contain" />}
          <span className="text-sm font-semibold" style={{ color: choice.colors.text, fontFamily: choice.fonts.heading }}>{tl("Titolo della slide")}</span>
          <span className="h-1 w-8 rounded" style={{ background: choice.colors.accent }} />
          <span className="text-[11px]" style={{ color: choice.colors.muted || choice.colors.text, fontFamily: choice.fonts.body }}>{tl("Testo del paragrafo")}</span>
          <span className="mt-1 h-4 w-16 rounded" style={{ background: choice.colors.primary }} />
        </div>
        <span className={`mt-1.5 block truncate px-1 text-sm ${selected ? 'font-semibold text-[var(--ds-hl-ink)]' : 'text-[var(--text-primary)]'}`}>{choice.name}</span>
        <span className="block truncate px-1 pb-0.5 text-[11px] text-[var(--text-secondary)]">{choice.owner ? tl("di {0}", choice.owner) : choice.description || '\u00a0'}</span>
      </button>
      {onEdit && (
        <button type="button" onClick={onEdit} aria-label={tl("Modifica il tema")} title={tl("Modifica il tema")}
          className="absolute right-3 top-3 hidden rounded-full bg-white/90 p-1.5 text-slate-700 shadow-sm group-hover:block focus-visible:block">
          <Pencil className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  )
}

function ThemeDialog({ current, deck, onClose, onApply }: {
  current?: DeckTheme | null
  deck: { slides: StudioSlide[]; theme?: DeckTheme | null; dims: { width: number; height: number }; title: string }
  onClose: () => void
  onApply: (themeId: string, options: Partial<ThemeOptions>) => Promise<void>
}) {
  const [catalog, setCatalog] = useState<ResolvedTheme[]>([])
  const [mine, setMine] = useState<UserTheme[]>([])
  const [shared, setShared] = useState<UserTheme[]>([])
  const initialKey = current?.id === 'custom' ? (current.saved_id ? `user:${current.saved_id}` : 'custom') : current?.id || 'aula'
  const [themeId, setThemeId] = useState(initialKey)
  const [options, setOptions] = useState<ThemeOptions>({ ...DEFAULT_THEME_OPTIONS, ...(current?.options || {}) })
  const [applying, setApplying] = useState(false)
  const [studio, setStudio] = useState<{ theme: UserTheme | null } | null>(null)

  const loadUserThemes = () => themesApi.list().then(({ data }) => { setMine(data.mine); setShared(data.shared) }).catch(() => undefined)
  useEffect(() => {
    presentationStudioApi.templates().then(response => setCatalog(response.data.themes)).catch(() => setCatalog([]))
    void loadUserThemes()
  }, [])

  const fromUser = (item: UserTheme): ThemeChoice => ({
    key: item.theme_id, name: item.name, description: '', colors: item.resolved.colors, fonts: item.resolved.fonts,
    logo: item.spec.logo, owner: item.mine ? null : item.owner_name, user: item,
  })
  const deckOwn = current?.id === 'custom' && !current.saved_id && current.custom
    ? { key: 'custom', name: String((current.custom as { name?: string }).name || tl("Stile di questa presentazione")), description: tl("Tema attuale"),
        colors: ((current.custom as { colors?: Record<string, string> }).colors) || {}, fonts: { heading: 'Inter', body: 'Inter' } } as ThemeChoice
    : null
  const all: ThemeChoice[] = [
    ...(deckOwn ? [deckOwn] : []), ...mine.map(fromUser), ...shared.map(fromUser),
    ...catalog.map(theme => ({ key: theme.id, name: theme.name, description: theme.description, colors: theme.colors, fonts: theme.fonts })),
  ]
  const selected = all.find(choice => choice.key === themeId)

  return (
    <Dialog open onOpenChange={(next) => { if (!next) onClose() }}>
      <DialogContent size="xl" className="max-h-[90vh] grid-rows-[auto_1fr_auto] overflow-hidden p-0" showClose={false}>
        <div className="flex items-start gap-3 px-6 pt-5">
          <div>
            <DialogTitle>{tl("Tema della presentazione")}</DialogTitle>
            <DialogDescription>{tl("Cambia colori, caratteri e decorazioni di tutte le slide. Contenuti e modifiche fatte a mano restano.")}</DialogDescription>
          </div>
          <Button variant="ghost" size="icon" className="ml-auto shrink-0" aria-label={tl("Chiudi")} onClick={onClose}><X className="h-4 w-4" /></Button>
        </div>
        <div className="min-h-0 space-y-5 overflow-y-auto px-6 pb-2">
          <section>
            <div className="mb-2 flex items-center gap-2">
              <h4 className="m-0 text-sm font-semibold text-[var(--text-primary)]">{tl("I tuoi temi")}</h4>
              <Button size="sm" variant="ghost" className="ml-auto" onClick={() => setStudio({ theme: null })}><Plus className="mr-1.5 h-4 w-4" />{tl("Nuovo tema")}</Button>
            </div>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
              {deckOwn && <ThemeSwatch choice={deckOwn} selected={themeId === deckOwn.key} onSelect={() => setThemeId(deckOwn.key)} />}
              {mine.map(item => <ThemeSwatch key={item.id} choice={fromUser(item)} selected={themeId === item.theme_id} onSelect={() => setThemeId(item.theme_id)} onEdit={() => setStudio({ theme: item })} />)}
              <button type="button" onClick={() => setStudio({ theme: null })}
                className="flex aspect-[4/3] flex-col items-center justify-center gap-1.5 rounded-[14px] bg-[var(--ds-well)] p-3 text-center text-xs text-[var(--text-secondary)] hover:bg-[var(--ds-control-hover)]">
                <Plus className="h-5 w-5" />
                <span className="font-semibold text-[var(--text-primary)]">{tl("Crea un tema")}</span>
                <span>{tl("da questa presentazione, un PowerPoint, un’immagine o un logo")}</span>
              </button>
            </div>
          </section>
          {shared.length > 0 && (
            <section>
              <h4 className="mb-2 mt-0 text-sm font-semibold text-[var(--text-primary)]">{tl("Condivisi con te")}</h4>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                {shared.map(item => <ThemeSwatch key={item.id} choice={fromUser(item)} selected={themeId === item.theme_id} onSelect={() => setThemeId(item.theme_id)} />)}
              </div>
            </section>
          )}
          <section>
            <h4 className="mb-2 mt-0 text-sm font-semibold text-[var(--text-primary)]">{tl("Template della piattaforma")}</h4>
            {catalog.length === 0 && <Loader2 className="h-5 w-5 animate-spin text-[var(--text-secondary)]" />}
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
              {catalog.map(theme => {
                const choice = all.find(item => item.key === theme.id)!
                return <ThemeSwatch key={theme.id} choice={choice} selected={themeId === theme.id} onSelect={() => setThemeId(theme.id)} />
              })}
            </div>
          </section>
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-6 pb-5 pt-3 text-xs text-[var(--text-primary)]">
          <label className="flex items-center gap-1.5">{tl("Caratteri")}
            <Select density="compact" className="w-48" value={options.font} onChange={(event) => setOptions({ ...options, font: event.target.value as ThemeOptions['font'] })}>
              {(Object.keys(FONT_LABELS) as ThemeOptions['font'][]).map(key => <option key={key} value={key}>{key === 'theme' ? tl("Quelli del tema") : FONT_LABELS[key]}</option>)}
            </Select>
          </label>
          <label className="flex items-center gap-1.5">{tl("Accento")}
            <ColorPicker value={options.accent || selected?.colors.accent || '#0891B2'} onChange={(color) => setOptions({ ...options, accent: color })} title={tl("Colore")} />
            {options.accent && <button type="button" onClick={() => setOptions({ ...options, accent: null })} className="font-semibold text-[var(--ds-hl-ink)]">{tl("del tema")}</button>}
          </label>
          <label className="flex items-center gap-1.5"><input type="checkbox" checked={options.large_text} onChange={(event) => setOptions({ ...options, large_text: event.target.checked })} /> {tl("Testo più grande")}</label>
          <label className="flex items-center gap-1.5"><input type="checkbox" checked={options.slide_numbers} onChange={(event) => setOptions({ ...options, slide_numbers: event.target.checked })} /> {tl("Numeri di pagina")}</label>
          <Button className="ml-auto" disabled={applying || !selected} onClick={async () => { setApplying(true); try { await onApply(themeId, options) } finally { setApplying(false) } }}>
            {applying ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Palette className="mr-1.5 h-4 w-4" />} {tl("Applica")}
          </Button>
        </div>
      </DialogContent>
      {studio && (
        <ThemeStudioDialog open theme={studio.theme} deck={deck} onClose={() => setStudio(null)}
          onSaved={(saved) => { setStudio(null); void loadUserThemes(); setThemeId(saved.theme_id) }}
          onDeleted={(id) => { setStudio(null); void loadUserThemes(); if (themeId === `user:${id}`) setThemeId('aula') }} />
      )}
    </Dialog>
  )
}
