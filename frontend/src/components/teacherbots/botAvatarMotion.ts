export type AvatarPose = 'idle' | 'listening' | 'thinking' | 'speaking'

export const AVATAR_ACTIVITIES = ['coffee', 'notes', 'blackboard', 'chemistry', 'art', 'sing', 'reading', 'wave', 'computer', 'phone', 'music'] as const
/** Idle scenes cycle through AVATAR_ACTIVITIES; `quiz` and `paint` are only played on cue (quiz host card, painting). */
export type AvatarActivity = typeof AVATAR_ACTIVITIES[number] | 'quiz' | 'paint' | 'dance' | 'juggle'

const ease = (value: number) => {
  const progress = Math.max(0, Math.min(1, value))
  return progress * progress * (3 - 2 * progress)
}

export function coffeePour(time: number) {
  return ease((time - 0.9) / 0.85) * ease((4.9 - time) / 0.9)
}

/** Slow transitions between listening, scratching the head and folding the arms. */
function listeningGestures(time: number) {
  const cycle = time % 24
  const window = (start: number, end: number) => ease((cycle - start) / 1.2) * ease((end - cycle) / 1.2)
  return { scratch: window(5, 10), folded: window(13, 22), nod: Math.sin(time * 1.8) }
}

/** Small, continuous gestures for live conversation, in radians. */
export function liveConversationMotion(mode: AvatarPose, time: number, loudness: number) {
  const speaking = mode === 'speaking'
  const listening = mode === 'listening' ? listeningGestures(time) : null
  const energy = speaking ? .6 + .4 * Math.max(0, Math.min(1, loudness)) : mode === 'thinking' ? .48 : .38
  const sway = Math.sin(time * .58) + .23 * Math.sin(time * .94 + .7)
  const nod = Math.sin(time * .88 + .4) + .2 * Math.sin(time * 1.43)
  return {
    head: { x: .035 * energy * nod + (listening?.nod ?? 0) * .075, y: .065 * energy * sway, z: .035 * energy * Math.sin(time * .7) },
    torso: { x: .035 * energy * nod, y: .075 * energy * Math.sin(time * .48), z: .05 * energy * sway },
    arm(side: number) {
      const gesture = energy * (.55 + .3 * Math.sin(time * .75 + side * .8) + .15 * Math.sin(time * 1.2 - side))
      const scratch = side === 1 ? listening?.scratch ?? 0 : 0
      const folded = listening?.folded ?? 0
      return { x: -.16 * gesture - 1.3 * scratch - .85 * folded, z: side * .15 * gesture + (.8 + .1 * Math.sin(time * 5)) * scratch - side * .32 * folded, elbow: -.13 * gesture - 1.7 * scratch - 1.35 * folded }
    },
  }
}

export function avatarMotion(mode: AvatarPose, activity: AvatarActivity | null, time: number, loudness: number, reduced: boolean) {
  const speaking = mode === 'speaking' || loudness > .08
  const typing = activity === 'computer'
  const calling = activity === 'phone'
  const music = activity === 'music'
  const notes = activity === 'notes'
  const pouring = activity === 'coffee'
  const dancing = activity === 'dance'
  const singing = activity === 'sing'
  const reading = activity === 'reading'
  const hosting = activity === 'quiz'
  const painting = activity === 'paint'
  const blackboard = activity === 'blackboard'
  const chemistry = activity === 'chemistry'
  const art = activity === 'art'
  const focused = typing || notes || pouring || reading || chemistry
  const phase = reduced ? 0 : time
  const listening = mode === 'listening' && !activity && !reduced ? listeningGestures(phase) : null
  const beat = Math.sin(phase * (dancing ? 5.2 : music ? 4.1 : 1.65))
  const emphasis = reduced || !speaking ? 0 : loudness * .7 + .28 * (Math.sin(phase * 3.8) + 1)
  const lead = Math.sin(phase * 1.35)
  const pour = pouring ? coffeePour(phase) : 0
  const lean = focused ? .14 : mode === 'listening' ? .06 : -.11 * emphasis
  const songPhrase = singing && !reduced ? Math.sin(phase * 4.4) ** 2 * (.45 + .40 * Math.sin(phase * 1.05) ** 2) : 0
  const mouth = Math.max(loudness, songPhrase)

  return {
    head: {
      x: (focused ? .18 : painting ? .06 : hosting ? -.04 : singing ? -.09 : 0) + (listening?.nod ?? 0) * .09 + beat * (music || dancing ? .11 : .04) + emphasis * .16,
      y: (calling ? .19 : pouring ? -.16 : painting || blackboard || art ? -.32 : hosting ? .12 * Math.sin(phase * .9) : mode === 'thinking' && !typing ? .12 : 0) + lead * (speaking || singing ? .20 : .11),
      z: (calling ? .20 : mode === 'listening' ? -.13 : 0) + beat * (music || dancing ? .13 : .055),
    },
    torso: { x: lean + beat * .035, y: lead * (dancing ? .27 : speaking || singing ? .16 : .055), z: beat * (music || dancing ? .13 : .045) },
    shift: beat * (dancing ? .27 : music ? .10 : focused ? .018 : .045),
    lift: Math.abs(beat) * (dancing ? .13 : music ? .082 : focused ? .009 : .025),
    mouth,
    arm(side: number) {
      const activeHand = side === 1
      const gesture = emphasis * (.68 + side * lead * .32)
      if (listening) {
        const scratch = activeHand ? listening.scratch : 0
        const folded = listening.folded
        return { upperX: -.08 - 1.3 * scratch - .85 * folded, upperZ: side * .17 + (.8 + .1 * Math.sin(phase * 5)) * scratch - side * .32 * folded, elbowX: -.23 - 1.7 * scratch - 1.35 * folded, elbowZ: -side * .25 * folded }
      }
      if (activity === 'juggle') {
        const toss = Math.sin(phase * 2.4 + (activeHand ? 0 : Math.PI))
        return { upperX: -.75 + .14 * toss, upperZ: side * (.25 + .08 * toss), elbowX: -1.05 - .22 * toss, elbowZ: -side * .1 }
      }
      if (pouring && activeHand) return { upperX: -.61 - pour * .25, upperZ: .20 - pour * .30, elbowX: -1.10 - pour * .26, elbowZ: -.17 * pour }
      if (dancing) return { upperX: -.27 - side * beat * .54, upperZ: side * (.75 + side * beat * .52), elbowX: -.96 + .46 * side * beat, elbowZ: side * .17 }
      if (singing && activeHand) return { upperX: -.84, upperZ: -.06, elbowX: -1.97 + lead * .09, elbowZ: -.24 }
      if (singing) return { upperX: -.35 - songPhrase * .40, upperZ: -.36 - songPhrase * .42, elbowX: -.67, elbowZ: -.12 }
      if (reading) return { upperX: -.70, upperZ: -side * .14, elbowX: -1.29 + (activeHand ? lead * .13 : 0), elbowZ: -side * .16 }
      if (hosting && activeHand) return { upperX: -.78, upperZ: .06, elbowX: -1.52 + lead * .06, elbowZ: -.30 }
      if (hosting) return { upperX: -.32 - lead * .22, upperZ: side * (.30 + .12 * Math.sin(phase * 2.1)), elbowX: -.95, elbowZ: side * .1 }
      if (blackboard && activeHand) return { upperX: -1.35 + .10 * Math.sin(phase * 2), upperZ: .45 + .14 * Math.sin(phase * 1.4), elbowX: -.65 + .12 * Math.sin(phase * 2), elbowZ: .1 }
      if (chemistry && activeHand) return { upperX: -.70 - .18 * Math.sin(phase * 1.2), upperZ: .14, elbowX: -1.15 - .20 * Math.sin(phase * 1.2), elbowZ: -.15 }
      if (art && activeHand) return { upperX: -.48, upperZ: .15, elbowX: -1.55, elbowZ: -.15 }
      if (painting && activeHand) return { upperX: -1.25 + .16 * Math.sin(phase * 3.1), upperZ: .42 + .2 * Math.sin(phase * 1.7), elbowX: -.55 + .12 * Math.sin(phase * 3.1 + 1), elbowZ: .1 }
      if (painting) return { upperX: -.55, upperZ: side * .05, elbowX: -1.35, elbowZ: -side * .2 }
      if (activity === 'wave' && activeHand) return { upperX: -.71, upperZ: .95, elbowX: -1.82, elbowZ: .20 + .36 * Math.sin(phase * 7) }
      return {
        upperX: typing ? -.62 : calling && activeHand ? -.73 : notes ? -.40 : -.08 - gesture * .57 - beat * .09,
        upperZ: side * (calling && activeHand ? .22 : notes && activeHand ? -.17 : .17 + gesture * .40 + (music ? .22 : .05) * beat),
        elbowX: calling && activeHand ? -1.86 : typing ? -.93 + .17 * Math.sin(phase * 13 + side * 2.4)
          : notes && activeHand ? -.96 + .18 * Math.sin(phase * 8) : notes ? -.85 : -.23 - gesture * .93 - (music ? .19 * Math.abs(beat) : 0),
        elbowZ: notes && activeHand ? .23 * Math.sin(phase * 5) : side * gesture * .17,
      }
    },
    leg(side: number) {
      if (!dancing) return { hipX: 0, hipZ: 0, kneeX: 0 }
      const step = Math.max(0, side * beat)
      return { hipX: -.38 * step, hipZ: side * (.07 + .22 * step), kneeX: .54 * step }
    },
  }
}
