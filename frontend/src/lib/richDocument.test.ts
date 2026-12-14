import { describe, expect, it, vi } from 'vitest'

// No DOM in the test runner: the sanitizer is exercised in the browser, the conversion here.
vi.mock('dompurify', () => ({ default: { sanitize: (html: string) => html } }))
import { markdownInlineToDocumentHtml, markdownToDocumentHtml } from './richDocument'

describe('chat Markdown → rich document HTML', () => {
  it('keeps fenced code as a highlighted code block with its language', () => {
    const html = markdownToDocumentHtml('Esempio:\n\n```python\nfor i in range(3):\n    print(i < 2)\n```')
    expect(html).toContain('<pre><code class="language-python">for i in range(3):\n    print(i &lt; 2)</code></pre>')
  })

  it('turns $, $$, \\( \\) and \\[ \\] formulas into editor math nodes', () => {
    const html = markdownToDocumentHtml('L\'area è $\\pi r^2$ e \\(x+1\\).\n\n$$\n\\frac{a}{b}\n$$\n\n\\[ \\sqrt{2} \\]')
    expect(html).toContain('<span data-type="inline-math" data-latex="\\pi r^2"></span>')
    expect(html).toContain('<span data-type="inline-math" data-latex="x+1"></span>')
    expect(html).toContain('<div data-type="block-math" data-latex="\\frac{a}{b}"></div>')
    expect(html).toContain('<div data-type="block-math" data-latex="\\sqrt{2}"></div>')
  })

  it('renders tables, headings, lists and GitHub alerts as coloured boxes', () => {
    const html = markdownToDocumentHtml('# Titolo\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n- uno\n- due\n\n> [!TIP]\n> Usa `len()`.')
    expect(html).toContain('<h1>Titolo</h1>')
    expect(html).toContain('<thead><tr><th><p>a</p></th><th><p>b</p></th></tr></thead>')
    expect(html).toContain('<ul>')
    expect(html).toContain('<div data-callout="tip"><p>Usa <code>len()</code>.</p></div>')
  })

  it('inline conversion drops the wrapping paragraph', () => {
    expect(markdownInlineToDocumentHtml('**Lista** con $n$ elementi')).toBe('<strong>Lista</strong> con <span data-type="inline-math" data-latex="n"></span> elementi')
  })
})

describe('dispensa fields keep code untouched', () => {
  it('does not turn LaTeX inside code into formulas', () => {
    const html = markdownToDocumentHtml('```latex\n\\(x\\)\n```\n\nCosta $20 e poi $30.')
    expect(html).toContain('<pre><code class="language-latex">\\(x\\)</code></pre>')
    expect(html).not.toContain('data-type')
  })
})
