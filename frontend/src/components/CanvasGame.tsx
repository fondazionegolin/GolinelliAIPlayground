import { useMemo, useState } from 'react'
import { createPortal } from 'react-dom'

import { Check, Maximize, Minimize, RotateCcw } from '@/components/icons'
import { tl } from '@/i18n/tl'

/** No network, no storage, no navigation: the game can only draw and react to the player. */
const CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; form-action 'none'"

function withPolicy(html: string) {
  const meta = `<meta http-equiv="Content-Security-Policy" content="${CSP}">`
  return /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (head) => `${head}${meta}`) : `${meta}${html}`
}

/**
 * An interactive mini-game on the board: the AI-written page runs in a sandboxed iframe (scripts only, opaque origin,
 * CSP without network). The header is the handle to move the card; inside the frame the player clicks and drags.
 */
export function CanvasGame({ title, html, verified, checks }: { title: string; html: string; verified?: boolean; checks?: { passed: number; total: number; scenarios?: number } }) {
  const [run, setRun] = useState(0)
  const [full, setFull] = useState(false)
  const doc = useMemo(() => withPolicy(html), [html])
  const stop = { onPointerDown: (e: React.PointerEvent) => e.stopPropagation() }
  const card = (
    <div className={full ? 'fixed inset-4 z-[10001] flex flex-col overflow-hidden rounded-2xl bg-white shadow-2xl' : 'flex h-full w-full flex-col overflow-hidden rounded-2xl bg-white'}
      style={full ? undefined : { boxShadow: 'inset 0 0 0 1.5px #cbd5e1, 0 4px 14px -6px rgba(15,23,42,.25)' }}>
      <div className={`flex h-10 shrink-0 items-center gap-2 bg-slate-50 px-3 ${full ? '' : 'cursor-grab active:cursor-grabbing'}`}>
        <span className="rounded-full bg-violet-100 px-2 py-0.5 text-[10px] font-bold text-violet-700">{tl("Gioco")}</span>
        <span className="min-w-0 flex-1 truncate text-sm font-semibold text-slate-800">{title}</span>
        {verified && (
          <span className="flex shrink-0 items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-700"
            title={checks?.total ? tl("Provato in un browser e revisionato: {0} controlli su {1} superati in {2} scenari", String(checks.passed), String(checks.total), String(checks.scenarios ?? 0)) : tl("Provato in un browser e revisionato")}>
            <Check className="h-3 w-3" />{tl("Verificato")}
          </span>
        )}
        <button type="button" {...stop} onClick={() => setRun((n) => n + 1)} title={tl("Ricomincia")} aria-label={tl("Ricomincia")}
          className="flex h-7 w-7 items-center justify-center rounded-full text-slate-500 hover:bg-slate-200"><RotateCcw className="h-3.5 w-3.5" /></button>
        <button type="button" {...stop} onClick={() => setFull((v) => !v)} title={full ? tl("Riduci") : tl("Gioca a schermo intero")} aria-label={full ? tl("Riduci") : tl("Gioca a schermo intero")}
          className="flex h-7 w-7 items-center justify-center rounded-full text-slate-500 hover:bg-slate-200">{full ? <Minimize className="h-3.5 w-3.5" /> : <Maximize className="h-3.5 w-3.5" />}</button>
      </div>
      <iframe key={run} title={title} srcDoc={doc} sandbox="allow-scripts" referrerPolicy="no-referrer" className="min-h-0 w-full flex-1 border-0 bg-white" {...stop} />
    </div>
  )
  // Full screen leaves the zoomed board (a transformed ancestor would trap a fixed element): the card goes to <body>.
  if (!full) return card
  return <>
    <div className="flex h-full w-full items-center justify-center rounded-2xl bg-slate-50 text-sm font-semibold text-slate-500">{tl("In gioco a schermo intero…")}</div>
    {createPortal(<div {...stop}><div className="fixed inset-0 z-[10000] bg-slate-900/40" onClick={() => setFull(false)} />{card}</div>, document.body)}
  </>
}
