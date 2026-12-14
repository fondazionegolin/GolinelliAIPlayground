import { useEffect, useRef, useState } from 'react'
import { usePromptHistory } from '@/hooks/usePromptHistory'
import { useAutoGrow } from '@/hooks/useAutoGrow'
import { Bot, Check, ImageIcon, Loader2, MousePointer2, Sparkles, Undo2 } from '@/components/icons'
import { VoiceRecorder } from '@/components/VoiceRecorder'
import { generateDeckImages, pendingImageSlots, presentationStudioApi, streamSlideAgent, type AgentEvent, type AgentPatch, type DeckTheme, type SlideStyleSpec, type StudioSlide } from '@/lib/presentationStudio'
import { llmApi } from '@/lib/api'
import { useServerHealth } from '@/components/ServerHealthIndicator'
import type { FormatOperation } from '@/lib/documentFormatOps'
import { PLACEMENT_LABEL, type WritePlacement, type WriteSpec } from '@/lib/documentWriting'
import { sanitizeDocumentHtml } from '@/lib/sanitizeDocumentHtml'
import { normalizeRichDocumentHtml, renderRichDocumentPreview } from '@/lib/richDocument'
import 'katex/dist/katex.min.css'
import { SlideProposalPreview } from '@/components/documents/SlideProposalPreview'
import { slideProposalPairs, type SlidePair } from '@/lib/slideProposalPreview'
import { tl } from '@/i18n/tl'
import { AssistantBubble, AssistantComposer, AssistantHeader, AssistantIntro, AssistantLog, AssistantPanel, AssistantSuggestions, SegmentedControl } from '@/design'

export type DocumentAssistContext = {
  id: string
  kind: 'selected_text' | 'document' | 'slide_block' | 'slide_blocks' | 'slide' | 'presentation'
  label: string
  detail: string
  target: Record<string, unknown>
  /** Heavy payloads (e.g. the whole document HTML) are read only when the request is sent. */
  resolveTarget?: () => Record<string, unknown>
  beforePreview: string
}

type AgentStep = { agent?: string; summary?: string }
type Proposal = Record<string, unknown> & { kind?: string }
type AnalysisItem = { issue: string; fix: string }
type Analysis = {
  summary: string
  scores: Record<string, number>
  strengths: string[]
  formatting: AnalysisItem[]
  structure: AnalysisItem[]
  content: AnalysisItem[]
  language: AnalysisItem[]
  priorities: string[]
  suggestions: string[]
  operations: FormatOperation[]
}
type Plan = { understanding: string; approach: 'format' | 'write' | 'rewrite' | 'analyze' | 'ask'; question?: string; operations: FormatOperation[]; write?: WriteSpec | null }
type ChatMessage = {
  id: string
  role: 'user' | 'assistant'
  content: string
  kind?: 'message' | 'agent_step'
  agentName?: string
  /** Slide agent: what «Occhio» saw (contact sheet of the rendered slides) and the problems the reviewer found. */
  previewImage?: string
  issues?: string[]
  proposal?: Proposal
  beforePreview?: string
  /** The slides this proposal would change, before and after, captured when it arrived. */
  slidePairs?: SlidePair[]
  status?: 'pending' | 'applied' | 'rejected'
  /** Progress of the illustrations generated from this proposal's placeholders («Genera tutte»). */
  images?: { done: number; total: number; failed: number }
  /** Image placeholders (with their prompt) this applied proposal put on the slides. */
  placeholders?: string[]
  plan?: Plan
  planPrompt?: string
  planTarget?: DocumentAssistContext
  /** The interpretation the agent acted on (shown as «Ho capito così»). */
  understood?: boolean
  /** Kept on a written proposal so it can be refined («più lungo», «più formale»…). */
  writeInfo?: { prompt: string; plan: Plan; target: DocumentAssistContext }
  /** Review of the document (nothing edited); its formatting fixes can be applied in one click. */
  analysis?: Analysis
  analysisTarget?: DocumentAssistContext
  analysisApplied?: boolean
}

type Props = {
  context: DocumentAssistContext | null
  selectionContext?: DocumentAssistContext | null
  presentationContext?: DocumentAssistContext | null
  documentContext: Record<string, unknown>
  dims?: { width: number; height: number }
  /** Text-document mode: default scope is the whole document, a selection narrows it. */
  variant?: 'document' | 'slides'
  /** Compact structure summary of the document/selection, sent to the interpretation step. */
  getDocumentStats?: (target: DocumentAssistContext) => Record<string, unknown>
  /** Runs confirmed formatting operations on the editor; returns human-readable result lines. */
  onApplyOperations?: (operations: FormatOperation[], target: DocumentAssistContext) => string[]
  /** Title, outline and the text around the insertion point, for writing tasks. */
  getWritingContext?: (target: DocumentAssistContext) => Record<string, unknown>
  /** Full text of the document/selection (headings marked with #) for the analysis step. */
  getAnalysisText?: (target: DocumentAssistContext) => string
  onApply: (proposal: Proposal) => void
  /** Puts a generated illustration into the image block with this id (block ids are unique in the deck). */
  onPatchImage?: (blockId: string, url: string) => void
  /** Deck theme, so generated illustrations match the presentation's palette. */
  deckTheme?: DeckTheme | null
  /** The live deck: «Genera tutte» only fills the placeholders that are still empty. */
  currentSlides?: StudioSlide[]
  /** Slide the user is on: the proposal's default target when the request names none. */
  currentSlideIndex?: number
  /** First request handed over by the chat (agentic hand-off): sent once, as soon as the document is ready. */
  initialPrompt?: string
  onInitialPromptSent?: () => void
  onClose: () => void
}

/** Slides of a slide/presentation proposal, to find the image slots it asks to generate. */
function proposalSlides(proposal: Proposal): StudioSlide[] {
  if (proposal.kind === 'deck_patch' && proposal.patch && typeof proposal.patch === 'object') return (proposal.patch as AgentPatch).slides
  if (proposal.replacement_slide && typeof proposal.replacement_slide === 'object') return [proposal.replacement_slide as StudioSlide]
  const deck = proposal.replacement_presentation as { slides?: StudioSlide[] } | undefined
  return Array.isArray(deck?.slides) ? deck.slides : []
}

const isImageBlockTarget = (target: DocumentAssistContext) =>
  target.kind === 'slide_block' && (target.target.block as { type?: string } | undefined)?.type === 'image'

function htmlToPlainText(html: string) {
  const container = window.document.createElement('div')
  container.innerHTML = html
  return (container.textContent || '').replace(/\s+/g, ' ').trim()
}

function proposalPreview(proposal: Proposal) {
  if (typeof proposal.replacement_text === 'string') return proposal.replacement_text
  if (typeof proposal.replacement_html === 'string') return htmlToPlainText(proposal.replacement_html).slice(0, 400)
  const block = proposal.replacement_block as Record<string, unknown> | undefined
  if (block) {
    const content = typeof block.content === 'string' && block.content ? `\n${block.content}` : ''
    return `${String(block.type || 'oggetto')}${content}`
  }
  const group = proposal.replacement_blocks as Array<Record<string, unknown>> | undefined
  if (Array.isArray(group)) {
    const texts = group.map(item => typeof item.content === 'string' && item.type === 'text' ? htmlToPlainText(item.content) : String(item.type || 'oggetto'))
    return `${group.length} oggetti\n${texts.join(' · ')}`
  }
  const images = pendingImageSlots(proposalSlides(proposal)).length
  const imageLine = images ? `\n+ ${images === 1 ? tl("1 immagine da generare") : tl("{0} immagini da generare", images)}` : ''
  const slide = proposal.replacement_slide as { title?: string; blocks?: unknown[] } | undefined
  if (slide) return `${slide.title || 'Slide'}\n${slide.blocks?.length || 0} oggetti${imageLine}`
  const presentation = proposal.replacement_presentation as { title?: string; slides?: unknown[] } | undefined
  if (presentation) return `${presentation.title || 'Presentazione'}\n${presentation.slides?.length || 0} slide${imageLine}`
  return tl("Modifica pronta")
}

const SELECTION_SUGGESTIONS: Array<[string, string]> = [
  [tl("Espandi"), tl("Espandi il testo selezionato sviluppando meglio i concetti, con spiegazioni ed esempi")],
  [tl("Riassumi"), tl("Riassumi il testo selezionato")],
  [tl("Semplifica"), tl("Semplifica il testo selezionato con parole più chiare")],
  [tl("Correggi"), tl("Correggi errori e migliora la forma del testo selezionato")],
  [tl("Più formale"), tl("Riscrivi il testo selezionato con un tono più formale")],
]
const CURSOR_SUGGESTIONS: Array<[string, string]> = [
  [tl("Continua a scrivere"), tl("Continua a scrivere da dove il testo si interrompe, nel mio stile")],
  [tl("Sviluppa il documento"), tl("Sviluppa il documento a partire dal titolo e da ciò che ho già scritto")],
  [tl("Aggiungi conclusione"), tl("Aggiungi una conclusione coerente in fondo al documento")],
  [tl("Aggiungi introduzione"), tl("Scrivi un’introduzione adatta all’inizio del documento")],
]

const wait = (milliseconds: number) => new Promise((resolve) => window.setTimeout(resolve, milliseconds))

export default function DocumentAgentChat({ context, selectionContext, presentationContext, documentContext, dims, variant = 'slides', getDocumentStats, onApplyOperations, getWritingContext, getAnalysisText, onApply, onPatchImage, deckTheme, currentSlides, currentSlideIndex, initialPrompt, onInitialPromptSent, onClose }: Props) {
  const [input, setInput] = useState('')
  const composerRef = useRef<HTMLTextAreaElement>(null)
  useAutoGrow(composerRef, input)
  const { remember: rememberPrompt, onHistoryKey } = usePromptHistory('document_agent_prompt_history', input, setInput)
  const [loading, setLoading] = useState(false)
  const [retryNotice, setRetryNotice] = useState('')
  const [scope, setScope] = useState<'current' | 'selection' | 'presentation'>('current')
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const { data: serverHealth } = useServerHealth()
  const activeContext = scope === 'selection' && selectionContext
    ? selectionContext
    : scope === 'presentation' && presentationContext
      ? presentationContext
      : context
  const activeContextId = activeContext?.id
  const activeContextKind = activeContext?.kind
  const activeContextLabel = activeContext?.label
  const activeContextDetail = activeContext?.detail
  const lastContextId = useRef<string | null>(null)
  const bottomRef = useRef<HTMLDivElement>(null)

  const isDocument = variant === 'document'
  const selectionContextId = selectionContext?.id

  // Document mode: a selection narrows the scope automatically, clearing it goes back to the whole document.
  useEffect(() => {
    if (!isDocument) return
    setScope(selectionContextId ? 'selection' : 'current')
  }, [isDocument, selectionContextId])

  useEffect(() => {
    if (scope === 'selection' && !selectionContext) setScope('current')
    if (scope === 'presentation' && !presentationContext) setScope('current')
  }, [presentationContext, scope, selectionContext])

  useEffect(() => {
    if (!activeContextId || !activeContextLabel || !activeContextDetail || activeContextId === lastContextId.current) return
    // Text documents show the selection in the context box: no chat message for every selection change.
    if (isDocument || activeContextKind === 'document') { lastContextId.current = activeContextId; return }

    const announceContext = () => {
      lastContextId.current = activeContextId
      setMessages((current) => [...current, {
        id: crypto.randomUUID(),
        role: 'assistant',
        content: tl("Hai selezionato {0}: “{1}”. Vuoi chiedermi una modifica?", activeContextLabel.toLowerCase(), activeContextDetail),
      }])
    }

    // Text selection changes repeatedly while the pointer is moving. Wait until it
    // has been stable long enough to announce only the user's final selection.
    const timer = window.setTimeout(announceContext, activeContextKind === 'selected_text' ? 800 : 0)
    return () => window.clearTimeout(timer)
  }, [activeContextId, activeContextKind, activeContextLabel, activeContextDetail, isDocument])

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages, loading])

  const callAssist = async (data: Parameters<typeof llmApi.documentAssist>[0], options: { timeout?: number; retries?: boolean } = {}) => {
    // Long writing calls are never retried blindly: a retry would pay (and wait) for the whole text twice.
    const maxAttempts = options.retries === false ? 1 : serverHealth?.status === 'red' ? 3 : 2
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        return await llmApi.documentAssist(data, undefined, options.timeout)
      } catch (error: any) {
        const status = error?.response?.status
        const retryable = !status || [502, 503, 504].includes(status)
        if (!retryable || attempt === maxAttempts) throw error
        setRetryNotice(tl("Server {0}: nuovo tentativo {1}/{2}…", serverHealth?.status === 'red' ? 'in aggiornamento o sotto carico' : 'temporaneamente occupato', attempt + 1, maxAttempts))
        await wait(attempt * 2000)
      }
    }
    throw new Error('No response')
  }

  const agentAbortRef = useRef<AbortController | null>(null)
  useEffect(() => () => agentAbortRef.current?.abort(), [])

  /**
   * Slides and whole decks go to the slide agent: it plans structural operations (layouts, split/merge, images,
   * theme), applies them, renders the slides, looks at them and fixes what it sees (up to 3 rounds), streaming each
   * step. The result is one reviewable proposal (a deck patch) with before/after previews.
   */
  const runSlideAgent = async (prompt: string, target: DocumentAssistContext) => {
    if (!currentSlides?.length) return generate(prompt, target)
    setLoading(true)
    const selectedIds = Array.isArray(target.target.selected_slide_ids)
      ? (target.target.selected_slide_ids as unknown[]).filter((id): id is string => typeof id === 'string') : []
    const scope = target.kind === 'slide' ? 'slide' : selectedIds.length > 1 ? 'selection' : 'deck'
    const history = messages.filter(m => !m.kind || m.kind === 'message').slice(-6).map(m => ({ role: m.role, content: m.content.slice(0, 600) }))
    const controller = new AbortController()
    agentAbortRef.current = controller
    let done = false
    try {
      await streamSlideAgent({
        prompt, title: String(documentContext.title || ''), slides: currentSlides, theme: deckTheme ?? null,
        dims: dims || { width: 960, height: 540 }, scope,
        current_slide_id: currentSlides[Math.max(0, Math.min(currentSlides.length - 1, currentSlideIndex ?? 0))]?.id ?? null,
        selected_slide_ids: selectedIds, history, rounds: 3,
      }, (event: AgentEvent) => {
        if (event.type === 'step') setRetryNotice(event.label)
        else if (event.type === 'plan') {
          pushAssistant(event.text || tl("Piano pronto"), { kind: 'agent_step', agentName: tl("Regista · giro {0}", event.round) })
        } else if (event.type === 'applied' && event.steps.length) {
          pushAssistant(event.steps.join('\n'), { kind: 'agent_step', agentName: tl("Modifiche · giro {0}", event.round) })
        } else if (event.type === 'review') {
          pushAssistant(event.summary || (event.verdict === 'ok' ? tl("Le slide si leggono bene.") : tl("Qualcosa va sistemato.")), {
            kind: 'agent_step', agentName: tl("Revisore · giro {0}", event.round),
            previewImage: event.preview || undefined,
            issues: event.issues.map(issue => `${issue.slide_index + 1}. ${issue.message}`),
          })
        } else if (event.type === 'done') {
          done = true
          const patch = event.patch
          const proposal: Proposal | undefined = patch && (patch.slides.length || patch.deleted.length || patch.theme || patch.title)
            ? { kind: 'deck_patch', patch, client_context: {} } : undefined
          pushAssistant(event.message || (proposal ? tl("Ecco la proposta.") : tl("Non c’era nulla da cambiare.")), {
            proposal,
            beforePreview: target.beforePreview,
            slidePairs: proposal ? slideProposalPairs(proposal, currentSlides, currentSlideIndex) ?? undefined : undefined,
            status: 'pending',
          })
        }
      }, controller.signal)
    } catch (error: any) {
      if (error?.name !== 'AbortError') pushAssistant(error?.message || tl("Non riesco a preparare la modifica in questo momento."))
    } finally {
      if (!done && controller.signal.aborted) pushAssistant(tl("Interrotto: la presentazione non è stata modificata."))
      agentAbortRef.current = null
      setRetryNotice('')
      setLoading(false)
    }
  }

  const pushAssistant = (content: string, extra: Partial<ChatMessage> = {}) =>
    setMessages((current) => [...current, { id: crypto.randomUUID(), role: 'assistant', content, ...extra }])

  const failureText = (error: any) => [502, 503, 504].includes(error?.response?.status)
    ? tl("Il server non è ancora disponibile dopo i nuovi tentativi. Riprova tra poco: il documento non è stato modificato.")
    : error?.response?.data?.detail || tl("Non riesco a preparare la modifica in questo momento.")

  /** Generates a reviewable proposal (rewrites / slides). */
  const generate = async (prompt: string, target: DocumentAssistContext) => {
    setLoading(true)
    setRetryNotice('')
    try {
      const resolvedTarget = { ...target.target, ...(target.resolveTarget?.() ?? {}) }
      const imageTarget = isImageBlockTarget(target)
      const response = await callAssist({
        prompt,
        target: { kind: target.kind, ...resolvedTarget },
        document_context: documentContext,
        dims,
      }, imageTarget ? { timeout: 300000, retries: false } : {})
      const data = response.data as { summary?: string; proposal?: Proposal; agent_steps?: AgentStep[] }
      const steps = (data.agent_steps || []).filter((step) => step.summary)
      const contextualProposal: Proposal | undefined = data.proposal
        ? { ...data.proposal, client_context: resolvedTarget, client_context_id: target.id }
        : undefined
      // A picture the user asked to change is generated and swapped straight away (it can be restored).
      const autoApplied = Boolean(contextualProposal?.auto_apply)
      if (contextualProposal && autoApplied) onApply(contextualProposal)
      setMessages((current) => [
        ...current,
        ...steps.map<ChatMessage>((step) => ({
          id: crypto.randomUUID(),
          role: 'assistant',
          kind: 'agent_step',
          agentName: step.agent || tl("Agente"),
          content: step.summary || '',
        })),
        {
          id: crypto.randomUUID(),
          role: 'assistant',
          content: data.summary || tl("Ho preparato una proposta contestuale."),
          proposal: contextualProposal,
          beforePreview: target.beforePreview,
          slidePairs: contextualProposal && !autoApplied && currentSlides
            ? slideProposalPairs(contextualProposal, currentSlides, currentSlideIndex) ?? undefined : undefined,
          status: autoApplied ? 'applied' : 'pending',
        },
      ])
    } catch (error: any) {
      pushAssistant(failureText(error))
    } finally {
      setRetryNotice('')
      setLoading(false)
    }
  }

  /** Applies a reviewed proposal. Image slots it introduced stay as placeholders showing their prompt: the user
   *  generates each one from the slide («Genera immagine»), or all of them from here. */
  const applyProposal = (message: ChatMessage) => {
    const proposal = message.proposal!
    onApply(proposal)
    // «…e salvalo come stile»: saved only once the user confirms the change.
    const styleToSave = proposal.save_style as { name?: string; style?: SlideStyleSpec } | undefined
    if (styleToSave?.name && styleToSave.style) {
      const label = styleToSave.name
      void presentationStudioApi.createStyle({ name: label, style: styleToSave.style })
        .then(() => pushAssistant(tl("Stile «{0}» salvato: lo trovi in «Stile delle slide» nella barra in alto.", label)))
        .catch(() => pushAssistant(tl("Non sono riuscito a salvare lo stile «{0}».", label)))
    }
    const placeholders = pendingImageSlots(proposalSlides(proposal)).map((slot) => slot.blockId)
    setMessages((current) => current.map((item) => item.id === message.id ? { ...item, status: 'applied', placeholders: placeholders.length ? placeholders : undefined } : item))
  }

  /** «Genera tutte»: fills the placeholders of this proposal that are still empty in the live deck. */
  const generateAll = (message: ChatMessage) => {
    if (!onPatchImage || !message.placeholders?.length) return
    const wanted = new Set(message.placeholders)
    const live = (currentSlides || proposalSlides(message.proposal!)).map((slide) => ({ ...slide, blocks: slide.blocks.filter((block) => wanted.has(block.id)) }))
    const total = pendingImageSlots(live).length
    if (!total) return
    const setProgress = (images: ChatMessage['images']) =>
      setMessages((current) => current.map((item) => item.id === message.id ? { ...item, images } : item))
    let failed = 0
    setProgress({ done: 0, total, failed: 0 })
    void generateDeckImages(
      live,
      { deckTitle: String(documentContext.title || ''), theme: deckTheme },
      (slot, url) => onPatchImage(slot.blockId, url),
      (done) => setProgress({ done, total, failed }),
    ).then((result) => { failed = result.failed; setProgress({ done: total, total, failed: result.failed }) })
  }

  /** Puts back the picture replaced by an automatic image edit. */
  const restorePreviousImage = (message: ChatMessage) => {
    const proposal = message.proposal
    if (!proposal?.previous_block) return
    onApply({ ...proposal, replacement_block: proposal.previous_block, auto_apply: false })
    updateProposalStatus(message.id, 'rejected')
  }

  /** Document mode, step 1: the agent says what it understood and waits for the user's confirmation. */
  const interpret = async (prompt: string, target: DocumentAssistContext) => {
    setLoading(true)
    setRetryNotice('')
    try {
      const history = messages
        .filter((message) => message.kind !== 'agent_step')
        .slice(-6)
        .map((message) => ({ role: message.role, content: message.plan?.understanding || message.content }))
      const response = await callAssist({
        prompt,
        mode: 'plan',
        target: { kind: target.kind, ...(target.kind === 'selected_text' ? { text: target.target.text } : {}) },
        document_context: documentContext,
        document_stats: getDocumentStats?.(target),
        history,
      })
      const plan = (response.data as { plan: Plan }).plan
      if (plan.approach === 'ask') {
        pushAssistant(plan.question || plan.understanding)
      } else if (plan.approach === 'analyze') {
        pushAssistant(plan.understanding, { understood: true })
        setLoading(false)
        await runAnalyze(prompt, target)
        return
      } else if (plan.approach === 'format') {
        // Formatting applies instantly: confirm the interpretation first.
        pushAssistant(plan.understanding, { plan, planPrompt: prompt, planTarget: target, status: 'pending' })
      } else {
        // Writing / rewriting: the reviewable proposal (with Applica / Rifiuta) is the confirmation.
        pushAssistant(plan.understanding, { understood: true })
        setLoading(false)
        if (plan.approach === 'write' && plan.write) await runWrite(prompt, plan, target)
        else await generate(`${prompt}\n\nInterpretazione confermata dall'utente: ${plan.understanding}`, target)
        return
      }
    } catch (error: any) {
      pushAssistant(failureText(error))
    } finally {
      setRetryNotice('')
      setLoading(false)
    }
  }

  /** Review: formatting, structure, content and language, with fixes the user can apply or ask for. */
  const runAnalyze = async (prompt: string, target: DocumentAssistContext) => {
    setLoading(true)
    setRetryNotice('')
    try {
      const response = await callAssist({
        prompt,
        mode: 'analyze',
        target: { kind: target.kind, ...(target.kind === 'selected_text' ? { text: target.target.text } : {}) },
        document_context: documentContext,
        document_stats: getDocumentStats?.(target),
        analysis_text: getAnalysisText?.(target),
      }, { timeout: 180000, retries: false })
      const analysis = (response.data as { analysis?: Analysis }).analysis
      if (!analysis) throw new Error(tl("Analisi non disponibile"))
      pushAssistant(analysis.summary || tl("Ecco la mia analisi del documento."), { analysis, analysisTarget: target })
    } catch (error: any) {
      pushAssistant(failureText(error))
    } finally {
      setRetryNotice('')
      setLoading(false)
    }
  }

  const applyAnalysisFormatting = (message: ChatMessage) => {
    if (!message.analysis?.operations.length || !message.analysisTarget || !onApplyOperations) return
    const lines = onApplyOperations(message.analysis.operations, message.analysisTarget)
    setMessages((current) => current.map((item) => item.id === message.id ? { ...item, analysisApplied: true } : item))
    pushAssistant(lines.length ? tl("Fatto: {0}. Puoi annullare con Ctrl+Z.", lines.join(' · ')) : tl("Non c’era nulla da cambiare: il documento era già così."))
  }

  /** Writing tasks (expand / continue / draft / summarise): the agent writes with the document as context. */
  const runWrite = async (prompt: string, plan: Plan, target: DocumentAssistContext, previousDraft?: string, specOverride?: WriteSpec) => {
    setLoading(true)
    setRetryNotice('')
    try {
      const spec = specOverride ?? plan.write!
      const writingContext = getWritingContext?.(target)
      const response = await callAssist({
        prompt,
        mode: 'write',
        target: { kind: target.kind, ...(target.kind === 'selected_text' ? { text: target.target.text } : {}) },
        document_context: documentContext,
        writing_context: writingContext,
        write_spec: spec as unknown as Record<string, unknown>,
        understanding: plan.understanding,
        previous_draft: previousDraft,
        merge_first_paragraph: previousDraft ? spec.merge_first_paragraph : undefined,
      }, { timeout: 300000, retries: false })
      const data = response.data as { summary?: string; proposal?: Proposal; agent_steps?: AgentStep[] }
      const steps = (data.agent_steps || []).filter((step) => step.summary)
      const proposal = data.proposal
        ? { ...data.proposal, client_context: { range: (writingContext as { range?: unknown } | undefined)?.range }, client_context_id: target.id }
        : undefined
      setMessages((current) => [
        ...current,
        ...steps.map<ChatMessage>((step) => ({ id: crypto.randomUUID(), role: 'assistant', kind: 'agent_step', agentName: step.agent || 'Writer', content: step.summary || '' })),
        {
          id: crypto.randomUUID(),
          role: 'assistant',
          content: data.summary || tl("Ho preparato il testo."),
          proposal,
          beforePreview: target.beforePreview,
          status: 'pending',
          writeInfo: { prompt, plan: { ...plan, write: (proposal as { spec?: WriteSpec } | undefined)?.spec ?? spec }, target },
        },
      ])
    } catch (error: any) {
      pushAssistant(failureText(error))
    } finally {
      setRetryNotice('')
      setLoading(false)
    }
  }

  const REFINEMENTS: Array<{ label: string; instruction: string; factor: number }> = [
    { label: tl("Più lungo"), instruction: 'Rendi il testo più lungo e sviluppato: aggiungi spiegazioni, esempi concreti e collegamenti, senza ripetere.', factor: 1.6 },
    { label: tl("Più breve"), instruction: 'Accorcia il testo mantenendo i punti essenziali.', factor: 0.6 },
    { label: tl("Più formale"), instruction: 'Riscrivi con un registro più formale e curato.', factor: 1 },
    { label: tl("Più semplice"), instruction: 'Riscrivi con parole e frasi più semplici e chiare, adatte a studenti.', factor: 1 },
    { label: tl("Rigenera"), instruction: 'Scrivi una versione diversa, con un taglio e degli esempi alternativi.', factor: 1 },
  ]

  const refineWrite = async (message: ChatMessage, refinement: (typeof REFINEMENTS)[number]) => {
    const info = message.writeInfo
    const proposal = message.proposal as { html?: string } | undefined
    if (!info?.plan.write || !proposal?.html || loading) return
    updateProposalStatus(message.id, 'rejected')
    setMessages((current) => [...current, { id: crypto.randomUUID(), role: 'user', content: refinement.label }])
    const spec = { ...info.plan.write, target_words: Math.max(20, Math.min(8000, Math.round(info.plan.write.target_words * refinement.factor))) }
    await runWrite(refinement.instruction, info.plan, info.target, proposal.html, spec)
  }

  const send = async (override?: string) => {
    const prompt = (override ?? input).trim()
    if (!prompt || loading) return
    if (!activeContext) {
      pushAssistant(isDocument ? tl("Il documento non è ancora disponibile.") : tl("Prima seleziona un testo nel documento oppure una slide o un oggetto nella presentazione."))
      return
    }
    if (override === undefined) rememberPrompt(prompt)
    setInput('')
    setMessages((current) => [...current, { id: crypto.randomUUID(), role: 'user', content: prompt }])
    if (isDocument && (activeContext.kind === 'document' || activeContext.kind === 'selected_text')) await interpret(prompt, activeContext)
    else if (!isDocument && (activeContext.kind === 'slide' || activeContext.kind === 'presentation')) await runSlideAgent(prompt, activeContext)
    else await generate(prompt, activeContext)
  }

  const initialSentRef = useRef(false)
  useEffect(() => {
    if (!initialPrompt || initialSentRef.current || !activeContext || loading) return
    initialSentRef.current = true
    onInitialPromptSent?.()
    void send(initialPrompt)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  })

  const confirmPlan = async (message: ChatMessage) => {
    const { plan, planPrompt, planTarget } = message
    if (!plan || !planTarget || loading) return
    updateProposalStatus(message.id, 'applied')
    if (plan.approach === 'format' && onApplyOperations) {
      const lines = onApplyOperations(plan.operations, planTarget)
      pushAssistant(lines.length ? tl("Fatto: {0}. Puoi annullare con Ctrl+Z.", lines.join(' · ')) : tl("Non c’era nulla da cambiare: il documento era già così."))
      return
    }
    await generate(`${planPrompt}\n\nInterpretazione confermata dall'utente: ${plan.understanding}`, planTarget)
  }

  const correctPlan = (message: ChatMessage) => {
    updateProposalStatus(message.id, 'rejected')
    pushAssistant(tl("Va bene, non applico nulla. Dimmi cosa vuoi correggere (es. «intendevo l’interlinea, non lo spazio tra paragrafi»)."))
  }

  const updateProposalStatus = (id: string, status: 'applied' | 'rejected') => {
    setMessages((current) => current.map((message) => message.id === id ? { ...message, status } : message))
  }

  return (
    <AssistantPanel
      className="fixed inset-y-0 right-0 z-50 w-[min(92vw,420px)] shrink-0 shadow-2xl xl:static xl:z-auto xl:w-[360px] xl:shadow-[var(--ds-shadow-1)]"
      label={tl("Assistente documento")}
    >
      <AssistantHeader icon={<Bot />} title="Document Builder"
        subtitle={isDocument ? tl("Scrive, espande, riformula e impagina nel contesto del documento") : tl("Modifiche contestuali con conferma")}
        onClose={onClose} closeLabel={tl("Chiudi assistente")} />

      <div className="space-y-2 px-4 pb-2">
        {isDocument && (
          <SegmentedControl label={tl("Ambito")} value={scope} onChange={setScope} className="flex w-full [&>button]:flex-1"
            options={[
              { value: 'current', label: tl("Tutto il documento") },
              { value: 'selection', label: tl("Selezione"), disabled: !selectionContext, title: selectionContext ? undefined : tl("Seleziona del testo nel documento") },
            ]} />
        )}
        {!isDocument && (selectionContext || presentationContext) && (
          <SegmentedControl label={tl("Ambito")} value={scope} onChange={setScope} className="flex w-full [&>button]:flex-1"
            options={[
              { value: 'current', label: tl("Slide / oggetto") },
              ...(selectionContext ? [{ value: 'selection' as const, label: tl("Selezionate") }] : []),
              ...(presentationContext ? [{ value: 'presentation' as const, label: tl("Intera presentazione") }] : []),
            ]} />
        )}
        {activeContext ? (
          <div className="ds-well flex items-start gap-2 rounded-2xl px-3 py-2.5">
            <MousePointer2 className="mt-0.5 h-4 w-4 shrink-0 text-[var(--ds-hl-ink)]" />
            <div className="min-w-0">
              <p className="text-[11px] font-semibold text-[var(--ds-hl-ink)]">{activeContext.label}</p>
              <p className="mt-0.5 line-clamp-2 text-xs leading-5 text-[var(--text-secondary)]">{activeContext.detail}</p>
            </div>
          </div>
        ) : (
          <p className="ds-well rounded-2xl px-3 py-2.5 text-xs leading-5 text-[var(--text-secondary)]">{tl("Seleziona testo, una slide o un oggetto per darmi un contesto preciso.")}</p>
        )}
      </div>

      <AssistantLog className="px-3">
        {messages.length === 0 && (
          <AssistantIntro title={isDocument ? tl("Il tuo co-autore") : tl("Modifiche con conferma")}><p className="text-xs leading-5">
            {isDocument
              ? tl("Sono il tuo co-autore. Posso continuare un testo da dove si ferma, svilupparlo a partire da titolo e incipit (anche documenti lunghi, sezione per sezione), espandere o riassumere una selezione, riformulare, sistemare la formattazione e analizzare il documento (struttura, formattazione, contenuto, lingua). Metti il cursore dove vuoi che scriva, oppure seleziona il testo da elaborare. Vedi la proposta prima che venga inserita.")
              : tl("Seleziona ciò che vuoi cambiare: lo analizzerò e mostrerò la proposta prima di applicarla.")}
          </p></AssistantIntro>
        )}
        {messages.map((message) => {
          if (message.kind === 'agent_step') return (
            <div key={message.id} className="rounded-xl border border-sky-200 bg-sky-50 px-3 py-2.5">
              <p className="mb-1 text-[10px] font-semibold text-sky-700">{message.agentName || tl("Agente")}</p>
              <p className="whitespace-pre-wrap text-xs leading-5 text-slate-700">{message.content}</p>
              {message.issues && message.issues.length > 0 && (
                <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-[11px] leading-4 text-slate-600">{message.issues.slice(0, 6).map(issue => <li key={issue}>{issue}</li>)}</ul>
              )}
              {message.previewImage && (
                <a href={message.previewImage} target="_blank" rel="noreferrer" className="mt-2 block overflow-hidden rounded-lg bg-white" title={tl("Le slide come le ha viste il revisore")}>
                  <img src={message.previewImage} alt={tl("Anteprima delle slide renderizzate")} className="w-full" />
                </a>
              )}
            </div>
          )
          const isUser = message.role === 'user'
          return (
            <AssistantBubble key={message.id} role={isUser ? 'user' : 'assistant'} className="text-xs leading-5">
                {(message.plan || message.understood) && !isUser && <p className="mb-1 text-[10px] font-semibold text-violet-700">{tl("Ho capito così")}</p>}
                <p className="whitespace-pre-wrap">{message.content}</p>
                {message.plan && (
                  message.status === 'pending' ? (
                    <div className="mt-3 space-y-2">
                      <p className="text-[11px] font-semibold text-slate-500">{message.plan.approach === 'format' ? tl("Applico solo la formattazione, senza toccare le parole.") : tl("Riscriverò il testo e vedrai la proposta prima di applicarla.")} {tl("Procedo?")}</p>
                      <div className="flex gap-2">
                        <button type="button" onClick={() => correctPlan(message)} className="h-9 flex-1 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600 hover:bg-slate-50">{tl("No, correggo")}</button>
                        <button type="button" onClick={() => void confirmPlan(message)} disabled={loading} className="flex h-9 flex-1 items-center justify-center gap-1.5 rounded-xl bg-slate-950 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-40"><Check className="h-3.5 w-3.5" />{tl("Sì, procedi")}</button>
                      </div>
                    </div>
                  ) : (
                    <p className={`mt-2 text-[10px] font-semibold ${message.status === 'applied'? 'text-emerald-700': 'text-slate-400'}`}>{message.status === 'applied' ? tl("Confermato") : tl("Non confermato")}</p>
                  )
                )}
                {message.analysis && <AnalysisCard analysis={message.analysis} applied={Boolean(message.analysisApplied)} loading={loading}
                  onApplyFormatting={onApplyOperations ? () => applyAnalysisFormatting(message) : undefined}
                  onSuggestion={(text) => void send(text)} />}
                {message.proposal && message.proposal.kind === 'write' ? (
                  <div className="mt-3 overflow-hidden rounded-xl border border-violet-200 bg-white text-slate-700">
                    <div className="flex items-center justify-between gap-2 bg-violet-50 px-3 py-2 text-[10px] font-semibold text-violet-700">
                      <span>{PLACEMENT_LABEL[message.proposal.placement as WritePlacement] ?? tl("Testo proposto")}</span>
                      <span className="shrink-0">{String(message.proposal.words)} parole</span>
                    </div>
                    <div
                      className="rich-doc max-h-72 overflow-y-auto px-3 py-2.5 text-[12px] leading-5 text-slate-800 [&_h2]:mb-1 [&_h2]:mt-2 [&_h2]:text-[13px] [&_h2]:font-semibold [&_h3]:mb-1 [&_h3]:mt-2 [&_h3]:font-semibold [&_li]:ml-4 [&_ol]:list-decimal [&_p]:mb-2 [&_ul]:list-disc"
                      dangerouslySetInnerHTML={{ __html: renderRichDocumentPreview(sanitizeDocumentHtml(normalizeRichDocumentHtml(String(message.proposal.html || '')))) }}
                    />
                    {message.beforePreview && message.proposal.placement === 'replace_selection' && (
                      <details className="border-t border-slate-100 px-3 py-1.5 text-[11px] text-slate-500">
                        <summary className="cursor-pointer font-semibold">{tl("Testo originale")}</summary>
                        <p className="mt-1 whitespace-pre-wrap">{message.beforePreview}</p>
                      </details>
                    )}
                    {message.status === 'pending' ? (
                      <>
                        <div className="flex flex-wrap gap-1 border-t border-slate-100 bg-slate-50 px-2 py-1.5">
                          {REFINEMENTS.map((refinement) => (
                            <button key={refinement.label} type="button" disabled={loading} onClick={() => void refineWrite(message, refinement)} className="rounded-full border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-600 transition hover:border-violet-300 hover:text-violet-700 disabled:opacity-40">{refinement.label}</button>
                          ))}
                        </div>
                        <div className="flex gap-2 border-t border-slate-200 bg-white p-2">
                          <button type="button" onClick={() => updateProposalStatus(message.id, 'rejected')} className="h-9 flex-1 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600 hover:bg-slate-50">{tl("Rifiuta")}</button>
                          <button type="button" onClick={() => { onApply(message.proposal!); updateProposalStatus(message.id, 'applied') }} className="flex h-9 flex-1 items-center justify-center gap-1.5 rounded-xl bg-slate-950 text-xs font-semibold text-white hover:bg-slate-800"><Check className="h-3.5 w-3.5" />{tl("Inserisci")}</button>
                        </div>
                      </>
                    ) : (
                      <p className={`border-t border-slate-200 px-3 py-2 text-[10px] font-semibold ${message.status === 'applied'? 'text-emerald-700': 'text-slate-400'}`}>{message.status === 'applied' ? tl("Testo inserito · Ctrl+Z per annullare") : tl("Proposta scartata")}</p>
                    )}
                  </div>
                ) : message.proposal && message.proposal.auto_apply ? (
                  <div className="mt-3 overflow-hidden rounded-xl border border-violet-200 bg-white text-slate-700">
                    <div className="flex items-center gap-1.5 bg-violet-50 px-3 py-2 text-[10px] font-semibold text-violet-700">
                      <ImageIcon className="h-3.5 w-3.5" />{message.proposal.image_mode === 'edit' ? tl("Immagine modificata") : tl("Nuova immagine")}
                    </div>
                    <img
                      src={String((message.proposal.replacement_block as { content?: string } | undefined)?.content || '')}
                      alt=""
                      className="max-h-48 w-full bg-slate-100 object-contain"
                    />
                    {message.status === 'applied' ? (
                      <div className="flex items-center justify-between gap-2 border-t border-slate-200 px-3 py-2">
                        <span className="text-[10px] font-semibold text-emerald-700">{tl("Sostituita nella slide")}</span>
                        <button type="button" onClick={() => restorePreviousImage(message)} className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-100">
                          <Undo2 className="h-3.5 w-3.5" />{tl("Ripristina precedente")}
                        </button>
                      </div>
                    ) : (
                      <p className="border-t border-slate-200 px-3 py-2 text-[10px] font-semibold text-slate-400">{tl("Immagine precedente ripristinata")}</p>
                    )}
                  </div>
                ) : message.proposal && (
                  <div className="mt-3 overflow-hidden rounded-xl border border-slate-200 bg-slate-50 text-slate-700">
                    {message.slidePairs?.length ? (
                      <SlideProposalPreview
                        pairs={message.slidePairs}
                        format={dims && dims.width / dims.height < 1.5 ? '4:3' : '16:9'}
                        pending={message.status === 'pending'}
                        onApply={() => applyProposal(message)}
                        onReject={() => updateProposalStatus(message.id, 'rejected')}
                      />
                    ) : (
                    <div className="grid grid-cols-2 divide-x divide-slate-200">
                      <div className="min-w-0 p-2.5"><p className="mb-1 text-[9px] font-semibold text-red-600">{tl("Prima")}</p><p className="line-clamp-5 whitespace-pre-wrap text-[11px] leading-4">{message.beforePreview}</p></div>
                      <div className="min-w-0 p-2.5"><p className="mb-1 text-[9px] font-semibold text-sky-700">{tl("Proposta")}</p><p className="line-clamp-5 whitespace-pre-wrap text-[11px] leading-4">{proposalPreview(message.proposal)}</p></div>
                    </div>
                    )}
                    {message.status === 'pending' ? (
                      <div className="flex gap-2 border-t border-slate-200 bg-white p-2">
                        <button type="button" onClick={() => updateProposalStatus(message.id, 'rejected')} className="h-9 flex-1 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600 hover:bg-slate-50">{tl("Rifiuta")}</button>
                        <button type="button" onClick={() => applyProposal(message)} className="flex h-9 flex-1 items-center justify-center gap-1.5 rounded-xl bg-slate-950 text-xs font-semibold text-white hover:bg-slate-800"><Check className="h-3.5 w-3.5" />{tl("Applica")}</button>
                      </div>
                    ) : (
                      <p className={`border-t border-slate-200 px-3 py-2 text-[10px] font-semibold ${message.status === 'applied'? 'text-emerald-700': 'text-slate-400'}`}>{message.status === 'applied' ? tl("Modifica applicata") : tl("Proposta rifiutata")}</p>
                    )}
                    {message.placeholders && !message.images && (
                      <div className="flex items-center gap-2 border-t border-slate-200 bg-violet-50 px-3 py-2 text-[11px] text-violet-900">
                        <ImageIcon className="h-3.5 w-3.5 shrink-0" />
                        <span className="flex-1">{tl("{0} segnaposto con il prompt: clicca «Genera immagine» sulla slide, o generale tutte ora.", message.placeholders.length)}</span>
                        {onPatchImage && <button type="button" onClick={() => generateAll(message)} className="shrink-0 rounded-lg bg-violet-600 px-2.5 py-1 font-semibold text-white hover:bg-violet-700">{tl("Genera tutte")}</button>}
                      </div>
                    )}
                    {message.images && (
                      <p className="flex items-center gap-1.5 border-t border-slate-200 bg-white px-3 py-2 text-[11px] font-semibold text-slate-600">
                        {message.images.done < message.images.total
                          ? <><Loader2 className="h-3.5 w-3.5 animate-spin text-violet-600" />{tl("Genero le immagini {0}/{1}…", message.images.done, message.images.total)}</>
                          : <><ImageIcon className="h-3.5 w-3.5 text-emerald-600" />{message.images.failed
                            ? tl("{0} immagini generate e inserite, {1} non generate: sul segnaposto resta il prompt, riprova da lì", message.images.total - message.images.failed, message.images.failed)
                            : tl("✓ {0} immagini generate e inserite nelle slide", message.images.total)}</>}
                      </p>
                    )}
                  </div>
                )}
            </AssistantBubble>
          )
        })}
        {loading && <div className="flex items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs font-medium text-amber-900"><Loader2 className="h-4 w-4 animate-spin" />{agentAbortRef.current && <button type="button" onClick={() => agentAbortRef.current?.abort()} className="order-last ml-auto shrink-0 rounded-lg px-2 py-0.5 text-[11px] font-semibold hover:bg-amber-100">{tl("Interrompi")}</button>}{retryNotice || (isDocument ? tl("Sto lavorando sul documento… i testi lunghi richiedono un po’ di tempo") : activeContext && isImageBlockTarget(activeContext) ? tl("Sto preparando l’immagine… può richiedere fino a un minuto") : tl("Gli agenti stanno preparando la proposta…"))}</div>}
        <div ref={bottomRef} />
      </AssistantLog>

      <AssistantComposer
        textareaRef={composerRef}
        value={input}
        onChange={setInput}
        onSubmit={() => void send()}
        onKeyDown={(event) => { if (onHistoryKey(event)) event.preventDefault() }}
        busy={loading}
        rows={3}
        sendLabel={isDocument ? tl("Invia") : tl("Invia modifica")}
        placeholder={activeContext ? (isDocument ? (selectionContext ? tl("Es. «Espandi con un esempio concreto»") : tl("Es. «Continua» o «Scrivi una conclusione»")) : tl("Chiedi una modifica…")) : tl("Seleziona prima un contenuto…")}
        // Own mic beside Send: the global dictation mic skips composers that ship one, so they never overlap.
        trailing={<VoiceRecorder compact onInsertText={(text) => { setInput((current) => current.trim() ? `${current.trimEnd()} ${text}` : text); composerRef.current?.focus() }} />}
      >
        {isDocument && !loading && (
          <AssistantSuggestions items={(selectionContext ? SELECTION_SUGGESTIONS : CURSOR_SUGGESTIONS).map(([label, prompt]) => ({ label, icon: <Sparkles />, onClick: () => void send(prompt) }))} />
        )}
      </AssistantComposer>
    </AssistantPanel>
  )
}

const ANALYSIS_SECTIONS: Array<{ key: 'formatting' | 'structure' | 'content' | 'language'; label: string }> = [
  { key: 'formatting', label: tl("Formattazione") },
  { key: 'structure', label: tl("Struttura") },
  { key: 'content', label: tl("Contenuto") },
  { key: 'language', label: tl("Lingua e stile") },
]

/** Structured review: scores, strengths, issues with fixes per area, priorities and one-click follow-ups. */
function AnalysisCard({ analysis, applied, loading, onApplyFormatting, onSuggestion }: {
  analysis: Analysis
  applied: boolean
  loading: boolean
  onApplyFormatting?: () => void
  onSuggestion: (text: string) => void
}) {
  const scores = Object.entries(analysis.scores || {})
  return (
    <div className="mt-3 space-y-2.5 text-slate-700">
      {scores.length > 0 && (
        <div className="grid grid-cols-2 gap-1.5">
          {scores.map(([label, value]) => (
            <div key={label} className="rounded-lg bg-slate-50 px-2 py-1.5">
              <div className="flex items-center justify-between text-[10px] font-semibold text-slate-500"><span className="truncate">{label}</span><span>{value}/5</span></div>
              <div className="mt-1 h-1 rounded-full bg-slate-200"><div className="h-1 rounded-full bg-violet-500" style={{ width: `${(value / 5) * 100}%` }} /></div>
            </div>
          ))}
        </div>
      )}
      {analysis.strengths.length > 0 && (
        <div>
          <p className="text-[10px] font-semibold text-emerald-700">{tl("Punti di forza")}</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-4">{analysis.strengths.map((item) => <li key={item}>{item}</li>)}</ul>
        </div>
      )}
      {ANALYSIS_SECTIONS.map(({ key, label }) => analysis[key].length > 0 && (
        <details key={key} open={key === 'formatting' || key === 'content'} className="rounded-xl border border-slate-200 bg-white">
          <summary className="cursor-pointer px-3 py-2 text-[11px] font-semibold text-slate-600">{label} · {analysis[key].length}</summary>
          <ul className="space-y-2 border-t border-slate-100 px-3 py-2">
            {analysis[key].map((item, index) => (
              <li key={index}>
                <p className="font-semibold text-slate-800">{item.issue}</p>
                {item.fix && <p className="mt-0.5 text-slate-600">→ {item.fix}</p>}
              </li>
            ))}
          </ul>
        </details>
      ))}
      {analysis.priorities.length > 0 && (
        <div>
          <p className="text-[10px] font-semibold text-violet-700">{tl("Priorità")}</p>
          <ol className="mt-1 list-decimal space-y-0.5 pl-4">{analysis.priorities.map((item) => <li key={item}>{item}</li>)}</ol>
        </div>
      )}
      {onApplyFormatting && analysis.operations.length > 0 && (
        <button type="button" disabled={applied || loading} onClick={onApplyFormatting} className="flex h-9 w-full items-center justify-center gap-1.5 rounded-xl bg-slate-950 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-40">
          <Check className="h-3.5 w-3.5" />{applied ? tl("Formattazione applicata") : tl("Applica la formattazione consigliata")}
        </button>
      )}
      {analysis.suggestions.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {analysis.suggestions.map((text) => (
            <button key={text} type="button" disabled={loading} onClick={() => onSuggestion(text)} className="rounded-full border border-slate-200 bg-white px-2.5 py-1 text-left text-[11px] font-semibold text-slate-600 transition hover:border-violet-300 hover:text-violet-700 disabled:opacity-40">{text}</button>
          ))}
        </div>
      )}
    </div>
  )
}
