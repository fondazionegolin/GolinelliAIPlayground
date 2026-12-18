import { lazy, Suspense, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, Box, Loader2, Users } from '@/components/icons'
import { Button } from '@/design/primitives/Button'
import { useMobile } from '@/hooks/useMobile'
import { solidModelerApi } from '@/lib/api'
import type { SceneObject } from '@/components/solidModeler/types'
import { tl } from '@/i18n/tl'
import { LibraryCard, LibraryEmpty, LibraryGrid, LibraryHeader, LibraryLoading, LibraryPage } from '@/design/primitives/ProjectLibrary'

const SolidModelViewer = lazy(() => import('@/components/solidModeler/SolidModelViewer'))
const SolidModeler = lazy(() => import('@/components/solidModeler/SolidModeler'))

const spinner = <div className="flex h-full items-center justify-center"><Loader2 className="h-6 w-6 animate-spin text-slate-400" /></div>

/** Student 3D Lab: generative AI, desktop solid modeler, and teacher-shared gallery. */
export default function StudentSolidModelsModule({ canEdit = false }: { canEdit?: boolean; sessionId?: string }) {
  const { isMobile } = useMobile()
  const [view, setView] = useState<'modeler' | 'shared'>('modeler')
  // Generative AI 3D (Meshy) has its own navbar entry; this module is the solid modeler + shared gallery.
  if (!canEdit || isMobile) return <SharedModelsGallery />
  if (view === 'shared') return <SharedModelsGallery onBack={() => setView('modeler')} />

  const tabs = (
    <Button type="button" onClick={() => setView('shared')} tone="neutral" surface="ghost" density="compact" className="rounded-full">
      <Users /> {tl("Condivisi dal docente")}
    </Button>
  )

  return (
    <div className="relative h-full min-h-0">
      <Suspense fallback={spinner}>
        <SolidModeler student leading={tabs} />
      </Suspense>
    </div>
  )
}

/** Read-only gallery of 3D Lab models the teacher shared with the student's class. */
function SharedModelsGallery({ onBack }: { onBack?: () => void }) {
  const [openId, setOpenId] = useState<string | null>(null)
  const list = useQuery({
    queryKey: ['student-solid-models'],
    queryFn: async () => (await solidModelerApi.studentList()).data,
  })
  const detail = useQuery({
    queryKey: ['student-solid-model', openId],
    queryFn: async () => (await solidModelerApi.studentGet(openId!)).data,
    enabled: Boolean(openId),
  })

  if (openId) {
    return (
      <div className="flex h-full min-h-0 flex-col">
        <div className="flex items-center gap-2 border-b border-slate-200 bg-white/80 px-3 py-2">
          <button type="button" onClick={() => setOpenId(null)} className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100">
            <ArrowLeft className="h-4 w-4" /> {tl("Tutti i modelli")}
          </button>
        </div>
        <div className="relative min-h-0 flex-1">
          {detail.isLoading && <div className="flex h-full items-center justify-center"><Loader2 className="h-6 w-6 animate-spin text-slate-400" /></div>}
          {detail.isError && <p className="p-6 text-sm text-slate-500">{tl("Modello non più disponibile.")}</p>}
          {detail.data && (
            <Suspense fallback={<div className="flex h-full items-center justify-center"><Loader2 className="h-6 w-6 animate-spin text-slate-400" /></div>}>
              <SolidModelViewer name={detail.data.name} author={detail.data.author} objects={detail.data.scene as SceneObject[]} />
            </Suspense>
          )}
        </div>
      </div>
    )
  }

  return (
    <LibraryPage>
      <LibraryHeader section="/teacher/3d-lab" title={tl("Modelli 3D della classe")}
        subtitle={tl("Modelli condivisi dal docente: ruotali, osservali da ogni lato e scarica l'STL per la stampa 3D.")}
        actions={onBack && (
          <Button type="button" onClick={onBack} tone="neutral" surface="soft" density="compact">
            <ArrowLeft /> {tl("Torna al 3D Lab")}
          </Button>
        )} />
      {list.isLoading && <LibraryLoading />}
      {list.data?.length === 0 && <LibraryEmpty icon={<Box />} title={tl("Nessun modello condiviso per ora.")} />}
      {!!list.data?.length && (
        <LibraryGrid>
          {list.data.map(m => (
            <LibraryCard key={m.id} title={m.name} image={m.thumbnail} fallbackIcon={<Box />} onOpen={() => setOpenId(m.id)}
              meta={`${m.object_count} ${tl("parti ·")} ${new Date(m.updated_at).toLocaleDateString('it-IT')}`} />
          ))}
        </LibraryGrid>
      )}
    </LibraryPage>
  )
}
