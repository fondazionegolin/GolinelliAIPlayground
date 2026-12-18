import { NearbyVoiceDetector } from './nearbyVoice'

declare const sampleRate: number
declare const currentTime: number
declare class AudioWorkletProcessor {
  readonly port: MessagePort
}
declare function registerProcessor(name: string, processor: typeof AudioWorkletProcessor): void

class NearbyVoiceProcessor extends AudioWorkletProcessor {
  private readonly detector = new NearbyVoiceDetector(sampleRate)

  process(inputs: Float32Array[][]): boolean {
    const samples = inputs[0]?.[0]
    if (samples && this.detector.push(samples)) this.port.postMessage(currentTime)
    return true
  }
}

registerProcessor('nearby-voice', NearbyVoiceProcessor)
