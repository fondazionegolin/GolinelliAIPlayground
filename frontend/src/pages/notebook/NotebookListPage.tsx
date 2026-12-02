import { LibraryCard, LibraryEmpty, LibraryGrid, LibraryHeader, LibraryLoading, LibraryPage, LibraryPill, LibrarySearch, LibrarySection } from '@/design'
import { useEffect, useRef, useState, useMemo } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { motion, AnimatePresence } from 'framer-motion'
import { ArrowLeft, CheckCircle, ChevronDown, ChevronUp, Cpu, FileCode2, Gamepad2, Loader2, Music2, Share2, Sparkles, Trash2, X } from '@/components/icons'
import { notebooksApi, teacherApi, type NotebookAssignment } from '@/lib/api'
import { formatDistanceToNow } from 'date-fns'
import { enUS, it } from 'date-fns/locale'
import { useTranslation } from 'react-i18next'
import { Button } from '@/design/primitives/Button'
import type { NotebookProjectType } from '@/components/notebook/types'
import { useAuthStore } from '@/stores/auth'
import ProjectPreview from '@/components/notebook/ProjectPreview'
import { tl } from '@/i18n/tl'
import { NOTEBOOK_TARGETS, takeHandoff } from '@/lib/platformHandoff'

interface NotebookMeta {
  id: string
  title: string
  project_type: NotebookProjectType
  cell_count: number
  preview?: string
  created_at: string
  updated_at: string
}

type NotebookTemplate = {
  key: string
  projectType: NotebookProjectType
  title: string
  titleEn: string
  description: string
  descriptionEn: string
  chips: string[]
}

interface Props {
  /** If provided, called instead of navigate() — used in non-router contexts (student dashboard) */
  onOpen?: (notebookId: string) => void
  onBack?: () => void
}

const NOTEBOOK_STYLES: Record<NotebookProjectType, {
  card: string
  iconBg: string
  icon: string
  badge: string
  panel: string
  section: string
}> = {
  python: {
    card: 'border-0 bg-[rgba(123,105,201,0.075)] hover:bg-[rgba(123,105,201,0.11)]',
    iconBg: 'bg-indigo-100 ring-1 ring-indigo-200',
    icon: 'text-indigo-700',
    badge: 'border border-indigo-200 bg-indigo-100 text-indigo-800',
    panel: 'border-indigo-200 bg-indigo-50/80 text-indigo-950',
    section: 'border-indigo-200 bg-indigo-50 text-indigo-700',
  },
  p5js: {
    card: 'border-0 bg-[rgba(62,169,244,0.075)] hover:bg-[rgba(62,169,244,0.11)]',
    iconBg: 'bg-emerald-100 ring-1 ring-emerald-200',
    icon: 'text-emerald-700',
    badge: 'border border-emerald-200 bg-emerald-100 text-emerald-800',
    panel: 'border-emerald-200 bg-emerald-50/80 text-emerald-950',
    section: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  },
  strudel: {
    card: 'border-0 bg-[rgba(123,105,201,0.075)] hover:bg-[rgba(123,105,201,0.11)]',
    iconBg: 'bg-violet-100 ring-1 ring-violet-200',
    icon: 'text-violet-700',
    badge: 'border border-violet-200 bg-violet-100 text-violet-800',
    panel: 'border-violet-200 bg-violet-50/80 text-violet-950',
    section: 'border-violet-200 bg-violet-50 text-violet-700',
  },
  game2d: {
    card: 'border-0 bg-[rgba(254,0,77,0.075)] hover:bg-[rgba(254,0,77,0.11)]',
    iconBg: 'bg-cyan-100 ring-1 ring-cyan-200',
    icon: 'text-cyan-700',
    badge: 'border border-cyan-200 bg-cyan-100 text-cyan-800',
    panel: 'border-cyan-200 bg-cyan-50/80 text-cyan-950',
    section: 'border-cyan-200 bg-cyan-50 text-cyan-700',
  },
  microbit: {
    card: 'border-0 bg-[rgba(14,165,233,0.08)] hover:bg-[rgba(14,165,233,0.13)]',
    iconBg: 'bg-sky-100 ring-1 ring-sky-200',
    icon: 'text-sky-700',
    badge: 'border border-sky-200 bg-sky-100 text-sky-800',
    panel: 'border-sky-200 bg-sky-50/80 text-sky-950',
    section: 'border-sky-200 bg-sky-50 text-sky-700',
  },
  circuitplayground: {
    card: 'border-0 bg-[rgba(16,185,129,0.08)] hover:bg-[rgba(16,185,129,0.13)]',
    iconBg: 'bg-emerald-100 ring-1 ring-emerald-200',
    icon: 'text-emerald-700',
    badge: 'border border-emerald-200 bg-emerald-100 text-emerald-800',
    panel: 'border-emerald-200 bg-emerald-50/80 text-emerald-950',
    section: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  },
}

// Coding Lab offers three kinds of project (Circuit Playground, Strudel and Game 2D are no longer created from here).
// Python notebooks are hidden for now (owner request 2026-11-24: not tested yet). Existing ones stay stored, just not listed or creatable.
const PROJECT_ORDER: NotebookProjectType[] = ['p5js', 'microbit']

const ALL_TEMPLATES: NotebookTemplate[] = [
  {
    key: 'python-data-detective',
    projectType: 'python',
    title: 'Detective dei dati',
    titleEn: 'Data detective',
    description: 'Dashboard testuale con dataset generato, barre, correlazione e previsione.',
    descriptionEn: 'Text dashboard with generated data, bars, correlation, and prediction.',
    chips: ['dati', 'grafici testuali', 'previsione'],
  },
  {
    key: 'microbit-mission-control',
    projectType: 'microbit',
    title: 'Mission Control micro:bit',
    titleEn: 'micro:bit Mission Control',
    description: 'Sensori, display LED, musica e cruscotto seriale in un solo esempio.',
    descriptionEn: 'Sensors, LED display, music, and serial dashboard in one example.',
    chips: ['sensori', 'LED', 'musica'],
  },
  {
    key: 'p5js-galaxy',
    projectType: 'p5js',
    title: 'Galassia interattiva',
    titleEn: 'Interactive galaxy',
    description: 'Animazione p5.js con stelle, orbite e parametri controllati dal mouse.',
    descriptionEn: 'p5.js animation with stars, orbits, and mouse-controlled parameters.',
    chips: ['animazione', 'mouse', 'visual'],
  },
]

const READY_TEMPLATES = ALL_TEMPLATES.filter(t => PROJECT_ORDER.includes(t.projectType))

function ProjectIcon({ type, className }: { type: NotebookProjectType; className: string }) {
  if (type === 'python') return <FileCode2 className={className} />
  if (type === 'microbit') return <Cpu className={className} />
  if (type === 'circuitplayground') return <Cpu className={className} />
  if (type === 'strudel') return <Music2 className={className} />
  if (type === 'game2d') return <Gamepad2 className={className} />
  return <Sparkles className={className} />
}

function getProjectLabel(type: NotebookProjectType) {
  if (type === 'python') return 'Python'
  if (type === 'microbit') return 'micro:bit'
  if (type === 'circuitplayground') return 'Circuit Playground'
  if (type === 'strudel') return 'Strudel'
  if (type === 'game2d') return 'Game 2D'
  return 'p5.js'
}

function getProjectDescription(type: NotebookProjectType, isEnglish: boolean) {
  if (type === 'python') return isEnglish ? 'Analysis, logic, data, experiments.' : 'Analisi, logica, dati, esperimenti.'
  if (type === 'microbit') return isEnglish ? 'Python or JavaScript for a connected micro:bit.' : 'Python o JavaScript per micro:bit collegata.'
  if (type === 'circuitplayground') return isEnglish ? 'MakeCode TypeScript for Circuit Playground Express.' : 'MakeCode TypeScript per Circuit Playground Express.'
  if (type === 'strudel') return isEnglish ? 'Music, rhythm, live coding.' : 'Musica, ritmo, live coding.'
  if (type === 'game2d') return isEnglish ? 'Schema-driven 2D games with Phaser.' : 'Giochi 2D a schema JSON con Phaser.'
  return isEnglish ? 'Creative sketches and simulations.' : 'Sketch creativi e simulazioni.'
}

function formatCellCount(count: number, isEnglish: boolean) {
  if (isEnglish) return count === 1 ? '1 cell' : `${count} cells`
  return count === 1 ? tl("1 cella") : `${count} celle`
}

function NotebookCard({ notebook, onOpen, onDelete, onAssign, isEnglish }: {
  notebook: NotebookMeta
  onOpen: () => void
  onDelete: () => void
  onAssign?: () => void
  isEnglish: boolean
}) {
  const updatedLabel = formatDistanceToNow(new Date(notebook.updated_at), { addSuffix: true, locale: isEnglish ? enUS : it })
  return (
    <LibraryCard title={notebook.title} onOpen={onOpen} preview={<ProjectPreview type={notebook.project_type} code={notebook.preview} className="h-full !rounded-none" />}
      meta={`${getProjectLabel(notebook.project_type)} · ${formatCellCount(notebook.cell_count, isEnglish)} · ${updatedLabel}`}
      actions={[
        ...(onAssign ? [{ label: isEnglish ? 'Assign to a session' : 'Assegna a una sessione', icon: <Share2 />, onClick: onAssign }] : []),
        { label: isEnglish ? 'Delete' : 'Elimina', icon: <Trash2 />, danger: true, onClick: onDelete },
      ]} />
  )
}

export default function NotebookListPage({ onOpen, onBack }: Props = {}) {
  const { i18n } = useTranslation()
  const isEnglish = i18n.resolvedLanguage?.startsWith('en') ?? false
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [search, setSearch] = useState('')
  const [showCreate, setShowCreate] = useState(false)
  const [newTitle, setNewTitle] = useState('')
  const [newProjectType, setNewProjectType] = useState<NotebookProjectType>('p5js')
  const [templatesOpen, setTemplatesOpen] = useState(false)
  const [shareNotebook, setShareNotebook] = useState<NotebookMeta | null>(null)
  const [selectedSessionId, setSelectedSessionId] = useState('')
  const studentSession = useAuthStore((state) => state.studentSession)
  const isStudent = Boolean(studentSession)

  const openNotebook = (id: string) => onOpen ? onOpen(id) : navigate(`notebook/${id}`)

  const { data: notebooks, isLoading } = useQuery({
    queryKey: ['notebooks'],
    queryFn: async () => {
      const res = await notebooksApi.list()
      return res.data as NotebookMeta[]
    },
  })

  const { data: assignments = [] } = useQuery({
    queryKey: ['notebook-assignments'],
    queryFn: async () => (await notebooksApi.listAssignments()).data,
  })

  const { data: sessionOptions = [] } = useQuery({
    queryKey: ['notebook-assignment-sessions'],
    enabled: !isStudent && Boolean(shareNotebook),
    queryFn: async () => {
      const classes = (await teacherApi.getClasses()).data as { id: string; name: string }[]
      const groups = await Promise.all(classes.map(async (class_) => ({
        class_,
        sessions: (await teacherApi.getSessions(class_.id)).data as { id: string; title?: string; name?: string }[],
      })))
      return groups.flatMap(({ class_, sessions }) => sessions.map(session => ({
        id: session.id,
        label: `${class_.name} · ${session.title || session.name || 'Sessione'}`,
      })))
    },
  })

  const createMutation = useMutation({
    mutationFn: ({ title, projectType, templateKey }: { title: string; projectType: NotebookProjectType; templateKey?: string; firstBrief?: string }) =>
      notebooksApi.create(title, projectType, templateKey),
    onSuccess: (res, variables) => {
      queryClient.invalidateQueries({ queryKey: ['notebooks'] })
      // Agentic hand-off: the project's agent starts from the brief the user gave the chat.
      if (variables.firstBrief) {
        try { sessionStorage.setItem(`notebook-first-brief:${res.data.id}`, variables.firstBrief) } catch { /* storage unavailable */ }
      }
      openNotebook(res.data.id)
    },
  })

  const handoffTakenRef = useRef(false)
  useEffect(() => {
    if (handoffTakenRef.current) return
    const handoff = takeHandoff([...NOTEBOOK_TARGETS])
    if (!handoff) return
    handoffTakenRef.current = true
    const projectType: NotebookProjectType = handoff.target === 'microbit_project' ? 'microbit' : 'p5js'
    createMutation.mutate({ title: handoff.title || handoff.brief.slice(0, 60), projectType, firstBrief: handoff.brief })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const deleteMutation = useMutation({
    mutationFn: (id: string) => notebooksApi.delete(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['notebooks'] }),
  })

  const assignMutation = useMutation({
    mutationFn: () => notebooksApi.assign(shareNotebook!.id, selectedSessionId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['notebook-assignments'] })
      setShareNotebook(null)
      setSelectedSessionId('')
    },
  })

  const forkMutation = useMutation({
    mutationFn: (assignmentId: string) => notebooksApi.forkAssignment(assignmentId),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['notebooks'] })
      queryClient.invalidateQueries({ queryKey: ['notebook-assignments'] })
      openNotebook(res.data.notebook_id)
    },
  })

  const handleCreate = () => {
    const defaultTitle = newProjectType === 'python'
      ? (isEnglish ? 'New Python Notebook' : 'Nuovo Notebook Python')
      : newProjectType === 'microbit'
        ? (isEnglish ? 'New micro:bit Notebook' : 'Nuovo Notebook micro:bit')
      : newProjectType === 'circuitplayground'
        ? (isEnglish ? 'New Circuit Playground Notebook' : 'Nuovo Notebook Circuit Playground')
      : newProjectType === 'strudel'
        ? (isEnglish ? 'New Strudel Sketch' : 'Nuovo Sketch Strudel')
        : newProjectType === 'game2d'
          ? (isEnglish ? 'New 2D Game' : 'Nuovo Gioco 2D')
          : (isEnglish ? 'New p5.js Sketch' : 'Nuovo Sketch p5.js')
    createMutation.mutate({
      title: newTitle.trim() || defaultTitle,
      projectType: newProjectType,
    })
    setNewTitle('')
    setNewProjectType('p5js')
    setShowCreate(false)
  }

  const handleCreateFromTemplate = (template: NotebookTemplate) => {
    createMutation.mutate({
      title: isEnglish ? template.titleEn : template.title,
      projectType: template.projectType,
      templateKey: template.key,
    })
  }

  const filtered = useMemo(() => {
    if (!notebooks) return { python: [], microbit: [], p5js: [] }
    const q = search.toLowerCase()
    const all = q ? notebooks.filter(n => n.title.toLowerCase().includes(q)) : notebooks
    return {
      python:  all.filter(n => n.project_type === 'python'),
      microbit: all.filter(n => n.project_type === 'microbit'),
      p5js:    all.filter(n => n.project_type === 'p5js'),
    }
  }, [notebooks, search])

  const totalCount = notebooks
    ? notebooks.filter(n => PROJECT_ORDER.includes(n.project_type)).length
    : 0
  const visibleCount = filtered.microbit.length + filtered.p5js.length

  if (isLoading) return <LibraryPage><LibraryLoading /></LibraryPage>

  const isEmpty = (!notebooks || totalCount === 0) && !(isStudent && assignments.length > 0)
  const openCreate = (type: NotebookProjectType) => { setNewProjectType(type); setShowCreate(true) }
  const askDelete = (message: string) => (id: string) => { if (confirm(message)) deleteMutation.mutate(id) }

  return (
    <LibraryPage>
        <LibraryHeader section="/teacher/notebooks" title="Notebook" onNew={() => setShowCreate(true)} newLabel={isEnglish ? 'New notebook' : 'Nuovo notebook'}
          subtitle={isEnglish ? 'Build, run, understand: Python, p5.js, micro:bit, Circuit Playground, music and 2D games, with a tutor beside the code.'
            : 'Scrivi, esegui, capisci: Python, p5.js, micro:bit, Circuit Playground, musica e giochi 2D, con il tutor accanto al codice.'}
          actions={onBack ? <NotebookBackButton isEnglish={isEnglish} onBack={onBack} /> : undefined} />

        {!isEmpty && <LibrarySearch value={search} onValueChange={setSearch} placeholder={isEnglish ? 'Search projects…' : 'Cerca progetti…'} />}

        {isStudent && assignments.length > 0 && (
          <LibrarySection title={isEnglish ? 'Assigned by your teacher · your private copy, the template does not change' : 'Assegnati dal docente · apri la tua copia privata, il modello del docente non cambia'}>
            <LibraryGrid>
              {(assignments as NotebookAssignment[]).map(assignment => (
                <LibraryCard key={assignment.id} title={assignment.title}
                  onOpen={() => { if (forkMutation.isPending) return; if (assignment.fork_notebook_id) openNotebook(assignment.fork_notebook_id); else forkMutation.mutate(assignment.id) }}
                  preview={<ProjectPreview type={assignment.project_type as NotebookProjectType} className="h-full !rounded-none" />}
                  meta={`${getProjectLabel(assignment.project_type as NotebookProjectType)} · ${assignment.fork_notebook_id ? (isEnglish ? 'open my copy' : 'apri la mia copia') : (isEnglish ? 'create my copy' : 'crea la mia copia')}`}
                  pills={assignment.submitted_at ? <LibraryPill icon={<CheckCircle />}>{isEnglish ? 'Submitted' : 'Consegnato'}</LibraryPill> : <LibraryPill tone="accent">{isEnglish ? 'Assigned' : 'Assegnato'}</LibraryPill>} />
              ))}
            </LibraryGrid>
          </LibrarySection>
        )}

        {isEmpty ? (
          <LibrarySection title={isEnglish ? 'What do you want to build? Each project keeps code, results, previews and tutor help together.' : 'Che cosa vuoi creare? Ogni progetto tiene insieme codice, risultati, anteprime e aiuto del tutor.'}>
            <LibraryGrid>
              {PROJECT_ORDER.map((type) => (
                <LibraryCard key={type} title={getProjectLabel(type)} meta={getProjectDescription(type, isEnglish)} onOpen={() => openCreate(type)}
                  preview={<ProjectPreview type={type} className="h-full !rounded-none" />} />
              ))}
            </LibraryGrid>
            <ReadyTemplateGallery templates={READY_TEMPLATES} isEnglish={isEnglish} onCreate={handleCreateFromTemplate} isPending={createMutation.isPending} open={templatesOpen} onToggle={() => setTemplatesOpen(value => !value)} className="mt-8" />
          </LibrarySection>
        ) : (
          <>
            <ReadyTemplateGallery templates={READY_TEMPLATES} isEnglish={isEnglish} onCreate={handleCreateFromTemplate} isPending={createMutation.isPending} open={templatesOpen} onToggle={() => setTemplatesOpen(value => !value)} className="mb-8" />
            {PROJECT_ORDER.map((type) => filtered[type as 'p5js' | 'python' | 'microbit'].length > 0 && (
              <LibrarySection key={type} title={`${getProjectLabel(type)} · ${filtered[type as 'p5js' | 'python' | 'microbit'].length}`}>
                <LibraryGrid>
                  {filtered[type as 'p5js' | 'python' | 'microbit'].map(nb => (
                    <NotebookCard key={nb.id} notebook={nb} isEnglish={isEnglish} onOpen={() => openNotebook(nb.id)}
                      onDelete={() => askDelete(isEnglish ? 'Delete this project?' : 'Eliminare questo progetto?')(nb.id)}
                      onAssign={!isStudent ? () => setShareNotebook(nb) : undefined} />
                  ))}
                </LibraryGrid>
              </LibrarySection>
            ))}
            {search && visibleCount === 0 && <LibraryEmpty title="" query={search} />}
          </>
        )}

      <AnimatePresence>
        {showCreate && (
          <CreateDialog
            newTitle={newTitle}
            setNewTitle={setNewTitle}
            newProjectType={newProjectType}
            setNewProjectType={setNewProjectType}
            isEnglish={isEnglish}
            onCreate={handleCreate}
            onCancel={() => setShowCreate(false)}
            isPending={createMutation.isPending}
          />
        )}
      </AnimatePresence>

      {shareNotebook && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-4" onMouseDown={() => setShareNotebook(null)}>
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl" onMouseDown={event => event.stopPropagation()}>
            <div className="flex items-start justify-between gap-4">
              <div>
                <h3 className="text-lg font-semibold text-slate-950">{isEnglish ? 'Assign notebook' : 'Assegna notebook'}</h3>
                <p className="mt-1 text-sm text-slate-500">{shareNotebook.title}</p>
              </div>
              <button className="rounded-lg p-1 text-slate-400 hover:bg-slate-100" onClick={() => setShareNotebook(null)}><X className="h-4 w-4" /></button>
            </div>
            <p className="mt-4 text-xs leading-5 text-slate-600">
              {isEnglish ? 'Students receive an independent copy of this exact version.' : 'Gli studenti riceveranno una copia indipendente di questa versione esatta.'}
            </p>
            <select
              value={selectedSessionId}
              onChange={event => setSelectedSessionId(event.target.value)}
              className="mt-4 w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-indigo-200"
            >
              <option value="">{isEnglish ? 'Choose a session…' : 'Scegli una sessione…'}</option>
              {sessionOptions.map(session => <option key={session.id} value={session.id}>{session.label}</option>)}
            </select>
            <Button
              type="button"
              tone="accent"
              surface="solid"
              className="mt-5 w-full"
              disabled={!selectedSessionId || assignMutation.isPending}
              onClick={() => assignMutation.mutate()}
            >
              {assignMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Share2 className="h-4 w-4" />}
              {isEnglish ? 'Publish this version' : 'Pubblica questa versione'}
            </Button>
          </div>
        </div>
      )}
    </LibraryPage>
  )
}

function NotebookBackButton({
  isEnglish,
  onBack,
  className = '',
}: {
  isEnglish: boolean
  onBack: () => void
  className?: string
}) {
  return (
    <Button
      type="button"
      tone="neutral"
      surface="soft"
      density="compact"
      onClick={onBack}
      className={className}
      title={isEnglish ? 'Back' : 'Indietro'}
    >
      <ArrowLeft className="h-4 w-4" />
      <span>{isEnglish ? 'Back' : 'Indietro'}</span>
    </Button>
  )
}

function ReadyTemplateGallery({
  templates,
  isEnglish,
  onCreate,
  isPending,
  open,
  onToggle,
  className = '',
}: {
  templates: NotebookTemplate[]
  isEnglish: boolean
  onCreate: (template: NotebookTemplate) => void
  isPending: boolean
  open: boolean
  onToggle: () => void
  className?: string
}) {
  return (
    <section className={className}>
      <Button type="button" variant="outline" density="compact" onClick={onToggle} aria-expanded={open}>
          <Sparkles />
          <span>{isEnglish ? 'Ready-made examples' : 'Modelli pronti'}</span>
          {open ? <ChevronUp /> : <ChevronDown />}
      </Button>
      {open && <p className="mt-2 max-w-2xl text-xs leading-5 text-[var(--text-secondary)]">
          {isEnglish
            ? 'Start from a working, editable example that already shows the main features.'
            : 'Parti da un esempio funzionante e modificabile che mostra subito le funzionalità principali.'}
      </p>}

      {open && <div className="mt-3 grid gap-3 md:grid-cols-2 xl:grid-cols-4">
        {templates.map(template => {
          const s = NOTEBOOK_STYLES[template.projectType]
          return (
            <button
              key={template.key}
              type="button"
              disabled={isPending}
              onClick={() => onCreate(template)}
              className={`ui-card ui-card-interactive group flex min-h-[188px] flex-col justify-between p-4 text-left disabled:cursor-wait disabled:opacity-70 ${s.card}`}
            >
              <div>
                <div className="mb-3 flex items-center justify-between gap-3">
                  <span className={`flex h-10 w-10 items-center justify-center rounded-lg ${s.iconBg} ${s.icon}`}>
                    <ProjectIcon type={template.projectType} className="h-5 w-5" />
                  </span>
                  <span className={`rounded-full px-2.5 py-1 text-[10px] font-semibold ${s.badge}`}>
                    {getProjectLabel(template.projectType)}
                  </span>
                </div>
                <h3 className="text-sm font-semibold leading-tight text-slate-950">
                  {isEnglish ? template.titleEn : template.title}
                </h3>
                <p className="mt-2 text-xs leading-5 text-slate-600">
                  {isEnglish ? template.descriptionEn : template.description}
                </p>
              </div>
              <div className="mt-4">
                <div className="mb-3 flex flex-wrap gap-1.5">
                  {template.chips.map(chip => (
                    <span key={chip} className="rounded-full bg-white/75 px-2 py-1 text-[10px] font-semibold text-slate-600 ring-1 ring-slate-200/70">
                      {chip}
                    </span>
                  ))}
                </div>
                <span className="inline-flex h-9 w-full items-center justify-center rounded-full border border-slate-300 bg-white/80 px-3 text-xs font-semibold text-slate-700 transition group-hover:bg-white">
                  {isEnglish ? 'Use this model' : 'Usa questo modello'}
                </span>
              </div>
            </button>
          )
        })}
      </div>}
    </section>
  )
}

function CreateDialog({
  newTitle, setNewTitle, newProjectType, setNewProjectType, onCreate, onCancel, isPending, isEnglish,
}: {
  newTitle: string
  setNewTitle: (v: string) => void
  newProjectType: NotebookProjectType
  setNewProjectType: (v: NotebookProjectType) => void
  onCreate: () => void
  onCancel: () => void
  isPending: boolean
  isEnglish: boolean
}) {
  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-sm"
    >
      <motion.div
        initial={{ y: 20, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        exit={{ y: 20, opacity: 0 }}
        transition={{ type: 'spring', stiffness: 320, damping: 32 }}
        className="w-full max-w-lg rounded-lg border border-white/40 bg-white p-5 shadow-2xl"
      >
        <div className="mb-5 flex items-start justify-between gap-4">
          <div>
            <h3 className="text-lg font-semibold text-slate-900">{isEnglish ? 'New notebook' : 'Nuovo notebook'}</h3>
            <p className="mt-1 text-xs leading-5 text-slate-500">
              {isEnglish ? 'Choose the workspace type, then name it.' : 'Scegli il tipo di spazio, poi dagli un nome.'}
            </p>
          </div>
          <button onClick={onCancel} className="rounded-lg p-1 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-600">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mb-4 grid grid-cols-1 gap-2 sm:grid-cols-3">
          {PROJECT_ORDER.map(type => {
            const s = NOTEBOOK_STYLES[type]
            const selected = newProjectType === type

            return (
            <button
              key={type}
              onClick={() => setNewProjectType(type)}
              className={`rounded-lg border px-3 py-3 text-left transition focus:outline-none focus:ring-2 focus:ring-indigo-200 ${
                selected ? `${s.panel} ring-2 ring-slate-900/10` : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50'
              }`}
            >
              <div className={`mb-1 flex items-center gap-1.5 ${selected ? s.icon : 'text-slate-600'}`}>
                <ProjectIcon type={type} className="h-4 w-4" />
                <span className="text-sm font-semibold">{getProjectLabel(type)}</span>
              </div>
              <p className="text-xs leading-4 text-slate-500">{getProjectDescription(type, isEnglish)}</p>
            </button>
            )
          })}
        </div>

        <input
          type="text"
          autoFocus
          value={newTitle}
          onChange={e => setNewTitle(e.target.value)}
          onKeyDown={e => e.key === 'Enter' && onCreate()}
          placeholder={newProjectType === 'python'
            ? (isEnglish ? 'e.g. Sales data analysis' : 'es. Analisi dati vendite')
            : newProjectType === 'microbit'
              ? (isEnglish ? 'e.g. Light sensor dashboard' : 'es. Cruscotto sensore luce')
            : newProjectType === 'circuitplayground'
              ? (isEnglish ? 'e.g. NeoPixel sensor compass' : 'es. Bussola con NeoPixel e sensori')
            : newProjectType === 'strudel'
              ? (isEnglish ? 'e.g. My first beat' : 'es. Il mio primo beat')
              : newProjectType === 'game2d'
                ? (isEnglish ? 'e.g. Forest platformer' : 'es. Platform nella foresta')
                : (isEnglish ? 'e.g. Physics simulation' : 'es. Simulazione fisica')}
          className="mb-4 w-full rounded-lg border border-slate-200 px-3 py-2.5 text-sm outline-none focus:border-transparent focus:ring-2 focus:ring-indigo-500"
        />

        <div className="flex gap-2">
          <Button
            tone="neutral"
            surface="ghost"
            onClick={onCancel}
            className="flex-1"
          >
            {isEnglish ? 'Cancel' : 'Annulla'}
          </Button>
          <Button
            tone="accent"
            surface="solid"
            onClick={onCreate}
            disabled={isPending}
            className="flex-1 font-semibold"
          >
            {isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : (isEnglish ? 'Create' : 'Crea')}
          </Button>
        </div>
      </motion.div>
    </motion.div>
  )
}
