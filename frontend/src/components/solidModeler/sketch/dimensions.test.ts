import { describe, expect, it } from 'vitest'
import { parseNumber } from '../dimensionValue'
import { resolveDimensions } from './dimensions'
import { solveRelations } from './relations'
import { analyzeSketch, type SketchEntity } from './geom2d'
import { createSketchOperation, regenerateSketchOperations } from './operations'

describe('dimension expressions', () => {
  it('handles precedence, unary signs, decimal comma and brackets', () => {
    expect(parseNumber('-(60 + 4) / 2 + 2,5 × 4')).toBe(-22)
    expect(parseNumber('2e-2 + .5')).toBeCloseTo(0.52)
    expect(parseNumber('π * 2')).toBeCloseTo(2 * Math.PI)
  })
  it.each(['', '2+', '2.5.0', '1 / 0', '5 0', 'NaN', 'base', '1e9999', '2*(3', '2**3', '(1+2))'])('rejects invalid input %s', expr => {
    expect(parseNumber(expr)).toBeNull()
  })
  const rect: SketchEntity = { id: 'rect', type: 'rect', a: [0, 0], b: [20, 10], relations: { formulas: { width: 'base = 60', height: 'base / 2' } } }
  const hole: SketchEntity = { id: 'hole', type: 'circle', c: [10, 10], r: 1, relations: { formulas: { size: 'foro = base / 5' } } }
  it('resolves linked parameters across entities and updates derived geometry after a round trip', () => {
    const previous = [hole, rect, ...createSketchOperation({ kind: 'offset', distance: 1, closed: true, band: false, sourceIds: ['hole'] }, [hole])]
    const updated = solveRelations(JSON.parse(JSON.stringify(previous)))!
    const output = regenerateSketchOperations(previous, [...updated.slice(0, 2), previous[2]])
    expect(output[0]).toMatchObject({ r: 6 })
    expect(output[1]).toMatchObject({ b: [60, 30] })
    expect(output[2]).toMatchObject({ r: 7 })
    expect(output[2].relations).toBeUndefined()
    expect(analyzeSketch(output).regions).toHaveLength(3)
  })
  it('preserves joined line ends and evaluates the new length before the equal constraint', () => {
    const line: SketchEntity = { type: 'line', id: 'a', a: [0, 0], b: [1, 0], relations: { formulas: { size: '4+4' } } }
    const next = solveRelations([line, { type: 'line', id: 'b', a: [1, 0], b: [2, 1] }, { type: 'line', id: 'c', a: [0, 2], b: [0, 4], relations: { equal: 'a' } }])!
    expect(next[1]).toMatchObject({ a: [8, 0] })
    expect(next[2]).toMatchObject({ b: [0, 10] })
  })
  it.each(['base = 10', 'foro = base + foro', 'inesistente', '0', '-1', '1/0', 'x == 2'])('rejects conflicting or invalid definitions %s', size => {
    const input = [rect, { ...hole, relations: { formulas: { size } } }]
    expect(resolveDimensions(input).error).toBeTruthy()
    expect(solveRelations(input)).toBeNull()
    expect(rect).toMatchObject({ b: [20, 10] })
  })
})
