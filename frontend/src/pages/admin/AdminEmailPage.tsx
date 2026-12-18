import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useSearchParams } from 'react-router-dom'
import { Eye, FilePlus2, Monitor, Save, Send, Smartphone } from '@/components/icons'
import { AdminBadge, AdminNotice, AdminPageHeader, AdminSection, AdminTabs } from '@/components/admin/AdminUI'
import { UpdateMailEditor } from '@/components/admin/UpdateMailEditor'
import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Input, SearchPill, SegmentedControl } from '@/design'
import api from '@/lib/api'
import { tl, tlDyn } from '@/i18n/tl'
import TransactionalTemplates from './TeacherRequestsPage'

const BASE = '/admin/update-mails'
const LIST = ['admin-update-mails']

type MailCounts = Partial<Record<'queued' | 'sending' | 'sent' | 'failed' | 'skipped' | 'uncertain', number>>
type Mail = {
  id: string; release_id: string | null; subject: string; revision: number;
  approved_at: string | null; updated_at: string; status: 'draft' | 'sending' | 'finished'; counts: MailCounts
}
type MailDetail = Mail & {
  body_html: string; preview_html: string; release_title: string | null; release_version: string | null; excluded_ids: string[];
  sections: { section: string; path: string }[]; issues: { email: string; state: string; reason: string }[]
}
type Recipient = { id: string; name: string; email: string; institution?: string }
type Directory = { items: Recipient[]; token: string }
type Review = { count: number; total: number; token: string }

function errorText(error: unknown) {
  const detail = (error as { response?: { data?: { detail?: unknown } } }).response?.data?.detail
  return typeof detail === 'string' ? tlDyn(detail) : tl('Operazione non riuscita. Riprova.')
}

function MailBadge({ mail }: { mail: Mail }) {
  if (mail.status === 'draft') return <AdminBadge tone="neutral">{tl('Bozza')}</AdminBadge>
  if (mail.status === 'sending') return <AdminBadge tone="accent">{tl('Invio in corso')}</AdminBadge>
  if (mail.counts.failed || mail.counts.uncertain || mail.counts.skipped) return <AdminBadge tone="warning">{tl('Invio concluso con esiti da verificare')}</AdminBadge>
  return <AdminBadge tone="success">{tl('Inviata')}</AdminBadge>
}

export default function AdminEmailPage() {
  const [params, setParams] = useSearchParams()
  const view = params.get('view') === 'templates' ? 'templates' : 'updates'
  const dirty = useRef(false)
  const originRelease = params.get('release')
  const selected = params.get('mail')
  const [reloaded, setReloaded] = useState(0)
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState('')
  const client = useQueryClient()
  const list = useQuery({ queryKey: LIST, queryFn: async () => (await api.get<Mail[]>(BASE)).data, enabled: view === 'updates',
    refetchInterval: query => query.state.data?.some(item => item.status === 'sending') ? 3000 : false })
  const active = selected || list.data?.find(mail => !!originRelease && mail.release_id === originRelease)?.id || list.data?.[0]?.id
  const detail = useQuery({ queryKey: [...LIST, active], queryFn: async () => (await api.get<MailDetail>(`${BASE}/${active}`)).data,
    enabled: view === 'updates' && !!active, refetchInterval: query => query.state.data?.status === 'sending' ? 2000 : false })

  function navigate(next: Record<string, string>) {
    if (dirty.current && !window.confirm(tl('Vuoi uscire dalla bozza senza salvare le modifiche?'))) return false
    dirty.current = false
    setParams(next)
    return true
  }

  async function create() {
    if (dirty.current && !window.confirm(tl('Vuoi uscire dalla bozza senza salvare le modifiche?'))) return
    setCreating(true)
    setError('')
    try {
      const { data } = await api.post<Mail>(BASE)
      dirty.current = false
      setParams({ mail: data.id })
      await client.invalidateQueries({ queryKey: LIST })
    } catch (reason) { setError(errorText(reason)) }
    finally { setCreating(false) }
  }

  return <div className="space-y-4">
    <AdminPageHeader title={tl('Email & Messaggi')} description={tl('Prepara gli aggiornamenti per i docenti e gestisci i template di servizio.')}
      actions={view === 'updates' && <Button type="button" tone="accent" surface="solid" onClick={() => void create()} disabled={creating}><FilePlus2 />{tl('Nuova bozza')}</Button>} />
    <AdminTabs value={view} onChange={next => navigate(next === 'templates' ? { view: next } : {})}
      options={[[ 'updates', tl('Aggiornamenti') ], [ 'templates', tl('Template di servizio') ]]} />
    {view === 'templates' ? <TransactionalTemplates showHeader={false} /> : <>
      {error && <AdminNotice tone="danger">{error}</AdminNotice>}
      {list.error && <AdminNotice tone="danger">{errorText(list.error)}</AdminNotice>}
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(210px,280px)_minmax(0,1fr)]">
        <AdminSection title={tl('Bozze e invii')} description={tl('Le nuove release pubblicate compaiono qui come bozze.')}
          bodyClassName="space-y-1.5 lg:max-h-[68vh] lg:overflow-auto">
          {list.isPending && <p className="text-[var(--admin-ink-2)]">{tl('Caricamento…')}</p>}
          {list.data?.length === 0 && <p className="text-[var(--admin-ink-2)]">{tl('Non ci sono bozze di aggiornamento.')}</p>}
          {list.data?.map(mail => <button key={mail.id} type="button" aria-pressed={active === mail.id}
            onClick={() => { if (mail.id !== active) navigate({ mail: mail.id }) }}
            className={`block w-full rounded-lg px-3 py-2 text-left ${active === mail.id ? 'ds-selected' : 'bg-[var(--admin-surface-2)] hover:bg-[var(--admin-surface-3)]'}`}>
            <span className="mb-1.5 block break-words text-sm font-medium">{mail.subject || tl('Bozza senza oggetto')}</span>
            <MailBadge mail={mail} />
          </button>)}
        </AdminSection>
        {detail.error ? <AdminNotice tone="danger">{errorText(detail.error)}</AdminNotice> : detail.data
          ? <MailWorkspace key={`${detail.data.id}:${reloaded}`} mail={detail.data} onDirty={value => { dirty.current = value }}
            reload={async () => { await detail.refetch(); setReloaded(value => value + 1) }} />
          : active && <AdminSection><p>{tl('Caricamento…')}</p></AdminSection>}
      </div>
    </>}
  </div>
}

function MailWorkspace({ mail, onDirty, reload }: { mail: MailDetail; onDirty: (value: boolean) => void; reload: () => Promise<void> }) {
  const client = useQueryClient()
  const [subject, setSubject] = useState(mail.subject)
  const [html, setHtml] = useState(mail.body_html)
  const [revision, setRevision] = useState(mail.revision)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [saving, setSaving] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [suggesting, setSuggesting] = useState(false)
  const [suggestions, setSuggestions] = useState<{ title: string; html: string }[]>([])
  const [conflict, setConflict] = useState(false)
  const [preview, setPreview] = useState<string | null>(null)
  const [dirty, setDirty] = useState(false)
  const examples = useQuery({ queryKey: [...LIST, 'examples'], queryFn: async () => (await api.get<{ title: string; html: string }[]>(`${BASE}/examples`)).data,
    enabled: !mail.approved_at })
  const markDirty = () => { setDirty(true); onDirty(true); setNotice('') }

  useEffect(() => {
    if (!dirty) return
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])

  async function save(review: boolean) {
    if (saving || uploading) return
    setSaving(true)
    setError('')
    try {
      const { data } = await api.put<{ revision: number; preview_html: string }>(`${BASE}/${mail.id}`, { subject, body_html: html, revision })
      setRevision(data.revision)
      onDirty(false)
      setDirty(false)
      if (review) setPreview(data.preview_html)
      else setNotice(tl('Bozza salvata.'))
      await client.invalidateQueries({ queryKey: LIST })
    } catch (reason) {
      setError(errorText(reason))
      setConflict((reason as { response?: { status?: number } }).response?.status === 409)
    }
    finally { setSaving(false) }
  }

  async function suggestActivities() {
    setSuggesting(true)
    setError('')
    try {
      const { data } = await api.post<{ title: string; html: string }[]>(`${BASE}/${mail.id}/suggest-activities`)
      setSuggestions(data)
      setNotice(tl('Attività suggerite disponibili nel menu dell’editor.'))
    } catch (reason) { setError(errorText(reason)) }
    finally { setSuggesting(false) }
  }

  if (mail.approved_at) {
    const counts = mail.counts
    const failed = (counts.failed || 0) + (counts.uncertain || 0) + (counts.skipped || 0)
    return <AdminSection title={mail.subject} actions={<MailBadge mail={mail} />} bodyClassName="space-y-4">
      <div className="flex flex-wrap gap-3 text-sm text-[var(--admin-ink-2)]" role="status">
        <span>{tl('Inviate: {0}', counts.sent || 0)}</span>
        <span>{tl('In coda: {0}', (counts.queued || 0) + (counts.sending || 0))}</span>
        {!!failed && <span>{tl('Da verificare: {0}', failed)}</span>}
        {!!mail.excluded_ids.length && <span>{tl('Esclusi: {0}', mail.excluded_ids.length)}</span>}
      </div>
      {mail.issues.length > 0 && <div className="max-h-44 space-y-1 overflow-auto text-sm">
        {mail.issues.map(issue => <p key={issue.email}><strong>{issue.email}</strong> · {tlDyn(issue.reason || issue.state)}</p>)}
      </div>}
      <MailPreview html={mail.preview_html} />
    </AdminSection>
  }

  return <>
    <AdminSection title={tl('Componi aggiornamento')} description={mail.release_version ? `${mail.release_version} · ${mail.release_title}` : undefined}
      actions={<MailBadge mail={mail} />} bodyClassName="space-y-4">
      {error && <AdminNotice tone="danger">{error}{conflict && <div className="mt-2">
        <Button type="button" tone="neutral" surface="soft" density="compact" onClick={() => {
          if (!dirty || window.confirm(tl('Vuoi ricaricare la bozza senza salvare le modifiche locali?'))) { onDirty(false); void reload() }
        }}>{tl('Ricarica bozza')}</Button>
      </div>}</AdminNotice>}
      {notice && <p className="text-sm text-[var(--admin-ink-2)]" role="status">{notice}</p>}
      <label className="grid gap-1.5 text-sm font-medium">
        {tl('Oggetto email')}
        <Input value={subject} maxLength={200} onChange={event => { setSubject(event.currentTarget.value); markDirty() }} />
      </label>
      {!!mail.sections.length && <div className="flex flex-wrap items-center gap-2 text-sm text-[var(--admin-ink-2)]">
        <span>{tl('Sezioni da aprire per gli screenshot')}</span>
        {mail.sections.map(section => <Button key={section.section} asChild tone="neutral" surface="soft" density="compact">
          <a href={section.path} target="_blank" rel="noreferrer">{section.section}</a>
        </Button>)}
      </div>}
      {mail.release_id && <Button type="button" tone="neutral" surface="soft" density="compact" disabled={suggesting}
        onClick={() => void suggestActivities()}>{suggesting ? tl('Preparo le attività…') : tl('Suggerisci attività dalla release')}</Button>}
      <UpdateMailEditor content={html} onChange={next => { if (next !== html) { setHtml(next); markDirty() } }}
        examples={[...suggestions, ...(examples.data || [])]} readOnly={saving} onUploadBusy={setUploading}
        upload={async file => {
          const form = new FormData()
          form.append('file', file)
          return (await api.post<{ src: string; alt: string }>(`${BASE}/${mail.id}/images`, form)).data
        }} />
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" tone="neutral" surface="soft" onClick={() => void save(false)} disabled={saving || uploading}><Save />{tl('Salva bozza')}</Button>
        <Button type="button" tone="accent" surface="solid" onClick={() => void save(true)} disabled={saving || uploading || !subject.trim()}><Eye />{tl('Rivedi e prepara l’invio')}</Button>
      </div>
    </AdminSection>
    {preview && <MailReview mailId={mail.id} revision={revision} subject={subject} preview={preview} initialExclusions={mail.excluded_ids}
      onClose={() => {
        setPreview(null)
        void client.invalidateQueries({ queryKey: [...LIST, mail.id] })
      }} onQueued={async count => {
        setPreview(null)
        setNotice(tl('Invio accodato per {0} destinatari.', count))
        await client.invalidateQueries({ queryKey: LIST })
      }} />}
  </>
}

function MailPreview({ html }: { html: string }) {
  const [device, setDevice] = useState<'desktop' | 'mobile'>('desktop')
  return <div className="space-y-2">
    <SegmentedControl value={device} onChange={setDevice} label={tl('Dimensione anteprima')} density="compact"
      options={[{ value: 'desktop', label: tl('Desktop'), icon: <Monitor /> }, { value: 'mobile', label: tl('Telefono'), icon: <Smartphone /> }]} />
    <div className="overflow-hidden rounded-xl bg-[var(--admin-surface-2)]">
      <iframe srcDoc={html} sandbox="allow-same-origin" title={tl('Anteprima email')} className={`mx-auto block h-[47vh] min-h-56 w-full bg-white ${device === 'mobile' ? 'max-w-[390px]' : ''}`} />
    </div>
  </div>
}

function MailReview({ mailId, revision, subject, preview, initialExclusions, onClose, onQueued }: {
  mailId: string; revision: number; subject: string; preview: string; initialExclusions: string[]; onClose: () => void; onQueued: (count: number) => Promise<void>
}) {
  const [step, setStep] = useState<'preview' | 'recipients' | 'confirm'>('preview')
  const [excluded, setExcluded] = useState(new Set(initialExclusions))
  const [search, setSearch] = useState('')
  const [verified, setVerified] = useState<Review | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const directory = useQuery({ queryKey: [...LIST, 'directory'], queryFn: async () => (await api.get<Directory>(`${BASE}/directory`)).data,
    enabled: step !== 'preview', staleTime: 0 })
  const total = directory.data?.items.length || 0
  const included = directory.data?.items.filter(row => !excluded.has(row.id)).length || 0
  const needle = search.toLocaleLowerCase().trim()
  const shown = directory.data?.items.filter(row => `${row.name} ${row.email} ${row.institution || ''}`.toLocaleLowerCase().includes(needle)) || []

  async function review() {
    if (!directory.data || busy) return
    setBusy(true)
    setError('')
    try {
      const { data } = await api.post<Review>(`${BASE}/${mailId}/review`, { revision, excluded_ids: [...excluded], directory_token: directory.data.token })
      setVerified(data)
      setStep('confirm')
    } catch (reason) { setError(errorText(reason)); await directory.refetch() }
    finally { setBusy(false) }
  }

  async function send() {
    if (!verified || busy) return
    setBusy(true)
    setError('')
    try {
      const { data } = await api.post<{ queued: number }>(`${BASE}/${mailId}/send`, { revision, excluded_ids: [...excluded], token: verified.token })
      await onQueued(data.queued)
    } catch (reason) { setError(errorText(reason)); setStep('recipients'); await directory.refetch() }
    finally { setBusy(false) }
  }

  return <Dialog open onOpenChange={open => { if (!open && !busy) onClose() }}>
    <DialogContent size="xl" className="max-h-[calc(100dvh-2rem)] overflow-auto">
      <DialogHeader>
        <DialogTitle>{step === 'preview' ? tl('Rivedi la mail') : step === 'recipients' ? tl('Vuoi escludere qualcuno dall’indirizzario?') : tl('Conferma l’invio')}</DialogTitle>
        <DialogDescription>{step === 'recipients' ? tl('L’indirizzario include i docenti iscritti con un account attivo e verificato.') : subject}</DialogDescription>
      </DialogHeader>
      {error && <p role="alert" className="text-sm text-[var(--ds-status-late-ink)]">{error}</p>}
      {step === 'preview' && <MailPreview html={preview} />}
      {step === 'recipients' && <div className="space-y-3">
        {directory.error && <p role="alert" className="text-sm text-[var(--ds-status-late-ink)]">{errorText(directory.error)}</p>}
        {directory.isPending ? <p>{tl('Caricamento indirizzario…')}</p> : <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <SearchPill value={search} onValueChange={setSearch} placeholder={tl('Cerca per nome, indirizzo o scuola')} aria-label={tl('Cerca destinatari')} onClear={() => setSearch('')} />
            <span className="text-sm" role="status">{tl('{0} inclusi · {1} esclusi', included, total - included)}</span>
          </div>
          <div className="max-h-[42vh] min-h-24 space-y-1 overflow-auto rounded-xl bg-[var(--ds-well)] p-2">
            {shown.length === 0 && <p className="p-2 text-sm text-[var(--text-secondary)]">{tl('Nessun destinatario trovato.')}</p>}
            {shown.map(row => <label key={row.id} className="flex cursor-pointer items-start gap-3 rounded-lg bg-[var(--ds-well-tile)] px-3 py-2">
              <input type="checkbox" checked={!excluded.has(row.id)} aria-label={tl('Includi {0}', row.email)} onChange={event => {
                const checked = event.currentTarget.checked
                setExcluded(previous => { const next = new Set(previous); if (checked) next.delete(row.id); else next.add(row.id); return next })
              }} className="mt-1" />
              <span className="min-w-0 break-words text-sm"><strong>{row.name || row.email}</strong>
                <span className="block text-xs text-[var(--text-secondary)]">{[row.name && row.email, row.institution].filter(Boolean).join(' · ')}</span></span>
            </label>)}
          </div>
        </>}
      </div>}
      {step === 'confirm' && verified && <div className="space-y-1 text-sm">
        <p>{verified.count === 1 ? tl('La mail sarà inviata a un docente.') : tl('La mail sarà inviata singolarmente a {0} docenti.', verified.count)}</p>
        <p>{tl('Esclusi: {0}', verified.total - verified.count)}</p>
      </div>}
      <DialogFooter>
        <Button type="button" tone="neutral" surface="soft" disabled={busy} onClick={() => {
          if (step === 'preview') onClose()
          else setStep(step === 'confirm' ? 'recipients' : 'preview')
        }}>{step === 'preview' ? tl('Torna alla composizione') : tl('Indietro')}</Button>
        {step === 'preview' && <Button type="button" tone="accent" surface="solid" onClick={() => setStep('recipients')}>{tl('Rivedi destinatari')}</Button>}
        {step === 'recipients' && <Button type="button" tone="accent" surface="solid" disabled={busy || !included} onClick={() => void review()}>{tl('Conferma destinatari')}</Button>}
        {step === 'confirm' && verified && <Button type="button" tone="accent" surface="solid" disabled={busy} onClick={() => void send()}>
          <Send />{verified.count === 1 ? tl('Invia a 1 docente') : tl('Invia a {0} docenti', verified.count)}
        </Button>}
      </DialogFooter>
    </DialogContent>
  </Dialog>
}
