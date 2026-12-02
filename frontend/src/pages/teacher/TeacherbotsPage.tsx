import { LibraryCard, LibraryEmpty, LibraryGrid, LibraryHeader, LibraryLoading, LibraryPage, LibraryPill, LibrarySearch, LibrarySection } from '@/design'
import { lazy, Suspense, useEffect, useMemo, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { formatDistanceToNow } from 'date-fns'
import { it } from 'date-fns/locale'
import { useToast } from '@/components/ui/use-toast'
import { teacherbotsApi } from '@/lib/api'
import { TeacherbotGlyph, teacherbotHue } from '@/lib/teacherbotIcons'
import TeacherbotForm from '@/components/teacher/TeacherbotForm'
import TeacherbotReportsPanel from '@/components/teacher/TeacherbotReportsPanel'
import TeacherbotShareLinksModal from '@/components/teacher/TeacherbotShareLinksModal'
import TeacherbotShareModal from '@/components/teacher/TeacherbotShareModal'
import {
  Settings, Eye, Trash2, FileText, Loader2, Link2, Share2, X, Sparkles, Users,
} from '@/components/icons'
import { tl } from '@/i18n/tl'

const ChatbotModule = lazy(() => import('@/pages/student/ChatbotModule'))

interface Teacherbot {
  id: string
  name: string
  synopsis: string | null
  icon: string
  color: string
  status: string
  is_proactive: boolean
  enable_reporting: boolean
  created_at: string
  updated_at: string
  publication_count: number
  conversation_count: number
  classes?: { id: string; name: string; owner_name?: string }[]
  shared_by?: string | null
}

const STATUS_META: Record<string, { label: string; badge: string }> = {
  published: { label: tl("Pubblicato"), badge: 'bg-emerald-100 text-emerald-800 shadow-[var(--ds-shadow-1)]' },
  testing: { label: tl("In test"), badge: 'bg-amber-100 text-amber-800 shadow-[var(--ds-shadow-1)]' },
  draft: { label: tl("Bozza"), badge: 'bg-slate-100 text-slate-600 shadow-[var(--ds-shadow-1)]' },
  archived: { label: tl("Archiviato"), badge: 'bg-slate-100 text-slate-500 shadow-[var(--ds-shadow-1)]' },
}

function statusMeta(status: string) {
  return STATUS_META[status] || STATUS_META.draft
}

export default function TeacherbotsPage() {
  const { t } = useTranslation()
  const { toast } = useToast()
  const queryClient = useQueryClient()
  const [search, setSearch] = useState('')
  // Navbar quick access links here with ?edit=<id>.
  const location = useLocation()
  const [formTarget, setFormTarget] = useState<'create' | string | null>(() => new URLSearchParams(window.location.search).get('edit'))
  useEffect(() => {
    const fromUrl = new URLSearchParams(location.search).get('edit')
    if (fromUrl) setFormTarget(fromUrl)
  }, [location.search])
  const [testTarget, setTestTarget] = useState<string | null>(null)
  const [reportsTarget, setReportsTarget] = useState<string | null>(null)
  const [shareBot, setShareBot] = useState<{ id: string; name: string } | null>(null)
  const [shareLinksBot, setShareLinksBot] = useState<{ id: string; name: string } | null>(null)

  const { data: teacherbots, isLoading } = useQuery({
    queryKey: ['teacherbots'],
    queryFn: async () => {
      const res = await teacherbotsApi.list()
      return res.data as Teacherbot[]
    },
  })

  const { data: sharedBots = [] } = useQuery({
    queryKey: ['teacherbots-shared-with-me'],
    queryFn: async () => (await teacherbotsApi.sharedWithMe()).data as Teacherbot[],
    refetchInterval: 60_000,
  })

  const { data: starters = [] } = useQuery<{ id: string; name: string; synopsis?: string }[]>({
    queryKey: ['teacher-default-teacherbots'], queryFn: async () => (await teacherbotsApi.defaults()).data,
    staleTime: 30_000, refetchInterval: 30_000,
  })

  const deleteMutation = useMutation({
    mutationFn: (id: string) => teacherbotsApi.delete(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['teacherbots'] })
      toast({ title: tl("Teacherbot eliminato") })
    },
    onError: () => {
      toast({ title: tl("Errore"), description: tl("Impossibile eliminare il teacherbot"), variant: 'destructive' })
    },
  })

  const handleDelete = (id: string, name: string) => {
    if (confirm(tl("Eliminare il teacherbot \"{0}\"? Questa azione non può essere annullata.", name))) {
      deleteMutation.mutate(id)
    }
  }

  const filtered = useMemo(() => {
    const all = teacherbots || []
    const q = search.trim().toLowerCase()
    const matching = q
      ? all.filter(bot => bot.name.toLowerCase().includes(q) || (bot.synopsis || '').toLowerCase().includes(q))
      : all
    const sharedMatching = q
      ? sharedBots.filter(bot => bot.name.toLowerCase().includes(q) || (bot.synopsis || '').toLowerCase().includes(q))
      : sharedBots
    return {
      // A bot actively shared with a class is live for students whatever its status flag says.
      published: matching.filter(bot => bot.status === 'published' || (bot.classes?.length ?? 0) > 0),
      other: matching.filter(bot => bot.status !== 'published' && !(bot.classes?.length ?? 0)),
      shared: sharedMatching,
    }
  }, [teacherbots, sharedBots, search])

  const totalCount = teacherbots?.length || 0
  const visibleCount = filtered.published.length + filtered.other.length + filtered.shared.length

  const preview = (bot: { color?: string | null; icon?: string | null; synopsis?: string | null }) => {
    const hue = teacherbotHue(bot.color)
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center" style={{ background: `color-mix(in srgb, ${hue} 12%, var(--ds-surface-muted))` }}>
        <span className="flex h-14 w-14 items-center justify-center rounded-2xl text-2xl text-white shadow-[var(--ds-shadow-1)] [&_svg]:h-7 [&_svg]:w-7" style={{ background: hue }}><TeacherbotGlyph icon={bot.icon} /></span>
        {bot.synopsis && <p className="line-clamp-2 max-w-[90%] text-xs leading-snug text-[var(--text-secondary)]">{bot.synopsis}</p>}
      </div>
    )
  }

  const renderCard = (bot: Teacherbot, shared = false) => {
    const updatedLabel = formatDistanceToNow(new Date(bot.updated_at), { addSuffix: true, locale: it })
    const classes = bot.classes || []
    return (
      <LibraryCard key={bot.id} title={bot.name} onOpen={() => shared ? setTestTarget(bot.id) : setFormTarget(bot.id)} preview={preview(bot)}
        meta={[shared && bot.shared_by ? tl("Di {0}", bot.shared_by) : null, `${bot.conversation_count} ${tl("conversazioni")}`, updatedLabel].filter(Boolean).join(' · ')}
        pills={<>
          <LibraryPill>{statusMeta(bot.status).label}</LibraryPill>
          {classes.length > 0 && <LibraryPill icon={<Users />}>{classes.length === 1 ? classes[0].name : tl("{0} classi", classes.length)}</LibraryPill>}
        </>}
        actions={shared ? [{ label: tl("Testa"), icon: <Eye />, onClick: () => setTestTarget(bot.id) }] : [
          { label: tl("Configura"), icon: <Settings />, onClick: () => setFormTarget(bot.id) },
          { label: tl("Testa"), icon: <Eye />, onClick: () => setTestTarget(bot.id) },
          ...(bot.enable_reporting && bot.conversation_count > 0 ? [{ label: 'Report', icon: <FileText />, onClick: () => setReportsTarget(bot.id) }] : []),
          { label: tl("Condividi con classe o studenti"), icon: <Share2 />, onClick: () => setShareBot({ id: bot.id, name: bot.name }) },
          { label: tl("Link pubblico (fuori piattaforma)"), icon: <Link2 />, onClick: () => setShareLinksBot({ id: bot.id, name: bot.name }) },
          { label: tl("Elimina"), icon: <Trash2 />, danger: true, onClick: () => handleDelete(bot.id, bot.name) },
        ]} />
    )
  }

  const renderSection = (title: string, bots: Teacherbot[], shared = false) => bots.length === 0 ? null : (
    <LibrarySection key={title} title={`${title} · ${bots.length}`}><LibraryGrid>{bots.map(bot => renderCard(bot, shared))}</LibraryGrid></LibrarySection>
  )

  return (
    <LibraryPage>
      <LibraryHeader section="/teacher/teacherbots" title={t('navbar.nav_teacherbots', 'Teacherbot')} onNew={() => setFormTarget('create')} newLabel={tl("Nuovo teacherbot")}
        subtitle={tl("Assistenti AI personalizzati: nome, personalità, istruzioni e una base di conoscenza. Condividili con una classe, con singoli studenti o con un link pubblico.")} />

      {(totalCount > 0 || sharedBots.length > 0) && <LibrarySearch value={search} onValueChange={setSearch} placeholder={tl("Cerca teacherbot...")} count={visibleCount} />}

      {starters.length > 0 && !search && (
        <LibrarySection title={tl("Già disponibili · scelti dall'amministratore per tutti i docenti")}>
          <LibraryGrid>
            {starters.map((bot) => <LibraryCard key={bot.id} title={bot.name} meta={tl("Prova come studente")} onOpen={() => setTestTarget(bot.id)} preview={preview(bot)} />)}
          </LibraryGrid>
        </LibrarySection>
      )}

      {isLoading ? <LibraryLoading /> : totalCount === 0 && sharedBots.length === 0 ? (
        <LibraryEmpty icon={<Sparkles />} title={tl("Crea il tuo primo teacherbot")} onClick={() => setFormTarget('create')}>{tl("Crea il tuo primo assistente AI personalizzato per interagire con gli studenti.")}</LibraryEmpty>
      ) : visibleCount === 0 ? <LibraryEmpty title="" query={search} /> : <>
        {renderSection(tl("Pubblicati"), filtered.published)}
        {renderSection(tl("Bozze e in lavorazione"), filtered.other)}
        {renderSection(tl("Condivisi con me dai colleghi"), filtered.shared, true)}
      </>}

      {/* Teacherbot config / create modal — centered */}
      {formTarget && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center overflow-y-auto bg-black/40 p-2 backdrop-blur-sm md:p-5">
          <div className="h-[min(90vh,980px)] w-full max-w-[1560px] overflow-hidden rounded-2xl bg-white shadow-2xl">
            <TeacherbotForm
              teacherbotId={formTarget !== 'create' ? formTarget : undefined}
              onBack={() => setFormTarget(null)}
              onSaved={() => setFormTarget(null)}
            />
          </div>
        </div>
      )}

      {/* Test preview modal */}
      {testTarget && (
        <div className="fixed inset-0 z-[80] flex items-start justify-center overflow-y-auto bg-black/40 p-2 backdrop-blur-sm md:p-5">
          <div className="my-3 flex h-[min(94vh,1040px)] w-full max-w-[720px] flex-col overflow-hidden rounded-2xl bg-white shadow-2xl md:my-5">
            <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
              <span className="text-xs font-semibold text-slate-500">{tl("Anteprima studente")}</span>
              <button onClick={() => setTestTarget(null)} className="rounded-lg p-1.5 hover:bg-slate-100">
                <X className="h-4 w-4 text-slate-500" />
              </button>
            </div>
            <div className="flex-1 overflow-hidden">
              <Suspense fallback={
                <div className="flex h-full items-center justify-center">
                  <Loader2 className="h-6 w-6 animate-spin text-slate-500" />
                </div>
              }>
                <ChatbotModule
                  sessionId="teacher-preview"
                  initialTeacherbotId={testTarget}
                  isTeacherPreview={true}
                />
              </Suspense>
            </div>
          </div>
        </div>
      )}

      {/* Reports modal */}
      {reportsTarget && (
        <div className="fixed inset-0 z-[80] flex items-start justify-center overflow-y-auto bg-black/40 p-2 backdrop-blur-sm md:p-5">
          <div className="my-3 h-[min(94vh,1040px)] w-full max-w-[1180px] overflow-hidden rounded-2xl bg-white shadow-2xl md:my-5">
            <TeacherbotReportsPanel teacherbotId={reportsTarget} onBack={() => setReportsTarget(null)} />
          </div>
        </div>
      )}

      {shareBot && (
        <TeacherbotShareModal
          teacherbotId={shareBot.id}
          teacherbotName={shareBot.name}
          onClose={() => setShareBot(null)}
        />
      )}

      {shareLinksBot && (
        <TeacherbotShareLinksModal
          teacherbotId={shareLinksBot.id}
          teacherbotName={shareLinksBot.name}
          onClose={() => setShareLinksBot(null)}
        />
      )}
    </LibraryPage>
  )
}
