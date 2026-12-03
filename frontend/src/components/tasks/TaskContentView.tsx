import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import rehypeKatex from 'rehype-katex'
import 'katex/dist/katex.min.css'
import { InteractiveHtmlFrame } from '@/components/documents/InteractiveHtmlFrame'
import { markdownCodeComponents } from '@/components/CodeBlock'
import { Check, Lightbulb, X } from '@/components/icons'
import { tl } from '@/i18n/tl'
import { readWritingTask, wordLimitLabel } from '@/lib/writingTask'

/**
 * One way to show the content of a task (quiz, exercise, document), for the teacher and for the student's review.
 * Formatting rules: instructions as markdown with formulas; each question its own tile (number, kind, points, options);
 * the teacher sees the correct option, the expected answer and a separate answer key; a student review shows
 * their own answer next to the correct one.
 */

export interface ContentTask {
  task_type: string
  title: string
  description: string | null
  content_json?: string | null
}

export type ReviewAnswer = { selectedIndex?: number; text?: string; value?: number }

type Question = {
  question?: string
  text?: string
  type?: 'mcq' | 'open' | 'scale'
  options?: string[]
  correctIndex?: number
  sampleAnswer?: string
  explanation?: string
  min?: number
  max?: number
  minLabel?: string
  maxLabel?: string
}

export function parseContent(raw?: string | null): Record<string, any> | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

// Same headings the server strips for students (task_answer_key.split_answer_key): uppercase only.
const KEY_HEADING = /(?:^|[\s.—–-])((?:CHIAVE\s+DI\s+CORREZIONE|CHIAVE\s+DELLE\s+RISPOSTE|SOLUZIONI|RISPOSTE\s+CORRETTE|ANSWER\s+KEY)\b)/

export function splitAnswerKey(description: string | null | undefined): { text: string; key: string } {
  const value = (description || '').trim()
  const match = KEY_HEADING.exec(value)
  if (!match) return { text: value, key: '' }
  const start = match.index + match[0].indexOf(match[1])
  return { text: value.slice(0, start).replace(/[\s—–:-]+$/, '').trim(), key: value.slice(start).trim() }
}

/** «ISTRUZIONI — Rispondi… Per le domande…» in one line becomes readable paragraphs. */
function readable(text: string): string {
  return text
    .replace(/^([A-ZÀ-Ý][A-ZÀ-Ý\s]{3,40})\s+[—–-]\s+/, '**$1**\n\n')
    .replace(/(\S)\s+(\d{1,2})\.\s+(?=\S)/g, (all, before, n) => (Number(n) >= 1 ? `${before}\n\n${n}. ` : all))
}

/** «[2 punti] Testo» → { points: '2 punti', text: 'Testo' }. */
export function splitPoints(text: string): { points: string | null; text: string } {
  const match = /^\s*\[(\d+(?:[.,]\d+)?)\s*(punt[oi]|pt\.?|points?)\]\s*/i.exec(text)
  if (!match) return { points: null, text }
  const n = match[1]
  return { points: `${n} ${n === '1' ? tl("punto") : tl("punti")}`, text: text.slice(match[0].length) }
}

function Markdown({ children, className = '' }: { children: string; className?: string }) {
  return (
    <div className={`chat-markdown prose prose-sm max-w-none text-[var(--text-primary)] ${className}`}>
      <ReactMarkdown remarkPlugins={[remarkGfm, remarkMath]} rehypePlugins={[rehypeKatex]} components={markdownCodeComponents(false)}>
        {children}
      </ReactMarkdown>
    </div>
  )
}

const KIND_LABEL: Record<string, string> = { mcq: tl("Scelta multipla"), open: tl("Risposta aperta"), scale: tl("Scala") }
const letter = (index: number) => String.fromCharCode(65 + index)

export function TaskContentView({ task, audience, answers }: {
  task: ContentTask
  audience: 'teacher' | 'student'
  /** Student review: the answers they handed in, by question index. */
  answers?: Record<number, ReviewAnswer>
}) {
  const content = parseContent(task.content_json)
  const { text: instructions, key } = splitAnswerKey(task.description)
  const html = content && (content.htmlContent || content.html || (typeof content.content === 'string' && /<\/?[a-z][\s\S]*>/i.test(content.content) ? content.content : null))
  const questions: Question[] = Array.isArray(content?.questions) ? content!.questions : []
  const exerciseText = content?.instructions || content?.text || (typeof content?.description === 'string' ? content.description : '')
  const examples: string[] = Array.isArray(content?.examples) ? content!.examples.filter(Boolean) : []
  const slides: any[] = Array.isArray(content?.slides) ? content!.slides : []

  return (
    <div className="space-y-4">
      {instructions && (
        <section className="rounded-[var(--card-radius)] bg-[var(--ds-well-tile)] p-4">
          <p className="mb-2 text-xs font-semibold text-[var(--text-secondary)]">{tl("Istruzioni")}</p>
          <Markdown>{readable(instructions)}</Markdown>
        </section>
      )}

      {html && <InteractiveHtmlFrame srcDoc={html} title={task.title} className="h-[65dvh] min-h-80 w-full rounded-[var(--card-radius)] border-0 bg-white" />}

      {task.task_type === 'writing' ? (() => {
        const { prompt, limit } = readWritingTask(task.content_json, null)
        return (
          <section className="rounded-[var(--card-radius)] bg-[var(--ds-well-tile)] p-4">
            <p className="mb-2 text-xs font-semibold text-[var(--text-secondary)]">
              {tl("Traccia del tema")}{limit ? ` · ${wordLimitLabel(limit)}` : ''} · {tl("in Scrittura autenticata")}
            </p>
            <p className="whitespace-pre-wrap text-sm italic leading-6 text-[var(--text-primary)]">{prompt}</p>
          </section>
        )
      })() : exerciseText && !questions.length && (
        <section className="rounded-[var(--card-radius)] bg-[var(--ds-well-tile)] p-4">
          {content?.title && <p className="mb-2 text-sm font-semibold text-[var(--text-primary)]">{content.title}</p>}
          <Markdown>{String(exerciseText).replace(/\[([^\]]*)\]\(#blank-[^)]+\)/g, (_m, label) => `\`${label || '________'}\``)}</Markdown>
          {examples.length > 0 && (
            <div className="mt-3">
              <p className="mb-1 text-xs font-semibold text-[var(--text-secondary)]">{tl("Esempi")}</p>
              <ul className="list-disc space-y-1 pl-5 text-sm text-[var(--text-primary)]">{examples.map((example, index) => <li key={index}><Markdown>{example}</Markdown></li>)}</ul>
            </div>
          )}
          {content?.hint && (
            <p className="mt-3 flex items-start gap-2 text-sm text-[var(--text-secondary)]"><Lightbulb className="mt-0.5 h-4 w-4 shrink-0" />{content.hint}</p>
          )}
        </section>
      )}

      {questions.length > 0 && (
        <ol className="space-y-3">
          {questions.map((question, index) => (
            <QuestionTile key={index} index={index} question={question} audience={audience} answer={answers?.[index]} reviewing={!!answers} />
          ))}
        </ol>
      )}

      {slides.length > 0 && (
        <section className="rounded-[var(--card-radius)] bg-[var(--ds-well-tile)] p-4">
          <p className="mb-2 text-xs font-semibold text-[var(--text-secondary)]">{tl("Presentazione")} · {slides.length} slide</p>
          <ol className="list-decimal space-y-1 pl-5 text-sm text-[var(--text-primary)]">
            {slides.map((slide, index) => <li key={slide?.id || index}>{slide?.title || tl("Slide {0}", index + 1)}</li>)}
          </ol>
        </section>
      )}

      {audience === 'teacher' && key && (
        <details className="group rounded-[var(--card-radius)] bg-[var(--ds-well-tile)] p-4">
          <summary className="cursor-pointer list-none text-sm font-semibold text-[var(--text-primary)]">
            {tl("Chiave di correzione")} <span className="font-normal text-[var(--text-secondary)]">· {tl("visibile solo a te")}</span>
          </summary>
          <div className="mt-3"><Markdown>{readable(key.replace(/^[A-ZÀ-Ý\s]+[—–-]\s*DOCENTE\s*/, ''))}</Markdown></div>
        </details>
      )}

      {!instructions && !html && !exerciseText && !questions.length && !slides.length && (
        <p className="py-6 text-center text-sm text-[var(--text-secondary)]">{tl("Nessun contenuto da mostrare.")}</p>
      )}
    </div>
  )
}

function QuestionTile({ index, question, audience, answer, reviewing }: {
  index: number
  question: Question
  audience: 'teacher' | 'student'
  answer?: ReviewAnswer
  reviewing: boolean
}) {
  const kind = question.type || (question.options?.length ? 'mcq' : 'open')
  const { points, text } = splitPoints(String(question.question || question.text || tl("Domanda {0}", index + 1)))
  const showKey = audience === 'teacher' || reviewing
  const selected = typeof answer?.selectedIndex === 'number' ? answer.selectedIndex : undefined
  const hasKey = typeof question.correctIndex === 'number'
  const outcome = kind === 'mcq' && reviewing && hasKey ? (selected === question.correctIndex ? 'right' : 'wrong') : null

  return (
    <li className="rounded-[var(--card-radius)] bg-[var(--ds-well-tile)] p-4">
      <div className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[var(--text-secondary)]">
        <span className="font-semibold text-[var(--text-primary)]">{tl("Domanda")} {index + 1}</span>
        <span>· {KIND_LABEL[kind] || kind}</span>
        {points && <span>· {points}</span>}
        {outcome && (
          <span className={`ml-auto inline-flex items-center gap-1 font-semibold ${outcome === 'right' ? 'text-[var(--logo-blue-strong)]' : 'text-[var(--logo-pink)]'}`}>
            {outcome === 'right' ? <Check className="h-3.5 w-3.5" /> : <X className="h-3.5 w-3.5" />}
            {outcome === 'right' ? tl("Corretta") : tl("Da rivedere")}
          </span>
        )}
      </div>
      <Markdown className="font-medium">{text}</Markdown>

      {kind === 'mcq' && (question.options || []).length > 0 && (
        <ul className="mt-3 space-y-1.5">
          {(question.options || []).map((option, optionIndex) => {
            const correct = showKey && hasKey && optionIndex === question.correctIndex
            const mine = selected === optionIndex
            return (
              <li
                key={optionIndex}
                className={`flex items-start gap-3 rounded-[var(--control-radius)] px-3 py-2 text-sm ${correct ? 'ds-accent-soft' : mine ? 'bg-[var(--surface-muted)]' : ''}`}
              >
                <span className="mt-px w-4 shrink-0 font-semibold text-[var(--text-secondary)]">{letter(optionIndex)}</span>
                <span className="min-w-0 flex-1 text-[var(--text-primary)]"><Markdown>{option}</Markdown></span>
                {mine && reviewing && <span className="shrink-0 text-xs text-[var(--text-secondary)]">{tl("la tua risposta")}</span>}
                {correct && <Check className="mt-0.5 h-4 w-4 shrink-0 text-[var(--logo-blue-strong)]" aria-label={tl("Risposta corretta")} />}
              </li>
            )
          })}
        </ul>
      )}

      {kind === 'open' && reviewing && (
        <div className="mt-3 rounded-[var(--control-radius)] bg-[var(--surface-muted)] px-3 py-2 text-sm text-[var(--text-primary)]">
          <p className="mb-1 text-xs text-[var(--text-secondary)]">{tl("La tua risposta")}</p>
          <p className="whitespace-pre-wrap">{answer?.text?.trim() || tl("Nessuna risposta")}</p>
        </div>
      )}

      {kind === 'scale' && (
        <p className="mt-2 text-sm text-[var(--text-secondary)]">
          {tl("Scala da {0} a {1}", question.min ?? 1, question.max ?? 5)}
          {question.minLabel || question.maxLabel ? ` (${question.minLabel || ''} → ${question.maxLabel || ''})` : ''}
          {reviewing && typeof answer?.value === 'number' && <> · {tl("hai risposto")} <strong className="text-[var(--text-primary)]">{answer.value}</strong></>}
        </p>
      )}

      {showKey && kind === 'open' && question.sampleAnswer && (
        <div className="mt-3 text-sm">
          <p className="mb-1 text-xs font-semibold text-[var(--text-secondary)]">{tl("Risposta attesa")}</p>
          <Markdown>{question.sampleAnswer}</Markdown>
        </div>
      )}
      {showKey && question.explanation && (
        <p className="mt-2 text-sm text-[var(--text-secondary)]">{question.explanation}</p>
      )}
    </li>
  )
}
