import api from '@/lib/api'
import { tl } from '@/i18n/tl'

export type AvatarAccessory = 'antenna' | 'visor' | 'headphones' | 'scarf' | 'backpack'
export type AvatarMascot = 'robot' | 'fox' | 'alien'

export interface BotAvatarStyle {
  enabled?: boolean | null
  mascot?: AvatarMascot
  model_id?: string | null
  body_color: string
  accent_color: string
  eye_color: string
  head: 'rounded' | 'square' | 'helmet'
  build: 'standard' | 'compact' | 'slender'
  finish: 'matte' | 'plastic' | 'metal'
  accessories: AvatarAccessory[]
}

export const MARINO_ID = '00000000-0000-4000-8000-000000000001'

export function avatarName(style?: BotAvatarStyle | null): string | undefined {
  if (style?.model_id === MARINO_ID) return 'Marino'
  if (style?.model_id) return undefined
  if (style?.mascot === 'fox') return tl('Volpe')
  if (style?.mascot === 'alien') return tl('Alieno')
  return tl('Robot')
}

export const DEFAULT_BOT_AVATAR: BotAvatarStyle = {
  mascot: 'robot',
  body_color: '#8c75e9',
  accent_color: '#fbc66f',
  eye_color: '#bdf7ea',
  head: 'rounded',
  build: 'standard',
  finish: 'plastic',
  accessories: [],
}

export const MARINO_AVATAR: BotAvatarStyle = { ...DEFAULT_BOT_AVATAR, model_id: MARINO_ID }

/** How a 3D avatar moves: `speed` scales the pace of clips and gestures, `amplitude` how far gestures reach (1 = as animated). */
export interface AvatarTemperament { speed: number; amplitude: number; fade: number }

export const DEFAULT_TEMPERAMENT: AvatarTemperament = { speed: .65, amplitude: 1, fade: .25 }
/** Marino is an elderly gentleman: slower, calmer, smaller gestures and softer transitions. */
const ELDERLY_TEMPERAMENT: AvatarTemperament = { speed: .42, amplitude: .55, fade: .7 }

export function avatarTemperament(style?: BotAvatarStyle | null): AvatarTemperament {
  return style?.model_id === MARINO_ID ? ELDERLY_TEMPERAMENT : DEFAULT_TEMPERAMENT
}

// Keep in sync with app/services/avatar_persona.py.
export const AVATAR_CUSTOMIZATION_ENABLED = false

export function botAvatarEnabled(style?: BotAvatarStyle | null): boolean {
  return style?.enabled ?? (AVATAR_CUSTOMIZATION_ENABLED || !!style)
}

export function visibleBotAvatar(style?: BotAvatarStyle | null): BotAvatarStyle | null {
  if (!botAvatarEnabled(style)) return null
  return AVATAR_CUSTOMIZATION_ENABLED ? style ?? DEFAULT_BOT_AVATAR : MARINO_AVATAR
}

export const BOT_MASCOTS: Record<AvatarMascot, BotAvatarStyle> = {
  robot: DEFAULT_BOT_AVATAR,
  fox: { ...DEFAULT_BOT_AVATAR, mascot: 'fox', body_color: '#d46b3a', accent_color: '#fff1d2', eye_color: '#322137', finish: 'matte' },
  alien: { ...DEFAULT_BOT_AVATAR, mascot: 'alien', body_color: '#63bc9a', accent_color: '#baccf7', eye_color: '#223847', build: 'compact' },
}

export const styleBotAvatar = (instructions: string, current: BotAvatarStyle) =>
  api.post<BotAvatarStyle>('/bot-avatar/style', { instructions, current }, { timeout: 60000 })

export const generateBotAvatar = (instructions: string, draftKey: string) =>
  api.post<{ job_id: string }>('/meshy/avatar', { instructions, draft_key: draftKey })
export const downloadBotAvatar = (id: string, signal: AbortSignal) =>
  id === MARINO_ID ? api.get<ArrayBuffer>('/avatars/marino.glb', { baseURL: '/', responseType: 'arraybuffer', signal }) :
    api.get<ArrayBuffer>(`/meshy/avatar/${id}`, { responseType: 'arraybuffer', signal })
export interface AvatarClipLibrary { version: number; rig: string; parts: { index: number; clips: string[]; size: number }[] }
export const avatarClipLibrary = () => api.get<AvatarClipLibrary | null>('/meshy/avatar-library')
export const downloadAvatarClipPart = (index: number) =>
  api.get<ArrayBuffer>(`/meshy/avatar-library/${index}`, { responseType: 'arraybuffer', timeout: 120000 })
export const listBotAvatars = () => api.get<{ id: string; name: string; created_at: string }[]>('/meshy/avatar')

export const detectBotAvatarFace = (id: string, capture: { image: string; frame: { left: number; right: number; bottom: number; top: number } }) =>
  api.post<import('@/components/teacherbots/livingFace').FaceData>(`/meshy/avatar/${id}/face`, capture, { timeout: 120000 })
