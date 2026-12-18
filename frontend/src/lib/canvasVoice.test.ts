import { describe, expect, it, vi } from 'vitest'
import api from '@/lib/api'
import { planCanvasSpeech } from './canvasVoice'

vi.mock('@/lib/api', () => ({ default: { post: vi.fn() } }))

describe('spoken canvas routing', () => {
  const { signal } = new AbortController()
  const speech = {
    transcript: 'Vorrei un’immagine di questo e poi fammi vedere il processo in movimento.',
    context: 'Il ciclo dell’acqua comincia con l’evaporazione.',
    commands_only: false,
  }

  it('passes composite requests and their source context to the shared assistant', async () => {
    const request = 'Genera un’immagine di questo e poi anima il processo.'
    vi.mocked(api.post).mockResolvedValueOnce({ data: { mode: 'command', intents: ['image', 'animation'], request } })
    expect(await planCanvasSpeech('board', speech, signal)).toEqual({
      mode: 'command', text: request, intents: ['image', 'animation'],
      context: `${speech.context}\n${speech.transcript}`,
    })
    expect(api.post).toHaveBeenLastCalledWith('/smart-canvases/board/voice-intent', speech, expect.objectContaining({ signal }))
  })

  it('uses only new speech for automatic notes and skips ignored speech', async () => {
    vi.mocked(api.post).mockResolvedValueOnce({ data: { mode: 'notes', intents: ['notes'], request: '' } })
    expect(await planCanvasSpeech('board', speech, signal)).toMatchObject({
      mode: 'live', context: speech.transcript, intents: ['notes'],
    })
    vi.mocked(api.post).mockResolvedValueOnce({ data: { mode: 'ignore', intents: [], request: '' } })
    expect(await planCanvasSpeech('board', { ...speech, commands_only: true }, signal)).toBeNull()
  })
})
