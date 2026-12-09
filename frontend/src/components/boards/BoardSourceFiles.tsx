import { useState, type ClipboardEvent, type DragEvent } from 'react'
import { FileImage, FileText, FileUp, X } from '@/components/icons'
import { filesFromUniversalDrag, hasUniversalFileDrag } from '@/lib/dragFiles'
import { acceptMatches } from '@/lib/fileAccept'
import { tl } from '@/i18n/tl'

/** What a board can read: project documents, PDFs (also scanned) and photos of post-its, whiteboards or task lists. */
export const BOARD_SOURCE_ACCEPT = '.pdf,.docx,.pptx,.txt,.md,.png,.jpg,.jpeg,.webp,.gif,image/png,image/jpeg,image/webp,image/gif'
const MAX_FILES = 8

/**
 * Drop zone + list for the files a board reads. Takes files from the computer, from the user's Files/Documenti
 * (through the platform-wide picker or by dragging them in), and pasted screenshots or photos.
 */
export function BoardSourceFiles({ files, onChange, label }: { files: File[]; onChange: (files: File[]) => void; label?: string }) {
  const [over, setOver] = useState(false)
  const add = (incoming: File[]) => {
    const usable = incoming.filter((file) => acceptMatches(BOARD_SOURCE_ACCEPT, file.name, file.type))
    if (usable.length) onChange([...files, ...usable].slice(0, MAX_FILES))
  }
  const onDrop = async (event: DragEvent) => {
    event.preventDefault()
    setOver(false)
    if (hasUniversalFileDrag(event.dataTransfer)) add(await filesFromUniversalDrag(event.dataTransfer))
    else add(Array.from(event.dataTransfer.files))
  }
  const onPaste = (event: ClipboardEvent) => {
    const pasted = Array.from(event.clipboardData.files)
    if (pasted.length) { event.preventDefault(); add(pasted.map((file, i) => (file.name && file.name !== 'image.png' ? file : new File([file], `incollata-${Date.now()}-${i}.png`, { type: file.type })))) }
  }
  return (
    <div className="space-y-1.5" onPaste={onPaste}>
      <label
        onDragOver={(event) => { event.preventDefault(); setOver(true) }}
        onDragLeave={() => setOver(false)}
        onDrop={(event) => void onDrop(event)}
        className={`flex cursor-pointer items-center gap-2 rounded-lg border border-dashed px-3 py-2 text-xs font-semibold text-slate-600 hover:border-slate-400 ${over ? 'border-slate-500 bg-slate-100' : 'border-slate-300 bg-slate-50'}`}
      >
        <FileUp className="h-4 w-4 shrink-0" />
        <span className="min-w-0 flex-1">
          <span className="block">{label || tl("Aggiungi file: documenti, PDF o foto di post-it e lavagne")}</span>
          <span className="block font-normal text-slate-400">{tl("Dal computer, dai tuoi File/Documenti, trascinando o incollando (Ctrl+V)")}</span>
        </span>
        <input type="file" multiple accept={BOARD_SOURCE_ACCEPT} className="sr-only" onChange={(e) => { add(Array.from(e.target.files || [])); e.target.value = '' }} />
      </label>
      {files.length > 0 && (
        <ul className="space-y-1">
          {files.map((file, index) => {
            const Icon = file.type.startsWith('image/') ? FileImage : FileText
            return (
              <li key={`${file.name}-${index}`} className="flex items-center gap-2 rounded-lg bg-slate-50 px-2 py-1 text-xs text-slate-700">
                <Icon className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                <span className="min-w-0 flex-1 truncate">{file.name}</span>
                <button type="button" onClick={() => onChange(files.filter((_, i) => i !== index))} className="rounded p-0.5 text-slate-400 hover:text-slate-700" aria-label={tl("Rimuovi file")}>
                  <X className="h-3.5 w-3.5" />
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
