import * as THREE from 'three'

/**
 * «Volto vivo»: an animated cartoon face (eyes, lids, brows, mouth) drawn every frame on a patch that follows the
 * avatar's head. It is drawn exactly over the face painted by Meshy, located by the backend (`avatar_face.py`).
 */

export const AVATAR_EMOTIONS = ['neutral', 'happy', 'laugh', 'sad', 'surprised', 'angry', 'thinking', 'curious', 'wink', 'sleepy'] as const
export type AvatarEmotion = typeof AVATAR_EMOTIONS[number]

/** Stored in the GLB (asset.extras.golinelli_face), in the model's own coordinates (rest pose, facing +Z). */
export interface FaceData {
  version: 2
  eyes: [[number, number], [number, number]]
  eye_radius: number
  eye_height: number
  eye_style: 'realistic' | 'bead'
  iris: string
  glasses: boolean
  brow_y: number
  brow_width: number
  brow_color: string
  mouth: [number, number]
  mouth_width: number
  mouth_height: number
  lip: string
  skin: string
}

interface Params {
  smile: number; browLift: number; browTilt: number; browRaise: number; lidTop: number; lidBottom: number
  eyeScale: number; openBias: number; roundBias: number; gazeX: number; gazeY: number; blush: number
  laughEyes: number; wink: number; mouthShift: number
}

const BASE: Params = {
  smile: .35, browLift: 0, browTilt: 0, browRaise: 0, lidTop: .12, lidBottom: 0, eyeScale: 1, openBias: 0, roundBias: 0,
  gazeX: 0, gazeY: 0, blush: 0, laughEyes: 0, wink: 0, mouthShift: 0,
}

const EMOTIONS: Record<AvatarEmotion, Partial<Params>> = {
  neutral: {},
  happy: { smile: .95, browLift: .3, lidBottom: .3, blush: .5 },
  laugh: { smile: 1, browLift: .4, openBias: .6, laughEyes: 1, blush: .6 },
  sad: { smile: -.75, browTilt: .8, lidTop: .32, gazeY: .45 },
  surprised: { smile: 0, browLift: 1, eyeScale: 1.15, openBias: .5, roundBias: .9, lidTop: 0 },
  angry: { smile: -.5, browTilt: -.9, browLift: -.25, lidTop: .3 },
  thinking: { smile: -.05, browRaise: .8, gazeX: -.6, gazeY: -.55, mouthShift: .16, lidTop: .18 },
  curious: { smile: .3, browRaise: .6, eyeScale: 1.06, gazeX: .25 },
  wink: { smile: .95, wink: 1, browLift: .2, blush: .35 },
  sleepy: { smile: 0, lidTop: .6, browLift: -.15, gazeY: .3 },
}

const SIZE = 512
const PUPIL = '#141018'
const MOUTH = '#3a1220'
const TONGUE = '#de6878'

const shade = (hex: string, toward: string, amount: number) => '#' + new THREE.Color(hex).lerp(new THREE.Color(toward), amount).getHexString()
function rgba(hex: string, alpha: number) {
  const colour = new THREE.Color(hex).getRGB({ r: 0, g: 0, b: 0 }, THREE.SRGBColorSpace)
  return `rgba(${Math.round(colour.r * 255)}, ${Math.round(colour.g * 255)}, ${Math.round(colour.b * 255)}, ${alpha})`
}

interface PatchSource { map: THREE.Texture; meshes: THREE.Mesh[]; image: CanvasImageSource; width: number; height: number; uvs: number[]; boxes: number[] }

/**
 * Triangles of `meshes` inside the face box (selected in the current pose, world space), copied in each mesh's own
 * space with its skin weights so the patch deforms exactly like the skin, plus box-projected UVs. Also returns, per
 * texture, the original UVs of those triangles so the painted features can be erased from the texture.
 */
function facePatch(meshes: THREE.Mesh[], center: THREE.Vector3, half: number) {
  const probe = new THREE.Vector3()
  let surface = -Infinity
  for (const mesh of meshes) {
    const count = mesh.geometry.getAttribute('position').count
    for (let index = 0; index < count; index++) {
      mesh.getVertexPosition(index, probe).applyMatrix4(mesh.matrixWorld)
      if (Math.abs(probe.x - center.x) < half * .3 && Math.abs(probe.y - center.y) < half * .3) surface = Math.max(surface, probe.z)
    }
  }
  if (!Number.isFinite(surface)) return null
  const near = surface + half * .3
  const far = surface - half * 1.2
  const parts: { mesh: THREE.Mesh; geometry: THREE.BufferGeometry }[] = []
  const sources = new Map<THREE.Texture, PatchSource>()
  const points = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()]
  const edge1 = new THREE.Vector3(), edge2 = new THREE.Vector3(), normal = new THREE.Vector3()
  for (const mesh of meshes) {
    const material = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material
    const map = (material as THREE.MeshStandardMaterial).map ?? null
    const image = map?.image as (CanvasImageSource & { width: number; height: number }) | undefined
    const attributes = mesh.geometry.attributes
    const sourceUv = attributes.uv
    let source: PatchSource | undefined
    if (map && image?.width && sourceUv) {
      source = sources.get(map)
      if (!source) sources.set(map, source = { map, meshes: [], image, width: image.width, height: image.height, uvs: [], boxes: [] })
      source.meshes.push(mesh)
    }
    // Lifted a hair off the skin (in the mesh's own units) so it never sinks into it.
    const lift = half * .004 / mesh.matrixWorld.getMaxScaleOnAxis()
    const skinned = (mesh as THREE.SkinnedMesh).isSkinnedMesh && attributes.skinIndex && attributes.skinWeight
    const positions: number[] = [], normals: number[] = [], uvs: number[] = [], skinIndex: number[] = [], skinWeight: number[] = []
    const index = mesh.geometry.getIndex()
    const count = index ? index.count : attributes.position.count
    for (let i = 0; i < count; i += 3) {
      const ids = [0, 1, 2].map(k => index ? index.getX(i + k) : i + k)
      for (let k = 0; k < 3; k++) mesh.getVertexPosition(ids[k], points[k]).applyMatrix4(mesh.matrixWorld)
      if (!points.some(p => Math.abs(p.x - center.x) < half && Math.abs(p.y - center.y) < half && p.z < near && p.z > far)) continue
      normal.crossVectors(edge1.subVectors(points[1], points[0]), edge2.subVectors(points[2], points[0])).normalize()
      if (normal.z < .2) continue
      for (let k = 0; k < 3; k++) {
        const id = ids[k]
        const u = (points[k].x - center.x) / half * .5 + .5, v = (points[k].y - center.y) / half * .5 + .5
        uvs.push(u, v)
        const n = attributes.normal ? probe.fromBufferAttribute(attributes.normal, id) : probe.set(0, 0, 1)
        normals.push(n.x, n.y, n.z)
        positions.push(attributes.position.getX(id) + n.x * lift, attributes.position.getY(id) + n.y * lift, attributes.position.getZ(id) + n.z * lift)
        if (skinned) {
          skinIndex.push(...[0, 1, 2, 3].map(c => attributes.skinIndex.getComponent(id, c)))
          skinWeight.push(...[0, 1, 2, 3].map(c => attributes.skinWeight.getComponent(id, c)))
        }
        if (source) {
          source.uvs.push(sourceUv.getX(id), sourceUv.getY(id))
          source.boxes.push(u, v)
        }
      }
    }
    if (!positions.length) continue
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3))
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
    if (skinned) {
      geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndex, 4))
      geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeight, 4))
    }
    parts.push({ mesh, geometry })
  }
  if (!parts.length) return null
  return { parts, sources: [...sources.values()] }
}

/** Draws triangle `from` of `image` onto triangle `to` of `context` (pixel coordinates, affine mapping). */
function mapTriangle(context: CanvasRenderingContext2D, image: CanvasImageSource, from: number[][], to: number[][]) {
  const [s, d] = [from, to]
  const det = (s[1][0] - s[0][0]) * (s[2][1] - s[0][1]) - (s[2][0] - s[0][0]) * (s[1][1] - s[0][1])
  if (Math.abs(det) < 1e-6) return
  const a = ((d[1][0] - d[0][0]) * (s[2][1] - s[0][1]) - (d[2][0] - d[0][0]) * (s[1][1] - s[0][1])) / det
  const c = ((d[2][0] - d[0][0]) * (s[1][0] - s[0][0]) - (d[1][0] - d[0][0]) * (s[2][0] - s[0][0])) / det
  const b = ((d[1][1] - d[0][1]) * (s[2][1] - s[0][1]) - (d[2][1] - d[0][1]) * (s[1][1] - s[0][1])) / det
  const e = ((d[2][1] - d[0][1]) * (s[1][0] - s[0][0]) - (d[1][1] - d[0][1]) * (s[2][0] - s[0][0])) / det
  const f = d[0][0] - a * s[0][0] - c * s[0][1]
  const g = d[0][1] - b * s[0][0] - e * s[0][1]
  // Clip slightly enlarged so neighbouring triangles leave no seams.
  const cx = (d[0][0] + d[1][0] + d[2][0]) / 3, cy = (d[0][1] + d[1][1] + d[2][1]) / 3
  context.save()
  context.beginPath()
  for (let k = 0; k < 3; k++) {
    const dx = d[k][0] - cx, dy = d[k][1] - cy, length = Math.hypot(dx, dy) || 1
    context[k ? 'lineTo' : 'moveTo'](d[k][0] + dx / length * 1.2, d[k][1] + dy / length * 1.2)
  }
  context.closePath()
  context.clip()
  context.setTransform(a, b, c, e, f, g)
  context.drawImage(image, 0, 0)
  context.restore()
}

/** Corners of patch triangle `t` in face-canvas pixels and in texture pixels. */
function corners(source: PatchSource, t: number) {
  const box = [0, 2, 4].map(k => [source.boxes[t + k] * SIZE, (1 - source.boxes[t + k + 1]) * SIZE])
  const texel = [0, 2, 4].map(k => [
    source.uvs[t + k] * source.width,
    (source.map.flipY ? 1 - source.uvs[t + k + 1] : source.uvs[t + k + 1]) * source.height,
  ])
  return { box, texel }
}

interface Region { x: number; y: number; rx: number; ry: number; inverse?: THREE.Matrix3; pivot?: number }

/** Least-squares z = a + bx + cy + dx² + ey² + fxy, refitted twice without the outliers (glasses, nose). */
function fitSurface(points: THREE.Vector3[]) {
  let kept = points
  let coefficients: number[] | null = null
  for (let round = 0; round < 3 && kept.length >= 8; round++) {
    const rows = kept.map(p => [1, p.x, p.y, p.x * p.x, p.y * p.y, p.x * p.y])
    // Normal equations, solved by Gaussian elimination.
    const m = Array.from({ length: 6 }, (_, i) => [...Array.from({ length: 6 }, (_, j) => rows.reduce((t, r) => t + r[i] * r[j], 0)), rows.reduce((t, r, k) => t + r[i] * kept[k].z, 0)])
    for (let i = 0; i < 6; i++) m[i][i] += 1e-9
    let singular = false
    for (let col = 0; col < 6 && !singular; col++) {
      let pivot = col
      for (let r = col + 1; r < 6; r++) if (Math.abs(m[r][col]) > Math.abs(m[pivot][col])) pivot = r
      ;[m[col], m[pivot]] = [m[pivot], m[col]]
      if (Math.abs(m[col][col]) < 1e-14) {
        singular = true
        break
      }
      for (let r = 0; r < 6; r++) {
        if (r === col) continue
        const factor = m[r][col] / m[col][col]
        for (let c = col; c < 7; c++) m[r][c] -= factor * m[col][c]
      }
    }
    if (singular) break
    coefficients = m.map((row, i) => row[6] / row[i] || 0)
    const c = coefficients
    const residual = (p: THREE.Vector3) => Math.abs(p.z - (c[0] + c[1] * p.x + c[2] * p.y + c[3] * p.x * p.x + c[4] * p.y * p.y + c[5] * p.x * p.y))
    const sorted = kept.map(residual).sort((x, y) => x - y)
    const limit = sorted[Math.floor(sorted.length / 2)] * 2.5 + 1e-6
    kept = kept.filter(p => residual(p) <= limit)
  }
  if (!coefficients) return null
  const c = coefficients
  return (x: number, y: number) => c[0] + c[1] * x + c[2] * y + c[3] * x * x + c[4] * y * y + c[5] * x * y
}

type Cap = { mesh: THREE.Mesh; geometry: THREE.BufferGeometry; base: THREE.BufferGeometry }
/** Size of the cap over the sculpted mouth opening, relative to the mouth region (which reaches past the corners). */
const CAP = { x: .86, y: .95 }

/**
 * Irons out the sculpted relief (lips) inside `regions` and closes the sculpted opening (mouth cavity), so the drawn
 * features lie on smooth skin, also seen from the side:
 * - vertices close to the skin surface (fitted on the ring around the region) move only in depth, a little;
 * - deeper ones (cavity, chin underside, collar) are never touched: a «cap» following the fitted skin covers the
 *   opening instead, skinned like the nearest skin vertex.
 * Works on a copy of the geometry (rest pose); returns the undo function and the caps to add to the face patch.
 */
function flattenRelief(
  mesh: THREE.Mesh,
  regions: Region[],
  toCanvas: (v: THREE.Vector3) => { x: number; y: number },
  fromCanvas: (x: number, y: number) => { x: number; y: number },
  depth: number,
): { undo: () => void; caps: Cap[] } {
  const none = { undo: () => {}, caps: [] }
  const original = mesh.geometry
  const position = original.getAttribute('position')
  if (!position) return none
  const attributes = original.attributes
  const skinned = (mesh as THREE.SkinnedMesh).isSkinnedMesh && attributes.skinIndex && attributes.skinWeight
  const worldOf = Array.from({ length: position.count }, (_, i) => mesh.getVertexPosition(i, new THREE.Vector3()).applyMatrix4(mesh.matrixWorld))
  const canvasOf = worldOf.map(toCanvas)
  const targets = new Float32Array(position.count).fill(NaN)
  const caps: Cap[] = []
  for (const region of regions) {
    const distanceTo = canvasOf.map(at => Math.hypot((at.x - region.x) / region.rx, (at.y - region.y) / region.ry))
    let front = -Infinity
    for (let i = 0; i < position.count; i++) if (distanceTo[i] < 1.8) front = Math.max(front, worldOf[i].z)
    // The visible skin around the region: the front-most vertex in each direction (hidden layers are behind it).
    const sectors = new Map<number, THREE.Vector3>()
    for (let i = 0; i < position.count; i++) {
      if (distanceTo[i] <= 1.35 || distanceTo[i] >= 1.9 || worldOf[i].z < front - depth) continue
      const at = canvasOf[i]
      const sector = Math.floor((Math.atan2((at.y - region.y) / region.ry, (at.x - region.x) / region.rx) + Math.PI) / (Math.PI * 2) * 32) * 4
        + Math.min(3, Math.floor((distanceTo[i] - 1.35) / .14))
      const best = sectors.get(sector)
      if (!best || worldOf[i].z > best.z) sectors.set(sector, worldOf[i])
    }
    const surface = fitSurface([...sectors.values()])
    if (!surface) continue
    const skin: number[] = []
    for (let i = 0; i < position.count; i++) {
      const distance = distanceTo[i]
      if (distance >= 1.35) continue
      const p = worldOf[i]
      const offset = p.z - surface(p.x, p.y)
      // Above the centre line a protrusion is the nose (or glasses): keep it. Deep vertices stay where they are.
      const below = canvasOf[i].y > region.y - region.ry * .35
      if (offset > depth * (below ? .45 : .12) || offset < -depth * .12) continue
      if (Math.abs(offset) < depth * .06) skin.push(i)
      const strength = Math.min(1, (1.35 - distance) / .25)
      targets[i] = p.z - offset * strength
    }
    if (!skin.length) continue

    // Mesh space ↔ world, measured through the skinning at the skin vertex nearest the region centre.
    const pivot = skin.reduce((best, i) => distanceTo[i] < distanceTo[best] ? i : best, skin[0])
    const toWorld = (v: THREE.Vector3) => {
      if (skinned) (mesh as THREE.SkinnedMesh).applyBoneTransform(pivot, v)
      return v.applyMatrix4(mesh.matrixWorld)
    }
    const rest = new THREE.Vector3().fromBufferAttribute(position, pivot)
    const origin = toWorld(rest.clone())
    const unit = Math.max(1e-6, rest.length() * 1e-3 || 1e-3)
    const columns = [0, 1, 2].map(axis => toWorld(rest.clone().setComponent(axis, rest.getComponent(axis) + unit)).sub(origin).divideScalar(unit))
    const jacobian = new THREE.Matrix3().set(
      columns[0].x, columns[1].x, columns[2].x,
      columns[0].y, columns[1].y, columns[2].y,
      columns[0].z, columns[1].z, columns[2].z,
    )
    const inverse = jacobian.clone().invert()
    region.inverse = inverse
    region.pivot = pivot

    // Cap over the opening: an elliptic grid on the fitted skin, a hair in front of it.
    const rings = 10, segments = 40
    const positions: number[] = [], normals: number[] = [], uvs: number[] = [], skinIndex: number[] = [], skinWeight: number[] = []
    // The base of the cap uses the model's own material, all on one texel: the covered skin at the mouth centre.
    const modelUv = attributes.uv
    const modelUvs: number[] = [], alphas: number[] = []
    const vertex = (radius: number, angle: number) => {
      const cx = region.x + Math.cos(angle) * region.rx * CAP.x * radius
      const cy = region.y + Math.sin(angle) * region.ry * CAP.y * radius
      const { x, y } = fromCanvas(cx, cy)
      let nearest = skin[0], best = Infinity
      for (const i of skin) {
        const d = (canvasOf[i].x - cx) ** 2 + (canvasOf[i].y - cy) ** 2
        if (d < best) { best = d; nearest = i }
      }
      // Never in front of the real skin nearby (the fitted surface may run past a receding chin).
      const skinZ = Number.isNaN(targets[nearest]) ? worldOf[nearest].z : targets[nearest]
      const z = Math.min(surface(x, y), skinZ + depth * .02) + depth * .004
      if (modelUv) modelUvs.push(modelUv.getX(pivot), modelUv.getY(pivot))
      // Fades out on the outer rim, where real skin is underneath anyway.
      alphas.push(1, 1, 1, Math.min(1, Math.max(0, (1 - radius) / .06)))
      const local = new THREE.Vector3(x, y, z).sub(origin).applyMatrix3(inverse).add(rest)
      positions.push(local.x, local.y, local.z)
      const e = 1e-3
      const slope = new THREE.Vector3(-(surface(x + e, y) - surface(x - e, y)) / (2 * e), -(surface(x, y + e) - surface(x, y - e)) / (2 * e), 1)
      const normal = slope.applyMatrix3(jacobian.clone().transpose()).normalize()
      normals.push(normal.x, normal.y, normal.z)
      uvs.push(cx / SIZE, 1 - cy / SIZE)
      if (skinned) {
        skinIndex.push(...[0, 1, 2, 3].map(c => attributes.skinIndex.getComponent(nearest, c)))
        skinWeight.push(...[0, 1, 2, 3].map(c => attributes.skinWeight.getComponent(nearest, c)))
      }
    }
    vertex(0, 0)
    for (let ring = 1; ring <= rings; ring++) for (let k = 0; k < segments; k++) vertex(ring / rings, k / segments * Math.PI * 2)
    const indices: number[] = []
    for (let k = 0; k < segments; k++) indices.push(0, 1 + k, 1 + (k + 1) % segments)
    for (let ring = 1; ring < rings; ring++) {
      const inner = 1 + (ring - 1) * segments, outer = 1 + ring * segments
      for (let k = 0; k < segments; k++) {
        const next = (k + 1) % segments
        indices.push(inner + k, outer + k, outer + next, inner + k, outer + next, inner + next)
      }
    }
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3))
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
    if (skinned) {
      geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndex, 4))
      geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeight, 4))
    }
    // Facing the front (canvas y points down, so the winding may come out reversed).
    const [p0, p1, p2] = [0, 1, 2].map(k => new THREE.Vector3().fromArray(positions, indices[k] * 3).sub(rest).applyMatrix3(jacobian))
    if (new THREE.Vector3().crossVectors(p1.sub(p0), p2.sub(p0)).z < 0) {
      for (let t = 0; t < indices.length; t += 3) [indices[t + 1], indices[t + 2]] = [indices[t + 2], indices[t + 1]]
    }
    geometry.setIndex(indices)
    const base = geometry.clone()
    if (modelUv) base.setAttribute('uv', new THREE.Float32BufferAttribute(modelUvs, 2))
    base.setAttribute('color', new THREE.Float32BufferAttribute(alphas, 4))
    caps.push({ mesh, geometry, base })
  }
  const moving = [...targets.keys()].filter(i => !Number.isNaN(targets[i]))
  if (!moving.length || !regions.some(region => region.inverse)) return { undo: () => {}, caps }
  const geometry = original.clone()
  const moved = geometry.getAttribute('position') as THREE.BufferAttribute
  const inverse = regions.find(region => region.inverse)!.inverse!
  const delta = new THREE.Vector3()
  for (const i of moving) {
    delta.set(0, 0, targets[i] - worldOf[i].z).applyMatrix3(inverse)
    moved.setXYZ(i, moved.getX(i) + delta.x, moved.getY(i) + delta.y, moved.getZ(i) + delta.z)
  }
  moved.needsUpdate = true
  // Smooth normals of the moved area (welded across UV seams).
  const normal = geometry.getAttribute('normal') as THREE.BufferAttribute | undefined
  const index = geometry.getIndex()
  const forward = new THREE.Vector3(0, 0, 1).applyMatrix3(inverse).normalize()
  if (normal) {
    const key = (i: number) => `${position.getX(i).toFixed(5)},${position.getY(i).toFixed(5)},${position.getZ(i).toFixed(5)}`
    const sums = new Map<string, THREE.Vector3>()
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3()
    const count = index ? index.count : position.count
    for (let t = 0; t < count; t += 3) {
      const ids = [0, 1, 2].map(k => index ? index.getX(t + k) : t + k)
      if (!ids.some(i => !Number.isNaN(targets[i]))) continue
      a.fromBufferAttribute(moved, ids[0]); b.fromBufferAttribute(moved, ids[1]); c.fromBufferAttribute(moved, ids[2])
      const face = new THREE.Vector3().crossVectors(b.sub(a), c.sub(a))
      if (face.dot(forward) < 0) face.negate()
      for (const i of ids) {
        const k = key(i)
        ;(sums.get(k) ?? sums.set(k, new THREE.Vector3()).get(k)!).add(face)
      }
    }
    for (const i of moving) {
      const sum = sums.get(key(i))
      if (!sum) continue
      const n = sum.clone().normalize()
      normal.setXYZ(i, n.x, n.y, n.z)
    }
    normal.needsUpdate = true
  }
  geometry.computeBoundingSphere()
  mesh.geometry = geometry
  return {
    undo: () => {
      mesh.geometry = original
      geometry.dispose()
    },
    caps,
  }
}

export function createLivingFace(scene: THREE.Object3D, meshes: THREE.Mesh[], head: THREE.Object3D, data: FaceData) {
  scene.updateMatrixWorld(true)
  const unit = scene.getWorldScale(new THREE.Vector3()).x
  const world = ([x, y]: [number, number]) => scene.localToWorld(new THREE.Vector3(x, y, 0))
  const [leftEye, rightEye] = data.eyes.map(point => world(point))
  const mouth = world(data.mouth)
  const brow = world([data.eyes[0][0], data.brow_y]).y
  const top = Math.max(brow + data.eye_height * unit * .9, (leftEye.y + rightEye.y) / 2 + data.eye_radius * unit * 1.6)
  const bottom = mouth.y - Math.max(data.mouth_height * unit * .9, data.mouth_width * unit * .3)
  const halfWidth = Math.max((rightEye.x - leftEye.x) / 2 + Math.max(data.eye_radius, data.brow_width * .6) * unit * 1.3, data.mouth_width * unit * .8)
  const half = Math.max((top - bottom) / 2, halfWidth) * 1.1
  const center = new THREE.Vector3((leftEye.x + rightEye.x) / 2, (top + bottom) / 2, 0)
  // Canvas space: pixels, y down.
  const scale = SIZE / (half * 2)
  const toCanvas = (v: THREE.Vector3) => ({ x: ((v.x - center.x) / half * .5 + .5) * SIZE, y: (1 - ((v.y - center.y) / half * .5 + .5)) * SIZE })
  const eyes = [toCanvas(leftEye), toCanvas(rightEye)]
  const mouthAt = toCanvas(mouth)
  const browY = (1 - ((brow - center.y) / half * .5 + .5)) * SIZE
  const eyeRx = data.eye_radius * unit * scale
  const eyeRy = Math.max(eyeRx * .45, data.eye_height * unit * scale / 2)
  const browHalf = Math.max(eyeRx * .7, data.brow_width * unit * scale / 2)
  const mouthW = data.mouth_width * unit * scale
  const mouthH = Math.max(mouthW * .12, data.mouth_height * unit * scale)
  // Where the features painted (and sculpted) by Meshy are erased.
  const regions = [
    ...eyes.map(eye => ({ x: eye.x, y: eye.y, rx: eyeRx * 1.25, ry: eyeRy * 1.45, core: .8, flatten: false })),
    ...eyes.map(eye => ({ x: eye.x, y: browY, rx: browHalf * 1.3, ry: Math.max(eyeRy * .75, browHalf * .38), core: .7, flatten: false })),
    { x: mouthAt.x, y: mouthAt.y, rx: mouthW * .8, ry: Math.max(mouthH * 1.05, mouthW * .26), core: .74, flatten: true },
  ]

  scene.updateMatrixWorld(true)
  const restore: (() => void)[] = []
  const fromCanvas = (x: number, y: number) => ({ x: center.x + (x / SIZE - .5) * 2 * half, y: center.y + (.5 - y / SIZE) * 2 * half })
  const caps: Cap[] = []
  for (const mesh of meshes) {
    const flattened = flattenRelief(mesh, regions.filter(region => region.flatten).map(region => ({ ...region })), toCanvas, fromCanvas, half * .6)
    restore.push(flattened.undo)
    caps.push(...flattened.caps)
  }
  scene.updateMatrixWorld(true)
  const found = facePatch(meshes, center, half)
  if (!found) {
    for (const undo of restore.reverse()) undo()
    for (const cap of caps) cap.geometry.dispose()
    return null
  }
  const { sources } = found
  const parts = [...found.parts, ...caps.map(({ mesh, geometry }) => ({ mesh, geometry }))]

  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = SIZE
  const context = canvas.getContext('2d')!
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.anisotropy = 4
  // Meshy materials scale metalness/roughness by texture maps, so their factors alone would make the patch metallic.
  const material = new THREE.MeshStandardMaterial({
    map: texture, transparent: true, depthWrite: false, roughness: .75, metalness: 0,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -8,
  })
  // Each patch sits next to its source mesh with the same transform (and skeleton), so it moves with the skin.
  const patches = parts.map(({ mesh, geometry }) => {
    const source = mesh as THREE.SkinnedMesh
    let patch: THREE.Mesh
    if (source.isSkinnedMesh && geometry.getAttribute('skinIndex')) {
      const skinnedPatch = new THREE.SkinnedMesh(geometry, material)
      skinnedPatch.bind(source.skeleton, source.bindMatrix)
      skinnedPatch.bindMode = source.bindMode
      patch = skinnedPatch
    } else {
      patch = new THREE.Mesh(geometry, material)
    }
    patch.position.copy(mesh.position)
    patch.quaternion.copy(mesh.quaternion)
    patch.scale.copy(mesh.scale)
    patch.renderOrder = 2
    patch.frustumCulled = false
    patch.name = 'living-face'
    ;(mesh.parent ?? head).add(patch)
    return patch
  })

  const realistic = data.eye_style === 'realistic'
  const skin = data.skin
  const lash = shade(data.brow_color, '#1a1218', .7)
  const ink = shade(data.lip, '#2a0d16', .55)

  // The model's own skin under the patch, used to pick the colour that hides the painted features.
  const base = document.createElement('canvas')
  base.width = base.height = SIZE
  const baseContext = base.getContext('2d', { willReadFrequently: true })!
  let baked = sources.length > 0
  try {
    for (const source of sources) {
      for (let t = 0; t < source.boxes.length; t += 6) {
        const { box, texel } = corners(source, t)
        mapTriangle(baseContext, source.image, texel, box)
      }
    }
  } catch {
    baked = false
  }

  const current: Params = { ...BASE }
  let target: Params = { ...BASE }
  let lastTime = performance.now()
  let blinkAt = lastTime + 1500 + Math.random() * 2500
  let blinkStart = -1
  let saccadeAt = lastTime + 1200
  const gaze = { x: 0, y: 0 }

  /** Filled ellipse with a feathered edge. */
  function soft(x: number, y: number, rx: number, ry: number, colour: string, alpha = 1, core = .72, target = context) {
    const gradient = target.createRadialGradient(0, 0, 0, 0, 0, 1)
    gradient.addColorStop(0, rgba(colour, alpha))
    gradient.addColorStop(core, rgba(colour, alpha))
    gradient.addColorStop(1, rgba(colour, 0))
    target.save()
    target.translate(x, y)
    target.scale(rx, ry)
    target.fillStyle = gradient
    target.beginPath()
    target.arc(0, 0, 1, 0, Math.PI * 2)
    target.fill()
    target.restore()
  }

  /** Average skin colour on a ring just outside an ellipse: samples far from the detected skin (hair, clothes,
   * glasses) are ignored; falls back to the detected skin. */
  function ringColour(x: number, y: number, rx: number, ry: number) {
    if (!baked) return skin
    const pixels = baseContext.getImageData(0, 0, SIZE, SIZE).data
    const reference = new THREE.Color(skin).getRGB({ r: 0, g: 0, b: 0 }, THREE.SRGBColorSpace)
    let r = 0, g = 0, b = 0, n = 0
    for (let k = 0; k < 64; k++) {
      const angle = k / 64 * Math.PI * 2
      const px = Math.round(x + Math.cos(angle) * rx * 1.1), py = Math.round(y + Math.sin(angle) * ry * 1.1)
      if (px < 0 || py < 0 || px >= SIZE || py >= SIZE) continue
      const at = (py * SIZE + px) * 4
      if (pixels[at + 3] < 200) continue
      const [pr, pg, pb] = [pixels[at] / 255, pixels[at + 1] / 255, pixels[at + 2] / 255]
      if (Math.hypot(pr - reference.r, pg - reference.g, pb - reference.b) > .18) continue
      r += pr; g += pg; b += pb; n++
    }
    if (n < 8) return skin
    return '#' + new THREE.Color().setRGB(r / n, g / n, b / n, THREE.SRGBColorSpace).getHexString(THREE.SRGBColorSpace)
  }

  // Flattened regions are covered up to where the flattening fades out (their old cavity walls now face forward).
  const covers = regions.map(region => {
    const grow = region.flatten ? 1.4 : 1
    return { ...region, rx: region.rx * grow, ry: region.ry * grow, core: region.flatten ? .82 : region.core, colour: ringColour(region.x, region.y, region.rx * grow, region.ry * grow) }
  })
  const lids = covers.slice(0, 2).map(cover => cover.colour)

  // Paint the covers into a copy of the model's own texture, so the skin keeps the model's exact shading
  // (normal map included). Without a texture they are drawn on the patch every frame instead.
  if (baked) {
    const paint = document.createElement('canvas')
    paint.width = paint.height = SIZE
    const paintContext = paint.getContext('2d')!
    for (const cover of covers) soft(cover.x, cover.y, cover.rx, cover.ry, cover.colour, 1, cover.core, paintContext)
    const flatPaint = document.createElement('canvas')
    flatPaint.width = flatPaint.height = SIZE
    const flatPaintContext = flatPaint.getContext('2d')!
    for (const cover of covers) if (cover.flatten) soft(cover.x, cover.y, cover.rx, cover.ry, '#8080ff', 1, .7, flatPaintContext)
    const reach = covers.map(cover => ({ x: cover.x, y: cover.y, rx: cover.rx * 1.05, ry: cover.ry * 1.05 }))
    try {
      for (const source of sources) {
        const sheet = document.createElement('canvas')
        sheet.width = source.width
        sheet.height = source.height
        const sheetContext = sheet.getContext('2d')!
        sheetContext.drawImage(source.image, 0, 0, source.width, source.height)
        // Opaque everywhere: the cap reads one texel of it with blending on.
        sheetContext.globalCompositeOperation = 'destination-over'
        sheetContext.fillStyle = '#000000'
        sheetContext.fillRect(0, 0, source.width, source.height)
        sheetContext.globalCompositeOperation = 'source-over'
        for (let t = 0; t < source.boxes.length; t += 6) {
          const { box, texel } = corners(source, t)
          const near = reach.some(r => box.some(([x, y]) => Math.abs(x - r.x) < r.rx + 8 && Math.abs(y - r.y) < r.ry + 8))
          if (near) mapTriangle(sheetContext, paint, box, texel)
        }
        const map = source.map.clone()
        map.image = sheet
        map.needsUpdate = true
        restore.push(() => map.dispose())
        // The normal map still carries the sculpted lips and brows: make it flat where they were.
        const bumps = new Map<THREE.Texture, THREE.Texture>()
        const flatNormals = (normalMap: THREE.Texture) => {
          const known = bumps.get(normalMap)
          if (known) return known
          const image = normalMap.image as (CanvasImageSource & { width: number; height: number }) | undefined
          if (!image?.width) return normalMap
          const flat = document.createElement('canvas')
          flat.width = image.width
          flat.height = image.height
          const flatContext = flat.getContext('2d')!
          flatContext.drawImage(image, 0, 0, image.width, image.height)
          const scaleX = image.width / source.width, scaleY = image.height / source.height
          for (let t = 0; t < source.boxes.length; t += 6) {
            const { box, texel } = corners(source, t)
            const near = reach.some(r => box.some(([x, y]) => Math.abs(x - r.x) < r.rx + 8 && Math.abs(y - r.y) < r.ry + 8))
            if (near) mapTriangle(flatContext, flatPaint, box, texel.map(([x, y]) => [x * scaleX, y * scaleY]))
          }
          const copy = normalMap.clone()
          copy.image = flat
          copy.needsUpdate = true
          bumps.set(normalMap, copy)
          restore.push(() => copy.dispose())
          return copy
        }
        for (const mesh of source.meshes) {
          const original = mesh.material
          const swap = (m: THREE.Material) => {
            if ((m as THREE.MeshStandardMaterial).map !== source.map) return m
            const copy = m.clone() as THREE.MeshStandardMaterial
            copy.map = map
            if (copy.normalMap) copy.normalMap = flatNormals(copy.normalMap)
            return copy
          }
          mesh.material = Array.isArray(original) ? original.map(swap) : swap(original)
          restore.push(() => {
            for (const m of [mesh.material].flat()) if (!([original].flat() as THREE.Material[]).includes(m)) m.dispose()
            mesh.material = original
          })
        }
      }
    } catch {
      for (const undo of restore.splice(0).reverse()) undo()
      baked = false
    }
  }

  // Opaque base of each cap, in the model's own (covered) material: closes the sculpted mouth opening seamlessly.
  for (const cap of caps) {
    const source = cap.mesh as THREE.SkinnedMesh
    const skinMaterial = [cap.mesh.material].flat()[0].clone()
    // Dithered fade (opaque pass): blending would let the sculpted lips behind it show through.
    Object.assign(skinMaterial, { vertexColors: true, transparent: false, depthWrite: true, alphaHash: true })
    const base = source.isSkinnedMesh && cap.base.getAttribute('skinIndex') ? new THREE.SkinnedMesh(cap.base, skinMaterial) : new THREE.Mesh(cap.base, skinMaterial)
    if ((base as THREE.SkinnedMesh).isSkinnedMesh) {
      ;(base as THREE.SkinnedMesh).bind(source.skeleton, source.bindMatrix)
      ;(base as THREE.SkinnedMesh).bindMode = source.bindMode
    }
    base.position.copy(cap.mesh.position)
    base.quaternion.copy(cap.mesh.quaternion)
    base.scale.copy(cap.mesh.scale)
    base.frustumCulled = false
    base.name = 'living-face-cap'
    ;(cap.mesh.parent ?? head).add(base)
    restore.push(() => {
      base.removeFromParent()
      cap.base.dispose()
      skinMaterial.dispose()
    })
  }

  function eyeShape(x: number, y: number, rx: number, ry: number) {
    context.beginPath()
    if (realistic) {
      // Almond: pointed corners, rounder top.
      context.moveTo(x - rx, y + ry * .1)
      context.bezierCurveTo(x - rx * .6, y - ry * 1.25, x + rx * .6, y - ry * 1.25, x + rx, y + ry * .05)
      context.bezierCurveTo(x + rx * .55, y + ry * 1.15, x - rx * .55, y + ry * 1.15, x - rx, y + ry * .1)
    } else {
      context.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2)
    }
  }

  function drawEye(eye: { x: number; y: number }, side: -1 | 1, closed: number) {
    const rx = eyeRx * current.eyeScale
    const ry = (realistic ? eyeRy : eyeRx) * current.eyeScale
    context.lineCap = 'round'
    if (closed > .92 || current.laughEyes > .5) {
      // Closed eye: ∪ for blinking/sleepy, ∩ when laughing.
      context.strokeStyle = lash
      context.lineWidth = Math.max(2, ry * .28)
      const bend = current.laughEyes > .5 ? -ry * .9 : ry * .55
      context.beginPath()
      context.moveTo(eye.x - rx * .9, eye.y)
      context.quadraticCurveTo(eye.x, eye.y + bend, eye.x + rx * .9, eye.y)
      context.stroke()
      return
    }
    context.save()
    eyeShape(eye.x, eye.y, rx, ry)
    context.clip()
    const gx = (gaze.x * .25 + current.gazeX * .35) * rx
    const gy = (gaze.y * .15 + current.gazeY * .3) * ry
    if (realistic) {
      context.fillStyle = '#fbfaf6'
      context.fillRect(eye.x - rx, eye.y - ry * 1.3, rx * 2, ry * 2.6)
      const iris = Math.min(ry * 1.05, rx * .56)
      const gradient = context.createRadialGradient(eye.x + gx, eye.y + gy, iris * .2, eye.x + gx, eye.y + gy, iris)
      gradient.addColorStop(0, shade(data.iris, '#ffffff', .25))
      gradient.addColorStop(.75, data.iris)
      gradient.addColorStop(1, shade(data.iris, '#000000', .55))
      context.fillStyle = gradient
      context.beginPath()
      context.arc(eye.x + gx, eye.y + gy, iris, 0, Math.PI * 2)
      context.fill()
      context.fillStyle = PUPIL
      context.beginPath()
      context.arc(eye.x + gx, eye.y + gy, iris * .48, 0, Math.PI * 2)
      context.fill()
      context.fillStyle = '#ffffff'
      context.beginPath()
      context.arc(eye.x + gx - iris * .35, eye.y + gy - iris * .38, iris * .22, 0, Math.PI * 2)
      context.fill()
    } else {
      context.fillStyle = PUPIL
      context.fillRect(eye.x - rx, eye.y - ry, rx * 2, ry * 2)
      context.fillStyle = '#ffffff'
      context.beginPath()
      context.arc(eye.x + gx - rx * .3, eye.y + gy - ry * .36, rx * .3, 0, Math.PI * 2)
      context.fill()
      context.globalAlpha = .8
      context.beginPath()
      context.arc(eye.x + gx + rx * .28, eye.y + gy + ry * .3, rx * .13, 0, Math.PI * 2)
      context.fill()
      context.globalAlpha = 1
    }
    // Upper lid (blink, sleepy, angry slant) and lower lid (smiling squint), in skin colour.
    const tilt = side * current.browTilt * ry * .3
    const edge = eye.y - ry * 1.15 + closed * ry * 2.3
    context.fillStyle = lids[side < 0 ? 0 : 1]
    context.beginPath()
    context.moveTo(eye.x - rx * 1.2, eye.y - ry * 1.6)
    context.lineTo(eye.x + rx * 1.2, eye.y - ry * 1.6)
    context.lineTo(eye.x + rx * 1.2, edge + tilt)
    context.quadraticCurveTo(eye.x, edge - ry * .45, eye.x - rx * 1.2, edge - tilt)
    context.fill()
    if (current.lidBottom > .02) {
      const lower = eye.y + ry * 1.15 - current.lidBottom * ry * 1.3
      context.beginPath()
      context.moveTo(eye.x - rx * 1.2, eye.y + ry * 1.6)
      context.lineTo(eye.x + rx * 1.2, eye.y + ry * 1.6)
      context.lineTo(eye.x + rx * 1.2, lower + ry * .2)
      context.quadraticCurveTo(eye.x, lower - ry * .45, eye.x - rx * 1.2, lower + ry * .2)
      context.fill()
    }
    context.restore()
    // Lash line along the upper edge of the eye (or of the lid when it is lowered).
    context.strokeStyle = lash
    context.lineWidth = Math.max(2, ry * (realistic ? .2 : .14))
    context.beginPath()
    if (closed > .2) {
      context.moveTo(eye.x - rx * .95, edge - tilt * .8)
      context.quadraticCurveTo(eye.x, edge - ry * .3, eye.x + rx * .95, edge + tilt * .8)
    } else {
      context.moveTo(eye.x - rx, eye.y + ry * .1)
      context.bezierCurveTo(eye.x - rx * .6, eye.y - ry * 1.25, eye.x + rx * .6, eye.y - ry * 1.25, eye.x + rx, eye.y + ry * .05)
    }
    context.stroke()
  }

  function drawBrow(eye: { x: number; y: number }, side: -1 | 1) {
    // side -1 = eye on the left of the picture; the inner end points to the face centre.
    const raise = (side === 1 ? current.browRaise : 0) * eyeRy * 1.1
    const y = browY - current.browLift * eyeRy * 1.1 - raise - (current.eyeScale - 1) * eyeRy * 2
    const innerUp = current.browTilt * eyeRy * .9
    context.lineCap = 'round'
    context.beginPath()
    context.moveTo(eye.x - side * browHalf, y - innerUp)
    context.quadraticCurveTo(eye.x, y - eyeRy * .45 - innerUp * .3, eye.x + side * browHalf, y + innerUp * .3)
    context.strokeStyle = shade(data.brow_color, '#000000', .2)
    context.lineWidth = Math.max(4, eyeRy * .62)
    context.stroke()
    context.strokeStyle = data.brow_color
    context.lineWidth = Math.max(3, eyeRy * .5)
    context.stroke()
  }

  function drawMouth(open: number, round: number) {
    const smile = current.smile
    const x = mouthAt.x + current.mouthShift * mouthW
    const y = mouthAt.y
    const W = mouthW
    context.lineCap = 'round'
    context.lineJoin = 'round'
    if (open < .07) {
      const width = W * (1 - round * .45) * .46
      context.strokeStyle = ink
      context.lineWidth = Math.max(2, W * .05)
      context.beginPath()
      context.moveTo(x - width, y - smile * W * .13)
      context.quadraticCurveTo(x, y + smile * W * .2, x + width, y - smile * W * .13)
      context.stroke()
      return
    }
    const width = W * (1 - round * .5) * .47 * (1 + open * .12)
    const height = Math.min(mouthH * 1.4, W * (.08 + open * .42)) * (1 + round * .3)
    const corner = -smile * W * .11
    // Lens-shaped opening: its top edge sits about h/4 above y, its bottom edge h/2 below.
    const outline = new Path2D()
    outline.moveTo(x - width, y + corner)
    outline.quadraticCurveTo(x, y - height * .5 + Math.max(0, smile) * W * .04, x + width, y + corner)
    outline.quadraticCurveTo(x, y + height + smile * W * .1, x - width, y + corner)
    outline.closePath()
    context.fillStyle = MOUTH
    context.fill(outline)
    context.save()
    context.clip(outline)
    if (open > .25 && round < .6) {
      context.fillStyle = '#fbf7f0'
      context.fillRect(x - width, y - height * .4, width * 2, height * .34)
    }
    context.fillStyle = TONGUE
    context.beginPath()
    context.ellipse(x, y + height * .48, width * .5, height * .24, 0, 0, Math.PI * 2)
    context.fill()
    context.restore()
    context.strokeStyle = data.lip
    context.lineWidth = Math.max(2, W * .045)
    context.stroke(outline)
  }

  function draw(open: number, round: number, closedLeft: number, closedRight: number) {
    context.clearRect(0, 0, SIZE, SIZE)
    // Without a texture the covers are drawn here (otherwise they are in the model's texture).
    if (!baked) for (const cover of covers) soft(cover.x, cover.y, cover.rx, cover.ry, cover.colour, 1, cover.core)
    if (current.blush > .02) {
      for (const eye of eyes) {
        soft(eye.x + (eye.x < SIZE / 2 ? -eyeRx * .3 : eyeRx * .3), eye.y + eyeRy * 2.6, eyeRx * .8, eyeRy * .7, '#f07382', .4 * current.blush, .3)
      }
    }
    drawBrow(eyes[0], -1)
    drawBrow(eyes[1], 1)
    drawEye(eyes[0], -1, closedLeft)
    drawEye(eyes[1], 1, closedRight)
    drawMouth(open, round)
    texture.needsUpdate = true
  }

  return {
    setEmotion(emotion: AvatarEmotion | null) {
      target = { ...BASE, ...EMOTIONS[emotion ?? 'neutral'] }
    },
    /** `open` / `round`: mouth shape from visemes or audio analysis, 0..1. */
    update(open: number, round: number, reduced: boolean) {
      const now = performance.now()
      const dt = Math.min(.1, (now - lastTime) / 1000)
      lastTime = now
      const blend = reduced ? 1 : 1 - Math.exp(-9 * dt)
      for (const key of Object.keys(current) as (keyof Params)[]) current[key] += (target[key] - current[key]) * blend
      let blink = 0
      if (!reduced) {
        if (blinkStart < 0 && now > blinkAt) blinkStart = now
        if (blinkStart >= 0) {
          const progress = (now - blinkStart) / 150
          if (progress >= 1) {
            blinkStart = -1
            blinkAt = now + 2200 + Math.random() * 3800
          } else blink = Math.sin(progress * Math.PI)
        }
        if (now > saccadeAt) {
          gaze.x = (Math.random() - .5) * 1.2
          gaze.y = (Math.random() - .5) * .8
          saccadeAt = now + 1200 + Math.random() * 2800
        }
      }
      const closed = Math.min(1, Math.max(current.lidTop, blink))
      const mouthOpen = Math.min(1, Math.max(open, current.openBias))
      const mouthRound = Math.min(1, Math.max(open > .05 ? round : 0, current.roundBias))
      draw(mouthOpen, mouthRound, Math.max(closed, current.wink > .5 ? 1 : 0), closed)
    },
    dispose() {
      for (const patch of patches) {
        patch.removeFromParent()
        patch.geometry.dispose()
      }
      for (const undo of restore.reverse()) undo()
      material.dispose()
      texture.dispose()
    },
  }
}

export type LivingFace = NonNullable<ReturnType<typeof createLivingFace>>
