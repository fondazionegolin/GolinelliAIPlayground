import { codingApi } from '@/lib/api'

const cache = new Map<string, string>()
const inflight = new Map<string, Promise<string>>()

function toDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(new Error('Tile non leggibile'))
    reader.readAsDataURL(blob)
  })
}

/** Map tile for a generated app, as a data URL (the app sandbox cannot reach tile servers itself).
 *  Fetched through the authenticated platform tile proxy; cached here so panning never re-downloads. */
export function fetchMapTile(z: number, x: number, y: number): Promise<string> {
  const key = `${z}/${x}/${y}`
  const hit = cache.get(key)
  if (hit) return Promise.resolve(hit)
  const pending = inflight.get(key)
  if (pending) return pending
  const request = (async () => {
    let lastError: unknown
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const response = await codingApi.aiTile(z, x, y)
        const data = await toDataUrl(response.data as Blob)
        if (cache.size > 600) cache.delete(cache.keys().next().value as string)
        cache.set(key, data)
        return data
      } catch (error) {
        lastError = error
        await new Promise((resolve) => setTimeout(resolve, 600))
      }
    }
    throw lastError
  })().finally(() => inflight.delete(key))
  inflight.set(key, request)
  return request
}
