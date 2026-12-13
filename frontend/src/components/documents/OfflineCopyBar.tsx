import { Download, FileDown } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { tl } from '@/i18n/tl'

export interface OfflineCopies {
  /** A4 PDF made when the page was published: to print, annotate or read offline. */
  pdfUrl?: string
  pdfFilename?: string
  /** Name for the downloaded copy of the interactive page. */
  htmlFilename?: string
}

/** Downloads offered above a published interactive page: printable PDF and the page itself as a file. */
export function OfflineCopyBar({ title, html, copies }: { title: string; html?: string; copies?: OfflineCopies }) {
  if (!copies?.pdfUrl && !html) return null
  const base = (title || tl("Documento")).replace(/[\\/:*?"<>|]+/g, '_').trim() || 'documento'
  const downloadHtml = () => {
    const url = URL.createObjectURL(new Blob([html || ''], { type: 'text/html;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url
    link.download = copies?.htmlFilename || `${base}.html`
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  return (
    <div className="mb-2 flex flex-wrap items-center justify-end gap-2">
      {copies?.pdfUrl && (
        <Button asChild tone="neutral" surface="soft" density="compact">
          <a href={copies.pdfUrl} download={copies.pdfFilename || `${base}.pdf`} title={tl("Da leggere offline o stampare")}>
            <FileDown className="h-3.5 w-3.5" />{tl("PDF da stampare")}
          </a>
        </Button>
      )}
      {html && (
        <Button tone="neutral" surface="soft" density="compact" onClick={downloadHtml} title={tl("La pagina si apre nel browser anche senza connessione alla piattaforma")}>
          <Download className="h-3.5 w-3.5" />{tl("Scarica la pagina")}
        </Button>
      )}
    </div>
  )
}
