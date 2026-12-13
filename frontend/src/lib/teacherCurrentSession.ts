/** The session the teacher is working in (navbar selector), persisted by TeacherDashboard. Default target of every «Pubblica». */
export interface TeacherCurrentSession {
  id: string
  name: string
  className: string
}

export function readTeacherCurrentSession(): TeacherCurrentSession | null {
  try {
    const stored = JSON.parse(localStorage.getItem('teacher_selected_session') || 'null')
    return stored?.id ? { id: String(stored.id), name: String(stored.name || ''), className: String(stored.className || '') } : null
  } catch {
    return null
  }
}
