import { describe, expect, it } from 'vitest'
import { makeSketchObject, STANDARD_PLANES } from './plane'
import { makeSketchTube } from './tube'
import { worldBox } from '../geometry'

describe('tubi da sketch', () => {
  it('creates a capped tube at the transformed sketch position and diameter', () => {
    const sketch = makeSketchObject(STANDARD_PLANES.top, [{ id: 'a', type: 'line', a: [0, 0], b: [10, 0] }], 'Linea')
    sketch.size = [2, 1, 1]
    sketch.position = [3, 5, 7]
    sketch.rotation = [0, 0, 90]
    const tube = makeSketchTube(sketch, 4)!
    const box = worldBox(tube)
    expect(box.min.x).toBeCloseTo(1)
    expect(box.max.x).toBeCloseTo(5)
    expect(box.min.y).toBeCloseTo(5)
    expect(box.max.y).toBeCloseTo(25)
    expect(box.min.z).toBeCloseTo(5)
    expect(box.max.z).toBeCloseTo(9)
  })
  it('joins connected lines and supports closed paths', () => {
    const sketch = makeSketchObject(STANDARD_PLANES.top, [
      { id: 'a', type: 'line', a: [0, 0], b: [10, 0] },
      { id: 'b', type: 'line', a: [10, 0], b: [10, 10] },
      { id: 'c', type: 'circle', c: [20, 20], r: 5 },
    ], 'Curve')
    const tube = makeSketchTube(sketch, 2)!
    expect(tube.params.tubePath?.paths).toHaveLength(2)
    expect(tube.params.tubePath?.paths[0].points).toHaveLength(3)
    expect(tube.params.tubePath?.paths[1].closed).toBe(true)
    expect(makeSketchTube(sketch, 0)).toBeNull()
  })
})
