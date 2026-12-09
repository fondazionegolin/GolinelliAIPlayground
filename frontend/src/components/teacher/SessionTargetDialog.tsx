import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Check, Loader2, MessageSquare, UsersRound } from '@/components/icons'
import { Button, Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, SearchPill } from '@/design'
import { teacherApi } from '@/lib/api'
import { tl } from '@/i18n/tl'

export type SessionTarget = { id: string; title: string; className: string; status: string }

/** Every session of every class the teacher can open (active ones first), cached for all the pickers. */
export function useTeacherSessionTargets(enabled = true) {
  return useQuery<SessionTarget[]>({
    queryKey: ['teacher-session-targets'],
    enabled,
    staleTime: 60_000,
    queryFn: async () => {
      const classes = (await teacherApi.getClasses()).data as Array<{ id: string; name: string }>
      const groups = await Promise.all(classes.map(async (classroom) => {
        const sessions = (await teacherApi.getSessions(classroom.id)).data as Array<{ id: string; title?: string; name?: string; status?: string }>
        return sessions.map((session) => ({
          id: session.id,
          title: session.title || session.name || tl("Sessione"),
          className: classroom.name,
          status: session.status || 'active',
        }))
      }))
      const rank = (status: string) => (status === 'active' ? 0 : status === 'paused' ? 1 : 2)
      return groups.flat().sort((a, b) => rank(a.status) - rank(b.status) || a.className.localeCompare(b.className, 'it') || a.title.localeCompare(b.title, 'it'))
    },
  })
}

/**
 * «Condividi in classi e sessioni»: pick one or more sessions (grouped by class) to copy a project into.
 * Shared by every project area whose items live in a session (Vibe Lab, Live Interaction…).
 */
export default function SessionTargetDialog({
  title, description, confirmLabel = tl("Copia"), currentSessionId, multiple = true, shareOptionLabel, onConfirm, onClose,
}: {
  title: string
  description?: string
  confirmLabel?: string
  /** The session the item already lives in (marked «Qui»). */
  currentSessionId?: string | null
  multiple?: boolean
  /** When set, a toggle under the list (e.g. «Annuncia nella chat di classe»). */
  shareOptionLabel?: string
  onConfirm: (sessionIds: string[], options: { share: boolean }) => Promise<void>
  onClose: () => void
}) {
  const { data: targets = [], isLoading } = useTeacherSessionTargets()
  const [selected, setSelected] = useState<string[]>([])
  const [query, setQuery] = useState('')
  const [share, setShare] = useState(false)
  const [busy, setBusy] = useState(false)

  const groups = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase('it')
    const visible = needle ? targets.filter((target) => `${target.title} ${target.className}`.toLocaleLowerCase('it').includes(needle)) : targets
    const byClass = new Map<string, SessionTarget[]>()
    for (const target of visible) byClass.set(target.className, [...(byClass.get(target.className) || []), target])
    return [...byClass.entries()]
  }, [targets, query])

  const toggle = (id: string) => setSelected((current) => current.includes(id)
    ? current.filter((item) => item !== id)
    : multiple ? [...current, id] : [id])

  const confirm = async () => {
    if (!selected.length) return
    setBusy(true)
    try {
      await onConfirm(selected, { share })
      onClose()
    } catch {
      // The caller already told the user what went wrong; keep the dialog open to retry.
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose() }}>
      <DialogContent size="lg">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        <DialogBody className="space-y-3">
          {targets.length > 6 && <SearchPill value={query} onValueChange={setQuery} placeholder={tl("Cerca classe o sessione…")} className="max-w-[20rem]" />}
          <div className="ds-well max-h-[46vh] space-y-4 overflow-y-auto !p-3">
            {isLoading && <div className="flex justify-center py-8"><Loader2 className="h-5 w-5 animate-spin text-[var(--text-secondary)]" /></div>}
            {!isLoading && groups.length === 0 && <p className="py-6 text-center text-sm text-[var(--text-secondary)]">{tl("Non ci sono sessioni disponibili.")}</p>}
            {groups.map(([className, sessions]) => (
              <section key={className}>
                <p className="mb-2 px-1 text-xs font-semibold text-[var(--text-secondary)]">{className}</p>
                <div className="grid gap-2 sm:grid-cols-2">
                  {sessions.map((target) => {
                    const on = selected.includes(target.id)
                    return (
                      <button key={target.id} type="button" onClick={() => toggle(target.id)} aria-pressed={on}
                        className={`ds-well-tile flex items-center gap-3 rounded-2xl p-3 text-left transition-colors ${on ? 'ds-selected' : ''}`}>
                        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--ds-well)] text-[var(--text-secondary)]">
                          {on ? <Check className="h-4 w-4" /> : <UsersRound className="h-4 w-4" />}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-semibold text-[var(--text-primary)]">{target.title}</span>
                          <span className="block truncate text-xs text-[var(--text-secondary)]">
                            {target.id === currentSessionId ? tl("Qui") : target.status === 'active' ? tl("Attiva") : target.status === 'paused' ? tl("In pausa") : tl("Chiusa")}
                          </span>
                        </span>
                      </button>
                    )
                  })}
                </div>
              </section>
            ))}
          </div>
          {shareOptionLabel && (
            <button type="button" onClick={() => setShare((value) => !value)} aria-pressed={share}
              className={`flex w-full items-center gap-3 rounded-2xl p-3 text-left text-sm transition-colors ${share ? 'ds-selected' : 'ds-control'}`}>
              <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-[var(--ds-well)]">{share && <Check className="h-3.5 w-3.5" />}</span>
              <MessageSquare className="h-4 w-4 shrink-0 text-[var(--text-secondary)]" />
              <span className="font-medium text-[var(--text-primary)]">{shareOptionLabel}</span>
            </button>
          )}
        </DialogBody>
        <DialogFooter>
          <Button type="button" tone="neutral" surface="ghost" onClick={onClose} disabled={busy}>{tl("Annulla")}</Button>
          <Button type="button" tone="accent" surface="solid" onClick={() => void confirm()} disabled={!selected.length || busy}>
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}
            {confirmLabel}{selected.length > 1 ? ` (${selected.length})` : ''}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
