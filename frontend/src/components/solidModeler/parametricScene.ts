import { Matrix3, Matrix4, Quaternion, Vector3 } from 'three'
import { eulerDegFromQuaternion, objectGeometry, objectMatrix } from './geometry'
import { closestOnSegment, round4, scaleEntity, type P } from './sketch/geom2d'
import { solveRelations } from './sketch/relations'
import { regenerateSketchOperations } from './sketch/operations'
import { dragVertex, entityVertices } from './sketch/edit2d'
import {
  depthThrough, makeSketchObject, planeOfSketch, planeReferences, rebuildLinkedFeature, sketchBoundary, toPlane, toWorld,
} from './sketch/plane'
import type { FeatureSource, PrimitiveObject, SceneObject, Vec3 } from './types'

interface SceneNode {
  object: SceneObject
  parent: Matrix4
}

const xyz = (v: Vector3): Vec3 => [v.x, v.y, v.z]
const sameMatrix = (a: Matrix4, b: Matrix4) => a.elements.every((v, i) => Math.abs(v - b.elements[i]) < 1e-6)

function sceneNodes(objects: SceneObject[]) {
  const nodes = new Map<string, SceneNode>()
  const visit = (list: SceneObject[], parent: Matrix4) => {
    for (const object of list) {
      nodes.set(object.id, { object, parent })
      if (object.kind === 'group') visit(object.children, parent.clone().multiply(objectMatrix(object)))
    }
  }
  visit(objects, new Matrix4())
  return nodes
}

export function sceneParent(objects: SceneObject[], id: string): Matrix4 | undefined {
  return sceneNodes(objects).get(id)?.parent
}

export function attachedFaceReferences(objects: SceneObject[], sketch: PrimitiveObject): [P, P][] | undefined {
  const id = sketch.params.sketch?.target
  const target = id ? sceneNodes(objects).get(id) : undefined
  return target ? planeReferences([target.object], planeOfSketch(sketch), target.parent) : undefined
}

export function attachedFaceDepth(objects: SceneObject[], sketch: PrimitiveObject): number | null {
  const id = sketch.params.sketch?.target
  const target = id ? sceneNodes(objects).get(id) : undefined
  return target ? depthThrough(target.object, planeOfSketch(sketch), target.parent) : null
}

export function updateSceneObject(objects: SceneObject[], id: string, update: (o: SceneObject) => SceneObject): SceneObject[] {
  let changed = false
  const next = objects.map(o => {
    if (o.id === id) {
      const updated = update(o)
      changed ||= updated !== o
      return updated
    }
    if (o.kind !== 'group') return o
    const children = updateSceneObject(o.children, id, update)
    if (children === o.children) return o
    changed = true
    return { ...o, children }
  })
  return changed ? next : objects
}

export function objectExtent(o: SceneObject): Vec3 {
  if (o.kind !== 'group') return o.size
  const size = objectGeometry(o).boundingBox?.getSize(new Vector3())
  return size ? [size.x * o.scale[0], size.y * o.scale[1], size.z * o.scale[2]] : [0, 0, 0]
}

export function resizeObject(o: SceneObject, axis: number, value: number): SceneObject {
  const extent = objectExtent(o)[axis]
  if (!Number.isFinite(value) || extent <= 0 || Math.abs(value - extent) < 1e-6) return o
  const v = Math.max(0.1, value)
  if (o.kind === 'group') {
    const scale = [...o.scale] as Vec3
    scale[axis] *= v / extent
    return { ...o, scale }
  }
  const size = [...o.size] as Vec3
  size[axis] = v
  const position = [...o.position] as Vec3
  if (axis === 2 && o.rotation[0] === 0 && o.rotation[1] === 0) position[2] += (v - o.size[2]) / 2
  return { ...o, size, position }
}

export function extrusionDepth(source: FeatureSource): number {
  const lo = source.lo ?? 0, hi = source.hi ?? 0
  if (source.symmetric || (lo < 0 && Math.abs(hi + lo) < 1e-6)) return hi
  if (lo < -0.1 && Math.abs(hi) <= 0.1) return -lo
  if (Math.abs(lo) <= 0.1 && hi > 0) return hi
  return Math.max(hi - lo, 0.1)
}

export function setExtrusionDepth(source: FeatureSource, distance: number, through = false): FeatureSource {
  const depth = Math.max(0.1, distance)
  const lo = source.lo ?? 0, hi = source.hi ?? 0
  if (source.symmetric || (lo < 0 && Math.abs(hi + lo) < 1e-6)) return { ...source, symmetric: true, lo: -depth, hi: depth, through }
  if ((lo < -0.1 && Math.abs(hi) <= 0.1) || (hi === 0 && lo < 0)) return { ...source, lo: -depth, hi, through }
  return { ...source, lo, hi: Math.abs(lo) <= 0.1 ? depth : lo + depth, through }
}

function sameGeometry(before: SceneObject, after: SceneObject): boolean {
  if (before === after) return true
  if (before.kind !== after.kind) return false
  if (before.kind === 'group' && after.kind === 'group') return before.children === after.children
  if (before.kind === 'group' || after.kind === 'group') return false
  return before.params === after.params
}

function followFace(sketch: PrimitiveObject, oldTarget: SceneNode, target: SceneNode): PrimitiveObject {
  const stored = sketch.params.sketch
  if (!stored) return sketch
  const oldFrame = oldTarget.parent.clone().multiply(objectMatrix(oldTarget.object))
  const frame = target.parent.clone().multiply(objectMatrix(target.object))
  if (sameMatrix(oldFrame, frame) && sameGeometry(oldTarget.object, target.object)) return sketch

  const oldPlane = planeOfSketch(sketch)
  const delta = frame.multiply(oldFrame.invert())
  const n = new Vector3(...oldPlane.n).applyNormalMatrix(new Matrix3().getNormalMatrix(delta))
  const x = new Vector3(...oldPlane.x).transformDirection(delta)
  x.addScaledVector(n, -x.dot(n)).normalize()
  const y = n.clone().cross(x).normalize()
  const plane = { ...oldPlane, origin: xyz(toWorld(oldPlane, [0, 0]).applyMatrix4(delta)), x: xyz(x), y: xyz(y), n: xyz(n) }
  const mapPoint = (p: P) => toPlane(plane, toWorld(oldPlane, p).applyMatrix4(delta)).p
  const refs = planeReferences([target.object], plane, target.parent)
  let entities = stored.entities
  if (stored.projectedFace) {
    const sx = mapPoint([1, 0])[0], sy = mapPoint([0, 1])[1]
    if (Math.abs(sx - 1) > 1e-6 || Math.abs(sy - 1) > 1e-6) {
      entities = entities.map(e => e.type === 'polyline' ? { ...e, pts: e.pts.map(mapPoint) } : scaleEntity(e, sx, sy))
    }
  } else if (stored.boundary?.length) {
    // Coincident vertices of open strokes keep their attachment to the face boundary.
    const vertices = new Map<string, P>()
    for (const entity of entities) {
      for (const p of entityVertices(entity)) {
        if (stored.boundary.some(([a, b]) => closestOnSegment(p, a, b).d < 0.002)) vertices.set(p.join(','), p)
      }
    }
    const moves = [...vertices.values()].map(p => [p, mapPoint(p)] as const)
    for (const [p, next] of moves) {
      if (Math.hypot(next[0] - p[0], next[1] - p[1]) > 1e-6) entities = dragVertex(entities, p, next, true)
    }
  }
  entities = solveRelations(entities.map((e, i) => stored.entities[i]?.relations?.fixed ? stored.entities[i] : e), stored.entities) ?? stored.entities
  const boundary = sketchBoundary(entities, refs)
  entities = regenerateSketchOperations(stored.entities, entities, boundary, true)
  const updated = makeSketchObject(plane, entities, sketch.name, sketch.id, boundary)
  return { ...sketch, position: updated.position, rotation: updated.rotation, params: { ...sketch.params, sketch: { ...stored, entities, boundary } } }
}

function placeFeature(made: PrimitiveObject, before: SceneNode | undefined, previousSketch: SceneObject | undefined, parent: Matrix4) {
  const world = objectMatrix(made)
  if (before && before.object.kind !== 'group' && previousSketch?.kind === 'sketch') {
    const canonical = rebuildLinkedFeature(before.object, previousSketch)
    if (canonical) {
      const previousWorld = before.parent.clone().multiply(objectMatrix(before.object))
      const previousCanonical = objectMatrix(canonical)
      if (!sameMatrix(previousWorld, previousCanonical)) {
        world.premultiply(previousWorld.multiply(previousCanonical.invert()))
      }
    }
  }
  const position = new Vector3(), rotation = new Quaternion(), size = new Vector3()
  world.premultiply(parent.clone().invert()).decompose(position, rotation, size)
  return { ...made, position: xyz(position).map(round4) as Vec3, rotation: eulerDegFromQuaternion(rotation), size: xyz(size).map(v => round4(Math.abs(v))) as Vec3 }
}

/** Resolve face sketches, then their features, even when the features are nested inside CSG groups. */
export function refreshParametricScene(previous: SceneObject[], next: SceneObject[]): { objects: SceneObject[]; lost: string[] } {
  const before = sceneNodes(previous)
  const after = sceneNodes(next)
  const resolved = new Map<string, SceneObject>()
  const visiting = new Set<string>()
  const lost: string[] = []
  const visit = (id: string): SceneObject | undefined => {
    const cached = resolved.get(id)
    if (cached) return cached
    const node = after.get(id)
    if (!node || visiting.has(id)) return undefined
    visiting.add(id)
    const raw = node.object
    const old = before.get(id)
    let object = raw

    if (raw.kind === 'group') {
      const children = raw.children.map(child => visit(child.id) ?? child)
      if (children.some((child, i) => child !== raw.children[i])) object = { ...raw, children }
    } else if (raw.kind === 'sketch') {
      const targetId = raw.params.sketch?.target
      if (targetId) {
        const oldTarget = before.get(targetId)
        const targetNode = after.get(targetId)
        const target = visit(targetId)
        if (oldTarget && targetNode && target) object = followFace(raw, oldTarget, { ...targetNode, object: target })
      }
    } else if (raw.params.source) {
      const source = raw.params.source
      const oldSketch = before.get(source.sketchId)?.object
      const sketch = visit(source.sketchId)
      const oldSource = old?.object.kind === 'group' ? undefined : old?.object.params.source
      if (sketch?.kind === 'sketch' && old && oldSource && (sketch !== oldSketch || source !== oldSource)) {
        let params = source
        const targetId = sketch.params.sketch?.target
        if (source.through && targetId) {
          const target = visit(targetId)
          if (target) params = setExtrusionDepth(source, depthThrough(target, planeOfSketch(sketch), after.get(targetId)?.parent), true)
        }
        const made = rebuildLinkedFeature(raw, sketch, params)
        if (made) object = placeFeature(made, old, oldSketch, node.parent)
        else {
          lost.push(raw.name)
          if (source !== oldSource) object = { ...raw, params: { ...raw.params, source: oldSource } }
        }
      } else if (!sketch && oldSketch) lost.push(raw.name)
    }
    visiting.delete(id)
    resolved.set(id, object)
    return object
  }
  // Resolve sketches first: their targets are the solids that existed before their features.
  for (const o of next) if (o.kind === 'sketch') visit(o.id)
  const objects = next.map(o => visit(o.id) ?? o)
  return { objects: objects.some((o, i) => o !== next[i]) ? objects : next, lost }
}
