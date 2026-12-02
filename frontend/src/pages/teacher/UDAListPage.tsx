import { useState } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { udaApi } from '@/lib/api'
import { Button, Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, Input, LibraryCard, LibraryEmpty, LibraryGrid, LibraryHeader, LibraryLoading, LibraryPage, LibraryPill } from '@/design'
import { useToast } from '@/components/ui/use-toast'
import { ArrowLeft, Plus, BookOpen, Loader2, Trash2, CheckCircle } from '@/components/icons'
import { tl } from '@/i18n/tl'

interface Uda {
  id: string
  title: string
  status: string
  uda_phase: string
  children: { id: string }[]
  created_at: string
}

const PHASE_LABELS: Record<string, string> = {
  briefing: 'Briefing',
  kb: 'Knowledge Base',
  plan: tl("Piano"),
  generating: tl("Generazione..."),
  review: tl("In revisione"),
  published: tl("Pubblicata"),
}

export default function UDAListPage() {
  const { classId } = useParams<{ classId: string }>()
  const navigate = useNavigate()
  const { toast } = useToast()
  const queryClient = useQueryClient()
  const [newTitle, setNewTitle] = useState('')
  const [showCreate, setShowCreate] = useState(false)

  const { data: udas = [], isLoading } = useQuery<Uda[]>({
    queryKey: ['udas', classId],
    queryFn: async () => {
      const res = await udaApi.listUdas(classId!)
      return res.data
    },
    enabled: !!classId,
  })

  const createMutation = useMutation({
    mutationFn: () => udaApi.createUda(classId!, newTitle.trim()),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['udas', classId] })
      setNewTitle('')
      setShowCreate(false)
      navigate(`/teacher/classes/${classId}/uda/${res.data.id}`)
    },
    onError: () => toast({ title: tl("Errore creazione UDA"), variant: 'destructive' }),
  })

  const deleteMutation = useMutation({
    mutationFn: (udaId: string) => udaApi.deleteUda(classId!, udaId),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['udas', classId] }),
    onError: () => toast({ title: tl("Errore eliminazione"), variant: 'destructive' }),
  })

  return (
    <LibraryPage>
      <LibraryHeader section="/teacher/classes" title={tl("Unità Didattiche")} onNew={() => setShowCreate(true)} newLabel={tl("Nuova UDA")}
        subtitle={tl("Un'Unità Didattica raggruppa documenti, quiz, esercizi e presentazioni in una cartella tematica per i tuoi studenti.")}
        actions={<Button type="button" tone="neutral" surface="soft" density="roomy" onClick={() => navigate(-1)}><ArrowLeft /> {tl("Indietro")}</Button>} />

      <Dialog open={showCreate} onOpenChange={(open) => { setShowCreate(open); if (!open) setNewTitle('') }}>
        <DialogContent size="sm">
          <DialogHeader><DialogTitle>{tl("Nuova Unità Didattica")}</DialogTitle></DialogHeader>
          <Input autoFocus value={newTitle} onChange={e => setNewTitle(e.target.value)} placeholder={tl("Es: Il laghetto delle rane scomparse")}
            onKeyDown={e => e.key === 'Enter' && newTitle.trim() && createMutation.mutate()} />
          <DialogFooter>
            <Button type="button" tone="neutral" surface="ghost" onClick={() => { setShowCreate(false); setNewTitle('') }}>{tl("Annulla")}</Button>
            <Button type="button" tone="accent" surface="solid" disabled={!newTitle.trim() || createMutation.isPending} onClick={() => createMutation.mutate()}>
              {createMutation.isPending ? <Loader2 className="animate-spin" /> : <Plus />}{tl("Crea")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {isLoading ? <LibraryLoading /> : udas.length === 0 ? (
        <LibraryEmpty icon={<BookOpen />} title={tl("Crea la prima UDA")} onClick={() => setShowCreate(true)}>{tl("Documenti, quiz, esercizi e presentazioni in una cartella tematica.")}</LibraryEmpty>
      ) : (
        <LibraryGrid>
          {udas.map(uda => (
            <LibraryCard key={uda.id} title={uda.title} onOpen={() => navigate(`/teacher/classes/${classId}/uda/${uda.id}`)}
              fallbackIcon={uda.status === 'published' ? <CheckCircle /> : <BookOpen />}
              meta={[uda.children.length > 0 ? `${uda.children.length} contenuti` : null, new Date(uda.created_at).toLocaleDateString('it-IT')].filter(Boolean).join(' · ')}
              pills={<LibraryPill>{PHASE_LABELS[uda.uda_phase] || uda.uda_phase}</LibraryPill>}
              actions={[{ label: tl("Elimina"), icon: <Trash2 />, danger: true, onClick: () => { if (confirm(tl("Eliminare questa UDA e tutti i suoi contenuti?"))) deleteMutation.mutate(uda.id) } }]} />
          ))}
        </LibraryGrid>
      )}
    </LibraryPage>
  )
}
