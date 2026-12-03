import type { Editor } from '@tiptap/react'
import { isHistoryTransaction } from '@tiptap/pm/history'
import type { Transaction } from '@tiptap/pm/state'
import api, { getApiAuthHeaders } from '@/lib/api'
import { sha256Hex } from '@/components/canvasFigures'

/**
 * «Scrittura autenticata» recorder. Blocks every way text can enter the page without the keyboard (paste, drop,
 * drag, copy/cut out, autocorrect / dictation / extension replacements) and logs one compact event per text or
 * attention change: `[t, kind, a, b]` — see backend/app/services/authenticated_writing.py for the vocabulary and
 * the metrics. Batches are flushed in order (seq) with the text length and a digest of the text, so the server
 * can check the log accounts for every character and matches the saved document.
 */

export type AuthenticatedRole = 'student' | 'teacher'
type LogEvent = [number, string, number, number | string]

// Same class as _WHITESPACE in the backend service: the digests must agree byte for byte.
const WHITESPACE = /[ \t\n\r\f\v\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+/g
const BLOCKED_INPUT = new Set([
  'insertFromPaste', 'insertFromPasteAsQuotation', 'insertFromDrop', 'insertReplacementText', 'insertFromYank',
  'insertTranspose', 'insertLink', 'deleteByDrag', 'insertFromDrop',
])
const KEY_WINDOW_MS = 1500
const FLUSH_MS = 4000
const MAX_PENDING = 300

const base = (role: AuthenticatedRole) => `/${role}/authenticated-writing`

export const authenticatedWritingApi = {
  create: (role: AuthenticatedRole, data: { title: string; session_id?: string | null }) => api.post(`${base(role)}/drafts`, data),
  report: (role: AuthenticatedRole, draftId: string) => api.get<AuthenticatedReport>(`${base(role)}/drafts/${draftId}/report`),
  seal: (role: AuthenticatedRole, draftId: string) => api.post<AuthenticatedReport>(`${base(role)}/drafts/${draftId}/seal`),
  session: (sessionId: string) => api.get<{ items: AuthenticatedSessionItem[] }>(`/teacher/authenticated-writing/sessions/${sessionId}`),
  sessionDraft: (sessionId: string, draftId: string) => api.get<AuthenticatedReport & { student: string; text_html: string }>(`/teacher/authenticated-writing/sessions/${sessionId}/drafts/${draftId}`),
  /** The student's draft for a «Tema» task, created on first open. */
  forTask: (taskId: string) => api.post(`/student/authenticated-writing/tasks/${taskId}/draft`),
  /** «Tema» mode of the support chat: refines the prompt kept in the conversation and saves both turns there. */
  promptChat: (data: { request: string; conversation_id?: string | null; session_id?: string | null }, signal?: AbortSignal) =>
    api.post<{
      content: string; writing_task: { title: string; prompt: string; version: number }
      user_message?: { id: string; content: string; created_at: string }
      assistant_message?: { id: string; content: string; created_at: string; writing_task: { title: string; prompt: string; version: number } }
    }>('/teacher/authenticated-writing/prompt-chat', data, { signal }),
  promptAssist: (data: { request: string; prompt: string; title: string; history: { role: 'teacher' | 'assistant'; text: string }[]; session_id?: string | null }) =>
    api.post<{ title: string; prompt: string; reply: string }>('/teacher/authenticated-writing/prompt-assist', data),
}

export type SignalKey = 'pause' | 'focus' | 'corrections' | 'speed' | 'blocked'
export interface WritingSignal { key: SignalKey; level: 'green' | 'yellow' | 'red' | 'idle'; value: number | null; ratio?: number; away_s?: number }

export interface AuthenticatedReport {
  draft: { id: string; title: string; sealed_at: string | null; updated_at: string }
  summary: { final_chars: number; final_words: number; writing_sessions: number; first_event_at: string | null; last_event_at: string | null; span_s: number; active_writing_s: number }
  production: { chars_typed: number; chars_deleted: number; revision_ratio: number; big_deletions: number; undo_redo: number; chars_per_min: number; words_per_min: number; keystroke_median_ms: number; keystroke_p90_ms: number }
  fluency: { bursts: number; burst_mean_chars: number; burst_longest_chars: number; hesitations_2_10s: number; pauses_10_60s: number; pauses_1_2min: number; interruptions_over_2min: number; pause_median_s: number; flow_s: number; flow_share: number; flow_segments: number }
  attention: { focus_losses: number; away_total_s: number; away_longest_s: number; away_median_s: number; focus_losses_per_10min: number }
  indicators: Record<'fluency' | 'hesitation' | 'revision' | 'distraction' | 'flow', 'bassa' | 'media' | 'alta'>
  integrity: {
    clean: boolean; log_balanced: boolean; balance_breaks: number; content_matches_log: boolean; missing_batches: number
    unexplained_insertions: number; unexplained_chars: number; blocked_attempts: Record<string, number>; blocked_chars: number
    typing_regularity_cv: number; typing_suspiciously_regular: boolean; typed_share: number
  }
  timeline: { t: number; inserted: number; deleted: number; away_s: number; pauses: number }[]
  timeline_bin_min: number
  sealed: { sealed_at: string; code: string; text_digest: string; log_digest: string; events: number; integrity_clean: boolean } | null
  signals: WritingSignal[]
  last_event_at: string | null
}

export interface AuthenticatedSessionItem {
  draft_id: string; title: string; student_id: string; student: string; sealed_at: string | null; updated_at: string; seal_code: string | null
  summary: AuthenticatedReport['summary']; production: AuthenticatedReport['production']; fluency: AuthenticatedReport['fluency']
  attention: AuthenticatedReport['attention']; indicators: AuthenticatedReport['indicators']
  integrity: { clean: boolean; content_matches_log: boolean; log_balanced: boolean; unexplained_insertions: number; blocked_chars: number; typing_suspiciously_regular: boolean }
  blocked_attempts: number
  signals: WritingSignal[]
  last_event_at: string | null
}

export interface RecorderStatus {
  recording: boolean
  pendingEvents: number
  lastFlushOk: boolean
  blocked: number
  focusLosses: number
  typedChars: number
  /** Date.now() of the last change to the text, for a live pause light. */
  lastTextAt: number | null
  /** Date.now() when the window was left, null while the writer is here. */
  awaySince: number | null
}

const docText = (editor: Editor) => editor.state.doc.textBetween(0, editor.state.doc.content.size, '\n', '\n')

export const textDigest = (text: string) => sha256Hex(text.replace(WHITESPACE, ''))

export class AuthenticatedRecorder {
  private readonly writerSession = (crypto.randomUUID?.() ?? `${Date.now()}-${Math.random()}`).replace(/-/g, '').slice(0, 32)
  private pending: LogEvent[] = []
  // Batch number within this writing session; the server orders and deduplicates by (writer_session, seq).
  private seq: number | null = null
  private sending: Promise<void> | null = null
  private timer: number | null = null
  private lastKeyAt = 0
  private composing = false
  private text = ''
  private host: HTMLElement | null = null
  private cleanup: (() => void)[] = []
  private status: RecorderStatus = { recording: false, pendingEvents: 0, lastFlushOk: true, blocked: 0, focusLosses: 0, typedChars: 0, lastTextAt: null, awaySince: null }

  constructor(
    private readonly role: AuthenticatedRole,
    private readonly draftId: string,
    private readonly editor: Editor,
    private readonly onStatus?: (status: RecorderStatus) => void,
    private readonly onBlocked?: (kind: string) => void,
  ) {}

  start() {
    this.seq = 0
    this.text = docText(this.editor)
    this.host = this.editor.view.dom.parentElement ?? this.editor.view.dom
    const host = this.host
    const listen = <K extends keyof HTMLElementEventMap>(target: HTMLElement | Window | Document, type: K | string, handler: (event: any) => void, capture = true) => {
      target.addEventListener(type, handler, capture)
      this.cleanup.push(() => target.removeEventListener(type, handler, capture))
    }
    const block = (kind: string, length = 0, detail: string | number = 0) => (event: any) => {
      event.preventDefault?.()
      event.stopPropagation?.()
      this.push(kind, length, detail)
      this.status.blocked += 1
      this.onBlocked?.(kind)
      this.emit()
    }
    listen(host, 'paste', (event: ClipboardEvent) => block('paste', event.clipboardData?.getData('text/plain').length ?? 0)(event))
    listen(host, 'drop', (event: DragEvent) => block('drop', event.dataTransfer?.getData('text/plain').length ?? 0)(event))
    listen(host, 'dragstart', (event: DragEvent) => { event.preventDefault() })
    listen(host, 'copy', (event: ClipboardEvent) => block('copy', window.getSelection()?.toString().length ?? 0)(event))
    listen(host, 'cut', (event: ClipboardEvent) => block('cut', window.getSelection()?.toString().length ?? 0)(event))
    listen(host, 'beforeinput', (event: InputEvent) => {
      const length = event.data?.length ?? event.dataTransfer?.getData('text/plain').length ?? 0
      // Typing gives one character per input; several at once without an IME composition come from dictation,
      // predictive text, autocorrect or an extension writing into the page.
      if (BLOCKED_INPUT.has(event.inputType) || (event.inputType === 'insertText' && length > 1 && !event.isComposing && !this.composing)) {
        block('ins', length, event.inputType)(event)
      }
    })
    listen(host, 'keydown', () => { this.lastKeyAt = performance.now() })
    listen(host, 'compositionstart', () => { this.composing = true; this.lastKeyAt = performance.now() })
    listen(host, 'compositionend', () => { this.composing = false; this.lastKeyAt = performance.now() })
    listen(window, 'blur', () => { this.push('blur'); this.status.focusLosses += 1; this.status.awaySince ??= Date.now(); this.emit(); void this.flush() }, false)
    listen(window, 'focus', () => { this.push('focus'); this.status.awaySince = null; this.emit() }, false)
    listen(document, 'visibilitychange', () => {
      if (document.visibilityState === 'hidden') { this.push('hide'); this.status.awaySince ??= Date.now(); this.flushOnExit() } else { this.push('show'); this.status.awaySince = null; this.emit() }
    }, false)
    listen(window, 'pagehide', () => { this.push('close'); this.flushOnExit() }, false)

    const onTransaction = ({ transaction }: { transaction: Transaction }) => this.onTransaction(transaction)
    this.editor.on('transaction', onTransaction)
    this.cleanup.push(() => this.editor.off('transaction', onTransaction))

    this.push('open', 0, navigator.userAgent.replace(/\s+/g, ' ').slice(0, 80))
    this.timer = window.setInterval(() => { if (this.pending.length) void this.flush() }, FLUSH_MS)
    this.status.recording = true
    this.emit()
  }

  async stop() {
    if (!this.status.recording) return
    if (this.timer !== null) window.clearInterval(this.timer)
    this.timer = null
    this.push('close')
    this.cleanup.splice(0).forEach((undo) => undo())
    this.status.recording = false
    this.emit()
    await this.flush()
  }

  private onTransaction(tr: Transaction) {
    if (!tr.docChanged) return
    const next = docText(this.editor)
    const previous = this.text
    if (next === previous) { this.push('f'); return }
    let prefix = 0
    const max = Math.min(previous.length, next.length)
    while (prefix < max && previous.charCodeAt(prefix) === next.charCodeAt(prefix)) prefix += 1
    let suffix = 0
    while (suffix < max - prefix && previous.charCodeAt(previous.length - 1 - suffix) === next.charCodeAt(next.length - 1 - suffix)) suffix += 1
    const inserted = next.length - prefix - suffix
    const deleted = previous.length - prefix - suffix
    this.text = next
    const fromKey = this.composing || performance.now() - this.lastKeyAt < KEY_WINDOW_MS
    const kind = isHistoryTransaction(tr) ? 'u' : fromKey ? 'k' : 'x'
    if (kind === 'k') this.status.typedChars += inserted
    this.status.lastTextAt = Date.now()
    this.push(kind, inserted, deleted)
    if (this.pending.length >= MAX_PENDING) void this.flush()
    this.emit()
  }

  private push(kind: string, a = 0, b: number | string = 0) {
    this.pending.push([Date.now(), kind, a, b])
  }

  private emit() {
    this.status.pendingEvents = this.pending.length
    this.onStatus?.({ ...this.status })
  }

  private takeBatch() {
    if (!this.pending.length || this.seq === null) return null
    const events = this.pending.splice(0, this.pending.length)
    this.seq += 1
    return { seq: this.seq, writer_session: this.writerSession, events, text_len: this.text.length, digest: textDigest(this.text) }
  }

  /** Sends pending events in order; a failed batch is retried with the same seq (the server ignores duplicates). */
  async flush(): Promise<void> {
    if (this.sending) { await this.sending; if (!this.pending.length) return }
    const batch = this.takeBatch()
    if (!batch) return
    this.sending = (async () => {
      for (let attempt = 0; attempt < 4; attempt += 1) {
        try {
          await api.post(`${base(this.role)}/drafts/${this.draftId}/events`, batch)
          this.status.lastFlushOk = true
          return
        } catch (error: any) {
          if (error?.response?.status === 409) { this.status.lastFlushOk = false; return }
          await new Promise((resolve) => setTimeout(resolve, 800 * (attempt + 1)))
        }
      }
      // Give the events back (in front) so nothing is lost; the next flush resends them under the same seq.
      this.pending.unshift(...batch.events)
      if (this.seq !== null) this.seq -= 1
      this.status.lastFlushOk = false
    })()
    try { await this.sending } finally { this.sending = null; this.emit() }
  }

  /** Tab hidden / page leaving: a keepalive request survives the unload. */
  private flushOnExit() {
    if (this.sending) return
    const batch = this.takeBatch()
    if (!batch) return
    try {
      void fetch(`/api/v1${base(this.role)}/drafts/${this.draftId}/events`, {
        method: 'POST', keepalive: true, credentials: 'include',
        headers: { 'Content-Type': 'application/json', ...getApiAuthHeaders() },
        body: JSON.stringify(batch),
      }).then((response) => {
        if (!response.ok && response.status !== 409) { this.pending.unshift(...batch.events); if (this.seq !== null) this.seq -= 1 }
      }).catch(() => { this.pending.unshift(...batch.events); if (this.seq !== null) this.seq -= 1 })
    } catch {
      this.pending.unshift(...batch.events)
      if (this.seq !== null) this.seq -= 1
    }
  }
}
