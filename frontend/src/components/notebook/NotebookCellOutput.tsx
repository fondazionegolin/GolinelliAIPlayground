import { useState } from 'react'
import type { CellOutput } from '@/hooks/usePyodide'
import { Maximize2 } from '@/components/icons'
import { Dialog, DialogBody, DialogContent, DialogHeader, DialogTitle } from '@/design/primitives/Dialog'
import { tl } from '@/i18n/tl'

interface Props {
  outputs: CellOutput[]
  executionCount: number | null
}

/** Run output as a terminal: black surface, green phosphor text and a terminal face (VT323) that stays distinct
 *  from the editor font the user picks. Errors are coloured text only, never a coloured background. */
export const TERMINAL_FONT = "'VT323', 'IBM Plex Mono', ui-monospace, monospace"

const isVisual = (output: CellOutput) => output.output_type === 'display_data' && !!output.data?.['image/png']

/** Text on the left (terminal), pictures from plotting libraries on the right. The right panel exists only when
 *  the cell produced something to look at; with pictures and no text it takes the whole width. */
export default function NotebookCellOutput({ outputs, executionCount }: Props) {
  const [zoomed, setZoomed] = useState<string | null>(null)
  if (!outputs || outputs.length === 0) return null

  const visuals = outputs.filter(isVisual)
  const texts = outputs.filter((output) => !isVisual(output))
  const counter = executionCount !== null ? `[${executionCount}]` : '[ ]'

  return (
    <div
      className={`grid border-t border-white/10 bg-[#050605] text-[17px] leading-[1.15] text-[#4ade80] ${visuals.length && texts.length ? 'grid-cols-[minmax(0,1fr)_minmax(0,1fr)]' : 'grid-cols-1'}`}
      style={{ fontFamily: TERMINAL_FONT }}
    >
      {texts.length > 0 && (
        <div className="min-w-0">
          <div className="flex items-center gap-2 px-3 pt-1.5 text-[15px] text-[#4ade80]/50">
            <span>{counter}</span>
            <span>output</span>
          </div>
          <div className="max-h-[520px] space-y-1.5 overflow-auto px-3 pb-3 pt-1">
            {texts.map((out, i) => <TextBlock key={i} output={out} />)}
          </div>
        </div>
      )}

      {visuals.length > 0 && (
        <div className={`min-w-0 bg-[#0d100e] ${texts.length ? 'border-l border-white/10' : ''}`}>
          <div className="flex items-center gap-2 px-3 pt-1.5 text-[15px] text-[#4ade80]/50">
            {!texts.length && <span>{counter}</span>}
            <span>{visuals.length === 1 ? tl('grafico') : `${visuals.length} ${tl('grafici')}`}</span>
          </div>
          <div className="max-h-[520px] space-y-3 overflow-auto px-3 pb-3 pt-1.5">
            {visuals.map((out, i) => {
              const src = `data:image/png;base64,${out.data!['image/png']}`
              return (
                <button
                  key={i}
                  type="button"
                  onClick={(e) => { e.stopPropagation(); setZoomed(src) }}
                  className="group relative block w-full overflow-hidden rounded-lg bg-white"
                  title={tl('Ingrandisci')}
                >
                  <img src={src} alt={`${tl('grafico')} ${i + 1}`} className="mx-auto max-h-[460px] max-w-full object-contain" />
                  <span className="absolute right-2 top-2 rounded-full bg-black/70 p-1.5 text-white opacity-0 transition group-hover:opacity-100">
                    <Maximize2 className="h-3.5 w-3.5" />
                  </span>
                </button>
              )
            })}
          </div>
        </div>
      )}

      <Dialog open={zoomed !== null} onOpenChange={(open) => { if (!open) setZoomed(null) }}>
        <DialogContent size="xl" surface="base" className="max-h-[calc(100vh-2rem)] overflow-hidden p-0">
          <DialogHeader className="px-6 pt-5">
            <DialogTitle>{tl('Grafico')}</DialogTitle>
          </DialogHeader>
          <DialogBody className="flex max-h-[calc(100vh-8rem)] items-center justify-center overflow-auto px-6 pb-6">
            {zoomed && <img src={zoomed} alt={tl('Grafico')} className="max-h-[calc(100vh-10rem)] max-w-full rounded-lg bg-white object-contain" />}
          </DialogBody>
        </DialogContent>
      </Dialog>
    </div>
  )
}

function TextBlock({ output }: { output: CellOutput }) {
  if (output.output_type === 'error') {
    return (
      <div className="whitespace-pre-wrap text-[#ff7a7a]">
        {output.traceback && output.traceback.length > 0 && (
          <div className="text-[#ff7a7a]/75">
            {output.traceback
              .filter(l => !l.includes(output.ename || ''))
              .join('\n')}
          </div>
        )}
        <span>{output.ename}</span>
        {output.evalue ? <span>: {output.evalue}</span> : null}
      </div>
    )
  }

  if (output.text) {
    // stderr arrives wrapped in \x1b[31m: shown as amber text on the same black terminal
    const isError = output.text.includes('\x1b[31m')
    const cleanText = output.text.replace(/\x1b\[[0-9;]*m/g, '')
    return (
      <pre className={`whitespace-pre-wrap ${isError ? 'text-[#fbbf24]' : 'text-[#4ade80]'}`} style={{ fontFamily: 'inherit' }}>
        {cleanText}
      </pre>
    )
  }

  return null
}
