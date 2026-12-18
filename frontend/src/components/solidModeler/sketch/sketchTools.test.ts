import { describe, expect, it } from 'vitest'
import { DEFAULT_MODES, drawNeed, drawPreview } from './drawModes'
import { analyzeSketch, regionPerimeter, dist, entitiesBounds, type P, type SketchEntity } from './geom2d'
import { dragVertex, extendLine, filletCorner, splitStroke } from './edit2d'
import { solveRelations, withRelation, relationNames } from './relations'
import { transformStroke } from './transform'
import { applySketchExtrusion, makeSketchObject, STANDARD_PLANES } from './plane'
import { makeSketchTube } from './tube'
import { profileFromSelection } from './revolve'

const line = (id: string, a: P, b: P): Extract<SketchEntity, { type: 'line' }> => ({ id, type: 'line', a, b })
const circle: SketchEntity = { id: 'circle', type: 'circle', c: [10, 0], r: 4 }
const base = line('base', [0, 0], [5, 0])

describe('drawing and editing sketch geometry', () => {
  it.each([['centers', 14], ['middle', 24], ['overall', 10]] as const)('closes a %s slot and extrudes its profile', (slot, width) => {
    const modes = { ...DEFAULT_MODES, slot }
    expect(drawNeed('slot', modes)).toBe(3)
    const strokes = drawPreview('slot', modes, [[0, 0], [10, 0]], [10, 8], [4], 6)!.ents
    expect(strokes.map(e => e.type)).toEqual(['line', 'arc', 'line', 'arc'])
    const bounds = entitiesBounds(strokes)!
    expect(bounds.max[0] - bounds.min[0]).toBeCloseTo(width, 1)
    expect(bounds.max[1] - bounds.min[1]).toBeCloseTo(4)
    expect(analyzeSketch(strokes).regions).toHaveLength(1)
    const sk = makeSketchObject(STANDARD_PLANES.top, strokes, 'slot')
    expect(applySketchExtrusion([sk], sk.id, [0], 5)?.mode).toBe('solid')
  })
  it.each(['arcCenter', 'arcThree'])('creates a closed, extrudable %s slot from four arcs', slot => {
    const modes = { ...DEFAULT_MODES, slot }
    expect(drawNeed('slot', modes)).toBe(4)
    const points: P[] = slot === 'arcCenter' ? [[0, 0], [10, 0]] : [[10, 0], [0, 10]]
    const guide = drawPreview('slot', modes, points, [-10, 0], [], 6)!
    const strokes = drawPreview('slot', modes, [...points, guide.end!], [0, 12], [], 6)!.ents
    expect(strokes.map(e => e.type)).toEqual(['arc', 'arc', 'arc', 'arc'])
    const regions = analyzeSketch(strokes).regions
    expect(regions).toHaveLength(1)
    expect(Math.abs(regions[0].area - 44 * Math.PI)).toBeLessThan(1)
    const sk = makeSketchObject(STANDARD_PLANES.top, strokes, 'slot')
    expect(applySketchExtrusion([sk], sk.id, [0], 5)?.mode).toBe('solid')
  })
  it('rejects a collinear arc and overlapping ends', () => {
    expect(drawPreview('slot', { ...DEFAULT_MODES, slot: 'arcThree' }, [[0, 0], [1, 0]], [2, 0], [], 6)!.ents).toEqual([])
    expect(drawPreview('slot', { ...DEFAULT_MODES, slot: 'arcCenter' }, [[0, 0], [10, 0], [9, -1]], [0, 12], [], 6)!.ents).toEqual([])
  })
  it('respects the length and direction of a polygon edge or ellipse axis', () => {
    const polygon = drawPreview('polygon', { ...DEFAULT_MODES, polygon: 'edge' }, [[0, 0]], [1, 0], [10, 90], 4)!.ents
    expect(analyzeSketch(polygon).regions[0].area).toBeCloseTo(100)
    expect(entitiesBounds(polygon)!.min[0]).toBeCloseTo(-10)
    const modes = { ...DEFAULT_MODES, ellipse: 'rotated' }
    expect(drawNeed('ellipse', modes)).toBe(3)
    const ellipse = drawPreview('ellipse', modes, [[0, 0], [3, 4]], [-4, 3], [2], 6)!.ents
    expect(ellipse[0]).toMatchObject({ rx: 5, ry: 2, rot: Math.atan2(4, 3) })
    expect(analyzeSketch(ellipse).regions).toHaveLength(1)
  })
  it('rejects a slot wider than its total length', () => {
    expect(drawPreview('slot', { ...DEFAULT_MODES, slot: 'overall' }, [[0, 0], [4, 0]], [4, 3], [5], 6)!.ents).toEqual([])
  })
  it('uses the apothem of a circumscribed polygon', () => {
    const shape = drawPreview('polygon', { ...DEFAULT_MODES, polygon: 'side' }, [[0, 0]], [5, 0], [], 4)!.ents
    expect(analyzeSketch(shape).regions[0].area).toBeCloseTo(100)
  })
  it('measures net area and includes holes in the perimeter', () => {
    const profile = analyzeSketch([
      { id: 'outside', type: 'rect', a: [0, 0], b: [20, 10] },
      { id: 'inside', type: 'rect', a: [2, 2], b: [5, 6] },
    ]).regions.find(r => r.holes.length)!
    expect(profile.area).toBeCloseTo(188)
    expect(regionPerimeter(profile)).toBeCloseTo(74)
  })
  it('chamfers each corner, preserving a closed profile', () => {
    const shape = filletCorner([{ id: 'r', type: 'rect', a: [0, 0], b: [20, 10] }], [0, 0], 2, true, true)!
    expect(shape.count).toBe(4)
    expect(analyzeSketch(shape.entities).regions[0].area).toBeCloseTo(192)
  })
  it('extends only the chosen end to the first forward hit', () => {
    const wall = line('wall', [8, -3], [8, 3])
    expect(extendLine(base, [4, 0], [wall, circle])?.b).toEqual([6, 0])
    expect(extendLine(base, [1, 0], [circle])).toBeNull()
    expect(extendLine(base, [4, 0], [wall])?.b).toEqual([8, 0])
  })
  it('splits all crossings or uses a manually picked point without deleting material', () => {
    const strokes = splitStroke(base, [4, 0], [1, 3].map(x => line(String(x), [x, -2], [x, 2])))
    expect(strokes).toHaveLength(3)
    expect(splitStroke(base, [2, 0], [])[0]).toMatchObject({ b: [2, 0] })
    const arcs = splitStroke(circle, [10, 4], [])
    expect(arcs).toHaveLength(2)
    expect(analyzeSketch(arcs).regions[0].area).toBeCloseTo(Math.PI * 16, 0)
  })
  it('rotates and scales around a pivot before translating', () => {
    const next = transformStroke(base, [5, 0], { angle: 90, scale: 2, dx: 1, dy: 2 })
    expect(next).toMatchObject({ id: base.id, b: [6, 2] })
    expect(next.type === 'line' && dist(next.a, [6, -8])).toBeLessThan(1e-8)
  })
  it('keeps reference strokes out of profiles, rotations and tubes, including after an arc edit', () => {
    const guide = { ...circle, construction: true }
    const sk = makeSketchObject(STANDARD_PLANES.top, [guide], 'guide')
    expect(analyzeSketch([guide]).regions).toEqual([])
    expect(analyzeSketch([guide]).openEntityIds.size).toBe(0)
    expect(makeSketchTube(sk, 2)).toBeNull()
    expect(profileFromSelection([guide], [guide.id], { a: [0, 0], d: [0, 1] }).regions).toEqual([])
    const arcs = splitStroke(guide, [14, 0], [])
    expect(dragVertex(arcs, [14, 0], [15, 0]).every(e => e.construction)).toBe(true)
  })
})

describe('persistent sketch relations', () => {
  const edge = line('other', [7, 1], [7, 5])
  it('evaluates a chain independent of storage order after a JSON round trip', () => {
    const joint = withRelation([base, edge], 'coincident')!
    const orthogonal = withRelation([base, joint], 'perpendicular')!
    const sameLength = withRelation([orthogonal, line('third', [20, 20], [21, 20])], 'equal')!
    const solved = solveRelations(JSON.parse(JSON.stringify([sameLength, orthogonal, line('base', [0, 0], [0, 6])])))!
    expect(solved[1]).toMatchObject({ a: [0, 6] })
    expect(solved[0]).toMatchObject({ b: [24, 20] })
    expect(solved[1].type === 'line' && solved[1].b[1]).toBe(6)
  })
  it('allows independent size and direction references, rejects a direction cycle and drops deleted drivers', () => {
    const a = withRelation([edge, base], 'parallel')!
    const b = withRelation([base, edge], 'equal')!
    expect(solveRelations([a, b])).toMatchObject([{ b: [0, 5] }, { b: [7, 6] }])
    const cycle = withRelation([base, edge], 'perpendicular')!
    expect(solveRelations([a, cycle])).toBeNull()
    expect(relationNames(solveRelations([a])![0].relations)).toEqual([])
  })
  it('keeps a triangle closed when making a side horizontal', () => {
    const slope = line('slope', [0, 0], [3, 4])
    const solved = solveRelations([withRelation([slope], 'horizontal')!, line('b', [3, 4], [0, 8]), line('c', [0, 8], [0, 0])])!
    expect(analyzeSketch(solved).regions[0].area).toBeCloseTo(20)
  })
  it('supports collinearity, equal radii, tangency, concentricity and fixed geometry', () => {
    expect(solveRelations([base, withRelation([base, edge], 'collinear')!])![1]).toMatchObject({ a: [7, 0], b: [11, 0] })
    const c = { ...circle, id: 'second', c: [20, 0] as P, r: 2 }
    const equal = withRelation([circle, c], 'equal')!
    expect(solveRelations([circle, withRelation([circle, equal], 'tangent')!])![1]).toMatchObject({ c: [18, 0], r: 4 })
    expect(solveRelations([base, withRelation([base, c], 'tangent')!])![1]).toMatchObject({ c: [20, 2] })
    expect(solveRelations([circle, withRelation([circle, c], 'concentric')!])![1]).toMatchObject({ c: [10, 0] })
    const locked = withRelation([base], 'fixed')!
    expect(withRelation([locked], 'vertical')).toBeNull()
    expect(withRelation([locked], 'fixed')?.relations?.fixed).toBe(false)
  })
})
