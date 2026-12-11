import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { avatarClipLibrary, downloadAvatarClipPart } from '@/lib/botAvatar'

/**
 * Shared body clips (Mixamo skeleton, as rigged by Meshy) retargeted onto any Meshy avatar.
 *
 * Every Meshy biped uses the same bone names, but each rig has its own rest pose. A clip is moved from the rig it was
 * made on (source) to another one (target) by rest-relative rotations: q_target(t) = rest_target · rest_source⁻¹ · q_source(t).
 * Only the hips keep a translation (scaled by hip height); scale tracks are dropped.
 */

export type RestPose = Map<string, { quaternion: THREE.Quaternion; position: THREE.Vector3 }>

// GLTFLoader drops the «:» of «mixamorig:Hips» (reserved in track names).
const isHips = (name: string) => /^mixamorig\d*[:_]?Hips$/i.test(name)

/** Rest pose of every bone below `root` (call before any animation plays). */
export function restPose(root: THREE.Object3D): RestPose {
  const pose: RestPose = new Map()
  root.traverse(node => {
    // The shared library ships bones without a skin: the server marks them with extras.bone.
    if ((node as THREE.Bone).isBone || node.userData?.bone || node.name.startsWith('mixamorig')) {
      pose.set(node.name, { quaternion: node.quaternion.clone(), position: node.position.clone() })
    }
  })
  return pose
}

function trackParts(name: string) {
  const dot = name.lastIndexOf('.')
  return { node: name.slice(0, dot), property: name.slice(dot + 1) }
}

export function retargetClip(clip: THREE.AnimationClip, source: RestPose, target: RestPose, name = clip.name) {
  const tracks: THREE.KeyframeTrack[] = []
  const hips = [...target.keys()].find(isHips)
  const sourceHips = hips ? source.get(hips)?.position : undefined
  const targetHips = hips ? target.get(hips)?.position : undefined
  const ratio = sourceHips && targetHips && Math.abs(sourceHips.length()) > 1e-6 ? targetHips.length() / sourceHips.length() : 1
  const q = new THREE.Quaternion()
  const correction = new THREE.Quaternion()
  for (const track of clip.tracks) {
    const { node, property } = trackParts(track.name)
    const from = source.get(node)
    const to = target.get(node)
    if (!from || !to) continue
    if (property === 'quaternion') {
      // rest_target · rest_source⁻¹ applied on the left of each key.
      correction.copy(to.quaternion).multiply(from.quaternion.clone().invert())
      const values = new Float32Array(track.values.length)
      for (let i = 0; i < values.length; i += 4) {
        q.fromArray(track.values, i).premultiply(correction).normalize()
        q.toArray(values, i)
      }
      tracks.push(new THREE.QuaternionKeyframeTrack(track.name, Array.from(track.times), Array.from(values)))
    } else if (property === 'position' && node === hips && sourceHips && targetHips) {
      const values = new Float32Array(track.values.length)
      for (let i = 0; i < values.length; i += 3) {
        values[i] = targetHips.x + (track.values[i] - sourceHips.x) * ratio
        values[i + 1] = targetHips.y + (track.values[i + 1] - sourceHips.y) * ratio
        values[i + 2] = targetHips.z + (track.values[i + 2] - sourceHips.z) * ratio
      }
      tracks.push(new THREE.VectorKeyframeTrack(track.name, Array.from(track.times), Array.from(values)))
    }
  }
  return new THREE.AnimationClip(name, clip.duration, tracks)
}

export interface ClipLibrary { rest: RestPose; clips: THREE.AnimationClip[] }

let library: Promise<ClipLibrary | null> | null = null

/** The shared clips, downloaded once per page (null when the library has not been built). */
export function loadClipLibrary() {
  library ??= (async () => {
    const { data } = await avatarClipLibrary()
    if (!data?.parts.length) return null
    const parts = await Promise.all(data.parts.map(async part => {
      const { data: glb } = await downloadAvatarClipPart(part.index)
      return new GLTFLoader().parseAsync(glb, '')
    }))
    const rest = restPose(parts[0].scene)
    const clips = parts.flatMap(gltf => gltf.animations)
    for (const gltf of parts) {
      gltf.scene.traverse(node => {
        const mesh = node as THREE.Mesh
        if (!mesh.isMesh) return
        mesh.geometry.dispose()
        for (const material of [mesh.material].flat()) material.dispose()
      })
    }
    return { rest, clips }
  })().catch(error => {
    library = null
    throw error
  })
  return library
}
