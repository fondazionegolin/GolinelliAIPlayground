import { describe, expect, it } from 'vitest'
import { mouthAt, takeSpeakable, type VisemeSegment } from './lipSync'

const segments: VisemeSegment[] = [[0, .1, 'C'], [.1, .3, 'A'], [.3, .4, 'M']]

describe('mouthAt', () => {
  it('maps the active segment to a mouth shape', () => {
    expect(mouthAt(segments, .2).open).toBeGreaterThan(.8)
    expect(mouthAt(segments, .35).open).toBe(0)
  })
  it('is closed outside the timeline', () => {
    expect(mouthAt(segments, -1)).toEqual({ open: 0, round: 0 })
    expect(mouthAt(segments, 5)).toEqual({ open: 0, round: 0 })
    expect(mouthAt([], 0)).toEqual({ open: 0, round: 0 })
  })
})

describe('takeSpeakable', () => {
  it('keeps the unfinished sentence until the stream ends', () => {
    const part = takeSpeakable('Ciao, sono il tuo assistente. Posso aiutarti con le lezio', false)
    expect(part.chunks).toEqual(['Ciao, sono il tuo assistente.'])
    expect(part.rest).toBe('Posso aiutarti con le lezio')
    expect(takeSpeakable(part.rest + 'ni.', true).chunks).toEqual(['Posso aiutarti con le lezioni.'])
  })
  it('merges very short sentences with the next one', () => {
    expect(takeSpeakable('Sì. Certo, te lo preparo subito per domani.', true).chunks).toEqual(['Sì. Certo, te lo preparo subito per domani.'])
  })
  it('eagerly speaks the first clause of a long opening sentence', () => {
    const text = 'Invita i più timidi a parlare in piccoli gruppi prima del dibattito, così si sentono più sicuri; poi chiedi un portavoce. Ancora'
    expect(takeSpeakable(text, false, true)).toEqual({
      chunks: ['Invita i più timidi a parlare in piccoli gruppi prima del dibattito,', 'così si sentono più sicuri; poi chiedi un portavoce.'],
      rest: 'Ancora',
    })
    expect(takeSpeakable('Ciao, sono il tuo assistente. Posso', false, true).chunks).toEqual(['Ciao, sono il tuo assistente.'])
  })
  it('cuts overlong text', () => {
    const { chunks } = takeSpeakable('parola '.repeat(200), true)
    expect(chunks.length).toBeGreaterThan(2)
    expect(chunks.every(chunk => chunk.length <= 500)).toBe(true)
  })
})
