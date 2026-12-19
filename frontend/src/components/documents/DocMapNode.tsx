import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Node, mergeAttributes } from '@tiptap/core'
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from '@tiptap/react'
import { Pencil, X } from '@/components/icons'
import { Button } from '@/design'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/design/primitives/Dialog'
import { GeoMap } from '@/components/documents/GeoMap'
import { requestPaginationRelayout } from '@/lib/documentPagination'
import { BASE_LABEL, MAP_BASES, parseMapSpec, unknownNames, type GeoFeature } from '@/lib/geoMap'
import { tl } from '@/i18n/tl'

/* A map to read (geography, history…), drawn from bundled vector data.
 * Stored as <div data-type="doc-map"><pre data-part="spec">{JSON}</pre></div>, like the checked exercises: plain HTML that
 * survives save, generation and export (backend `check_exercises.strip_doc_maps` prints a description). */

function specText(element: HTMLElement): string {
  const pre = element.querySelector('pre[data-part="spec"]')
  return (pre?.querySelector('code') ?? pre)?.textContent?.trim() ?? ''
}

export const DocMap = Node.create({
  name: 'docMap',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: false,
  addAttributes() {
    return { spec: { default: '', parseHTML: specText, rendered: false } }
  },
  parseHTML: () => [{ tag: 'div[data-type="doc-map"]', priority: 1000 }],
  renderHTML({ node, HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-type': 'doc-map' }), ['pre', { 'data-part': 'spec' }, node.attrs.spec]]
  },
  addNodeView() {
    return ReactNodeViewRenderer(DocMapView, { stopEvent: () => true })
  },
})

/** A new map from «Inserisci», ready to adapt. */
export const DOC_MAP_TEMPLATE = `<div data-type="doc-map"><pre data-part="spec">${JSON.stringify({
  base: 'italy', title: 'Le regioni attraversate dal Po',
  highlight: [{ name: 'Piemonte' }, { name: 'Lombardia' }, { name: 'Emilia-Romagna' }, { name: 'Veneto' }],
  points: [{ name: 'Torino', at: [7.69, 45.07] }, { name: 'Piacenza', at: [9.69, 45.05] }, { name: 'Ferrara', at: [11.62, 44.84] }],
  caption: 'Il Po nasce dal Monviso e sfocia nel mare Adriatico.',
})}</pre></div><p></p>`

function DocMapView({ node, updateAttributes, editor }: NodeViewProps) {
  const teacher = editor.isEditable
  const source = String(node.attrs.spec || '')
  const drawing = useMemo(() => parseMapSpec(source), [source])
  const [features, setFeatures] = useState<GeoFeature[] | null>(null)
  const [editing, setEditing] = useState(false)
  const wrapper = useRef<HTMLDivElement>(null)
  const unknown = useMemo(() => (teacher && drawing && features ? unknownNames(drawing, features) : []), [teacher, drawing, features])
  const onReady = useCallback((loaded: GeoFeature[]) => setFeatures(loaded), [])

  // The map loads after the page is laid out: measure the pages again when its height changes.
  useEffect(() => {
    const element = wrapper.current
    if (!element || typeof ResizeObserver === 'undefined') return
    let frame = 0
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => { if (!editor.isDestroyed) requestPaginationRelayout(editor.view) })
    })
    observer.observe(element)
    return () => { observer.disconnect(); cancelAnimationFrame(frame) }
  }, [editor])

  return (
    <NodeViewWrapper ref={wrapper} className="doc-map not-prose my-4" contentEditable={false}>
      {(drawing?.title || teacher) && (
        <div className="mb-2 flex min-h-8 flex-wrap items-center gap-2">
          {drawing?.title && <span className="text-[15px] font-semibold text-slate-900">{drawing.title}</span>}
          {teacher && <>
            {unknown.length > 0 && (
              <span className="inline-flex min-w-0 items-center gap-1 text-xs font-semibold text-rose-600" title={unknown.join('\n')}>
                <X className="h-3.5 w-3.5 shrink-0" /><span className="truncate">{tl('Da rivedere: luoghi non trovati: {0}', unknown.join(', '))}</span>
              </span>
            )}
            <button type="button" onClick={() => setEditing(true)}
              className="ml-auto inline-flex items-center gap-1.5 rounded-full bg-white px-3 py-1 text-xs font-semibold text-slate-800 shadow-sm transition-colors hover:bg-slate-50">
              <Pencil className="h-3.5 w-3.5" />{tl('Modifica mappa')}
            </button>
          </>}
        </div>
      )}
      {drawing
        ? <GeoMap drawing={drawing} onReady={onReady} />
        : <p className="rounded-xl bg-[#f3f4f6] p-4 text-sm text-slate-600">{tl('Mappa non leggibile: aprila con «Modifica mappa».')}</p>}
      {editing && <MapEditDialog source={source} onClose={() => setEditing(false)} onSave={(text) => { updateAttributes({ spec: text }); setEditing(false) }} />}
    </NodeViewWrapper>
  )
}

function MapEditDialog({ source, onClose, onSave }: { source: string; onClose: () => void; onSave: (text: string) => void }) {
  const pretty = useMemo(() => { try { return JSON.stringify(JSON.parse(source), null, 2) } catch { return source } }, [source])
  const [text, setText] = useState(pretty)
  const drawing = useMemo(() => parseMapSpec(text), [text])
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent size="lg" surface="base">
        <DialogHeader>
          <DialogTitle>{tl('Modifica mappa')}</DialogTitle>
          <DialogDescription>
            {tl('Base ("base"): {0}. Aree evidenziate ("highlight"), città ("points", coordinate [longitudine, latitudine]), percorsi ("routes") e zone disegnate ("areas"). Per cambiarla a parole puoi anche chiederlo all\'Assistente.', MAP_BASES.map(base => `${base} = ${tl(BASE_LABEL[base])}`).join(', '))}
          </DialogDescription>
        </DialogHeader>
        <textarea value={text} onChange={(event) => setText(event.target.value)} spellCheck={false} aria-label={tl('Contenuto della mappa')}
          className="ds-field h-72 w-full resize-y rounded-2xl px-4 py-3 font-mono text-[13px] leading-5" />
        {drawing ? <div className="max-h-[38vh] overflow-auto"><GeoMap drawing={drawing} /></div>
          : <p className="text-sm text-rose-600">{tl('Da rivedere: serve un JSON valido con una "base" conosciuta.')}</p>}
        <DialogFooter>
          <Button tone="neutral" surface="soft" onClick={onClose}>{tl('Annulla')}</Button>
          <Button tone="accent" surface="solid" disabled={!drawing} onClick={() => onSave(JSON.stringify(drawing))}>{tl('Salva')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
