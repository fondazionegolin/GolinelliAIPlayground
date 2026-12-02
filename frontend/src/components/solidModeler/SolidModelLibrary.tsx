import { useState } from 'react'
import { Button, LibraryCard, LibraryEmpty, LibraryGrid, LibraryHeader, LibraryLoading, LibraryNotice, LibraryPage, LibraryPill, LibrarySearch } from '@/design'
import { Box, Trash2, Users } from '@/components/icons'
import type { SolidModelSummary } from '@/lib/api'
import { tl } from '@/i18n/tl'

interface Props {
  projects: SolidModelSummary[]
  loading: boolean
  onOpen: (id: string) => void
  onNew: () => void
  onDelete: (project: SolidModelSummary) => void
  legacyCount?: number
  onImportLegacy?: () => void
  onDismissLegacy?: () => void
  /** Optional element on the left of the header actions (e.g. «Condivisi dal docente» for students). */
  leading?: React.ReactNode
}

/** Landing of the 3D Lab: every saved project as a preview card (same layout as the other section libraries). */
export default function SolidModelLibrary({ projects, loading, onOpen, onNew, onDelete, legacyCount = 0, onImportLegacy, onDismissLegacy, leading }: Props) {
  const [search, setSearch] = useState('')
  const query = search.trim().toLocaleLowerCase('it')
  const visible = query ? projects.filter(p => p.name.toLocaleLowerCase('it').includes(query)) : projects

  return (
    <LibraryPage>
      <LibraryHeader section="/teacher/3d-lab" title="3D Lab" onNew={onNew} actions={leading}
        subtitle={tl("Disegna sketch quotati, estrudi, ruota e assembla solidi; poi condividi il modello con la classe o guardalo in realtà aumentata.")} />

      {legacyCount > 0 && (
        <LibraryNotice icon={<Box />} action={<div className="flex gap-2">
          <Button type="button" tone="neutral" surface="soft" density="compact" onClick={onDismissLegacy}>{tl("Ignora")}</Button>
          <Button type="button" tone="accent" surface="soft" density="compact" onClick={onImportLegacy}>{tl("Importali sul server")}</Button>
        </div>}>
          {legacyCount} {tl("progetti sono salvati solo in questo browser.")}
        </LibraryNotice>
      )}

      {projects.length > 0 && <LibrarySearch value={search} onValueChange={setSearch} placeholder={tl("Cerca progetti...")} />}

      {loading ? <LibraryLoading /> : projects.length === 0 ? (
        <LibraryEmpty icon={<Box />} title={tl("Crea il tuo primo modello 3D")} onClick={onNew}>{tl("Parti da una forma base o da uno sketch 2D quotato.")}</LibraryEmpty>
      ) : visible.length === 0 ? <LibraryEmpty title="" query={search} /> : (
        <LibraryGrid>
          {visible.map(p => (
            <LibraryCard key={p.id} title={p.name} onOpen={() => onOpen(p.id)} image={p.thumbnail} fallbackIcon={<Box />}
              meta={`${p.object_count} ${tl("oggetti ·")} ${new Date(p.updated_at).toLocaleDateString('it-IT', { day: '2-digit', month: 'short', year: 'numeric' })}`}
              pills={(p.public_enabled || p.shared_class_ids.length > 0) ? <LibraryPill icon={<Users />}>{tl("Condiviso")}</LibraryPill> : undefined}
              actions={[{ label: tl("Elimina progetto"), icon: <Trash2 />, danger: true, onClick: () => onDelete(p) }]} />
          ))}
        </LibraryGrid>
      )}
    </LibraryPage>
  )
}
