import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { chainFrom } from './geom2d'
import { uid } from '../sceneOps'
import { objectMatrix } from '../geometry'
import type { PrimitiveObject, Vec3 } from '../types'

export type TubePath = { points: [number, number][]; closed: boolean }

export function tubeGeometry(paths: TubePath[], diameter: number): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = []
  for (const path of paths) {
    const points = path.points.filter((p, i, all) => i === 0 || Math.hypot(p[0] - all[i - 1][0], p[1] - all[i - 1][1]) > 1e-6)
    if (points.length < (path.closed ? 3 : 2)) continue
    const curve = new THREE.CurvePath<THREE.Vector3>()
    for (let i = 0; i < points.length - 1 + Number(path.closed); i++) {
      const a = points[i], b = points[(i + 1) % points.length]
      curve.add(new THREE.LineCurve3(new THREE.Vector3(a[0], a[1], 0), new THREE.Vector3(b[0], b[1], 0)))
    }
    const segments = points.length - 1 + Number(path.closed)
    const tube = new THREE.TubeGeometry(curve, segments, diameter / 2, 16, path.closed)
    if (!path.closed) {
      const positions = tube.getAttribute('position')
      const caps: number[] = []
      for (const end of [0, 1]) {
        const center = end ? points[points.length - 1] : points[0]
        const offset = end ? segments * 17 : 0
        for (let i = 0; i < 16; i++) {
          const a = offset + i, b = a + 1, first = end ? a : b, second = end ? b : a
          caps.push(center[0], center[1], 0, positions.getX(first), positions.getY(first), positions.getZ(first), positions.getX(second), positions.getY(second), positions.getZ(second))
        }
      }
      const cap = new THREE.BufferGeometry()
      cap.setAttribute('position', new THREE.Float32BufferAttribute(caps, 3))
      cap.computeVertexNormals()
      parts.push(cap)
    }
    const surface = tube.toNonIndexed()
    surface.deleteAttribute('uv')
    parts.push(surface)
    tube.dispose()
  }
  return mergeGeometries(parts, false) ?? new THREE.BufferGeometry()
}

export function makeSketchTube(sketch: PrimitiveObject, diameter: number): PrimitiveObject | null {
  if (!Number.isFinite(diameter) || diameter <= 0) return null
  const entities = sketch.params.sketch?.entities.filter(e => !e.construction) ?? []
  const used = new Set<string>()
  const paths: TubePath[] = []
  for (const entity of entities) {
    if (used.has(entity.id)) continue
    const chain = chainFrom(entities, entity.id)
    if (!chain) continue
    chain.ids.forEach(id => used.add(id))
    if (chain.pts.length >= 2) paths.push({ points: chain.pts.map(([x, y]) => [x * sketch.size[0], y * sketch.size[1]]), closed: chain.closed })
  }
  if (!paths.length) return null
  const geometry = tubeGeometry(paths, diameter)
  geometry.computeBoundingBox()
  const box = geometry.boundingBox
  if (!box || box.isEmpty()) return null
  const center = box.getCenter(new THREE.Vector3())
  const size = box.getSize(new THREE.Vector3()).toArray() as Vec3
  const position = center.applyMatrix4(objectMatrix(sketch, [1, 1, 1])).toArray() as Vec3
  geometry.dispose()
  return { id: uid('tube'), name: `Tubo ${sketch.name}`, kind: 'tube', color: '#0ea5e9', hole: false, size, position, rotation: [...sketch.rotation], params: { tubePath: { paths, diameter } } }
}
