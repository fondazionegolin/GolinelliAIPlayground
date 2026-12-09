/** Whether a file fits an `<input accept>` list (".pdf,image/*,application/zip"); an empty list accepts anything. */
export function acceptMatches(accept: string | null | undefined, name: string, mime?: string | null): boolean {
  const tokens = (accept || '').split(',').map((t) => t.trim().toLowerCase()).filter(Boolean)
  if (!tokens.length) return true
  const lower = name.toLowerCase()
  const type = (mime || '').toLowerCase()
  return tokens.some((t) => (t.startsWith('.') ? lower.endsWith(t) : t.endsWith('/*') ? type.startsWith(t.slice(0, -1)) : type === t))
}

const EXPORT_MIME: Record<string, string> = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  doc: 'application/msword',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  ppt: 'application/vnd.ms-powerpoint',
  pdf: 'application/pdf',
}

/** Format a platform document/presentation should be exported in to satisfy `accept`, or null when none fits. */
export function exportFormatFor(sourceType: string | null | undefined, accept: string | null | undefined): string | null {
  const preferred = sourceType === 'presentation' ? ['pptx', 'pdf', 'ppt'] : ['docx', 'pdf', 'doc']
  return preferred.find((ext) => acceptMatches(accept, `x.${ext}`, EXPORT_MIME[ext])) || null
}
