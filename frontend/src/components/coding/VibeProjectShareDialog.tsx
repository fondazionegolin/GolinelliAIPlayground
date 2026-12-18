import { useState } from 'react'
import { Code2, Copy, EyeOff, Users } from '@/components/icons'
import { Button } from '@/design'
import { ShareDialogShell, ShareLinkPanel, SharePanel } from '@/components/share/SharePanels'
import { codingApi } from '@/lib/api'
import { createVibePlatformApi } from '@/lib/vibePlatform'
import { apiErrorText } from '@/lib/apiError'
import { tl } from '@/i18n/tl'
import type { LibraryProject } from '@/components/coding/VibeLabLibrary'
import VibeSiteDataPanel from '@/components/coding/VibeSiteDataPanel'

/** Public address of a project on the web: the platform app, or the last published static site. */
export function projectWebUrl(project: LibraryProject): string | null {
  if (project.platform_id) return `${window.location.origin}/vibe/${project.platform_id}`
  if (project.publication_url) return `${window.location.origin}${project.publication_url}`
  return null
}

export function projectIsOnline(project: LibraryProject): boolean {
  return project.platform_id ? project.platform_active !== false : Boolean(project.publication_url)
}

/**
 * «Condividi» from the Vibe Lab library, without opening the project: web site link + QR (publish / unpublish),
 * class sharing, copies in other classes and sessions, source link.
 */
export default function VibeProjectShareDialog({ project, isTeacher, onClose, onChanged, onCopyToSessions, onSourceShare }: {
  project: LibraryProject
  isTeacher: boolean
  onClose: () => void
  /** Reload the library after a change. */
  onChanged: () => void
  onCopyToSessions?: () => void
  onSourceShare: () => void
}) {
  const [state, setState] = useState(project)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const online = projectIsOnline(state)
  const url = projectWebUrl(state) || ''
  const shared = state.visibility === 'class_shared'

  const run = async (key: string, action: () => Promise<Partial<LibraryProject> | void>) => {
    setBusy(key)
    setError(null)
    try {
      const patch = await action()
      if (patch) setState((current) => ({ ...current, ...patch }))
      onChanged()
    } catch (err) {
      setError(apiErrorText(err, tl("Operazione non riuscita")))
    } finally {
      setBusy(null)
    }
  }

  const toggleSite = () => run('site', async () => {
    if (online) {
      await codingApi.unpublishProject(state.id)
      return state.platform_id ? { platform_active: false } : { publication_url: null }
    }
    if (state.platform_id) {
      const platformApi = createVibePlatformApi()
      const info = (await platformApi.forProject(state.id)).data
      await platformApi.settings(state.platform_id, { active: true, session_access: info?.session_access ?? true })
      return { platform_active: true }
    }
    const response = await codingApi.publishProject(state.id)
    return { publication_url: (response.data as { url_path: string }).url_path }
  })

  const toggleClass = () => run('class', async () => {
    if (shared) {
      await codingApi.hideProjectFromClass(state.id)
      return { visibility: 'private' }
    }
    await codingApi.shareToClass(state.id)
    return { visibility: 'class_shared' }
  })

  return (
    <ShareDialogShell kicker="Vibe Lab" title={tl("Condividi «{0}»", state.title)} onClose={onClose} error={error}
      description={tl("Pubblica il sito con un link e un QR, condividilo con la classe o copialo in altre classi e sessioni.")}>
      <ShareLinkPanel enabled={online} onToggle={() => void toggleSite()} busy={busy === 'site'} url={url} fileBase={state.title}
        qrAlt={tl("QR del sito di {0}", state.title)}
        description={state.platform_id
          ? tl("La piattaforma è raggiungibile da questo link: chi lo apre accede con le regole che hai impostato. Spegnendo il link la piattaforma va offline.")
          : online
            ? tl("Chiunque abbia il link vede il sito, senza account. Spegnendolo il sito va offline; ripubblicando torna lo stesso link.")
            : tl("Accendi per pubblicare la versione attuale come sito web e ottenere link e QR.")} />
      <div className="space-y-4">
        <SharePanel icon={<Users />} title={tl("Classe di questa sessione")}
          description={[state.class_name, state.session_title].filter(Boolean).join(' · ') || undefined}>
          <p className="mt-2 text-xs leading-5 text-[var(--text-secondary)]">
            {shared ? tl("Gli studenti lo vedono e possono farne una copia da modificare.") : tl("Solo tu lo vedi. Condividendolo appare nella chat di classe e gli studenti possono remixarlo.")}
          </p>
          <Button className="mt-3 rounded-full" tone="neutral" surface="outline" density="compact" disabled={busy === 'class'} onClick={() => void toggleClass()}>
            {shared ? <><EyeOff className="h-3.5 w-3.5" /> {tl("Nascondi alla classe")}</> : <><Users className="h-3.5 w-3.5" /> {tl("Condividi con la classe")}</>}
          </Button>
        </SharePanel>
        {!state.platform_id && <VibeSiteDataPanel projectId={state.id} />}
        {isTeacher && onCopyToSessions && (
          <SharePanel icon={<Copy />} title={tl("Altre classi e sessioni")} description={tl("Ogni sessione scelta riceve una copia indipendente.")}>
            <Button className="mt-3 rounded-full" tone="neutral" surface="outline" density="compact" onClick={onCopyToSessions}>
              <Copy className="h-3.5 w-3.5" /> {tl("Scegli classi e sessioni…")}
            </Button>
          </SharePanel>
        )}
        <SharePanel icon={<Code2 />} title={tl("Codice sorgente")} description={state.source_share_url ? tl("Link al codice attivo: si importa come nuovo progetto, anche su un'altra installazione.") : tl("Un link per importare il codice come nuovo progetto, anche su un'altra installazione.")}>
          <Button className="mt-3 rounded-full" tone="neutral" surface="outline" density="compact" onClick={onSourceShare}>
            <Code2 className="h-3.5 w-3.5" /> {state.source_share_url ? tl("Gestisci link al codice") : tl("Crea link al codice")}
          </Button>
        </SharePanel>
      </div>
    </ShareDialogShell>
  )
}
