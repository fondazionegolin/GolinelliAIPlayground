import { useMemo, useState, type ReactNode } from 'react'
import { useMutation } from '@tanstack/react-query'
import { Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { ChevronDown, ChevronUp, Download, FileText, Loader2, RefreshCw } from '@/components/icons'
import { adminApi } from '@/lib/api'
import { Button } from '@/design'
import { AdminBadge, AdminEmpty, AdminNotice, AdminPageHeader, AdminSection, AdminStat, AdminStatGrid, AdminTabs } from '@/components/admin/AdminUI'
import { useToast } from '@/components/ui/use-toast'
import { tl } from '@/i18n/tl'

/*
 * Admin «Report»: aggregated quantitative + qualitative picture of platform activity for the research project.
 * Nothing is computed until the admin presses «Genera report»; every press recomputes from the live tables.
 */

type Row = Record<string, any>
interface Kpi { key: string; label: string; value: number | null; of?: number; pct?: number | null; hint?: string }
interface Report {
  generated_at: string
  period: { from: string; to: string; days: number }
  options: { include_admin: boolean; anonymize: boolean; excluded_tenants: number }
  kpis: Kpi[]
  adoption: Row
  activity: { students_by_source: Record<string, number>; teachers_by_source: Record<string, number> }
  timeseries: Row[]
  ai_usage: Row
  artifacts: Row[]
  distributions: Row
  qualitative: Row
  cohorts: Row[]
  teachers: Row[]
  schools: Row[]
  definitions: string[]
}

type Col = { key: string; label: string; align?: 'left' | 'right'; fmt?: (v: any, row: Row) => ReactNode; csv?: (v: any, row: Row) => string | number | null; title?: string; csvOnly?: boolean }

const fmtNum = (v: any, digits = 0) => (v == null || v === '' ? '—' : Number(v).toLocaleString('it-IT', { maximumFractionDigits: digits }))
const n0 = (v: any) => fmtNum(v)
const fmtPct = (v: any) => (v == null ? '—' : `${Number(v).toLocaleString('it-IT', { maximumFractionDigits: 1 })}%`)
const fmtDate = (v: any) => (v ? new Date(v).toLocaleDateString('it-IT') : '—')
const fmtDateTime = (v: any) => (v ? new Date(v).toLocaleString('it-IT') : '—')
const weekLabel = (iso: string) => new Date(iso).toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit' })
const isoDay = (d: Date) => d.toISOString().slice(0, 10)

function downloadBlob(name: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** CSV for Italian Excel: BOM, `;` separator, quoted cells. */
function toCsv(cols: Col[], rows: Row[]) {
  const cell = (v: unknown) => {
    const text = v == null ? '' : typeof v === 'number' ? String(v).replace('.', ',') : String(v)
    return `"${text.replace(/"/g, '""')}"`
  }
  const lines = [cols.map((c) => cell(c.label)).join(';')]
  for (const row of rows) lines.push(cols.map((c) => cell(c.csv ? c.csv(row[c.key], row) : row[c.key])).join(';'))
  return '﻿' + lines.join('\r\n')
}

function DataTable({ cols, rows, csvName, empty, maxHeight, defaultSort, dense }: { cols: Col[]; rows: Row[]; csvName?: string; empty?: string; maxHeight?: string; defaultSort?: string; dense?: boolean }) {
  const [sort, setSort] = useState<{ key: string; dir: 1 | -1 } | null>(defaultSort ? { key: defaultSort, dir: -1 } : null)
  const sorted = useMemo(() => {
    if (!sort) return rows
    return [...rows].sort((a, b) => {
      const x = a[sort.key]; const y = b[sort.key]
      if (x == null && y == null) return 0
      if (x == null) return 1
      if (y == null) return -1
      return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'it')) * sort.dir
    })
  }, [rows, sort])
  if (!rows.length) return <AdminEmpty>{empty ?? tl('Nessun dato nel periodo.')}</AdminEmpty>
  const visible = cols.filter((c) => !c.csvOnly)
  return (
    <div>
      {csvName && (
        <div className="mb-2 flex justify-end">
          <Button tone="neutral" surface="outline" density="compact" onClick={() => downloadBlob(`${csvName}.csv`, toCsv(cols, sorted), 'text/csv;charset=utf-8')}>
            <Download className="h-3.5 w-3.5" /> CSV
          </Button>
        </div>
      )}
      <div className="admin-panel overflow-auto" style={{ maxHeight }}>
        <table className="w-full text-left text-xs">
          <thead>
            <tr>
              {visible.map((c) => (
                <th key={c.key} title={c.title} className={`whitespace-nowrap px-3 py-2 ${c.align === 'right' ? 'text-right' : ''}`}>
                  <button type="button" className="inline-flex items-center gap-1 font-semibold" onClick={() => setSort((s) => (s?.key === c.key ? { key: c.key, dir: s.dir === 1 ? -1 : 1 } : { key: c.key, dir: -1 }))}>
                    {c.label}
                    {sort?.key === c.key && (sort.dir === 1 ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />)}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sorted.map((row, i) => (
              <tr key={i} className="border-t border-slate-100 hover:bg-slate-50/60">
                {visible.map((c) => (
                  <td key={c.key} className={`px-3 ${dense ? 'py-1.5' : 'py-2'} ${c.align === 'right' ? 'text-right tabular-nums' : ''}`}>{c.fmt ? c.fmt(row[c.key], row) : (row[c.key] ?? '—')}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

/** Horizontal proportional bars: label, count and share, no chart library needed. */
function BarList({ items, total, unit }: { items: Array<{ label: ReactNode; value: number; pct?: number | null; hint?: string }>; total?: number; unit?: string }) {
  const max = Math.max(1, ...items.map((i) => i.value))
  if (!items.length) return <AdminEmpty>{tl('Nessun dato nel periodo.')}</AdminEmpty>
  return (
    <ul className="space-y-1.5">
      {items.map((item, i) => (
        <li key={i} className="grid grid-cols-[minmax(0,12rem)_1fr_auto] items-center gap-3 text-xs" title={item.hint}>
          <span className="truncate text-[var(--admin-ink-2)]">{item.label}</span>
          <span className="h-2 overflow-hidden rounded-full bg-[var(--admin-track)]"><span className="block h-full rounded-full bg-[var(--admin-accent)]" style={{ width: `${Math.max(2, (item.value / max) * 100)}%` }} /></span>
          <span className="whitespace-nowrap tabular-nums font-semibold text-[var(--admin-ink)]">{fmtNum(item.value)}{unit}{(item.pct ?? (total ? (100 * item.value) / total : null)) != null && <span className="ml-1.5 font-normal text-[var(--admin-ink-3)]">{fmtPct(item.pct ?? (100 * item.value) / (total || 1))}</span>}</span>
        </li>
      ))}
    </ul>
  )
}

function TermCloud({ terms }: { terms: Array<{ term: string; count: number }> }) {
  const max = Math.max(1, ...terms.map((t) => t.count))
  if (!terms.length) return <AdminEmpty>{tl('Nessun dato nel periodo.')}</AdminEmpty>
  return (
    <div className="flex flex-wrap gap-1.5">
      {terms.map((t) => (
        <span key={t.term} className="admin-badge admin-badge-neutral" style={{ fontSize: `${11 + Math.round((t.count / max) * 4)}px` }} title={`${t.count}`}>
          {t.term} <b className="ml-1 tabular-nums">{t.count}</b>
        </span>
      ))}
    </div>
  )
}

const CHART_COLORS = ['#e85c8d', '#2d2d2d', '#0d9488', '#6366f1', '#d97706']
const tooltipStyle = { fontSize: 12, borderRadius: 8, border: '1px solid var(--admin-line)', background: 'var(--admin-surface)' }

const TABS = [
  ['overview', tl('Sintesi')], ['usage', tl('Utilizzo')], ['teachers', tl('Docenti e coorti')], ['schools', tl('Scuole')], ['quality', tl('Analisi qualitativa')], ['notes', tl('Note metodologiche')],
] as const
type TabId = (typeof TABS)[number][0]

export default function AdminReportsPage() {
  const { toast } = useToast()
  const today = new Date()
  const [from, setFrom] = useState(isoDay(new Date(today.getTime() - 89 * 86400000)))
  const [to, setTo] = useState(isoDay(today))
  const [includeAdmin, setIncludeAdmin] = useState(false)
  const [anonymize, setAnonymize] = useState(false)
  const [tab, setTab] = useState<TabId>('overview')
  const [report, setReport] = useState<Report | null>(null)

  const generate = useMutation({
    mutationFn: async () => (await adminApi.getReport({ date_from: from, date_to: to, include_admin: includeAdmin, anonymize })).data as Report,
    onSuccess: (data) => setReport(data),
    onError: (err: any) => toast({ variant: 'destructive', title: tl('Report non generato'), description: err?.response?.data?.detail || tl('Riprova tra poco.') }),
  })

  const preset = (days: number | 'school') => {
    const end = new Date()
    setTo(isoDay(end))
    setFrom(days === 'school' ? '2026-09-01' : isoDay(new Date(end.getTime() - (days - 1) * 86400000)))
  }

  const series = useMemo(() => (report?.timeseries ?? []).map((r) => ({ ...r, label: weekLabel(r.week), ai_total: (r.student_messages ?? 0) + (r.teacherbot_messages ?? 0) })), [report])

  return (
    <div className="space-y-6">
      <AdminPageHeader
        eyebrow={tl('Ricerca')}
        title={tl('Report di piattaforma')}
        description={<span className="block max-w-3xl">{tl('Quadro aggregato, quantitativo e qualitativo, di tutta l’attività in piattaforma per il progetto «Governare l’intelligenza artificiale in classe». Si calcola solo quando lo richiedi: ogni pressione di «Genera report» rilegge i dati attuali.')}</span>}
        actions={report && (
          <>
            <Button tone="neutral" surface="outline" onClick={() => downloadBlob(`report-golinelli-ai-${report.period.from}_${report.period.to}.json`, JSON.stringify(report, null, 2), 'application/json')}>
              <Download className="h-4 w-4" /> JSON
            </Button>
            <Button tone="neutral" surface="outline" onClick={() => window.print()}><FileText className="h-4 w-4" /> {tl('Stampa / PDF')}</Button>
          </>
        )}
      />

      <AdminSection>
        <div className="flex flex-wrap items-end gap-3 text-xs">
          <label className="flex flex-col gap-1 text-[var(--admin-ink-2)]">{tl('Dal')}
            <input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} className="h-8 rounded-md border border-[var(--admin-line-strong)] bg-white px-2" />
          </label>
          <label className="flex flex-col gap-1 text-[var(--admin-ink-2)]">{tl('Al')}
            <input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} className="h-8 rounded-md border border-[var(--admin-line-strong)] bg-white px-2" />
          </label>
          <div className="flex items-center gap-1">
            {([[30, tl('30 g')], [90, tl('90 g')], [180, tl('6 mesi')], ['school', tl('Da sett. 2026')]] as const).map(([value, label]) => (
              <button key={label} type="button" onClick={() => preset(value)} className="rounded border border-[var(--admin-line)] bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-[var(--admin-surface-2)]">{label}</button>
            ))}
          </div>
          <label className="flex items-center gap-1.5 text-[var(--admin-ink-2)]"><input type="checkbox" checked={anonymize} onChange={(e) => setAnonymize(e.target.checked)} /> {tl('Pseudonimizza docenti e scuole')}</label>
          <label className="flex items-center gap-1.5 text-[var(--admin-ink-2)]"><input type="checkbox" checked={includeAdmin} onChange={(e) => setIncludeAdmin(e.target.checked)} /> {tl('Includi account di prova (admin)')}</label>
          <Button tone="accent" surface="solid" className="ml-auto" onClick={() => generate.mutate()} disabled={generate.isPending}>
            {generate.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />} {report ? tl('Aggiorna report') : tl('Genera report')}
          </Button>
        </div>
      </AdminSection>

      {!report && !generate.isPending && <AdminEmpty>{tl('Scegli il periodo e premi «Genera report».')}</AdminEmpty>}
      {generate.isPending && !report && <div className="flex justify-center py-16"><Loader2 className="h-6 w-6 animate-spin text-slate-400" /></div>}

      {report && (
        <>
          <p className="text-xs text-[var(--admin-ink-3)]">
            {tl('Periodo {0} → {1} ({2} giorni) · generato il {3}', fmtDate(report.period.from), fmtDate(report.period.to), report.period.days, fmtDateTime(report.generated_at))}
            {report.options.anonymize && <AdminBadge className="ml-2" tone="accent">{tl('pseudonimizzato')}</AdminBadge>}
            {!report.options.include_admin && <span className="ml-2">{tl('Account di prova esclusi ({0} organizzazioni).', report.options.excluded_tenants)}</span>}
          </p>
          <AdminTabs value={tab} onChange={setTab} options={TABS} />

          {tab === 'overview' && <Overview report={report} series={series} />}
          {tab === 'usage' && <Usage report={report} />}
          {tab === 'teachers' && <Teachers report={report} />}
          {tab === 'schools' && <Schools report={report} />}
          {tab === 'quality' && <Quality report={report} />}
          {tab === 'notes' && (
            <AdminSection title={tl('Come leggere i numeri')}>
              <ul className="list-disc space-y-1.5 pl-5 text-[13px] text-[var(--admin-ink-2)]">{report.definitions.map((d) => <li key={d}>{d}</li>)}</ul>
            </AdminSection>
          )}
        </>
      )}
    </div>
  )
}

function Overview({ report, series }: { report: Report; series: Row[] }) {
  const a = report.adoption
  const t = a.teachers
  const sessions = a.sessions.by_status as Record<string, number>
  const sessionLabels: Record<string, string> = { active: tl('Attive'), paused: tl('In pausa'), ended: tl('Concluse'), draft: tl('Bozze') }
  return (
    <div className="space-y-6">
      <AdminStatGrid className="sm:!grid-cols-3 lg:!grid-cols-4">
        {report.kpis.map((k) => (
          <AdminStat key={k.key} label={k.label} value={<>{fmtNum(k.value, 1)}{k.of != null && <span className="ml-1 text-sm font-normal text-[var(--admin-ink-3)]">/ {fmtNum(k.of)} ({fmtPct(k.pct)})</span>}</>} hint={k.hint} />
        ))}
      </AdminStatGrid>

      <AdminSection title={tl('Andamento settimanale')} description={tl('Messaggi inviati all’IA per settimana (lunedì). Studenti = chat tutor + teacherbot.')}>
        {series.length ? (
          <ResponsiveContainer width="100%" height={260}>
            <LineChart data={series} margin={{ top: 8, right: 12, bottom: 0, left: -8 }}>
              <CartesianGrid stroke="var(--admin-line)" vertical={false} />
              <XAxis dataKey="label" tick={{ fontSize: 11 }} minTickGap={24} />
              <YAxis tick={{ fontSize: 11 }} allowDecimals={false} width={48} />
              <Tooltip contentStyle={tooltipStyle} /><Legend wrapperStyle={{ fontSize: 12 }} />
              <Line dataKey="ai_total" name={tl('Messaggi studenti → IA')} stroke={CHART_COLORS[0]} strokeWidth={2} dot={false} isAnimationActive={false} />
              <Line dataKey="teacher_messages" name={tl('Messaggi docenti → IA')} stroke={CHART_COLORS[1]} strokeWidth={2} dot={false} isAnimationActive={false} />
              <Line dataKey="peer_chat_messages" name={tl('Chat di classe')} stroke={CHART_COLORS[2]} strokeWidth={2} dot={false} isAnimationActive={false} />
            </LineChart>
          </ResponsiveContainer>
        ) : <AdminEmpty>{tl('Nessun dato nel periodo.')}</AdminEmpty>}
      </AdminSection>

      <div className="grid gap-6 lg:grid-cols-2">
        <AdminSection title={tl('Persone attive per settimana')} description={tl('Docenti e studenti distinti con almeno una chiamata IA.')}>
          <ResponsiveContainer width="100%" height={220}>
            <BarChart data={series} margin={{ top: 8, right: 12, bottom: 0, left: -8 }}>
              <CartesianGrid stroke="var(--admin-line)" vertical={false} />
              <XAxis dataKey="label" tick={{ fontSize: 11 }} minTickGap={24} /><YAxis tick={{ fontSize: 11 }} allowDecimals={false} width={48} />
              <Tooltip contentStyle={tooltipStyle} /><Legend wrapperStyle={{ fontSize: 12 }} />
              <Bar dataKey="active_students" name={tl('Studenti')} fill={CHART_COLORS[0]} isAnimationActive={false} />
              <Bar dataKey="active_teachers" name={tl('Docenti')} fill={CHART_COLORS[1]} isAnimationActive={false} />
            </BarChart>
          </ResponsiveContainer>
        </AdminSection>
        <AdminSection title={tl('Crediti per settimana')} description={tl('100 crediti = 1 €.')}>
          <ResponsiveContainer width="100%" height={220}>
            <BarChart data={series} margin={{ top: 8, right: 12, bottom: 0, left: -8 }}>
              <CartesianGrid stroke="var(--admin-line)" vertical={false} />
              <XAxis dataKey="label" tick={{ fontSize: 11 }} minTickGap={24} /><YAxis tick={{ fontSize: 11 }} width={48} />
              <Tooltip contentStyle={tooltipStyle} />
              <Bar dataKey="credits" name={tl('Crediti')} fill={CHART_COLORS[3]} isAnimationActive={false} />
            </BarChart>
          </ResponsiveContainer>
        </AdminSection>
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <AdminSection title={tl('Docenti')}>
          <ul className="space-y-1 text-[13px]">
            <Line2 k={tl('Account docente')} v={fmtNum(t.total)} />
            <Line2 k={tl('Nuovi nel periodo')} v={fmtNum(t.new_in_period)} />
            <Line2 k={tl('Hanno effettuato l’accesso (mai)')} v={`${fmtNum(t.ever_logged_in)} (${fmtPct((100 * t.ever_logged_in) / Math.max(1, t.total))})`} />
            <Line2 k={tl('Accesso nel periodo')} v={fmtNum(t.logged_in_period)} />
            <Line2 k={tl('Inviti accettati / scaduti')} v={`${fmtNum(t.invitations?.accepted ?? 0)} / ${fmtNum(t.invitations?.expired ?? 0)}`} />
            <Line2 k={tl('Richieste approvate / respinte')} v={`${fmtNum(t.teacher_requests?.approved ?? 0)} / ${fmtNum(t.teacher_requests?.rejected ?? 0)}`} />
          </ul>
        </AdminSection>
        <AdminSection title={tl('Scuole, classi, sessioni')}>
          <ul className="space-y-1 text-[13px]">
            <Line2 k={tl('Organizzazioni scuola / individuali')} v={`${fmtNum(a.schools?.SCHOOL ?? 0)} / ${fmtNum(a.schools?.INDIVIDUAL ?? 0)}`} />
            <Line2 k={tl('Classi attive')} v={fmtNum(a.classes.total_active)} />
            <Line2 k={tl('Sessioni totali')} v={fmtNum(a.sessions.total)} />
            {Object.entries(sessions).map(([k, v]) => <Line2 key={k} k={`· ${sessionLabels[k] ?? k}`} v={fmtNum(v)} />)}
          </ul>
        </AdminSection>
        <AdminSection title={tl('Studenti')}>
          <ul className="space-y-1 text-[13px]">
            <Line2 k={tl('Iscritti totali')} v={fmtNum(a.students.registered_total)} />
            <Line2 k={tl('Nuovi iscritti nel periodo')} v={fmtNum(a.students.new_in_period)} />
            <Line2 k={tl('Presenti in piattaforma (accesso)')} v={fmtNum(a.students.seen_in_period)} />
            <Line2 k={tl('Attivi con l’IA')} v={fmtNum(report.kpis.find((k) => k.key === 'students_active')?.value)} />
            {Object.entries(report.activity.students_by_source).map(([k, v]) => <Line2 key={k} k={`· ${k.replace(/_/g, ' ')}`} v={fmtNum(v)} />)}
          </ul>
        </AdminSection>
      </div>
    </div>
  )
}

function Line2({ k, v }: { k: ReactNode; v: ReactNode }) {
  return <li className="flex items-baseline justify-between gap-3 border-b border-slate-100 py-1 last:border-0"><span className="text-[var(--admin-ink-2)]">{k}</span><b className="tabular-nums text-[var(--admin-ink)]">{v}</b></li>
}

function Usage({ report }: { report: Report }) {
  const u = report.ai_usage
  const d = report.distributions
  const sm = d.student_messages_per_student
  const mc = d.messages_per_conversation
  return (
    <div className="space-y-6">
      <AdminStatGrid className="sm:!grid-cols-4">
        <AdminStat label={tl('Chiamate IA')} value={fmtNum(u.calls)} />
        <AdminStat label={tl('Crediti totali')} value={fmtNum(u.credits, 1)} hint={tl('≈ {0} €', fmtNum(u.credits / 100, 2))} />
        <AdminStat label={tl('Crediti studenti')} value={fmtNum(u.credits_students, 1)} hint={fmtPct(u.credits ? (100 * u.credits_students) / u.credits : null)} />
        <AdminStat label={tl('Crediti docenti')} value={fmtNum(u.credits_teachers, 1)} hint={fmtPct(u.credits ? (100 * u.credits_teachers) / u.credits : null)} />
      </AdminStatGrid>

      <AdminSection title={tl('Per area della piattaforma')} description={tl('Chiamate IA e crediti raggruppati per strumento.')}>
        <DataTable csvName="utilizzo-per-area" defaultSort="credits" cols={[
          { key: 'area', label: tl('Area') }, { key: 'calls', label: tl('Chiamate'), align: 'right', fmt: n0 }, { key: 'credits', label: tl('Crediti'), align: 'right', fmt: (v) => fmtNum(v, 1) },
          { key: 'credits_students', label: tl('di cui studenti'), align: 'right', fmt: (v) => fmtNum(v, 1) }, { key: 'teachers', label: tl('Docenti'), align: 'right', fmt: n0 }, { key: 'students', label: tl('Studenti'), align: 'right', fmt: n0 },
        ]} rows={u.by_area} />
      </AdminSection>

      <AdminSection title={tl('Elaborati e risorse create')} description={tl('Quanto producono docenti e studenti con gli strumenti della piattaforma.')}>
        <DataTable csvName="elaborati" defaultSort="in_period" cols={[
          { key: 'label', label: tl('Tipo') }, { key: 'in_period', label: tl('Nel periodo'), align: 'right', fmt: n0 }, { key: 'total', label: tl('Totale'), align: 'right', fmt: n0 },
          { key: 'by_teachers_distinct', label: tl('Docenti autori'), align: 'right', fmt: n0 }, { key: 'by_students_distinct', label: tl('Studenti autori'), align: 'right', fmt: n0 },
          { key: 'by_students_items', label: tl('Elaborati degli studenti'), align: 'right', fmt: n0 },
        ]} rows={report.artifacts} />
      </AdminSection>

      <div className="grid gap-6 lg:grid-cols-2">
        <AdminSection title={tl('Messaggi per studente')} description={tl('Distribuzione dell’intensità d’uso nelle chat tutor.')}>
          <p className="mb-3 text-xs text-[var(--admin-ink-2)]">
            {tl('{0} studenti · mediana {1} · media {2} · 90° percentile {3}', fmtNum(sm.n), fmtNum(sm.median, 1), fmtNum(sm.mean, 1), fmtNum(sm.p90, 1))}
            {sm.top_decile_share_pct != null && <> · {tl('il 10% più attivo produce il {0} dei messaggi', fmtPct(sm.top_decile_share_pct))}</>}
          </p>
          <BarList items={sm.buckets.map((b: Row) => ({ label: b.label, value: b.count }))} total={sm.n} />
        </AdminSection>
        <AdminSection title={tl('Lunghezza delle conversazioni')} description={tl('Numero di messaggi dello studente per conversazione.')}>
          <p className="mb-3 text-xs text-[var(--admin-ink-2)]">{tl('{0} conversazioni · mediana {1} messaggi · media {2}', fmtNum(mc.n), fmtNum(mc.median, 1), fmtNum(mc.mean, 1))}</p>
          <BarList items={mc.buckets.map((b: Row) => ({ label: b.label, value: b.count }))} total={mc.n} />
        </AdminSection>
        <AdminSection title={tl('Chatbot usati dagli studenti')}>
          <BarList items={d.student_chat_profiles.map((p: Row) => ({ label: p.profile, value: p.messages, hint: `${p.conversations} conversazioni` }))} />
          <p className="mt-3 text-xs text-[var(--admin-ink-2)]">{tl('Messaggi degli studenti ai teacherbot dei docenti: {0}', fmtNum(d.teacherbot_student_messages))}</p>
        </AdminSection>
        <AdminSection title={tl('Modalità dell’assistente docente')}>
          <BarList items={d.teacher_agent_modes.map((p: Row) => ({ label: p.mode, value: p.messages, hint: `${p.conversations} conversazioni` }))} />
        </AdminSection>
      </div>

      <AdminSection title={tl('Moduli abilitati nelle sessioni')} description={tl('Quanto i docenti configurano il perimetro di lavoro degli studenti.')}>
        <BarList items={d.session_modules.map((m: Row) => ({ label: m.module, value: m.sessions, pct: m.pct_of_sessions }))} />
      </AdminSection>

      <AdminSection title={tl('Modelli IA')} description={tl('I 25 più usati per costo.')}>
        <DataTable csvName="utilizzo-per-modello" maxHeight="22rem" cols={[
          { key: 'provider', label: tl('Provider') }, { key: 'model', label: tl('Modello') }, { key: 'calls', label: tl('Chiamate'), align: 'right', fmt: n0 },
          { key: 'credits', label: tl('Crediti'), align: 'right', fmt: (v) => fmtNum(v, 1) }, { key: 'prompt_tokens', label: tl('Token in'), align: 'right', fmt: n0 }, { key: 'completion_tokens', label: tl('Token out'), align: 'right', fmt: n0 },
        ]} rows={u.by_model} />
      </AdminSection>

      <AdminSection title={tl('Serie settimanale (tabella)')}>
        <DataTable csvName="serie-settimanale" maxHeight="20rem" cols={[
          { key: 'week', label: tl('Settimana dal'), fmt: fmtDate }, { key: 'student_messages', label: tl('Msg studenti (tutor)'), align: 'right', fmt: n0 }, { key: 'teacherbot_messages', label: tl('Msg teacherbot'), align: 'right', fmt: n0 },
          { key: 'teacher_messages', label: tl('Msg docenti'), align: 'right', fmt: n0 }, { key: 'peer_chat_messages', label: tl('Chat di classe'), align: 'right', fmt: n0 },
          { key: 'ai_calls', label: tl('Chiamate IA'), align: 'right', fmt: n0 }, { key: 'credits', label: tl('Crediti'), align: 'right', fmt: (v) => fmtNum(v, 1) },
          { key: 'active_students', label: tl('Studenti attivi'), align: 'right', fmt: n0 }, { key: 'active_teachers', label: tl('Docenti attivi'), align: 'right', fmt: n0 }, { key: 'sessions_created', label: tl('Nuove sessioni'), align: 'right', fmt: n0 },
        ]} rows={report.timeseries} />
      </AdminSection>
    </div>
  )
}

function Teachers({ report }: { report: Report }) {
  const [onlyActive, setOnlyActive] = useState(false)
  const rows = useMemo(() => report.teachers.filter((t) => !onlyActive || t.active_in_period), [report.teachers, onlyActive])
  const directionBuckets = [0, 1, 2, 3, 4, 5].map((n) => ({ label: tl('{0} segnali', n), value: report.teachers.filter((t) => t.active_in_period && t.direction_index === n).length }))
  return (
    <div className="space-y-6">
      <AdminSection title={tl('Coorti e gruppi')} description={tl('Confronto tra i gruppi del progetto: pilota 2025-26 / nuovi 2026-27 (dalla data dell’account) e tag degli inviti (es. «sperimentazione torino»).')}>
        <DataTable csvName="coorti" cols={[
          { key: 'cohort', label: tl('Coorte / gruppo') }, { key: 'teachers', label: tl('Docenti'), align: 'right', fmt: n0 }, { key: 'active', label: tl('Attivi'), align: 'right', fmt: n0 },
          { key: 'active_pct', label: tl('% attivi'), align: 'right', fmt: fmtPct }, { key: 'sessions', label: tl('Sessioni'), align: 'right', fmt: n0 }, { key: 'students_registered', label: tl('Studenti iscritti'), align: 'right', fmt: n0 },
          { key: 'students_active_ai', label: tl('Studenti attivi IA'), align: 'right', fmt: n0, title: tl('Somma per sessione: uno studente in più sessioni conta più volte') }, { key: 'student_messages', label: tl('Msg studenti'), align: 'right', fmt: n0 },
          { key: 'teacher_messages', label: tl('Msg docenti'), align: 'right', fmt: n0 }, { key: 'teacherbots', label: 'Teacherbot', align: 'right', fmt: n0 },
          { key: 'avg_direction_index', label: tl('Regia (0–5)'), align: 'right', fmt: (v) => fmtNum(v, 2) }, { key: 'credits_total', label: tl('Crediti'), align: 'right', fmt: (v) => fmtNum(v, 1) },
        ]} rows={report.cohorts} />
      </AdminSection>

      <AdminSection title={tl('Indice di regia pedagogica')} description={tl('Docenti attivi per numero di segnali di regia presenti (teacherbot, compiti, live, moduli, studenti con IA).')}>
        <BarList items={directionBuckets} total={directionBuckets.reduce((s, b) => s + b.value, 0)} />
      </AdminSection>

      <AdminSection title={tl('Docenti')} actions={<label className="flex items-center gap-1.5 text-xs text-[var(--admin-ink-2)]"><input type="checkbox" checked={onlyActive} onChange={(e) => setOnlyActive(e.target.checked)} /> {tl('Solo attivi nel periodo')}</label>}>
        <DataTable csvName="docenti" maxHeight="36rem" defaultSort="student_messages" cols={[
          { key: 'code', label: tl('Cod.') },
          { key: 'name', label: tl('Docente'), fmt: (v, r) => <span><b>{v}</b>{r.email && <span className="block text-[10px] text-slate-500">{r.email}</span>}</span>, csv: (v) => v },
          { key: 'email', label: 'Email', csvOnly: true },
          { key: 'school', label: tl('Scuola') }, { key: 'group_tag', label: tl('Gruppo (invito)') }, { key: 'cohort', label: tl('Coorte') },
          { key: 'created_at', label: tl('Account dal'), fmt: fmtDate }, { key: 'last_login_at', label: tl('Ultimo accesso'), fmt: fmtDate },
          { key: 'active_in_period', label: tl('Attivo'), fmt: (v) => (v ? <AdminBadge tone="success">{tl('sì')}</AdminBadge> : <AdminBadge>{tl('no')}</AdminBadge>), csv: (v) => (v ? 'sì' : 'no') },
          { key: 'active_weeks', label: tl('Sett. attive'), align: 'right', fmt: n0 }, { key: 'classes', label: tl('Classi'), align: 'right', fmt: n0 }, { key: 'sessions', label: tl('Sessioni'), align: 'right', fmt: n0 },
          { key: 'students_registered', label: tl('Studenti'), align: 'right', fmt: n0 }, { key: 'students_active_ai', label: tl('Studenti attivi IA'), align: 'right', fmt: n0 },
          { key: 'student_messages', label: tl('Msg studenti'), align: 'right', fmt: n0 }, { key: 'teacher_messages', label: tl('Msg docente'), align: 'right', fmt: n0 },
          { key: 'areas_used', label: tl('Aree usate'), align: 'right', fmt: n0, title: tl('Numero di strumenti diversi con almeno una chiamata IA') },
          { key: 'artifacts', label: tl('Elaborati'), align: 'right', fmt: n0 }, { key: 'teacherbots', label: 'Teacherbot', align: 'right', fmt: n0 }, { key: 'tasks', label: tl('Compiti'), align: 'right', fmt: n0 },
          { key: 'live_runs', label: 'Live', align: 'right', fmt: n0 }, { key: 'direction_index', label: tl('Regia (0–5)'), align: 'right', fmt: n0 },
          { key: 'credits_own', label: tl('Crediti docente'), align: 'right', fmt: (v) => fmtNum(v, 1) }, { key: 'credits_students', label: tl('Crediti studenti'), align: 'right', fmt: (v) => fmtNum(v, 1) },
        ]} rows={rows} dense />
      </AdminSection>
    </div>
  )
}

function Schools({ report }: { report: Report }) {
  return (
    <AdminSection title={tl('Scuole e organizzazioni')} description={tl('Solo organizzazioni con docenti, studenti o consumi.')}>
      <DataTable csvName="scuole" maxHeight="40rem" defaultSort="student_messages" cols={[
        { key: 'name', label: tl('Organizzazione') }, { key: 'type', label: tl('Tipo') }, { key: 'mechanographic_code', label: tl('Cod. meccanografico') },
        { key: 'teachers', label: tl('Docenti'), align: 'right', fmt: n0 }, { key: 'classes', label: tl('Classi'), align: 'right', fmt: n0 }, { key: 'sessions', label: tl('Sessioni'), align: 'right', fmt: n0 },
        { key: 'students', label: tl('Studenti'), align: 'right', fmt: n0 }, { key: 'student_messages', label: tl('Msg studenti'), align: 'right', fmt: n0 }, { key: 'teacher_messages', label: tl('Msg docenti'), align: 'right', fmt: n0 },
        { key: 'credits', label: tl('Crediti'), align: 'right', fmt: (v) => fmtNum(v, 1) }, { key: 'license_expires_at', label: tl('Licenza fino al'), fmt: fmtDate }, { key: 'status', label: tl('Stato') },
      ]} rows={report.schools} dense />
    </AdminSection>
  )
}

function Quality({ report }: { report: Report }) {
  const q = report.qualitative
  const sp = q.student_prompts
  const tp = q.teacher_prompts
  const bots = q.teacherbot_design
  return (
    <div className="space-y-6">
      <AdminNotice tone="info">{q.sample_note}</AdminNotice>

      <div className="grid gap-6 lg:grid-cols-2">
        <PromptBlock title={tl('Come scrivono gli studenti all’IA')} data={sp} />
        <PromptBlock title={tl('Come scrivono i docenti all’IA')} data={tp} />
      </div>

      <AdminSection title={tl('Progettazione dei teacherbot da parte dei docenti')} description={tl('Il perimetro che i docenti disegnano per l’interazione studenti-IA, letto dai loro system prompt.')}>
        {bots.teacher_designed ? (
          <div className="grid gap-6 lg:grid-cols-2">
            <ul className="space-y-1 text-[13px]">
              <Line2 k={tl('Teacherbot creati dai docenti')} v={fmtNum(bots.teacher_designed)} />
              <Line2 k={tl('Creati dagli studenti')} v={fmtNum(bots.student_created)} />
              <Line2 k={tl('Lunghezza del prompt (parole, mediana)')} v={fmtNum(bots.prompt_length_words.median, 0)} />
              <Line2 k={tl('Con guida socratica (non dà la soluzione)')} v={fmtPct(bots.pct_socratic_guidance)} />
              <Line2 k={tl('Con limiti espliciti di argomento')} v={fmtPct(bots.pct_with_explicit_limits)} />
              <Line2 k={tl('Proattivi')} v={fmtPct(bots.pct_proactive)} />
              <Line2 k={tl('Con report per il docente')} v={fmtPct(bots.pct_reporting)} />
              <Line2 k={tl('Con indagine / escape room / voce')} v={`${fmtPct(bots.pct_inquiry)} / ${fmtPct(bots.pct_escape_room)} / ${fmtPct(bots.pct_live_voice)}`} />
            </ul>
            <div><p className="mb-2 text-xs font-semibold text-[var(--admin-ink-2)]">{tl('Termini frequenti nei prompt')}</p><TermCloud terms={bots.top_terms} /></div>
          </div>
        ) : <AdminEmpty>{tl('Nessun teacherbot creato dai docenti.')}</AdminEmpty>}
      </AdminSection>

      <div className="grid gap-6 lg:grid-cols-2">
        <AdminSection title={tl('Segnalazioni di contenuto')} description={tl('Allarmi automatici sulle chat degli studenti.')}>
          <BarList items={q.content_alerts.by_type.map((r: Row) => ({ label: r.type, value: r.count }))} />
          {q.content_alerts.by_status.length > 0 && <p className="mt-3 text-xs text-[var(--admin-ink-2)]">{q.content_alerts.by_status.map((r: Row) => `${r.status}: ${r.count}`).join(' · ')}</p>}
        </AdminSection>
        <AdminSection title={tl('Chat di classe tra pari')} description={tl('Messaggi degli studenti nelle chat di sessione (non all’IA).')}>
          {q.peer_chat.n ? <><p className="mb-2 text-xs text-[var(--admin-ink-2)]">{tl('{0} messaggi · mediana {1} parole', fmtNum(q.peer_chat.n), fmtNum(q.peer_chat.words.median, 0))}</p><TermCloud terms={q.peer_chat.top_terms.slice(0, 20)} /></> : <AdminEmpty>{tl('Nessun dato nel periodo.')}</AdminEmpty>}
        </AdminSection>
      </div>

      <AdminSection title={tl('Feedback degli utenti')} description={tl('Segnalazioni inviate da docenti e studenti dal pulsante di feedback, già classificate.')}
        actions={q.feedback.recent.length > 0 && <Button tone="neutral" surface="outline" density="compact" onClick={() => downloadBlob('feedback.csv', toCsv([{ key: 'at', label: 'Data' }, { key: 'user_type', label: 'Utente' }, { key: 'category', label: 'Categoria' }, { key: 'urgency', label: 'Urgenza' }, { key: 'message', label: 'Messaggio' }], q.feedback.recent), 'text/csv;charset=utf-8')}><Download className="h-3.5 w-3.5" /> CSV</Button>}>
        <div className="mb-4 grid gap-6 md:grid-cols-4">
          <div><p className="mb-2 text-xs font-semibold text-[var(--admin-ink-2)]">{tl('Totale')}: {fmtNum(q.feedback.total)}</p><BarList items={q.feedback.by_user_type.map((r: Row) => ({ label: r.key, value: r.count }))} /></div>
          <div><p className="mb-2 text-xs font-semibold text-[var(--admin-ink-2)]">{tl('Categoria')}</p><BarList items={q.feedback.by_category.map((r: Row) => ({ label: r.key, value: r.count }))} /></div>
          <div><p className="mb-2 text-xs font-semibold text-[var(--admin-ink-2)]">{tl('Urgenza')}</p><BarList items={q.feedback.by_urgency.map((r: Row) => ({ label: r.key, value: r.count }))} /></div>
          <div><p className="mb-2 text-xs font-semibold text-[var(--admin-ink-2)]">{tl('Stato nella board')}</p><BarList items={q.feedback.by_board_status.map((r: Row) => ({ label: r.key, value: r.count }))} /></div>
        </div>
        {q.feedback.recent.length ? (
          <ul className="max-h-[28rem] space-y-2 overflow-auto">
            {q.feedback.recent.map((f: Row, i: number) => (
              <li key={i} className="rounded-md border border-[var(--admin-line)] bg-[var(--admin-surface-2)] px-3 py-2 text-[13px]">
                <p className="mb-1 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500">{fmtDate(f.at)} <AdminBadge>{f.user_type}</AdminBadge>{f.category && <AdminBadge tone="accent">{f.category}</AdminBadge>}{f.urgency && <AdminBadge tone={f.urgency === 'alta' ? 'danger' : 'neutral'}>{f.urgency}</AdminBadge>}</p>
                <p className="whitespace-pre-wrap text-[var(--admin-ink)]">{f.message}</p>
              </li>
            ))}
          </ul>
        ) : <AdminEmpty>{tl('Nessun feedback nel periodo.')}</AdminEmpty>}
      </AdminSection>
    </div>
  )
}

function PromptBlock({ title, data }: { title: string; data: Row }) {
  if (!data?.n) return <AdminSection title={title}><AdminEmpty>{tl('Nessun messaggio nel periodo.')}</AdminEmpty></AdminSection>
  return (
    <AdminSection title={title} description={tl('{0} messaggi analizzati · mediana {1} parole · {2} sono domande · {3} sono messaggi elaborati (≥12 parole con ragionamento)', fmtNum(data.n), fmtNum(data.words.median, 0), fmtPct(data.share_questions_pct), fmtPct(data.share_elaborated_pct))}>
      <div className="space-y-5">
        <div><p className="mb-2 text-xs font-semibold text-[var(--admin-ink-2)]">{tl('Tipo di richiesta (regole lessicali, un messaggio può rientrare in più voci)')}</p>
          <BarList items={data.intents.map((i: Row) => ({ label: i.label, value: i.count, pct: i.pct }))} /></div>
        <div><p className="mb-2 text-xs font-semibold text-[var(--admin-ink-2)]">{tl('Lunghezza dei messaggi')}</p>
          <BarList items={data.length_buckets.map((b: Row) => ({ label: b.label, value: b.count }))} total={data.n} /></div>
        <div><p className="mb-2 text-xs font-semibold text-[var(--admin-ink-2)]">{tl('Termini più frequenti')}</p><TermCloud terms={data.top_terms} /></div>
        {data.top_bigrams.length > 0 && <div><p className="mb-2 text-xs font-semibold text-[var(--admin-ink-2)]">{tl('Coppie di parole ricorrenti')}</p><TermCloud terms={data.top_bigrams} /></div>}
      </div>
    </AdminSection>
  )
}
