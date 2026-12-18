import { describe, expect, it } from 'vitest'
import { checkField, fieldIssue, inputToTex, parseMath, evaluate, sameFunction } from './mathExpr'
import { CHECK_TEMPLATES, crosswordSolution, describeSolution, layoutCrossword, makeSudoku, orderStart, parseSpec, specIssues, sudokuErrors, type CheckSpec } from './checkExercise'

describe('math input', () => {
  it('reads paper notation', () => {
    expect(evaluate(parseMath('2x^2 - 3x + 1'), { x: 2 })).toBe(3)
    expect(evaluate(parseMath('0,75'))).toBe(0.75)
    expect(evaluate(parseMath('√16 + 3·2'))).toBe(10)
    expect(evaluate(parseMath('-2^2'))).toBe(-4)
    expect(evaluate(parseMath('(a+b)(a-b)'), { a: 3, b: 1 })).toBe(8)
    expect(evaluate(parseMath('2pi'))).toBeCloseTo(2 * Math.PI)
    expect(evaluate(parseMath('|x-5|'), { x: 2 })).toBe(3)
    expect(evaluate(parseMath('x²'), { x: 3 })).toBe(9)
    expect(evaluate(parseMath('6:3'))).toBe(2)
  })
  it('renders a preview', () => {
    expect(inputToTex('3/4')).toBe('\\frac{3}{4}')
    expect(inputToTex('2x^2')).toBe('2 {x}^{2}')
    expect(inputToTex('x = 2')).toBe('x = 2')
    expect(inputToTex('2+')).toBeNull()
  })
  it('compares expressions', () => {
    expect(sameFunction(parseMath('(x+1)^2'), parseMath('x^2+2x+1'))).toBe(true)
    expect(sameFunction(parseMath('(x+1)^2'), parseMath('x^2+1'))).toBe(false)
  })
})

describe('answer fields', () => {
  it('numbers', () => {
    expect(checkField({ answer: '3/4' }, '0,75').ok).toBe(true)
    expect(checkField({ answer: '3/4' }, '0.7').ok).toBe(false)
    expect(checkField({ answer: '1.41', tolerance: 0.01 }, '√2').ok).toBe(true)
    expect(checkField({ answer: '3/4', form: 'simplified' }, '6/8').ok).toBe(false)
    expect(checkField({ answer: '4', type: 'number' }, 'x = 4').ok).toBe(true)
  })
  it('expressions and forms', () => {
    expect(checkField({ answer: 'x^2 - 1', form: 'factored' }, '(x+1)(x-1)').ok).toBe(true)
    expect(checkField({ answer: 'x^2 - 1', form: 'factored' }, 'x^2-1').ok).toBe(false)
    expect(checkField({ answer: '(x+1)^2', form: 'expanded' }, 'x^2+2x+1').ok).toBe(true)
    expect(checkField({ answer: '(x+1)^2', form: 'expanded' }, '(x+1)(x+1)').ok).toBe(false)
  })
  it('equations', () => {
    expect(checkField({ answer: '2; 3', type: 'equation' }, 'x = 3 o x = 2').ok).toBe(true)
    expect(checkField({ answer: '2; 3', type: 'equation' }, '3').ok).toBe(false)
    expect(checkField({ answer: 'x = 1; y = 2', type: 'equation' }, 'y=2, x=1').ok).toBe(true)
    expect(checkField({ answer: 'x = 1; y = 2', type: 'equation' }, 'x=2, y=1').ok).toBe(false)
    expect(checkField({ answer: 'impossibile', type: 'equation' }, 'nessuna soluzione').ok).toBe(true)
    expect(checkField({ answer: '1,5', type: 'equation' }, 'x = 3/2').ok).toBe(true)
  })
  it('text', () => {
    expect(checkField({ answer: 'Leonardo|Leonardo da Vinci' }, ' leonardo da vinci ').ok).toBe(true)
    expect(checkField({ answer: 'perché', type: 'text' }, 'perche').ok).toBe(true)
  })
})

describe('self-checked keys', () => {
  it('flags a wrong key', () => {
    expect(fieldIssue({ answer: '2; 3', type: 'equation', equation: 'x^2 - 5x + 6 = 0' })).toBeNull()
    expect(fieldIssue({ answer: '2; 4', type: 'equation', equation: 'x^2 - 5x + 6 = 0' })).toMatch(/non risolve/)
    expect(fieldIssue({ answer: 'x = 1; y = 2', type: 'equation', equation: 'x + y = 3; x - y = -1' })).toBeNull()
    expect(fieldIssue({ answer: 'x^2+2x+1', from: '(x+1)^2' })).toBeNull()
    expect(fieldIssue({ answer: '5/4', from: '3/4 + 1/2' })).toBeNull()
    expect(fieldIssue({ answer: '1', from: '3/4 + 1/2' })).toMatch(/non è uguale/)
  })
})

describe('exercise kinds', () => {
  it('lays out a crossword with every word', () => {
    const words = [{ answer: 'triangolo', clue: '' }, { answer: 'raggio', clue: '' }, { answer: 'angolo', clue: '' }, { answer: 'area', clue: '' }, { answer: 'retta', clue: '' }]
    const layout = layoutCrossword(words)
    expect(layout.skipped).toEqual([])
    expect(layout.entries).toHaveLength(5)
    const cells = crosswordSolution(layout)
    for (const entry of layout.entries) {
      const word = Array.from(entry.answer, (_, i) => cells.get(`${entry.row + (entry.dir === 'down' ? i : 0)},${entry.col + (entry.dir === 'across' ? i : 0)}`)).join('')
      expect(word).toBe(entry.answer)
    }
  })
  it('makes valid sudoku', () => {
    for (const size of [4, 6, 9] as const) {
      const puzzle = makeSudoku({ kind: 'sudoku', size, seed: 3 })
      expect(sudokuErrors(puzzle, puzzle.solution).size).toBe(0)
      expect(new Set(puzzle.solution.flat()).size).toBe(size)
    }
  })
  it('never starts an order exercise solved', () => {
    expect(orderStart(['a', 'b', 'c'])).not.toEqual([0, 1, 2])
  })
  it('every template is a valid exercise', () => {
    for (const [kind, template] of Object.entries(CHECK_TEMPLATES)) {
      const json = template.html.match(/<pre data-part="spec">([\s\S]*?)<\/pre>/)![1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
      const spec = parseSpec(json)
      expect(spec?.kind).toBe(kind)
      expect(specIssues(spec)).toEqual([])
      expect(describeSolution(spec as CheckSpec).length).toBeGreaterThan(0)
    }
  })
  it('catches a wrong chess solution', () => {
    expect(specIssues({ kind: 'chess', fen: '6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1', moves: ['a1a7'], goal: 'mate' })).toEqual(['la soluzione non porta allo scacco matto'])
    expect(describeSolution({ kind: 'chess', fen: '6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1', moves: ['a1a8'] })).toEqual(['Ra8#'])
  })
})

describe('generated JSON', () => {
  it('reads a spec with a stray bracket and a trailing comma', () => {
    const spec = parseSpec('{"kind":"answer","fields":[{"label":"x \\"=\\"","answer":"2",}],"explain":"ok"}]')
    expect(spec?.kind).toBe('answer')
  })
})

describe('word completion', () => {
  it('reads endings and whole words', async () => {
    const { parseCloze, checkGap } = await import('./checkExercise')
    const { parts, gaps } = parseCloze('I gatt[i] dorm[ono] sul [divano|sofà].')
    expect(gaps).toEqual([['i'], ['ono'], ['divano', 'sofà']])
    expect(parts[1]).toEqual({ gap: 0, answers: ['i'], stem: 'gatt' })
    expect(parts[5]).toEqual({ gap: 2, answers: ['divano', 'sofà'], stem: '' })
    expect(checkGap(['sofà'], ' Sofà ')).toBe('right')
    expect(checkGap(['sofà'], 'sofa')).toBe('accents')
    expect(checkGap(['ono'], 'ano')).toBe('wrong')
  })
  it('hides only letters in hangman', async () => {
    const { hangmanMissing, hangmanLetter } = await import('./checkExercise')
    expect(hangmanMissing("l'età", new Set(['L', 'E', 'T']))).toBe(1)
    expect(hangmanMissing("l'età", new Set(['L', 'E', 'T', 'A']))).toBe(0)
    expect(hangmanLetter('à')).toBe('A')
  })
})
