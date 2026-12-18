import { PublishSessionPicker, defaultPublishSessionId } from '@/components/teacher/PublishSessionPicker'
import { motion, useReducedMotion } from 'framer-motion'
import { useSlideRailDrag } from '@/hooks/useSlideRailDrag'
import { rememberSlide, recalledSlideIndex } from '@/lib/slideNavigation'
import { useAuthStore } from '@/stores/auth'
import { LibraryEmpty, LibraryHeader, LibrarySearch, SegmentedControl } from '@/design'
import { useState, useRef, useEffect, useCallback } from 'react'
import { Button } from '@/components/ui/button'
import {
  Plus, Trash2, Upload, Monitor, FileText, FileSpreadsheet, PenTool, User, MonitorPlay, Search, X,
  History, ArrowUp, ArrowDown, GripVertical, CheckSquare, Save, FileUp, PanelTop, Clock, Loader2 } from '@/components/icons'
import { filesApi, teacherApi } from '@/lib/api'
import { DOCUMENT_IMPORT_ACCEPT, downloadExportedDocument, isSupportedDocumentFile } from '@/lib/documentFiles'
import { printSlidesAsPdf } from '@/lib/slidesPdf'
import { DocumentShareButton } from '@/components/documents/DocumentShareButton'
import { useToast } from '@/components/ui/use-toast'
import { useQuery } from '@tanstack/react-query'
import { SlideEditor, SlideBlock, SlideBlockType, SlideSnapOptions, DEFAULT_SLIDE_SNAP_OPTIONS } from '@/components/SlideEditor'
import { createShapeBlock, applyStyleToBlocks, applyBlockGroupReplacement, blockGroupAssistTarget } from '@/lib/slideBlocks'
import { arrangeBlocks, groupBlocks, ungroupBlocks, applyTextStyleToSimilar, type ArrangeOp } from '@/lib/slideShapes'
import { RichTextEditor } from '@/components/RichTextEditor'
import { UnifiedToolbar } from '@/components/UnifiedToolbar'
import { DocumentEditorHeader, HeaderExportMenu, HeaderAssistantButton, HeaderIconButton, HeaderPageSetupMenu, HeaderToolDivider } from '@/components/documents/DocumentEditorHeader'
import { DEFAULT_DOCUMENT_MARGINS, DEFAULT_PAGE_SETUP, documentRow, documentRulingBackground, documentUsableHeight, pageDimensions, readDocumentAgentPreference, readDocumentMargins, readPageSetup, saveDocumentAgentPreference, withPageBreaks, type PageSetup } from '@/lib/documentPage'
import { DOCUMENT_TARGETS, takeHandoff } from '@/lib/platformHandoff'
import { normalizeRichDocumentHtml } from '@/lib/richDocument'
import { TOUR_ACTION_EVENT, type TourAction } from '@/lib/whatsNewTour'
import { streamDocumentGeneration } from '@/lib/documentGeneration'
import DocumentAgentChat, { type DocumentAssistContext } from '@/components/documents/DocumentAgentChat'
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
import { collectDocumentColors } from '@/components/ui/ColorPicker'
import PresentationStudio from '@/components/presentation/PresentationStudio'
import PresentationDeckTools from '@/components/presentation/PresentationDeckTools'
import { useResourcePresence } from '@/hooks/useResourcePresence'
import PresenceAvatars from '@/components/PresenceAvatars'
import SlideStyleDialog from '@/components/presentation/SlideStyleDialog'
import DocumentCreateRow from '@/components/documents/DocumentCreateRow'
import { WORKBOOK_TEMPLATE } from '@/lib/checkExercise'
import WorkbookStudio from '@/components/documents/WorkbookStudio'
import type { WorkbookBrief, WorkbookPlan } from '@/lib/workbookPlan'
import AuthenticatedWritingBar from '@/components/documents/AuthenticatedWritingBar'
import { authenticatedWritingApi } from '@/lib/authenticatedWriting'
import { NewSlideDialog } from '@/components/documents/NewSlideDialog'
import { withImage, createSlideAt, withSlideBlocks, type DeckTheme, type RenderedDeck, type StudioSlide } from '@/lib/presentationStudio'
import DocumentLibrarySection from '@/components/documents/DocumentLibrarySection'
import DocumentCard from '@/components/documents/DocumentCard'
import DocumentOpenModal, { type OpenableDocument } from '@/components/documents/DocumentOpenModal'
import { SheetChartConfig, SheetCellStyles, SheetDimensions, SpreadsheetEditor } from '@/components/SpreadsheetEditor'
import { CollaborativeCanvas } from '@/components/CollaborativeCanvas'
import { Editor } from '@tiptap/react'
import { useTranslation } from 'react-i18next'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { isNativeUndoTarget, useUndoHistory } from '@/hooks/useUndoHistory'
import {
  PASTEL_ICON_BACKGROUNDS,
  PASTEL_ICON_TEXT,
  type PastelTone,
} from '@/design/themes/pastelSurfaces'
import { tl } from '@/i18n/tl'

// Types
type Format = 'a4' | '16:9' | '4:3'
type EditorMode = 'slides' | 'document' | 'sheet' | 'canvas' | 'web'

// Reuse SlideBlock type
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
}

// Stored Document Metadata for Sidebar
interface StoredDocument {
  id: string
  taskId: string
  submissionId?: string | null
  source: 'teacher' | 'student'
  title: string
  type: 'presentation' | 'document' | 'sheet' | 'canvas'
  updatedAt: string
  sessionId: string
  sessionName: string
  className: string
  contentJson: string
  authorName: string
  correction?: DocumentCorrection | null
  /** Task status for teacher-shared documents: 'draft' = saved in the session, not yet visible. */
  status?: string | null
}

interface DocumentCorrection {
  status: 'pending' | 'accepted'
  original_content_json: string
  suggested_content_json: string
  teacher_name?: string
  updated_at?: string
}

interface DraftDocument {
  id: string
  title: string
  type: 'presentation' | 'document' | 'sheet' | 'canvas'
  updatedAt: string
  contentJson: string
  /** contentJson is a thumbnail-sized stand-in: fetch the full draft before opening it. */
  lite?: boolean
  /** «Scrittura autenticata»: keyboard-only, no AI, writing log on the server. */
  authenticated?: boolean
  sealedAt?: string | null
}

interface DocumentDraftVersion {
  id: string
  draftId: string
  title: string
  type: string
  contentJson: string
  label?: string | null
  createdAt: string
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
const isFullHtmlDocument = (value?: string | null) => {
  if (!value) return false
  const trimmed = value.trim().toLowerCase()
  return trimmed.startsWith('<!doctype html') || trimmed.startsWith('<html')
}
const parseCanvasContent = (raw?: string) => {
  if (!raw) return { type: 'canvas_v1', items: [] as any[] }
  try {
    const parsed = JSON.parse(raw)
    if (parsed?.type === 'canvas_v1' && Array.isArray(parsed.items)) return parsed
  } catch {
    // no-op
  }
  return { type: 'canvas_v1', items: [] as any[] }
}

const DOC_TYPE_TONES: Record<'presentation' | 'document' | 'sheet' | 'canvas', PastelTone> = {
  presentation: 'indigo',
  document: 'emerald',
  sheet: 'sky',
  canvas: 'amber',
}

const docTone = (type: 'presentation' | 'document' | 'sheet' | 'canvas') => DOC_TYPE_TONES[type]

export default function TeacherDocumentsPage() {
  const { toast } = useToast()
  const viewerId = useAuthStore(state => `teacher:${state.user?.id || 'anonymous'}`)
  const reducedMotion = useReducedMotion()
  const { i18n } = useTranslation()
  const [searchParams] = useSearchParams()
  const location = useLocation()
  const navigate = useNavigate()
  const isEnglish = i18n.resolvedLanguage?.startsWith('en') ?? false
  const defaultDocumentTitle = isEnglish ? 'New Document' : 'Nuovo Documento'
  const defaultPresentationTitle = isEnglish ? 'New Presentation' : 'Nuova Presentazione'
  const defaultSheetTitle = isEnglish ? 'New Table' : 'Nuova Tabella'
  const defaultCanvasTitle = isEnglish ? 'New Board' : 'Nuova Lavagna'
  const dateLocale = isEnglish ? 'en-GB' : 'it-IT'
  const [draftId, setDraftId] = useState<string | null>(null)
  const documentPresence = useResourcePresence('document', draftId, 'teacher')
  const draftIdRef = useRef<string | null>(null)
  const pendingDraftPayloadRef = useRef<{ title: string; doc_type: string; content_json: string } | null>(null)
  const isSavingDraftRef = useRef(false)
  const suppressNextDraftSaveRef = useRef(false)
  const lastDraftPayloadKeyRef = useRef<string | null>(null)
  const publishingDocumentRef = useRef(false)
  const activePublishedTaskIdRef = useRef<string | null>(null)
  const lastCorrectionPayloadRef = useRef<string | null>(null)
  // Bumped whenever the editor switches to another document: an in-flight draft create that
  // resolves afterwards must not bind its id to the document now on screen.
  const editorGenerationRef = useRef(0)
  const publishedSaveChainRef = useRef<Promise<void>>(Promise.resolve())
  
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
  const currentDocumentIdRef = useRef(document.id)
  currentDocumentIdRef.current = document.id
  
  // Sidebar State
  const [storedDocuments, setStoredDocuments] = useState<StoredDocument[]>([])
  const [draftDocuments, setDraftDocuments] = useState<DraftDocument[]>([])
  const activeDraft = draftId ? draftDocuments.find(item => item.id === draftId) : undefined
  const authenticatedMode = Boolean(activeDraft?.authenticated)
  const authenticatedSealed = Boolean(activeDraft?.sealedAt)
  const [docSearch, setDocSearch] = useState('')
  const [docTypeFilter, setDocTypeFilter] = useState<'all' | 'document' | 'presentation' | 'sheet' | 'canvas'>('all')
  const [catalogRefreshKey, setCatalogRefreshKey] = useState(0)
  const [activePublishedTaskId, setActivePublishedTaskId] = useState<string | null>(null)
  const [activeStudentSubmissionId, setActiveStudentSubmissionId] = useState<string | null>(null)
  const [correctionSaveState, setCorrectionSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')

  // Editor State
  const [editor, setEditor] = useState<Editor | null>(null)
  const editorRef = useRef<Editor | null>(null)
  editorRef.current = editor
  // Whole-document generation from a chat hand-off: sections are piped into the editor as they arrive.
  const [docGeneration, setDocGeneration] = useState<{ status: string; written: number; total: number } | null>(null)
  const docGenerationAbortRef = useRef<AbortController | null>(null)
  const generationDocIdRef = useRef<string | null>(null)
  const pendingGeneratedRef = useRef<{ replace?: string; append: string[] }>({ append: [] })
  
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
  const [snapOptions, setSnapOptions] = useState<SlideSnapOptions>(DEFAULT_SLIDE_SNAP_OPTIONS)
  const [activeBlockEditor, setActiveBlockEditor] = useState<Editor | null>(null)
  const [layersPanelOpen, setLayersPanelOpen] = useState(false)
  const [layoutPanelOpen, setLayoutPanelOpen] = useState(false)
  const [slideStyleOpen, setSlideStyleOpen] = useState(false)

  // Refs
  const canvasRef = useRef<HTMLDivElement>(null)
  const documentPageRef = useRef<HTMLDivElement>(null)
  const docScrollRef = useRef<HTMLDivElement>(null)
  const [headerFooterDialog, setHeaderFooterDialog] = useState<'header' | 'footer' | null>(null)
  const [headerFooterTab, setHeaderFooterTab] = useState<'header' | 'footer'>('header')
  const toolbarHostRef = useRef<HTMLDivElement>(null)
  
  // UI State
  const [showPublishModal, setShowPublishModal] = useState(false)
  const [selectedSessionId, setSelectedSessionId] = useState(defaultPublishSessionId)
  const [publishMode, setPublishMode] = useState<'published' | 'draft'>('published')
  const [showNewModal, setShowNewModal] = useState(false)
  const [showPresentationStudio, setShowPresentationStudio] = useState(false)
  const [showWorkbookStudio, setShowWorkbookStudio] = useState(false)
  // Brief handed over by the chat (agentic hand-off): topic for the Presentation Studio, first request for the document assistant.
  const [studioTopic, setStudioTopic] = useState<string | undefined>()
  const [agentInitialPrompt, setAgentInitialPrompt] = useState<string | undefined>()
  const [documentToOpen, setDocumentToOpen] = useState<{ document: OpenableDocument; onEdit: () => void; editLabel?: string } | null>(null)
  const [draftSaveState, setDraftSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const [viewMode, setViewMode] = useState<'list' | 'editor'>('list')
  // Collapsed state of the list sections, remembered between visits (per-viewer convenience only).
  const [collapsedSections, setCollapsedSections] = useState<Record<string, boolean>>(() => {
    try { return JSON.parse(localStorage.getItem('teacher_documents_collapsed_sections') || '{}') } catch { return {} }
  })
  const toggleSection = (key: string) => setCollapsedSections(previous => {
    const next = { ...previous, [key]: !previous[key] }
    try { localStorage.setItem('teacher_documents_collapsed_sections', JSON.stringify(next)) } catch { /* storage unavailable */ }
    return next
  })
  const [aiPanelAnchor, setAiPanelAnchor] = useState<{ x: number; y: number } | null>(null)

  const uniqueDocumentTitle = (base: string) => {
    const used = new Set([...draftDocuments, ...storedDocuments].map(item => item.title.trim().toLocaleLowerCase()))
    if (!used.has(base.toLocaleLowerCase())) return base
    let suffix = 2
    while (used.has(`${base} (${suffix})`.toLocaleLowerCase())) suffix += 1
    return `${base} (${suffix})`
  }
  const [documentAgentOpen, setDocumentAgentOpenRaw] = useState(readDocumentAgentPreference)
  const setDocumentAgentOpen = useCallback((next: boolean | ((value: boolean) => boolean)) => {
    setDocumentAgentOpenRaw((value) => {
      const resolved = typeof next === 'function' ? next(value) : next
      saveDocumentAgentPreference(resolved)
      return resolved
    })
  }, [])
  const [documentSelection, setDocumentSelection] = useState<{ from: number; to: number; text: string } | null>(null)
  const [selectedSlideIds, setSelectedSlideIds] = useState<string[]>([])
  const [showVersionPanel, setShowVersionPanel] = useState(false)
  const [documentVersions, setDocumentVersions] = useState<DocumentDraftVersion[]>([])
  const [versionsLoading, setVersionsLoading] = useState(false)
  const [versionActionLoading, setVersionActionLoading] = useState(false)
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
        label: isEnglish ? 'Whole document' : 'Tutto il documento',
        detail: `${document.title} · ${documentPageCount} ${isEnglish ? (documentPageCount === 1 ? 'page' : 'pages') : (documentPageCount === 1 ? 'pagina' : 'pagine')}`,
        target: {},
        resolveTarget: () => ({ html: editor?.getHTML() ?? document.textContent ?? '' }),
        beforePreview: `${document.title} · ${documentPageCount} ${isEnglish ? 'pages' : 'pagine'}`,
      }
    }
    const groupBlocks = currentSlide.blocks.filter(b => selectedBlockIds.includes(b.id))
    if (mode === 'slides' && groupBlocks.length > 1) {
      const summary = groupBlocks.map(b => b.type === 'text' ? b.content.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() : b.type).join(' · ')
      return {
        id: `blocks-${currentSlideIndex}-${groupBlocks.map(b => b.id).join('-')}`,
        kind: 'slide_blocks',
        label: isEnglish ? `Selected group (${groupBlocks.length} objects)` : `Gruppo selezionato (${groupBlocks.length} oggetti)`,
        detail: summary,
        target: blockGroupAssistTarget(currentSlide, currentSlideIndex, groupBlocks.map(b => b.id), { title: document.title, theme: document.theme }),
        beforePreview: `${groupBlocks.length} ${isEnglish ? 'objects' : 'oggetti'}\n${summary}`,
      }
    }
    if (mode === 'slides' && selectedBlock) {
      const detail = selectedBlock.type === 'text'
        ? selectedBlock.content
        : selectedBlock.type === 'image'
          ? (isEnglish ? 'Selected image' : 'Immagine selezionata')
          : `${isEnglish ? 'Selected shape' : 'Forma selezionata'} (${selectedBlock.type})`
      return {
        id: `block-${currentSlideIndex}-${selectedBlock.id}`,
        kind: 'slide_block',
        label: isEnglish ? 'Slide object' : 'Oggetto della slide',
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
        label: isEnglish ? 'Current slide' : 'Slide corrente',
        detail: `${currentSlideIndex + 1}. ${currentSlide.title}`,
        target: { slide: currentSlide, slide_index: currentSlideIndex, theme: document.theme },
        beforePreview: `${currentSlide.title}\n${currentSlide.blocks.length} ${isEnglish ? 'objects' : 'oggetti'}`,
      }
    }
    return null
  })()
  const presentationAssistContext: DocumentAssistContext | null = mode === 'slides' ? {
    id: `presentation-${document.id}-${document.slides.length}`,
    kind: 'presentation',
    label: isEnglish ? 'Whole presentation' : 'Intera presentazione',
    detail: `${document.title} · ${document.slides.length} slide`,
    target: { title: document.title, format: document.format, slides: document.slides, theme: document.theme },
    beforePreview: `${document.title}\n${document.slides.length} slide`,
  } : null
  const selectedSlides = document.slides.filter((slide) => selectedSlideIds.includes(slide.id))
  const textSelectionAssistContext: DocumentAssistContext | null = mode === 'document' && documentSelection ? {
    id: `text-${documentSelection.from}-${documentSelection.to}-${documentSelection.text}`,
    kind: 'selected_text',
    label: isEnglish ? 'Selected text' : 'Testo selezionato',
    detail: documentSelection.text,
    target: { text: documentSelection.text, from: documentSelection.from, to: documentSelection.to },
    beforePreview: documentSelection.text,
  } : null
  const selectionAssistContext: DocumentAssistContext | null = textSelectionAssistContext ?? (mode === 'slides' && selectedSlides.length > 1 ? {
    id: `slide-selection-${selectedSlides.map((slide) => slide.id).join('-')}`,
    kind: 'presentation',
    label: isEnglish ? 'Selected slides' : 'Slide selezionate',
    detail: selectedSlides.map((slide, index) => `${document.slides.indexOf(slide) + 1}. ${slide.title || `Slide ${index + 1}`}`).join(' · '),
    target: {
      title: document.title,
      format: document.format,
      slides: selectedSlides,
      selected_slide_ids: selectedSlides.map((slide) => slide.id),
      slide_indexes: selectedSlides.map((slide) => document.slides.indexOf(slide)),
      theme: document.theme,
    },
    beforePreview: `${selectedSlides.length} ${isEnglish ? 'selected slides' : 'slide selezionate'}`,
  } : null)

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
    const clientContext = proposal.client_context && typeof proposal.client_context === 'object'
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
        && !window.confirm(isEnglish ? 'The document changed after the request. Replace it anyway?' : 'Il documento è cambiato dopo la richiesta. Sostituirlo comunque?')) return
      editor.chain().focus().setContent(normalizeRichDocumentHtml(proposal.replacement_html), { emitUpdate: true }).run()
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
        slides: current.slides.map((slide, index) => index === targetSlideIndex ? { ...replacement, id: slide.id } : slide),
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
        setSelectedBlockId(null)
        return
      }
      setDocument((current) => ({
        ...current,
        title: typeof replacement.title === 'string' && replacement.title.trim() ? replacement.title : current.title,
        format: replacement.format === '16:9' || replacement.format === '4:3' ? replacement.format : current.format,
        slides: replacement.slides as Slide[],
      }))
      setCurrentSlideIndex(0)
      setSelectedBlockId(null)
      setSelectedSlideIds([])
    }
  }
  const formatDocumentDateTime = (value: string) =>
    new Date(value).toLocaleString(dateLocale, {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    })

  /** ``initial``: a document that starts with content (text handed over from the chat) is saved right away. */
  const createNewDocument = (initial?: { title?: string; html?: string }): string => {
    flushPendingSave()
    editorGenerationRef.current += 1
    const newDocId = crypto.randomUUID()
    setDocument({
      id: newDocId,
      title: uniqueDocumentTitle(initial?.title?.trim() || defaultDocumentTitle),
      format: 'a4',
      slides: [],
      textContent: initial?.html || EMPTY_DOC_HTML,
      header: { title: '', subtitle: '', logoUrl: '' },
      sheetData: DEFAULT_SHEET_DATA,
      sheetChart: DEFAULT_SHEET_CHART,
      canvasContent: DEFAULT_CANVAS_CONTENT,
      webUrl: '',
    })
    setDocMargins(DEFAULT_DOCUMENT_MARGINS)
    setPageSetup(DEFAULT_PAGE_SETUP)
    setMode('document')
    setCurrentSlideIndex(0)
    setSelectedBlockId(null)
    setDraftId(null)
    draftIdRef.current = null
    activePublishedTaskIdRef.current = null
    setActivePublishedTaskId(null)
    setActiveStudentSubmissionId(null)
    suppressNextDraftSaveRef.current = !initial?.html
    setDraftSaveState('idle')
    setViewMode('editor')
    return newDocId
  }

  const createNewPresentation = () => {
    flushPendingSave()
    editorGenerationRef.current += 1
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
    setCurrentSlideIndex(0)
    setSelectedBlockId(null)
    setDraftId(null)
    draftIdRef.current = null
    activePublishedTaskIdRef.current = null
    setActivePublishedTaskId(null)
    setActiveStudentSubmissionId(null)
    suppressNextDraftSaveRef.current = true
    setDraftSaveState('idle')
    setViewMode('editor')
  }

  const createPresentationFromStudio = (deck: RenderedDeck) => {
    flushPendingSave()
    editorGenerationRef.current += 1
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
    setCurrentSlideIndex(0)
    setSelectedBlockId(null)
    setDraftId(null)
    draftIdRef.current = null
    activePublishedTaskIdRef.current = null
    setActivePublishedTaskId(null)
    setActiveStudentSubmissionId(null)
    // Unlike an empty deck, a generated one must be saved as a draft right away.
    suppressNextDraftSaveRef.current = false
    setDraftSaveState('idle')
    setShowPresentationStudio(false)
    setViewMode('editor')
  }

  const createNewSheet = () => {
    flushPendingSave()
    editorGenerationRef.current += 1
    setDocument({
      id: crypto.randomUUID(), title: uniqueDocumentTitle(defaultSheetTitle), format: 'a4', slides: [], textContent: '',
      sheetData: DEFAULT_SHEET_DATA, sheetChart: DEFAULT_SHEET_CHART, canvasContent: DEFAULT_CANVAS_CONTENT, webUrl: '',
    })
    setMode('sheet')
    setDraftId(null)
    draftIdRef.current = null
    activePublishedTaskIdRef.current = null
    setActivePublishedTaskId(null)
    setActiveStudentSubmissionId(null)
    suppressNextDraftSaveRef.current = true
    setDraftSaveState('idle')
    setViewMode('editor')
  }

  const createNewCanvas = () => {
    flushPendingSave()
    editorGenerationRef.current += 1
    const newDocId = crypto.randomUUID()
    setDocument({
      id: newDocId,
      title: uniqueDocumentTitle(defaultCanvasTitle),
      format: 'a4',
      slides: [],
      textContent: '',
      sheetData: DEFAULT_SHEET_DATA,
      sheetChart: DEFAULT_SHEET_CHART,
      canvasContent: DEFAULT_CANVAS_CONTENT,
      webUrl: '',
    })
    setMode('canvas')
    setCurrentSlideIndex(0)
    setSelectedBlockId(null)
    setDraftId(null)
    draftIdRef.current = null
    activePublishedTaskIdRef.current = null
    setActivePublishedTaskId(null)
    setActiveStudentSubmissionId(null)
    suppressNextDraftSaveRef.current = true
    setDraftSaveState('idle')
    setViewMode('editor')
  }

  const buildDraftPayload = () => {
    const type = mode === 'slides' ? 'presentation' : mode === 'sheet' ? 'sheet' : mode === 'canvas' ? 'canvas' : 'document'
    const nativeContent = mode === 'slides'
        ? { type: 'presentation_v2', format: document.format, slides: document.slides, ...(document.theme ? { theme: document.theme } : {}) }
        : mode === 'sheet'
          ? { type: 'sheet_v1', data: document.sheetData || DEFAULT_SHEET_DATA, chart: document.sheetChart || DEFAULT_SHEET_CHART, styles: document.sheetStyles || {}, dimensions: document.sheetDimensions || {} }
          : mode === 'canvas'
            ? parseCanvasContent(document.canvasContent)
          : { type: 'document_v1', htmlContent: document.textContent || '', header: document.header, headerFooter: document.headerFooter, margins: docMargins, page: pageSetup }
    const contentJson = JSON.stringify({ ...nativeContent, ...(document.source ? { source: document.source, imported: true } : {}) })
    return {
      title: document.title || tl("Senza titolo"),
      doc_type: type,
      content_json: contentJson,
    }
  }

  const importDocumentFiles = async (files: File[]) => {
    const supported = files.filter(isSupportedDocumentFile)
    if (!supported.length) {
      toast({ title: isEnglish ? 'Unsupported format' : 'Formato non supportato', description: 'PDF, PPT/PPTX, DOC/DOCX, MD, XLS/XLSX, CSV', variant: 'destructive' })
      return
    }
    setDocumentImporting(true)
    try {
      let lastDraft: DraftDocument | null = null
      for (const file of supported) {
        const response = await filesApi.importDocument(file)
        const imported: DraftDocument = {
          id: response.data.id,
          title: response.data.title,
          type: response.data.doc_type,
          updatedAt: response.data.updated_at,
          contentJson: response.data.content_json,
        }
        setDraftDocuments(previous => [imported, ...previous.filter(item => item.id !== imported.id)])
        lastDraft = imported
      }
      if (lastDraft) loadDraft(lastDraft)
      toast({ title: isEnglish ? 'Document imported' : 'Documento importato', description: isEnglish ? 'The original file was preserved.' : 'Il file originale è stato conservato.' })
    } catch (error: any) {
      toast({ title: isEnglish ? 'Import failed' : 'Importazione non riuscita', description: error?.response?.data?.detail || error?.message, variant: 'destructive' })
    } finally {
      setDocumentImporting(false)
      if (documentFileInputRef.current) documentFileInputRef.current.value = ''
    }
  }

  const exportCurrentDocument = async (targetFormat: 'pdf' | 'ppt' | 'pptx' | 'doc' | 'docx' | 'xlsx') => {
    setDocumentExporting(true)
    try {
      const payload = buildDraftPayload()
      if (targetFormat === 'pdf' && mode === 'slides') {
        // Printed from the presenter's own renderer, so the PDF matches what is shown on screen.
        await printSlidesAsPdf(document.slides, document.format === '4:3' ? '4:3' : '16:9', payload.title)
        return
      }
      const response = await filesApi.exportDocument({ title: payload.title, content_json: mode === 'document' ? withPageBreaks(payload.content_json, editor?.view.dom as HTMLElement | undefined) : payload.content_json, target_format: targetFormat })
      downloadExportedDocument(response.data, payload.title, targetFormat)
      toast({ title: isEnglish ? `Exported as ${targetFormat.toUpperCase()}` : `Esportato in ${targetFormat.toUpperCase()}` })
    } catch (error: any) {
      toast({ title: isEnglish ? 'Export failed' : 'Esportazione non riuscita', description: error?.response?.data?.detail || error?.message, variant: 'destructive' })
    } finally {
      setDocumentExporting(false)
    }
  }

  const flushDraftSaveQueue = async () => {
    if (isSavingDraftRef.current) return
    if (!pendingDraftPayloadRef.current) return
    if (publishingDocumentRef.current || activePublishedTaskIdRef.current) {
      pendingDraftPayloadRef.current = null
      return
    }

    const payload = pendingDraftPayloadRef.current
    pendingDraftPayloadRef.current = null
    const generation = editorGenerationRef.current
    isSavingDraftRef.current = true
    setDraftSaveState('saving')

    try {
      let savedDraftId: string
      if (draftIdRef.current) {
        const res = await teacherApi.updateDocumentDraft(draftIdRef.current, payload)
        savedDraftId = res.data.id
        if (publishingDocumentRef.current || activePublishedTaskIdRef.current) {
          await teacherApi.deleteDocumentDraft(savedDraftId).catch(() => undefined)
          return
        }
        const updated: DraftDocument = {
          id: res.data.id,
          title: res.data.title,
          type: res.data.doc_type,
          updatedAt: res.data.updated_at,
          contentJson: res.data.content_json,
          authenticated: Boolean(res.data.authenticated),
          sealedAt: res.data.sealed_at ?? null,
        }
        setDraftDocuments(prev => [updated, ...prev.filter(d => d.id !== updated.id)])
      } else {
        const res = await teacherApi.createDocumentDraft(payload)
        savedDraftId = res.data.id
        if (publishingDocumentRef.current || activePublishedTaskIdRef.current) {
          await teacherApi.deleteDocumentDraft(savedDraftId).catch(() => undefined)
          return
        }
        if (generation === editorGenerationRef.current) {
          draftIdRef.current = savedDraftId
          setDraftId(savedDraftId)
        }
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
      }
      if (generation === editorGenerationRef.current) {
        lastDraftPayloadKeyRef.current = JSON.stringify(payload)
        setDraftSaveState('saved')
      }
    } catch (e) {
      console.error('Draft save failed', e)
      setDraftSaveState('error')
    } finally {
      isSavingDraftRef.current = false
      if (pendingDraftPayloadRef.current && !publishingDocumentRef.current && !activePublishedTaskIdRef.current) {
        void flushDraftSaveQueue()
      } else if (publishingDocumentRef.current || activePublishedTaskIdRef.current) {
        pendingDraftPayloadRef.current = null
      }
    }
  }

  const isEditorContentEmpty = () => {
    if (mode === 'document') return (document.textContent || '').replace(/<[^>]*>/g, '').trim().length === 0
    if (mode === 'slides') return document.slides.every(s => !s.blocks || s.blocks.length === 0)
    if (mode === 'canvas') return parseCanvasContent(document.canvasContent).items.length === 0
    return false
  }

  // Edits to a document already shared in a session are saved back onto that session's task.
  const queuePublishedSave = (payload: { title: string; doc_type: string; content_json: string }) => {
    const taskId = activePublishedTaskIdRef.current
    if (!taskId) return Promise.resolve()
    const run = async () => {
      setDraftSaveState('saving')
      try {
        const response = await teacherApi.updatePublishedDocument(taskId, { title: payload.title, content_json: payload.content_json })
        if (activePublishedTaskIdRef.current === taskId) {
          lastDraftPayloadKeyRef.current = JSON.stringify(payload)
          setDraftSaveState('saved')
        }
        setStoredDocuments(previous => previous.map(item => (
          item.source === 'teacher' && item.taskId === taskId
            ? { ...item, title: response.data.title, contentJson: response.data.content_json, updatedAt: response.data.updated_at || item.updatedAt }
            : item
        )))
      } catch (error) {
        console.error('Published document save failed', error)
        if (activePublishedTaskIdRef.current === taskId) setDraftSaveState('error')
      }
    }
    publishedSaveChainRef.current = publishedSaveChainRef.current.then(run)
    return publishedSaveChainRef.current
  }

  // Autosave is debounced; leaving the editor (or switching document) must not drop the last edits.
  const flushPendingSave = () => {
    if (viewMode !== 'editor') return
    const payload = buildDraftPayload()
    if (activeStudentSubmissionId) {
      if (lastCorrectionPayloadRef.current !== payload.content_json) {
        lastCorrectionPayloadRef.current = payload.content_json
        void teacherApi.updateDocumentCorrection(activeStudentSubmissionId, payload.content_json).catch(error => console.error('Correction save failed', error))
      }
      return
    }
    if (lastDraftPayloadKeyRef.current === JSON.stringify(payload)) return
    if (activePublishedTaskIdRef.current) {
      void queuePublishedSave(payload)
      return
    }
    if (publishingDocumentRef.current || (!draftIdRef.current && isEditorContentEmpty())) return
    pendingDraftPayloadRef.current = payload
    void flushDraftSaveQueue()
  }

  const handleTitleChange = (value: string) => {
    setDocument(d => ({ ...d, title: value }))
  }

  const closeDocumentEditor = () => {
    flushPendingSave()
    editorGenerationRef.current += 1
    const stateReturnTo = (location.state as { documentReturnTo?: unknown } | null)?.documentReturnTo
    const queryReturnTo = searchParams.get('returnTo')
    const returnTo = typeof stateReturnTo === 'string' ? stateReturnTo : queryReturnTo
    if (typeof returnTo === 'string' && returnTo.startsWith('/teacher/')) {
      navigate(returnTo)
      return
    }
    const nextParams = new URLSearchParams(searchParams)
    nextParams.delete('open')
    nextParams.delete('publish')
    nextParams.delete('returnTo')
    navigate({ pathname: location.pathname, search: nextParams.toString() }, { replace: true, state: null })
    setViewMode('list')
  }

  // The «Novità» tour brings the teacher back to the library before showing the create cards.
  const closeEditorForTourRef = useRef(closeDocumentEditor)
  closeEditorForTourRef.current = closeDocumentEditor
  const viewModeForTourRef = useRef(viewMode)
  viewModeForTourRef.current = viewMode
  useEffect(() => {
    const onTourAction = (event: Event) => {
      if ((event as CustomEvent<TourAction>).detail === 'documents-library' && viewModeForTourRef.current === 'editor') closeEditorForTourRef.current()
    }
    window.addEventListener(TOUR_ACTION_EVENT, onTourAction)
    return () => window.removeEventListener(TOUR_ACTION_EVENT, onTourAction)
  }, [])

  const handleDeleteDraft = async (doc: DraftDocument) => {
    const id = doc.id
    if (!window.confirm(isEnglish ? `Delete "${doc.title}"? This cannot be undone.` : `Eliminare "${doc.title}"? L'operazione non si può annullare.`)) return
    try {
      await teacherApi.deleteDocumentDraft(id)
      setDraftDocuments(prev => prev.filter(d => d.id !== id))
      if (draftId === id) {
        setDraftId(null)
        draftIdRef.current = null
        setViewMode('list')
      }
    } catch (e) {
      toast({ title: isEnglish ? 'Delete failed' : 'Errore eliminazione', variant: 'destructive' })
    }
  }

  const handleDeletePublished = async (doc: StoredDocument) => {
    const question = doc.source === 'student'
      ? (isEnglish
        ? `Remove "${doc.title}" sent by ${doc.authorName}? The submission and any correction will be deleted.`
        : `Rimuovere "${doc.title}" inviato da ${doc.authorName}? L'invio e l'eventuale correzione verranno eliminati.`)
      : (isEnglish
        ? `Remove "${doc.title}" from session "${doc.sessionName}"? Students will no longer see it.`
        : `Rimuovere "${doc.title}" dalla sessione "${doc.sessionName}"? Gli studenti non lo vedranno più.`)
    if (!window.confirm(question)) return
    try {
      await teacherApi.deleteTask(doc.sessionId, doc.taskId)
      setStoredDocuments(prev => prev.filter(d => d.id !== doc.id))
      if (document.id === doc.id) {
        setViewMode('list')
      }
    } catch (e) {
      toast({ title: isEnglish ? 'Delete failed' : 'Errore eliminazione', variant: 'destructive' })
    }
  }

  // Fetch classes and sessions
  const { data: classesData } = useQuery({
    queryKey: ['teacher-classes-docs'],
    queryFn: async () => {
      const classesRes = await teacherApi.getClasses()
      const classes = classesRes.data || []
      const allSessions: any[] = []
      for (const cls of classes) {
        try {
          const sessionsRes = await teacherApi.getSessions(cls.id)
          const sessions = sessionsRes.data || []
          sessions.forEach((s: any) => {
            allSessions.push({ id: s.id, name: s.title || s.name, class_name: cls.name })
          })
        } catch (e) { console.error(e) }
      }
      return allSessions
    },
  })

  // Load existing documents
  useEffect(() => {
    const refreshCatalog = () => setCatalogRefreshKey((value) => value + 1)
    window.addEventListener('golinelli:documents-refresh', refreshCatalog)
    return () => window.removeEventListener('golinelli:documents-refresh', refreshCatalog)
  }, [])

  useEffect(() => {
    const fetchDrafts = async () => {
      try {
        const res = await teacherApi.listDocumentDrafts(undefined, true)
        const drafts: DraftDocument[] = (res.data || []).map((d: any) => ({
          id: d.id,
          title: d.title,
          type: d.doc_type,
          updatedAt: d.updated_at,
          contentJson: d.content_json,
          lite: Boolean(d.lite),
          authenticated: Boolean(d.authenticated),
          sealedAt: d.sealed_at ?? null,
        }))
        setDraftDocuments(drafts)
      } catch (e) {
        console.error('Failed to load drafts', e)
      }
    }
    fetchDrafts()

    const fetchDocuments = async () => {
      try {
        const res = await teacherApi.listSharedDocuments()
        const docs: StoredDocument[] = (res.data || []).map((d: any) => {
          let type: StoredDocument['type'] = d.doc_type === 'presentation' ? 'presentation' : 'document'
          try {
            const content = JSON.parse(d.content_json || '{}')
            if (content.type === 'presentation_v2') type = 'presentation'
            else if (content.type === 'sheet_v1') type = 'sheet'
            else if (content.type === 'canvas_v1') type = 'canvas'
          } catch {
            // keep backend-provided type
          }
          return {
            id: d.id,
            taskId: d.task_id,
            submissionId: d.submission_id,
            source: d.source,
            title: d.title,
            type,
            updatedAt: d.updated_at || d.created_at,
            sessionId: d.session_id,
            sessionName: d.session_name,
            className: d.class_name,
            contentJson: d.content_json,
            authorName: d.author_name || (d.source === 'student' ? tl("Studente") : tl("Docente")),
            correction: d.correction || null,
            status: d.status || null,
          }
        })
        setStoredDocuments(docs)
      } catch (e) {
        console.error('Failed to load shared documents', e)
      }
    }

    fetchDocuments()
  }, [classesData, catalogRefreshKey])

  useEffect(() => {
    draftIdRef.current = draftId
  }, [draftId])

  useEffect(() => {
    if (viewMode !== 'editor' || activeStudentSubmissionId) return
    const payload = buildDraftPayload()
    const payloadKey = JSON.stringify(payload)
    if (suppressNextDraftSaveRef.current) {
      suppressNextDraftSaveRef.current = false
      lastDraftPayloadKeyRef.current = payloadKey
      return
    }
    if (lastDraftPayloadKeyRef.current === payloadKey) return
    if (activePublishedTaskId) {
      const timer = setTimeout(() => { void queuePublishedSave(payload) }, 900)
      return () => clearTimeout(timer)
    }
    // Don't create a new draft for empty documents
    if (!draftIdRef.current && isEditorContentEmpty()) return
    const timer = setTimeout(() => {
      if (publishingDocumentRef.current || activePublishedTaskIdRef.current) return
      pendingDraftPayloadRef.current = payload
      void flushDraftSaveQueue()
    }, 600)
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [document, mode, docMargins, pageSetup, viewMode, activePublishedTaskId, activeStudentSubmissionId])

  useEffect(() => {
    if (viewMode !== 'editor' || !activeStudentSubmissionId) return
    const contentJson = buildDraftPayload().content_json
    if (lastCorrectionPayloadRef.current === contentJson) return
    const timer = setTimeout(async () => {
      setCorrectionSaveState('saving')
      try {
        const response = await teacherApi.updateDocumentCorrection(activeStudentSubmissionId, contentJson)
        lastCorrectionPayloadRef.current = contentJson
        setCorrectionSaveState('saved')
        setStoredDocuments((previous) => previous.map((item) => (
          item.submissionId === activeStudentSubmissionId
            ? { ...item, correction: response.data }
            : item
        )))
      } catch (error) {
        console.error('Correction save failed', error)
        setCorrectionSaveState('error')
      }
    }, 700)
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [document, mode, docMargins, pageSetup, viewMode, activeStudentSubmissionId])

  // Load document
  const loadDocument = (doc: StoredDocument) => {
    editorGenerationRef.current += 1
    try {
      const correctionContent = doc.source === 'student' && doc.correction?.status === 'pending'
        ? doc.correction.suggested_content_json
        : doc.contentJson
      const content = JSON.parse(correctionContent)
      activePublishedTaskIdRef.current = doc.taskId
      setActivePublishedTaskId(doc.taskId)
      setActiveStudentSubmissionId(doc.source === 'student' ? doc.submissionId || null : null)
      lastCorrectionPayloadRef.current = doc.source === 'student' ? correctionContent : null
      setCorrectionSaveState(doc.correction?.status === 'pending' ? 'saved' : 'idle')
      suppressNextDraftSaveRef.current = true
      setDraftSaveState('idle')
      
      if (isFullHtmlDocument(content.htmlContent) || isFullHtmlDocument(content.content)) {
        setMode('web')
        setDraftId(null)
        draftIdRef.current = null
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
        })
      } else if (doc.type === 'presentation' || content.type === 'presentation_v2' || content.slides) {
        setMode('slides')
        setDraftId(null)
        draftIdRef.current = null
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
        setDraftId(null)
        draftIdRef.current = null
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
        setMode('canvas')
        setDraftId(null)
        draftIdRef.current = null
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
        setDraftId(null)
        draftIdRef.current = null
        setPageSetup(readPageSetup(content.page))
        setDocMargins(readDocumentMargins(content.margins))
        setDocument({
          id: doc.id,
          title: doc.title,
          format: 'a4',
          slides: [],
          textContent: content.htmlContent || content.content || EMPTY_DOC_HTML,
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
      toast({ title: isEnglish ? 'Loading error' : 'Errore caricamento', description: isEnglish ? 'Unable to open this document.' : 'Impossibile aprire questo documento.', variant: 'destructive' })
    }
  }

  useEffect(() => { if (!showPresentationStudio) setStudioTopic(undefined) }, [showPresentationStudio])

  /** Put what the generator produced into the editor of the document being generated (queued until it exists). */
  const flushGeneratedContent = useCallback(() => {
    const target = editorRef.current
    const pending = pendingGeneratedRef.current
    if (!target || target.isDestroyed || (!pending.replace && !pending.append.length)) return
    if (generationDocIdRef.current !== currentDocumentIdRef.current) return
    if (pending.replace !== undefined) target.commands.setContent(normalizeRichDocumentHtml(pending.replace), { emitUpdate: true })
    const html = pending.append.splice(0).join('')
    if (html) target.chain().insertContentAt(target.state.doc.content.size, normalizeRichDocumentHtml(html)).run()
    pendingGeneratedRef.current = { append: [] }
  }, [])
  useEffect(() => { flushGeneratedContent() }, [editor, document.id, flushGeneratedContent])

  const generateHandoffDocument = async (brief: string, title?: string, material?: string, guided?: { plan: WorkbookPlan; brief: WorkbookBrief }) => {
    docGenerationAbortRef.current?.abort()
    const controller = new AbortController()
    docGenerationAbortRef.current = controller
    const docId = createNewDocument({ title })
    generationDocIdRef.current = docId
    pendingGeneratedRef.current = { append: [] }
    setDocGeneration({ status: tl("Preparo il documento…"), written: 0, total: 0 })
    let workbook = false
    try {
      await streamDocumentGeneration({ brief, title, material, plan: guided?.plan, workbook_brief: guided?.brief }, (event) => {
        if (generationDocIdRef.current !== docId) return
        if (event.type === 'outline' || event.type === 'done') workbook = workbook || event.variant === 'python_exercises' || event.variant === 'workbook'
        if (event.type === 'status') setDocGeneration(current => current && { ...current, status: event.text })
        else if (event.type === 'outline') {
          setDocument(current => current.id === docId ? { ...current, title: event.title || current.title } : current)
          const subtitle = event.subtitle ? `<p><em>${event.subtitle.replace(/</g, '&lt;')}</em></p>` : ''
          pendingGeneratedRef.current.replace = `<h1>${(event.title || '').replace(/</g, '&lt;')}</h1>${subtitle}`
          setDocGeneration(current => current && { ...current, total: event.sections.length })
        } else if (event.type === 'section') {
          pendingGeneratedRef.current.append.push(event.html)
          setDocGeneration(current => current && { ...current, written: event.index })
        }
        flushGeneratedContent()
      }, controller.signal)
      toast(workbook
        ? { title: tl("Eserciziario pronto"), description: tl("Ogni esercizio controlla da solo la propria soluzione: un segno rosso indica quelli da rivedere.") }
        : { title: tl("Documento pronto"), description: tl("Puoi rivederlo e rifinirlo con l'Assistente.") })
    } catch (error) {
      if (!controller.signal.aborted) {
        toast({ title: tl("Scrittura del documento interrotta"), description: error instanceof Error ? error.message : tl("Riprova."), variant: 'destructive' })
      }
    } finally {
      if (docGenerationAbortRef.current === controller) {
        docGenerationAbortRef.current = null
        setDocGeneration(null)
      }
    }
  }
  useEffect(() => () => docGenerationAbortRef.current?.abort(), [])

  // Agentic hand-off from the chat: open the right editor with the first brief already in.
  useEffect(() => {
    const handoff = takeHandoff([...DOCUMENT_TARGETS])
    if (!handoff) return
    if (handoff.target === 'presentation') {
      setStudioTopic(handoff.brief)
      setShowPresentationStudio(true)
    } else if (handoff.target === 'document') {
      // The document is WRITTEN here from the brief: planned, then piped section by section into the editor.
      // Text the chat already wrote travels as reference material, reworked by the writers, never pasted.
      void generateHandoffDocument(handoff.brief, handoff.title, handoff.source)
    } else {
      createNewSheet()
      toast({ title: handoff.title || tl("Nuova tabella"), description: handoff.brief })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const openDocumentId = searchParams.get('open')
    if (!openDocumentId) return
    if (viewMode === 'editor' && document.id === openDocumentId) return
    const draft = draftDocuments.find((item) => item.id === openDocumentId)
    const doc = draft ? null : storedDocuments.find((item) => item.id === openDocumentId || item.taskId === openDocumentId)
    if (draft || doc) flushPendingSave()
    if (draft) {
      loadDraft(draft)
      if (searchParams.get('publish') === '1') {
        window.setTimeout(() => setShowPublishModal(true), 0)
      }
      return
    }
    if (doc) {
      loadDocument(doc)
      if (searchParams.get('publish') === '1') {
        window.setTimeout(() => setShowPublishModal(true), 0)
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams, storedDocuments, draftDocuments])

  const createAuthenticatedDocument = async () => {
    try {
      const { data } = await authenticatedWritingApi.create('teacher', { title: tl("Scrittura autenticata") })
      const created: DraftDocument = { id: data.id, title: data.title, type: data.doc_type, updatedAt: data.updated_at, contentJson: data.content_json, authenticated: true, sealedAt: null }
      setDraftDocuments(previous => [created, ...previous])
      setDocumentAgentOpen(false)
      loadDraft(created)
    } catch (error: any) {
      toast({ title: tl("Impossibile creare il documento"), description: error?.response?.data?.detail || error?.message, variant: 'destructive' })
    }
  }

  const loadDraft = (doc: DraftDocument) => {
    if (doc.lite) {
      void teacherApi.getDocumentDraft(doc.id)
        .then(response => loadDraft({ ...doc, contentJson: response.data.content_json, lite: false }))
        .catch(error => console.error('Failed to load draft', error))
      return
    }
    editorGenerationRef.current += 1
    try {
      const content = JSON.parse(doc.contentJson)
      activePublishedTaskIdRef.current = null
      setActivePublishedTaskId(null)
      setActiveStudentSubmissionId(null)
      suppressNextDraftSaveRef.current = true
      setDraftSaveState('saved')
      if (isFullHtmlDocument(content.htmlContent) || isFullHtmlDocument(content.content)) {
        setMode('web')
        setDraftId(doc.id)
        draftIdRef.current = doc.id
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
        })
      } else if (doc.type === 'presentation' || content.type === 'presentation_v2' || content.slides) {
        setMode('slides')
        setDraftId(doc.id)
        draftIdRef.current = doc.id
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
        setDraftId(doc.id)
        draftIdRef.current = doc.id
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
        setMode('canvas')
        setDraftId(doc.id)
        draftIdRef.current = doc.id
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
        setDraftId(doc.id)
        draftIdRef.current = doc.id
        setPageSetup(readPageSetup(content.page))
        setDocMargins(readDocumentMargins(content.margins))
        setDocument({
          id: doc.id,
          title: doc.title,
          format: 'a4',
          slides: [],
          textContent: content.htmlContent || content.content || '',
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
      toast({ title: isEnglish ? 'Loading error' : 'Errore caricamento', description: isEnglish ? 'Unable to open this document.' : 'Impossibile aprire questo documento.', variant: 'destructive' })
    }
  }

  const duplicateDocument = async (doc: DraftDocument | StoredDocument) => {
    try {
      // Catalog drafts may contain only thumbnail data; always copy their full payload.
      const contentJson = 'lite' in doc && doc.lite
        ? (await teacherApi.getDocumentDraft(doc.id)).data.content_json
        : doc.contentJson
      const response = await teacherApi.createDocumentDraft({
        title: uniqueDocumentTitle(`${doc.title} - ${isEnglish ? 'copy' : 'copia'}`),
        doc_type: doc.type,
        content_json: contentJson,
      })
      const draft: DraftDocument = {
        id: response.data.id, title: response.data.title, type: response.data.doc_type,
        contentJson: response.data.content_json, updatedAt: response.data.updated_at,
      }
      setDraftDocuments(previous => [draft, ...previous])
      setCollapsedSections(previous => ({ ...previous, drafts: false }))
      toast({ title: isEnglish ? 'Copy created in your drafts' : 'Copia creata nelle tue bozze' })
    } catch (error) {
      console.error('Document duplication failed', error)
      toast({ title: isEnglish ? 'Unable to duplicate document' : 'Impossibile duplicare il documento', variant: 'destructive' })
    }
  }

  const loadDocumentVersions = async () => {
    if (!draftIdRef.current) {
      setDocumentVersions([])
      return
    }
    setVersionsLoading(true)
    try {
      const response = await teacherApi.listDocumentDraftVersions(draftIdRef.current)
      setDocumentVersions((response.data || []).map((version: any) => ({
        id: version.id,
        draftId: version.draft_id,
        title: version.title,
        type: version.doc_type,
        contentJson: version.content_json,
        label: version.label,
        createdAt: version.created_at,
      })))
    } catch (error) {
      console.error('Version history load failed', error)
      toast({ title: isEnglish ? 'Unable to load version history' : 'Impossibile caricare la cronologia', variant: 'destructive' })
    } finally {
      setVersionsLoading(false)
    }
  }

  const createVersionCheckpoint = async () => {
    if (!draftIdRef.current) return
    setVersionActionLoading(true)
    try {
      const currentPayload = buildDraftPayload()
      pendingDraftPayloadRef.current = currentPayload
      await flushDraftSaveQueue()
      while (isSavingDraftRef.current) {
        await new Promise(resolve => window.setTimeout(resolve, 25))
      }
      if (pendingDraftPayloadRef.current) {
        await flushDraftSaveQueue()
      }
      if (lastDraftPayloadKeyRef.current !== JSON.stringify(currentPayload)) {
        throw new Error('Current document could not be saved before creating a version')
      }
      await teacherApi.createDocumentDraftVersion(draftIdRef.current, isEnglish ? 'Manual checkpoint' : 'Versione manuale')
      await loadDocumentVersions()
      toast({ title: isEnglish ? 'Version saved' : 'Versione salvata' })
    } catch (error) {
      console.error('Version checkpoint failed', error)
      toast({ title: isEnglish ? 'Unable to save version' : 'Impossibile salvare la versione', variant: 'destructive' })
    } finally {
      setVersionActionLoading(false)
    }
  }

  const restoreVersion = async (version: DocumentDraftVersion) => {
    if (!draftIdRef.current) return
    if (!window.confirm(isEnglish ? 'Restore this version? The current state will remain in history.' : 'Ripristinare questa versione? Lo stato corrente resterà nella cronologia.')) return
    setVersionActionLoading(true)
    try {
      const response = await teacherApi.restoreDocumentDraftVersion(draftIdRef.current, version.id)
      const restored: DraftDocument = {
        id: response.data.id,
        title: response.data.title,
        type: response.data.doc_type,
        updatedAt: response.data.updated_at,
        contentJson: response.data.content_json,
      }
      lastDraftPayloadKeyRef.current = null
      loadDraft(restored)
      setDraftDocuments(previous => [restored, ...previous.filter(item => item.id !== restored.id)])
      await loadDocumentVersions()
      toast({ title: isEnglish ? 'Version restored' : 'Versione ripristinata' })
    } catch (error) {
      console.error('Version restore failed', error)
      toast({ title: isEnglish ? 'Unable to restore version' : 'Impossibile ripristinare la versione', variant: 'destructive' })
    } finally {
      setVersionActionLoading(false)
    }
  }

  useEffect(() => {
    if (!showVersionPanel) return
    void loadDocumentVersions()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showVersionPanel, draftId])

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
          const dims = FORMAT_DIMENSIONS[document.format]
          const scaleX = (parent.clientWidth - 64) / dims.width
          const scaleY = (parent.clientHeight - 64) / dims.height
          setScale(Math.min(scaleX, scaleY, 1))
        }
      }
    }
    window.addEventListener('resize', handleResize)
    handleResize()
    return () => window.removeEventListener('resize', handleResize)
  }, [document.format, mode])

  // Actions
  // Right-click on the slide list → «Nuova slide» before/after the clicked one, optionally written from a short description.
  const [slideMenu, setSlideMenu] = useState<{ x: number; y: number; index: number } | null>(null)
  const [newSlideAt, setNewSlideAt] = useState<number | null>(null)
  const [newSlideBusy, setNewSlideBusy] = useState(false)
  useEffect(() => {
    if (!slideMenu) return
    const close = () => setSlideMenu(null)
    window.addEventListener('click', close)
    window.addEventListener('keydown', close)
    window.addEventListener('scroll', close, true)
    return () => { window.removeEventListener('click', close); window.removeEventListener('keydown', close); window.removeEventListener('scroll', close, true) }
  }, [slideMenu])
  const createSlideFromDialog = async (description: string) => {
    if (newSlideAt === null) return
    setNewSlideBusy(true)
    try {
      const { slides, themed } = await createSlideAt(
        { title: document.title, theme: document.theme, slides: document.slides as unknown as StudioSlide[] },
        newSlideAt, description, FORMAT_DIMENSIONS[document.format],
      )
      const index = Math.min(newSlideAt, slides.length - 1)
      setDocument(prev => ({ ...prev, slides: slides as unknown as Slide[] }))
      setCurrentSlideIndex(index)
      setSelectedBlockId(null)
      setSelectedSlideIds([])
      setNewSlideAt(null)
      if (description && !themed) toast({ title: isEnglish ? 'Empty slide added' : 'Slide vuota aggiunta', description: isEnglish ? 'This deck has no theme: ask the assistant to fill it.' : 'La presentazione non ha un tema: chiedi all’assistente di riempirla.' })
    } catch (error: any) {
      toast({
        title: isEnglish ? 'Could not add the slide' : 'Impossibile aggiungere la slide',
        description: error?.response?.status === 402 ? (isEnglish ? 'AI credits exhausted.' : 'Crediti AI esauriti.') : undefined,
        variant: 'destructive',
      })
    } finally {
      setNewSlideBusy(false)
    }
  }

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
      toggleSlideInSelection(slide.id)
    } else {
      setSelectedSlideIds([]) // plain click = just open the slide; the tick marks only an explicit selection
    }
    setCurrentSlideIndex(index)
    setSelectedBlockId(null)
  }

  /** Add/remove a slide from the explicit selection; the slide currently open joins it when the selection starts. */
  const toggleSlideInSelection = (slideId: string) => {
    setSelectedSlideIds(previous => {
      const base = previous.length > 0 || !currentSlide.id ? previous : [currentSlide.id]
      return base.includes(slideId) ? base.filter(id => id !== slideId) : [...base, slideId]
    })
  }

  /** Slides the toolbar acts on: the ticked ones, or the open slide when nothing is ticked. */
  const actionSlideIds = selectedSlideIds.length > 0 ? selectedSlideIds : (currentSlide.id ? [currentSlide.id] : [])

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
      const anchorIndex = Math.max(0, document.slides.findIndex(item => item.id === slideAnchorRef.current))
      const anchor = slideAnchorRef.current ? anchorIndex : currentSlideIndex
      slideAnchorRef.current = document.slides[anchor]?.id ?? null
      setSelectedSlideIds(document.slides.slice(Math.min(anchor, target), Math.max(anchor, target) + 1).map(item => item.id))
    } else {
      slideAnchorRef.current = document.slides[target]?.id ?? null
      setSelectedSlideIds([])
    }
    setCurrentSlideIndex(target)
    setSelectedBlockId(null)
  }

  const deleteSelectedSlides = () => {
    const ids = actionSlideIds
    if (ids.length === 0) return
    if (document.slides.length - ids.length < 1) {
      toast({ title: isEnglish ? 'Keep at least one slide' : 'Mantieni almeno una slide', variant: 'destructive' })
      return
    }
    if (ids.length > 1 && !window.confirm(isEnglish ? `Delete ${ids.length} selected slides?` : `Eliminare ${ids.length} slide selezionate?`)) return
    const currentId = currentSlide.id
    const remaining = document.slides.filter(slide => !ids.includes(slide.id))
    const keptIndex = remaining.findIndex(slide => slide.id === currentId)
    const nextIndex = keptIndex >= 0 ? keptIndex : Math.min(currentSlideIndex, remaining.length - 1)
    setDocument(previous => ({ ...previous, slides: remaining }))
    setCurrentSlideIndex(nextIndex)
    setSelectedSlideIds([])
    setSelectedBlockId(null)
  }

  const moveSelectedSlides = (direction: -1 | 1) => {
    if (actionSlideIds.length === 0) return
    const selectedSet = new Set(actionSlideIds)
    const slides = [...document.slides]
    if (direction < 0) {
      for (let index = 1; index < slides.length; index += 1) {
        if (selectedSet.has(slides[index].id) && !selectedSet.has(slides[index - 1].id)) {
          ;[slides[index - 1], slides[index]] = [slides[index], slides[index - 1]]
        }
      }
    } else {
      for (let index = slides.length - 2; index >= 0; index -= 1) {
        if (selectedSet.has(slides[index].id) && !selectedSet.has(slides[index + 1].id)) {
          ;[slides[index], slides[index + 1]] = [slides[index + 1], slides[index]]
        }
      }
    }
    const currentId = currentSlide.id
    setDocument(previous => ({ ...previous, slides }))
    setCurrentSlideIndex(Math.max(0, slides.findIndex(slide => slide.id === currentId)))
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

  const addSlideBlock = (type: SlideBlockType) => {
    const dims = FORMAT_DIMENSIONS[document.format]
    let newBlock: Block
    if (type === 'text') {
      newBlock = {
        id: crypto.randomUUID(),
        type: 'text',
        content: isEnglish ? 'New Text' : 'Nuovo Testo',
        x: dims.width / 2 - 100,
        y: dims.height / 2 - 50,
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
        content: `https://placehold.co/400x300?text=${encodeURIComponent(isEnglish ? 'Image' : 'Immagine')}`,
        x: dims.width / 2 - 100,
        y: dims.height / 2 - 150,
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
    }
    updateSlideBlocks([...currentSlide.blocks, newBlock])
    setSelectedBlockId(newBlock.id)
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

  const handlePublish = async () => {
    if (!selectedSessionId) return
    const isPublishingNow = publishMode === 'published'
    if (isPublishingNow) {
      publishingDocumentRef.current = true
      pendingDraftPayloadRef.current = null
    }
    try {
      let contentJson = ""
      let taskType = ""

      if (mode === 'slides') {
        contentJson = JSON.stringify({
          type: 'presentation_v2',
          format: document.format,
          title: document.title,
          slides: document.slides.map(s => ({
            id: s.id,
            title: s.title,
            blocks: s.blocks
          }))
        })
        taskType = 'presentation'
      } else if (mode === 'sheet') {
        contentJson = JSON.stringify({
          type: 'sheet_v1',
          title: document.title,
          data: document.sheetData || DEFAULT_SHEET_DATA,
          chart: document.sheetChart || DEFAULT_SHEET_CHART,
          styles: document.sheetStyles || {},
          dimensions: document.sheetDimensions || {},
        })
        taskType = 'lesson'
      } else if (mode === 'canvas') {
        contentJson = JSON.stringify(parseCanvasContent(document.canvasContent))
        taskType = 'lesson'
      } else {
        contentJson = JSON.stringify({
          type: 'document_v1',
          title: document.title,
          htmlContent: document.textContent,
          header: document.header, headerFooter: document.headerFooter,
          margins: docMargins,
          page: pageSetup,
        })
        taskType = 'lesson'
      }

      if (document.source) {
        contentJson = JSON.stringify({ ...JSON.parse(contentJson), source: document.source, imported: true })
      }

      const response = await teacherApi.createTask(selectedSessionId, {
        title: document.title,
        description: tl("Documento creato con Golinelli AI Editor ({0})", mode === 'slides' ? 'Presentazione' : mode === 'sheet' ? 'Tabelle' : mode === 'canvas' ? 'Lavagna' : 'Testo'),
        task_type: taskType,
        content_json: contentJson,
        ...(publishMode === 'draft' ? { status: 'draft' as const } : {}),
      })

      const taskId = response.data?.id
      if (publishMode === 'published' && taskId) {
        await teacherApi.updateTask(selectedSessionId, taskId, { new_status: 'published' })
      }

      // Emit socket event only for published content
      if (publishMode === 'published' && taskId && window.socket) {
        window.socket.emit('teacher_publish_task', {
          session_id: selectedSessionId,
          task_id: taskId,
          title: document.title,
          task_type: taskType
        })
      }

      if (publishMode === 'published' && taskId) {
        activePublishedTaskIdRef.current = taskId
        setActivePublishedTaskId(taskId)
        const publishedAt = response.data?.created_at || new Date().toISOString()
        const selectedSession = (classesData || []).find((session: any) => session.id === selectedSessionId)
        const publishedDocument: StoredDocument = {
          id: taskId,
          taskId,
          submissionId: null,
          source: 'teacher',
          title: document.title,
          type: mode === 'slides' ? 'presentation' : mode === 'sheet' ? 'sheet' : mode === 'canvas' ? 'canvas' : 'document',
          updatedAt: publishedAt,
          sessionId: selectedSessionId,
          sessionName: selectedSession?.name || selectedSessionId,
          className: selectedSession?.class_name || '',
          contentJson,
          authorName: isEnglish ? 'Teacher' : 'Docente',
        }
        setStoredDocuments(prev => [publishedDocument, ...prev.filter(doc => doc.taskId !== taskId)])

        const publishedDraftId = draftIdRef.current
        if (publishedDraftId) {
          try {
            await teacherApi.deleteDocumentDraft(publishedDraftId)
          } catch (deleteError) {
            console.error('Failed to delete published draft', deleteError)
          }
          setDraftDocuments(prev => prev.filter(doc => doc.id !== publishedDraftId))
          setDraftId(null)
          draftIdRef.current = null
        }
        setDraftSaveState('idle')
      }

      publishingDocumentRef.current = false
      setShowPublishModal(false)
      toast({
        title: publishMode === 'published'
          ? (isEnglish ? 'Document published' : 'Documento pubblicato')
          : (isEnglish ? 'Saved in the session (hidden from students)' : 'Salvato nella sessione (nascosto agli studenti)'),
        className: publishMode === 'published' ? "bg-green-500 text-white" : undefined,
      })
    } catch (e) {
      publishingDocumentRef.current = false
      console.error('Publish error:', e)
      toast({ title: isEnglish ? 'Publish failed' : 'Errore pubblicazione', variant: 'destructive' })
    }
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
  }, [mode])

  // ── Fuzzy search helper ───────────────────────────────────────────────────
  const fuzzyMatch = (query: string, ...fields: string[]) => {
    if (!query.trim()) return true
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean)
    const target = fields.join(' ').toLowerCase()
    return terms.every(term => target.includes(term))
  }

  const newDocumentOptions = [
    { key: 'document', icon: FileText, tone: 'bg-emerald-50 text-emerald-700', label: isEnglish ? 'Document' : 'Documento', hint: isEnglish ? 'Write and format.' : 'Scrivi e impagina.', create: () => createNewDocument() },
    { key: 'presentation', icon: MonitorPlay, tone: 'bg-indigo-50 text-indigo-700', label: isEnglish ? 'Presentation' : 'Presentazione', hint: isEnglish ? 'Outline, style, slides.' : 'Scaletta, stile, slide.', create: () => setShowPresentationStudio(true) },
    { key: 'sheet', icon: FileSpreadsheet, tone: 'bg-sky-50 text-sky-700', label: isEnglish ? 'Table' : 'Tabella', hint: isEnglish ? 'Data and formulas.' : 'Dati e formule.', create: createNewSheet },
    { key: 'canvas', icon: PenTool, tone: 'bg-amber-50 text-amber-700', label: isEnglish ? 'Board' : 'Lavagna', hint: isEnglish ? 'Draw and collaborate.' : 'Disegna e collabora.', create: createNewCanvas },
  ]
  const newDocumentModal = (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-4 backdrop-blur-sm" role="dialog" aria-modal="true" aria-label={isEnglish ? 'Create new' : 'Crea nuovo'} onMouseDown={(event) => { if (event.target === event.currentTarget) setShowNewModal(false) }}>
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl">
        <div className="mb-4 flex items-start justify-between gap-3">
          <div>
            <h3 className="text-lg font-semibold text-slate-900">{isEnglish ? 'Create new' : 'Crea nuovo'}</h3>
            <p className="text-sm text-slate-500">{isEnglish ? 'Choose the type of content to create.' : 'Scegli il tipo di contenuto da creare.'}</p>
          </div>
          <button type="button" onClick={() => setShowNewModal(false)} className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100" aria-label={isEnglish ? 'Close' : 'Chiudi'}><X className="h-4 w-4" /></button>
        </div>
        <div className="grid grid-cols-2 gap-2.5">
          {newDocumentOptions.map(option => {
            const Icon = option.icon
            return (
              <button key={option.key} type="button" onClick={() => { option.create(); setShowNewModal(false) }} className="flex flex-col items-start gap-2 rounded-xl border border-slate-200 p-3 text-left transition-colors hover:border-slate-300 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400">
                <span className={`flex h-9 w-9 items-center justify-center rounded-lg ${option.tone}`}><Icon className="h-5 w-5" /></span>
                <span><span className="block text-sm font-semibold text-slate-900">{option.label}</span><span className="block text-xs text-slate-500">{option.hint}</span></span>
              </button>
            )
          })}
        </div>
      </div>
    </div>
  )

  // ── Document list view (default) ─────────────────────────────────────────
  if (viewMode === 'list') {
    const matchesType = (type: string) => docTypeFilter === 'all' || type === docTypeFilter
    const filteredDrafts = draftDocuments.filter(d => matchesType(d.type) && fuzzyMatch(docSearch, d.title, d.type))
    const filteredStored = storedDocuments.filter(d => matchesType(d.type) && fuzzyMatch(docSearch, d.title, d.type, d.sessionName, d.className, d.authorName))
    const filteredTeacherDocuments = filteredStored.filter(doc => doc.source === 'teacher')
    const filteredStudentDocuments = filteredStored.filter(doc => doc.source === 'student')
    // Most recently edited documents first, drafts and session-shared together, so the latest work is
    // never buried under the shared section.
    const recentDocuments = docSearch ? [] : [
      ...filteredDrafts.map(doc => ({ key: `draft-${doc.id}`, doc, shared: false, time: Date.parse(doc.updatedAt) || 0 })),
      ...filteredTeacherDocuments.map(doc => ({ key: `shared-${doc.id}`, doc, shared: true, time: Date.parse(doc.updatedAt) || 0 })),
    ].sort((a, b) => b.time - a.time).slice(0, 5)
    const docIcon = (type: string) => {
      if (type === 'presentation') return <Monitor className="h-5 w-5" />
      if (type === 'sheet') return <FileSpreadsheet className="h-5 w-5" />
      if (type === 'canvas') return <PenTool className="h-5 w-5" />
      return <FileText className="h-5 w-5" />
    }
    const docColor = (type: 'presentation' | 'document' | 'sheet' | 'canvas') =>
      `${PASTEL_ICON_BACKGROUNDS[docTone(type)]} ${PASTEL_ICON_TEXT[docTone(type)]}`
    return (
      <>
        <div
          className="relative h-full flex flex-col bg-transparent overflow-hidden"
          onDragEnter={(event) => { event.preventDefault(); setDocumentDragActive(true) }}
          onDragOver={(event) => { event.preventDefault(); setDocumentDragActive(true) }}
          onDragLeave={(event) => { if (event.currentTarget === event.target) setDocumentDragActive(false) }}
          onDrop={(event) => {
            event.preventDefault()
            setDocumentDragActive(false)
            void importDocumentFiles(Array.from(event.dataTransfer.files))
          }}
        >
          {showPresentationStudio && (
            <PresentationStudio
              initialTopic={studioTopic}
              onClose={() => setShowPresentationStudio(false)}
              onCreate={createPresentationFromStudio}
              onBlank={() => { setShowPresentationStudio(false); createNewPresentation() }}
            />
          )}
          {showWorkbookStudio && (
            <WorkbookStudio
              onClose={() => setShowWorkbookStudio(false)}
              onBlank={() => { setShowWorkbookStudio(false); createNewDocument({ title: isEnglish ? 'Workbook' : 'Eserciziario', html: WORKBOOK_TEMPLATE }) }}
              onCreate={(plan, brief) => {
                setShowWorkbookStudio(false)
                void generateHandoffDocument(plan.title, plan.title, undefined, { plan, brief })
              }}
            />
          )}
          <input ref={documentFileInputRef} type="file" multiple accept={DOCUMENT_IMPORT_ACCEPT} className="hidden" onChange={(event) => void importDocumentFiles(Array.from(event.target.files || []))} />
          <div className="flex-1 overflow-y-auto">
            <div className="mx-auto max-w-[1400px] space-y-6 px-5 py-7 md:space-y-7 md:px-8">
              <LibraryHeader section="/teacher/documents" title={isEnglish ? 'Documents' : 'Documenti'}
                subtitle={isEnglish ? 'Documents, presentations, tables and boards: write them with the assistant, share them with a session, import Word, PowerPoint and PDF files.'
                  : 'Documenti, presentazioni, tabelle e lavagne: scrivili con l’assistente, condividili con una sessione, importa file Word, PowerPoint e PDF.'} />

              <DocumentCreateRow
                isEnglish={isEnglish}
                importing={documentImporting}
                dragActive={documentDragActive}
                onNewDocument={() => createNewDocument()}
                onNewPresentation={() => setShowPresentationStudio(true)}
                onNewSheet={createNewSheet}
                onBrowseFiles={() => documentFileInputRef.current?.click()}
                onNewAuthenticated={createAuthenticatedDocument}
                onNewWorkbook={() => setShowWorkbookStudio(true)}
              />

              {/* Search */}
              {(draftDocuments.length > 0 || storedDocuments.length > 0) && (
                <LibrarySearch value={docSearch} onValueChange={setDocSearch} placeholder={isEnglish ? 'Search documents...' : 'Cerca documenti...'} className="!mb-0">
                  <SegmentedControl label={isEnglish ? 'Filter by type' : 'Filtra per tipo'} value={docTypeFilter} onChange={(value) => setDocTypeFilter(value)}
                    options={[{ value: 'all', label: isEnglish ? 'All' : 'Tutti' }, { value: 'document', label: isEnglish ? 'Documents' : 'Documenti' }, { value: 'presentation', label: isEnglish ? 'Presentations' : 'Presentazioni' }, { value: 'sheet', label: isEnglish ? 'Tables' : 'Tabelle' }, { value: 'canvas', label: isEnglish ? 'Boards' : 'Lavagne' }]} />
                </LibrarySearch>
              )}

              {draftDocuments.length === 0 && storedDocuments.length === 0 && (
                <LibraryEmpty icon={<FileText />} title={isEnglish ? 'Create your first document' : 'Crea il tuo primo documento'} onClick={() => createNewDocument()}>
                  {isEnglish ? 'Or pick a presentation, a table or a board above, or drop a file here.' : 'Oppure scegli sopra una presentazione, una tabella o una lavagna, o trascina qui un file.'}
                </LibraryEmpty>
              )}

              <div className={(draftDocuments.length > 0 || storedDocuments.length > 0) ? 'ds-well space-y-7' : ''}>
              {recentDocuments.length > 0 && (
                <section>
                  <div className="mb-3 flex items-center gap-2">
                    <Clock className="h-3.5 w-3.5 text-slate-400" />
                    <h2 className="text-[10px] font-semibold text-slate-400">{isEnglish ? 'Recently edited' : 'Modificati di recente'}</h2>
                    <span className="h-px flex-1 bg-slate-200" />
                  </div>
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
                    {recentDocuments.map(({ key, doc, shared }) => (
                      <DocumentCard
                        key={key}
                        title={doc.title}
                        type={doc.type}
                        contentJson={doc.contentJson}
                        onDuplicate={() => duplicateDocument(doc)}
                        onOpen={() => shared ? void loadDocument(doc as StoredDocument) : void loadDraft(doc as DraftDocument)}
                        onDelete={() => shared ? void handleDeletePublished(doc as StoredDocument) : void handleDeleteDraft(doc as DraftDocument)}
                        deleteLabel={shared ? (isEnglish ? 'Remove from session' : 'Rimuovi dalla sessione') : (isEnglish ? 'Delete draft' : 'Elimina bozza')}
                        status={<span className={`rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${shared ? 'bg-indigo-100 text-indigo-800' : 'bg-slate-200 text-slate-700'}`}>{shared ? (isEnglish ? 'Shared' : 'Condiviso') : (isEnglish ? 'Draft' : 'Bozza')}</span>}
                        meta={<>
                          {shared && <p className="truncate">{(doc as StoredDocument).sessionName}</p>}
                          <p className="truncate text-slate-400">{formatDocumentDateTime(doc.updatedAt)}</p>
                        </>}
                      />
                    ))}
                  </div>
                </section>
              )}

              {filteredDrafts.length > 0 && (
                <DocumentLibrarySection
                  title={<>{isEnglish ? 'My Drafts' : 'Le mie Bozze'} {docSearch && <span className="normal-case font-normal">({filteredDrafts.length})</span>}</>}
                  count={filteredDrafts.length}
                  collapsed={!docSearch && !!collapsedSections.drafts}
                  onToggle={() => toggleSection('drafts')}
                >
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
                    {filteredDrafts.map(doc => (
                      <DocumentCard
                        key={doc.id}
                        title={doc.title}
                        type={doc.type}
                        contentJson={doc.contentJson}
                        onDuplicate={() => duplicateDocument(doc)}
                        onOpen={() => void loadDraft(doc)}
                        onDelete={() => void handleDeleteDraft(doc)}
                        deleteLabel={isEnglish ? 'Delete draft' : 'Elimina bozza'}
                        meta={<p className="truncate">{formatDocumentDateTime(doc.updatedAt)}</p>}
                      />
                    ))}
                  </div>
                </DocumentLibrarySection>
              )}

              {docSearch && filteredDrafts.length === 0 && filteredTeacherDocuments.length === 0 && filteredStudentDocuments.length === 0 && (
                <div className="flex flex-col items-center justify-center py-16 text-center">
                  <Search className="h-8 w-8 text-slate-200 mb-3" />
                  <p className="text-sm text-slate-400">{isEnglish ? 'No document matches ' : 'Nessun documento corrisponde a '}<strong>"{docSearch}"</strong></p>
                </div>
              )}

              {filteredStudentDocuments.length > 0 && (
                <section className="rounded-[26px] border border-emerald-200/80 bg-emerald-50/70 p-4 shadow-sm">
                  <div className="mb-3 flex items-center justify-between gap-3">
                    <div>
                      <h2 className="text-[10px] font-semibold text-emerald-700">{isEnglish ? 'Shared by Students' : 'Condivisi dagli studenti'} {docSearch && <span className="normal-case font-normal">({filteredStudentDocuments.length})</span>}</h2>
                      <p className="mt-1 text-xs text-emerald-700/70">{isEnglish ? 'Latest submissions from the class' : 'Ultimi invii ricevuti dalla classe'}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => toggleSection('students')}
                      className="rounded-full bg-white/80 px-3 py-1.5 text-[11px] font-semibold text-emerald-700 shadow-sm ring-1 ring-emerald-100 transition-colors hover:bg-white"
                    >
                      {(!!collapsedSections.students) ? (isEnglish ? 'Expand' : 'Espandi') : (isEnglish ? 'Collapse' : 'Comprimi')}
                    </button>
                  </div>

                  {(!!collapsedSections.students) ? (
                    <div className="flex min-h-10 items-center gap-2 overflow-x-auto rounded-2xl bg-white/65 px-2 py-2">
                      {filteredStudentDocuments.map(doc => (
                        <button
                          key={doc.id}
                          type="button"
                          onClick={() => void loadDocument(doc)}
                          title={`${doc.title} · ${doc.authorName}`}
                          className={`flex max-w-[260px] shrink-0 items-center gap-2 rounded-xl px-2.5 py-2 text-left shadow-sm transition-transform hover:-translate-y-0.5 ${docColor(doc.type)}`}
                        >
                          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white/55">
                            {docIcon(doc.type)}
                          </span>
                          <span className="min-w-0">
                            <span className="block truncate text-[11px] font-semibold leading-tight text-slate-800">{doc.authorName}</span>
                            <span className="block truncate text-[11px] leading-tight text-slate-600">{doc.title}</span>
                          </span>
                        </button>
                      ))}
                    </div>
                  ) : (
                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
                      {filteredStudentDocuments.map(doc => (
                        <DocumentCard
                          key={doc.id}
                          title={doc.title}
                          type={doc.type}
                          contentJson={doc.contentJson}
                          onDuplicate={() => duplicateDocument(doc)}
                          onOpen={() => void loadDocument(doc)}
                          onDelete={() => void handleDeletePublished(doc)}
                          deleteLabel={isEnglish ? 'Remove submission' : 'Rimuovi invio'}
                          status={doc.correction?.status === 'pending'
                            ? <span className="rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">{isEnglish ? 'Corrected' : 'Corretto'}</span>
                            : doc.correction?.status === 'accepted'
                              ? <span className="rounded-full bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800">{isEnglish ? 'Accepted' : 'Accettato'}</span>
                              : null}
                          meta={<>
                            <p className="flex items-center gap-1 truncate"><User className="h-3 w-3 shrink-0 text-emerald-500" />{doc.authorName}</p>
                            <p className="truncate text-slate-400">{doc.className} · {formatDocumentDateTime(doc.updatedAt)}</p>
                          </>}
                        />
                      ))}
                    </div>
                  )}
                </section>
              )}

              {filteredTeacherDocuments.length > 0 && (
                <DocumentLibrarySection
                  title={<>{isEnglish ? 'Shared by Teacher' : 'Condivisi dal docente'} {docSearch && <span className="normal-case font-normal">({filteredTeacherDocuments.length})</span>}</>}
                  count={filteredTeacherDocuments.length}
                  collapsed={!docSearch && !!collapsedSections.shared}
                  onToggle={() => toggleSection('shared')}
                >
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
                    {filteredTeacherDocuments.map(doc => (
                      <DocumentCard
                        key={doc.id}
                        title={doc.title}
                        type={doc.type}
                        contentJson={doc.contentJson}
                        onDuplicate={() => duplicateDocument(doc)}
                        onOpen={() => void loadDocument(doc)}
                        onDelete={() => void handleDeletePublished(doc)}
                        deleteLabel={isEnglish ? 'Remove from session' : 'Rimuovi dalla sessione'}
                        status={doc.status === 'draft'
                          ? <span className="rounded-full bg-slate-200 px-1.5 py-0.5 text-[10px] font-semibold text-slate-700" title={isEnglish ? 'Saved in the session, not visible to students yet' : 'Salvato nella sessione, non ancora visibile agli studenti'}>{isEnglish ? 'Hidden' : 'Nascosto'}</span>
                          : null}
                        meta={<>
                          <p className="truncate">{doc.sessionName}</p>
                          <p className="truncate text-slate-400">{doc.className} · {formatDocumentDateTime(doc.updatedAt)}</p>
                        </>}
                      />
                    ))}
                  </div>
                </DocumentLibrarySection>
              )}
              </div>
            </div>
          </div>
          {documentDragActive && (
            <div className="pointer-events-none absolute inset-4 z-50 flex items-center justify-center rounded-[28px] border-2 border-dashed border-sky-500 bg-sky-50/95 shadow-2xl backdrop-blur-sm">
              <div className="text-center"><FileUp className="mx-auto h-12 w-12 text-sky-600" /><p className="mt-3 text-lg font-semibold text-slate-900">{isEnglish ? 'Drop files to import' : 'Rilascia i file per importarli'}</p><p className="mt-1 text-sm text-slate-600">PDF, PPT/PPTX, DOC/DOCX, MD, XLS/XLSX, CSV</p></div>
            </div>
          )}
        </div>

        {documentToOpen && <DocumentOpenModal document={documentToOpen.document} onEdit={documentToOpen.onEdit} editLabel={documentToOpen.editLabel} onClose={() => setDocumentToOpen(null)} isEnglish={isEnglish} />}
        {showNewModal && newDocumentModal}
      </>
    )
  }

  return (
    <>
      <div className="relative h-full flex flex-col bg-slate-100 overflow-hidden">
          {showPresentationStudio && (
            <PresentationStudio
              initialTopic={studioTopic}
              onClose={() => setShowPresentationStudio(false)}
              onCreate={createPresentationFromStudio}
              onBlank={() => { setShowPresentationStudio(false); createNewPresentation() }}
            />
          )}

        <DocumentEditorHeader
          mode={mode}
          backLabel={isEnglish ? 'All documents' : 'Tutti i documenti'}
          onBack={closeDocumentEditor}
          title={document.title}
          onTitleChange={handleTitleChange}
          titleDisabled={Boolean(activeStudentSubmissionId)}
          titlePlaceholder={isEnglish ? 'Document title' : 'Titolo documento'}
          presence={<PresenceAvatars people={documentPresence.others} />}
          saveState={activeStudentSubmissionId ? correctionSaveState : draftSaveState}
          saveLabel={activeStudentSubmissionId
            ? (correctionSaveState === 'saving' ? (isEnglish ? 'Saving correction…' : 'Salvataggio correzione…') : (isEnglish ? 'Tracked correction' : 'Correzione tracciata'))
            : draftSaveState === 'saving' ? (isEnglish ? 'Saving…' : 'Salvataggio…')
              : draftSaveState === 'saved' ? (activePublishedTaskId ? (isEnglish ? 'Saved in session' : 'Salvato nella sessione') : (isEnglish ? 'Saved' : 'Salvato'))
                : draftSaveState === 'error' ? (isEnglish ? 'Save error' : 'Errore salvataggio')
                  : undefined}
          tools={(
            <>
              <HeaderIconButton label={isEnglish ? 'New document' : 'Nuovo documento'} onClick={() => setShowNewModal(true)}>
                <Plus className="h-4 w-4" />
              </HeaderIconButton>
              {mode === 'document' && (
                <>
                <HeaderPageSetupMenu value={pageSetup} onChange={setPageSetup} disabled={Boolean(activeStudentSubmissionId)} />
                <HeaderIconButton label={isEnglish ? 'Header and footer' : 'Intestazione e piè di pagina'} onClick={() => { setHeaderFooterTab('header'); setHeaderFooterDialog('header') }} active={Boolean(headerFooterDialog) } disabled={Boolean(activeStudentSubmissionId)}>
                  <PanelTop className="h-4 w-4" />
                </HeaderIconButton>
                </>
              )}
              <HeaderIconButton
                label={draftId ? (isEnglish ? 'Version history' : 'Cronologia versioni') : (isEnglish ? 'Version history is available for personal drafts' : 'La cronologia è disponibile per le bozze personali')}
                onClick={() => setShowVersionPanel(true)}
                disabled={!draftId}
              >
                <History className="h-4 w-4" />
              </HeaderIconButton>
              {mode !== 'canvas' && mode !== 'web' && (
                <HeaderExportMenu
                  label={isEnglish ? 'Export' : 'Esporta'}
                  exporting={documentExporting}
                  onExport={(format) => void exportCurrentDocument(format)}
                  googleWorkspace={mode === 'document' || mode === 'slides' ? {
                    kind: mode,
                    getDocument: () => {
                      const payload = buildDraftPayload()
                      return {
                        title: payload.title,
                        content_json: mode === 'document' ? withPageBreaks(payload.content_json, editor?.view.dom as HTMLElement | undefined) : payload.content_json,
                      }
                    },
                  } : undefined}
                  formats={[
                    { value: 'pdf' as const, label: 'PDF' },
                    ...(mode === 'slides' ? [{ value: 'pptx' as const, label: 'PowerPoint (.pptx)' }, { value: 'ppt' as const, label: 'PowerPoint 97-2003 (.ppt)' }] : []),
                    ...(mode === 'document' || mode === 'slides' || mode === 'sheet' ? [{ value: 'docx' as const, label: 'Word (.docx)' }] : []),
                    ...(mode === 'document' ? [{ value: 'pptx' as const, label: 'PowerPoint (.pptx)' }] : []),
                    ...(mode === 'sheet' ? [{ value: 'xlsx' as const, label: 'Excel (.xlsx)' }] : []),
                  ]}
                />
              )}
              {(mode === 'document' || mode === 'slides') && <DocumentShareButton disabled={Boolean(activeStudentSubmissionId)} getSource={async () => {
                const payload = buildDraftPayload()
                if (activePublishedTaskIdRef.current) {
                  await teacherApi.updatePublishedDocument(activePublishedTaskIdRef.current, { title: payload.title, content_json: payload.content_json })
                  return { source_kind: 'task', source_id: activePublishedTaskIdRef.current }
                }
                pendingDraftPayloadRef.current = payload
                await flushDraftSaveQueue()
                const deadline = Date.now() + 30000
                while (isSavingDraftRef.current || pendingDraftPayloadRef.current) {
                  if (Date.now() > deadline) throw new Error('Salvataggio in corso')
                  await new Promise(resolve => setTimeout(resolve, 100))
                }
                if (!draftIdRef.current || lastDraftPayloadKeyRef.current !== JSON.stringify(payload)) throw new Error('Salvataggio non riuscito')
                return { source_kind: 'draft', source_id: draftIdRef.current }
              }} />}
              {mode === 'slides' && (
                <>
                  <HeaderToolDivider />
                  <PresentationDeckTools
                    slides={document.slides as StudioSlide[]}
                    theme={document.theme}
                    dims={FORMAT_DIMENSIONS[document.format]}
                    disabled={Boolean(activeStudentSubmissionId)}
                    onApply={(slides, theme) => setDocument(prev => ({ ...prev, slides: slides as Slide[], ...(theme ? { theme } : {}) }))}
                    onJump={(slideIndex, blockId) => { setCurrentSlideIndex(Math.min(slideIndex, document.slides.length - 1)); setSelectedBlockId(blockId) }}
                    onPatchImage={(slideId, blockId, url) => setDocument(prev => ({ ...prev, slides: withImage(prev.slides, slideId, blockId, url) }))}
                    deckTitle={document.title}
                    format={document.format === '4:3' ? '4:3' : '16:9'}
                    currentSlideIndex={currentSlideIndex}
                  />
                </>
              )}
              {mode === 'document' && (
                <>
                  <HeaderToolDivider />
                  {!authenticatedMode && <HeaderAssistantButton open={documentAgentOpen} onClick={() => setDocumentAgentOpen(value => !value)} label={isEnglish ? 'Assistant' : 'Assistente'} />}
                </>
              )}
            </>
          )}
          primary={mode === 'document' && authenticatedMode && draftId ? (
            <AuthenticatedWritingBar
              role="teacher"
              draftId={draftId}
              editor={editor}
              sealedAt={activeDraft?.sealedAt ?? null}
              onBeforeSeal={() => teacherApi.updateDocumentDraft(draftId, buildDraftPayload())}
              onSealed={(sealedAt) => setDraftDocuments(previous => previous.map(item => item.id === draftId ? { ...item, sealedAt } : item))}
            />
          ) : activeStudentSubmissionId ? (
            <span className="rounded-full bg-amber-100 px-3 py-1.5 text-[11px] font-semibold text-amber-800">
              {isEnglish ? 'Changes are sent to the student' : 'Le modifiche vengono inviate allo studente'}
            </span>
          ) : (
            <Button
              tone="accent"
              surface={activePublishedTaskId ? 'soft' : 'solid'}
              density="compact"
              className="rounded-full"
              onClick={() => setShowPublishModal(true)}
              title={activePublishedTaskId ? (isEnglish ? 'Already shared: edits are saved automatically. Publish a copy to another session.' : 'Già condiviso: le modifiche si salvano da sole. Pubblica una copia in un\'altra sessione.') : undefined}
            >
              <Upload className="h-4 w-4 mr-1.5" />
              {activePublishedTaskId ? (isEnglish ? 'Share copy' : 'Condividi copia') : (isEnglish ? 'Publish' : 'Pubblica')}
            </Button>
          )}
        />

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
        {mode !== 'sheet' && mode !== 'canvas' && mode !== 'web' && (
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
            allowAI={!authenticatedMode}
            onOpenAIAssist={() => { if (!authenticatedMode) setDocumentAgentOpen(true) }}
            onAIAssistAnchorChange={setAiPanelAnchor}
            layersPanelOpen={layersPanelOpen}
            onToggleLayersPanel={() => setLayersPanelOpen(v => !v)}
            layoutPanelOpen={layoutPanelOpen}
            onToggleLayoutPanel={mode === 'slides' ? () => setLayoutPanelOpen(v => !v) : undefined}
            trailing={mode === 'slides' && !authenticatedMode ? <HeaderAssistantButton open={documentAgentOpen} onClick={() => setDocumentAgentOpen(value => !value)} label={isEnglish ? 'Assistant' : 'Assistente'} /> : undefined}
            onOpenSlideStyle={mode === 'slides' ? () => setSlideStyleOpen(true) : undefined}
            onArrangeBlocks={mode === 'slides' ? arrangeSelection : undefined}
            onGroupBlocks={mode === 'slides' ? groupSelection : undefined}
            onUngroupBlocks={mode === 'slides' ? ungroupSelection : undefined}
          />
        </div>
        )}

        <div className="flex-1 flex overflow-hidden"> 
          
          {/* LEFT SIDEBAR: Documents & Slides */}
          <div className={`${mode === 'slides' ? 'w-64' : 'w-0'} bg-white border-r border-slate-200 flex flex-col transition duration-200 overflow-hidden shrink-0`}>
            
            {/* Slide Navigation (Only in Slide Mode) */}
            {mode === 'slides' && (
              <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-white">
                 <div className="flex min-h-12 items-center justify-between border-b border-slate-100 px-3">
                   <div className="flex items-center gap-2">
                     <span className="font-semibold text-[10px] text-slate-400">{isEnglish ? 'Slides' : 'Slide'}</span>
                     {selectedSlideIds.length > 1 && <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-[10px] font-semibold text-indigo-600">{selectedSlideIds.length}</span>}
                   </div>
                   <div className="flex items-center gap-0.5">
                     <Button size="icon" variant="ghost" className="h-7 w-7" onClick={() => setSelectedSlideIds(ids => ids.length === document.slides.length ? [] : document.slides.map(item => item.id))} title={selectedSlideIds.length === document.slides.length ? tl("Deseleziona tutte") : tl("Seleziona tutte")}><CheckSquare className="h-3.5 w-3.5" /></Button>
                     <Button size="icon" variant="ghost" className="h-7 w-7" disabled={actionSlideIds.length === 0} onClick={() => moveSelectedSlides(-1)} title={isEnglish ? 'Move up' : 'Sposta su'}><ArrowUp className="h-3.5 w-3.5" /></Button>
                     <Button size="icon" variant="ghost" className="h-7 w-7" disabled={actionSlideIds.length === 0} onClick={() => moveSelectedSlides(1)} title={isEnglish ? 'Move down' : 'Sposta giù'}><ArrowDown className="h-3.5 w-3.5" /></Button>
                     <Button size="icon" variant="ghost" className="h-7 w-7 text-slate-500 hover:text-red-600" disabled={actionSlideIds.length === 0} onClick={deleteSelectedSlides} title={isEnglish ? 'Delete selected' : 'Elimina selezionate'}><Trash2 className="h-3.5 w-3.5" /></Button>
                     <Button size="icon" variant="ghost" className="h-7 w-7 text-indigo-600" onClick={addSlide} title={isEnglish ? 'Add slide' : 'Aggiungi slide'}><Plus className="h-4 w-4" /></Button>
                   </div>
                 </div>
                 <div
                   className="relative flex-1 overflow-y-auto p-3 space-y-3 scrollbar-hide outline-none"
                   tabIndex={0}
                   role="listbox"
                   ref={slideListRef}
                   {...slideDrag.listProps}
                   aria-label={isEnglish ? 'Slides (use Up/Down arrows to change slide)' : 'Slide (usa le frecce Su/Giù per cambiare slide)'}
                   onKeyDown={handleSlideListKeyDown}
                   onContextMenu={(event) => { event.preventDefault(); setSlideMenu({ x: event.clientX, y: event.clientY, index: document.slides.length }) }}
                 >
                   {document.slides.map((slide, idx) => (
                     <motion.div
                       layout="position"
                       transition={{ layout: { duration: reducedMotion ? 0 : 0.2, ease: "easeOut" } }}
                       key={slide.id}
                       data-slide-index={idx}
                       role="option"
                       aria-selected={idx === currentSlideIndex}
                       draggable
                       onDragStartCapture={event => slideDrag.start(event, selectedSlideIds.includes(slide.id) ? selectedSlideIds : [slide.id])}
                       onDragEndCapture={slideDrag.stop}
                       style={{ opacity: slideDrag.draggedIds.includes(slide.id) ? 0.35 : 1 }}
                       onMouseDown={(event) => { if (event.shiftKey) event.preventDefault() }}
                       onClick={(event) => selectSlide(idx, event)}
                       onContextMenu={(event) => { event.preventDefault(); event.stopPropagation(); setSlideMenu({ x: event.clientX, y: event.clientY, index: idx }) }}
                       title={isEnglish ? 'Ctrl/⌘+click or Shift+click to select several slides' : 'Ctrl/⌘+clic o Shift+clic per selezionare più slide'}
                       className={`group relative cursor-pointer rounded-xl border p-2 transition-colors ${idx === currentSlideIndex
                         ? 'border-indigo-500 bg-indigo-100 shadow-md ring-2 ring-indigo-400'
                         : selectedSlideIds.includes(slide.id)
                         ? 'border-indigo-300 bg-indigo-50/70 shadow-sm ring-1 ring-indigo-100'
                         : 'border-slate-200 bg-white hover:border-slate-300 hover:shadow-sm'}`}
                     >
                       <div className="mb-2 flex items-center gap-2 px-0.5">
                         <GripVertical className="h-3.5 w-3.5 text-slate-300" />
                         <span className="text-[10px] font-semibold text-slate-400">{idx + 1}</span>
                         <span className="min-w-0 flex-1 truncate text-xs font-semibold text-slate-700">{slide.title}</span>
                       </div>
                       <div className="relative aspect-video w-full overflow-hidden rounded-lg border border-slate-200 bg-white shadow-inner pointer-events-none">
                         <div
                           className="absolute left-0 top-0 origin-top-left"
                           style={{
                             width: FORMAT_DIMENSIONS[document.format].width,
                             height: FORMAT_DIMENSIONS[document.format].height,
                             transform: `scale(${216 / FORMAT_DIMENSIONS[document.format].width})`,
                           }}
                         >
                           <SlideEditor
                             blocks={slide.blocks}
                             backgroundColor={slide.backgroundColor}
                             onChange={() => undefined}
                             selectedBlockId={null}
                             onSelectBlock={() => undefined}
                             readOnly
                             slideWidth={FORMAT_DIMENSIONS[document.format].width}
                             slideHeight={FORMAT_DIMENSIONS[document.format].height}
                             snapOptions={snapOptions}
                           />
                         </div>
                       </div>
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
                 {slideMenu && (
                   <div
                     className="fixed z-[9999] w-52 overflow-hidden rounded-lg border border-slate-200 bg-white py-1 text-sm text-black shadow-xl"
                     style={{ left: Math.min(slideMenu.x, window.innerWidth - 220), top: Math.min(slideMenu.y, window.innerHeight - 120) }}
                     onClick={(event) => event.stopPropagation()}
                     onContextMenu={(event) => event.preventDefault()}
                   >
                     {slideMenu.index >= document.slides.length ? (
                       <button type="button" className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-slate-100" onClick={() => { setNewSlideAt(document.slides.length); setSlideMenu(null) }}>
                         <Plus className="h-4 w-4" />{isEnglish ? 'New slide at the end' : 'Nuova slide in fondo'}
                       </button>
                     ) : (
                       <>
                         <button type="button" className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-slate-100" onClick={() => { setNewSlideAt(slideMenu.index); setSlideMenu(null) }}>
                           <Plus className="h-4 w-4" />{isEnglish ? 'New slide above' : 'Nuova slide prima'}
                         </button>
                         <button type="button" className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-slate-100" onClick={() => { setNewSlideAt(slideMenu.index + 1); setSlideMenu(null) }}>
                           <Plus className="h-4 w-4" />{isEnglish ? 'New slide below' : 'Nuova slide dopo'}
                         </button>
                       </>
                     )}
                   </div>
                 )}
                 <NewSlideDialog
                   open={newSlideAt !== null}
                   onOpenChange={(open) => { if (!open) setNewSlideAt(null) }}
                   position={(newSlideAt ?? 0) + 1}
                   total={document.slides.length}
                   themed={Boolean(document.theme?.id)}
                   busy={newSlideBusy}
                   onCreate={(description) => void createSlideFromDialog(description)}
                 />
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
              disabled={Boolean(activeStudentSubmissionId)}
              isEnglish={isEnglish}
            />
          )}
          {mode === 'document' && docGeneration && (
            <div className="pointer-events-none absolute inset-x-0 top-10 z-30 flex justify-center px-4">
              <div role="status" aria-live="polite" className="pointer-events-auto flex max-w-xl items-center gap-3 rounded-2xl bg-slate-900 px-3 py-2 text-white shadow-[0_10px_30px_rgba(23,23,23,0.28)]">
                {/* Always dark with white ink: it floats over the light sheet in both themes. */}
                <Loader2 className="h-4 w-4 shrink-0 animate-spin text-white/80" />
                <span className="min-w-0 flex-1 truncate text-sm font-medium text-white">{docGeneration.status}</span>
                {docGeneration.total > 0 && (
                  <span className="shrink-0 text-xs tabular-nums text-white/75">{docGeneration.written}/{docGeneration.total}</span>
                )}
                <Button type="button" tone="neutral" surface="ghost" density="compact" className="!text-white hover:!bg-white/15" onClick={() => docGenerationAbortRef.current?.abort()}>
                  {tl("Interrompi")}
                </Button>
              </div>
            </div>
          )}
          <div ref={docScrollRef} className={`flex-1 min-h-0 flex items-start justify-center p-2 md:p-3 relative overflow-auto ${activeStudentSubmissionId ? 'bg-amber-50/70' : 'bg-slate-100'}`}
               style={mode === 'slides' ? { justifyContent: 'safe center' } : undefined}
               onClick={() => setSelectedBlockId(null)} // Deselect block when clicking background
          > 

             {mode === 'web' && (
               <div className="w-full max-w-6xl h-[calc(100vh-10rem)] bg-white rounded-2xl shadow-[0_10px_30px_rgba(23,23,23,0.12)] overflow-hidden">
                 {document.webUrl ? (
                   <iframe
                     src={document.webUrl}
                     className="w-full h-full border-0"
                     title={document.title}
                   />
                 ) : (
                   <iframe
                     srcDoc={document.textContent || ''}
                     // Scripts may run (interactive pages) but never on the app's origin: the page
                     // could come from a student submission and must not reach the teacher's session.
                     sandbox="allow-scripts allow-popups allow-forms"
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
                    isEnglish={isEnglish}
                    onItemMove={Boolean(activeStudentSubmissionId) ? undefined : (band, itemId, x) => setDocument((current) => { const config = current.headerFooter ?? DEFAULT_HEADER_FOOTER; return { ...current, headerFooter: { ...config, [band]: { ...config[band], items: config[band].items.map((item) => item.id === itemId ? { ...item, x } : item) } } } })}
                    onEdit={Boolean(activeStudentSubmissionId) ? undefined : (band) => { setHeaderFooterTab(band); setHeaderFooterDialog(band) }}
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
                    isEnglish={isEnglish}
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
                    className="flex-1 flex flex-col relative z-10 cursor-text"
                    style={{ minHeight: docPage.height - docMargins.vertical * 2 }}
                    onMouseDown={(e) => {
                      if (e.target !== e.currentTarget) return
                      if (editor && mode === 'document') {
                        const view = (editor as any).view
                        if (view) {
                          const pos = view.posAtCoords({ left: e.clientX, top: e.clientY })
                          if (pos) {
                            editor.chain().focus().setTextSelection(pos.pos).run()
                            return
                          }
                        }
                        editor.chain().focus('end').run()
                      }
                    }}
                  >
                    <RichTextEditor
                      content={document.textContent || ''}
                      onChange={(html) => setDocument(d => ({ ...d, textContent: html }))}
                      onEditorReady={(e) => { setEditor(e); setTimeout(() => e.commands.focus('start'), 80) }}
                      contentClassName="h-full min-h-full max-w-none focus:outline-none p-0 cursor-text [&_.ProseMirror]:min-h-full [&_.ProseMirror]:h-full [&_.ProseMirror]:text-[16px]"
                      aiPanelAnchor={aiPanelAnchor}
                      enableSelectionAssist={false}
                      authenticated={authenticatedMode}
                      readOnly={authenticatedSealed}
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
                          title: isEnglish ? 'Select text first' : 'Seleziona prima un testo',
                          description: isEnglish ? 'The AI assistant works on the selected text in the document.' : 'L’assistente AI lavora sul testo selezionato nel documento.',
                        })
                      }}
                    />
                  </div>
               </div>
             )}

             {/* MODE: SLIDES */}
             {mode === 'slides' && (
               <div 
                 ref={canvasRef}
                 className="theme-keep bg-white shadow-xl relative shrink-0 flex flex-col"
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
                 onClick={(e) => e.stopPropagation()} // Prevent deselection when clicking slide background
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
                       className="text-4xl font-semibold bg-transparent border-none focus:outline-none w-full placeholder-slate-300 pointer-events-auto"
                       placeholder={isEnglish ? 'Slide Title' : 'Titolo Slide'}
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
                      slideWidth={FORMAT_DIMENSIONS[document.format].width}
                      slideHeight={FORMAT_DIMENSIONS[document.format].height}
                      snapOptions={snapOptions}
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
                  {mode === 'slides' && currentSlide.id !== 'fallback' && (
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
             )}

             {mode === 'sheet' && (
               <div className="w-full max-w-[1400px] p-2">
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
                   role="teacher"
                   sessionId={selectedSessionId || undefined}
                   canvasName={document.title}
                   title={document.title}
                   onTitleChange={handleTitleChange}
                   initialContent={document.canvasContent || DEFAULT_CANVAS_CONTENT}
                   onContentChange={(contentJson) => setDocument((d) => ({ ...d, canvasContent: contentJson }))}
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
              isEnglish={isEnglish}
            />
          </>)}
          </div>
          {documentAgentOpen && !authenticatedMode && (mode === 'slides' || mode === 'document') && (
            <>
              <button
                type="button"
                className="fixed inset-0 z-40 bg-slate-950/30 backdrop-blur-[1px] xl:hidden"
                onClick={() => setDocumentAgentOpen(false)}
                aria-label={isEnglish ? 'Close document assistant' : 'Chiudi assistente documento'}
              />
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
                onClose={() => setDocumentAgentOpen(false)}
                initialPrompt={agentInitialPrompt}
                onInitialPromptSent={() => setAgentInitialPrompt(undefined)}
              />
            </>
          )}
          {layoutPanelOpen && mode === 'slides' && currentSlide.id !== 'fallback' && (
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
          {layersPanelOpen && mode === 'slides' && (
            <div className="flex w-[260px] shrink-0 flex-col border-l border-slate-200 bg-white">
              <div className="flex items-center justify-between border-b border-slate-100 px-3 py-2">
                <span className="text-xs font-semibold text-slate-500">{isEnglish ? 'Layers' : 'Livelli'}</span>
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

        {showVersionPanel && (
          <div className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-950/35 p-4 backdrop-blur-sm" onClick={() => setShowVersionPanel(false)}>
            <div className="flex max-h-[78vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl" onClick={(event) => event.stopPropagation()}>
              <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
                <div>
                  <p className="m-0 text-xs font-semibold text-indigo-500">{isEnglish ? 'Version control' : 'Controllo versioni'}</p>
                  <h3 className="m-0 mt-1 text-lg font-semibold text-slate-900">{document.title}</h3>
                </div>
                <Button variant="ghost" size="icon" className="rounded-full" onClick={() => setShowVersionPanel(false)}><X className="h-4 w-4" /></Button>
              </div>
              <div className="flex items-center justify-between border-b border-slate-100 bg-slate-50 px-5 py-3">
                <p className="m-0 text-xs text-slate-500">{isEnglish ? 'Automatic snapshots every 5 minutes.' : 'Snapshot automatici ogni 5 minuti.'}</p>
                <Button size="sm" variant="outline" className="rounded-xl" disabled={versionActionLoading} onClick={createVersionCheckpoint}>
                  <Save className="mr-2 h-3.5 w-3.5" />{isEnglish ? 'Save version' : 'Salva versione'}
                </Button>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto p-3">
                {versionsLoading ? (
                  <div className="py-10 text-center text-sm text-slate-400">{isEnglish ? 'Loading history…' : 'Caricamento cronologia…'}</div>
                ) : documentVersions.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-slate-200 py-10 text-center text-sm text-slate-400">{isEnglish ? 'No versions saved yet.' : 'Nessuna versione salvata.'}</div>
                ) : (
                  <div className="space-y-2">
                    {documentVersions.map((version, index) => (
                      <div key={version.id} className="flex items-center gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 hover:border-indigo-200 hover:bg-indigo-50/30">
                        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-slate-100 text-xs font-semibold text-slate-600">v{documentVersions.length - index}</div>
                        <div className="min-w-0 flex-1">
                          <p className="m-0 truncate text-sm font-semibold text-slate-800">{version.label || (isEnglish ? 'Saved version' : 'Versione salvata')}</p>
                          <p className="m-0 mt-0.5 text-xs text-slate-400">{formatDocumentDateTime(version.createdAt)}</p>
                        </div>
                        <Button size="sm" variant="ghost" className="rounded-lg text-indigo-600 hover:bg-indigo-50 hover:text-indigo-700" disabled={versionActionLoading} onClick={() => restoreVersion(version)}>
                          <History className="mr-1.5 h-3.5 w-3.5" />{isEnglish ? 'Restore' : 'Ripristina'}
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* New Document Modal */}
        {documentToOpen && <DocumentOpenModal document={documentToOpen.document} onEdit={documentToOpen.onEdit} editLabel={documentToOpen.editLabel} onClose={() => setDocumentToOpen(null)} isEnglish={isEnglish} />}
        {showNewModal && newDocumentModal}

        {/* Publish Modal */}
        {showPublishModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="bg-white rounded-lg p-6 w-full max-w-md mx-4 shadow-xl">
            <h3 className="text-lg font-semibold mb-4">{isEnglish ? 'Publish ' : 'Pubblica '}{mode === 'slides' ? (isEnglish ? 'Presentation' : 'Presentazione') : mode === 'sheet' ? (isEnglish ? 'Tables' : 'Tabelle') : mode === 'canvas' ? (isEnglish ? 'Board' : 'Lavagna') : (isEnglish ? 'Document' : 'Documento')}</h3>
            <p className="text-sm text-gray-600 mb-4">
              {isEnglish ? 'Save this content as an assignment or material for a class.' : 'Salva questo contenuto come compito/materiale per una classe.'}
            </p>
            <div className="mb-4">
              <PublishSessionPicker value={selectedSessionId} onChange={setSelectedSessionId} />
            </div>
            <div className="mb-4">
              <label className="block text-sm font-medium mb-2">{isEnglish ? 'Mode:' : 'Modalità:'}</label>
              <div className="flex gap-2">
                <button
                  onClick={() => setPublishMode('published')}
                  className={`text-xs px-3 py-1.5 rounded-full border ${publishMode === 'published' ? 'bg-violet-100 text-violet-700 border-violet-200 font-semibold' : 'text-slate-600 border-slate-200 hover:bg-slate-50'}`}
                >
                  {isEnglish ? 'Publish now' : 'Pubblica ora'}
                </button>
                <button
                  onClick={() => setPublishMode('draft')}
                  className={`text-xs px-3 py-1.5 rounded-full border ${publishMode === 'draft' ? 'bg-violet-100 text-violet-700 border-violet-200 font-semibold' : 'text-slate-600 border-slate-200 hover:bg-slate-50'}`}
                >
                  {isEnglish ? 'Hidden from students' : 'Nascosto agli studenti'}
                </button>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setShowPublishModal(false)}>{isEnglish ? 'Cancel' : 'Annulla'}</Button>
              <Button onClick={handlePublish} disabled={!selectedSessionId}>
                {publishMode === 'published'
                  ? (isEnglish ? 'Publish now' : 'Pubblica ora')
                  : (isEnglish ? 'Save in session' : 'Salva nella sessione')}
              </Button>
            </div>
          </div>
        </div>
        )}
      </div>
    </>
  )
}
