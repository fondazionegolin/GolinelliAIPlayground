/**
 * «Eserciziario»: exercises checked in the page, beside the Python cells.
 *
 * Stored in the document HTML as `<div data-type="check-exercise"><pre data-part="spec">{JSON}</pre></div>`, right after
 * the callout that states the task. The JSON says what the student does and what is right; everything is checked in the
 * browser (see `CheckExerciseNode`). The same schema is taught to the generator (backend `check_exercises.py`).
 */
import { Chess } from 'chess.js'
import { fieldIssue, type AnswerField } from '@/lib/mathExpr'
import { BASE_LABEL, isLonLat, isMapBase, type LonLat, type MapDrawing } from '@/lib/geoMap'

export type Point = [number, number]

export interface AnswerSpec { kind: 'answer'; fields: AnswerField[]; hint?: string; explain?: string }
export interface ChoiceSpec { kind: 'choice'; options: string[]; correct: number[]; hint?: string; explain?: string }
export interface OrderSpec { kind: 'order'; items: string[]; hint?: string; explain?: string }

export interface BoardFigure {
  /** Named points: {"A": [0, 0]}. */
  points?: Record<string, Point>
  segments?: string[]
  polygons?: string[]
  circles?: { center: string; radius?: number; through?: string }[]
  /** Angles marked with an arc: "BAC" = the angle at A. */
  angles?: string[]
  /** Functions drawn on the plane: {"fn": "x^2", "label": "f"}. */
  functions?: { fn: string; label?: string }[]
}

export interface BoardSpec extends BoardFigure {
  kind: 'graph' | 'geometry'
  x?: [number, number]
  y?: [number, number]
  /** Graph: the student writes the function and sees it drawn; checked against this expression. */
  plot?: { answer: string; label?: string }
  /** Points the student places with a click (named or not), checked against these positions. */
  place?: { name?: string; at: Point }[]
  /** Ruler and protractor (geometry, default on). */
  tools?: boolean
  fields?: AnswerField[]
  hint?: string
  explain?: string
}

export interface CrosswordSpec {
  kind: 'crossword'
  words: { answer: string; clue: string }[]
  /** Easier grids: "first" writes the first letter of every word. */
  reveal?: 'first'
  /** Easier grids: the words are listed under the clues (alphabetical). */
  bank?: boolean
  hint?: string
  explain?: string
}
export interface ChessSpec {
  kind: 'chess'
  fen: string
  /** The solution in UCI (e2e4, e7e8q), student and opponent alternating; «a|b» accepts either at that step. */
  moves: string[]
  /** mate: any move that mates at the last step is right too. */
  goal?: 'mate' | 'best'
  hint?: string
  explain?: string
}
export interface SudokuSpec { kind: 'sudoku'; size?: 4 | 6 | 9; clues?: number; seed?: number; hint?: string; explain?: string }

/** Text with gaps: «I gatt[i] dorm[ono]» hides an ending, «Il [sole] splende» a whole word; «[a|b]» accepts either. */
export interface ClozeSpec { kind: 'cloze'; text: string; bank?: boolean; distractors?: string[]; hint?: string; explain?: string }
export interface HangmanSpec { kind: 'hangman'; word: string; clue?: string; lives?: number; hint?: string; explain?: string }

/**
 * Map exercise on the vector maps (`lib/geoMap`): «find» = click the named areas in turn, «name» = write the names of the
 * numbered areas, «place» = click where each place is (within `tolerance` km). Everything a map shows can be drawn too.
 */
export interface MapSpec extends MapDrawing {
  kind: 'map'
  mode: 'find' | 'name' | 'place'
  /** find / name: regions, provinces or countries («a|b» accepts either name when typed). */
  targets?: string[]
  /** place: the places to click, with their real position [longitude, latitude]. */
  places?: { name: string; at: LonLat }[]
  tolerance?: number
  hint?: string
  explain?: string
}

export type CheckSpec = AnswerSpec | ChoiceSpec | OrderSpec | BoardSpec | CrosswordSpec | ChessSpec | SudokuSpec | ClozeSpec | HangmanSpec | MapSpec
export type CheckKind = CheckSpec['kind']

export const KIND_LABEL: Record<CheckKind, string> = {
  answer: 'Risposta', choice: 'Scelta', order: 'Ordina', graph: 'Grafico', geometry: 'Geometria',
  crossword: 'Cruciverba', chess: 'Scacchi', sudoku: 'Sudoku', cloze: 'Completa', hangman: 'Impiccato', map: 'Mappa',
}

/** Ink of the kind label (exercise header, workbook studio chips): readable on the light grey exercise block. */
export const KIND_COLOR_HEX: Record<CheckKind, string> = {
  answer: '#1d4ed8', choice: '#6d28d9', order: '#b45309', graph: '#0369a1', geometry: '#0f766e', crossword: '#be123c',
  chess: '#334155', sudoku: '#4338ca', cloze: '#047857', hangman: '#c2410c', map: '#0e7490',
}

/* ── Cloze (fill the gaps) ─────────────────────────────────────────────────────────────────── */

export type ClozePart = { text: string } | { gap: number; answers: string[]; stem: string }

/** «gatt[i]» → the stem «gatt» stays visible before a small field for the ending. */
export function parseCloze(text: string): { parts: ClozePart[]; gaps: string[][] } {
  const parts: ClozePart[] = []
  const gaps: string[][] = []
  const pattern = /(\p{L}*)\[([^\]]+)\]/gu
  let last = 0
  for (const match of (text || '').matchAll(pattern)) {
    if (match.index! > last) parts.push({ text: text.slice(last, match.index) })
    const answers = match[2].split('|').map(a => a.trim()).filter(Boolean)
    parts.push({ gap: gaps.length, answers, stem: match[1] })
    gaps.push(answers)
    last = match.index! + match[0].length
  }
  if (last < (text || '').length) parts.push({ text: text.slice(last) })
  return { parts, gaps }
}

const foldAccents = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
const tidy = (value: string) => value.trim().replace(/\s+/g, ' ').replace(/[’]/g, "'").toLowerCase()

/** right · accents (only the accents differ) · wrong · empty */
export function checkGap(answers: string[], typed: string): 'right' | 'accents' | 'wrong' | 'empty' {
  const value = tidy(typed)
  if (!value) return 'empty'
  if (answers.some(a => tidy(a) === value)) return 'right'
  if (answers.some(a => foldAccents(tidy(a)) === foldAccents(value))) return 'accents'
  return 'wrong'
}

/* ── Hangman ───────────────────────────────────────────────────────────────────────────────── */

export const hangmanLetter = (char: string) => foldAccents(char).toUpperCase()
/** Letters still hidden (spaces, apostrophes and hyphens are shown from the start). */
export const hangmanMissing = (word: string, guessed: Set<string>) =>
  Array.from(word).filter(c => /\p{L}/u.test(c) && !guessed.has(hangmanLetter(c))).length

/** The first balanced {…} (generated JSON sometimes carries a stray bracket or a trailing comma). */
function firstObject(text: string): string {
  const start = text.indexOf('{')
  let depth = 0, quoted = false, escaped = false
  for (let i = Math.max(start, 0); i < text.length; i++) {
    const char = text[i]
    if (quoted) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') quoted = false
      continue
    }
    if (char === '"') quoted = true
    else if (char === '{') depth++
    else if (char === '}' && --depth === 0) return text.slice(start, i + 1)
  }
  return text
}

export function parseSpec(text: string): CheckSpec | null {
  for (const candidate of [text, firstObject(text), firstObject(text).replace(/,\s*([}\]])/g, '$1')]) {
    try {
      const value = JSON.parse(candidate)
      if (value && typeof value === 'object' && typeof value.kind === 'string' && value.kind in KIND_LABEL) return value as CheckSpec
    } catch { /* next candidate */ }
  }
  return null
}

/* ── Seeded randomness (same layout for every reader of the document) ───────────────────────── */

export function seededRandom(seed: number) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function hashString(text: string): number {
  let hash = 2166136261
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619)
  return hash >>> 0
}

export function shuffled<T>(items: T[], seed: number): T[] {
  const random = seededRandom(seed)
  const out = [...items]
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

/** Order exercise: a deterministic shuffle that is never already in order. */
export function orderStart(items: string[]): number[] {
  const indexes = items.map((_, i) => i)
  if (items.length < 2) return indexes
  for (let attempt = 0; attempt < 8; attempt++) {
    const out = shuffled(indexes, hashString(items.join('|')) + attempt)
    if (out.some((value, i) => value !== i)) return out
  }
  return [...indexes].reverse()
}

/* ── Crossword layout ──────────────────────────────────────────────────────────────────────── */

export const crosswordLetters = (word: string) => (word || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z]/g, '')

export interface CrosswordEntry { number: number; dir: 'across' | 'down'; row: number; col: number; answer: string; clue: string }
export interface CrosswordLayout { rows: number; cols: number; entries: CrosswordEntry[]; skipped: string[] }

type Placed = { word: string; clue: string; row: number; col: number; dir: 'across' | 'down' }

function tryLayout(words: { answer: string; clue: string }[]): Placed[] {
  const grid = new Map<string, string>()
  const key = (r: number, c: number) => `${r},${c}`
  const placed: Placed[] = []
  const fits = (word: string, row: number, col: number, dir: 'across' | 'down') => {
    const dr = dir === 'down' ? 1 : 0, dc = dir === 'across' ? 1 : 0
    if (grid.has(key(row - dr, col - dc)) || grid.has(key(row + dr * word.length, col + dc * word.length))) return -1
    let crossings = 0
    for (let i = 0; i < word.length; i++) {
      const r = row + dr * i, c = col + dc * i
      const existing = grid.get(key(r, c))
      if (existing) {
        if (existing !== word[i]) return -1
        crossings++
      } else if (grid.has(key(r + dc, c + dr)) || grid.has(key(r - dc, c - dr))) return -1
    }
    return crossings
  }
  const put = (item: Placed) => {
    const dr = item.dir === 'down' ? 1 : 0, dc = item.dir === 'across' ? 1 : 0
    for (let i = 0; i < item.word.length; i++) grid.set(key(item.row + dr * i, item.col + dc * i), item.word[i])
    placed.push(item)
  }
  words.forEach((entry, index) => {
    const word = crosswordLetters(entry.answer)
    if (word.length < 2) return
    if (index === 0 || !placed.length) { put({ word, clue: entry.clue, row: 0, col: 0, dir: 'across' }); return }
    let best: { item: Placed; score: number } | null = null
    for (const other of placed) {
      const odr = other.dir === 'down' ? 1 : 0, odc = other.dir === 'across' ? 1 : 0
      for (let i = 0; i < other.word.length; i++) {
        for (let j = 0; j < word.length; j++) {
          if (other.word[i] !== word[j]) continue
          const dir = other.dir === 'across' ? 'down' : 'across'
          const r = other.row + odr * i - (dir === 'down' ? j : 0)
          const c = other.col + odc * i - (dir === 'across' ? j : 0)
          const crossings = fits(word, r, c, dir)
          if (crossings < 1) continue
          // More crossings first, then closer to the centre: compact grids.
          const score = crossings * 100 - Math.abs(r) - Math.abs(c)
          if (!best || score > best.score) best = { item: { word, clue: entry.clue, row: r, col: c, dir }, score }
        }
      }
    }
    if (best) put(best.item)
  })
  return placed
}

export function layoutCrossword(words: { answer: string; clue: string }[]): CrosswordLayout {
  const valid = words.filter(w => crosswordLetters(w.answer).length >= 2)
  const byLength = [...valid].sort((a, b) => crosswordLetters(b.answer).length - crosswordLetters(a.answer).length)
  let best: Placed[] = []
  let bestArea = Infinity
  for (let attempt = 0; attempt < 24; attempt++) {
    const order = attempt === 0 ? byLength : [byLength[0], ...shuffled(byLength.slice(1), hashString(valid.map(w => w.answer).join()) + attempt)]
    const placed = tryLayout(order)
    const rows = placed.flatMap(p => [p.row, p.dir === 'down' ? p.row + p.word.length - 1 : p.row])
    const cols = placed.flatMap(p => [p.col, p.dir === 'across' ? p.col + p.word.length - 1 : p.col])
    const area = (Math.max(...rows) - Math.min(...rows) + 1) * (Math.max(...cols) - Math.min(...cols) + 1)
    if (placed.length > best.length || (placed.length === best.length && area < bestArea)) { best = placed; bestArea = area }
    if (best.length === valid.length && attempt >= 6) break
  }
  if (!best.length) return { rows: 0, cols: 0, entries: [], skipped: words.map(w => w.answer) }
  const minRow = Math.min(...best.map(p => p.row)), minCol = Math.min(...best.map(p => p.col))
  const moved = best.map(p => ({ ...p, row: p.row - minRow, col: p.col - minCol }))
  const rows = Math.max(...moved.map(p => p.dir === 'down' ? p.row + p.word.length : p.row + 1))
  const cols = Math.max(...moved.map(p => p.dir === 'across' ? p.col + p.word.length : p.col + 1))
  // Numbers in reading order; a cell starting two words gets one number.
  const starts = Array.from(new Set(moved.map(p => p.row * 1000 + p.col))).sort((a, b) => a - b)
  const entries = moved.map(p => ({ number: starts.indexOf(p.row * 1000 + p.col) + 1, dir: p.dir, row: p.row, col: p.col, answer: p.word, clue: p.clue }))
    .sort((a, b) => a.number - b.number)
  const placedWords = new Set(moved.map(p => p.word))
  return { rows, cols, entries, skipped: valid.filter(w => !placedWords.has(crosswordLetters(w.answer))).map(w => w.answer) }
}

/** Letter expected in each cell: "r,c" → letter. */
export function crosswordSolution(layout: CrosswordLayout): Map<string, string> {
  const cells = new Map<string, string>()
  for (const entry of layout.entries) {
    for (let i = 0; i < entry.answer.length; i++) {
      const r = entry.row + (entry.dir === 'down' ? i : 0), c = entry.col + (entry.dir === 'across' ? i : 0)
      cells.set(`${r},${c}`, entry.answer[i])
    }
  }
  return cells
}

/* ── Sudoku ────────────────────────────────────────────────────────────────────────────────── */

export const sudokuBox = (size: number): [number, number] => size === 4 ? [2, 2] : size === 6 ? [2, 3] : [3, 3]

export interface SudokuPuzzle { size: number; box: [number, number]; solution: number[][]; givens: boolean[][] }

export function makeSudoku(spec: SudokuSpec): SudokuPuzzle {
  const size = spec.size === 4 || spec.size === 6 ? spec.size : 9
  const [br, bc] = sudokuBox(size)
  const random = seededRandom(spec.seed ?? 7)
  const pick = <T,>(list: T[]) => shuffled(list, Math.floor(random() * 1e9))
  const range = (n: number) => Array.from({ length: n }, (_, i) => i)
  // A valid base grid, then permutations that keep it valid (bands, rows in a band, stacks, columns in a stack, digits).
  const rows = pick(range(size / br)).flatMap(band => pick(range(br)).map(r => band * br + r))
  const cols = pick(range(size / bc)).flatMap(stack => pick(range(bc)).map(c => stack * bc + c))
  const digits = pick(range(size).map(n => n + 1))
  const base = (r: number, c: number) => (bc * (r % br) + Math.floor(r / br) + c) % size
  const solution = rows.map(r => cols.map(c => digits[base(r, c)]))
  const total = size * size
  const clues = Math.min(total - 1, Math.max(size, spec.clues ?? (size === 4 ? 7 : size === 6 ? 16 : 34)))
  const keep = new Set(pick(range(total)).slice(0, clues))
  const givens = range(size).map(r => range(size).map(c => keep.has(r * size + c)))
  return { size, box: [br, bc], solution, givens }
}

/** Complete and valid by the rules (any valid completion of the givens is right, unique or not). */
export function sudokuErrors(puzzle: SudokuPuzzle, grid: (number | null)[][]): Set<string> {
  const { size, box: [br, bc] } = puzzle
  const wrong = new Set<string>()
  const groups: [number, number][][] = []
  for (let i = 0; i < size; i++) {
    groups.push(Array.from({ length: size }, (_, j) => [i, j]))
    groups.push(Array.from({ length: size }, (_, j) => [j, i]))
    const r0 = Math.floor(i / (size / bc)) * br, c0 = (i % (size / bc)) * bc
    groups.push(Array.from({ length: size }, (_, j) => [r0 + Math.floor(j / bc), c0 + (j % bc)]))
  }
  for (const group of groups) {
    const seen = new Map<number, string>()
    for (const [r, c] of group) {
      const value = grid[r]?.[c]
      if (!value) continue
      const other = seen.get(value)
      if (other) { wrong.add(other); wrong.add(`${r},${c}`) } else seen.set(value, `${r},${c}`)
    }
  }
  return wrong
}

/* ── Chess ─────────────────────────────────────────────────────────────────────────────────── */

export const uci = (move: { from: string; to: string; promotion?: string }) => `${move.from}${move.to}${move.promotion ?? ''}`
export const chessAlternatives = (step: string) => step.split('|').map(s => s.trim().toLowerCase()).filter(Boolean)

/** Plays the solution line; returns a problem or null. */
export function chessIssue(spec: ChessSpec): string | null {
  let game: Chess
  try {
    game = new Chess(spec.fen)
  } catch (error) {
    return `posizione FEN non valida (${error instanceof Error ? error.message : ''})`
  }
  if (!spec.moves?.length) return 'manca la soluzione'
  for (const [index, step] of spec.moves.entries()) {
    const first = chessAlternatives(step)[0]
    try {
      game.move({ from: first.slice(0, 2), to: first.slice(2, 4), promotion: first[4] || undefined })
    } catch {
      return `la mossa ${index + 1} (${first}) non è legale`
    }
  }
  if (spec.goal === 'mate' && !game.isCheckmate()) return 'la soluzione non porta allo scacco matto'
  return null
}

/* ── Checking the author's spec (shown to the teacher as «Da rivedere») ──────────────────────── */

export function specIssues(spec: CheckSpec | null): string[] {
  if (!spec) return ['il contenuto dell\'esercizio non è leggibile']
  const issues: string[] = []
  const fieldsIssues = (fields?: AnswerField[]) => (fields || []).forEach((field, i) => {
    const issue = fieldIssue(field)
    if (issue) issues.push(`campo ${i + 1}: ${issue}`)
  })
  switch (spec.kind) {
    case 'answer':
      if (!spec.fields?.length) issues.push('nessun campo di risposta')
      fieldsIssues(spec.fields)
      break
    case 'choice':
      if ((spec.options || []).length < 2) issues.push('servono almeno due opzioni')
      if (!(spec.correct || []).length || spec.correct.some(i => i < 0 || i >= (spec.options || []).length)) issues.push('risposta corretta non valida')
      break
    case 'order':
      if ((spec.items || []).length < 2) issues.push('servono almeno due elementi')
      break
    case 'graph':
    case 'geometry': {
      if (!spec.plot && !spec.place?.length && !spec.fields?.length) issues.push('niente da verificare (plot, place o fields)')
      fieldsIssues(spec.fields)
      const names = Object.keys(spec.points || {})
      const unknown = [...(spec.segments || []), ...(spec.polygons || []), ...(spec.angles || [])].flatMap(name => name.match(/[A-Z]'*/g) || []).filter(n => !names.includes(n))
      if (unknown.length) issues.push(`punti non definiti: ${Array.from(new Set(unknown)).join(', ')}`)
      if (spec.plot) { const issue = fieldIssue({ answer: spec.plot.answer, type: 'expression' }); if (issue) issues.push(`funzione: ${issue}`) }
      break
    }
    case 'crossword': {
      if ((spec.words || []).length < 3) issues.push('servono almeno tre parole')
      const layout = layoutCrossword(spec.words || [])
      if (layout.skipped.length) issues.push(`parole che non si incrociano: ${layout.skipped.join(', ')}`)
      break
    }
    case 'chess': {
      const issue = chessIssue(spec)
      if (issue) issues.push(issue)
      break
    }
    case 'sudoku':
      break
    case 'cloze': {
      const { gaps } = parseCloze(spec.text || '')
      if (!gaps.length) issues.push('nessuna parte da completare: racchiudila tra [ ]')
      if (gaps.some(answers => !answers.length)) issues.push('una parentesi [ ] è vuota')
      break
    }
    case 'hangman':
      if (Array.from(spec.word || '').filter(c => /\p{L}/u.test(c)).length < 3) issues.push('la parola deve avere almeno tre lettere')
      break
    case 'map':
      // Names the map does not know are found by the map itself (its data loads lazily).
      if (!isMapBase(spec.base)) issues.push(`mappa di base sconosciuta (usa ${Object.keys(BASE_LABEL).join(', ')})`)
      if (!['find', 'name', 'place'].includes(spec.mode)) issues.push('modalità non valida (find, name o place)')
      if (spec.mode === 'place') {
        if (!spec.places?.length) issues.push('nessun luogo da collocare')
        if ((spec.places || []).some(place => !place?.name || !isLonLat(place.at))) issues.push('ogni luogo vuole nome e coordinate [longitudine, latitudine]')
      } else if (!spec.targets?.length) {
        issues.push('nessuna area da trovare o nominare')
      }
      break
  }
  return issues
}

/* ── New exercises from Inserisci (complete, real examples the teacher adapts) ──────────────── */

const block = (spec: CheckSpec) => `<div data-type="check-exercise"><pre data-part="spec">${JSON.stringify(spec, null, 1).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</pre></div>`
const task = (title: string, text: string) => `<div data-callout="exercise"><p><strong>${title}</strong></p><p>${text}</p></div>`

export const CHECK_TEMPLATES: Record<CheckKind, { label: string; hint: string; html: string }> = {
  answer: {
    label: 'Risposta o equazione', hint: 'Numeri, espressioni, soluzioni',
    html: task('Esercizio · Equazione di secondo grado', 'Risolvi x² − 5x + 6 = 0 e scrivi le soluzioni separate da punto e virgola.')
      + block({ kind: 'answer', fields: [{ label: 'x =', answer: '2; 3', type: 'equation', equation: 'x^2 - 5x + 6 = 0' }], hint: 'Cerca due numeri con somma 5 e prodotto 6.' }),
  },
  graph: {
    label: 'Grafico', hint: 'Disegna una funzione o segna punti',
    html: task('Esercizio · La retta', 'Scrivi l\'equazione della retta che passa per (0; 1) e ha coefficiente angolare 2: la vedrai disegnata sul piano.')
      + block({ kind: 'graph', x: [-5, 5], y: [-5, 5], plot: { answer: '2x + 1', label: 'y' }, hint: 'y = m·x + q: m è la pendenza, q dove la retta taglia l\'asse y.' }),
  },
  geometry: {
    label: 'Geometria', hint: 'Figura, righello e goniometro',
    html: task('Esercizio · Il triangolo rettangolo', 'Nel triangolo ABC misura i lati con il righello, poi calcola perimetro e area.')
      + block({ kind: 'geometry', points: { A: [0, 0], B: [4, 0], C: [0, 3] }, polygons: ['ABC'], angles: ['BAC'],
        fields: [{ label: 'Perimetro', answer: '12', unit: 'cm', from: '4 + 3 + 5' }, { label: 'Area', answer: '6', unit: 'cm²', from: '4 * 3 / 2' }] }),
  },
  choice: {
    label: 'Scelta multipla', hint: 'Una o più risposte giuste',
    html: task('Esercizio · Logica', 'Se tutti i gatti sono felini e Fufi è un gatto, quale affermazione è certamente vera?')
      + block({ kind: 'choice', options: ['Fufi è un felino', 'Tutti i felini sono gatti', 'Fufi non è un felino'], correct: [0], explain: 'È un sillogismo: dalle due premesse segue solo la prima.' }),
  },
  order: {
    label: 'Ordina', hint: 'Metti in sequenza',
    html: task('Esercizio · In ordine crescente', 'Trascina i numeri dal più piccolo al più grande.')
      + block({ kind: 'order', items: ['−2', '1/3', '0,5', '√2', '3/2'] }),
  },
  crossword: {
    label: 'Cruciverba', hint: 'Generato dalle parole e definizioni',
    html: task('Esercizio · Cruciverba della geometria', 'Completa il cruciverba: clicca una casella e scrivi.')
      + block({ kind: 'crossword', words: [
        { answer: 'triangolo', clue: 'Poligono con tre lati' }, { answer: 'raggio', clue: 'Va dal centro alla circonferenza' },
        { answer: 'angolo', clue: 'Si misura in gradi' }, { answer: 'area', clue: 'Misura della superficie' },
        { answer: 'retta', clue: 'Linea senza inizio né fine' },
      ], reveal: 'first' }),
  },
  chess: {
    label: 'Scacchi', hint: 'Posizione e mossa da trovare',
    html: task('Esercizio · Matto in una', 'Muove il bianco: trova la mossa che dà scacco matto.')
      + block({ kind: 'chess', fen: '6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1', moves: ['a1a8'], goal: 'mate', hint: 'Il re nero è chiuso dai suoi pedoni.' }),
  },
  cloze: {
    label: 'Completa le parole', hint: 'Desinenze o parole mancanti',
    html: task('Esercizio · Completa', 'Completa le desinenze dei verbi e inserisci le parole mancanti.')
      + block({ kind: 'cloze', text: 'Ieri i ragazzi gioc[avano] in cortile mentre il [sole] tramont[ava]. La maestra li chiam[ò] per tornare in [classe|aula].' }),
  },
  hangman: {
    label: 'Impiccato', hint: 'Indovina la parola lettera per lettera',
    html: task('Esercizio · Indovina la parola', 'Scegli le lettere una alla volta: hai sei errori a disposizione.')
      + block({ kind: 'hangman', word: 'fotosintesi', clue: 'Processo con cui le piante producono zuccheri grazie alla luce' }),
  },
  map: {
    label: 'Mappa', hint: 'Trova regioni e paesi, colloca città',
    html: task('Esercizio · Le regioni del Nord', 'Trova sulla carta le regioni indicate: clicca ognuna quando te la chiede.')
      + block({ kind: 'map', base: 'italy', mode: 'find', targets: ['Lombardia', 'Veneto', 'Piemonte', 'Emilia-Romagna'], hint: 'Il Po attraversa tutte e quattro.' }),
  },
  sudoku: {
    label: 'Sudoku', hint: '4×4, 6×6 o 9×9',
    html: task('Esercizio · Sudoku 6×6', 'Ogni riga, colonna e riquadro contiene i numeri da 1 a 6 una sola volta.')
      + block({ kind: 'sudoku', size: 6, seed: 42 }),
  },
}

/** New «Eserciziario»: a short explanation with a worked example, then checked exercises. */
export const WORKBOOK_TEMPLATE = `<h1>Eserciziario · Equazioni</h1>
<p>Leggi la spiegazione, poi rispondi negli esercizi: <strong>Verifica</strong> ti dice subito se è giusto.</p>
<h2>Capitolo 1 · Equazioni di primo grado</h2>
<p>Un'equazione si risolve trasformandola in equazioni equivalenti: si può aggiungere o sottrarre lo stesso numero ai due membri, o moltiplicarli e dividerli per lo stesso numero diverso da zero.</p>
<div data-callout="example"><p><strong>Esempio svolto</strong></p><p>3x + 4 = 10 → 3x = 6 → x = 2.</p></div>
${task('Esercizio 1 · Primo grado', 'Risolvi 5x − 3 = 2x + 9.')}
${block({ kind: 'answer', fields: [{ label: 'x =', answer: '4', type: 'number', equation: '5x - 3 = 2x + 9' }], hint: 'Porta i termini con la x a sinistra e i numeri a destra.' })}
${task('Esercizio 2 · Il grafico', 'Scrivi la retta y = 2x − 3 e osserva dove taglia l\'asse x.')}
${block({ kind: 'graph', x: [-5, 5], y: [-6, 6], plot: { answer: '2x - 3', label: 'y' }, fields: [{ label: 'Taglia l\'asse x in x =', answer: '3/2', type: 'number', equation: '2x - 3 = 0' }] })}
<p></p>`

/** What the teacher sees under «Soluzione». */
export function describeSolution(spec: CheckSpec): string[] {
  switch (spec.kind) {
    case 'answer': return spec.fields.map(f => `${f.label ? `${f.label} ` : ''}${f.answer}${f.unit ? ` ${f.unit}` : ''}`)
    case 'choice': return spec.correct.map(i => spec.options[i]).filter(Boolean)
    case 'order': return [spec.items.join(' → ')]
    case 'graph':
    case 'geometry': return [
      ...(spec.plot ? [`${spec.plot.label || 'y'} = ${spec.plot.answer}`] : []),
      ...(spec.place || []).map(p => `${p.name ? `${p.name} ` : ''}(${p.at[0]}; ${p.at[1]})`),
      ...(spec.fields || []).map(f => `${f.label ? `${f.label} ` : ''}${f.answer}${f.unit ? ` ${f.unit}` : ''}`),
    ]
    case 'crossword': return [spec.words.map(w => crosswordLetters(w.answer)).join(', ')]
    case 'chess': {
      // In algebraic notation (Txa8#), as in chess books.
      try {
        const game = new Chess(spec.fen)
        return [spec.moves.map(step => { const m = chessAlternatives(step)[0]; return game.move({ from: m.slice(0, 2), to: m.slice(2, 4), promotion: m[4] || undefined }).san }).join(' ')]
      } catch {
        return [spec.moves.join(' ')]
      }
    }
    case 'sudoku': return ['Qualsiasi completamento che rispetti le regole']
    case 'cloze': return [parseCloze(spec.text).gaps.map(answers => answers.join(' / ')).join(', ')]
    case 'hangman': return [spec.word]
    case 'map': return spec.mode === 'place'
      ? [(spec.places || []).map(place => `${place.name} (${place.at?.[1]?.toFixed?.(2)}° N, ${place.at?.[0]?.toFixed?.(2)}° E)`).join(', ')]
      : [(spec.targets || []).map((name, i) => (spec.mode === 'name' ? `${i + 1}. ${name.split('|')[0]}` : name.split('|')[0])).join(', ')]
  }
}
