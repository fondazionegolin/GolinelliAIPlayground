const FRAME_SECONDS = 0.02
const MIN_LEVEL_DB = -48
const NOISE_MARGIN_DB = 10
const HISTORY_MASK = 0b1111111
const REQUIRED_VOICED_FRAMES = 4

/** Confirms sustained, voiced sound above the local noise floor. Realtime still segments the utterance. */
export class NearbyVoiceDetector {
  private readonly frame: Float32Array
  private readonly decimation: number
  private readonly minLag: number
  private readonly maxLag: number
  private readonly lowCut: number
  private count = 0
  private sum = 0
  private frameIndex = 0
  private dc = 0
  private noiseDb = -62
  private voicedFrames = 0

  constructor(sampleRate: number) {
    this.decimation = Math.max(1, Math.round(sampleRate / 8000))
    const analysisRate = sampleRate / this.decimation
    this.frame = new Float32Array(Math.round(analysisRate * FRAME_SECONDS))
    this.minLag = Math.ceil(analysisRate / 500)
    this.maxLag = Math.floor(analysisRate / 85)
    this.lowCut = 1 - Math.exp(-2 * Math.PI * 100 / analysisRate)
  }

  push(samples: Float32Array): boolean {
    let confirmed = false
    for (const sample of samples) {
      this.sum += sample
      this.count++
      if (this.count < this.decimation) continue

      const average = this.sum / this.count
      this.dc += (average - this.dc) * this.lowCut
      this.frame[this.frameIndex++] = average - this.dc
      this.count = 0
      this.sum = 0
      if (this.frameIndex === this.frame.length) {
        this.frameIndex = 0
        if (this.checkFrame()) confirmed = true
      }
    }
    return confirmed
  }

  private checkFrame(): boolean {
    let energy = 0
    for (const sample of this.frame) energy += sample * sample
    const levelDb = 10 * Math.log10(Math.max(energy / this.frame.length, 1e-8))
    const loudEnough = levelDb >= Math.max(MIN_LEVEL_DB, this.noiseDb + NOISE_MARGIN_DB)
    const voiced = loudEnough && this.hasPitch()
    // Let the floor follow unvoiced room noise without raising it during close speech.
    if (!voiced) {
      const rate = levelDb < this.noiseDb ? 0.1 : 0.025
      this.noiseDb += (levelDb - this.noiseDb) * rate
    }
    this.voicedFrames = ((this.voicedFrames << 1) | Number(voiced)) & HISTORY_MASK
    if (!voiced) return false

    let count = 0
    for (let bits = this.voicedFrames; bits; bits &= bits - 1) count++
    return count >= REQUIRED_VOICED_FRAMES
  }

  private hasPitch(): boolean {
    let before = 1
    let previous = 1
    for (let lag = this.minLag - 1; lag <= this.maxLag + 1; lag++) {
      let product = 0
      let energy = 0
      for (let i = lag; i < this.frame.length; i += 2) {
        const current = this.frame[i]
        const delayed = this.frame[i - lag]
        product += current * delayed
        energy += current * current + delayed * delayed
      }
      const correlation = energy > 0 ? 2 * product / energy : 0
      if (previous > 0.7 && previous > before && previous >= correlation) return true
      before = previous
      previous = correlation
    }
    return false
  }
}
