import { useEffect, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { teacherApi } from '@/lib/api'
import { Button, KindLabel, ProgressBar, SearchPill, StatusPill, type ContentKind, type StatusTone } from '@/design'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/design/primitives/Dialog'
import { useToast } from '@/components/ui/use-toast'
import { ChevronRight, Sparkles } from '@/components/icons'
import { tl } from '@/i18n/tl'

/**
 * Everything the session's students do with the generative tools — chatbots, teacherbots, Vibe Lab, Notebook,
 * Canvas, published platforms, images/3D/vision — per student, with AI annotations of how effectively they use them.
 * Annotations are generated only on request (owner decision 2026-12-01).
 */

interface Annotation {
  summary: string
  scores: Record<string, number>
  overall: number
  evidence: Record<string, string>
  strengths: string[]
  risks: string[]
  suggestion: string
  confidence: number
  exchange_count: number
  created_at: string | null
  stale: boolean
}

interface StudentSummary {
  student_id: string
  name: string
  exchanges: number
  tools: Record<string, number>
  usage: Record<string, number>
  sources: Record<string, string[]>
  last_at: string | null
  annotation: Annotation | null
}

interface Overview {
  totals: { students: number; active: number; exchanges: Record<string, number>; usage: Record<string, number> }
  students: StudentSummary[]
  tools: Record<string, string>
  dimensions: Record<string, string>
}

interface Exchange { tool: string; source: string; prompt: string; reply: string; at: string | null }

const TOOL_KIND: Record<string, ContentKind> = { vibe: 'vibe', notebook: 'notebook', platform: 'vibe', document: 'document', dataflow: 'sheet' }
const DIM_LABEL: Record<string, string> = {
  formulazione: tl("Formulazione"), iterazione: tl("Iterazione"), autonomia: tl("Autonomia"), verifica: tl("Verifica critica"), pertinenza: tl("Pertinenza"),
}

const when = (value: string | null) => (value ? new Date(value).toLocaleString('it-IT', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '')
const toneOf = (overall: number): StatusTone => (overall >= 3 ? 'done' : overall >= 2.25 ? 'attention' : 'late')

function ToolChip({ tool, label, count }: { tool: string; label: string; count: number }) {
  const kind = TOOL_KIND[tool]
  if (kind) return <KindLabel kind={kind}>{label} {count}</KindLabel>
  return <StatusPill tone="idle">{label} {count}</StatusPill>
}

export default function InteractionsPanel({ sessionId, onFocusStudent }: {
  sessionId: string
  /** The student whose detail is open (null when closed): the support chat focuses on them. */
  onFocusStudent?: (student: { id: string; name: string } | null) => void
}) {
  const queryClient = useQueryClient()
  const { toast } = useToast()
  const [search, setSearch] = useState('')
  const [openId, setOpenId] = useState<string | null>(null)
  const key = ['session-interactions', sessionId]
  const { data, isLoading } = useQuery<Overview>({
    queryKey: key,
    queryFn: async () => (await teacherApi.getSessionInteractions(sessionId)).data,
    refetchInterval: 60000,
  })
  const openName = data?.students.find(s => s.student_id === openId)?.name ?? null
  useEffect(() => {
    onFocusStudent?.(openId && openName ? { id: openId, name: openName } : null)
  }, [openId, openName, onFocusStudent])
  const annotate = useMutation({
    mutationFn: async (studentIds?: string[]) => (await teacherApi.annotateInteractions(sessionId, { student_ids: studentIds })).data,
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: key }); queryClient.invalidateQueries({ queryKey: ['student-interactions', sessionId] }) },
    onError: (error: any) => toast({ title: error?.response?.status === 402 ? tl("Crediti AI esauriti") : tl("Annotazione non riuscita"), variant: 'destructive' }),
  })

  const students = useMemo(() => {
    const terms = search.toLowerCase().split(/\s+/).filter(Boolean)
    return (data?.students ?? []).filter(s => terms.every(term => s.name.toLowerCase().includes(term)))
  }, [data, search])
  const active = students.filter(s => s.exchanges || Object.keys(s.usage).length)
  const idle = students.filter(s => !s.exchanges && !Object.keys(s.usage).length)
  const toAnnotate = (data?.students ?? []).filter(s => s.exchanges && (!s.annotation || s.annotation.stale)).length

  if (isLoading || !data) return <p className="py-10 text-center text-sm text-[var(--text-secondary)]">{tl("Caricamento…")}</p>

  const label = (tool: string) => data.tools[tool] || tool
  const totals = Object.entries(data.totals.exchanges).sort((a, b) => b[1] - a[1])
  const calls = Object.entries(data.totals.usage).sort((a, b) => b[1] - a[1])

  return (
    <section className="ds-panel space-y-6 rounded-[var(--ds-radius-panel)] p-4 sm:p-5">
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-lg font-semibold text-[var(--text-primary)]">{tl("Interazioni con l'AI")}</h2>
          <p className="text-sm text-[var(--text-secondary)]">
            {tl("{0} studenti su {1} hanno usato strumenti AI: chatbot, teacherbot, Vibe Lab, Notebook, Canvas, piattaforme e generatori.", data.totals.active, data.totals.students)}
          </p>
        </div>
        <Button tone="accent" surface="solid" disabled={annotate.isPending || toAnnotate === 0} onClick={() => annotate.mutate(undefined)}
          title={toAnnotate ? tl("Usa i crediti AI del docente") : tl("Tutte le annotazioni sono aggiornate")}>
          <Sparkles className="mr-1.5 h-4 w-4" />
          {annotate.isPending ? tl("Annoto…") : toAnnotate ? tl("Annota {0} studenti", toAnnotate) : tl("Annotazioni aggiornate")}
        </Button>
      </div>

      {(totals.length > 0 || calls.length > 0) && (
        <div className="ds-well grid gap-2 sm:grid-cols-2">
          <div className="ds-well-tile space-y-2 rounded-[var(--card-radius)] p-4">
            <p className="text-xs text-[var(--text-secondary)]">{tl("Scambi con testo (domanda e risposta)")}</p>
            <div className="flex flex-wrap gap-1.5">{totals.map(([tool, count]) => <ToolChip key={tool} tool={tool} label={label(tool)} count={count} />)}</div>
          </div>
          <div className="ds-well-tile space-y-2 rounded-[var(--card-radius)] p-4">
            <p className="text-xs text-[var(--text-secondary)]">{tl("Tutte le chiamate AI, anche immagini, 3D, visione, dataflow")}</p>
            <div className="flex flex-wrap gap-1.5">{calls.map(([tool, count]) => <ToolChip key={tool} tool={tool} label={label(tool)} count={count} />)}</div>
          </div>
        </div>
      )}

      {(data.students.length > 6) && <SearchPill value={search} onValueChange={setSearch} placeholder={tl("Cerca studente...")} className="max-w-sm" />}

      {active.length === 0 ? (
        <p className="text-sm text-[var(--text-secondary)]">{tl("Nessuna interazione con l'AI in questa sessione.")}</p>
      ) : (
        <div className="ds-well space-y-2">
          {active.map(student => (
            <button key={student.student_id} type="button" onClick={() => setOpenId(student.student_id)}
              className="ui-card ui-card-interactive grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-3 p-3.5 text-left outline-none focus-visible:shadow-[var(--ds-shadow-focus)] md:grid-cols-[minmax(0,1fr)_180px_auto]">
              <span className="min-w-0 space-y-1.5">
                <span className="flex items-center gap-2">
                  <span className="truncate text-sm font-semibold text-[var(--text-primary)]">{student.name}</span>
                  <span className="shrink-0 text-xs text-[var(--text-secondary)]">{when(student.last_at)}</span>
                </span>
                <span className="flex flex-wrap gap-1.5">
                  {Object.entries(student.tools).sort((a, b) => b[1] - a[1]).map(([tool, count]) => <ToolChip key={tool} tool={tool} label={label(tool)} count={count} />)}
                  {Object.entries(student.usage).filter(([tool]) => !student.tools[tool]).map(([tool, count]) => <ToolChip key={`u-${tool}`} tool={tool} label={label(tool)} count={count} />)}
                </span>
              </span>
              <span className="hidden space-y-1 md:block">
                {student.annotation ? (
                  <>
                    <span className="flex justify-between text-xs">
                      <span className="font-semibold text-[var(--text-primary)]">{tl("Efficacia {0}/4", student.annotation.overall)}</span>
                      {student.annotation.stale && <span className="text-[var(--text-secondary)]">{tl("da aggiornare")}</span>}
                    </span>
                    <ProgressBar value={(student.annotation.overall - 1) / 3 * 100} tone={toneOf(student.annotation.overall)} />
                  </>
                ) : <span className="text-xs text-[var(--text-secondary)]">{student.exchanges ? tl("Non annotato") : tl("Solo generatori")}</span>}
              </span>
              <ChevronRight className="h-4 w-4 text-[var(--text-secondary)]" />
            </button>
          ))}
        </div>
      )}
      {idle.length > 0 && (
        <p className="text-sm text-[var(--text-secondary)]">{tl("Nessuna interazione AI: {0}", idle.map(s => s.name).join(' · '))}</p>
      )}

      {openId && (
        <StudentDialog sessionId={sessionId} studentId={openId} tools={data.tools} busy={annotate.isPending}
          onAnnotate={() => annotate.mutate([openId])} onClose={() => setOpenId(null)} />
      )}
    </section>
  )
}

function StudentDialog({ sessionId, studentId, tools, busy, onAnnotate, onClose }: {
  sessionId: string
  studentId: string
  tools: Record<string, string>
  busy: boolean
  onAnnotate: () => void
  onClose: () => void
}) {
  const { data } = useQuery<StudentSummary & { timeline: Exchange[] }>({
    queryKey: ['student-interactions', sessionId, studentId],
    queryFn: async () => (await teacherApi.getStudentInteractions(sessionId, studentId)).data,
  })
  const [tool, setTool] = useState<string | null>(null)
  const timeline = (data?.timeline ?? []).filter(item => !tool || item.tool === tool).slice().reverse()
  const note = data?.annotation

  return (
    <Dialog open onOpenChange={next => { if (!next) onClose() }}>
      <DialogContent size="lg" surface="base" className="!grid max-h-[90dvh] grid-rows-[auto_minmax(0,1fr)] gap-0 overflow-hidden p-0">
        <DialogHeader className="space-y-1 px-6 pb-4 pt-5">
          <DialogTitle>{data?.name ?? tl("Studente")}</DialogTitle>
          <DialogDescription>{data ? tl("{0} scambi con l'AI · ultima attività {1}", data.exchanges, when(data.last_at)) : tl("Caricamento…")}</DialogDescription>
        </DialogHeader>
        <div className="min-h-0 space-y-6 overflow-y-auto px-6 pb-6">
          <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">{tl("Efficacia dell'interazione con l'AI")}</h3>
              <Button size="sm" tone={note ? 'neutral' : 'accent'} surface={note ? 'soft' : 'solid'} disabled={busy || !data?.exchanges} onClick={onAnnotate}>
                <Sparkles className="mr-1.5 h-3.5 w-3.5" />{busy ? tl("Annoto…") : note ? (note.stale ? tl("Aggiorna annotazione") : tl("Rigenera")) : tl("Annota con l'AI")}
              </Button>
            </div>
            {note ? (
              <div className="space-y-4 rounded-[var(--card-radius)] bg-[var(--surface-muted)] p-4">
                <p className="text-sm leading-6 text-[var(--text-primary)]">{note.summary}</p>
                <div className="grid gap-3 sm:grid-cols-2">
                  {Object.entries(note.scores).map(([dim, score]) => (
                    <div key={dim} className="space-y-1">
                      <div className="flex justify-between text-xs"><span className="font-semibold text-[var(--text-primary)]">{DIM_LABEL[dim] || dim}</span><span className="text-[var(--text-secondary)]">{score}/4</span></div>
                      <ProgressBar value={(score - 1) / 3 * 100} tone={toneOf(score)} />
                      {note.evidence[dim] && <p className="text-xs leading-5 text-[var(--text-secondary)]">{note.evidence[dim]}</p>}
                    </div>
                  ))}
                </div>
                {note.risks.length > 0 && <p className="text-sm text-[var(--text-primary)]"><span className="font-semibold">{tl("Da tenere d'occhio")}: </span>{note.risks.join('; ')}</p>}
                {note.suggestion && <p className="text-sm text-[var(--text-primary)]"><span className="font-semibold">{tl("Consiglio")}: </span>{note.suggestion}</p>}
                <p className="text-xs text-[var(--text-secondary)]">
                  {tl("Annotata il {0} su {1} scambi", when(note.created_at), note.exchange_count)}{note.stale ? ` · ${tl("ci sono interazioni più recenti")}` : ''} · {tl("generata dall'AI, da verificare")}
                </p>
              </div>
            ) : <p className="text-sm text-[var(--text-secondary)]">{tl("Non ancora annotata. L'annotazione si genera solo quando la chiedi.")}</p>}
          </section>

          <section className="space-y-3">
            <div className="flex flex-wrap gap-1.5">
              <button type="button" onClick={() => setTool(null)} className={`rounded-full px-2.5 py-1 text-xs font-semibold ${tool === null ? 'ds-accent-selected' : 'text-[var(--text-secondary)] hover:bg-[var(--ds-control-hover)]'}`}>{tl("Tutto")}</button>
              {Object.entries(data?.tools ?? {}).map(([name, count]) => (
                <button key={name} type="button" onClick={() => setTool(name)} className={`rounded-full px-2.5 py-1 text-xs font-semibold ${tool === name ? 'ds-accent-selected' : 'text-[var(--text-secondary)] hover:bg-[var(--ds-control-hover)]'}`}>
                  {tools[name] || name} {count}
                </button>
              ))}
            </div>
            {timeline.length === 0 ? <p className="text-sm text-[var(--text-secondary)]">{tl("Nessuno scambio con testo.")}</p> : (
              <ol className="space-y-3">
                {timeline.map((item, index) => (
                  <li key={index} className="space-y-1.5 rounded-[var(--card-radius)] bg-[var(--surface-muted)] p-3">
                    <p className="text-xs text-[var(--text-secondary)]">{tools[item.tool] || item.tool} · {item.source} · {when(item.at)}</p>
                    <p className="whitespace-pre-wrap text-sm text-[var(--text-primary)]">{item.prompt}</p>
                    {item.reply && <p className="line-clamp-3 whitespace-pre-wrap text-xs leading-5 text-[var(--text-secondary)]">{item.reply}</p>}
                  </li>
                ))}
              </ol>
            )}
          </section>
        </div>
      </DialogContent>
    </Dialog>
  )
}
