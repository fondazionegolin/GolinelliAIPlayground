import { useEffect, useRef, useState } from 'react'
import { useEditorState, type Editor } from '@tiptap/react'
import { AlignCenter, AlignLeft, AlignRight, Bold, Camera, ImagePlus, Italic, Link2, List, ListOrdered, Redo, Strikethrough, Underline, Undo } from '@/components/icons'
import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, IconButton, Input, Select } from '@/design'
import { RichTextEditor } from '@/components/RichTextEditor'
import { ColorPicker } from '@/components/ui/ColorPicker'
import { tl } from '@/i18n/tl'

export async function captureMailScreenshot(): Promise<File> {
  const stream = await navigator.mediaDevices.getDisplayMedia({ video: { displaySurface: 'browser' }, audio: false })
  const video = document.createElement('video')
  video.srcObject = stream
  try {
    await video.play()
    const scale = Math.min(1, 1600 / Math.max(video.videoWidth, video.videoHeight))
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(video.videoWidth * scale)
    canvas.height = Math.round(video.videoHeight * scale)
    const ctx = canvas.getContext('2d')
    if (!ctx || !canvas.width || !canvas.height) throw new Error(tl('Impossibile acquisire lo screenshot.'))
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.9))
    if (!blob) throw new Error(tl('Impossibile acquisire lo screenshot.'))
    return new File([blob], 'Screenshot.jpg', { type: blob.type })
  } finally {
    stream.getTracks().forEach(track => track.stop())
    video.srcObject = null
  }
}

export function UpdateMailEditor({ content, onChange, upload, onUploadBusy, readOnly, examples }: {
  content: string
  onChange: (html: string) => void
  upload: (file: File) => Promise<{ src: string; alt: string }>
  onUploadBusy: (busy: boolean) => void
  readOnly?: boolean
  examples: { title: string; html: string }[]
}) {
  const [editor, setEditor] = useState<Editor | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [link, setLink] = useState<string | null>(null)
  const [imageAlt, setImageAlt] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const uploading = useRef(false)
  const formatting = useEditorState({ editor, selector: ({ editor }) => editor ? {
    heading: editor.isActive('heading', { level: 1 }) ? '1' : editor.isActive('heading', { level: 2 }) ? '2' : editor.isActive('heading', { level: 3 }) ? '3' : 'p',
    bold: editor.isActive('bold'), italic: editor.isActive('italic'), underline: editor.isActive('underline'), strike: editor.isActive('strike'),
    bullets: editor.isActive('bulletList'), numbered: editor.isActive('orderedList'),
    undo: editor.can().undo(), redo: editor.can().redo(), image: editor.isActive('image'),
    color: editor.getAttributes('textStyle').color as string | undefined,
    alignment: ['left', 'center', 'right'].find(textAlign => editor.isActive({ textAlign })),
  } : null })
  useEffect(() => { editor?.setEditable(!readOnly, false) }, [editor, readOnly])

  async function addImage(source: File | 'capture') {
    if (!editor || uploading.current || readOnly) return
    uploading.current = true
    onUploadBusy(true)
    setBusy(true)
    setError('')
    try {
      const image = await upload(source === 'capture' ? await captureMailScreenshot() : source)
      if (!editor.isDestroyed) editor.chain().focus().setImage(image).run()
    } catch (reason) {
      if (!(reason instanceof DOMException && reason.name === 'NotAllowedError' && source === 'capture')) {
        const apiError = (reason as { response?: { data?: { detail?: unknown } } }).response?.data?.detail
        setError(typeof apiError === 'string' ? apiError : reason instanceof Error ? reason.message : tl('Impossibile inserire l’immagine.'))
      }
    } finally {
      uploading.current = false
      onUploadBusy(false)
      setBusy(false)
    }
  }

  function insertLink() {
    if (!editor || link === null) return
    const value = link.trim()
    if (!value) editor.chain().focus().extendMarkRange('link').unsetLink().run()
    else if (/^(https?:\/\/|mailto:|\/(?!\/))/i.test(value)) {
      if (editor.state.selection.empty && !editor.isActive('link')) {
        editor.chain().focus().insertContent({ type: 'text', text: value, marks: [{ type: 'link', attrs: { href: value } }] }).run()
      } else editor.chain().focus().extendMarkRange('link').setLink({ href: value }).run()
    } else return
    setLink(null)
  }

  const controls = editor && formatting ? [
    { label: tl('Grassetto'), icon: Bold, active: formatting.bold, run: () => editor.chain().focus().toggleBold().run() },
    { label: tl('Corsivo'), icon: Italic, active: formatting.italic, run: () => editor.chain().focus().toggleItalic().run() },
    { label: tl('Sottolineato'), icon: Underline, active: formatting.underline, run: () => editor.chain().focus().toggleUnderline().run() },
    { label: tl('Barrato'), icon: Strikethrough, active: formatting.strike, run: () => editor.chain().focus().toggleStrike().run() },
    { label: tl('Elenco puntato'), icon: List, active: formatting.bullets, run: () => editor.chain().focus().toggleBulletList().run() },
    { label: tl('Elenco numerato'), icon: ListOrdered, active: formatting.numbered, run: () => editor.chain().focus().toggleOrderedList().run() },
    { label: tl('Allinea a sinistra'), icon: AlignLeft, active: formatting.alignment === 'left', run: () => editor.chain().focus().setTextAlign('left').run() },
    { label: tl('Centra'), icon: AlignCenter, active: formatting.alignment === 'center', run: () => editor.chain().focus().setTextAlign('center').run() },
    { label: tl('Allinea a destra'), icon: AlignRight, active: formatting.alignment === 'right', run: () => editor.chain().focus().setTextAlign('right').run() },
    { label: tl('Inserisci link'), icon: Link2, active: editor.isActive('link'), run: () => setLink(editor.getAttributes('link').href || '') },
    { label: tl('Annulla'), icon: Undo, disabled: !formatting.undo, run: () => editor.chain().focus().undo().run() },
    { label: tl('Ripeti'), icon: Redo, disabled: !formatting.redo, run: () => editor.chain().focus().redo().run() },
  ] : []

  return <div className="space-y-3">
    {!readOnly && <div role="toolbar" aria-label={tl('Formattazione mail')} className="flex flex-wrap items-center gap-1.5">
      <div className="w-40"><Select density="compact" aria-label={tl('Stile del testo')} value={formatting?.heading || 'p'} disabled={!editor} onChange={(event) => {
        const style = event.currentTarget.value
        if (style === 'p') editor?.chain().focus().setParagraph().run()
        else editor?.chain().focus().setHeading({ level: Number(style) as 1 | 2 | 3 }).run()
      }}>
        <option value="p">{tl('Testo normale')}</option>
        <option value="1">{tl('Titolo')}</option>
        <option value="2">{tl('Titolo di sezione')}</option>
        <option value="3">{tl('Sottotitolo')}</option>
      </Select></div>
      {controls.map(({ label, icon: Icon, active, disabled, run }) => <IconButton key={label} type="button" tone="neutral" surface="soft" size="sm"
        aria-label={label} title={label} aria-pressed={active} className={active ? 'ds-selected' : undefined}
        disabled={disabled} onMouseDown={event => event.preventDefault()} onClick={run}><Icon /></IconButton>)}
      {editor && <ColorPicker toolbar glyph="A" value={formatting?.color || '#20242a'} title={tl('Colore testo')}
        onChange={color => editor.chain().focus().setColor(color).run()} />}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" tone="neutral" surface="soft" density="compact" disabled={busy || !editor} onClick={() => inputRef.current?.click()}><ImagePlus />{tl('Carica immagine')}</Button>
        {typeof navigator.mediaDevices?.getDisplayMedia === 'function' && <Button type="button" tone="neutral" surface="soft" density="compact" disabled={busy || !editor}
          title={tl('Scegli una scheda da acquisire nel browser')} onClick={() => void addImage('capture')}><Camera />{tl('Acquisisci screenshot')}</Button>}
        <input ref={inputRef} type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden onChange={event => {
          const file = event.currentTarget.files?.[0]
          event.currentTarget.value = ''
          if (file) void addImage(file)
        }} />
        {examples.length > 0 && <div className="w-56"><Select density="compact" aria-label={tl('Inserisci attività pronta')} disabled={!editor} value="" onChange={event => {
          const example = examples[Number(event.currentTarget.value)]
          if (example) editor?.chain().focus().insertContent(example.html).run()
        }}>
          <option value="">{tl('Inserisci attività pronta')}</option>
          {examples.map((example, index) => <option key={`${example.title}-${index}`} value={index}>{example.title}</option>)}
        </Select></div>}
        {formatting?.image && <Button type="button" tone="neutral" surface="soft" density="compact"
          onClick={() => setImageAlt(editor?.getAttributes('image').alt || '')}>{tl('Testo alternativo')}</Button>}
      </div>
    </div>}
    {busy && <p role="status" className="text-xs text-[var(--admin-ink-2)]">{tl('Inserimento immagine…')}</p>}
    {error && <p role="alert" className="text-sm text-[var(--ds-status-late-ink)]">{error}</p>}
    <div className="max-h-[66vh] min-h-64 overflow-auto rounded-xl bg-[var(--admin-surface-2)]"
      onPasteCapture={event => {
        const image = [...event.clipboardData.files].find(file => file.type.startsWith('image/'))
        if (image && !readOnly) { event.preventDefault(); event.stopPropagation(); void addImage(image) }
      }} onDragOver={event => {
        if (!readOnly && event.dataTransfer.types.includes('Files')) event.preventDefault()
      }} onDropCapture={event => {
        const image = [...event.dataTransfer.files].find(file => file.type.startsWith('image/'))
        if (image && !readOnly) { event.preventDefault(); event.stopPropagation(); void addImage(image) }
      }}>
      <RichTextEditor content={content} onChange={onChange} onEditorReady={setEditor} readOnly={readOnly} enableSelectionAssist={false}
        contentClassName="prose prose-sm max-w-none p-5 dark:prose-invert [&_.tiptap]:min-h-56 [&_.tiptap]:outline-none [&_img]:max-w-full" />
    </div>
    <Dialog open={link !== null || imageAlt !== null} onOpenChange={open => { if (!open) { setLink(null); setImageAlt(null) } }}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>{link !== null ? tl('Inserisci link') : tl('Testo alternativo')}</DialogTitle>
          <DialogDescription>{link !== null ? tl('Inserisci l’indirizzo della pagina da aprire.') : tl('Descrivi brevemente che cosa mostra l’immagine.')}</DialogDescription>
        </DialogHeader>
        {link !== null ? <Input aria-label={tl('Indirizzo del link')} autoFocus value={link} placeholder="https://" onChange={event => setLink(event.currentTarget.value)} />
          : <Input aria-label={tl('Testo alternativo')} autoFocus value={imageAlt || ''} maxLength={300} onChange={event => setImageAlt(event.currentTarget.value)} />}
        <DialogFooter>
          <Button type="button" tone="neutral" surface="soft" onClick={() => { setLink(null); setImageAlt(null) }}>{tl('Annulla')}</Button>
          <Button type="button" tone="accent" surface="solid" disabled={link !== null && !!link.trim() && !/^(https?:\/\/|mailto:|\/(?!\/))/i.test(link.trim())}
            onClick={() => { if (link !== null) insertLink(); else { editor?.chain().focus().updateAttributes('image', { alt: imageAlt }).run(); setImageAlt(null) } }}>{tl('Applica')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </div>
}
