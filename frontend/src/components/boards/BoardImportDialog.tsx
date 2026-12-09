import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Loader2, Sparkles } from '@/components/icons'
import { Button, Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle, Select, Textarea } from '@/design'
import { useToast } from '@/components/ui/use-toast'
import { boardsApi } from '@/lib/api'
import { BoardSourceFiles } from './BoardSourceFiles'
import type { BoardLabel } from './BoardLabelsDialog'
import { tl } from '@/i18n/tl'
import { apiErrorText } from '@/lib/apiError'

type Proposal = { title: string; description: string; column_id: string; labels: string[]; keep: boolean }

/** Turn photos of post-its/whiteboards or documents into tasks of an existing board: read → review → add. */
export default function BoardImportDialog({ boardId, columns, labels, onClose }: {
  boardId: string
  columns: { id: string; label: string }[]
  labels: BoardLabel[]
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const { toast } = useToast()
  const [files, setFiles] = useState<File[]>([])
  const [prompt, setPrompt] = useState('')
  const [reading, setReading] = useState(false)
  const [adding, setAdding] = useState(false)
  const [tasks, setTasks] = useState<Proposal[] | null>(null)
  const labelById = Object.fromEntries(labels.map((label) => [label.id, label]))
  const kept = (tasks || []).filter((task) => task.keep)

  const read = async () => {
    setReading(true)
    try {
      const { data } = await boardsApi.importFromFiles(boardId, files, prompt.trim() || undefined)
      setTasks(data.tasks.map((task) => ({ ...task, keep: true })))
      if (!data.tasks.length) toast({ title: tl("Nessun task trovato"), description: tl("Prova con una foto più nitida o aggiungi un'indicazione.") })
    } catch (error: any) {
      toast({ title: tl("Lettura non riuscita"), description: apiErrorText(error, tl("Riprova tra poco.")), variant: 'destructive' })
    } finally {
      setReading(false)
    }
  }
  const add = async () => {
    setAdding(true)
    try {
      await boardsApi.createCardsBulk(boardId, { cards: kept.map(({ title, description, column_id, labels: ids }) => ({ title, description: description || undefined, column_id, labels: ids })) })
      await queryClient.invalidateQueries({ queryKey: ['board', boardId] })
      toast({ title: tl("{0} task aggiunti alla board", String(kept.length)) })
      onClose()
    } catch (error: any) {
      toast({ title: tl("Non sono riuscito ad aggiungere i task"), description: apiErrorText(error, tl("Riprova tra poco.")), variant: 'destructive' })
      setAdding(false)
    }
  }
  const patch = (index: number, change: Partial<Proposal>) => setTasks((current) => (current || []).map((task, i) => (i === index ? { ...task, ...change } : task)))

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !reading && !adding) onClose() }}>
      <DialogContent size="lg">
        <DialogHeader><DialogTitle>{tl("Importa task da immagini o documenti")}</DialogTitle></DialogHeader>
        <DialogBody className="space-y-3">
          {tasks === null ? (
            <>
              <p className="text-sm text-[var(--text-secondary)]">{tl("Carica la foto di una lavagna con i post-it, una lista di task scritta a mano o un documento: l'IA trascrive ogni post-it in un task e lo mette nella colonna giusta. Prima di aggiungerli puoi controllarli.")}</p>
              <BoardSourceFiles files={files} onChange={setFiles} label={tl("Aggiungi foto o documenti")} />
              <Textarea value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={2} placeholder={tl("Indicazioni facoltative (es. «i post-it gialli sono del gruppo A»)")} />
            </>
          ) : (
            <div className="max-h-[55vh] space-y-1.5 overflow-y-auto">
              {tasks.map((task, index) => (
                <div key={index} className={`flex items-start gap-2 rounded-[var(--control-radius)] bg-[var(--ds-well)] px-3 py-2 ${task.keep ? '' : 'opacity-50'}`}>
                  <input type="checkbox" className="mt-1.5" checked={task.keep} onChange={(e) => patch(index, { keep: e.target.checked })} aria-label={tl("Includi il task")} />
                  <div className="min-w-0 flex-1 space-y-1">
                    <input value={task.title} onChange={(e) => patch(index, { title: e.target.value })} className="w-full bg-transparent text-sm font-semibold text-[var(--text-primary)] outline-none" />
                    {task.description && <p className="line-clamp-2 text-xs text-[var(--text-secondary)]">{task.description}</p>}
                    {task.labels.length > 0 && (
                      <div className="flex flex-wrap gap-1">
                        {task.labels.map((id) => labelById[id] && <span key={id} className="inline-flex items-center gap-1 text-[10px] text-[var(--text-secondary)]"><span className="h-2 w-2 rounded-full" style={{ backgroundColor: labelById[id].color }} />{labelById[id].name}</span>)}
                      </div>
                    )}
                  </div>
                  <Select value={task.column_id} onChange={(e) => patch(index, { column_id: e.target.value })} className="h-8 w-36 shrink-0 text-xs" aria-label={tl("Colonna")}>
                    {columns.map((column) => <option key={column.id} value={column.id}>{column.label}</option>)}
                  </Select>
                </div>
              ))}
            </div>
          )}
        </DialogBody>
        <DialogFooter>
          {tasks === null ? (
            <>
              <Button tone="neutral" surface="ghost" onClick={onClose} disabled={reading}>{tl("Annulla")}</Button>
              <Button onClick={() => void read()} disabled={!files.length || reading}>
                {reading ? <><Loader2 className="h-4 w-4 animate-spin" />{tl("Leggo i file…")}</> : <><Sparkles className="h-4 w-4" />{tl("Trova i task")}</>}
              </Button>
            </>
          ) : (
            <>
              <Button tone="neutral" surface="ghost" onClick={() => setTasks(null)} disabled={adding}>{tl("Indietro")}</Button>
              <Button onClick={() => void add()} disabled={!kept.length || adding}>
                {adding ? <Loader2 className="h-4 w-4 animate-spin" /> : null}{tl("Aggiungi {0} task", String(kept.length))}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
