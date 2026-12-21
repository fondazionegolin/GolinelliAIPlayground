/** Lip sync: mouth shapes from ElevenLabs viseme timings, plus a sentence-by-sentence speech queue that plays them. */

/** [start s, end s, code]; codes come from the backend `viseme_timeline` (A E I O U vowels, M closed, F teeth, C consonant, X rest). */
export type VisemeSegment = [number, number, string]
export interface MouthShape { open: number; round: number }

const SHAPES: Record<string, MouthShape> = {
  A: { open: .95, round: 0 },
  E: { open: .6, round: 0 },
  I: { open: .32, round: 0 },
  O: { open: .72, round: .85 },
  U: { open: .4, round: 1 },
  M: { open: 0, round: 0 },
  F: { open: .12, round: 0 },
  C: { open: .26, round: 0 },
  X: { open: 0, round: 0 },
}
const CLOSED: MouthShape = { open: 0, round: 0 }

/** Mouth shape `time` seconds into the audio (closed outside any segment). */
export function mouthAt(segments: readonly VisemeSegment[], time: number): MouthShape {
  let low = 0
  let high = segments.length - 1
  while (low <= high) {
    const mid = (low + high) >> 1
    const [start, end, code] = segments[mid]
    if (time < start) high = mid - 1
    else if (time >= end) low = mid + 1
    else return SHAPES[code] ?? CLOSED
  }
  return CLOSED
}

/**
 * Rough vowel character of live audio from its spectrum (no timings available, e.g. OpenAI Realtime audio):
 * open vowels put energy around 600–1400 Hz, rounded ones (o, u) in the low band.
 */
export function voiceShape(frequencies: ArrayLike<number>, binHz: number): { openness: number; round: number } {
  const band = (from: number, to: number) => {
    const first = Math.max(1, Math.round(from / binHz))
    const last = Math.min(frequencies.length - 1, Math.round(to / binHz))
    let sum = 0
    for (let index = first; index <= last; index++) sum += frequencies[index]
    return last >= first ? sum / (last - first + 1) : 0
  }
  const low = band(150, 600)
  const mid = band(600, 1400)
  const high = band(1400, 3500)
  const total = low + mid + high
  if (total <= 0) return { openness: .5, round: .5 }
  return { openness: Math.min(1, mid / total * 2.4), round: low / (low + high + 1) }
}

const SENTENCE_END = /[.!?…]+["'”’)\]]*(?:\s+|$)|\n+/g
const MIN_CHUNK = 28
const MAX_CHUNK = 500

const CLAUSE_END = /[,;:]\s/g
const EAGER_MIN = 40

/**
 * Splits streamed text into speakable chunks. Without `flush`, the unfinished tail stays in `rest`.
 * `eager`: nothing of the reply has been spoken yet, so a long first sentence may be cut at a clause
 * (comma, semicolon, colon) to start the voice sooner.
 */
export function takeSpeakable(buffer: string, flush: boolean, eager = false): { chunks: string[]; rest: string } {
  if (eager) {
    const sentence = buffer.search(/[.!?…]/)
    const head = sentence < 0 ? buffer : buffer.slice(0, sentence)
    for (const match of head.matchAll(CLAUSE_END)) {
      const end = match.index + match[0].length
      if (end < EAGER_MIN) continue
      const next = takeSpeakable(buffer.slice(end), flush)
      return { chunks: [buffer.slice(0, end).trim(), ...next.chunks], rest: next.rest }
    }
  }
  const chunks: string[] = []
  let pending = ''
  let last = 0
  for (const match of buffer.matchAll(SENTENCE_END)) {
    const end = match.index + match[0].length
    pending += buffer.slice(last, end)
    last = end
    if (pending.trim().length >= MIN_CHUNK) { chunks.push(pending.trim()); pending = '' }
  }
  let rest = pending + buffer.slice(last)
  while (rest.length > MAX_CHUNK) {
    const cut = Math.max(rest.lastIndexOf(', ', MAX_CHUNK), rest.lastIndexOf(' ', MAX_CHUNK))
    const at = cut > MIN_CHUNK ? cut + 1 : MAX_CHUNK
    chunks.push(rest.slice(0, at).trim())
    rest = rest.slice(at)
  }
  if (flush && rest.trim()) { chunks.push(rest.trim()); rest = '' }
  return { chunks: chunks.filter(Boolean), rest }
}

export interface SpokenChunk { audio: string; mime: string; visemes: VisemeSegment[] }

interface Playable { buffer: AudioBuffer; visemes: VisemeSegment[]; text: string }

/**
 * Speaks text chunks one after the other. Synthesis of the next chunk starts as soon as it is enqueued, so the
 * following sentence is usually ready when the previous one ends.
 */
export class SpeechQueue {
  private items: Promise<Playable | null>[] = []
  private playback: { source: AudioBufferSourceNode; gain: GainNode } | null = null
  private visemes: VisemeSegment[] = []
  private startedAt = 0
  private running = false
  private ended = false
  private generation = 0

  constructor(
    private readonly context: AudioContext,
    private readonly analyser: AnalyserNode,
    private readonly synthesize: (text: string) => Promise<SpokenChunk>,
    private readonly hooks: { onStart: (text: string) => void; onIdle: () => void; onError: (error: unknown) => void; onPause?: () => void },
  ) {
    analyser.connect(context.destination)
  }

  get speaking() { return this.running || this.items.length > 0 }

  enqueue(text: string) {
    const generation = this.generation
    this.ended = false
    this.items.push(this.synthesize(text).then(async chunk => {
      const bytes = Uint8Array.from(atob(chunk.audio), char => char.charCodeAt(0))
      const buffer = await this.context.decodeAudioData(bytes.buffer)
      return { buffer, visemes: chunk.visemes, text }
    }).catch(error => {
      if (generation === this.generation) this.hooks.onError(error)
      return null
    }))
    void this.pump()
  }

  /** No more text is coming for this reply: report idle once everything has been spoken. */
  end() {
    this.ended = true
    if (!this.speaking) this.hooks.onIdle()
  }

  stop(fadeSeconds = 0) {
    this.generation++
    this.items = []
    this.ended = false
    const playback = this.playback
    this.playback = null
    this.visemes = []
    this.running = false
    if (!playback) return

    const { source, gain } = playback
    const now = this.context.currentTime
    if (fadeSeconds > 0 && this.context.state === 'running') {
      gain.gain.setValueAtTime(gain.gain.value, now)
      gain.gain.linearRampToValueAtTime(0, now + fadeSeconds)
      source.stop(now + fadeSeconds)
    } else {
      gain.disconnect()
      source.stop()
    }
  }

  /** Current mouth shape, or null when nothing is being spoken. */
  mouth(): MouthShape | null {
    if (!this.playback) return null
    const lag = this.context.outputLatency || 0
    return mouthAt(this.visemes, this.context.currentTime - this.startedAt - lag)
  }

  private async pump() {
    if (this.running) return
    this.running = true
    const generation = this.generation
    while (this.items.length) {
      const playable = await this.items[0]
      if (generation !== this.generation) return
      this.items.shift()
      if (!playable) continue
      await new Promise<void>(resolve => {
        const source = this.context.createBufferSource()
        const gain = this.context.createGain()
        source.buffer = playable.buffer
        source.connect(gain).connect(this.analyser)
        const playback = { source, gain }
        source.onended = () => {
          if (this.playback === playback) this.playback = null
          source.disconnect()
          gain.disconnect()
          resolve()
        }
        this.playback = playback
        this.visemes = playable.visemes
        this.startedAt = this.context.currentTime
        this.hooks.onStart(playable.text)
        source.start()
      })
      if (generation !== this.generation) return
    }
    this.running = false
    if (this.ended) this.hooks.onIdle()
    else this.hooks.onPause?.()
  }
}
