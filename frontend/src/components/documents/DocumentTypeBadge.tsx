import { FileCode2, FileSpreadsheet, ListChecks, FileText, Globe2, MonitorPlay, PenTool, type LucideIcon } from '@/components/icons'
import { useTranslation } from 'react-i18next'
import { tl } from '@/i18n/tl'

export type DocumentKind = 'presentation' | 'document' | 'sheet' | 'canvas' | 'pdf' | 'web' | 'python' | 'javascript' | 'workbook'

type ParsedForKind = {
  type?: string
  slides?: unknown
  data?: unknown
  items?: unknown
  htmlContent?: string
  content?: string
  source?: { extension?: string }
}

const KIND_META: Record<DocumentKind, { icon: LucideIcon; it: string; en: string; badge: string; soft: string }> = {
  document: { icon: FileText, it: tl("Documento"), en: 'Document', badge: 'bg-emerald-600 text-white', soft: 'bg-emerald-50 text-emerald-600' },
  presentation: { icon: MonitorPlay, it: tl("Presentazione"), en: 'Presentation', badge: 'bg-indigo-600 text-white', soft: 'bg-indigo-50 text-indigo-600' },
  sheet: { icon: FileSpreadsheet, it: tl("Tabella"), en: 'Table', badge: 'bg-sky-600 text-white', soft: 'bg-sky-50 text-sky-600' },
  canvas: { icon: PenTool, it: tl("Lavagna"), en: 'Board', badge: 'bg-amber-500 text-white', soft: 'bg-amber-50 text-amber-600' },
  pdf: { icon: FileText, it: 'PDF', en: 'PDF', badge: 'bg-rose-600 text-white', soft: 'bg-rose-50 text-rose-600' },
  python: { icon: FileCode2, it: tl("Eserciziario Python"), en: 'Python workbook', badge: 'bg-teal-600 text-white', soft: 'bg-teal-50 text-teal-600' },
  javascript: { icon: FileCode2, it: tl("Eserciziario JavaScript"), en: 'JavaScript workbook', badge: 'bg-yellow-500 text-white', soft: 'bg-yellow-50 text-yellow-700' },
  workbook: { icon: ListChecks, it: tl("Eserciziario"), en: 'Workbook', badge: 'bg-amber-500 text-white', soft: 'bg-amber-50 text-amber-600' },
  web: { icon: Globe2, it: tl("Pagina web"), en: 'Web page', badge: 'bg-fuchsia-600 text-white', soft: 'bg-fuchsia-50 text-fuchsia-600' },
}

/** Resolves what a stored document really is from its content, falling back to the declared type. */
export function resolveDocumentKind(content: ParsedForKind, declared: DocumentKind): DocumentKind {
  if (content.source?.extension?.toLowerCase().replace(/^\./, '') === 'pdf' && !Array.isArray(content.slides)) return 'pdf'
  if (content.type === 'presentation_v2' || Array.isArray(content.slides)) return 'presentation'
  if (content.type === 'sheet_v1' || Array.isArray(content.data)) return 'sheet'
  if (content.type === 'canvas_v1' || Array.isArray(content.items)) return 'canvas'
  if (/^\s*(?:<!doctype\s+html|<html)/i.test(content.htmlContent || content.content || '')) return 'web'
  // A document with exercises checked in the page is an «Eserciziario» («Eserciziario Python» when they are all Python cells).
  const html = content.htmlContent || content.content || ''
  if ((declared === 'document' || !declared) && /data-type="check-exercise"/.test(html)) return 'workbook'
  if ((declared === 'document' || !declared) && /data-type="python-exercise"/.test(html)) {
    // JavaScript cells are the same block with data-lang="javascript": a workbook with only those is «Eserciziario JavaScript».
    const cells = html.match(/<div[^>]*data-type="python-exercise"[^>]*>/g) || []
    return cells.every(tag => /data-lang="javascript"/.test(tag)) ? 'javascript' : 'python'
  }
  return declared
}

export function documentKindMeta(kind: DocumentKind) {
  return KIND_META[kind] || KIND_META.document
}

interface DocumentTypeBadgeProps {
  kind: DocumentKind
  /** Original file extension for imported files (pdf, docx, pptx…): shown next to the type. */
  extension?: string
  className?: string
}

export default function DocumentTypeBadge({ kind, extension, className = '' }: DocumentTypeBadgeProps) {
  const { i18n } = useTranslation()
  const isEnglish = i18n.resolvedLanguage?.startsWith('en') ?? false
  const meta = documentKindMeta(kind)
  const Icon = meta.icon
  const label = isEnglish ? meta.en : meta.it
  const ext = extension?.replace(/^\./, '').toUpperCase()
  return (
    <span className={`inline-flex max-w-full items-center gap-1 rounded-md px-1.5 py-1 text-[10px] font-semibold leading-none shadow-sm ${meta.badge} ${className}`}>
      <Icon className="h-3 w-3 shrink-0" aria-hidden />
      <span className="truncate">{ext && ext !== label.toUpperCase() ? `${label} · ${ext}` : label}</span>
    </span>
  )
}
