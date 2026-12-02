import { useState } from 'react'
import { StatusPill } from '@/design'
import { Fingerprint, ShieldCheck } from '@/components/icons'
import { tl } from '@/i18n/tl'
import type { AuthenticatedReport } from '@/lib/authenticatedWriting'

/**
 * Metrics of an authenticated writing log. Numbers and neutral descriptions only: the judgement stays with the
 * teacher (owner request 2026-12-02).
 */

export const duration = (seconds: number) => {
  if (!seconds) return '0 s'
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  const s = seconds % 60
  return h ? `${h} h ${m} min` : m ? `${m} min${s && m < 10 ? ` ${s} s` : ''}` : `${s} s`
}
const num = (value: number, digits = 0) => value.toLocaleString('it-IT', { maximumFractionDigits: digits })
const pct = (value: number) => `${Math.round(value * 100)}%`
const when = (value: string | null) => (value ? new Date(value).toLocaleString('it-IT', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '–')

const INDICATOR_LABEL: Record<string, string> = {
  fluency: tl("Fluidità"), flow: tl("Tempo nel flusso"), hesitation: tl("Esitazione"), revision: tl("Revisione"), distraction: tl("Distrazione"),
}
const INDICATOR_HINT: Record<string, string> = {
  fluency: tl("Quanti caratteri escono di fila prima di una pausa di 2 secondi"),
  flow: tl("Quota del tempo di scrittura passata in tratti di almeno un minuto senza pause oltre 10 s e senza cambi di finestra"),
  hesitation: tl("Pause da 2 a 60 secondi per minuto di scrittura"),
  revision: tl("Caratteri cancellati rispetto a quelli scritti"),
  distraction: tl("Uscite dalla finestra ogni 10 minuti di scrittura"),
}

export function IntegrityPill({ clean, sealed }: { clean: boolean; sealed?: boolean }) {
  if (!clean) return <StatusPill tone="attention">{tl("Da verificare")}</StatusPill>
  return <StatusPill tone="done">{sealed ? tl("Sigillato · registro coerente") : tl("Registro coerente")}</StatusPill>
}

function Metric({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="space-y-0.5" title={hint}>
      <p className="text-xs text-[var(--text-secondary)]">{label}</p>
      <p className="text-lg font-semibold tabular-nums text-[var(--text-primary)]">{value}</p>
    </div>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="ds-well-tile space-y-3 rounded-[var(--card-radius)] p-4">
      <h3 className="text-sm font-semibold text-[var(--text-primary)]">{title}</h3>
      {children}
    </section>
  )
}

/** Characters typed and deleted per interval, with the time spent outside the window as a separate strip. */
function Timeline({ report }: { report: AuthenticatedReport }) {
  const [hover, setHover] = useState<number | null>(null)
  const bins = report.timeline
  if (bins.length < 2) return null
  const width = 640
  const height = 150
  const strip = 22
  const max = Math.max(1, ...bins.map((b) => b.inserted + b.deleted))
  const maxAway = report.timeline_bin_min * 60
  const step = width / bins.length
  const barW = Math.max(2, step - 2)
  const hovered = hover !== null ? bins[hover] : null
  const time = (t: number) => new Date(t).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[var(--text-secondary)]">
        <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: 'var(--ds-kind-document)' }} />{tl("Caratteri scritti")}</span>
        <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: 'var(--ds-kind-other)' }} />{tl("Caratteri cancellati")}</span>
        <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: 'var(--ds-status-attention)' }} />{tl("Fuori dalla finestra")}</span>
        <span className="ml-auto">{tl("Un intervallo = {0} min", report.timeline_bin_min)}</span>
      </div>
      <div className="relative">
        <svg viewBox={`0 0 ${width} ${height + strip + 6}`} className="h-auto w-full" role="img" aria-label={tl("Scrittura nel tempo")} onMouseLeave={() => setHover(null)}>
          <line x1={0} x2={width} y1={height} y2={height} stroke="var(--ds-progress-track)" strokeWidth={1} />
          {bins.map((bin, index) => {
            const x = index * step + 1
            const hIns = (bin.inserted / max) * (height - 8)
            const hDel = (bin.deleted / max) * (height - 8)
            const away = Math.min(1, bin.away_s / maxAway)
            return (
              <g key={bin.t} opacity={hover === null || hover === index ? 1 : 0.55}>
                {hIns > 0 && <rect x={x} y={height - hIns} width={barW} height={hIns} rx={Math.min(3, barW / 2)} fill="var(--ds-kind-document)" />}
                {hDel > 0 && <rect x={x} y={height - hIns - hDel - (hIns > 0 ? 2 : 0)} width={barW} height={hDel} rx={Math.min(3, barW / 2)} fill="var(--ds-kind-other)" />}
                {away > 0 && <rect x={x} y={height + 6} width={barW} height={strip} rx={3} fill="var(--ds-status-attention)" opacity={0.25 + away * 0.75} />}
                <rect x={index * step} y={0} width={step} height={height + strip + 6} fill="transparent" onMouseEnter={() => setHover(index)} />
              </g>
            )
          })}
        </svg>
        {hovered && hover !== null && (
          <div className="ds-popover pointer-events-none absolute top-0 z-10 w-48 space-y-0.5 p-2.5 text-xs"
            style={{ left: `clamp(0px, calc(${((hover + 0.5) / bins.length) * 100}% - 96px), calc(100% - 192px))` }}>
            <p className="font-semibold text-[var(--text-primary)]">{time(hovered.t)}</p>
            <p className="text-[var(--text-secondary)]">{tl("Scritti")}: <span className="text-[var(--text-primary)]">{num(hovered.inserted)}</span></p>
            <p className="text-[var(--text-secondary)]">{tl("Cancellati")}: <span className="text-[var(--text-primary)]">{num(hovered.deleted)}</span></p>
            <p className="text-[var(--text-secondary)]">{tl("Pause oltre 10 s")}: <span className="text-[var(--text-primary)]">{hovered.pauses}</span></p>
            <p className="text-[var(--text-secondary)]">{tl("Fuori dalla finestra")}: <span className="text-[var(--text-primary)]">{duration(hovered.away_s)}</span></p>
          </div>
        )}
      </div>
    </div>
  )
}

export default function AuthenticatedWritingReport({ report }: { report: AuthenticatedReport }) {
  const { summary, production, fluency, attention, integrity, indicators, sealed } = report
  const blocked = Object.entries(integrity.blocked_attempts).filter(([, count]) => count > 0)
  const BLOCKED_LABEL: Record<string, string> = { paste: tl("incolla"), drop: tl("trascina"), copy: tl("copia"), cut: tl("taglia"), ins: tl("inserimenti automatici") }
  const checks: { ok: boolean; label: string; detail?: string }[] = [
    { ok: integrity.content_matches_log, label: tl("Il testo salvato è quello prodotto dal registro") },
    { ok: integrity.log_balanced, label: tl("Ogni carattere è giustificato da un evento registrato"), detail: integrity.balance_breaks ? tl("{0} discontinuità", integrity.balance_breaks) : undefined },
    { ok: integrity.unexplained_insertions === 0, label: tl("Nessun testo comparso senza tastiera"), detail: integrity.unexplained_insertions ? tl("{0} modifiche, {1} caratteri", integrity.unexplained_insertions, integrity.unexplained_chars) : undefined },
    { ok: integrity.missing_batches === 0, label: tl("Registro completo"), detail: integrity.missing_batches ? tl("{0} blocchi mancanti", integrity.missing_batches) : undefined },
    { ok: !integrity.typing_suspiciously_regular, label: tl("Ritmo di battitura umano (irregolare)"), detail: tl("variabilità {0}", num(integrity.typing_regularity_cv, 2)) },
  ]

  return (
    <div className="space-y-4">
      <div className="ds-well space-y-2">
        <section className="ds-well-tile space-y-3 rounded-[var(--card-radius)] p-4">
          <div className="flex flex-wrap items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-[var(--text-secondary)]" />
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">{tl("Autenticità del testo")}</h3>
            <IntegrityPill clean={integrity.clean} sealed={Boolean(sealed)} />
          </div>
          <ul className="space-y-1.5">
            {checks.map((check) => (
              <li key={check.label} className="flex items-start gap-2 text-sm">
                <span className="mt-0.5 w-4 shrink-0 text-center font-semibold" style={{ color: check.ok ? 'var(--ds-status-done-ink)' : 'var(--ds-status-attention-ink)' }}>{check.ok ? '✓' : '!'}</span>
                <span className="text-[var(--text-primary)]">{check.label}{check.detail && <span className="text-[var(--text-secondary)]"> · {check.detail}</span>}</span>
              </li>
            ))}
          </ul>
          <p className="text-xs leading-5 text-[var(--text-secondary)]">
            {blocked.length
              ? tl("Tentativi bloccati: {0} ({1} caratteri rifiutati).", blocked.map(([kind, count]) => `${BLOCKED_LABEL[kind] || kind} ${count}`).join(', '), num(integrity.blocked_chars))
              : tl("Nessun tentativo di incollare, trascinare o inserire testo automatico.")}
            {' '}{tl("Testo digitato a mano: {0} di quanto entrato nel documento.", pct(integrity.typed_share))}
          </p>
          {sealed && (
            <p className="flex flex-wrap items-center gap-2 text-xs text-[var(--text-secondary)]">
              <Fingerprint className="h-3.5 w-3.5" />
              {tl("Consegnato il {0} · codice", when(sealed.sealed_at))}
              <span className="rounded-md bg-[var(--surface-muted)] px-1.5 py-0.5 font-mono text-[var(--text-primary)]">{sealed.code}</span>
              {tl("{0} eventi", num(sealed.events))}
            </p>
          )}
        </section>

        <Section title={tl("Indicatori")}>
          <p className="text-xs text-[var(--text-secondary)]">{tl("Descrivono il processo di scrittura: non sono un voto e vanno letti insieme al testo.")}</p>
          <div className="flex flex-wrap gap-2">
            {(['fluency', 'flow', 'hesitation', 'revision', 'distraction'] as const).map((key) => (
              <span key={key} title={INDICATOR_HINT[key]}>
                <StatusPill tone="progress">
                  {INDICATOR_LABEL[key]}: {indicators[key]}
                </StatusPill>
              </span>
            ))}
          </div>
        </Section>

        <Section title={tl("Scrittura nel tempo")}>
          <Timeline report={report} />
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <Metric label={tl("Tempo di scrittura attiva")} value={duration(summary.active_writing_s)} hint={tl("Somma degli intervalli tra battute inferiori a 2 minuti")} />
            <Metric label={tl("Dal primo all'ultimo tasto")} value={duration(summary.span_s)} />
            <Metric label={tl("Sessioni di scrittura")} value={num(summary.writing_sessions)} />
            <Metric label={tl("Parole nel testo")} value={num(summary.final_words)} />
          </div>
        </Section>

        <Section title={tl("Produzione")}>
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <Metric label={tl("Velocità")} value={`${num(production.chars_per_min)} ${tl("car/min")}`} hint={tl("Circa {0} parole al minuto", num(production.words_per_min))} />
            <Metric label={tl("Intervallo tipico tra tasti")} value={`${num(production.keystroke_median_ms)} ms`} hint={tl("Mediana; il 90% sotto {0} ms", num(production.keystroke_p90_ms))} />
            <Metric label={tl("Caratteri scritti")} value={num(production.chars_typed)} />
            <Metric label={tl("Caratteri cancellati")} value={`${num(production.chars_deleted)} · ${pct(production.revision_ratio)}`} />
            <Metric label={tl("Cancellazioni ampie")} value={num(production.big_deletions)} hint={tl("Almeno 20 caratteri tolti in un colpo")} />
            <Metric label={tl("Annulla / ripeti")} value={num(production.undo_redo)} />
          </div>
        </Section>

        <Section title={tl("Fluidità ed esitazioni")}>
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <Metric label={tl("Tratti di scrittura")} value={num(fluency.bursts)} hint={tl("Sequenze senza pause di 2 secondi")} />
            <Metric label={tl("Lunghezza media di un tratto")} value={`${num(fluency.burst_mean_chars, 1)} ${tl("car")}`} hint={tl("Il più lungo: {0} caratteri", num(fluency.burst_longest_chars))} />
            <Metric label={tl("Tempo nel flusso")} value={`${duration(fluency.flow_s)} · ${pct(fluency.flow_share)}`} hint={tl("{0} tratti di almeno un minuto", fluency.flow_segments)} />
            <Metric label={tl("Pausa tipica")} value={`${num(fluency.pause_median_s, 1)} s`} />
            <Metric label={tl("Esitazioni 2–10 s")} value={num(fluency.hesitations_2_10s)} />
            <Metric label={tl("Pause 10–60 s")} value={num(fluency.pauses_10_60s)} />
            <Metric label={tl("Pause 1–2 min")} value={num(fluency.pauses_1_2min)} />
            <Metric label={tl("Interruzioni oltre 2 min")} value={num(fluency.interruptions_over_2min)} />
          </div>
        </Section>

        <Section title={tl("Attenzione")}>
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <Metric label={tl("Uscite dalla finestra")} value={num(attention.focus_losses)} hint={tl("Cambio di scheda, di finestra o di applicazione")} />
            <Metric label={tl("Ogni 10 min di scrittura")} value={num(attention.focus_losses_per_10min, 1)} />
            <Metric label={tl("Tempo fuori")} value={duration(attention.away_total_s)} />
            <Metric label={tl("Assenza più lunga")} value={duration(attention.away_longest_s)} hint={tl("Mediana: {0} s", num(attention.away_median_s, 1))} />
          </div>
        </Section>
      </div>
    </div>
  )
}
