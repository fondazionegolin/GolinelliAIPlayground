import { useState } from 'react'
import { Button } from '@/design/primitives/Button'
import { Input } from '@/design/primitives/Input'
import { Dialog, DialogContent, DialogTitle } from '@/design/primitives/Dialog'
import { tl } from '@/i18n/tl'
import { MODE_OPTIONS, type ModeTool } from './drawModes'
import { groupFor, groups, icons, keys, labels, type Tool } from './sketchTools'

const commands = (Object.keys(labels) as Tool[]).flatMap(tool => {
  const group = groupFor(tool)
  const category = group ? groups[group].label : tl("Sketch")
  const shortcut = Object.keys(keys).find(k => keys[k] === tool)?.toUpperCase()
  const options = tool in MODE_OPTIONS ? MODE_OPTIONS[tool as ModeTool] : []
  const aliases = tool === 'transform' ? tl("sposta copia ruota scala") : tool === 'pattern' ? tl("serie circolare rettangolare") : ''
  return [
    { tool, category, shortcut, label: labels[tool], mode: '', aliases },
    ...options.map(o => ({ tool, category, shortcut: '', label: labels[tool] + ' · ' + o.label, mode: o.id, aliases: '' })),
  ]
})

export default function SketchCommandSearch({ choose, close }: {
  choose: (tool: Tool, mode: string) => void
  close: () => void
}) {
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const results = commands.filter(c => (c.label + ' ' + c.aliases + ' ' + c.category).toLowerCase().includes(query.trim().toLowerCase()))
  return (
    <Dialog open onOpenChange={open => { if (!open) close() }}>
      <DialogContent size="sm" aria-describedby={undefined} className="gap-3" onCloseAutoFocus={e => e.preventDefault()}>
        <DialogTitle>{tl("Cerca strumento")}</DialogTitle>
        <Input autoFocus aria-label={tl("Cerca strumento")} placeholder={tl("Cerca una forma, un comando o un vincolo")}
          value={query} onChange={e => { setQuery(e.target.value); setIndex(0) }}
          onKeyDown={e => {
            if (e.key === 'Enter' && results[index]) { e.preventDefault(); choose(results[index].tool, results[index].mode) }
            if (results.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
              e.preventDefault()
              const next = (index + (e.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length
              setIndex(next)
              document.getElementById('sketch-command-' + next)?.scrollIntoView({ block: 'nearest' })
            }
          }} />
        <div key={query} className="max-h-[45vh] overflow-y-auto">
          {!results.length && <p className="px-3 text-xs text-[var(--text-secondary)]">{tl("Nessuno strumento trovato")}</p>}
          {results.map((c, i) => <Button key={c.tool + c.mode} id={'sketch-command-' + i}
            type="button" tone="neutral" surface="ghost" fullWidth className={`justify-start px-3 ${i === index ? 'ds-selected' : ''}`}
            onClick={() => choose(c.tool, c.mode)}>
            {icons[c.tool]}{c.label}
            <span className="ml-auto text-[11px] text-[var(--text-secondary)]">{c.category} {c.shortcut}</span>
          </Button>)}
        </div>
      </DialogContent>
    </Dialog>
  )
}
