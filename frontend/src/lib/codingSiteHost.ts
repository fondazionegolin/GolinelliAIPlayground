import api from '@/lib/api'

/**
 * Host side of the persistence APIs an ordinary Vibe Lab page calls through the bridge
 * (window.GolinelliAI.saveData/loadData/deleteData, auth.*, files.*, and on published pages shared.* / me()).
 *
 * The same backend handlers serve the editor preview (`/coding/projects/{id}`) and the published page
 * (`/coding/public/{slug}/site`). Each visitor has a private scope on the server: the signed-in user, a demo account
 * (token kept here, per page) or, for anonymous visitors, a random device token kept in localStorage.
 */
export type CodingSiteTarget = { kind: 'editor'; projectId: string } | { kind: 'public'; slug: string }

export const SITE_ACTIONS = new Set([
  'saveData', 'loadData', 'deleteData', 'authRegister', 'authLogin', 'authLogout', 'authCurrent', 'authProfile',
  'filesUpload', 'filesList', 'filesRemove',
])
/** Only the published page routes these here (the editor keeps its own handlers). */
export const PUBLIC_SITE_ACTIONS = new Set([...SITE_ACTIONS, 'sharedGet', 'sharedSet', 'sharedAppend', 'me'])

const GUEST_KEY = 'golinelli-site-guest'

function guestToken(): string {
  try {
    let token = localStorage.getItem(GUEST_KEY)
    if (!token || !/^[A-Za-z0-9_-]{16,80}$/.test(token)) {
      const bytes = new Uint8Array(24)
      crypto.getRandomValues(bytes)
      token = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
      localStorage.setItem(GUEST_KEY, token)
    }
    return token
  } catch {
    return 'volatile' + Math.random().toString(36).slice(2).padEnd(16, '0')
  }
}

function targetId(target: CodingSiteTarget) {
  return target.kind === 'editor' ? `p:${target.projectId}` : `s:${target.slug}`
}

const accountKey = (target: CodingSiteTarget) => `golinelli-site-account:${targetId(target)}`

function accountToken(target: CodingSiteTarget): string | null {
  try { return localStorage.getItem(accountKey(target)) } catch { return null }
}

function setAccountToken(target: CodingSiteTarget, token: string | null) {
  try {
    if (token) localStorage.setItem(accountKey(target), token)
    else localStorage.removeItem(accountKey(target))
  } catch { /* private mode: the login lasts for this visit only */ }
}

function base(target: CodingSiteTarget) {
  return target.kind === 'editor'
    ? { data: `/coding/projects/${target.projectId}/data`, site: `/coding/projects/${target.projectId}/site` }
    : { data: `/coding/public/${encodeURIComponent(target.slug)}/site/data`, site: `/coding/public/${encodeURIComponent(target.slug)}/site` }
}

function headers(target: CodingSiteTarget): Record<string, string> {
  const out: Record<string, string> = {}
  const account = accountToken(target)
  if (account) out['X-Site-Account'] = account
  if (target.kind === 'public') out['X-Site-Guest'] = guestToken()
  return out
}

/** Relative file URLs become absolute: the page runs on another origin (Sandpack bundler / sandboxed iframe). */
function absolute<T extends { url?: string }>(file: T): T {
  return file && typeof file.url === 'string' && file.url.startsWith('/') ? { ...file, url: `${window.location.origin}${file.url}` } : file
}

async function toBlob(input: unknown): Promise<{ blob: Blob; name: string }> {
  if (typeof Blob !== 'undefined' && input instanceof Blob) {
    return { blob: input, name: (input as File).name || 'file' }
  }
  if (typeof input === 'string' && input.startsWith('data:')) {
    const blob = await (await fetch(input)).blob()
    const ext = (blob.type.split('/')[1] || 'bin').replace('jpeg', 'jpg').replace(/[^a-z0-9]/gi, '')
    return { blob, name: `file.${ext}` }
  }
  throw new Error('files.upload vuole un File (da <input type="file">), un Blob o un data URL.')
}

export function siteErrorMessage(error: any): string {
  const detail = error?.response?.data?.detail
  if (typeof detail === 'string') return detail
  if (Array.isArray(detail) && detail[0]?.msg) return String(detail[0].msg)
  return error?.message || 'Operazione non riuscita.'
}

/** Runs one bridge action; resolves with what the page's promise should resolve to. */
export async function handleSiteAction(target: CodingSiteTarget, action: string, payload: any = {}): Promise<unknown> {
  const { data, site } = base(target)
  const config = { headers: headers(target) }
  const key = encodeURIComponent(String(payload?.key ?? '').trim())
  if (['saveData', 'loadData', 'deleteData', 'sharedGet', 'sharedSet', 'sharedAppend'].includes(action) && !key) {
    throw new Error('Chiave dati mancante.')
  }
  switch (action) {
    case 'loadData':
      try {
        return (await api.get(`${data}/${key}`, config)).data
      } catch (error: any) {
        if (error?.response?.status === 404) return { key: payload.key, value: null }
        throw error
      }
    case 'saveData':
      return (await api.put(`${data}/${key}`, { value: payload.value ?? null }, config)).data
    case 'deleteData':
      await api.delete(`${data}/${key}`, config)
      return {}
    case 'sharedGet':
      return (await api.get(`${site}/shared/${key}`, config)).data
    case 'sharedSet':
      return (await api.put(`${site}/shared/${key}`, { value: payload.value ?? null }, config)).data
    case 'sharedAppend':
      return (await api.post(`${site}/shared/${key}/append`, { value: payload.value ?? null }, config)).data
    case 'me': {
      const me = (await api.get(`${site}/me`, config)).data
      return { name: me.name, role: me.role, key: me.key }
    }
    case 'authRegister':
    case 'authLogin': {
      const body = action === 'authRegister'
        ? { username: String(payload.username ?? ''), password: String(payload.password ?? ''), name: payload.name ?? undefined, profile: payload.profile ?? undefined }
        : { username: String(payload.username ?? ''), password: String(payload.password ?? '') }
      const result = (await api.post(`${site}/auth/${action === 'authRegister' ? 'register' : 'login'}`, body, config)).data
      setAccountToken(target, result.token)
      return result.user
    }
    case 'authLogout':
      setAccountToken(target, null)
      return null
    case 'authCurrent': {
      if (!accountToken(target)) return null
      const user = (await api.get(`${site}/auth/current`, config)).data?.user ?? null
      if (!user) setAccountToken(target, null)  // expired, or the owner reset the demo accounts
      return user
    }
    case 'authProfile':
      return (await api.patch(`${site}/auth/profile`, { name: payload.name ?? undefined, profile: payload.profile ?? undefined }, config)).data.user
    case 'filesUpload': {
      const { blob, name } = await toBlob(payload.file)
      const form = new FormData()
      form.append('file', blob, String(payload.name || name))
      return absolute((await api.post(`${site}/files`, form, config)).data)
    }
    case 'filesList':
      return ((await api.get(`${site}/files`, config)).data as any[]).map(absolute)
    case 'filesRemove':
      await api.delete(`${site}/files/${encodeURIComponent(String(payload.id ?? ''))}`, config)
      return {}
    default:
      throw new Error('Funzione non disponibile.')
  }
}
