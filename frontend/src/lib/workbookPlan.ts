import api from '@/lib/api'
import { tl } from '@/i18n/tl'
import { KIND_COLOR_HEX, KIND_LABEL, type CheckKind } from '@/lib/checkExercise'

/**
 * Guided «Eserciziario» (Documenti): the teacher sets the brief, the AI proposes the chapters (lesson points + planned
 * exercises), the teacher edits them, then the document generator writes exactly that plan. Backend: `workbook_plan.py`.
 */
export type PlanKind = CheckKind | 'python' | 'javascript'

export interface WorkbookBrief {
  topic: string
  audience: string
  /** 0 = the AI decides (3-6). */
  chapters: number
  /** Per chapter, the final «Verifica delle competenze» excluded. */
  exercises: number
  /** Empty = the AI picks the kinds. */
  kinds: PlanKind[]
  lesson: 'breve' | 'completa'
  /** AI illustrations in the chapters (billed per image). Maps need no option: they are drawn from data. */
  images: boolean
  source_text: string
}

export interface PlanExercise { id: string; kind: PlanKind; task: string }
export interface PlanChapter { id: string; title: string; lesson: string[]; exercises: PlanExercise[]; check: boolean }
export interface WorkbookPlan { title: string; subtitle: string; chapters: PlanChapter[] }

export const EMPTY_WORKBOOK_BRIEF: WorkbookBrief = {
  topic: '', audience: '', chapters: 4, exercises: 4, kinds: [], lesson: 'completa', images: false, source_text: '',
}

export const PLAN_KINDS: PlanKind[] = ['answer', 'choice', 'order', 'graph', 'geometry', 'map', 'cloze', 'crossword', 'hangman', 'chess', 'sudoku', 'python', 'javascript']

export const planKindLabel = (kind: PlanKind) => (kind === 'python' ? 'Python' : kind === 'javascript' ? 'JavaScript' : KIND_LABEL[kind])
export const planKindColor = (kind: PlanKind) => (kind === 'python' ? '#0f766e' : kind === 'javascript' ? '#a16207' : KIND_COLOR_HEX[kind])

export const newPlanId = () => Math.random().toString(36).slice(2, 12)

export function emptyChapter(): PlanChapter {
  return { id: newPlanId(), title: tl("Nuovo capitolo"), lesson: [], exercises: [{ id: newPlanId(), kind: 'answer', task: '' }], check: true }
}

export function planExerciseCount(plan: WorkbookPlan) {
  return plan.chapters.reduce((total, chapter) => total + chapter.exercises.length + (chapter.check ? 2 : 0), 0)
}

/** Planned exercises without a task, or chapters without a title: the studio asks to fill them before writing. */
export function planProblems(plan: WorkbookPlan): string[] {
  const problems: string[] = []
  plan.chapters.forEach((chapter, index) => {
    if (!chapter.title.trim()) problems.push(tl("Capitolo {0} senza titolo", index + 1))
    if (!chapter.exercises.length && !chapter.check) problems.push(tl("Capitolo {0} senza esercizi", index + 1))
    if (chapter.exercises.some(exercise => !exercise.task.trim())) problems.push(tl("Capitolo {0}: un esercizio senza consegna", index + 1))
  })
  return problems
}

export const workbookPlanApi = {
  propose: (data: { brief: WorkbookBrief; mode: 'create' | 'revise' | 'chapter'; plan?: WorkbookPlan; instruction?: string; chapter?: number }, signal?: AbortSignal) =>
    api.post<{ plan: WorkbookPlan }>('/llm/documents/workbook-plan', data, { signal, timeout: 180000 }),
}
