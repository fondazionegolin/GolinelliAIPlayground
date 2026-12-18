import { describe, expect, it } from 'vitest'
import { NearbyVoiceDetector } from './nearbyVoice'

const sampleRate = 48000
const samples = (ms: number, signal: (t: number) => number) =>
  Float32Array.from({ length: sampleRate * ms / 1000 }, (_, i) => signal(i / sampleRate))
const voice = (t: number) => (Math.sin(t * 2 * Math.PI * 210) + 0.4 * Math.sin(t * 2 * Math.PI * 420))

describe('NearbyVoiceDetector', () => {
  it('confirms a sustained close voice across worklet blocks', () => {
    const detector = new NearbyVoiceDetector(sampleRate)
    const speech = samples(160, t => 0.06 * voice(t))
    const confirmations = []
    for (let offset = 0; offset < speech.length; offset += 128) {
      if (detector.push(speech.subarray(offset, offset + 128))) confirmations.push(offset)
    }

    expect(confirmations[0] / sampleRate).toBeGreaterThan(0.06)
    expect(confirmations[0] / sampleRate).toBeLessThan(0.12)
    expect(detector.push(samples(300, () => 0))).toBe(false)
  })

  it('ignores brief peaks, low hum and faint distant speech', () => {
    const detector = new NearbyVoiceDetector(sampleRate)
    expect(detector.push(samples(30, t => 0.4 * voice(t)))).toBe(false)
    expect(detector.push(samples(500, t => 0.05 * Math.sin(t * 2 * Math.PI * 50)))).toBe(false)
    expect(detector.push(samples(400, t => 0.002 * voice(t)))).toBe(false)
  })

  it('tracks unvoiced background noise while keeping a louder voice detectable', () => {
    const detector = new NearbyVoiceDetector(sampleRate)
    let seed = 2307
    const noise = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return (seed / 2 ** 32 - 0.5) * 0.05
    }
    expect(detector.push(samples(1500, noise))).toBe(false)
    expect(detector.push(samples(300, t => 0.007 * voice(t) + noise()))).toBe(false)
    expect(detector.push(samples(200, t => 0.07 * voice(t) + noise()))).toBe(true)
  })
})
