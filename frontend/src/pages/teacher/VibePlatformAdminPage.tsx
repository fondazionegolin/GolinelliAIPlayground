import { useEffect, useState, type FormEvent } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Button, Input, SectionHeading, Select, Spinner, Textarea } from '@/design'
import { Copy, ExternalLink, Loader2, Plus, Upload } from '@/components/icons'
import { tl } from '@/i18n/tl'
import VibePlatformFrame from '@/components/coding/VibePlatformFrame'
import { platformError, platformRequestId, vibePlatformApi, type PlatformAsset, type PlatformLaunch, type PlatformMember, type PlatformRecord, type PlatformValues } from '@/lib/vibePlatform'

const roleLabels = () => ({ owner: tl('Creatore'), editor: tl('Redattore'), reviewer: tl('Revisore'), participant: tl('Partecipante'), viewer: tl('Lettore') })
const displayValue = (value: unknown) => typeof value === 'boolean' ? (value ? tl('Sì') : tl('No')) : String(value ?? '')
const date = (value?: string | null) => value ? new Date(value).toLocaleString() : '—'

function Pagination({ offset, more, onChange }: { offset: number; more: boolean; onChange: (value: number) => void }) {
  if (!offset && !more) return null
  return <div className="flex gap-2">
    <Button variant="ghost" disabled={!offset} onClick={() => onChange(Math.max(0, offset - 50))}>{tl('Indietro')}</Button>
    <Button variant="ghost" disabled={!more} onClick={() => onChange(offset + 50)}>{tl('Avanti')}</Button>
  </div>
}

/** The teacher back-end generated with the platform (Admin.tsx), run with management rights. */
function TeacherApp({ platformId }: { platformId: string }) {
  const [launch, setLaunch] = useState<PlatformLaunch | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    setLaunch(null)
    setError('')
    vibePlatformApi.launch(platformId, platformRequestId(), true)
      .then(({ data }) => { if (active) setLaunch(data) })
      .catch((cause) => { if (active) setError(platformError(cause, tl('Pannello non disponibile.'))) })
    return () => { active = false }
  }, [platformId])
  if (error) return <p role="alert" className="text-sm text-[var(--brand-red-text)]">{error}</p>
  if (!launch) return <div className="grid h-40 place-items-center"><Spinner /></div>
  return <div className="flex h-[78vh] min-h-[28rem] flex-col overflow-hidden rounded-[var(--ds-radius-panel)]"><VibePlatformFrame launch={launch} /></div>
}

export default function VibePlatformAdminPage() {
  const { platformId = '' } = useParams()
  const queryClient = useQueryClient()
  const [tab, setTab] = useState<'app' | 'records' | 'assets' | 'activity' | 'access'>('records')
  const [tabTouched, setTabTouched] = useState(false)
  const [collectionKey, setCollectionKey] = useState('')
  const [recordOffset, setRecordOffset] = useState(0)
  const [eventOffset, setEventOffset] = useState(0)
  const [person, setPerson] = useState('')
  const [action, setAction] = useState('')
  const [draft, setDraft] = useState<{ id?: string; values: PlatformValues }>()
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<PlatformMember['role']>('viewer')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  const queryRoot = ['vibe-platform', platformId]
  const admin = useQuery({ queryKey: [...queryRoot, 'admin'], queryFn: async () => (await vibePlatformApi.admin(platformId)).data, retry: false })
  const info = admin.data
  const edit = info?.role === 'owner' || info?.role === 'editor'
  const collections = info?.schema.collections ?? []
  const collection = collections.find((item) => item.key === collectionKey) ?? collections[0]
  const files = useQuery({ queryKey: [...queryRoot, 'assets'], queryFn: async () => (await vibePlatformApi.assets(platformId)).data, enabled: !!info && (tab === 'assets' || tab === 'records') })
  const records = useQuery({
    queryKey: [...queryRoot, 'records', collection?.key, recordOffset],
    queryFn: async () => (await vibePlatformApi.records(platformId, collection.key, true, recordOffset)).data,
    enabled: !!collection && tab === 'records',
  })
  const activity = useQuery({ queryKey: [...queryRoot, 'activity'], queryFn: async () => (await vibePlatformApi.activity(platformId)).data, enabled: !!info && (tab === 'activity' || tab === 'records'), refetchInterval: tab === 'activity' ? 15000 : false })
  const events = useQuery({
    queryKey: [...queryRoot, 'events', person, action, eventOffset],
    queryFn: async () => (await vibePlatformApi.events(platformId, eventOffset, person || undefined, action || undefined)).data,
    enabled: !!info && tab === 'activity', refetchInterval: 15000,
  })

  useEffect(() => {
    setDraft(undefined)
    setRecordOffset(0)
    setEventOffset(0)
    setPerson('')
    setAction('')
    setCollectionKey('')
    setError('')
    setCopied(false)
  }, [platformId])

  useEffect(() => { if (info?.has_admin && !tabTouched) setTab('app') }, [info?.has_admin, tabTouched])

  const refresh = () => queryClient.invalidateQueries({ queryKey: queryRoot })
  const run = async (operation: () => Promise<unknown>) => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await operation()
      await refresh()
    } catch (cause) {
      setError(platformError(cause, tl('Operazione non riuscita.')))
    } finally {
      setBusy(false)
    }
  }
  const selectRecord = (record: PlatformRecord) => setDraft({ id: record.id, values: { ...record.values } })
  const changeField = (key: string, value: PlatformValues[string]) =>
    setDraft((current) => current ? { ...current, values: { ...current.values, [key]: value } } : undefined)
  const saveRecord = async (event: FormEvent) => {
    event.preventDefault()
    if (!draft || !collection) return
    await run(async () => {
      const { data } = await vibePlatformApi.save(platformId, collection.key, draft.values, true, draft.id)
      selectRecord(data)
    })
  }
  const upload = (file?: File, field?: string) => {
    if (!file) return
    void run(async () => {
      const { data } = await vibePlatformApi.upload(platformId, file, file.name)
      if (field) changeField(field, data.id)
    })
  }
  const download = (asset: PlatformAsset) => void run(async () => {
    const { data } = await vibePlatformApi.asset(platformId, asset.id, true)
    const url = URL.createObjectURL(data)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = asset.name
    anchor.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  })

  if (admin.isPending) return <div className="m-8"><Spinner /></div>
  if (!info) return <p role="alert" className="m-8">{platformError(admin.error, tl('Pannello non disponibile.'))}</p>
  const current = records.data?.items.find((record) => record.id === draft?.id)
  const memberLabels = roleLabels()
  const personName = (key?: string) => activity.data?.find((entry) => entry.key === key)?.name ?? '—'

  return <main className="mx-auto max-w-6xl space-y-5 px-4 py-6 sm:px-7">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <SectionHeading section="/teacher/coding" subtitle={tl('Amministrazione piattaforma · Versione {0}', info.revision)}
        className="text-2xl font-semibold" subtitleClassName="text-sm text-[var(--text-secondary)]">{info.title}</SectionHeading>
      <div className="flex flex-wrap gap-2">
        <Link to={info.project_id ? `/teacher/coding?project=${info.project_id}` : '/teacher/coding'} className="ds-control inline-flex items-center px-4 py-2 text-sm" title={tl('Torna al progetto in Vibe Lab')}>{tl('Vibe Lab')}</Link>
        <Button type="button" variant="ghost" onClick={() => void run(async () => {
          await navigator.clipboard.writeText(new URL(info.url_path, window.location.origin).href)
          setCopied(true)
        })}><Copy className="h-4 w-4" />{copied ? tl('Link copiato') : tl('Copia link')}</Button>
        <a href={info.url_path} target="_blank" rel="noreferrer" className="ds-control inline-flex items-center gap-2 px-4 py-2 text-sm"><ExternalLink className="h-4 w-4" />{tl('Apri piattaforma')}</a>
      </div>
    </div>
    <nav className="ds-control flex flex-wrap gap-1 p-1" aria-label={tl('Amministrazione piattaforma')}>
      {([...(info.has_admin ? [['app', tl('Pannello')] as const] : []), ['records', tl('Dati')], ['assets', tl('File')], ['activity', tl('Attività')], ['access', tl('Accessi')]] as const).map(([value, label]) =>
        <Button key={value} variant="ghost" aria-pressed={tab === value} className={tab === value ? 'ds-selected' : ''} onClick={() => { setTabTouched(true); setTab(value) }}>{label}</Button>)}
    </nav>
    {busy && <span role="status" className="flex items-center gap-2 text-sm text-[var(--text-secondary)]"><Loader2 className="h-4 w-4 animate-spin" />{tl('Salvataggio…')}</span>}
    {error && <p role="alert" className="text-sm text-[var(--brand-red-text)]">{error}</p>}
    {tab === 'app' && info.has_admin && <TeacherApp platformId={platformId} />}
    {tab === 'records' && collection && (
      <div className="grid gap-4 lg:grid-cols-2">
        <section className="ds-panel space-y-3 rounded-[var(--ds-radius-panel)] p-4">
          <div className="flex flex-wrap items-end gap-2">
            <label className="min-w-48 flex-1 space-y-1 text-sm">
              <span>{tl('Raccolta')}</span>
              <Select value={collection.key} onChange={(e) => { setCollectionKey(e.target.value); setDraft(undefined); setRecordOffset(0) }}>
                {collections.map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}
              </Select>
            </label>
            {edit && <Button type="button" tone="accent" surface="solid" onClick={() => setDraft({ values: {} })}><Plus className="h-4 w-4" />{tl('Nuovo record')}</Button>}
          </div>
          {records.isPending && <Spinner />}
          {records.isError && <p role="alert">{tl('Impossibile caricare i contenuti.')}</p>}
          {records.data?.items.length === 0 && <p className="text-sm text-[var(--text-secondary)]">{tl('Ancora nessun record.')}</p>}
          <ul className="space-y-1">
            {records.data?.items.map((record) => (
              <li key={record.id}>
                <button type="button" className={`ds-control flex w-full flex-col p-3 text-left text-sm ${draft?.id === record.id ? 'ds-selected' : ''}`} onClick={() => selectRecord(record)}>
                  <span className="max-w-full truncate font-semibold">{displayValue(record.values[collection.fields[0].key]) || tl('Record')}</span>
                  <span className="text-xs text-[var(--text-secondary)]">{collection.mode === 'personal' ? personName(record.author) : record.draft_changed ? tl('Bozza aggiornata') : record.published ? tl('Pubblicato') : tl('Bozza')} · {date(record.updated_at)}</span>
                </button>
              </li>))}
          </ul>
          <Pagination offset={recordOffset} more={!!records.data?.has_more} onChange={(value) => { setDraft(undefined); setRecordOffset(value) }} />
        </section>
        {draft && <form onSubmit={(event) => void saveRecord(event)} className="ds-panel space-y-3 rounded-[var(--ds-radius-panel)] p-4">
          <h2 className="font-semibold">{draft.id ? tl('Dettaglio record') : tl('Nuovo record')}</h2>
          {collection.fields.map((field) => {
            const value = draft.values[field.key]
            const disabled = !edit || busy
            if (field.type === 'boolean') return <label key={field.key} className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={value === true} disabled={disabled} onChange={(e) => changeField(field.key, e.target.checked)} />{field.label}
            </label>
            if (field.type === 'image' || field.type === 'file') return <div key={field.key} className="space-y-1 text-sm">
              <label className="block">{field.label}
                <Select value={String(value ?? '')} disabled={disabled} onChange={(e) => changeField(field.key, e.target.value || null)}>
                  <option value="">{tl('Scegli un file')}</option>
                  {files.data?.filter((file) => field.type !== 'image' || file.media_type.startsWith('image/'))
                    .map((asset) => <option key={asset.id} value={asset.id}>{asset.name}</option>)}
                </Select>
              </label>
              {edit && <label className="ds-control inline-flex cursor-pointer items-center gap-2 px-3 py-2 text-xs">
                <Upload className="h-4 w-4" />{tl('Carica file')}
                <input className="sr-only" type="file" accept={field.type === 'image' ? 'image/png,image/jpeg,image/webp' : '.pdf,.txt,.csv,image/png,image/jpeg,image/webp'}
                  disabled={busy} onChange={(e) => { upload(e.target.files?.[0], field.key); e.target.value = '' }} />
              </label>}
            </div>
            return <label key={field.key} className="block space-y-1 text-sm">
              <span>{field.label}{field.required ? ' *' : ''}</span>
              {field.type === 'long_text'
                ? <Textarea value={String(value ?? '')} disabled={disabled} maxLength={16000} onChange={(e) => changeField(field.key, e.target.value)} />
                : <Input value={String(value ?? '')} disabled={disabled} type={field.type === 'number' ? 'number' : 'text'} step={field.type === 'number' ? 'any' : undefined}
                  maxLength={400} onChange={(e) => changeField(field.key, field.type === 'number' ? (e.target.value ? e.target.valueAsNumber : null) : e.target.value)} />}
            </label>
          })}
          {edit && <div className="flex flex-wrap gap-2">
            <Button type="submit" tone="accent" surface="solid" disabled={busy}>{tl('Salva')}</Button>
            {draft.id && collection.mode !== 'personal' && <>
              <Button type="button" variant="ghost" disabled={busy} onClick={() => void run(async () => {
                const { data: saved } = await vibePlatformApi.save(platformId, collection.key, draft.values, true, draft.id)
                const { data } = await vibePlatformApi.visibility(platformId, collection.key, saved.id, true)
                selectRecord(data)
              })}>{tl('Pubblica contenuto')}</Button>
              {current?.published && <Button type="button" variant="ghost" disabled={busy} onClick={() => void run(async () => {
                await vibePlatformApi.visibility(platformId, collection.key, draft.id!, false)
              })}>{tl('Ritira')}</Button>}
            </>}
            {draft.id && <Button type="button" variant="ghost" disabled={busy} onClick={() => {
              if (window.confirm(tl('Eliminare questo record?'))) void run(async () => {
                await vibePlatformApi.remove(platformId, collection.key, draft.id!, true)
                setDraft(undefined)
              })
            }}>{tl('Elimina')}</Button>}
          </div>}
        </form>}
      </div>
    )}
    {tab === 'assets' && <section className="ds-panel space-y-3 rounded-[var(--ds-radius-panel)] p-4">
      <h2 className="font-semibold">{tl('Archivio file')}</h2>
      {edit && <label className="ds-control inline-flex cursor-pointer items-center gap-2 px-3 py-2 text-sm">
        <Upload className="h-4 w-4" />{tl('Carica file')}
        <input className="sr-only" type="file" accept=".pdf,.txt,.csv,image/png,image/jpeg,image/webp" disabled={busy}
          onChange={(e) => { upload(e.target.files?.[0]); e.target.value = '' }} />
      </label>}
      {files.isPending && <Spinner />}
      {files.isError && <p role="alert">{tl('Impossibile caricare i file.')}</p>}
      <ul className="space-y-1">{files.data?.map((file) => <li key={file.id}>
        <Button variant="ghost" disabled={busy} onClick={() => download(file)}>{file.name} · {Math.ceil(file.size_bytes / 1024)} kB</Button>
      </li>)}</ul>
    </section>}
    {tab === 'activity' && <section className="ds-panel space-y-3 rounded-[var(--ds-radius-panel)] p-4">
      <div className="flex flex-wrap items-end gap-3">
        <label className="min-w-48 text-sm">{tl('Persona')}
          <Select value={person} onChange={(e) => { setPerson(e.target.value); setEventOffset(0) }}>
            <option value="">{tl('Tutte le persone')}</option>
            {activity.data?.map((entry) => <option key={entry.key} value={entry.key}>{entry.name} · {entry.opens ? tl('{0} aperture', entry.opens) : tl('Mai aperta')}</option>)}
          </Select>
        </label>
        <label className="min-w-48 text-sm">{tl('Evento')}
          <Input value={action} onChange={(e) => { setAction(e.target.value); setEventOffset(0) }} placeholder={tl('Tutti gli eventi')} />
        </label>
      </div>
      {events.isPending && <Spinner />}
      {events.isError && <p role="alert">{tl('Impossibile caricare il registro.')}</p>}
      {events.data?.items.length === 0 && <p className="text-sm text-[var(--text-secondary)]">{tl('Nessun evento per questa ricerca.')}</p>}
      <ul className="space-y-2">{events.data?.items.map((event) => <li key={event.id} className="ds-well rounded-xl px-3 py-2 text-sm">
        <p className="font-semibold">{event.name} · {event.action}</p>
        <p className="text-xs text-[var(--text-secondary)]">{date(event.at)} · {event.source === 'server' ? tl('Registrato da Golinelli.ai') : tl('Segnalato dall’app')} · {tl('Versione {0}', event.revision)}</p>
        <p className="text-xs">{[event.object_key, event.details.item, event.details.value].filter((part) => part != null).map(displayValue).join(' · ')}</p>
      </li>)}</ul>
      <Pagination offset={eventOffset} more={!!events.data?.has_more} onChange={setEventOffset} />
    </section>}
    {tab === 'access' && <section className="ds-panel space-y-4 rounded-[var(--ds-radius-panel)] p-4">
      <div className="flex flex-wrap gap-2">
        <Button variant="ghost" disabled={info.role !== 'owner' || busy} aria-pressed={info.active}
          onClick={() => void run(() => vibePlatformApi.settings(platformId, { active: !info.active, session_access: info.session_access }))}>{info.active ? tl('Piattaforma aperta') : tl('Piattaforma chiusa')}</Button>
        <Button variant="ghost" disabled={info.role !== 'owner' || busy} aria-pressed={info.session_access}
          onClick={() => void run(() => vibePlatformApi.settings(platformId, { active: info.active, session_access: !info.session_access }))}>{info.session_access ? tl('Accesso alla sessione attivo') : tl('Accesso su invito')}</Button>
      </div>
      {info.role === 'owner' && <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => {
        event.preventDefault()
        void run(async () => { await vibePlatformApi.member(platformId, email, role); setEmail('') })
      }}>
        <label className="min-w-56 text-sm">{tl('Account Golinelli.ai')}
          <Input type="email" value={email} required onChange={(e) => setEmail(e.target.value)} />
        </label>
        <label className="min-w-40 text-sm">{tl('Ruolo')}
          <Select value={role} onChange={(e) => setRole(e.target.value as PlatformMember['role'])}>
            {(['viewer', 'participant', 'editor', 'reviewer'] as const).map((value) => <option key={value} value={value}>{memberLabels[value]}</option>)}
          </Select>
        </label>
        <Button type="submit" tone="accent" surface="solid" disabled={busy}>{tl('Assegna accesso')}</Button>
      </form>}
      <ul className="space-y-1">{info.members.map((member) => <li key={member.key} className="ds-well flex items-center justify-between gap-2 rounded-xl p-2 text-sm">
        <span>{member.label} · {memberLabels[member.role]}</span>
        {info.role === 'owner' && <Button variant="ghost" density="compact" disabled={busy} onClick={() => void run(() => vibePlatformApi.removeMember(platformId, member.key))}>{tl('Rimuovi accesso')}</Button>}
      </li>)}</ul>
    </section>}
  </main>
}
