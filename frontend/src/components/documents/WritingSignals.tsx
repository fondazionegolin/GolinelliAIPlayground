import { tl } from '@/i18n/tl'
import type { SignalKey, WritingSignal } from '@/lib/authenticatedWriting'
import { duration } from './AuthenticatedWritingReport'

/**
 * «Semafori» of authenticated writing: one small light per signal (pause, window, corrections, speed, blocked
 * attempts). Only the lights are visible; hovering or focusing one shows what it measures, the current value
 * and the thresholds. Colours come from the shared status tokens; the text always says the same thing.
 */

const LABEL: Record<SignalKey, string> = {
  pause: tl("Pausa"), focus: tl("Finestra"), corrections: tl("Correzioni"), speed: tl("Velocità"), blocked: tl("Tentativi bloccati"),
}
const RULE: Record<SignalKey, string> = {
  pause: tl("Verde sotto 30 s · giallo fino a 2 min · rosso oltre"),
  focus: tl("Verde nessun cambio negli ultimi 10 min · giallo 1–2 · rosso 3 o più, o fuori adesso"),
  corrections: tl("Quota cancellata del testo scritto negli ultimi 5 min: verde sotto 25% · giallo fino a 50% · rosso oltre"),
  speed: tl("Caratteri al minuto negli ultimi 5 min: verde da 80 · giallo da 30 · rosso sotto"),
  blocked: tl("Incolla e inserimenti automatici rifiutati: verde nessuno · giallo 1–2 · rosso 3 o più"),
}
const TONE = { green: 'done', yellow: 'attention', red: 'late', idle: 'idle' } as const
const LEVEL_TEXT = { green: tl("verde"), yellow: tl("giallo"), red: tl("rosso"), idle: tl("non valutabile") }

function describe(signal: WritingSignal): string {
  switch (signal.key) {
    case 'pause': return signal.value === null ? tl("Nessuna scrittura in corso") : tl("Ultima modifica al testo {0} fa", duration(signal.value))
    case 'focus': return signal.away_s !== undefined ? tl("Fuori dalla finestra da {0}", duration(signal.away_s)) : tl("{0} cambi di finestra negli ultimi 10 min", signal.value ?? 0)
    case 'corrections': return signal.ratio === undefined ? tl("Troppo poco testo negli ultimi 5 min") : tl("{0} correzioni, {1}% di quanto scritto cancellato", signal.value ?? 0, Math.round(signal.ratio * 100))
    case 'speed': return signal.value === null ? tl("Meno di un minuto di scrittura negli ultimi 5 min") : tl("{0} caratteri al minuto", signal.value)
    case 'blocked': return tl("{0} tentativi bloccati", signal.value ?? 0)
  }
}

export default function WritingSignals({ signals, size = 'md', align = 'right' }: { signals: WritingSignal[]; size?: 'sm' | 'md'; align?: 'left' | 'right' }) {
  const dot = size === 'sm' ? 'h-2.5 w-2.5' : 'h-3 w-3'
  return (
    <span className="inline-flex items-center gap-1" role="list" aria-label={tl("Semafori di scrittura")}>
      {signals.map((signal) => {
        const tone = TONE[signal.level]
        const text = `${LABEL[signal.key]}: ${LEVEL_TEXT[signal.level]}. ${describe(signal)}`
        return (
          <span key={signal.key} role="listitem" tabIndex={0} aria-label={text}
            className="group relative inline-flex h-5 w-5 items-center justify-center rounded-full outline-none focus-visible:shadow-[var(--ds-shadow-focus)]">
            <span className={`${dot} rounded-full transition-colors`} style={{ backgroundColor: `var(--ds-status-${tone})`, boxShadow: '0 0 0 2px var(--ds-surface-raised)' }} />
            <span className={`ds-popover pointer-events-none absolute top-full z-50 mt-2 hidden w-64 space-y-1 p-3 text-left text-xs group-hover:block group-focus-visible:block ${align === 'right' ? 'right-0' : 'left-0'}`}>
              <span className="flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
                <span className="h-2 w-2 rounded-full" style={{ backgroundColor: `var(--ds-status-${tone})` }} />
                {LABEL[signal.key]} · {LEVEL_TEXT[signal.level]}
              </span>
              <span className="block text-[var(--text-primary)]">{describe(signal)}</span>
              <span className="block text-[var(--text-secondary)]">{RULE[signal.key]}</span>
            </span>
          </span>
        )
      })}
    </span>
  )
}
