import { useState, useEffect, useRef, useCallback, type ReactNode } from 'react'
import { PYTHON_EXERCISE_TEMPLATE } from '@/lib/pythonExercise'
import { JS_EXERCISE_TEMPLATE, JS_WEB_EXERCISE_TEMPLATE } from '@/lib/jsExercise'
import { CHECK_TEMPLATES, type CheckKind } from '@/lib/checkExercise'
import { DOC_MAP_TEMPLATE } from '@/components/documents/DocMapNode'
import { ColorPicker } from '@/components/ui/ColorPicker'
import {
  Bold, Italic, Underline, Strikethrough,
  AlignLeft, AlignCenter, AlignRight, AlignJustify,
  List, ListOrdered, Undo, Redo, Image as ImageIcon, Link as LinkIcon,
  Pilcrow, Type, Plus, Minus, Video, ZoomIn, ZoomOut, Sparkles, Rows3,
  Square, Circle, RotateCw, Magnet, Grid3x3, Layers, LayoutTemplate, Paintbrush, ListTree, Eraser, Highlighter, Palette, Settings2,
  AlignStartVertical, AlignCenterVertical, AlignEndVertical, AlignStartHorizontal, AlignCenterHorizontal, AlignEndHorizontal,
  Columns3, Group, Ungroup, Shapes, Sigma, Code2, Info, Lightbulb, AlertTriangle, BookMarked, StickyNote, PencilLine, ListChecks, ChevronDown, Map as MapIcon
} from '@/components/icons'
import { Button } from './ui/button'
import { useEditorState, type Editor } from '@tiptap/react'
import { Select } from '@/design'
import { SlideBlock, SlideBlockType, SlideSnapOptions, type ShapeSlideBlock, type TextSlideBlock } from './SlideEditor'
import { AIImageGeneratorModal } from './AIImageGeneratorModal'
import { DocumentTableMenu } from '@/components/documents/DocumentTableMenu'
import { useFormatPainter } from '@/hooks/useFormatPainter'
import { CompositionOptions } from '@/components/documents/CompositionMenu'
import { MenuDivider, MenuIconRow, MenuLabel, MenuRow, ToolbarSection } from '@/components/documents/ToolbarSectionMenu'
import { Switch } from '@/components/ui/switch'
import { DEFAULT_LINE_SPACING, LINE_SPACING_OPTIONS, documentRow } from '@/lib/documentPage'
import { applyFormatOperations, clearFormatting, STRUCTURE_CLEANUP } from '@/lib/documentFormatOps'
import { useToast } from '@/components/ui/use-toast'
import {
  DEFAULT_DOC_FONT_PT, DOC_FONTS as FONTS, DOC_FONT_SIZES as FONT_SIZES, fontSizeToPoints, primaryFontFamily, setFontSize, stepFontSize,
} from '@/lib/documentTextFormat'
import { tl } from '@/i18n/tl'
import { MathEditorDialog } from '@/components/chat/MathEditorDialog'
import { CLIP_SHAPE_LABELS, IMAGE_MASKS, SHAPE_KINDS, type ArrangeOp } from '@/lib/slideShapes'

interface UnifiedToolbarProps {
  mode: 'document' | 'slides'
  allowAI?: boolean
  onInsertImage?: () => void
  /** Slide-deck history (document mode uses the editor's own). */
  slideHistory?: { undo: () => void; redo: () => void; canUndo: boolean; canRedo: boolean }
  // Document Mode Props
  editor?: Editor | null
  // Slide Mode Props
  scale?: number
  setScale?: (s: number) => void
  onAddSlideBlock?: (type: SlideBlockType) => void
  onAddSlideImage?: (imageUrl: string) => void
  selectedBlock?: SlideBlock
  /** How many slide objects are selected (multi-selection applies styles to all of them). */
  selectionCount?: number
  /** Every selected slide object: mixed selections show shape and text controls together. */
  selectedBlocks?: SlideBlock[]
  /** Colours already used in the deck, offered first by the colour picker. */
  documentColors?: string[]
  onUpdateBlockStyle?: (key: string, value: any) => void
  /** The focused slide text block's TipTap instance, if any (see SlideEditor's onActiveTextEditorChange).
   * When it has a non-collapsed selection, formatting buttons apply to that range instead of the whole block. */
  activeBlockEditor?: Editor | null
  onOpenAIAssist?: (position: { x: number; y: number }) => void
  onAIAssistAnchorChange?: (position: { x: number; y: number }) => void
  showRuledLines?: boolean
  onToggleRuledLines?: () => void
  /** Document line spacing (baseline grid row = 16 px × value) and its setter. */
  lineSpacing?: number
  onLineSpacingChange?: (value: number) => void
  snapOptions?: SlideSnapOptions
  onChangeSnapOptions?: (options: SlideSnapOptions) => void
  layersPanelOpen?: boolean
  onToggleLayersPanel?: () => void
  /** Slides: per-slide layout editor panel. */
  layoutPanelOpen?: boolean
  onToggleLayoutPanel?: () => void
  /** Slides: actions pinned to the right end of the bar, before «Layout» (the assistant toggle), above their panels. */
  trailing?: ReactNode
  /** Slide look editor (background, fonts, sizes, colours, saved styles). */
  onOpenSlideStyle?: () => void
  /** Slides «Disponi»: align/distribute the selection, group/ungroup it. */
  onArrangeBlocks?: (op: ArrangeOp) => void
  onGroupBlocks?: () => void
  onUngroupBlocks?: () => void
}

const CALLOUT_MENU = [
  { kind: 'info', label: tl("Nota"), icon: Info },
  { kind: 'tip', label: tl("Suggerimento"), icon: Lightbulb },
  { kind: 'warning', label: tl("Attenzione"), icon: AlertTriangle },
  { kind: 'definition', label: tl("Definizione"), icon: BookMarked },
  { kind: 'example', label: tl("Esempio"), icon: StickyNote },
  { kind: 'exercise', label: tl("Esercizio"), icon: PencilLine },
] as const

export function UnifiedToolbar({
  slideHistory,
  mode,
  allowAI = true,
  onInsertImage,
  editor: editorProp,
  scale = 1,
  setScale,
  onAddSlideBlock,
  onAddSlideImage,
  selectedBlock,
  selectionCount = 1,
  selectedBlocks,
  documentColors = [],
  onUpdateBlockStyle,
  activeBlockEditor,
  onOpenAIAssist,
  onAIAssistAnchorChange,
  showRuledLines = false,
  onToggleRuledLines,
  lineSpacing = DEFAULT_LINE_SPACING,
  onLineSpacingChange,
  snapOptions,
  onChangeSnapOptions,
  layersPanelOpen = false,
  onToggleLayersPanel,
  layoutPanelOpen = false,
  onToggleLayoutPanel,
  trailing,
  onOpenSlideStyle,
  onArrangeBlocks,
  onGroupBlocks,
  onUngroupBlocks,
}: UnifiedToolbarProps) {
  // The page may hand us an editor TipTap has just destroyed (it is rebuilt when a workbook's extensions load):
  // its schema is null then, so treat it as «no editor» until the new one arrives.
  const editor = editorProp && !editorProp.isDestroyed ? editorProp : null
  const [showImageModal, setShowImageModal] = useState(false)
  const [showMathDialog, setShowMathDialog] = useState(false)
  const formatPainter = useFormatPainter(mode === 'document' ? editor : null)
  const { toast } = useToast()
  const aiAssistButtonRef = useRef<HTMLButtonElement | null>(null)
  const toolbarRef = useRef<HTMLDivElement | null>(null)
  // Each group of controls is a darker well (platform control standard, 2026-12-01); the selected tool is the lighter `ds-selected` item.
  const docGroupClass = 'ds-toolbar-well flex shrink-0 items-center gap-0.5 rounded-full p-1'
  const groupClass = `${docGroupClass} mr-1.5`

  const handleImageGenerated = (imageUrl: string) => {
    if (mode === 'document' && editor) {
      editor.chain().focus().setImage({ src: imageUrl }).run()
    } else if (mode === 'slides' && onAddSlideImage) {
      onAddSlideImage(imageUrl)
    }
    setShowImageModal(false)
  }

  const cleanUpStructure = () => {
    if (!editor) return
    const { from, to, empty } = editor.state.selection
    const { lines, changed } = applyFormatOperations(editor, STRUCTURE_CLEANUP, empty ? null : { from, to })
    toast({
      title: changed ? tl("Struttura riordinata") : tl("Nessuna modifica necessaria"),
      description: changed ? tl("{0}. Puoi annullare con Ctrl+Z.", lines.join(' · ')) : tl("Non ho trovato righe vuote usate come spazio né titoli da riconoscere."),
    })
  }

  const setLink = () => {
    if (mode === 'document' && editor) {
      const previousUrl = editor.getAttributes('link').href
      const url = window.prompt('URL Link:', previousUrl)
      if (url === null) return
      if (url === '') {
        editor.chain().focus().extendMarkRange('link').unsetLink().run()
        return
      }
      editor.chain().focus().extendMarkRange('link').setLink({ href: url }).run()
    }
  }

  useEffect(() => {
    if (mode !== 'document' || !onAIAssistAnchorChange) return

    const emitAnchor = () => {
      if (!aiAssistButtonRef.current) return
      const rect = aiAssistButtonRef.current.getBoundingClientRect()
      onAIAssistAnchorChange({
        x: rect.left + rect.width - 320,
        y: rect.bottom + 8
      })
    }

    emitAnchor()
    window.addEventListener('resize', emitAnchor)
    return () => window.removeEventListener('resize', emitAnchor)
  }, [mode, onAIAssistAnchorChange])

  const documentState = useEditorState({
    editor: mode === 'document' ? editor ?? null : null,
    selector: ({ editor }) => {
      if (!editor) return null
      const { doc, selection } = editor.state
      const { from, to, empty } = selection
      return {
        from,
        to,
        hasTextSelection: !empty && Boolean(doc.textBetween(from, to, ' ').trim()),
        textStyle: editor.getAttributes('textStyle'),
        bold: editor.isActive('bold'),
        italic: editor.isActive('italic'),
        underline: editor.isActive('underline'),
        strike: editor.isActive('strike'),
        highlight: editor.isActive('importedHighlight'),
        canUndo: editor.can().undo(),
        canRedo: editor.can().redo(),
      }
    },
  })
  const hasTextSelection = documentState?.hasTextSelection ?? false

  const selectionList = selectedBlocks && selectedBlocks.length > 0 ? selectedBlocks : selectedBlock ? [selectedBlock] : []
  const isShape = (block: SlideBlock): block is ShapeSlideBlock => block.type === 'rectangle' || block.type === 'ellipse' || block.type === 'line'
  const isText = (block: SlideBlock): block is TextSlideBlock => block.type === 'text'
  // The primary (last clicked) block wins when it has the right type, so its values are displayed.
  const shapeBlock = selectedBlock && isShape(selectedBlock) ? selectedBlock : selectionList.find(isShape)
  const rectBlock = [selectedBlock, ...selectionList].find((block): block is ShapeSlideBlock => Boolean(block && block.type === 'rectangle'))
  const textBlock = selectedBlock && isText(selectedBlock) ? selectedBlock : selectionList.find(isText)

  // Same pattern as the document-mode selection tracking above, but for whichever slide text
  // block is currently focused — drives whether formatting buttons target the highlighted
  // range (hasBlockRangeSelection) or fall back to the whole-block style (onUpdateBlockStyle).
  const [hasBlockRangeSelection, setHasBlockRangeSelection] = useState(false)
  useEffect(() => {
    if (mode !== 'slides' || !activeBlockEditor) {
      setHasBlockRangeSelection(false)
      return
    }
    const updateSelectionState = () => {
      const { from, to } = activeBlockEditor.state.selection
      setHasBlockRangeSelection(from !== to && activeBlockEditor.state.doc.textBetween(from, to, ' ').trim().length > 0)
    }
    updateSelectionState()
    activeBlockEditor.on('selectionUpdate', updateSelectionState)
    return () => {
      activeBlockEditor.off('selectionUpdate', updateSelectionState)
    }
  }, [activeBlockEditor, mode])

  const caretBlock = mode === 'document' && editor ? editor.state.selection.$from.parent : null
  const headingLevel = caretBlock?.type.name === 'heading' ? Number(caretBlock.attrs.level) : 0
  const paragraphStyle = headingLevel >= 1 && headingLevel <= 3 ? String(headingLevel) : 'p'
  const activeFontSizeAttr = documentState?.textStyle.fontSize
  const activeFontSize = activeFontSizeAttr ? fontSizeToPoints(activeFontSizeAttr) : [DEFAULT_DOC_FONT_PT, 20, 16, 14][headingLevel] ?? DEFAULT_DOC_FONT_PT
  const fontSizeOptions = FONT_SIZES.includes(activeFontSize) ? FONT_SIZES : [...FONT_SIZES, activeFontSize].sort((a, b) => a - b)
  const activeFontFamily = primaryFontFamily(documentState?.textStyle.fontFamily) || 'Arial'
  const fontOptions = FONTS.includes(activeFontFamily) ? FONTS : [activeFontFamily, ...FONTS]

  const [openSection, setOpenSection] = useState<string | null>(null)
  const [showExerciseKinds, setShowExerciseKinds] = useState(false)
  const toggleSection = (id: string) => setOpenSection((current) => (current === id ? null : id))
  const closeSection = useCallback(() => setOpenSection(null), [])
  const docRow = documentRow({ lineSpacing })
  /** Space of the caret paragraph in whole rows (the sheet rounds any space up to the grid). */
  const spaceRows = (value: unknown, fallback: number) => {
    const px = Number.parseFloat(String(value ?? ''))
    return Number.isFinite(px) ? Math.ceil(px / docRow - 0.01) : fallback
  }
  const setParagraphSpacing = (key: 'spaceBefore' | 'spaceAfter', value: string | null) => {
    if (!editor) return
    const { from, to } = editor.state.selection
    const tr = editor.state.tr
    editor.state.doc.nodesBetween(from, to, (node, pos) => {
      if (node.type.name === 'paragraph' || node.type.name === 'heading') {
        tr.setNodeMarkup(pos, undefined, { ...node.attrs, [key]: value })
        return false
      }
      return true
    })
    if (tr.docChanged) editor.view.dispatch(tr)
    editor.view.focus()
  }

  return (
    <div
      ref={toolbarRef}
      className={`relative z-10 flex items-center bg-[var(--ds-surface-raised)] shadow-[var(--ds-shadow-1)] ${
        mode === 'document' ? 'flex-wrap gap-x-2 gap-y-1.5 px-2 py-1.5 sm:px-3' : 'h-12 gap-1 overflow-x-auto px-4 py-1.5'
      }`}
      onMouseDown={(e) => {
        // Prevent editor from losing focus when clicking any toolbar button.
        // select/input/textarea elements are excluded so their native behaviour is preserved.
        const tag = (e.target as HTMLElement).tagName
        if (tag !== 'SELECT' && tag !== 'INPUT' && tag !== 'TEXTAREA') e.preventDefault()
      }}
    >
      
      {/* History Group */}
      {(mode === 'document' || slideHistory) && <div className={mode === 'document' ? docGroupClass : groupClass}>
        <Button size="icon" variant="ghost" className="h-8 w-8"
          title={tl("Annulla (Ctrl+Z)")}
          onClick={() => mode === 'document' ? editor?.chain().focus().undo().run() : slideHistory?.undo()}
          disabled={mode === 'document' ? !documentState?.canUndo : !slideHistory?.canUndo}
        >
          <Undo className="h-4 w-4" />
        </Button>
        <Button size="icon" variant="ghost" className="h-8 w-8"
          title={tl("Ripeti (Ctrl+Shift+Z)")}
          onClick={() => mode === 'document' ? editor?.chain().focus().redo().run() : slideHistory?.redo()}
          disabled={mode === 'document' ? !documentState?.canRedo : !slideHistory?.canRedo}
        >
          <Redo className="h-4 w-4" />
        </Button>
      </div>}

      {mode === 'document' && editor && documentState && (
        <>
          <div className="w-32 max-w-full">
            <Select className="h-[var(--button-height-default)] pr-8 text-xs" value={paragraphStyle}
              aria-label={tl("Stile del paragrafo")}
              onChange={(event) => {
                const value = event.target.value
                if (value === 'p') editor.chain().focus().setParagraph().run()
                else editor.chain().focus().setHeading({ level: Number(value) as 1 | 2 | 3 }).run()
              }}>
              <option value="p">{tl("Testo normale")}</option>
              <option value="1">{tl("Titolo 1")}</option>
              <option value="2">{tl("Titolo 2")}</option>
              <option value="3">{tl("Titolo 3")}</option>
            </Select>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <div className="w-32 sm:w-36">
              <Select className="h-[var(--button-height-default)] truncate pr-8 text-xs" value={activeFontFamily}
                aria-label={tl("Carattere")} onChange={(event) => editor.chain().focus().setFontFamily(event.target.value).run()}>
                {fontOptions.map((font) => <option key={font} value={font} style={{ fontFamily: font }}>{font}</option>)}
              </Select>
            </div>
            <div className="w-[4.75rem]">
              <Select className="h-[var(--button-height-default)] pr-7 text-xs" value={activeFontSize}
                aria-label={tl("Dimensione font")} onChange={(event) => setFontSize(editor, Number(event.target.value))}>
                {fontSizeOptions.map((size) => <option key={size} value={size}>{size} pt</option>)}
              </Select>
            </div>
          </div>
          <div role="group" aria-label={tl("Formattazione del testo")} className={docGroupClass}>
            {[
              { icon: Bold, label: tl("Grassetto (Ctrl+B)"), active: documentState.bold, onClick: () => editor.chain().focus().toggleBold().run() },
              { icon: Italic, label: tl("Corsivo (Ctrl+I)"), active: documentState.italic, onClick: () => editor.chain().focus().toggleItalic().run() },
              { icon: Underline, label: tl("Sottolineato (Ctrl+U)"), active: documentState.underline, onClick: () => editor.chain().focus().toggleUnderline().run() },
              { icon: Strikethrough, label: tl("Barrato"), active: documentState.strike, onClick: () => editor.chain().focus().toggleStrike().run() },
            ].map(({ icon: Icon, label, active, onClick }) => (
              <Button key={label} density="icon" surface="ghost" title={label} aria-label={label} aria-pressed={active}
                className={active ? 'ds-selected' : undefined} onClick={onClick}>
                <Icon className="h-4 w-4" />
              </Button>
            ))}
            <ColorPicker toolbar glyph="A" value={documentState.textStyle.color || '#000000'} title={tl("Colore testo")}
              onChange={(color) => editor.chain().focus().setColor(color).run()} />
            <Button density="icon" surface="ghost" title={tl("Evidenzia")} aria-label={tl("Evidenzia")} aria-pressed={documentState.highlight}
              className={documentState.highlight ? 'ds-selected' : undefined}
              onClick={() => documentState.highlight ? editor.chain().focus().unsetMark('importedHighlight').run() : editor.chain().focus().setMark('importedHighlight', { color: '#fef08a' }).run()}>
              <Highlighter className="h-4 w-4" />
            </Button>
          </div>
          <div className={`${docGroupClass} max-w-full flex-wrap`}>
            <ToolbarSection label={tl("Paragrafo")} icon={Pilcrow} open={openSection === 'paragraph'} onToggle={() => toggleSection('paragraph')} onClose={closeSection}>
              <MenuLabel>{tl("Allineamento")}</MenuLabel>
              <MenuIconRow items={[
                { icon: AlignLeft, label: tl("A sinistra"), active: editor.isActive({ textAlign: 'left' }), onClick: () => editor.chain().focus().setTextAlign('left').run() },
                { icon: AlignCenter, label: tl("Al centro"), active: editor.isActive({ textAlign: 'center' }), onClick: () => editor.chain().focus().setTextAlign('center').run() },
                { icon: AlignRight, label: tl("A destra"), active: editor.isActive({ textAlign: 'right' }), onClick: () => editor.chain().focus().setTextAlign('right').run() },
                { icon: AlignJustify, label: tl("Giustificato"), active: editor.isActive({ textAlign: 'justify' }), onClick: () => editor.chain().focus().setTextAlign('justify').run() },
              ]} />
              <MenuLabel>{tl("Elenchi")}</MenuLabel>
              <MenuRow icon={List} label={tl("Elenco puntato")} hint={tl("«- » o Tab a inizio riga")} active={editor.isActive('bulletList')} onClick={() => editor.chain().focus().toggleBulletList().run()} />
              <MenuRow icon={ListOrdered} label={tl("Elenco numerato")} hint={tl("«1. » a inizio riga")} active={editor.isActive('orderedList')} onClick={() => editor.chain().focus().toggleOrderedList().run()} />
              <MenuLabel>{tl("Spazio prima del paragrafo")}</MenuLabel>
              <div className="flex gap-1 px-1.5 pb-1">
                {[0, 1, 2].map((rows) => (
                  <button key={rows} type="button" onClick={() => setParagraphSpacing('spaceBefore', rows === 0 ? null : `${rows * docRow}px`)}
                    className={`h-9 flex-1 rounded-[var(--control-radius)] text-xs font-semibold transition-colors ${spaceRows(caretBlock?.attrs.spaceBefore, 0) === rows ? 'ds-selected' : 'text-[var(--text-primary)] hover:bg-[var(--ds-control-hover)]'}`}>
                    {rows === 0 ? tl("Nessuno") : rows === 1 ? tl("1 riga") : tl("{0} righe", rows)}
                  </button>
                ))}
              </div>
              <MenuLabel>{tl("Spazio dopo il paragrafo")}</MenuLabel>
              <div className="flex gap-1 px-1.5 pb-1">
                {[0, 1, 2].map((rows) => (
                  <button key={rows} type="button" onClick={() => setParagraphSpacing('spaceAfter', rows === 1 ? null : `${rows * docRow}px`)}
                    className={`h-9 flex-1 rounded-[var(--control-radius)] text-xs font-semibold transition-colors ${spaceRows(caretBlock?.attrs.spaceAfter, 1) === rows ? 'ds-selected' : 'text-[var(--text-primary)] hover:bg-[var(--ds-control-hover)]'}`}>
                    {rows === 0 ? tl("Nessuno") : rows === 1 ? tl("1 riga") : tl("{0} righe", rows)}
                  </button>
                ))}
              </div>
            </ToolbarSection>

            <ToolbarSection tourId="document-insert" label={tl("Inserisci")} icon={Plus} open={openSection === 'insert'} onToggle={() => toggleSection('insert')} onClose={closeSection} width={300}>
              <MenuRow icon={LinkIcon} label={tl("Collegamento")} hint="Ctrl+K" active={editor.isActive('link')} onClick={() => { closeSection(); setLink() }} />
              <MenuRow icon={ImageIcon} label={tl("Immagine")} onClick={() => { closeSection(); if (onInsertImage) onInsertImage(); else setShowImageModal(true) }} />
              <DocumentTableMenu editor={editor} inline onDone={closeSection} />
              {(editor.schema.nodes.blockMath || editor.schema.nodes.codeBlock) && <MenuDivider />}
              {editor.schema.nodes.blockMath && (
                <MenuRow icon={Sigma} label={tl("Formula")} hint={tl("LaTeX, nel testo o su una riga")} onClick={() => { closeSection(); setShowMathDialog(true) }} />
              )}
              {editor.schema.nodes.codeBlock && (
                <MenuRow icon={Code2} label={tl("Blocco di codice")} hint="```" active={editor.isActive('codeBlock')} onClick={() => { closeSection(); editor.chain().focus().toggleCodeBlock().run() }} />
              )}
              {editor.schema.nodes.checkExercise && <>
                {/* One row; the kinds open under it, so the menu stays short. */}
                <MenuRow icon={ListChecks} label={tl("Esercizio verificato")} hint={tl("Si corregge da solo in pagina")} onClick={() => setShowExerciseKinds(value => !value)}
                  trailing={<ChevronDown className={`h-4 w-4 shrink-0 opacity-60 transition-transform ${showExerciseKinds ? 'rotate-180' : ''}`} />} />
                {showExerciseKinds && <div className="pl-4">
                  {(Object.keys(CHECK_TEMPLATES) as CheckKind[]).map(kind => (
                    <MenuRow key={kind} label={tl(CHECK_TEMPLATES[kind].label)} onClick={() => {
                      closeSection()
                      editor.chain().focus().insertContent(CHECK_TEMPLATES[kind].html).run()
                    }} />
                  ))}
                  {editor.schema.nodes.pythonExercise && (
                    <MenuRow label={tl("Python")} onClick={() => {
                      closeSection()
                      const count = editor.getHTML().split('data-type="python-exercise"').length
                      editor.chain().focus().insertContent(PYTHON_EXERCISE_TEMPLATE(count)).run()
                    }} />
                  )}
                  {editor.schema.nodes.pythonExercise && (
                    <MenuRow label={tl("JavaScript · console")} onClick={() => {
                      closeSection()
                      const count = editor.getHTML().split('data-type="python-exercise"').length
                      editor.chain().focus().insertContent(JS_EXERCISE_TEMPLATE(count)).run()
                    }} />
                  )}
                  {editor.schema.nodes.pythonExercise && (
                    <MenuRow label={tl("JavaScript · pagina web")} onClick={() => {
                      closeSection()
                      const count = editor.getHTML().split('data-type="python-exercise"').length
                      editor.chain().focus().insertContent(JS_WEB_EXERCISE_TEMPLATE(count)).run()
                    }} />
                  )}
                </div>}
              </>}
              {editor.schema.nodes.docMap && (
                <MenuRow icon={MapIcon} label={tl("Mappa")} hint={tl("Regioni, paesi, città e percorsi")} onClick={() => { closeSection(); editor.chain().focus().insertContent(DOC_MAP_TEMPLATE).run() }} />
              )}
              {editor.schema.nodes.callout && <>
                <MenuLabel>{tl("Box colorato")}</MenuLabel>
                {CALLOUT_MENU.map(({ kind, label, icon }) => (
                  <MenuRow key={kind} icon={icon} label={label} onClick={() => { closeSection(); editor.chain().focus().wrapIn('callout', { kind }).run() }} />
                ))}
              </>}
            </ToolbarSection>

            <ToolbarSection label={tl("Foglio")} icon={Rows3} open={openSection === 'sheet'} onToggle={() => toggleSection('sheet')} onClose={closeSection}>
              <MenuLabel>{tl("Interlinea del documento")}</MenuLabel>
              {LINE_SPACING_OPTIONS.map((value) => (
                <MenuRow key={value} label={value.toLocaleString('it-IT')} hint={tl("Riga di {0} px", documentRow({ lineSpacing: value }))}
                  active={Math.abs(lineSpacing - value) < 0.001} disabled={!onLineSpacingChange}
                  onClick={() => onLineSpacingChange?.(value)} />
              ))}
              <MenuDivider />
              <label className="flex min-h-9 cursor-pointer items-center justify-between gap-3 rounded-[var(--control-radius)] px-3 py-1.5 text-sm text-[var(--text-primary)] hover:bg-[var(--ds-control-hover)]">
                <span className="flex items-center gap-2.5"><Rows3 className="h-4 w-4 opacity-80" />{tl("Mostra le righe del foglio")}</span>
                <Switch checked={showRuledLines} onCheckedChange={() => onToggleRuledLines?.()} />
              </label>
            </ToolbarSection>

            <ToolbarSection label={tl("Strumenti")} icon={Settings2} open={openSection === 'tools'} onToggle={() => toggleSection('tools')} onClose={closeSection} width={320}>
              <MenuRow icon={Eraser} label={tl("Cancella formattazione")} hint="Ctrl+\" onClick={() => { clearFormatting(editor); closeSection() }} />
              <MenuRow icon={Minus} label={tl("Riduci font")} onClick={() => stepFontSize(editor, -1)} />
              <MenuRow icon={Plus} label={tl("Aumenta font")} onClick={() => stepFontSize(editor, 1)} />
              <MenuDivider />
              <MenuRow icon={Paintbrush} label={tl("Copia formattazione")} hint={formatPainter.armed ? tl("Seleziona il testo di destinazione (Esc per annullare)") : tl("Copia lo stile del testo o paragrafo corrente")}
                active={formatPainter.armed} onClick={() => { formatPainter.copy(); closeSection() }} />
              <MenuRow icon={ListTree} label={tl("Riordina struttura")} hint={tl("Righe vuote → spaziatura, riconosce capitoli e titoli")} onClick={() => { cleanUpStructure(); closeSection() }} />
              <MenuLabel>{tl("Composizione automatica")}</MenuLabel>
              <CompositionOptions />
            </ToolbarSection>
          </div>

          {allowAI && <Button
            ref={aiAssistButtonRef}
            density="icon"
            tone="warning"
            surface={hasTextSelection ? 'soft' : 'ghost'}
            disabled={!hasTextSelection}
            className={`h-8 w-8 transition ${hasTextSelection ? 'scale-105 shadow-[var(--selection-shadow)]' : ''}`}
            onClick={(e) => {
              if (!onOpenAIAssist) return
              const rect = (e.currentTarget as HTMLButtonElement).getBoundingClientRect()
              onOpenAIAssist({
                x: rect.left + rect.width - 320,
                y: rect.bottom + 8
              })
            }}
            title={hasTextSelection ? tl("Espandi o trasforma il testo selezionato con AI") : tl("Seleziona del testo per attivare l’assistente AI")}
          >
            <Sparkles className="h-4 w-4" />
          </Button>}
        </>
      )}

      {/* SLIDE MODE TOOLBAR */}
      {mode === 'slides' && (
        <>
          {/* Zoom Group */}
          <div className="flex items-center gap-0.5 border-r pr-2 mr-1 border-slate-300">
            <Button size="icon" variant="ghost" className="h-8 w-8" onClick={() => setScale?.(Math.max(0.2, scale - 0.1))}>
              <ZoomOut className="h-4 w-4" />
            </Button>
            <span className="text-xs w-10 text-center">{Math.round(scale * 100)}%</span>
            <Button size="icon" variant="ghost" className="h-8 w-8" onClick={() => setScale?.(Math.min(3, scale + 0.1))}>
              <ZoomIn className="h-4 w-4" />
            </Button>
          </div>

          {/* Snap Group */}
          {snapOptions && onChangeSnapOptions && (
            <div className="flex items-center gap-0.5 border-r pr-2 mr-1 border-slate-300">
              <Button
                size="icon" variant="ghost" className={`h-8 w-8 ${snapOptions.gridEnabled ? 'ds-selected' : ''}`}
                title={tl("Snap alla griglia")}
                onClick={() => onChangeSnapOptions({ ...snapOptions, gridEnabled: !snapOptions.gridEnabled })}
              >
                <Grid3x3 className="h-4 w-4" />
              </Button>
              <Button
                size="icon" variant="ghost" className={`h-8 w-8 ${snapOptions.guidesEnabled ? 'ds-selected' : ''}`}
                title={tl("Guide intelligenti (allineamento)")}
                onClick={() => onChangeSnapOptions({ ...snapOptions, guidesEnabled: !snapOptions.guidesEnabled })}
              >
                <Magnet className="h-4 w-4" />
              </Button>
            </div>
          )}

          {/* Layers panel toggle */}
          {onToggleLayersPanel && (
            <div className="flex items-center gap-0.5 border-r pr-2 mr-1 border-slate-300">
              <Button
                size="icon" variant="ghost" className={`h-8 w-8 ${layersPanelOpen ? 'ds-selected' : ''}`}
                title={tl("Livelli")}
                onClick={onToggleLayersPanel}
              >
                <Layers className="h-4 w-4" />
              </Button>
              {onOpenSlideStyle && (
                <Button size="icon" variant="ghost" className="h-8 w-8" title={tl("Stile delle slide: sfondo, caratteri, colori")} aria-label={tl("Stile delle slide")} onClick={onOpenSlideStyle}>
                  <Palette className="h-4 w-4" />
                </Button>
              )}
            </div>
          )}

          {/* Insert Group */}
          <div className="flex items-center gap-0.5 border-r pr-2 mr-1 border-slate-300">
            <Button variant="ghost" size="icon" onClick={() => onAddSlideBlock?.('text')} className="h-8 w-8 rounded-lg" title={tl("Testo")}>
              <Type className="h-4 w-4" />
            </Button>
            <Button variant="ghost" size="icon" onClick={() => onInsertImage ? onInsertImage() : setShowImageModal(true)} className="h-8 w-8 rounded-lg" title={tl("Immagine")}>
              <ImageIcon className="h-4 w-4" />
            </Button>
            <Button variant="ghost" size="icon" onClick={() => onAddSlideBlock?.('video')} className="h-8 w-8 rounded-lg" title={tl("Video da link")}>
              <Video className="h-4 w-4" />
            </Button>
            <Button variant="ghost" size="icon" onClick={() => onAddSlideBlock?.('rectangle')} className="h-8 w-8 rounded-lg" title={tl("Rettangolo")}>
              <Square className="h-4 w-4" />
            </Button>
            <Button variant="ghost" size="icon" onClick={() => onAddSlideBlock?.('ellipse')} className="h-8 w-8 rounded-lg" title={tl("Ellisse")}>
              <Circle className="h-4 w-4" />
            </Button>
            <Button variant="ghost" size="icon" onClick={() => onAddSlideBlock?.('line')} className="h-8 w-8 rounded-lg" title={tl("Linea")}>
              <Minus className="h-4 w-4" />
            </Button>
          </div>

          {/* Arrange: align / distribute / group / masks */}
          {selectedBlock && (onArrangeBlocks || onUpdateBlockStyle) && (() => {
            const imageBlock = selectionList.find(block => block.type === 'image')
            const maskTarget = imageBlock ?? rectBlock
            const masks = imageBlock ? IMAGE_MASKS : SHAPE_KINDS
            const currentMask = (maskTarget?.style as { clipShape?: string } | undefined)?.clipShape
            const grouped = selectionList.some(block => block.groupId)
            const arrange = (op: ArrangeOp) => { onArrangeBlocks?.(op) }
            return (
              <div className="flex items-center border-r pr-2 mr-1 border-slate-300">
                <ToolbarSection label={tl("Disponi")} icon={Shapes} open={openSection === 'arrange'} onToggle={() => toggleSection('arrange')} onClose={closeSection} width={260}>
                  {onArrangeBlocks && (
                    <>
                      <MenuLabel>{selectionCount > 1 ? tl("Allinea tra loro") : tl("Allinea alla slide")}</MenuLabel>
                      <MenuIconRow items={[
                        { icon: AlignStartVertical, label: tl("A sinistra"), onClick: () => arrange('left') },
                        { icon: AlignCenterVertical, label: tl("Al centro"), onClick: () => arrange('center') },
                        { icon: AlignEndVertical, label: tl("A destra"), onClick: () => arrange('right') },
                        { icon: AlignStartHorizontal, label: tl("In alto"), onClick: () => arrange('top') },
                        { icon: AlignCenterHorizontal, label: tl("Al centro in verticale"), onClick: () => arrange('middle') },
                        { icon: AlignEndHorizontal, label: tl("In basso"), onClick: () => arrange('bottom') },
                      ]} />
                      {selectionCount >= 3 && (
                        <>
                          <MenuRow icon={Columns3} label={tl("Distribuisci in orizzontale")} onClick={() => arrange('distribute-h')} />
                          <MenuRow icon={Rows3} label={tl("Distribuisci in verticale")} onClick={() => arrange('distribute-v')} />
                        </>
                      )}
                    </>
                  )}
                  {(onGroupBlocks || onUngroupBlocks) && (
                    <>
                      <MenuDivider />
                      {onGroupBlocks && <MenuRow icon={Group} label={tl("Raggruppa")} hint={tl("Si spostano e si selezionano insieme")} disabled={selectionCount < 2} onClick={() => { onGroupBlocks(); closeSection() }} />}
                      {onUngroupBlocks && <MenuRow icon={Ungroup} label={tl("Separa il gruppo")} disabled={!grouped} onClick={() => { onUngroupBlocks(); closeSection() }} />}
                    </>
                  )}
                  {maskTarget && onUpdateBlockStyle && (
                    <>
                      <MenuDivider />
                      <MenuLabel>{imageBlock ? tl("Maschera dell'immagine") : tl("Forma")}</MenuLabel>
                      <div className="px-1.5 pb-1.5">
                        <Select density="compact" aria-label={imageBlock ? tl("Maschera dell'immagine") : tl("Forma")}
                          value={currentMask && (masks as string[]).includes(currentMask) ? currentMask : ''}
                          onChange={(event) => onUpdateBlockStyle('clipShape', event.target.value || undefined)}>
                          <option value="">{imageBlock ? tl("Nessuna") : tl("Rettangolo")}</option>
                          {masks.map(shape => <option key={shape} value={shape}>{CLIP_SHAPE_LABELS[shape]}</option>)}
                        </Select>
                      </div>
                    </>
                  )}
                </ToolbarSection>
              </div>
            )
          })()}

          {selectedBlock && selectionCount > 1 && (
            <span className="rounded-full bg-blue-50 px-2 py-1 text-[11px] font-semibold text-blue-700" title={tl("Le modifiche si applicano a tutti gli oggetti selezionati")}>
              {selectionCount} {tl("oggetti")}
            </span>
          )}

          {/* Contextual Properties (Shapes) — shown whenever the selection contains a shape */}
          {shapeBlock && onUpdateBlockStyle && (
            <div className="flex items-center gap-1 animate-in fade-in slide-in-from-top-1 duration-200">
              {shapeBlock.type !== 'line' && (
                <ColorPicker
                  value={shapeBlock.style?.fill || '#e5e5e5'}
                  onChange={(color) => onUpdateBlockStyle('fill', color)}
                  documentColors={documentColors}
                  allowTransparent
                  title={tl("Riempimento")}
                />
              )}
              <ColorPicker
                className="ml-1"
                value={shapeBlock.style?.stroke || '#262626'}
                onChange={(color) => onUpdateBlockStyle('stroke', color)}
                documentColors={documentColors}
                allowTransparent
                title={tl("Bordo")}
              />
              <div className="flex items-center border rounded h-8 px-1 ml-1" title={tl("Spessore bordo")}>
                <Button size="icon" variant="ghost" className="h-6 w-6" onClick={() => onUpdateBlockStyle('strokeWidth', Math.max(0, (shapeBlock.style?.strokeWidth ?? 2) - 1))}>
                  <Minus className="h-3 w-3" />
                </Button>
                <input
                  type="number"
                  className="h-6 w-8 text-xs border-0 text-center focus:ring-0 p-0"
                  value={shapeBlock.style?.strokeWidth ?? 2}
                  onChange={(e) => onUpdateBlockStyle('strokeWidth', parseInt(e.target.value) || 0)}
                />
                <Button size="icon" variant="ghost" className="h-6 w-6" onClick={() => onUpdateBlockStyle('strokeWidth', (shapeBlock.style?.strokeWidth ?? 2) + 1)}>
                  <Plus className="h-3 w-3" />
                </Button>
              </div>
              {rectBlock && (
                <div className="flex items-center border rounded h-8 px-1 ml-1" title={tl("Raggio angoli")}>
                  <Button size="icon" variant="ghost" className="h-6 w-6" onClick={() => onUpdateBlockStyle('cornerRadius', Math.max(0, (rectBlock.style?.cornerRadius ?? 0) - 4))}>
                    <Minus className="h-3 w-3" />
                  </Button>
                  <input
                    type="number"
                    className="h-6 w-8 text-xs border-0 text-center focus:ring-0 p-0"
                    value={rectBlock.style?.cornerRadius ?? 0}
                    onChange={(e) => onUpdateBlockStyle('cornerRadius', parseInt(e.target.value) || 0)}
                  />
                  <Button size="icon" variant="ghost" className="h-6 w-6" onClick={() => onUpdateBlockStyle('cornerRadius', (rectBlock.style?.cornerRadius ?? 0) + 4)}>
                    <Plus className="h-3 w-3" />
                  </Button>
                </div>
              )}
            </div>
          )}

          {/* Rotation (any block type) */}
          {selectedBlock && onUpdateBlockStyle && (
            <div className="flex items-center gap-1 border-l pl-2 ml-1 border-slate-300" title={tl("Rotazione (gradi)")}>
              <RotateCw className="h-3.5 w-3.5 text-slate-400" />
              <input
                type="number"
                className="h-8 w-14 text-xs border rounded px-1"
                value={Math.round(selectedBlock.rotation || 0)}
                onChange={(e) => onUpdateBlockStyle('rotation', parseInt(e.target.value) || 0)}
              />
            </div>
          )}

          {/* Contextual Properties (Text) */}
          {textBlock && onUpdateBlockStyle && (() => {
            const selectedBlock = textBlock
            // When there's a highlighted range in the focused block, format commands target
            // that range via TipTap; otherwise they fall back to the whole block's style
            // (today's behavior — the sane default before the user has typed/selected anything).
            const useRange = selectionCount <= 1 && hasBlockRangeSelection && !!activeBlockEditor
            const isBold = useRange ? activeBlockEditor!.isActive('bold') : selectedBlock.style?.fontWeight === 'bold'
            const isItalic = useRange ? activeBlockEditor!.isActive('italic') : selectedBlock.style?.fontStyle === 'italic'
            const isUnderline = useRange ? activeBlockEditor!.isActive('underline') : selectedBlock.style?.textDecoration === 'underline'
            const activeColor = useRange ? (activeBlockEditor!.getAttributes('textStyle').color || '#000000') : (selectedBlock.style?.color || '#000000')
            const activeFontFamily = useRange ? (activeBlockEditor!.getAttributes('textStyle').fontFamily || 'Arial') : (selectedBlock.style?.fontFamily || 'Arial')
            const rangeFontSizeAttr = useRange ? activeBlockEditor!.getAttributes('textStyle').fontSize : null
            const activeFontSize = rangeFontSizeAttr ? parseInt(String(rangeFontSizeAttr), 10) || 16 : (selectedBlock.style?.fontSize || 16)

            const applyFontFamily = (value: string) => {
              if (useRange) activeBlockEditor!.chain().focus().setFontFamily(value).run()
              else onUpdateBlockStyle('fontFamily', value)
            }
            const applyFontSize = (size: number) => {
              const next = Math.max(8, size)
              if (useRange) activeBlockEditor!.chain().focus().setMark('textStyle', { fontSize: `${next}px` }).run()
              else onUpdateBlockStyle('fontSize', next)
            }
            const toggleBold = () => useRange ? activeBlockEditor!.chain().focus().toggleBold().run() : onUpdateBlockStyle('fontWeight', isBold ? 'normal' : 'bold')
            const toggleItalic = () => useRange ? activeBlockEditor!.chain().focus().toggleItalic().run() : onUpdateBlockStyle('fontStyle', isItalic ? 'normal' : 'italic')
            const toggleUnderline = () => useRange ? activeBlockEditor!.chain().focus().toggleUnderline().run() : onUpdateBlockStyle('textDecoration', isUnderline ? 'none' : 'underline')
            const applyColor = (value: string) => useRange ? activeBlockEditor!.chain().focus().setColor(value).run() : onUpdateBlockStyle('color', value)
            const applyAlign = (align: string) => useRange ? activeBlockEditor!.chain().focus().setTextAlign(align).run() : onUpdateBlockStyle('textAlign', align)
            const activeAlign = useRange
              ? (['left', 'center', 'right'].find(a => activeBlockEditor!.isActive({ textAlign: a })) || 'left')
              : selectedBlock.style?.textAlign

            return (
            <div className="flex items-center gap-1 animate-in fade-in slide-in-from-top-1 duration-200">
              {selectionCount <= 1 && (
                <span
                  className={`rounded-full px-2 py-1 text-[11px] font-semibold ${useRange ? 'bg-amber-50 text-amber-800' : 'bg-slate-100 text-slate-600'}`}
                  title={useRange ? tl("Le modifiche valgono solo per il testo evidenziato") : tl("Le modifiche valgono per tutto il testo del blocco")}
                >
                  {useRange ? tl("Testo selezionato") : tl("Tutto il blocco")}
                </span>
              )}
              <select
                className="h-8 text-xs border rounded px-2 w-32"
                value={primaryFontFamily(activeFontFamily) || 'Arial'}
                onChange={(e) => applyFontFamily(e.target.value)}
              >
                {(FONTS.includes(primaryFontFamily(activeFontFamily)) || !primaryFontFamily(activeFontFamily) ? FONTS : [primaryFontFamily(activeFontFamily), ...FONTS]).map(f => (
                  <option key={f} value={f} style={{ fontFamily: `'${f}'` }}>{f}</option>
                ))}
              </select>

              <div className="flex items-center border rounded h-8 px-1">
                <Button size="icon" variant="ghost" className="h-6 w-6" onClick={() => applyFontSize(activeFontSize - 2)}>
                  <Minus className="h-3 w-3" />
                </Button>
                <input
                  type="number"
                  className="h-6 w-10 text-xs border-0 text-center focus:ring-0 p-0"
                  value={activeFontSize}
                  onChange={(e) => applyFontSize(parseInt(e.target.value) || activeFontSize)}
                />
                <Button size="icon" variant="ghost" className="h-6 w-6" onClick={() => applyFontSize(activeFontSize + 2)}>
                  <Plus className="h-3 w-3" />
                </Button>
              </div>

              <div className="flex items-center gap-0.5 border-l pl-2 ml-1 border-slate-300">
                <Button size="icon" variant="ghost" className={`h-8 w-8 ${isBold ? 'ds-selected' : ''}`} onClick={toggleBold}>
                  <Bold className="h-4 w-4" />
                </Button>
                <Button size="icon" variant="ghost" className={`h-8 w-8 ${isItalic ? 'ds-selected' : ''}`} onClick={toggleItalic}>
                  <Italic className="h-4 w-4" />
                </Button>
                <Button size="icon" variant="ghost" className={`h-8 w-8 ${isUnderline ? 'ds-selected' : ''}`} onClick={toggleUnderline}>
                  <Underline className="h-4 w-4" />
                </Button>
              </div>

              <div className="flex items-center gap-0.5 border-l pl-2 ml-1 border-slate-300">
                <ColorPicker
                  glyph="A"
                  value={activeColor}
                  onChange={applyColor}
                  documentColors={documentColors}
                  title={tl("Colore testo")}
                />
                <ColorPicker
                  className="ml-1"
                  value={selectedBlock.style?.backgroundColor}
                  onChange={(color) => onUpdateBlockStyle('backgroundColor', color)}
                  documentColors={documentColors}
                  allowTransparent
                  title={tl("Colore di sfondo del testo")}
                />
              </div>

              <div className="flex items-center gap-0.5 border-l pl-2 ml-1 border-slate-300">
                <Button size="icon" variant="ghost" className={`h-8 w-8 ${activeAlign === 'left' ? 'ds-selected' : ''}`} onClick={() => applyAlign('left')}>
                  <AlignLeft className="h-4 w-4" />
                </Button>
                <Button size="icon" variant="ghost" className={`h-8 w-8 ${activeAlign === 'center' ? 'ds-selected' : ''}`} onClick={() => applyAlign('center')}>
                  <AlignCenter className="h-4 w-4" />
                </Button>
                <Button size="icon" variant="ghost" className={`h-8 w-8 ${activeAlign === 'right' ? 'ds-selected' : ''}`} onClick={() => applyAlign('right')}>
                  <AlignRight className="h-4 w-4" />
                </Button>
              </div>
            </div>
            )
          })()}
        </>
      )}

      {/* Right end (slides): assistant, then «Layout» — the same order as their panels below. */}
      {mode === 'slides' && (trailing || onToggleLayoutPanel) && (
        <div className="ml-auto flex shrink-0 items-center gap-1.5 pl-3">
          {trailing}
          {onToggleLayoutPanel && (
            <Button variant="ghost" size="sm" className={`h-8 gap-1.5 rounded-full px-3 ${layoutPanelOpen ? 'ds-selected' : 'ds-toolbar-chip'}`}
              title={tl("Layout della slide")} aria-pressed={layoutPanelOpen} onClick={onToggleLayoutPanel}>
              <LayoutTemplate className="h-4 w-4" />{tl("Layout")}
            </Button>
          )}
        </div>
      )}

      <MathEditorDialog
        open={showMathDialog}
        onOpenChange={setShowMathDialog}
        onInsert={(markdown) => {
          const block = /^\$\$[\s\S]*\$\$$/.test(markdown.trim())
          const latex = markdown.trim().replace(/^\$\$?|\$\$?$/g, '').trim()
          if (!latex) return
          const chain = editor?.chain().focus()
          if (block) chain?.insertBlockMath({ latex }).run()
          else chain?.insertInlineMath({ latex }).run()
        }}
      />

      {/* AI Image Generator Modal */}
      <AIImageGeneratorModal
        isOpen={showImageModal}
        onClose={() => setShowImageModal(false)}
        onImageGenerated={handleImageGenerated}
      />
    </div>
  )
}
