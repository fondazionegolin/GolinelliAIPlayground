import { beforeAll, describe, expect, it } from 'vitest'

// Regression: an unescaped "\n" inside the srcdoc template literal became a raw newline in a JS string,
// the bridge script failed to parse and every app crashed with «Cannot read properties of undefined (reading 'platform')».
describe('published platform frame', () => {
  let scripts: string[] = []
  beforeAll(async () => {
    const { documentSource } = await import('./vibePlatformSrcdoc')
    const html = documentSource({ js: 'window.__app = 1', css: '' }, 'nonce-test', 'http://localhost')
    scripts = [...html.matchAll(/<script nonce="nonce-test">([\s\S]*?)<\/script>/g)].map((match) => match[1])
  })

  it('emits a bridge script that parses', () => {
    expect(scripts.length).toBe(2)
    expect(() => new Function(scripts[0])).not.toThrow()
  })

  it('defines every service promised to generated apps', () => {
    for (const name of ['platform', 'me', 'teacherbot', 'canvas', 'loadData', 'saveData', 'deleteData', 'chat', 'chatStream', 'json', 'vision', 'generateImage', 'places', 'speak', 'stopSpeaking']) {
      expect(scripts[0]).toContain(`window.GolinelliAI${name === 'platform' ? ' = { platform' : '.' + name}`)
    }
  })
})
