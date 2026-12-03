import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { SearchPill, SegmentedControl, Spinner, StatusPill } from '@/design'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/design/primitives/Dialog'
import { ChevronRight } from '@/components/icons'
import { tl } from '@/i18n/tl'
import { sanitizeDocumentHtml } from '@/lib/sanitizeDocumentHtml'
import { authenticatedWritingApi, type AuthenticatedSessionItem } from '@/lib/authenticatedWriting'
import AuthenticatedWritingReport, { IntegrityPill, duration } from '@/components/documents/AuthenticatedWritingReport'
import WritingSignals from '@/components/documents/WritingSignals'

/** Session tab «Scrittura autenticata»: the students' authenticated documents with their writing metrics. */
export default function AuthenticatedWritingPanel({ sessionId }: { sessionId: string }) {
  const [search, setSearch] = useState('')
  const [openId, setOpenId] = useState<string | null>(null)
  const { data, isLoading } = useQuery({
    queryKey: ['authenticated-writing', sessionId],
    queryFn: async () => (await authenticatedWritingApi.session(sessionId)).data.items,
    refetchInterval: 10000, // the lights follow the students while they write
  })
  const items = useMemo(() => {
    const terms = search.toLowerCase().split(/\s+/).filter(Boolean)
    return (data ?? []).filter((item) => terms.every((term) => `${item.student} ${item.title}`.toLowerCase().includes(term)))
  }, [data, search])

  if (isLoading || !data) return <div className="flex justify-center py-10"><Spinner /></div>

  const sealed = data.filter((item) => item.sealed_at).length
  return (
    <section className="ds-panel space-y-5 rounded-[var(--ds-radius-panel)] p-4 sm:p-5">
      <div className="space-y-1">
        <h2 className="text-lg font-semibold text-[var(--text-primary)]">{tl("Scrittura autenticata")}</h2>
        <p className="text-sm text-[var(--text-secondary)]">
          {tl("Testi scritti solo da tastiera, senza incolla e senza AI. Per ognuno: tempi, pause, cancellazioni, cambi di finestra e controlli di autenticità. Le metriche non sono un voto.")}
        </p>
      </div>
      {data.length > 0 && (
        <div className="grid grid-cols-3 gap-2">
          {[
            { label: tl("Documenti"), value: data.length },
            { label: tl("Consegnati"), value: sealed },
            { label: tl("Da verificare"), value: data.filter((item) => !item.integrity.clean).length },
          ].map((tile) => (
            <div key={tile.label} className="ds-well rounded-[var(--card-radius)] p-3">
              <p className="text-xs text-[var(--text-secondary)]">{tile.label}</p>
              <p className="text-2xl font-semibold tabular-nums text-[var(--text-primary)]">{tile.value}</p>
            </div>
          ))}
        </div>
      )}
      {data.length > 6 && <SearchPill value={search} onValueChange={setSearch} placeholder={tl("Cerca studente o titolo...")} className="max-w-sm" />}
      {data.length === 0 ? (
        <p className="text-sm text-[var(--text-secondary)]">
          {tl("Nessuna scrittura autenticata in questa sessione. Gli studenti la avviano da Documenti con «Scrittura autenticata».")}
        </p>
      ) : (
        <div className="ds-well space-y-2">
          {items.map((item) => <Row key={item.draft_id} item={item} onOpen={() => setOpenId(item.draft_id)} />)}
        </div>
      )}
      {openId && <DraftDialog sessionId={sessionId} draftId={openId} onClose={() => setOpenId(null)} />}
    </section>
  )
}

function Row({ item, onOpen }: { item: AuthenticatedSessionItem; onOpen: () => void }) {
  const stats = [
    tl("{0} parole", item.summary.final_words),
    tl("{0} di scrittura", duration(item.summary.active_writing_s)),
    tl("{0} car/min", Math.round(item.production.chars_per_min)),
    tl("flusso {0}%", Math.round(item.fluency.flow_share * 100)),
    tl("{0} uscite dalla finestra", item.attention.focus_losses),
    ...(item.blocked_attempts ? [tl("{0} tentativi bloccati", item.blocked_attempts)] : []),
  ]
  const pause = item.signals?.find((signal) => signal.key === 'pause')
  const writingNow = !item.sealed_at && pause?.value != null && pause.value < 120
  return (
    <div className="ui-card ui-card-interactive grid w-full grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-3 p-3.5 text-left">
      <button type="button" onClick={onOpen} className="min-w-0 text-left outline-none focus-visible:shadow-[var(--ds-shadow-focus)]">
        <span className="block min-w-0 space-y-1.5">
        <span className="flex flex-wrap items-center gap-2">
          <span className="truncate text-sm font-semibold text-[var(--text-primary)]">{item.student}</span>
          <span className="truncate text-sm text-[var(--text-secondary)]">{item.title}</span>
        </span>
        <span className="flex flex-wrap items-center gap-1.5">
          {item.sealed_at ? <StatusPill tone="done">{tl("Consegnato")}</StatusPill> : writingNow ? <StatusPill tone="progress">{tl("Sta scrivendo")}</StatusPill> : <StatusPill tone="idle">{tl("In pausa")}</StatusPill>}
          <IntegrityPill clean={item.integrity.clean} />
          <span className="text-xs text-[var(--text-secondary)]">{stats.join(' · ')}</span>
        </span>
      </span>
      </button>
      {!item.sealed_at && item.signals?.length ? <WritingSignals signals={item.signals} /> : <span />}
      <button type="button" onClick={onOpen} aria-label={tl("Apri")} className="rounded-full p-1 outline-none focus-visible:shadow-[var(--ds-shadow-focus)]">
        <ChevronRight className="h-4 w-4 text-[var(--text-secondary)]" />
      </button>
    </div>
  )
}

export function DraftDialog({ sessionId, draftId, onClose }: { sessionId: string; draftId: string; onClose: () => void }) {
  const [view, setView] = useState<'metrics' | 'text'>('metrics')
  const { data } = useQuery({
    queryKey: ['authenticated-writing', sessionId, draftId],
    queryFn: async () => (await authenticatedWritingApi.sessionDraft(sessionId, draftId)).data,
  })
  const html = useMemo(() => sanitizeDocumentHtml(data?.text_html ?? ''), [data?.text_html])
  return (
    <Dialog open onOpenChange={(next) => { if (!next) onClose() }}>
      <DialogContent size="lg" surface="base" className="!grid max-h-[90dvh] grid-rows-[auto_minmax(0,1fr)] gap-0 overflow-hidden p-0">
        <DialogHeader className="space-y-3 px-6 pb-4 pt-5">
          <div className="space-y-1">
            <DialogTitle>{data ? `${data.student} · ${data.draft.title}` : tl("Caricamento…")}</DialogTitle>
            <DialogDescription>{tl("Metriche del processo di scrittura e testo consegnato. Il giudizio resta al docente.")}</DialogDescription>
          </div>
          <SegmentedControl<'metrics' | 'text'> label={tl("Vista")} value={view} onChange={setView} density="compact" className="w-fit"
            options={[{ value: 'metrics', label: tl("Metriche") }, { value: 'text', label: tl("Testo") }]} />
        </DialogHeader>
        <div className="min-h-0 overflow-y-auto px-6 pb-6">
          {!data ? <div className="flex justify-center py-10"><Spinner /></div> : view === 'metrics' ? <AuthenticatedWritingReport report={data} /> : (
            <div className="theme-keep prose max-w-none rounded-[var(--card-radius)] bg-white p-6 text-[#1f2937]" dangerouslySetInnerHTML={{ __html: html }} />
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
