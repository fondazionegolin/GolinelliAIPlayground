import { useEffect, useState, type FormEvent } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Button, Input, SectionHeading, SegmentedControl, Select, Spinner, Textarea } from '@/design'
import { ArrowLeft, Check, Copy, ExternalLink, Loader2, Plus, Upload } from '@/components/icons'
import { tl } from '@/i18n/tl'
import VibePlatformFrame from '@/components/coding/VibePlatformFrame'
import { platformError, platformRequestId, vibePlatformApi, type PlatformAsset, type PlatformLaunch, type PlatformMember, type PlatformRecord, type PlatformValues } from '@/lib/vibePlatform'

const roleLabels = () => ({ owner: tl('Creatore'), editor: tl('Redattore'), reviewer: tl('Revisore'), participant: tl('Partecipante'), viewer: tl('Lettore') })
const roleHelp = () => ({
  editor: tl('Entra nell’area docente, modifica e pubblica i contenuti.'),
  reviewer: tl('Entra nell’area docente in sola lettura: contenuti, dati e attività.'),
  participant: tl('Usa l’app come uno studente, anche scrivendo i propri dati.'),
  viewer: tl('Apre l’app degli studenti in sola visione.'),
})

/** One short paragraph under the tabs: what this section is for. */
function SectionHelp({ title, children }: { title: string; children: React.ReactNode }) {
  return <div className="space-y-1 text-sm leading-relaxed text-[var(--text-secondary)]">
    <p className="font-semibold text-[var(--text-primary)]">{title}</p>
    <div className="space-y-1">{children}</div>
  </div>
}
const displayValue = (value: unknown) => typeof value === 'boolean' ? (value ? tl('Sì') : tl('No'))
  : Array.isArray(value) ? tl('{0} elementi', value.length)
  : value && typeof value === 'object' ? tl('Dati strutturati')
  : typeof value === 'string' && value.startsWith('data:image/') ? tl('Immagine')
  : String(value ?? '')

/** Structured field (quiz, lists): edited as JSON text, saved only when it parses. */
function JsonField({ label, value, disabled, onChange }: { label: string; value: unknown; disabled: boolean; onChange: (value: PlatformValues[string]) => void }) {
  const [text, setText] = useState(() => value == null ? '' : JSON.stringify(value, null, 2))
  const [invalid, setInvalid] = useState(false)
  return <label className="block space-y-1 text-sm">
    <span>{label}</span>
    <Textarea value={text} disabled={disabled} rows={8} className="font-mono text-xs" onChange={(e) => {
      setText(e.target.value)
      if (!e.target.value.trim()) { setInvalid(false); onChange(null); return }
      try { const parsed = JSON.parse(e.target.value); setInvalid(false); onChange(parsed) } catch { setInvalid(true) }
    }} />
    {invalid && <span className="text-xs text-[var(--brand-red-text)]">{tl('JSON non valido: correggilo prima di salvare.')}</span>}
  </label>
}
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
  const helpLabels = roleHelp()
  const personName = (key?: string) => activity.data?.find((entry) => entry.key === key)?.name ?? '—'

  return <main className="mx-auto max-w-6xl space-y-5 px-4 py-6 sm:px-7">
    <div className="flex flex-wrap items-center gap-3" title={tl('Area privata del docente: gestisci ciò che gli studenti trovano nella piattaforma, vedi cosa fanno e decidi chi può entrare.')}>
      <SectionHeading section="/teacher/coding" compact subtitle={tl('Versione {0}', info.revision)}
        className="truncate text-lg font-semibold" subtitleClassName="text-xs text-[var(--text-secondary)]">{info.title}</SectionHeading>
      <SegmentedControl
        label={tl('Amministrazione piattaforma')}
        value={tab}
        onChange={(value) => { setTabTouched(true); setTab(value) }}
        options={[
          ...(info.has_admin ? [{ value: 'app' as const, label: tl('Pannello docente'), title: tl('Il pannello creato insieme alla piattaforma') }] : []),
          { value: 'records' as const, label: tl('Dati'), title: tl('Contenuti e dati salvati dalla piattaforma') },
          { value: 'assets' as const, label: tl('File'), title: tl('Immagini e documenti caricati') },
          { value: 'activity' as const, label: tl('Attività'), title: tl('Registro di chi fa cosa') },
          { value: 'access' as const, label: tl('Accessi'), title: tl('Chi può entrare e con quale ruolo') },
        ]}
      />
      <div className="ml-auto flex gap-2">
        <Button asChild variant="secondary" title={tl('Torna al progetto in Vibe Lab')}>
          <Link to={info.project_id ? `/teacher/coding?project=${info.project_id}` : '/teacher/coding'}><ArrowLeft className="h-4 w-4" />{tl('Vibe Lab')}</Link>
        </Button>
        <Button type="button" variant="secondary" aria-label={tl('Copia link')} title={copied ? tl('Link copiato') : tl('Copia il link che gli studenti usano per aprire la piattaforma')} onClick={() => void run(async () => {
          await navigator.clipboard.writeText(new URL(info.url_path, window.location.origin).href)
          setCopied(true)
        })}>{copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}</Button>
        <Button asChild variant="secondary" aria-label={tl('Apri piattaforma')} title={tl('Apre la piattaforma come la vedono gli studenti')}>
          <a href={info.url_path} target="_blank" rel="noreferrer"><ExternalLink className="h-4 w-4" /></a>
        </Button>
      </div>
    </div>
    {busy && <span role="status" className="flex items-center gap-2 text-sm text-[var(--text-secondary)]"><Loader2 className="h-4 w-4 animate-spin" />{tl('Salvataggio…')}</span>}
    {error && <p role="alert" className="text-sm text-[var(--brand-red-text)]">{error}</p>}
    {tab === 'app' && info.has_admin && <>
      <SectionHelp title={tl('Pannello docente')}><p>{tl('È l’interfaccia di gestione creata insieme alla piattaforma: usala per aggiungere e cambiare i contenuti che gli studenti vedranno. Le tabelle «Dati», «File», «Attività» e «Accessi» qui accanto mostrano gli stessi dati in forma tecnica.')}</p></SectionHelp>
      <TeacherApp platformId={platformId} />
    </>}
    {tab === 'records' && collection && (<>
      <SectionHelp title={tl('Dati della piattaforma')}>
        <p>{tl('Qui trovi i contenuti della piattaforma, raggruppati in raccolte (per esempio «Lezioni» o «Esercizi»). Scegli una raccolta e seleziona un elemento per modificarlo.')}</p>
        <p>{tl('Le modifiche restano in bozza e gli studenti non le vedono: premi «Pubblica contenuto» per renderle visibili, «Ritira» per nasconderle di nuovo. Le raccolte personali o della comunità contengono invece ciò che gli studenti hanno scritto.')}</p>
      </SectionHelp>
      <div className="grid gap-4 lg:grid-cols-2">
        <section className="ds-well space-y-3">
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
                <button type="button" className={`ds-well-tile flex w-full flex-col rounded-xl !border-0 p-3 text-left text-sm ${draft?.id === record.id ? 'ds-selected' : ''}`} onClick={() => selectRecord(record)}>
                  <span className="max-w-full truncate font-semibold">{displayValue(record.values[collection.fields[0].key]) || tl('Record')}</span>
                  <span className="text-xs text-[var(--text-secondary)]">{collection.mode === 'personal' ? personName(record.author) : record.draft_changed ? tl('Bozza aggiornata') : record.published ? tl('Pubblicato') : tl('Bozza')} · {date(record.updated_at)}</span>
                </button>
              </li>))}
          </ul>
          <Pagination offset={recordOffset} more={!!records.data?.has_more} onChange={(value) => { setDraft(undefined); setRecordOffset(value) }} />
        </section>
        {draft && <form onSubmit={(event) => void saveRecord(event)} className="ds-well space-y-3">
          <h2 className="font-semibold">{draft.id ? tl('Dettaglio record') : tl('Nuovo record')}</h2>
          {collection.fields.map((field) => {
            const value = draft.values[field.key]
            const disabled = !edit || busy
            if (field.type === 'boolean') return <label key={field.key} className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={value === true} disabled={disabled} onChange={(e) => changeField(field.key, e.target.checked)} />{field.label}
            </label>
            if (field.type === 'json') return <JsonField key={`${draft.id ?? 'new'}:${field.key}`} label={field.label} value={value} disabled={disabled} onChange={(next) => changeField(field.key, next)} />
            if (field.type === 'image' || field.type === 'file') return <div key={field.key} className="space-y-1 text-sm">
              {typeof value === 'string' && value.startsWith('data:image/') && <img src={value} alt="" className="max-h-40 rounded-xl object-contain" />}
              <label className="block">{field.label}
                <Select value={String(value ?? '')} disabled={disabled} onChange={(e) => changeField(field.key, e.target.value || null)}>
                  <option value="">{tl('Scegli un file')}</option>
                  {typeof value === 'string' && value.startsWith('data:image/') && <option value={value}>{tl('Immagine incorporata')}</option>}
                  {files.data?.filter((file) => field.type !== 'image' || file.media_type.startsWith('image/'))
                    .map((asset) => <option key={asset.id} value={asset.id}>{asset.name}</option>)}
                </Select>
              </label>
              {edit && <Button asChild variant="secondary" density="compact" className="cursor-pointer"><label>
                <Upload className="h-4 w-4" />{tl('Carica file')}
                <input className="sr-only" type="file" accept={field.type === 'image' ? 'image/png,image/jpeg,image/webp' : '.pdf,.txt,.csv,image/png,image/jpeg,image/webp'}
                  disabled={busy} onChange={(e) => { upload(e.target.files?.[0], field.key); e.target.value = '' }} />
              </label></Button>}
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
    </>)}
    {tab === 'assets' && <>
      <SectionHelp title={tl('Archivio file')}>
        <p>{tl('È l’archivio delle immagini e dei documenti della piattaforma (PNG, JPG, WebP, PDF, TXT, CSV; fino a 10 MB ciascuno). Li carichi una volta qui, oppure direttamente da un contenuto in «Dati», e poi li alleghi ai contenuti: gli studenti li vedono solo se sono collegati a un contenuto pubblicato.')}</p>
        <p>{tl('Seleziona un file per scaricarlo.')}</p>
      </SectionHelp>
      <section className="ds-well space-y-3">
        {edit && <Button asChild variant="secondary" className="cursor-pointer"><label>
          <Upload className="h-4 w-4" />{tl('Carica file')}
          <input className="sr-only" type="file" accept=".pdf,.txt,.csv,image/png,image/jpeg,image/webp" disabled={busy}
            onChange={(e) => { upload(e.target.files?.[0]); e.target.value = '' }} />
        </label></Button>}
        {files.isPending && <Spinner />}
        {files.isError && <p role="alert">{tl('Impossibile caricare i file.')}</p>}
        {files.data?.length === 0 && <p className="text-sm text-[var(--text-secondary)]">{tl('Ancora nessun file caricato.')}</p>}
        <ul className="space-y-1">{files.data?.map((file) => <li key={file.id}>
          <button type="button" disabled={busy} onClick={() => download(file)} className="ds-well-tile flex w-full items-center justify-between gap-3 rounded-xl !border-0 p-3 text-left text-sm">
            <span className="min-w-0 truncate font-semibold">{file.name}</span>
            <span className="shrink-0 text-xs text-[var(--text-secondary)]">{Math.ceil(file.size_bytes / 1024)} kB</span>
          </button>
        </li>)}</ul>
      </section>
    </>}
    {tab === 'activity' && <>
    <SectionHelp title={tl('Registro delle attività')}>
      <p>{tl('Mostra chi ha aperto la piattaforma e che cosa ha fatto (salvare un dato, completare un’attività…), dal più recente. Filtra per persona o scrivi il nome di un evento.')}</p>
      <p>{tl('«Registrato da Golinelli.ai» sono eventi certi del sistema (aperture, salvataggi); «Segnalato dall’app» sono eventi che l’app dichiara da sé, come i progressi.')}</p>
    </SectionHelp>
    <section className="ds-well space-y-3">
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
      <ul className="space-y-2">{events.data?.items.map((event) => <li key={event.id} className="ds-well-tile rounded-xl !border-0 px-3 py-2 text-sm">
        <p className="font-semibold">{event.name} · {event.action}</p>
        <p className="text-xs text-[var(--text-secondary)]">{date(event.at)} · {event.source === 'server' ? tl('Registrato da Golinelli.ai') : tl('Segnalato dall’app')} · {tl('Versione {0}', event.revision)}</p>
        <p className="text-xs">{[event.object_key, event.details.item, event.details.value].filter((part) => part != null).map(displayValue).join(' · ')}</p>
      </li>)}</ul>
      <Pagination offset={eventOffset} more={!!events.data?.has_more} onChange={setEventOffset} />
    </section></>}
    {tab === 'access' && <>
      <SectionHelp title={tl('Chi può entrare')}>
        <p>{tl('Qui decidi chi può usare la piattaforma. Hai tre impostazioni indipendenti: se è aperta, se la vedono gli studenti della sessione, quali colleghi docenti inviti e con quale ruolo.')}</p>
      </SectionHelp>
      <section className="ds-well space-y-5">
        <div className="space-y-2">
          <h2 className="font-semibold">{tl('Stato della piattaforma')}</h2>
          <SegmentedControl label={tl('Stato della piattaforma')} value={info.active ? 'open' : 'closed'}
            onChange={(value) => void run(() => vibePlatformApi.settings(platformId, { active: value === 'open', session_access: info.session_access }))}
            options={[{ value: 'open', label: tl('Aperta'), disabled: info.role !== 'owner' || busy }, { value: 'closed', label: tl('Chiusa'), disabled: info.role !== 'owner' || busy }]} />
          <p className="text-xs text-[var(--text-secondary)]">{info.active ? tl('La piattaforma è aperta: chi ha accesso può usarla.') : tl('La piattaforma è chiusa: nessuno studente o collega può aprirla. Tu puoi comunque gestirla.')}</p>
        </div>
        <div className="space-y-2">
          <h2 className="font-semibold">{tl('Studenti')}</h2>
          <SegmentedControl label={tl('Accesso degli studenti')} value={info.session_access ? 'session' : 'none'}
            onChange={(value) => void run(() => vibePlatformApi.settings(platformId, { active: info.active, session_access: value === 'session' }))}
            options={[{ value: 'session', label: tl('Studenti della sessione'), disabled: info.role !== 'owner' || busy }, { value: 'none', label: tl('Nessuno studente'), disabled: info.role !== 'owner' || busy }]} />
          <p className="text-xs text-[var(--text-secondary)]">{info.session_access ? tl('Tutti gli studenti entrati nella sessione collegata alla piattaforma possono aprirla con il link, senza inviti singoli.') : tl('Gli studenti non possono aprirla, nemmeno con il link. Utile mentre prepari i contenuti.')}</p>
        </div>
        <div className="space-y-2">
          <h2 className="font-semibold">{tl('Colleghi docenti')}</h2>
          <p className="text-xs text-[var(--text-secondary)]">{tl('Invita un collega del tuo istituto con il suo account Golinelli.ai e scegli cosa può fare:')}</p>
          <ul className="space-y-0.5 text-xs text-[var(--text-secondary)]">
            {(['editor', 'reviewer', 'participant', 'viewer'] as const).map((value) => <li key={value}><strong className="text-[var(--text-primary)]">{memberLabels[value]}</strong> · {helpLabels[value]}</li>)}
          </ul>
          {info.role === 'owner' && <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => {
            event.preventDefault()
            void run(async () => { await vibePlatformApi.member(platformId, email, role); setEmail('') })
          }}>
            <label className="min-w-56 flex-1 text-sm">{tl('Account Golinelli.ai')}
              <Input type="email" value={email} required onChange={(e) => setEmail(e.target.value)} />
            </label>
            <label className="min-w-40 text-sm">{tl('Ruolo')}
              <Select value={role} onChange={(e) => setRole(e.target.value as PlatformMember['role'])}>
                {(['editor', 'reviewer', 'participant', 'viewer'] as const).map((value) => <option key={value} value={value}>{memberLabels[value]}</option>)}
              </Select>
            </label>
            <Button type="submit" tone="accent" surface="solid" disabled={busy}>{tl('Assegna accesso')}</Button>
          </form>}
          {info.members.length === 0 && <p className="text-sm text-[var(--text-secondary)]">{tl('Nessun collega invitato: la gestisci solo tu.')}</p>}
          <ul className="space-y-1">{info.members.map((member) => <li key={member.key} className="ds-well-tile flex items-center justify-between gap-2 rounded-xl !border-0 p-2 pl-3 text-sm">
            <span>{member.label} · {memberLabels[member.role]}</span>
            {info.role === 'owner' && <Button variant="ghost" density="compact" disabled={busy} onClick={() => void run(() => vibePlatformApi.removeMember(platformId, member.key))}>{tl('Rimuovi accesso')}</Button>}
          </li>)}</ul>
        </div>
      </section>
    </>}
  </main>
}
