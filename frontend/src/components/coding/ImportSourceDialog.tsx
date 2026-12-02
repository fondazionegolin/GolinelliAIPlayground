import { useRef, useState } from 'react'
import { codingApi } from '@/lib/api'
import { Button, Input, KindLabel } from '@/design'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/design/primitives/Dialog'
import { Loader2, Upload } from '@/components/icons'
import { tl } from '@/i18n/tl'

interface Preview { title: string; is_platform: boolean; files: number; code_files: number; knowledge: string[]; source: { instance: string; version_number: number | null } }

/** «Importa codice sorgente»: a source link (or a .vibe.json file) becomes a new project of the current user. */
export default function ImportSourceDialog({ sessionId, onClose, onImported }: { sessionId: string; onClose: () => void; onImported: (project: any) => void }) {
  const [link, setLink] = useState('')
  const [bundle, setBundle] = useState<unknown>(null)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [title, setTitle] = useState('')
  const [busy, setBusy] = useState<'preview' | 'import' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  const source = () => (bundle ? { bundle } : { link: link.trim() })
  const load = async (data: { link?: string; bundle?: unknown }) => {
    setBusy('preview'); setError(null); setPreview(null)
    try {
      const res = await codingApi.previewSource(data)
      setPreview(res.data); setTitle(res.data.title)
    } catch (err: any) {
      setError(err?.response?.data?.detail || tl("Impossibile leggere il codice sorgente."))
    } finally { setBusy(null) }
  }
  const pickFile = async (file: File | undefined) => {
    if (!file) return
    try {
      const data = JSON.parse(await file.text())
      setBundle(data); setLink('')
      await load({ bundle: data })
    } catch { setError(tl("Il file non è un codice sorgente di Vibe Lab.")) }
  }
  const importNow = async () => {
    setBusy('import'); setError(null)
    try {
      const res = await codingApi.importSource({ ...source(), session_id: sessionId, title: title.trim() || undefined })
      onImported(res.data)
    } catch (err: any) {
      setError(err?.response?.data?.detail || tl("Importazione non riuscita."))
      setBusy(null)
    }
  }

  return (
    <Dialog open onOpenChange={next => { if (!next && busy !== 'import') onClose() }}>
      <DialogContent size="md" surface="base">
        <DialogHeader>
          <DialogTitle>{tl("Importa codice sorgente")}</DialogTitle>
          <DialogDescription>{tl("Incolla il link pubblicato con «Condividi › Pubblica codice sorgente», anche da un'altra istanza di Golinelli.ai. Diventa un nuovo progetto tuo, in bozza.")}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <form className="flex gap-2" onSubmit={event => { event.preventDefault(); if (link.trim()) { setBundle(null); void load({ link: link.trim() }) } }}>
            <Input value={link} onChange={event => { setLink(event.target.value); setPreview(null) }} placeholder="https://dev.golinelli.ai/api/v1/coding/source/…" aria-label={tl("Link del codice sorgente")} className="min-w-0 flex-1" />
            <Button type="submit" tone="neutral" surface="soft" disabled={!link.trim() || busy !== null}>{busy === 'preview' ? <Loader2 className="h-4 w-4 animate-spin" /> : tl("Leggi")}</Button>
          </form>
          <button type="button" onClick={() => fileRef.current?.click()} className="inline-flex items-center gap-1.5 text-sm text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
            <Upload className="h-4 w-4" />{tl("oppure carica un file .vibe.json")}
          </button>
          <input ref={fileRef} type="file" accept=".json,application/json" className="hidden" onChange={event => void pickFile(event.target.files?.[0])} />

          {preview && (
            <div className="space-y-3 rounded-[var(--card-radius)] bg-[var(--surface-muted)] p-4">
              <div className="flex flex-wrap items-center gap-2">
                <KindLabel kind="vibe">{preview.is_platform ? tl("Piattaforma") : tl("App")}</KindLabel>
                <span className="text-xs text-[var(--text-secondary)]">
                  {tl("{0} file di codice", preview.code_files)}{preview.knowledge.length ? ` · ${preview.knowledge.join(', ')}` : ''}
                  {preview.source.instance ? ` · ${tl("da {0}", preview.source.instance)}` : ''}{preview.source.version_number ? ` · v${preview.source.version_number}` : ''}
                </span>
              </div>
              <label className="block text-xs font-semibold text-[var(--text-secondary)]">{tl("Titolo del nuovo progetto")}
                <Input value={title} onChange={event => setTitle(event.target.value)} className="mt-1" />
              </label>
              {preview.is_platform && <p className="text-xs text-[var(--text-secondary)]">{tl("È una piattaforma: dopo l'importazione pubblicala in questa sessione. Le raccolte partono vuote.")}</p>}
            </div>
          )}
          {error && <p className="text-sm text-[var(--ds-status-late-ink)]">{error}</p>}
        </div>
        <DialogFooter>
          <Button tone="neutral" surface="ghost" onClick={onClose} disabled={busy === 'import'}>{tl("Annulla")}</Button>
          <Button tone="accent" surface="solid" disabled={!preview || busy !== null} onClick={() => void importNow()}>
            {busy === 'import' ? <><Loader2 className="mr-1.5 h-4 w-4 animate-spin" />{tl("Importo…")}</> : tl("Importa come nuovo progetto")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
