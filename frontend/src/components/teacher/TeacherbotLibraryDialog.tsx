import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, SearchPill, Button } from '@/design'
import { Loader2, Plus } from '@/components/icons'
import { teacherbotsApi } from '@/lib/api'
import type { BotAvatarStyle } from '@/lib/botAvatar'
import { TeacherbotGlyph, teacherbotHue } from '@/lib/teacherbotIcons'
import { tl } from '@/i18n/tl'

export interface TeacherbotChoice {
  id: string
  name: string
  synopsis?: string | null
  color?: string | null
  icon?: string | null
  avatar_style?: BotAvatarStyle | null
  enable_live_voice?: boolean
  enable_inquiry?: boolean
  status?: string
  shared_by?: string | null
}

interface Props {
  open: boolean
  onOpenChange: (open: boolean) => void
  onPick: (bot: TeacherbotChoice) => void
}

/** Teacher-side teacherbot library: pick one of your bots, a colleague's shared bot or a suggested one
 * to activate it at once in the support chat. */
export default function TeacherbotLibraryDialog({ open, onOpenChange, onPick }: Props) {
  const navigate = useNavigate()
  const [search, setSearch] = useState('')
  const own = useQuery<TeacherbotChoice[]>({ queryKey: ['teacherbots'], queryFn: async () => (await teacherbotsApi.list()).data, enabled: open })
  const shared = useQuery<TeacherbotChoice[]>({ queryKey: ['teacherbots-shared-with-me'], queryFn: async () => (await teacherbotsApi.sharedWithMe()).data, enabled: open })
  const suggested = useQuery<TeacherbotChoice[]>({ queryKey: ['teacher-default-teacherbots'], queryFn: async () => (await teacherbotsApi.defaults()).data, enabled: open, staleTime: 30_000 })

  const groups = useMemo(() => {
    const needle = search.trim().toLowerCase()
    const match = (bot: TeacherbotChoice) => !needle || `${bot.name} ${bot.synopsis || ''} ${bot.shared_by || ''}`.toLowerCase().includes(needle)
    const seen = new Set<string>()
    const take = (bots: TeacherbotChoice[] | undefined) => (bots || []).filter((bot) => {
      if (bot.status === 'archived' || seen.has(bot.id)) return false
      seen.add(bot.id)
      return match(bot)
    })
    return [
      { key: 'own', label: tl("I miei teacherbot"), bots: take(own.data) },
      { key: 'shared', label: tl("Condivisi dai colleghi"), bots: take(shared.data) },
      { key: 'suggested', label: tl("Consigliati dalla piattaforma"), bots: take(suggested.data) },
    ].filter((group) => group.bots.length)
  }, [own.data, shared.data, suggested.data, search])

  const loading = own.isLoading || shared.isLoading || suggested.isLoading
  const pick = (bot: TeacherbotChoice) => { onPick(bot); onOpenChange(false); setSearch('') }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg" className="flex max-h-[85vh] flex-col">
        <DialogHeader>
          <DialogTitle>{tl("Teacherbot")}</DialogTitle>
          <DialogDescription>{tl("Scegli un teacherbot da attivare: la nuova chat parte subito e resta nella cronologia.")}</DialogDescription>
        </DialogHeader>
        <SearchPill value={search} onValueChange={setSearch} placeholder={tl("Cerca teacherbot…")} autoFocus />
        <div className="-mx-2 min-h-[200px] flex-1 overflow-y-auto px-2">
          {loading ? (
            <div className="flex justify-center py-10"><Loader2 className="h-6 w-6 animate-spin text-[var(--text-secondary)]" /></div>
          ) : groups.length === 0 ? (
            <div className="flex flex-col items-center gap-3 py-10 text-center">
              <p className="text-sm text-[var(--text-secondary)]">{search ? tl("Nessun teacherbot trovato.") : tl("Non hai ancora teacherbot.")}</p>
              {!search && (
                <Button tone="accent" surface="solid" size="sm" onClick={() => { onOpenChange(false); navigate('/teacher/teacherbots') }}>
                  <Plus className="mr-1.5 h-4 w-4" />{tl("Crea un teacherbot")}
                </Button>
              )}
            </div>
          ) : groups.map((group) => (
            <section key={group.key} className="mb-4">
              <p className="mb-1.5 px-1 text-xs font-semibold text-[var(--text-secondary)]">{group.label}</p>
              <div className="ds-well grid gap-1 rounded-[var(--card-radius)] p-1.5 sm:grid-cols-2">
                {group.bots.map((bot) => {
                  const hue = teacherbotHue(bot.color)
                  return (
                    <button
                      key={bot.id}
                      type="button"
                      onClick={() => pick(bot)}
                      className="flex min-h-[56px] items-center gap-3 rounded-[var(--control-radius)] px-3 py-2 text-left transition-colors hover:bg-[var(--ds-well-tile)] focus-visible:bg-[var(--ds-well-tile)] focus-visible:outline-none"
                    >
                      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl" style={{ backgroundColor: `color-mix(in srgb, ${hue} 16%, transparent)`, color: hue }}>
                        <TeacherbotGlyph icon={bot.icon} />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-semibold text-[var(--text-primary)]">{bot.name}</span>
                        <span className="block truncate text-xs text-[var(--text-secondary)]">
                          {bot.shared_by ? tl("di {0}", bot.shared_by) : bot.synopsis || (bot.status === 'draft' ? tl("Bozza") : '')}
                        </span>
                      </span>
                    </button>
                  )
                })}
              </div>
            </section>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  )
}
