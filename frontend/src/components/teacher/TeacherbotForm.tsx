import { useState, useEffect, useRef, useCallback, useId } from 'react'
import { BotAvatar } from '@/components/teacherbots/BotAvatar'
import { BotAvatarEditor } from '@/components/teacherbots/BotAvatarEditor'
import { AVATAR_CUSTOMIZATION_ENABLED, DEFAULT_BOT_AVATAR, botAvatarEnabled, visibleBotAvatar, type BotAvatarStyle } from '@/lib/botAvatar'
import { Switch } from '@/components/ui/switch'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Button } from '@/components/ui/button'
import { BotLiveVoiceFields } from '@/components/teacherbots/BotLiveVoiceFields'
import {
  ArrowLeft, Save, Loader2, Check, Upload, Trash2, FileText, Database, AlertCircle, CheckCircle2,
  ChevronDown, ChevronUp, Sparkles, Layers, Info, Palette, SlidersHorizontal, Terminal, Share2, Link2,
  Send, RefreshCw, Bot, Users, User, Search, MessageSquare, DoorClosed, Wand2,
} from '@/components/icons'
import { useToast } from '@/components/ui/use-toast'
import { studentbotsApi, teacherbotsApi, type BotLiveVoiceSettings, type InquiryConfig } from '@/lib/api'
import InquiryConfigEditor, { emptyInquiryConfig, normalizeInquiryConfig } from './InquiryConfigEditor'
import { TeacherbotPromptOptimizer } from './TeacherbotPromptOptimizer'
import { TeacherbotPromptOptimizeDialog } from './TeacherbotPromptOptimizeDialog'
import TeacherbotIconPicker from './TeacherbotIconPicker'
import TeacherbotShareModal from './TeacherbotShareModal'
import TeacherbotShareLinksModal from './TeacherbotShareLinksModal'
import { resolveTeacherbotIcon } from '@/lib/teacherbotIcons'
import { buildAccentNavClusterStyle } from '@/lib/navbarGlass'
import { getTeacherAccentTheme } from '@/lib/teacherAccent'
import { useTranslation } from 'react-i18next'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { markdownCodeComponents } from '@/components/CodeBlock'
import { tl } from '@/i18n/tl'

type TabKey = 'info' | 'style' | 'options' | 'inquiry' | 'prompt' | 'kb'
type BotMode = 'chat' | 'escape_room' | 'inquiry'

const TABS: { key: TabKey; label: string; icon: typeof Info }[] = [
  { key: 'info', label: tl("Informazioni base"), icon: Info },
  { key: 'style', label: tl("Stile"), icon: Palette },
  { key: 'options', label: tl("Opzioni"), icon: SlidersHorizontal },
  { key: 'inquiry', label: tl("Caso investigativo"), icon: Search },
  { key: 'prompt', label: 'System prompt', icon: Terminal },
  { key: 'kb', label: tl("Allegati"), icon: Database },
]

interface TeacherbotFormProps {
  teacherbotId?: string
  onBack: () => void
  onSaved: () => void
  variant?: 'teacherbot' | 'studentbot'
}

interface FormData {
  name: string
  synopsis: string
  description: string
  icon: string
  color: string
  avatar_style: BotAvatarStyle | null
  system_prompt: string
  is_proactive: boolean
  proactive_message: string
  enable_live_voice: boolean
  live_voice_settings: BotLiveVoiceSettings | null
  enable_inquiry: boolean
  inquiry_config: InquiryConfig | null
  enable_escape_room: boolean
  enable_math_editor: boolean
  enable_reporting: boolean
  report_prompt: string
  llm_provider: string
  llm_model: string
  temperature: number
}

const COLORS = ['indigo', 'blue', 'green', 'purple', 'pink', 'orange', 'teal', 'cyan', 'red']

const COLOR_META: Record<string, { label: string; hex: string; soft: string; border: string }> = {
  indigo: { label: tl("Grafite"), hex: '#181b1e', soft: '#f3f4f6', border: '#d1d5db' },
  blue: { label: tl("Blu"), hex: '#3b82f6', soft: '#eff6ff', border: '#bfdbfe' },
  green: { label: tl("Verde"), hex: '#22c55e', soft: '#f0fdf4', border: '#bbf7d0' },
  purple: { label: tl("Viola"), hex: '#a855f7', soft: '#faf5ff', border: '#e9d5ff' },
  pink: { label: tl("Rosa"), hex: '#ec4899', soft: '#fdf2f8', border: '#fbcfe8' },
  orange: { label: tl("Arancio"), hex: '#f97316', soft: '#fff7ed', border: '#fed7aa' },
  teal: { label: 'Teal', hex: '#14b8a6', soft: '#f0fdfa', border: '#99f6e4' },
  cyan: { label: tl("Ciano"), hex: '#06b6d4', soft: '#ecfeff', border: '#a5f3fc' },
  red: { label: tl("Rosso"), hex: '#ef4444', soft: '#fef2f2', border: '#fecaca' },
}

const colorMeta = (color: string) => COLOR_META[color] || COLOR_META.indigo

const DOC_TYPE_ICON: Record<string, React.ReactNode> = {
  pdf: <FileText className="h-4 w-4 text-red-500" />,
  xlsx: <Database className="h-4 w-4 text-emerald-500" />,
  xls: <Database className="h-4 w-4 text-emerald-500" />,
  csv: <Database className="h-4 w-4 text-emerald-500" />,
  docx: <FileText className="h-4 w-4 text-blue-500" />,
  doc: <FileText className="h-4 w-4 text-blue-500" />,
  txt: <FileText className="h-4 w-4 text-slate-400" />,
}

interface KnowledgeBaseSectionProps {
  teacherbotId?: string
  pendingFiles?: File[]
  onPendingFilesChange?: (files: File[]) => void
  variant?: 'teacherbot' | 'studentbot'
}

const EMBED_STEPS = [
  { label: tl("Estrazione testo dal documento…") },
  { label: tl("Analisi struttura e contenuto…") },
  { label: tl("Divisione in blocchi semantici…") },
  { label: tl("Generazione embedding vettoriali…") },
  { label: tl("Indicizzazione nella knowledge base…") },
]

function KnowledgeBaseSection({ teacherbotId, pendingFiles, onPendingFilesChange, variant = 'teacherbot' }: KnowledgeBaseSectionProps) {
  const { toast } = useToast()
  const queryClient = useQueryClient()
  const kbInputRef = useRef<HTMLInputElement>(null)
  const [uploading, setUploading] = useState(false)
  const [embedStep, setEmbedStep] = useState(0)
  const [embedResult, setEmbedResult] = useState<{ filename: string; chunk_count: number } | null>(null)
  const [explainerOpen, setExplainerOpen] = useState(false)

  // Only fetch from API when we have a saved teacherbot
  const { data: docs, isLoading } = useQuery({
    queryKey: [`${variant}-kb`, teacherbotId],
    queryFn: async () => {
      const res = await (variant === 'studentbot' ? studentbotsApi : teacherbotsApi).listKbDocuments(teacherbotId!)
      return (res.data || []) as Array<{ id: string; title: string; doc_type: string; status: string; created_at: string }>
    },
    enabled: !!teacherbotId,
  })

  const deleteMutation = useMutation({
    mutationFn: (docId: string) => (variant === 'studentbot' ? studentbotsApi : teacherbotsApi).deleteKbDocument(teacherbotId!, docId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [`${variant}-kb`, teacherbotId] })
      toast({ title: tl("Documento rimosso dalla knowledge base") })
    },
  })

  const handleFileInput = async (files: FileList | null) => {
    if (!files || files.length === 0) return
    const fileArray = Array.from(files)
    if (kbInputRef.current) kbInputRef.current.value = ''

    if (!teacherbotId) {
      onPendingFilesChange?.([...(pendingFiles || []), ...fileArray])
      return
    }

    // Edit mode: upload with animated progress
    setUploading(true)
    setEmbedStep(0)
    setEmbedResult(null)

    const stepTimings = [300, 700, 1100, 1500, 1900]
    stepTimings.forEach((delay, i) => {
      setTimeout(() => setEmbedStep(i + 1), delay)
    })

    let lastChunkCount = 0
    for (const file of fileArray) {
      try {
        const res = await (variant === 'studentbot' ? studentbotsApi : teacherbotsApi).uploadKbDocument(teacherbotId, file)
        lastChunkCount = res.data?.chunk_count || 0
        setEmbedResult({ filename: file.name, chunk_count: lastChunkCount })
      } catch (e: any) {
        toast({
          title: tl("Errore caricamento"),
          description: e.response?.data?.detail || file.name,
          variant: 'destructive',
        })
      }
    }
    setUploading(false)
    queryClient.invalidateQueries({ queryKey: [`${variant}-kb`, teacherbotId] })
  }

  const removePending = (idx: number) => {
    if (!pendingFiles) return
    onPendingFilesChange?.(pendingFiles.filter((_, i) => i !== idx))
  }

  const statusColor = (s: string) => ({
    ready: 'text-emerald-600 bg-emerald-50',
    processing: 'text-amber-600 bg-amber-50',
    queued: 'text-sky-600 bg-sky-50',
    failed: 'text-red-600 bg-red-50',
  }[s] || 'text-slate-500 bg-slate-100')

  const statusLabel = (s: string) => ({
    ready: tl("Pronto"),
    processing: tl("Elaborazione…"),
    queued: tl("In coda"),
    failed: tl("Errore"),
  }[s] || s)

  const getExt = (filename: string) => filename.split('.').pop()?.toLowerCase() || ''

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm md:p-5">
      <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
        <div>
          <h3 className="flex items-center gap-2 text-base font-semibold text-slate-900">
            <Database className="h-4 w-4 text-indigo-600" />
            {tl("Allegati")}
          </h3>
          <p className="mt-1 max-w-2xl text-sm leading-5 text-slate-500">
            {tl("I documenti caricati qui condizionano fortemente il comportamento del bot: le sue risposte saranno vincolate a questi contenuti, non solo ispirate.")} {teacherbotId
              ? tl("Vengono indicizzati subito e restano prioritari rispetto alla conoscenza generale del modello.")
              : tl("Verranno caricati e indicizzati automaticamente al salvataggio.")}
          </p>
        </div>
        <div>
          <input
            ref={kbInputRef}
            type="file"
            className="hidden"
            multiple
            accept=".pdf,.doc,.docx,.txt,.csv,.xlsx,.xls,.md"
            onChange={(e) => handleFileInput(e.target.files)}
          />
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={uploading}
            onClick={() => kbInputRef.current?.click()}
            className="whitespace-nowrap"
          >
            {uploading ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> : <Upload className="h-3.5 w-3.5 mr-1.5" />}
            {uploading ? tl("Elaborazione…") : tl("Aggiungi documento")}
          </Button>
        </div>
      </div>

      {/* Embedding progress animation */}
      {uploading && (
        <div className="rounded-xl border border-indigo-200 bg-indigo-50 p-4">
          <p className="text-xs font-semibold text-indigo-700 mb-3 flex items-center gap-2">
            <Layers className="h-3.5 w-3.5" />
            {tl("Pipeline di indicizzazione in corso…")}
          </p>
          <div className="space-y-2">
            {EMBED_STEPS.map((step, i) => (
              <div key={i} className="flex items-center gap-3">
                {i < embedStep ? (
                  <CheckCircle2 className="h-4 w-4 text-emerald-500 shrink-0" />
                ) : i === embedStep ? (
                  <Loader2 className="h-4 w-4 text-indigo-500 animate-spin shrink-0" />
                ) : (
                  <div className="h-4 w-4 rounded-full border-2 border-slate-300 shrink-0" />
                )}
                <span className={`text-xs ${i <= embedStep ? 'text-slate-800 font-medium' : 'text-slate-400'}`}>
                  {step.label}
                </span>
              </div>
            ))}
          </div>
          <div className="mt-3 h-1.5 bg-indigo-200 rounded-full overflow-hidden">
            <div
              className="h-full bg-indigo-600 rounded-full transition duration-500"
              style={{ width: `${Math.min(100, (embedStep / EMBED_STEPS.length) * 100)}%` }}
            />
          </div>
        </div>
      )}

      {/* Embedding result + explainability */}
      {embedResult && !uploading && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 space-y-3">
          <div className="flex items-center gap-2 text-emerald-700">
            <CheckCircle2 className="h-4 w-4" />
            <span className="text-sm font-semibold">{tl("Indicizzazione completata:")} {embedResult.filename}</span>
          </div>
          <div className="grid grid-cols-3 gap-3 text-center">
            <div className="bg-white rounded-xl p-3 border border-emerald-100">
              <p className="text-2xl font-semibold text-indigo-600">{embedResult.chunk_count}</p>
              <p className="text-[11px] text-slate-500 mt-0.5">{tl("blocchi semantici")}</p>
            </div>
            <div className="bg-white rounded-xl p-3 border border-emerald-100">
              <p className="text-2xl font-semibold text-indigo-600">{embedResult.chunk_count}</p>
              <p className="text-[11px] text-slate-500 mt-0.5">{tl("vettori embedding")}</p>
            </div>
            <div className="bg-white rounded-xl p-3 border border-emerald-100">
              <p className="text-2xl font-semibold text-indigo-600">1536</p>
              <p className="text-[11px] text-slate-500 mt-0.5">dimensioni/vettore</p>
            </div>
          </div>
          <p className="text-xs text-emerald-700">
            {tl("Il bot utilizzerà questi")} {embedResult.chunk_count} {tl("blocchi come contesto per rispondere con precisione alle domande degli studenti.")}
          </p>
        </div>
      )}

      {/* Pending files (creation mode) */}
      {!teacherbotId && pendingFiles && pendingFiles.length > 0 && (
        <div className="space-y-2">
          {pendingFiles.map((file, idx) => (
            <div key={idx} className="flex items-center gap-3 px-3 py-2 rounded-xl bg-indigo-50 border border-indigo-100">
              {DOC_TYPE_ICON[getExt(file.name)] || <FileText className="h-4 w-4 text-slate-400" />}
              <span className="flex-1 text-sm text-slate-700 truncate">{file.name}</span>
              <span className="text-xs px-2 py-0.5 rounded-full font-medium text-indigo-600 bg-indigo-100">{tl("In attesa")}</span>
              <button type="button" onClick={() => removePending(idx)} className="text-slate-300 hover:text-red-500 transition-colors flex-shrink-0">
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Empty state (creation mode) */}
      {!teacherbotId && (!pendingFiles || pendingFiles.length === 0) && (
        <div className="flex flex-col items-center justify-center rounded-lg border-2 border-dashed border-slate-200 bg-slate-50 py-8 text-sm text-slate-400">
          <Database className="h-8 w-8 mb-2 opacity-30" />
          <p>{tl("Nessun documento aggiunto")}</p>
          <p className="text-xs mt-1">{tl("Opzionale — puoi aggiungerne anche dopo il salvataggio")}</p>
        </div>
      )}

      {/* Saved bot: loading */}
      {teacherbotId && isLoading && (
        <div className="flex items-center justify-center py-6 text-slate-400 text-sm">
          <Loader2 className="h-4 w-4 mr-2 animate-spin" />{tl("Caricamento…")}
        </div>
      )}

      {/* Saved bot: empty */}
      {teacherbotId && !isLoading && (!docs || docs.length === 0) && (
        <div className="flex flex-col items-center justify-center rounded-lg border-2 border-dashed border-slate-200 bg-slate-50 py-8 text-sm text-slate-400">
          <Database className="h-8 w-8 mb-2 opacity-30" />
          <p>{tl("Nessun documento nella knowledge base")}</p>
          <p className="text-xs mt-1">{tl("I documenti caricati guidano le risposte del bot con recupero contestuale")}</p>
        </div>
      )}

      {/* Saved bot: document list */}
      {teacherbotId && !isLoading && docs && docs.length > 0 && (
        <div className="space-y-2">
          {docs.map((doc) => (
            <div key={doc.id} className="flex items-center gap-3 px-3 py-2.5 rounded-xl bg-slate-50 border border-slate-100">
              {DOC_TYPE_ICON[doc.doc_type] || <FileText className="h-4 w-4 text-slate-400" />}
              <span className="flex-1 text-sm text-slate-700 truncate">{doc.title}</span>
              <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${statusColor(doc.status)}`}>
                {statusLabel(doc.status)}
              </span>
              {doc.status === 'failed' && <AlertCircle className="h-4 w-4 text-red-400 flex-shrink-0" />}
              <button
                type="button"
                onClick={() => deleteMutation.mutate(doc.id)}
                disabled={deleteMutation.isPending}
                className="text-slate-300 hover:text-red-500 transition-colors flex-shrink-0"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Explainability accordion */}
      <div className="rounded-xl border border-slate-200 overflow-hidden">
        <button
          type="button"
          onClick={() => setExplainerOpen(!explainerOpen)}
          className="flex w-full items-center gap-2 px-4 py-2.5 text-left bg-slate-50 hover:bg-slate-100 transition-colors"
        >
          <Sparkles className="h-3.5 w-3.5 text-indigo-500 shrink-0" />
          <span className="text-xs font-semibold text-slate-600 flex-1">{tl("Come funziona la Knowledge Base RAG?")}</span>
          {explainerOpen ? <ChevronUp className="h-3.5 w-3.5 text-slate-400" /> : <ChevronDown className="h-3.5 w-3.5 text-slate-400" />}
        </button>
        {explainerOpen && (
          <div className="px-4 py-3 bg-white space-y-3 text-xs text-slate-600">
            <div className="flex gap-3 items-start">
              <div className="h-6 w-6 rounded-full bg-indigo-100 text-indigo-700 font-semibold flex items-center justify-center shrink-0 text-[11px]">1</div>
              <div>
                <strong>{tl("Chunking semantico:")}</strong> {tl("il documento viene diviso in blocchi di ~1000 caratteri rispettando le frasi complete. Ogni blocco è un'unità di conoscenza autonoma.")}
              </div>
            </div>
            <div className="flex gap-3 items-start">
              <div className="h-6 w-6 rounded-full bg-indigo-100 text-indigo-700 font-semibold flex items-center justify-center shrink-0 text-[11px]">2</div>
              <div>
                <strong>{tl("Embedding vettoriale:")}</strong> {tl("ogni blocco viene trasformato in un vettore di 1536 numeri tramite il modello")} <code className="bg-slate-100 px-1 rounded">text-embedding-3-small</code>{tl(". Il vettore codifica il")} <em>significato</em> {tl("del testo, non solo le parole.")}
              </div>
            </div>
            <div className="flex gap-3 items-start">
              <div className="h-6 w-6 rounded-full bg-indigo-100 text-indigo-700 font-semibold flex items-center justify-center shrink-0 text-[11px]">3</div>
              <div>
                <strong>{tl("Ricerca per coseno:")}</strong> {tl("quando uno studente fa una domanda, anche essa viene trasformata in vettore e vengono trovati i blocchi più simili usando la")} <em>{tl("distanza del coseno")}</em> {tl("tra vettori (pgvector).")}
              </div>
            </div>
            <div className="flex gap-3 items-start">
              <div className="h-6 w-6 rounded-full bg-indigo-100 text-indigo-700 font-semibold flex items-center justify-center shrink-0 text-[11px]">4</div>
              <div>
                <strong>{tl("Generazione aumentata:")}</strong> {tl("i top-5 blocchi vengono passati all'LLM come contesto. Il modello risponde")} <em>solo</em> {tl("basandosi su queste fonti, riducendo drasticamente le allucinazioni.")}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

function FieldLabel({ children, required }: { children: React.ReactNode; required?: boolean }) {
  return (
    <label className="mb-1.5 block text-xs font-semibold text-slate-500">
      {children}
      {required && <span className="ml-1 text-red-500">*</span>}
    </label>
  )
}

function ToggleRow({
  title,
  description,
  checked,
  onChange,
}: {
  title: string
  description: string
  checked: boolean
  onChange: () => void
}) {
  return (
    <div className="flex items-center justify-between gap-4 border-t border-slate-100 py-3 first:border-t-0 first:pt-0">
      <div className="min-w-0">
        <div className="text-sm font-semibold text-slate-800">{title}</div>
        <p className="mt-0.5 text-sm leading-5 text-slate-500">{description}</p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={onChange}
        className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full border transition-colors duration-200 focus:outline-none focus:ring-2 focus:ring-slate-300 focus:ring-offset-2 ${
          checked ? 'border-slate-900 bg-slate-900' : 'border-slate-200 bg-slate-200'
        }`}
      >
        <span
          className={`inline-block h-5 w-5 rounded-full bg-white shadow-sm transition-transform duration-200 ease-out ${
            checked ? 'translate-x-5' : 'translate-x-1'
          }`}
        />
      </button>
    </div>
  )
}

function TeacherbotPreviewIcon({ iconValue, className }: { iconValue: string; className: string }) {
  const resolved = resolveTeacherbotIcon(iconValue)
  if (resolved.kind === 'lucide') return <resolved.Icon className={className} />
  if (resolved.kind === 'emoji') return <span className="text-base leading-none">{resolved.emoji}</span>
  return <Sparkles className={className} />
}

interface LivePreviewMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
}

// The preview paints its own light tints (`meta.soft`), so its ink must not follow the dark-mode remap of text-slate-*.
const PREVIEW_INK = '#1f2937'
const PREVIEW_INK_SOFT = '#64748b'
const PREVIEW_PROSE = {
  color: PREVIEW_INK,
  '--tw-prose-body': PREVIEW_INK, '--tw-prose-headings': '#111827', '--tw-prose-bold': '#111827', '--tw-prose-links': '#1d4ed8',
  '--tw-prose-bullets': PREVIEW_INK_SOFT, '--tw-prose-counters': PREVIEW_INK_SOFT, '--tw-prose-code': '#111827', '--tw-prose-quotes': PREVIEW_INK,
  '--tw-prose-hr': '#cbd5e1', '--tw-prose-th-borders': '#cbd5e1', '--tw-prose-td-borders': '#e2e8f0',
} as React.CSSProperties

function TeacherbotLivePreview({ teacherbotId, formData, variant = 'teacherbot' }: { teacherbotId?: string; formData: FormData; variant?: 'teacherbot' | 'studentbot' }) {
  const { toast } = useToast()
  const meta = colorMeta(formData.color)
  const endRef = useRef<HTMLDivElement>(null)

  const buildSeed = (): LivePreviewMessage[] =>
    formData.is_proactive && formData.proactive_message.trim()
      ? [{ id: 'proactive', role: 'assistant', content: formData.proactive_message.trim() }]
      : []

  const [messages, setMessages] = useState<LivePreviewMessage[]>(buildSeed)
  const [input, setInput] = useState('')

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages])

  const testMutation = useMutation({
    mutationFn: async (content: string) => {
      const history = messages.map((m) => ({ role: m.role, content: m.content }))
      return (variant === 'studentbot' ? studentbotsApi : teacherbotsApi).test(teacherbotId!, content, history, undefined, {
        system_prompt: formData.system_prompt,
        temperature: formData.temperature,
        llm_provider: formData.llm_provider || undefined,
        llm_model: formData.llm_model || undefined,
      })
    },
    onSuccess: (response) => {
      setMessages((prev) => [...prev, { id: `a-${Date.now()}`, role: 'assistant', content: response.data.content }])
    },
    onError: () => {
      toast({ title: tl("Errore"), description: tl("Impossibile testare lo {0}", variant === 'studentbot' ? 'studentbot' : 'teacherbot'), variant: 'destructive' })
    },
  })

  const handleSend = () => {
    const text = input.trim()
    if (!text || testMutation.isPending) return
    setMessages((prev) => [...prev, { id: `u-${Date.now()}`, role: 'user', content: text }])
    setInput('')
    testMutation.mutate(text)
  }

  const handleReset = () => setMessages(buildSeed())

  const previewAvatar = visibleBotAvatar(formData.avatar_style)
  const header = (
    <div className="flex items-center justify-between gap-3 border-b p-3" style={{ borderColor: meta.border, backgroundColor: meta.soft }}>
      <div className="flex min-w-0 items-center gap-2">
        {previewAvatar ? <BotAvatar appearance={previewAvatar} pose={testMutation.isPending ? 'thinking' : 'idle'} portrait
          fallback={<TeacherbotPreviewIcon iconValue={formData.icon} className="h-5 w-5" />}
          className="h-11 w-11 shrink-0 rounded-xl bg-[var(--ds-well-tile)]" /> : (
          <div className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-[var(--ds-well-tile)]">
            <TeacherbotPreviewIcon iconValue={formData.icon} className="h-5 w-5" />
          </div>
        )}
        <div className="min-w-0">
          <div className="truncate text-sm font-semibold" style={{ color: '#0f172a' }}>{formData.name.trim() || (variant === 'studentbot' ? 'Studentbot' : 'Teacherbot')}</div>
          <div className="text-[11px]" style={{ color: PREVIEW_INK_SOFT }}>{tl("Anteprima chat")}</div>
        </div>
      </div>
      {teacherbotId && (
        <button
          type="button"
          onClick={handleReset}
          title={tl("Ricomincia la chat")}
          className="flex h-7 w-7 items-center justify-center rounded-lg transition-colors hover:bg-white/70" style={{ color: PREVIEW_INK_SOFT }}
        >
          <RefreshCw className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  )

  if (!teacherbotId) {
    return (
      <section className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
        {header}
        <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
          <Bot className="h-8 w-8 text-slate-300" />
          <p className="text-sm font-medium text-slate-500">{tl("Salva il teacherbot per provarlo dal vivo")}</p>
          <p className="max-w-[220px] text-xs text-slate-400">
            {tl("Dopo il primo salvataggio potrai chattare qui con l'IA per testare le impostazioni.")}
          </p>
        </div>
      </section>
    )
  }

  return (
    <section className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
      {header}

      <div className="flex-1 space-y-3 overflow-y-auto p-3">
        {messages.length === 0 && (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-center text-slate-400">
            <Bot className="h-8 w-8 text-slate-300" />
            <p className="text-xs">{tl("Scrivi un messaggio per provare il bot")}</p>
          </div>
        )}
        {messages.map((msg) => (
          <div key={msg.id} className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}>
            <div
              className="max-w-[85%] rounded-xl px-3 py-2 text-xs leading-5"
              style={msg.role === 'user' ? { backgroundColor: meta.hex, color: '#ffffff' } : { backgroundColor: meta.soft, border: `1px solid ${meta.border}`, ...PREVIEW_PROSE }}
            >
              {msg.role === 'assistant' ? (
                <ReactMarkdown
                  remarkPlugins={[remarkGfm]}
                  className="chat-markdown prose prose-sm max-w-none prose-p:my-1 prose-pre:my-1.5"
                  components={markdownCodeComponents()}
                >
                  {msg.content}
                </ReactMarkdown>
              ) : (
                <p className="whitespace-pre-wrap">{msg.content}</p>
              )}
            </div>
          </div>
        ))}
        {testMutation.isPending && (
          <div className="flex justify-start">
            <div className="rounded-xl px-3 py-2" style={{ backgroundColor: meta.soft, border: `1px solid ${meta.border}` }}>
              <Loader2 className="h-3.5 w-3.5 animate-spin" style={{ color: PREVIEW_INK_SOFT }} />
            </div>
          </div>
        )}
        <div ref={endRef} />
      </div>

      <div className="flex items-center gap-2 border-t border-slate-100 p-2.5">
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleSend() } }}
          placeholder={tl("Scrivi un messaggio di test...")}
          disabled={testMutation.isPending}
          className="h-9 flex-1 rounded-full border border-slate-200 bg-white px-3 text-xs outline-none transition focus:border-slate-400 focus:ring-2 focus:ring-slate-200"
        />
        <button
          type="button"
          onClick={handleSend}
          disabled={!input.trim() || testMutation.isPending}
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-white transition disabled:opacity-40"
          style={{ backgroundColor: meta.hex }}
        >
          <Send className="h-4 w-4" />
        </button>
      </div>
    </section>
  )
}

export default function TeacherbotForm({ teacherbotId, onBack, onSaved, variant = 'teacherbot' }: TeacherbotFormProps) {
  const { toast } = useToast()
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const isEditing = !!teacherbotId
  const isStudentbot = variant === 'studentbot'
  const mascotSwitchId = useId()

  const [formData, setFormData] = useState<FormData>({
    name: '',
    synopsis: '',
    description: '',
    icon: 'bot',
    color: 'indigo',
    avatar_style: null,
    system_prompt: '',
    is_proactive: false,
    proactive_message: '',
    enable_live_voice: false,
    live_voice_settings: null,
    enable_inquiry: false,
    inquiry_config: null,
    enable_escape_room: false,
    enable_math_editor: false,
    enable_reporting: false,
    report_prompt: '',
    llm_provider: '',
    llm_model: '',
    temperature: 0.7,
  })
  const [stylingAvatar, setStylingAvatar] = useState(false)
  const [avatarDraftKey] = useState(() => `draft-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`)

  const [pendingKbFiles, setPendingKbFiles] = useState<File[]>([])
  // Shares the cache of KnowledgeBaseSection, so the optimizer knows whether the bot has documents
  const { data: kbDocs } = useQuery({
    queryKey: [`${variant}-kb`, teacherbotId],
    queryFn: async () => ((await teacherbotsApi.listKbDocuments(teacherbotId!)).data || []) as Array<{ id: string }>,
    enabled: isEditing && !isStudentbot,
  })

  // Selection state for AI Optimizer
  const [selection, setSelection] = useState<{ text: string, position: { x: number, y: number } } | null>(null)
  const [optimizeOpen, setOptimizeOpen] = useState(false)
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  const [activeTab, setActiveTab] = useState<TabKey>('info')
  const [shareOpen, setShareOpen] = useState(false)
  const [shareLinksOpen, setShareLinksOpen] = useState(false)

  // Load existing teacherbot/studentbot data
  const { data: teacherbot, isLoading: isLoadingBot } = useQuery({
    queryKey: [variant, teacherbotId],
    queryFn: async () => {
      if (!teacherbotId) return null
      const res = await (isStudentbot ? studentbotsApi : teacherbotsApi).get(teacherbotId)
      return res.data
    },
    enabled: !!teacherbotId,
  })

  const { data: publications } = useQuery({
    queryKey: ['teacherbot-publications', teacherbotId],
    queryFn: async () => (await teacherbotsApi.getPublications(teacherbotId!)).data as Array<{
      id: string; class_id: string | null; class_name: string | null; student_id: string | null;
      student_nickname: string | null; is_active: boolean
    }>,
    enabled: !!teacherbotId && !isStudentbot,
  })

  const { data: shareLinks } = useQuery({
    queryKey: ['teacherbot-share-links', teacherbotId],
    queryFn: async () => (await teacherbotsApi.listShareLinks(teacherbotId!)).data as Array<{
      id: string; is_active: boolean; expires_at: string
    }>,
    enabled: !!teacherbotId && !isStudentbot,
  })

  const activePublications = (publications || []).filter((p) => p.is_active)
  const activeShareLinks = (shareLinks || []).filter((l) => l.is_active && new Date(l.expires_at).getTime() > Date.now())

  useEffect(() => {
    if (teacherbot) {
      setFormData({
        name: teacherbot.name || '',
        synopsis: teacherbot.synopsis || '',
        description: teacherbot.description || '',
        icon: teacherbot.icon || 'bot',
        color: teacherbot.color || 'indigo',
        avatar_style: teacherbot.avatar_style ?? null,
        system_prompt: teacherbot.system_prompt || '',
        is_proactive: teacherbot.is_proactive || false,
        proactive_message: teacherbot.proactive_message || '',
        enable_live_voice: teacherbot.enable_live_voice || false,
        live_voice_settings: teacherbot.live_voice_settings ?? null,
        enable_inquiry: teacherbot.enable_inquiry || false,
        inquiry_config: teacherbot.inquiry_config ? normalizeInquiryConfig(teacherbot.inquiry_config) : null,
        enable_escape_room: teacherbot.enable_escape_room || false,
        enable_math_editor: teacherbot.enable_math_editor || false,
        enable_reporting: teacherbot.enable_reporting || false,
        report_prompt: teacherbot.report_prompt || '',
        llm_provider: teacherbot.llm_provider || '',
        llm_model: teacherbot.llm_model || '',
        temperature: teacherbot.temperature ?? 0.7,
      })
    }
  }, [teacherbot])

  // The three interaction styles are mutually exclusive: each one reshapes the rest of the form.
  const mode: BotMode = formData.enable_inquiry ? 'inquiry' : formData.enable_escape_room ? 'escape_room' : 'chat'
  const visibleTabs = TABS.filter((tab) => {
    if (tab.key === 'inquiry') return !isStudentbot && mode === 'inquiry'
    if (mode === 'inquiry') return tab.key !== 'prompt' && tab.key !== 'kb'  // everything lives in the case sheet
    return true
  })
  useEffect(() => {
    if (!visibleTabs.some((tab) => tab.key === activeTab)) setActiveTab(mode === 'inquiry' ? 'inquiry' : 'options')
  }, [mode, activeTab]) // eslint-disable-line react-hooks/exhaustive-deps

  const selectMode = (next: BotMode) => {
    if (next === mode) return
    if (next === 'chat') {
      setFormData({ ...formData, enable_inquiry: false, enable_escape_room: false, enable_live_voice: mode === 'inquiry' ? false : formData.enable_live_voice })
    } else if (next === 'escape_room') {
      setFormData({ ...formData, enable_inquiry: false, enable_escape_room: true, enable_live_voice: false, is_proactive: false })
    } else {
      setFormData({
        ...formData,
        enable_inquiry: true,
        enable_escape_room: false,
        enable_live_voice: true,
        is_proactive: false,
        enable_reporting: false,
        inquiry_config: formData.inquiry_config ?? emptyInquiryConfig(),
      })
      setActiveTab('inquiry')
    }
  }

  const saveMutation = useMutation({
    mutationFn: async (data: FormData) => {
      if (isEditing) {
        return (isStudentbot ? studentbotsApi : teacherbotsApi).update(teacherbotId, data)
      } else {
        return (isStudentbot ? studentbotsApi : teacherbotsApi).create(data)
      }
    },
    onSuccess: async (res) => {
      const savedId: string | undefined = res?.data?.id || teacherbotId
      if (!isEditing && pendingKbFiles.length > 0 && savedId) {
        for (const file of pendingKbFiles) {
          try { await (isStudentbot ? studentbotsApi : teacherbotsApi).uploadKbDocument(savedId, file) } catch {}
        }
        setPendingKbFiles([])
      }
      toast({ title: isEditing ? t('teacherbot.updated') : t('teacherbot.created') })
      // The edit form reads [variant, id]: without this, reopening a saved bot showed the stale cached values (and re-saving them reverted the change).
      if (savedId) queryClient.setQueryData([variant, savedId], res?.data)
      queryClient.invalidateQueries({ queryKey: [variant, savedId] })
      queryClient.invalidateQueries({ queryKey: ['teacherbot-preview'] })
      queryClient.invalidateQueries({ queryKey: ['teacherbot-chat-info', savedId] })
      queryClient.invalidateQueries({ queryKey: ['teacherbots-shared-with-me'] })
      queryClient.invalidateQueries({ queryKey: ['teacher-default-teacherbots'] })
      queryClient.invalidateQueries({ queryKey: ['teacherbots'] })
      queryClient.invalidateQueries({ queryKey: ['studentbots'] })
      queryClient.invalidateQueries({ queryKey: ['student-teacherbots'] })
      onSaved()
    },
    onError: () => {
      toast({ title: t('common.error'), description: t('teacherbot.save_error'), variant: 'destructive' })
    },
  })

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (stylingAvatar) return
    if (!formData.name.trim() || (mode !== 'inquiry' && !formData.system_prompt.trim())) {
      toast({ title: t('common.error'), description: t('teacherbot.name_required'), variant: 'destructive' })
      return
    }
    if (formData.enable_inquiry && !isStudentbot) {
      const cfg = formData.inquiry_config
      const problems: string[] = []
      const multiCast = (cfg?.suspects.length ?? 0) > 1
      if (!cfg?.truth.trim()) problems.push(tl("la verità segreta"))
      if (!cfg?.correct_answer.trim() || (!multiCast && !cfg.final_question.trim())) problems.push(multiCast ? tl("la soluzione") : tl("domanda finale e risposta corretta"))
      if (cfg?.suspects.some((sp) => !sp.name.trim())) problems.push(tl("il nome di ogni sospettato"))
      if (multiCast && !cfg?.suspects.some((sp) => sp.is_culprit)) problems.push(tl("quale sospettato è il colpevole"))
      if (!cfg?.clues.length || cfg.clues.some((c) => !c.text.trim())) problems.push(tl("almeno un indizio (tutti compilati)"))
      if (problems.length) {
        toast({ title: t('common.error'), description: tl("Inquiry: mancano {0}.", problems.join(', ')), variant: 'destructive' })
        return
      }
    }
    // Persist only a coherent combination of flags (older bots may carry leftovers from another mode).
    const payload: FormData = { ...formData }
    if (!isStudentbot && mode === 'escape_room') { payload.enable_live_voice = false; payload.is_proactive = false }
    if (mode !== 'chat') payload.enable_math_editor = false
    if (!isStudentbot && mode === 'inquiry') {
      payload.enable_live_voice = true
      payload.is_proactive = false
      payload.enable_reporting = false
      if (!payload.system_prompt.trim()) {
        payload.system_prompt = tl("Intervista investigativa: {0}", payload.inquiry_config?.case_title || payload.name)
      }
    }
    saveMutation.mutate(payload)
  }

  const handleMouseUpWithEvent = useCallback((e: React.MouseEvent<HTMLTextAreaElement>) => {
    const textarea = e.currentTarget
    const start = textarea.selectionStart
    const end = textarea.selectionEnd

    if (start !== end) {
      const selectedText = textarea.value.substring(start, end)
      // Trigger only for meaningful selections
      if (selectedText.trim().length > 5) {
        setSelection({
          text: selectedText,
          // Position relative to viewport
          position: { x: e.clientX, y: e.clientY + 20 }
        })
        return
      }
    }
    setSelection(null)
  }, [])

  const handleApplyOptimization = (newText: string) => {
    // Replace the selection with the optimized text
    // actually, system prompt optimizer typically rewrites the whole thing or a large section.
    // If the selection is the whole text, we replace all.
    // If selection is partial, we replace just the selection?
    // Usually "Expand System Prompt" implies replacing the draft with the polished version.

    if (!textareaRef.current || !selection) return

    const textarea = textareaRef.current
    const start = textarea.selectionStart
    const end = textarea.selectionEnd
    const currentVal = textarea.value

    const newVal = currentVal.substring(0, start) + newText + currentVal.substring(end)

    setFormData({ ...formData, system_prompt: newVal })
    setSelection(null)
  }

  const selectedColor = colorMeta(formData.color)

  if (isLoadingBot && isEditing) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="h-8 w-8 animate-spin text-neutral-900" />
      </div>
    )
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-slate-50 text-slate-950">
      <div className="flex flex-shrink-0 items-center gap-3 border-b border-slate-200 bg-white px-4 py-3 md:px-5">
        <Button variant="ghost" onClick={onBack} className="shrink-0 text-slate-600">
          <ArrowLeft className="h-4 w-4 mr-2" />
          {t('common.back')}
        </Button>
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-xl font-semibold tracking-tight text-slate-950">
            {isStudentbot
              ? (isEditing ? tl("Modifica Studentbot") : tl("Nuovo Studentbot"))
              : (isEditing ? t('teacherbot.edit_teacherbot') : t('teacherbot.new_teacherbot'))}
          </h2>
          <p className="hidden text-xs text-slate-500 sm:block">
            {formData.name.trim() || (isStudentbot ? tl("Il tuo assistente AI personalizzato") : tl("Configurazione assistente docente"))}
          </p>
        </div>
        {isEditing && !isStudentbot && (
          <div className="flex shrink-0 items-center gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => setShareOpen(true)}
              className="whitespace-nowrap border-violet-200 bg-violet-50 text-violet-700 hover:border-violet-300 hover:bg-violet-100"
            >
              <Share2 className="h-4 w-4 mr-2" />
              {activePublications.length > 0 ? tl("Condiviso · {0}", activePublications.length) : tl("Condividi")}
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => setShareLinksOpen(true)}
              className="whitespace-nowrap border-sky-200 bg-sky-50 text-sky-700 hover:border-sky-300 hover:bg-sky-100"
            >
              <Link2 className="h-4 w-4 mr-2" />
              {activeShareLinks.length > 0 ? tl("Link attivo · {0}", activeShareLinks.length) : tl("Link pubblico")}
            </Button>
          </div>
        )}
      </div>

      {isEditing && !isStudentbot && activePublications.length > 0 && (
        <div className="flex flex-shrink-0 flex-wrap items-center gap-1.5 border-b border-slate-200 bg-white px-4 py-2 md:px-5">
          <span className="text-xs font-semibold text-slate-400">{tl("Condiviso con:")}</span>
          {activePublications.map((pub) => (
            <span
              key={pub.id}
              className="inline-flex items-center gap-1 rounded-full border border-violet-200 bg-violet-50 px-2 py-0.5 text-xs font-medium text-violet-700"
            >
              {pub.class_id ? <Users className="h-3 w-3" /> : <User className="h-3 w-3" />}
              {pub.class_id ? pub.class_name : pub.student_nickname}
            </span>
          ))}
        </div>
      )}

      <div className="flex flex-shrink-0 justify-start overflow-x-auto border-b border-slate-200 bg-white px-4 py-2.5 md:px-5">
        <div
          className="flex items-center gap-1.5 rounded-[var(--selection-radius)] border p-1.5"
          style={buildAccentNavClusterStyle(getTeacherAccentTheme())}
        >
          {visibleTabs.map((tab) => {
            const TabIcon = tab.icon
            const isTabActive = activeTab === tab.key
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => setActiveTab(tab.key)}
                className={[
                  'ui-control-label group flex min-h-[2.75rem] items-center justify-center gap-2 whitespace-nowrap px-4 text-sm font-semibold rounded-[var(--selection-radius)]',
                  'border transition duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--selection-border-hover)]',
                  isTabActive
                    ? 'bg-[image:var(--selection-active-bg)] text-[var(--selection-active-text)] border-[color:var(--selection-border-hover)] shadow-[var(--selection-shadow)]'
                    : 'border-transparent text-slate-600 hover:border-[color:var(--selection-border)] hover:bg-[image:var(--selection-bg)] hover:text-[var(--selection-text)]',
                ].join(' ')}
              >
                <TabIcon className="h-4 w-4 shrink-0" />
                {tab.label}
              </button>
            )
          })}
        </div>
      </div>

      <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <div className="min-w-0 flex-1 overflow-y-auto p-4">
            <div className="space-y-4">
              {activeTab === 'info' && (
              <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm md:p-5">
                <h3 className="mb-4 text-base font-semibold text-slate-950">{t('teacherbot.basic_info')}</h3>

                <div>
                  <FieldLabel required>{tl("Nome")}</FieldLabel>
                  <input
                    type="text"
                    value={formData.name}
                    onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                    className="h-11 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-900 outline-none transition focus:border-slate-400 focus:ring-2 focus:ring-slate-200"
                    placeholder={tl("es. Tutor di Matematica")}
                    maxLength={100}
                  />
                </div>

                <div className="mt-4">
                  <FieldLabel>{t('teacherbot.description_label')}</FieldLabel>
                  <textarea
                    value={formData.description}
                    onChange={(e) => setFormData({ ...formData, description: e.target.value })}
                    className="min-h-[110px] w-full resize-y rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm leading-6 text-slate-800 outline-none transition focus:border-slate-400 focus:ring-2 focus:ring-slate-200"
                    placeholder={t('teacherbot.description_placeholder')}
                    maxLength={2000}
                  />
                </div>

                <div className="mt-4">
                  <FieldLabel>{t('teacherbot.synopsis_label')}</FieldLabel>
                  <input
                    type="text"
                    value={formData.synopsis}
                    onChange={(e) => setFormData({ ...formData, synopsis: e.target.value })}
                    className="h-11 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-900 outline-none transition focus:border-slate-400 focus:ring-2 focus:ring-slate-200"
                    placeholder={tl("es. Assistente per esercizi di algebra")}
                    maxLength={255}
                  />
                </div>
              </section>
              )}

              {activeTab === 'style' && (
              <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm md:p-5">
                <h3 className="mb-4 text-base font-semibold text-slate-950">{tl("Stile")}</h3>

                <div className="mb-4 flex items-center justify-between gap-4 rounded-xl bg-[var(--ds-well)] p-3 text-sm font-semibold">
                  <label htmlFor={mascotSwitchId}>{AVATAR_CUSTOMIZATION_ENABLED ? tl('Mostra la mascotte in chat') : tl('Mostra Marino in chat')}</label>
                  <Switch id={mascotSwitchId} role="switch" checked={botAvatarEnabled(formData.avatar_style)} disabled={stylingAvatar}
                    onCheckedChange={enabled => {
                      setFormData(previous => ({
                        ...previous, avatar_style: { ...DEFAULT_BOT_AVATAR, ...previous.avatar_style, enabled },
                      }))
                    }} />
                </div>
                {AVATAR_CUSTOMIZATION_ENABLED && botAvatarEnabled(formData.avatar_style) &&
                  <BotAvatarEditor appearance={formData.avatar_style} styling={stylingAvatar} onStylingChange={setStylingAvatar}
                  draftKey={teacherbotId || avatarDraftKey}
                  onChange={avatar_style => setFormData(previous => ({ ...previous, avatar_style }))} />}

                <div>
                  <FieldLabel>{t('teacherbot.color_label')}</FieldLabel>
                  <div className="flex flex-wrap gap-2">
                    {COLORS.map((color) => {
                      const meta = colorMeta(color)
                      const isSelected = formData.color === color
                      return (
                        <button
                          key={color}
                          type="button"
                          title={meta.label}
                          aria-label={meta.label}
                          aria-pressed={isSelected}
                          onClick={() => setFormData({ ...formData, color })}
                          className={`flex h-9 w-9 items-center justify-center rounded-lg border transition duration-150 focus:outline-none focus:ring-2 focus:ring-slate-300 focus:ring-offset-2 ${
                            isSelected ? 'border-slate-900 shadow-sm' : 'border-slate-200 hover:-translate-y-0.5 hover:border-slate-400'
                          }`}
                          style={{ backgroundColor: meta.hex }}
                        >
                          {isSelected && <Check className="h-4 w-4 text-white" />}
                        </button>
                      )
                    })}
                  </div>
                </div>

                <div className="mt-4">
                  <FieldLabel>{tl("Icona")}</FieldLabel>
                  <TeacherbotIconPicker
                    value={formData.icon}
                    onChange={(icon) => setFormData({ ...formData, icon })}
                    swatchHex={selectedColor.hex}
                  />
                </div>
              </section>
              )}

              {activeTab === 'options' && (
              <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm md:p-5">
                <h3 className="text-base font-semibold text-slate-950">{t('teacherbot.options_section')}</h3>
                <p className="mb-3 mt-1 text-sm leading-5 text-slate-500">{t('teacherbot.options_hint')}</p>

                {!isStudentbot && (
                  <div className="mb-4 grid gap-2 sm:grid-cols-3">
                    {([
                      { key: 'chat', title: tl("Chat"), desc: tl("Conversazione libera con il tuo prompt, allegati e voce opzionale."), Icon: MessageSquare },
                      { key: 'escape_room', title: 'Escape room', desc: tl("Terminale a tappe al posto della chat libera."), Icon: DoorClosed },
                      { key: 'inquiry', title: 'Inquiry', desc: tl("Interrogatorio vocale di uno o più sospettati che sanno ma non vogliono svelare."), Icon: Search },
                    ] as const).map(({ key, title, desc, Icon }) => {
                      const active = mode === key
                      return (
                        <button
                          key={key}
                          type="button"
                          onClick={() => selectMode(key)}
                          aria-pressed={active}
                          className={`rounded-xl border p-3 text-left transition ${active ? 'border-slate-900 bg-slate-900 text-white shadow-sm' : 'border-slate-200 bg-white text-slate-700 hover:border-slate-400'}`}
                        >
                          <span className="flex items-center gap-2 text-sm font-semibold"><Icon className="h-4 w-4" />{title}</span>
                          <span className={`mt-1 block text-xs leading-4 ${active ? 'text-slate-300' : 'text-slate-500'}`}>{desc}</span>
                        </button>
                      )
                    })}
                  </div>
                )}

                {mode === 'chat' && (
                  <>
                    <ToggleRow
                      title={t('teacherbot.proactive')}
                      description={t('teacherbot.proactive_desc')}
                      checked={formData.is_proactive}
                      onChange={() => setFormData({ ...formData, is_proactive: !formData.is_proactive })}
                    />

                    {formData.is_proactive && (
                      <div className="pb-3">
                        <FieldLabel>{t('teacherbot.initial_message_label')}</FieldLabel>
                        <textarea
                          value={formData.proactive_message}
                          onChange={(e) => setFormData({ ...formData, proactive_message: e.target.value })}
                          className="min-h-[74px] w-full resize-y rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm leading-5 text-slate-800 outline-none transition focus:border-slate-400 focus:ring-2 focus:ring-slate-200"
                          placeholder={t('teacherbot.initial_message_placeholder')}
                        />
                      </div>
                    )}

                    <ToggleRow
                      title={t('teacherbot.live_voice')}
                      description={t('teacherbot.live_voice_desc')}
                      checked={formData.enable_live_voice}
                      onChange={() => setFormData({ ...formData, enable_live_voice: !formData.enable_live_voice })}
                    />
                  </>
                )}

                {(mode === 'inquiry' || (mode === 'chat' && formData.enable_live_voice)) && (
                  <BotLiveVoiceFields
                    value={formData.live_voice_settings ?? { voice: null, style: mode === 'inquiry' ? 'natural' : 'warm', pace: 'normal' }}
                    onChange={live_voice_settings => setFormData(previous => ({ ...previous, live_voice_settings }))}
                  />
                )}

                {mode === 'escape_room' && (
                  <div className="mb-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs leading-5 text-emerald-900">
                    <p className="font-semibold">{tl("Come configurarla nel system prompt")}</p>
                    <p className="mt-1">{tl("Indica il contesto didattico, il livello degli studenti e una frase come “Numero di indizi: 5” (default 5, massimo 10). Il sistema creerà fatti plausibili con un solo dato falsificato per tappa.")}</p>
                    <p className="mt-2 text-emerald-800/80">{tl("Messaggio iniziale e voce live non sono disponibili: l'escape room sostituisce la chat libera.")}</p>
                  </div>
                )}

                {mode === 'inquiry' && (
                  <div className="mb-3 rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-3 text-xs leading-5 text-indigo-900">
                    <p className="font-semibold">{tl("Interrogatorio investigativo")}</p>
                    <p className="mt-1">{tl("Personaggi, indizi, verità e domanda finale si configurano nella scheda")} <b>{tl("Caso investigativo")}</b>{tl(". La voce live è attiva automaticamente; system prompt, allegati e messaggio iniziale non servono. Le interviste svolte e le trascrizioni si consultano da quella scheda dopo il salvataggio.")}</p>
                  </div>
                )}

                {mode === 'chat' && <ToggleRow
                  title={tl("Editor di formule per gli studenti")}
                  description={tl("Aggiunge un simbolo Σ tra gli strumenti della chat: gli studenti compongono formule matematiche complesse (frazioni, sommatorie, integrali, matrici) e le inseriscono nel messaggio.")}
                  checked={formData.enable_math_editor}
                  onChange={() => setFormData({ ...formData, enable_math_editor: !formData.enable_math_editor })}
                />}

                {!isStudentbot && mode !== 'inquiry' && <ToggleRow
                  title={t('teacherbot.reporting')}
                  description={t('teacherbot.reporting_desc')}
                  checked={formData.enable_reporting}
                  onChange={() => setFormData({ ...formData, enable_reporting: !formData.enable_reporting })}
                />}

                {!isStudentbot && mode !== 'inquiry' && formData.enable_reporting && (
                  <div className="pb-3">
                    <FieldLabel>{t('teacherbot.report_prompt_label')}</FieldLabel>
                    <textarea
                      value={formData.report_prompt}
                      onChange={(e) => setFormData({ ...formData, report_prompt: e.target.value })}
                      className="min-h-[92px] w-full resize-y rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm leading-5 text-slate-800 outline-none transition focus:border-slate-400 focus:ring-2 focus:ring-slate-200"
                      placeholder={t('teacherbot.report_prompt_placeholder')}
                    />
                  </div>
                )}

              </section>
              )}

              {activeTab === 'inquiry' && mode === 'inquiry' && formData.inquiry_config && (
              <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm md:p-5">
                <h3 className="mb-3 text-base font-semibold text-slate-950">{tl("Caso investigativo")}</h3>
                <InquiryConfigEditor
                  value={formData.inquiry_config}
                  onChange={(next) => setFormData({ ...formData, inquiry_config: next })}
                  teacherbotId={isEditing ? teacherbotId : undefined}
                />
              </section>
              )}

              {activeTab === 'prompt' && (
              <section className="relative flex min-h-[420px] flex-col rounded-xl border border-slate-200 bg-white p-4 shadow-sm md:p-5">
                <div className="mb-3 flex items-start justify-between gap-4">
                  <div>
                    <h3 className="text-base font-semibold text-slate-950">
                      System Prompt <span className="text-red-500">*</span>
                    </h3>
                    <p className="mt-1 text-sm leading-5 text-slate-500">
                      {t('teacherbot.system_prompt_desc', 'Define the personality and behaviour of your assistant.')}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <span className="rounded-full border border-slate-200 bg-slate-50 px-2 py-1 text-xs font-semibold text-slate-500">
                      {formData.system_prompt.trim().length}
                    </span>
                    {!isStudentbot && (
                      <Button type="button" variant="outline" size="sm" onClick={() => setOptimizeOpen(true)} className="gap-1.5" title={tl("Ottimizza il prompt con l'AI")}>
                        <Wand2 className="h-4 w-4 text-indigo-600" />
                        {tl("Ottimizza")}
                      </Button>
                    )}
                  </div>
                </div>

                <p className="mb-2 flex items-center gap-1.5 text-xs text-indigo-600">
                  <Sparkles className="h-3.5 w-3.5 shrink-0" />
                  {t('teacherbot.system_prompt_tip')}
                </p>

                <textarea
                  ref={textareaRef}
                  value={formData.system_prompt}
                  onChange={(e) => setFormData({ ...formData, system_prompt: e.target.value })}
                  onMouseUp={handleMouseUpWithEvent}
                  className="min-h-[320px] flex-1 resize-y rounded-lg border border-slate-200 bg-white px-4 py-3 font-mono text-sm leading-6 text-slate-800 outline-none transition focus:border-slate-400 focus:ring-2 focus:ring-slate-200"
                  placeholder={`Esempio:
Sei un tutor esperto di matematica per studenti delle scuole superiori.

Il tuo obiettivo è:
- Aiutare gli studenti a comprendere i concetti matematici
- Fornire spiegazioni chiare e step-by-step
- Proporre esercizi di difficoltà crescente`}
                />

                {selection && !isStudentbot && (
                  <TeacherbotPromptOptimizer
                    selectedText={selection.text}
                    teacherbotName={formData.name}
                    teacherbotSynopsis={formData.synopsis}
                    position={selection.position}
                    onClose={() => setSelection(null)}
                    onApply={handleApplyOptimization}
                  />
                )}

                {!isStudentbot && (
                  <TeacherbotPromptOptimizeDialog
                    open={optimizeOpen}
                    onOpenChange={setOptimizeOpen}
                    systemPrompt={formData.system_prompt}
                    teacherbotName={formData.name}
                    teacherbotSynopsis={formData.synopsis}
                    hasKnowledgeBase={pendingKbFiles.length > 0 || (kbDocs?.length ?? 0) > 0}
                    onApply={(prompt) => setFormData({ ...formData, system_prompt: prompt })}
                  />
                )}
              </section>
              )}

              {activeTab === 'kb' && (
                <KnowledgeBaseSection
                  teacherbotId={teacherbotId}
                  pendingFiles={pendingKbFiles}
                  onPendingFilesChange={setPendingKbFiles}
                  variant={variant}
                />
              )}
            </div>
          </div>

          <aside className={`hidden w-[380px] flex-shrink-0 flex-col border-l border-slate-200 bg-slate-50/60 p-4 xl:w-[420px] ${mode === 'inquiry' ? '' : 'lg:flex'}`}>
            <TeacherbotLivePreview teacherbotId={teacherbotId} formData={formData} variant={variant} />
          </aside>
        </div>

        <div className="flex flex-shrink-0 flex-col-reverse gap-2 border-t border-slate-200 bg-white px-4 py-3 sm:flex-row sm:items-center sm:justify-end md:px-5">
          <Button type="button" variant="outline" onClick={onBack} className="w-full sm:w-auto">
            {t('common.cancel')}
          </Button>
          <Button
            type="submit"
            disabled={saveMutation.isPending || stylingAvatar}
            className="w-full sm:w-auto"
          >
            {saveMutation.isPending ? (
              <Loader2 className="h-4 w-4 mr-2 animate-spin" />
            ) : (
              <Save className="h-4 w-4 mr-2" />
            )}
            {isEditing ? t('teacherbot.save_changes') : (isStudentbot ? tl("Crea Studentbot") : t('teacherbot.create_btn'))}
          </Button>
        </div>
      </form>

      {isEditing && !isStudentbot && shareOpen && (
        <TeacherbotShareModal
          teacherbotId={teacherbotId!}
          teacherbotName={formData.name.trim() || 'Teacherbot'}
          onClose={() => setShareOpen(false)}
        />
      )}

      {isEditing && !isStudentbot && shareLinksOpen && (
        <TeacherbotShareLinksModal
          teacherbotId={teacherbotId!}
          teacherbotName={formData.name.trim() || 'Teacherbot'}
          onClose={() => setShareLinksOpen(false)}
        />
      )}
    </div>
  )
}
