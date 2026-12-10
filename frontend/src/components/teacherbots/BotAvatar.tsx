import { lazy, Suspense, type ReactNode } from 'react'
import { Bot } from '@/components/icons'
import { DEFAULT_BOT_AVATAR, type BotAvatarStyle } from '@/lib/botAvatar'
import type { MouthShape } from '@/lib/lipSync'
import type { AvatarEmotion } from './livingFace'
import type { AvatarActivity, AvatarPose } from './botAvatarMotion'
import type { AvatarCue } from './avatarDirector'

const BotAvatarCanvas = lazy(() => import('./BotAvatarCanvas'))

export function BotAvatar({ appearance, pose = 'idle', activity = null, analyser = null, lipSync = null, expression = null, cue = null, autoFace = false, facialOnly = false, portrait = false, bust = false, interactive = false, paused = false, compact = false, label, fallback, className }: {
  appearance?: BotAvatarStyle | null
  pose?: AvatarPose
  activity?: AvatarActivity | null
  analyser?: AnalyserNode | null
  lipSync?: (() => MouthShape | null) | null
  expression?: AvatarEmotion | null
  cue?: AvatarCue | null
  autoFace?: boolean
  facialOnly?: boolean
  portrait?: boolean
  bust?: boolean
  interactive?: boolean
  paused?: boolean
  compact?: boolean
  label?: string
  fallback?: ReactNode
  className: string
}) {
  const style = appearance ?? DEFAULT_BOT_AVATAR
  const placeholder = <div className="grid h-full w-full place-items-center" style={{ color: style.body_color }}>
    {fallback ?? <Bot className={portrait || compact ? 'h-5 w-5' : 'h-12 w-12'} />}
  </div>
  return <div role={label ? 'img' : undefined} aria-label={label} aria-hidden={!label || undefined} data-bot-avatar={pose}
    data-avatar-activity={activity || undefined} className={`overflow-hidden ${className}`}>
    <Suspense fallback={placeholder}>
      <BotAvatarCanvas appearance={style} pose={pose} activity={activity} analyser={analyser} lipSync={lipSync} expression={expression} cue={cue} autoFace={autoFace} facialOnly={facialOnly} portrait={portrait} bust={bust} interactive={interactive} paused={paused} compact={compact} fallback={placeholder} />
    </Suspense>
  </div>
}
