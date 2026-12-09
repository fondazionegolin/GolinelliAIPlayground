import { useMemo } from 'react'
import { Button, LibraryCard, LibraryEmpty, LibraryGrid, LibraryHeader, LibraryLoading, LibraryPage, LibraryPill, LibraryScopeFilter, LibrarySearch, type LibraryAction, type LibraryScope } from '@/design'
import { Download, Globe, HelpCircle, Sparkles, Users } from '@/components/icons'
import { tl } from '@/i18n/tl'

export type LibraryProject = {
  id: string
  title: string
  template_key: string
  visibility: string
  owner_display_name?: string | null
  owner_kind?: string | null
  my_role?: string | null
  collaborator_count?: number
  thumbnail?: string | null
  updated_at: string
  session_id?: string
  session_title?: string | null
  class_name?: string | null
  is_owned_by_current_user?: boolean
  publication_url?: string | null
  platform_id?: string | null
  platform_active?: boolean | null
  source_share_url?: string | null
}

// Projects without a captured preview still get a distinct, stable cover derived from the title.
function coverFor(title: string): { background: string; initials: string } {
  let hash = 0
  for (const ch of title) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0
  const hue = hash % 360
  const initials = title.trim().split(/\s+/).slice(0, 2).map((word) => word[0]?.toUpperCase() || '').join('') || 'V'
  return {
    background: `linear-gradient(135deg, hsl(${hue} 55% 38%), hsl(${(hue + 48) % 360} 60% 52%))`,
    initials,
  }
}

function ProjectCard({ project, onOpen, showPlace, actions }: { project: LibraryProject; onOpen: (project: LibraryProject) => void; showPlace?: boolean; actions?: LibraryAction[] }) {
  const cover = useMemo(() => coverFor(project.title), [project.title])
  const owner = project.owner_display_name || (project.owner_kind === 'teacher' ? tl("Docente") : tl("Studente"))
  const guest = project.my_role === 'collaborator' || project.my_role === 'invited'
  const date = new Date(project.updated_at).toLocaleDateString('it-IT', { day: '2-digit', month: 'short', year: 'numeric' })
  const place = [project.class_name, project.session_title].filter(Boolean).join(' · ')
  const online = project.platform_id ? project.platform_active !== false : Boolean(project.publication_url)
  return (
    <LibraryCard title={project.title} onOpen={() => onOpen(project)} image={project.thumbnail} actions={actions?.length ? actions : undefined}
      preview={<div className="flex h-full w-full items-center justify-center" style={{ background: cover.background }}>
        <span className="text-4xl font-semibold tracking-tight text-white/90">{cover.initials}</span>
      </div>}
      meta={`${guest ? tl("di {0}", owner) : owner} · ${date}`}
      pills={<>
        {showPlace && place && <LibraryPill tone="accent" icon={<Users />}>{place}</LibraryPill>}
        {online && <LibraryPill icon={<Globe />}>{project.platform_id ? tl("Piattaforma online") : tl("Online")}</LibraryPill>}
        {project.my_role === 'invited' && <LibraryPill tone="accent">{tl("Invito")}</LibraryPill>}
        {project.my_role === 'collaborator' && <LibraryPill icon={<Users />}>{tl("Collaboratore")}</LibraryPill>}
        {project.my_role === 'owner' && (project.collaborator_count ?? 0) > 0 && <LibraryPill icon={<Users />}>{tl("{0} collaboratori", project.collaborator_count)}</LibraryPill>}
        {project.visibility === 'class_shared' && <LibraryPill icon={<Users />}>{tl("Condiviso")}</LibraryPill>}
      </>} />
  )
}

export default function VibeLabLibrary({ projects, loading, search, onSearch, onOpen, onNew, onImport, onTutorial, creating, scope, onScopeChange, hasSession = true, actionsFor }: {
  projects: LibraryProject[]
  loading: boolean
  search: string
  onSearch: (value: string) => void
  onOpen: (project: LibraryProject) => void
  onNew: () => void
  /** «Importa codice sorgente»: clone a project published with a source link (also from another instance). */
  onImport?: () => void
  onTutorial: () => void
  creating?: boolean
  /** Teachers: «Questa sessione» / «Tutti i miei» (every project they made, in all classes and sessions). */
  scope?: LibraryScope
  onScopeChange?: (scope: LibraryScope) => void
  hasSession?: boolean
  /** ⋮ menu of each card (open, share, web link, unpublish, hide, delete…). */
  actionsFor?: (project: LibraryProject) => LibraryAction[]
}) {
  const query = search.trim().toLocaleLowerCase('it')
  const visible = query
    ? projects.filter((project) => [project.title, project.owner_display_name, project.session_title, project.class_name].filter(Boolean).join(' ').toLocaleLowerCase('it').includes(query))
    : projects

  return (
    <LibraryPage>
      <LibraryHeader section="/teacher/coding" title="Vibe Lab" onNew={hasSession ? onNew : undefined} newBusy={creating}
        subtitle={tl("Descrivi cosa vuoi creare: Vibe Lab fa qualche domanda, sceglie lo stile con te e costruisce un'app vera, con immagini, mappe e assistenti AI reali.")}
        actions={<>
          <Button type="button" variant="outline" density="roomy" onClick={onTutorial}><HelpCircle /> {tl("Tutorial")}</Button>
          {onImport && <Button type="button" variant="outline" density="roomy" onClick={onImport} title={tl("Importa codice sorgente da un link")}><Download /> {tl("Importa")}</Button>}
        </>} />

      {(projects.length > 0 || scope) && (
        <LibrarySearch value={search} onValueChange={onSearch} placeholder={tl("Cerca progetti...")} count={scope === 'mine' ? visible.length : undefined}>
          {scope && onScopeChange && <LibraryScopeFilter value={scope} onChange={onScopeChange} sessionDisabled={!hasSession} />}
        </LibrarySearch>
      )}

      {loading ? <LibraryLoading /> : projects.length === 0 ? (
        scope === 'mine'
          ? <LibraryEmpty icon={<Sparkles />} title={tl("Non hai ancora creato progetti")}>{hasSession ? tl("Crea il primo progetto: lo ritroverai qui da qualunque classe o sessione.") : tl("Seleziona una sessione dalla navbar per crearne uno.")}</LibraryEmpty>
          : <LibraryEmpty icon={<Sparkles />} title={tl("Crea il tuo primo progetto")} onClick={onNew}>{tl("Un'idea, una pagina, un'app: descrivila a parole e Vibe Lab la costruisce per te.")}</LibraryEmpty>
      ) : visible.length === 0 ? <LibraryEmpty title="" query={search} /> : (
        <LibraryGrid>{visible.map((project) => (
          <ProjectCard key={project.id} project={project} onOpen={onOpen} showPlace={scope === 'mine'}
            actions={actionsFor?.(project)} />
        ))}</LibraryGrid>
      )}
    </LibraryPage>
  )
}
