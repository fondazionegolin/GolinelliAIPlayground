import { describe, expect, it } from 'vitest'
import { dist, type SketchEntity, type P } from './geom2d'
import { relationLinks, removeLinks, resolveRelations, solveRelations, withRelation } from './relations'

const line = (id: string, a: P, b: P): Extract<SketchEntity, { type: 'line' }> => ({ id, type: 'line', a, b })
const circle = (id: string, x: number, r: number): Extract<SketchEntity, { type: 'circle' }> => ({ id, type: 'circle', c: [x, 0], r })
const a = line('a', [0, 0], [10, 0])
const b = line('b', [20, 0], [20, 5])
const c = circle('c', 0, 4)
const d = circle('d', 10, 4)

describe('bidirectional sketch constraints', () => {
  it('updates branches from any member without changing stored references', () => {
    const chain = [c, withRelation([c, d], 'equal')!, withRelation([d, circle('e', 20, 4)], 'equal')!, withRelation([c, circle('f', 30, 4)], 'equal')!]
    const changed = chain.map(e => e.id === 'e' ? { ...e, r: 8 } : e)
    const result = solveRelations(changed, chain)!
    expect(result.every(e => e.type === 'circle' && e.r === 8)).toBe(true)
    expect(relationLinks(result)).toEqual(relationLinks(chain))
    expect(solveRelations(JSON.parse(JSON.stringify(result)))).toEqual(result)
  })
  it('propagates a formula back to the first circle and rejects competing formulas', () => {
    const equal = withRelation([c, d], 'equal')!
    const second = { ...equal, relations: { ...equal.relations, formulas: { size: 'diam = 24' } } }
    expect(solveRelations([c, second])).toMatchObject([{ r: 12 }, { r: 12 }])
    const both = [{ ...c, relations: { formulas: { size: '12' } } }, second]
    expect(resolveRelations(both).error).toBeTruthy()
    expect(resolveRelations(both).entities).toBe(both)
  })
  it('preserves fixed geometry and reports a conflicting direct edit', () => {
    const locked = withRelation([c], 'fixed')!
    const linked = withRelation([d, locked], 'equal')!
    const change = [locked, { ...linked, r: 7 }]
    expect(resolveRelations(change, [locked, linked], 'd').error).toBeTruthy()
    expect(solveRelations(change)).toMatchObject([{ r: 4 }, { r: 4 }])
  })
  it('uses the edited angle and length as independent inputs', () => {
    const second = withRelation([a, withRelation([a, b], 'angle', 90)!], 'equal')!
    const prev = solveRelations([a, second])!
    const changed = { ...line('b', [20, 0], [12, 0]), relations: second.relations }
    const result = solveRelations([a, changed], prev, 'b')!
    expect(result[0].type === 'line' && dist(result[0].b, [0, 8])).toBeLessThan(1e-7)
    expect(result[1]).toMatchObject({ b: [12, 0] })
  })
  it('moves a joint from either side without changing its orientation', () => {
    const prev = solveRelations([a, withRelation([a, b], 'coincident')!])!
    const changed = { ...line('b', [20, 2], [20, 7]), relations: prev[1].relations }
    expect(solveRelations([a, changed], prev)).toMatchObject([{ a: [10, 2], b: [20, 2] }, { a: [20, 2] }])
  })
  it.each(['parallel', 'perpendicular', 'collinear'] as const)('drives the first line from the second with %s', kind => {
    const prev = solveRelations([a, withRelation([a, b], kind)!])!
    const changed = { ...line('b', [20, 2], [23, 6]), relations: prev[1].relations }
    const result = solveRelations([a, changed], prev, 'b')![0]
    if (result.type !== 'line') throw Error('Expected line')
    const dx = result.b[0] - result.a[0], dy = result.b[1] - result.a[1]
    expect(kind === 'perpendicular' ? dx * 3 + dy * 4 : dx * 4 - dy * 3).toBeCloseTo(0)
    if (kind === 'collinear') expect((result.a[0] - 20) * 4 - (result.a[1] - 2) * 3).toBeCloseTo(0)
  })
  it.each([['concentric', 0], ['spacing', 15], ['tangent', 8]] as const)('moves the first centre when editing the second with %s', (kind, gap) => {
    const prev = solveRelations([c, withRelation([c, d], kind, gap)!])!
    const changed = { ...circle('d', 23, 4), relations: prev[1].relations }
    expect(solveRelations([c, changed], prev)).toMatchObject([{ c: [23 - gap, 0] }, { c: [23, 0] }])
  })
  it('distinguishes changing a fixed stroke from removing one of its links', () => {
    const fixed = withRelation([withRelation([c, d], 'equal')!], 'fixed')!
    const prev = [c, fixed]
    const removed = removeLinks(prev, relationLinks(prev).filter(l => l.kind === 'equal'))
    expect(resolveRelations(removed, prev).error).toBeUndefined()
    expect(resolveRelations([c, { ...d, relations: fixed.relations, r: 12 }], prev).error).toBeTruthy()
    expect(resolveRelations([c], prev).error).toBeTruthy()
  })
  it('moves a tangent line when the circle is translated, and respects a fixed line', () => {
    const prev = solveRelations([a, withRelation([a, d], 'tangent')!])!
    const moved = { ...d, c: [10, 7] as P, relations: prev[1].relations }
    expect(solveRelations([a, moved], prev, 'd')).toMatchObject([{ a: [0, 3], b: [10, 3] }, { c: [10, 7] }])
    const fixed = withRelation([a], 'fixed')!
    expect(resolveRelations([fixed, moved], [fixed, prev[1]], 'd').error).toBeTruthy()
  })
  it('respects signed angular order when the second line is fixed', () => {
    const fixed = withRelation([b], 'fixed')!
    const result = solveRelations([withRelation([a, fixed], 'angle', 60)!, fixed])!
    expect(result[0].type === 'line' && result[0].b[1]).toBeCloseTo(5)
    expect(result[1]).toBe(fixed)
  })
  it('removes just one link and preserves formulas', () => {
    const equal = withRelation([c, d], 'equal')!
    const list = [{ ...c, relations: { formulas: { size: '8' } } }, withRelation([c, equal], 'spacing', 10)!]
    const remaining = removeLinks(list, relationLinks(list).filter(l => l.kind === 'equal'))
    expect(relationLinks(remaining)).toEqual([{ owner: 'd', kind: 'spacing', source: 'c', value: 10 }])
    expect(remaining[0]).toBe(list[0])
    expect(withRelation(remaining, 'concentric')).toBeNull()
  })
})
