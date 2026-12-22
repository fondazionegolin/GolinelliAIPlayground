import { useEffect, useMemo, useState } from 'react'
import { currentCollaboratorId, type Collaborator } from '@/lib/collaborators'
import { useAuthStore } from '@/stores/auth'
import { acquireSocket, releaseSocket } from './useSocket'

export type PresenceKind = 'board' | 'document' | 'model3d'

/** Who has this shared resource open right now (live socket, access-checked server side). `others` excludes me. */
export function useResourcePresence(
  kind: PresenceKind,
  id: string | null | undefined,
  role: 'teacher' | 'student',
  onBoardUpdated?: (id: string, settingsChanged: boolean) => void,
) {
  const [viewers, setViewers] = useState<Collaborator[]>([])
  const accessToken = useAuthStore((state) => state.accessToken)
  const token = role === 'student' ? localStorage.getItem('student_token') : accessToken
  const me = useMemo(() => currentCollaboratorId(role), [role])

  useEffect(() => {
    setViewers([])
    if (!token || !id) return
    const socket = acquireSocket(token)
    let active = true
    let joined: boolean | undefined
    const toCollaborator = (u: any): Collaborator => ({
      id: String(u.id),
      name: String(u.name || (u.role === 'teacher' ? 'Docente' : 'Studente')),
      role: u.role === 'teacher' ? 'teacher' : 'student',
      avatarUrl: u.avatar_url || undefined,
    })
    const apply = (list: any[]) => setViewers((list || []).map(toCollaborator))
    const here = () => socket.emit('resource_presence', { kind, id, state: 'here' }, (response: { success?: boolean; viewers?: any[] }) => {
      if (!active) return
      const wasJoined = joined
      joined = Boolean(response?.success)
      apply(response?.viewers || [])
      if (wasJoined !== joined) onBoardUpdated?.(id, true)
    })
    const onConnect = () => { joined = undefined; here() }
    const onPresence = (data: any) => { if (data?.kind === kind && String(data?.id) === String(id)) apply(data.viewers) }
    const onUpdated = (data: { board_id: string; settings_changed?: boolean }) => {
      if (data.board_id === id) onBoardUpdated?.(id, Boolean(data.settings_changed))
    }
    const heartbeat = window.setInterval(() => { if (socket.connected) here() }, 20000)
    socket.on('connect', onConnect)
    socket.on('resource_presence', onPresence)
    if (onBoardUpdated) socket.on('board_updated', onUpdated)
    if (socket.connected) onConnect()
    return () => {
      active = false
      window.clearInterval(heartbeat)
      if (socket.connected) socket.emit('resource_presence', { kind, id, state: 'left' })
      socket.off('connect', onConnect)
      socket.off('resource_presence', onPresence)
      if (onBoardUpdated) socket.off('board_updated', onUpdated)
      releaseSocket(token, socket)
    }
  }, [token, kind, id, onBoardUpdated])

  const others = useMemo(() => viewers.filter((viewer) => viewer.id !== me), [viewers, me])
  return { viewers, others, me }
}
