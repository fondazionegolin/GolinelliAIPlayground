import type { AxiosInstance, AxiosRequestConfig } from 'axios'
import api from '@/lib/api'
import { v4 } from 'uuid'

export const platformRequestId = () => v4()

export type FieldValue = string | number | boolean | null | unknown[] | Record<string, unknown>
export type PlatformValues = Record<string, FieldValue>
export type PlatformRole = 'owner' | 'editor' | 'reviewer' | 'participant' | 'viewer'
export type PlatformField = { key: string; label: string; type: 'text' | 'long_text' | 'number' | 'boolean' | 'json' | 'image' | 'file'; required: boolean }
export type PlatformCollection = { key: string; label: string; mode: 'content' | 'personal' | 'community'; fields: PlatformField[] }
export type PlatformRecord = { id: string; values: PlatformValues; published: boolean; draft_changed: boolean; own: boolean; updated_at: string; author?: string }
export type PlatformMember = { key: string; label: string; role: Exclude<PlatformRole, 'owner'> }
export type PlatformAsset = { id: string; name: string; media_type: string; size_bytes: number }
export type PlatformEvent = { id: string; actor: string; name: string; role: PlatformRole; action: string; source: 'server' | 'app'; object_key: string | null; object_id: string | null; details: Record<string, FieldValue>; revision: number; at: string }
export type PlatformPerson = { key: string; name: string; opens: number; events: number; last_at: string | null }
export type PlatformInfo = {
  id: string
  title: string
  role: PlatformRole
  active: boolean
  session_access: boolean
  has_admin?: boolean
  outdated?: boolean
  project_id?: string | null
  session_id?: string | null
  revision: number
  url_path: string
  admin_path: string
  schema: { collections: PlatformCollection[]; events: string[] }
}
export type PlatformLaunch = Pick<PlatformInfo, 'id' | 'title' | 'role' | 'revision'> & { mode?: 'app' | 'admin'; preview?: boolean; user?: { key: string; name: string }; has_admin?: boolean; admin_path?: string; bundle: { js: string; css: string } }
type Page<T> = { items: T[]; has_more: boolean }

const root = '/vibe-platforms'
const platformPath = (id: string) => `${root}/${encodeURIComponent(id)}`
const recordsPath = (id: string, key: string) => `${platformPath(id)}/records/${encodeURIComponent(key)}`
const recordPath = (id: string, key: string, recordId: string) => `${recordsPath(id, key)}/${encodeURIComponent(recordId)}`

/** With `preview` every call runs as the platform's «test student» (see backend `_access`): same view and rights as a real student. */
type Http = Pick<AxiosInstance, 'get' | 'post' | 'put' | 'delete'>

function client(preview: boolean): Http {
  if (!preview) return api
  const as = (config?: AxiosRequestConfig): AxiosRequestConfig => ({ ...config, headers: { ...config?.headers, 'X-Vibe-Preview': 'student' } })
  return {
    get: (url, config) => api.get(url, as(config)),
    post: (url, data, config) => api.post(url, data, as(config)),
    put: (url, data, config) => api.put(url, data, as(config)),
    delete: (url, config) => api.delete(url, as(config)),
  } as Http
}

export const createVibePlatformApi = (preview = false) => {
  const http = client(preview)
  return {
  forProject: (projectId: string) => http.get<PlatformInfo | null>(`${root}/projects/${projectId}`),
  publish: (projectId: string, sessionId?: string) => http.post<PlatformInfo>(`${root}/projects/${projectId}/publish`, sessionId ? { session_id: sessionId } : undefined, { timeout: 170000 }),
  launch: (id: string, requestId: string, admin = false) => http.post<PlatformLaunch>(`${platformPath(id)}/launch`, undefined, { params: { request_id: requestId, admin } }),
  loadState: (id: string, key: string) => http.get<{ key: string; value: unknown }>(`${platformPath(id)}/state`, { params: { key } }),
  saveState: (id: string, key: string, value: unknown) => http.put<{ key: string; value: unknown }>(`${platformPath(id)}/state`, { value }, { params: { key } }),
  deleteState: (id: string, key: string) => http.delete(`${platformPath(id)}/state`, { params: { key } }),
  admin: (id: string) => http.get<PlatformInfo & { members: PlatformMember[] }>(`${platformPath(id)}/admin`),
  settings: (id: string, data: { active: boolean; session_access: boolean }) => http.put<PlatformInfo>(`${platformPath(id)}/settings`, data),
  member: (id: string, email: string, role: PlatformMember['role']) => http.put<PlatformMember>(`${platformPath(id)}/members`, { email, role }),
  removeMember: (id: string, key: string) => http.delete(`${platformPath(id)}/members/${encodeURIComponent(key)}`),
  records: (id: string, key: string, manage: boolean, offset = 0, limit = 50) =>
    http.get<Page<PlatformRecord>>(recordsPath(id, key), { params: { manage, offset, limit } }),
  save: (id: string, key: string, values: PlatformValues, manage: boolean, recordId?: string, requestId: string = platformRequestId(), draft = false) => {
    const data = { values, request_id: requestId, draft }
    const options = { params: { manage } }
    return recordId ? http.put<PlatformRecord>(recordPath(id, key, recordId), data, options) : http.post<PlatformRecord>(recordsPath(id, key), data, options)
  },
  remove: (id: string, key: string, recordId: string, manage: boolean) => http.delete(recordPath(id, key, recordId), { params: { manage } }),
  visibility: (id: string, key: string, recordId: string, visible: boolean) =>
    http.put<PlatformRecord>(`${recordPath(id, key, recordId)}/publication`, undefined, { params: { visible } }),
  assets: (id: string) => http.get<PlatformAsset[]>(`${platformPath(id)}/assets`),
  upload: (id: string, file: Blob, name: string, collection?: string) => {
    const form = new FormData()
    form.append('file', file, name)
    return http.post<PlatformAsset>(`${platformPath(id)}/assets`, form, { params: { collection } })
  },
  asset: (id: string, assetId: string, manage: boolean) =>
    http.get<Blob>(`${platformPath(id)}/assets/${encodeURIComponent(assetId)}/file`, { params: { manage }, responseType: 'blob' }),
  events: (id: string, offset = 0, person?: string, action?: string) =>
    http.get<Page<PlatformEvent>>(`${platformPath(id)}/events`, { params: { offset, person, action } }),
  activity: (id: string) => http.get<PlatformPerson[]>(`${platformPath(id)}/activity`),
  teacherbotInfo: (id: string, botId: string) => http.get<Record<string, unknown>>(`${platformPath(id)}/teacherbots/${encodeURIComponent(botId)}`),
  teacherbotChat: (id: string, botId: string, data: { content: string; conversation_id?: string | null; history?: { role: string; content: string }[] }) =>
    http.post<{ response: string; conversation_id: string | null }>(`${platformPath(id)}/teacherbots/${encodeURIComponent(botId)}/chat`, data, { timeout: 120000 }),
  openCanvas: (id: string, data: { title: string; intro?: string; items: unknown[] }) =>
    http.post<{ id: string; url: string }>(`${platformPath(id)}/canvas`, { ...data, request_id: platformRequestId() }),
  track: (id: string, action: string, item?: string, value?: FieldValue) =>
    http.post(`${platformPath(id)}/events`, { action, item, value, request_id: platformRequestId() }),
  }
}

export const vibePlatformApi = createVibePlatformApi()

const TEXT_LIMITS: Record<string, number> = { text: 400, long_text: 16000 }

/** Same rules as the server (schemas/vibe_platform.py): the draft preview fails exactly where the published platform would. */
export function validatePlatformValues(collection: PlatformCollection, values: Record<string, unknown>, complete: boolean) {
  const fields = new Map(collection.fields.map((field) => [field.key, field]))
  const unknown = Object.keys(values).filter((key) => !fields.has(key))
  if (unknown.length) throw new Error(`[422] Campi non dichiarati in platform.json: ${unknown.join(', ')}`)
  for (const field of collection.fields) {
    const value = values[field.key]
    const name = `${field.label} (${field.key})`
    if (value === null || value === undefined || (typeof value === 'string' && !value.trim())) {
      if (complete && field.required) throw new Error(`[422] Campo obbligatorio: ${field.label}`)
      continue
    }
    if (field.type in TEXT_LIMITS) {
      if (typeof value !== 'string') throw new Error(`[422] ${name} è ${field.type}: serve una stringa${typeof value === 'object' ? ' — per elenchi o oggetti usa type json' : ''}`)
      if (value.length > TEXT_LIMITS[field.type]) {
        const hint = /^\s*[[{]/.test(value) ? ' — sono dati strutturati: usa type json senza JSON.stringify' : value.startsWith('data:') ? " — è un'immagine: usa type image" : field.type === 'text' ? ' — per testi lunghi usa long_text' : ''
        throw new Error(`[422] ${name} è ${field.type}: massimo ${TEXT_LIMITS[field.type]} caratteri, ricevuti ${value.length}${hint}`)
      }
    } else if (field.type === 'number') {
      if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`[422] ${name} è number: serve un numero`)
    } else if (field.type === 'boolean') {
      if (typeof value !== 'boolean') throw new Error(`[422] ${name} è boolean: serve true o false`)
    } else if (field.type === 'json') {
      let parsed: unknown = value
      if (typeof value === 'string') {
        try { parsed = JSON.parse(value) } catch { throw new Error(`[422] ${name} è json: passa l'array o l'oggetto così com'è (senza JSON.stringify)`) }
      }
      if (typeof parsed !== 'object' || parsed === null) throw new Error(`[422] ${name} è json: serve un array o un oggetto`)
      if (JSON.stringify(parsed).length > 64000) throw new Error(`[422] ${name}: dati troppo grandi`)
    } else if (typeof value !== 'string' || (!value.startsWith('data:image/') && !/^[0-9a-f-]{36}$/i.test(value))) {
      throw new Error(`[422] ${name} è ${field.type}: serve l'id restituito da upload${field.type === 'image' ? ' oppure un data URL di immagine' : ''}`)
    } else if (value.startsWith('data:') && value.length > 600000) {
      throw new Error(`[422] ${name}: immagine troppo grande`)
    }
  }
}

export function platformError(error: unknown, fallback: string) {
  const detail = (error as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail
  return typeof detail === 'string' ? detail : fallback
}

/** The backend asks for a session when the project is not tied to one: {code: 'session_required'}. */
export function needsSession(error: unknown) {
  const detail = (error as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail
  return typeof detail === 'object' && detail !== null && (detail as { code?: string }).code === 'session_required'
}
