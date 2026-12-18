import { platformApi } from '@/lib/api'

/** A release published by the platform admins, as GET /changelog returns it. */
export interface ChangelogItem {
  category: 'new' | 'improved' | 'fixed'
  title: string
  description: string
  audience?: 'all' | 'teacher' | 'student'
  /** Key of a guided section in TOUR_SECTIONS. */
  tour_step?: string | null
}

export interface ChangelogRelease {
  id: string
  version_label: string
  title: string
  summary?: string | null
  git_ref?: string | null
  items: ChangelogItem[]
  published_at?: string | null
}

/** Things a page does for the tour (start a call, prepare a request, go back to a list). */
export type TourAction = 'support-call' | 'support-example-page' | 'documents-library'

/** Event a page listens to for tour actions. */
export const TOUR_ACTION_EVENT = 'golinelli:whats-new-action'
/** Event that starts the tour of a release (sent by the «Novità» changelog). */
export const START_TOUR_EVENT = 'golinelli:whats-new-tour'

export const SUPPORT_EXAMPLE_PAGE_PROMPT = 'Crea una pagina interattiva sul ciclo dell’acqua per una classe seconda della scuola media, con un piccolo quiz finale'

export interface GuideStep {
  title: string
  body: string
  /** Page of the step; a function reads the teacher's current session. Opened only if the teacher is elsewhere. */
  route?: string | ((sessionId: string | null) => string)
  /** Sent once when the step starts (e.g. write the example request in the chat). */
  onEnter?: TourAction
  /** `data-tour` values to highlight, first one on screen wins. */
  targets?: string[]
  /** The step waits for the teacher: it moves on by itself when this happens. */
  until?: { appear?: string[]; gone?: string[]; path?: RegExp }
  /** Optional shortcut button (does the action for the teacher). */
  action?: { label: string; event: TourAction }
  /** Shown instead of the highlight when the control is not on screen. */
  missing?: string
}

export interface GuideSection {
  key: string
  steps: GuideStep[]
}

const sessionTasks = (sessionId: string | null) => sessionId ? `/teacher/sessions/${sessionId}?tab=tasks` : '/teacher/sessions'

/** Sections are defined in code because they drive real pages; the release says which ones to show and how to name them. */
export const TOUR_SECTIONS: Record<string, GuideStep[]> = {
  'support-call': [
    {
      title: 'Ecco Marino, il tuo assistente',
      body: 'Passa con il mouse sopra Marino e premi il telefono che compare sotto di lui. Puoi anche usare il pulsante qui sotto.',
      route: '/teacher',
      targets: ['bot-companion'],
      until: { appear: ['call-hangup'] },
      action: { label: 'Chiama Marino', event: 'support-call' },
      missing: 'Non vedo Marino: forse l’avatar è nascosto. Usa «Chiama Marino» qui sotto per aprire la chiamata vocale.',
    },
    {
      title: 'Sei in chiamata',
      body: 'Parla pure: prova a chiedergli «Cosa posso fare in questa piattaforma?». Il primo pulsante silenzia il microfono, la cornetta rossa chiude la chiamata. Chiudi la chiamata per andare avanti.',
      targets: ['call-controls'],
      until: { gone: ['call-hangup'] },
    },
  ],
  'support-create': [
    {
      title: 'Chiedi una pagina interattiva',
      body: 'Ho aperto una nuova chat e scritto una richiesta di esempio: premi Invio. Marino prepara la pagina e la apre qui accanto, in circa un minuto.',
      route: '/teacher',
      onEnter: 'support-example-page',
      targets: ['support-composer'],
      until: { appear: ['doc-canvas-convert'] },
    },
    {
      title: 'Provala, poi trasformala in documento',
      body: 'La pagina è pronta: provala pure. Poi premi «Converti» e scegli «Dispensa di studio»: Marino la riscrive come documento da studiare, modificabile.',
      targets: ['doc-canvas-convert'],
      until: { appear: ['converted-doc-card'] },
    },
    {
      title: 'La dispensa è nei Documenti',
      body: 'Clicca la scheda per aprirla nell’editor.',
      targets: ['converted-doc-card'],
      until: { path: /^\/teacher\/documents/ },
    },
    {
      title: 'Formule, codice e box colorati',
      body: 'Il documento si modifica come un normale testo. Da «Inserisci» aggiungi formule, blocchi di codice e box per definizioni, esempi ed esercizi. Per una dispensa puoi anche scrivere in chat «Fammi una dispensa su…»: Marino ti propone un piano e, quando rispondi «va bene», la scrive direttamente qui.',
      targets: ['document-insert'],
    },
  ],
  presentations: [
    {
      title: 'Crea una presentazione',
      body: 'Premi «Nuova presentazione»: si apre lo studio che la prepara con te.',
      route: '/teacher/documents',
      onEnter: 'documents-library',
      targets: ['new-presentation'],
      until: { appear: ['presentation-studio'] },
    },
    {
      title: 'Prima i contenuti, poi lo stile',
      body: 'Scrivi l’argomento o allega i tuoi appunti, scegli quanto deve essere visiva e il tema, anche uno creato da te. L’assistente propone la scaletta con l’anteprima di ogni slide: la ritocchi e poi crei le slide. Nell’editor, «Layout» cambia l’impaginazione di una slide e «Assistente» la rifà. Un file PowerPoint si importa trascinandolo nella pagina Documenti.',
      targets: ['presentation-studio'],
    },
  ],
  'smart-canvas': [
    {
      title: 'Apri una lavagna',
      body: 'Premi «Nuova lavagna».',
      route: '/teacher/smart-canvas',
      targets: ['library-new'],
      until: { appear: ['canvas-create-dialog', 'canvas-board'] },
    },
    {
      title: 'Dalle un nome',
      body: 'Per esempio «Il fiore», poi premi «Crea».',
      targets: ['canvas-create-dialog'],
      until: { appear: ['canvas-board'] },
    },
    {
      title: 'Incolla un’immagine',
      body: 'Copia un’immagine da internet (tasto destro › «Copia immagine»), clicca sulla lavagna e incollala con Ctrl+V. Puoi anche trascinare un file dal computer. Scegli qualcosa con parti riconoscibili: un fiore, una cellula, un motore.',
      targets: ['canvas-board'],
      until: { appear: ['canvas-image'] },
    },
    {
      title: 'Selezionala',
      body: 'Clicca l’immagine: sotto compaiono i suoi strumenti.',
      targets: ['canvas-image'],
      until: { appear: ['canvas-autolabel', 'canvas-labels-toggle'] },
    },
    {
      title: 'Fai etichettare le parti',
      body: 'Premi «Auto-etichettatura»: l’assistente riconosce le parti dell’immagine e mette le etichette sulla lavagna. Bastano pochi secondi.',
      targets: ['canvas-autolabel'],
      until: { appear: ['canvas-labels-toggle'] },
      missing: 'Clicca di nuovo l’immagine per vedere «Auto-etichettatura».',
    },
    {
      title: 'Etichette fatte',
      body: 'Puoi trascinarle o rinominarle con un doppio clic. «Scontorna» toglie lo sfondo, «Modello 3D» trasforma l’immagine in un oggetto 3D da guardare in realtà aumentata. A destra c’è l’assistente: chiedigli per esempio «Fai tre domande su questa immagine».',
      targets: ['canvas-image-actions', 'canvas-board'],
    },
  ],
  'calendar-calls': [
    {
      title: 'Apri il calendario',
      body: 'Clicca la data in alto.',
      targets: ['navbar-calendar'],
      until: { appear: ['calendar-popover'] },
    },
    {
      title: 'Crea un evento',
      body: 'Premi «+».',
      targets: ['calendar-new-event'],
      until: { appear: ['calendar-event-dialog'] },
      missing: 'Riapri il calendario dalla data in alto e premi «+».',
    },
    {
      title: 'Classe, colleghi e videochiamata',
      body: 'Scegli con chi condividere l’evento, la classe o i colleghi, e aggiungi la videochiamata: gli invitati ricevono il link e il promemoria. Le chiamate si possono registrare e trascrivere. Puoi salvare o chiudere: è solo una prova.',
      targets: ['calendar-event-dialog'],
    },
  ],
  tasks: [
    {
      title: 'Nuovo compito',
      body: 'Premi «Nuovo compito».',
      route: sessionTasks,
      targets: ['tasks-new'],
      until: { appear: ['task-type-writing'] },
      missing: 'I compiti stanno nella sessione: scegline una dal menu delle sessioni in alto e riapri questa sezione dal badge BETA.',
    },
    {
      title: 'Scegli «Tema»',
      body: 'È il nuovo compito di scrittura autenticata.',
      targets: ['task-type-writing'],
      until: { appear: ['writing-fields'] },
    },
    {
      title: 'Scrittura autenticata',
      body: 'Scrivi la traccia, o fattela scrivere dall’assistente qui sotto: il limite di parole lo legge dalla traccia. Gli studenti scrivono solo da tastiera, senza incollare, e la consegna sigilla il testo. Nella pagina di ogni compito segui le consegne e chiedi all’AI l’analisi della classe.',
      targets: ['writing-fields'],
    },
  ],
}

export interface TourSection extends GuideSection {
  title: string
  description: string
}

/** The release's items that have a guided section, in release order. */
export function tourSectionsOf(release: ChangelogRelease | null | undefined): TourSection[] {
  return (release?.items || []).flatMap(item => {
    const steps = item.tour_step ? TOUR_SECTIONS[item.tour_step] : undefined
    return steps?.length ? [{ key: item.tour_step as string, steps, title: item.title, description: item.description }] : []
  })
}

export function currentTeacherSessionId(): string | null {
  try {
    const stored = JSON.parse(localStorage.getItem('teacher_selected_session') || 'null')
    return typeof stored?.id === 'string' ? stored.id : null
  } catch {
    return null
  }
}

export function resolveStepRoute(step: GuideStep): string | null {
  if (!step.route) return null
  return typeof step.route === 'function' ? step.route(currentTeacherSessionId()) : step.route
}

/** True when the teacher is already on the step's page (query only matters when the route has one). */
export function onRoute(route: string, pathname: string, search: string): boolean {
  const [path, query] = route.split('?')
  if (pathname !== path) return false
  if (!query) return true
  const want = new URLSearchParams(query)
  const have = new URLSearchParams(search)
  return [...want.entries()].every(([key, value]) => have.get(key) === value)
}

/** «Più tardi» hides the popup until the next login (new browser session). */
const LATER_KEY = 'whats-new-later'
export const postponedThisSession = (releaseId: string) => sessionStorage.getItem(LATER_KEY) === releaseId
export const postponeForThisSession = (releaseId: string) => sessionStorage.setItem(LATER_KEY, releaseId)

/** A running tour survives page reloads (some cards open Documenti with a full navigation). */
const PROGRESS_KEY = 'whats-new-tour'
export interface TourProgress { release: ChangelogRelease; section: number; step: number }
export function loadTourProgress(): TourProgress | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(PROGRESS_KEY) || 'null')
    return value?.release?.id ? value : null
  } catch {
    return null
  }
}
export function saveTourProgress(progress: TourProgress | null) {
  if (progress) sessionStorage.setItem(PROGRESS_KEY, JSON.stringify(progress))
  else sessionStorage.removeItem(PROGRESS_KEY)
}

export const fetchPendingRelease = async (): Promise<ChangelogRelease | null> => (await platformApi.pendingChangelog()).data || null
export const markReleaseSeen = (releaseId: string) => platformApi.markChangelogSeen(releaseId)
