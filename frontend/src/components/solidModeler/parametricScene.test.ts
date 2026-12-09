import { describe, expect, it } from 'vitest'
import { worldBox } from './geometry'
import { refreshParametricScene, resizeObject, setExtrusionDepth, updateSceneObject } from './parametricScene'
import { groupObjects } from './sceneOps'
import { type SketchEntity } from './sketch/geom2d'
import { createSketchOperation, editSketchOperation, offsetProfile, regenerateSketchOperations } from './sketch/operations'
import { rectPattern } from './sketch/pattern'
import { applySketchExtrusion, applySketchRevolve, makeSketchObject, STANDARD_PLANES, upsertSketch } from './sketch/plane'
import type { PrimitiveObject, SceneObject } from './types'

const rect: SketchEntity = { id: 'rect', type: 'rect', a: [5, 0], b: [15, 10] }
const square: SketchEntity = { id: 'square', type: 'rect', a: [-4, -4], b: [4, 4] }
const topFace = { ...STANDARD_PLANES.top, origin: [0, 0, 20] as const, targetId: 'body' }
const body: PrimitiveObject = {
  id: 'body', kind: 'box', name: 'Corpo', color: '#333333', hole: false,
  position: [0, 0, 10], rotation: [0, 0, 0], size: [20, 20, 20], params: {},
}
function find(objects: SceneObject[], id: string): PrimitiveObject {
  for (const o of objects) {
    if (o.kind === 'group') {
      const match = find(o.children, id)
      if (match) return match
    } else if (o.id === id) return o
  }
  return undefined!
}

describe('3D Lab parametric scene history', () => {
  it('updates a through cut inside nested groups after its base dimension changes', () => {
    const sketch = makeSketchObject({ ...topFace, origin: [...topFace.origin] }, [square], 'Foratura', 'sk')
    const result = applySketchExtrusion([body, sketch], sketch.id, 0, -21, { through: true })!
    const cut = result.objects.flatMap(o => o.kind === 'group' ? o.children : []).find(o => o.hole)!
    const extra = { ...body, id: 'extra', position: [30, 0, 10] as const }
    const scene = groupObjects([...result.objects, { ...extra, position: [...extra.position] }], [...result.selectIds, extra.id]).objects
    const next = updateSceneObject(scene, body.id, o => resizeObject(o, 2, 35))
    const updated = refreshParametricScene(scene, next)
    expect(updated.lost).toEqual([])
    expect(find(updated.objects, sketch.id).position[2]).toBe(35)
    expect(find(updated.objects, cut.id).size[2]).toBeCloseTo(36.1)
    expect(find(updated.objects, sketch.id).params.sketch?.entities).toEqual([square])
  })

  it('reacts to edited extrusion depth and preserves a translated feature when the source profile moves', () => {
    const sketch = makeSketchObject(STANDARD_PLANES.top, [rect], 'Profilo', 'sk')
    const result = applySketchExtrusion([sketch], sketch.id, 0, 10)!
    const feature = find(result.objects, result.selectIds[0])
    const moved = updateSceneObject(result.objects, feature.id, o => ({ ...o, position: [o.position[0] + 30, ...o.position.slice(1)] as PrimitiveObject['position'] }))
    const updatedDepth = updateSceneObject(moved, feature.id, o => {
      const f = o as PrimitiveObject
      return { ...f, params: { ...f.params, source: setExtrusionDepth(f.params.source!, 15) } }
    })
    const depth = refreshParametricScene(moved, updatedDepth).objects
    expect(worldBox(find(depth, feature.id)).max.z).toBeCloseTo(15)
    const sketchEdit = upsertSketch(depth, STANDARD_PLANES.top, [{ ...rect, a: [105, 0], b: [125, 10] }], sketch.id)
    const next = refreshParametricScene(depth, sketchEdit.objects)
    const solid = find(next.objects, feature.id)
    expect(next.lost).toEqual([])
    expect(solid.position[0]).toBeCloseTo(145)
    expect(solid.size).toEqual([20, 10, 15])
  })

  it('rebuilds a revolution when the sketch line used as its axis moves', () => {
    const axis: SketchEntity = { id: 'axis', type: 'line', a: [0, 0], b: [0, 20] }
    const sketch = makeSketchObject(STANDARD_PLANES.top, [rect, axis], 'Profilo', 'sk')
    const result = applySketchRevolve([sketch], sketch.id, [rect.id], { a: axis.a, d: [0, 20] }, 270, 'solid', axis.id)!
    const moved = upsertSketch(result.objects, STANDARD_PLANES.top, [rect, { ...axis, a: [-5, 0], b: [-5, 20] }], sketch.id)
    const update = refreshParametricScene(result.objects, moved.objects)
    expect(update.lost).toEqual([])
    expect(find(update.objects, result.selectIds[0]).params.revolve?.axis.a).toEqual([-5, 0])
  })

  it('replays an offset and a downstream copy without changing their stroke IDs', () => {
    const [expanded] = createSketchOperation(
      { kind: 'offset', sourceIds: [square.id], distance: 2, closed: true, band: false },
      offsetProfile([], true, false, 2, square),
    )
    const [copy] = createSketchOperation(
      { kind: 'rectPattern', sourceIds: [expanded.id], nx: 2, ny: 1, dx: 40, dy: 0 },
      rectPattern([expanded], 2, 1, 40, 0),
    )
    const old = [square, expanded, copy]
    const resized = { ...square, a: [-6, -6], b: [6, 6] } satisfies SketchEntity
    const next = regenerateSketchOperations(old, [resized, expanded, copy])
    expect(next[1]).toMatchObject({ id: expanded.id, a: [-8, -8], b: [8, 8] })
    expect(next[2]).toMatchObject({ id: copy.id, a: [32, -8], b: [48, 8] })
    const changed = editSketchOperation(next, expanded.id, { ...expanded.operation!, kind: 'offset', distance: 3, closed: true, band: false })!
    expect(changed[1]).toMatchObject({ id: expanded.id, a: [-9, -9], b: [9, 9] })
    expect(regenerateSketchOperations(next, changed)[2]).toMatchObject({ id: copy.id, a: [31, -9], b: [49, 9] })
  })
})
