import { useQuery, useQueryClient, useMutation } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { takeHandoff } from '@/lib/platformHandoff'
import { Loader2, Sparkles, Trash2 } from '@/components/icons'
import { LibraryCard, LibraryEmpty, LibraryGrid, LibraryHeader, LibraryLoading, LibraryNotice, LibraryPage, LibraryPill, LibrarySearch } from '@/design'
import { adminApi } from '@/lib/api'
import { useToast } from '@/components/ui/use-toast'
import { AuthMedia } from '@/components/videostudio/AuthMedia'
import { STATUS_LABEL, STYLE_SWATCH, isBusy, type Project, type VideoStudioConfig } from '@/components/videostudio/types'
import { tl } from '@/i18n/tl'

const api = adminApi.videoStudio

export default function VideoStudioLibraryPage() {
  const navigate = useNavigate()
  const qc = useQueryClient()
  const { toast } = useToast()
  const config = useQuery<VideoStudioConfig>({ queryKey: ['vs', 'config'], queryFn: async () => (await api.config()).data })
  const list = useQuery<Project[]>({ queryKey: ['vs', 'list'], queryFn: async () => (await api.list()).data, refetchInterval: 5000 })

  const create = useMutation({
    mutationFn: async () => (await api.create({ title: 'Nuovo video' })).data as Project,
    onSuccess: (p) => navigate(`/teacher/video-studio/${p.id}`),
    onError: (err: any) => toast({ variant: 'destructive', title: tl("Creazione non riuscita"), description: err?.response?.data?.detail }),
  })
  // Agentic hand-off from the support chat: the project is created with the script/brief already in place, ready to generate.
  const handedOff = useRef(false)
  useEffect(() => {
    if (handedOff.current) return
    const handoff = takeHandoff(['video_studio'])
    if (!handoff) return
    handedOff.current = true
    const source = (handoff.source || handoff.brief).trim()
    api.create({ title: handoff.title || 'Nuovo video', source_text: source, brief: handoff.source ? handoff.brief : null })
      .then(({ data }) => navigate(`/teacher/video-studio/${(data as Project).id}`))
      .catch((err: any) => toast({ variant: 'destructive', title: tl("Creazione non riuscita"), description: err?.response?.data?.detail }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const remove = useMutation({
    mutationFn: async (id: string) => api.remove(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['vs', 'list'] }),
    onError: (err: any) => toast({ variant: 'destructive', title: tl("Eliminazione non riuscita"), description: err?.response?.data?.detail }),
  })

  const projects = list.data || []
  const [search, setSearch] = useState('')
  const needle = search.trim().toLocaleLowerCase('it')
  const visible = needle ? projects.filter((p) => p.title.toLocaleLowerCase('it').includes(needle)) : projects

  return (
    <LibraryPage>
      <LibraryHeader section="/teacher/video-studio" title={tl("Video didattici")} onNew={() => create.mutate()} newLabel={tl("Nuovo video")} newBusy={create.isPending}
        subtitle={<>{tl("Parti da un testo o da un documento, scrivi la regia: il sistema prepara la sceneggiatura, uno storyboard coerente e un montaggio animato di shot da")} {config.data?.shot_seconds ?? 5} secondi.</>} />

      {config.data && !config.data.configured && (
        <LibraryNotice>{tl("Chiave OpenAI non configurata: imposta")} <b>OPENAI_API_KEY</b> {tl("nel file")} <b>.env</b> {tl("per generare le immagini.")}</LibraryNotice>
      )}

      {projects.length > 0 && <LibrarySearch value={search} onValueChange={setSearch} placeholder={tl("Cerca video…")} />}

      {list.isLoading ? <LibraryLoading /> : projects.length === 0 ? (
        <LibraryEmpty icon={<Sparkles />} title={tl("Crea il tuo primo video")} onClick={() => create.mutate()}>{tl("Incolla una lezione di biologia, chimica o fisica e trasformala in un mini-documentario.")}</LibraryEmpty>
      ) : visible.length === 0 ? <LibraryEmpty title="" query={search} /> : (
        <LibraryGrid>
          {visible.map((p) => (
            <LibraryCard key={p.id} title={p.title} onOpen={() => navigate(`/teacher/video-studio/${p.id}`)}
              preview={p.thumbnail
                ? <AuthMedia projectId={p.id} name={p.thumbnail} kind="img" version={p.updated_at || ''} className="h-full w-full object-cover" />
                : <div className="h-full w-full opacity-80" style={{ background: STYLE_SWATCH[p.style_key] || STYLE_SWATCH.flat_2d }} />}
              meta={`${p.shot_count || 0} clip · ${p.aspect} · ${p.cost_credits.toLocaleString('it-IT', { maximumFractionDigits: 1 })} crediti`}
              pills={<LibraryPill icon={isBusy(p) ? <Loader2 className="animate-spin" /> : undefined}>{STATUS_LABEL[p.status] || p.status}</LibraryPill>}
              actions={[{ label: tl("Elimina"), icon: <Trash2 />, danger: true, disabled: isBusy(p), onClick: () => { if (window.confirm(tl("Eliminare “{0}”?", p.title))) remove.mutate(p.id) } }]} />
          ))}
        </LibraryGrid>
      )}
    </LibraryPage>
  )
}
