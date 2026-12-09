import { useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { CloudOff, Code2, Copy, Download, ExternalLink, EyeOff, Globe, Link2, Settings, Share2, Trash2, Users } from '@/components/icons'
import type { LibraryAction } from '@/design'
import type { LibraryProject } from '@/components/coding/VibeLabLibrary'
import VibeProjectShareDialog, { projectIsOnline, projectWebUrl } from '@/components/coding/VibeProjectShareDialog'
import SourceShareDialog from '@/components/coding/SourceShareDialog'
import SessionTargetDialog from '@/components/teacher/SessionTargetDialog'
import { useToast } from '@/components/ui/use-toast'
import { codingApi } from '@/lib/api'
import { apiErrorText } from '@/lib/apiError'
import { tl } from '@/i18n/tl'

/**
 * The ⋮ menu of each Vibe Lab library card (owner request 2026-12-09): everything can be done without opening the
 * project — share, web link, unpublish, hide from the class, copies in other classes / sessions, source link, ZIP, delete.
 */
export function useVibeLibraryActions({ isTeacher, onOpen, reload, onDeleted }: {
  isTeacher: boolean
  onOpen: (project: LibraryProject) => void
  reload: () => void
  onDeleted?: (projectId: string) => void
}): { actionsFor: (project: LibraryProject) => LibraryAction[]; dialogs: ReactNode } {
  const { toast } = useToast()
  const navigate = useNavigate()
  const [shareTarget, setShareTarget] = useState<LibraryProject | null>(null)
  const [copyTarget, setCopyTarget] = useState<LibraryProject | null>(null)
  const [sourceTarget, setSourceTarget] = useState<LibraryProject | null>(null)

  const fail = (fallback: string) => (error: unknown) => toast({ variant: 'destructive', title: apiErrorText(error, fallback) })

  const copyLink = async (url: string, done: string) => {
    try {
      await navigator.clipboard.writeText(url)
      toast({ title: done })
    } catch {
      toast({ title: url })
    }
  }

  const downloadZip = async (project: LibraryProject) => {
    try {
      const response = await codingApi.downloadProjectZip(project.id)
      const href = URL.createObjectURL(new Blob([response.data], { type: 'application/zip' }))
      const link = document.createElement('a')
      link.href = href
      link.download = `${project.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'vibe-lab-app'}.zip`
      link.click()
      URL.revokeObjectURL(href)
    } catch (error) { fail(tl("Download ZIP non riuscito."))(error) }
  }

  const actionsFor = (project: LibraryProject): LibraryAction[] => {
    const owner = Boolean(project.is_owned_by_current_user)
    const online = projectIsOnline(project)
    const url = online ? projectWebUrl(project) : null
    const shared = project.visibility === 'class_shared'
    const actions: Array<LibraryAction | false> = [
      { label: tl("Apri"), icon: <ExternalLink />, onClick: () => onOpen(project) },
      owner && { label: tl("Condividi…"), icon: <Share2 />, onClick: () => setShareTarget(project), separator: true },
      !!url && { label: project.platform_id ? tl("Apri la piattaforma") : tl("Apri il sito"), icon: <Globe />, onClick: () => window.open(url, '_blank', 'noreferrer'), separator: !owner },
      !!url && { label: tl("Copia link diretto"), icon: <Link2 />, onClick: () => void copyLink(url, tl("Link copiato")) },
      owner && !online && { label: tl("Pubblica sul web…"), icon: <Globe />, onClick: () => setShareTarget(project) },
      owner && isTeacher && !!project.platform_id && { label: tl("Gestisci piattaforma"), icon: <Settings />, onClick: () => navigate(`/teacher/vibe-platform/${project.platform_id}`) },
      owner && online && {
        label: tl("Depubblica"), icon: <CloudOff />, onClick: () => {
          if (!window.confirm(tl("Il sito «{0}» andrà offline: il link smette di funzionare finché non lo ripubblichi. Continuare?", project.title))) return
          codingApi.unpublishProject(project.id).then(() => { toast({ title: tl("Progetto depubblicato") }); reload() }).catch(fail(tl("Impossibile depubblicare")))
        },
      },
      owner && (shared
        ? { label: tl("Nascondi alla classe"), icon: <EyeOff />, separator: true, onClick: () => { codingApi.hideProjectFromClass(project.id).then(() => { toast({ title: tl("Ora solo tu vedi il progetto") }); reload() }).catch(fail(tl("Operazione non riuscita"))) } }
        : { label: tl("Condividi con la classe"), icon: <Users />, separator: true, onClick: () => { codingApi.shareToClass(project.id).then(() => { toast({ title: tl("Condiviso nella chat di classe") }); reload() }).catch(fail(tl("Condivisione non riuscita"))) } }),
      isTeacher && (owner || shared) && { label: tl("Copia in classi e sessioni…"), icon: <Copy />, onClick: () => setCopyTarget(project), separator: !owner },
      owner && { label: project.source_share_url ? tl("Link al codice sorgente…") : tl("Crea link al codice sorgente…"), icon: <Code2 />, onClick: () => setSourceTarget(project) },
      { label: tl("Scarica ZIP"), icon: <Download />, onClick: () => void downloadZip(project) },
      owner && {
        label: tl("Elimina"), icon: <Trash2 />, danger: true, separator: true, onClick: () => {
          if (!window.confirm(tl("Eliminare «{0}»? Versioni, chat e pubblicazioni vengono cancellate e il link al sito smette di funzionare.", project.title))) return
          codingApi.deleteProject(project.id).then(() => { toast({ title: tl("Progetto eliminato") }); onDeleted?.(project.id); reload() }).catch(fail(tl("Impossibile eliminare il progetto")))
        },
      },
    ]
    return actions.filter((action): action is LibraryAction => Boolean(action))
  }

  const dialogs = (
    <>
      {shareTarget && (
        <VibeProjectShareDialog project={shareTarget} isTeacher={isTeacher} onClose={() => setShareTarget(null)} onChanged={reload}
          onCopyToSessions={isTeacher ? () => { setCopyTarget(shareTarget); setShareTarget(null) } : undefined}
          onSourceShare={() => { setSourceTarget(shareTarget); setShareTarget(null) }} />
      )}
      {sourceTarget && <SourceShareDialog projectId={sourceTarget.id} title={sourceTarget.title} onClose={() => { setSourceTarget(null); reload() }} />}
      {copyTarget && (
        <SessionTargetDialog
          title={tl("Copia «{0}» in classi e sessioni", copyTarget.title)}
          description={tl("Ogni sessione scelta riceve una copia indipendente del progetto (codice e anteprima attuali): le modifiche non toccano l'originale.")}
          confirmLabel={tl("Copia")}
          currentSessionId={copyTarget.session_id}
          shareOptionLabel={tl("Annuncia il progetto nella chat di classe di ogni sessione")}
          onClose={() => setCopyTarget(null)}
          onConfirm={async (sessionIds, { share }) => {
            try {
              const response = await codingApi.copyProjectToSessions(copyTarget.id, sessionIds, share)
              const count = (response.data as unknown[]).length
              toast({ title: count === 1 ? tl("Progetto copiato in 1 sessione") : tl("Progetto copiato in {0} sessioni", count) })
              reload()
            } catch (error) {
              fail(tl("Impossibile copiare il progetto."))(error)
              throw error
            }
          }}
        />
      )}
    </>
  )

  return { actionsFor, dialogs }
}
