import * as THREE from 'three'
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js'
import type { CompanionScene } from '@/lib/api'
import type { AvatarAccessory, BotAvatarStyle } from '@/lib/botAvatar'
import { avatarMotion, liveConversationMotion, coffeePour, type AvatarActivity, type AvatarPose } from './botAvatarMotion'

type Triple = [number, number, number]
const origin: Triple = [0, 0, 0]

function joint(parent: THREE.Object3D, position: Triple) {
  const group = new THREE.Group()
  group.position.set(...position)
  parent.add(group)
  return group
}

function part(parent: THREE.Object3D, geometry: THREE.BufferGeometry, material: THREE.Material, size: Triple, position: Triple) {
  const mesh = new THREE.Mesh(geometry, material)
  mesh.scale.set(...size)
  mesh.position.set(...position)
  parent.add(mesh)
  return mesh
}

export function createBotAvatarRig() {
  const root = new THREE.Group()
  const shoulders = joint(root, [0, 1.53, 0])
  const head = joint(shoulders, [0, 0.9, 0])
  const box = new RoundedBoxGeometry(1, 1, 1, 4, .18)
  const square = new RoundedBoxGeometry(1, 1, 1, 3, .075)
  const sphere = new THREE.SphereGeometry(.5, 28, 20)
  const body = new THREE.MeshStandardMaterial({ color: '#8c75e9' })
  const accent = new THREE.MeshStandardMaterial({ color: '#fbc66f', roughness: .48 })
  const jointMaterial = new THREE.MeshStandardMaterial({ color: '#282440', roughness: .62 })
  const screen = new THREE.MeshStandardMaterial({ color: '#171a2a', roughness: .26, metalness: .12 })
  const led = new THREE.MeshStandardMaterial({ color: '#bdf7ea', emissive: '#bdf7ea', emissiveIntensity: .34, roughness: .42 })
  const visorMaterial = new THREE.MeshStandardMaterial({ color: '#4d568b', roughness: .36, metalness: .26 })
  const cream = new THREE.MeshStandardMaterial({ color: '#fff2db', roughness: .8 })
  const earGeometry = new THREE.ConeGeometry(.5, 1, 24)
  const fox = joint(head, origin)
  const alien = joint(head, origin)
  for (const side of [-1, 1]) {
    const ear = part(fox, earGeometry, body, [.46, .62, .43], [side * .46, .54, -.08])
    ear.rotation.z = -side * .23
    const inner = part(fox, earGeometry, cream, [.23, .36, .12], [side * .47, .55, .081])
    inner.rotation.z = ear.rotation.z
    part(fox, sphere, cream, [.50, .335, .39], [side * .23, -.17, .40])
    part(fox, sphere, led, [.145, .181, .09], [side * .25, .085, .497])
    const eye = part(alien, sphere, led, [.235, .29, .118], [side * .28, .04, .476])
    eye.rotation.z = side * -.28
    const stalk = part(alien, box, body, [.10, .45, .10], [side * .365, .50, -.12])
    stalk.rotation.z = -side * .37
    part(alien, sphere, accent, [.222, .222, .22], [side * .444, .718, -.12])
    part(alien, sphere, accent, [.085, .061, .041], [side * .43, -.133, .44])
  }
  part(fox, sphere, screen, [.19, .115, .107], [0, -.085, .593])
  const tail = joint(root, [.31, 1.10, -.23])
  const tailMesh = part(tail, sphere, body, [.395, 1.03, .41], [.30, .055, -.207])
  tailMesh.rotation.z = -.80
  const tailTip = part(tail, sphere, cream, [.34, .42, .37], [.54, .31, -.208])
  tailTip.rotation.z = -.80
  const chest = part(shoulders, sphere, accent, [.51, .58, .12], [0, -.12, .326])

  part(shoulders, box, body, [1.01, .86, .65], [0, -.12, 0])
  part(shoulders, box, jointMaterial, [.75, .19, .45], [0, -.56, 0])
  const robot = joint(head, origin)
  const chestBadge = joint(shoulders, origin)
  part(chestBadge, box, jointMaterial, [.39, .19, .09], [0, -.02, .324])
  part(chestBadge, sphere, accent, [.121, .121, .045], [0, -.02, .382])
  part(shoulders, sphere, jointMaterial, [.31, .29, .31], [0, .35, 0])

  const arms = [-1, 1].map(side => {
    const upper = joint(shoulders, [side * .55, .1, 0])
    part(upper, sphere, accent, [.33, .33, .32], origin)
    part(upper, box, body, [.26, .4, .3], [0, -.23, 0])
    const elbow = joint(upper, [0, -.43, 0])
    part(elbow, sphere, jointMaterial, [.225, .23, .225], origin)
    part(elbow, box, body, [.29, .35, .29], [0, -.19, 0])
    part(elbow, box, accent, [.23, .19, .25], [0, -.39, .02])
    return { side, upper, elbow, hand: joint(elbow, [0, -.40, .04]) }
  })

  const legs = [-1, 1].map(side => {
    const leg = joint(root, [side * .26, .94, 0])
    part(leg, box, body, [.37, .39, .39], [0, -.19, 0])
    const knee = joint(leg, [0, -.43, 0])
    part(knee, sphere, accent, [.23, .23, .24], [0, 0, .06])
    part(knee, box, body, [.35, .28, .34], [0, -.14, 0])
    part(knee, box, jointMaterial, [.44, .24, .65], [0, -.34, .12])
    part(knee, box, accent, [.35, .075, .12], [0, -.325, .401])
    return { side, leg, knee }
  })

  const shell = part(head, box, body, [1.36, 1.02, .98], origin)
  const face = part(robot, box, screen, [1.12, .70, .31], [0, -.015, .408])
  for (const side of [-1, 1]) {
    part(robot, sphere, accent, [.20, .29, .29], [side * .68, -.045, -.025])
    part(robot, sphere, led, [.121, .161, .065], [side * .225, .072, .548])
  }
  part(robot, box, accent, [.33, .062, .08], [0, .375, .443])
  const mouth = part(head, sphere, led, [.235, .026, .035], [0, -.164, .564])

  const accessory: Record<AvatarAccessory, THREE.Group> = {
    antenna: joint(head, [0, .49, -.09]),
    visor: joint(head, [0, .221, .555]),
    headphones: joint(head, [0, .08, -.05]),
    scarf: joint(shoulders, [0, .37, .092]),
    backpack: joint(shoulders, [0, -.12, -.407]),
  }
  const antenna = part(accessory.antenna, box, jointMaterial, [.055, .23, .055], [.13, .078, 0])
  antenna.rotation.z = -.26
  part(accessory.antenna, sphere, accent, [.15, .15, .15], [.162, .205, 0])
  part(accessory.visor, box, visorMaterial, [1.05, .09, .12], origin)
  part(accessory.visor, box, accent, [.87, .022, .02], [0, .016, .062])
  const band = new THREE.TorusGeometry(.66, .045, 10, 48, Math.PI)
  part(accessory.headphones, band, jointMaterial, [1.065, .76, 1], origin)
  for (const side of [-1, 1]) {
    part(accessory.headphones, box, accent, [.23, .40, .37], [side * .702, -.13, .065])
    part(accessory.headphones, box, jointMaterial, [.065, .299, .31], [side * .802, -.13, .065])
  }
  part(accessory.scarf, box, accent, [.62, .19, .60], origin)
  const scarfTail = part(accessory.scarf, box, accent, [.19, .43, .085], [.27, -.20, .30])
  scarfTail.rotation.z = .24
  part(accessory.backpack, box, accent, [.64, .70, .37], origin)
  part(accessory.backpack, box, jointMaterial, [.4, .22, .074], [0, .08, -.187])
  for (const side of [-1, 1]) part(accessory.backpack, box, jointMaterial, [.068, .57, .08], [side * .31, .03, .747])

  let hasHeadphones = false
  function applyStyle(style: BotAvatarStyle) {
    body.color.set(style.body_color)
    accent.color.set(style.accent_color)
    led.color.set(style.eye_color)
    const robotic = !style.mascot || style.mascot === 'robot'
    led.emissive.copy(led.color)
    led.emissiveIntensity = robotic ? .34 : .05
    robot.visible = chestBadge.visible = robotic
    chest.visible = !robotic
    fox.visible = tail.visible = style.mascot === 'fox'
    alien.visible = style.mascot === 'alien'
    mouth.position.set(0, robotic ? -.164 : -.245, robotic ? .564 : style.mascot === 'fox' ? .587 : .505)
    body.roughness = { matte: .9, plastic: .31, metal: .26 }[style.finish]
    body.metalness = style.finish === 'metal' ? .64 : .04
    shell.geometry = style.head === 'square' ? square : robotic ? box : sphere
    const [headWidth, headHeight, headDepth] = style.head === 'helmet' ? [1.42, 1.16, 1.04] : [1.36, 1.02, .98]
    shell.scale.set(headWidth, headHeight, headDepth)
    face.scale.y = style.head === 'helmet' ? .77 : .70
    const [width, height, depth] = { compact: [1.08, .89, 1.04], standard: [1, 1, 1], slender: [.85, 1.05, .93] }[style.build]
    root.scale.set(width, height, depth)
    for (const name of Object.keys(accessory) as AvatarAccessory[]) accessory[name].visible = style.accessories.includes(name)
    hasHeadphones = accessory.headphones.visible
  }

  function pose(mode: AvatarPose, activity: AvatarActivity | null, time: number, loudness: number, rounding: number, blend: number, reduced: boolean, gentle = false) {
    const motion = avatarMotion(mode, activity, time, loudness, reduced)
    head.rotation.set(THREE.MathUtils.lerp(head.rotation.x, motion.head.x, blend),
      THREE.MathUtils.lerp(head.rotation.y, motion.head.y, blend), THREE.MathUtils.lerp(head.rotation.z, motion.head.z, blend))
    root.position.x = THREE.MathUtils.lerp(root.position.x, motion.shift, blend)
    root.position.y = THREE.MathUtils.lerp(root.position.y, motion.lift, blend)
    shoulders.rotation.set(THREE.MathUtils.lerp(shoulders.rotation.x, motion.torso.x, blend),
      THREE.MathUtils.lerp(shoulders.rotation.y, motion.torso.y, blend), THREE.MathUtils.lerp(shoulders.rotation.z, motion.torso.z, blend))
    if (gentle) {
      const subtle = liveConversationMotion(mode, time, loudness)
      head.rotation.set(subtle.head.x, subtle.head.y, subtle.head.z)
      shoulders.rotation.set(subtle.torso.x, subtle.torso.y, subtle.torso.z)
    }
    tail.rotation.y = motion.torso.z * 3
    accessory.headphones.visible = hasHeadphones || activity === 'music'
    for (const { side, upper, elbow } of arms) {
      const arm = motion.arm(side)
      upper.rotation.x = THREE.MathUtils.lerp(upper.rotation.x, arm.upperX, blend)
      upper.rotation.z = THREE.MathUtils.lerp(upper.rotation.z, arm.upperZ, blend)
      elbow.rotation.x = THREE.MathUtils.lerp(elbow.rotation.x, arm.elbowX, blend)
      elbow.rotation.z = THREE.MathUtils.lerp(elbow.rotation.z, arm.elbowZ, blend)
      if (gentle) {
        const subtle = liveConversationMotion(mode, time, loudness).arm(side)
        upper.rotation.x = THREE.MathUtils.lerp(upper.rotation.x, (mode === 'listening' ? 0 : arm.upperX) + subtle.x, blend)
        upper.rotation.z = THREE.MathUtils.lerp(upper.rotation.z, (mode === 'listening' ? 0 : arm.upperZ) + subtle.z, blend)
        elbow.rotation.x = THREE.MathUtils.lerp(elbow.rotation.x, (mode === 'listening' ? 0 : arm.elbowX) + subtle.elbow, blend)
      }
    }
    for (const { side, leg, knee } of legs) {
      const step = motion.leg(side)
      leg.rotation.x = THREE.MathUtils.lerp(leg.rotation.x, step.hipX, blend)
      leg.rotation.z = THREE.MathUtils.lerp(leg.rotation.z, step.hipZ, blend)
      knee.rotation.x = THREE.MathUtils.lerp(knee.rotation.x, step.kneeX, blend)
    }
    mouth.scale.x = THREE.MathUtils.lerp(mouth.scale.x, .235 - motion.mouth * rounding * .08, blend)
    mouth.scale.y = THREE.MathUtils.lerp(mouth.scale.y, .026 + motion.mouth * .182, blend)
  }

  function dispose() {
    for (const geometry of [box, square, sphere, band, earGeometry]) geometry.dispose()
    for (const material of [body, accent, jointMaterial, screen, led, visorMaterial, cream]) material.dispose()
  }

  return { root, hand: arms[1].hand, applyStyle, pose, dispose }
}

export function createAvatarProps() {
  const root = new THREE.Group()
  const box = new RoundedBoxGeometry(1, 1, 1, 2, .08)
  const sphere = new THREE.SphereGeometry(.5, 16, 12)
  const cylinder = new THREE.CylinderGeometry(.5, .43, 1, 24)
  const handle = new THREE.TorusGeometry(.5, .105, 8, 24)
  const dark = new THREE.MeshStandardMaterial({ color: '#303548', roughness: .52 })
  const wood = new THREE.MeshStandardMaterial({ color: '#a7754a', roughness: .88 })
  const grain = new THREE.MeshStandardMaterial({ color: '#785237', roughness: .92 })
  const paper = new THREE.MeshStandardMaterial({ color: '#fff1d2', roughness: .8 })
  const screen = new THREE.MeshStandardMaterial({ color: '#5ccbd3', emissive: '#347f92', emissiveIntensity: .28 })
  const gold = new THREE.MeshStandardMaterial({ color: '#edb450', roughness: .62 })
  const porcelain = new THREE.MeshStandardMaterial({ color: '#cfebeb', roughness: .34 })
  const coffee = new THREE.MeshStandardMaterial({ color: '#71391e', roughness: .4 })
  const steam = new THREE.MeshBasicMaterial({ color: '#fff8ec', transparent: true, opacity: .46, depthWrite: false })
  const silver = new THREE.MeshStandardMaterial({ color: '#9aafbd', roughness: .48, metalness: .44 })

  const desk = joint(root, [0, 1.03, .79])
  const surfaceY = desk.position.y + .05
  part(desk, box, wood, [1.54, .10, .70], origin)
  part(desk, box, grain, [1.45, .16, .08], [0, -.09, .27])
  for (const side of [-1, 1]) part(desk, box, wood, [.14, .96, .16], [side * .64, -.50, .15])
  part(desk, box, gold, [.08, .045, .023], [.26, -.085, .32])
  for (let line = 0; line < 6; line += 1) {
    part(desk, box, grain, [.92 + .28 * Math.sin(line * 2.4), .002, .008], [Math.sin(line) * .15, .051, -.26 + line * .10])
  }

  const laptop = joint(desk, [-.08, .07, .008])
  part(laptop, box, dark, [.88, .055, .44], origin)
  part(laptop, box, gold, [.69, .015, .23], [0, .026, .035])
  const monitor = joint(laptop, [0, .025, .201])
  monitor.rotation.x = .27
  part(monitor, box, dark, [.88, .52, .061], [0, .25, 0])
  part(monitor, box, screen, [.76, .414, .034], [0, .27, -.033])

  const notepad = joint(desk, [.32, .057, -.01])
  notepad.rotation.y = -.16
  part(notepad, box, paper, [.65, .025, .45], origin)
  const lines = Array.from({ length: 5 }, (_, row) => {
    const start = joint(notepad, [-.25, .014, -.14 + row * .066])
    const stroke = part(start, box, dark, [.40 + .07 * Math.cos(row * 2), .009, .014], [.20, 0, 0])
    stroke.rotation.y = row % 2 ? -.02 : .025
    return start
  })
  const pen = joint(root, origin)
  part(pen, cylinder, dark, [.041, .27, .041], [0, .005, 0])
  part(pen, cylinder, gold, [.050, .065, .050], [0, .113, 0])
  part(pen, cylinder, silver, [.025, .062, .025], [0, -.151, 0])
  pen.rotation.set(-.26, 0, .34)

  const phone = joint(root, origin)
  part(phone, box, dark, [.15, .26, .063], origin)
  part(phone, box, screen, [.112, .20, .018], [0, 0, -.032])
  phone.rotation.z = -.2

  const cup = joint(desk, [-.065, .05, -.13])
  part(cup, cylinder, paper, [.40, .036, .40], [0, .023, 0])
  part(cup, cylinder, porcelain, [.26, .22, .26], [0, .14, 0])
  part(cup, cylinder, coffee, [.216, .013, .216], [0, .25, 0])
  part(cup, handle, porcelain, [.115, .14, .12], [-.137, .145, 0])
  const pot = joint(root, origin)
  part(pot, cylinder, silver, [.34, .27, .30], [0, .03, 0])
  part(pot, cylinder, dark, [.29, .045, .28], [0, .18, 0])
  part(pot, sphere, dark, [.095, .070, .095], [0, .22, 0])
  part(pot, handle, dark, [.18, .24, .12], [.20, .04, 0])
  const spout = part(pot, cylinder, silver, [.098, .23, .098], [-.20, .08, 0])
  spout.rotation.z = 1.02
  const lip = joint(pot, [-.30, .14, 0])
  const stream = part(root, cylinder, coffee, [.029, 1, .029], origin)
  const vapour = Array.from({ length: 3 }, () => part(cup, sphere, steam, [.047, .10, .047], [0, .27, 0]))
  const pourStart = new THREE.Vector3()
  const pourEnd = new THREE.Vector3()
  const streamDirection = new THREE.Vector3()
  const up = new THREE.Vector3(0, 1, 0)

  const mic = joint(root, origin)
  part(mic, cylinder, dark, [.085, .27, .085], [0, .08, 0])
  part(mic, sphere, silver, [.15, .14, .15], [0, .245, 0])
  mic.rotation.z = .23
  const musicNotes = [-1, 1].map(side => {
    const note = joint(root, [side * .78, 2.42, .53])
    part(note, sphere, gold, [.15, .10, .077], origin)
    part(note, box, gold, [.031, .22, .040], [.065, .09, 0])
    const flag = part(note, box, gold, [.126, .034, .04], [.11, .185, 0])
    flag.rotation.z = -.43
    return note
  })

  const book = joint(root, origin)
  const bookPage = [-1, 1].map(side => {
    const cover = joint(book, origin)
    cover.rotation.z = side * -.21
    part(cover, box, dark, [.38, .36, .052], [side * .19, 0, 0])
    part(cover, box, paper, [.332, .316, .034], [side * .18, .013, -.035])
    return cover
  })
  book.rotation.x = -.35

  // Quiz host card: a clipboard with a question sheet and a bright header.
  const accent = new THREE.MeshStandardMaterial({ color: '#e85c8d', roughness: .55 })
  const clipboard = joint(root, origin)
  part(clipboard, box, wood, [.40, .54, .03], origin)
  part(clipboard, box, paper, [.34, .44, .012], [0, -.025, .02])
  part(clipboard, box, accent, [.30, .07, .014], [0, .14, .028])
  part(clipboard, box, silver, [.16, .05, .04], [0, .27, .015])
  for (let row = 0; row < 3; row += 1) part(clipboard, box, dark, [.22 - row * .03, .018, .014], [-.02, .04 - row * .09, .028])

  // Painting: a canvas on an easel beside the avatar, coloured strokes appearing, and a brush in hand.
  const easel = joint(root, [1.05, 1.55, .55])
  easel.rotation.y = -.55
  part(easel, box, wood, [.06, 1.7, .06], [-.32, -.55, -.05])
  part(easel, box, wood, [.06, 1.7, .06], [.32, -.55, -.05])
  part(easel, box, paper, [.86, .66, .03], origin)
  const paints = ['#e85c8d', '#4f8de0', '#f2b84b', '#3fb68b'].map(color => new THREE.MeshStandardMaterial({ color, roughness: .7 }))
  const strokes = Array.from({ length: 7 }, (_, index) => {
    const start = joint(easel, [-.33, .22 - index * .07, .02])
    start.rotation.z = Math.sin(index * 1.7) * .25
    const length = .5 + .15 * Math.sin(index * 2.3)
    const ink = part(start, box, paints[index % paints.length], [length, .05, .01], [length / 2, 0, 0])
    return { start, ink, length }
  })
  const brush = joint(root, origin)
  part(brush, cylinder, wood, [.035, .36, .035], [0, .05, 0])
  part(brush, cylinder, silver, [.045, .06, .045], [0, -.15, 0])
  const tip = part(brush, cylinder, paints[0], [.05, .09, .05], [0, -.22, 0])
  brush.rotation.set(.5, 0, .5)

  const chalkboard = joint(root, [1.05, 1.65, .55])
  chalkboard.rotation.y = -.45
  const boardGreen = new THREE.MeshStandardMaterial({ color: '#f5f7f8', roughness: .75 })
  part(chalkboard, box, wood, [1.05, .86, .08], origin)
  part(chalkboard, box, boardGreen, [.96, .77, .025], [0, 0, .05])
  const chalkLines = Array.from({ length: 4 }, (_, row) => {
    const line = joint(chalkboard, [-.38, .25 - row * .16, .07])
    part(line, box, dark, [.55 - row * .06, .018, .012], [.27, 0, 0])
    return line
  })
  const chalk = joint(root, origin)
  part(chalk, cylinder, dark, [.035, .16, .035], origin)
  chalk.rotation.z = .6

  const laboratory = joint(desk, origin)
  const liquidBlue = new THREE.MeshStandardMaterial({ color: '#46bbcb', roughness: .3 })
  const liquidPink = new THREE.MeshStandardMaterial({ color: '#e85c8d', roughness: .3 })
  part(laboratory, cylinder, liquidBlue, [.20, .26, .20], [-.25, .18, 0])
  part(laboratory, cylinder, paper, [.23, .035, .23], [-.25, .32, 0])
  part(laboratory, cylinder, liquidPink, [.18, .18, .18], [.18, .14, .02])
  const bubbles = Array.from({ length: 3 }, () => part(laboratory, sphere, liquidBlue, [.06, .06, .06], origin))
  const flask = joint(root, origin)
  part(flask, sphere, liquidPink, [.20, .24, .20], origin)
  part(flask, cylinder, paper, [.08, .16, .08], [0, .15, 0])

  const artwork = joint(root, [1.05, 1.65, .55])
  artwork.rotation.y = -.45
  part(artwork, box, wood, [1.00, .82, .06], origin)
  part(artwork, box, paper, [.92, .74, .02], [0, 0, .04])
  part(artwork, sphere, paints[0], [.36, .36, .025], [-.18, .09, .06])
  const artStripe = part(artwork, box, paints[1], [.57, .12, .02], [.12, -.15, .06])
  artStripe.rotation.z = .45
  part(artwork, sphere, paints[2], [.20, .20, .025], [.22, .18, .07])

  const jugglingBalls = paints.slice(0, 3).map(material => part(root, sphere, material, [.18, .18, .18], origin))
  const brushTarget = new THREE.Vector3()
  const brushDirection = new THREE.Vector3(0, -1, 0)

  function show(activity: AvatarActivity | null, hand: THREE.Object3D, time: number, scene?: CompanionScene) {
    const frames = scene?.kind === 'juggle' ? scene.frames : undefined
    for (const [index, ball] of jugglingBalls.entries()) {
      ball.visible = activity === 'juggle' && !!frames?.length
      if (!ball.visible || !frames?.length) continue
      const at = ((time * .38 + index / jugglingBalls.length) % 1) * frames.length
      const first = frames[Math.floor(at)]
      const next = frames[(Math.floor(at) + 1) % frames.length]
      const fraction = at % 1
      ball.position.set(THREE.MathUtils.lerp(first[0], next[0], fraction) * .55,
        1.65 + THREE.MathUtils.lerp(first[1], next[1], fraction) * .75, .65)
    }

    chalkboard.visible = chalk.visible = activity === 'blackboard'
    artwork.visible = activity === 'art'
    laboratory.visible = flask.visible = activity === 'chemistry'
    if (chalk.visible) {
      hand.getWorldPosition(chalk.position)
      for (const [index, line] of chalkLines.entries()) line.scale.x = THREE.MathUtils.clamp((time - index * 1.2) * 1.2, .001, 1)
    }
    if (flask.visible) {
      hand.getWorldPosition(flask.position)
      flask.rotation.z = .25 + .2 * Math.sin(time * 1.2)
      for (const [index, bubble] of bubbles.entries()) {
        const rise = (time * .45 + index / bubbles.length) % 1
        bubble.position.set(-.25 + .05 * Math.sin(rise * 5 + index), .34 + rise * .28, 0)
        bubble.scale.setScalar(Math.sin(rise * Math.PI))
      }
    }
    clipboard.visible = activity === 'quiz'
    easel.visible = brush.visible = activity === 'paint'
    if (clipboard.visible) {
      hand.getWorldPosition(clipboard.position)
      clipboard.position.y += .12
      clipboard.position.z += .14
      clipboard.rotation.set(-.25, -.35, .08)
    }
    if (brush.visible) {
      hand.getWorldPosition(brush.position)
      brush.position.y -= .05
      brush.rotation.set(.5, 0, .5)
      tip.material = paints[Math.floor(time / 1.4) % paints.length]
      const sequence = scene?.kind === 'paint' ? scene.strokes : undefined
      for (const [index, { start, ink, length }] of strokes.entries()) {
        const stroke = sequence?.[index]
        const progress = (time - (stroke?.start ?? (.4 + .7 * index))) / (stroke?.duration ?? .625)
        const angle = stroke?.angle ?? Math.sin(index * 1.7) * .25
        start.rotation.z = angle
        start.position.x = -.33 + (stroke?.reverse ? length * Math.cos(angle) : 0)
        start.position.y = .22 - index * .07 + (stroke?.reverse ? length * Math.sin(angle) : 0)
        start.scale.x = (stroke?.reverse ? -1 : 1) * THREE.MathUtils.clamp(progress, .001, 1)
        ink.material = paints[stroke?.color ?? index % paints.length]
        if (stroke && progress >= 0 && progress <= 1) {
          tip.material = ink.material
          start.localToWorld(brushTarget.set(length, 0, 0))
          brushTarget.sub(brush.position).normalize()
          brush.quaternion.setFromUnitVectors(brushDirection, brushTarget)
        }
      }
    }
    desk.visible = activity === 'computer' || activity === 'notes' || activity === 'coffee' || activity === 'chemistry'
    laptop.visible = activity === 'computer'
    notepad.visible = pen.visible = activity === 'notes'
    cup.visible = pot.visible = activity === 'coffee'
    stream.visible = false
    phone.visible = activity === 'phone'
    mic.visible = activity === 'sing'
    book.visible = activity === 'reading'

    if (phone.visible) hand.getWorldPosition(phone.position)
    if (pen.visible) {
      hand.getWorldPosition(pen.position)
      pen.position.y = Math.max(surfaceY + .15, pen.position.y - .04)
      pen.position.z += .06
      for (const [row, line] of lines.entries()) line.scale.x = THREE.MathUtils.clamp((time - .45 - .86 * row) * 1.44, .001, 1)
    }
    if (pot.visible) {
      const flow = coffeePour(time)
      hand.getWorldPosition(pot.position)
      pot.position.x -= .075 * flow
      pot.position.y += .08 + .26 * flow
      pot.position.z += .07
      pot.rotation.z = .76 * flow
      lip.getWorldPosition(pourStart)
      cup.getWorldPosition(pourEnd).y += .255
      streamDirection.subVectors(pourStart, pourEnd)
      stream.visible = flow > .35 && streamDirection.y > .025
      if (stream.visible) {
        stream.position.copy(pourEnd).lerp(pourStart, .5)
        stream.scale.y = streamDirection.length()
        stream.quaternion.setFromUnitVectors(up, streamDirection.normalize())
      }
      for (const [index, plume] of vapour.entries()) {
        const rise = (time * .65 + index / vapour.length) % 1
        plume.visible = time > 1.7
        plume.position.set(Math.sin(rise * 5 + index) * .075, .29 + rise * .28, 0)
        plume.scale.setScalar(Math.sin(rise * Math.PI))
      }
    }
    if (mic.visible) {
      hand.getWorldPosition(mic.position)
      mic.position.y += .055
    }
    for (const [index, note] of musicNotes.entries()) {
      note.visible = mic.visible
      const drift = (time * .54 + index * .5) % 1
      note.position.y = 2.28 + drift * .55
      note.rotation.z = Math.sin(time * 2 + index) * .16
      note.scale.setScalar(.7 + .30 * Math.sin(drift * Math.PI))
    }
    if (book.visible) {
      hand.getWorldPosition(book.position)
      book.position.x *= .20
      book.position.y += .10
      book.position.z += .05
      bookPage[1].rotation.y = .16 + .22 * Math.sin(time * 2.2) ** 6
    }
  }

  return { root, show, dispose: () => {
    for (const geometry of [box, sphere, cylinder, handle]) geometry.dispose()
    for (const material of [dark, wood, grain, paper, screen, gold, porcelain, coffee, steam, silver, accent, boardGreen, liquidBlue, liquidPink, ...paints]) material.dispose()
  } }
}
