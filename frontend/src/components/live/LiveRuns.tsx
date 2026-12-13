import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Button, IconButton, Select, StatusPill } from '@/design'
import { liveInteractionApi, teacherApi } from '@/lib/api'
import { downloadLiveReport } from '@/lib/liveReport'
import { useToast } from '@/components/ui/use-toast'
import { FileDown, History, Loader2, Pencil, Play, Users } from '@/components/icons'
import { tl } from '@/i18n/tl'

/** One run (class session) of a live module: the module stays the same, each start opens a new run. */
export interface LiveRun {
  id: string
  session_id: string | null
  session_title: string | null
  class_name: string | null
  status: 'ACTIVE' | 'CLOSED'
  title: string
  slides_count: number
  participants: number
  started_at: string | null
  ended_at: string | null
  /** The quiz was edited after this run: its report shows the questions as they were then. */
  edited_since: boolean
}

export const runPlace = (run: Pick<LiveRun, 'class_name' | 'session_title'>) =>
  [run.class_name, run.session_title].filter(Boolean).join(' · ') || tl("Sessione eliminata")

export const runDate = (iso: string | null) => iso
  ? new Date(iso).toLocaleString('it-IT', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
  : '—'

export function useLiveRuns(interactionId: string | undefined, refetchInterval?: number | false) {
  return useQuery<LiveRun[]>({
    queryKey: ['live-interaction-runs', interactionId],
    queryFn: () => liveInteractionApi.runs(interactionId!).then(response => response.data),
    enabled: !!interactionId,
    refetchInterval,
  })
}

interface SessionOption { id: string; label: string }

/** Session selected in the teacher navbar, the natural target of a new run. */
export function navbarSessionId(): string | null {
  try { return JSON.parse(localStorage.getItem('teacher_selected_session') || 'null')?.id || null } catch { return null }
}

/** Active class sessions of the teacher, plus `keep` (the module's last session) even when paused. */
function useSessionOptions(keep: string | null) {
  return useQuery<SessionOption[]>({
    queryKey: ['live-run-sessions', keep],
    queryFn: async () => {
      const classes = (await teacherApi.getClasses()).data as Array<{ id: string; name: string }>
      const groups = await Promise.all(classes.map(async classroom => {
        const sessions = (await teacherApi.getSessions(classroom.id)).data as Array<{ id: string; title?: string; name?: string; status: string }>
        return sessions
          .filter(session => session.status === 'active' || session.id === keep)
          .map(session => ({ id: session.id, label: `${classroom.name} · ${session.title || session.name || tl("Sessione")}` }))
      }))
      return groups.flat()
    },
    staleTime: 60_000,
  })
}

/**
 * Start a new run of the module: pick the class session (default: the one in the navbar, else the last one used).
 * The quiz is never duplicated: every run keeps its own answers and report.
 */
export function LiveRunLauncher({ lastSessionId, hasRuns, pending, onStart, onEdit, startLabel }: {
  lastSessionId: string | null
  hasRuns: boolean
  pending: boolean
  onStart: (sessionId: string | null) => void
  onEdit?: () => void
  startLabel?: string
}) {
  const { data: options = [], isLoading } = useSessionOptions(lastSessionId)
  const [target, setTarget] = useState('')
  useEffect(() => {
    if (target || !options.length) return
    const preferred = [navbarSessionId(), lastSessionId].find(id => id && options.some(option => option.id === id))
    setTarget(preferred || options[0].id)
  }, [options, lastSessionId, target])

  return (
    <section className="ds-well flex flex-col gap-3 sm:flex-row sm:items-end">
      <label className="min-w-0 flex-1">
        <span className="mb-1.5 block text-sm font-semibold text-[var(--text-primary)]">{hasRuns ? tl("Apri una nuova sessione con questo modulo") : tl("In quale classe lo usi?")}</span>
        <Select value={target} onChange={event => setTarget(event.target.value)} disabled={isLoading || !options.length} aria-label={tl("Classe e sessione")}>
          {isLoading && <option value="">{tl("Caricamento…")}</option>}
          {!isLoading && !options.length && <option value="">{tl("Nessuna sessione attiva")}</option>}
          {options.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
        </Select>
      </label>
      <div className="flex gap-2">
        {onEdit && <Button tone="neutral" surface="soft" onClick={onEdit}><Pencil className="h-4 w-4" /> {tl("Modifica")}</Button>}
        <Button tone="accent" surface="solid" disabled={pending || !target} onClick={() => onStart(target || null)}>
          {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />} {startLabel || tl("Avvia")}
        </Button>
      </div>
    </section>
  )
}

/** Past and running sessions of a module; the selected one drives the report below and the support chat. */
export function LiveRunHistory({ interactionId, title, runs, selectedRunId, onSelect }: {
  interactionId: string
  title: string
  runs: LiveRun[]
  selectedRunId: string | null
  onSelect: (runId: string) => void
}) {
  const { toast } = useToast()
  const [downloading, setDownloading] = useState<string | null>(null)
  if (!runs.length) return null
  const download = async (run: LiveRun) => {
    setDownloading(run.id)
    try { await downloadLiveReport(interactionId, `${title} ${run.started_at?.slice(0, 10) || ''}`, run.id) }
    catch { toast({ title: tl("Impossibile scaricare il report"), variant: 'destructive' }) }
    finally { setDownloading(null) }
  }
  return (
    <section className="space-y-2">
      <h2 className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
        <History className="h-4 w-4 text-[var(--text-secondary)]" /> {tl("Storico sessioni")} <span className="font-normal text-[var(--text-secondary)]">{runs.length}</span>
      </h2>
      <ul className="ds-well max-h-80 space-y-1.5 overflow-y-auto">
        {runs.map(run => (
          <li key={run.id} className="flex items-center gap-2">
            <button type="button" onClick={() => onSelect(run.id)} aria-current={selectedRunId === run.id}
              className={`flex min-w-0 flex-1 items-center gap-3 rounded-2xl px-3 py-2.5 text-left transition ${selectedRunId === run.id ? 'ds-selected' : 'ds-well-tile hover:brightness-[0.98]'}`}>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold text-[var(--text-primary)]">{runPlace(run)}</span>
                <span className="block truncate text-xs text-[var(--text-secondary)]">
                  {runDate(run.started_at)}{run.edited_since ? ` · ${tl("quiz modificato in seguito")}` : ''}
                </span>
              </span>
              <span className="flex shrink-0 items-center gap-1 text-xs text-[var(--text-secondary)]"><Users className="h-3.5 w-3.5" />{run.participants}</span>
              <StatusPill tone={run.status === 'ACTIVE' ? 'progress' : 'done'}>{run.status === 'ACTIVE' ? tl("In corso") : tl("Conclusa")}</StatusPill>
            </button>
            {run.status === 'CLOSED' && (
              <IconButton tone="neutral" surface="ghost" aria-label={tl("Scarica report PDF")} title={tl("Scarica report PDF")} disabled={downloading === run.id} onClick={() => void download(run)}>
                {downloading === run.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileDown className="h-4 w-4" />}
              </IconButton>
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}
