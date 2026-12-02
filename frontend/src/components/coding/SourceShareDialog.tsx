import { useEffect, useState } from 'react'
import { codingApi } from '@/lib/api'
import { Button } from '@/design'
import { Code2, Download, RefreshCw } from '@/components/icons'
import { ShareDialogShell, ShareLinkPanel, SharePanel } from '@/components/share/SharePanels'
import { tl } from '@/i18n/tl'

interface SourceShare { enabled: boolean; url: string | null; version_number: number | null; outdated: boolean }

/** «Pubblica codice sorgente»: a link another instance (e.g. production) can import as a new Vibe Lab project. */
export default function SourceShareDialog({ projectId, title, onClose }: { projectId: string; title: string; onClose: () => void }) {
  const [state, setState] = useState<SourceShare | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    codingApi.getSourceShare(projectId).then(res => setState(res.data)).catch(() => setError(tl("Impossibile leggere lo stato del link.")))
  }, [projectId])

  const update = async (data: { enabled?: boolean; refresh?: boolean; regenerate?: boolean }) => {
    setBusy(true)
    setError(null)
    try { setState((await codingApi.updateSourceShare(projectId, data)).data) } catch { setError(tl("Operazione non riuscita.")) } finally { setBusy(false) }
  }
  const download = async () => {
    const res = await codingApi.downloadSourceBundle(projectId)
    const url = URL.createObjectURL(res.data as Blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${title.normalize('NFKD').replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '') || 'progetto'}.vibe.json`
    a.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  return (
    <ShareDialogShell kicker={tl("Codice sorgente")} title={title} loading={!state} error={error} onClose={onClose}
      description={tl("Chi ha il link può importare il codice di questo progetto come nuovo progetto Vibe Lab, anche su un'altra istanza (per esempio dalla prova alla produzione). Solo codice e documenti del progetto: niente storico, chat o dati degli studenti.")}>
      {state && (
        <>
          <ShareLinkPanel
            enabled={state.enabled}
            busy={busy}
            url={state.url || ''}
            fileBase={title}
            qrAlt={tl("QR del codice sorgente")}
            description={tl("Incollalo in «Nuovo › Importa codice sorgente» di Vibe Lab.")}
            onToggle={() => void update({ enabled: !state.enabled })}
            onRegenerate={() => void update({ regenerate: true })}
          />
          <SharePanel icon={<Code2 />} title={tl("Versione pubblicata")}
            description={state.version_number ? tl("Il link pubblica la versione {0}. Le modifiche successive arrivano solo se aggiorni il link.", state.version_number) : tl("Attiva il link per pubblicare la versione attuale.")}>
            <div className="mt-3 flex flex-wrap gap-2">
              {state.enabled && state.outdated && (
                <Button size="sm" tone="accent" surface="solid" disabled={busy} onClick={() => void update({ refresh: true })}>
                  <RefreshCw className="mr-1.5 h-3.5 w-3.5" />{tl("Pubblica l'ultima versione")}
                </Button>
              )}
              <Button size="sm" tone="neutral" surface="soft" onClick={() => void download()}>
                <Download className="mr-1.5 h-3.5 w-3.5" />{tl("Scarica come file")}
              </Button>
            </div>
          </SharePanel>
        </>
      )}
    </ShareDialogShell>
  )
}
