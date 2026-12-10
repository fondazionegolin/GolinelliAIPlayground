import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { detectBotAvatarFace } from '@/lib/botAvatar'
import type { FaceData } from './livingFace'

const SIZE = 768
const boneName = (name: string) => name.toLowerCase().replace(/^mixamorig\d*[:_]?/, '').replace(/[^a-z0-9]/g, '')

/** Face metadata stored in a GLB (asset.extras.golinelli_face), read from the JSON chunk without parsing the model. */
export function storedFace(glb: ArrayBuffer): FaceData | null {
  try {
    const view = new DataView(glb)
    if (view.getUint32(0, true) !== 0x46546c67) return null
    const length = view.getUint32(12, true)
    const json = JSON.parse(new TextDecoder().decode(new Uint8Array(glb, 20, length)))
    return json?.asset?.extras?.golinelli_face ?? null
  } catch {
    return null
  }
}

/** Unlit front orthographic picture of the head and the frame it covers, in the model's own coordinates. */
export async function renderHeadFront(glb: ArrayBuffer) {
  const gltf = await new GLTFLoader().parseAsync(glb.slice(0), '')
  const scene = gltf.scene
  scene.updateMatrixWorld(true)
  const bones = new Map<string, THREE.Object3D>()
  const meshes: THREE.Mesh[] = []
  scene.traverse(node => {
    if ((node as THREE.Bone).isBone) bones.set(boneName(node.name), node)
    if ((node as THREE.Mesh).isMesh) meshes.push(node as THREE.Mesh)
  })
  const head = bones.get('head')
  const headTop = bones.get('headtopend')
  const bounds = new THREE.Box3().setFromObject(scene, true)
  const base = head ? head.getWorldPosition(new THREE.Vector3()) : new THREE.Vector3(0, bounds.max.y - (bounds.max.y - bounds.min.y) * .3, 0)
  const top = headTop ? headTop.getWorldPosition(new THREE.Vector3()).y : bounds.max.y
  const height = Math.max(1e-3, top - base.y)
  const bottom = base.y - height * .45
  const upper = Math.min(bounds.max.y, top) + height * .12
  const half = (upper - bottom) / 2
  const frame = { left: base.x - half, right: base.x + half, bottom, top: upper }

  const materials = new Map<THREE.Material, THREE.Material>()
  const flat = (material: THREE.Material) => {
    const source = material as THREE.MeshStandardMaterial
    if (!materials.has(material)) {
      materials.set(material, new THREE.MeshBasicMaterial({
        map: source.map ?? null, color: source.color ?? new THREE.Color('#ffffff'),
        transparent: source.transparent, alphaTest: source.alphaTest, side: source.side,
      }))
    }
    return materials.get(material)!
  }
  for (const mesh of meshes) mesh.material = Array.isArray(mesh.material) ? mesh.material.map(flat) : flat(mesh.material)
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = SIZE
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true })
  try {
    renderer.setClearColor('#ffffff', 1)
    renderer.outputColorSpace = THREE.SRGBColorSpace
    const camera = new THREE.OrthographicCamera(-half, half, half, -half, .01, 1000)
    camera.position.set(base.x, (bottom + upper) / 2, bounds.max.z + 50)
    camera.lookAt(base.x, (bottom + upper) / 2, 0)
    const stage = new THREE.Scene()
    stage.add(scene)
    renderer.render(stage, camera)
    return { image: canvas.toDataURL('image/png'), frame }
  } finally {
    renderer.dispose()
    renderer.forceContextLoss()
    for (const material of materials.values()) material.dispose()
    scene.traverse(node => {
      if ((node as THREE.Mesh).isMesh) (node as THREE.Mesh).geometry.dispose()
    })
    for (const material of materials.keys()) {
      for (const value of Object.values(material)) if (value instanceof THREE.Texture) value.dispose()
      material.dispose()
    }
  }
}

/** Gives the avatar its «volto vivo» when it has none yet. Returns the face (existing or new). */
export async function ensureAvatarFace(id: string, glb: ArrayBuffer, force = false) {
  const existing = storedFace(glb)
  if (existing && !force) return existing
  const capture = await renderHeadFront(glb)
  return (await detectBotAvatarFace(id, capture)).data
}
