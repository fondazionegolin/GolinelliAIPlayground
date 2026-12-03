/**
 * «Tema» tasks written in Scrittura autenticata: the prompt, its word limit and the live word count.
 *
 * The limit is read from the teacher's own words in the prompt («entro 80 parole», «almeno 300 parole»,
 * «tra 200 e 300 parole»…) and stored with the task; the student sees the counter only when there is one.
 */

import { tl } from '@/i18n/tl'

export interface WordLimit { min?: number; max?: number }

export interface WritingTaskContent {
  type: 'writing'
  text: string
  word_limit?: WordLimit | null
}

const N = '(\\d{1,5})'
const WORDS = '(?:parole|parola|words?)'

/** Word limit stated in the prompt, or null. Ranges first, then upper and lower bounds, then a bare «N parole». */
export function parseWordLimit(prompt: string): WordLimit | null {
  const text = (prompt || '').toLowerCase().replace(/\s+/g, ' ')
  const range = new RegExp(`(?:tra|fra|da|between)\\s+${N}\\s+(?:e|a|and|to)\\s+${N}\\s+${WORDS}`).exec(text)
    || new RegExp(`${N}\\s*[-–]\\s*${N}\\s+${WORDS}`).exec(text)
  if (range) {
    const [a, b] = [Number(range[1]), Number(range[2])]
    return { min: Math.min(a, b), max: Math.max(a, b) }
  }
  const limit: WordLimit = {}
  const max = new RegExp(`(?:entro|massimo|max\\.?|al massimo|non più di|non oltre|fino a|(?<!non )meno di|non superare|up to|at most|no more than|within)\\s+(?:le\\s+|i\\s+|a\\s+)?${N}\\s+${WORDS}`).exec(text)
    || new RegExp(`${N}\\s+${WORDS}\\s+(?:al massimo|massimo|max)`).exec(text)
  const min = new RegExp(`(?:almeno|minimo|min\\.?|non meno di|(?<!non )più di|at least)\\s+(?:di\\s+)?${N}\\s+${WORDS}`).exec(text)
    || new RegExp(`${N}\\s+${WORDS}\\s+(?:almeno|minimo|min)`).exec(text)
  if (max) limit.max = Number(max[1])
  if (min) limit.min = Number(min[1])
  if (limit.max == null && limit.min == null) {
    const bare = new RegExp(`(?:^|[^\\d])${N}\\s+${WORDS}`).exec(text)
    if (bare) limit.max = Number(bare[1])
  }
  if (limit.min != null && limit.max != null && limit.min > limit.max) delete limit.min
  return limit.max != null || limit.min != null ? limit : null
}

/** Words as a word processor counts them: whitespace-separated runs that contain a letter or digit («l'albero» is one). */
export function countWords(text: string): number {
  let count = 0
  for (const token of (text || '').split(/\s+/)) if (/[\p{L}\p{N}]/u.test(token)) count += 1
  return count
}

export function wordLimitLabel(limit: WordLimit): string {
  if (limit.min != null && limit.max != null) return tl("tra {0} e {1} parole", limit.min, limit.max)
  if (limit.max != null) return tl("entro {0} parole", limit.max)
  return tl("almeno {0} parole", limit.min)
}

/** Where a count stands against the limit: under the minimum, fine, close to the maximum, over it. */
export function wordCountState(count: number, limit: WordLimit): 'under' | 'ok' | 'near' | 'over' {
  if (limit.max != null && count > limit.max) return 'over'
  if (limit.min != null && count < limit.min) return 'under'
  if (limit.max != null && count >= limit.max * 0.9) return 'near'
  return 'ok'
}

export function readWritingTask(contentJson: string | null | undefined, description?: string | null): { prompt: string; limit: WordLimit | null } {
  let content: Partial<WritingTaskContent> = {}
  try { content = contentJson ? JSON.parse(contentJson) : {} } catch { content = {} }
  const prompt = String(content.text || description || '').trim()
  const stored = content.word_limit
  const limit = stored && (stored.max != null || stored.min != null) ? stored : parseWordLimit(prompt)
  return { prompt, limit }
}
