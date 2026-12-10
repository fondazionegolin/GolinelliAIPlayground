import { beforeAll, describe, expect, it } from 'vitest'

// Regression: an unescaped "\n" inside the srcdoc template literal became a raw newline in a JS string,
// the bridge script failed to parse and every app crashed with «Cannot read properties of undefined (reading 'platform')».
describe('device runtime', () => {
  it('parses and routes every call through the host', async () => {
    const { DEVICE_RUNTIME_JS } = await import('./vibeDevice')
    const calls: string[] = []
    const dev = new Function(`${DEVICE_RUNTIME_JS}; return golinelliDevice`)()((op: string) => { calls.push(op); return Promise.resolve({ lat: 1, lon: 2, image: 'x' }) })
    const sent: any[] = []
    const probe = new Function(`${DEVICE_RUNTIME_JS}; return golinelliDevice`)()((_op: string, payload: any) => { sent.push(structuredClone(payload)); return Promise.resolve({ lat: 1, lon: 2 }) })
    await probe.geo.get({ onError: () => 1, highAccuracy: true }); await probe.camera.start({ onFrame: () => 1, facingMode: 'user' })
    expect(sent).toEqual([{ highAccuracy: true }, { facingMode: 'user' }])
    await dev.geo.get(); await dev.sensors.orientation.read(); await dev.camera.frame(); await dev.permissions.request(['geo'])
    expect(calls).toEqual(['geo.get', 'sensor.read', 'camera.frame', 'permissions.request'])
    expect(Math.round(dev.geo.distance({ lat: 44.4949, lon: 11.3426 }, { lat: 44.4949, lon: 11.3526 }))).toBeGreaterThan(700)
  })
})

describe('map runtime', () => {
  it('parses and exposes golinelliMap', async () => {
    const { MAP_RUNTIME_JS } = await import('./vibeMapRuntime')
    expect(new Function(`${MAP_RUNTIME_JS}; return typeof golinelliMap`)()).toBe('function')
    expect(MAP_RUNTIME_JS).not.toContain('</script')
  })
})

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
    for (const name of ['platform', 'me', 'teacherbot', 'canvas', 'loadData', 'saveData', 'deleteData', 'chat', 'chatStream', 'json', 'vision', 'generateImage', 'places', 'map', 'geo', 'sensors', 'camera', 'permissions', 'speak', 'stopSpeaking']) {
      expect(scripts[0]).toContain(`window.GolinelliAI${name === 'platform' ? ' = { platform' : '.' + name}`)
    }
  })
})
