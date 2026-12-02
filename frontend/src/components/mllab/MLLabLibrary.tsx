import { useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Smile, Brain, Camera, Copy, Download, Hand, Image as ImageIcon, Trash2, Upload, User, X } from '@/components/icons'
import { MODE_LABEL, modeOfEngine, type Mode } from '@/lib/mlFeatures'
import { mlLabApi, type MLLabProjectSummary } from '@/lib/api'
import { useToast } from '@/components/ui/use-toast'
import { Button, LibraryCard, LibraryEmpty, LibraryGrid, LibraryHeader, LibraryLoading, LibraryPage, LibraryPill, LibrarySearch } from '@/design'
import { tl } from '@/i18n/tl'

const relative = (iso: string) => {
  const minutes = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000))
  if (minutes < 1) return tl("adesso")
  if (minutes < 60) return tl("{0} min fa", minutes)
  if (minutes < 1440) return `${Math.round(minutes / 60)} h fa`
  if (minutes < 43200) return `${Math.round(minutes / 1440)} g fa`
  return new Date(iso).toLocaleDateString('it-IT', { day: '2-digit', month: 'short', year: 'numeric' })
}

const MODE_META: Record<Mode, { icon: typeof Camera; color: string; blurb: string; examples: string }> = {
  image: { icon: ImageIcon, color: '#3ea9f4', blurb: tl("Tutto ciò che si può inquadrare."), examples: tl("Oggetti · disegni · scritte") },
  pose: { icon: User, color: '#7b69c9', blurb: tl("La posizione di tutto il corpo."), examples: tl("Braccia alzate · seduto · danza") },
  hand: { icon: Hand, color: '#e85c8d', blurb: tl("I gesti fatti con le mani."), examples: tl("Pollice su · pugno · numeri") },
  face: { icon: Smile, color: '#f59e0b', blurb: tl("Le espressioni del volto."), examples: tl("Felice · triste · sorpreso") },
}

function ModeChooser({ onPick, onClose }: { onPick: (mode: Mode) => void; onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-sm" onMouseDown={onClose}>
      <div className="w-full max-w-4xl rounded-[2rem] bg-white p-8 shadow-2xl dark:bg-slate-900 sm:p-10" onMouseDown={(event) => event.stopPropagation()} role="dialog" aria-modal="true" aria-label={tl("Che cosa vuoi riconoscere?")}>
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-white">{tl("Che cosa vuoi riconoscere?")}</h2>
            <p className="mt-1.5 text-sm text-slate-500 dark:text-slate-400">{tl("Scegli cosa deve “vedere” il tuo modello. Il resto è uguale: classi, esempi, prova dal vivo.")}</p>
          </div>
          <button onClick={onClose} className="rounded-xl p-2 text-slate-400 hover:bg-slate-100 dark:hover:bg-white/10" aria-label={tl("Chiudi")}><X className="h-5 w-5" /></button>
        </div>
        <div className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {(Object.keys(MODE_META) as Mode[]).map((mode) => {
            const meta = MODE_META[mode]
            return (
              <button
                key={mode}
                type="button"
                onClick={() => onPick(mode)}
                className="group flex flex-col items-center gap-4 rounded-3xl px-4 pb-6 pt-8 text-center transition duration-200 hover:-translate-y-1 focus-visible:outline-none focus-visible:ring-2"
                style={{ background: `color-mix(in srgb, ${meta.color} 10%, transparent)`, ['--tw-ring-color' as string]: meta.color }}
              >
                <span className="ds-squircle flex h-20 w-20 items-center justify-center text-white shadow-lg transition duration-200 group-hover:scale-110" style={{ background: meta.color, boxShadow: `0 10px 24px -8px ${meta.color}` }}>
                  <meta.icon className="h-10 w-10" strokeWidth={1.6} />
                </span>
                <span className="text-lg font-semibold text-slate-900 dark:text-white">{MODE_LABEL[mode]}</span>
                <span className="text-sm leading-snug text-slate-600 dark:text-slate-300">{meta.blurb}</span>
                <span className="mt-auto pt-1 text-xs font-medium" style={{ color: meta.color }}>{meta.examples}</span>
              </button>
            )
          })}
        </div>
      </div>
    </div>
  )
}

function Collage({ project }: { project: MLLabProjectSummary }) {
  const tiles = project.classes.slice(0, 4)
  if (!tiles.length) return <div className="flex h-full w-full items-center justify-center text-[var(--text-secondary)]"><Camera className="h-10 w-10 opacity-40" /></div>
  return (
    <div className="grid h-full w-full grid-cols-2 gap-1 p-1">
      {tiles.map((cls) => (
        <div key={cls.id} className="relative overflow-hidden rounded-xl" style={{ background: cls.color }}>
          {cls.thumbs[0] && <img src={cls.thumbs[0]} alt="" className="h-full w-full object-cover" />}
          <span className="absolute bottom-1 left-1 max-w-[90%] truncate rounded-full bg-black/55 px-1.5 py-px text-[9px] font-semibold text-white">{cls.name}</span>
        </div>
      ))}
    </div>
  )
}

function ProjectCard({ project, onOpen, onChanged }: { project: MLLabProjectSummary; onOpen: () => void; onChanged: () => void }) {
  const { toast } = useToast()
  const duplicate = useMutation({ mutationFn: () => mlLabApi.duplicate(project.id), onSuccess: () => { onChanged(); toast({ title: tl("Progetto duplicato") }) }, onError: (e: any) => toast({ variant: 'destructive', title: tl("Duplicazione non riuscita"), description: e?.response?.data?.detail }) })
  const remove = useMutation({ mutationFn: () => mlLabApi.remove(project.id), onSuccess: onChanged })
  const exportProject = async () => {
    const full = (await mlLabApi.get(project.id)).data
    const blob = new Blob([JSON.stringify({ app: 'goliai-mllab', name: full.name, engine: full.engine, accuracy: full.accuracy, summary: full.classes, data: full.data })], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url; link.download = `${full.name.replace(/[^\w-]+/g, '-')}.mlproject.json`; link.click()
    URL.revokeObjectURL(url)
  }
  const mode = modeOfEngine(project.engine)
  return (
    <LibraryCard title={project.name} onOpen={onOpen} preview={<Collage project={project} />}
      meta={`${MODE_LABEL[mode]} · ${project.class_count} ${tl("classi ·")} ${project.sample_count} ${tl("esempi")} · ${relative(project.updated_at)}`}
      pills={<LibraryPill>{project.accuracy !== null ? `${tl("Affidabilità ~")}${Math.round(project.accuracy * 100)}%` : tl("Servono più esempi")}</LibraryPill>}
      actions={[
        { label: tl("Duplica"), icon: <Copy />, onClick: () => duplicate.mutate() },
        { label: tl("Esporta"), icon: <Download />, onClick: () => void exportProject() },
        { label: tl("Elimina"), icon: <Trash2 />, danger: true, onClick: () => { if (window.confirm(tl("Eliminare «{0}»?", project.name))) remove.mutate() } },
      ]} />
  )
}

/** The library: every classifier already built, front and centre. */
export default function MLLabLibrary({ onOpen, onNew, onImported }: { onOpen: (id: string) => void; onNew: (mode: Mode) => void; onImported: (id: string) => void }) {
  const [choosing, setChoosing] = useState(false)
  const startNew = () => setChoosing(true)
  const qc = useQueryClient()
  const { toast } = useToast()
  const fileInput = useRef<HTMLInputElement>(null)
  const query = useQuery({ queryKey: ['ml-lab', 'projects'], queryFn: async () => (await mlLabApi.list()).data.projects })
  const refresh = () => qc.invalidateQueries({ queryKey: ['ml-lab', 'projects'] })
  const projects = query.data ?? []
  const [search, setSearch] = useState('')
  const needle = search.trim().toLocaleLowerCase('it')
  const visible = needle ? projects.filter((p) => p.name.toLocaleLowerCase('it').includes(needle)) : projects

  const importFile = async (file: File) => {
    try {
      const parsed = JSON.parse(await file.text())
      if (parsed?.app !== 'goliai-mllab' || !parsed?.data?.classes) throw new Error('format')
      const created = (await mlLabApi.create({ name: String(parsed.name || tl("Progetto importato")).slice(0, 120), engine: parsed.engine, accuracy: parsed.accuracy ?? null, summary: parsed.summary || [], data: parsed.data })).data
      void refresh()
      onImported(created.id)
    } catch {
      toast({ variant: 'destructive', title: tl("File non valido"), description: tl("Importa un progetto esportato dal Lab ML (.mlproject.json).") })
    }
  }

  const importInput = (
    <>
    {choosing && <ModeChooser onClose={() => setChoosing(false)} onPick={(mode) => { setChoosing(false); onNew(mode) }} />}
    <input ref={fileInput} type="file" accept=".json,application/json" className="hidden" onChange={(event) => { const file = event.target.files?.[0]; if (file) void importFile(file); event.target.value = '' }} />
    </>
  )

  return (
    <LibraryPage>
      {importInput}
      <LibraryHeader section="/teacher/ml-lab" title={tl("Lab ML")} onNew={startNew}
        subtitle={tl("Insegna al computer a riconoscere immagini, pose, gesti ed espressioni: mostragli alcuni esempi e guardalo imparare in tempo reale.")}
        actions={<Button type="button" variant="outline" density="roomy" onClick={() => fileInput.current?.click()}><Upload /> {tl("Importa")}</Button>} />
      {projects.length > 0 && <LibrarySearch value={search} onValueChange={setSearch} placeholder={tl("Cerca progetti...")} />}
      {query.isLoading ? <LibraryLoading /> : projects.length === 0 ? (
        <LibraryEmpty icon={<Brain />} title={tl("Crea il tuo primo classificatore")} onClick={startNew}>
          {tl("Crea le classi, mostra 5–10 esempi per classe con la webcam o con le tue foto e provalo dal vivo.")}
        </LibraryEmpty>
      ) : visible.length === 0 ? <LibraryEmpty title="" query={search} /> : (
        <LibraryGrid>{visible.map((project) => <ProjectCard key={project.id} project={project} onOpen={() => onOpen(project.id)} onChanged={refresh} />)}</LibraryGrid>
      )}
    </LibraryPage>
  )
}
