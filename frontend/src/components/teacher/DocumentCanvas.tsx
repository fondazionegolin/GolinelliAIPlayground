import { buildBrochureHtml, buildBrochureHtmlFromPayload } from './brochureTemplate'
import { useState, useCallback, useEffect, useMemo, useRef, type ReactNode } from 'react'
import { X, Layout, FileText, GripVertical, Share2, Check, Download, Loader2, BarChart2, Maximize2, Minimize2, ImagePlus, Presentation, FileCode2, FileDown, FileEdit, Send, ChevronDown } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { useToast } from '@/components/ui/use-toast'
import { ToastAction } from '@/components/ui/toast'
import { useNavigate } from 'react-router-dom'
import { InteractiveHtmlFrame } from '@/components/documents/InteractiveHtmlFrame'
import { chatApi, filesApi, llmApi, teacherApi } from '@/lib/api'
import { generatedDocAgentSource, generatedDocToDocumentHtml, printableHtml, safeFileName } from '@/lib/generatedDocConvert'
import type { ResearchAgent, ResearchRound } from '@/components/teacher/ResearchPanel'
import { buildReportHtml, parseBrochurePayload, parseDispensaPayload, parseReportPayload } from '@/components/teacher/reportTemplates'
import { tl } from '@/i18n/tl'
import { DOC_MARKDOWN_CSS, mdBlock, mdInline, resolveDocImages, withMarkdownFixup, type DocImage } from '@/lib/docMarkdown'
import DocImagePanel from '@/components/teacher/DocImagePanel'
import SessionTargetDialog from '@/components/teacher/SessionTargetDialog'
import { readTeacherCurrentSession } from '@/lib/teacherCurrentSession'

// Toolbar pills — homogeneous with the main navbar (shared --selection-* tokens).
const TOOLBAR_PILL = 'ui-control-label inline-flex items-center gap-1 h-7 rounded-[var(--selection-radius)] border px-2.5 transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--selection-border-hover)] disabled:opacity-50'
const TOOLBAR_PILL_INACTIVE = 'border-transparent text-slate-600 hover:border-[color:var(--selection-border)] hover:bg-[image:var(--selection-bg)] hover:text-[var(--selection-text)]'
const TOOLBAR_PILL_ACTIVE = 'bg-[image:var(--selection-active-bg)] text-[var(--selection-active-text)] border-[color:var(--selection-border-hover)] shadow-[var(--selection-shadow)]'

export interface GeneratedDoc {
  type: 'brochure' | 'dispensa' | 'report' | 'html_page' | 'research'
  content: string
  version: number
  title: string
  /** Deep research only: sources numbered as cited in the markdown, and the trace of the sub-agents' run. */
  sources?: { n: number; url: string; title: string }[]
  run?: { agents: ResearchAgent[]; rounds: ResearchRound[] }
  /** Teacher images (AI / upload / PDF) referenced from the content as `img:ID`. */
  images?: DocImage[]
}

export interface SessionOption {
  id: string
  title: string
  class_name: string
}

interface DocumentCanvasProps {
  doc: GeneratedDoc
  onClose: () => void
  onRequestEdit?: (instruction: string) => void
  sessions?: SessionOption[]
  authorName?: string
  /** Persist edits made inside the canvas (e.g. inserted images). */
  onDocChange?: (doc: GeneratedDoc) => void
  /** A copy was saved in Documenti as an editable document or slide deck (the chat can show a card for it). */
  onConverted?: (result: ConvertedDoc) => void
}

export interface ConvertedDoc {
  kind: 'document' | 'presentation'
  draftId: string
  title: string
  slideCount?: number
}

type MenuId = 'download' | 'convert' | 'share' | null

// ─── Dispensa template ──────────────────────────────────────────────────────

const DISPENSA_CSS = `
*{box-sizing:border-box;margin:0;padding:0}
html{scroll-behavior:smooth}
body{font-family:'Inter',sans-serif;background:#f7f5f8;color:#1a1a2e;line-height:1.78;font-size:15px}

#progress-bar{position:fixed;top:0;left:0;height:3px;width:0%;background:linear-gradient(90deg,#fe004d,#f29db8);z-index:9999;transition:width .1s linear}

.layout{display:flex;min-height:100vh}

.sidebar{width:240px;flex-shrink:0;background:linear-gradient(180deg,#1a1a2e 0%,#232340 100%);position:sticky;top:0;height:100vh;overflow-y:auto;padding:22px 0 40px;z-index:100}
.sidebar-logo{padding:0 18px 18px;border-bottom:1px solid rgba(255,255,255,.1);margin-bottom:16px}
.sidebar-logo .badge{background:#fe004d;color:#fff;font-size:9px;font-weight:700;text-transform:uppercase;letter-spacing:1.5px;padding:4px 10px;border-radius:20px;display:inline-block;margin-bottom:8px;box-shadow:0 10px 24px rgba(232,92,141,.25)}
.sidebar-logo h2{color:#fff;font-size:12px;font-weight:600;line-height:1.4;opacity:.9}
.sidebar-section{padding:10px 18px 4px;color:rgba(255,255,255,.3);font-size:9px;font-weight:700;text-transform:uppercase;letter-spacing:1.5px}
.sidebar nav a{display:flex;align-items:center;gap:8px;padding:8px 18px;color:rgba(255,255,255,.64);text-decoration:none;font-size:12px;font-weight:500;border-left:3px solid transparent;transition:all .2s}
.sidebar nav a:hover,.sidebar nav a.active{color:#fff;background:rgba(255,255,255,.08);border-left-color:#fe004d}
.sidebar nav a .sn{background:rgba(255,255,255,.12);color:#f3a2be;font-size:9px;font-weight:700;width:20px;height:20px;border-radius:50%;display:flex;align-items:center;justify-content:center;flex-shrink:0;font-family:'JetBrains Mono',monospace}

.main{flex:1;min-width:0;padding-bottom:80px}

.hero{background:
linear-gradient(135deg,#1a1a2e 0%,#2a2346 52%,#fe004d 180%);
padding:64px 56px 54px;position:relative;overflow:hidden}
.hero::before{content:'';position:absolute;top:-40px;right:-40px;width:350px;height:350px;background:radial-gradient(circle,rgba(232,92,141,.2) 0%,transparent 70%);pointer-events:none}
.hero::after{content:'';position:absolute;left:8%;bottom:-120px;width:420px;height:220px;background:radial-gradient(circle,rgba(255,255,255,.12) 0%,transparent 72%);pointer-events:none}
.hero-badge{display:inline-flex;align-items:center;gap:6px;background:rgba(255,255,255,.12);border:1px solid rgba(255,255,255,.2);color:#ffd2e1;padding:5px 14px;border-radius:30px;font-size:11px;font-weight:600;letter-spacing:.8px;text-transform:uppercase;margin-bottom:22px}
.hero h1{font-size:2.9em;font-weight:800;color:#fff;line-height:1.12;margin-bottom:14px;max-width:720px}
.hero h1 span{color:#ffb9d0}
.hero-sub{font-size:1.1em;color:rgba(255,255,255,.7);margin-bottom:28px;max-width:560px;font-weight:300;line-height:1.6}
.hero-meta{display:flex;gap:20px;flex-wrap:wrap}
.hero-meta-item{display:flex;flex-direction:column;gap:2px}
.hero-meta-item .label{font-size:9px;text-transform:uppercase;letter-spacing:1.2px;color:rgba(255,255,255,.35);font-weight:600}
.hero-meta-item .value{font-size:12px;color:rgba(255,255,255,.82);font-weight:500}

.content{padding:44px 56px;max-width:960px}

.abstract-box{background:#fff;border:1px solid #efdbe4;border-radius:18px;padding:30px 34px;margin-bottom:40px;box-shadow:0 12px 34px rgba(26,26,46,.06)}
.abstract-box h3{font-size:10px;text-transform:uppercase;letter-spacing:2px;color:#a94f66;font-weight:700;margin-bottom:14px}
.abstract-box p{color:#5c5968;font-size:14px;line-height:1.8;margin-bottom:16px}
.abstract-box ol{padding-left:18px}
.abstract-box ol li{color:#1a1a2e;font-size:13.5px;margin-bottom:5px;font-weight:500}

.section-header{display:flex;align-items:center;gap:14px;margin-bottom:28px;padding-bottom:18px;border-bottom:2px solid #f1d9e4}
.section-num{font-family:'JetBrains Mono',monospace;font-size:12px;font-weight:700;color:#fff;background:#fe004d;padding:6px 12px;border-radius:999px;letter-spacing:1px;box-shadow:0 10px 24px rgba(232,92,141,.18)}
.section-header h2{font-size:1.82em;font-weight:750;color:#1a1a2e;line-height:1.2}

section{margin-bottom:56px;scroll-margin-top:20px}
.content p{margin-bottom:16px;color:#3f4657;line-height:1.9}
.content h3{font-size:1.08em;font-weight:700;color:#1a1a2e;margin:24px 0 10px;padding-left:10px;border-left:3px solid #fe004d}
.content ul,.content ol{padding-left:22px;margin-bottom:16px}
.content ul li,.content ol li{margin-bottom:7px;line-height:1.7;color:#3f4657}
.content ul li strong,.content ol li strong{color:#1a1a2e}

.definition-box,.theorem-box,.example-box,.warning-box,.exercise-box,.note-box{border-radius:8px;padding:18px 20px;margin:20px 0}
.box-label{font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:1.5px;margin-bottom:8px;display:flex;align-items:center;gap:5px}
.box-title{font-size:14px;font-weight:700;margin-bottom:8px;color:#1a1a2e}
.definition-box{background:#eef6ff;border-left:4px solid #4c8eda}
.definition-box .box-label{color:#326baf}
.theorem-box{background:#f7efff;border-left:4px solid #9b68d4}
.theorem-box .box-label{color:#7f46bc}
.example-box{background:#edf9f3;border-left:4px solid #30a36b}
.example-box .box-label{color:#22804f}
.warning-box{background:#fff5fa;border-left:4px solid #fe004d}
.warning-box .box-label{color:#b73e68}
.exercise-box{background:#fff4ec;border-left:4px solid #f19b61}
.exercise-box .box-label{color:#b06227}
.note-box{background:#f3f1fb;border-left:4px solid #6d6ad9}
.note-box .box-label{color:#5450b6}
.exercise-box details{margin-top:12px}
.exercise-box details summary{cursor:pointer;font-weight:600;color:#d94f1e;font-size:13px;padding:7px 0;user-select:none}
.solution-content{background:rgba(255,255,255,.7);border-radius:6px;padding:12px 14px;margin-top:6px}

.summary-card{background:linear-gradient(135deg,#1a1a2e,#34345b);border-radius:16px;padding:22px 26px;margin:24px 0;color:#fff;box-shadow:0 16px 30px rgba(26,26,46,.18)}
.summary-title{font-size:11px;text-transform:uppercase;letter-spacing:1.5px;font-weight:700;color:#ffb9d0;margin-bottom:14px}
.summary-card ul{padding-left:0;list-style:none}
.summary-card ul li{padding:5px 0 5px 18px;position:relative;color:rgba(255,255,255,.88);font-size:13.5px;border-bottom:1px solid rgba(255,255,255,.07)}
.summary-card ul li:last-child{border-bottom:none}
.summary-card ul li::before{content:'▸';position:absolute;left:0;color:#ffb9d0;font-size:12px}

.data-table{width:100%;border-collapse:collapse;margin:20px 0;font-size:13.5px;border-radius:14px;overflow:hidden;box-shadow:0 8px 24px rgba(26,26,46,.07)}
.data-table thead{background:#1a1a2e;color:#fff}
.data-table th{padding:11px 14px;text-align:left;font-weight:600;font-size:12px;letter-spacing:.5px}
.data-table td{padding:10px 14px;border-bottom:1px solid #f4e7ee;color:#3f4657}
.data-table tbody tr:nth-child(even){background:#fff8fb}
.data-table tbody tr:hover{background:#fdebf2}

.formula-block{background:#1a1a2e;border-radius:14px;padding:18px 24px;margin:20px 0;text-align:center;overflow-x:auto}
.formula-block .MJX-TEX{color:#fff!important}

.ref-list{list-style:none;padding:0}
.ref-list li{padding:10px 0;border-bottom:1px solid #f1d9e4;color:#3f4657;font-size:14px;line-height:1.6}
.ref-list li:last-child{border-bottom:none}
.ref-list li strong{color:#1a1a2e}

/* Phones: the index becomes a sticky strip above the text. */
@media (max-width:760px){
  .layout{display:block}
  .sidebar{width:auto;height:auto;position:sticky;top:0;padding:8px 0;overflow-x:auto;overflow-y:hidden;white-space:nowrap}
  .sidebar-logo,.sidebar-section{display:none}
  .sidebar nav{display:flex}
  .sidebar nav a{border-left:none;border-bottom:3px solid transparent;padding:6px 12px}
  .sidebar nav a.active{border-bottom-color:#fe004d}
  .hero{padding:36px 22px 30px}
  .hero h1{font-size:2em}
  .content{padding:28px 20px}
}

/* Paper: no index or progress bar, light hero, open solutions, boxes kept whole. */
@page{size:A4;margin:16mm 14mm}
@media print{
  body{background:#fff;font-size:11.5pt;line-height:1.6}
  #progress-bar,.sidebar{display:none!important}
  .layout{display:block}
  .main{padding-bottom:0}
  .hero{background:none!important;padding:0 0 14pt;border-bottom:2pt solid #1a1a2e;margin-bottom:18pt}
  .hero::before,.hero::after{display:none}
  .hero-badge{background:none;border:1px solid #999;color:#444}
  .hero h1,.hero h1 span{color:#1a1a2e}
  .hero-sub{color:#444}
  .hero-meta-item .label{color:#777}
  .hero-meta-item .value{color:#222}
  .content{padding:0;max-width:none}
  section{margin-bottom:22pt}
  .section-header{break-after:avoid}
  h2,h3,.box-title{break-after:avoid}
  .abstract-box,.definition-box,.theorem-box,.example-box,.warning-box,.exercise-box,.note-box,.summary-card,.data-table,.formula-block{break-inside:avoid;box-shadow:none}
  .summary-card{background:#f3f3f6!important;color:#1a1a2e;border:1px solid #ccc}
  .summary-card ul li{color:#1a1a2e;border-bottom-color:#ddd}
  .summary-title,.summary-card ul li::before{color:#a94f66}
  .formula-block{background:#f6f6f8}
  .formula-block .MJX-TEX{color:#1a1a2e!important}
  .data-table thead{background:#eee;color:#1a1a2e}
  .exercise-box details>*:not(summary){display:block}
  a{color:inherit;text-decoration:none}
}
${DOC_MARKDOWN_CSS}
`

const DISPENSA_JS = `
(function(){
  var bar=document.getElementById('progress-bar');
  function upd(){if(!bar)return;var h=document.documentElement;var pct=(h.scrollTop||document.body.scrollTop)/(h.scrollHeight-h.clientHeight)*100;bar.style.width=pct+'%'}
  window.addEventListener('scroll',upd,{passive:true});
  var links=document.querySelectorAll('.sidebar nav a');
  var secs=document.querySelectorAll('section[id]');
  function hi(){var sy=window.scrollY+80;secs.forEach(function(s){if(s.offsetTop<=sy&&s.offsetTop+s.offsetHeight>sy){links.forEach(function(l){l.classList.toggle('active',l.getAttribute('href')==='#'+s.id)})}});}
  window.addEventListener('scroll',hi,{passive:true});
})();
`

function buildDispensaHtml(sections: string, docTitle: string, authorName?: string): string {
  // Extract TITLE/SUBTITLE comment from sections
  const titleMatch = sections.match(/<!--\s*TITLE:\s*([^|]+?)\s*\|\s*SUBTITLE:\s*([^-]+?)\s*-->/)
  const title = titleMatch ? titleMatch[1].trim() : docTitle
  const subtitle = titleMatch ? titleMatch[2].trim() : tl("Dispensa generata con Claude AI")
  // Strip that comment from content
  const cleanSections = sections.replace(/<!--\s*TITLE:[^>]*?-->/i, '').trim()

  // Build nav from section headers
  const sectionMatches = [...cleanSections.matchAll(/<section[^>]+id="([^"]+)"[\s\S]*?<h2[^>]*>([\s\S]*?)<\/h2>/gi)]
  const navItems = sectionMatches.map(([, id, h2raw]) => {
    const num = id.replace(/\D/g, '').padStart(2, '0')
    const label = h2raw.replace(/<[^>]+>/g, '').trim()
    return `<a href="#${id}"><span class="sn">${num}</span>${label}</a>`
  }).join('\n')

  return `<!DOCTYPE html>
<html lang="it">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1.0">
<title>${title}</title>
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600;700;800&family=JetBrains+Mono:wght@400;600&display=swap" rel="stylesheet">
<script>window.MathJax={tex:{inlineMath:[['\\\\(','\\\\)']],displayMath:[['\\\\[','\\\\]']]},startup:{typeset:true}};</script>
<script async src="https://cdn.jsdelivr.net/npm/mathjax@3/es5/tex-mml-chtml.js"></script>
<style>${DISPENSA_CSS}</style>
</head>
<body>
<div id="progress-bar"></div>
<div class="layout">
  <aside class="sidebar">
    <div class="sidebar-logo">
      <div class="badge">Dispensa AI</div>
      <h2>${title}</h2>
    </div>
    <div class="sidebar-section">Indice</div>
    <nav>${navItems}</nav>
  </aside>
  <div class="main">
    <div class="hero">
      <div class="hero-badge">📄 Dispensa Universitaria</div>
      <h1><span>${title}</span></h1>
      <p class="hero-sub">${subtitle}</p>
      <div class="hero-meta">
        <div class="hero-meta-item"><span class="label">Autore</span><span class="value">${authorName || 'Docente'} · AI collaborator</span></div>
        <div class="hero-meta-item"><span class="label">Anno</span><span class="value">2026</span></div>
        <div class="hero-meta-item"><span class="label">Formato</span><span class="value">HTML + MathJax</span></div>
      </div>
    </div>
    <div class="content">
      ${cleanSections}
    </div>
  </div>
</div>
<script>${DISPENSA_JS}</script>
</body>
</html>`
}

function buildDispensaHtmlFromPayload(raw: string, docTitle: string, authorName?: string): string | null {
  const payload = parseDispensaPayload(raw)
  if (!payload) return null

  const objectivesHtml = payload.objectives && payload.objectives.length > 0
    ? `
      <div class="abstract-box">
        <h3>Obiettivi</h3>
        <ol>${payload.objectives.map((objective) => `<li>${mdInline(objective)}</li>`).join('')}</ol>
      </div>
    `
    : ''

  const blockMeta = {
    definition: { className: 'definition-box', label: tl("📘 Definizione") },
    theorem: { className: 'theorem-box', label: tl("📐 Teorema") },
    example: { className: 'example-box', label: tl("💡 Esempio") },
    warning: { className: 'warning-box', label: tl("⚠️ Attenzione") },
    note: { className: 'note-box', label: tl("📝 Nota") },
  } as const

  const sections = payload.sections.map((section, index) => `
    <section id="${section.id || `s${index + 1}`}">
      <div class="section-header">
        <span class="section-num">${String(index + 1).padStart(2, '0')}</span>
        <h2>${mdInline(section.title)}</h2>
      </div>
      ${mdBlock(section.intro)}
      ${(section.blocks || []).map((block) => {
        const meta = blockMeta[block.kind]
        return `
          <div class="${meta.className}">
            <div class="box-label">${meta.label}</div>
            <div class="box-title">${mdInline(block.title)}</div>
            ${mdBlock(block.content)}
          </div>
        `
      }).join('')}
      ${section.table ? `
        <table class="data-table">
          <thead><tr>${section.table.columns.map((column) => `<th>${mdInline(column)}</th>`).join('')}</tr></thead>
          <tbody>${section.table.rows.map((row) => `<tr>${row.map((cell) => `<td>${mdInline(cell)}</td>`).join('')}</tr>`).join('')}</tbody>
        </table>
      ` : ''}
      ${(section.bulletPoints || []).length > 0 ? `<ul>${section.bulletPoints!.map((point) => `<li>${mdInline(point)}</li>`).join('')}</ul>` : ''}
      ${(section.summaryPoints || []).length > 0 ? `
        <div class="summary-card">
          <div class="summary-title">🎯 Punti chiave</div>
          <ul>${section.summaryPoints!.map((point) => `<li>${mdInline(point)}</li>`).join('')}</ul>
        </div>
      ` : ''}
    </section>
  `).join('')

  const exercisesSection = payload.exercises && payload.exercises.length > 0
    ? `
      <section id="s9">
        <div class="section-header">
          <span class="section-num">09</span>
          <h2>Esercizi</h2>
        </div>
        ${payload.exercises.map((exercise) => `
          <div class="exercise-box">
            <div class="box-label">✏️ Esercizio</div>
            <div class="box-title">${mdInline(exercise.title)}</div>
            ${mdBlock(exercise.prompt)}
            ${exercise.solution ? `<details><summary>💡 Soluzione</summary><div class="solution-content">${mdBlock(exercise.solution)}</div></details>` : ''}
          </div>
        `).join('')}
      </section>
    `
    : ''

  const referencesSection = payload.references && payload.references.length > 0
    ? `
      <section id="s10">
        <div class="section-header">
          <span class="section-num">10</span>
          <h2>Riferimenti</h2>
        </div>
        <ul class="ref-list">${payload.references.map((reference) => `<li>${mdInline(reference)}</li>`).join('')}</ul>
      </section>
    `
    : ''

  const allSections = `
    <div class="abstract-box">
      <h3>Abstract</h3>
      ${mdBlock(payload.abstract)}
    </div>
    ${objectivesHtml}
    ${sections}
    ${exercisesSection}
    ${referencesSection}
  `

  return buildDispensaHtml(`<!-- TITLE: ${payload.title} | SUBTITLE: ${payload.subtitle} -->${allSections}`, docTitle, authorName)
}

// ─── Brochure template ────────────────────────────────────────────────────────

// ─── Extract sections from content (strip code fences) ────────────────────────

function extractSections(raw: string): string {
  const s = raw.trim()
  const openMatch = s.match(/^```(?:html?)?\s*\n?/im)
  if (openMatch && openMatch.index !== undefined) {
    const innerStart = openMatch.index + openMatch[0].length
    const closingIdx = s.lastIndexOf('\n```')
    if (closingIdx > innerStart) {
      return s.substring(innerStart, closingIdx).trim()
    }
  }
  return s
}

// ─── Component ────────────────────────────────────────────────────────────────

export default function DocumentCanvas({ doc, onClose, sessions = [], authorName, onDocChange, onConverted }: DocumentCanvasProps) {
  const { toast } = useToast()
  const navigate = useNavigate()
  const rootRef = useRef<HTMLDivElement>(null)
  const [fullscreen, setFullscreen] = useState(false)
  const [showImages, setShowImages] = useState(false)

  // Native Fullscreen API: keeps the iframe mounted (no reload of the interactive page) and ignores transformed ancestors.
  useEffect(() => {
    const sync = () => setFullscreen(document.fullscreenElement === rootRef.current)
    document.addEventListener('fullscreenchange', sync)
    return () => document.removeEventListener('fullscreenchange', sync)
  }, [])
  const toggleFullscreen = useCallback(async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen()
      else await rootRef.current?.requestFullscreen()
    } catch {
      toast({ title: tl("Schermo intero non disponibile"), variant: 'destructive' })
    }
  }, [toast])
  const previewRef = useRef<HTMLIFrameElement>(null)
  const [exportingPdf, setExportingPdf] = useState(false)
  const [showSource, setShowSource] = useState(false)
  const [openMenu, setOpenMenu] = useState<MenuId>(null)
  const [converting, setConverting] = useState<ConvertedDoc['kind'] | null>(null)
  const toggleMenu = (menu: Exclude<MenuId, null>) => setOpenMenu(current => current === menu ? null : menu)
  useEffect(() => {
    if (!openMenu) return
    const close = (event: MouseEvent) => {
      if (!(event.target as Element | null)?.closest?.('[data-canvas-menu]')) setOpenMenu(null)
    }
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpenMenu(null) }
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', onKey) }
  }, [openMenu])
  const [sharingSessionId, setSharingSessionId] = useState<string | null>(null)
  const [choosingSession, setChoosingSession] = useState(false)
  const currentSession = readTeacherCurrentSession()
  const [sharedSessionIds, setSharedSessionIds] = useState<Set<string>>(new Set())

  // Build final renderable HTML
  const baseHtml = useMemo(() => {
    const trimmed = doc.content.trim()
    if (/^(?:<!doctype\s+html|<html)/i.test(trimmed)) return trimmed
    if (doc.type === 'html_page') return extractSections(doc.content)
    if (doc.type === 'brochure') {
      return buildBrochureHtmlFromPayload(doc.content, doc.title || 'Brochure')
        || buildBrochureHtml(extractSections(doc.content), doc.title || 'Brochure')
    }
    if (doc.type === 'report') {
      return buildReportHtml(doc.content, doc.title || 'Report')
    } else {
      return buildDispensaHtmlFromPayload(doc.content, doc.title || tl("Dispensa"), authorName)
        || buildDispensaHtml(extractSections(doc.content), doc.title || tl("Dispensa"), authorName)
    }
  }, [authorName, doc])

  // Stray markdown is rendered inside the page; image ids are swapped for the stored pictures.
  const renderedHtml = useMemo(() => {
    const withMd = doc.type === 'html_page' || doc.type === 'dispensa' ? withMarkdownFixup(baseHtml) : baseHtml
    return resolveDocImages(withMd, doc.images)
  }, [baseHtml, doc.images, doc.type])

  // Raw content for source view (sections only)
  const sourceContent = useMemo(() => {
    if (doc.type === 'report') {
      const parsed = parseReportPayload(doc.content)
      return parsed ? JSON.stringify(parsed, null, 2) : doc.content
    }
    if (doc.type === 'brochure') {
      const parsed = parseBrochurePayload(doc.content)
      return parsed ? JSON.stringify(parsed, null, 2) : extractSections(doc.content)
    }
    const parsed = parseDispensaPayload(doc.content)
    return parsed ? JSON.stringify(parsed, null, 2) : extractSections(doc.content)
  }, [doc])

  // Interactive pages are titled after the request that made them («genera una pagina…»): their own <title> reads better.
  const docTitle = useMemo(() => {
    const ownTitle = /<title[^>]*>([^<]{2,140})<\/title>/i.exec(baseHtml)?.[1]?.replace(/\s+/g, ' ').trim()
    return doc.type === 'html_page' && ownTitle ? ownTitle : doc.title
  }, [baseHtml, doc.title, doc.type])
  const docKindLabel = doc.type === 'brochure' ? 'Brochure' : doc.type === 'report' ? tl("Report") : doc.type === 'html_page' ? tl("Pagina interattiva") : tl("Dispensa")
  const baseName = safeFileName(docTitle, docKindLabel)
  // Handouts and pages are printed on A4 pages; a brochure keeps its continuous web layout.
  const pagedPdf = doc.type !== 'brochure'

  const renderPdf = useCallback(async (): Promise<Blob> => {
    const response = await filesApi.exportDocument({
      title: docTitle || docKindLabel, target_format: 'pdf',
      content_json: JSON.stringify({ type: 'html_v1', htmlContent: printableHtml(renderedHtml), paged: pagedPdf,
        viewport: { width: previewRef.current?.clientWidth || 880, height: previewRef.current?.clientHeight || 900 },
      }),
    })
    return response.data as Blob
  }, [docTitle, docKindLabel, pagedPdf, renderedHtml])

  const saveBlob = (blob: Blob, filename: string) => {
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url; link.download = filename
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  const downloadPdf = async () => {
    setOpenMenu(null)
    if (exportingPdf) return
    setExportingPdf(true)
    try {
      saveBlob(await renderPdf(), `${baseName}.pdf`)
    } catch {
      toast({ title: tl("Esportazione PDF non riuscita"), description: tl("Riprova tra poco."), variant: 'destructive' })
    } finally { setExportingPdf(false) }
  }

  const downloadHtml = () => {
    setOpenMenu(null)
    saveBlob(new Blob([renderedHtml], { type: 'text/html;charset=utf-8' }), `${baseName}.html`)
  }

  const openConverted = (result: ConvertedDoc) => navigate(`/teacher/documents?open=${encodeURIComponent(result.draftId)}`)

  const convert = async (kind: ConvertedDoc['kind']) => {
    setOpenMenu(null)
    if (converting) return
    setConverting(kind)
    const title = docTitle || docKindLabel
    try {
      let result: ConvertedDoc
      if (kind === 'document') {
        const response = await teacherApi.createDocumentDraft({
          title, doc_type: 'document',
          content_json: JSON.stringify({ type: 'document_v1', htmlContent: generatedDocToDocumentHtml(renderedHtml, title) }),
        })
        result = { kind, draftId: String(response.data?.id || ''), title }
      } else {
        const material = generatedDocAgentSource(renderedHtml)
        const response = await llmApi.presentationAgent({
          prompt: [
            tl("Trasforma questo materiale didattico in una presentazione completa per la classe, da proiettare e studiare."),
            tl("Requisiti: 8-14 slide. Copertina con titolo e sottotitolo; slide «Di cosa parliamo» con gli obiettivi; una slide per ogni concetto o evento chiave con titolo informativo e 3-5 punti concreti (date, nomi, cause, conseguenze, esempi); una linea del tempo o uno schema se il tema ha una sequenza; una slide di sintesi con i punti chiave; una slide finale con 2-3 domande o un esercizio."),
            tl("Usa solo i contenuti forniti, senza inventare fatti. Testi brevi ma completi: ogni slide deve stare in piedi da sola."),
            '',
            tl("TITOLO: {0}", title),
            '',
            tl("CONTENUTO:"),
            material,
          ].join('\n'),
          mode: 'create', format: '16:9', dims: { width: 960, height: 540 },
        })
        const deck = response.data as { title?: string; format?: string; slides?: Array<Record<string, unknown>>; theme?: Record<string, unknown> }
        if (!Array.isArray(deck.slides) || deck.slides.length === 0) throw new Error(tl("La generazione non ha prodotto slide modificabili."))
        const deckTitle = deck.title?.trim() || title
        const saved = await teacherApi.createDocumentDraft({
          title: deckTitle, doc_type: 'presentation',
          content_json: JSON.stringify({ type: 'presentation_v2', format: deck.format || '16:9', title: deckTitle, slides: deck.slides, ...(deck.theme ? { theme: deck.theme } : {}) }),
        })
        result = { kind, draftId: String(saved.data?.id || ''), title: deckTitle, slideCount: deck.slides.length }
      }
      if (!result.draftId) throw new Error(tl("Salvataggio nei Documenti non riuscito."))
      onConverted?.(result)
      toast({
        title: kind === 'document' ? tl("Documento modificabile creato") : tl("Presentazione creata"),
        description: tl("«{0}» è nei tuoi Documenti.", result.title),
        action: <ToastAction altText={tl("Apri nei Documenti")} onClick={() => openConverted(result)}>{tl("Apri")}</ToastAction>,
      })
    } catch (error) {
      toast({ title: tl("Conversione non riuscita"), description: error instanceof Error ? error.message : tl("Riprova tra poco."), variant: 'destructive' })
    } finally {
      setConverting(null)
    }
  }

  const handleDragStart = useCallback((e: React.DragEvent) => {
    const filename = doc.type === 'brochure'
      ? `brochure_v${doc.version}.html`
      : doc.type === 'report'
        ? `report_v${doc.version}.html`
        : `dispensa_v${doc.version}.html`
    e.dataTransfer.setData('application/x-chatbot-document', JSON.stringify({
      type: doc.type,
      content: renderedHtml,
      filename,
      title: doc.title,
      mimeType: 'text/html',
    }))
    e.dataTransfer.effectAllowed = 'copy'
  }, [doc, renderedHtml])

  /**
   * Publishing creates a lesson in the session's Documenti: students get a clickable notice in the class chat,
   * the interactive page to browse, and the A4 PDF to download, print or read offline.
   */
  const shareToSession = useCallback(async (sessionId: string) => {
    setSharingSessionId(sessionId)
    setOpenMenu(null)
    const targetSession = sessions.find((s) => s.id === sessionId) || (currentSession?.id === sessionId ? { title: currentSession.name } : null)
    const title = docTitle || docKindLabel
    try {
      let pdfUrl = ''
      try {
        const pdf = new File([await renderPdf()], `${baseName}.pdf`, { type: 'application/pdf' })
        pdfUrl = (await chatApi.uploadFiles(sessionId, [pdf])).data?.urls?.[0] || ''
      } catch (error) {
        console.warn('PDF for the published page not created', error)
      }
      await teacherApi.createTask(sessionId, {
        title,
        description: docKindLabel,
        task_type: 'lesson',
        content_json: JSON.stringify({
          type: 'html_v1', htmlContent: renderedHtml, filename: `${baseName}.html`,
          ...(pdfUrl ? { pdfUrl, pdfFilename: `${baseName}.pdf` } : {}),
          source: { kind: doc.type, version: doc.version },
        }),
      })
      setSharedSessionIds(prev => new Set([...prev, sessionId]))
      toast({
        title: tl("Pubblicato nella sessione"),
        description: pdfUrl
          ? tl("{0}: gli studenti ricevono il link in chat e trovano pagina interattiva e PDF in Documenti.", targetSession?.title || tl("la classe"))
          : tl("{0}: gli studenti ricevono il link in chat. Il PDF non è stato creato: riprova più tardi da Scarica.", targetSession?.title || tl("la classe")),
        className: 'border-emerald-200 bg-emerald-50 text-emerald-950 shadow-lg shadow-emerald-950/10',
        action: <ToastAction altText={tl("Apri la sessione")} onClick={() => navigate(`/teacher/sessions/${sessionId}?tab=documents`)}>{tl("Apri")}</ToastAction>,
      })
    } catch (e) {
      console.error('Share failed', e)
      toast({
        title: tl("Pubblicazione fallita"),
        description: tl("Non sono riuscito a pubblicare il documento nella sessione."),
        variant: 'destructive',
        className: 'shadow-lg',
      })
    } finally {
      setSharingSessionId(null)
    }
  }, [baseName, currentSession, docTitle, doc.type, doc.version, docKindLabel, navigate, renderPdf, renderedHtml, sessions, toast])

  const isDispensa = doc.type === 'dispensa'
  const isReport = doc.type === 'report'
  const iconBg = isReport
    ? 'bg-sky-100 text-sky-700'
    : isDispensa
      ? 'bg-amber-100 text-amber-700'
      : 'bg-fuchsia-100 text-fuchsia-700'
  const Icon = isReport ? BarChart2 : (isDispensa ? FileText : Layout)

  return (
    <div ref={rootRef} className="relative flex flex-col h-full bg-slate-50 border-l border-slate-200 overflow-hidden">
      {/* Header */}
      <div
        className="flex items-center gap-2 px-4 py-3 bg-white border-b border-slate-200 shrink-0"
        draggable
        onDragStart={handleDragStart}
        title={tl("Trascina nella chat di classe per condividere")}
        style={{ cursor: 'grab' }}
      >
        <GripVertical className="h-4 w-4 text-slate-300 flex-shrink-0" />
        <div className="flex items-center gap-2 flex-1 min-w-0">
          <div className={`w-7 h-7 rounded-lg flex items-center justify-center ${iconBg}`}>
            <Icon className="h-3.5 w-3.5" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="text-sm font-semibold text-slate-800 truncate">
                {docTitle || (isReport ? tl("Report interattivo") : isDispensa ? tl("Dispensa") : 'Brochure')}
              </span>
              <span className="text-[10px] bg-slate-100 text-slate-500 px-1.5 py-0.5 rounded-full font-mono shrink-0">
                v{doc.version}
              </span>
            </div>
            <div className="text-[10px] text-slate-400">
              {isReport ? tl("Dashboard HTML interattiva") : (isDispensa ? tl("Dispensa HTML interattiva") : tl("Brochure HTML interattiva"))}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            onClick={() => setShowSource(v => !v)}
            className={`${TOOLBAR_PILL} ${showSource ? TOOLBAR_PILL_ACTIVE : TOOLBAR_PILL_INACTIVE}`}
          >
            {showSource ? 'Anteprima' : tl("Sorgente")}
          </button>

          {onDocChange && (doc.type === 'html_page' || doc.type === 'dispensa') && (
            <button
              onClick={() => setShowImages(v => !v)}
              className={`${TOOLBAR_PILL} ${showImages ? TOOLBAR_PILL_ACTIVE : TOOLBAR_PILL_INACTIVE}`}
              aria-pressed={showImages}
            >
              <ImagePlus className="h-3.5 w-3.5" />{tl("Immagini")}{doc.images?.length ? ` · ${doc.images.length}` : ''}
            </button>
          )}

          <div className="relative" data-canvas-menu>
            <button
              onClick={() => toggleMenu('download')}
              disabled={exportingPdf}
              aria-expanded={openMenu === 'download'}
              className={`${TOOLBAR_PILL} ${openMenu === 'download' ? TOOLBAR_PILL_ACTIVE : TOOLBAR_PILL_INACTIVE}`}
            >
              {exportingPdf ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}{tl("Scarica")}<ChevronDown className="h-3 w-3 opacity-60" />
            </button>
            {openMenu === 'download' && (
              <CanvasMenu>
                <CanvasMenuItem icon={FileDown} label={pagedPdf ? tl("PDF da stampare (A4)") : tl("PDF")} hint={tl("Da leggere offline o stampare e sottolineare")} onClick={() => void downloadPdf()} />
                <CanvasMenuItem icon={FileCode2} label={tl("Pagina interattiva (HTML)")} hint={tl("Si apre nel browser, anche senza piattaforma")} onClick={downloadHtml} />
              </CanvasMenu>
            )}
          </div>

          {doc.type !== 'report' && (
            <div className="relative" data-canvas-menu>
              <button
                onClick={() => toggleMenu('convert')}
                disabled={!!converting}
                aria-expanded={openMenu === 'convert'}
                className={`${TOOLBAR_PILL} ${openMenu === 'convert' ? TOOLBAR_PILL_ACTIVE : TOOLBAR_PILL_INACTIVE}`}
              >
                {converting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileEdit className="h-3.5 w-3.5" />}
                {converting === 'presentation' ? tl("Creo le slide…") : converting ? tl("Converto…") : tl("Converti")}
                {!converting && <ChevronDown className="h-3 w-3 opacity-60" />}
              </button>
              {openMenu === 'convert' && (
                <CanvasMenu>
                  <CanvasMenuItem icon={FileText} label={tl("Documento modificabile")} hint={tl("Copia di testo nei Documenti, da rivedere e impaginare")} onClick={() => void convert('document')} />
                  <CanvasMenuItem icon={Presentation} label={tl("Presentazione")} hint={tl("Slide generate dai contenuti, modificabili in Presentazioni")} onClick={() => void convert('presentation')} />
                </CanvasMenu>
              )}
            </div>
          )}

          <div className="relative flex items-center" data-canvas-menu>
            <button
              onClick={() => (currentSession ? void shareToSession(currentSession.id) : setChoosingSession(true))}
              disabled={!!sharingSessionId}
              title={currentSession ? tl("Pubblica in «{0}» ({1})", currentSession.name, currentSession.className) : tl("Scegli la sessione")}
              className={`${TOOLBAR_PILL} ${TOOLBAR_PILL_ACTIVE} rounded-r-none`}
            >
              {sharingSessionId ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : currentSession && sharedSessionIds.has(currentSession.id) ? <Check className="h-3.5 w-3.5" /> : <Send className="h-3.5 w-3.5" />}
              {currentSession && sharedSessionIds.has(currentSession.id) ? tl("Pubblicato") : tl("Pubblica")}
            </button>
            <button
              onClick={() => toggleMenu('share')}
              disabled={!!sharingSessionId}
              aria-expanded={openMenu === 'share'}
              aria-label={tl("Altre opzioni di pubblicazione")}
              className={`${TOOLBAR_PILL} ${TOOLBAR_PILL_ACTIVE} rounded-l-none border-l-white/30 !px-1.5`}
            >
              <ChevronDown className="h-3 w-3" />
            </button>
            {openMenu === 'share' && (
              <CanvasMenu wide>
                {currentSession && (
                  <CanvasMenuItem icon={Send} label={tl("Pubblica in «{0}»", currentSession.name)} hint={tl("Sessione corrente · {0}", currentSession.className)} onClick={() => void shareToSession(currentSession.id)} />
                )}
                <CanvasMenuItem icon={Share2} label={tl("Pubblica in un'altra sessione…")} hint={tl("Scegli classe e sessione")} onClick={() => { setOpenMenu(null); setChoosingSession(true) }} />
              </CanvasMenu>
            )}
          </div>
          {choosingSession && (
            <SessionTargetDialog
              title={tl("Pubblica in un'altra sessione")}
              description={tl("Gli studenti ricevono il link in chat di classe e trovano il materiale in Documenti.")}
              confirmLabel={tl("Pubblica")}
              currentSessionId={currentSession?.id}
              multiple={false}
              onConfirm={async ([sessionId]) => { if (sessionId) await shareToSession(sessionId) }}
              onClose={() => setChoosingSession(false)}
            />
          )}

          <button
            onClick={() => void toggleFullscreen()}
            className={`${TOOLBAR_PILL} ${TOOLBAR_PILL_INACTIVE} !px-2`}
            aria-label={fullscreen ? tl("Esci da schermo intero") : tl("Schermo intero")}
            title={fullscreen ? tl("Esci da schermo intero") : tl("Schermo intero")}
          >
            {fullscreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
          </button>

          {!fullscreen && (
            <Button variant="ghost" size="sm" onClick={onClose} className="h-7 w-7 p-0 text-slate-400">
              <X className="h-4 w-4" />
            </Button>
          )}
        </div>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-auto">
        {showSource ? (
          <div className="h-full overflow-auto bg-[#1e1e2e] p-4">
            <pre className="text-xs text-green-300 font-mono whitespace-pre-wrap leading-relaxed">
              {sourceContent}
            </pre>
          </div>
        ) : (
          <InteractiveHtmlFrame
            ref={previewRef}
            srcDoc={renderedHtml}
            className="w-full h-full border-0 bg-white"
            title={isReport ? 'Report Preview' : (isDispensa ? tl("Dispensa HTML Preview") : 'Brochure HTML Preview')}
          />
        )}
      </div>

      {showImages && onDocChange && (
        <DocImagePanel doc={doc} onChange={onDocChange} onClose={() => setShowImages(false)} />
      )}

      <div className="px-4 py-2 bg-white border-t border-slate-100 shrink-0">
        <p className="text-[10px] text-slate-400 text-center">
          {tl("Pubblica per inviarla alla classe · Scarica il PDF da stampare · Continua la chat per modifiche")}
        </p>
      </div>
    </div>
  )
}

function CanvasMenu({ children, wide = false }: { children: ReactNode; wide?: boolean }) {
  return (
    <div role="menu" className={`ds-popover absolute right-0 top-full z-50 mt-1 max-h-[60vh] overflow-y-auto p-1.5 ${wide ? 'w-72' : 'w-64'}`}>
      {children}
    </div>
  )
}

function CanvasMenuItem({ icon: ItemIcon, label, hint, onClick }: { icon: typeof Download; label: string; hint?: string; onClick: () => void }) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      className="flex min-h-9 w-full items-start gap-2.5 rounded-[var(--control-radius)] px-3 py-2 text-left text-xs text-[var(--text-primary)] transition-colors hover:bg-[var(--ds-control-hover)] focus-visible:bg-[var(--ds-control-hover)] focus-visible:outline-none"
    >
      <ItemIcon className="mt-0.5 h-3.5 w-3.5 shrink-0 opacity-70" />
      <span className="min-w-0">
        <span className="block truncate font-semibold">{label}</span>
        {hint && <span className="block text-[11px] leading-snug text-[var(--text-secondary)]">{hint}</span>}
      </span>
    </button>
  )
}
