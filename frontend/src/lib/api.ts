import { embedExportImages } from '@/lib/documentExport'
import { getResponseLength } from '@/lib/responseLength'
import axios from 'axios'
import type { EnvironmentalFootprintResponse } from '@/lib/environmentalImpact'
import type { BotAvatarStyle } from '@/lib/botAvatar'
import { LANG_STORAGE_KEY, normalizeLanguageCode } from '@/i18n/i18n'
import { useAuthStore } from '@/stores/auth'
import type { VibeDocument, VibePlanningAttachments, VibeProjectImage } from '@/lib/vibeAttachments'
import { platformAdminLogin } from '@/lib/vibePlatformRoutes'

export interface BotLiveVoiceSettings {
  voice: string | null
  style: 'warm' | 'natural' | 'strict'
  pace: 'slow' | 'normal' | 'fast'
}

export interface SupportChatSettings {
  avatar_enabled: boolean
  avatar_style: BotAvatarStyle | null
  live_voice_settings: BotLiveVoiceSettings
  /** "elevenlabs": answers are spoken by ElevenLabs, whose timings drive the avatar's lips. */
  voice_engine: 'openai' | 'elevenlabs'
  eleven_voice_id: string | null
  eleven_stability: number
  eleven_similarity: number
  interaction: 'concise' | 'balanced' | 'proactive'
  custom_prompt: string | null
  default_prompt: string
}

let isHandlingUnauthorized = false

const api = axios.create({
  baseURL: '/api/v1',
  withCredentials: true,
})


/** Sections with their own model menu (Admin → Modelli); keep in sync with backend model_selection.SCOPES. */
export type ModelScope = 'chat' | 'vibelab' | 'vibelab_students' | 'models3d' | 'models3d_students' | 'notebook' | 'canvas' | 'documents' | 'agentic' | 'video_studio'
export const getApiAuthHeaders = (): Record<string, string> => {
  const studentToken = localStorage.getItem('student_token')
  const publicLiveToken = window.location.pathname.startsWith('/live/') ? sessionStorage.getItem('public_live_token') : null
  const publicBotToken = window.location.pathname.startsWith('/bot/') ? sessionStorage.getItem('public_bot_token') : null
  const isTeacherStudentMode = localStorage.getItem('_preview_mode') === 'true'
    || Boolean(localStorage.getItem('_subjective_mode'))
  const isStudentRoute = window.location.pathname.startsWith('/student')
  let hasTeacherAuth = false
  try {
    const raw = localStorage.getItem('eduai-auth')
    if (raw) {
      const parsed = JSON.parse(raw)
      const state = parsed?.state
      hasTeacherAuth = Boolean(state?.user && state?.accessToken)
    }
  } catch {
    hasTeacherAuth = false
  }

  // Important: don't send student-token when teacher auth is active,
  // otherwise mixed auth routes may resolve the request as student.
  if (publicLiveToken) {
    return { 'student-token': publicLiveToken }
  }
  if (publicBotToken) {
    return { 'student-token': publicBotToken }
  }
  if (studentToken && (isTeacherStudentMode || isStudentRoute || !hasTeacherAuth)) {
    return { 'student-token': studentToken }
  }
  return {}
}

api.interceptors.request.use((config) => {
  Object.assign(config.headers, getApiAuthHeaders())
  const appLanguage = normalizeLanguageCode(localStorage.getItem(LANG_STORAGE_KEY))
  config.headers['Accept-Language'] = appLanguage
  config.headers['X-App-Language'] = appLanguage
  config.headers['X-Response-Length'] = getResponseLength()
  return config
})

api.interceptors.response.use(
  (response) => response,
  (error) => {
    if (error.response?.status === 401) {
      const url: string = error.config?.url ?? ''
      const isTeacherStudentMode = localStorage.getItem('_preview_mode') === 'true'
        || Boolean(localStorage.getItem('_subjective_mode'))
      // Only redirect for auth-critical endpoints; never for content/chat calls
      const isContentCall = url.includes('/llm/') || url.includes('/desktop')
      const isStudentAccessFlow = url.includes('/student/join') || url.includes('/student/check-access')
      const isPublicTeacherbotLink = url.includes('/public/teacherbot-links')
      const isPublicLiveLink = url.includes('/public/live/')
      const isPublicLivePage = window.location.pathname.startsWith('/live/') || window.location.pathname.startsWith('/bot/')
      const isVibePlatformPage = window.location.pathname.startsWith('/vibe/')
      // In preview/subjective mode StudentDashboard restores the backed-up teacher
      // session. A hard redirect here would win that race and land on /login.
      if (!isTeacherStudentMode && !url.includes('/auth/login') && !isContentCall && !isStudentAccessFlow && !isPublicTeacherbotLink && !isPublicLiveLink && !isPublicLivePage && !isVibePlatformPage) {
        // The HTTP-only cookie can expire while Zustand still has a persisted
        // authenticated user. Clear both the in-memory and persisted state before
        // navigating, otherwise /login mounts authenticated-only queries which
        // return 401 and trigger an endless full-page reload loop.
        useAuthStore.getState().logout()

        if (window.location.pathname !== '/login' && !isHandlingUnauthorized) {
          isHandlingUnauthorized = true
          window.location.replace(platformAdminLogin(window.location.pathname))
        }
      }
    }
    return Promise.reject(error)
  }
)

export default api

export type ServerHealthStatus = 'green' | 'yellow' | 'red'
export interface ServerHealthResponse {
  status: ServerHealthStatus
  summary: string
  reasons: string[]
  checked_at?: string
  metrics?: {
    cpu_percent?: number | null
    memory_percent?: number | null
    gpu_available?: boolean | null
    gpu_percent?: number | null
    gpu_memory_percent?: number | null
    database_ms?: number | null
    redis_ms?: number | null
    network_ms?: number | null
  }
}

export const systemApi = {
  health: () => api.get<ServerHealthResponse>('/system/health', { timeout: 5000 }),
}

export const agenticApi = {
  getRegistry: () => api.get('/agentic/registry'),
  validateWorkflow: (data: { title: string; graph: Record<string, unknown> }) =>
    api.post('/agentic/validate', data),
  executeNode: (node: Record<string, unknown>, inputs: Record<string, unknown> = {}, workflowId?: string | null) =>
    api.post('/agentic/execute-node', { node, inputs, workflow_id: workflowId || undefined }),
  assistantIntake: (data: { intent: string; answers?: Array<{ question: string; answer: string }> }) =>
    api.post('/agentic/assistant/intake', data, { timeout: 90000 }),
  assistantLint: (graph: Record<string, unknown>) => api.post('/agentic/assistant/lint', { graph }),
  assistantPlanUrl: '/api/v1/agentic/assistant/plan',
  assistantEditUrl: '/api/v1/agentic/assistant/edit',
  listAssistantConversations: (workflowId?: string | null) =>
    api.get('/agentic/assistant/conversations', { params: workflowId ? { workflow_id: workflowId } : undefined }),
  getAssistantConversation: (id: string) => api.get(`/agentic/assistant/conversations/${id}`),
  createAssistantConversation: (data: { workflow_id?: string | null; title: string; messages: unknown[] }) =>
    api.post('/agentic/assistant/conversations', data),
  updateAssistantConversation: (id: string, data: { title?: string; workflow_id?: string | null; messages?: unknown[] }) =>
    api.put(`/agentic/assistant/conversations/${id}`, data),
  deleteAssistantConversation: (id: string) => api.delete(`/agentic/assistant/conversations/${id}`),
  listWorkflows: () => api.get('/agentic/workflows'),
  getWorkflow: (workflowId: string) => api.get(`/agentic/workflows/${workflowId}`),
  createWorkflow: (data: { title: string; graph: Record<string, unknown> }) =>
    api.post('/agentic/workflows', data),
  updateWorkflow: (workflowId: string, data: { title: string; graph: Record<string, unknown> }) =>
    api.put(`/agentic/workflows/${workflowId}`, data),
  deleteWorkflow: (workflowId: string) => api.delete(`/agentic/workflows/${workflowId}`),
  duplicateWorkflow: (workflowId: string) => api.post(`/agentic/workflows/${workflowId}/duplicate`),
  createRun: (workflowId: string, inputs: Record<string, unknown> = {}, sessionId?: string, signal?: AbortSignal, background = false) =>
    api.post(`/agentic/workflows/${workflowId}/runs`, { inputs, session_id: sessionId || null, background }, { signal, params: background ? { studio: true } : undefined }),
  listRuns: (workflowId: string) => api.get(`/agentic/workflows/${workflowId}/runs`),
  getRun: (runId: string, signal?: AbortSignal) => api.get(`/agentic/runs/${runId}`, { signal, params: { studio: true } }),
  getRunImage: (runId: string, nodeRunId: string, signal: AbortSignal) =>
    api.get<Blob>(`/agentic/runs/${runId}/nodes/${nodeRunId}/image`, { signal, responseType: 'blob' }),
  provideInput: (runId: string, content: string, signal?: AbortSignal, background = false) =>
    api.post(`/agentic/runs/${runId}/input`, { content, background }, { signal, params: background ? { studio: true } : undefined }),
  stopRun: (runId: string) => api.post(`/agentic/runs/${runId}/stop`, undefined, { params: { studio: true } }),
  listDatasets: () => api.get('/agentic/datasets'),
  createDataset: (data: { title: string; table: Record<string, unknown> }) => api.post('/agentic/datasets', data),
  deleteDataset: (datasetId: string) => api.delete(`/agentic/datasets/${datasetId}`),
  getSessionChatbot: (sessionId: string) => api.get(`/agentic/sessions/${sessionId}/chatbot`),
  provideSessionChatInput: (sessionId: string, runId: string, content: string) =>
    api.post(`/agentic/sessions/${sessionId}/chatbot/runs/${runId}/input`, { content }),
}

export type WorkflowShareState = {
  id: string; title: string
  shared_class_ids: string[]; shared_session_ids: string[]
  public_enabled: boolean; public_token: string | null
}
export type WorkflowShareTargets = {
  classes: Array<{ id: string; name: string; school_grade?: string | null }>
  sessions: Array<{ id: string; title: string; class_id: string; class_name: string }>
}
export type SharedWorkflowApp = {
  id: string; title: string; author: string; chat: boolean; updated_at: string
  graph: { nodes: Array<{ id: string; instanceId: string; config: Record<string, unknown> }>; edges: Array<{ from: string; to: string }> }
}
export type SharedWorkflowRun = {
  id: string; status: string; output?: Record<string, unknown>; error?: string | null
  nodes: Array<{ node_instance_id: string; visit?: number; label: string; status: string; output?: Record<string, unknown>; error?: string | null }>
}

/** Workflows shared as runnable apps: teacher's share settings, the student list, and the anonymous public link. */
export const agenticSharingApi = {
  targets: () => api.get<WorkflowShareTargets>('/agentic/share/targets'),
  getShare: (workflowId: string) => api.get<WorkflowShareState>(`/agentic/share/workflows/${workflowId}`),
  updateShare: (workflowId: string, data: { class_ids?: string[]; session_ids?: string[]; public_enabled?: boolean; regenerate_token?: boolean }) =>
    api.put<WorkflowShareState>(`/agentic/share/workflows/${workflowId}`, data),
  studentList: () => api.get<SharedWorkflowApp[]>('/agentic/share/student'),
  publicApp: (token: string) => api.get<SharedWorkflowApp>(`/agentic/share/public/${token}`),
  publicStart: (token: string) => api.post<SharedWorkflowRun>(`/agentic/share/public/${token}/runs`, {}),
  publicRun: (token: string, runId: string) => api.get<SharedWorkflowRun>(`/agentic/share/public/${token}/runs/${runId}`),
  publicInput: (token: string, runId: string, content: string) =>
    api.post<SharedWorkflowRun>(`/agentic/share/public/${token}/runs/${runId}/input`, { content }),
}

export const authApi = {
  login: (email: string, password: string) =>
    api.post('/auth/login', { email, password }),
  logout: () => api.post('/auth/logout'),
  getLegalConsents: () =>
    api.get('/auth/legal-consents/me'),
  acceptLegalConsent: (documentKey: string) =>
    api.post('/auth/legal-consents/accept', { document_key: documentKey }),
  getPublicSettings: (tenantSlug?: string) =>
    api.get('/auth/public-settings', { params: { tenant_slug: tenantSlug } }),
  requestTeacher: (data: { email: string; first_name: string; last_name: string; tenant_slug?: string; school_name?: string }) =>
    api.post('/auth/teachers/request', data),
  getResetPasswordInfo: (token: string) =>
    api.get(`/auth/reset-password/${token}`),
  setNewPassword: (token: string, data: { new_password: string; confirm_password: string }) =>
    api.post(`/auth/reset-password/${token}`, data),
  forgotPassword: (email: string) =>
    api.post('/auth/forgot-password', { email }),
}

/** Foreground presence of signed-in teachers: «accessi e permanenza» of the admin research report. */
export const presenceApi = {
  ping: () => api.post('/presence/ping'),
}

export const studentApi = {
  checkAccess: (join_code: string, nickname: string) =>
    api.post('/student/check-access', { join_code, nickname }),
  join: (join_code: string, nickname: string, password: string) =>
    api.post('/student/join', { join_code, nickname, password }),
  getSession: () => api.get('/student/session'),
  // active=false while the tab is hidden: keeps the student online but does not count as time on the platform.
  heartbeat: (active = true) => api.post('/student/heartbeat', { active }),
  getTasks: () => api.get('/student/tasks'),
  submitTask: (taskId: string, content?: string, content_json?: string) =>
    api.post(`/student/tasks/${taskId}/submit`, null, { params: { content, content_json } }),
  acknowledgeTaskCorrection: (taskId: string) =>
    api.post(`/student/tasks/${taskId}/correction/read`),
  acknowledgeTaskFeedback: (taskId: string) =>
    api.post(`/student/tasks/${taskId}/feedback/read`),
  submitDocument: (data: { title: string; content_type: string; content_json: string }) =>
    api.post('/student/documents/submit', data),
  acceptDocumentCorrection: (submissionId: string) =>
    api.post(`/student/documents/submissions/${submissionId}/correction/accept`),
  listDocumentDrafts: () => api.get('/student/documents/drafts'),
  createDocumentDraft: (data: { title: string; doc_type: string; content_json: string }) =>
    api.post('/student/documents/drafts', data),
  updateDocumentDraft: (draftId: string, data: { title?: string; doc_type?: string; content_json?: string }) =>
    api.patch(`/student/documents/drafts/${draftId}`, data),
  deleteDocumentDraft: (draftId: string) =>
    api.delete(`/student/documents/drafts/${draftId}`),
  getCanvas: (sessionId: string, canvasName: string) =>
    api.get(`/student/sessions/${sessionId}/canvas`, { params: { canvas_name: canvasName } }),
  updateCanvas: (sessionId: string, canvasName: string, data: { title?: string; content_json: string; base_version?: number }) =>
    api.put(`/student/sessions/${sessionId}/canvas`, data, { params: { canvas_name: canvasName } }),
  getProfile: () => api.get('/student/profile'),
  updateProfile: (data: { avatar_url?: string; ui_accent?: string; ui_theme?: 'light' | 'dark' }) =>
    api.patch('/student/profile', data),
  getCreditBalance: () => api.get('/student/credits/balance'),
  listConsents: () => api.get('/student/consents'),
  acceptConsent: (consentKey: string) => api.post('/student/consents/accept', { consent_key: consentKey }),
  getCreditHistory: (limit = 20) => api.get('/student/credits/history', { params: { limit } }),
}

export const codingApi = {
  listBriefs: (sessionId?: string) =>
    api.get('/coding/briefs', { params: sessionId ? { session_id: sessionId } : undefined }),
  listProjects: (sessionId?: string, scope?: 'mine') =>
    api.get('/coding/projects', { params: scope ? { scope } : sessionId ? { session_id: sessionId } : undefined }),
  /** Teacher: independent copies of a project in other classes / sessions (optionally announced in their class chat). */
  copyProjectToSessions: (projectId: string, sessionIds: string[], shareWithClass = false) =>
    api.post(`/coding/projects/${projectId}/copy-to-sessions`, { session_ids: sessionIds, share_with_class: shareWithClass }),
  getTeam: (projectId: string) => api.get(`/coding/projects/${projectId}/team`),
  listCollaborators: (projectId: string) => api.get(`/coding/projects/${projectId}/collaborators`),
  replaceCollaborators: (projectId: string, studentIds: string[]) =>
    api.put(`/coding/projects/${projectId}/collaborators`, { student_ids: studentIds }),
  answerInvitation: (projectId: string, decision: 'accept' | 'decline' | 'leave') =>
    api.post(`/coding/projects/${projectId}/invite/${decision}`),
  listPullRequests: (projectId: string) => api.get(`/coding/projects/${projectId}/pull-requests`),
  getPullRequest: (projectId: string, prId: string) => api.get(`/coding/projects/${projectId}/pull-requests/${prId}`),
  createPullRequest: (projectId: string, data: { title: string; description?: string }) =>
    api.post(`/coding/projects/${projectId}/pull-requests`, data),
  testPullRequest: (projectId: string, prId: string) => api.post(`/coding/projects/${projectId}/pull-requests/${prId}/test`),
  resolvePullRequest: (projectId: string, prId: string, data: { path: string; choice: 'ours' | 'theirs' | 'custom'; content?: string }) =>
    api.post(`/coding/projects/${projectId}/pull-requests/${prId}/resolve`, data),
  mergePullRequest: (projectId: string, prId: string) => api.post(`/coding/projects/${projectId}/pull-requests/${prId}/merge`),
  rejectPullRequest: (projectId: string, prId: string, note = '') =>
    api.post(`/coding/projects/${projectId}/pull-requests/${prId}/reject`, { note }),
  closePullRequest: (projectId: string, prId: string) => api.post(`/coding/projects/${projectId}/pull-requests/${prId}/close`),
  createProject: (data: {
    title: string
    session_id?: string
    brief_id?: string
    template_key?: string
    initial_prompt?: string
    kb_files?: { path: string; content: string }[]
    documents?: VibeDocument[]
    images?: VibeProjectImage[]
  }) => api.post('/coding/projects', data),
  getProject: (projectId: string) =>
    api.get(`/coding/projects/${projectId}`),
  addMessage: (projectId: string, data: { content: string; metadata_json?: Record<string, unknown> }) =>
    api.post(`/coding/projects/${projectId}/messages`, data),
  generateProject: (projectId: string, data: { prompt?: string; files?: { path: string; content: string; language?: string }[] }) =>
    api.post(`/coding/projects/${projectId}/generate`, data),
  verifyPreview: (projectId: string, versionId: string, body: { source_hash: string; status: 'observed' | 'failed'; errors: string[] }) =>
    api.post(`/coding/projects/${projectId}/versions/${versionId}/verification`, body),
  generateProjectStreamUrl: (projectId: string) => `/api/v1/coding/projects/${projectId}/generate-stream`,
  aiChatStreamUrl: () => '/api/v1/coding/ai/chat-stream',
  visualReview: (projectId: string, image: string) => api.post(`/coding/projects/${projectId}/visual-review`, { image }),
  getSharedData: (projectId: string, key: string) => api.get(`/coding/projects/${projectId}/shared/${encodeURIComponent(key)}`),
  putSharedData: (projectId: string, key: string, value: unknown) => api.put(`/coding/projects/${projectId}/shared/${encodeURIComponent(key)}`, { value }),
  appendSharedData: (projectId: string, key: string, value: unknown) => api.post(`/coding/projects/${projectId}/shared/${encodeURIComponent(key)}/append`, { value }),
  aiVision: (data: { image: string; prompt?: string }) => api.post('/coding/ai/vision', data),
  refineChecklist: (projectId: string, files: { path: string; content: string }[]) =>
    api.post(`/coding/projects/${projectId}/refine-checklist`, { files }, { timeout: 120000 }),
  setThumbnail: (projectId: string, image: string) => api.put(`/coding/projects/${projectId}/thumbnail`, { image }),
  aiTile: (z: number, x: number, y: number) => api.get(`/coding/ai/tiles/${z}/${x}/${y}`, { responseType: 'blob', timeout: 25000 }),
  aiPlaces: (data: { query?: string; lat?: number; lon?: number; limit?: number; country?: string; zoom?: number }) => api.post('/coding/ai/places', data),
  interview: (data: { title?: string; prompt?: string }) =>
    api.post('/coding/ai/interview', data),
  interviewChat: (data: { title?: string; prompt: string; force_confirm?: boolean; messages: { role: 'user' | 'assistant'; content: string; kind?: string }[] } & VibePlanningAttachments) =>
    api.post('/coding/ai/interview-chat', data),
  spec: (data: { title?: string; prompt: string; messages?: { role: 'user' | 'assistant'; content: string }[] }) =>
    api.post('/coding/ai/spec', data, { timeout: 180000 }),
  specStreamUrl: () => '/api/v1/coding/ai/spec-stream',
  uiReview: (projectId: string, data: { files?: { path: string; content: string; language?: string }[] }) =>
    api.post(`/coding/projects/${projectId}/ui-review`, data),
  createVersion: (projectId: string, data: { parent_version_id?: string | null; source_manifest_json: Record<string, unknown>; artifact_manifest_json?: Record<string, unknown>; build_status?: string; review_status?: string }) =>
    api.post(`/coding/projects/${projectId}/versions`, data),
  saveDraft: (projectId: string, data: { parent_version_id?: string | null; source_manifest_json: Record<string, unknown>; artifact_manifest_json?: Record<string, unknown>; build_status?: string; review_status?: string }) =>
    api.put(`/coding/projects/${projectId}/draft`, data),
  getProjectData: (projectId: string, key: string) =>
    api.get(`/coding/projects/${projectId}/data/${encodeURIComponent(key)}`),
  putProjectData: (projectId: string, key: string, value: unknown) =>
    api.put(`/coding/projects/${projectId}/data/${encodeURIComponent(key)}`, { value }),
  deleteProjectData: (projectId: string, key: string) =>
    api.delete(`/coding/projects/${projectId}/data/${encodeURIComponent(key)}`),
  // Demo data of an ordinary page (visitors' data, demo accounts, uploaded files): owner overview and reset.
  getSiteAdmin: (projectId: string) => api.get(`/coding/projects/${projectId}/site-admin`),
  resetSiteData: (projectId: string, body: { shared?: boolean; owner?: boolean }) =>
    api.post(`/coding/projects/${projectId}/site-admin/reset`, body),
  deleteSiteAccount: (projectId: string, accountId: string) =>
    api.delete(`/coding/projects/${projectId}/site-admin/accounts/${accountId}`),
  shareToClass: (projectId: string) =>
    api.post(`/coding/projects/${projectId}/share-to-class`),
  forkProject: (projectId: string) =>
    api.post(`/coding/projects/${projectId}/fork`),
  commitToCreator: (projectId: string) =>
    api.post(`/coding/projects/${projectId}/commit-to-creator`),
  listCommits: (projectId: string) =>
    api.get(`/coding/projects/${projectId}/commits`),
  mergeCommit: (projectId: string, commitMessageId: string) =>
    api.post(`/coding/projects/${projectId}/commits/${commitMessageId}/merge`),
  rollbackVersion: (projectId: string, versionId: string) =>
    api.post(`/coding/projects/${projectId}/versions/${versionId}/rollback`),
  getUpstreamStatus: (projectId: string) =>
    api.get(`/coding/projects/${projectId}/upstream-status`),
  pullUpstream: (projectId: string) =>
    api.post(`/coding/projects/${projectId}/pull-upstream`),
  publishProject: (projectId: string) =>
    api.post(`/coding/projects/${projectId}/publish`),
  /** Take the public site offline (and switch off a platform); publishing again restores the same link. */
  unpublishProject: (projectId: string) => api.post(`/coding/projects/${projectId}/unpublish`),
  /** Undo «Condividi con la classe». */
  hideProjectFromClass: (projectId: string) => api.post(`/coding/projects/${projectId}/hide-from-class`),
  deleteProject: (projectId: string) => api.delete(`/coding/projects/${projectId}`),
  getSourceShare: (projectId: string) => api.get(`/coding/projects/${projectId}/source-share`),
  updateSourceShare: (projectId: string, data: { enabled?: boolean; refresh?: boolean; regenerate?: boolean }) =>
    api.put(`/coding/projects/${projectId}/source-share`, data),
  downloadSourceBundle: (projectId: string) => api.get(`/coding/projects/${projectId}/source.json`, { responseType: 'blob' }),
  previewSource: (data: { link?: string; bundle?: unknown }) => api.post('/coding/source/preview', data, { timeout: 60000 }),
  importSource: (data: { link?: string; bundle?: unknown; session_id?: string; title?: string }) =>
    api.post('/coding/projects/import-source', data, { timeout: 120000 }),
  downloadProjectZip: (projectId: string) =>
    api.get(`/coding/projects/${projectId}/download.zip`, { responseType: 'blob' }),
  getPublicProject: (slug: string) =>
    api.get(`/coding/public/${slug}`),
  aiChat: (data: { content: string; history?: { role: string; content: string }[]; profileKey?: string; provider?: string; model?: string; json?: boolean }) =>
    api.post('/coding/ai/chat', data, { timeout: data.json ? 150000 : undefined }),
}

export type DesignTokens = {
  mood?: string
  palette: {
    primary: string; primaryText: string
    accent: string; accentText: string
    background: string; surface: string
    text: string; textMuted: string; border: string
    success: string; danger: string
  }
  typography: {
    fontHeading: string; fontBody: string
    baseSize: number; scaleRatio: number; headingWeight: number; bodyWeight: number
  }
  shape: {
    radius: number
    buttonShape: 'squared' | 'soft' | 'pill'
    buttonStyle: 'solid' | 'outline' | 'soft' | 'gradient' | 'glass' | 'glossy'
    surfaceStyle: 'flat' | 'transparent' | 'frosted' | 'glossy'
    shadowLevel: 'none' | 'soft' | 'strong'
    borderWidth: number
  }
  spacing: { base: number; density: 'compact' | 'comfortable' | 'spacious' }
  priorities: string[]
}

export type DesignSystem = {
  id: string
  tenant_id: string
  session_id: string | null
  owner_student_id: string | null
  owner_user_id: string | null
  name: string
  description: string | null
  tokens_json: DesignTokens
  created_at: string
  updated_at: string
}

export type DesignContrastCheck = { label: string; foreground: string; background: string; ratio: number; passes_aa: boolean }
export type DesignCompileResult = {
  tokens: DesignTokens
  markdown: string
  path: string
  contrast_checks: DesignContrastCheck[]
  coherence_score: number
  warnings: string[]
}

export const designSystemApi = {
  list: () => api.get<DesignSystem[]>('/coding/design-systems'),
  get: (id: string) => api.get<DesignSystem>(`/coding/design-systems/${id}`),
  create: (data: { name: string; description?: string; session_id?: string; tokens: DesignTokens }) =>
    api.post<DesignSystem>('/coding/design-systems', data),
  update: (id: string, data: { name?: string; description?: string; tokens?: DesignTokens }) =>
    api.put<DesignSystem>(`/coding/design-systems/${id}`, data),
  remove: (id: string) => api.delete(`/coding/design-systems/${id}`),
  suggest: (data: { mood?: string; audience?: string; idea?: string; title?: string }) =>
    api.post<{ tokens: DesignTokens; rationale: Record<string, string> }>('/coding/design-systems/suggest', data),
  compile: (tokens: DesignTokens & { name?: string; description?: string }) =>
    api.post<DesignCompileResult>('/coding/design-systems/compile', { tokens }),
}

export const adminApi = {
  videoStudio: {
    config: () => api.get('/admin/video-studio/config'),
    videoModels: () => api.get('/admin/video-studio/video-models'),
    list: () => api.get('/admin/video-studio/projects'),
    create: (data: Record<string, unknown>) => api.post('/admin/video-studio/projects', data),
    get: (id: string) => api.get(`/admin/video-studio/projects/${id}`),
    update: (id: string, data: Record<string, unknown>) => api.patch(`/admin/video-studio/projects/${id}`, data),
    remove: (id: string) => api.delete(`/admin/video-studio/projects/${id}`),
    extractText: (file: File) => {
      const form = new FormData()
      form.append('file', file)
      return api.post<{ text: string; filename: string }>('/admin/video-studio/extract-text', form, { timeout: 120000 })
    },
    generateScript: (id: string) => api.post(`/admin/video-studio/projects/${id}/script`, undefined, { timeout: 180000 }),
    saveScript: (id: string, script: unknown) => api.put(`/admin/video-studio/projects/${id}/script`, { script }),
    storyboard: (id: string, shots?: string[]) => api.post(`/admin/video-studio/projects/${id}/storyboard`, { shots: shots ?? null }),
    voices: () => api.get('/admin/video-studio/voices'),
    render: (id: string, shots?: string[], options?: { provider: 'local' | 'openrouter'; model?: string; duration?: number | null; resolution?: string; voice?: { voice_id: string; name: string } | null }) => api.post(`/admin/video-studio/projects/${id}/render`, { shots: shots ?? null, ...options }),
    generateVideo: (id: string, options: { provider: 'local' | 'openrouter'; model?: string; duration?: number | null; resolution?: string; voice?: { voice_id: string; name: string } | null }, rewrite: boolean) =>
      api.post(`/admin/video-studio/projects/${id}/generate`, { ...options, rewrite }),
    uploadClip: (id: string, file: File | Blob, name: string, position?: number) => {
      const form = new FormData()
      form.append('file', file, name)
      return api.post(`/admin/video-studio/projects/${id}/clips`, form, { timeout: 0, params: position === undefined ? undefined : { position } })
    },
    generateClip: (id: string, prompt: string, position?: number, withClip = false) => api.post(`/admin/video-studio/projects/${id}/clips/generate`, { prompt, position, with_clip: withClip }, { timeout: 120000 }),
    assemble: (id: string, voice?: { voice_id: string; name: string } | null) =>
      api.post(`/admin/video-studio/projects/${id}/assemble`, voice === undefined ? undefined : { voice }),
    file: (id: string, name: string) => api.get(`/admin/video-studio/projects/${id}/files/${name}`, { responseType: 'blob' }),
  },
  getActivity: (days = 30) => api.get('/admin/activity', { params: { days } }),
  getReport: (params: { date_from: string; date_to: string; include_admin: boolean; anonymize: boolean }) => api.get('/admin/reports', { params, timeout: 180000 }),
  getDefaultTeacherbots: () => api.get('/admin/chatbots/teacherbot-defaults'),
  setDefaultTeacherbots: (data: { student: string[]; teacher: string[] }) => api.put('/admin/chatbots/teacherbot-defaults', data),
  getStudentChatbots: () => api.get('/admin/chatbots'),
  setStudentChatbots: (keys: string[]) => api.put('/admin/chatbots', { keys }),
  getAiModels: () => api.get('/admin/models'),
  getModelRoles: () => api.get('/admin/models/roles'),
  assignModelRole: (role: string, data: { provider: string; model_id: string }) => api.put(`/admin/models/roles/${role}`, data, { timeout: 90000 }),
  resetModelRole: (role: string) => api.delete(`/admin/models/roles/${role}`),
  scanAiModels: () => api.post('/admin/models/scan', undefined, { timeout: 120000 }),
  createAiModel: (data: Record<string, unknown>) => api.post('/admin/models', data),
  updateAiModel: (id: string, data: Record<string, unknown>) => api.patch(`/admin/models/${id}`, data),
  setAiModelsOffered: (ids: string[], offered: boolean) => api.post('/admin/models/offered', { ids, offered }),
  setAiModelsScope: (ids: string[], scope: ModelScope, enabled: boolean) => api.post('/admin/models/scopes', { ids, scope, enabled }),
  applyAllAiModelProposals: () => api.post('/admin/models/apply-all-proposals'),
  applyAiModelProposal: (id: string) => api.post(`/admin/models/${id}/apply-proposal`),
  dismissAiModelProposal: (id: string) => api.post(`/admin/models/${id}/dismiss-proposal`),
  acknowledgeAiModel: (id: string) => api.post(`/admin/models/${id}/acknowledge`),
  getTenants: () => api.get('/admin/tenants'),
  createTenant: (data: { name: string; slug: string }) =>
    api.post('/admin/tenants', data),
  updateTenant: (id: string, data: { name?: string; status?: string }) =>
    api.patch(`/admin/tenants/${id}`, data),
  getTeacherRequests: (status?: string) =>
    api.get('/admin/teacher-requests', { params: { status } }),
  approveTeacher: (id: string) =>
    api.post(`/admin/teacher-requests/${id}/approve`),
  rejectTeacher: (id: string) =>
    api.post(`/admin/teacher-requests/${id}/reject`),
  getUsers: (role?: string, includeInactive?: boolean) =>
    api.get('/admin/users', { params: { role, include_inactive: includeInactive } }),
  resetPassword: (userId: string) =>
    api.post(`/admin/users/${userId}/reset-password`),
  deleteUser: (userId: string) =>
    api.delete(`/admin/users/${userId}`),
  reactivateUser: (userId: string) =>
    api.post(`/admin/users/${userId}/reactivate`),
  getUsage: () => api.get('/admin/usage'),
  getAnalyticsReport: (params?: {
    start_date?: string
    end_date?: string
    granularity?: 'day' | 'week' | 'month'
    teacher_id?: string
    class_id?: string
    session_id?: string
    provider?: string
    model?: string
    include_empty?: boolean
  }) => api.get('/admin/analytics/report', { params }),
  getUsageTransactions: (params?: {
    start_date?: string
    end_date?: string
    teacher_id?: string
    class_id?: string
    session_id?: string
    provider?: string
    model?: string
    actor_role?: string
    q?: string
    limit?: number
    offset?: number
  }) => api.get('/admin/usage/transactions', { params }),
  downloadUsageTransactions: (params?: {
    start_date?: string
    end_date?: string
    teacher_id?: string
    class_id?: string
    session_id?: string
    provider?: string
    model?: string
    actor_role?: string
    q?: string
  }) => api.get('/admin/usage/transactions.csv', { params, responseType: 'blob' }),
  downloadTeacherUsageReport: (params?: {
    start_date?: string
    end_date?: string
    include_inactive?: boolean
  }) => api.get('/admin/usage/teacher-report.csv', { params, responseType: 'blob' }),
  getDashboardOverview: (days = 30) =>
    api.get('/admin/dashboard/overview', { params: { days } }),
  getTopConsumers: (days = 30, limit = 25) =>
    api.get('/admin/dashboard/top-consumers', { params: { days, limit } }),
  getTeachersStatus: (days = 30) =>
    api.get('/admin/teachers/status', { params: { days } }),
  getRealtimeStatus: () =>
    api.get('/admin/realtime/status'),
  getLegalConsents: () =>
    api.get('/admin/legal-consents'),
  getNotifications: () =>
    api.get('/admin/notifications'),
  getLegalDocs: () =>
    api.get('/admin/legal-docs'),
  uploadLegalDoc: (key: string, form: FormData) =>
    api.post(`/admin/legal-docs/${key}`, form, { headers: { 'Content-Type': 'multipart/form-data' } }),
  getStudents: (q?: string) =>
    api.get('/admin/students', { params: q ? { q } : undefined }),
  getStudentActivity: (studentId: string, limit = 50, offset = 0) =>
    api.get(`/admin/students/${studentId}/activity`, { params: { limit, offset } }),
  createStudentSubjectiveView: (studentId: string) =>
    api.post(`/admin/students/${studentId}/subjective-view`),
  getEmailTemplates: () =>
    api.get('/admin/email-templates'),
  updateEmailTemplates: (data: Record<string, { subject: string; html: string; text: string }>) =>
    api.put('/admin/email-templates', data),
  resetEmailTemplate: (templateKey: string) =>
    api.post(`/admin/email-templates/${templateKey}/reset-default`),
  getEmailTemplateHistory: (templateKey: string, limit = 20) =>
    api.get('/admin/email-templates/history', { params: { template_key: templateKey, limit } }),
  setTeacherCreditLimit: (teacherId: string, amountCap: number) =>
    api.put(`/admin/teachers/${teacherId}/credit-limit`, { amount_cap: amountCap }),
  updateTeacherSchoolsBulk: (teacherIds: string[], schoolTenantId: string, action: 'add' | 'assign' | 'remove') =>
    api.put('/admin/teachers/schools/bulk', {
      teacher_ids: teacherIds,
      school_tenant_id: schoolTenantId,
      action,
    }),
  setUserLicenses: (userIds: string[], change: LicenseChange) => api.put('/admin/licenses/users', { user_ids: userIds, ...change }),
  setTenantLicense: (tenantId: string, change: LicenseChange) => api.put(`/admin/licenses/tenants/${tenantId}`, change),
  setTeacherCreditLimitsBulk: (teacherIds: string[], amountCap: number) =>
    api.put('/admin/teachers/credit-limits/bulk', {
      teacher_ids: teacherIds,
      amount_cap: amountCap,
    }),
  getAdminClasses: () => api.get('/admin/classes'),
  changePassword: (currentPassword: string, newPassword: string) =>
    api.post('/admin/change-password', { current_password: currentPassword, new_password: newPassword }),
  promoteToAdmin: (userId: string) =>
    api.post(`/admin/users/${userId}/promote-admin`),
  demoteAdmin: (userId: string) =>
    api.post(`/admin/users/${userId}/demote-admin`),
  hardDeleteUser: (userId: string, confirmEmail: string) =>
    api.delete(`/admin/users/${userId}/permanent`, { data: { confirm_email: confirmEmail } }),
  listBackendWidgetTemplates: () =>
    api.get('/admin/backend/widget-templates'),
  createBackendWidgetTemplate: (data: {
    title: string
    audience: 'all' | 'teacher' | 'student'
    widget_type: string
    target_desktop_index?: number
    grid_x?: number
    grid_y?: number
    grid_w?: number
    grid_h?: number
    config_json?: Record<string, unknown>
    is_active?: boolean
  }) => api.post('/admin/backend/widget-templates', data),
  updateBackendWidgetTemplate: (templateId: string, data: {
    title: string
    audience: 'all' | 'teacher' | 'student'
    widget_type: string
    target_desktop_index?: number
    grid_x?: number
    grid_y?: number
    grid_w?: number
    grid_h?: number
    config_json?: Record<string, unknown>
    is_active?: boolean
  }) => api.patch(`/admin/backend/widget-templates/${templateId}`, data),
  deleteBackendWidgetTemplate: (templateId: string) =>
    api.delete(`/admin/backend/widget-templates/${templateId}`),
  listBackendChangelog: () =>
    api.get('/admin/backend/changelog'),
  createBackendChangelog: (data: {
    version_label: string
    title: string
    summary?: string
    git_ref?: string
    is_published?: boolean
    items: Array<{ category: 'new' | 'improved' | 'fixed'; title: string; description: string }>
  }) => api.post('/admin/backend/changelog', data),
  updateBackendChangelog: (releaseId: string, data: {
    version_label: string
    title: string
    summary?: string
    git_ref?: string
    is_published?: boolean
    items: Array<{ category: 'new' | 'improved' | 'fixed'; title: string; description: string }>
  }) => api.patch(`/admin/backend/changelog/${releaseId}`, data),
  deleteBackendChangelog: (releaseId: string) =>
    api.delete(`/admin/backend/changelog/${releaseId}`),

  // ── School tenants ──────────────────────────────────────────────────────
  createSchoolTenant: (data: {
    school_name: string; slug: string
    owner_first_name: string; owner_last_name: string; owner_email: string
    max_teachers?: number; max_students_per_teacher?: number; max_students_per_class?: number
    monthly_credit_pool?: number
  }) => api.post('/admin/tenants/school', data),
  updateTenantLimits: (tenantId: string, data: {
    max_teachers?: number; max_students_per_teacher?: number; max_students_per_class?: number
    monthly_credit_pool?: number; teacher_monthly_cap?: number
  }) => api.patch(`/admin/tenants/${tenantId}/limits`, data),
}

// ── Onboarding istituti (admin) ───────────────────────────────────────────
export interface RegistrySchool {
  code: string
  name: string
  kind: 'STATALE' | 'PARITARIA'
  typology: string | null
  region: string | null
  province: string | null
  comune: string | null
  address: string | null
  cap: string | null
  email?: string | null
  pec?: string | null
  website?: string | null
  plessi: string[]
  tenant?: { tenant_id: string; tenant_name: string } | null
  available?: boolean
}

export interface SchoolInvite {
  id: string
  mode: 'EMAIL' | 'SINGLE_USE_LINK'
  status: 'PENDING' | 'COMPLETED' | 'REVOKED' | 'EXPIRED'
  tenant_id: string | null
  tenant_name: string | null
  mechanographic_code: string | null
  email: string | null
  first_name: string | null
  last_name: string | null
  label: string | null
  link: string | null
  created_at: string | null
  expires_at: string
  opened_at: string | null
  completed_at: string | null
  email_sent_at: string | null
  email_sent?: boolean
  /** Furthest step reached: created → e-mail sent/failed → read → link opened → partial acceptance → completed. */
  stage: InviteStage
  email_status: 'SENT' | 'FAILED' | null
  email_error: string | null
  email_attempts: number
  email_opened_at: string | null
  last_opened_at: string | null
  open_count: number
  accepted: string[]
  progress_at: string | null
  organization: { name: string; comune: string | null; province: string | null } | null
  registry_verified: boolean
}

export type InviteStage = 'CREATED' | 'EMAIL_SENT' | 'EMAIL_FAILED' | 'EMAIL_READ' | 'LINK_OPENED' | 'PARTIAL' | 'COMPLETED' | 'EXPIRED' | 'REVOKED'

export interface AcceptedDocument {
  key: string; title: string; required_version: string; accepted_version: string | null; accepted_at: string | null; current: boolean
}

export interface InviteEmailDelivery {
  status: 'SENT' | 'FAILED' | null; error: string | null; attempts: number; sent_at: string | null; opened_at: string | null; expires_at: string | null
}

/** A principal or a teacher of a school, as the admin follows them. */
export interface SchoolPerson {
  id: string; first_name: string | null; last_name: string | null; email: string
  state: 'INVITED' | 'EXPIRED' | 'TERMS_PENDING' | 'ACTIVE' | 'DEACTIVATED'
  invited_at: string | null; activated_at: string | null; last_login_at: string | null; deactivated_at: string | null
  invite_email: InviteEmailDelivery | null
  documents: AcceptedDocument[]; documents_complete: boolean
  /** Teacher of another tenant added to the school (not invited by its principal). */
  member?: boolean
  classes: number; sessions: number; students: number; students_active_7d: number; last_activity_at: string | null
  credits_month: number; credits_total: number
}

export interface SchoolOverview {
  id: string; name: string; status: string; created_at: string | null
  mechanographic_code: string | null; registry_verified: boolean; max_teachers: number; monthly_credit_pool: number
  registry: { kind: string; comune: string | null; province: string | null; region: string | null; address: string | null; email: string | null; pec: string | null; website: string | null } | null
  organization: { name: string; comune: string | null; province: string | null } | null
  invite: Omit<SchoolInvite, 'tenant_id' | 'tenant_name' | 'mechanographic_code' | 'link' | 'organization' | 'registry_verified' | 'email_sent'> | null
  invites_count: number
  principal: SchoolPerson | null
  teachers: SchoolPerson[]
  stats: {
    teachers_total: number; teachers_active: number; teachers_pending: number; classes: number; sessions: number
    students: number; students_active_7d: number; credits_month: number; credits_total: number; last_activity_at: string | null
  }
}

export interface EmailHealth { ok: boolean; error: string | null; checked_at: string; sender: string; host: string }

export const schoolOnboardingAdminApi = {
  searchRegistry: (q: string, params?: { province?: string; kind?: string }) =>
    api.get<RegistrySchool[]>('/admin/school-onboarding/registry/search', { params: { q, ...params } }),
  registryStatus: () =>
    api.get<{ total: number; by_kind: Record<string, number>; school_year: string | null }>('/admin/school-onboarding/registry/status'),
  syncRegistry: () => api.post('/admin/school-onboarding/registry/sync'),
  linkTenant: (tenantId: string, mechanographicCode: string) =>
    api.put(`/admin/school-onboarding/tenants/${tenantId}/registry`, { mechanographic_code: mechanographicCode }),
  unlinkTenant: (tenantId: string) => api.delete(`/admin/school-onboarding/tenants/${tenantId}/registry`),
  listInvites: (tenantId?: string) =>
    api.get<SchoolInvite[]>('/admin/school-onboarding/invites', { params: tenantId ? { tenant_id: tenantId } : {} }),
  createInvite: (data: {
    mode: 'EMAIL' | 'SINGLE_USE_LINK'
    mechanographic_code?: string
    email?: string
    first_name?: string
    last_name?: string
    custom_message?: string
    label?: string
    expires_in_days?: number
    send_email?: boolean
    organization_name?: string
    organization_comune?: string
    organization_province?: string
    license_expires_on?: string
  }) => api.post<SchoolInvite>('/admin/school-onboarding/invites', data),
  revokeInvite: (id: string) => api.post(`/admin/school-onboarding/invites/${id}/revoke`),
  resendInvite: (id: string) => api.post<{ email_sent: boolean; email_error: string | null }>(`/admin/school-onboarding/invites/${id}/resend`),
  schools: () => api.get<SchoolOverview[]>('/admin/school-onboarding/schools'),
  emailHealth: (refresh = false) => api.get<EmailHealth>('/admin/school-onboarding/email-health', { params: refresh ? { refresh: true } : {} }),
}

// ── Pagina d'invito del dirigente (pubblica) ─────────────────────────────
export interface LegalDocInfo {
  key: string
  title: string
  version: string
  source_url: string
  accept_label: string
}

export const schoolInviteApi = {
  get: (token: string) =>
    api.get<{
      mode: 'EMAIL' | 'SINGLE_USE_LINK'
      school: RegistrySchool | null
      email: string | null
      first_name: string | null
      last_name: string | null
      custom_message: string | null
      platform_summary: string
      max_teachers: number
      documents: LegalDocInfo[]
      expires_at: string
      organization: { name: string; comune: string | null; province: string | null } | null
      accepted: string[]
    }>(`/school-onboarding/invites/${token}`),
  progress: (token: string, accepted: string[]) => api.post(`/school-onboarding/invites/${token}/progress`, { accepted }),
  searchRegistry: (token: string, q: string) =>
    api.get<RegistrySchool[]>(`/school-onboarding/invites/${token}/registry-search`, { params: { q } }),
  complete: (token: string, data: {
    first_name: string; last_name: string; email: string; password: string
    mechanographic_code?: string; accepted_documents: string[]
    organization_name?: string; organization_comune?: string; organization_province?: string
  }) => api.post<{ access_token: string; user_id: string; role: 'TEACHER'; tenant_id: string; redirect: string }>(
    `/school-onboarding/invites/${token}/complete`, data),
  document: (key: string, params?: { school_name?: string; code?: string }) =>
    api.get<{ key: string; title: string; html: string }>(`/school-onboarding/documents/${key}`, { params }),
}

// ── Pannello dirigente ────────────────────────────────────────────────────
export type OwnerTeacher = SchoolPerson

export interface OwnerPanel {
  school: {
    name: string
    mechanographic_code: string | null
    registry_verified: boolean
    registry: RegistrySchool | null
  }
  principal: { first_name: string | null; last_name: string | null; email: string }
  max_teachers: number
  used_slots: number
  teachers: OwnerTeacher[]
}

export const schoolOwnerApi = {
  status: () => api.get<{ is_school_owner: boolean }>('/school-owner/status'),
  panel: () => api.get<OwnerPanel>('/school-owner/panel'),
  inviteTeacher: (data: { email: string; first_name: string; last_name: string }) =>
    api.post<{ teacher_id: string; email_sent: boolean; email_error: string | null; link: string | null }>('/school-owner/teachers', data),
  resend: (teacherId: string) => api.post<{ email_sent: boolean; email_error: string | null; link: string | null }>(`/school-owner/teachers/${teacherId}/resend`),
  remove: (teacherId: string) => api.delete(`/school-owner/teachers/${teacherId}`),
  familyNotice: () => api.get<{ title: string; html: string }>('/school-owner/family-notice'),
}

export const platformApi = {
  listChangelog: (limit = 20) => api.get('/changelog', { params: { limit } }),
  /** Newest release with teacher news this teacher has not dismissed (null when none). */
  pendingChangelog: () => api.get('/changelog/pending'),
  markChangelogSeen: (releaseId: string) => api.post(`/changelog/${releaseId}/seen`),
}

export const voiceApi = {
  createLiveKitToken: (sessionId: string) =>
    api.post('/voice/livekit-token', { session_id: sessionId }),
}

/** Class video call reachable through an invite link `/call/<code>`. */
export interface VoiceCall {
  id: string
  code: string
  title: string
  join_path: string
  session_id: string | null
  session_label: string | null
  class_id: string | null
  class_label: string | null
  owner_teacher_id: string
  owner_name: string
  is_owner: boolean
  role: 'moderator' | 'participant' | null
  /** Owner only: null for everyone else. */
  link_enabled: boolean | null
  open_to_teachers: boolean | null
  live: boolean
  last_started_at: string | null
  next_event: { id: string; title: string; starts_at: string; ends_at: string | null } | null
  created_at: string | null
}

export const voiceCallsApi = {
  list: (sessionId?: string) => api.get<VoiceCall[]>('/voice-calls', { params: { session_id: sessionId || undefined } }),
  create: (data: { title: string; session_id?: string | null; class_id?: string | null; open_to_teachers?: boolean }) =>
    api.post<VoiceCall>('/voice-calls', data),
  byCode: (code: string) => api.get<VoiceCall>(`/voice-calls/by-code/${encodeURIComponent(code)}`),
  update: (id: string, data: { title?: string; link_enabled?: boolean; open_to_teachers?: boolean }) =>
    api.patch<VoiceCall>(`/voice-calls/${id}`, data),
  regenerateCode: (id: string) => api.post<VoiceCall>(`/voice-calls/${id}/regenerate-code`),
  remove: (id: string) => api.delete(`/voice-calls/${id}`),
  token: (id: string) => api.post(`/voice-calls/${id}/token`),
  // Recordings: per-speaker segments captured by the moderator's browser, processed after stop.
  startRecording: (callId: string) =>
    api.post<CallRecording>(`/voice-calls/${callId}/recordings`, { consent_confirmed: true }),
  /** Record the class voice room of a session (call started in the chat sidebar, no invite link). */
  startSessionRecording: (sessionId: string) =>
    api.post<CallRecording>('/voice-calls/session-recordings', { session_id: sessionId, consent_confirmed: true }),
  /** Personal recording from the teacher's own device (mic / system audio), outside calls and sessions. */
  startPersonalRecording: (pipeline?: RecordingPipeline) =>
    api.post<CallRecording>('/voice-calls/personal-recordings', { consent_confirmed: true, ...(pipeline ?? {}) }),
  languages: () => api.get<CallLanguages>('/voice-calls/languages'),
  translate: (recordingId: string, data: { language: string; source: 'summary' | 'transcript' }) =>
    api.post(`/voice-calls/recordings/${recordingId}/translate`, data),
  speak: (analysisId: string, data: { voice_id?: string | null; provider?: SpeechProvider; fallback_model?: string | null }) =>
    api.post(`/voice-calls/recordings/analyses/${analysisId}/speech`, data),
  analysisAudio: (analysisId: string) =>
    api.get<Blob>(`/voice-calls/recordings/analyses/${analysisId}/audio`, { responseType: 'blob' }),
  shareTargets: () => api.get<ShareTarget[]>('/voice-calls/share-targets'),
  shareTargetStudents: (sessionId: string) =>
    api.get<{ id: string; nickname: string }[]>(`/voice-calls/share-targets/${sessionId}/students`),
  listMyRecordings: () => api.get<CallRecording[]>('/voice-calls/my-recordings'),
  uploadSegment: (recordingId: string, blob: Blob, meta: { identity: string; name: string; offsetMs: number; durationMs: number }) => {
    const form = new FormData()
    form.append('file', blob, blob.type.includes('ogg') ? 'segment.ogg' : 'segment.webm')
    form.append('identity', meta.identity)
    form.append('name', meta.name)
    form.append('offset_ms', String(Math.round(meta.offsetMs)))
    form.append('duration_ms', String(Math.round(meta.durationMs)))
    return api.post(`/voice-calls/recordings/${recordingId}/segments`, form, { timeout: 120_000 })
  },
  stopRecording: (recordingId: string) => api.post<CallRecording>(`/voice-calls/recordings/${recordingId}/stop`),
  listRecordings: (sessionId: string) => api.get<CallRecording[]>('/voice-calls/recordings', { params: { session_id: sessionId } }),
  getRecording: (recordingId: string) => api.get<CallRecording>(`/voice-calls/recordings/${recordingId}`),
  runTool: (recordingId: string, data: { kind: CallToolKind; prompt?: string; add_to_knowledge?: boolean }) =>
    api.post<CallAnalysis>(`/voice-calls/recordings/${recordingId}/tools`, data, { timeout: 180_000 }),
  shareAnalysis: (analysisId: string, data?: { session_id?: string; student_id?: string; include_audio?: boolean }) =>
    api.post(`/voice-calls/recordings/analyses/${analysisId}/share`, data ?? {}),
  analysisToKnowledge: (analysisId: string) => api.post(`/voice-calls/recordings/analyses/${analysisId}/knowledge`),
  deleteAnalysis: (analysisId: string) => api.delete(`/voice-calls/recordings/analyses/${analysisId}`),
  deleteRecording: (recordingId: string) => api.delete(`/voice-calls/recordings/${recordingId}`),
  transcriptionSettings: () => api.get<TranscriptionSettings>('/voice-calls/transcription-settings'),
  updateTranscriptionSettings: (data: { engine: 'local' | 'openai'; model: string; preload?: boolean }) =>
    api.put<TranscriptionSettings>('/voice-calls/transcription-settings', data),
}

export interface TranscriptionSettings {
  current: { engine: 'local' | 'openai'; model: string }
  options?: { engine: 'local' | 'openai'; model: string; label: string; note: string }[]
  can_edit?: boolean
  local_available: boolean
  local_note: string
  loaded_model: string | null
  device: string | null
  downloaded: string[]
}

export type CallToolKind = 'summary' | 'synthesis' | 'analysis' | 'questions' | 'custom' | 'translation'

export interface CallAnalysis {
  id: string
  kind: CallToolKind
  title: string
  prompt: string | null
  content: string
  in_knowledge: boolean
  created_at: string | null
  /** Translations: target language code, what was translated, and the spoken version. */
  language?: string | null
  source_kind?: 'summary' | 'transcript' | null
  has_audio?: boolean
  audio_provider?: string | null
  audio_voice?: string | null
  audio_seconds?: number | null
}

export type SpeechProvider = 'auto' | 'elevenlabs' | 'openrouter'
export interface CallLanguage { code: string; name: string; native: string }
export interface CallLanguages {
  source: CallLanguage
  languages: CallLanguage[]
  speech: {
    elevenlabs: boolean
    fallbacks: { model: string; label: string; note: string; voice: string; usd_per_1000_characters: number }[]
    default_fallback: string
  }
}
export interface RecordingPipeline {
  languages: string[]
  speech: boolean
  voice_id?: string | null
  provider?: SpeechProvider
  fallback_model?: string | null
}
export interface ShareTarget { id: string; title: string; class_name: string }

export interface CallRecording {
  id: string
  call_id: string | null
  call_title: string | null
  call_code: string | null
  session_id: string | null
  title: string
  status: 'recording' | 'processing' | 'ready' | 'failed'
  started_at: string | null
  ended_at: string | null
  duration_seconds: number | null
  participants: { identity: string; name: string; role: 'teacher' | 'student'; seconds: number; turns: number; words: number }[]
  lines: number
  in_knowledge: boolean
  error_message: string | null
  /** "local:large-v3-turbo" | "openai:whisper-1" */
  transcription_model?: string | null
  pipeline?: RecordingPipeline | null
  analyses?: CallAnalysis[]
  transcript?: { speaker: string; identity: string; start: number; end: number; text: string }[]
}

/** Absolute invite link for a call code. */
export const voiceCallUrl = (code: string) => `${window.location.origin}/call/${code}`

export const teacherApi = {
  getSchools: () => api.get('/teacher/schools'),
  changePassword: (data: { current_password: string; new_password: string; confirm_password: string }) =>
    api.post('/teacher/profile/change-password', data),
  getClasses: (params?: { include_archived?: boolean }) => api.get('/teacher/classes', { params }),
  createClass: (data: { name: string; school_grade?: string; school_tenant_id?: string | null }) => api.post('/teacher/classes', data),
  updateClass: (id: string, data: { name: string; school_grade?: string; school_tenant_id?: string | null }) =>
    api.patch(`/teacher/classes/${id}`, data),
  archiveClass: (id: string) => api.post(`/teacher/classes/${id}/archive`),
  restoreClass: (id: string) => api.post(`/teacher/classes/${id}/restore`),
  permanentlyDeleteClass: (id: string) => api.delete(`/teacher/classes/${id}/permanent`, { params: { confirm: true } }),
  getSessions: (classId: string, params?: { include_deleted?: boolean }) =>
    api.get(`/teacher/classes/${classId}/sessions`, { params }),
  createSession: (classId: string, data: { title: string; is_persistent?: boolean }) =>
    api.post(`/teacher/classes/${classId}/sessions`, data),
  updateSession: (id: string, data: { title?: string; status?: string; default_llm_provider?: string; default_llm_model?: string }) =>
    api.patch(`/teacher/sessions/${id}`, data),
  updateModules: (sessionId: string, modules: { module_key: string; is_enabled: boolean }[]) =>
    api.post(`/teacher/sessions/${sessionId}/modules`, { modules }),
  toggleModule: (sessionId: string, moduleKey: string, isEnabled: boolean) =>
    api.patch(`/teacher/sessions/${sessionId}/modules/${moduleKey}`, null, { params: { is_enabled: isEnabled } }),
  sendClassMessage: (sessionId: string, content: string) =>
    api.post(`/teacher/sessions/${sessionId}/broadcast`, { content }),
  sendPrivateMessage: (sessionId: string, studentId: string, content: string) =>
    api.post(`/teacher/sessions/${sessionId}/message/${studentId}`, { content }),
  getSessionLive: (sessionId: string) =>
    api.get(`/teacher/sessions/${sessionId}/live`),
  freezeStudent: (sessionId: string, studentId: string, reason?: string) =>
    api.post(`/teacher/sessions/${sessionId}/freeze/${studentId}`, null, { params: { reason } }),
  unfreezeStudent: (sessionId: string, studentId: string) =>
    api.post(`/teacher/sessions/${sessionId}/unfreeze/${studentId}`),
  pushTeacherbotToStudent: (sessionId: string, studentId: string, teacherbotId: string) =>
    api.post(`/teacher/sessions/${sessionId}/students/${studentId}/push-teacherbot`, null, { params: { teacherbot_id: teacherbotId } }),
  resetStudentPassword: (sessionId: string, studentId: string, password: string) =>
    api.post(`/teacher/sessions/${sessionId}/students/${studentId}/reset-password`, { password }),
  removeStudent: (sessionId: string, studentId: string) =>
    api.delete(`/teacher/sessions/${sessionId}/students/${studentId}`),
  deleteSession: (sessionId: string) =>
    api.delete(`/teacher/sessions/${sessionId}`, { params: { confirm: true } }),
  restoreSession: (sessionId: string) =>
    api.post(`/teacher/sessions/${sessionId}/restore`),
  permanentlyDeleteSession: (sessionId: string) =>
    api.delete(`/teacher/sessions/${sessionId}/permanent`, { params: { confirm: true } }),
  exportSession: (sessionId: string) =>
    api.post(`/teacher/sessions/${sessionId}/export`),
  getAudit: (sessionId: string, cursor?: string) =>
    api.get(`/teacher/sessions/${sessionId}/audit`, { params: { cursor } }),
  getTasks: (sessionId: string) =>
    api.get(`/teacher/sessions/${sessionId}/tasks`),
  createTask: (sessionId: string, data: { title: string; description?: string; task_type?: string; points?: string; content_json?: string; due_at?: string | null; status?: 'draft' }) =>
    api.post(`/teacher/sessions/${sessionId}/tasks`, data),
  updateTask: (sessionId: string, taskId: string, data: { title?: string; description?: string; new_status?: string; points?: string; content_json?: string; due_at?: string | null }) => {
    const hasDueAt = Object.prototype.hasOwnProperty.call(data, 'due_at')
    return api.patch(`/teacher/sessions/${sessionId}/tasks/${taskId}`, null, {
      params: {
        ...data,
        due_at: data.due_at ?? undefined,
        clear_due_at: hasDueAt && data.due_at === null ? true : undefined,
      },
    })
  },
  deleteTask: (sessionId: string, taskId: string) =>
    api.delete(`/teacher/sessions/${sessionId}/tasks/${taskId}`),
  getTaskSubmissions: (sessionId: string, taskId: string) =>
    api.get(`/teacher/sessions/${sessionId}/tasks/${taskId}/submissions`),
  correctExerciseSubmission: (sessionId: string, taskId: string, submissionId: string, content: string) =>
    api.put(`/teacher/sessions/${sessionId}/tasks/${taskId}/submissions/${submissionId}/correction`, { content }),
  gradeSubmission: (sessionId: string, taskId: string, submissionId: string, data: { score?: string; feedback?: string }) =>
    api.patch(`/teacher/sessions/${sessionId}/tasks/${taskId}/submissions/${submissionId}`, null, { params: data }),
  updateSubmissionFeedback: (sessionId: string, taskId: string, submissionId: string, data: { overall_feedback: string; answer_feedback: Record<string, string>; score?: string; publish: boolean }) =>
    api.put(`/teacher/sessions/${sessionId}/tasks/${taskId}/submissions/${submissionId}/feedback`, data),
  getTaskResults: (sessionId: string, taskId: string) =>
    api.get(`/teacher/sessions/${sessionId}/tasks/${taskId}/results`),
  downloadTaskResultsCsv: (sessionId: string, taskId: string) =>
    api.get(`/teacher/sessions/${sessionId}/tasks/${taskId}/results.csv`, { responseType: 'blob' }),
  downloadTaskReportPdf: (sessionId: string, taskId: string, analysis?: unknown) =>
    api.post(`/teacher/sessions/${sessionId}/tasks/${taskId}/report.pdf`, { analysis: analysis ?? null }, { responseType: 'blob' }),
  getSessionInteractions: (sessionId: string) => api.get(`/teacher/sessions/${sessionId}/interactions`),
  getStudentInteractions: (sessionId: string, studentId: string) => api.get(`/teacher/sessions/${sessionId}/interactions/${studentId}`),
  annotateInteractions: (sessionId: string, data: { student_ids?: string[]; force?: boolean } = {}) =>
    api.post(`/teacher/sessions/${sessionId}/interactions/annotate`, data, { timeout: 600000 }),
  getSessionPlatforms: (sessionId: string) => api.get(`/teacher/sessions/${sessionId}/platforms`),
  getSessionPlatformResults: (sessionId: string, platformId: string) => api.get(`/teacher/sessions/${sessionId}/platforms/${platformId}`),
  getTaskInsights: (sessionId: string, taskId: string) =>
    api.get(`/teacher/sessions/${sessionId}/tasks/${taskId}/insights`),
  analyzeTask: (sessionId: string, taskId: string, question?: string, signal?: AbortSignal) =>
    api.post(`/teacher/sessions/${sessionId}/tasks/${taskId}/analyze`, { question: question || '' }, { signal }),
  // Profile
  getProfile: () => api.get('/teacher/profile'),
  updateProfile: (data: { first_name?: string; last_name?: string; institution?: string; avatar_url?: string; ui_accent?: string; ui_theme?: 'light' | 'dark' }) =>
    api.put('/teacher/profile', data),
  uploadAvatar: (file: File) => {
    const formData = new FormData()
    formData.append('file', file)
    return api.post('/teacher/avatar', formData, { headers: { 'Content-Type': 'multipart/form-data' } })
  },
  transcribeOcr: (file: File) => {
    const formData = new FormData()
    formData.append('file', file)
    return api.post<{ text: string; engine: string; confidence?: number | null; lines?: Array<Record<string, unknown>> | null }>(
      '/teacher/ocr/transcribe',
      formData,
      { headers: { 'Content-Type': 'multipart/form-data' } }
    )
  },
  // Invitations
  getInvitations: () => api.get('/teacher/invitations'),
  respondToSchoolInvitation: (invitationId: string, accept: boolean) =>
    api.post(`/teacher/invitations/school/${invitationId}/respond`, { accept }),
  respondToClassInvitation: (invitationId: string, accept: boolean) =>
    api.post(`/teacher/invitations/class/${invitationId}/respond`, { accept }),
  respondToSessionInvitation: (invitationId: string, accept: boolean) =>
    api.post(`/teacher/invitations/session/${invitationId}/respond`, { accept }),
  // Class teachers management
  getClassTeachers: (classId: string) =>
    api.get(`/teacher/classes/${classId}/teachers`),
  inviteTeacherToClass: (classId: string, email: string) =>
    api.post(`/teacher/classes/${classId}/teachers/invite`, { email }),
  resendClassTeacherInvitation: (classId: string, invitationId: string) =>
    api.post(`/teacher/classes/${classId}/teachers/invitations/${invitationId}/resend`),
  removeTeacherFromClass: (classId: string, teacherId: string) =>
    api.delete(`/teacher/classes/${classId}/teachers/${teacherId}`),
  // Student preview
  createStudentPreview: (sessionId: string) =>
    api.post(`/teacher/sessions/${sessionId}/student-preview`),
  createStudentSubjectiveView: (sessionId: string, studentId: string) =>
    api.post(`/teacher/sessions/${sessionId}/students/${studentId}/subjective-view`),
  // Session teachers management
  getSessionTeachers: (sessionId: string) =>
    api.get(`/teacher/sessions/${sessionId}/teachers`),
  inviteTeacherToSession: (sessionId: string, email: string) =>
    api.post(`/teacher/sessions/${sessionId}/teachers/invite`, { email }),
  resendSessionTeacherInvitation: (sessionId: string, invitationId: string) =>
    api.post(`/teacher/sessions/${sessionId}/teachers/invitations/${invitationId}/resend`),
  removeTeacherFromSession: (sessionId: string, teacherId: string) =>
    api.delete(`/teacher/sessions/${sessionId}/teachers/${teacherId}`),
  // Teacher AI Conversations (server-side persistence)
  getConversations: () => api.get('/teacher/conversations'),
  createConversation: (data: { title?: string; agent_mode?: string; teacherbot_id?: string | null }, signal?: AbortSignal) =>
    api.post('/teacher/conversations', data, { signal }),
  getConversation: (conversationId: string, beforeId?: string) =>
    api.get(`/teacher/conversations/${conversationId}`, { params: beforeId ? { before_id: beforeId, limit: 30 } : { limit: 30 } }),
  deleteConversation: (conversationId: string) =>
    api.delete(`/teacher/conversations/${conversationId}`),
  deleteAllConversations: () =>
    api.delete('/teacher/conversations'),
  updateConversation: (conversationId: string, data: { title?: string; agent_mode?: string }) =>
    api.patch(`/teacher/conversations/${conversationId}`, data),
  addMessage: (conversationId: string, data: { role: string; content: string; provider?: string; model?: string; token_usage_json?: Record<string, unknown>; attachments_json?: Record<string, unknown> }) =>
    api.post(`/teacher/conversations/${conversationId}/messages`, data),
  saveConversationDocument: (conversationId: string, doc: { type: string; content: string; version: number; title: string; images?: unknown[] }) =>
    api.put(`/teacher/conversations/${conversationId}/document`, doc),
  extractDocImagesFromPdf: (file: File, mode: 'images' | 'pages' = 'images') => {
    const formData = new FormData()
    formData.append('file', file)
    return api.post<{ page_count: number; images: { id: string; page: number; width: number; height: number; data_url: string }[] }>(
      `/teacher/doc-images/from-pdf?mode=${mode}`, formData, { headers: { 'Content-Type': 'multipart/form-data' }, timeout: 120000 })
  },
  deleteConversationDocument: (conversationId: string) =>
    api.delete(`/teacher/conversations/${conversationId}/document`),
  listDocumentDrafts: (sessionId?: string, lite?: boolean) => api.get('/teacher/documents/drafts', { params: { session_id: sessionId, lite: lite || undefined } }),
  getDocumentDraft: (draftId: string) => api.get(`/teacher/documents/drafts/${draftId}`),
  listSharedDocuments: (params?: { class_id?: string; session_id?: string }) =>
    api.get('/teacher/documents/shared', { params }),
  updatePublishedDocument: (taskId: string, data: { title?: string; content_json: string }) =>
    api.put(`/teacher/documents/published/${taskId}`, data),
  updateDocumentCorrection: (submissionId: string, contentJson: string) =>
    api.put(`/teacher/documents/submissions/${submissionId}/correction`, { content_json: contentJson }),
  createDocumentDraft: (data: { title: string; doc_type: string; content_json: string; session_id?: string }) =>
    api.post('/teacher/documents/drafts', data),
  updateDocumentDraft: (draftId: string, data: { title?: string; doc_type?: string; content_json?: string; session_id?: string }) =>
    api.patch(`/teacher/documents/drafts/${draftId}`, data),
  deleteDocumentDraft: (draftId: string) =>
    api.delete(`/teacher/documents/drafts/${draftId}`),
  listDocumentDraftVersions: (draftId: string) =>
    api.get(`/teacher/documents/drafts/${draftId}/versions`),
  createDocumentDraftVersion: (draftId: string, label?: string) =>
    api.post(`/teacher/documents/drafts/${draftId}/versions`, { label }),
  restoreDocumentDraftVersion: (draftId: string, versionId: string) =>
    api.post(`/teacher/documents/drafts/${draftId}/versions/${versionId}/restore`),
  getCanvas: (sessionId: string, canvasName: string) =>
    api.get(`/teacher/sessions/${sessionId}/canvas`, { params: { canvas_name: canvasName } }),
  updateCanvas: (sessionId: string, canvasName: string, data: { title?: string; content_json: string; base_version?: number; students_can_write?: boolean }) =>
    api.put(`/teacher/sessions/${sessionId}/canvas`, data, { params: { canvas_name: canvasName } }),
  // Prompt customization
  getSupportChatPrompt: () => api.get('/teacher/support-chat/prompt'),
  getSupportChatSettings: () => api.get<SupportChatSettings>('/teacher/support-chat/settings'),
  updateSupportChatSettings: (settings: Omit<SupportChatSettings, 'default_prompt'>) =>
    api.put<SupportChatSettings>('/teacher/support-chat/settings', settings),
  updateSupportChatPrompt: (prompt: string | null) =>
    api.put('/teacher/support-chat/prompt', { prompt }),
  getSessionChatbotProfiles: (sessionId: string) =>
    api.get(`/teacher/sessions/${sessionId}/chatbot-profiles`),
  upsertSessionChatbotProfile: (sessionId: string, profileKey: string, systemPrompt: string | null) =>
    api.put(`/teacher/sessions/${sessionId}/chatbot-profiles/${profileKey}`, { system_prompt: systemPrompt }),
  deleteSessionChatbotProfileOverride: (sessionId: string, profileKey: string) =>
    api.delete(`/teacher/sessions/${sessionId}/chatbot-profiles/${profileKey}`),
}

export const udaApi = {
  // Teacher
  listUdas: (classId: string) =>
    api.get(`/teacher/classes/${classId}/udas`),
  createUda: (classId: string, title: string) => {
    const fd = new FormData()
    fd.append('title', title)
    return api.post(`/teacher/classes/${classId}/udas`, fd)
  },
  generateKb: (classId: string, udaId: string, prompt: string, files: File[] = [], language?: string, schoolLevel?: string) => {
    const fd = new FormData()
    fd.append('prompt', prompt)
    files.forEach(f => fd.append('files', f))
    if (language) fd.append('language', language)
    if (schoolLevel) fd.append('school_level', schoolLevel)
    return api.post(`/teacher/classes/${classId}/udas/${udaId}/generate-kb`, fd)
  },
  generatePlan: (classId: string, udaId: string) =>
    api.post(`/teacher/classes/${classId}/udas/${udaId}/generate-plan`),
  updateKb: (classId: string, udaId: string, kb: object) =>
    api.put(`/teacher/classes/${classId}/udas/${udaId}/kb`, kb),
  updatePlan: (classId: string, udaId: string, plan: object) =>
    api.put(`/teacher/classes/${classId}/udas/${udaId}/plan`, plan),
  generateContent: (classId: string, udaId: string) =>
    `/api/v1/teacher/classes/${classId}/udas/${udaId}/generate-content`, // returns SSE URL
  chat: (classId: string, udaId: string, message: string) =>
    api.post(`/teacher/classes/${classId}/udas/${udaId}/chat`, { message }),
  updateChild: (classId: string, udaId: string, childId: string, data: object) =>
    api.patch(`/teacher/classes/${classId}/udas/${udaId}/children/${childId}`, data),
  deleteChild: (classId: string, udaId: string, childId: string) =>
    api.delete(`/teacher/classes/${classId}/udas/${udaId}/children/${childId}`),
  publishUda: (classId: string, udaId: string) =>
    api.post(`/teacher/classes/${classId}/udas/${udaId}/publish`),
  deleteUda: (classId: string, udaId: string) =>
    api.delete(`/teacher/classes/${classId}/udas/${udaId}`),
  // Student
  getStudentUdas: () => api.get('/student/udas'),
}

export const chatApi = {
  getRooms: (sessionId: string) =>
    api.get('/chat/rooms', { params: { session_id: sessionId } }),
  createDM: (sessionId: string, studentId: string) =>
    api.post('/chat/rooms/dm', { session_id: sessionId, student_id: studentId }),
  getMessages: (roomId: string, cursor?: string) =>
    api.get(`/chat/rooms/${roomId}/messages`, { params: { cursor } }),
  sendMessage: (roomId: string, message_text: string, attachments: unknown[] = []) =>
    api.post(`/chat/rooms/${roomId}/messages`, { message_text, attachments }),
  getSessionMessages: (sessionId: string, params?: { limit?: number; before_created_at?: string }) =>
    api.get(`/chat/session/${sessionId}/messages`, { params }),
  sendSessionMessage: (sessionId: string, text: string, attachments: unknown[] = [], reply_to_id?: string) =>
    api.post(`/chat/session/${sessionId}/messages`, { text, attachments, reply_to_id }),
  clearSessionMessages: (sessionId: string) =>
    api.delete(`/chat/session/${sessionId}/messages`),
  uploadFiles: (sessionId: string, files: File[]) => {
    const formData = new FormData()
    files.forEach(file => formData.append('files', file))
    // session_id must be a URL query param (FastAPI Query(...))
    return api.post(`/chat/upload?session_id=${encodeURIComponent(sessionId)}`, formData, {
      headers: { 'Content-Type': 'multipart/form-data' }
    })
  },
}

export const turingApi = {
  getTeacherSettings: () => api.get('/turing/teacher/settings'),
  getTeacherPersonas: () => api.get('/turing/teacher/personas'),
  saveTeacherPersona: (data: { id?: string; name: string; persona_prompt: string; avatar_url?: string | null; temperature: number; confidence_style: number; response_length: number; emoji_usage: number }) =>
    api.post('/turing/teacher/personas', data),
  getAvailableStudents: (sessionId: string) =>
    api.get(`/turing/teacher/sessions/${sessionId}/available-students`),
  getTeacherCurrent: (sessionId: string) =>
    api.get(`/turing/teacher/sessions/${sessionId}/experiments/current`),
  getTeacherExperiment: (sessionId: string, experimentId: string) =>
    api.get(`/turing/teacher/sessions/${sessionId}/experiments/${experimentId}`),
  prepare: (sessionId: string, data: { title: string; persona_id?: string; persona_name: string; avatar_url?: string | null; persona_prompt: string; max_questions: number; temperature: number; confidence_style: number; response_length: number; emoji_usage: number }) =>
    api.post(`/turing/teacher/sessions/${sessionId}/experiments`, data),
  reinvite: (sessionId: string, experimentId: string) =>
    api.post(`/turing/teacher/sessions/${sessionId}/experiments/${experimentId}/reinvite`),
  start: (sessionId: string, experimentId: string) =>
    api.post(`/turing/teacher/sessions/${sessionId}/experiments/${experimentId}/start`),
  sendTeacherMessage: (sessionId: string, experimentId: string, participantId: string, text: string) =>
    api.post(`/turing/teacher/sessions/${sessionId}/experiments/${experimentId}/participants/${participantId}/messages`, { text }),
  complete: (sessionId: string, experimentId: string) =>
    api.post(`/turing/teacher/sessions/${sessionId}/experiments/${experimentId}/complete`),
  cancel: (sessionId: string, experimentId: string) =>
    api.post(`/turing/teacher/sessions/${sessionId}/experiments/${experimentId}/cancel`),
  getStudentCurrent: () => api.get('/turing/student/experiments/current'),
  getStudentExperiment: (experimentId: string) => api.get(`/turing/student/experiments/${experimentId}`),
  markDelivered: (experimentId: string) => api.post(`/turing/student/experiments/${experimentId}/delivered`),
  markReady: (experimentId: string) => api.post(`/turing/student/experiments/${experimentId}/ready`),
  sendStudentMessage: (experimentId: string, text: string) =>
    api.post(`/turing/student/experiments/${experimentId}/messages`, { text }),
  submitGuess: (experimentId: string, data: { guess: 'HUMAN' | 'AI'; confidence: number; rationale?: string }) =>
    api.post(`/turing/student/experiments/${experimentId}/guess`, data),
}

export const toyLmApi = {
  generateShared: (jobId: string, sessionId: string, payload: { seed: string; max_tokens: number; temperature: number }) =>
    api.post(`/toy-lm/shared/jobs/${jobId}/generate`, { ...payload, session_id: sessionId }),
}

export const llmApi = {
  getProfiles: () => api.get('/llm/profiles'),
  getChatbotProfiles: () => api.get('/llm/chatbot-profiles'),
  createRealtimeSupportChatSession: (language: string, history: Array<{ role: 'user' | 'assistant'; content: string }>, automaticTurns: boolean) =>
    api.post<{ value: string; model: string; expires_at?: number | string | null; voice_engine?: 'openai' | 'elevenlabs' }>(
      '/llm/realtime/support-chat-session',
      { language, history, automatic_turns: automaticTurns }
    ),
  createRealtimeTutorSession: (language: string, history: Array<{ role: 'user' | 'assistant'; content: string }>) =>
    api.post<{ value: string; model: string; expires_at?: number | string | null; voice_engine?: 'elevenlabs' }>(
      '/llm/realtime/tutor-session', { language, history }
    ),
  synthesizeTutorSpeech: (text: string, language: string) =>
    api.post<{ audio: string; mime: string; visemes: Array<[number, number, string]> }>('/llm/realtime/tutor-speech', { text, language }),
  synthesizeSupportSpeech: (text: string, language: string) =>
    api.post<{ audio: string; mime: string; visemes: Array<[number, number, string]> }>(
      '/llm/realtime/support-chat-speech', { text, language }, { timeout: 60000 }
    ),
  synthesizeTeacherbotSpeech: (teacherbotId: string, text: string, language: string) =>
    api.post<{ audio: string; mime: string; visemes: Array<[number, number, string]> }>(
      '/llm/realtime/teacherbot-speech', { teacherbot_id: teacherbotId, text, language }, { timeout: 60000 }
    ),
  createRealtimeInterrogationSession: (
    topic: string,
    language: string,
    opts?: { voice?: string; style?: string; pace?: string; history?: Array<{ role: 'user' | 'assistant'; content: string }> }
  ) =>
    api.post<{ value: string; model: string; expires_at?: number | string | null }>(
      '/llm/realtime/interrogation-session',
      { topic, language, ...opts }
    ),
  createRealtimeTeacherbotSession: (
    teacherbotId: string,
    language: string,
    opts?: { history?: Array<{ role: 'user' | 'assistant'; content: string }> }
  ) =>
    api.post<{ value: string; model: string; expires_at?: number | string | null }>(
      '/llm/realtime/teacherbot-session',
      { teacherbot_id: teacherbotId, language, ...opts }
    ),
  createRealtimeInquirySession: (
    teacherbotId: string,
    language: string,
    opts?: { restart?: boolean; suspect_id?: string }
  ) =>
    api.post<{ value: string; model: string; resumed: boolean; suspect_id: string; state: InquiryState }>(
      '/llm/realtime/inquiry/session',
      { teacherbot_id: teacherbotId, language, ...opts }
    ),
  inquiryOverview: (teacherbotId: string) =>
    api.get<InquiryState>(`/llm/realtime/inquiry/overview/${teacherbotId}`),
  inquiryTurn: (sessionId: string, text: string, language: string, suspectId?: string) =>
    api.post<InquiryTurnResult>(`/llm/realtime/inquiry/${sessionId}/turn`, { text, language, suspect_id: suspectId }),
  inquiryLog: (sessionId: string, turns: Array<{ role: 'user' | 'assistant'; text: string }>, suspectId?: string) =>
    api.post(`/llm/realtime/inquiry/${sessionId}/log`, { turns, suspect_id: suspectId }),
  inquiryAnswer: (sessionId: string, answer: string, accusedSuspectId?: string) =>
    api.post<InquiryState & {
      correct: boolean; score: number; feedback: string; correct_answer?: string; truth?: string
      culprit?: { id: string; name: string }
    }>(`/llm/realtime/inquiry/${sessionId}/answer`, { answer, accused_suspect_id: accusedSuspectId }),
  generateInquirySuspects: (payload: {
    case_title: string; case_brief: string; truth: string; count: number; language: string; existing_names?: string[]
  }) =>
    api.post<{
      suspects: Array<InquirySuspect & { avatar_prompt: string }>
      clues: InquiryClue[]
      correct_answer: string
      truth: string
    }>('/llm/realtime/inquiry/generate-suspects', payload),
  listInquirySessions: (teacherbotId: string) =>
    api.get<Array<{
      id: string; student: string | null; is_test: boolean; status: string; clues_found: number; attempts: number
      verdict: { correct: boolean; score: number; feedback: string } | null; final_answer: string | null
      trust: number; pressure: number; created_at: string | null
      transcript: Array<{ role: string; text: string; flag?: string | null; intent?: string | null; ts: string }>
    }>>(`/llm/realtime/inquiry/bots/${teacherbotId}/sessions`),
  getChatbotProfilesFull: () => api.get('/teacher/chatbot-profiles-full'),
  getAvailableModels: (scope?: ModelScope) => api.get('/llm/available-models', scope ? { params: { scope } } : undefined),
  getSessionConversations: (sessionId: string) => api.get(`/llm/sessions/${sessionId}/conversations`),
  getConversationMessages: (conversationId: string) => api.get(`/llm/conversations/${conversationId}/messages`),
  createConversation: (sessionId: string, profileKey: string, title?: string, provider?: string, model?: string, signal?: AbortSignal) =>
    api.post('/llm/conversations', { session_id: sessionId, profile_key: profileKey, title, provider, model }, { signal }),
  getConversations: (sessionId?: string, studentId?: string) =>
    api.get('/llm/conversations', { params: { session_id: sessionId, student_id: studentId } }),
  getMessages: (conversationId: string) =>
    api.get(`/llm/conversations/${conversationId}/messages`),
  renameConversation: (conversationId: string, title: string) =>
    api.patch(`/llm/conversations/${conversationId}`, { title }),
  sendMessage: (conversationId: string, content: string, imageProvider?: string, imageSize?: string, verboseMode?: boolean, signal?: AbortSignal) =>
    api.post(`/llm/conversations/${conversationId}/message`, { content, image_provider: imageProvider, image_size: imageSize, verbose_mode: verboseMode }, { signal }),
  sendMessageStreamUrl: (conversationId: string) => `/api/v1/llm/conversations/${conversationId}/message-stream`,
  deleteConversation: (conversationId: string) =>
    api.delete(`/llm/conversations/${conversationId}`),
  deleteAllConversations: (sessionId: string) =>
    api.delete(`/llm/sessions/${sessionId}/conversations`),
  studentChat: (content: string, history: { role: string; content: string }[], profileKey?: string, provider?: string, model?: string, signal?: AbortSignal) =>
    api.post('/llm/student/chat', { content, history, profile_key: profileKey, provider, model }, { signal }),
  presentationAgent: (data: {
    prompt: string
    mode?: 'create' | 'edit'
    format: string
    dims: { width: number; height: number }
    current_presentation?: Record<string, unknown>
    provider?: string
    model?: string
  }, signal?: AbortSignal) =>
    api.post('/llm/presentations/agent', data, { signal }),
  documentAssist: (data: {
    prompt: string
    mode?: 'plan' | 'write' | 'analyze'
    analysis_text?: string
    document_stats?: Record<string, unknown>
    history?: { role: string; content: string }[]
    writing_context?: Record<string, unknown>
    write_spec?: Record<string, unknown>
    understanding?: string
    previous_draft?: string
    merge_first_paragraph?: boolean
    target: Record<string, unknown>
    document_context?: Record<string, unknown>
    dims?: { width: number; height: number }
    provider?: string
    model?: string
  }, signal?: AbortSignal, timeout?: number) =>
    api.post('/llm/documents/assist', data, { signal, ...(timeout ? { timeout } : {}) }),
  teacherChat: (content: string, history: { role: string; content: string }[], profileKey?: string, provider?: string, model?: string, imageProvider?: string, imageSize?: string, signal?: AbortSignal) =>
    api.post('/llm/teacher/chat', { content, history, profile_key: profileKey, provider, model, image_provider: imageProvider, image_size: imageSize }, { signal }),
  teacherChatWithFiles: (content: string, history: { role: string; content: string }[], profileKey: string, provider: string, model: string, files: File[], imageProvider?: string, imageSize?: string, signal?: AbortSignal, teacherbotId?: string | null) => {
    const formData = new FormData()
    if (teacherbotId) formData.append('teacherbot_id', teacherbotId)
    formData.append('content', content)
    formData.append('history', JSON.stringify(history))
    formData.append('profile_key', profileKey)
    formData.append('provider', provider)
    formData.append('model', model)
    if (imageProvider) formData.append('image_provider', imageProvider)
    if (imageSize) formData.append('image_size', imageSize)
    files.forEach(file => formData.append('files', file))
    return api.post('/llm/teacher/chat-with-files', formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
      signal,
    })
  },
  sendMessageWithFiles: (conversationId: string, content: string, files: File[], signal?: AbortSignal) => {
    const formData = new FormData()
    formData.append('content', content)
    files.forEach(file => formData.append('files', file))
    return api.post(`/llm/conversations/${conversationId}/message-with-files`, formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
      signal,
    })
  },
  routeIntent: (text: string, history: { role: string; content: string }[]) =>
    api.post<{ intent: 'edit_image' | 'new_image' | 'analyze_image' | 'other'; image: 'attached' | 'previous' | 'none' }>('/llm/route-intent', { text, history }),
  decideTool: (text: string, allowed?: string[], artifacts?: { type: string; detail?: string }[], recent?: { role: string; content: string }[], signal?: AbortSignal) =>
    api.post<{
      tool: string; action: 'chat' | 'create' | 'edit' | 'ask_about'; confidence: number; top: string
      alternatives: { tool: string; probability: number }[]; action_alternatives: { tool: string; probability: number }[]; routed: boolean
    }>('/llm/decide-tool', { text, allowed, artifacts, recent }, { signal }),
  /** Hand a chat request over to a platform section (checks the student's enabled modules server-side). */
  /** Text of the documents attached to a chat request, to hand over as source material. */
  handoffMaterials: async (files: File[], signal?: AbortSignal): Promise<{ name: string; text: string }[]> => {
    if (!files.length) return []
    const form = new FormData()
    files.slice(0, 5).forEach(file => form.append('files', file))
    const { data } = await api.post<{ materials: { name: string; text: string }[] }>('/llm/handoff/materials', form, { headers: { 'Content-Type': 'multipart/form-data' }, timeout: 120000, signal })
    return data.materials || []
  },
  handoff: (target: string, prompt: string, options: { conversationId?: string | null; recent?: { role: string; content: string }[]; materials?: { name: string; text: string }[]; previous?: import('./platformHandoff').PlatformHandoff; signal?: AbortSignal } = {}) =>
    api.post<import('./platformHandoff').HandoffPlan & {
      user_message?: { id: string; content: string; created_at: string }
      assistant_message?: { id: string; content: string; created_at: string; handoff?: import('./platformHandoff').PlatformHandoff }
    }>('/llm/handoff', {
      target, prompt, conversation_id: options.conversationId ?? null, recent: options.recent ?? [], materials: options.materials ?? [],
      previous: options.previous ? { title: options.previous.title, brief: options.previous.brief, source: options.previous.source ?? '', draft_id: options.previous.draft_id } : null,
    }, { signal: options.signal, timeout: target === 'spreadsheet' ? 120000 : undefined }),
  /** Without a provider the server uses the platform image model chosen in Admin → Modelli. */
  generateImage: (prompt: string, provider?: string, signal?: AbortSignal) =>
    api.post('/llm/generate-image', provider ? { prompt, provider } : { prompt }, { signal }),
  explain: (messageId: string) =>
    api.post('/llm/explain', { message_id: messageId }),
  filePreview: (file: File) => {
    const formData = new FormData()
    formData.append('file', file)
    return api.post('/llm/files/preview', formData, {
      headers: { 'Content-Type': 'multipart/form-data' }
    })
  },
  getEnvironmentalFootprint: () =>
    api.get<EnvironmentalFootprintResponse>('/llm/environmental-footprint'),
  compileLatex: (content: string, filename: string) =>
    api.post('/llm/compile-latex', { content, filename }, { responseType: 'arraybuffer' }),
  getYoutubeTranscript: (url: string) =>
    api.post<{ video_id: string; title: string | null; transcript: string; duration_seconds: number }>('/llm/youtube/transcript', { url }),
  previewLink: (url: string) =>
    api.post<{ url: string; title: string; description?: string; image_url?: string; kind: 'web' | 'youtube'; error?: string }>('/llm/links/preview', { url }),
  editHtmlPage: (html: string, modification: string, signal?: AbortSignal) =>
    api.post<{ html: string }>('/llm/html-page/edit', { html, modification }, { signal }),
  editBrochure: (payload: object, modification: string, signal?: AbortSignal) =>
    api.post<{ payload: object }>('/llm/brochure/edit', { payload, modification }, { signal }),
}

export const ragApi = {
  createDocument: (data: { scope: string; session_id?: string; class_id?: string; file_id: string; title: string; doc_type: string }) =>
    api.post('/rag/documents', data),
  getDocuments: (scope?: string, sessionId?: string) =>
    api.get('/rag/documents', { params: { scope, session_id: sessionId } }),
  ingestDocument: (docId: string) =>
    api.post(`/rag/documents/${docId}/ingest`),
  getDocumentStatus: (docId: string) =>
    api.get(`/rag/documents/${docId}/status`),
  search: (query: string, sessionId: string, topK?: number) =>
    api.post('/rag/search', { query, session_id: sessionId, top_k: topK }),
}

export const studentRagApi = {
  uploadDocument: (file: File, projectId?: string) => {
    const form = new FormData()
    form.append('file', file)
    if (projectId) form.append('project_id', projectId)
    return api.post('/rag/student/upload', form, { headers: { 'Content-Type': 'multipart/form-data' } })
  },
  ingestYoutube: (url: string, projectId?: string) =>
    api.post('/rag/student/youtube', { url, project_id: projectId }),
  generateArtifact: (prompt: string, artifactType: 'html' | 'brochure', projectId?: string) =>
    api.post('/rag/student/artifact', { prompt, artifact_type: artifactType, project_id: projectId }),
  listDocuments: (projectId?: string) => api.get('/rag/student/documents', { params: { project_id: projectId } }),
  deleteDocument: (docId: string) => api.delete(`/rag/student/documents/${docId}`),
  getChunks: (docId: string) => api.get(`/rag/student/documents/${docId}/chunks`),
  getGraph: (projectId?: string) => api.get('/rag/student/graph', { params: { project_id: projectId } }),
  search: (query: string, docIds?: string[], topK?: number, projectId?: string) =>
    api.post('/rag/student/search', { query, doc_ids: docIds, top_k: topK, project_id: projectId }),
  chat: (message: string, history: { role: string; content: string }[], docIds?: string[], topK?: number, projectId?: string) =>
    api.post('/rag/student/chat', { message, history, doc_ids: docIds, top_k: topK, project_id: projectId }),
}

export const teacherRagApi = {
  uploadDocument: (file: File, projectId?: string) => {
    const form = new FormData()
    form.append('file', file)
    if (projectId) form.append('project_id', projectId)
    return api.post('/rag/teacher/upload', form, { headers: { 'Content-Type': 'multipart/form-data' } })
  },
  ingestYoutube: (url: string, projectId?: string) =>
    api.post('/rag/teacher/youtube', { url, project_id: projectId }),
  listDocuments: (projectId?: string) => api.get('/rag/teacher/documents', { params: { project_id: projectId } }),
  listProjects: () => api.get<{ project_id: string; document_count: number; updated_at: string | null }[]>('/rag/teacher/projects'),
  deleteDocument: (docId: string) => api.delete(`/rag/teacher/documents/${docId}`),
  getChunks: (docId: string) => api.get(`/rag/teacher/documents/${docId}/chunks`),
  search: (query: string, docIds?: string[], topK?: number, projectId?: string) =>
    api.post('/rag/teacher/search', { query, doc_ids: docIds, top_k: topK, project_id: projectId }),
  chat: (message: string, history: { role: string; content: string }[], docIds?: string[], topK?: number, projectId?: string) =>
    api.post('/rag/teacher/chat', { message, history, doc_ids: docIds, top_k: topK, project_id: projectId }),
}

export type RagWorkspaceApi = typeof studentRagApi | typeof teacherRagApi

export const mlApi = {
  createDataset: (data: { scope: string; session_id?: string; source_type: string; file_id?: string }) =>
    api.post('/ml/datasets', data),
  createSyntheticDataset: (prompt: string, sessionId: string, numRows?: number) =>
    api.post('/ml/datasets/synthetic', { prompt, session_id: sessionId, num_rows: numRows }),
  getDatasets: (sessionId?: string) =>
    api.get('/ml/datasets', { params: { session_id: sessionId } }),
  getDataset: (id: string) => api.get(`/ml/datasets/${id}`),
  createExperiment: (data: { session_id: string; dataset_id: string; task_type: string; config_json?: Record<string, unknown> }) =>
    api.post('/ml/experiments', data),
  getExperiments: (sessionId?: string) =>
    api.get('/ml/experiments', { params: { session_id: sessionId } }),
  getExperiment: (id: string) => api.get(`/ml/experiments/${id}`),
  getResults: (id: string) => api.get(`/ml/experiments/${id}/results`),
  explainExperiment: (id: string) =>
    api.post(`/ml/experiments/${id}/explain`),
}

export const assessmentApi = {
  generateLesson: (topic: string, level: string) =>
    api.post('/self/lessons/generate', { topic, level }),
  getLessons: (level?: string) =>
    api.get('/self/lessons', { params: { level } }),
  getLesson: (id: string) => api.get(`/self/lessons/${id}`),
  generateQuiz: (lessonId: string) =>
    api.post('/self/quizzes/generate', { lesson_id: lessonId }),
  submitQuizAttempt: (quizId: string, answers: Record<string, unknown>) =>
    api.post(`/self/quizzes/${quizId}/attempt`, { answers_json: answers }),
  getBadges: () => api.get('/self/badges'),
  getBadgeAwards: (sessionId?: string) =>
    api.get('/self/badges/awards', { params: { session_id: sessionId } }),
}

export const filesApi = {
  googleWorkspaceConfig: () =>
    api.get<{ client_id: string }>('/files/documents/google-workspace/config'),
  importDocument: (file: File, sessionId?: string) => {
    const formData = new FormData()
    formData.append('file', file)
    if (sessionId) formData.append('session_id', sessionId)
    return api.post('/files/documents/import', formData, { headers: { 'Content-Type': 'multipart/form-data' } })
  },
  exportDocument: async (data: { title: string; content_json: string; target_format: 'pdf' | 'ppt' | 'pptx' | 'doc' | 'docx' | 'xlsx' }) =>
    api.post('/files/documents/export', { ...data, content_json: await embedExportImages(data.content_json, getApiAuthHeaders()) }, { responseType: 'blob', timeout: 120000 }),
  getContent: (fileId: string) =>
    api.get(`/files/${fileId}/content`, { responseType: 'blob' }),
  getUploadUrl: (data: { filename: string; mime_type: string; size_bytes: number; scope: string; session_id?: string }) =>
    api.post('/files/upload-url', data),
  completeUpload: (fileId: string, checksum: string) =>
    api.post('/files/complete', { file_id: fileId, checksum_sha256: checksum }),
  getDownloadUrl: (fileId: string) =>
    api.get(`/files/${fileId}/download-url`),
  listSessionFiles: (sessionId: string) =>
    api.get(`/files/session/${sessionId}`),
}

export type DriveView = 'all' | 'folder' | 'recent' | 'starred' | 'trash' | 'shared' | 'search'
export type DriveShareTarget = { target_type: 'session' | 'class' | 'teacher' | 'student'; target_id?: string; email?: string; role: 'viewer' | 'editor' }

export const driveApi = {
  tree: () => api.get('/drive/tree'),
  list: (params: { view?: DriveView; parent_id?: string | null; q?: string; sync?: boolean }) =>
    api.get('/drive/items', { params: { ...params, parent_id: params.parent_id || undefined } }),
  get: (itemId: string) => api.get(`/drive/items/${itemId}`),
  usage: () => api.get('/drive/usage'),
  createFolder: (name: string, parentId?: string | null) => api.post('/drive/folders', { name, parent_id: parentId || null }),
  upload: (files: File[], parentId: string | null, paths: string[], onProgress?: (fraction: number) => void) => {
    const formData = new FormData()
    files.forEach((file) => formData.append('files', file, file.name))
    if (parentId) formData.append('parent_id', parentId)
    formData.append('paths', JSON.stringify(paths))
    return api.post('/drive/upload', formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
      timeout: 0,
      onUploadProgress: (event) => onProgress?.(event.total ? event.loaded / event.total : 0),
    })
  },
  update: (itemId: string, data: { name?: string; starred?: boolean }) => api.patch(`/drive/items/${itemId}`, data),
  move: (ids: string[], parentId: string | null) => api.post('/drive/move', { ids, parent_id: parentId }),
  trash: (ids: string[]) => api.post('/drive/trash', { ids }),
  restore: (ids: string[]) => api.post('/drive/restore', { ids }),
  purge: (ids: string[]) => api.post('/drive/purge', { ids }),
  emptyTrash: () => api.delete('/drive/trash'),
  content: (itemId: string, signal?: AbortSignal) => api.get<Blob>(`/drive/items/${itemId}/content`, { responseType: 'blob', signal }),
  document: (itemId: string) => api.get(`/drive/items/${itemId}/document`),
  exportItem: (itemId: string, format?: string) =>
    api.get(`/drive/items/${itemId}/export`, { params: { format }, responseType: 'blob', timeout: 0 }),
  zip: (ids: string[]) => api.post('/drive/zip', { ids }, { responseType: 'blob', timeout: 0 }),
  autoRename: (ids: string[]) => api.post('/drive/auto-rename', { ids }, { timeout: 0 }),
  addShares: (ids: string[], shares: DriveShareTarget[]) => api.post('/drive/shares', { ids, shares }),
  shareTargets: () => api.get('/drive/share-targets'),
  getShares: (itemId: string) => api.get(`/drive/items/${itemId}/shares`),
  putShares: (itemId: string, shares: DriveShareTarget[]) => api.put(`/drive/items/${itemId}/shares`, { shares }),
  setPublicLink: (itemId: string, enabled: boolean) => api.post(`/drive/items/${itemId}/public-link`, { enabled }),
}

export const collaborationApi = {
  listParticipants: () => api.get('/collaboration/participants'),
  createRoom: (data: {
    kind: 'teacherbot' | 'assistant'
    teacherbot_id?: string
    profile_key?: string
    participant_ids: string[]
    title?: string
    seed_messages?: { role: string; content: string; sender_nickname?: string }[]
  }) => api.post('/collaboration/rooms', data),
  listRooms: () => api.get('/collaboration/rooms'),
  getRoom: (roomId: string) => api.get(`/collaboration/rooms/${roomId}`),
  sendMessage: (roomId: string, content: string) =>
    api.post(`/collaboration/rooms/${roomId}/messages`, { content }),
  closeRoom: (roomId: string) => api.post(`/collaboration/rooms/${roomId}/close`),
}

export const INQUIRY_FLAGS = ['defensive', 'nervous', 'persuasive', 'dramatic', 'humorous', 'cooperative'] as const
export type InquiryFlag = (typeof INQUIRY_FLAGS)[number]

export interface InquirySuspect {
  id: string
  name: string
  role: string
  personality: string
  knowledge: string
  avatar_url: string | null
  voice: string | null
  is_culprit: boolean
}
export interface InquiryClue { id: string; text: string; tier: 1 | 2 | 3; unlock_hint: string; suspect_id: string | null }
export interface InquiryConfig {
  npc_name: string
  npc_role: string
  npc_personality: string
  suspects: InquirySuspect[]
  case_title: string
  case_brief: string
  truth: string
  final_question: string
  correct_answer: string
  min_clues: number
  clues: InquiryClue[]
  flag_intensity: Record<InquiryFlag, number>
}

export interface InquiryState {
  session_id: string
  status: 'active' | 'solved' | 'failed'
  npc_name: string
  case_title: string
  case_brief: string
  final_question: string
  min_clues: number
  total_clues: number
  multi: boolean
  suspects: Array<{ id: string; name: string; role: string; avatar_url: string | null; voice: string | null; clues_found: number; clues_total: number }>
  accused_suspect_id: string | null
  unlocked_clues: Array<{ id: string; text: string; tier: number; suspect_id: string | null; suspect_name: string | null }>
  can_answer: boolean
  attempts: number
  max_attempts: number
  verdict: { correct: boolean; score: number; feedback: string } | null
}

export interface InquiryTurnResult {
  stage_direction: string
  flag: InquiryFlag | null
  intensity: number
  new_clue: { id: string; text: string; tier: number } | null
  state: InquiryState
  debug?: { intent: string; targets: string[]; trust: number; pressure: number }
}

export const teacherbotsApi = {
  chatHistory: (id: string, conversationId?: string | null) => api.get(`/teacher/teacherbots/${id}/chat`, { params: { conversation_id: conversationId || undefined } }),
  chatMessage: (id: string, content: string, conversationId?: string | null, signal?: AbortSignal) => api.post(`/teacher/teacherbots/${id}/chat`, { content, conversation_id: conversationId || undefined }, { timeout: 180000, signal }),
  defaults: () => api.get('/teacher/teacherbots/defaults'),
  chatInfo: (id: string) => api.get(`/teacher/teacherbots/${id}/chat-info`),
  // Teacher endpoints
  list: () => api.get('/teacherbots'),
  sharedWithMe: () => api.get('/teacherbots/shared-with-me'),
  listForSession: (sessionId: string) => api.get(`/teacher/sessions/${sessionId}/teacherbots`),
  create: (data: {
    name: string
    synopsis?: string
    description?: string
    icon?: string
    color?: string
    avatar_style?: BotAvatarStyle | null
    system_prompt: string
    is_proactive?: boolean
    proactive_message?: string
    enable_live_voice?: boolean
    live_voice_settings?: BotLiveVoiceSettings | null
    enable_inquiry?: boolean
    inquiry_config?: InquiryConfig | null
    enable_reporting?: boolean
    enable_escape_room?: boolean
    enable_math_editor?: boolean
    report_prompt?: string
    llm_provider?: string
    llm_model?: string
    temperature?: number
  }) => api.post('/teacherbots', data),
  get: (id: string) => api.get(`/teacherbots/${id}`),
  update: (id: string, data: {
    name?: string
    synopsis?: string
    description?: string
    icon?: string
    color?: string
    avatar_style?: BotAvatarStyle | null
    system_prompt?: string
    is_proactive?: boolean
    proactive_message?: string
    enable_live_voice?: boolean
    live_voice_settings?: BotLiveVoiceSettings | null
    enable_inquiry?: boolean
    inquiry_config?: InquiryConfig | null
    enable_reporting?: boolean
    enable_escape_room?: boolean
    enable_math_editor?: boolean
    report_prompt?: string
    llm_provider?: string
    llm_model?: string
    temperature?: number
    status?: string
  }) => api.patch(`/teacherbots/${id}`, data),
  delete: (id: string) => api.delete(`/teacherbots/${id}`),
  test: (
    id: string,
    content: string,
    history?: { role: string; content: string }[],
    signal?: AbortSignal,
    overrides?: { system_prompt?: string; temperature?: number; llm_provider?: string; llm_model?: string },
  ) =>
    api.post(`/teacherbots/${id}/test`, { content, history, ...overrides }, { signal }),
  publish: (id: string, classId: string) =>
    api.post(`/teacherbots/${id}/publish`, { class_id: classId }),
  publishToStudent: (id: string, studentId: string) =>
    api.post(`/teacherbots/${id}/publish`, { student_id: studentId }),
  getPublications: (id: string) =>
    api.get(`/teacherbots/${id}/publications`),
  unpublish: (id: string, publicationId: string) =>
    api.delete(`/teacherbots/${id}/publications/${publicationId}`),
  getReports: (id: string) =>
    api.get(`/teacherbots/${id}/reports`),
  getTeacherConversationMessages: (teacherbotId: string, conversationId: string) =>
    api.get(`/teacherbots/${teacherbotId}/conversations/${conversationId}/messages`),

  optimizePrompt: (data: {
    system_prompt: string
    instructions?: string
    name?: string
    synopsis?: string
    has_knowledge_base?: boolean
    mode?: 'full' | 'expand'
  }) => api.post<{ prompt: string; changes: string[] }>('/teacherbots/optimize-prompt', data),

  // Knowledge base
  uploadKbDocument: (teacherbotId: string, file: File) => {
    const formData = new FormData()
    formData.append('file', file)
    return api.post(`/teacherbots/${teacherbotId}/kb`, formData, {
      headers: { 'Content-Type': 'multipart/form-data' }
    })
  },
  listKbDocuments: (teacherbotId: string) =>
    api.get(`/teacherbots/${teacherbotId}/kb`),
  deleteKbDocument: (teacherbotId: string, docId: string) =>
    api.delete(`/teacherbots/${teacherbotId}/kb/${docId}`),

  // Student endpoints
  listAvailable: () => api.get('/student/teacherbots'),
  startConversation: (teacherbotId: string, sessionId: string, signal?: AbortSignal) =>
    api.post(`/student/teacherbots/${teacherbotId}/conversations`, { session_id: sessionId }, { signal }),
  getConversations: () => api.get('/student/teacherbots/conversations'),
  renameConversation: (conversationId: string, title: string) =>
    api.patch(`/student/teacherbots/conversations/${conversationId}`, { title }),
  deleteConversation: (conversationId: string) =>
    api.delete(`/student/teacherbots/conversations/${conversationId}`),
  getConversationMessages: (conversationId: string) =>
    api.get(`/student/teacherbots/conversations/${conversationId}/messages`),
  sendMessage: (conversationId: string, content: string, signal?: AbortSignal, selection?: { provider: string; model: string }) =>
    api.post(`/student/teacherbots/conversations/${conversationId}/message`, { content, llm_provider: selection?.provider, llm_model: selection?.model }, { signal }),
  getEscapeRoom: (conversationId: string) =>
    api.get(`/student/teacherbots/conversations/${conversationId}/escape-room`),
  startEscapeRoom: (conversationId: string) =>
    api.post(`/student/teacherbots/conversations/${conversationId}/escape-room/start`),
  submitEscapeRoomAnswer: (conversationId: string, value: string) =>
    api.post(`/student/teacherbots/conversations/${conversationId}/escape-room/answer`, { value }),
  sendMessageWithFiles: (conversationId: string, content: string, files: File[], signal?: AbortSignal, selection?: { provider: string; model: string }) => {
    const formData = new FormData()
    formData.append('content', content)
    if (selection) { formData.append('llm_provider', selection.provider); formData.append('llm_model', selection.model) }
    files.forEach(file => formData.append('files', file))
    return api.post(`/student/teacherbots/conversations/${conversationId}/message-with-files`, formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
      signal,
    })
  },
  endConversation: (conversationId: string) =>
    api.post(`/student/teacherbots/conversations/${conversationId}/end`),
  getSessionConversations: (sessionId: string) =>
    api.get(`/teacher/sessions/${sessionId}/teacherbot-conversations`),
  getTeacherConvMessages: (teacherbotId: string, conversationId: string) =>
    api.get(`/teacherbots/${teacherbotId}/conversations/${conversationId}/messages`),

  // Share links (public link + access code + expiry)
  createShareLink: (teacherbotId: string, data: { expires_at?: string; label?: string; access_code?: string }) =>
    api.post(`/teacherbots/${teacherbotId}/share-links`, data),
  listShareLinks: (teacherbotId: string) =>
    api.get(`/teacherbots/${teacherbotId}/share-links`),
  revokeShareLink: (teacherbotId: string, linkId: string) =>
    api.delete(`/teacherbots/${teacherbotId}/share-links/${linkId}`),
  listShareLinkConversations: (teacherbotId: string, linkId: string) =>
    api.get(`/teacherbots/${teacherbotId}/share-links/${linkId}/conversations`),
  getShareConversationMessages: (teacherbotId: string, conversationId: string) =>
    api.get(`/teacherbots/${teacherbotId}/share-conversations/${conversationId}/messages`),
}

export const studentbotsApi = {
  list: () => api.get('/student/studentbots'),
  create: (data: {
    name: string
    synopsis?: string
    description?: string
    icon?: string
    color?: string
    avatar_style?: BotAvatarStyle | null
    system_prompt: string
    is_proactive?: boolean
    proactive_message?: string
    enable_live_voice?: boolean
    live_voice_settings?: BotLiveVoiceSettings | null
    llm_provider?: string
    llm_model?: string
    temperature?: number
  }) => api.post('/student/studentbots', data),
  get: (id: string) => api.get(`/student/studentbots/${id}`),
  update: (id: string, data: Record<string, unknown>) => api.patch(`/student/studentbots/${id}`, data),
  delete: (id: string) => api.delete(`/student/studentbots/${id}`),
  test: (
    id: string,
    content: string,
    history?: { role: string; content: string }[],
    signal?: AbortSignal,
    overrides?: { system_prompt?: string; temperature?: number; llm_provider?: string; llm_model?: string },
  ) => api.post(`/student/studentbots/${id}/test`, { content, history, ...overrides }, { signal }),
  uploadKbDocument: (id: string, file: File) => {
    const formData = new FormData()
    formData.append('file', file)
    return api.post(`/student/studentbots/${id}/kb`, formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
    })
  },
  listKbDocuments: (id: string) => api.get(`/student/studentbots/${id}/kb`),
  deleteKbDocument: (id: string, docId: string) => api.delete(`/student/studentbots/${id}/kb/${docId}`),
}

export const publicTeacherbotApi = {
  getLinkInfo: (token: string) => api.get(`/public/teacherbot-links/${token}`),
  enter: (token: string, accessCode: string) =>
    api.post<{ join_token: string; student_id: string; session_id: string; teacherbot_id: string; nickname: string }>(
      `/public/teacherbot-links/${token}/enter`, { access_code: accessCode }
    ),
  verifyCode: (token: string, accessCode: string) =>
    api.post(`/public/teacherbot-links/${token}/verify`, { access_code: accessCode }),
  getMessages: (conversationId: string) =>
    api.get(`/public/teacherbot-links/conversations/${conversationId}/messages`),
  sendMessage: (conversationId: string, content: string, signal?: AbortSignal) =>
    api.post(`/public/teacherbot-links/conversations/${conversationId}/message`, { content }, { signal }),
  sendMessageWithFiles: (conversationId: string, content: string, files: File[], signal?: AbortSignal) => {
    const formData = new FormData()
    formData.append('content', content)
    files.forEach((file) => formData.append('files', file))
    return api.post(`/public/teacherbot-links/conversations/${conversationId}/message-with-files`, formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
      signal,
    })
  },
}

export const creditsApi = {
  getBalance: () => api.get('/credits/balance'),
  getHistory: (limit = 20) => api.get('/credits/history', { params: { limit } }),
  getStudentPoolBalance: () => api.get('/credits/student-pool/balance'),
  getStudentPoolHistory: (limit = 50) => api.get('/credits/student-pool/history', { params: { limit } }),
  getStats: (startDate?: string, endDate?: string) =>
    api.get('/credits/stats', { params: { start_date: startDate, end_date: endDate } }),
  getLimits: (level?: string) =>
    api.get('/credits/limits', { params: { level } }),
  updateLimit: (id: string, data: { amount_cap: number; reset_frequency?: string }) =>
    api.put(`/credits/limits/${id}`, data),
  createGlobalLimit: (amount_cap: number) =>
    api.post('/credits/limits', null, { params: { amount_cap } }),
  getRequests: (status?: string) =>
    api.get('/credits/requests', { params: { status } }),
  reviewRequest: (id: string, status: string, notes?: string, credits?: number) =>
    api.post(`/credits/requests/${id}/review`, { status, admin_notes: notes, credits }),
  /** Docente: chiede un nuovo bundle di crediti all'admin. */
  createRequest: (data: { credits: number; reason?: string; limit_id?: string | null }) =>
    api.post('/credits/requests', data),
  // Hub admin: tutto in crediti
  adminOverview: () => api.get('/credits/admin/overview'),
  adminAlerts: (includeResolved = false) =>
    api.get('/credits/admin/alerts', { params: { include_resolved: includeResolved } }),
  adminBadge: () => api.get('/credits/admin/badge'),
  adminSetLimit: (data: {
    cap_credits: number
    limit_id?: string | null
    level?: string
    tenant_id?: string | null
    teacher_id?: string | null
    class_id?: string | null
  }) => api.put('/credits/admin/limits', data),
  /** Azzera i consumi e riparte da oggi (nuova decorrenza); opzionalmente nuovo cap e bundle azzerati. */
  adminResetLimit: (data: {
    cap_credits?: number | null
    clear_bonus?: boolean
    note?: string
    limit_id?: string | null
    level?: string
    tenant_id?: string | null
    teacher_id?: string | null
    class_id?: string | null
  }) => api.post('/credits/admin/limits/reset', data),
  adminForceBundle: (data: {
    credits: number
    note?: string
    limit_id?: string | null
    level?: string
    tenant_id?: string | null
    teacher_id?: string | null
    class_id?: string | null
  }) => api.post('/credits/admin/bundle', data),
  inviteTeacher: (email: string, firstName?: string, lastName?: string, school?: string, groupTag?: string, customMessage?: string, licenseExpiresOn?: string) =>
    api.post('/credits/invitations', { email, first_name: firstName, last_name: lastName, school, group_tag: groupTag, custom_message: customMessage, license_expires_on: licenseExpiresOn || undefined }),
  bulkInvite: (file: File) => {
    const formData = new FormData()
    formData.append('file', file)
    return api.post('/credits/invitations/bulk', formData, {
      headers: { 'Content-Type': 'multipart/form-data' }
    })
  },
  bulkInviteJson: (teachers: Array<{ email: string; first_name?: string; last_name?: string; school?: string }>, groupTag?: string, customMessage?: string, licenseExpiresOn?: string) =>
    api.post('/credits/invitations/bulk-json', { teachers, group_tag: groupTag, custom_message: customMessage, license_expires_on: licenseExpiresOn || undefined }),
  getInvitations: () => api.get('/credits/invitations'),
  resendInvitation: (invitationId: string) =>
    api.post(`/credits/invitations/${invitationId}/resend`),
  deleteInvitation: (invitationId: string) =>
    api.delete(`/credits/invitations/${invitationId}`),
}

export const feedbackApi = {
  submit: (data: {
    message: string
    page_url?: string
    browser_info?: {
      user_agent?: string
      screen_width?: number
      screen_height?: number
      language?: string
      platform?: string
      viewport_width?: number
      viewport_height?: number
    }
    console_errors?: string[]
    screenshot_base64?: string
  }) => api.post('/feedback/', data),
  list: (params?: { limit?: number; offset?: number; status_filter?: string }) =>
    api.get('/feedback/admin', { params }),
  updateStatus: (id: string, status: string) =>
    api.patch(`/feedback/admin/${id}/status`, { status }),
  reply: (id: string, reply_type: 'in_progress' | 'resolved') =>
    api.post(`/feedback/admin/${id}/reply`, { reply_type }),

  // ── Project-management board ──
  boardAccess: () => api.get('/feedback/board/access'),
  board: () => api.get('/feedback/board'),
  boardConfig: () => api.get('/feedback/board/config'),
  updateBoardConfig: (data: {
    title?: string
    columns?: { id: string; label: string; hint?: string; color?: string }[]
    template_id?: string
    is_shared_with_class?: boolean
    students_can_contribute?: boolean
  }) => api.put('/feedback/board/config', data),
  createBoardCard: (data: {
    message: string
    board_status?: string
    category?: string
    urgency?: string
    internal_note?: string
  }) => api.post('/feedback/board/cards', data),
  updateBoardCard: (
    id: string,
    patch: { board_status?: string; category?: string; urgency?: string; internal_note?: string },
  ) => api.patch(`/feedback/board/${id}`, patch),
  classifyCard: (id: string) => api.post(`/feedback/board/${id}/classify`),
  classifyAll: () => api.post('/feedback/board/classify-all'),
  replyBoardCard: (id: string, reply_type: 'in_progress' | 'resolved') =>
    api.post(`/feedback/board/${id}/reply`, { reply_type }),
  listCollaborators: () => api.get('/feedback/board/collaborators'),
  listEligibleCollaborators: () => api.get('/feedback/board/eligible-collaborators'),
  addCollaborator: (email: string) => api.post('/feedback/board/collaborators', { email }),
  removeCollaborator: (teacherId: string) => api.delete(`/feedback/board/collaborators/${teacherId}`),
}

export type BoardCardFields = {
  title?: string
  description?: string
  column_id?: string
  move_contents?: boolean
  color?: string
  coding_project_id?: string | null
  coding_status?: string | null
  sort_order?: string
  labels?: string[]
  /** kind=external without id creates a named person who has no platform account. */
  assignees?: { kind: 'teacher' | 'student' | 'external'; id?: string; name?: string }[]
  priority?: 'alta' | 'media' | 'bassa' | null
  story_points?: number | null
  card_type?: 'epic' | 'story' | 'task' | null
  parent_card_id?: string | null
  sprint_id?: string | null
}

export type BoardSprintInput = { id?: string; name: string; goal?: string; start_date?: string | null; end_date?: string | null; auto_generated?: boolean }

export type BoardShareTarget = { id: string; can_edit: boolean }

export const boardsApi = {
  templates: () => api.get('/boards/templates'),
  list: (sessionId?: string) => api.get('/boards', { params: { session_id: sessionId } }),
  create: (data: {
    title: string
    description?: string
    session_id?: string
    template_key?: string
    columns?: { id: string; label: string; hint?: string; color?: string }[]
    visibility?: 'private' | 'session_shared'
    students_can_edit?: boolean
  }) => api.post('/boards', data),
  generate: (data: { framework: 'scrum' | 'kanban'; prompt?: string; title?: string; session_id?: string; files?: File[] }) => {
    const form = new FormData()
    form.append('framework', data.framework)
    if (data.prompt) form.append('prompt', data.prompt)
    if (data.title) form.append('title', data.title)
    if (data.session_id) form.append('session_id', data.session_id)
    for (const file of data.files || []) form.append('files', file)
    return api.post<{ job_id: string }>('/boards/generate', form, { headers: { 'Content-Type': 'multipart/form-data' }, timeout: 60000 })
  },
  get: (id: string, signal?: AbortSignal) => api.get(`/boards/${id}`, { signal }),
  delete: (id: string) => api.delete(`/boards/${id}`),
  update: (id: string, data: {
    title?: string
    description?: string
    columns?: { id: string; label: string; hint?: string; color?: string }[]
    labels?: { id?: string; name: string; color?: string }[]
    sprints?: BoardSprintInput[]
    auto_sprint_weekly?: boolean
    external_people?: { id?: string; name: string }[]
    auto_label?: boolean
    visibility?: 'private' | 'session_shared'
    students_can_edit?: boolean
    session_id?: string
    coding_project_id?: string | null
    move_cards_from_column_id?: string
    move_cards_to_column_id?: string
  }) => api.patch(`/boards/${id}`, data),
  members: (id: string) => api.get(`/boards/${id}/members`),
  shares: (id: string) => api.get(`/boards/${id}/shares`),
  replaceShares: (id: string, data: { teachers: BoardShareTarget[]; students: BoardShareTarget[] }) =>
    api.put(`/boards/${id}/shares`, data),
  createCard: (boardId: string, data: BoardCardFields & { title: string }) =>
    api.post(`/boards/${boardId}/cards`, data),
  createCardsBulk: (boardId: string, data: { cards: { title: string; description?: string; column_id?: string; color?: string; labels?: string[] }[] }) =>
    api.post(`/boards/${boardId}/cards/bulk`, data),
  updateCard: (boardId: string, cardId: string, data: BoardCardFields) =>
    api.patch(`/boards/${boardId}/cards/${cardId}`, data),
  deleteCard: (boardId: string, cardId: string) =>
    api.delete(`/boards/${boardId}/cards/${cardId}`),
  aiChat: (boardId: string, data: { message: string; history?: { role: string; content: string }[]; generate_tasks?: boolean }) =>
    api.post(`/boards/${boardId}/ai/chat`, data),
  /** Tasks proposed from photos of post-its/whiteboards or documents (nothing is created until createCardsBulk). */
  importFromFiles: (boardId: string, files: File[], prompt?: string) => {
    const form = new FormData()
    for (const file of files) form.append('files', file)
    if (prompt) form.append('prompt', prompt)
    return api.post<{ tasks: { title: string; description: string; column_id: string; labels: string[] }[] }>(`/boards/${boardId}/ai/import`, form, { headers: { 'Content-Type': 'multipart/form-data' }, timeout: 180000 })
  },
  /** A picture pasted into a task description; returns its public URL. */
  uploadImage: (boardId: string, file: File) => {
    const form = new FormData()
    form.append('file', file)
    return api.post<{ url: string }>(`/boards/${boardId}/images`, form, { headers: { 'Content-Type': 'multipart/form-data' }, timeout: 60000 })
  },
  /** AI clustering + labelling of the tasks (mode unlabeled = only tasks without labels). */
  autoLabel: (boardId: string, mode: 'unlabeled' | 'all' = 'unlabeled') =>
    api.post(`/boards/${boardId}/auto-label`, { mode }, { timeout: 120000 }),
}


export const notebooksApi = {
  list: () => api.get('/notebooks'),
  create: (title: string, projectType: 'python' | 'p5js' | 'strudel' | 'game2d' | 'microbit' | 'circuitplayground', templateKey?: string) =>
    api.post('/notebooks', { title, project_type: projectType, template_key: templateKey }),
  get: (id: string) => api.get(`/notebooks/${id}`),
  update: (id: string, data: { title?: string; cells?: unknown[]; project_type?: 'python' | 'p5js' | 'strudel' | 'game2d' | 'microbit' | 'circuitplayground'; editor_settings?: Record<string, unknown> }) => api.put(`/notebooks/${id}`, data),
  delete: (id: string) => api.delete(`/notebooks/${id}`),
  tutorChat: (id: string, data: {
    message: string
    history?: { role: string; content: string }[]
    current_cell_source?: string
    last_output?: string
    pending_proposals?: unknown[]
  }) => api.post(`/notebooks/${id}/tutor`, data),
  assist: (id: string, data: {
    message?: string
    current_cell_source?: string
    last_output?: string
  }) => api.post(`/notebooks/${id}/assist`, data),
  mergeTemplateUrl: (id: string) => `/api/v1/notebooks/${id}/merge-template`,
  assistStreamUrl: (id: string) => `/api/v1/notebooks/${id}/assist-stream`,
  listVersions: (id: string) => api.get<NotebookVersionSummary[]>(`/notebooks/${id}/versions`),
  createVersion: (id: string, data: { label?: string; source?: NotebookVersionSource }) =>
    api.post<NotebookVersionSummary>(`/notebooks/${id}/versions`, data),
  getVersion: (id: string, versionId: string) =>
    api.get<NotebookVersionDetail>(`/notebooks/${id}/versions/${versionId}`),
  restoreVersion: (id: string, versionId: string) =>
    api.post(`/notebooks/${id}/versions/${versionId}/restore`, {}),
  deleteVersion: (id: string, versionId: string) =>
    api.delete(`/notebooks/${id}/versions/${versionId}`),
  listAssignments: () => api.get<NotebookAssignment[]>('/notebooks/assignments'),
  assign: (id: string, sessionId: string, description?: string) =>
    api.post<NotebookAssignment>(`/notebooks/${id}/assign`, { session_id: sessionId, description }),
  forkAssignment: (assignmentId: string) =>
    api.post<{ notebook_id: string; created: boolean }>(`/notebooks/assignments/${assignmentId}/fork`, {}),
  submit: (id: string) =>
    api.post<{ id: string; version_id: string; submitted_at: string }>(`/notebooks/${id}/submit`, {}),
}

export interface NotebookAssignment {
  id: string
  task_id: string
  session_id: string
  session_title?: string
  source_notebook_id: string
  source_version_id: string
  title: string
  project_type: string
  is_active: boolean
  created_at: string
  fork_notebook_id?: string | null
  submitted_at?: string | null
  submission_count?: number
}

export type NotebookVersionSource = 'manual' | 'ai' | 'auto' | 'rollback'

export interface NotebookVersionSummary {
  id: string
  label: string
  source: NotebookVersionSource
  title: string
  project_type: string
  cell_count: number
  created_at: string
}

export interface NotebookVersionDetail extends NotebookVersionSummary {
  cells: unknown[]
  editor_settings: Record<string, unknown>
}

export interface CircuitPlaygroundCompileResult {
  ok: boolean
  board: 'circuitplayground' | string
  filename: string
  mime_type: string
  size_bytes: number
  uf2_base64: string
  logs?: string
}

export const hardwareApi = {
  compileCircuitPlayground: (code: string) =>
    api.post<CircuitPlaygroundCompileResult>('/hardware/circuit-playground/compile', { code }),
}

export const desktopApi = {
  listDesktops: () => api.get('/desktop'),
  createDesktop: (data: { title?: string; wallpaper_key?: string }) =>
    api.post('/desktop', data),
  updateDesktop: (id: string, data: { title?: string; wallpaper_key?: string }) =>
    api.patch(`/desktop/${id}`, data),
  deleteDesktop: (id: string) => api.delete(`/desktop/${id}`),
  reorderDesktops: (ids: string[]) => api.patch('/desktop/reorder', { ids }),
  addWidget: (desktopId: string, data: {
    widget_type: string
    grid_x?: number
    grid_y?: number
    grid_w?: number
    grid_h?: number
    config_json?: Record<string, unknown>
  }) => api.post(`/desktop/${desktopId}/widgets`, data),
  updateWidget: (desktopId: string, widgetId: string, data: {
    grid_x?: number
    grid_y?: number
    grid_w?: number
    grid_h?: number
    config_json?: Record<string, unknown>
  }) => api.patch(`/desktop/${desktopId}/widgets/${widgetId}`, data),
  deleteWidget: (desktopId: string, widgetId: string) =>
    api.delete(`/desktop/${desktopId}/widgets/${widgetId}`),
}

export const calendarApi = {
  listEvents: (sessionId: string, fromDate?: string, toDate?: string) =>
    api.get(`/calendar/session/${sessionId}/events`, { params: { from_date: fromDate, to_date: toDate } }),
  createEvent: (sessionId: string, data: { title: string; description?: string; event_date: string; event_time?: string; color?: string }) =>
    api.post(`/calendar/session/${sessionId}/events`, data),
  updateEvent: (sessionId: string, eventId: string, data: { title?: string; description?: string; event_date?: string; event_time?: string | null; color?: string }) =>
    api.patch(`/calendar/session/${sessionId}/events/${eventId}`, data),
  deleteEvent: (sessionId: string, eventId: string) =>
    api.delete(`/calendar/session/${sessionId}/events/${eventId}`),
  // Shared calendar (navbar): events shared with classes, sessions and co-teachers.
  listShared: (start: string, end: string, sessionId?: string) =>
    api.get<SharedCalendarEvent[]>('/calendar/events', { params: { start, end, session_id: sessionId || undefined } }),
  shareTargets: () => api.get<CalendarShareTargets>('/calendar/share-targets'),
  createShared: (data: SharedCalendarEventInput) => api.post<SharedCalendarEvent>('/calendar/events', data),
  updateShared: (eventId: string, data: Partial<SharedCalendarEventInput>, scope: CalendarScope = 'one') =>
    api.patch<SharedCalendarEvent>(`/calendar/events/${eventId}`, data, { params: { scope } }),
  deleteShared: (eventId: string, scope: CalendarScope = 'one') => api.delete(`/calendar/events/${eventId}`, { params: { scope } }),
  /** Agentic calendar edits from the teacher chat (create/move/delete, recurrences, free slots, dates from documents). */
  agent: (prompt: string, opts: { conversationId?: string | null; sessionId?: string | null; files?: File[]; signal?: AbortSignal } = {}) => {
    const form = new FormData()
    form.append('prompt', prompt)
    if (opts.conversationId) form.append('conversation_id', opts.conversationId)
    if (opts.sessionId) form.append('session_id', opts.sessionId)
    ;(opts.files || []).forEach((file) => form.append('files', file))
    return api.post<CalendarAgentResponse>('/calendar/agent', form, { timeout: 240000, signal: opts.signal })
  },
}

export type CalendarScope = 'one' | 'following' | 'all'

export interface CalendarRecurrence {
  freq: 'daily' | 'weekly' | 'monthly'
  interval: number
  until?: string | null
  count?: number | null
  weekdays?: number[]
}

export interface CalendarAgentState {
  created: number
  updated: number
  deleted: number
  errors: number
  focus_date: string | null
  event_ids: string[]
}

export interface CalendarAgentResponse {
  content: string
  calendar: CalendarAgentState
  user_message?: { id: string; content: string; created_at: string }
  assistant_message?: { id: string; content: string; created_at: string; calendar: CalendarAgentState }
}

export type CalendarTargetType = 'class' | 'session' | 'teacher'

export interface SharedCalendarEvent {
  id: string
  source: 'event' | 'session'
  title: string
  description?: string | null
  starts_at: string
  ends_at?: string | null
  all_day: boolean
  color: string
  owner_teacher_id?: string | null
  owner_name?: string | null
  can_edit: boolean
  series_id?: string | null
  recurrence?: CalendarRecurrence | null
  created_at?: string | null
  updated_at?: string | null
  targets: { target_type: CalendarTargetType; target_id: string; label: string }[]
  voice_call?: { id: string; code: string; title: string; join_path: string; link_enabled: boolean; live: boolean } | null
}

export interface SharedCalendarEventInput {
  title: string
  description?: string | null
  starts_at: string
  ends_at?: string | null
  all_day: boolean
  color: string
  targets: { target_type: CalendarTargetType; target_id: string }[]
  recurrence?: CalendarRecurrence | null
  /** Link an existing call of yours (null detaches on update) or create a new one with `with_voice_call`. */
  voice_call_id?: string | null
  with_voice_call?: boolean
}

export interface CalendarShareTargets {
  classes: { id: string; name: string }[]
  sessions: { id: string; name: string; class_id: string; class_name?: string | null; status?: string }[]
  teachers: { id: string; name: string; email?: string }[]
}

export const liveInteractionApi = {
  // Teacher
  /** One session's activities, or every activity of the teacher (all classes and sessions) when omitted. */
  list: (sessionId?: string | null) =>
    api.get('/teacher/live-interactions', { params: sessionId ? { session_id: sessionId } : undefined }),
  create: (data: { session_id: string; title: string; slides_json: object[] }) =>
    api.post('/teacher/live-interactions', data),
  createFromTeacherbot: (data: {
    session_id: string
    teacherbot_id: string
    preview_only?: boolean
    title?: string
    narrative_intro?: string
    mission?: string
    challenges?: object[]
    num_steps?: number
    instructions?: string
    avoid_statements?: string[]
  }) =>
    api.post('/teacher/live-interactions/from-teacherbot', data),
  get: (id: string) =>
    api.get(`/teacher/live-interactions/${id}`),
  update: (id: string, data: { title?: string; slides_json?: object[]; narrative_intro?: string; mission?: string; challenges?: object[] }) =>
    api.put(`/teacher/live-interactions/${id}`, data),
  regenerateEscape: (id: string, data: { num_steps?: number; instructions?: string; avoid_current?: boolean }) =>
    api.post(`/teacher/live-interactions/${id}/regenerate-escape`, data),
  duplicate: (id: string, data: { target_session_id: string; title?: string }) =>
    api.post(`/teacher/live-interactions/${id}/duplicate`, data),
  delete: (id: string) =>
    api.delete(`/teacher/live-interactions/${id}`),
  /** Opens a new run of the module, in the given class session (default: where it last ran). */
  start: (id: string, sessionId?: string | null) =>
    api.post(`/teacher/live-interactions/${id}/start`, sessionId ? { session_id: sessionId } : undefined),
  /** Every run (class session) of the module, newest first. */
  runs: (id: string) =>
    api.get(`/teacher/live-interactions/${id}/runs`),
  next: (id: string) =>
    api.post(`/teacher/live-interactions/${id}/next`),
  end: (id: string) =>
    api.post(`/teacher/live-interactions/${id}/end`),
  results: (id: string, runId?: string | null) =>
    api.get(`/teacher/live-interactions/${id}/results`, { params: runId ? { run_id: runId } : undefined }),
  reportPdf: (id: string, runId?: string | null) =>
    api.get(`/teacher/live-interactions/${id}/report.pdf`, { responseType: 'blob', params: runId ? { run_id: runId } : undefined }),
  enablePublicLink: (id: string) =>
    api.post(`/teacher/live-interactions/${id}/public-link`),
  disablePublicLink: (id: string) =>
    api.delete(`/teacher/live-interactions/${id}/public-link`),
  assistSlide: (data: { slide_type: string; draft_text: string; session_id: string; other_slides?: object[]; reference_text?: string }) =>
    api.post('/teacher/live-interactions/assist-slide', data),
  assistStructure: (data: { session_id: string; topic: string; num_slides?: number; reference_text?: string; previous_slides?: object[] }) =>
    api.post('/teacher/live-interactions/assist-structure', data),
  extractReference: (sessionId: string, file: File) => {
    const fd = new FormData()
    fd.append('session_id', sessionId)
    fd.append('file', file)
    return api.post('/teacher/live-interactions/extract-reference', fd, { headers: { 'Content-Type': 'multipart/form-data' }, timeout: 180000 })
  },
  // Student
  currentStudent: (interactionId?: string) =>
    api.get('/student/live-interaction/current', { params: interactionId ? { interaction_id: interactionId } : undefined }),
  submitAnswer: (data: { live_interaction_id: string; slide_index: number; response: object }) =>
    api.post('/student/live-interaction/answer', data),
  escapeSummary: (interactionId: string) =>
    api.get('/student/live-interaction/escape-summary', { params: { interaction_id: interactionId } }),
  submitEscapeAnswer: (data: { live_interaction_id: string; value: string }) =>
    api.post('/student/live-interaction/escape-answer', data),
  getPublicInfo: (token: string) =>
    api.get(`/public/live/${token}`),
  joinPublic: (token: string, nickname: string) =>
    api.post(`/public/live/${token}/join`, { nickname }),
}

export const desktopAgentApi = {
  chat: (body: {
    message: string
    context: {
      desktop_id: string
      wallpaper_key: string
      widgets: Array<{
        id: string; widget_type: string; config_json: Record<string, unknown>
        grid_x: number; grid_y: number; grid_w: number; grid_h: number
      }>
      calendar_events?: Array<{
        id: string; title: string; event_date: string; event_time?: string
        description?: string; color: string
      }>
      session?: { id?: string; name?: string; class_name?: string } | null
      user_name: string
      user_role: 'teacher' | 'student'
    }
  }) => api.post('/desktop/agent', body),
}

type MeshyTaskResult = {
  id: string
  status: 'PENDING' | 'IN_PROGRESS' | 'SUCCEEDED' | 'FAILED' | 'EXPIRED'
  progress: number
  model_urls?: { glb?: string; fbx?: string; obj?: string; stl?: string; usdz?: string; '3mf'?: string }
  thumbnail_url?: string
  error?: { message?: string }
}

export type BackgroundJobStatus = 'running' | 'succeeded' | 'failed' | 'cancelled' | 'interrupted'

export type BackgroundJob = {
  id: string
  kind: string
  title: string
  description?: string | null
  route?: string | null
  resource_id?: string | null
  status: BackgroundJobStatus
  progress?: number | null
  progress_display?: number | null
  progress_label?: string | null
  error?: string | null
  result?: Record<string, any> | null
  live: boolean
  created_at: string
  updated_at?: string | null
  finished_at?: string | null
  seen_at?: string | null
}

export interface PaintingStroke {
  start: number
  duration: number
  color: number
  angle: number
  reverse: boolean
}

export type CompanionScene =
  | { version: 1; kind: 'juggle'; frames: number[][] }
  | { version: 1; kind: 'paint'; strokes: PaintingStroke[] }

export const companionScenesApi = {
  resolve: (text: string, avatarActive: boolean, signal: AbortSignal) =>
    api.post<
      | { status: 'unmatched' | 'inactive' }
      | { status: 'ready'; scene: CompanionScene }
      | { status: 'working'; job_id: string; kind: CompanionScene['kind']; started?: boolean }
    >('/avatar-scenes/resolve', { text: text.slice(0, 1500), avatar_active: avatarActive }, { signal }),
}

export const jobsApi = {
  list: (params?: { kind?: string; resource_id?: string; active?: boolean }) =>
    api.get<BackgroundJob[]>('/jobs', { params }),
  get: (id: string) => api.get<BackgroundJob>(`/jobs/${id}`),
  cancel: (id: string) => api.post<{ cancelled: boolean }>(`/jobs/${id}/cancel`),
  markSeen: (ids: string[]) => api.post('/jobs/seen', { ids }),
  streamUrl: (id: string) => `/api/v1/jobs/${id}/stream`,
}

export type MeshyAiModel = 'meshy-6-lite' | 'meshy-6' | 'meshy-7.1' | 'latest'

export interface MeshyGenerationOptions {
  ai_model: MeshyAiModel
  model_type: 'standard' | 'smart-topology'
  geometry_resolution: 'standard' | '2k' | '4k'
  should_texture: boolean
  enable_pbr: boolean
  texture_resolution: '2k' | '4k' | '8k'
  should_remesh: boolean
  topology: 'triangle' | 'quad'
  target_polycount: number
  pose_mode: '' | 'a-pose' | 't-pose'
  image_enhancement: boolean
  auto_size: boolean
  alpha_thumbnail: boolean
  target_formats: Array<'glb' | 'obj' | 'fbx' | 'stl' | 'usdz' | '3mf'>
}

export interface MeshyGenerateRequest {
  prompt?: string
  image_data?: string
  image_mime?: string
  as_avatar?: boolean
  options: MeshyGenerationOptions
}

export interface MeshyModelAvatar {
  available: boolean
  model_id?: string | null
  clips?: string[]
  job?: BackgroundJob | null
  remesh_job?: BackgroundJob | null
  avatar_error?: string | null
}

export const meshyApi = {
  generate3D: (body: MeshyGenerateRequest) =>
    api.post<{ task_id: string; job_id?: string; task_type: 'text' | 'image'; ai_model: string; meshy_credits: number }>('/meshy/generate-3d', body),
  modelAvatar: (taskId: string) => api.get<MeshyModelAvatar>(`/meshy/models/${encodeURIComponent(taskId)}/avatar`),
  animateModel: (taskId: string) => api.post<{ job_id: string | null }>(`/meshy/models/${encodeURIComponent(taskId)}/animate`),
  remeshModel: (taskId: string, targetPolycount: number) =>
    api.post<{ job_id: string }>(`/meshy/models/${encodeURIComponent(taskId)}/remesh`, { target_polycount: targetPolycount }),
  startTextTo3D: (prompt: string, negative_prompt?: string) =>
    api.post<{ task_id: string; job_id?: string }>('/meshy/text-to-3d', { prompt, negative_prompt }),
  shareToChat: (data: { session_id: string; label: string; thumbnail_url?: string; glb_url?: string }) =>
    api.post<{ message_id: string }>('/meshy/share-to-chat', data, { timeout: 120000 }),
  getTextTo3DStatus: (taskId: string) =>
    api.get<MeshyTaskResult>(`/meshy/text-to-3d/${taskId}`),
  startImageTo3D: (
    image_data: string,
    image_mime: string = 'image/jpeg',
    enable_pbr: boolean = true,
    topology: string = 'quad',
    target_polycount: number = 30000,
  ) =>
    api.post<{ task_id: string; job_id?: string }>('/meshy/image-to-3d', { image_data, image_mime, enable_pbr, topology, target_polycount }),
  getImageTo3DStatus: (taskId: string) =>
    api.get<MeshyTaskResult>(`/meshy/image-to-3d/${taskId}`),
  generateImage: (prompt: string, size?: string, quality?: string, style?: string) =>
    api.post<{ image_data: string; image_mime: string; revised_prompt: string }>('/meshy/text-to-image', { prompt, size, quality, style }),
  proxyAssetUrl: (url: string) =>
    `/api/v1/meshy/proxy-asset?url=${encodeURIComponent(url)}`,
}

// ── 3D Lab solid modeler ────────────────────────────────────────────────────

export interface SolidModelSummary {
  id: string
  name: string
  thumbnail: string | null
  object_count: number
  shared_class_ids: string[]
  public_enabled: boolean
  public_token: string | null
  created_at: string
  updated_at: string
}

export interface SolidModelReadonly {
  id: string
  name: string
  scene: unknown[]
  author: string
  updated_at: string
  /** GLB snapshot matching the saved scene (public link only), for Scene Viewer / Quick Look. */
  ar_glb_url?: string | null
}

export const solidModelerApi = {
  list: () => api.get<SolidModelSummary[]>('/solid-modeler/models'),
  get: (id: string) => api.get<SolidModelSummary & { scene: unknown[] }>(`/solid-modeler/models/${id}`),
  create: (data: { name?: string; scene?: unknown[]; thumbnail?: string | null }) =>
    api.post<SolidModelSummary & { scene: unknown[] }>('/solid-modeler/models', data),
  update: (id: string, data: { name?: string; scene?: unknown[]; thumbnail?: string | null }) =>
    api.put<SolidModelSummary>(`/solid-modeler/models/${id}`, data),
  remove: (id: string) => api.delete(`/solid-modeler/models/${id}`),
  classes: () => api.get<{ id: string; name: string; school_grade: string | null }[]>('/solid-modeler/classes'),
  share: (id: string, data: { class_ids?: string[]; public_enabled?: boolean; regenerate_token?: boolean }) =>
    api.put<SolidModelSummary>(`/solid-modeler/models/${id}/share`, data),
  uploadAr: (id: string, glb: Blob) =>
    api.put<{ ar_ready: boolean; bytes: number }>(`/solid-modeler/models/${id}/ar`, glb, { headers: { 'Content-Type': 'model/gltf-binary' } }),
  getPublic: (token: string) => api.get<SolidModelReadonly>(`/solid-modeler/public/${token}`),
  studentList: () => api.get<{ id: string; name: string; thumbnail: string | null; object_count: number; updated_at: string }[]>('/solid-modeler/student/models'),
  studentGet: (id: string) => api.get<SolidModelReadonly>(`/solid-modeler/student/models/${id}`),
}

export const teacherMemoryApi = {
  get: () => api.get('/teacher-memory'),
  setEnabled: (enabled: boolean) => api.put('/teacher-memory/settings', { enabled }),
  add: (text: string) => api.post('/teacher-memory', { text, kind: 'preference' }),
  update: (id: string, data: { text?: string; pinned?: boolean }) => api.patch(`/teacher-memory/${id}`, data),
  remove: (id: string) => api.delete(`/teacher-memory/${id}`),
  clear: () => api.delete('/teacher-memory'),
}

export interface MLLabProjectSummary {
  id: string; has_model?: boolean; name: string; engine: string; class_count: number; sample_count: number; accuracy: number | null
  classes: Array<{ id: string; name: string; color: string; count: number; thumbs: string[] }>
  created_at: string; updated_at: string
}
export interface MLLabProjectPayload {
  name: string; engine: string; accuracy: number | null
  summary: MLLabProjectSummary['classes']; data: Record<string, unknown>; session_id?: string | null
}
export const mlLabApi = {
  list: () => api.get<{ projects: MLLabProjectSummary[] }>('/ml-lab/projects'),
  get: (id: string) => api.get<MLLabProjectSummary & { data: Record<string, any> }>(`/ml-lab/projects/${id}`),
  create: (payload: MLLabProjectPayload) => api.post<MLLabProjectSummary>('/ml-lab/projects', payload, { timeout: 60000 }),
  update: (id: string, payload: MLLabProjectPayload) => api.put<MLLabProjectSummary>(`/ml-lab/projects/${id}`, payload, { timeout: 60000 }),
  duplicate: (id: string) => api.post<MLLabProjectSummary>(`/ml-lab/projects/${id}/duplicate`),
  runtimeModel: (id: string) => api.get(`/ml-lab/models/${id}`),
  remove: (id: string) => api.delete(`/ml-lab/projects/${id}`),
}

// ── Anonimizzazione allegati (anteprima copia anonimizzata) ──────────────
export interface AnonymizePreview {
  filename: string
  kind: 'image' | 'document'
  supported: boolean
  had_pii: boolean
  counts: Record<string, number>
  labels: Record<string, string>
  text: string
  truncated: boolean
  ner_available?: boolean
  note: string | null
}

export const privacyApi = {
  anonymizePreview: (file: File) => {
    const formData = new FormData()
    formData.append('file', file)
    return api.post<AnonymizePreview>('/privacy/anonymize-preview', formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
    })
  },
}

export interface LicenseChange {
  mode: 'date' | 'extend' | 'renew' | 'none'
  expires_on?: string // YYYY-MM-DD, inclusive
  months?: number
  auto_renew?: boolean
}
export const licenseApi = { me: () => api.get<{ state: 'none' | 'active' | 'expiring' | 'expired'; expires_at: string | null; auto_renew: boolean; source: 'user' | 'school' | null }>('/license/me') }
