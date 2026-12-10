export type AvatarPose = 'idle' | 'listening' | 'thinking' | 'speaking'

export const AVATAR_ACTIVITIES = ['coffee', 'notes', 'dance', 'sing', 'reading', 'wave', 'computer', 'phone', 'music'] as const
/** Idle scenes cycle through AVATAR_ACTIVITIES; `quiz` and `paint` are only played on cue (quiz host card, painting). */
export type AvatarActivity = typeof AVATAR_ACTIVITIES[number] | 'quiz' | 'paint'

const ease = (value: number) => {
  const progress = Math.max(0, Math.min(1, value))
  return progress * progress * (3 - 2 * progress)
}

export function coffeePour(time: number) {
  return ease((time - 0.9) / 0.85) * ease((4.9 - time) / 0.9)
}

/** Small, continuous gestures for live conversation, in radians. */
export function liveConversationMotion(mode: AvatarPose, time: number, loudness: number) {
  const speaking = mode === 'speaking'
  const energy = speaking ? .55 + .45 * Math.max(0, Math.min(1, loudness)) : .28
  const sway = Math.sin(time * .9)
  const nod = Math.sin(time * 1.4)
  return {
    head: { x: .035 * energy * nod, y: .065 * energy * sway, z: .035 * energy * Math.sin(time * .7) },
    torso: { x: .018 * energy * nod, y: .055 * energy * Math.sin(time * .65), z: .018 * energy * sway },
    arm(side: number) {
      const gesture = energy * (.55 + .45 * Math.sin(time * 1.1 + side * .65))
      return { x: -.09 * gesture, z: side * .10 * gesture, elbow: -.06 * gesture }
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
  const focused = typing || notes || pouring || reading
  const phase = reduced ? 0 : time
  const beat = Math.sin(phase * (dancing ? 5.2 : music ? 4.1 : 1.65))
  const emphasis = reduced || !speaking ? 0 : loudness * .7 + .28 * (Math.sin(phase * 3.8) + 1)
  const lead = Math.sin(phase * 1.35)
  const pour = pouring ? coffeePour(phase) : 0
  const lean = focused ? .14 : mode === 'listening' ? .06 : -.11 * emphasis
  const songPhrase = singing && !reduced ? Math.sin(phase * 4.4) ** 2 * (.45 + .40 * Math.sin(phase * 1.05) ** 2) : 0
  const mouth = Math.max(loudness, songPhrase)

  return {
    head: {
      x: (focused ? .18 : painting ? .06 : hosting ? -.04 : singing ? -.09 : 0) + beat * (music || dancing ? .11 : .04) + emphasis * .16,
      y: (calling ? .19 : pouring ? -.16 : painting ? -.32 : hosting ? .12 * Math.sin(phase * .9) : mode === 'thinking' && !typing ? .12 : 0) + lead * (speaking || singing ? .20 : .11),
      z: (calling ? .20 : mode === 'listening' ? -.13 : 0) + beat * (music || dancing ? .13 : .055),
    },
    torso: { x: lean + beat * .035, y: lead * (dancing ? .27 : speaking || singing ? .16 : .055), z: beat * (music || dancing ? .13 : .045) },
    shift: beat * (dancing ? .27 : music ? .10 : focused ? .018 : .045),
    lift: Math.abs(beat) * (dancing ? .13 : music ? .082 : focused ? .009 : .025),
    mouth,
    arm(side: number) {
      const activeHand = side === 1
      const gesture = emphasis * (.68 + side * lead * .32)
      if (pouring && activeHand) return { upperX: -.61 - pour * .25, upperZ: .20 - pour * .30, elbowX: -1.10 - pour * .26, elbowZ: -.17 * pour }
      if (dancing) return { upperX: -.27 - side * beat * .54, upperZ: side * (.75 + side * beat * .52), elbowX: -.96 + .46 * side * beat, elbowZ: side * .17 }
      if (singing && activeHand) return { upperX: -.84, upperZ: -.06, elbowX: -1.97 + lead * .09, elbowZ: -.24 }
      if (singing) return { upperX: -.35 - songPhrase * .40, upperZ: -.36 - songPhrase * .42, elbowX: -.67, elbowZ: -.12 }
      if (reading) return { upperX: -.70, upperZ: -side * .14, elbowX: -1.29 + (activeHand ? lead * .13 : 0), elbowZ: -side * .16 }
      if (hosting && activeHand) return { upperX: -.78, upperZ: .06, elbowX: -1.52 + lead * .06, elbowZ: -.30 }
      if (hosting) return { upperX: -.32 - lead * .22, upperZ: side * (.30 + .12 * Math.sin(phase * 2.1)), elbowX: -.95, elbowZ: side * .1 }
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
