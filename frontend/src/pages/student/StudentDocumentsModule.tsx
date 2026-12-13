import { motion, useReducedMotion } from 'framer-motion'
import { useSlideRailDrag } from '@/hooks/useSlideRailDrag'
import { rememberSlide, recalledSlideIndex } from '@/lib/slideNavigation'
import { useAuthStore } from '@/stores/auth'
import DuplicateDocumentButton from '@/components/documents/DuplicateDocumentButton'
import { InteractiveHtmlFrame } from '@/components/documents/InteractiveHtmlFrame'
import { OfflineCopyBar, type OfflineCopies } from '@/components/documents/OfflineCopyBar'
import { lessonMarkdownToHtml } from '@/lib/docMarkdown'
import { SearchPill } from '@/design/primitives/SearchPill'
import { NewBadge } from '@/design/primitives/Badge'
import { Calendar } from '@/components/icons'
import { useState, useRef, useEffect, useCallback } from 'react'
import { useMobile } from '@/hooks/useMobile'
import { Button } from '@/components/ui/button'
import { Copy, Layers, Plus, Save, Sparkles, Trash2, Monitor, FileText, ChevronLeft, ChevronRight, Send, CheckCircle, FileSpreadsheet, BookOpen, PenTool, Share2, User, Clock, MonitorPlay, X, Loader2, FileUp, PanelTop, ShieldCheck } from '@/components/icons'
import { studentApi, filesApi } from '@/lib/api'
import { DOCUMENT_IMPORT_ACCEPT, downloadExportedDocument, isSupportedDocumentFile } from '@/lib/documentFiles'
import { printSlidesAsPdf } from '@/lib/slidesPdf'
import { DocumentShareButton } from '@/components/documents/DocumentShareButton'
import { useToast } from '@/components/ui/use-toast'
import { SlideEditor, SlideBlock, SlideBlockType, SlideSnapOptions, DEFAULT_SLIDE_SNAP_OPTIONS } from '@/components/SlideEditor'
import { createShapeBlock, applyStyleToBlocks, applyBlockGroupReplacement, blockGroupAssistTarget } from '@/lib/slideBlocks'
import { arrangeBlocks, groupBlocks, ungroupBlocks, applyTextStyleToSimilar, type ArrangeOp } from '@/lib/slideShapes'
import { RichTextEditor } from '@/components/RichTextEditor'
import { UnifiedToolbar } from '@/components/UnifiedToolbar'
import { SheetChartConfig, SheetCellStyles, SheetDimensions, SpreadsheetEditor } from '@/components/SpreadsheetEditor'
import { CollaborativeCanvas } from '@/components/CollaborativeCanvas'
import { Editor } from '@tiptap/react'
import { useTranslation } from 'react-i18next'
import DocumentAgentChat, { type DocumentAssistContext } from '@/components/documents/DocumentAgentChat'
import AuthenticatedWritingBar from '@/components/documents/AuthenticatedWritingBar'
import { authenticatedWritingApi } from '@/lib/authenticatedWriting'
import WritingTaskBanner from '@/components/documents/WritingTaskBanner'
import { useQueryClient } from '@tanstack/react-query'
import DocumentPageWidget from '@/components/documents/DocumentPageWidget'
import DocumentOutline from '@/components/documents/DocumentOutline'
import { DocumentRuler } from '@/components/documents/DocumentRuler'
import { DocumentPageDecorations } from '@/components/documents/DocumentPageDecorations'
import { DocumentHeaderFooterDialog } from '@/components/documents/DocumentHeaderFooterDialog'
import { DEFAULT_HEADER_FOOTER, readHeaderFooter, type HeaderFooterConfig } from '@/lib/documentHeaderFooter'
import { applyFormatOperations, type FormatOperation, type FormatRange } from '@/lib/documentFormatOps'
import { applyWriteProposal, buildAnalysisText, buildPlanStats, buildWritingContext, type WriteProposal } from '@/lib/documentWriting'
import { SlideLayersPanel } from '@/components/documents/SlideLayersPanel'
import { SlideImageAdder, SlideLayoutPanel } from '@/components/presentation/SlideLayoutPanel'
import { applyAgentPatch, type AgentPatch } from '@/lib/presentationStudio'
import DocumentThumbnail from '@/components/documents/DocumentThumbnail'
import DocumentOpenModal, { type OpenableDocument } from '@/components/documents/DocumentOpenModal'
import { DocumentEditorHeader, HeaderExportMenu, HeaderAssistantButton, HeaderIconButton, HeaderPageSetupMenu, HeaderToolDivider } from '@/components/documents/DocumentEditorHeader'
import { collectDocumentColors } from '@/components/ui/ColorPicker'
import PresentationStudio from '@/components/presentation/PresentationStudio'
import PresentationDeckTools from '@/components/presentation/PresentationDeckTools'
import { useResourcePresence } from '@/hooks/useResourcePresence'
import PresenceAvatars from '@/components/PresenceAvatars'
import SlideStyleDialog from '@/components/presentation/SlideStyleDialog'
import { withImage, withSlideBlocks, type DeckTheme, type RenderedDeck, type StudioSlide } from '@/lib/presentationStudio'
import { DEFAULT_DOCUMENT_MARGINS, DEFAULT_PAGE_SETUP, documentRow, documentRulingBackground, documentUsableHeight, pageDimensions, readDocumentAgentPreference, readDocumentMargins, readPageSetup, saveDocumentAgentPreference, withPageBreaks, type PageSetup } from '@/lib/documentPage'
import { isNativeUndoTarget, useUndoHistory } from '@/hooks/useUndoHistory'
import { tl } from '@/i18n/tl'
import { DOCUMENT_TARGETS, takeHandoff } from '@/lib/platformHandoff'

// Types
type Format = 'a4' | '16:9' | '4:3'
type EditorMode = 'slides' | 'document' | 'sheet' | 'canvas' | 'pdf' | 'web'
type Block = SlideBlock

interface Slide {
  id: string
  title: string
  blocks: Block[]
  backgroundColor?: string
  speakerNotes?: string
  /** Presentation Studio slides keep their layout + structured content (see lib/presentationStudio). */
  layout?: StudioSlide['layout']
  content?: Record<string, unknown>
  customized?: boolean
}

interface DocumentHeader {
  title: string
  subtitle: string
  logoUrl: string
}

interface Document {
  id: string
  title: string
  format: Format
  slides: Slide[]
  /** Deck theme (Presentation Studio); colours are re-resolved server-side. */
  theme?: DeckTheme
  textContent?: string
  header?: DocumentHeader
  headerFooter?: HeaderFooterConfig
  sheetData?: string[][]
  sheetChart?: SheetChartConfig
  sheetStyles?: SheetCellStyles
  sheetDimensions?: SheetDimensions
  canvasContent?: string
  webUrl?: string
  source?: { filename?: string; extension?: string; mimeType?: string; fileId?: string; url?: string; preservedOriginal?: boolean }
  /** Published interactive pages: printable PDF and offline copy. */
  offline?: OfflineCopies
}

interface DraftDocument {
  id: string
  title: string
  type: 'presentation' | 'document' | 'sheet' | 'canvas'
  updatedAt: string
  contentJson: string
  /** «Scrittura autenticata»: keyboard-only, no AI, writing log on the server. */
  authenticated?: boolean
  sealedAt?: string | null
  /** «Tema» task this authenticated draft answers: its prompt is pinned under the toolbar, sealing hands it in. */
  taskId?: string | null
}

interface LessonDocument {
  id: string
  taskId: string
  title: string
  type: 'presentation' | 'document' | 'sheet' | 'canvas' | 'pdf' | 'web'
  updatedAt: string
  contentJson: string
  authorName: string
  udaFolder?: string
  fileUrl?: string
  mimeType?: string
}

interface StudentTask {
  id: string
  title: string
  task_type: string
  content_json: string | null
  created_at: string
  author_name?: string
  uda_folder?: string
  submission?: {
    id: string
    content_json?: string | null
    submitted_at?: string
    correction?: DocumentCorrection | null
  } | null
}

interface DocumentCorrection {
  status: 'pending' | 'accepted'
  original_content_json: string
  suggested_content_json: string
  teacher_id?: string
  teacher_name?: string
  updated_at?: string
  accepted_at?: string
}

interface SubmittedDocument {
  id: string
  taskId: string
  submissionId: string
  title: string
  type: 'presentation' | 'document' | 'sheet' | 'canvas'
  updatedAt: string
  contentJson: string
  correction?: DocumentCorrection | null
}

interface PresentationTemplate {
  id: string
  name: string
  format: Format
  slides: Slide[]
}

// Format dimensions
const FORMAT_DIMENSIONS = {
  '16:9': { width: 960, height: 540, label: tl("16:9 (Presentazione)") },
  '4:3': { width: 800, height: 600, label: '4:3 (Standard)' },
  'a4': { width: 794, height: 1123, label: tl("A4 (Documento)") }
}

const DOC_PAGE_GAP = 28
const EMPTY_DOC_HTML = '<p></p>'
const DEFAULT_SHEET_DATA = Array.from({ length: 20 }, () => Array.from({ length: 8 }, () => ''))
const DEFAULT_SHEET_CHART: SheetChartConfig = {
  type: 'line',
  title: tl("Grafico tabella"),
  xCol: 0,
  yCol: 1,
  showRegression: true,
}
const DEFAULT_CANVAS_CONTENT = JSON.stringify({ type: 'canvas_v1', items: [] })
const PRESENTATION_TEMPLATE_STORAGE_KEY = 'student-presentation-templates:v1'
const isFullHtmlDocument = (value?: string | null) => {
  if (!value) return false
  const trimmed = value.trim().toLowerCase()
  return trimmed.startsWith('<!doctype html') || trimmed.startsWith('<html')
}

const cloneBlocks = (blocks: Block[]) =>
  blocks.map(block => ({ ...block, id: crypto.randomUUID(), style: { ...block.style } } as Block))

const cloneSlides = (slides: Slide[]) =>
  slides.map((slide, index) => ({
    ...slide,
    id: crypto.randomUUID(),
    title: slide.title || `Slide ${index + 1}`,
    blocks: cloneBlocks(slide.blocks || []),
  }))

interface StudentDocumentsModuleProps {
  sessionId: string
  openLessonTaskId?: string | null
  readOnlyCatalog?: boolean
}

export default function StudentDocumentsModule({ sessionId, openLessonTaskId, readOnlyCatalog = false }: StudentDocumentsModuleProps) {
  const { toast } = useToast()
  const queryClient = useQueryClient()
  const viewerId = useAuthStore(state => `student:${state.studentSession?.student_id || 'anonymous'}`)
  const reducedMotion = useReducedMotion()
  const { t, i18n } = useTranslation()
  const isEnglishUi = i18n.resolvedLanguage?.startsWith('en') ?? false
  const dateLocale = isEnglishUi ? 'en-GB' : 'it-IT'
  const defaultDocumentTitle = t('documents.default_document_title')
  const defaultPresentationTitle = t('documents.default_presentation_title')
  const defaultSheetTitle = isEnglishUi ? 'New Table' : 'Nuova Tabella'
  const filenamePlaceholder = t('documents.filename_placeholder')
  const { isMobile } = useMobile()
  const [headerCollapsed, setHeaderCollapsed] = useState(false)

  // State
  const [mode, setMode] = useState<EditorMode>('document')
  const [document, setDocument] = useState<Document>({
    id: crypto.randomUUID(),
    title: defaultDocumentTitle,
    format: 'a4',
    slides: [
      { id: crypto.randomUUID(), title: 'Slide 1', blocks: [] }
    ],
    textContent: EMPTY_DOC_HTML,
    header: { title: '', subtitle: '', logoUrl: '' },
    sheetData: DEFAULT_SHEET_DATA,
    sheetChart: DEFAULT_SHEET_CHART,
    canvasContent: DEFAULT_CANVAS_CONTENT,
    webUrl: '',
  })

  // Sidebar State
  const [showSidebar, setShowSidebar] = useState(true)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  const [draftDocuments, setDraftDocuments] = useState<DraftDocument[]>([])
  const [lessonDocuments, setLessonDocuments] = useState<LessonDocument[]>([])
  const [lessonsLoaded, setLessonsLoaded] = useState(false)
  const [submittedDocuments, setSubmittedDocuments] = useState<SubmittedDocument[]>([])
  const [docSearch, setDocSearch] = useState('')
  const [docTypeFilter, setDocTypeFilter] = useState<'all' | 'document' | 'presentation' | 'sheet' | 'canvas' | 'pdf' | 'web'>('all')
  const [catalogRefreshKey, setCatalogRefreshKey] = useState(0)
  const isCatalogGrid = true
  const [draftId, setDraftIdState] = useState<string | null>(null)
  const documentPresence = useResourcePresence('document', draftId, 'student')
  const draftIdRef = useRef<string | null>(null)
  const draftSavePromiseRef = useRef<Promise<string | null>>(Promise.resolve(null))
  const activeDocumentIdRef = useRef(document.id)
  activeDocumentIdRef.current = document.id
  const setDraftId = useCallback((id: string | null) => { draftIdRef.current = id; setDraftIdState(id) }, [])
  const [isReadOnlyLesson, setIsReadOnlyLesson] = useState(false)
  const [activeLessonTaskId, setActiveLessonTaskId] = useState<string | null>(null)
  const [activeSubmittedDocument, setActiveSubmittedDocument] = useState<SubmittedDocument | null>(null)
  const [isCorrectionPreview, setIsCorrectionPreview] = useState(false)
  const [isAcceptingCorrection, setIsAcceptingCorrection] = useState(false)
  const activeDraft = draftId ? draftDocuments.find(item => item.id === draftId) : undefined
  const authenticatedMode = Boolean(activeDraft?.authenticated)
  const authenticatedSealed = Boolean(activeDraft?.sealedAt)
  const isEditorReadOnly = isReadOnlyLesson || Boolean(activeSubmittedDocument) || authenticatedSealed

  const uniqueDocumentTitle = (base: string) => {
    const used = new Set([...draftDocuments, ...lessonDocuments, ...submittedDocuments].map(item => item.title.trim().toLocaleLowerCase()))
    if (!used.has(base.toLocaleLowerCase())) return base
    let suffix = 2
    while (used.has(`${base} (${suffix})`.toLocaleLowerCase())) suffix += 1
    return `${base} (${suffix})`
  }

  // Editor State
  const [editor, setEditor] = useState<Editor | null>(null)

  // Slide Editor State
  const [currentSlideIndex, setCurrentSlideIndex] = useState(0)
  const applySlidesSnapshot = useCallback((slides: Slide[]) => {
    setDocument(prev => ({ ...prev, slides }))
    setCurrentSlideIndex(index => Math.max(0, Math.min(index, slides.length - 1)))
  }, [])
  // Deck-level undo/redo (blocks, slides, layout). Text typed inside a slide box has its own
  // TipTap history, so Ctrl+Z there stays native.
  const slideHistory = useUndoHistory(document.slides, applySlidesSnapshot, { resetKey: document.id })
  useEffect(() => {
    if (mode !== 'slides') return
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || isNativeUndoTarget(event.target)) return
      const key = event.key.toLowerCase()
      const wantsRedo = (key === 'z' && event.shiftKey) || key === 'y'
      if (key !== 'z' && key !== 'y') return
      event.preventDefault()
      if (wantsRedo) slideHistory.redo()
      else slideHistory.undo()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [mode, slideHistory])
  const [scale, setScale] = useState(1)
  const [mobileSlideScale, setMobileSlideScale] = useState(1)
  const [docScale, setDocScale] = useState(1)
  const [docMargins, setDocMargins] = useState(DEFAULT_DOCUMENT_MARGINS)
  const [pageSetup, setPageSetup] = useState<PageSetup>(DEFAULT_PAGE_SETUP)
  const docPage = pageDimensions(pageSetup)
  // Baseline grid: one row = the document line spacing; each sheet holds a whole number of rows.
  const docRow = documentRow(pageSetup)
  const [documentPageCount, setDocumentPageCount] = useState(1)
  const [showRuledLines, setShowRuledLines] = useState(false)
  const [selectedBlockId, setSelectedBlockId] = useState<string | null>(null)
  const [selectedBlockIds, setSelectedBlockIds] = useState<string[]>([])
  // Any external single-selection change (slide switch, AI apply, layers panel…) resets the multi-selection.
  useEffect(() => {
    setSelectedBlockIds(ids => !selectedBlockId ? [] : ids.includes(selectedBlockId) ? ids : [selectedBlockId])
  }, [selectedBlockId])
  const [selectedSlideIds, setSelectedSlideIds] = useState<string[]>([])
  const [snapOptions, setSnapOptions] = useState<SlideSnapOptions>(DEFAULT_SLIDE_SNAP_OPTIONS)
  const [activeBlockEditor, setActiveBlockEditor] = useState<Editor | null>(null)
  const [layersPanelOpen, setLayersPanelOpen] = useState(false)
  const [layoutPanelOpen, setLayoutPanelOpen] = useState(false)
  const [slideStyleOpen, setSlideStyleOpen] = useState(false)

  // Refs
  const canvasRef = useRef<HTMLDivElement>(null)
  const mobileSlidesViewportRef = useRef<HTMLDivElement>(null)
  const documentPageRef = useRef<HTMLDivElement>(null)
  const docScrollRef = useRef<HTMLDivElement>(null)
  const [headerFooterDialog, setHeaderFooterDialog] = useState<'header' | 'footer' | null>(null)
  const [headerFooterTab, setHeaderFooterTab] = useState<'header' | 'footer'>('header')
  const toolbarHostRef = useRef<HTMLDivElement>(null)

  // UI State
  const [showSubmitModal, setShowSubmitModal] = useState(false)
  const [showNewModal, setShowNewModal] = useState(false)
  const [showPresentationStudio, setShowPresentationStudio] = useState(false)
  // Brief handed over by the chatbot (agentic hand-off).
  const [studioTopic, setStudioTopic] = useState<string | undefined>()
  const [agentInitialPrompt, setAgentInitialPrompt] = useState<string | undefined>()
  const [documentToOpen, setDocumentToOpen] = useState<{ document: OpenableDocument; onEdit?: () => void | Promise<void>; editLabel?: string } | null>(null)
  const [aiPanelAnchor, setAiPanelAnchor] = useState<{ x: number; y: number } | null>(null)
  const [viewMode, setViewMode] = useState<'list' | 'editor'>('list')
  const [presentationTemplates, setPresentationTemplates] = useState<PresentationTemplate[]>([])
  const [presentationChatOpen, setPresentationChatOpenRaw] = useState(readDocumentAgentPreference)
  const setPresentationChatOpen = useCallback((next: boolean | ((value: boolean) => boolean)) => {
    setPresentationChatOpenRaw((value) => {
      const resolved = typeof next === 'function' ? next(value) : next
      saveDocumentAgentPreference(resolved)
      return resolved
    })
  }, [])
  const [documentSelection, setDocumentSelection] = useState<{ from: number; to: number; text: string } | null>(null)
  const [documentImporting, setDocumentImporting] = useState(false)
  const [documentDragActive, setDocumentDragActive] = useState(false)
  const [documentExporting, setDocumentExporting] = useState(false)
  const documentFileInputRef = useRef<HTMLInputElement>(null)

  const currentSlide = document.slides?.[currentSlideIndex] || { id: 'fallback', title: 'Slide', blocks: [] }
  /** Layout editor / «+» image: the server returns the whole re-rendered slide (new block ids). */
  const replaceStudioSlide = (next: StudioSlide) => {
    setDocument(current => ({ ...current, slides: current.slides.map(slide => slide.id === next.id ? { ...slide, ...next } as typeof slide : slide) }))
    setSelectedBlockId(null)
    setSelectedBlockIds([])
  }
  const selectedBlock = currentSlide.blocks.find(b => b.id === selectedBlockId)
  const documentAssistContext: DocumentAssistContext | null = (() => {
    if (mode === 'document') {
      return {
        id: `document-${document.id}`,
        kind: 'document',
        label: isEnglishUi ? 'Whole document' : 'Tutto il documento',
        detail: `${document.title} · ${documentPageCount} ${isEnglishUi ? (documentPageCount === 1 ? 'page' : 'pages') : (documentPageCount === 1 ? 'pagina' : 'pagine')}`,
        target: {},
        resolveTarget: () => ({ html: editor?.getHTML() ?? document.textContent ?? '' }),
        beforePreview: `${document.title} · ${documentPageCount} ${isEnglishUi ? 'pages' : 'pagine'}`,
      }
    }
    const groupBlocks = currentSlide.blocks.filter(b => selectedBlockIds.includes(b.id))
    if (mode === 'slides' && groupBlocks.length > 1) {
      const summary = groupBlocks.map(b => b.type === 'text' ? b.content.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() : b.type).join(' · ')
      return {
        id: `blocks-${currentSlideIndex}-${groupBlocks.map(b => b.id).join('-')}`,
        kind: 'slide_blocks',
        label: isEnglishUi ? `Selected group (${groupBlocks.length} objects)` : `Gruppo selezionato (${groupBlocks.length} oggetti)`,
        detail: summary,
        target: blockGroupAssistTarget(currentSlide, currentSlideIndex, groupBlocks.map(b => b.id), { title: document.title, theme: document.theme }),
        beforePreview: `${groupBlocks.length} ${isEnglishUi ? 'objects' : 'oggetti'}\n${summary}`,
      }
    }
    if (mode === 'slides' && selectedBlock) {
      const detail = selectedBlock.type === 'text'
        ? selectedBlock.content
        : selectedBlock.type === 'image'
          ? (isEnglishUi ? 'Selected image' : 'Immagine selezionata')
          : `${isEnglishUi ? 'Selected shape' : 'Forma selezionata'} (${selectedBlock.type})`
      return {
        id: `block-${currentSlideIndex}-${selectedBlock.id}`,
        kind: 'slide_block',
        label: isEnglishUi ? 'Slide object' : 'Oggetto della slide',
        detail,
        target: {
          block: selectedBlock, block_id: selectedBlock.id, slide_index: currentSlideIndex, slide_title: currentSlide.title,
          // An image is regenerated/edited from what the slide says, in the deck's style.
          ...(selectedBlock.type === 'image' ? {
            deck_title: document.title,
            theme: document.theme,
            slide_context: currentSlide.blocks.filter(b => b.type === 'text').map(b => b.content.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()).filter(Boolean).join(' · ').slice(0, 1500),
          } : {}),
        },
        beforePreview: selectedBlock.content || selectedBlock.type,
      }
    }
    if (mode === 'slides') {
      return {
        id: `slide-${currentSlideIndex}-${currentSlide.id}`,
        kind: 'slide',
        label: isEnglishUi ? 'Current slide' : 'Slide corrente',
        detail: `${currentSlideIndex + 1}. ${currentSlide.title}`,
        target: { slide: currentSlide, slide_index: currentSlideIndex, theme: document.theme },
        beforePreview: `${currentSlide.title}\n${currentSlide.blocks.length} oggetti`,
      }
    }
    return null
  })()
  const presentationAssistContext: DocumentAssistContext | null = mode === 'slides' ? {
    id: `presentation-${document.id}-${document.slides.length}`,
    kind: 'presentation',
    label: isEnglishUi ? 'Whole presentation' : 'Intera presentazione',
    detail: `${document.title} · ${document.slides.length} slide`,
    target: { title: document.title, format: document.format, slides: document.slides, theme: document.theme },
    beforePreview: `${document.title}\n${document.slides.length} slide`,
  } : null
  const selectedSlides = document.slides.filter((slide) => selectedSlideIds.includes(slide.id))
  const textSelectionAssistContext: DocumentAssistContext | null = mode === 'document' && documentSelection ? {
    id: `text-${documentSelection.from}-${documentSelection.to}-${documentSelection.text}`,
    kind: 'selected_text',
    label: isEnglishUi ? 'Selected text' : 'Testo selezionato',
    detail: documentSelection.text,
    target: { text: documentSelection.text, from: documentSelection.from, to: documentSelection.to },
    beforePreview: documentSelection.text,
  } : null
  const selectionAssistContext: DocumentAssistContext | null = textSelectionAssistContext ?? (mode === 'slides' && selectedSlides.length > 1 ? {
    id: `slide-selection-${selectedSlides.map((slide) => slide.id).join('-')}`,
    kind: 'presentation',
    label: isEnglishUi ? 'Selected slides' : 'Slide selezionate',
    detail: selectedSlides.map((slide, index) => `${document.slides.indexOf(slide) + 1}. ${slide.title || `Slide ${index + 1}`}`).join(' · '),
    target: {
      title: document.title,
      format: document.format,
      slides: selectedSlides,
      selected_slide_ids: selectedSlides.map((slide) => slide.id),
      slide_indexes: selectedSlides.map((slide) => document.slides.indexOf(slide)),
      theme: document.theme,
    },
    beforePreview: `${selectedSlides.length} ${isEnglishUi ? 'selected slides' : 'slide selezionate'}`,
  } : null)

  useEffect(() => { if (!showPresentationStudio) setStudioTopic(undefined) }, [showPresentationStudio])

  // Agentic hand-off from the chatbot: open the right editor with the first brief already in.
  useEffect(() => {
    const handoff = takeHandoff([...DOCUMENT_TARGETS])
    if (!handoff) return
    if (handoff.target === 'presentation') {
      setStudioTopic(handoff.brief)
      setShowPresentationStudio(true)
    } else if (handoff.target === 'document') {
      createNewDocument()
      setAgentInitialPrompt(handoff.brief)
      setPresentationChatOpen(true)
    } else {
      createNewSheet()
      toast({ title: handoff.title || tl("Nuova tabella"), description: handoff.brief })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (!editor) return
    const trackSelection = () => {
      const { from, to } = editor.state.selection
      const text = editor.state.doc.textBetween(from, to, ' ').trim()
      if (text) setDocumentSelection({ from, to, text })
      else if (editor.isFocused) setDocumentSelection(null)
    }
    editor.on('selectionUpdate', trackSelection)
    return () => {
      editor.off('selectionUpdate', trackSelection)
    }
  }, [editor])

  useEffect(() => {
    if (mode !== 'slides' || !currentSlide.id) return
    // Drop ids of deleted slides; an empty selection stays empty (the open slide is highlighted separately).
    setSelectedSlideIds((previous) => {
      const availableIds = new Set(document.slides.map((slide) => slide.id))
      const validIds = previous.filter((id) => availableIds.has(id))
      return validIds.length === previous.length ? previous : validIds
    })
  }, [currentSlide.id, document.slides, mode])

  const assistRange = (target: DocumentAssistContext): FormatRange => {
    if (!editor || target.kind !== 'selected_text') return null
    const size = editor.state.doc.content.size
    const from = typeof target.target.from === 'number' ? target.target.from : 0
    const to = typeof target.target.to === 'number' ? target.target.to : size
    return { from: Math.max(0, Math.min(from, size)), to: Math.max(0, Math.min(to, size)) }
  }
  const assistTarget = (target: DocumentAssistContext) => ({
    kind: target.kind,
    from: typeof target.target.from === 'number' ? target.target.from : undefined,
    to: typeof target.target.to === 'number' ? target.target.to : undefined,
  })
  const getDocumentAssistStats = (target: DocumentAssistContext) => editor ? buildPlanStats(editor, document.title, assistTarget(target), assistRange(target)) : {}
  const getDocumentWritingContext = (target: DocumentAssistContext) => editor ? buildWritingContext(editor, document.title, assistTarget(target)) : {}
  const getDocumentAnalysisText = (target: DocumentAssistContext) => editor ? buildAnalysisText(editor, assistTarget(target)) : ''
  const applyDocumentAssistOperations = (operations: FormatOperation[], target: DocumentAssistContext) =>
    editor ? applyFormatOperations(editor, operations, assistRange(target)).lines : []

  const applyDocumentAgentProposal = (proposal: Record<string, unknown>) => {
    const clientContext = (proposal.client_context && typeof proposal.client_context === 'object')
      ? proposal.client_context as Record<string, unknown>
      : {}
    // Slide agent: order + changed/new slides + deck theme/title, applied in place (the user stays on their slide).
    if (proposal.kind === 'deck_patch' && proposal.patch && typeof proposal.patch === 'object') {
      const patch = proposal.patch as AgentPatch
      setDocument((current) => {
        const slides = applyAgentPatch(current.slides, patch as AgentPatch)
        return { ...current, slides, title: patch.title?.trim() ? patch.title : current.title, theme: patch.theme ?? current.theme }
      })
      setCurrentSlideIndex((index) => Math.max(0, Math.min(index, patch.order.length - 1)))
      setSelectedBlockId(null)
      return
    }
    if (proposal.kind === 'write' && editor && typeof proposal.html === 'string') {
      applyWriteProposal(editor, proposal as unknown as WriteProposal)
      setDocumentSelection(null)
      return
    }
    if (proposal.kind === 'document' && editor && typeof proposal.replacement_html === 'string') {
      const sentHtml = typeof clientContext.html === 'string' ? clientContext.html : null
      if (sentHtml !== null && sentHtml !== editor.getHTML()
        && !window.confirm(isEnglishUi ? 'The document changed after the request. Replace it anyway?' : 'Il documento è cambiato dopo la richiesta. Sostituirlo comunque?')) return
      editor.chain().focus().setContent(proposal.replacement_html, { emitUpdate: true }).run()
      setDocumentSelection(null)
      return
    }
    if (proposal.kind === 'selected_text' && editor && typeof proposal.replacement_text === 'string') {
      const from = typeof clientContext.from === 'number' ? clientContext.from : documentSelection?.from
      const to = typeof clientContext.to === 'number' ? clientContext.to : documentSelection?.to
      if (from === undefined || to === undefined) return
      editor.chain().focus().deleteRange({ from, to }).insertContent(proposal.replacement_text).run()
      setDocumentSelection(null)
      return
    }
    if (proposal.kind === 'slide_block' && proposal.replacement_block && typeof proposal.replacement_block === 'object') {
      const replacement = proposal.replacement_block as Block
      const targetBlockId = typeof clientContext.block_id === 'string' ? clientContext.block_id : selectedBlockId
      const targetSlideIndex = typeof clientContext.slide_index === 'number' ? clientContext.slide_index : currentSlideIndex
      if (!targetBlockId) return
      setDocument((current) => ({
        ...current,
        slides: current.slides.map((slide, slideIndex) => slideIndex === targetSlideIndex
          ? { ...slide, blocks: slide.blocks.map((block) => block.id === targetBlockId ? { ...replacement, id: block.id, zIndex: block.zIndex } : block) }
          : slide),
      }))
      return
    }
    if (proposal.kind === 'slide_blocks' && Array.isArray(proposal.replacement_blocks)) {
      const groupIds = Array.isArray(clientContext.block_ids) ? clientContext.block_ids.filter((id): id is string => typeof id === 'string') : []
      const targetSlideIndex = typeof clientContext.slide_index === 'number' ? clientContext.slide_index : currentSlideIndex
      const slide = document.slides[targetSlideIndex]
      if (!slide || !groupIds.length) return
      const before = new Set(slide.blocks.map(b => b.id))
      const nextBlocks = applyBlockGroupReplacement(slide.blocks, groupIds, proposal.replacement_blocks as Block[])
      setDocument((current) => ({
        ...current,
        slides: current.slides.map((item, slideIndex) => slideIndex === targetSlideIndex ? withSlideBlocks(item, nextBlocks) : item),
      }))
      // Keep the reworked group selected so it can be refined with a follow-up request.
      const group = new Set(groupIds)
      const nextGroup = nextBlocks.filter(b => group.has(b.id) || !before.has(b.id)).map(b => b.id)
      if (targetSlideIndex === currentSlideIndex && nextGroup.length) {
        setSelectedBlockId(nextGroup[nextGroup.length - 1])
        setSelectedBlockIds(nextGroup)
      }
      return
    }
    if (proposal.kind === 'slide' && proposal.replacement_slide && typeof proposal.replacement_slide === 'object') {
      const replacement = proposal.replacement_slide as Slide
      const targetSlideIndex = typeof clientContext.slide_index === 'number' ? clientContext.slide_index : currentSlideIndex
      setDocument((current) => ({
        ...current,
        slides: current.slides.map((slide, index) => index === targetSlideIndex
          ? { ...replacement, id: slide.id }
          : slide),
      }))
      setSelectedBlockId(null)
      return
    }
    if (proposal.kind === 'presentation' && proposal.replacement_presentation && typeof proposal.replacement_presentation === 'object') {
      const replacement = proposal.replacement_presentation as Partial<Document>
      if (!Array.isArray(replacement.slides) || replacement.slides.length === 0) return
      const selectedIds = Array.isArray(clientContext.selected_slide_ids)
        ? clientContext.selected_slide_ids.filter((id): id is string => typeof id === 'string')
        : []
      if (selectedIds.length > 1) {
        const replacements = replacement.slides as Slide[]
        const replacementById = new Map(selectedIds.map((id, index) => [id, replacements[index]]))
        setDocument((current) => ({
          ...current,
          slides: current.slides.map((slide) => {
            const next = replacementById.get(slide.id)
            return next ? { ...next, id: slide.id } : slide
          }),
        }))
      } else {
        setDocument((current) => ({
          ...current,
          title: typeof replacement.title === 'string' && replacement.title.trim() ? replacement.title : current.title,
          format: replacement.format === '16:9' || replacement.format === '4:3' ? replacement.format : current.format,
          slides: replacement.slides as Slide[],
        }))
        setCurrentSlideIndex(0)
      }
      setSelectedBlockId(null)
    }
  }

  useEffect(() => {
    try {
      const raw = localStorage.getItem(PRESENTATION_TEMPLATE_STORAGE_KEY)
      if (!raw) return
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed)) setPresentationTemplates(parsed)
    } catch {
      setPresentationTemplates([])
    }
  }, [])

  const persistPresentationTemplates = (templates: PresentationTemplate[]) => {
    setPresentationTemplates(templates)
    localStorage.setItem(PRESENTATION_TEMPLATE_STORAGE_KEY, JSON.stringify(templates))
  }

  const createNewDocument = () => {
    const newDocId = crypto.randomUUID()
    setDocument({
      id: newDocId,
      title: uniqueDocumentTitle(defaultDocumentTitle),
      format: 'a4',
      slides: [],
      textContent: EMPTY_DOC_HTML,
      header: { title: '', subtitle: '', logoUrl: '' },
      sheetData: DEFAULT_SHEET_DATA,
      sheetChart: DEFAULT_SHEET_CHART,
      canvasContent: DEFAULT_CANVAS_CONTENT,
      webUrl: '',
    })
    setDocMargins(DEFAULT_DOCUMENT_MARGINS)
    setPageSetup(DEFAULT_PAGE_SETUP)
    setMode('document')
    setSubmitted(false)
    setCurrentSlideIndex(0)
    setSelectedBlockId(null)
    setDraftId(null)
    setIsReadOnlyLesson(false)
    setActiveLessonTaskId(null)
    setActiveSubmittedDocument(null)
    setIsCorrectionPreview(false)
    setViewMode('editor')
  }

  const createNewPresentation = () => {
    const newDocId = crypto.randomUUID()
    setDocument({
      id: newDocId,
      title: uniqueDocumentTitle(defaultPresentationTitle),
      format: '16:9',
      slides: [{ id: crypto.randomUUID(), title: 'Slide 1', blocks: [] }],
      textContent: '',
      sheetData: DEFAULT_SHEET_DATA,
      sheetChart: DEFAULT_SHEET_CHART,
      canvasContent: DEFAULT_CANVAS_CONTENT,
      webUrl: '',
    })
    setMode('slides')
    setSubmitted(false)
    setCurrentSlideIndex(0)
    setSelectedBlockId(null)
    setDraftId(null)
    setIsReadOnlyLesson(false)
    setActiveLessonTaskId(null)
    setActiveSubmittedDocument(null)
    setIsCorrectionPreview(false)
    setViewMode('editor')
  }

  const createPresentationFromStudio = (deck: RenderedDeck) => {
    setDocument({
      id: crypto.randomUUID(),
      title: uniqueDocumentTitle(deck.title || defaultPresentationTitle),
      format: deck.format,
      slides: deck.slides as Slide[],
      theme: deck.theme,
      textContent: '',
      sheetData: DEFAULT_SHEET_DATA,
      sheetChart: DEFAULT_SHEET_CHART,
      canvasContent: DEFAULT_CANVAS_CONTENT,
      webUrl: '',
    })
    setMode('slides')
    setSubmitted(false)
    setCurrentSlideIndex(0)
    setSelectedBlockId(null)
    setDraftId(null)
    setIsReadOnlyLesson(false)
    setActiveLessonTaskId(null)
    setActiveSubmittedDocument(null)
    setIsCorrectionPreview(false)
    setShowPresentationStudio(false)
    setViewMode('editor')
  }

  const createNewSheet = () => {
    setDocument({
      id: crypto.randomUUID(), title: uniqueDocumentTitle(defaultSheetTitle), format: 'a4', slides: [], textContent: '',
      sheetData: DEFAULT_SHEET_DATA, sheetChart: DEFAULT_SHEET_CHART, canvasContent: DEFAULT_CANVAS_CONTENT, webUrl: '',
    })
    setMode('sheet')
    setSubmitted(false)
    setDraftId(null)
    setIsReadOnlyLesson(false)
    setActiveLessonTaskId(null)
    setActiveSubmittedDocument(null)
    setIsCorrectionPreview(false)
    setViewMode('editor')
  }

  const buildNativeContentJson = (submission = false) => {
    const type = mode === 'slides' ? 'presentation' : mode === 'sheet' ? 'sheet' : mode === 'canvas' ? 'canvas' : 'document'
    const nativeContent = mode === 'slides'
        ? { type: submission ? 'student_presentation' : 'presentation_v2', format: document.format, title: document.title, slides: document.slides, ...(document.theme ? { theme: document.theme } : {}) }
        : mode === 'sheet'
          ? { type: submission ? 'student_sheet' : 'sheet_v1', title: document.title, data: document.sheetData || DEFAULT_SHEET_DATA, chart: document.sheetChart || DEFAULT_SHEET_CHART, styles: document.sheetStyles || {}, dimensions: document.sheetDimensions || {} }
          : mode === 'canvas'
            ? { ...JSON.parse(document.canvasContent || DEFAULT_CANVAS_CONTENT), type: submission ? 'student_canvas' : 'canvas_v1', title: document.title }
          : { type: submission ? 'student_document' : 'document_v1', title: document.title, htmlContent: document.textContent || '', header: document.header, headerFooter: document.headerFooter, margins: docMargins, page: pageSetup }
    return { type, contentJson: JSON.stringify({ ...nativeContent, ...(document.source ? { source: document.source, imported: true } : {}) }) }
  }

  const importDocumentFiles = async (files: File[]) => {
    const supported = files.filter(isSupportedDocumentFile)
    if (!supported.length) {
      toast({ title: isEnglishUi ? 'Unsupported format' : 'Formato non supportato', description: 'PDF, PPT/PPTX, DOC/DOCX, MD, XLS/XLSX, CSV', variant: 'destructive' })
      return
    }
    setDocumentImporting(true)
    try {
      let lastDraft: DraftDocument | null = null
      for (const file of supported) {
        const response = await filesApi.importDocument(file, sessionId)
        const imported: DraftDocument = { id: response.data.id, title: response.data.title, type: response.data.doc_type, updatedAt: response.data.updated_at, contentJson: response.data.content_json, authenticated: Boolean(response.data.authenticated), sealedAt: response.data.sealed_at ?? null }
        setDraftDocuments(previous => [imported, ...previous.filter(item => item.id !== imported.id)])
        lastDraft = imported
      }
      if (lastDraft) loadDraft(lastDraft)
      toast({ title: isEnglishUi ? 'Document imported' : 'Documento importato', description: isEnglishUi ? 'The original file was preserved.' : 'Il file originale è stato conservato.' })
    } catch (error: any) {
      toast({ title: isEnglishUi ? 'Import failed' : 'Importazione non riuscita', description: error?.response?.data?.detail || error?.message, variant: 'destructive' })
    } finally {
      setDocumentImporting(false)
      if (documentFileInputRef.current) documentFileInputRef.current.value = ''
    }
  }

  const exportCurrentDocument = async (targetFormat: 'pdf' | 'ppt' | 'pptx' | 'doc' | 'docx' | 'xlsx') => {
    setDocumentExporting(true)
    try {
      const { contentJson } = buildNativeContentJson(false)
      if (targetFormat === 'pdf' && mode === 'slides') {
        await printSlidesAsPdf(document.slides, document.format === '4:3' ? '4:3' : '16:9', document.title)
        return
      }
      const response = await filesApi.exportDocument({ title: document.title, content_json: mode === 'document' ? withPageBreaks(contentJson, editor?.view.dom as HTMLElement | undefined) : contentJson, target_format: targetFormat })
      downloadExportedDocument(response.data, document.title, targetFormat)
      toast({ title: isEnglishUi ? `Exported as ${targetFormat.toUpperCase()}` : `Esportato in ${targetFormat.toUpperCase()}` })
    } catch (error: any) {
      toast({ title: isEnglishUi ? 'Export failed' : 'Esportazione non riuscita', description: error?.response?.data?.detail || error?.message, variant: 'destructive' })
    } finally {
      setDocumentExporting(false)
    }
  }

  const upsertDraft = (titleOverride?: string): Promise<string | null> => {
    const { type, contentJson } = buildNativeContentJson(false)
    const documentId = document.id
    const title = titleOverride ?? document.title
    const save = draftSavePromiseRef.current.catch(() => null).then(async () => {
    if (activeDocumentIdRef.current !== documentId) return null
    try {
      if (draftIdRef.current) {
        const res = await studentApi.updateDocumentDraft(draftIdRef.current, {
          title,
          doc_type: type,
          content_json: contentJson
        })
        const updated: DraftDocument = {
          id: res.data.id,
          title: res.data.title,
          type: res.data.doc_type,
          updatedAt: res.data.updated_at,
          contentJson: res.data.content_json,
          authenticated: Boolean(res.data.authenticated),
          sealedAt: res.data.sealed_at ?? null,
        }
        // Keep what the PATCH does not echo (the «Tema» link): losing it would drop the pinned prompt.
        setDraftDocuments(prev => [{ ...prev.find(d => d.id === updated.id), ...updated, taskId: res.data.task_id ?? prev.find(d => d.id === updated.id)?.taskId ?? null }, ...prev.filter(d => d.id !== updated.id)])
        return updated.id
      } else {
        const res = await studentApi.createDocumentDraft({
          title,
          doc_type: type,
          content_json: contentJson
        })
        if (activeDocumentIdRef.current === documentId) setDraftId(res.data.id)
        const created: DraftDocument = {
          id: res.data.id,
          title: res.data.title,
          type: res.data.doc_type,
          updatedAt: res.data.updated_at,
          contentJson: res.data.content_json,
          authenticated: Boolean(res.data.authenticated),
          sealedAt: res.data.sealed_at ?? null,
        }
        setDraftDocuments(prev => [created, ...prev.filter(d => d.id !== created.id)])
        return created.id
      }
    } catch (e) {
      console.error('Draft save failed', e)
      return null
    }
    })
    draftSavePromiseRef.current = save
    return save
  }

  const handleTitleChange = (value: string) => {
    if (isEditorReadOnly) return
    setDocument(d => ({ ...d, title: value }))
    upsertDraft(value)
  }

  const handleDeleteDraft = async (e: React.MouseEvent, id: string) => {
    e.stopPropagation()
    try {
      await studentApi.deleteDocumentDraft(id)
      setDraftDocuments(prev => prev.filter(d => d.id !== id))
      if (draftId === id) {
        setDraftId(null)
        setViewMode('list')
      }
    } catch (e) {
      toast({ title: tl("Errore durante l'eliminazione"), variant: 'destructive' })
    }
  }

  useEffect(() => {
    const refreshCatalog = () => setCatalogRefreshKey((value) => value + 1)
    window.addEventListener('golinelli:documents-refresh', refreshCatalog)
    return () => window.removeEventListener('golinelli:documents-refresh', refreshCatalog)
  }, [])

  useEffect(() => {
    const fetchSidebarDocuments = async () => {
      try {
        const [draftsRes, tasksRes, filesRes] = await Promise.all([
          studentApi.listDocumentDrafts(),
          studentApi.getTasks(),
          filesApi.listSessionFiles(sessionId),
        ])

        const drafts: DraftDocument[] = (draftsRes.data || []).map((d: any) => ({
          id: d.id,
          title: d.title,
          type: d.doc_type,
          updatedAt: d.updated_at,
          contentJson: d.content_json,
          authenticated: Boolean(d.authenticated),
          sealedAt: d.sealed_at ?? null,
          taskId: d.task_id ?? null,
        }))
        setDraftDocuments(drafts)

        const submitted: SubmittedDocument[] = ((tasksRes.data || []) as StudentTask[])
          .filter((task) => task.task_type === 'student_submission' && task.submission?.content_json)
          .reduce<SubmittedDocument[]>((acc, task) => {
            const submission = task.submission
            if (!submission?.content_json) return acc
            try {
              const parsed = JSON.parse(submission.content_json)
              const type: SubmittedDocument['type'] =
                parsed?.type === 'presentation_v2' || Array.isArray(parsed?.slides)
                  ? 'presentation'
                  : parsed?.type === 'sheet_v1' || Array.isArray(parsed?.data)
                    ? 'sheet'
                    : parsed?.type === 'canvas_v1' || Array.isArray(parsed?.items)
                      ? 'canvas'
                      : 'document'
              acc.push({
                id: `submission-${submission.id}`,
                taskId: task.id,
                submissionId: submission.id,
                title: task.title.replace(/^\[Studente\]\s*/i, ''),
                type,
                updatedAt: submission.submitted_at || task.created_at,
                contentJson: submission.content_json,
                correction: submission.correction,
              })
            } catch {
              // Ignore malformed submissions without breaking the document area.
            }
            return acc
          }, [])
          .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
        setSubmittedDocuments(submitted)

        const lessons: LessonDocument[] = ((tasksRes.data || []) as StudentTask[])
          .filter((task) => task.task_type === 'lesson' || task.task_type === 'presentation')
          .reduce<LessonDocument[]>((acc, task) => {
            if (!task.content_json) return acc
            try {
              const parsed = JSON.parse(task.content_json)
              // Never drop a published document silently: sheets are supported, and anything
              // unrecognised falls back to the text viewer instead of vanishing from the session.
              const type: 'presentation' | 'document' | 'sheet' | 'canvas' =
                parsed?.type === 'presentation_v2' || (task.task_type === 'presentation' && Array.isArray(parsed?.slides))
                  ? 'presentation'
                  : parsed?.type === 'sheet_v1' || (!parsed?.type && Array.isArray(parsed?.data))
                    ? 'sheet'
                    : parsed?.type === 'canvas_v1' || (!parsed?.type && Array.isArray(parsed?.items))
                      ? 'canvas'
                      : 'document'
              const doc: LessonDocument = {
                id: `lesson-${task.id}`,
                taskId: task.id,
                title: task.title,
                type,
                updatedAt: task.created_at,
                contentJson: task.content_json,
                authorName: task.author_name || t('documents.author_teacher'),
              }
              if (task.uda_folder) doc.udaFolder = task.uda_folder
              acc.push(doc)
            } catch (error) {
              console.error('Skipping malformed teacher document', task.id, error)
            }
            return acc
          }, [])
          .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())

        const sharedSessionDocs: LessonDocument[] = ((filesRes.data || []) as any[])
          .filter((file) => {
            const filename = String(file?.filename || '').toLowerCase()
            const mimeType = String(file?.mime_type || '').toLowerCase()
            return mimeType === 'application/pdf'
              || filename.endsWith('.pdf')
              || mimeType === 'text/html'
              || filename.endsWith('.html')
              || filename.endsWith('.htm')
          })
          .map((file) => {
            const filename = String(file.filename || tl("Documento condiviso"))
            const mimeType = String(file.mime_type || '')
            const isPdf = mimeType === 'application/pdf' || filename.toLowerCase().endsWith('.pdf')
            return {
              id: `shared-file-${file.id}`,
              taskId: `shared-file-${file.id}`,
              title: filename,
              type: (isPdf ? 'pdf' : 'web') as 'pdf' | 'web',
              updatedAt: file.created_at,
              contentJson: JSON.stringify(
                isPdf
                  ? { type: 'pdf_v1', url: file.url, mimeType: file.mime_type, filename: file.filename }
                  : { type: 'html_v1', url: file.url, mimeType: file.mime_type, filename: file.filename }
              ),
              authorName: file.owner_type === 'teacher' ? t('documents.author_teacher') : t('documents.author_class'),
              fileUrl: file.url,
              mimeType: file.mime_type,
            }
          })

        // Files attached to a published lesson (its PDF) are reached through the lesson, not listed twice.
        const lessonFileUrls = new Set(lessons.flatMap((lesson) => {
          try { const parsed = JSON.parse(lesson.contentJson); return [parsed?.pdfUrl, parsed?.url].filter(Boolean) as string[] } catch { return [] }
        }))
        setLessonDocuments([...sharedSessionDocs.filter((doc) => !doc.fileUrl || !lessonFileUrls.has(doc.fileUrl)), ...lessons].sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()))
        setLessonsLoaded(true)
      } catch (e) {
        console.error('Failed to load document sidebar data', e)
      }
    }
    fetchSidebarDocuments()
  }, [sessionId, catalogRefreshKey])

  useEffect(() => {
    if (viewMode !== 'editor') return
    if (isEditorReadOnly) return
    if (mode === 'canvas') return
    if (!draftId) {
      const html = document.textContent || ''
      const stripped = html.replace(/<[^>]*>/g, '').trim()
      const isEmpty =
        mode === 'document' ? stripped.length === 0 :
        mode === 'slides' ? document.slides.every(s => !s.blocks || s.blocks.length === 0) :
        false
      if (isEmpty) return
    }
    const timer = setTimeout(() => {
      upsertDraft()
    }, 400)
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [document, mode, docMargins, pageSetup, isEditorReadOnly, viewMode])

  const loadDocumentFromJson = (
    doc: { id: string; title: string; type: 'presentation' | 'document' | 'sheet' | 'canvas' | 'pdf' | 'web'; contentJson: string },
    options?: { readOnlyLesson?: boolean; lessonTaskId?: string | null; submittedDocument?: SubmittedDocument | null }
  ) => {
    try {
      const content = JSON.parse(doc.contentJson)
      const externalReadOnly = Boolean(options?.readOnlyLesson || options?.submittedDocument)
      setIsReadOnlyLesson(Boolean(options?.readOnlyLesson))
      setActiveLessonTaskId(options?.lessonTaskId || null)
      setActiveSubmittedDocument(options?.submittedDocument || null)

      if (doc.type === 'pdf' || content.type === 'pdf_v1') {
        setMode('pdf')
        setDraftId(null)
        setDocument({
          id: doc.id,
          title: doc.title,
          format: 'a4',
          slides: [],
          textContent: content.url || '',
          header: { title: '', subtitle: '', logoUrl: '' },
          sheetData: DEFAULT_SHEET_DATA,
          sheetChart: DEFAULT_SHEET_CHART,
          canvasContent: DEFAULT_CANVAS_CONTENT,
          webUrl: '',
          source: content.source,
        })
      } else if (doc.type === 'web' || content.type === 'html_v1' || isFullHtmlDocument(content.htmlContent) || isFullHtmlDocument(content.content)) {
        setMode('web')
        setDraftId(null)
        setDocument({
          id: doc.id,
          title: doc.title,
          format: 'a4',
          slides: [],
          textContent: content.htmlContent || content.content || '',
          header: { title: '', subtitle: '', logoUrl: '' },
          sheetData: DEFAULT_SHEET_DATA,
          sheetChart: DEFAULT_SHEET_CHART,
          canvasContent: DEFAULT_CANVAS_CONTENT,
          webUrl: content.url || '',
          source: content.source,
          offline: { pdfUrl: content.pdfUrl, pdfFilename: content.pdfFilename, htmlFilename: content.filename },
        })
      } else if (doc.type === 'presentation' || content.type === 'presentation_v2' || content.slides) {
        setMode('slides')
        setDraftId(externalReadOnly ? null : doc.id)
        const safeSlides = (content.slides && Array.isArray(content.slides) && content.slides.length > 0)
          ? content.slides.map((s: any) => ({
              ...s,
              id: s.id || crypto.randomUUID(),
              title: s.title || 'Slide',
              blocks: s.blocks || []
            }))
          : [{ id: crypto.randomUUID(), title: 'Slide 1', blocks: [] }]

        setDocument({
          id: doc.id,
          title: doc.title,
          format: content.format || '16:9',
          slides: safeSlides,
          theme: content.theme,
          textContent: '',
          webUrl: '',
          source: content.source,
        })
        setCurrentSlideIndex(recalledSlideIndex(viewerId, doc.id, safeSlides))
        setSelectedBlockId(null)
      } else if (doc.type === 'sheet' || content.type === 'sheet_v1' || content.data) {
        setMode('sheet')
        setDraftId(externalReadOnly ? null : doc.id)
        setDocument({
          id: doc.id,
          title: doc.title,
          format: 'a4',
          slides: [],
          textContent: '',
          sheetData: Array.isArray(content.data) ? content.data : DEFAULT_SHEET_DATA,
          sheetChart: content.chart || DEFAULT_SHEET_CHART,
          sheetStyles: content.styles || {},
          sheetDimensions: content.dimensions || {},
          canvasContent: DEFAULT_CANVAS_CONTENT,
          webUrl: '',
          source: content.source,
        })
      } else if (doc.type === 'canvas' || content.type === 'canvas_v1' || content.items) {
        setIsReadOnlyLesson(Boolean(options?.readOnlyLesson))
        setMode('canvas')
        setDraftId(externalReadOnly ? null : doc.id)
        setDocument({
          id: doc.id,
          title: doc.title,
          format: 'a4',
          slides: [],
          textContent: '',
          sheetData: DEFAULT_SHEET_DATA,
          sheetChart: DEFAULT_SHEET_CHART,
          canvasContent: JSON.stringify({ type: 'canvas_v1', items: Array.isArray(content.items) ? content.items : [] }),
          webUrl: '',
          source: content.source,
        })
      } else {
        setMode('document')
        setDraftId(externalReadOnly ? null : doc.id)
        setPageSetup(readPageSetup(content.page))
        setDocMargins(readDocumentMargins(content.margins))
        setDocument({
          id: doc.id,
          title: doc.title,
          format: 'a4',
          slides: [],
          // Lessons published from the chat before 2026-12 kept raw markdown in `content`.
          textContent: content.htmlContent || (content.type === 'lesson' && content.content ? lessonMarkdownToHtml(content.content) : content.content) || EMPTY_DOC_HTML,
          header: content.header || { title: '', subtitle: '', logoUrl: '' },
          headerFooter: readHeaderFooter(content.headerFooter),
          sheetData: DEFAULT_SHEET_DATA,
          sheetChart: DEFAULT_SHEET_CHART,
          canvasContent: DEFAULT_CANVAS_CONTENT,
          webUrl: '',
          source: content.source,
        })
      }
      setViewMode('editor')
    } catch (e) {
      console.error(e)
    }
  }

  const createAuthenticatedDocument = async () => {
    try {
      const { data } = await authenticatedWritingApi.create('student', { title: uniqueDocumentTitle(tl("Scrittura autenticata")) })
      const created: DraftDocument = { id: data.id, title: data.title, type: data.doc_type, updatedAt: data.updated_at, contentJson: data.content_json, authenticated: true, sealedAt: null }
      setDraftDocuments(previous => [created, ...previous])
      setPresentationChatOpen(false)
      loadDraft(created)
    } catch (error: any) {
      toast({ title: tl("Impossibile creare il documento"), description: error?.response?.data?.detail || error?.message, variant: 'destructive' })
    }
  }

  const loadDraft = (doc: DraftDocument) => {
    setIsCorrectionPreview(false)
    loadDocumentFromJson(doc, { readOnlyLesson: false, lessonTaskId: null, submittedDocument: null })
  }

  const loadLesson = (doc: LessonDocument) => {
    loadDocumentFromJson(
      {
        id: doc.id,
        title: doc.title,
        type: doc.type,
        contentJson: doc.contentJson,
      },
      { readOnlyLesson: true, lessonTaskId: doc.taskId, submittedDocument: null }
    )
  }

  const loadSubmittedDocument = (doc: SubmittedDocument, previewCorrection = false) => {
    const pendingCorrection = doc.correction?.status === 'pending' ? doc.correction : null
    const contentJson = previewCorrection && pendingCorrection
      ? pendingCorrection.suggested_content_json
      : doc.contentJson
    setIsCorrectionPreview(previewCorrection && Boolean(pendingCorrection))
    loadDocumentFromJson(
      { id: doc.id, title: doc.title, type: doc.type, contentJson },
      { readOnlyLesson: false, lessonTaskId: null, submittedDocument: doc }
    )
  }

  const editAsCopy = async (doc: { title: string; type: string; contentJson: string }, openCopy = true) => {
    try {
      const response = await studentApi.createDocumentDraft({
        title: uniqueDocumentTitle(`${doc.title} - ${isEnglishUi ? 'copy' : 'copia'}`),
        doc_type: doc.type === 'pdf' || doc.type === 'web' ? 'document' : doc.type,
        content_json: doc.contentJson,
      })
      const draft: DraftDocument = {
        id: response.data.id,
        title: response.data.title,
        type: response.data.doc_type,
        updatedAt: response.data.updated_at,
        contentJson: response.data.content_json,
      }
      setDraftDocuments(previous => [draft, ...previous.filter(item => item.id !== draft.id)])
      if (openCopy) loadDraft(draft)
      else toast({ title: isEnglishUi ? 'Copy created in your drafts' : 'Copia creata nelle tue bozze' })
    } catch (error) {
      console.error('Unable to create editable copy', error)
      toast({ title: isEnglishUi ? 'Unable to create a copy' : 'Impossibile creare una copia', variant: 'destructive' })
    }
  }

  const acceptActiveCorrection = async () => {
    const active = activeSubmittedDocument
    if (!active || active.correction?.status !== 'pending' || isAcceptingCorrection) return
    setIsAcceptingCorrection(true)
    try {
      const response = await studentApi.acceptDocumentCorrection(active.submissionId)
      const acceptedContent = response.data.content_json || active.correction.suggested_content_json
      const updated: SubmittedDocument = {
        ...active,
        contentJson: acceptedContent,
        correction: response.data.correction || { ...active.correction, status: 'accepted' },
      }
      setSubmittedDocuments(previous => previous.map(item => item.submissionId === updated.submissionId ? updated : item))
      loadSubmittedDocument(updated, false)
      toast({
        title: isEnglishUi ? 'Corrections accepted' : 'Correzioni accettate',
        description: isEnglishUi ? 'Your submitted document now includes the teacher changes.' : 'La consegna ora include le modifiche del docente.',
      })
    } catch (error) {
      console.error('Correction acceptance failed', error)
      toast({ title: isEnglishUi ? 'Unable to accept corrections' : 'Impossibile accettare le correzioni', variant: 'destructive' })
    } finally {
      setIsAcceptingCorrection(false)
    }
  }

  // A «Tema» task opens (or starts) the student's authenticated draft for it.
  const openWritingTask = async (taskId: string): Promise<boolean> => {
    try {
      const { data } = await authenticatedWritingApi.forTask(taskId)
      const draft: DraftDocument = { id: data.id, title: data.title, type: data.doc_type, updatedAt: data.updated_at, contentJson: data.content_json, authenticated: true, sealedAt: data.sealed_at ?? null, taskId: data.task_id ?? taskId }
      setDraftDocuments(previous => [draft, ...previous.filter(item => item.id !== draft.id)])
      setPresentationChatOpen(false)
      loadDraft(draft)
      return true
    } catch (error: any) {
      if (error?.response?.status !== 404) {
        toast({ title: tl("Impossibile aprire il tema"), description: error?.response?.data?.detail || error?.message, variant: 'destructive' })
        return true
      }
      return false
    }
  }

  // A link from the class chat may point to a lesson published after this list was loaded: reload once before giving up.
  const deepLinkRefreshRef = useRef<string | null>(null)
  useEffect(() => {
    if (!openLessonTaskId) return
    const target = lessonDocuments.find((doc) => doc.taskId === openLessonTaskId)
    if (target) {
      setShowSidebar(true)
      loadLesson(target)
    } else if (lessonsLoaded && deepLinkRefreshRef.current !== openLessonTaskId) {
      deepLinkRefreshRef.current = openLessonTaskId
      setLessonsLoaded(false)
      setCatalogRefreshKey((value) => value + 1)
    } else if (lessonsLoaded) {
      void openWritingTask(openLessonTaskId).then((opened) => {
        if (opened) return
        toast({
          title: isEnglishUi ? 'Document not available' : 'Documento non disponibile',
          description: isEnglishUi ? 'This document is not available in the current session.' : 'Questo documento non è disponibile nella sessione corrente.',
          variant: 'destructive',
        })
      })
    }
  }, [openLessonTaskId, lessonDocuments, lessonsLoaded])

  // Ctrl/Cmd + wheel (and trackpad pinch) zooms the slide instead of the whole page.
  useEffect(() => {
    const host = docScrollRef.current
    if (mode !== 'slides' || !host) return
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return
      event.preventDefault()
      setScale(current => Math.min(3, Math.max(0.2, Math.round(current * Math.exp(-event.deltaY * 0.0025) * 1000) / 1000)))
    }
    host.addEventListener('wheel', onWheel, { passive: false })
    return () => host.removeEventListener('wheel', onWheel)
  }, [mode, viewMode])

  // Fit canvas
  useEffect(() => {
    const handleResize = () => {
      if (mode === 'slides' && canvasRef.current) {
        const parent = canvasRef.current.parentElement
        if (parent) {
          if (parent.clientWidth <= 64 || parent.clientHeight <= 64) return
          const dims = FORMAT_DIMENSIONS[document.format]
          const scaleX = (parent.clientWidth - 64) / dims.width
          const scaleY = (parent.clientHeight - 64) / dims.height
          setScale(Math.max(0.1, Math.min(scaleX, scaleY, 1)))
        }
      }
    }
    window.addEventListener('resize', handleResize)
    handleResize()
    return () => window.removeEventListener('resize', handleResize)
  }, [document.format, mode, showSidebar, presentationChatOpen])

  useEffect(() => {
    if (!readOnlyCatalog || viewMode !== 'editor' || mode !== 'slides') return
    const viewport = mobileSlidesViewportRef.current
    if (!viewport) return

    const updateMobileSlideScale = () => {
      const availableWidth = viewport.clientWidth - 18
      if (availableWidth <= 0) return
      const slideWidth = FORMAT_DIMENSIONS[document.format].width
      setMobileSlideScale(Math.max(0.1, Math.min(availableWidth / slideWidth, 1)))
    }

    updateMobileSlideScale()
    const observer = new ResizeObserver(updateMobileSlideScale)
    observer.observe(viewport)
    return () => observer.disconnect()
  }, [document.format, mode, readOnlyCatalog, viewMode])

  const addSlide = () => {
    const newSlide: Slide = {
      id: crypto.randomUUID(),
      title: `Slide ${document.slides.length + 1}`,
      blocks: []
    }
    setDocument(prev => ({ ...prev, slides: [...prev.slides, newSlide] }))
    setCurrentSlideIndex(document.slides.length)
    setSelectedSlideIds([])
  }

  // Shift+click ranges start from a fixed anchor (the last plain/Ctrl click), not from the slide
  // just shift-clicked: otherwise every further Shift+click kept only two slides.
  const slideAnchorRef = useRef<string | null>(null)
  const selectSlide = (index: number, event: React.MouseEvent) => {
    const slide = document.slides[index]
    if (!slide) return
    const anchorIndex = document.slides.findIndex(item => item.id === slideAnchorRef.current)
    const anchor = anchorIndex >= 0 ? anchorIndex : currentSlideIndex
    if (!event.shiftKey) slideAnchorRef.current = slide.id
    if (event.shiftKey && document.slides[anchor]) {
      const start = Math.min(anchor, index)
      const end = Math.max(anchor, index)
      const range = document.slides.slice(start, end + 1).map(item => item.id)
      setSelectedSlideIds(previous => (event.metaKey || event.ctrlKey) ? Array.from(new Set([...previous, ...range])) : range)
    } else if (event.metaKey || event.ctrlKey) {
      toggleSlideSelection(slide.id)
    } else {
      setSelectedSlideIds([]) // plain click = open the slide; the tick marks only an explicit selection
    }
    setCurrentSlideIndex(index)
    setSelectedBlockId(null)
  }

  const toggleSlideSelection = (slideId: string) => {
    setSelectedSlideIds((previous) => {
      const base = previous.length > 0 || !currentSlide.id ? previous : [currentSlide.id]
      return base.includes(slideId) ? base.filter((id) => id !== slideId) : [...base, slideId]
    })
  }

  // Up/Down in the slide list opens the previous/next slide; Shift+Up/Down extends the selection.
  const slideListRef = useRef<HTMLDivElement>(null)
  const slideDrag = useSlideRailDrag(slideListRef, document.slides, slides => {
    const currentId = currentSlide.id
    setDocument(previous => ({ ...previous, slides }))
    setCurrentSlideIndex(Math.max(0, slides.findIndex(slide => slide.id === currentId)))
  })
  useEffect(() => {
    if (viewMode !== 'editor' || mode !== 'slides') return
    const slide = document.slides[currentSlideIndex]
    if (!slide) return
    rememberSlide(viewerId, document.id, slide.id, currentSlideIndex)
    // Newly created documents receive their database id on the first autosave.
    if (draftId && draftId !== document.id) rememberSlide(viewerId, draftId, slide.id, currentSlideIndex)
  }, [viewerId, viewMode, mode, document.id, document.slides, currentSlideIndex, draftId])

  // Keep the current slide centred in the left rail, however it changed (arrows, click, editor navigation).
  useEffect(() => {
    if (viewMode !== 'editor' || mode !== 'slides' || slideDrag.draggedIds.length) return
    const list = slideListRef.current
    const item = list?.querySelector<HTMLElement>(`[data-slide-index="${currentSlideIndex}"]`)
    if (!list || !item) return
    const delta = item.getBoundingClientRect().top - list.getBoundingClientRect().top - (list.clientHeight - item.offsetHeight) / 2
    list.scrollTo({ top: Math.max(0, list.scrollTop + delta), behavior: reducedMotion ? 'auto' : 'smooth' })
  }, [currentSlideIndex, document.slides.length, document.id, viewMode, mode, reducedMotion])

  const handleSlideListKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown' && event.key !== 'Home' && event.key !== 'End') return
    event.preventDefault()
    const last = document.slides.length - 1
    const target = event.key === 'Home' ? 0 : event.key === 'End' ? last
      : Math.max(0, Math.min(last, currentSlideIndex + (event.key === 'ArrowDown' ? 1 : -1)))
    if (target === currentSlideIndex) return
    if (event.shiftKey) {
      const found = document.slides.findIndex(item => item.id === slideAnchorRef.current)
      const anchor = found >= 0 ? found : currentSlideIndex
      slideAnchorRef.current = document.slides[anchor]?.id ?? null
      setSelectedSlideIds(document.slides.slice(Math.min(anchor, target), Math.max(anchor, target) + 1).map(item => item.id))
    } else {
      slideAnchorRef.current = document.slides[target]?.id ?? null
      setSelectedSlideIds([])
    }
    setCurrentSlideIndex(target)
    setSelectedBlockId(null)
  }

  const deleteSlide = (index: number) => {
    if (document.slides.length <= 1) return
    const deletedId = document.slides[index]?.id
    const newSlides = document.slides.filter((_, i) => i !== index)
    setDocument(prev => ({ ...prev, slides: newSlides }))
    if (deletedId) setSelectedSlideIds((previous) => previous.filter((id) => id !== deletedId))
    if (currentSlideIndex >= index && currentSlideIndex > 0) {
      setCurrentSlideIndex(currentSlideIndex - 1)
    }
  }

  const duplicateSlide = (index: number) => {
    const source = document.slides[index]
    if (!source) return
    const copy: Slide = {
      id: crypto.randomUUID(),
      title: `${source.title || `Slide ${index + 1}`} copia`,
      blocks: cloneBlocks(source.blocks || []),
      backgroundColor: source.backgroundColor,
    }
    const nextSlides = [...document.slides]
    nextSlides.splice(index + 1, 0, copy)
    setDocument(prev => ({ ...prev, slides: nextSlides }))
    setCurrentSlideIndex(index + 1)
    setSelectedSlideIds([copy.id])
    setSelectedBlockId(null)
  }

  const updateSlideBlocks = (blocks: Block[]) => {
    const newSlides = [...document.slides]
    newSlides[currentSlideIndex] = withSlideBlocks(newSlides[currentSlideIndex], blocks)
    setDocument(prev => ({ ...prev, slides: newSlides }))
  }

  const selectedIdsForArrange = () => selectedBlockIds.length ? selectedBlockIds : selectedBlockId ? [selectedBlockId] : []
  const arrangeSelection = (op: ArrangeOp) =>
    updateSlideBlocks(arrangeBlocks(currentSlide.blocks, selectedIdsForArrange(), op, FORMAT_DIMENSIONS[document.format]))
  const groupSelection = () => updateSlideBlocks(groupBlocks(currentSlide.blocks, selectedIdsForArrange()))
  const ungroupSelection = () => updateSlideBlocks(ungroupBlocks(currentSlide.blocks, selectedIdsForArrange()))
  const applyStyleToSimilarSlides = (blockId: string, scope: 'layout' | 'deck') => {
    const { slides, changed } = applyTextStyleToSimilar(document.slides, currentSlide.id, blockId, scope, withSlideBlocks)
    if (changed) setDocument(prev => ({ ...prev, slides }))
    toast({ title: changed ? `${tl("Stile applicato a")} ${changed} ${changed === 1 ? tl("testo") : tl("testi")}` : tl("Nessun testo simile da aggiornare") })
  }

  const addSlideBlock = (type: SlideBlockType, position?: { x: number; y: number }) => {
    const dims = FORMAT_DIMENSIONS[document.format]
    let newBlock: Block
    if (type === 'text') {
      newBlock = {
        id: crypto.randomUUID(),
        type: 'text',
        content: isEnglishUi ? 'New Text' : 'Nuovo Testo',
        x: position ? Math.min(position.x, dims.width - 220) : dims.width / 2 - 100,
        y: position ? Math.min(position.y, dims.height - 120) : dims.height / 2 - 50,
        width: 200,
        height: 100,
        style: {
          fontSize: 24,
          color: '#000000',
          backgroundColor: 'transparent',
          textAlign: 'center',
          padding: 10
        }
      }
    } else if (type === 'image') {
      newBlock = {
        id: crypto.randomUUID(),
        type: 'image',
        content: `https://placehold.co/400x300?text=${encodeURIComponent(isEnglishUi ? 'Image' : 'Immagine')}`,
        x: position ? Math.min(position.x, dims.width - 220) : dims.width / 2 - 100,
        y: position ? Math.min(position.y, dims.height - 320) : dims.height / 2 - 150,
        width: 200,
        height: 300,
        style: {},
        fitToImage: true,
      }
    } else if (type === 'video') {
      newBlock = {
        id: crypto.randomUUID(),
        type: 'video',
        content: '',
        x: dims.width / 2 - 240,
        y: dims.height / 2 - 135,
        width: 480,
        height: 270,
        style: { borderRadius: 8 },
      }
    } else {
      newBlock = createShapeBlock(type, dims)
      if (position) {
        newBlock = {
          ...newBlock,
          x: Math.min(position.x, dims.width - newBlock.width),
          y: Math.min(position.y, dims.height - newBlock.height),
        }
      }
    }
    updateSlideBlocks([...currentSlide.blocks, { ...newBlock, zIndex: currentSlide.blocks.length }])
    setSelectedBlockId(newBlock.id)
  }

  const moveSelectedBlockLayer = (action: 'front' | 'back' | 'forward' | 'backward') => {
    if (!selectedBlockId) return
    const ordered = currentSlide.blocks
      .map((block, index) => ({ block, index }))
      .sort((a, b) => (a.block.zIndex ?? a.index) - (b.block.zIndex ?? b.index))
      .map(({ block }) => block)
    const index = ordered.findIndex(block => block.id === selectedBlockId)
    if (index < 0) return
    const [block] = ordered.splice(index, 1)
    const targetIndex =
      action === 'front' ? ordered.length :
      action === 'back' ? 0 :
      action === 'forward' ? Math.min(ordered.length, index + 1) :
      Math.max(0, index - 1)
    ordered.splice(targetIndex, 0, block)
    updateSlideBlocks(ordered.map((block, layerIndex) => ({ ...block, zIndex: layerIndex })))
  }

  const saveCurrentPresentationAsTemplate = () => {
    if (mode !== 'slides' || isEditorReadOnly) return
    const name = window.prompt(isEnglishUi ? 'Template name' : 'Nome template', document.title || defaultPresentationTitle)
    if (!name?.trim()) return
    const template: PresentationTemplate = {
      id: crypto.randomUUID(),
      name: name.trim(),
      format: document.format,
      slides: cloneSlides(document.slides || []),
    }
    persistPresentationTemplates([template, ...presentationTemplates])
    toast({ title: isEnglishUi ? 'Template saved' : 'Template salvato' })
  }

  const applyPresentationTemplate = (templateId: string) => {
    const template = presentationTemplates.find(item => item.id === templateId)
    if (!template) return
    setDocument(prev => ({
      ...prev,
      format: template.format,
      slides: cloneSlides(template.slides),
    }))
    setMode('slides')
    setCurrentSlideIndex(0)
    setSelectedBlockId(null)
  }

  const addSlideImage = (imageUrl: string) => {
    const dims = FORMAT_DIMENSIONS[document.format]
    const newBlock: Block = {
      id: crypto.randomUUID(),
      type: 'image',
      content: imageUrl,
      x: dims.width / 2 - 150,
      y: dims.height / 2 - 100,
      width: 300,
      height: 200,
      style: {},
      fitToImage: true,
    }
    updateSlideBlocks([...currentSlide.blocks, newBlock])
    setSelectedBlockId(newBlock.id)
  }

  const updateBlockStyle = (key: string, value: unknown) => {
    const ids = selectedBlockIds.length ? selectedBlockIds : selectedBlockId ? [selectedBlockId] : []
    if (ids.length === 0) return
    updateSlideBlocks(applyStyleToBlocks(currentSlide.blocks, ids, key, value))
  }

  // Submit document to teacher
  const handleSubmit = async () => {
    if (isEditorReadOnly) return
    setIsSubmitting(true)
    try {
      const { contentJson } = buildNativeContentJson(true)

      // Submit as a student work/task submission
      await studentApi.submitDocument({
        title: document.title,
        content_type: mode === 'slides' ? 'presentation' : mode === 'sheet' ? 'sheet' : mode === 'canvas' ? 'canvas' : 'document',
        content_json: contentJson
      })

      setShowSubmitModal(false)
      setSubmitted(true)
      toast({
        title: tl("Documento inviato"),
        description: t('documents.sent_body'),
        className: "bg-green-500 text-white"
      })
    } catch (e) {
      console.error('Submit error:', e)
      toast({ title: tl("Errore invio"), description: tl("Impossibile inviare il documento. Riprova."), variant: "destructive" })
    } finally {
      setIsSubmitting(false)
    }
  }

  const resetDocument = () => {
    createNewDocument()
  }

  useEffect(() => {
    const updateAnchor = () => {
      if (!toolbarHostRef.current) return
      const rect = toolbarHostRef.current.getBoundingClientRect()
      setAiPanelAnchor({
        x: Math.max(20, rect.right - 360),
        y: rect.bottom + 8
      })
    }

    updateAnchor()
    window.addEventListener('resize', updateAnchor)
    return () => window.removeEventListener('resize', updateAnchor)
  }, [mode, showSidebar])

  if (viewMode === 'list') {
    const fuzzyMatch = (query: string, ...fields: string[]) => {
      if (!query.trim()) return true
      const terms = query.toLowerCase().split(/\s+/).filter(Boolean)
      const target = fields.join(' ').toLowerCase()
      return terms.every(term => target.includes(term))
    }
    const matchesType = (type: string) => docTypeFilter === 'all' || type === docTypeFilter
    const filteredDrafts = readOnlyCatalog ? [] : draftDocuments.filter(d => matchesType(d.type) && fuzzyMatch(docSearch, d.title, d.type))
    const filteredSubmitted = submittedDocuments.filter(d => matchesType(d.type) && fuzzyMatch(docSearch, d.title, d.type, d.correction?.teacher_name || ''))
    const filteredLessons = lessonDocuments.filter(d => matchesType(d.type) && fuzzyMatch(docSearch, d.title, d.type, d.authorName || ''))
    const docIcon = (type: string) => {
      if (type === 'presentation') return <Monitor className="h-5 w-5" />
      if (type === 'web') return <MonitorPlay className="h-5 w-5" />
      if (type === 'sheet') return <FileSpreadsheet className="h-5 w-5" />
      if (type === 'canvas') return <PenTool className="h-5 w-5" />
      return <FileText className="h-5 w-5" />
    }
    const docColor = (type: string) => {
      if (type === 'presentation') return 'border border-indigo-200 bg-indigo-100 text-indigo-800'
      if (type === 'web') return 'border border-fuchsia-200 bg-fuchsia-100 text-fuchsia-800'
      if (type === 'sheet') return 'border border-sky-200 bg-sky-100 text-sky-800'
      if (type === 'canvas') return 'border border-amber-200 bg-amber-100 text-amber-800'
      return 'border border-emerald-200 bg-emerald-100 text-emerald-800'
    }
    const docCardStyle = (type: string) => {
      if (type === 'presentation') return 'border-[rgba(123,105,201,0.18)] bg-[rgba(123,105,201,0.075)] hover:border-[rgba(123,105,201,0.30)] hover:bg-[rgba(123,105,201,0.11)]'
      if (type === 'web') return 'border-[rgba(254,0,77,0.18)] bg-[rgba(254,0,77,0.075)] hover:border-[rgba(254,0,77,0.28)] hover:bg-[rgba(254,0,77,0.11)]'
      if (type === 'sheet') return 'border-[rgba(62,169,244,0.18)] bg-[rgba(62,169,244,0.075)] hover:border-[rgba(62,169,244,0.30)] hover:bg-[rgba(62,169,244,0.11)]'
      if (type === 'canvas') return 'border-[rgba(123,105,201,0.18)] bg-[rgba(123,105,201,0.075)] hover:border-[rgba(123,105,201,0.30)] hover:bg-[rgba(123,105,201,0.11)]'
      return 'border-[rgba(62,169,244,0.18)] bg-[rgba(62,169,244,0.075)] hover:border-[rgba(62,169,244,0.30)] hover:bg-[rgba(62,169,244,0.11)]'
    }
    const docBadge = (type: string) => {
      if (type === 'presentation') return 'border-indigo-200 bg-indigo-100 text-indigo-800'
      if (type === 'web') return 'border-fuchsia-200 bg-fuchsia-100 text-fuchsia-800'
      if (type === 'sheet') return 'border-sky-200 bg-sky-100 text-sky-800'
      if (type === 'canvas') return 'border-amber-200 bg-amber-100 text-amber-800'
      return 'border-emerald-200 bg-emerald-100 text-emerald-800'
    }
    const docLabel = (type: string) => {
      if (type === 'presentation') return 'Slide'
      if (type === 'sheet') return isEnglishUi ? 'Tables' : 'Tabelle'
      if (type === 'canvas') return 'Canvas'
      if (type === 'web') return 'Web'
      return 'Doc'
    }
    return (
      <>
        <div
          className="relative h-full flex flex-col bg-slate-100 md:bg-transparent overflow-hidden"
          onDragEnter={(event) => { if (!readOnlyCatalog) { event.preventDefault(); setDocumentDragActive(true) } }}
          onDragOver={(event) => { if (!readOnlyCatalog) { event.preventDefault(); setDocumentDragActive(true) } }}
          onDragLeave={(event) => { if (event.currentTarget === event.target) setDocumentDragActive(false) }}
          onDrop={(event) => { if (readOnlyCatalog) return; event.preventDefault(); setDocumentDragActive(false); void importDocumentFiles(Array.from(event.dataTransfer.files)) }}
        >
          {showPresentationStudio && (
            <PresentationStudio
              initialTopic={studioTopic}
              onClose={() => setShowPresentationStudio(false)}
              onCreate={createPresentationFromStudio}
              onBlank={() => { setShowPresentationStudio(false); createNewPresentation() }}
            />
          )}
          {!readOnlyCatalog && <input ref={documentFileInputRef} type="file" multiple accept={DOCUMENT_IMPORT_ACCEPT} className="hidden" onChange={(event) => void importDocumentFiles(Array.from(event.target.files || []))} />}
          <section className={`relative shrink-0 border-b border-slate-200/80 bg-white/95 shadow-sm md:border-0 md:ds-frame-header ${headerCollapsed ? 'py-1.5' : 'py-4 md:py-7'}`}>
            <div className="mx-auto max-w-6xl px-4 md:px-6">
              <div className="mx-auto max-w-3xl text-center">
                <div className={headerCollapsed ? 'hidden' : 'grid grid-rows-[1fr]'}>
                  <div className="overflow-hidden">
                    <p className="text-[11px] font-semibold text-emerald-700">{tl("Documenti")}</p>
                    <h1 className="mt-2 text-3xl font-semibold tracking-tight text-slate-950">{t('documents.title_my_documents')}</h1>
                    <p className="mx-auto mt-3 hidden max-w-2xl text-sm leading-6 text-slate-600 md:block">
                      {readOnlyCatalog
                        ? (isEnglishUi ? 'Teacher materials and submitted work, in read-only mode' : 'Materiali del docente e consegne, in sola lettura')
                        : (isEnglishUi ? 'Drafts, teacher materials, and deliverables' : 'Bozze, materiali del docente e consegne')}
                    </p>
                  </div>
                </div>
                <div className={`mx-auto flex max-w-3xl flex-col gap-2 sm:flex-row ${headerCollapsed ? '' : 'mt-6'}`}>
                  <SearchPill value={docSearch} placeholder={isEnglishUi ? 'Search documents...' : 'Cerca documenti...'} onValueChange={setDocSearch} className="min-w-0 flex-1" />
                  <select value={docTypeFilter} onChange={event => setDocTypeFilter(event.target.value as typeof docTypeFilter)} className="h-11 rounded-2xl border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-700 shadow-sm focus:border-slate-500 focus:outline-none">
                    <option value="all">{isEnglishUi ? 'All types' : 'Tutti i tipi'}</option><option value="document">{tl("Documenti")}</option><option value="presentation">{tl("Presentazioni")}</option><option value="sheet">{tl("Tabelle")}</option><option value="canvas">{tl("Lavagne")}</option><option value="pdf">PDF</option><option value="web">Web</option>
                  </select>
                </div>
                {!readOnlyCatalog && (
                <div className={headerCollapsed ? 'hidden' : 'grid grid-rows-[1fr]'}>
                  <div className="overflow-hidden">
                  <div className="mx-auto mt-5 grid w-full max-w-5xl grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5">
                    <button
                      type="button"
                      onClick={createNewDocument}
                      className="group flex min-h-[7.5rem] flex-col justify-between gap-3 rounded-2xl border border-sky-200/80 bg-sky-50/70 p-3 text-left shadow-sm transition hover:-translate-y-0.5 hover:border-sky-300 hover:bg-sky-100/70 hover:shadow-md md:min-h-[76px] md:flex-row md:justify-start md:rounded-xl"
                    >
                      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white text-sky-700 shadow-sm"><FileText className="h-5 w-5" /></span>
                      <span className="min-w-0 pt-0.5">
                        <span className="block text-[13px] font-semibold leading-5 text-slate-950">{isEnglishUi ? 'New document' : 'Nuovo documento'}</span>
                        <span className="mt-0.5 hidden text-[11px] leading-4 text-slate-500 md:block">{isEnglishUi ? 'Write and format.' : 'Scrivi e impagina.'}</span>
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowPresentationStudio(true)}
                      className="group flex min-h-[7.5rem] flex-col justify-between gap-3 rounded-2xl border border-violet-200/80 bg-violet-50/70 p-3 text-left shadow-sm transition hover:-translate-y-0.5 hover:border-violet-300 hover:bg-violet-100/70 hover:shadow-md md:min-h-[76px] md:flex-row md:justify-start md:rounded-xl"
                    >
                      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white text-violet-700 shadow-sm"><MonitorPlay className="h-5 w-5" /></span>
                      <span className="min-w-0 pt-0.5">
                        <span className="block text-[13px] font-semibold leading-5 text-slate-950">{isEnglishUi ? 'New presentation' : 'Nuova presentazione'}</span>
                        <span className="mt-0.5 hidden text-[11px] leading-4 text-slate-500 md:block">{isEnglishUi ? 'Create slides.' : 'Crea slide.'}</span>
                      </span>
                    </button>
                    <button type="button" onClick={createAuthenticatedDocument} className="group relative flex min-h-[7.5rem] flex-col justify-between gap-3 rounded-2xl border border-blue-200/80 bg-blue-50/70 p-3 text-left shadow-sm transition hover:-translate-y-0.5 hover:border-blue-300 hover:bg-blue-100/70 hover:shadow-md md:min-h-[76px] md:flex-row md:justify-start md:rounded-xl">
                      <NewBadge className="absolute right-2 top-2 text-[10px]" />
                      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white text-blue-700 shadow-sm"><ShieldCheck className="h-5 w-5" /></span>
                      <span className="min-w-0 pt-0.5 md:pt-3"><span className="block text-[13px] font-semibold leading-5 text-slate-950">{tl("Scrittura autenticata")}</span><span className="mt-0.5 hidden text-[11px] leading-4 text-slate-500 md:block">{tl("Solo tastiera, senza AI.")}</span></span>
                    </button>
                    <button type="button" onClick={createNewSheet} className="group flex min-h-[7.5rem] flex-col justify-between gap-3 rounded-2xl border border-cyan-200/80 bg-cyan-50/70 p-3 text-left shadow-sm transition hover:-translate-y-0.5 hover:border-cyan-300 hover:bg-cyan-100/70 hover:shadow-md md:min-h-[76px] md:flex-row md:justify-start md:rounded-xl">
                      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white text-cyan-700 shadow-sm"><FileSpreadsheet className="h-5 w-5" /></span>
                      <span className="min-w-0 pt-0.5"><span className="block text-[13px] font-semibold leading-5 text-slate-950">{isEnglishUi ? 'New table' : 'Nuova tabella'}</span><span className="mt-0.5 hidden text-[11px] leading-4 text-slate-500 md:block">{isEnglishUi ? 'Data and formulas.' : 'Dati e formule.'}</span></span>
                    </button>
                    <button
                      type="button"
                      disabled={documentImporting}
                      onClick={() => documentFileInputRef.current?.click()}
                      className="group flex min-h-[7.5rem] flex-col justify-between gap-3 rounded-2xl border border-emerald-200/80 bg-emerald-50/70 p-3 text-left shadow-sm transition hover:-translate-y-0.5 hover:border-emerald-300 hover:bg-emerald-100/70 hover:shadow-md disabled:cursor-wait disabled:opacity-60 md:min-h-[76px] md:flex-row md:justify-start md:rounded-xl"
                    >
                      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white text-emerald-700 shadow-sm">{documentImporting ? <Loader2 className="h-5 w-5 animate-spin" /> : <FileUp className="h-5 w-5" />}</span>
                      <span className="min-w-0 pt-0.5"><span className="block text-[13px] font-semibold leading-5 text-slate-950">{isEnglishUi ? 'Import file' : 'Importa file'}</span><span className="mt-0.5 hidden text-[11px] leading-4 text-slate-500 md:block">PDF · PPT · DOC · XLS · CSV</span></span>
                    </button>
                  </div>
                  </div>
                </div>
                )}
              </div>
            </div>
          </section>

          <div
            className="flex-1 overflow-y-auto px-4 pb-8 pt-5 md:px-6"
            onScroll={isMobile ? (e) => {
              const scrollTop = e.currentTarget.scrollTop
              setHeaderCollapsed((collapsed) => collapsed ? scrollTop > 2 : scrollTop > 40)
            } : undefined}
          >
            <div className="mx-auto w-full max-w-6xl space-y-8">

              {docSearch && filteredDrafts.length === 0 && filteredSubmitted.length === 0 && filteredLessons.length === 0 && (
                <p className="text-center text-sm text-slate-400 py-12">
                  {isEnglishUi ? `No document matches "${docSearch}"` : `Nessun documento corrisponde a "${docSearch}"`}
                </p>
              )}

              {!docSearch && (!readOnlyCatalog ? draftDocuments.length === 0 : true) && submittedDocuments.length === 0 && lessonDocuments.length === 0 && (
                <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-300 bg-white px-6 py-20 text-center shadow-sm">
                  <div className="w-20 h-20 rounded-xl border border-emerald-200 bg-emerald-100 flex items-center justify-center mb-5 shadow-sm">
                    <FileText className="h-10 w-10 text-emerald-800" />
                  </div>
                  <h3 className="text-lg font-semibold text-slate-950 mb-1">{isEnglishUi ? 'No documents yet' : 'Nessun documento'}</h3>
                  <p className={`text-sm text-slate-500 ${readOnlyCatalog ? '' : 'mb-6'}`}>{readOnlyCatalog ? (isEnglishUi ? 'Teacher materials will appear here.' : 'I materiali condivisi dal docente appariranno qui.') : (isEnglishUi ? 'Create a document or a slide presentation to get started.' : 'Crea un documento oppure una presentazione per iniziare.')}</p>
                  {!readOnlyCatalog && <Button tone="neutral" surface="solid" onClick={() => setShowNewModal(true)}>
                    <Plus className="h-4 w-4 mr-2" />
                    {isEnglishUi ? 'Choose what to create' : 'Scegli cosa creare'}
                  </Button>}
                </div>
              )}

              <div className={(filteredDrafts.length > 0 || filteredSubmitted.length > 0 || filteredLessons.length > 0) ? 'ds-well space-y-7' : ''}>
              {filteredDrafts.length > 0 && (
                <section>
                  <div className="mb-3 flex items-center justify-between">
                    <h2 className="text-[11px] font-semibold text-slate-600">{t('documents.my_drafts')}</h2>
                    <span className="rounded-full border border-emerald-200 bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold text-emerald-800">{filteredDrafts.length}</span>
                  </div>
                  <div className={isCatalogGrid ? 'grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5' : 'flex flex-col gap-2'}>
                    {filteredDrafts.map(doc => (
                      <div
                        key={doc.id}
                        onClick={() => void loadDraft(doc)}
                        className={`ds-well-tile group relative cursor-pointer overflow-hidden !border-0 transition-all hover:-translate-y-0.5 hover:shadow-md ${isCatalogGrid ? 'flex flex-col rounded-2xl border-slate-200/80 bg-white/95 p-1.5 shadow-[0_6px_20px_-14px_rgba(23,23,23,0.55)] hover:border-slate-300' : `grid min-h-[64px] grid-cols-[36px_minmax(0,1fr)_auto_28px] grid-rows-2 items-center gap-x-3 rounded-xl px-3 py-2 shadow-sm ${docCardStyle(doc.type)}`}`}
                      >
                        {isCatalogGrid && <DocumentThumbnail className="w-full shrink-0" contentJson={doc.contentJson} type={doc.type} title={doc.title} />}
                        {!readOnlyCatalog && <DuplicateDocumentButton title={doc.title} onDuplicate={() => editAsCopy(doc, false)}
                          className="absolute left-3 top-3 transition-opacity focus-visible:opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100" />}
                        {!isCatalogGrid && <div className={`col-start-1 row-span-2 row-start-1 flex h-9 w-9 items-center justify-center rounded-lg shadow-sm ${docColor(doc.type)}`}>{docIcon(doc.type)}</div>}
                        {!isCatalogGrid && <span className={`col-start-3 row-span-2 row-start-1 self-center rounded-full border px-2.5 py-1 text-[10px] font-semibold shadow-sm ${docBadge(doc.type)}`}>{docLabel(doc.type)}</span>}
                        <p className={`${isCatalogGrid ? 'mt-2 px-1.5' : 'col-start-2 row-start-1 self-end'} truncate text-[13px] font-semibold text-slate-950`}>{doc.title}</p>
                        <p className={`${isCatalogGrid ? 'mobile-document-meta px-1.5 pb-1.5' : 'col-start-2 row-start-2 self-start'} text-[10px] font-medium text-slate-500`}>{new Date(doc.updatedAt).toLocaleDateString(dateLocale, { day: 'numeric', month: 'short', year: 'numeric' })}</p>
                        <button
                          onClick={(e) => handleDeleteDraft(e, doc.id)}
                          className={`${isCatalogGrid ? 'absolute right-3 top-3 flex h-10 w-10 items-center justify-center bg-white/90 shadow-sm md:opacity-0 md:group-hover:opacity-100' : 'col-start-4 row-span-2 row-start-1 opacity-70'} rounded-lg p-1 text-slate-400 transition hover:bg-red-50 hover:text-red-600`}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {filteredSubmitted.length > 0 && (
                <section>
                  <div className="mb-3 flex items-center justify-between">
                    <h2 className="text-[11px] font-semibold text-slate-600">
                      {isEnglishUi ? 'Submitted work' : 'Le mie consegne'}
                    </h2>
                    <span className="rounded-full border border-amber-200 bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800">{filteredSubmitted.length}</span>
                  </div>
                  <div className={isCatalogGrid ? 'grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5' : 'flex flex-col gap-2'}>
                    {filteredSubmitted.map(doc => {
                      const hasCorrection = doc.correction?.status === 'pending'
                      return (
                        <div
                          key={doc.id}
                          onClick={() => setDocumentToOpen({ document: doc, onEdit: () => editAsCopy(doc), editLabel: isEnglishUi ? 'Edit a copy' : 'Modifica una copia' })}
                          className={`ds-well-tile group relative cursor-pointer overflow-hidden !border-0 transition-all hover:-translate-y-0.5 hover:shadow-md ${isCatalogGrid ? `flex flex-col rounded-2xl bg-white/95 p-1.5 shadow-[0_6px_20px_-14px_rgba(23,23,23,0.55)] ${hasCorrection ? 'border-amber-300' : 'border-slate-200/80 hover:border-slate-300'}` : `grid min-h-[64px] grid-cols-[36px_minmax(0,1fr)_auto_auto] grid-rows-2 items-center gap-x-3 rounded-xl px-3 py-2 shadow-sm ${hasCorrection ? 'border-amber-300 bg-amber-50 hover:bg-amber-100/70' : docCardStyle(doc.type)}`}`}
                        >
                          {isCatalogGrid && <DocumentThumbnail className="w-full shrink-0" contentJson={doc.contentJson} type={doc.type} title={doc.title} />}
                        {!readOnlyCatalog && <DuplicateDocumentButton title={doc.title} onDuplicate={() => editAsCopy(doc, false)}
                          className="absolute left-3 top-3 transition-opacity focus-visible:opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100" />}
                          {!isCatalogGrid && <div className={`col-start-1 row-span-2 row-start-1 flex h-9 w-9 items-center justify-center rounded-lg shadow-sm ${hasCorrection ? 'border border-amber-300 bg-amber-200 text-amber-900' : docColor(doc.type)}`}>{docIcon(doc.type)}</div>}
                          <span className={`${isCatalogGrid ? 'absolute right-3 top-3 shadow-sm' : 'col-start-4 row-span-2 row-start-1 self-center'} rounded-full border px-2.5 py-1 text-[10px] font-semibold ${hasCorrection ? 'border-amber-300 bg-amber-200 text-amber-900' : docBadge(doc.type)}`}>
                            {hasCorrection ? (isEnglishUi ? 'Corrections' : 'Correzioni') : docLabel(doc.type)}
                          </span>
                          <p className={`${isCatalogGrid ? 'mt-2 px-1.5' : 'col-start-2 row-start-1 self-end'} truncate text-[13px] font-semibold text-slate-950`}>{doc.title}</p>
                          <p className={`${isCatalogGrid ? 'mobile-document-meta px-1.5' : 'col-start-2 row-start-2 self-start'} text-[10px] font-medium text-slate-500`}>{new Date(doc.updatedAt).toLocaleDateString(dateLocale, { day: 'numeric', month: 'short', year: 'numeric' })}</p>
                          <div className={`${isCatalogGrid ? 'mobile-document-meta mx-1 mb-1 mt-2 inline-flex' : 'col-start-3 row-span-2 row-start-1 hidden self-center sm:inline-flex'} items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${hasCorrection ? 'border-amber-300 bg-amber-200 text-amber-900' : 'border-slate-200 bg-white/80 text-slate-600'}`}>
                            {hasCorrection ? <Sparkles className="h-3 w-3" /> : <CheckCircle className="h-3 w-3" />}
                            {hasCorrection ? (isEnglishUi ? 'Review requested' : 'Da revisionare') : (isEnglishUi ? 'Submitted' : 'Consegnato')}
                          </div>
                        </div>
                      )
                    })}
                  </div>
                </section>
              )}

              {filteredLessons.length > 0 && (() => {
                const LessonCard = ({ doc }: { doc: LessonDocument }) => (
                  <div
                    key={doc.id}
                    onClick={() => setDocumentToOpen({ document: doc, onEdit: readOnlyCatalog ? undefined : () => editAsCopy(doc), editLabel: isEnglishUi ? 'Edit a copy' : 'Modifica una copia' })}
                    className={`ds-well-tile group relative cursor-pointer overflow-hidden !border-0 transition-all hover:-translate-y-0.5 hover:shadow-md ${isCatalogGrid ? 'flex flex-col rounded-2xl border-slate-200/80 bg-white/95 p-1.5 shadow-[0_6px_20px_-14px_rgba(23,23,23,0.55)] hover:border-slate-300' : `grid min-h-[64px] grid-cols-[36px_minmax(0,1fr)_auto_auto] grid-rows-2 items-center gap-x-3 rounded-xl px-3 py-2 shadow-sm ${docCardStyle(doc.type)}`}`}
                  >
                    {isCatalogGrid && <DocumentThumbnail className="w-full shrink-0" contentJson={doc.contentJson} type={doc.type} title={doc.title} />}
                        {!readOnlyCatalog && <DuplicateDocumentButton title={doc.title} onDuplicate={() => editAsCopy(doc, false)}
                          className="absolute left-3 top-3 transition-opacity focus-visible:opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100" />}
                    {!isCatalogGrid && <div className={`col-start-1 row-span-2 row-start-1 flex h-9 w-9 items-center justify-center rounded-lg shadow-sm ${docColor(doc.type)}`}>{docIcon(doc.type)}</div>}
                    <span className={`${isCatalogGrid ? 'absolute right-3 top-3 shadow-sm' : 'col-start-4 row-span-2 row-start-1 self-center'} rounded-full border px-2.5 py-1 text-[10px] font-semibold ${docBadge(doc.type)}`}>{docLabel(doc.type)}</span>
                    <p className={`${isCatalogGrid ? 'mt-2 px-1.5' : 'col-start-2 row-start-1 self-end'} truncate text-[13px] font-semibold text-slate-950`}>{doc.title}</p>
                    <p className={`${isCatalogGrid ? 'mobile-document-meta px-1.5' : 'col-start-2 row-start-2 self-start truncate'} text-[10px] font-medium text-slate-500`}>{doc.authorName} · {new Date(doc.updatedAt).toLocaleDateString(dateLocale, { day: 'numeric', month: 'short', year: 'numeric' })}</p>
                    <div className={`${isCatalogGrid ? 'mobile-document-meta mx-1 mb-1 mt-2 inline-flex' : 'col-start-3 row-span-2 row-start-1 hidden self-center sm:inline-flex'} items-center gap-1 rounded-full border border-emerald-200 bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold text-emerald-800`}>
                      <BookOpen className="h-3 w-3" />
                      {t('documents.read_only')}
                    </div>
                  </div>
                )
                return (
                  <section>
                    <h2 className="mb-3 text-[11px] font-semibold text-slate-600">{t('documents.teacher_materials')}</h2>
                    <div className={isCatalogGrid ? 'grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5' : 'flex flex-col gap-2'}>
                      {filteredLessons.map(doc => <LessonCard key={doc.id} doc={doc} />)}
                    </div>
                  </section>
                )
              })()}
              </div>
            </div>
          </div>
          {documentDragActive && !readOnlyCatalog && (
            <div className="pointer-events-none absolute inset-4 z-50 flex items-center justify-center rounded-[28px] border-2 border-dashed border-emerald-500 bg-emerald-50/95 shadow-2xl backdrop-blur-sm">
              <div className="text-center"><FileUp className="mx-auto h-12 w-12 text-emerald-600" /><p className="mt-3 text-lg font-semibold text-slate-900">{isEnglishUi ? 'Drop files to import' : 'Rilascia i file per importarli'}</p><p className="mt-1 text-sm text-slate-600">PDF, PPT/PPTX, DOC/DOCX, MD, XLS/XLSX, CSV</p></div>
            </div>
          )}
        </div>

        {documentToOpen && <DocumentOpenModal document={documentToOpen.document} onEdit={documentToOpen.onEdit} editLabel={documentToOpen.editLabel} onClose={() => setDocumentToOpen(null)} isEnglish={isEnglishUi} />}
        {!readOnlyCatalog && showNewModal && (
          <div className="fixed inset-0 bg-slate-950/60 flex items-center justify-center z-50 p-4">
            <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-2xl">
              <h3 className="text-lg font-semibold text-slate-950 mb-2">{t('documents.create_new_title')}</h3>
              <p className="text-sm text-slate-600 mb-4">{isEnglishUi ? 'Choose whether to create a new document or a new presentation.' : 'Scegli se creare un nuovo documento o una nuova presentazione.'}</p>
              <div className="flex flex-col gap-2">
                <button className="w-full flex items-center gap-3 p-3 rounded-lg border border-emerald-200 bg-emerald-100 text-emerald-900 hover:border-emerald-300 hover:bg-emerald-200 transition text-left shadow-sm" onClick={() => { createNewDocument(); setShowNewModal(false) }}>
                  <div className="w-9 h-9 rounded-lg border border-emerald-200 bg-white/80 flex items-center justify-center text-emerald-800 flex-shrink-0"><FileText className="h-4 w-4" /></div>
                  <span className="text-sm font-semibold">{t('documents.new_document')}</span>
                </button>
                <button className="w-full flex items-center gap-3 p-3 rounded-lg border border-emerald-200 bg-white text-emerald-900 hover:border-emerald-300 hover:bg-emerald-50 transition text-left shadow-sm" onClick={() => { setShowPresentationStudio(true); setShowNewModal(false) }}>
                  <div className="w-9 h-9 rounded-lg border border-emerald-200 bg-emerald-100 flex items-center justify-center text-emerald-800 flex-shrink-0"><Monitor className="h-4 w-4" /></div>
                  <span className="text-sm font-semibold">{t('documents.new_presentation')}</span>
                </button>
                <button className="w-full flex items-center gap-3 p-3 rounded-lg border border-cyan-200 bg-cyan-50 text-cyan-900 hover:bg-cyan-100 transition text-left shadow-sm" onClick={() => { createNewSheet(); setShowNewModal(false) }}>
                  <div className="w-9 h-9 rounded-lg border border-cyan-200 bg-white flex items-center justify-center text-cyan-800 flex-shrink-0"><FileSpreadsheet className="h-4 w-4" /></div><span className="text-sm font-semibold">{isEnglishUi ? 'Tables' : 'Tabelle'}</span>
                </button>
              </div>
              <div className="flex justify-end mt-4">
                <Button variant="outline" onClick={() => setShowNewModal(false)}>{isEnglishUi ? 'Cancel' : 'Annulla'}</Button>
              </div>
            </div>
          </div>
        )}
      </>
    )
  }

  if (readOnlyCatalog) {
    const slideDimensions = FORMAT_DIMENSIONS[document.format]
    return (
      <div className="flex h-full min-h-0 flex-col overflow-hidden bg-slate-100">
        <header className="z-10 flex h-14 shrink-0 items-center gap-2 border-b border-slate-200 bg-white/95 px-3 shadow-sm backdrop-blur-xl">
          <button
            type="button"
            onClick={() => setViewMode('list')}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-slate-700 active:scale-95"
            aria-label={isEnglishUi ? 'Back to documents' : 'Torna ai documenti'}
          >
            <ChevronLeft className="h-5 w-5" />
          </button>
          <div className="min-w-0 flex-1 px-1">
            <h2 className="truncate text-sm font-semibold text-slate-950">{document.title}</h2>
            <p className="text-[10px] font-semibold text-sky-700">{isEnglishUi ? 'Read only' : 'Sola lettura'}</p>
          </div>
          {mode === 'slides' && document.slides.length > 1 && (
            <>
              <button
                type="button"
                onClick={() => setCurrentSlideIndex((index) => Math.max(0, index - 1))}
                disabled={currentSlideIndex === 0}
                className="hidden h-9 w-9 items-center justify-center rounded-xl bg-slate-100 text-slate-700 disabled:opacity-30 md:flex"
                aria-label={isEnglishUi ? 'Previous slide' : 'Slide precedente'}
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <span className="hidden min-w-9 text-center text-[11px] font-semibold tabular-nums text-slate-500 md:inline">{currentSlideIndex + 1}/{document.slides.length}</span>
              <button
                type="button"
                onClick={() => setCurrentSlideIndex((index) => Math.min(document.slides.length - 1, index + 1))}
                disabled={currentSlideIndex === document.slides.length - 1}
                className="hidden h-9 w-9 items-center justify-center rounded-xl bg-slate-100 text-slate-700 disabled:opacity-30 md:flex"
                aria-label={isEnglishUi ? 'Next slide' : 'Slide successiva'}
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </>
          )}
        </header>

        <main className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3">
          {mode === 'pdf' && (
            <iframe src={document.textContent || ''} className="h-full min-h-[70dvh] w-full rounded-2xl border-0 bg-white shadow-sm" title={document.title} />
          )}
          {mode === 'web' && (
            <>
              <OfflineCopyBar title={document.title} html={document.webUrl ? undefined : document.textContent} copies={document.offline} />
              {/* Uploaded pages are untrusted: always sandboxed, never same-origin with the app. */}
              {document.webUrl
                ? <InteractiveHtmlFrame src={document.webUrl} className="h-full min-h-[70dvh] w-full rounded-2xl border-0 bg-white shadow-sm" title={document.title} />
                : <InteractiveHtmlFrame srcDoc={document.textContent || ''} className="h-full min-h-[70dvh] w-full rounded-2xl border-0 bg-white shadow-sm" title={document.title} />}
            </>
          )}
          {mode === 'document' && (
            <article className="mx-auto min-h-full w-full max-w-3xl rounded-2xl bg-white px-5 py-7 text-[16px] leading-7 text-slate-800 shadow-sm [&_h1]:mb-5 [&_h1]:text-3xl [&_h1]:font-semibold [&_h2]:mb-4 [&_h2]:text-2xl [&_h2]:font-semibold [&_h3]:mb-3 [&_h3]:text-xl [&_h3]:font-semibold [&_img]:h-auto [&_img]:max-w-full [&_li]:my-1 [&_ol]:my-4 [&_ol]:pl-6 [&_p]:mb-4 [&_table]:w-full [&_table]:overflow-x-auto [&_ul]:my-4 [&_ul]:pl-6" dangerouslySetInnerHTML={{ __html: document.textContent || '' }} />
          )}
          {mode === 'slides' && (
            <>
            <div ref={mobileSlidesViewportRef} className="space-y-4 md:hidden">
              {document.slides.map((slide, index) => (
                <section key={slide.id} className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
                  <div className="flex items-center justify-between border-b border-slate-100 px-3 py-2">
                    <span className="text-[10px] font-semibold text-indigo-700">Slide {index + 1}</span>
                    <span className="max-w-[70%] truncate text-xs font-semibold text-slate-700">{slide.title}</span>
                  </div>
                  <div className="flex justify-center overflow-hidden bg-slate-100 p-2">
                    <div className="theme-keep relative origin-top bg-white" style={{ width: slideDimensions.width * mobileSlideScale, height: slideDimensions.height * mobileSlideScale }}>
                      <div className="theme-keep relative origin-top-left bg-white" style={{ width: slideDimensions.width, height: slideDimensions.height, transform: `scale(${mobileSlideScale})` }}>
                        {!slide.blocks.some(block => block.type === 'text' || block.type === 'image') && <h3 className="pointer-events-none absolute inset-x-8 top-8 z-10 text-4xl font-semibold text-slate-900">{slide.title}</h3>}
                        <SlideEditor blocks={slide.blocks} backgroundColor={slide.backgroundColor} onChange={() => {}} selectedBlockId={null} onSelectBlock={() => {}} scale={mobileSlideScale} readOnly slideWidth={slideDimensions.width} slideHeight={slideDimensions.height} />
                      </div>
                    </div>
                  </div>
                </section>
              ))}
            </div>
            <div className="hidden min-h-full items-start justify-center pt-3 md:flex">
              <div className="theme-keep overflow-hidden rounded-xl bg-white shadow-lg" style={{ width: slideDimensions.width * scale, height: slideDimensions.height * scale }}>
                <div
                  ref={canvasRef}
                  className="theme-keep relative origin-top-left bg-white"
                  style={{ width: slideDimensions.width, height: slideDimensions.height, transform: `scale(${scale})` }}
                >
                  {!currentSlide.blocks.some(block => block.type === 'text' || block.type === 'image') && (
                    <h3 className="pointer-events-none absolute inset-x-8 top-8 z-10 text-4xl font-semibold text-slate-900">{currentSlide.title}</h3>
                  )}
                  <SlideEditor
                    blocks={currentSlide.blocks}
                    backgroundColor={currentSlide.backgroundColor}
                    onChange={() => {}}
                    selectedBlockId={null}
                    onSelectBlock={() => {}}
                    scale={scale}
                    readOnly
                    slideWidth={slideDimensions.width}
                    slideHeight={slideDimensions.height}
                  />
                </div>
              </div>
            </div>
            </>
          )}
          {mode === 'sheet' && (
            <div className="pointer-events-none min-w-[760px] rounded-2xl bg-white p-2 shadow-sm">
              <SpreadsheetEditor
                data={document.sheetData || DEFAULT_SHEET_DATA}
                onDataChange={() => {}}
                chartConfig={document.sheetChart || DEFAULT_SHEET_CHART}
                onChartConfigChange={() => {}}
                styles={document.sheetStyles || {}}
                dimensions={document.sheetDimensions || {}}
              />
            </div>
          )}
          {mode === 'canvas' && (
            <div className="min-h-[70dvh] overflow-hidden rounded-2xl bg-white shadow-sm">
              <CollaborativeCanvas
                key={document.id}
                role="student"
                sessionId={sessionId}
                canvasName={document.title}
                title={document.title}
                onTitleChange={() => {}}
                initialContent={document.canvasContent || DEFAULT_CANVAS_CONTENT}
                onContentChange={() => {}}
                readOnly
              />
            </div>
          )}
        </main>
      </div>
    )
  }

  return (
    <>
      <div className="relative h-full flex flex-col bg-slate-100 overflow-hidden">
          {showPresentationStudio && (
            <PresentationStudio
              onClose={() => setShowPresentationStudio(false)}
              onCreate={createPresentationFromStudio}
              onBlank={() => { setShowPresentationStudio(false); createNewPresentation() }}
            />
          )}

        <DocumentEditorHeader
          mode={mode}
          backLabel={t('documents.title_my_documents')}
          onBack={() => setViewMode('list')}
          title={document.title}
          onTitleChange={handleTitleChange}
          titleDisabled={isEditorReadOnly}
          titlePlaceholder={filenamePlaceholder}
          presence={<PresenceAvatars people={documentPresence.others} />}
          badges={(
            <>
              {isReadOnlyLesson && (
                <span className="inline-flex shrink-0 items-center rounded-full bg-emerald-100 px-2.5 py-1 text-[11px] font-semibold text-emerald-800">
                  {isEnglishUi ? 'Lesson · read only' : 'Lezione · sola lettura'}
                </span>
              )}
              {activeSubmittedDocument && (
                <span className={`inline-flex shrink-0 items-center rounded-full px-2.5 py-1 text-[11px] font-semibold ${activeSubmittedDocument.correction?.status === 'pending' ? 'bg-amber-100 text-amber-900' : 'bg-slate-100 text-slate-700'}`}>
                  {activeSubmittedDocument.correction?.status === 'pending'
                    ? (isEnglishUi ? 'Teacher corrections' : 'Correzioni del docente')
                    : (isEnglishUi ? 'Submitted · read only' : 'Consegna · sola lettura')}
                </span>
              )}
            </>
          )}
          tools={(
            <>
              {(mode === 'document' || mode === 'slides') && !isEditorReadOnly && <DocumentShareButton getSource={async () => {
                const id = await upsertDraft()
                if (!id) throw new Error('Salvataggio non riuscito')
                return { source_kind: 'draft', source_id: id }
              }} />}
              <HeaderIconButton label={t('documents.new')} onClick={() => setShowNewModal(true)}>
                <Plus className="h-4 w-4" />
              </HeaderIconButton>
              {mode === 'document' && (
                <>
                <HeaderPageSetupMenu value={pageSetup} onChange={setPageSetup} disabled={isEditorReadOnly} />
                <HeaderIconButton label={isEnglishUi ? 'Header and footer' : 'Intestazione e piè di pagina'} onClick={() => { setHeaderFooterTab('header'); setHeaderFooterDialog('header') }} active={Boolean(headerFooterDialog) } disabled={isEditorReadOnly}>
                  <PanelTop className="h-4 w-4" />
                </HeaderIconButton>
                </>
              )}
              {mode === 'slides' && !isEditorReadOnly && (
                <HeaderIconButton label={isEnglishUi ? 'Save as template' : 'Salva come template'} onClick={saveCurrentPresentationAsTemplate}>
                  <Save className="h-4 w-4" />
                </HeaderIconButton>
              )}
              {!isEditorReadOnly && !['canvas', 'web'].includes(mode) && (
                <HeaderExportMenu
                  label={isEnglishUi ? 'Export' : 'Esporta'}
                  exporting={documentExporting}
                  onExport={(format) => void exportCurrentDocument(format)}
                  googleWorkspace={mode === 'document' || mode === 'slides' ? {
                    kind: mode,
                    getDocument: () => {
                      const { contentJson } = buildNativeContentJson(false)
                      return {
                        title: document.title,
                        content_json: mode === 'document' ? withPageBreaks(contentJson, editor?.view.dom as HTMLElement | undefined) : contentJson,
                      }
                    },
                  } : undefined}
                  formats={[
                    { value: 'pdf' as const, label: 'PDF' },
                    ...(mode === 'slides' ? [{ value: 'pptx' as const, label: 'PowerPoint (.pptx)' }, { value: 'ppt' as const, label: 'PowerPoint 97-2003 (.ppt)' }] : []),
                    ...(mode === 'slides' || mode === 'document' || mode === 'sheet' ? [{ value: 'docx' as const, label: 'Word (.docx)' }] : []),
                    ...(mode === 'document' ? [{ value: 'doc' as const, label: 'Word 97-2003 (.doc)' }] : []),
                    ...(mode === 'sheet' ? [{ value: 'xlsx' as const, label: 'Excel (.xlsx)' }] : []),
                  ]}
                />
              )}
              {mode === 'slides' && !isEditorReadOnly && (
                <>
                  <HeaderToolDivider />
                  <PresentationDeckTools
                    slides={document.slides as StudioSlide[]}
                    theme={document.theme}
                    dims={FORMAT_DIMENSIONS[document.format]}
                    onApply={(slides, theme) => setDocument(prev => ({ ...prev, slides: slides as Slide[], ...(theme ? { theme } : {}) }))}
                    onJump={(slideIndex, blockId) => { setCurrentSlideIndex(Math.min(slideIndex, document.slides.length - 1)); setSelectedBlockId(blockId) }}
                    onPatchImage={(slideId, blockId, url) => setDocument(prev => ({ ...prev, slides: withImage(prev.slides, slideId, blockId, url) }))}
                    deckTitle={document.title}
                    format={document.format === '4:3' ? '4:3' : '16:9'}
                    currentSlideIndex={currentSlideIndex}
                  />
                </>
              )}
              {mode === 'document' && !isEditorReadOnly && (
                <>
                  <HeaderToolDivider />
                  {!authenticatedMode && <HeaderAssistantButton open={presentationChatOpen} onClick={() => setPresentationChatOpen(v => !v)} label={isEnglishUi ? 'Assistant' : 'Assistente'} />}
                </>
              )}
            </>
          )}
          primary={mode === 'document' && authenticatedMode && draftId ? (
            <AuthenticatedWritingBar
              role="student"
              draftId={draftId}
              editor={editor}
              sealedAt={activeDraft?.sealedAt ?? null}
              onBeforeSeal={() => upsertDraft()}
              onSealed={(sealedAt) => {
                setDraftDocuments(previous => previous.map(item => item.id === draftId ? { ...item, sealedAt } : item))
                if (activeDraft?.taskId) {
                  void queryClient.invalidateQueries({ queryKey: ['student-tasks'] })
                  toast({ title: tl("Tema consegnato"), description: tl("Il testo sigillato è arrivato al docente.") })
                }
              }}
            />
          ) : isReadOnlyLesson || activeSubmittedDocument ? undefined : submitted ? (
            <Button tone="neutral" surface="solid" density="compact" className="rounded-full" onClick={resetDocument}>
              <Plus className="h-4 w-4 mr-1.5" />
              {t('documents.new_document')}
            </Button>
          ) : (
            <Button tone="accent" surface="solid" density="compact" className="rounded-full" onClick={() => setShowSubmitModal(true)}>
              <Send className="h-4 w-4 mr-1.5" />
              {t('documents.send_to_teacher')}
            </Button>
          )}
        />

        {activeSubmittedDocument?.correction?.status === 'pending' && (
          <div
            className="group flex shrink-0 items-center justify-between gap-4 border-b border-amber-300 bg-amber-100 px-5 py-3 shadow-sm"
            onMouseEnter={() => loadSubmittedDocument(activeSubmittedDocument, true)}
            onMouseLeave={() => loadSubmittedDocument(activeSubmittedDocument, false)}
          >
            <div className="flex min-w-0 items-center gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-amber-300 bg-amber-200 text-amber-900">
                <Sparkles className="h-4 w-4" />
              </div>
              <div className="min-w-0">
                <p className="text-sm font-semibold text-amber-950">
                  {isCorrectionPreview
                    ? (isEnglishUi ? 'Correction preview' : 'Anteprima delle correzioni')
                    : (isEnglishUi ? 'Teacher corrections available' : 'Correzioni del docente disponibili')}
                </p>
                <p className="truncate text-xs font-medium text-amber-800">
                  {isEnglishUi
                    ? 'Hover here to compare the corrected version, then accept the complete suggestion set.'
                    : 'Passa qui il mouse per confrontare la versione corretta, poi accetta l’intero gruppo di suggerimenti.'}
                </p>
              </div>
            </div>
            <Button
              type="button"
              onClick={(event) => { event.stopPropagation(); void acceptActiveCorrection() }}
              disabled={isAcceptingCorrection}
              className="shrink-0 border border-amber-400 bg-amber-700 font-semibold text-white hover:bg-amber-800"
            >
              <CheckCircle className="mr-2 h-4 w-4" />
              {isAcceptingCorrection
                ? (isEnglishUi ? 'Accepting…' : 'Accettazione…')
                : (isEnglishUi ? 'Accept all corrections' : 'Accetta tutte le correzioni')}
            </Button>
          </div>
        )}

        {slideStyleOpen && mode === 'slides' && (
          <SlideStyleDialog
            slides={document.slides as StudioSlide[]}
            currentSlideIndex={currentSlideIndex}
            theme={document.theme}
            dims={FORMAT_DIMENSIONS[document.format]}
            onApply={(slides) => setDocument(prev => ({ ...prev, slides: slides as Slide[] }))}
            onClose={() => setSlideStyleOpen(false)}
          />
        )}
        {/* Unified Toolbar */}
        {!isEditorReadOnly && mode !== 'sheet' && mode !== 'canvas' && mode !== 'pdf' && mode !== 'web' && (
        <div ref={toolbarHostRef}>
          <UnifiedToolbar
            mode={mode}
            slideHistory={mode === 'slides' ? slideHistory : undefined}
            editor={editor}
            showRuledLines={showRuledLines}
            lineSpacing={pageSetup.lineSpacing}
            onLineSpacingChange={(lineSpacing) => setPageSetup((previous) => ({ ...previous, lineSpacing }))}
            onToggleRuledLines={() => setShowRuledLines(v => !v)}
            scale={scale}
            setScale={setScale}
            onAddSlideBlock={addSlideBlock}
            onAddSlideImage={addSlideImage}
            selectedBlock={selectedBlock}
            selectionCount={selectedBlockIds.length || 1}
            selectedBlocks={currentSlide.blocks.filter(block => selectedBlockIds.includes(block.id))}
            documentColors={mode === 'slides' ? collectDocumentColors(document.slides.flatMap(slide => slide.blocks)) : []}
            onUpdateBlockStyle={updateBlockStyle}
            activeBlockEditor={activeBlockEditor}
            snapOptions={snapOptions}
            onChangeSnapOptions={setSnapOptions}
            layersPanelOpen={layersPanelOpen}
            onToggleLayersPanel={() => setLayersPanelOpen(v => !v)}
            layoutPanelOpen={layoutPanelOpen}
            onToggleLayoutPanel={mode === 'slides' ? () => setLayoutPanelOpen(v => !v) : undefined}
            trailing={mode === 'slides' && !authenticatedMode ? <HeaderAssistantButton open={presentationChatOpen} onClick={() => setPresentationChatOpen(v => !v)} label={isEnglishUi ? 'Assistant' : 'Assistente'} /> : undefined}
            onOpenSlideStyle={mode === 'slides' ? () => setSlideStyleOpen(true) : undefined}
            onArrangeBlocks={mode === 'slides' ? arrangeSelection : undefined}
            onGroupBlocks={mode === 'slides' ? groupSelection : undefined}
            onUngroupBlocks={mode === 'slides' ? ungroupSelection : undefined}
            allowAI={!authenticatedMode}
            onOpenAIAssist={() => {
              if (!authenticatedMode) setPresentationChatOpen(true)
            }}
            onAIAssistAnchorChange={() => {
              if (!toolbarHostRef.current) return
              const rect = toolbarHostRef.current.getBoundingClientRect()
              setAiPanelAnchor({
                x: Math.max(20, rect.right - 360),
                y: rect.bottom + 8
              })
            }}
          />
        </div>
        )}

        {mode === 'document' && activeDraft?.authenticated && activeDraft.taskId && (
          <WritingTaskBanner taskId={activeDraft.taskId} editor={editor} />
        )}

        {mode === 'slides' && selectedBlock && !isEditorReadOnly && (
          <div className="flex h-10 shrink-0 items-center gap-2 border-b border-slate-200 bg-white px-4 text-xs text-slate-700">
            <span className="font-semibold text-slate-500">{isEnglishUi ? 'Layer' : 'Livello'}</span>
            <Button variant="ghost" size="sm" className="h-7 px-2" onClick={() => moveSelectedBlockLayer('back')}>
              {isEnglishUi ? 'Back' : 'Dietro'}
            </Button>
            <Button variant="ghost" size="sm" className="h-7 px-2" onClick={() => moveSelectedBlockLayer('backward')}>
              {isEnglishUi ? 'Down' : 'Giù'}
            </Button>
            <span className="rounded-full border border-slate-200 bg-slate-50 px-2 py-1 font-semibold">
              {(selectedBlock.zIndex ?? currentSlide.blocks.findIndex(block => block.id === selectedBlock.id)) + 1} / {currentSlide.blocks.length}
            </span>
            <Button variant="ghost" size="sm" className="h-7 px-2" onClick={() => moveSelectedBlockLayer('forward')}>
              {isEnglishUi ? 'Up' : 'Su'}
            </Button>
            <Button variant="ghost" size="sm" className="h-7 px-2" onClick={() => moveSelectedBlockLayer('front')}>
              {isEnglishUi ? 'Front' : 'Davanti'}
            </Button>
          </div>
        )}

        <div className="flex-1 flex overflow-hidden">

          {/* LEFT SIDEBAR: Documents & Slides */}
          <div className={`${mode === 'slides' ? 'w-64' : 'w-0'} flex shrink-0 flex-col overflow-hidden border-r border-slate-200 bg-white transition duration-200`}>

            {/* Slide Navigation (Only in Slide Mode). Read-only lessons keep it to move between slides. */}
            {mode === 'slides' && (
              <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                 <div className="p-3 border-b flex justify-between items-center bg-white">
                   <div>
                     <span className="font-semibold text-[10px] text-slate-600">{isEnglishUi ? 'Pages / Slides' : 'Pagine / Slide'}</span>
                     {!isEditorReadOnly && selectedSlideIds.length > 1 && <span className="ml-2 rounded-full bg-indigo-100 px-2 py-0.5 text-[10px] font-semibold text-indigo-700">{selectedSlideIds.length}</span>}
                     {!isEditorReadOnly && <p className="mt-1 text-[9px] font-medium text-slate-400">{isEnglishUi ? 'Ctrl/⌘ or Shift to select multiple' : 'Ctrl/⌘ o Shift per selezionare più slide'}</p>}
                   </div>
                   {!isEditorReadOnly && <Button size="icon" variant="ghost" className="h-7 w-7 rounded-lg bg-slate-900 text-white hover:bg-slate-800" onClick={addSlide}>
                     <Plus className="h-4 w-4" />
                   </Button>}
                 </div>
                 <div
                   className="relative flex-1 overflow-y-auto p-2 space-y-2 scrollbar-hide outline-none"
                   tabIndex={0}
                   role="listbox"
                   ref={slideListRef}
                   {...(isEditorReadOnly ? {} : slideDrag.listProps)}
                   aria-label={isEnglishUi ? 'Slides (use Up/Down arrows to change slide)' : 'Slide (usa le frecce Su/Giù per cambiare slide)'}
                   onKeyDown={handleSlideListKeyDown}
                 >
                   {document.slides.map((slide, idx) => (
                     <motion.div
                       layout="position"
                       transition={{ layout: { duration: reducedMotion ? 0 : 0.2, ease: "easeOut" } }}
                       key={slide.id}
                       data-slide-index={idx}
                       role="option"
                       aria-selected={idx === currentSlideIndex}
                       draggable={!isEditorReadOnly}
                       onDragStartCapture={event => { if (!isEditorReadOnly) slideDrag.start(event, selectedSlideIds.includes(slide.id) ? selectedSlideIds : [slide.id]) }}
                       onDragEndCapture={slideDrag.stop}
                       style={{ opacity: slideDrag.draggedIds.includes(slide.id) ? 0.35 : 1 }}
                       onMouseDown={(event) => { if (event.shiftKey) event.preventDefault() }}
                       onClick={(event) => (isEditorReadOnly ? setCurrentSlideIndex(idx) : selectSlide(idx, event))}
                       className={`p-3 rounded-lg border transition-colors group relative ${idx === currentSlideIndex
                         ? 'bg-indigo-100 text-indigo-950 border-indigo-500 shadow-md ring-2 ring-indigo-400'
                         : selectedSlideIds.includes(slide.id)
                         ? 'bg-indigo-50 text-indigo-950 border-indigo-300 shadow-sm ring-1 ring-indigo-100'
                         : 'bg-white hover:bg-slate-50 border-slate-200 hover:border-slate-400'}`}
                     >
                       <div className="text-[10px] font-semibold text-slate-400 mb-1">Slide {idx + 1}</div>
                       <div className="pr-12 text-sm truncate font-semibold text-slate-800">{slide.title}</div>
                       {!isEditorReadOnly && <>
                       <button
                         onClick={(e) => { e.stopPropagation(); deleteSlide(idx); }}
                         className="absolute top-2 right-2 opacity-0 group-hover:opacity-100 text-slate-400 hover:text-red-500 transition-opacity"
                         title={isEnglishUi ? 'Delete slide' : 'Elimina slide'}
                       >
                         <Trash2 className="h-3.5 w-3.5" />
                       </button>
                       <button
                         onClick={(e) => { e.stopPropagation(); duplicateSlide(idx); }}
                         className="absolute bottom-2 right-2 opacity-0 group-hover:opacity-100 text-slate-400 hover:text-emerald-600 transition-opacity"
                         title={isEnglishUi ? 'Duplicate slide' : 'Duplica slide'}
                       >
                         <Copy className="h-3.5 w-3.5" />
                       </button>
                       </>}
                     </motion.div>
                   ))}
                   {slideDrag.markerTop !== null && (
                     <motion.div
                       aria-hidden="true"
                       className="pointer-events-none absolute inset-x-2 z-20 h-1 rounded-full"
                       style={{ backgroundColor: 'var(--logo-violet)', margin: 0 }}
                       initial={false}
                       animate={{ top: slideDrag.markerTop - 2 }}
                       transition={{ duration: reducedMotion ? 0 : 0.1, ease: 'easeOut' }}
                     />
                   )}
                 </div>
              </div>
            )}

            <div className="hidden">
              {mode === 'slides' && !isEditorReadOnly && (
                <section>
                  <div className="mb-3 flex items-center justify-between px-1">
                    <h3 className="font-semibold text-[10px] text-slate-600">Template</h3>
                    <span className="text-[10px] font-semibold bg-indigo-700 text-white px-1.5 py-0.5 rounded-full">{presentationTemplates.length}</span>
                  </div>
                  <div className="space-y-2">
                    {presentationTemplates.length === 0 ? (
                      <div className="rounded-lg border border-dashed border-slate-200 bg-white p-3 text-[11px] font-medium text-slate-400">
                        {isEnglishUi ? 'No templates saved' : 'Nessun template salvato'}
                      </div>
                    ) : presentationTemplates.map(template => (
                      <button
                        key={template.id}
                        type="button"
                        onClick={() => applyPresentationTemplate(template.id)}
                        className="flex w-full items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-left text-sm font-semibold text-slate-800 hover:border-indigo-200 hover:bg-indigo-50"
                      >
                        <Layers className="h-4 w-4 text-indigo-600" />
                        <span className="min-w-0 flex-1 truncate">{template.name}</span>
                      </button>
                    ))}
                  </div>
                </section>
              )}

              {/* Drafts Section */}
              <section>
                <div className="flex items-center justify-between mb-3 px-1">
                  <h3 className="font-semibold text-[10px] text-slate-600">{t('documents.my_drafts')}</h3>
                  <span className="text-[10px] font-semibold bg-slate-900 text-white px-1.5 py-0.5 rounded-full">{draftDocuments.length}</span>
                </div>
                
                <div className="space-y-2">
                  {draftDocuments.length === 0 && (
                    <div className="text-center py-6 px-4 bg-white/40 rounded-2xl border border-dashed border-slate-200">
                      <p className="text-[10px] font-medium text-slate-400">{isEnglishUi ? 'No saved documents' : 'Nessun documento salvato'}</p>
                    </div>
                  )}
                  {draftDocuments.map((doc) => (
                    <div
                      key={doc.id}
                      onClick={() => void loadDraft(doc)}
                      className={`
                        group flex flex-col p-3 rounded-lg transition border cursor-pointer backdrop-blur-md
                        ${draftId === doc.id && !isReadOnlyLesson
                          ? 'bg-slate-950 border-slate-950 shadow-md text-white'
                          : 'bg-white border-slate-200 hover:bg-white hover:border-slate-400'}
                      `}
                    >
                      <div className="flex items-center gap-3 mb-2">
                        <div className={`p-2 rounded-xl shadow-sm ${
                          doc.type === 'presentation' ? 'bg-indigo-100 text-indigo-600' : 
                          doc.type === 'sheet' ? 'bg-sky-100 text-sky-700' : 
                          doc.type === 'canvas' ? 'bg-amber-100 text-amber-700' : 
                          'bg-emerald-100 text-emerald-600'
                        }`}>
                          {doc.type === 'presentation' ? <MonitorPlay className="h-4 w-4" /> : 
                           doc.type === 'sheet' ? <FileSpreadsheet className="h-4 w-4" /> : 
                           doc.type === 'canvas' ? <PenTool className="h-4 w-4" /> : 
                           <FileText className="h-4 w-4" />}
                        </div>
                        <div className="flex-1 min-w-0">
                          <p className={`text-sm font-semibold truncate ${draftId === doc.id && !isReadOnlyLesson ? 'text-white' : 'text-slate-800'}`}>
                            {doc.title}
                          </p>
                        </div>
                        <button
                          onClick={(e) => handleDeleteDraft(e, doc.id)}
                          className="opacity-0 group-hover:opacity-100 p-1 text-slate-400 hover:text-red-500 transition"
                          title={t('documents.delete_draft')}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                      
                      <div className="flex items-center justify-between mt-auto">
                        <div className={`flex items-center gap-1.5 text-[10px] font-semibold ${draftId === doc.id && !isReadOnlyLesson ? 'text-white/70' : 'text-slate-500'}`}>
                          <Clock className="h-3 w-3" />
                          {new Date(doc.updatedAt).toLocaleDateString(dateLocale, { day: 'numeric', month: 'short' })}
                        </div>
                        <div className="flex items-center gap-1.5">
                           <span className={`text-[9px] font-semibold tracking-tighter ${draftId === doc.id && !isReadOnlyLesson ? 'text-white/60': 'text-slate-400'}`}>{t('documents.personal')}</span>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </section>

              {/* Submitted documents and teacher corrections */}
              <section>
                <div className="mb-3 flex items-center justify-between px-1">
                  <h3 className="text-[10px] font-semibold text-slate-600">{isEnglishUi ? 'Submitted work' : 'Le mie consegne'}</h3>
                  <span className="rounded-full bg-amber-700 px-1.5 py-0.5 text-[10px] font-semibold text-white">{submittedDocuments.length}</span>
                </div>
                <div className="space-y-2">
                  {submittedDocuments.length === 0 && (
                    <div className="rounded-2xl border border-dashed border-slate-200 bg-white/40 px-4 py-6 text-center">
                      <p className="text-[10px] font-medium text-slate-400">{isEnglishUi ? 'No submitted documents' : 'Nessuna consegna'}</p>
                    </div>
                  )}
                  {submittedDocuments.map(doc => {
                    const isActive = activeSubmittedDocument?.submissionId === doc.submissionId
                    const hasCorrection = doc.correction?.status === 'pending'
                    return (
                      <button
                        key={doc.id}
                        type="button"
                        onClick={() => setDocumentToOpen({ document: doc, onEdit: () => editAsCopy(doc), editLabel: isEnglishUi ? 'Edit a copy' : 'Modifica una copia' })}
                        className={`flex w-full flex-col rounded-lg border p-3 text-left transition ${isActive ? 'border-amber-500 bg-amber-500 text-white shadow-md' : hasCorrection ? 'border-amber-300 bg-amber-50 hover:bg-amber-100' : 'border-slate-200 bg-white hover:border-slate-400'}`}
                      >
                        <div className="flex w-full items-center gap-3">
                          <div className={`rounded-xl p-2 ${isActive ? 'bg-white/20 text-white' : hasCorrection ? 'bg-amber-200 text-amber-900' : 'bg-slate-100 text-slate-700'}`}>
                            {doc.type === 'presentation' ? <MonitorPlay className="h-4 w-4" /> : doc.type === 'sheet' ? <FileSpreadsheet className="h-4 w-4" /> : doc.type === 'canvas' ? <PenTool className="h-4 w-4" /> : <FileText className="h-4 w-4" />}
                          </div>
                          <span className="min-w-0 flex-1 truncate text-sm font-semibold">{doc.title}</span>
                          {hasCorrection && <Sparkles className={`h-4 w-4 shrink-0 ${isActive ? 'text-white' : 'text-amber-700'}`} />}
                        </div>
                        <span className={`mt-2 text-[10px] font-semibold ${isActive ? 'text-white/80': hasCorrection ? 'text-amber-800': 'text-slate-400'}`}>
                          {hasCorrection ? (isEnglishUi ? 'Corrections available' : 'Correzioni disponibili') : (isEnglishUi ? 'Submitted' : 'Consegnato')}
                        </span>
                      </button>
                    )
                  })}
                </div>
              </section>

              {/* Lessons Section */}
              <section>
                <div className="flex items-center justify-between mb-3 px-1">
                  <h3 className="font-semibold text-[10px] text-slate-600">{t('documents.shared_materials')}</h3>
                  <span className="text-[10px] font-semibold bg-emerald-700 text-white px-1.5 py-0.5 rounded-full">{lessonDocuments.length}</span>
                </div>

                <div className="space-y-2">
                  {lessonDocuments.length === 0 && (
                    <div className="text-center py-6 px-4 bg-white/40 rounded-2xl border border-dashed border-slate-200">
                      <p className="text-[10px] font-medium text-slate-400">{isEnglishUi ? 'No materials shared by the teacher' : 'Nessun materiale condiviso dal docente'}</p>
                    </div>
                  )}
                  {/* UDA folder headers inline in the list */}
                  {(() => {
                    const seen = new Set<string>()
                    return lessonDocuments.map((doc) => (
                      <>
                        {doc.udaFolder && !seen.has(doc.udaFolder) && (() => { seen.add(doc.udaFolder!); return (
                          <p key={`folder-${doc.udaFolder}`} className="text-[10px] font-semibold text-indigo-400 mt-3 mb-1 px-1">📁 {doc.udaFolder}</p>
                        ) })()}
                    <div
                      key={doc.id}
                      onClick={() => setDocumentToOpen({ document: doc, onEdit: readOnlyCatalog ? undefined : () => editAsCopy(doc), editLabel: isEnglishUi ? 'Edit a copy' : 'Modifica una copia' })}
                      className={`
                        group flex flex-col p-3 rounded-lg transition border cursor-pointer backdrop-blur-md
                        ${activeLessonTaskId === doc.taskId
                          ? 'bg-emerald-700 border-emerald-700 shadow-md text-white'
                          : 'bg-white border-slate-200 hover:bg-white hover:border-slate-400'}
                      `}
                    >
                      <div className="flex items-center gap-3 mb-2">
                        <div className={`p-2 rounded-xl ${
                          doc.type === 'presentation' ? 'bg-indigo-100 text-indigo-700' :
                          doc.type === 'pdf' ? 'bg-red-100 text-red-700' :
                          doc.type === 'web' ? 'bg-fuchsia-100 text-fuchsia-700' :
                          doc.type === 'canvas' ? 'bg-amber-100 text-amber-700' :
                          doc.type === 'sheet' ? 'bg-sky-100 text-sky-700' :
                          'bg-emerald-100 text-emerald-700'
                        }`}>
                          {doc.type === 'presentation' ? <Monitor className="h-4 w-4" /> : 
                           doc.type === 'pdf' ? <FileText className="h-4 w-4" /> :
                           doc.type === 'web' ? <MonitorPlay className="h-4 w-4" /> :
                           doc.type === 'canvas' ? <PenTool className="h-4 w-4" /> : 
                           doc.type === 'sheet' ? <FileSpreadsheet className="h-4 w-4" /> :
                           <BookOpen className="h-4 w-4" />}
                        </div>
                        <div className="flex-1 min-w-0">
                          <p className={`text-sm font-semibold truncate ${activeLessonTaskId === doc.taskId ? 'text-white' : 'text-slate-800'}`}>
                            {doc.title}
                          </p>
                          <p className={`text-[10px] font-medium flex items-center gap-1 ${activeLessonTaskId === doc.taskId ? 'text-white/75' : 'text-slate-500'}`}>
                            <User className={`h-2.5 w-2.5 ${activeLessonTaskId === doc.taskId ? 'text-white/75' : 'text-emerald-600'}`} />
                            {doc.authorName}
                          </p>
                        </div>
                      </div>
                      
                      <div className="flex items-center justify-between mt-auto">
                        <div className={`flex items-center gap-1.5 text-[10px] font-semibold ${activeLessonTaskId === doc.taskId ? 'text-white/70' : 'text-slate-500'}`}>
                          <Calendar className="h-3 w-3" />
                          {new Date(doc.updatedAt).toLocaleDateString(dateLocale, { day: 'numeric', month: 'short' })}
                        </div>
                        <div className="flex items-center gap-1.5">
                           <div className={`flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[9px] font-semibold tracking-tighter ${activeLessonTaskId === doc.taskId ? 'bg-white/15 text-white': 'bg-emerald-700 text-white'}`}>
                             <Share2 className="h-2 w-2" />
                             {isEnglishUi ? 'Shared' : 'Condiviso'}
                           </div>
                        </div>
                      </div>
                    </div>
                    </>
                  ))
                  })()}
                </div>
              </section>
            </div>

            {/* Status indicator */}
            {submitted && (
              <div className="hidden">
                <CheckCircle className="h-4 w-4 text-emerald-600" />
                <span className="text-xs font-semibold text-emerald-700 tracking-tight">{t('documents.sent_status')}</span>
              </div>
            )}
          </div>

          {mode === 'document' && <DocumentOutline editor={editor} scrollRef={docScrollRef} />}
          {/* Main Area */}
          <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
          {mode === 'document' && (
            <DocumentRuler
              scrollRef={docScrollRef}
              pageRef={documentPageRef}
              pageWidth={docPage.width}
              scale={docScale}
              marginHorizontal={docMargins.horizontal}
              marginVertical={docMargins.vertical}
              onHorizontalChange={(horizontal) => setDocMargins((previous) => ({ ...previous, horizontal }))}
              onVerticalChange={(vertical) => setDocMargins((previous) => ({ ...previous, vertical }))}
              disabled={isEditorReadOnly}
              isEnglish={isEnglishUi}
            />
          )}
          <div ref={docScrollRef} className={`flex-1 min-h-0 flex items-start justify-center p-4 md:p-6 relative overflow-auto transition-colors ${isCorrectionPreview ? 'bg-amber-100' : 'bg-slate-100'}`}
               style={mode === 'slides' ? { justifyContent: 'safe center' } : undefined}
               onClick={() => setSelectedBlockId(null)}
          >

             {/* MODE: PDF */}
             {mode === 'pdf' && (
               <div className="h-[calc(100vh-10rem)] w-full bg-white rounded-2xl shadow-[0_10px_30px_rgba(23,23,23,0.12)] overflow-hidden">
                 <iframe
                   src={document.textContent || ''}
                   className="w-full h-full border-0"
                   title={document.title}
                 />
               </div>
             )}

             {mode === 'web' && (
               <OfflineCopyBar title={document.title} html={document.webUrl ? undefined : document.textContent} copies={document.offline} />
             )}
             {mode === 'web' && (
               <div className="h-[calc(100vh-10rem)] w-full bg-white rounded-2xl shadow-[0_10px_30px_rgba(23,23,23,0.12)] overflow-hidden">
                 {document.webUrl ? (
                   <InteractiveHtmlFrame
                     src={document.webUrl}
                     className="w-full h-full border-0"
                     title={document.title}
                   />
                 ) : (
                   <InteractiveHtmlFrame
                     srcDoc={document.textContent || ''}
                     className="w-full h-full border-0"
                     title={document.title}
                   />
                 )}
               </div>
             )}

             {/* MODE: DOCUMENT */}
             {mode === 'document' && (
               <div
                 ref={documentPageRef}
                 className={`document-sheet ${showRuledLines ? 'document-ruled ' : ''}theme-keep mb-6 print:shadow-none flex flex-col relative transition overflow-hidden`}
                 style={{
                   width: docPage.width,
                   minHeight: docPage.height * documentPageCount + DOC_PAGE_GAP * Math.max(0, documentPageCount - 1),
                   transform: `scale(${docScale})`,
                   transformOrigin: 'top center',
                   ['--doc-row' as string]: `${docRow}px`,
                   backgroundImage: `repeating-linear-gradient(to bottom, #ffffff 0, #ffffff ${docPage.height}px, #e5e7eb ${docPage.height}px, #e5e7eb ${docPage.height + DOC_PAGE_GAP}px)`,
                   boxShadow: '0 10px 30px rgba(23, 23, 23, 0.12)',
                   padding: `${docMargins.vertical}px ${docMargins.horizontal}px`
                 }}
               >
                  <DocumentPageDecorations
                    config={document.headerFooter ?? DEFAULT_HEADER_FOOTER}
                    pageCount={documentPageCount}
                    pageHeight={docPage.height}
                    pageGap={DOC_PAGE_GAP}
                    marginVertical={docMargins.vertical}
                    marginHorizontal={docMargins.horizontal}
                    isEnglish={isEnglishUi}
                    onItemMove={isEditorReadOnly ? undefined : (band, itemId, x) => setDocument((current) => { const config = current.headerFooter ?? DEFAULT_HEADER_FOOTER; return { ...current, headerFooter: { ...config, [band]: { ...config[band], items: config[band].items.map((item) => item.id === itemId ? { ...item, x } : item) } } } })}
                    onEdit={isEditorReadOnly ? undefined : (band) => { setHeaderFooterTab(band); setHeaderFooterDialog(band) }}
                  />
                  <DocumentHeaderFooterDialog
                    open={headerFooterDialog !== null}
                    onOpenChange={(open) => { if (!open) setHeaderFooterDialog(null) }}
                    value={document.headerFooter ?? DEFAULT_HEADER_FOOTER}
                    onChange={(next) => setDocument((current) => ({ ...current, headerFooter: next }))}
                    initialTab={headerFooterTab}
                    pageWidth={docPage.width}
                    marginHorizontal={docMargins.horizontal}
                    marginVertical={docMargins.vertical}
                    isEnglish={isEnglishUi}
                  />
                  {showRuledLines && Array.from({ length: documentPageCount }, (_, pageIndex) => (
                    // One ruled block per sheet: the lines restart on every page and never run through the gap or the margins.
                    <div
                      key={pageIndex}
                      className="pointer-events-none absolute z-0"
                      style={{
                        top: pageIndex * (docPage.height + DOC_PAGE_GAP) + docMargins.vertical,
                        height: documentUsableHeight(docPage.height, docMargins.vertical, docMargins.vertical, docRow),
                        left: docMargins.horizontal,
                        right: docMargins.horizontal,
                        backgroundImage: documentRulingBackground(docRow),
                      }}
                    />
                  ))}

                  <div
                    className="flex-1 flex flex-col relative z-10"
                    style={{ minHeight: docPage.height - docMargins.vertical * 2 }}
                    onMouseDown={(e) => {
                      if (e.target !== e.currentTarget) return
                      if (editor && mode === 'document') {
                        editor.chain().focus('end').run()
                      }
                    }}
                  >
                    <RichTextEditor
                      content={document.textContent || ''}
                      onChange={(html) => setDocument(d => ({ ...d, textContent: html }))}
                      onEditorReady={setEditor}
                      readOnly={isEditorReadOnly}
                      authenticated={authenticatedMode}
                      enableSelectionAssist={false}
                      contentClassName="h-full min-h-full max-w-none focus:outline-none p-0 cursor-text [&_.ProseMirror]:min-h-full [&_.ProseMirror]:h-full [&_.ProseMirror]:text-[16px]"
                      aiPanelAnchor={aiPanelAnchor}
                      pagination={{
                        pageHeight: docPage.height,
                        pageGap: DOC_PAGE_GAP,
                        marginTop: docMargins.vertical,
                        marginBottom: docMargins.vertical,
                        row: docRow,
                        layoutKey: String(docMargins.horizontal),
                        onPageCountChange: setDocumentPageCount,
                      }}
                      onMissingSelectionForAI={() => {
                        toast({
                          title: t('documents.select_text_first'),
                          description: t('documents.ai_needs_selection'),
                        })
                      }}
                    />
                  </div>
               </div>
             )}

             {/* MODE: SLIDES */}
             {mode === 'slides' && (
               <>
               <div className="flex w-full flex-col gap-2 border-b border-slate-200 bg-slate-50 p-3 md:hidden">
                 <p className="text-[10px] font-semibold text-slate-500">{tl("Slide della presentazione")}</p>
                 {document.slides.map((slide, index) => (
                   <button key={slide.id} type="button" onClick={() => { setCurrentSlideIndex(index); setSelectedBlockId(null) }} className={`flex items-center gap-3 rounded-xl border px-3 py-2 text-left ${currentSlideIndex === index ? 'border-indigo-300 bg-indigo-50 text-indigo-950' : 'border-slate-200 bg-white text-slate-700'}`}>
                     <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-slate-100 text-[10px] font-semibold">{index + 1}</span>
                     <span className="truncate text-xs font-semibold">{slide.title || `Slide ${index + 1}`}</span>
                   </button>
                 ))}
               </div>
               <div
                 ref={canvasRef}
                 className="theme-keep relative flex shrink-0 flex-col bg-white shadow-xl"
                 style={{
                   width: FORMAT_DIMENSIONS[document.format].width,
                   height: FORMAT_DIMENSIONS[document.format].height,
                   transform: `scale(${scale})`,
                   transformOrigin: 'top left',
                   // The scaled slide takes exactly its scaled size in the layout, so zooming in scrolls instead of clipping.
                   marginRight: -FORMAT_DIMENSIONS[document.format].width * (1 - scale),
                   marginBottom: -FORMAT_DIMENSIONS[document.format].height * (1 - scale),
                   marginTop: '20px'
                 }}
                 onClick={(e) => e.stopPropagation()}
               >
                  {!currentSlide.blocks.some(block => (
                    block.type === 'text' || block.type === 'image'
                  )) && <div className="absolute top-0 left-0 right-0 p-8 z-10 pointer-events-none">
                     <input
                       value={currentSlide.title}
                       onChange={(e) => {
                         const newSlides = [...document.slides]
                         newSlides[currentSlideIndex].title = e.target.value
                         setDocument(d => ({ ...d, slides: newSlides }))
                       }}
                       disabled={isEditorReadOnly}
                       className="text-4xl font-semibold bg-transparent border-none focus:outline-none w-full placeholder-slate-300 pointer-events-auto"
                       placeholder={t('documents.slide_title_placeholder')}
                     />
                  </div>}

                  <div className="flex-1 relative">
                    <SlideEditor
                      blocks={currentSlide.blocks}
                      backgroundColor={currentSlide.backgroundColor}
                      onChange={updateSlideBlocks}
                      onApplyStyleToSimilar={applyStyleToSimilarSlides}
                      selectedBlockId={selectedBlockId}
                      onSelectBlock={setSelectedBlockId}
                      selectedBlockIds={selectedBlockIds}
                      onSelectBlocks={setSelectedBlockIds}
                      marqueeSurfaceRef={docScrollRef}
                      onNavigateSlide={(delta) => { setCurrentSlideIndex(index => Math.max(0, Math.min(document.slides.length - 1, index + delta))); setSelectedBlockId(null); setSelectedSlideIds?.([]) }}
                      scale={scale}
                      readOnly={isEditorReadOnly}
                      slideWidth={FORMAT_DIMENSIONS[document.format].width}
                      slideHeight={FORMAT_DIMENSIONS[document.format].height}
                      snapOptions={snapOptions}
                      onContextAddBlock={addSlideBlock}
                      onActiveTextEditorChange={setActiveBlockEditor}
                      imageGeneration={{ deckTitle: document.title, slideTitle: currentSlide.title, theme: document.theme }}
                      onPatchBlock={(blockId, patch) => setDocument((current) => ({
                        ...current,
                        slides: current.slides.map((slide) => slide.blocks.some((block) => block.id === blockId)
                          ? { ...slide, blocks: slide.blocks.map((block) => block.id === blockId && block.type === 'image' ? { ...block, ...patch } : block) }
                          : slide),
                      }))}
                    />
                  </div>
                  {mode === 'slides' && !isEditorReadOnly && currentSlide.id !== 'fallback' && (
                    <SlideImageAdder
                      slide={currentSlide as StudioSlide}
                      index={currentSlideIndex}
                      theme={document.theme}
                      dims={FORMAT_DIMENSIONS[document.format]}
                      deckTitle={document.title}
                      scale={scale}
                      onApply={replaceStudioSlide}
                    />
                  )}
               </div>
               </>
             )}

             {mode === 'sheet' && (
               <div className={`w-full max-w-[1400px] p-2 ${isEditorReadOnly ? 'pointer-events-none' : ''}`}>
                 <SpreadsheetEditor
                   data={document.sheetData || DEFAULT_SHEET_DATA}
                   onDataChange={(next) => setDocument(d => ({ ...d, sheetData: next }))}
                   chartConfig={document.sheetChart || DEFAULT_SHEET_CHART}
                   onChartConfigChange={(next) => setDocument(d => ({ ...d, sheetChart: next }))}
                   styles={document.sheetStyles || {}}
                   onStylesChange={(next) => setDocument(d => ({ ...d, sheetStyles: next }))}
                   dimensions={document.sheetDimensions || {}}
                   onDimensionsChange={(next) => setDocument(d => ({ ...d, sheetDimensions: next }))}
                 />
               </div>
             )}
             {mode === 'canvas' && (
               <div className="w-full max-w-[1700px] p-2">
                 <CollaborativeCanvas
                   key={document.id}
                   role="student"
                   sessionId={isEditorReadOnly ? sessionId : undefined}
                   canvasName={document.title}
                   title={document.title}
                 onTitleChange={(nextTitle) => {
                   handleTitleChange(nextTitle)
                  }}
                  initialContent={document.canvasContent || DEFAULT_CANVAS_CONTENT}
                  onContentChange={(contentJson) => setDocument((d) => ({ ...d, canvasContent: contentJson }))}
                  readOnly={isEditorReadOnly}
                 />
               </div>
             )}

          </div>
          {mode === 'document' && (<>
            <DocumentPageWidget
              scrollRef={docScrollRef}
              pageRef={documentPageRef}
              pageHeight={docPage.height}
              pageGap={DOC_PAGE_GAP}
              pageCount={documentPageCount}
              scale={docScale}
              onScaleChange={setDocScale}
              isEnglish={isEnglishUi}
            />
          </>)}
          </div>
          {presentationChatOpen && !isEditorReadOnly && !authenticatedMode && (mode === 'slides' || mode === 'document') && (
            <DocumentAgentChat
              context={documentAssistContext}
              selectionContext={selectionAssistContext}
              presentationContext={presentationAssistContext}
              documentContext={{
                title: document.title,
                mode,
                format: document.format,
                current_slide_index: currentSlideIndex,
              }}
              dims={mode === 'slides' ? FORMAT_DIMENSIONS[document.format] : undefined}
              variant={mode === 'document' ? 'document' : 'slides'}
              getDocumentStats={getDocumentAssistStats}
              onApplyOperations={applyDocumentAssistOperations}
              getWritingContext={getDocumentWritingContext}
                getAnalysisText={getDocumentAnalysisText}
              onApply={applyDocumentAgentProposal}
              onPatchImage={(blockId, url) => setDocument((current) => ({
                ...current,
                slides: current.slides.map((slide) => slide.blocks.some((block) => block.id === blockId)
                  ? { ...slide, blocks: slide.blocks.map((block) => block.id === blockId && block.type === 'image' ? { ...block, content: url } : block) }
                  : slide),
              }))}
              deckTheme={document.theme}
              currentSlides={document.slides}
              currentSlideIndex={currentSlideIndex}
              initialPrompt={agentInitialPrompt}
              onInitialPromptSent={() => setAgentInitialPrompt(undefined)}
              onClose={() => setPresentationChatOpen(false)}
            />
          )}
          {layoutPanelOpen && mode === 'slides' && !isEditorReadOnly && currentSlide.id !== 'fallback' && (
            <SlideLayoutPanel
              slide={currentSlide as StudioSlide}
              index={currentSlideIndex}
              theme={document.theme}
              dims={FORMAT_DIMENSIONS[document.format]}
              deckTitle={document.title}
              onApply={replaceStudioSlide}
              onClose={() => setLayoutPanelOpen(false)}
            />
          )}
          {layersPanelOpen && mode === 'slides' && !isEditorReadOnly && (
            <div className="flex w-[260px] shrink-0 flex-col border-l border-slate-200 bg-white">
              <div className="flex items-center justify-between border-b border-slate-100 px-3 py-2">
                <span className="text-xs font-semibold text-slate-500">{isEnglishUi ? 'Layers' : 'Livelli'}</span>
                <Button variant="ghost" size="icon" className="h-6 w-6" onClick={() => setLayersPanelOpen(false)}><X className="h-3.5 w-3.5" /></Button>
              </div>
              <div className="flex-1 overflow-y-auto">
                <SlideLayersPanel
                  blocks={currentSlide.blocks}
                  onChange={updateSlideBlocks}
                  selectedBlockId={selectedBlockId}
                  onSelectBlock={setSelectedBlockId}
                />
              </div>
            </div>
          )}
        </div>

        {/* New Document Modal */}
        {documentToOpen && <DocumentOpenModal document={documentToOpen.document} onEdit={documentToOpen.onEdit} editLabel={documentToOpen.editLabel} onClose={() => setDocumentToOpen(null)} isEnglish={isEnglishUi} />}
        {showNewModal && (
          <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
            <div className="bg-white rounded-xl border border-emerald-200 p-6 w-full max-w-md mx-4 shadow-[var(--shadow-xl)]">
              <h3 className="text-lg font-semibold text-slate-950 mb-2">{t('documents.create_new_title')}</h3>
              <p className="text-sm text-slate-600 mb-4">
                {isEnglishUi ? 'Choose whether to create a new document or a new presentation.' : 'Scegli se creare un nuovo documento o una nuova presentazione.'}
              </p>
              <div className="flex flex-col gap-3">
                <Button
                  tone="neutral"
                  surface="solid"
                  className="w-full justify-center rounded-lg border border-emerald-200 bg-emerald-100 font-semibold text-emerald-900 hover:bg-emerald-200"
                  onClick={() => {
                    createNewDocument()
                    setShowNewModal(false)
                  }}
                >
                  <FileText className="h-4 w-4 mr-2" />
                  {t('documents.new_document')}
                </Button>
                <Button
                  tone="neutral"
                  surface="solid"
                  className="w-full justify-center rounded-lg border border-emerald-200 bg-white font-semibold text-emerald-900 hover:bg-emerald-50"
                  onClick={() => {
                    setShowPresentationStudio(true)
                    setShowNewModal(false)
                  }}
                >
                  <Monitor className="h-4 w-4 mr-2" />
                  {t('documents.new_presentation')}
                </Button>
                <Button className="w-full justify-center rounded-lg border border-cyan-200 bg-cyan-50 font-semibold text-cyan-900 hover:bg-cyan-100" onClick={() => { createNewSheet(); setShowNewModal(false) }}>
                  <FileSpreadsheet className="h-4 w-4 mr-2" />{isEnglishUi ? 'Tables' : 'Tabelle'}
                </Button>
              </div>
              <div className="flex justify-end mt-4">
                <Button variant="outline" onClick={() => setShowNewModal(false)}>{isEnglishUi ? 'Cancel' : 'Annulla'}</Button>
              </div>
            </div>
          </div>
        )}

        {/* Submit Modal */}
        {showSubmitModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="bg-white rounded-xl border border-emerald-200 p-6 w-full max-w-md mx-4 shadow-xl">
            <h3 className="text-lg font-semibold text-slate-950 mb-2">{t('documents.send_to_teacher_title')}</h3>
            <p className="text-sm text-slate-600 mb-4">
              {t('documents.send_to_teacher_body', {
                type: mode === 'slides'
                  ? (isEnglishUi ? 'presentation' : 'presentazione')
                  : mode === 'sheet'
                  ? (isEnglishUi ? 'tables' : 'tabelle')
                    : mode === 'canvas'
                      ? (isEnglishUi ? 'board' : 'lavagna')
                      : (isEnglishUi ? 'document' : 'documento'),
                title: document.title,
              })}
            </p>
              <div className="bg-emerald-50 border border-emerald-200 rounded-lg p-4 mb-4">
              <p className="text-sm font-medium text-emerald-800">
                {t('documents.sent_teacher_info')}
              </p>
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setShowSubmitModal(false)} disabled={isSubmitting}>
                {isEnglishUi ? 'Cancel' : 'Annulla'}
              </Button>
              <Button
                tone="neutral"
                surface="solid"
                onClick={handleSubmit}
                disabled={isSubmitting}
                className="rounded-lg border border-emerald-200 bg-emerald-100 font-semibold text-emerald-900 hover:bg-emerald-200"
              >
                {isSubmitting ? t('documents.sending') : t('documents.confirm_send')}
              </Button>
            </div>
          </div>
        </div>
        )}
      </div>
    </>
  )
}
