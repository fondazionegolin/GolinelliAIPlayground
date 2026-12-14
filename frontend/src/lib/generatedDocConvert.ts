import DOMPurify from 'dompurify'
import { markdownInlineToDocumentHtml, markdownToDocumentHtml, sanitizeRichDocumentHtml, type CalloutKind } from '@/lib/richDocument'
import type { DispensaPayload } from '@/components/teacher/reportTemplates'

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

const BLOCK_LABELS: Record<string, string> = {
  definition: 'Definizione', theorem: 'Principio', example: 'Esempio', warning: 'Attenzione', note: 'Approfondimento',
}
// Dispensa boxes become the editor's coloured boxes (same meaning, same colour family as the canvas).
const BLOCK_CALLOUT: Record<string, CalloutKind> = {
  definition: 'definition', theorem: 'definition', example: 'example', warning: 'warning', note: 'info',
}

/** A generated study handout (dispensa) as rich text for the Documents editor: sections, boxes, formulas, code, exercises. */
export function dispensaPayloadToDocumentHtml(payload: DispensaPayload): string {
  // Markdown headings inside fields sit below the section titles (h2): keep them at h3/h4.
  const block = (text?: string) => markdownToDocumentHtml(text || '').replace(/<(\/?)h([1-4])>/g, (_m, slash, level) => `<${slash}h${Math.min(Number(level) + 2, 4)}>`)
  const inline = (text?: string) => markdownInlineToDocumentHtml(text || '')
  const callout = (kind: CalloutKind, title: string, body: string) => `<div data-callout="${kind}"><p><strong>${title}</strong></p>${body || '<p></p>'}</div>`
  const parts: string[] = [`<h1>${inline(payload.title)}</h1>`]
  if (payload.subtitle && payload.subtitle !== payload.title) parts.push(`<p><em>${inline(payload.subtitle)}</em></p>`)
  if (payload.abstract) parts.push(callout('info', 'In sintesi', block(payload.abstract)))
  if (payload.objectives?.length) parts.push('<h3>Obiettivi</h3>', `<ol>${payload.objectives.map(item => `<li><p>${inline(item)}</p></li>`).join('')}</ol>`)
  payload.sections.forEach((section, index) => {
    parts.push(`<h2>${index + 1}. ${inline(section.title)}</h2>`, block(section.intro))
    for (const item of section.blocks || []) {
      parts.push(callout(BLOCK_CALLOUT[item.kind] || 'info', `${BLOCK_LABELS[item.kind] || 'Nota'}: ${inline(item.title)}`, block(item.content)))
    }
    if (section.table?.columns?.length) {
      parts.push(`<table><thead><tr>${section.table.columns.map(col => `<th><p>${inline(col)}</p></th>`).join('')}</tr></thead><tbody>${section.table.rows.map(row => `<tr>${row.map(cell => `<td><p>${inline(cell)}</p></td>`).join('')}</tr>`).join('')}</tbody></table>`)
    }
    if (section.bulletPoints?.length) parts.push(`<ul>${section.bulletPoints.map(item => `<li><p>${inline(item)}</p></li>`).join('')}</ul>`)
    if (section.summaryPoints?.length) parts.push(callout('tip', 'Punti chiave', `<ul>${section.summaryPoints.map(item => `<li><p>${inline(item)}</p></li>`).join('')}</ul>`))
  })
  if (payload.exercises?.length) {
    parts.push('<h2>Esercizi e domande di verifica</h2>')
    payload.exercises.forEach((exercise, index) => {
      parts.push(callout('exercise', `${index + 1}. ${inline(exercise.title)}`, block(exercise.prompt)))
      if (exercise.solution) parts.push(callout('example', 'Soluzione', block(exercise.solution)))
    })
  }
  if (payload.references?.length) parts.push('<h2>Per approfondire</h2>', `<ul>${payload.references.map(item => `<li><p>${inline(item)}</p></li>`).join('')}</ul>`)
  return sanitizeRichDocumentHtml(parts.join('\n'))
}
