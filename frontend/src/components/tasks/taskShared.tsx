import { useEffect, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { teacherApi } from '@/lib/api'
import { Button, Textarea } from '@/design'
import { useToast } from '@/components/ui/use-toast'
import { TrackedCorrectionText } from '@/components/tasks/TrackedCorrectionText'
import { tl } from '@/i18n/tl'

export interface TaskData {
  id: string
  title: string
  description: string | null
  task_type: string
  status: string
  due_at: string | null
  points: string | null
  content_json?: string | null
  created_at: string
  submission_count?: number
  submission_scores?: Array<{ student_id: string; score: string }>
  score_summary?: {
    kind: 'quiz' | 'completion'
    average_percent?: number | null
    scored_count?: number
    completed_count?: number
    submission_count: number
  }
}

export interface SubmissionData {
  id: string
  student_id: string
  student_nickname: string
  content: string | null
  content_json?: string | null
  submitted_at: string
  score: string | null
  score_percent?: number | null
  result_kind?: 'quiz' | 'completion'
  correction?: ExerciseCorrection | null
}

export interface ExerciseCorrection {
  kind: 'exercise_inline'
  status: 'pending' | 'read'
  original_content: string
  suggested_content: string
  teacher_name?: string
  updated_at: string
  read_at?: string | null
}

export type FormativeFlagType = 'incomplete' | 'misconception' | 'off_topic' | 'similar_answer' | 'strong_reasoning'

export interface FormativeFlag {
  type: FormativeFlagType
  title: string
  reason: string
  evidence: string
  confidence: number
}

export interface TaskAnalysisData {
  headline?: string
  overview: {
    summary: string
    completion_summary: string
    strengths: string[]
    gaps: string[]
    suggestions: string[]
  }
  student_flags: Array<{
    student_id: string
    student_nickname: string
    flags: FormativeFlag[]
  }>
  submission_count: number
  total_students: number
  generated_at?: string
}

export const FORMATIVE_FLAG_LABEL: Record<FormativeFlagType, string> = {
  incomplete: tl("Risposta incompleta"),
  misconception: tl("Possibile fraintendimento"),
  off_topic: tl("Possibile fuori tema"),
  similar_answer: tl("Risposte molto simili"),
  strong_reasoning: tl("Ragionamento solido"),
}

export function parseTaskContent(raw?: string | null): Record<string, any> | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

/** Plain text of a non-quiz submission (exercise, free answer, structured text). */
export function submissionText(submission: Pick<SubmissionData, 'content' | 'content_json'>): string {
  const structured = parseTaskContent(submission.content_json)
  const text = structured?.text || structured?.content || structured?.description
  if (typeof text === 'string' && text.trim()) return text
  return submission.content?.trim() || ''
}

/** Inline correction of an exercise answer: the student sees the changes highlighted and confirms «Ho letto». */
export function ExerciseCorrectionPanel({ submission, taskId, sessionId }: { submission: SubmissionData; taskId: string; sessionId: string }) {
  const queryClient = useQueryClient()
  const { toast } = useToast()
  const correction = submission.correction?.kind === 'exercise_inline' ? submission.correction : null
  const original = correction?.original_content ?? submission.content ?? ''
  const [editing, setEditing] = useState(false)
  const [corrected, setCorrected] = useState(correction?.suggested_content ?? original)

  useEffect(() => {
    if (!editing) setCorrected(correction?.suggested_content ?? original)
  }, [correction?.suggested_content, original, editing])

  const save = useMutation({
    mutationFn: () => teacherApi.correctExerciseSubmission(sessionId, taskId, submission.id, corrected),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['task-submissions', sessionId, taskId] })
      setEditing(false)
      toast({ title: tl("Correzione inviata allo studente") })
    },
    onError: (error: any) => toast({
      title: error?.response?.status === 409 ? tl("Nessuna modifica da inviare") : tl("Impossibile salvare la correzione"),
      variant: 'destructive',
    }),
  })

  if (!editing && !correction) {
    return (
      <div className="flex justify-end">
        <Button size="sm" tone="neutral" surface="soft" onClick={() => setEditing(true)} disabled={!original.trim()}>{tl("Correggi in linea")}</Button>
      </div>
    )
  }

  return (
    <div className="space-y-3 rounded-[var(--control-radius)] bg-[var(--surface-muted)] p-3">
      <div className="flex items-center justify-between gap-3 text-xs">
        <span className="font-semibold text-[var(--text-primary)]">{tl("Correzione in linea")}</span>
        {correction && (
          <span className="text-[var(--text-secondary)]">
            {correction.status === 'read' ? tl("Letta dallo studente") : tl("Inviata, non ancora letta")}
          </span>
        )}
      </div>
      {editing ? (
        <>
          <Textarea value={corrected} onChange={event => setCorrected(event.target.value)} className="min-h-[140px]" aria-label={tl("Correzione della risposta di {0}", submission.student_nickname)} />
          <TrackedCorrectionText original={original} corrected={corrected} />
          <div className="flex justify-end gap-2">
            <Button size="sm" tone="neutral" surface="ghost" onClick={() => { setCorrected(correction?.suggested_content ?? original); setEditing(false) }}>{tl("Annulla")}</Button>
            <Button size="sm" tone="accent" surface="solid" onClick={() => save.mutate()}
              disabled={save.isPending || !corrected.trim() || corrected.trim() === original.trim()}>
              {save.isPending ? tl("Invio…") : tl("Invia correzione")}
            </Button>
          </div>
        </>
      ) : correction && (
        <>
          <TrackedCorrectionText original={original} corrected={correction.suggested_content} />
          <div className="flex justify-end">
            <Button size="sm" tone="neutral" surface="ghost" onClick={() => setEditing(true)}>{tl("Modifica correzione")}</Button>
          </div>
        </>
      )}
    </div>
  )
}

export function toDateTimeLocalValue(value: string | null): string {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (part: number) => String(part).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}
