import { uid } from '../sceneOps'
import { mirrorEntity, type MirrorAxis } from './edit2d'
import { analyzeSketch, chainFrom, offsetLoop, offsetPath, rectCorners, regionContains, thickenPath, type P, type SketchEntity } from './geom2d'
import { circularPattern, rectPattern } from './pattern'

export type SketchOperation = {
  sourceIds: string[]
  originals?: SketchEntity[]
} & (
  | { kind: 'offset'; distance: number; closed: boolean; band: boolean; point?: P }
  | { kind: 'rectPattern'; nx: number; ny: number; dx: number; dy: number }
  | { kind: 'circularPattern'; centre: P; count: number; angle: number }
  | { kind: 'mirror'; axis: MirrorAxis; axisId?: string }
)

export function offsetProfile(pts: P[], closed: boolean, band: boolean, d: number, source?: SketchEntity): SketchEntity[] {
  if (!d) return []
  if (source?.type === 'circle') return source.r + d > 1e-3 ? [{ ...source, r: source.r + d }] : []
  if (source?.type === 'rect') {
    const [lo, , hi] = rectCorners(source.a, source.b)
    const a: P = [lo[0] - d, lo[1] - d], b: P = [hi[0] + d, hi[1] + d]
    return b[0] - a[0] > 1e-3 && b[1] - a[1] > 1e-3 ? [{ ...source, a, b }] : []
  }
  if (source?.type === 'polygon') {
    const r = source.r + d / Math.cos(Math.PI / source.n)
    return r > 1e-3 ? [{ ...source, r }] : []
  }
  if (pts.length < 2) return []
  if (closed) return offsetLoop(pts, d).map(pts => ({ id: '', type: 'polyline', pts, closed: true }))
  if (band) return thickenPath(pts, Math.abs(d)).map(pts => ({ id: '', type: 'polyline', pts, closed: true }))
  return [{ id: '', type: 'polyline', pts: offsetPath(pts, -d), closed: false }]
}

function evaluate(op: SketchOperation, entities: SketchEntity[], boundary?: [P, P][]): SketchEntity[] {
  const sources = op.originals ?? op.sourceIds.map(id => entities.find(e => e.id === id)).filter((e): e is SketchEntity => !!e)
  if (sources.length !== op.sourceIds.length) return []
  switch (op.kind) {
    case 'offset': {
      if (op.point) {
        const regions = analyzeSketch(sources.length ? sources : entities, boundary).regions
        const candidates = regions.filter(r => regionContains(r, op.point!)).sort((a, b) => a.area - b.area)
        const region = candidates[0] ?? (regions.length === 1 ? regions[0] : undefined)
        return region ? offsetProfile(region.outer, true, false, op.distance) : []
      }
      const chain = sources.length ? chainFrom(sources, sources[0].id) : null
      return chain && chain.closed === op.closed ? offsetProfile(chain.pts, op.closed, op.band, op.distance, sources.length === 1 ? sources[0] : undefined) : []
    }
    case 'rectPattern': return rectPattern(sources, op.nx, op.ny, op.dx, op.dy)
    case 'circularPattern': return circularPattern(sources, op.centre, op.count, op.angle)
    case 'mirror': {
      const axis = op.axisId ? entities.find(e => e.id === op.axisId) : undefined
      if (op.axisId && axis?.type !== 'line') return []
      const resolved: MirrorAxis = axis?.type === 'line' ? { kind: 'line', a: axis.a, d: [axis.b[0] - axis.a[0], axis.b[1] - axis.a[1]] } : op.axis
      return sources.map(e => mirrorEntity(e, resolved))
    }
  }
}

function operationOutputs(id: string, operation: SketchOperation, shapes: SketchEntity[]): SketchEntity[] {
  return shapes.map((shape, i) => ({
    ...shape, relations: undefined, id: i ? `${id}:${i}` : id, operation: i ? undefined : operation,
  }))
}

export function createSketchOperation(op: SketchOperation, shapes: SketchEntity[]): SketchEntity[] {
  return operationOutputs(uid('op'), op, shapes)
}

export function editSketchOperation(entities: SketchEntity[], id: string, op: SketchOperation, boundary?: [P, P][]): SketchEntity[] | null {
  const shapes = evaluate(op, entities.filter(e => e.id !== id && !e.id.startsWith(`${id}:`)), boundary)
  if (!shapes.length) return null
  return entities.flatMap(e => e.id === id ? operationOutputs(id, op, shapes) : e.id.startsWith(`${id}:`) ? [] : [e])
}

/** Update later operations in sketch order, preserving generated stroke IDs used by solid features. */
export function regenerateSketchOperations(previous: SketchEntity[], next: SketchEntity[], boundary?: [P, P][], boundaryChanged = false): SketchEntity[] {
  let list = next
  const byId = new Map(previous.map(e => [e.id, e]))
  for (const entity of next) {
    const op = entity.operation
    if (!op) continue
    const old = byId.get(entity.id)
    if (!old || old !== entity) continue
    const ids = op.kind === 'mirror' && op.axisId ? [...op.sourceIds, op.axisId] : op.sourceIds
    if (ids.some(id => list.find(e => e.id === id) !== byId.get(id)) || (boundaryChanged && op.kind === 'offset' && op.point)) {
      list = editSketchOperation(list, entity.id, op, boundary) ?? list
    }
  }
  return list
}
