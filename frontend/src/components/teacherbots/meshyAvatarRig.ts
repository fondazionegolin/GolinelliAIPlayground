import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { downloadBotAvatar } from '@/lib/botAvatar'
import { avatarMotion, liveConversationMotion, type AvatarActivity, type AvatarPose } from './botAvatarMotion'
import { createLivingFace, type AvatarEmotion, type FaceData } from './livingFace'
import { loadClipLibrary, restPose, retargetClip } from './avatarClips'
import type { AvatarAct } from './avatarDirector'

const downward = new THREE.Vector3(0, -1, 0)
const matchName = (name: string) => name.toLowerCase().replace(/^mixamorig\d*[:_]?/, '').replace(/[^a-z0-9]/g, '')

// One download per model and page: the docked bubble and the enlarged view reuse the same bytes.
const downloads = new Map<string, Promise<ArrayBuffer>>()

/** Drops the cached bytes of a model (e.g. after its face was stored in the GLB). */
export function forgetMeshyAvatar(id: string) {
  downloads.delete(id)
}

export async function loadMeshyAvatar(id: string, signal: AbortSignal) {
  let download = downloads.get(id)
  if (!download) {
    download = downloadBotAvatar(id, new AbortController().signal).then(response => response.data)
    downloads.set(id, download)
    download.catch(() => { if (downloads.get(id) === download) downloads.delete(id) })
  }
  const data = await download
  signal.throwIfAborted()
  // The source bytes stay available to give the avatar its face afterwards (see ensureAvatarFace).
  return Object.assign(meshyAvatarFromGltf(await new GLTFLoader().parseAsync(data.slice(0), ''), signal), { source: data })
}

export function meshyAvatarFromGltf(gltf: Awaited<ReturnType<GLTFLoader['parseAsync']>>, signal?: AbortSignal) {
  const root = new THREE.Group()
  root.add(gltf.scene)
  const meshes: THREE.Mesh[] = []
  const bones = new Map<string, THREE.Bone>()
  gltf.scene.traverse(node => {
    if (node instanceof THREE.Mesh) meshes.push(node)
    if (node instanceof THREE.Bone) bones.set(matchName(node.name), node)
  })

  function dispose() {
    face?.dispose()
    const geometries = new Set(meshes.map(mesh => mesh.geometry))
    const materials = new Set(meshes.flatMap(mesh => mesh.material))
    const textures = new Set<THREE.Texture>()
    for (const material of materials) {
      for (const value of Object.values(material)) if (value instanceof THREE.Texture) textures.add(value)
      material.dispose()
    }
    for (const geometry of geometries) geometry.dispose()
    for (const texture of textures) texture.dispose()
    for (const mesh of meshes) if (mesh instanceof THREE.SkinnedMesh) mesh.skeleton.dispose()
    root.removeFromParent()
  }

  const bounds = new THREE.Box3().setFromObject(root, true)
  const size = bounds.getSize(new THREE.Vector3())
  const extent = Math.max(size.y, .87 * size.x, .87 * size.z)
  if (signal?.aborted || !Number.isFinite(extent) || extent <= 0 || !meshes.length) {
    dispose()
    throw new Error('Invalid Meshy avatar')
  }
  const center = bounds.getCenter(new THREE.Vector3())
  const scale = 2.90 / extent
  const height = size.y * scale
  gltf.scene.scale.multiplyScalar(scale)
  gltf.scene.position.multiplyScalar(scale).add(new THREE.Vector3(-center.x * scale, .05 - bounds.min.y * scale, -center.z * scale))
  root.updateMatrixWorld(true)

  const head = bones.get('head')
  const headRest = head?.quaternion.clone()
  const jaw = ['jaw', 'jawbone', 'lowerjaw', 'mandible', 'ccbasejawroot', 'jntjaw'].map(name => bones.get(name)).find(Boolean)
  const jawRest = jaw?.quaternion.clone()
  // Opening axis: the world X axis (the avatar faces +Z), expressed in the jaw's parent frame whatever the rig's own axes are.
  const jawAxis = new THREE.Vector3(1, 0, 0)
  if (jaw?.parent) jawAxis.applyQuaternion(jaw.parent.getWorldQuaternion(new THREE.Quaternion()).invert()).normalize()
  const tracks = meshes.flatMap(mesh => {
    const influences = mesh.morphTargetInfluences
    if (!influences) return []
    const targets = new Map(Object.entries(mesh.morphTargetDictionary ?? {}).map(([name, index]) => [matchName(name), index]))
    const open = ['jawopen', 'mouthopen', 'visemeaa', 'visemea', 'vrcvaa', 'moutha'].find(name => targets.has(name))
    if (!open) return []
    const round = ['mouthfunnel', 'mouthpucker', 'visemeoh', 'visemeou', 'vrcvoh', 'moutho'].find(name => targets.has(name))
    return [{ influences, open: targets.get(open)!, round: round ? targets.get(round) : undefined }]
  })
  const faceData = (gltf.asset as { extras?: { golinelli_face?: FaceData } } | undefined)?.extras?.golinelli_face
  const face = faceData?.version === 2 && head ? createLivingFace(gltf.scene, meshes, head, faceData) : null
  const hasFace = !!face
  const setExpression = (emotion: AvatarEmotion | null) => face?.setEmotion(emotion)
  const hasFacialRig = !!jaw || tracks.length > 0 || hasFace
  const rotation = new THREE.Quaternion()
  const euler = new THREE.Euler()
  function poseMouth(opening: number, rounding: number, blend: number) {
    if (face) {
      face.update(opening, rounding, false)
      return
    }
    if (!tracks.length && jaw && jawRest) jaw.quaternion.slerp(rotation.setFromAxisAngle(jawAxis, opening * .4).multiply(jawRest), blend)
    for (const { influences, open, round } of tracks) {
      influences[open] = opening * (round === undefined ? 1 : 1 - rounding * .5)
      if (round !== undefined) influences[round] = opening * rounding
    }
  }

  const arms = ['left', 'right'].flatMap(label => {
    const upper = bones.get(`${label}arm`)
    const elbow = bones.get(`${label}forearm`)
    const hand = bones.get(`${label}hand`)
    if (!upper?.parent || !elbow?.parent || !hand) return []
    const side = Math.sign(upper.getWorldPosition(new THREE.Vector3()).x) || 1
    return [{ side, hand, upperBone: upper, elbowBone: elbow, upper: swivel(upper, elbow), elbow: swivel(elbow, hand) }]
  })
  const torso = bones.get('spine2') ?? bones.get('spine') ?? bones.get('hips')
  const torsoRest = torso?.quaternion.clone()
  const hand = arms.find(arm => arm.side === 1)?.hand ?? arms[1]?.hand ?? null
  const legs = ['left', 'right'].flatMap(label => {
    const thigh = bones.get(`${label}upleg`)
    const shin = bones.get(`${label}leg`)
    const foot = bones.get(`${label}foot`)
    if (!thigh?.parent || !shin?.parent || !foot) return []
    const side = Math.sign(thigh.getWorldPosition(new THREE.Vector3()).x) || 1
    return [{ side, thigh: swivel(thigh, shin), shin: swivel(shin, foot) }]
  })
  const direction = new THREE.Vector3()

  /** Arms (and legs when dancing) of a procedural scene, laid over whatever the clips did this frame. */
  function overlayScene(mode: AvatarPose, activity: AvatarActivity | null, time: number, loudness: number, reduced: boolean) {
    const motion = avatarMotion(mode, activity, time, loudness, reduced)
    for (const { side, upper, elbow } of arms) {
      const arm = motion.arm(side)
      direction.copy(downward).applyEuler(euler.set(arm.upperX, 0, arm.upperZ))
      upper(direction, 1)
      direction.copy(downward).applyEuler(euler.set(arm.upperX + arm.elbowX, 0, arm.upperZ + arm.elbowZ))
      elbow(direction, 1)
    }
    if (head && head.parent) {
      euler.set(motion.head.x * .6, motion.head.y * .6, motion.head.z * .6)
      head.quaternion.multiply(rotation.setFromEuler(euler))
    }
  }

  // Temperament: how far gestures reach (1 = as animated) and how long one gesture blends into the next, in seconds.
  let amplitude = 1
  let fade = .25
  function setTemperament(next: { amplitude: number; fade: number }) {
    amplitude = THREE.MathUtils.clamp(next.amplitude, 0, 1)
    fade = Math.max(0, next.fade)
  }

  // Keep the model's resting pose; offsets are reapplied to it each frame instead of accumulating.
  const gestureBones = [head, torso, ...arms.flatMap(({ upperBone, elbowBone }) => [upperBone, elbowBone])]
  let gestureRest: (THREE.Quaternion | null)[] | null = null
  function poseGentle(mode: AvatarPose, time: number, loudness: number) {
    if (!gestureRest) gestureRest = gestureBones.map(bone => bone?.quaternion.clone() ?? null)
    const motion = liveConversationMotion(mode, time, loudness)
    const apply = (index: number, x: number, y: number, z: number) => {
      const bone = gestureBones[index]
      const rest = gestureRest?.[index]
      if (bone && rest) bone.quaternion.copy(rest).multiply(rotation.setFromEuler(euler.set(x * amplitude, y * amplitude, z * amplitude)))
    }
    apply(0, motion.head.x, motion.head.y, motion.head.z)
    apply(1, motion.torso.x, motion.torso.y, motion.torso.z)
    arms.forEach(({ side }, index) => {
      const arm = motion.arm(side)
      apply(2 + index * 2, arm.x, 0, arm.z)
      apply(3 + index * 2, arm.elbow, 0, 0)
    })
  }

  const idle = gltf.animations.find(clip => clip.name === 'idle')
  if (idle) {
    const mixer = new THREE.AnimationMixer(gltf.scene)
    const actions = new Map(gltf.animations.map(clip => [clip.name, mixer.clipAction(clip)]))
    let active: THREE.AnimationAction | undefined
    let wasReduced = false
    let performing: { act: AvatarAct; action: THREE.AnimationAction } | null = null
    let hasClips = false
    // Shared gestures (dance, cheer, bow…), retargeted from the library rig onto this one; idle avatars keep their own.
    const rest = restPose(gltf.scene)
    const isBiped = bones.has('hips') && bones.has('head') && arms.length === 2
    if (isBiped) void loadClipLibrary().then(library => {
      if (!library || signal?.aborted) return
      for (const clip of library.clips) if (!actions.has(clip.name)) actions.set(clip.name, mixer.clipAction(retargetClip(clip, library.rest, rest)))
      hasClips = true
    }).catch(() => {})
    mixer.addEventListener('finished', event => {
      if (performing && event.action === performing.action) performing = null
    })
    // Calm reference: the first frame of the idle clip. A calmer temperament pulls every gesture part of the way back to it.
    const idleAction = actions.get('idle')!
    idleAction.play()
    mixer.update(0)
    const skeleton = [...bones.values()]
    const calmRotations = skeleton.map(bone => bone.quaternion.clone())
    const calmPositions = skeleton.map(bone => bone.position.clone())
    idleAction.stop()
    const animatedRotation = new THREE.Quaternion()
    const animatedPosition = new THREE.Vector3()
    function soften() {
      if (amplitude >= 1) return
      skeleton.forEach((bone, index) => {
        animatedRotation.copy(bone.quaternion)
        bone.quaternion.copy(calmRotations[index]).slerp(animatedRotation, amplitude)
        animatedPosition.copy(bone.position)
        bone.position.lerpVectors(calmPositions[index], animatedPosition, amplitude)
      })
    }
    return {
      root, height, hand, hasFacialRig, hasFace, setExpression, poseGentle, animated: true,
      get hasClips() { return hasClips },
      setTemperament,
      /** Plays a library gesture (once, or looping until the next one); false when this avatar has no such clip. */
      perform(act: AvatarAct | null, loop: boolean) {
        const action = act ? actions.get(act) : undefined
        if (!act || !action) {
          performing = null
          return false
        }
        action.setLoop(loop ? THREE.LoopRepeat : THREE.LoopOnce, loop ? Infinity : 1)
        action.clampWhenFinished = !loop
        performing = { act, action }
        return true
      },
      dispose() {
        mixer.stopAllAction()
        mixer.uncacheRoot(gltf.scene)
        dispose()
      },
      pose(mode: AvatarPose, activity: AvatarActivity | null, time: number, loudness: number, rounding: number, blend: number, reduced: boolean, dt: number) {
        const scene = reduced || performing ? null : activity === 'wave' || activity === 'sing' ? null
          : activity === 'dance' && actions.has('dance') ? null : activity
        const next = reduced ? actions.get('idle')!
          : performing ? performing.action
          : activity === 'wave' ? actions.get('wave')
          : activity === 'dance' && actions.has('dance') ? actions.get('dance')
          : mode === 'speaking' || loudness > .08 || activity === 'sing' ? actions.get('talk')
          // The idle of some avatars turns around: scenes with props stand on the steadier listening clip.
          : scene ? actions.get('listening') ?? actions.get('idle')
          : mode === 'listening' || mode === 'thinking' ? actions.get('listening') : actions.get('idle')
        const chosen = next ?? actions.get('idle')!
        if (reduced && !wasReduced) mixer.stopAllAction()
        if (chosen !== active || reduced !== wasReduced) {
          if (!reduced && chosen !== active) active?.fadeOut(fade)
          chosen.reset().setEffectiveWeight(1).play()
          if (!reduced && active && !wasReduced) chosen.fadeIn(fade)
          active = chosen
          wasReduced = reduced
        }
        mixer.update(reduced ? 0 : dt)
        if (!reduced) soften()
        if ((scene || (!reduced && !performing && mode === 'listening')) && arms.length === 2) overlayScene(mode, scene, time, loudness, reduced)
        poseMouth(loudness, rounding, blend)
      },
    }
  }

  if (arms.length !== 2 || !head || !headRest) {
    return {
      root, height, hand: null, dispose, animated: false, hasFace, setExpression, poseGentle, hasClips: false,
      perform: (_act: AvatarAct | null, _loop: boolean) => false,
      setTemperament,
      hasFacialRig: hasFacialRig ? true : null,
      pose(_mode: AvatarPose, _activity: AvatarActivity | null, _time: number, loudness: number, rounding: number, blend: number) {
        poseMouth(loudness, rounding, blend)
      },
    }
  }

  function pose(mode: AvatarPose, activity: AvatarActivity | null, time: number, loudness: number, rounding: number, blend: number, reduced: boolean) {
    const motion = avatarMotion(mode, activity, time, loudness, reduced)
    root.position.x = THREE.MathUtils.lerp(root.position.x, motion.shift, blend)
    root.position.y = THREE.MathUtils.lerp(root.position.y, motion.lift, blend)
    if (torso && torsoRest) {
      euler.set(motion.torso.x, motion.torso.y, motion.torso.z)
      torso.quaternion.slerp(rotation.setFromEuler(euler).multiply(torsoRest), blend)
    }
    euler.set(motion.head.x, motion.head.y, motion.head.z)
    head!.quaternion.slerp(rotation.setFromEuler(euler).multiply(headRest!), blend)
    for (const { side, upper, elbow } of arms) {
      const arm = motion.arm(side)
      direction.copy(downward).applyEuler(euler.set(arm.upperX, 0, arm.upperZ))
      upper(direction, blend)
      direction.copy(downward).applyEuler(euler.set(arm.upperX + arm.elbowX, 0, arm.upperZ + arm.elbowZ))
      elbow(direction, blend)
    }
    for (const { side, thigh, shin } of legs) {
      if (activity !== 'dance') {
        thigh(null, blend)
        shin(null, blend)
        continue
      }
      const step = motion.leg(side)
      direction.copy(downward).applyEuler(euler.set(step.hipX, 0, step.hipZ))
      thigh(direction, blend)
      direction.copy(downward).applyEuler(euler.set(step.hipX + step.kneeX, 0, step.hipZ))
      shin(direction, blend)
    }
    poseMouth(motion.mouth, rounding, blend)
  }

  return {
    root, height, hand, pose, dispose, hasFacialRig, hasFace, setExpression, poseGentle, animated: true, hasClips: false,
    perform: (_act: AvatarAct | null, _loop: boolean) => false,
    setTemperament,
  }
}

function swivel(bone: THREE.Bone, child: THREE.Bone) {
  const parent = bone.parent!
  const rest = bone.quaternion.clone()
  const limb = parent.worldToLocal(child.getWorldPosition(new THREE.Vector3())).sub(bone.position).normalize()
  const inverse = new THREE.Quaternion()
  const target = new THREE.Vector3()
  const rotation = new THREE.Quaternion()
  return (direction: THREE.Vector3 | null, blend: number) => {
    if (direction) {
      parent.getWorldQuaternion(inverse).invert()
      target.copy(direction).applyQuaternion(inverse).normalize()
      rotation.setFromUnitVectors(limb, target).multiply(rest)
    } else {
      rotation.copy(rest)
    }
    bone.quaternion.slerp(rotation, blend)
    bone.updateWorldMatrix(false, true)
  }
}
