/**
 * Small math engine for the checked exercises of a workbook (Eserciziario).
 *
 * Parses what a student types the way it is written on paper — «2x^2 - 3x + 1», «3/4», «0,75», «√2», «x = 3 o x = -1»,
 * «(a+b)(a-b)» — evaluates it, renders it as LaTeX for the live preview, and decides whether two answers are the same
 * (numbers within a tolerance, expressions by sampling, equations as sets of solutions).
 */

export type MathNode =
  | { t: 'num'; v: number; raw: string }
  | { t: 'var'; n: string }
  | { t: 'op'; op: '+' | '-' | '*' | '/' | '^'; a: MathNode; b: MathNode; implicit?: boolean }
  | { t: 'neg'; a: MathNode }
  | { t: 'fn'; n: string; a: MathNode }
  | { t: 'grp'; a: MathNode }

const FUNCTIONS: Record<string, string> = {
  sqrt: 'sqrt', radice: 'sqrt', rad: 'sqrt', '√': 'sqrt',
  sin: 'sin', sen: 'sin', cos: 'cos', tan: 'tan', tg: 'tan',
  arcsin: 'asin', asin: 'asin', arcsen: 'asin', arccos: 'acos', acos: 'acos', arctan: 'atan', atan: 'atan', arctg: 'atan',
  log: 'log', ln: 'ln', exp: 'exp', abs: 'abs',
}
const CONSTANTS: Record<string, number> = { pi: Math.PI, 'π': Math.PI, e: Math.E }

type Token = { k: 'num'; v: string } | { k: 'id'; v: string } | { k: 'op'; v: string }

/** Unicode and Italian conventions → plain ASCII math. `decimalComma`: «0,75» is 0.75. */
export function normalizeMathInput(raw: string, decimalComma = true): string {
  let s = (raw || '').trim()
    .replace(/[−–—]/g, '-').replace(/[·×⋅∙]/g, '*').replace(/[÷:]/g, '/')
    .replace(/²/g, '^2').replace(/³/g, '^3').replace(/⁴/g, '^4')
    .replace(/\*\*/g, '^').replace(/π/g, 'pi')
  if (decimalComma) s = s.replace(/(\d),(?=\d)/g, '$1.')
  return s
}

function tokenize(source: string): Token[] {
  const tokens: Token[] = []
  let i = 0
  while (i < source.length) {
    const c = source[i]
    if (/\s/.test(c)) { i++; continue }
    const number = /^(\d+\.?\d*|\.\d+)(e[+-]?\d+)?/i.exec(source.slice(i))
    if (/[\d.]/.test(c) && number) {
      // «2e» is 2·e, not an exponent without digits: the regex only takes «e» followed by digits.
      tokens.push({ k: 'num', v: number[0] }); i += number[0].length; continue
    }
    if (/[a-zA-Zα-ωΑ-Ω√]/.test(c)) {
      if (c === '√') { tokens.push({ k: 'id', v: '√' }); i++; continue }
      let j = i
      while (j < source.length && /[a-zA-Zα-ωΑ-Ω]/.test(source[j])) j++
      tokens.push({ k: 'id', v: source.slice(i, j) }); i = j; continue
    }
    if ('+-*/^()[]{}|'.includes(c)) { tokens.push({ k: 'op', v: c === '[' || c === '{' ? '(' : c === ']' || c === '}' ? ')' : c }); i++; continue }
    throw new Error(`Carattere non riconosciuto: «${c}»`)
  }
  return tokens
}

/** A run of letters that is not a function or constant is a product of one-letter variables («xy» = x·y). */
function splitIdentifier(word: string): string[] {
  const lower = word.toLowerCase()
  if (FUNCTIONS[lower] || CONSTANTS[lower] !== undefined) return [lower]
  // A known function or constant may be glued at the end: «2xsin(x)», «2pi».
  for (const name of [...Object.keys(FUNCTIONS), ...Object.keys(CONSTANTS)].sort((a, b) => b.length - a.length)) {
    if (name.length > 1 && lower.endsWith(name) && lower.length > name.length) return [...splitIdentifier(word.slice(0, -name.length)), name]
  }
  return word.split('')
}

export function parseMath(raw: string, decimalComma = true): MathNode {
  const tokens: Token[] = []
  for (const token of tokenize(normalizeMathInput(raw, decimalComma))) {
    if (token.k === 'id') splitIdentifier(token.v).forEach(v => tokens.push({ k: 'id', v }))
    else tokens.push(token)
  }
  if (!tokens.length) throw new Error('Scrivi una risposta')
  let pos = 0
  const peek = () => tokens[pos]
  const isOp = (v: string) => peek()?.k === 'op' && peek()!.v === v
  const startsPrimary = () => {
    const token = peek()
    return Boolean(token && (token.k === 'num' || token.k === 'id' || (token.k === 'op' && token.v === '(')))
  }

  const sum = (): MathNode => {
    let node = product()
    while (isOp('+') || isOp('-')) {
      const op = tokens[pos++].v as '+' | '-'
      node = { t: 'op', op, a: node, b: product() }
    }
    return node
  }
  const product = (): MathNode => {
    let node = unary()
    for (;;) {
      if (isOp('*') || isOp('/')) {
        const op = tokens[pos++].v as '*' | '/'
        node = { t: 'op', op, a: node, b: unary() }
      } else if (startsPrimary()) {
        node = { t: 'op', op: '*', a: node, b: power(), implicit: true }
      } else return node
    }
  }
  const unary = (): MathNode => {
    if (isOp('-')) { pos++; return { t: 'neg', a: unary() } }
    if (isOp('+')) { pos++; return unary() }
    return power()
  }
  const power = (): MathNode => {
    const base = primary()
    if (isOp('^')) { pos++; return { t: 'op', op: '^', a: base, b: unary() } }
    return base
  }
  const primary = (): MathNode => {
    const token = tokens[pos++]
    if (!token) throw new Error('Espressione incompleta')
    if (token.k === 'num') return { t: 'num', v: Number(token.v), raw: token.v }
    if (token.k === 'id') {
      const fn = FUNCTIONS[token.v]
      if (fn) {
        // sqrt x, sqrt(x), √2: the argument is the next primary (√x^2 reads as (√x)^2).
        const arg = primary()
        return { t: 'fn', n: fn, a: arg.t === 'grp' ? arg.a : arg }
      }
      if (CONSTANTS[token.v] !== undefined) return { t: 'var', n: token.v }
      return { t: 'var', n: token.v }
    }
    if (token.v === '(') {
      const inner = sum()
      if (!isOp(')')) throw new Error('Manca una parentesi chiusa')
      pos++
      return { t: 'grp', a: inner }
    }
    if (token.v === '|') {
      const inner = sum()
      if (!isOp('|')) throw new Error('Manca la barra del valore assoluto')
      pos++
      return { t: 'fn', n: 'abs', a: inner }
    }
    throw new Error(`Simbolo fuori posto: «${token.v}»`)
  }

  const tree = sum()
  if (pos < tokens.length) throw new Error(`Simbolo fuori posto: «${tokens[pos].v}»`)
  return tree
}

export function variablesOf(node: MathNode, out = new Set<string>()): Set<string> {
  if (node.t === 'var' && CONSTANTS[node.n] === undefined) out.add(node.n)
  if (node.t === 'op') { variablesOf(node.a, out); variablesOf(node.b, out) }
  if (node.t === 'neg' || node.t === 'fn' || node.t === 'grp') variablesOf(node.a, out)
  return out
}

export function evaluate(node: MathNode, vars: Record<string, number> = {}): number {
  switch (node.t) {
    case 'num': return node.v
    case 'var': return CONSTANTS[node.n] ?? vars[node.n] ?? NaN
    case 'grp': return evaluate(node.a, vars)
    case 'neg': return -evaluate(node.a, vars)
    case 'fn': {
      const x = evaluate(node.a, vars)
      switch (node.n) {
        case 'sqrt': return x < 0 ? NaN : Math.sqrt(x)
        case 'log': return Math.log10(x)
        case 'ln': return Math.log(x)
        case 'abs': return Math.abs(x)
        default: return (Math as unknown as Record<string, (v: number) => number>)[node.n]?.(x) ?? NaN
      }
    }
    case 'op': {
      const a = evaluate(node.a, vars), b = evaluate(node.b, vars)
      switch (node.op) {
        case '+': return a + b
        case '-': return a - b
        case '*': return a * b
        case '/': return a / b
        case '^': {
          // Odd roots of negatives: (-8)^(1/3) = -2, as on paper.
          if (a < 0 && !Number.isInteger(b)) {
            const inverse = 1 / b
            if (Number.isInteger(Math.round(inverse * 1e9) / 1e9) && Math.round(inverse) % 2 !== 0) return -Math.pow(-a, b)
          }
          return Math.pow(a, b)
        }
      }
    }
  }
  return NaN
}

/** A compilable function of one variable, for plotting. Returns null when the text is not a valid expression. */
export function compileFunction(raw: string, variable = 'x'): ((x: number) => number) | null {
  try {
    const tree = parseMath(raw.replace(/^\s*(?:[fgh]\s*\(\s*x\s*\)|y)\s*=/i, ''))
    return (x: number) => evaluate(tree, { [variable]: x })
  } catch {
    return null
  }
}

/* ── LaTeX preview ─────────────────────────────────────────────────────────────────────────────── */

const formatNumber = (raw: string) => raw.replace('.', '{,}')
const PRECEDENCE: Record<string, number> = { '+': 1, '-': 1, '*': 2, '/': 2, '^': 4 }
const precedence = (node: MathNode): number => node.t === 'op' ? PRECEDENCE[node.op] : node.t === 'neg' ? 1.5 : 5

export function toTex(node: MathNode): string {
  const wrap = (child: MathNode, min: number) => precedence(child) < min ? `\\left(${toTex(child)}\\right)` : toTex(child)
  switch (node.t) {
    case 'num': return formatNumber(node.raw)
    case 'var': return node.n === 'pi' ? '\\pi' : node.n
    case 'grp': return `\\left(${toTex(node.a)}\\right)`
    case 'neg': return `-${wrap(node.a, 2)}`
    case 'fn':
      if (node.n === 'sqrt') return `\\sqrt{${toTex(node.a)}}`
      if (node.n === 'abs') return `\\left|${toTex(node.a)}\\right|`
      return `\\${['sin', 'cos', 'tan', 'log', 'ln', 'exp'].includes(node.n) ? node.n : `operatorname{${node.n}}`}\\left(${toTex(node.a)}\\right)`
    case 'op':
      if (node.op === '/') return `\\frac{${toTex(node.a.t === 'grp' ? node.a.a : node.a)}}{${toTex(node.b.t === 'grp' ? node.b.a : node.b)}}`
      if (node.op === '^') return `{${wrap(node.a, 5)}}^{${toTex(node.b.t === 'grp' ? node.b.a : node.b)}}`
      if (node.op === '*') {
        const left = wrap(node.a, 2), right = wrap(node.b, 2.5)
        const needsDot = !node.implicit || /^(?:\d|{\d)/.test(right)
        return `${left}${needsDot ? ' \\cdot ' : ' '}${right}`
      }
      return `${toTex(node.a)} ${node.op} ${node.op === '-' ? wrap(node.b, 2) : toTex(node.b)}`
  }
}

/** LaTeX of what the student typed, for the preview under the field (null while it does not parse). */
export function inputToTex(raw: string): string | null {
  const text = (raw || '').trim()
  if (!text) return null
  try {
    const parts = splitEquationSides(text)
    return parts.map(part => part.trim() ? toTex(parseMath(part)) : '').join(' = ')
  } catch {
    return null
  }
}

const splitEquationSides = (text: string) => text.split('=')

/* ── Comparing answers ─────────────────────────────────────────────────────────────────────────── */

const close = (a: number, b: number, tolerance?: number) =>
  Math.abs(a - b) <= (tolerance ?? 1e-6 * Math.max(1, Math.abs(a), Math.abs(b)))

function mulberry(seed: number) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Same function? Compared at many random points (where both are defined). `range` limits the sampled values. */
export function sameFunction(a: MathNode, b: MathNode, range: [number, number] = [-3, 3]): boolean {
  const names = Array.from(new Set([...variablesOf(a), ...variablesOf(b)]))
  const random = mulberry(1234)
  let compared = 0
  for (let attempt = 0; attempt < 60 && compared < 12; attempt++) {
    const vars: Record<string, number> = {}
    names.forEach(name => { vars[name] = range[0] + random() * (range[1] - range[0]) })
    const x = evaluate(a, vars), y = evaluate(b, vars)
    const xBad = !Number.isFinite(x), yBad = !Number.isFinite(y)
    if (xBad && yBad) continue
    if (xBad !== yBad) {
      // Defined for one and not the other: only a real difference far from huge values.
      if (Math.abs(xBad ? y : x) < 1e6) return false
      continue
    }
    if (!close(x, y, 1e-7 * Math.max(1, Math.abs(x), Math.abs(y)))) return false
    compared++
  }
  return compared >= 3 || (names.length === 0 && compared >= 1)
}

function countNodes(node: MathNode): number {
  if (node.t === 'op') return 1 + countNodes(node.a) + countNodes(node.b)
  if (node.t === 'neg' || node.t === 'fn') return 1 + countNodes(node.a)
  if (node.t === 'grp') return countNodes(node.a)
  return 1
}

const unwrap = (node: MathNode): MathNode => node.t === 'grp' || node.t === 'neg' ? unwrap(node.a) : node
const isSum = (node: MathNode) => { const inner = unwrap(node); return inner.t === 'op' && (inner.op === '+' || inner.op === '-') }
const hasVariables = (node: MathNode) => variablesOf(node).size > 0

/** Products or powers of a sum with letters («(x+1)(x-1)», «(a+b)^2») are not expanded. */
function isExpanded(node: MathNode): boolean {
  if (node.t === 'op') {
    if ((node.op === '*' || node.op === '^') && [node.a, ...(node.op === '*' ? [node.b] : [])].some(side => isSum(side) && hasVariables(side))) return false
    return isExpanded(node.a) && isExpanded(node.b)
  }
  if (node.t === 'neg' || node.t === 'grp') return isExpanded(node.a)
  return true
}

/** Factored: a product or a power at the top (a common factor, a square…), not a sum. */
const isFactored = (node: MathNode) => !isSum(node)

const gcd = (a: number, b: number): number => b ? gcd(b, a % b) : Math.abs(a)

function isReducedFraction(node: MathNode): boolean {
  const inner = unwrap(node)
  if (inner.t === 'op' && inner.op === '/' && unwrap(inner.a).t === 'num' && unwrap(inner.b).t === 'num') {
    const p = evaluate(inner.a), q = evaluate(inner.b)
    return Number.isInteger(p) && Number.isInteger(q) && gcd(p, q) === 1 && Math.abs(q) !== 1
  }
  return true
}

export type AnswerType = 'number' | 'expression' | 'equation' | 'text'
export type AnswerForm = 'expanded' | 'factored' | 'simplified'

export interface AnswerField {
  label?: string
  answer: string
  type?: AnswerType
  /** number: accepted absolute error (e.g. 0.01 when rounding to the hundredth). */
  tolerance?: number
  form?: AnswerForm
  /** Unit shown after the field («cm²»). */
  unit?: string
  /** Self-check of the key (equation answers): the expected solutions must satisfy these equations («x^2-5x+6=0; …»). */
  equation?: string
  /** Self-check of the key (number/expression): the expected answer must equal this («(x+1)^2», «3/4 + 1/2»). */
  from?: string
}

export interface FieldCheck { ok: boolean; message?: string }

/** «2; -3», «x = 2 o x = -3», «x=1, y=2» → items. Commas between digits are decimal commas. */
export function splitSolutions(raw: string): string[] {
  return (raw || '')
    .replace(/(\d),(?=\d)/g, '$1.')
    .split(/;|,|\s+o\s+|\s+or\s+|\s+e\s+|\s+and\s+|∨|\bvel\b/i)
    .map(part => part.trim())
    .filter(Boolean)
}

const NO_SOLUTION = /^(?:nessun[ao]?(?:\s+soluzion[ei])?|impossibile|∅|\{\s*\}|vuoto|no solution|none)$/i
const ALL_REALS = /^(?:r|ℝ|indeterminat[ao]|infinite(?:\s+soluzioni)?|ogni\s+(?:x|numero)|per ogni x|all reals?)$/i

type SolutionSet = { kind: 'none' } | { kind: 'all' } | { kind: 'values'; values: { name: string; value: number }[] }

function solutionSet(raw: string): SolutionSet {
  const text = (raw || '').trim()
  if (NO_SOLUTION.test(text)) return { kind: 'none' }
  if (ALL_REALS.test(text)) return { kind: 'all' }
  const values = splitSolutions(text).map(part => {
    const sides = part.split('=')
    const name = sides.length > 1 ? sides[0].trim().toLowerCase() : ''
    const value = evaluate(parseMath(sides[sides.length - 1], false))
    if (!Number.isFinite(value)) throw new Error(`«${part}» non è un numero`)
    return { name, value }
  })
  return { kind: 'values', values }
}

function sameSolutions(expected: SolutionSet, given: SolutionSet, tolerance?: number): boolean {
  if (expected.kind !== 'values' || given.kind !== 'values') return expected.kind === given.kind
  const named = expected.values.some(item => item.name) && given.values.every(item => item.name)
  const left = [...given.values]
  if (left.length !== expected.values.length) {
    // Duplicate roots written once («x = 2» for a double root) are fine.
    const unique = (list: { name: string; value: number }[]) => list.filter((item, index) => list.findIndex(other => other.name === item.name && close(other.value, item.value, tolerance)) === index)
    if (unique(left).length !== unique(expected.values).length) return false
    return unique(expected.values).every(item => unique(left).some(other => (!named || other.name === item.name) && close(other.value, item.value, tolerance)))
  }
  return expected.values.every(item => {
    const index = left.findIndex(other => (!named || !item.name || other.name === item.name) && close(other.value, item.value, tolerance))
    if (index < 0) return false
    left.splice(index, 1)
    return true
  })
}

export function plainText(raw: string): string {
  return (raw || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[’']/g, "'")
    .replace(/[^\p{L}\p{N}'+\-*/^=.,]+/gu, ' ').trim().replace(/\s+/g, ' ').replace(/[.]$/, '')
}

/** The type a field is checked as, when the author did not say. */
export function inferAnswerType(field: AnswerField): AnswerType {
  if (field.type) return field.type
  const answer = field.answer || ''
  if (/[=;]|\bo\b/.test(answer) || NO_SOLUTION.test(answer.trim()) || ALL_REALS.test(answer.trim())) return 'equation'
  try {
    const tree = parseMath(answer)
    return variablesOf(tree).size ? 'expression' : 'number'
  } catch {
    return 'text'
  }
}

export function checkField(field: AnswerField, input: string): FieldCheck {
  const type = inferAnswerType(field)
  const given = (input || '').trim()
  if (!given) return { ok: false, message: 'Manca la risposta' }
  try {
    if (type === 'text') {
      const accepted = field.answer.split('|').map(plainText)
      return { ok: accepted.includes(plainText(given)) }
    }
    if (type === 'equation') {
      return { ok: sameSolutions(solutionSet(field.answer), solutionSet(given), field.tolerance) }
    }
    const expectedTree = parseMath(field.answer.replace(/^\s*[a-z]\s*=/i, ''))
    const givenTree = parseMath(given.replace(/^\s*[a-z]\s*=(?!=)/i, ''))
    if (type === 'number') {
      if (variablesOf(givenTree).size) return { ok: false, message: 'Serve un numero, senza lettere' }
      const ok = close(evaluate(expectedTree), evaluate(givenTree), field.tolerance)
      if (ok && field.form === 'simplified' && !isReducedFraction(givenTree)) return { ok: false, message: 'Giusto, ma riduci la frazione ai minimi termini' }
      return { ok }
    }
    if (!sameFunction(expectedTree, givenTree)) return { ok: false }
    if (field.form === 'expanded' && !isExpanded(givenTree)) return { ok: false, message: 'Equivalente, ma va scritta svolgendo i prodotti' }
    if (field.form === 'factored' && !isFactored(givenTree)) return { ok: false, message: 'Equivalente, ma va scritta come prodotto di fattori' }
    if (field.form === 'simplified' && countNodes(givenTree) > countNodes(expectedTree) + 2) return { ok: false, message: 'Equivalente, ma si può semplificare ancora' }
    return { ok: true }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : 'Non riesco a leggere la risposta' }
  }
}

/** Does every expected solution satisfy the equations? */
function solvesEquations(field: AnswerField): boolean {
  const set = solutionSet(field.answer)
  if (set.kind !== 'values') return true
  const equations = (field.equation || '').split(';').map(eq => eq.split('=')).filter(sides => sides.length === 2)
    .map(([left, right]) => ({ left: parseMath(left), right: parseMath(right) }))
  if (!equations.length) return true
  const names = Array.from(new Set(equations.flatMap(eq => [...variablesOf(eq.left), ...variablesOf(eq.right)])))
  const named = set.values.every(item => item.name)
  const assignments: Record<string, number>[] = named
    ? [Object.fromEntries(set.values.map(item => [item.name, item.value]))]
    : set.values.map(item => ({ [names[0] ?? 'x']: item.value }))
  return assignments.every(vars => equations.every(eq => {
    const left = evaluate(eq.left, vars), right = evaluate(eq.right, vars)
    return Number.isFinite(left) && Number.isFinite(right) && Math.abs(left - right) <= 1e-6 * Math.max(1, Math.abs(left), Math.abs(right))
  }))
}

/** The field's own answer must read back as correct, and agree with its self-check (catches wrong generated keys). */
export function fieldIssue(field: AnswerField): string | null {
  if (!String(field.answer ?? '').trim()) return 'risposta mancante'
  const result = checkField(field, field.answer)
  if (!result.ok) return `la risposta «${field.answer}» non è leggibile${result.message ? ` (${result.message})` : ''}`
  try {
    if (field.equation && !solvesEquations(field)) return `«${field.answer}» non risolve ${field.equation}`
    if (field.from) {
      const type = inferAnswerType(field)
      const same = type === 'number'
        ? close(evaluate(parseMath(field.from)), evaluate(parseMath(field.answer.replace(/^\s*[a-z]\s*=/i, ''))))
        : sameFunction(parseMath(field.from), parseMath(field.answer))
      if (!same) return `«${field.answer}» non è uguale a ${field.from}`
    }
  } catch (error) {
    return `controllo non leggibile (${error instanceof Error ? error.message : ''})`
  }
  return null
}
