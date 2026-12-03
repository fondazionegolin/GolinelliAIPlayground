import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { Editor } from '@tiptap/react'
import { studentApi } from '@/lib/api'
import { ChevronDown } from '@/components/icons'
import { countWords, readWritingTask, wordCountState, wordLimitLabel } from '@/lib/writingTask'
import { tl } from '@/i18n/tl'

interface StudentTask { id: string; title: string; description: string | null; task_type: string; content_json: string | null; due_at: string | null }

// On the inverse strip: neutral ink, amber near the maximum, red over it (tints tuned per theme in foundation.css).
const COUNT_TONE: Record<ReturnType<typeof wordCountState>, string> = {
  ok: 'var(--ds-inverse-muted)',
  under: 'var(--ds-inverse-muted)',
  near: 'var(--ds-inverse-warn)',
  over: 'var(--ds-inverse-danger)',
}

/**
 * The prompt of a «Tema» task, pinned under the editor toolbar (outside the scrolling sheet, so it never scrolls
 * away), in italics on the inverse strip: dark with white text in light mode, light with dark text in dark mode. When the prompt sets a word limit the live word count sits at its right.
 */
export default function WritingTaskBanner({ taskId, editor }: { taskId: string; editor: Editor | null }) {
  const { data: tasks } = useQuery<StudentTask[]>({
    queryKey: ['student-tasks'],
    queryFn: async () => (await studentApi.getTasks()).data,
    staleTime: 60000,
  })
  const task = tasks?.find(item => item.id === taskId)
  const [words, setWords] = useState(0)
  const [expanded, setExpanded] = useState(false)

  useEffect(() => {
    if (!editor) return
    const update = () => setWords(countWords(editor.getText({ blockSeparator: '\n' })))
    update()
    editor.on('update', update)
    return () => { editor.off('update', update) }
  }, [editor])

  if (!task) return null
  const { prompt, limit } = readWritingTask(task.content_json, task.description)
  if (!prompt) return null
  const state = limit ? wordCountState(words, limit) : null
  const long = prompt.length > 220

  return (
    <div className="flex shrink-0 items-start gap-5 bg-[var(--ds-inverse-bg)] px-6 py-4 text-[var(--ds-inverse-ink)] shadow-[var(--ds-shadow-1)]" role="note" aria-label={tl("Traccia del tema")}>
      <div className="min-w-0 flex-1">
        <p className="mb-1 text-xs font-semibold text-[var(--ds-inverse-muted)]">{tl("Traccia")} · {task.title}</p>
        <p className={`whitespace-pre-wrap text-base font-semibold italic leading-7 text-[var(--ds-inverse-ink)] ${long && !expanded ? 'line-clamp-2' : 'max-h-40 overflow-y-auto'}`}>{prompt}</p>
        {long && (
          <button type="button" onClick={() => setExpanded(value => !value)} className="mt-1 inline-flex items-center gap-1 text-xs font-semibold text-[var(--ds-inverse-muted)] hover:text-[var(--ds-inverse-ink)]">
            <ChevronDown className={`h-3.5 w-3.5 transition-transform ${expanded ? 'rotate-180' : ''}`} />
            {expanded ? tl("Riduci") : tl("Leggi tutta la traccia")}
          </button>
        )}
      </div>
      {limit && state && (
        <div className="shrink-0 text-right" aria-live="polite">
          <p className="text-xl font-semibold tabular-nums leading-7" style={{ color: state === 'ok' || state === 'under' ? 'var(--ds-inverse-ink)' : COUNT_TONE[state] }}>
            {words}{limit.max != null ? <span className="text-sm font-normal text-[var(--ds-inverse-muted)]"> / {limit.max}</span> : null}
          </p>
          <p className="text-xs font-semibold" style={{ color: COUNT_TONE[state] }}>
            {state === 'over' ? tl("oltre il limite di {0} parole", limit.max)
              : state === 'under' ? tl("parole · almeno {0}", limit.min)
              : wordLimitLabel(limit)}
          </p>
        </div>
      )}
    </div>
  )
}
