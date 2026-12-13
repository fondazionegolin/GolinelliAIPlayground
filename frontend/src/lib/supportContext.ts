import { useEffect } from 'react'
import { create } from 'zustand'

/**
 * Report/observation views open the teacher's support chat as the right-hand column, telling it what is on screen
 * (owner request 2026-12-11). The view registers its context; «Chiedi al supporto» opens the column with it, and while
 * the column is open the context follows the view the teacher moves to. The chat sends it as `report_context`.
 */
export type SupportViewKind =
  | 'session' | 'ai_interactions' | 'chat_history' | 'tasks' | 'writing' | 'calls'
  | 'class' | 'classes' | 'live' | 'live_run' | 'recordings' | 'recording'

export interface SupportViewContext {
  kind: SupportViewKind
  /** Short human label shown in the chat strip, e.g. «Interazioni AI · 3B». */
  label: string
  sessionId?: string | null
  classId?: string | null
  studentId?: string | null
  studentName?: string | null
  liveInteractionId?: string | null
  liveRunId?: string | null
  recordingId?: string | null
}

interface SupportContextState {
  /** Context the chat is attached to (sent with every message). */
  active: SupportViewContext | null
  /** Context of the report view currently on screen. */
  view: SupportViewContext | null
  open: boolean
  setView: (view: SupportViewContext | null) => void
  openWith: (view: SupportViewContext) => void
  setOpen: (open: boolean) => void
  detach: () => void
}

const sameContext = (a: SupportViewContext | null, b: SupportViewContext | null) => JSON.stringify(a) === JSON.stringify(b)

export const useSupportContext = create<SupportContextState>((set, get) => ({
  active: null,
  view: null,
  open: false,
  setView: (view) => {
    const state = get()
    if (sameContext(state.view, view)) return
    // While the column is open the chat follows the report view the teacher is looking at.
    set(view && state.open ? { view, active: view } : { view })
  },
  openWith: (view) => set({ view, active: view, open: true }),
  setOpen: (open) => set(open ? { open } : { open, active: null }),
  detach: () => set({ active: null }),
}))

/** Register the report view on screen (pass null when nothing is selected yet). */
export function useSupportView(view: SupportViewContext | null) {
  const setView = useSupportContext(state => state.setView)
  const key = JSON.stringify(view)
  useEffect(() => {
    setView(view)
    return () => {
      // Leaving the view keeps the chat's context (the teacher may still be talking about it) but forgets the view.
      if (JSON.stringify(useSupportContext.getState().view) === key) useSupportContext.setState({ view: null })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, setView])
}

/** Payload of the chat request (snake_case, ids only). */
export function supportContextPayload(view: SupportViewContext | null) {
  if (!view) return null
  return {
    kind: view.kind,
    label: view.label,
    session_id: view.sessionId || null,
    class_id: view.classId || null,
    student_id: view.studentId || null,
    student_name: view.studentName || null,
    live_interaction_id: view.liveInteractionId || null,
    live_run_id: view.liveRunId || null,
    recording_id: view.recordingId || null,
  }
}

/** Starting questions offered in the chat for each kind of view. */
export function supportSuggestions(view: SupportViewContext): string[] {
  const student = view.studentName ? `Parlami di ${view.studentName}: cosa fa bene e dove ha difficoltà?` : null
  const byKind: Record<SupportViewKind, string[]> = {
    session: ['Quali sono gli aspetti critici di questa sessione?', 'Genera un report completo su questa sessione', 'Quali studenti hanno bisogno di attenzione?'],
    ai_interactions: ['Quali sono gli aspetti critici nell’uso dell’AI?', 'Genera un report sulle interazioni AI', 'Chi usa l’AI in modo passivo o rischioso?'],
    chat_history: ['Riassumi la chat di classe', 'Ci sono domande rimaste senza risposta?', 'Che clima emerge dalla chat?'],
    tasks: ['Come stanno andando i compiti?', 'Chi non ha ancora consegnato?', 'Quali domande hanno dato più difficoltà?'],
    writing: ['Ci sono testi con segnali di copia o incolla?', 'Riassumi le attività di scrittura', 'Chi ha bisogno di supporto nella scrittura?'],
    calls: ['Riassumi le chiamate di questa sessione', 'Quali temi sono emersi nelle discussioni?', 'Genera un report sulle chiamate'],
    class: ['Come sta andando questa classe?', 'Confronta le sessioni di questa classe', 'Genera un report sulla classe'],
    classes: ['Quali classi richiedono più attenzione?', 'Riassumi l’attività delle mie classi'],
    live: ['Confronta le sessioni di questo modulo', 'Quali domande risultano più difficili nel tempo?', 'Come posso migliorare questo quiz?'],
    live_run: ['Quali sono gli aspetti critici di questa sessione Live?', 'Quali domande hanno sbagliato di più e perché?', 'Genera un report su questa sessione Live'],
    recordings: ['Riassumi le mie registrazioni recenti', 'Quali temi ricorrono nelle registrazioni?'],
    recording: ['Riassumi questa registrazione', 'Quali sono i punti critici emersi?', 'Chi è intervenuto di più e chi poco?'],
  }
  return [student, ...byKind[view.kind]].filter((item): item is string => Boolean(item)).slice(0, 3)
}
