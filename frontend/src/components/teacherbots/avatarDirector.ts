import type { AvatarActivity } from './botAvatarMotion'
import type { AvatarEmotion } from './livingFace'
import type { CompanionScene } from '@/lib/api'

/**
 * Avatar director: what the avatar does in response to the conversation.
 *
 * Acts are either body clips of the shared library (Meshy avatars, retargeted) or procedural scenes with props
 * (writing, reading, painting, quiz host card…), which also work on the built-in mascots.
 */

export const CLIP_ACTS = [
  'hello', 'dance', 'sway', 'cheer', 'victory', 'agree', 'think', 'shrug', 'bow', 'phone', 'explain', 'present',
  'passion', 'tada', 'thumbs', 'jump', 'search', 'angry',
] as const
export const SCENE_ACTS = ['write', 'read', 'paint', 'type', 'quiz', 'coffee', 'music', 'sing', 'blackboard', 'chemistry', 'art', 'juggle'] as const
export type AvatarAct = typeof CLIP_ACTS[number] | typeof SCENE_ACTS[number]

export interface AvatarCue {
  act: AvatarAct | null
  scene?: CompanionScene
  emotion?: AvatarEmotion | null
  /** Keep playing until the next cue (work in progress, dancing); otherwise played once. */
  loop?: boolean
  /** Changes on every cue, so the same act can be replayed. */
  key: number
}

/** Procedural scene (with props) of an act, also the fallback of clip acts on rigs without the library. */
export function sceneFor(act: AvatarAct | null, hasClips: boolean): AvatarActivity | null {
  switch (act) {
    case 'blackboard': case 'chemistry': case 'art': case 'juggle': return act
    case 'write': return 'notes'
    case 'read': return 'reading'
    case 'type': return 'computer'
    case 'paint': return 'paint'
    case 'quiz': return 'quiz'
    case 'coffee': return 'coffee'
    case 'music': return 'music'
    case 'sing': return 'sing'
    case 'phone': return hasClips ? null : 'phone'
    case 'hello': return hasClips ? null : 'wave'
    case 'dance': case 'sway': return hasClips ? null : 'dance'
    default: return null
  }
}

let counter = 0
export const cue = (act: AvatarAct | null, emotion: AvatarEmotion | null = null, loop = false): AvatarCue =>
  ({ act, emotion, loop, key: ++counter })

const RULES: [RegExp, AvatarAct | null, AvatarEmotion | null, boolean?][] = [
  [/\b(salta|saltella|jump)\b/i, 'jump', 'happy'],
  [/\b(esulta|festeggi|evviva|urr[àa]|hurray|celebrat)/i, 'victory', 'laugh'],
  [/\b(ciao|salve|buongiorno|buonasera|buondì|hey|hello|hi)\b/i, 'hello', 'happy'],
  [/\b(grazie|ti ringrazio|thanks?|thank you)\b/i, 'bow', 'happy'],
  [/\b(bravo|bravissim|ottimo|perfetto|fantastic|eccellente|great|awesome)\b/i, 'thumbs', 'happy'],
  [/\b(barzelletta|battuta|fammi ridere|joke)\b/i, 'tada', 'laugh'],
  [/\b(canta|canzone|sing)\b/i, 'sing', 'happy'],
  [/\b(musica|music)\b/i, 'music', 'happy'],
  [/\b(caff[eè]|coffee)(?![\p{L}\p{N}_])/iu, 'coffee', 'happy'],
  [/\b(telefon|chiama|phone)\w*/i, 'phone', null],
  [/\b(arrabbia|furios|angry)\w*/i, 'angry', 'angry'],
  [/\b(non (lo )?so|boh|chiss[àa]|who knows)\b/i, 'shrug', 'curious'],
  [/\b(triste|piango|sono stanc|depress|sad)\w*/i, null, 'sad'],
  [/\b(wow|incredibile|davvero\?|sorpres)\w*/i, 'tada', 'surprised'],
  [/\b(quiz|verifica|domande a scelta|test)\b/i, 'quiz', 'happy', true],
  [/\b(lavagna|blackboard|chalkboard)\w*/i, 'blackboard', 'thinking', true],
  [/\b(chimica|esperiment[oi]|chemistry|chemical)\w*/i, 'chemistry', 'curious', true],
  [/\b(arte contemporanea|opera d.arte|contemporary art|artwork)\w*/i, 'art', 'curious', true],
  [/\b(disegn|diping|illustr|immagin|picture|image|draw|paint)\w*/i, 'paint', 'curious', true],
  [/\b(codice|programm|python|html|javascript|code)\w*/i, 'type', 'thinking', true],
  [/\b(leggi|riassum|documento|pdf|articolo|read|summar)\w*/i, 'read', 'thinking', true],
  [/\b(scrivi|scriver|lettera|email|testo|tema|write)\w*/i, 'write', 'thinking', true],
  [/\b(presenta|presentazione|slide|lezione|presentation|lesson)\w*/i, 'blackboard', 'thinking', true],
  [/\b(cerca|ricerca|trova|search|look up)\w*/i, 'search', 'curious', true],
  [/\b(spiega|spiegami|come funziona|perch[ée]|explain|why|how)\b/i, 'explain', 'curious'],
]

/** Reaction to what the user writes or says (null: no specific reaction). */
export function cueForUser(text: string): AvatarCue | null {
  for (const [pattern, act, emotion, loop] of RULES) if (pattern.test(text)) return cue(act, emotion, !!loop)
  return null
}

/** What the avatar does while a tool works (image, quiz, research…). */
export function cueForWork(mode: string): AvatarCue {
  switch (mode) {
    case 'image': return cue('paint', 'curious', true)
    case 'quiz': return cue('quiz', 'happy', true)
    case 'presentation': return cue('blackboard', 'thinking', true)
    case 'brochure': case 'html_page': return cue('type', 'thinking', true)
    case 'dispensa': case 'report': case 'tema': case 'writing_task': case 'teaching_protocol': case 'protocol': return cue('write', 'thinking', true)
    case 'analysis': case 'ocr': return cue('read', 'thinking', true)
    case 'dataset': return cue('type', 'thinking', true)
    case 'deep_research': case 'web_search': return cue('search', 'curious', true)
    case 'podcast': return cue('phone', 'happy', true)
    case 'calendar': return cue('write', 'thinking', true)
    default: return cue('think', 'thinking', true)
  }
}

/** Reaction once an answer is complete: celebrates finished work, reacts to the tone of the reply. */
export function cueForReply(text: string, made: boolean): AvatarCue | null {
  if (/\b(tristezza|triste|dolore|perdita|lutto|mi dispiace|purtroppo|sorry|unfortunately|sad|grief)\b/i.test(text)) return cue(null, 'sad')
  if (/\b(rabbia|arrabbiat[oa]|furios[oa]|indignat[oa]|ingiustizia|anger|angry|furious)\b/i.test(text)) return cue(null, 'angry')
  if (made) return cue('tada', 'happy')
  if (/\b(felice|felicit[àa]|gioia|lieto|lieta|complimenti|ottimo lavoro|ben fatto|happy|joy|well done)\b/i.test(text)) return cue(null, 'happy')
  if (/\b(sorprendente|sorpresa|straordinario|incredibile|surprising|amazing)\b/i.test(text)) return cue(null, 'surprised')
  return cue(null, 'neutral')
}
