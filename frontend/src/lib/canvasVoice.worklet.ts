declare class AudioWorkletProcessor {
  readonly port: MessagePort
}
declare function registerProcessor(name: string, processor: typeof AudioWorkletProcessor): void

/** Capture 100 ms of mono PCM16 (the AudioContext resamples the microphone to 24 kHz). */
class CanvasVoiceProcessor extends AudioWorkletProcessor {
  private pcm = new DataView(new ArrayBuffer(4800))
  private offset = 0

  process(inputs: Float32Array[][]): boolean {
    for (const sample of inputs[0]?.[0] ?? []) {
      const clipped = Math.max(-1, Math.min(1, sample))
      this.pcm.setInt16(this.offset, clipped * (clipped < 0 ? 32768 : 32767), true)
      this.offset += 2
      if (this.offset === this.pcm.byteLength) {
        this.port.postMessage(this.pcm.buffer, [this.pcm.buffer])
        this.pcm = new DataView(new ArrayBuffer(4800))
        this.offset = 0
      }
    }
    return true
  }
}

registerProcessor('canvas-voice', CanvasVoiceProcessor)
