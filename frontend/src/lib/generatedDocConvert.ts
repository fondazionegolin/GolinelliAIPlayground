import DOMPurify from 'dompurify'

/**
 * Conversions of a chat-generated page (dispensa, brochure, interactive page) into the other
 * formats a class needs: an editable document, an outline for the slide agent, a printable copy.
 */

const NOISE = 'script, style, noscript, link, meta, nav, aside, #progress-bar, .sidebar, button, input, select, textarea, canvas, svg, iframe'
const DOC_TAGS = ['h1', 'h2', 'h3', 'h4', 'p', 'ul', 'ol', 'li', 'strong', 'b', 'em', 'i', 'u', 'blockquote', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'br', 'hr', 'a', 'img', 'code', 'pre', 'sup', 'sub']
const BOX_CLASSES = ['definition-box', 'theorem-box', 'example-box', 'warning-box', 'exercise-box', 'note-box', 'abstract-box', 'summary-card']

function contentRoot(html: string): { doc: Document; root: Element } {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  doc.querySelectorAll(NOISE).forEach(node => node.remove())
  // A dispensa keeps its title in the hero and its text in .content; other pages use the body.
  const root = doc.querySelector('.main') || doc.querySelector('main') || doc.body
  return { doc, root }
}

/** Solutions and other collapsed parts are printed open: paper cannot be clicked. */
export function printableHtml(html: string): string {
  return html.replace(/<details(?![^>]*\bopen\b)/gi, '<details open')
}

/** Rich-text HTML for the Documents editor (document_v1): headings, paragraphs, lists, tables, boxes as quotes. */
export function generatedDocToDocumentHtml(html: string, title: string): string {
  const { doc, root } = contentRoot(printableHtml(html))
  root.querySelectorAll('details').forEach(details => {
    const summary = details.querySelector('summary')
    if (summary) {
      const label = doc.createElement('p')
      label.innerHTML = `<strong>${summary.innerHTML}</strong>`
      summary.replaceWith(label)
    }
    details.replaceWith(...Array.from(details.childNodes))
  })
  BOX_CLASSES.forEach(cls => root.querySelectorAll(`.${cls}`).forEach(box => {
    const quote = doc.createElement('blockquote')
    quote.innerHTML = box.innerHTML
    box.replaceWith(quote)
  }))
  root.querySelectorAll('.box-label, .box-title, .summary-title, .section-num, .hero-badge, .hero-meta').forEach(node => {
    if (node.classList.contains('box-title') || node.classList.contains('summary-title')) {
      const strong = doc.createElement('p')
      strong.innerHTML = `<strong>${node.textContent?.trim() || ''}</strong>`
      node.replaceWith(strong)
    } else node.remove()
  })
  // The page's own <h1> is the title: avoid printing it twice.
  root.querySelectorAll('h1').forEach(node => node.remove())
  const body = DOMPurify.sanitize(root.innerHTML, { ALLOWED_TAGS: DOC_TAGS, ALLOWED_ATTR: ['href', 'src', 'alt', 'colspan', 'rowspan'] })
    .replace(/(\s*<p>\s*<\/p>)+/g, '')
    .trim()
  const safeTitle = DOMPurify.sanitize(title, { ALLOWED_TAGS: [] })
  return `<h1>${safeTitle}</h1>${body || '<p></p>'}`
}

/** Plain outline (markdown-like) of the page, the source material for the slide agent. */
export function generatedDocOutline(html: string, maxChars = 14000): string {
  const { root } = contentRoot(printableHtml(html))
  root.querySelectorAll('.section-num, .hero-badge, .hero-meta, .box-label').forEach(node => node.remove())
  const lines: string[] = []
  const walk = (node: Element) => {
    for (const child of Array.from(node.children)) {
      const tag = child.tagName.toLowerCase()
      const text = (child.textContent || '').replace(/\s+/g, ' ').trim()
      if (/^h[1-4]$/.test(tag)) { if (text) lines.push(`${'#'.repeat(Number(tag[1]))} ${text}`) }
      else if (tag === 'p' || tag === 'summary') { if (text) lines.push(text) }
      else if (tag === 'li') { if (text) lines.push(`- ${text}`) }
      else if (tag === 'tr') { const cells = Array.from(child.children).map(cell => (cell.textContent || '').trim()); if (cells.some(Boolean)) lines.push(`| ${cells.join(' | ')} |`) }
      else if (child.children.length === 0) { if (text) lines.push(text) }
      else walk(child)
    }
  }
  walk(root)
  const outline = lines.filter((line, index) => line !== lines[index - 1]).join('\n')
  return outline.length > maxChars ? `${outline.slice(0, maxChars)}\n…` : outline
}

export function safeFileName(title: string, fallback: string): string {
  return (title || fallback).replace(/[\\/:*?"<>|]+/g, '_').replace(/\s+/g, ' ').trim().slice(0, 90) || fallback
}

/**
 * Material for the slide agent. Interactive pages often keep their content in JavaScript data (timelines,
 * quizzes, cards), invisible to a text outline: when the outline is thin the page source goes along too.
 */
export function generatedDocAgentSource(html: string, maxChars = 15000): string {
  const outline = generatedDocOutline(html, maxChars)
  if (outline.length >= 1500) return outline
  const source = html
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<svg[\s\S]*?<\/svg>/gi, '')
    .replace(/data:[a-z]+\/[\w.+-]+;base64,[A-Za-z0-9+/=]+/g, 'data:…')
    .replace(/\s{2,}/g, ' ')
  const room = Math.max(2000, maxChars - outline.length)
  return `${outline}\n\nSORGENTE DELLA PAGINA (i contenuti sono anche nei dati JavaScript: estraili tutti):\n${source.slice(0, room)}`.slice(0, maxChars)
}
