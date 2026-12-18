import { notifyJobsChanged, readEventStream } from '@/lib/backgroundJobs'
import { OutlineStreamError, streamHeaders } from '@/lib/presentationStudio'
import { tl } from '@/i18n/tl'
import type { WorkbookBrief, WorkbookPlan } from '@/lib/workbookPlan'

/** Events of POST /llm/documents/generate-stream: the document is planned, then its sections arrive in order. */
export type DocumentGenerationEvent =
  | { type: 'status'; text: string }
  | { type: 'outline'; title: string; subtitle?: string; sections: string[]; variant?: 'python_exercises' | 'workbook' }
  | { type: 'section'; index: number; html: string }
  | { type: 'done'; words: number; title: string; variant?: 'python_exercises' | 'workbook' }

/**
 * Write a whole document from a brief (a request handed over by the chat). Text the chat already wrote goes in
 * ``material``: the writers rework it into the document, it is never pasted as it is. A ``plan`` approved in the workbook
 * studio (with its ``workbook_brief``) is written chapter by chapter as it is, without a new outline.
 */
export async function streamDocumentGeneration(
  data: { brief: string; title?: string; material?: string; plan?: WorkbookPlan; workbook_brief?: WorkbookBrief },
  onEvent: (event: DocumentGenerationEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const response = await fetch('/api/v1/llm/documents/generate-stream', {
    method: 'POST', credentials: 'include', signal, headers: streamHeaders(), body: JSON.stringify(data),
  })
  if (!response.ok || !response.body) {
    const body = await response.json().catch(() => null)
    throw new OutlineStreamError(response.status === 402 ? tl("Crediti IA esauriti per questo periodo.")
      : typeof body?.detail === 'string' ? body.detail : tl("Errore {0}", response.status), response.status)
  }
  notifyJobsChanged()
  let finished = false
  try {
    await readEventStream(response, 'ndjson', (event) => {
      if (event?.type === 'error') throw new OutlineStreamError(String(event.detail || tl("Errore")))
      if (event?.type === 'done') finished = true
      onEvent(event as DocumentGenerationEvent)
    })
  } finally {
    notifyJobsChanged()
  }
  if (!finished) throw new OutlineStreamError(tl("Connessione interrotta: il documento è rimasto a metà."))
}
