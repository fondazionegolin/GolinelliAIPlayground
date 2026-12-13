import { describe, expect, it } from 'vitest'
import { cueForReply, cueForUser, cueForWork, sceneFor } from './avatarDirector'

describe('spoken reply expressions', () => {
  it('reflects each sentence and returns to neutral', () => {
    expect(cueForReply('È una notizia piena di gioia.', false)?.emotion).toBe('happy')
    expect(cueForReply('Purtroppo è una grave perdita.', false)?.emotion).toBe('sad')
    expect(cueForReply('Questa ingiustizia suscita rabbia.', false)?.emotion).toBe('angry')
    expect(cueForReply('Vediamo ora il prossimo argomento.', false)?.emotion).toBe('neutral')
  })
})


describe('learning scenes', () => {
  it('selects the requested scenes from conversation topics', () => {
    for (const [text, scene] of [
      ['Scrivi alla lavagna', 'blackboard'],
      ['Un esperimento di chimica', 'chemistry'],
      ["Osserva un’opera d’arte contemporanea", 'art'],
    ] as const) {
      const selected = cueForUser(text)
      expect(selected?.act).toBe(scene)
      expect(sceneFor(selected!.act, false)).toBe(scene)
    }
    expect(cueForUser('Aiutami con una presentazione')?.act).toBe('blackboard')
    expect(cueForWork('presentation').act).toBe('blackboard')
    expect(cueForWork('image').act).toBe('paint')
    expect(cueForUser('Prendiamo un caffè')?.act).toBe('coffee')
    expect(cueForUser('balliamo')).toBeNull()
  })
})
