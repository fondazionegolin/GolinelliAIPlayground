/**
 * Content kinds (owner request 2026-12-01): every surface that lists content colours it by kind, the same way:
 * documents blue, presentations violet, quizzes orange, tables green, Vibe Lab pink (notebooks teal, exercises amber, other grey).
 * Colours live in foundation.css as --ds-kind-<kind>, -ink and -soft (light and dark).
 */
export type ContentKind = 'document' | 'presentation' | 'quiz' | 'sheet' | 'vibe' | 'notebook' | 'exercise' | 'other'

export const CONTENT_KIND_LABEL: Record<ContentKind, string> = {
  document: 'Documento',
  presentation: 'Presentazione',
  quiz: 'Quiz',
  sheet: 'Tabella',
  vibe: 'Vibe Lab',
  notebook: 'Notebook',
  exercise: 'Esercizio',
  other: 'Attività',
}

/** Maps task types, document types and module names onto a kind. */
export function contentKindOf(type: string | null | undefined): ContentKind {
  const value = (type || '').toLowerCase()
  if (['quiz', 'test'].includes(value)) return 'quiz'
  if (['exercise', 'esercizio'].includes(value)) return 'exercise'
  if (['presentation', 'presentation_v2', 'student_presentation', 'slides', 'presentazione'].includes(value)) return 'presentation'
  if (['sheet', 'spreadsheet', 'student_sheet', 'table', 'csv', 'xlsx', 'dataflow'].includes(value)) return 'sheet'
  if (['vibe', 'coding', 'vibe_lab', 'app'].includes(value)) return 'vibe'
  // Task type «project» is a Notebook assignment (p5.js, micro:bit, Python).
  if (['project', 'notebook', 'p5js', 'microbit', 'python'].includes(value)) return 'notebook'
  if (['lesson', 'reading', 'document', 'document_v1', 'student_document', 'doc', 'documento', 'discussion', 'writing', 'tema'].includes(value)) return 'document'
  return 'other'
}

export const kindColor = (kind: ContentKind) => `var(--ds-kind-${kind})`
export const kindInk = (kind: ContentKind) => `var(--ds-kind-${kind}-ink)`
export const kindSoft = (kind: ContentKind) => `var(--ds-kind-${kind}-soft)`

export type StatusTone = 'done' | 'progress' | 'attention' | 'late' | 'idle'
