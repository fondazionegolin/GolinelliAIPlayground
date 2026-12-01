import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { teacherApi } from '@/lib/api'
import { IconButton, ProgressBar, StatusPill, type StatusTone } from '@/design'
import { ContentKindIcon } from '@/components/ContentKindIcon'
import { ArrowLeft, ChevronDown, ChevronRight } from '@/components/icons'
import { tl } from '@/i18n/tl'

/** Published Vibe Lab platforms of the session, evaluated like tasks from the events the app records (risposta / punteggio / completato). */

export interface PlatformSummary {
  id: string
  title: string
  project_id: string
  active: boolean
  created_at: string | null
  evaluable: boolean
  totals: { students: number; active: number; answers: number; accuracy: number | null; score: number | null }
}

interface PlatformStudent {
  student_id: string; name: string; active: boolean; opens: number; actions: number; answers: number; correct: number
  accuracy: number | null; score: number | null; completed: number; records: number; last_at: string | null
}

interface PlatformResultsData {
  platform: { id: string; title: string }
  evaluable: boolean
  totals: PlatformSummary['totals']
  students: PlatformStudent[]
  items: Array<{ item: string; answers: number; correct_percent: number | null }>
}

const when = (value: string | null) => (value ? new Date(value).toLocaleString('it-IT', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '')
const scoreTone = (pct: number | null): StatusTone => (pct == null ? 'idle' : pct >= 70 ? 'done' : pct >= 40 ? 'attention' : 'late')

export function PlatformRow({ platform, onOpen }: { platform: PlatformSummary; onOpen: () => void }) {
  const t = platform.totals
  const result = t.accuracy ?? t.score
  return (
    <button type="button" onClick={onOpen}
      className="ui-card ui-card-interactive grid w-full grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 p-3.5 text-left outline-none focus-visible:shadow-[var(--ds-shadow-focus)] sm:grid-cols-[auto_minmax(0,1fr)_200px_auto]">
      <ContentKindIcon kind="vibe" />
      <span className="min-w-0">
        <span className="block truncate text-sm font-semibold text-[var(--text-primary)]">{platform.title}</span>
        <span className="mt-1 flex min-w-0 items-center gap-2 text-xs text-[var(--text-secondary)]">
          <StatusPill tone={!platform.active ? 'idle' : platform.evaluable ? 'progress' : 'attention'}>
            {!platform.active ? tl("Chiusa") : platform.evaluable ? tl("Valutabile") : tl("Solo partecipazione")}
          </StatusPill>
          <span className="truncate"><span className="font-semibold text-[var(--ds-kind-vibe-ink)]">{tl("Piattaforma")}</span> · {tl("{0} risposte", t.answers)}</span>
        </span>
      </span>
      <span className="hidden space-y-1.5 sm:block">
        <span className="flex justify-between text-xs">
          <span className="font-semibold text-[var(--text-primary)]">{tl("{0}/{1} attivi", t.active, t.students)}</span>
          {result != null && <span className="text-[var(--text-secondary)]">{t.accuracy != null ? tl("{0}% corrette", t.accuracy) : tl("punteggio {0}", t.score)}</span>}
        </span>
        <ProgressBar value={t.students ? t.active / t.students * 100 : 0} tone="done" />
        {result != null && <ProgressBar value={result} tone="score" size="xs" />}
      </span>
      <ChevronRight className="h-4 w-4 text-[var(--text-secondary)]" />
    </button>
  )
}

export function PlatformPage({ sessionId, platformId, onBack }: { sessionId: string; platformId: string; onBack: () => void }) {
  const [showIdle, setShowIdle] = useState(false)
  const { data } = useQuery<PlatformResultsData>({
    queryKey: ['platform-results', sessionId, platformId],
    queryFn: async () => (await teacherApi.getSessionPlatformResults(sessionId, platformId)).data,
    refetchInterval: 30000,
  })
  if (!data) return <section className="ds-panel rounded-[var(--ds-radius-panel)] p-5"><p className="py-10 text-center text-sm text-[var(--text-secondary)]">{tl("Caricamento…")}</p></section>
  const t = data.totals
  const active = data.students.filter(s => s.active)
  const idle = data.students.filter(s => !s.active)
  const tiles = [
    { label: tl("Studenti attivi"), value: `${t.active}/${t.students}`, bar: t.students ? t.active / t.students * 100 : 0, tone: 'done' as const },
    { label: tl("Risposte date"), value: String(t.answers) },
    ...(t.accuracy != null ? [{ label: tl("Risposte corrette"), value: `${t.accuracy}%`, bar: t.accuracy, tone: 'score' as const }] : []),
    ...(t.score != null ? [{ label: tl("Punteggio medio"), value: `${t.score}/100`, bar: t.score, tone: 'score' as const }] : []),
  ]

  return (
    <section className="ds-panel rounded-[var(--ds-radius-panel)] p-4 sm:p-5">
      <header className="flex items-start gap-3">
        <IconButton size="sm" tone="neutral" surface="ghost" onClick={onBack} aria-label={tl("Torna ai compiti")} title={tl("Torna ai compiti")}><ArrowLeft className="h-4 w-4" /></IconButton>
        <ContentKindIcon kind="vibe" size="lg" className="hidden sm:inline-flex" />
        <div className="min-w-0 flex-1">
          <h2 className="text-lg font-semibold leading-tight text-[var(--text-primary)]">{data.platform.title}</h2>
          <p className="mt-1 text-sm text-[var(--text-secondary)]">
            <span className="font-semibold text-[var(--ds-kind-vibe-ink)]">{tl("Piattaforma Vibe Lab")}</span> · {tl("risultati dalle risposte registrate dall'app")}
          </p>
        </div>
      </header>

      <div className="mt-6 space-y-8">
        {!data.evaluable && (
          <p className="rounded-[var(--card-radius)] bg-[var(--ds-status-attention-soft)] p-4 text-sm text-[var(--text-primary)]">
            {tl("Questa piattaforma registra solo la partecipazione: non invia ancora le risposte degli studenti. Chiedi in Vibe Lab «registra ogni risposta degli studenti per la valutazione» e ripubblica: da quel momento vedrai correttezza e punteggi.")}
          </p>
        )}
        <div className="ds-well grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {tiles.map(tile => (
            <div key={tile.label} className="ds-well-tile space-y-2 rounded-[var(--card-radius)] p-4">
              <p className="text-xs text-[var(--text-secondary)]">{tile.label}</p>
              <p className="text-2xl font-semibold tabular-nums text-[var(--text-primary)]">{tile.value}</p>
              {tile.bar !== undefined && <ProgressBar value={tile.bar} tone={tile.tone} />}
            </div>
          ))}
        </div>

        {data.items.length > 0 && (
          <section>
            <h3 className="mb-3 text-sm font-semibold text-[var(--text-primary)]">{tl("Domanda per domanda")} <span className="font-normal text-[var(--text-secondary)]">· {tl("dalla più difficile")}</span></h3>
            <ol className="ds-well space-y-2">
              {data.items.map(item => (
                <li key={item.item} className="ds-well-tile space-y-2 rounded-[var(--card-radius)] p-4">
                  <p className="text-sm text-[var(--text-primary)]">{item.item}</p>
                  {item.correct_percent != null && <ProgressBar value={item.correct_percent} tone="score" />}
                  <p className="text-xs text-[var(--text-secondary)]">{tl("{0}% corrette su {1} risposte", item.correct_percent ?? 0, item.answers)}</p>
                </li>
              ))}
            </ol>
          </section>
        )}

        <section>
          <h3 className="mb-3 text-sm font-semibold text-[var(--text-primary)]">{tl("Studenti")} <span className="font-normal text-[var(--text-secondary)]">· {tl("{0} attivi", active.length)}</span></h3>
          {active.length === 0 ? <p className="text-sm text-[var(--text-secondary)]">{tl("Nessuno studente ha ancora usato la piattaforma.")}</p> : (
            <div className="ds-well space-y-2">
              {active.map(s => {
                const result = s.accuracy ?? s.score
                return (
                  <div key={s.student_id} className="ds-well-tile grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rounded-[var(--card-radius)] px-4 py-3 sm:grid-cols-[minmax(0,1fr)_160px_auto]">
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-semibold text-[var(--text-primary)]">{s.name}</span>
                      <span className="block truncate text-xs text-[var(--text-secondary)]">
                        {[s.answers ? tl("{0} risposte", s.answers) : '', s.completed ? tl("{0} completate", s.completed) : '', s.records ? tl("{0} contenuti", s.records) : '', when(s.last_at)].filter(Boolean).join(' · ')}
                      </span>
                    </span>
                    <span className="hidden sm:block">{result != null && <ProgressBar value={result} tone="score" />}</span>
                    <StatusPill tone={scoreTone(result)}>{s.accuracy != null ? `${s.accuracy}%` : s.score != null ? `${s.score}/100` : tl("Accesso")}</StatusPill>
                  </div>
                )
              })}
            </div>
          )}
          {idle.length > 0 && (
            <div className="mt-3">
              <button type="button" onClick={() => setShowIdle(v => !v)} className="inline-flex items-center gap-1.5 text-sm text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
                <ChevronDown className={`h-4 w-4 transition-transform ${showIdle ? '' : '-rotate-90'}`} />{tl("Non l'hanno ancora usata: {0}", idle.length)}
              </button>
              {showIdle && <p className="mt-2 text-sm leading-7 text-[var(--text-primary)]">{idle.map(s => s.name).join(' · ')}</p>}
            </div>
          )}
        </section>
      </div>
    </section>
  )
}
