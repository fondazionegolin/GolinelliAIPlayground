import { describe, expect, it } from 'vitest'
import { AVATAR_ACTIVITIES, avatarMotion, liveConversationMotion, coffeePour } from './botAvatarMotion'

describe('avatar activities', () => {
  it('pours coffee between lifting and lowering the pot', () => {
    expect(coffeePour(0)).toBe(0)
    expect(coffeePour(1.3)).toBeGreaterThan(0)
    expect(coffeePour(2.5)).toBe(1)
    expect(coffeePour(5.2)).toBe(0)
    const start = avatarMotion('idle', 'coffee', 0, 0, false)
    const pour = avatarMotion('idle', 'coffee', 2.5, 0, false)
    expect(pour.arm(1).upperZ).toBeLessThan(start.arm(1).upperZ)
  })

  it('moves alternate feet while dancing and leaves the legs at rest for handwriting', () => {
    const rightStep = avatarMotion('idle', 'dance', Math.PI / (2 * 5.2), 0, false)
    const leftStep = avatarMotion('idle', 'dance', 3 * Math.PI / (2 * 5.2), 0, false)
    expect(rightStep.leg(1).kneeX).toBeGreaterThan(rightStep.leg(-1).kneeX)
    expect(leftStep.leg(-1).kneeX).toBeGreaterThan(leftStep.leg(1).kneeX)
    expect(avatarMotion('idle', 'notes', 1, 0, false).leg(1).kneeX).toBe(0)
  })

  it('mimes singing while preserving audio-driven mouth movement', () => {
    const time = Math.PI / (2 * 4.4)
    expect(avatarMotion('idle', 'sing', time, 0, false).mouth).toBeGreaterThan(.4)
    expect(avatarMotion('idle', 'sing', time, 0, true).mouth).toBe(0)
    expect(avatarMotion('speaking', null, 0, .7, false).mouth).toBe(.7)
  })

  it('includes the new and existing scenes in one cycle', () => {
    expect(new Set(AVATAR_ACTIVITIES).size).toBe(9)
  })
})

describe('live conversation gestures', () => {
  it('moves head, torso and arms gently while speaking', () => {
    const first = liveConversationMotion('speaking', 0, .6)
    const later = liveConversationMotion('speaking', 1.5, .6)
    expect(later.head.y).not.toBe(first.head.y)
    expect(later.torso.y).not.toBe(first.torso.y)
    expect(later.arm(1).x).not.toBe(first.arm(1).x)
    expect(later.arm(1).z).toBeGreaterThan(0)
    expect(later.arm(-1).z).toBeLessThan(0)
    for (const t of [0, 1, 2, 5, 10]) {
      const motion = liveConversationMotion('speaking', t, 1)
      expect(Math.abs(motion.head.y)).toBeLessThanOrEqual(.065)
      expect(Math.abs(motion.torso.y)).toBeLessThanOrEqual(.055)
      expect(Math.abs(motion.arm(1).x)).toBeLessThanOrEqual(.09)
    }
  })
})
