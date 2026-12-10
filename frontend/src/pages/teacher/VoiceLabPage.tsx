import { SearchPill } from '@/design/primitives/SearchPill'
import { useBackgroundAudio } from '@/components/voice-lab/BackgroundAudio'
import { SectionHeading } from '@/design/primitives/SectionHeading'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Mic, Headphones, Music, Download, Loader2, Paperclip, Play, Plus, RefreshCw, Share2, Library, Trash2, Edit3, ImagePlus, Sparkles } from '@/components/icons'
import { Button, Dialog, DialogContent, DialogTitle, FrameFullscreenToggle, IconButton, Input, Select, Textarea, SegmentedControl } from '@/design'
import { SearchableSelect } from '@/components/ui/searchable-select'
import { useToast } from '@/components/ui/use-toast'
import { voiceLabApi, type LabItem } from '@/lib/voiceLab'
import { adminApi, jobsApi, type BackgroundJob } from '@/lib/api'
import { takeHandoff } from '@/lib/platformHandoff'
import { cancelJob, notifyJobsChanged, useTicker, waitForJob } from '@/lib/backgroundJobs'
import type { AudioLoader } from '@/lib/audioPlayback'
import { AudioCover } from '@/components/voice-lab/AudioCover'
import { MusicComposer } from '@/components/voice-lab/MusicComposer'
import { MusicLibrary } from '@/components/voice-lab/MusicLibrary'
import { RenameAudioDialog } from '@/components/voice-lab/RenameAudioDialog'
import { AudioShareDialog } from '@/components/voice-lab/AudioShareDialog'
import { MusicPlaylistPanel } from '@/components/voice-lab/MusicPlaylistPanel'
import { TrackPromptDialog, type TrackPrompt } from '@/components/voice-lab/TrackPromptDialog'
import { CloneVoiceDialog } from '@/components/voice-lab/CloneVoiceDialog'
import { VoiceCreator } from '@/components/voice-lab/VoiceCreator'
import { useVoiceLabQuote } from '@/components/voice-lab/useVoiceLabQuote'
import '@/components/voice-lab/voice-lab.css'
import { tl } from '@/i18n/tl'

type Workspace = 'voice' | 'music' | 'library'
const WORKSPACES = [{ id: 'voice', label: 'Voce', icon: Mic }, { id: 'music', label: 'Musica', icon: Music }] as const
const panel = 'ui-card min-w-0 rounded-[var(--card-radius)] p-5 text-[var(--text-primary)] sm:p-6'
const hint = 'text-sm leading-6 text-[var(--text-secondary)]'
const loadLabAudio: AudioLoader = async (track, signal) => (await voiceLabApi.content(track.id, signal)).data
const loadVoiceSample: AudioLoader = async track => track.id
const documentLimit = 20 * 1024 * 1024

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="block min-w-0 space-y-2"><span className="block text-sm font-semibold text-[var(--text-primary)]">{label}</span>{children}</label>
}

export default function VoiceLabPage() {
  const audioPlayer = useBackgroundAudio()
  const [params, setParams] = useSearchParams()
  const initialWorkspace = params.get('workspace')
  const [workspace, setWorkspace] = useState<Workspace>(initialWorkspace === 'music' || initialWorkspace === 'library' ? initialWorkspace : 'voice')
  const [musicOpened, setMusicOpened] = useState(initialWorkspace === 'music')
  const changeWorkspace = (next: Workspace) => {
    if (next === 'music') setMusicOpened(true)
    setWorkspace(next)
    setParams(current => { const updated = new URLSearchParams(current); updated.set('workspace', next); updated.delete('item'); return updated }, { replace: true })
  }
  const selectItem = (id: string) => {
    setParams(current => { const updated = new URLSearchParams(current); if (id) updated.set('item', id); else updated.delete('item'); return updated }, { replace: true })
  }
  const [source, setSource] = useState<'text' | 'recording'>('text')
  const [text, setText] = useState('')
  const [voiceTitle, setVoiceTitle] = useState('')
  const [musicHandoff, setMusicHandoff] = useState<{ prompt: string; title?: string }>()
  const coverInput = useRef<HTMLInputElement>(null)
  const documentInput = useRef<HTMLInputElement>(null)
  const [importedDocument, setImportedDocument] = useState('')
  const [documentError, setDocumentError] = useState('')
  const [voice, setVoice] = useState('')
  const [language, setLanguage] = useState('it')
  const [file, setFile] = useState<File | null>(null)
  const [creatingVoice, setCreatingVoice] = useState(false)
  const [cloningVoice, setCloningVoice] = useState(false)
  const [sharing, setSharing] = useState(false)
  const [renaming, setRenaming] = useState<LabItem | null>(null)
  const [trackPrompt, setTrackPrompt] = useState<TrackPrompt | null>(null)
  const [playlistCandidate, setPlaylistCandidate] = useState('')

  // Agentic hand-off from the support chat: the first descriptive field arrives filled (voice-over text or music prompt).
  useEffect(() => {
    const handoff = takeHandoff(['audio_lab'])
    if (!handoff) return
    if (handoff.hints.kind === 'voice') {
      changeWorkspace('voice'); setSource('text')
      setText((handoff.source || handoff.brief).slice(0, 5000))
      if (handoff.title) setVoiceTitle(handoff.title)
    } else {
      changeWorkspace('music')
      setMusicHandoff({ prompt: handoff.brief.slice(0, 4100), title: handoff.title?.slice(0, 200) })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const [librarySearch, setLibrarySearch] = useState('')
  const [job, setJob] = useState<BackgroundJob | null>(null)
  const leaving = useRef(new AbortController())
  const [previewName, setPreviewName] = useState('')
  const selectedId = params.get('item') || ''
  const qc = useQueryClient()
  const { toast } = useToast()
  const config = useQuery({ queryKey: ['voice-lab-config'], queryFn: async () => (await voiceLabApi.config()).data })
  const configured = !!config.data?.configured
  const voices = useQuery({ queryKey: ['voice-lab-voices'], queryFn: async () => (await voiceLabApi.voices()).data, enabled: configured, staleTime: 30000, retry: false })
  const models = useQuery({ queryKey: ['voice-lab-models'], queryFn: async () => (await voiceLabApi.models()).data, enabled: configured, staleTime: 300000, retry: false })
  const library = useQuery({ queryKey: ['voice-lab-items'], queryFn: async () => (await voiceLabApi.items()).data })
  const selected = useQuery({ queryKey: ['voice-lab-item', selectedId], enabled: !!selectedId, retry: false,
    queryFn: async () => {
      const item = (await voiceLabApi.item(selectedId)).data
      return item.kind === 'dubbing' && item.status === 'processing' ? (await voiceLabApi.refresh(selectedId)).data : item
    }, refetchInterval: query => query.state.data?.status === 'processing' ? 10000 : false })
  const refresh = () => {
    for (const key of ['voice-lab-items', 'voice-lab-voices', 'voice-lab-item', 'drive', 'audio-files', 'voice-lab-playlists', 'credit-balance']) void qc.invalidateQueries({ queryKey: [key] })
  }
  const fail = (error: unknown) => {
    if ((error as { name?: string })?.name === 'AbortError') return // left the page: the job keeps running in the background
    const detail = (error as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail
    toast({ variant: 'destructive', title: tl('Operazione non completata'), description: typeof detail === 'string' ? detail : tl('Controlla i dati e riprova.') })
  }
  const importDocument = useMutation({
    mutationFn: async (document: File) => {
      if (!/\.(pdf|docx|txt|md)$/i.test(document.name)) throw new Error(tl('Scegli un documento PDF, DOCX, TXT o Markdown.'))
      if (document.size > documentLimit) throw new Error(tl('Il documento supera 20 MB.'))
      const { data } = await adminApi.videoStudio.extractText(document)
      const extracted = (/\.pdf$/i.test(document.name) ? data.text.replace(/(^|\n\n)\[Pagina \d+\]\n/g, '$1') : data.text).trim()
      if (!extracted) throw new Error(tl('Nessun testo estratto dal file'))
      return extracted
    },
    onSuccess: (extracted, document) => {
      setText(current => [current.trimEnd(), extracted].filter(Boolean).join('\n\n'))
      setVoiceTitle(current => current.trim() ? current : document.name.replace(/\.[^.]+$/, '').slice(0, 200))
      setImportedDocument(document.name)
    },
    onError: error => {
      const detail = (error as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail
      setDocumentError(typeof detail === 'string' ? detail : (error as Error).message || tl('Impossibile leggere il documento.'))
    },
  })
  const done = (item: LabItem) => {
    selectItem(item.id); refresh()
    if (item.voice_id && item.kind === 'voice') setVoice(item.voice_id)
    toast({ title: item.kind === 'voice' ? tl('Voce pronta da usare') : tl('Audio salvato nella libreria e nei Files') })
    const coverError = (item.details as { cover_error?: string }).cover_error
    if (coverError) toast({ variant: 'destructive', title: tl('Copertina non creata'), description: coverError })
  }
  const tool = source === 'text' ? 'tts' : 'convert'
  const modelPool = (models.data || []).filter(m => tool === 'convert' ? m.conversion : m.tts)
  const compatibleModels = modelPool.filter(m => source === 'recording' || m.languages?.some(l => l.language_id === language))
  const activeModel = compatibleModels.find(m => m.model_id === config.data?.default_model) || compatibleModels[0]
  const languageNames = new Intl.DisplayNames(['it'], { type: 'language' })
  const languages = Array.from(new Set(modelPool.flatMap(m => (m.languages || []).map(l => l.language_id))))
    .map(code => ({ code, name: languageNames.of(code) || code }))
    .sort((a, b) => a.code === 'it' ? -1 : b.code === 'it' ? 1 : a.name.localeCompare(b.name, 'it'))
  const maxCharacters = Math.min(activeModel?.max_characters || 20000, 20000)
  const chosenVoice = voices.data?.find(v => v.voice_id === voice)
  const scriptTooLong = text.length > maxCharacters
  const quote = useVoiceLabQuote({ tool, text: text.trim(), dialogue: [], model: activeModel?.model_id || '', seconds: 1,
    file: tool === 'convert' ? file : null, previewText: '', enabled: configured && workspace === 'voice' && (source === 'recording' || !scriptTooLong) })
  // Wait for a background job and hand back the item it produced.
  const follow = async (jobId: string): Promise<LabItem> => {
    const finished = await waitForJob(jobId, setJob, { signal: leaving.current.signal, intervalMs: 1500 })
    setJob(null); notifyJobsChanged()
    const item = finished.result?.item as LabItem | undefined
    if (finished.status === 'succeeded' && item) { void jobsApi.markSeen([finished.id]); return item }
    throw { response: { data: { detail: finished.status === 'cancelled' ? tl('Generazione annullata.') : finished.error || tl('La generazione non è stata completata.') } } }
  }
  useEffect(() => {
    const controller = leaving.current = new AbortController()
    void (async () => {
      try {
        const jobs = (await jobsApi.list()).data.filter(j => j.kind.startsWith('audio_lab_') && j.kind !== 'audio_lab_music')
        if (controller.signal.aborted) return
        const running = jobs.find(j => j.status === 'running' && j.live)
        if (running) { setJob(running); done(await follow(running.id)); return }
        const finished = jobs.find(j => j.status === 'succeeded' && !j.seen_at && j.result?.item)
        if (finished) { void jobsApi.markSeen([finished.id]); done(finished.result!.item as LabItem) }
      } catch (error) { if (!controller.signal.aborted) fail(error) }
    })()
    return () => controller.abort()
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const generate = useMutation({ mutationFn: async () => follow((await voiceLabApi.generate({
    action: tool, title: voiceTitle.trim() || tl('Nuovo audio'), text: source === 'text' ? text.trim() : '',
    voice_id: voice, model_id: activeModel?.model_id, language, output_format: 'mp3_44100_128', speed: 1, stability: 0.5, similarity: 0.75,
  }, source === 'recording' ? file : null)).data.job_id), onSuccess: done, onError: fail })
  const coverDone = (item: LabItem) => { qc.setQueryData(['voice-lab-item', item.id], item); audioPlayer.setCover(item.id, item.cover_url ?? null); void qc.invalidateQueries({ queryKey: ['audio-files'] }); refresh() }
  const makeCover = useMutation({ mutationFn: async (id: string) => (await voiceLabApi.generateCover(id)).data, onSuccess: coverDone, onError: fail })
  const uploadCover = useMutation({ mutationFn: async ({ id, file }: { id: string; file: File }) => (await voiceLabApi.uploadCover(id, file)).data, onSuccess: coverDone, onError: fail })
  const removeCover = useMutation({ mutationFn: async (id: string) => (await voiceLabApi.deleteCover(id)).data, onSuccess: coverDone, onError: fail })
  const savePreview = useMutation({ mutationFn: async () => (await voiceLabApi.saveVoice(selectedId, previewName.trim())).data, onSuccess: done, onError: fail })
  const deleteVoice = useMutation({ mutationFn: (id: string) => voiceLabApi.deleteVoice(id), onSuccess: () => { setVoice(''); refresh() }, onError: fail })
  const generating = generate.isPending || !!job
  const coverBusy = makeCover.isPending || uploadCover.isPending || removeCover.isPending
  const busy = generating || savePreview.isPending || importDocument.isPending
  const ready = configured && !busy && !!quote.data && !quote.loading && !quote.error && !!chosenVoice && !!activeModel
    && (source === 'text' ? !!text.trim() && !scriptTooLong : !!file && file.size <= 50 * 1024 * 1024)
  const playItem = (item: LabItem) => audioPlayer.playTracks([{ id: item.id, item_id: item.id, lyrics: item.details.lyrics, title: item.title, artist_name: item.artist_name, mime_type: item.mime_type, cover_url: item.cover_url }], loadLabAudio)

  async function download(item: LabItem) {
    try {
      const { data } = await voiceLabApi.content(item.id)
      const url = URL.createObjectURL(data), link = document.createElement('a')
      const ext = item.mime_type?.includes('json') ? 'json' : item.mime_type?.includes('wav') ? 'wav' : item.mime_type?.includes('ogg') ? 'ogg' : 'mp3'
      link.href = url; link.download = `${item.title}.${ext}`; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (error) { fail(error) }
  }

  return <div className="mx-auto w-full max-w-[1440px] space-y-5 px-4 py-4 sm:px-6 sm:py-5">
    <header className="voice-lab-header flex flex-wrap items-center justify-between gap-3">
      <SectionHeading compact section="/teacher/audio-lab" className="text-xl font-semibold text-[var(--text-primary)]">Audio Lab</SectionHeading>
      <SegmentedControl<typeof WORKSPACES[number]['id']>
        label={tl('Strumenti Audio Lab')}
        value={workspace as typeof WORKSPACES[number]['id']}
        onChange={changeWorkspace}
        options={WORKSPACES.map(tab => ({ value: tab.id, label: tl(tab.label), icon: <tab.icon className="h-4 w-4" />, disabled: busy }))}
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button density="compact" tone="neutral" surface="outline" aria-pressed={workspace === 'library'} disabled={busy} onClick={() => changeWorkspace(workspace === 'library' ? 'voice' : 'library')}><Library className="h-4 w-4" />{tl('La mia libreria')}</Button>
        <FrameFullscreenToggle compact />
      </div>
    </header>
    {config.data && !configured && workspace === 'voice' && <p role="status" className={`${panel} ${hint}`}>{tl('La generazione audio non è ancora attiva. Chiedi all’amministratore di configurare ElevenLabs. La tua libreria e le playlist restano disponibili.')}</p>}
    {config.isError && workspace === 'voice' && <p role="alert" className={hint}>{tl('Impossibile verificare la connessione.')} <Button surface="ghost" onClick={() => void config.refetch()}>{tl('Riprova')}</Button></p>}
    {workspace === 'voice' && (voices.isError || models.isError) && <p role="alert" className={hint}>{tl('Impossibile caricare le voci.')} <Button surface="ghost" onClick={() => { void voices.refetch(); void models.refetch() }}>{tl('Riprova')}</Button></p>}
    {workspace === 'voice' && <div className="mx-auto w-full max-w-[880px] space-y-4 sm:pt-3">
      <section className={`${panel} space-y-5 sm:!p-8`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="space-y-1">
              <h2 className="text-2xl font-semibold">{tl(source === 'text' ? 'Da testo a voce' : 'Cambia la voce di una registrazione')}</h2>
              <p className={hint}>{tl(source === 'text' ? 'Scrivi, incolla o importa un documento. Scegli la lingua e la voce che lo leggerà.' : 'Carica un audio e scegli la nuova voce.')}</p>
            </div>
            <SegmentedControl<'text' | 'recording'>
              label={tl('Tipo di input')}
              value={source}
              onChange={setSource}
              options={[
                { value: 'text', label: tl('Da testo'), disabled: busy },
                { value: 'recording', label: tl('Da registrazione'), disabled: busy },
              ]}
            />
          </div>
          <fieldset disabled={busy} className="min-w-0 space-y-4">
            <Field label={tl('Titolo (facoltativo)')}><Input maxLength={200} value={voiceTitle} onChange={e => setVoiceTitle(e.target.value)} placeholder={tl('Nuovo audio')} /></Field>
            {source === 'text' ? <div className="space-y-2">
              <Field label={tl('Testo da leggere')}>
                <Textarea className="voice-lab-script" rows={5} maxLength={maxCharacters} value={text} onChange={e => { setText(e.target.value); if (!e.target.value) setImportedDocument('') }} placeholder={tl('Scrivi o incolla il testo da trasformare in audio…')} />
              </Field>
              <div className="flex flex-wrap items-center gap-2">
                <input ref={documentInput} type="file" accept=".pdf,.docx,.txt,.md" className="hidden" onChange={e => {
                  const document = e.target.files?.[0]
                  e.target.value = ''
                  if (document) { setDocumentError(''); importDocument.mutate(document) }
                }} />
                <Button density="compact" tone="neutral" surface="outline" onClick={() => documentInput.current?.click()}>
                  {importDocument.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Paperclip className="h-4 w-4" />}
                  {tl(importDocument.isPending ? 'Importo il documento…' : 'Allega documento')}
                </Button>
                <span role={importedDocument ? 'status' : undefined} className="min-w-0 break-all text-xs text-[var(--text-secondary)]">
                  {importedDocument ? tl('Testo importato da {0}', importedDocument) : tl('PDF, DOCX, TXT, Markdown · fino a 20 MB')}
                </span>
                <span className="ml-auto text-xs text-[var(--text-secondary)]">{text.length.toLocaleString('it-IT')} / {maxCharacters.toLocaleString('it-IT')}</span>
              </div>
              {documentError && <p role="alert" className="text-sm text-[var(--brand-red-text)]">{documentError}</p>}
              {scriptTooLong && <p role="alert" className="text-sm text-[var(--brand-red-text)]">{tl('Accorcia il testo a {0} caratteri o dividilo in più audio.', maxCharacters.toLocaleString('it-IT'))}</p>}
            </div> : <Field label={tl('Registrazione audio')}><Input type="file" accept="audio/*,.mp3,.wav,.m4a,.flac" onChange={e => setFile(e.target.files?.[0] || null)} className="h-auto min-h-12 py-3" />
              <span className="block text-xs text-[var(--text-secondary)]">{tl('Fino a 50 MB. Cambia la voce mantenendo lingua ed espressione originali.')}</span>
              {file && file.size > 50 * 1024 * 1024 && <span role="alert" className="block text-sm text-[var(--brand-red-text)]">{tl('Il file supera 50 MB. Scegli una registrazione più breve.')}</span>}
            </Field>}
            <div className={`grid items-start gap-3 ${source === 'text' ? 'sm:grid-cols-[minmax(0,0.7fr)_minmax(0,1fr)]' : ''}`}>
              {source === 'text' && <Field label={tl('Lingua dell’audio')}><Select aria-label={tl('Lingua dell’audio')} value={language} disabled={!configured || !languages.length} onChange={e => setLanguage(e.target.value)}>
                {!languages.some(l => l.code === language) && <option value={language}>{languageNames.of(language)}</option>}
                {languages.map(({ code, name }) => <option key={code} value={code}>{name}</option>)}
              </Select></Field>}
              <div className="min-w-0 space-y-2"><Field label={tl('Voce')}><SearchableSelect value={voice} onChange={setVoice} label={tl(voices.isLoading ? 'Caricamento voci…' : 'Scegli una voce')}
                options={(voices.data || []).map(v => ({ value: v.voice_id, label: v.name, description: v.owned ? tl('Creata da te') : v.description || v.category, searchText: v.voice_id }))} disabled={!configured || busy} /></Field>
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <Button density="compact" tone="neutral" surface="ghost" disabled={!configured} onClick={() => setCreatingVoice(true)}><Plus className="h-3.5 w-3.5" />{tl('Crea una voce')}</Button>
                  {chosenVoice?.preview_url?.startsWith('https://') && <Button density="compact" tone="neutral" surface="ghost" onClick={() => audioPlayer.playTracks([{ id: chosenVoice.preview_url!, title: chosenVoice.name }], loadVoiceSample)}><Headphones className="h-3.5 w-3.5" />{tl('Ascolta')}</Button>}
                </div>
              </div>
            </div>
            {source === 'text' && models.isSuccess && !activeModel && <p role="alert" className={hint}>{tl('Questa lingua non è disponibile. Scegli una lingua dal menu.')}</p>}
          </fieldset>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <QuoteDisplay quote={quote} />
            <Button tone="accent" surface="solid" className="ml-auto" disabled={!ready} onClick={() => generate.mutate()}>
              {generating ? <Loader2 className="h-4 w-4 animate-spin" /> : <Mic className="h-4 w-4" />}
              {tl(generating ? 'Generazione in corso…' : 'Crea audio')}
            </Button>
          </div>
          {generating && <GenerationProgress job={job} />}
      </section>
      <section className="ds-well flex flex-wrap items-center justify-between gap-4 !rounded-[var(--card-radius)]">
        <div className="flex min-w-0 items-center gap-3">
          <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-[var(--ds-well-tile)]" aria-hidden="true"><Mic className="h-5 w-5" /></span>
          <div>
            <h2 className="font-semibold">{tl('Clonazione vocale')}</h2>
            <p className={hint}>{tl('Registra la tua voce per ritrovarla tra le voci selezionabili.')}</p>
          </div>
        </div>
        <Button tone="neutral" surface="outline" disabled={!configured || busy} onClick={() => setCloningVoice(true)}>{tl('Clona la tua voce')}</Button>
      </section>
    </div>}
    {workspace === 'library' && <section className={`${panel} mx-auto max-w-[1120px] space-y-4`}>
          <div><h2 className="text-xl font-semibold">{tl('La mia libreria')}</h2><p className={`mt-1 ${hint}`}>{tl('Ritrova le tue voci e gli audio salvati.')}</p></div>
          <SearchPill aria-label={tl('Cerca nella libreria')} placeholder={tl('Cerca un audio o una voce…')} value={librarySearch} onValueChange={setLibrarySearch} />
          {library.isLoading && <p role="status">{tl('Carico la libreria…')}</p>}
          {library.isError && <p role="alert">{tl('Impossibile caricare la libreria.')} <Button surface="ghost" onClick={() => void library.refetch()}>{tl('Riprova')}</Button></p>}
          <div className="grid gap-3 sm:grid-cols-2">{(library.data || []).filter(item => item.title.toLowerCase().includes(librarySearch.toLowerCase())).map(item => <article key={item.id} className="voice-lab-options space-y-3 rounded-[var(--control-radius)] p-4">
            {item.kind === 'audio' && <AudioCover url={item.cover_url} className="w-full rounded-xl" iconClassName="h-8 w-8" />}
            <h3 className="font-semibold">{item.title}</h3>{item.artist_name && <p className="text-xs text-[var(--text-secondary)]">{item.artist_name}</p>}<p className="text-xs text-[var(--text-muted)]">{tl(item.kind === 'voice' ? 'Voce personalizzata' : item.service === 'music' ? 'Musica' : item.kind === 'preview' ? 'Anteprima voce' : item.kind === 'transcript' ? 'Trascrizione' : 'Audio')} · {new Date(item.created_at).toLocaleDateString('it-IT')}</p>
            <div className="flex flex-wrap gap-2"><Button density="compact" tone="neutral" surface="outline" onClick={() => {
              if (item.service === 'music') { changeWorkspace('music'); playItem(item) } else selectItem(item.id)
            }}>{tl(item.kind === 'voice' ? 'Apri voce' : item.service === 'music' ? 'Apri e ascolta' : item.kind === 'transcript' ? 'Apri trascrizione' : 'Apri audio')}</Button>
              {item.kind === 'voice' && <IconButton aria-label={tl('Elimina voce {0}', item.title)} tone="danger" surface="ghost" disabled={deleteVoice.isPending} onClick={() => { if (window.confirm(tl('Eliminare definitivamente la voce {0}?', item.title))) deleteVoice.mutate(item.id) }}><Trash2 className="h-4 w-4" /></IconButton>}</div>
          </article>)}</div>
          {!library.isLoading && !library.isError && !(library.data || []).filter(item => item.title.toLowerCase().includes(librarySearch.toLowerCase())).length && <p className={hint}>{tl(librarySearch ? 'Nessun risultato per questa ricerca.' : 'I tuoi primi audio compariranno qui.')}</p>}
    </section>}
    {musicOpened && <div hidden={workspace !== 'music'} className="voice-lab-music">
      <div className="voice-lab-music-layout grid items-start gap-5">
        <div className="min-w-0 space-y-5">
          <section className={`${panel} space-y-5`}>
            <h2 className="text-2xl font-semibold">{tl('Crea musica')}</h2>
            <MusicComposer key={musicHandoff ? 'handoff' : 'music'} initialPrompt={musicHandoff?.prompt} initialTitle={musicHandoff?.title} onPlay={playItem} />
          </section>
          <MusicLibrary items={library.data || []} loading={library.isLoading} error={library.isError} retry={() => void library.refetch()}
            onPlay={playItem} onAdd={item => setPlaylistCandidate(item.details.drive_item_id || item.id)}
            onPrompt={item => setTrackPrompt({ title: item.title, itemId: item.id, text: item.details.text })}
            onCover={id => makeCover.mutate(id)} coverBusy={coverBusy} coveringId={makeCover.isPending ? makeCover.variables : undefined} configured={configured} coverCredits={config.data?.cover_credits || 0} />
        </div>
        <MusicPlaylistPanel items={library.data || []} candidate={playlistCandidate} onCandidateAdded={() => setPlaylistCandidate('')} onPrompt={setTrackPrompt} />
      </div>
    </div>}
    <Dialog open={workspace !== 'music' && !!selectedId && !sharing && !renaming} onOpenChange={open => { if (!open) selectItem('') }}>
      <DialogContent size="md" aria-describedby={undefined} className="max-h-[85dvh] overflow-y-auto">
        <div className="flex items-start gap-2 pr-9">
          <DialogTitle className="min-w-0 flex-1 break-words">{selected.data?.title || tl('Risultato Audio Lab')}</DialogTitle>
          <IconButton tone="neutral" surface="ghost" aria-label={tl('Aggiorna risultato')} onClick={() => void selected.refetch()}><RefreshCw className={`h-4 w-4 ${selected.isFetching ? 'animate-spin' : ''}`} /></IconButton>
          {selected.data?.kind === 'audio' && <IconButton tone="neutral" surface="ghost" aria-label={tl('Rinomina brano')} onClick={() => setRenaming(selected.data!)}><Edit3 className="h-4 w-4" /></IconButton>}
        </div>
        {selected.isLoading && <Loader2 aria-label={tl('Caricamento audio')} className="h-5 w-5 animate-spin" />}
        {selected.isError && <p role="alert" className={hint}>{tl('Audio non disponibile. Prova ad aprirlo dalla libreria.')}</p>}
        {selected.data ? <>
          {selected.data.kind === 'audio' && <div className="space-y-2">
            <AudioCover url={selected.data.cover_url} className="mx-auto w-full max-w-[160px] rounded-2xl" />
            {selected.data.mime_type?.startsWith('audio/') && <details className="text-sm"><summary className="cursor-pointer text-[var(--text-secondary)]">{tl('Copertina')}</summary><div className="mt-2 flex flex-wrap gap-2">
              <Button density="compact" tone="neutral" surface="outline" disabled={coverBusy || !configured} onClick={() => makeCover.mutate(selected.data!.id)}>{makeCover.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}{tl(selected.data.cover_url ? 'Nuova copertina IA' : 'Crea copertina con IA')}</Button>
              {config.data && <span className="self-center text-xs text-[var(--text-secondary)]">{tl('circa {0} crediti', config.data.cover_credits.toLocaleString('it-IT', { maximumFractionDigits: 2 }))}</span>}
              <Button density="compact" tone="neutral" surface="outline" disabled={coverBusy} onClick={() => coverInput.current?.click()}><ImagePlus className="h-4 w-4" />{tl('Carica immagine')}</Button>
              {selected.data.cover_url && <IconButton aria-label={tl('Rimuovi copertina')} tone="danger" surface="ghost" disabled={coverBusy} onClick={() => removeCover.mutate(selected.data!.id)}><Trash2 className="h-4 w-4" /></IconButton>}
            </div></details>}
            <input ref={coverInput} type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={e => { const f = e.target.files?.[0]; if (f && selected.data) uploadCover.mutate({ id: selected.data.id, file: f }); e.target.value = '' }} />
          </div>}
          {selected.data.artist_name && <p className="text-sm text-[var(--text-secondary)]">{selected.data.artist_name}</p>}
          {selected.data.status === 'processing' && <p role="status" className={hint}>{tl('Audio in lavorazione. Lo ritroverai nella libreria.')}</p>}
          {selected.data.status === 'failed' && <p role="alert" className={hint}>{tl('La generazione non è stata completata.')}</p>}
          {selected.data.mime_type?.startsWith('audio/') && <Button tone="neutral" surface="solid" className="w-fit" aria-label={tl('Riproduci {0}', selected.data.title)} onClick={() => {
            selectItem('')
            playItem(selected.data!)
          }}><Play className="h-4 w-4" />{tl('Ascolta')}</Button>}
          {selected.data.kind === 'voice' && <><p className={hint}>{tl(selected.data.details.requires_verification ? 'La voce richiede la verifica nel tuo account ElevenLabs prima dell’uso.' : 'La tua voce è pronta. Selezionala per leggere il testo.')}</p><Button tone="neutral" surface="outline" disabled={!!selected.data.details.requires_verification} onClick={() => { setVoice(selected.data!.voice_id || ''); setSource('text'); changeWorkspace('voice') }}>{tl('Usa questa voce')}</Button></>}
          {selected.data.kind === 'preview' && !selected.data.details.saved_voice_id && <><Field label={tl('Nome della voce')}><Input value={previewName} maxLength={100} onChange={e => setPreviewName(e.target.value)} placeholder={tl('La mia voce narrante')} /></Field><Button disabled={busy || !previewName.trim()} onClick={() => savePreview.mutate()}>{tl('Salva questa voce')}</Button></>}
          {selected.data.details.transcript?.text && <p className="max-h-72 overflow-auto whitespace-pre-wrap text-sm">{selected.data.details.transcript.text}</p>}
          <details className="text-sm"><summary className="cursor-pointer font-medium text-[var(--text-secondary)]">{tl('Altro')}</summary><div className="mt-3 flex flex-col gap-2">
            {selected.data.content_url && <Button tone="neutral" surface="outline" fullWidth onClick={() => void download(selected.data!)}><Download className="h-4 w-4" />{tl('Scarica')}</Button>}
            {selected.data.mime_type?.startsWith('audio/') && <Button tone="neutral" surface="outline" fullWidth onClick={() => { setPlaylistCandidate(selected.data.details.drive_item_id || selectedId); changeWorkspace('music') }}><Plus className="h-4 w-4" />{tl('Aggiungi a una playlist')}</Button>}
            {selected.data.details.drive_item_id && <Button tone="neutral" surface="outline" fullWidth onClick={() => setSharing(true)}><Share2 className="h-4 w-4" />{tl('Condividi con una sessione')}</Button>}
          </div>
          {selected.data.details.credits !== undefined && <p className="text-xs text-[var(--text-muted)]">{tl('Consumo: {0} crediti', selected.data.details.credits.toLocaleString('it-IT', { maximumFractionDigits: 2 }))}</p>}</details>
        </> : null}
      </DialogContent>
    </Dialog>
    <TrackPromptDialog track={trackPrompt} onClose={() => setTrackPrompt(null)} />
    <RenameAudioDialog item={renaming} onClose={() => setRenaming(null)} />
    {cloningVoice && <CloneVoiceDialog configured={configured} onClose={() => setCloningVoice(false)} onCreated={item => { done(item); setCloningVoice(false) }} />}
    <VoiceCreator open={creatingVoice} configured={configured} onClose={() => setCreatingVoice(false)} onCreated={item => { done(item); setCreatingVoice(false) }} />
    {sharing && selected.data?.details.drive_item_id && <AudioShareDialog itemId={selected.data.details.drive_item_id} title={selected.data.title} onClose={() => setSharing(false)} />}
  </div>
}

function QuoteDisplay({ quote }: { quote: ReturnType<typeof useVoiceLabQuote> }) {
  if (!quote.loading && !quote.error && !quote.data) return null
  return <div aria-live="polite" className="text-sm text-[var(--text-secondary)]">{quote.loading ? tl('Calcolo dei crediti…') : quote.error ? <span role="alert">{quote.error}</span> : quote.data
    ? tl('Costo stimato: {0} crediti', quote.data.credits.toLocaleString('it-IT', { maximumFractionDigits: 2 })) : tl('Completa i dati per calcolare i crediti.')}</div>
}

/** Live feedback while a generation runs in the background (the navbar indicator shows the same job). */
function GenerationProgress({ job }: { job: BackgroundJob | null }) {
  const [started] = useState(() => Date.now())
  useTicker(true)
  const elapsed = Math.max(0, Math.round((Date.now() - (job ? new Date(job.created_at).getTime() : started)) / 1000))
  const progress = Math.min(0.97, Math.max(0.04, job?.progress_display ?? job?.progress ?? 0.04))
  return <div role="status" className="space-y-3 rounded-[var(--control-radius)] p-4 voice-lab-options">
    <div className="flex items-center gap-2 text-sm font-semibold"><Loader2 className="h-4 w-4 animate-spin" />{job?.progress_label || tl('Preparo la generazione…')}</div>
    <div className="h-1.5 overflow-hidden rounded-full bg-[color-mix(in_srgb,var(--text-primary)_10%,transparent)]" aria-hidden="true">
      <div className="h-full rounded-full bg-[var(--text-secondary)] transition-[width] duration-700" style={{ width: `${Math.round(progress * 100)}%` }} />
    </div>
    <p className={`${hint} text-xs`}>{tl('{0} s · Puoi cambiare pagina: la generazione continua in background e la trovi nell’indicatore in alto.', elapsed)}</p>
    {job && <Button tone="neutral" surface="ghost" density="compact" onClick={() => void cancelJob(job.id)}>{tl('Annulla')}</Button>}
  </div>
}
