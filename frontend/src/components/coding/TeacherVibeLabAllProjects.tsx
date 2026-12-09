import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useVibeLibraryActions } from '@/components/coding/useVibeLibraryActions'
import VibeLabLibrary, { type LibraryProject } from '@/components/coding/VibeLabLibrary'
import { codingApi } from '@/lib/api'

/**
 * Vibe Lab for a teacher with no current session: the library of every project they made, in all classes and
 * sessions. Opening one makes its session current, then the full editor opens on it.
 */
export default function TeacherVibeLabAllProjects({ onOpenInSession, onNeedSession }: {
  onOpenInSession: (sessionId: string, projectId: string) => void
  onNeedSession: () => void
}) {
  const [search, setSearch] = useState('')
  const queryClient = useQueryClient()
  const open = (project: LibraryProject) => { if (project.session_id) onOpenInSession(project.session_id, project.id) }
  const { actionsFor, dialogs } = useVibeLibraryActions({ isTeacher: true, onOpen: open, reload: () => void queryClient.invalidateQueries({ queryKey: ['coding-projects', 'mine'] }) })
  const { data: projects = [], isLoading } = useQuery<LibraryProject[]>({
    queryKey: ['coding-projects', 'mine'],
    queryFn: async () => (await codingApi.listProjects(undefined, 'mine')).data as LibraryProject[],
  })
  return (
    <>
      <VibeLabLibrary projects={projects} loading={isLoading} search={search} onSearch={setSearch} onOpen={open}
        onNew={onNeedSession} onTutorial={onNeedSession} scope="mine" onScopeChange={() => onNeedSession()} hasSession={false} actionsFor={actionsFor} />
      {dialogs}
    </>
  )
}
