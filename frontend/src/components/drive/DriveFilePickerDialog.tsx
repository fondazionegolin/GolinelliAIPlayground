import { useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Check, ChevronLeft, Clock, HardDrive, Loader2, Users } from '@/components/icons'
import { Button, Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle, SearchPill, SegmentedControl } from '@/design'
import { driveApi, type DriveView } from '@/lib/api'
import { filesFromDriveItems } from '@/lib/dragFiles'
import { acceptMatches, exportFormatFor } from '@/lib/fileAccept'
import { CATEGORY_META, categoryOf, formatBytes, formatDate, iconFor, type DriveItem } from './driveTypes'
import { tl } from '@/i18n/tl'

type Tab = 'folder' | 'recent' | 'shared'

/** How an item can feed an upload that accepts `accept`: a stored file as is, a platform document exported in a fitting format. */
function pickability(item: DriveItem, accept: string): { ok: boolean; format?: string } {
  if (item.kind === 'folder') return { ok: false }
  if (item.kind === 'link') {
    if (item.source_type !== 'document' && item.source_type !== 'presentation') return { ok: false }
    const format = exportFormatFor(item.source_type, accept)
    return format ? { ok: true, format } : { ok: false }
  }
  return { ok: acceptMatches(accept, item.name, item.mime_type) }
}

/**
 * Explorer of the user's Files (drive), to use a file — or a document/presentation of the Documenti section, exported on the
 * fly — wherever the platform asks for an upload. Resolves the chosen items into real `File`s.
 */
export function DriveFilePickerDialog({ open, accept = '', multiple = false, onClose, onPick }: {
  open: boolean
  accept?: string
  multiple?: boolean
  onClose: () => void
  onPick: (files: File[]) => void
}) {
  const [tab, setTab] = useState<Tab>('folder')
  const [trail, setTrail] = useState<Array<{ id: string; name: string }>>([])
  const [query, setQuery] = useState('')
  const [debounced, setDebounced] = useState('')
  const [selected, setSelected] = useState<Map<string, DriveItem>>(new Map())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!open) return
    setTab('folder'); setTrail([]); setQuery(''); setDebounced(''); setSelected(new Map()); setError(''); setBusy(false)
  }, [open])
  useEffect(() => { const id = window.setTimeout(() => setDebounced(query.trim()), 250); return () => window.clearTimeout(id) }, [query])

  // The tree call links the Documenti section into the drive, so platform documents show up here too.
  useQuery({ queryKey: ['drive-picker-sync'], queryFn: async () => (await driveApi.tree()).data, enabled: open, staleTime: 60_000 })
  const parent = trail.length ? trail[trail.length - 1].id : null
  const view: DriveView = debounced ? 'search' : tab
  const listing = useQuery({
    queryKey: ['drive-picker', view, parent, debounced],
    queryFn: async () => (await driveApi.list({ view, parent_id: view === 'folder' ? parent : undefined, q: debounced || undefined })).data as { items: DriveItem[] },
    enabled: open,
  })
  const items = useMemo(() => {
    const all = (listing.data?.items || []).filter((item) => !item.trashed_at)
    // Folders first, then what can be used here, then the rest (shown dimmed so the user understands why it is missing).
    const rank = (item: DriveItem) => (item.kind === 'folder' ? 0 : pickability(item, accept).ok ? 1 : 2)
    return [...all].sort((a, b) => rank(a) - rank(b))
  }, [listing.data, accept])

  const toggle = (item: DriveItem) => {
    setSelected((prev) => {
      const next = new Map(multiple ? prev : [])
      if (prev.has(item.id)) next.delete(item.id)
      else next.set(item.id, item)
      return next
    })
  }

  const confirm = async (chosen: DriveItem[]) => {
    if (!chosen.length) return
    setBusy(true); setError('')
    try {
      const files = await filesFromDriveItems(chosen, (item) => pickability(item as DriveItem, accept).format)
      onPick(files)
    } catch {
      setError(tl("Non sono riuscito a scaricare il file scelto. Riprova."))
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v && !busy) onClose() }}>
      <DialogContent size="lg" className="z-[10012]">
        <DialogHeader><DialogTitle>{multiple ? tl("Scegli dai tuoi File") : tl("Scegli un file dai tuoi File")}</DialogTitle></DialogHeader>
        <DialogBody className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <SegmentedControl<Tab>
              value={tab}
              density="compact"
              label={tl("Dove cercare")}
              onChange={(value) => { setTab(value); setTrail([]); setQuery('') }}
              options={[
                { value: 'folder', label: tl("I miei File"), icon: <HardDrive className="h-4 w-4" /> },
                { value: 'recent', label: tl("Recenti"), icon: <Clock className="h-4 w-4" /> },
                { value: 'shared', label: tl("Condivisi con me"), icon: <Users className="h-4 w-4" /> },
              ]}
            />
            <SearchPill className="min-w-[12rem] flex-1" value={query} onValueChange={setQuery} onClear={() => setQuery('')} placeholder={tl("Cerca file e documenti…")} />
          </div>
          {tab === 'folder' && !debounced && (
            <div className="flex min-h-8 items-center gap-2 text-xs text-[var(--text-secondary)]">
              {trail.length > 0 && <Button tone="neutral" surface="ghost" density="compact" onClick={() => setTrail(trail.slice(0, -1))}><ChevronLeft />{tl("Indietro")}</Button>}
              <span className="truncate">{[tl("I miei File"), ...trail.map((t) => t.name)].join(' / ')}</span>
            </div>
          )}
          <div className="max-h-[52vh] space-y-1 overflow-y-auto">
            {listing.isLoading && <div className="flex justify-center py-10"><Loader2 className="h-5 w-5 animate-spin" /></div>}
            {!listing.isLoading && items.length === 0 && <p className="py-10 text-center text-sm text-[var(--text-secondary)]">{debounced ? tl("Nessun risultato.") : tl("Questa cartella è vuota.")}</p>}
            {items.map((item) => {
              const Icon = iconFor(item)
              const meta = CATEGORY_META[categoryOf(item)]
              const usable = pickability(item, accept)
              const isFolder = item.kind === 'folder'
              const isSelected = selected.has(item.id)
              return (
                <button
                  key={item.id}
                  type="button"
                  disabled={!isFolder && !usable.ok}
                  title={!isFolder && !usable.ok ? tl("Questo tipo di file non è accettato qui") : undefined}
                  onClick={() => (isFolder ? (setQuery(''), setTab('folder'), setTrail(debounced || tab !== 'folder' ? [{ id: item.id, name: item.name }] : [...trail, { id: item.id, name: item.name }])) : toggle(item))}
                  onDoubleClick={() => { if (!isFolder && usable.ok && !multiple) void confirm([item]) }}
                  className={`ds-control flex min-h-11 w-full items-center gap-3 rounded-[var(--control-radius)] px-3 py-2 text-left text-sm disabled:cursor-not-allowed disabled:opacity-40 ${isSelected ? 'ds-selected' : ''}`}
                >
                  <Icon className="h-4 w-4 shrink-0" style={{ color: meta.tone }} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{item.name}</span>
                    <span className="block truncate text-[11px] text-[var(--text-muted)]">
                      {isFolder ? tl("Cartella") : item.kind === 'link' ? `${meta.label} · ${tl("verrà allegato come")} .${usable.format || '—'}` : `${meta.label} · ${formatBytes(item.size_bytes)}`}
                      {item.updated_at ? ` · ${formatDate(item.updated_at)}` : ''}
                    </span>
                  </span>
                  {isSelected && <Check className="h-4 w-4 shrink-0" />}
                </button>
              )
            })}
          </div>
          {error && <p className="text-sm text-[var(--logo-pink)]">{error}</p>}
        </DialogBody>
        <DialogFooter>
          <Button tone="neutral" surface="ghost" onClick={onClose} disabled={busy}>{tl("Annulla")}</Button>
          <Button onClick={() => void confirm([...selected.values()])} disabled={!selected.size || busy}>
            {busy ? <><Loader2 className="h-4 w-4 animate-spin" />{tl("Preparo il file…")}</> : selected.size > 1 ? tl("Usa {0} file", String(selected.size)) : tl("Usa questo file")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
