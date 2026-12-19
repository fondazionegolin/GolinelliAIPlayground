import DOMPurify from 'dompurify'
import katex from 'katex'
import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import { normalizeMathMarkdown } from '@/lib/mathMarkdown'

/**
 * Rich text for the Documents editor. The editor renders natively: code blocks with syntax colours
 * (`<pre><code class="language-x">`), KaTeX formulas (`span[data-type=inline-math]` / `div[data-type=block-math]`
 * with `data-latex`), coloured boxes (`div[data-callout=KIND]`), tables, coloured text and highlights.
 * Text written by the chat (Markdown) and by the document agent (HTML) is brought to that vocabulary here.
 */

export const CALLOUT_KINDS = ['info', 'tip', 'warning', 'definition', 'example', 'exercise'] as const
export type CalloutKind = typeof CALLOUT_KINDS[number]

const RICH_TAGS = [
  'h1', 'h2', 'h3', 'h4', 'p', 'br', 'hr', 'ul', 'ol', 'li', 'strong', 'b', 'em', 'i', 'u', 's', 'del', 'strike',
  'blockquote', 'pre', 'code', 'sub', 'sup', 'mark', 'span', 'div', 'a', 'img',
  'table', 'thead', 'tbody', 'tr', 'th', 'td',
]
const RICH_ATTRS = ['href', 'src', 'alt', 'title', 'colspan', 'rowspan', 'start', 'style', 'class', 'data-type', 'data-latex', 'data-callout', 'data-part', 'data-check', 'data-layout', 'width', 'height']

export function sanitizeRichDocumentHtml(html: string): string {
  return DOMPurify.sanitize(html, { ALLOWED_TAGS: RICH_TAGS, ALLOWED_ATTR: RICH_ATTRS })
}

const escapeHtml = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const escapeAttr = (value: string) => escapeHtml(value).replace(/"/g, '&quot;')

export const inlineMathHtml = (latex: string) => `<span data-type="inline-math" data-latex="${escapeAttr(latex.trim())}"></span>`
export const blockMathHtml = (latex: string) => `<div data-type="block-math" data-latex="${escapeAttr(latex.trim())}"></div>`
export const codeBlockHtml = (code: string, language?: string | null) => {
  const lang = (language || '').trim().toLowerCase().replace(/[^\w+#-]/g, '')
  return `<pre><code${lang ? ` class="language-${lang}"` : ''}>${escapeHtml(code.replace(/\n+$/, ''))}</code></pre>`
}

// GitHub-style alerts in chat Markdown («> [!TIP]») become the editor's coloured boxes.
const ALERT_KIND: Record<string, CalloutKind> = {
  NOTE: 'info', INFO: 'info', TIP: 'tip', HINT: 'tip', IMPORTANT: 'warning', WARNING: 'warning', CAUTION: 'warning',
  DEFINITION: 'definition', DEFINIZIONE: 'definition', EXAMPLE: 'example', ESEMPIO: 'example', EXERCISE: 'exercise', ESERCIZIO: 'exercise',
}

/* eslint-disable @typescript-eslint/no-explicit-any -- mdast nodes are walked structurally */
function mdastToHtml(node: any, source = ''): string {
  const children = (n: any) => (n.children || []).map((child: any) => mdastToHtml(child, source)).join('')
  switch (node.type) {
    case 'root': return children(node)
    case 'paragraph': return `<p>${children(node)}</p>`
    case 'heading': { const level = Math.min(Math.max(node.depth, 1), 4); return `<h${level}>${children(node)}</h${level}>` }
    case 'text': return escapeHtml(node.value)
    case 'emphasis': return `<em>${children(node)}</em>`
    case 'strong': return `<strong>${children(node)}</strong>`
    case 'delete': return `<s>${children(node)}</s>`
    case 'inlineCode': return `<code>${escapeHtml(node.value)}</code>`
    case 'code': return codeBlockHtml(node.value, node.lang)
    case 'math': return blockMathHtml(node.value)
    case 'inlineMath': {
      // Pandoc's rule: no space just inside the dollars, else it is money («costa $20 e poi $30»), not a formula.
      const raw = node.position ? source.slice(node.position.start.offset, node.position.end.offset) : ''
      return /^\$\s|\s\$$/.test(raw) ? escapeHtml(raw) : inlineMathHtml(node.value)
    }
    case 'break': return '<br>'
    case 'thematicBreak': return '<hr>'
    case 'link': return `<a href="${escapeAttr(node.url)}">${children(node)}</a>`
    case 'image': return `<img src="${escapeAttr(node.url)}" alt="${escapeAttr(node.alt || '')}">`
    case 'list': {
      const tag = node.ordered ? 'ol' : 'ul'
      const start = node.ordered && node.start && node.start !== 1 ? ` start="${node.start}"` : ''
      return `<${tag}${start}>${children(node)}</${tag}>`
    }
    case 'listItem': {
      // Tight list items hold bare paragraphs: keep them as paragraphs (the editor's list items contain blocks).
      const checkbox = node.checked === true ? '☑ ' : node.checked === false ? '☐ ' : ''
      const inner = children(node)
      return `<li>${checkbox && inner.startsWith('<p>') ? inner.replace('<p>', `<p>${checkbox}`) : checkbox + inner}</li>`
    }
    case 'blockquote': {
      const first = node.children?.[0]
      const marker = first?.type === 'paragraph' && first.children?.[0]?.type === 'text'
        ? /^\[!(\w+)\][ \t]*\n?/.exec(first.children[0].value) : null
      const kind = marker ? ALERT_KIND[marker[1].toUpperCase()] : undefined
      if (marker && kind) {
        const rest = { ...first, children: [{ ...first.children[0], value: first.children[0].value.slice(marker[0].length) }, ...first.children.slice(1)] }
        const body = [rest, ...node.children.slice(1)].map((child: any) => mdastToHtml(child, source)).join('').replace(/^<p><\/p>/, '')
        return `<div data-callout="${kind}">${body || '<p></p>'}</div>`
      }
      return `<blockquote>${children(node)}</blockquote>`
    }
    case 'table': {
      const [head, ...rows] = node.children || []
      const cells = (row: any, tag: 'th' | 'td') => `<tr>${(row?.children || []).map((cell: any) => `<${tag}><p>${children(cell)}</p></${tag}>`).join('')}</tr>`
      return `<table><thead>${cells(head, 'th')}</thead><tbody>${rows.map((row: any) => cells(row, 'td')).join('')}</tbody></table>`
    }
    case 'html': return node.value // sanitized with the rest
    default: return node.children ? children(node) : ''
  }
}
/* eslint-enable @typescript-eslint/no-explicit-any */

const markdownParser = unified().use(remarkParse).use(remarkGfm).use(remarkMath)

/** Markdown (chat answers, dispensa fields) → sanitized rich HTML for the Documents editor. */
export function markdownToDocumentHtml(markdown: string): string {
  // LaTeX delimiters \( \) and \[ \] are common in model output: remark-math only knows $ and $$ (code is left alone).
  const source = normalizeMathMarkdown(String(markdown ?? ''))
  try {
    const tree = markdownParser.runSync(markdownParser.parse(source))
    return sanitizeRichDocumentHtml(mdastToHtml(tree, source))
  } catch {
    return sanitizeRichDocumentHtml(source.split(/\n{2,}/).map(part => `<p>${escapeHtml(part)}</p>`).join(''))
  }
}

/** One line of Markdown → inline rich HTML (no wrapping paragraph). */
export function markdownInlineToDocumentHtml(markdown: string): string {
  const html = markdownToDocumentHtml(markdown).trim()
  const single = /^<p>([\s\S]*)<\/p>$/.exec(html)
  return single && !single[1].includes('<p>') ? single[1] : html
}

const SKIP_TEXT = 'pre, code, [data-type="inline-math"], [data-type="block-math"], a'
const DISPLAY_MATH = /^\s*(?:\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\])\s*$/
// $…$ only when it really looks like a formula: no space inside the delimiters, no digit right after (prices: «5$ e 10$»).
const INLINE_MATH = /\$\$([^$]+?)\$\$|\\\(([\s\S]+?)\\\)|(?<![\\$\w])\$(?=\S)([^$\n]+?)(?<=\S)\$(?![\d$])/g

/**
 * HTML from the document agent → the editor's vocabulary, for what the model left in Markdown habits:
 * `$…$` / `\(…\)` formulas, ```fenced``` code split over paragraphs, `<pre>` without `<code>`.
 */
export function normalizeRichDocumentHtml(html: string): string {
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html')
  const body = doc.body

  // ```lang … ``` written as paragraphs → one code block.
  const blocks = Array.from(body.children)
  for (let i = 0; i < blocks.length; i++) {
    const open = /^```\s*([\w+#-]*)\s*$/.exec((blocks[i].textContent || '').trim())
    if (blocks[i].tagName !== 'P' || !open) continue
    const end = blocks.findIndex((block, j) => j > i && block.tagName === 'P' && (block.textContent || '').trim() === '```')
    if (end < 0) continue
    const code = blocks.slice(i + 1, end).map(block => (block as HTMLElement).innerText ?? block.textContent ?? '').join('\n')
    const holder = doc.createElement('div')
    holder.innerHTML = codeBlockHtml(code, open[1])
    blocks[i].replaceWith(holder.firstChild!)
    blocks.slice(i + 1, end + 1).forEach(block => block.remove())
    i = end
  }

  body.querySelectorAll('pre').forEach(pre => {
    if (!pre.querySelector('code')) pre.innerHTML = `<code>${pre.innerHTML}</code>`
  })

  // A paragraph that is only a display formula → block math.
  body.querySelectorAll('p').forEach(p => {
    if (p.closest(SKIP_TEXT) || p.querySelector('*:not(br)')) return
    const match = DISPLAY_MATH.exec(p.textContent || '')
    if (!match) return
    const holder = doc.createElement('div')
    holder.innerHTML = blockMathHtml(match[1] ?? match[2])
    p.replaceWith(holder.firstChild!)
  })

  // Inline formulas in text nodes.
  const walker = doc.createTreeWalker(body, NodeFilter.SHOW_TEXT)
  const texts: Text[] = []
  while (walker.nextNode()) {
    const node = walker.currentNode as Text
    if (!node.parentElement?.closest(SKIP_TEXT) && /\$|\\\(/.test(node.data)) texts.push(node)
  }
  for (const node of texts) {
    INLINE_MATH.lastIndex = 0
    if (!INLINE_MATH.test(node.data)) continue
    INLINE_MATH.lastIndex = 0
    const holder = doc.createElement('span')
    holder.innerHTML = escapeHtml(node.data).replace(INLINE_MATH, (_m, a, b, c) => inlineMathHtml(
      (a ?? b ?? c).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'),
    ))
    node.replaceWith(...Array.from(holder.childNodes))
  }
  return body.innerHTML
}

/** Static preview (agent proposals, read-only views): formulas drawn with KaTeX, the rest as is. */
export function renderRichDocumentPreview(html: string): string {
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html')
  doc.body.querySelectorAll('[data-type="inline-math"], [data-type="block-math"]').forEach(node => {
    const latex = node.getAttribute('data-latex') || ''
    try {
      node.innerHTML = katex.renderToString(latex, { throwOnError: false, displayMode: node.getAttribute('data-type') === 'block-math' })
    } catch {
      node.textContent = latex
    }
  })
  return doc.body.innerHTML
}
