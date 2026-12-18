import { useEffect, useRef, useState } from 'react'
import api from '@/lib/api'
import pcmWorkletUrl from '@/lib/canvasVoice.worklet?worker&url'
import { tl } from '@/i18n/tl'

export type CanvasVoiceRequest = {
  mode: 'live' | 'command' | 'recording'
  text: string
  context?: string
  intents: CanvasVoiceIntent[]
  recordingId?: string
}

export type CanvasVoiceIntent = 'image' | 'animation' | 'layout' | 'template' | 'flow' | 'notes' | 'chart' | 'activity' | 'annotation' | 'edit' | 'answer'
type VoiceRoute = { mode: 'ignore' | 'notes' | 'command'; intents: CanvasVoiceIntent[]; request: string }
export type CanvasSpeech = { transcript: string; context: string; commands_only: boolean }

export async function planCanvasSpeech(boardId: string, speech: CanvasSpeech, signal: AbortSignal): Promise<CanvasVoiceRequest | null> {
  const { data } = await api.post<VoiceRoute>(`/smart-canvases/${boardId}/voice-intent`, speech, { signal, timeout: 35000 })
  if (data.mode === 'ignore') return null
  if (data.mode === 'notes') {
    return {
      mode: 'live', text: tl('Organizza le nuove idee della trascrizione'),
      context: speech.transcript, intents: ['notes'],
    }
  }
  return {
    mode: 'command', text: data.request, intents: data.intents,
    context: [speech.context, speech.transcript].filter(Boolean).join('\n').slice(-10000),
  }
}

type VoicePhase = 'idle' | 'connecting' | 'listening' | 'stopping'
type TranscriptEvent = {
  type: 'ready' | 'stopped' | 'warning' | 'error' | 'committed' | 'delta' | 'final' | 'failed'
  id?: string
  text?: string
  message?: string
}

type Capture = {
  controller: AbortController
  context: AudioContext
  stream?: MediaStream
  node?: AudioWorkletNode
  socket?: WebSocket
  timeout?: number
  stopping?: boolean
}

function releaseMicrophone(capture: Capture) {
  capture.node?.disconnect()
  capture.stream?.getTracks().forEach(track => track.stop())
  if (capture.context.state !== 'closed') void capture.context.close().catch(() => undefined)
}

function dispose(capture: Capture) {
  capture.controller.abort()
  window.clearTimeout(capture.timeout)
  releaseMicrophone(capture)
  capture.socket?.close()
}

export function useCanvasTranscription(boardId: string, onFinal: (text: string) => void) {
  const [phase, setPhase] = useState<VoicePhase>('idle')
  const [partial, setPartial] = useState('')
  const [error, setError] = useState('')
  const active = useRef<Capture | null>(null)
  const onFinalRef = useRef(onFinal)
  onFinalRef.current = onFinal

  useEffect(() => () => {
    const capture = active.current
    active.current = null
    if (capture) dispose(capture)
  }, [boardId])

  function finish(capture: Capture, message?: string) {
    if (active.current !== capture) return
    active.current = null
    dispose(capture)
    setPhase('idle')
    setPartial('')
    if (message) setError(message)
  }

  async function start() {
    if (active.current) return
    setError('')
    if (!navigator.mediaDevices?.getUserMedia || !window.AudioContext) {
      setError(tl('Il microfono richiede un browser compatibile e una connessione sicura.'))
      return
    }
    let audio: AudioContext
    try { audio = new AudioContext({ sampleRate: 24000 }) }
    catch { setError(tl('Non riesco ad avviare il microfono in questo browser.')); return }
    const capture: Capture = { context: audio, controller: new AbortController() }
    active.current = capture
    setPhase('connecting')
    try {
      await audio.resume()
      const stream = await navigator.mediaDevices.getUserMedia({ audio: {
        channelCount: 1, echoCancellation: true, noiseSuppression: true,
      } })
      if (active.current !== capture) { stream.getTracks().forEach(track => track.stop()); return }
      capture.stream = stream
      if (!audio.audioWorklet || audio.sampleRate !== 24000) throw new Error(tl('Questo browser non supporta la trascrizione in diretta.'))
      await audio.audioWorklet.addModule(pcmWorkletUrl)
      const { data } = await api.post<{ ticket: string }>(`/smart-canvases/${boardId}/voice-session`, null, {
        signal: capture.controller.signal, timeout: 10000,
      })
      if (active.current !== capture) return
      const url = new URL(`/api/v1/smart-canvases/${boardId}/voice`, window.location.href)
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
      const socket = new WebSocket(url)
      capture.socket = socket
      const drafts = new Map<string, string>()
      const committed: string[] = []
      const finalized = new Map<string, string>()
      capture.timeout = window.setTimeout(() => finish(capture, tl('Il servizio di trascrizione non risponde.')), 17000)
      socket.onopen = () => socket.send(data.ticket)
      socket.onerror = () => finish(capture, tl('Connessione alla trascrizione non riuscita.'))
      socket.onclose = () => finish(capture, tl('La connessione alla trascrizione si è chiusa.'))
      socket.onmessage = ({ data: raw }) => {
        if (active.current !== capture) return
        const event = JSON.parse(String(raw)) as TranscriptEvent
        if (event.type === 'ready') {
          window.clearTimeout(capture.timeout)
          let node: AudioWorkletNode
          try { node = new AudioWorkletNode(audio, 'canvas-voice') }
          catch { finish(capture, tl('Non riesco ad avviare il microfono in questo browser.')); return }
          capture.node = node
          node.port.onmessage = ({ data }) => {
            if (socket.readyState !== WebSocket.OPEN || capture.stopping) return
            if (socket.bufferedAmount > 48000 * 3) {
              finish(capture, tl('La connessione è troppo lenta per la trascrizione in diretta.'))
              return
            }
            socket.send(data)
          }
          audio.createMediaStreamSource(stream).connect(node).connect(audio.destination)
          for (const track of stream.getAudioTracks()) track.onended = () => finish(capture, tl('Il microfono si è scollegato.'))
          setPhase('listening')
        } else if (event.type === 'stopped') {
          finish(capture)
        } else if (event.type === 'error') {
          finish(capture, event.message)
        } else if (event.type === 'warning') {
          setError(event.message || '')
        } else if (event.id) {
          if (event.type === 'delta') drafts.set(event.id, (drafts.get(event.id) || '') + (event.text || ''))
          if (event.type === 'committed') committed.push(event.id)
          if (event.type === 'final' || event.type === 'failed') {
            drafts.delete(event.id)
            finalized.set(event.id, (event.text || '').trim())
            if (event.type === 'failed') setError(tl('Una frase non è stata trascritta.'))
          }
          while (committed[0] && finalized.has(committed[0])) {
            const id = committed.shift()!
            const text = finalized.get(id)!
            finalized.delete(id)
            if (text) onFinalRef.current(text)
          }
          setPartial([...drafts.values()].join(' '))
        }
      }
    } catch (reason) {
      const detail = (reason as { response?: { data?: { detail?: unknown } } }).response?.data?.detail
      finish(capture, typeof detail === 'string' ? detail
        : reason instanceof DOMException && reason.name === 'NotAllowedError' ? tl('Il browser non ha autorizzato il microfono.')
        : tl('Non riesco ad avviare la trascrizione in diretta.'))
    }
  }

  function stop() {
    const capture = active.current
    if (!capture || capture.stopping) return
    if (capture.socket?.readyState !== WebSocket.OPEN || !capture.node) { finish(capture); return }
    capture.stopping = true
    setPhase('stopping')
    releaseMicrophone(capture)
    try { capture.socket.send('stop') }
    catch { finish(capture, tl('La connessione alla trascrizione si è chiusa.')); return }
    capture.timeout = window.setTimeout(() => finish(capture, tl('L’ultima frase non è arrivata per intero.')), 8500)
  }

  return { phase, partial, error, start, stop }
}
