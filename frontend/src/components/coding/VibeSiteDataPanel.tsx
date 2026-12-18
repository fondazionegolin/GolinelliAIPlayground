import { useEffect, useState } from 'react'
import { Database, RotateCcw, Trash2 } from '@/components/icons'
import { Button } from '@/design'
import { SharePanel } from '@/components/share/SharePanels'
import { codingApi } from '@/lib/api'
import { apiErrorText } from '@/lib/apiError'
import { tl } from '@/i18n/tl'

type SiteAccount = { id: string; username: string; name: string; created_at: string | null; last_login_at: string | null }
type SiteAdmin = {
  accounts: SiteAccount[]
  visitors: number
  files: { count: number; bytes: number }
  shared_keys: number
}

const size = (bytes: number) => bytes >= 1_000_000 ? `${(bytes / 1_000_000).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1000))} KB`

/**
 * What visitors left in an ordinary page (saveData, demo accounts from GolinelliAI.auth, files from GolinelliAI.files):
 * a summary, the demo accounts, and «Azzera dati demo» to start the prototype over.
 */
export default function VibeSiteDataPanel({ projectId }: { projectId: string }) {
  const [info, setInfo] = useState<SiteAdmin | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = () => codingApi.getSiteAdmin(projectId)
    .then((response) => setInfo(response.data as SiteAdmin))
    .catch((err) => setError(apiErrorText(err, tl("Dati della pagina non disponibili"))))

  useEffect(() => { void load() }, [projectId])  // eslint-disable-line react-hooks/exhaustive-deps

  const act = async (key: string, action: () => Promise<unknown>) => {
    setBusy(key)
    setError(null)
    try {
      await action()
      await load()
    } catch (err) {
      setError(apiErrorText(err, tl("Operazione non riuscita")))
    } finally {
      setBusy(null)
    }
  }

  const empty = info && !info.accounts.length && !info.visitors && !info.files.count && !info.shared_keys
  const summary = info
    ? [
        tl("{0} account demo", info.accounts.length),
        tl("{0} visitatori con dati salvati", info.visitors),
        info.files.count ? tl("{0} file ({1})", info.files.count, size(info.files.bytes)) : tl("nessun file"),
      ].join(' · ')
    : tl("Caricamento…")

  return (
    <SharePanel icon={<Database />} title={tl("Dati della pagina")}
      description={tl("Chi usa la pagina ritrova i propri dati, l'account demo e i file caricati alle visite successive.")}>
      <p className="mt-2 text-xs leading-5 text-[var(--text-secondary)]">{summary}</p>
      {info && info.accounts.length > 0 && (
        <ul className="mt-2 max-h-40 space-y-1 overflow-y-auto">
          {info.accounts.map((account) => (
            <li key={account.id} className="ds-well-tile flex items-center gap-2 rounded-xl px-3 py-1.5 text-xs">
              <span className="min-w-0 flex-1 truncate font-semibold text-[var(--text-primary)]">
                {account.name}{account.name !== account.username && <span className="font-normal text-[var(--text-secondary)]"> · {account.username}</span>}
              </span>
              {account.last_login_at && <span className="shrink-0 text-[10px] text-[var(--text-secondary)]">{new Date(account.last_login_at).toLocaleDateString()}</span>}
              <Button tone="danger" surface="ghost" density="compact" disabled={busy !== null}
                aria-label={tl("Elimina l'account demo {0}", account.username)} title={tl("Elimina l'account e i suoi dati")}
                onClick={() => void act(`account:${account.id}`, () => codingApi.deleteSiteAccount(projectId, account.id))}>
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
            </li>
          ))}
        </ul>
      )}
      {error && <p className="mt-2 text-xs font-semibold text-rose-600">{error}</p>}
      {!empty && info && (confirming ? (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <span className="text-xs text-[var(--text-primary)]">{tl("Cancellare dati, account demo e file di tutti i visitatori?")}</span>
          <Button className="rounded-full" tone="danger" surface="solid" density="compact" disabled={busy !== null}
            onClick={() => void act('reset', () => codingApi.resetSiteData(projectId, { shared: true }).then(() => setConfirming(false)))}>
            {tl("Azzera")}
          </Button>
          <Button className="rounded-full" tone="neutral" surface="ghost" density="compact" onClick={() => setConfirming(false)}>{tl("Annulla")}</Button>
        </div>
      ) : (
        <Button className="mt-3 rounded-full" tone="neutral" surface="outline" density="compact" disabled={busy !== null} onClick={() => setConfirming(true)}>
          <RotateCcw className="h-3.5 w-3.5" /> {tl("Azzera dati demo")}
        </Button>
      ))}
    </SharePanel>
  )
}
