import { useEffect, useRef, useState, type ReactNode } from 'react'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { MARINO_ID, avatarTemperament, type BotAvatarStyle } from '@/lib/botAvatar'
import { createAvatarProps, createBotAvatarRig } from './botAvatarRig'
import type { AvatarActivity, AvatarPose } from './botAvatarMotion'
import type { loadMeshyAvatar } from './meshyAvatarRig'
import type { AvatarEmotion } from './livingFace'
import { CLIP_ACTS, sceneFor, type AvatarAct, type AvatarCue } from './avatarDirector'
import { tl } from '@/i18n/tl'
import { voiceShape, type MouthShape } from '@/lib/lipSync'

interface Props {
  appearance: BotAvatarStyle
  pose: AvatarPose
  activity: AvatarActivity | null
  analyser: AnalyserNode | null
  /** Mouth shape from viseme timings (ElevenLabs); null when nothing is being spoken. Overrides the audio analysis. */
  lipSync?: (() => MouthShape | null) | null
  /** Facial expression of the «volto vivo»; defaults follow the pose (thinking, listening…). */
  expression?: AvatarEmotion | null
  /** Contextual gesture or scene chosen by the director (dance, quiz card, painting…). */
  cue?: AvatarCue | null
  /** Detect the «volto vivo» of a Meshy avatar that has none yet (owner only), so it can talk. */
  autoFace?: boolean
  facialOnly?: boolean
  portrait: boolean
  /** Head and torso framing (small round bubbles): bigger than the full figure, hands and props still partly visible. */
  bust?: boolean
  compact: boolean
  interactive: boolean
  paused: boolean
  fallback: ReactNode
}

const ONE_SHOT_MS = 10000
const IDLE_FRAME_MS = 32
const isClipAct = (act: AvatarAct | null) => !!act && (CLIP_ACTS as readonly string[]).includes(act)
/** Avatars whose face detection was already attempted in this page (one try each). */
const faceAttempts = new Set<string>()
/** Still frames of loaded Meshy avatars, shown while another view of the same model loads (instead of the mascot). */
const posters = new Map<string, string>()
const posterOf = (modelId: string, framing: string) => posters.get(`${modelId}:${framing}`)
  ?? [...posters.entries()].find(([key]) => key.startsWith(`${modelId}:`))?.[1]

export default function BotAvatarCanvas({ appearance, pose, activity, analyser, lipSync, expression, cue = null, autoFace = false, facialOnly = false, portrait, bust = false, interactive, paused, compact, fallback }: Props) {
  const container = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const schedule = useRef<() => void>(() => {})
  const input = useRef({ appearance, pose, activity, analyser, lipSync, expression, cue, paused })
  const modelId = appearance.model_id
  const [unavailable, setUnavailable] = useState(false)
  const [modelUnavailable, setModelUnavailable] = useState(false)
  const [hasFacialRig, setHasFacialRig] = useState<boolean | null>(null)
  const [faceVersion, setFaceVersion] = useState(0)
  const [ready, setReady] = useState(false)
  const framing = portrait ? 'portrait' : bust ? 'bust' : 'full'

  useEffect(() => {
    input.current = { appearance, pose, activity, analyser, lipSync, expression, cue, paused }
    schedule.current()
  }, [appearance, pose, activity, analyser, lipSync, expression, cue, paused])

  useEffect(() => {
    const element = canvas.current
    const host = container.current
    if (!element || !host) return

    let renderer: THREE.WebGLRenderer
    try {
      renderer = new THREE.WebGLRenderer({ canvas: element, alpha: true, antialias: true, powerPreference: 'low-power' })
      setUnavailable(false)
    } catch {
      setUnavailable(true)
      return
    }

    // A small companion does not need retina-dense pixels: half the fill cost, no visible difference at its size.
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, compact ? 1.25 : 1.75))
    renderer.toneMapping = THREE.ACESFilmicToneMapping
    renderer.toneMappingExposure = 1.15
    const scene = new THREE.Scene()
    const rig = createBotAvatarRig()
    const props = createAvatarProps()
    const controller = new AbortController()
    let remoteRig: Awaited<ReturnType<typeof loadMeshyAvatar>> | null = null
    scene.add(rig.root, props.root, new THREE.HemisphereLight('#f0f3ff', '#7b698b', 2.45))
    setModelUnavailable(false)
    setHasFacialRig(null)
    setReady(false)
    // A Meshy avatar never flashes the built-in mascot while it loads: its still frame (if any) is shown instead.
    rig.root.visible = !modelId
    let posterPending = !!modelId
    if (modelId) void import('./meshyAvatarRig').then(async module => {
      const loaded = await module.loadMeshyAvatar(modelId, controller.signal)
      if (controller.signal.aborted) { loaded.dispose(); return }
      if (autoFace && modelId !== MARINO_ID && loaded.animated && !loaded.hasFace && !faceAttempts.has(modelId)) {
        faceAttempts.add(modelId)
        // Only the owner may store the face: for anyone else the request fails quietly and the avatar stays as it is.
        void import('./avatarFaceCapture').then(({ ensureAvatarFace }) => ensureAvatarFace(modelId, loaded.source))
          .then(() => {
            module.forgetMeshyAvatar(modelId)
            if (!controller.signal.aborted) setFaceVersion(version => version + 1)
          }).catch(() => {})
      }
      remoteRig = loaded
      loaded.setTemperament(temperament)
      setHasFacialRig(loaded.hasFacialRig)
      rig.root.visible = false
      scene.add(loaded.root)
      const targetY = loaded.height * (portrait ? .77 : bust ? .68 : .57)
      camera.position.y += targetY - target.y
      target.y = targetY
      if (controls) {
        controls.target.copy(target)
        controls.update()
      } else {
        camera.lookAt(target)
      }
      requestDraw()
    }).catch(() => {
      if (controller.signal.aborted) return
      rig.root.visible = true
      setModelUnavailable(true)
      requestDraw()
    })
    const main = new THREE.DirectionalLight('#fff0df', 3.2)
    main.position.set(-3, 5, 6)
    const rim = new THREE.DirectionalLight('#c3d6ff', 2.4)
    rim.position.set(1, 3.3, -4)
    scene.add(main, rim)

    const shadowGeometry = new THREE.CircleGeometry(1, 48)
    const shadowMaterial = new THREE.MeshBasicMaterial({ color: '#231b33', transparent: true, opacity: .13 })
    const shadow = new THREE.Mesh(shadowGeometry, shadowMaterial)
    shadow.rotation.x = -Math.PI / 2
    shadow.scale.set(1.02, .44, 1)
    if (!portrait && !bust) scene.add(shadow)

    const camera = new THREE.OrthographicCamera(-2, 2, 2, -2, .1, 25)
    const target = new THREE.Vector3(0, portrait ? 2.23 : bust ? 1.95 : 1.65, 0)
    camera.position.set(portrait ? 1.38 : bust ? 1.6 : 2.3, portrait ? 2.50 : bust ? 2.4 : 2.77, 8)
    camera.lookAt(target)
    const controls = interactive ? new OrbitControls(camera, element) : null
    if (controls) {
      controls.target.copy(target)
      controls.enableZoom = false
      controls.enablePan = false
      controls.minPolarAngle = Math.PI * .32
      controls.maxPolarAngle = Math.PI * .57
      controls.update()
    }

    // Pace and reach of the movements: an elderly character (Marino) moves slower and calmer.
    const temperament = avatarTemperament(input.current.appearance)
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
    let frame = 0
    let visible = true
    let contextLost = false
    let lastFrame = 0
    let lastStyle: BotAvatarStyle | null = null
    let lastAnalyser: AnalyserNode | null = null
    let samples = new Float32Array(0)
    let frequencies = new Uint8Array(0)
    let loudness = 0
    let rounding = .5
    let activeScene: AvatarActivity | null = null
    let sceneStartedAt = 0
    let lastPose: AvatarPose | null = null
    let poseStartedAt = 0
    let lastCue: AvatarCue | null = null
    let cueScene: AvatarActivity | null = null
    let cueEmotion: AvatarEmotion | null = null
    let cueUntil = 0
    let performedFor: string | null = null

    function requestDraw() {
      if (!frame && visible && !contextLost && !document.hidden) frame = requestAnimationFrame(draw)
    }

    function draw(now: number) {
      frame = 0
      if (!visible || contextLost || document.hidden) return
      const current = input.current
      // Idle motion (breathing, activities) looks the same at ~30 fps and halves the main-thread and GPU load;
      // speech and live voice keep every frame so the mouth stays in sync.
      if (!current.analyser && !current.lipSync && lastFrame && now - lastFrame < IDLE_FRAME_MS) {
        frame = requestAnimationFrame(draw)
        return
      }
      if (current.appearance !== lastStyle) {
        rig.applyStyle(current.appearance)
        lastStyle = current.appearance
      }

      const remote = current.analyser
      if (remote !== lastAnalyser) {
        samples = new Float32Array(remote?.fftSize ?? 0)
        frequencies = new Uint8Array(remote?.frequencyBinCount ?? 0)
        lastAnalyser = remote
      }
      let level = 0
      let openness = .5
      if (remote) {
        remote.getFloatTimeDomainData(samples)
        let energy = 0
        for (const sample of samples) energy += sample * sample
        level = THREE.MathUtils.clamp((Math.sqrt(energy / samples.length) - .012) * 8, 0, 1)
        if (level > 0) {
          remote.getByteFrequencyData(frequencies)
          const shape = voiceShape(frequencies, remote.context.sampleRate / remote.fftSize)
          openness = shape.openness
          rounding = shape.round
        }
      }
      const spoken = current.lipSync?.()
      if (spoken) {
        // Viseme timings give the shape; the audio level keeps it from moving during pauses.
        level = spoken.open * (remote ? .25 + .75 * Math.min(1, level * 3) : 1)
        rounding = spoken.round
      } else if (level > 0) {
        level = Math.min(1, level * (.7 + .5 * openness))
      }
      const dt = Math.min(.09, (now - lastFrame) / 1000)
      lastFrame = now
      loudness = THREE.MathUtils.damp(loudness, level, level > loudness ? 27 : 15, dt)
      const gentle = facialOnly && !reducedMotion.matches && !current.paused
      const reduced = reducedMotion.matches || current.paused || facialOnly
      if (current.cue !== lastCue) {
        lastCue = current.cue
        performedFor = null
        cueEmotion = current.cue?.emotion ?? null
        cueUntil = current.cue?.loop ? Infinity : now + ONE_SHOT_MS
        cueScene = null
        sceneStartedAt = now
      }
      // A cue reaching a rig loaded (or given its clips) later is played then.
      const performer = remoteRig ? `meshy:${remoteRig.hasClips}` : 'mascot'
      if (lastCue && performedFor !== performer && !reduced) {
        performedFor = performer
        const played = remoteRig ? remoteRig.perform(isClipAct(lastCue.act) ? lastCue.act : null, !!lastCue.loop) : false
        cueScene = played ? null : sceneFor(lastCue.act, false)
      } else if (!lastCue && performedFor !== null) {
        performedFor = null
        remoteRig?.perform(null, false)
      }
      if (now > cueUntil && lastCue) {
        cueScene = null
        cueEmotion = null
        remoteRig?.perform(null, false)
        cueUntil = Infinity
      }
      const sceneActivity = reduced ? null : cueScene ?? current.activity
      if (sceneActivity !== activeScene) {
        activeScene = sceneActivity
        sceneStartedAt = now
      }
      if (current.pose !== lastPose) { lastPose = current.pose; poseStartedAt = now }
      const time = (sceneActivity ? now - sceneStartedAt : now - poseStartedAt) / 1000 * temperament.speed
      const animated = remoteRig
        ? gentle || (facialOnly && remoteRig.hasFace) || (!reduced && (remoteRig.animated || remoteRig.hasFace || !!cueScene)) || (!!(remote || spoken) && remoteRig.hasFacialRig)
        : gentle || (!reduced && (!!sceneActivity || current.pose === 'thinking' || current.pose === 'speaking' || current.pose === 'listening'))
      const blend = animated ? 1 - Math.exp(-13 * dt) : 1
      const sceneZoom = !portrait && (sceneActivity === 'dance' || (sceneActivity === 'paint' && lastCue?.scene?.kind === 'paint')) ? .89 : 1
      if (camera.zoom !== sceneZoom) {
        const zoom = THREE.MathUtils.lerp(camera.zoom, sceneZoom, blend)
        camera.zoom = Math.abs(zoom - sceneZoom) < .001 ? sceneZoom : zoom
        camera.updateProjectionMatrix()
      }
      if (remoteRig) {
        remoteRig.setExpression(current.expression ?? cueEmotion ?? (current.pose === 'thinking' ? 'thinking' : current.pose === 'listening' ? 'curious' : 'neutral'))
        remoteRig.pose(current.pose, sceneActivity, time, loudness, rounding, blend, reduced, dt * temperament.speed)
        if (gentle) remoteRig.poseGentle(current.pose, time, loudness)
        props.show(remoteRig.hand ? sceneActivity : null, remoteRig.hand ?? remoteRig.root, time, lastCue?.scene)
      } else if (rig.root.visible) {
        rig.pose(current.pose, sceneActivity, time, remote ? loudness : 0, rounding, blend, reduced, gentle)
        props.show(sceneActivity, rig.hand, time, lastCue?.scene)
      } else {
        props.show(null, rig.hand, time)
      }
      renderer.render(scene, camera)
      if (remoteRig && posterPending) {
        posterPending = false
        try { posters.set(`${modelId}:${framing}`, element!.toDataURL('image/png')) } catch { /* tainted or lost context: no poster */ }
        setReady(true)
      }
      if (animated) requestDraw()
    }

    function resize() {
      const width = host!.clientWidth
      const height = host!.clientHeight
      if (!width || !height) return
      renderer.setSize(width, height, false)
      const aspect = width / height
      const halfHeight = portrait ? Math.max(.96, .90 / aspect) : bust ? Math.max(1.22, 1.1 / aspect) : Math.max(1.85, 1.32 / aspect)
      camera.left = -halfHeight * aspect
      camera.right = halfHeight * aspect
      camera.top = halfHeight
      camera.bottom = -halfHeight
      camera.updateProjectionMatrix()
      requestDraw()
    }

    function loseContext(event: Event) {
      event.preventDefault()
      contextLost = true
      setUnavailable(true)
    }

    function restoreContext() {
      contextLost = false
      setUnavailable(false)
      requestDraw()
    }

    const resizeObserver = new ResizeObserver(resize)
    const intersectionObserver = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting
      requestDraw()
    })
    resizeObserver.observe(host)
    intersectionObserver.observe(host)
    controls?.addEventListener('change', requestDraw)
    element.addEventListener('webglcontextlost', loseContext)
    element.addEventListener('webglcontextrestored', restoreContext)
    document.addEventListener('visibilitychange', requestDraw)
    reducedMotion.addEventListener('change', requestDraw)
    schedule.current = requestDraw
    resize()
    return () => {
      schedule.current = () => {}
      cancelAnimationFrame(frame)
      resizeObserver.disconnect()
      intersectionObserver.disconnect()
      controls?.dispose()
      element.removeEventListener('webglcontextlost', loseContext)
      element.removeEventListener('webglcontextrestored', restoreContext)
      document.removeEventListener('visibilitychange', requestDraw)
      reducedMotion.removeEventListener('change', requestDraw)
      controller.abort()
      remoteRig?.dispose()
      rig.dispose()
      props.dispose()
      shadowGeometry.dispose()
      shadowMaterial.dispose()
      renderer.dispose()
    }
  }, [portrait, bust, interactive, modelId, faceVersion, framing]) // eslint-disable-line react-hooks/exhaustive-deps

  return <div ref={container} className="relative h-full w-full">
    <canvas ref={canvas} className={`block h-full w-full ${interactive ? 'cursor-grab active:cursor-grabbing' : ''} ${unavailable ? 'invisible' : ''}`} />
    {unavailable && <div className="absolute inset-0">{fallback}</div>}
    {modelId && !ready && !unavailable && !modelUnavailable && posterOf(modelId, framing) && (
      <img src={posterOf(modelId, framing)} alt="" aria-hidden className="pointer-events-none absolute inset-0 h-full w-full object-contain" />
    )}
    {modelUnavailable && !compact && <p className="absolute inset-x-0 bottom-1 px-2 text-center text-xs text-[var(--text-secondary)]">{tl('Modello Meshy non disponibile')}</p>}
    {interactive && hasFacialRig === false && <p className="pointer-events-none absolute inset-x-0 bottom-2 px-2 text-center text-xs text-[var(--text-secondary)]">{tl('Per il volto vivo apri questo modello in Meshy Lab dopo «Anima».')}</p>}
  </div>
}
