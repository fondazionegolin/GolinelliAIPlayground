import { memo, useEffect, useMemo, useRef, useState } from 'react'
import type { SlideBlock } from '@/components/SlideEditor'
import { SlideVideo } from '@/components/SlideVideo'
import { sanitizeSlideHtml } from '@/lib/sanitizeSlideHtml'
import { textBoxPadding, verticalAlignCss } from '@/lib/slideBlocks'
import { ensureSlideFonts } from '@/lib/slideFonts'
import { sanitizeDocumentHtml } from '@/lib/sanitizeDocumentHtml'
import DocumentTypeBadge, { documentKindMeta, resolveDocumentKind, type DocumentKind } from './DocumentTypeBadge'
import { tl } from '@/i18n/tl'

type ThumbnailType = DocumentKind

interface DocumentThumbnailProps {
  contentJson: string
  type: ThumbnailType
  title: string
  className?: string
  /** Type badge in the top-left corner; on by default so every preview states its file type. */
  showTypeBadge?: boolean
}

export type ParsedContent = {
  format?: 'a4' | '16:9' | '4:3'
  slides?: Array<{ title?: string; blocks?: SlideBlock[]; backgroundColor?: string }>
  htmlContent?: string
  content?: string
  data?: string[][]
  url?: string
  previewImage?: string
  source?: { extension?: string; filename?: string; url?: string }
}

const DIMENSIONS = {
  '16:9': { width: 960, height: 540 },
  '4:3': { width: 800, height: 600 },
  a4: { width: 794, height: 1123 },
}

/** Exact read-only render of a deck's first slide, scaled to fit its container (also used full screen by the presenter). */
export function SlidePreview({ content, title, backdrop = 'bg-slate-100', interactive = false }: { content: ParsedContent; title: string; backdrop?: string; interactive?: boolean }) {
  const hostRef = useRef<HTMLDivElement>(null)
  const [hostSize, setHostSize] = useState({ width: 0, height: 0 })
  const format = content.format && DIMENSIONS[content.format] ? content.format : '16:9'
  const dimensions = DIMENSIONS[format]
  const slide = content.slides?.[0]
  const scale = Math.min(hostSize.width / dimensions.width, hostSize.height / dimensions.height)

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    let frame = 0
    const update = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const width = Math.round(host.clientWidth)
        const height = Math.round(host.clientHeight)
        setHostSize(previous => previous.width === width && previous.height === height ? previous : { width, height })
      })
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(host)
    return () => { cancelAnimationFrame(frame); observer.disconnect() }
  }, [])

  const blocks = useMemo(() => (slide?.blocks || [])
    .map((block, index) => ({ block, index }))
    .sort((a, b) => (a.block.zIndex ?? a.index) - (b.block.zIndex ?? b.index)), [slide?.blocks])

  useEffect(() => { if (slide?.blocks) ensureSlideFonts(slide.blocks) }, [slide?.blocks])

  return (
    <div ref={hostRef} className={`relative h-full w-full overflow-hidden ${backdrop}`}>
      {hostSize.width > 0 && hostSize.height > 0 && (
        <div
          className="theme-keep absolute left-0 top-0 origin-top-left overflow-hidden shadow-inner"
          style={{
            width: dimensions.width,
            height: dimensions.height,
            left: (hostSize.width - dimensions.width * scale) / 2,
            top: (hostSize.height - dimensions.height * scale) / 2,
            transform: `scale(${scale})`,
            backgroundColor: slide?.backgroundColor || '#fff',
          }}
        >
          {slide && !slide.blocks?.some(block => block.type === 'text' || block.type === 'image') && (
            <h3 className="pointer-events-none absolute inset-x-8 top-8 z-10 text-4xl font-semibold text-slate-900">{slide.title || title}</h3>
          )}
          {!slide && (
            <div className="flex h-full items-center justify-center px-16 text-center text-4xl font-semibold text-slate-300">
              {title}
            </div>
          )}
          {blocks.map(({ block, index }) => (
            <div
              key={block.id || index}
              className={`absolute ${block.type === 'line' || (block.type === 'text' && block.style.autoFit === false) ? 'overflow-visible' : 'overflow-hidden'}`}
              style={{
                left: block.x,
                top: block.y,
                width: block.width,
                height: block.height,
                zIndex: block.zIndex ?? index,
                transform: block.rotation ? `rotate(${block.rotation}deg)` : undefined,
                transformOrigin: 'center center',
                ...(block.type === 'text' || block.type === 'image'
                  ? {
                      backgroundColor: block.style.backgroundColor || 'transparent',
                      borderRadius: block.style.borderRadius,
                      ...textBoxPadding(block.style),
                      ...(block.type === 'text' ? verticalAlignCss(block.style.verticalAlign) : {}),
                    }
                  : block.type === 'rectangle' || block.type === 'ellipse'
                    ? {
                        backgroundColor: block.style.fill || 'transparent',
                        border: `${block.style.strokeWidth ?? 1}px solid ${block.style.stroke || '#262626'}`,
                        borderRadius: block.type === 'ellipse' ? '50%' : (block.style.cornerRadius ?? 0),
                      }
                    : {}),
              }}
            >
              {block.type === 'text' ? (
                <div
                  className={`slide-text-rich ${block.style.verticalAlign ? '' : 'h-full'} w-full ${block.style.whiteSpace === 'nowrap' ? 'whitespace-nowrap' : 'whitespace-pre-wrap'} [&_p]:m-0`}
                  style={{
                    fontFamily: block.style.fontFamily,
                    fontSize: block.style.fontSize,
                    color: block.style.color,
                    fontWeight: block.style.fontWeight,
                    fontStyle: block.style.fontStyle,
                    textDecoration: block.style.textDecoration,
                    textAlign: block.style.textAlign,
                    lineHeight: block.style.lineHeight,
                  }}
                  // block.content is TipTap-authored HTML (inline bold/italic/color marks), already
                  // sanitized on both write paths (client DOMPurify + server nh3) — re-sanitized here
                  // too since this renders other users' saved decks, not just the author's own.
                  dangerouslySetInnerHTML={{ __html: sanitizeSlideHtml(block.content) }}
                />
              ) : block.type === 'image' ? (
                <img src={block.content} alt="" loading="lazy" decoding="async" className="h-full w-full object-cover" />
              ) : block.type === 'video' ? (
                <SlideVideo url={block.content} interactive={interactive} />
              ) : block.type === 'line' ? (
                <svg className="overflow-visible" style={{ width: Math.max(1, block.width), height: Math.max(1, block.height) }}>
                  <line x1={0} y1={0} x2={block.width} y2={block.height} stroke={block.style.stroke || '#262626'} strokeWidth={block.style.strokeWidth ?? 2} />
                </svg>
              ) : null}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function DocumentPagePreview({ html }: { html: string }) {
  const hostRef = useRef<HTMLDivElement>(null)
  const [hostWidth, setHostWidth] = useState(0)
  const scale = hostWidth / DIMENSIONS.a4.width
  // A checked exercise stores its content as JSON: the thumbnail shows an empty answer box instead.
  const safeHtml = useMemo(() => sanitizeDocumentHtml(html.replace(/<div data-type="check-exercise"[^>]*>[\s\S]*?<\/pre>\s*<\/div>/g,
    '<div style="height:96px;border-radius:16px;background:#f1f3f5;margin:12px 0"></div>')), [html])

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    let frame = 0
    const update = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const width = Math.round(host.clientWidth)
        setHostWidth(previous => previous === width ? previous : width)
      })
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(host)
    return () => { cancelAnimationFrame(frame); observer.disconnect() }
  }, [])

  return (
    <div ref={hostRef} className="relative h-full w-full overflow-hidden bg-slate-100">
      {hostWidth > 0 && (
        <article
          className="absolute left-0 top-0 origin-top-left overflow-hidden bg-white px-16 py-14 text-[16px] leading-7 text-slate-800 [&_h1]:mb-5 [&_h1]:text-4xl [&_h1]:font-semibold [&_h2]:mb-4 [&_h2]:text-3xl [&_h2]:font-semibold [&_h3]:mb-3 [&_h3]:text-2xl [&_h3]:font-semibold [&_img]:h-auto [&_img]:max-w-full [&_li]:my-1 [&_ol]:my-4 [&_ol]:pl-6 [&_p]:mb-4 [&_table]:w-full [&_ul]:my-4 [&_ul]:pl-6"
          style={{ width: DIMENSIONS.a4.width, height: DIMENSIONS.a4.height, transform: `scale(${scale})` }}
          dangerouslySetInnerHTML={{ __html: safeHtml }}
        />
      )}
    </div>
  )
}

function SheetPreview({ data }: { data: string[][] }) {
  const rows = data.slice(0, 8)
  const columns = Math.max(4, ...rows.map(row => row.length))
  return (
    <div className="h-full w-full overflow-hidden bg-white p-3">
      <div className="grid border-l border-t border-slate-200 text-[8px] text-slate-600" style={{ gridTemplateColumns: `repeat(${Math.min(columns, 7)}, minmax(0, 1fr))` }}>
        {Array.from({ length: Math.min(columns, 7) * Math.max(rows.length, 6) }, (_, index) => {
          const row = Math.floor(index / Math.min(columns, 7))
          const column = index % Math.min(columns, 7)
          return <div key={index} className="h-5 truncate border-b border-r border-slate-200 px-1 py-0.5">{rows[row]?.[column] || ''}</div>
        })}
      </div>
    </div>
  )
}

/** True once the element has come near the viewport; catalogues hold dozens of previews, paint only what is seen. */
function useNearViewport<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  const [near, setNear] = useState(() => typeof IntersectionObserver === 'undefined')
  useEffect(() => {
    const node = ref.current
    if (near || !node) return
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) { setNear(true); observer.disconnect() }
    }, { rootMargin: '300px' })
    observer.observe(node)
    return () => observer.disconnect()
  }, [near])
  return [ref, near] as const
}

function DocumentThumbnail({ contentJson, type, title, className = '', showTypeBadge = true }: DocumentThumbnailProps) {
  const [frameRef, near] = useNearViewport<HTMLDivElement>()
  const content = useMemo<ParsedContent>(() => {
    if (!near) return {}
    try { return JSON.parse(contentJson || '{}') }
    catch { return {} }
  }, [contentJson, near])

  const html = content.htmlContent || content.content || ''
  const isFullHtml = /^\s*(?:<!doctype\s+html|<html)/i.test(html)
  const actualType: ThumbnailType = resolveDocumentKind(content, type)
  const kindMeta = documentKindMeta(actualType)
  const KindIcon = kindMeta.icon
  const useLightweightPreview = typeof window !== 'undefined' && window.matchMedia('(max-width: 767px)').matches

  return (
    <div ref={frameRef} className={`pointer-events-none relative aspect-square overflow-hidden rounded-xl border border-slate-200 bg-white shadow-inner ${className}`} aria-label={tl("Anteprima di {0}", title)}>
      {content.previewImage ? <img src={content.previewImage} alt="" className="h-full w-full object-contain bg-slate-100" />
        : actualType === 'presentation' ? <SlidePreview content={content} title={title} />
        : (actualType === 'document' || actualType === 'python' || actualType === 'javascript' || actualType === 'workbook' || (actualType === 'pdf' && !content.url)) && html && !isFullHtml ? <DocumentPagePreview html={html} />
        : actualType === 'sheet' ? <SheetPreview data={content.data || []} />
        : !useLightweightPreview && actualType === 'pdf' && content.url ? <iframe src={`${content.url}#page=1&toolbar=0&navpanes=0`} title={title} className="h-full w-full border-0 bg-white" />
        : !useLightweightPreview && actualType === 'web' && (content.url || html) ? <iframe src={content.url} srcDoc={content.url ? undefined : html} sandbox="" title={title} className="h-full w-full border-0 bg-white" />
        : (
          <div className={`flex h-full flex-col items-center justify-center gap-2 ${kindMeta.soft}`}>
            <KindIcon className="h-9 w-9 opacity-70" />
            <span className="max-w-[80%] truncate text-xs font-semibold text-slate-500">{title}</span>
          </div>
        )}
      <span className="absolute inset-0 ring-1 ring-inset ring-black/5" />
      {showTypeBadge && (
        <DocumentTypeBadge kind={actualType} extension={content.source?.extension} className="absolute left-2 top-2 max-w-[calc(100%-1rem)]" />
      )}
    </div>
  )
}

export default memo(DocumentThumbnail)
