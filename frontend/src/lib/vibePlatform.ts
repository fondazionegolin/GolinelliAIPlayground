import api from '@/lib/api'
import { v4 } from 'uuid'

export const platformRequestId = () => v4()

export type FieldValue = string | number | boolean | null
export type PlatformValues = Record<string, FieldValue>
export type PlatformRole = 'owner' | 'editor' | 'reviewer' | 'participant' | 'viewer'
export type PlatformField = { key: string; label: string; type: 'text' | 'long_text' | 'number' | 'boolean' | 'image' | 'file'; required: boolean }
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
export type PlatformLaunch = Pick<PlatformInfo, 'id' | 'title' | 'role' | 'revision'> & { mode?: 'app' | 'admin'; has_admin?: boolean; admin_path?: string; bundle: { js: string; css: string } }
type Page<T> = { items: T[]; has_more: boolean }

const root = '/vibe-platforms'
const platformPath = (id: string) => `${root}/${encodeURIComponent(id)}`
const recordsPath = (id: string, key: string) => `${platformPath(id)}/records/${encodeURIComponent(key)}`
const recordPath = (id: string, key: string, recordId: string) => `${recordsPath(id, key)}/${encodeURIComponent(recordId)}`

export const vibePlatformApi = {
  forProject: (projectId: string) => api.get<PlatformInfo | null>(`${root}/projects/${projectId}`),
  publish: (projectId: string, sessionId?: string) => api.post<PlatformInfo>(`${root}/projects/${projectId}/publish`, sessionId ? { session_id: sessionId } : undefined, { timeout: 170000 }),
  launch: (id: string, requestId: string, admin = false) => api.post<PlatformLaunch>(`${platformPath(id)}/launch`, undefined, { params: { request_id: requestId, admin } }),
  loadState: (id: string, key: string) => api.get<{ key: string; value: unknown }>(`${platformPath(id)}/state`, { params: { key } }),
  saveState: (id: string, key: string, value: unknown) => api.put<{ key: string; value: unknown }>(`${platformPath(id)}/state`, { value }, { params: { key } }),
  deleteState: (id: string, key: string) => api.delete(`${platformPath(id)}/state`, { params: { key } }),
  admin: (id: string) => api.get<PlatformInfo & { members: PlatformMember[] }>(`${platformPath(id)}/admin`),
  settings: (id: string, data: { active: boolean; session_access: boolean }) => api.put<PlatformInfo>(`${platformPath(id)}/settings`, data),
  member: (id: string, email: string, role: PlatformMember['role']) => api.put<PlatformMember>(`${platformPath(id)}/members`, { email, role }),
  removeMember: (id: string, key: string) => api.delete(`${platformPath(id)}/members/${encodeURIComponent(key)}`),
  records: (id: string, key: string, manage: boolean, offset = 0, limit = 50) =>
    api.get<Page<PlatformRecord>>(recordsPath(id, key), { params: { manage, offset, limit } }),
  save: (id: string, key: string, values: PlatformValues, manage: boolean, recordId?: string, requestId: string = platformRequestId(), draft = false) => {
    const data = { values, request_id: requestId, draft }
    const options = { params: { manage } }
    return recordId ? api.put<PlatformRecord>(recordPath(id, key, recordId), data, options) : api.post<PlatformRecord>(recordsPath(id, key), data, options)
  },
  remove: (id: string, key: string, recordId: string, manage: boolean) => api.delete(recordPath(id, key, recordId), { params: { manage } }),
  visibility: (id: string, key: string, recordId: string, visible: boolean) =>
    api.put<PlatformRecord>(`${recordPath(id, key, recordId)}/publication`, undefined, { params: { visible } }),
  assets: (id: string) => api.get<PlatformAsset[]>(`${platformPath(id)}/assets`),
  upload: (id: string, file: Blob, name: string, collection?: string) => {
    const form = new FormData()
    form.append('file', file, name)
    return api.post<PlatformAsset>(`${platformPath(id)}/assets`, form, { params: { collection } })
  },
  asset: (id: string, assetId: string, manage: boolean) =>
    api.get<Blob>(`${platformPath(id)}/assets/${encodeURIComponent(assetId)}/file`, { params: { manage }, responseType: 'blob' }),
  events: (id: string, offset = 0, person?: string, action?: string) =>
    api.get<Page<PlatformEvent>>(`${platformPath(id)}/events`, { params: { offset, person, action } }),
  activity: (id: string) => api.get<PlatformPerson[]>(`${platformPath(id)}/activity`),
  track: (id: string, action: string, item?: string, value?: FieldValue) =>
    api.post(`${platformPath(id)}/events`, { action, item, value, request_id: platformRequestId() }),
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
