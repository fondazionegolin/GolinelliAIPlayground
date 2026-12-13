import type { ChatMessage } from '@/components/ChatSidebar'

const DOCUMENT_TASK_TYPES = new Set(['lesson', 'presentation', 'presentation_v2', 'document_v1', 'document'])

function notificationData(notification: Pick<ChatMessage, 'notification_data'>): Record<string, any> {
  const raw = notification.notification_data as unknown
  if (typeof raw === 'string') {
    try { return JSON.parse(raw) || {} } catch { return {} }
  }
  return (raw as Record<string, any>) || {}
}

/** Where a class-chat notice leads a teacher: every notice opens the section it talks about. */
export function teacherNotificationTarget(notification: Pick<ChatMessage, 'notification_type' | 'notification_data'>, sessionId: string): string | null {
  const data = notificationData(notification)
  const type = String(data.task_type || notification.notification_type || '').toLowerCase()
  if (notification.notification_type === 'teacherbot_published') return '/teacher/teacherbots'
  const taskId = typeof data.task_id === 'string' ? data.task_id : ''
  if (taskId && DOCUMENT_TASK_TYPES.has(type)) return `/teacher/documents?open=${encodeURIComponent(taskId)}`
  if (taskId) return `/teacher/sessions/${sessionId}?tab=tasks&taskId=${encodeURIComponent(taskId)}`
  if (data.document_id || type === 'document') return `/teacher/sessions/${sessionId}?tab=documents`
  return null
}
