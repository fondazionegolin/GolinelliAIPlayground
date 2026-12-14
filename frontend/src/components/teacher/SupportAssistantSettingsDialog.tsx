import { useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import {
  Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
  SectionIllustration, SegmentedControl, Select, Tabs, TabsContent, TabsList, TabsTrigger, Textarea,
} from '@/design'
import { Bot, Image as ImageIcon, Loader2, RotateCcw } from '@/components/icons'
import { BotAvatarEditor } from '@/components/teacherbots/BotAvatarEditor'
import { BotLiveVoiceFields } from '@/components/teacherbots/BotLiveVoiceFields'
import { teacherApi, type SupportChatSettings } from '@/lib/api'
import { voiceLabApi } from '@/lib/voiceLab'
import { AVATAR_CUSTOMIZATION_ENABLED } from '@/lib/botAvatar'
import { RESPONSE_LENGTH_OPTIONS, type ResponseLength } from '@/lib/responseLength'
import { tl } from '@/i18n/tl'

export type SupportAssistantTab = 'avatar' | 'voice' | 'prompt'

interface DialogProps {
  openTab: SupportAssistantTab | null
  settings: SupportChatSettings | undefined
  loadFailed: boolean
  onRetry: () => void
  onClose: () => void
  onSaved: (settings: SupportChatSettings) => void
  responseLength: ResponseLength
  onResponseLengthChange: (value: ResponseLength) => void
}

export function SupportAssistantSettingsDialog({ openTab, settings, loadFailed, onRetry, onClose, ...form }: DialogProps) {
  return <Dialog open={openTab !== null} onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent size="lg" className="flex max-h-[88dvh] flex-col overflow-hidden gap-4 p-4 sm:p-6">
      <DialogHeader className="pr-10">
        <DialogTitle>{tl('Personalizza il tuo assistente')}</DialogTitle>
        <DialogDescription>{AVATAR_CUSTOMIZATION_ENABLED
          ? tl('Avatar, voce e istruzioni del tuo Supporto Docente.')
          : tl('Voce e istruzioni del tuo Supporto Docente.')}</DialogDescription>
      </DialogHeader>
      {openTab && settings && <SupportAssistantSettingsForm initialTab={openTab} settings={settings} onClose={onClose} {...form} />}
      {!settings && (loadFailed ? (
        <div className="space-y-3">
          <p role="alert" className="text-sm text-[var(--text-secondary)]">{tl('Impossibile caricare le impostazioni.')}</p>
          <Button type="button" density="compact" tone="neutral" surface="outline" onClick={onRetry}>{tl('Riprova')}</Button>
        </div>
      ) : <p role="status" className="flex items-center gap-2 text-sm text-[var(--text-secondary)]">
        <Loader2 className="h-4 w-4 animate-spin" />{tl('Carico le impostazioni…')}
      </p>)}
    </DialogContent>
  </Dialog>
}

function SupportAssistantSettingsForm({ initialTab, settings, onSaved, onClose, responseLength, onResponseLengthChange }:
  Pick<DialogProps, 'onSaved' | 'onClose' | 'responseLength' | 'onResponseLengthChange'> & {
    initialTab: SupportAssistantTab
    settings: SupportChatSettings
  }) {
  const [draft, setDraft] = useState(settings)
  const [styling, setStyling] = useState(false)
  const prompt = draft.custom_prompt ?? draft.default_prompt
  const save = useMutation({
    mutationFn: async () => {
      const { default_prompt, ...payload } = draft
      return (await teacherApi.updateSupportChatSettings({
        ...payload,
        custom_prompt: !prompt.trim() || prompt.trim() === default_prompt.trim() ? null : prompt,
      })).data
    },
    onSuccess: onSaved,
  })

  return <>
    <Tabs defaultValue={initialTab === 'avatar' && !AVATAR_CUSTOMIZATION_ENABLED ? 'prompt' : initialTab} className="min-h-0 overflow-y-auto">
      <TabsList aria-label={tl('Impostazioni assistente')}>
        {AVATAR_CUSTOMIZATION_ENABLED && <TabsTrigger value="avatar">{tl('Avatar')}</TabsTrigger>}
        <TabsTrigger value="voice">{tl('Voce')}</TabsTrigger>
        <TabsTrigger value="prompt">{tl('System prompt')}</TabsTrigger>
      </TabsList>
      {AVATAR_CUSTOMIZATION_ENABLED && <TabsContent value="avatar" className="space-y-4">
        <SegmentedControl label={tl('Aspetto in chat')} density="compact"
          value={draft.avatar_enabled ? 'avatar' : 'illustration'}
          onChange={value => setDraft(previous => ({ ...previous, avatar_enabled: value === 'avatar' }))}
          options={[
            { value: 'illustration', label: tl('Illustrazione'), icon: <ImageIcon /> },
            { value: 'avatar', label: tl('Mascotte 3D'), icon: <Bot /> },
          ]}
        />
        {draft.avatar_enabled ? (
          <BotAvatarEditor compact appearance={draft.avatar_style} styling={styling} onStylingChange={setStyling}
            draftKey="teacher-support-assistant" onChange={avatar_style => setDraft(previous => ({ ...previous, avatar_style }))} />
        ) : <div className="flex min-h-32 items-center gap-3 rounded-[var(--card-radius)] bg-[var(--ds-well)] px-4">
          <SectionIllustration section="/teacher" />
          <p className="text-sm text-[var(--text-secondary)]">{tl('La barra della chat mostra l’illustrazione del Supporto Docente.')}</p>
        </div>}
      </TabsContent>}
      <TabsContent value="voice" className="space-y-4">
        <SegmentedControl label={tl('Motore vocale')} density="compact" value={draft.voice_engine}
          onChange={voice_engine => setDraft(previous => ({ ...previous, voice_engine: voice_engine as SupportChatSettings['voice_engine'] }))}
          options={[
            { value: 'openai', label: tl('Voce live'), title: tl('Risposta vocale diretta, la più rapida') },
            { value: 'elevenlabs', label: tl('ElevenLabs · labiale'), title: tl('Voce ElevenLabs con la bocca della mascotte sincronizzata') },
          ]} />
        <label className="block space-y-1 text-sm">
          <span>{tl('Interattività')}</span>
          <Select value={draft.interaction} onChange={event => setDraft(previous => ({ ...previous, interaction: event.target.value as SupportChatSettings['interaction'] }))}>
            <option value="concise">{tl('Essenziale')}</option><option value="balanced">{tl('Equilibrata')}</option><option value="proactive">{tl('Propositiva')}</option>
          </Select>
        </label>
        <BotLiveVoiceFields showVoice={draft.voice_engine === 'openai'} value={draft.live_voice_settings} onChange={live_voice_settings => setDraft(previous => ({ ...previous, live_voice_settings }))} />
        {draft.voice_engine === 'elevenlabs' && <>
          <ElevenVoiceField value={draft.eleven_voice_id} onChange={eleven_voice_id => setDraft(previous => ({ ...previous, eleven_voice_id }))} />
          {(['eleven_stability', 'eleven_similarity'] as const).map(field => <label key={field} className="block space-y-1 text-sm">
            <span>{tl(field === 'eleven_stability' ? 'Stabilità (meno stabile = più espressiva)' : 'Somiglianza alla voce originale')} · {Math.round(draft[field] * 100)}%</span>
            <input className="w-full" type="range" min="0" max="1" step="0.05" value={draft[field]} onChange={event => setDraft(previous => ({ ...previous, [field]: Number(event.target.value) }))} />
          </label>)}
        </>}
      </TabsContent>
      <TabsContent value="prompt" className="space-y-4">
        <div className="space-y-2">
          <label htmlFor="support-assistant-prompt" className="text-sm font-semibold">{tl('Istruzioni dell’assistente')}</label>
          <Textarea id="support-assistant-prompt" rows={10} value={prompt} spellCheck={false}
            className="font-mono text-sm" onChange={event => {
              const custom_prompt = event.target.value
              setDraft(previous => ({ ...previous, custom_prompt }))
            }} />
          <Button type="button" density="compact" tone="neutral" surface="ghost"
            onClick={() => setDraft(previous => ({ ...previous, custom_prompt: null }))}>
            <RotateCcw />{tl('Ripristina prompt predefinito')}
          </Button>
        </div>
        <SegmentedControl label={tl('Lunghezza delle risposte')} density="compact" value={responseLength}
          onChange={onResponseLengthChange} options={RESPONSE_LENGTH_OPTIONS.map(option => ({
            value: option.id, label: option.label, title: option.description,
          }))} />
      </TabsContent>
    </Tabs>
    {save.isError && <p role="alert" className="text-sm text-[var(--brand-red-text)]">{tl('Impossibile salvare le impostazioni.')}</p>}
    <DialogFooter>
      <Button type="button" tone="neutral" surface="outline" onClick={onClose} disabled={save.isPending}>{tl('Annulla')}</Button>
      <Button type="button" tone="accent" surface="solid" disabled={styling || save.isPending} onClick={() => save.mutate()}>
        {save.isPending && <Loader2 className="animate-spin" />}{tl('Salva')}
      </Button>
    </DialogFooter>
  </>
}

function ElevenVoiceField({ value, onChange }: { value: string | null; onChange: (value: string | null) => void }) {
  const voices = useQuery({ queryKey: ['voice-lab-voices'], queryFn: async () => (await voiceLabApi.voices()).data, staleTime: 5 * 60_000 })
  return <div className="space-y-2 rounded-xl bg-[var(--ds-well)] p-3">
    <label className="block space-y-1 text-xs font-medium">
      <span>{tl('Voce ElevenLabs')}</span>
      <Select value={value ?? ''} onChange={event => onChange(event.target.value || null)} disabled={voices.isLoading}>
        <option value="">{tl('Predefinita')}</option>
        {voices.data?.map(voice => <option key={voice.voice_id} value={voice.voice_id}>{voice.name}{voice.owned ? ' · ' + tl('La mia voce') : ''}</option>)}
      </Select>
    </label>
    <p className="text-xs text-[var(--text-secondary)]">
      {AVATAR_CUSTOMIZATION_ENABLED
        ? tl('L’assistente risponde in testo e ElevenLabs lo legge frase per frase: i tempi del parlato muovono la bocca della mascotte (serve la mascella, da aggiungere in Meshy Lab). I crediti si consumano come in Audio Lab.')
        : tl('ElevenLabs legge la risposta e sincronizza il labiale di Marino. I crediti si consumano come in Audio Lab.')}
    </p>
    {voices.isError && <p role="alert" className="text-xs text-[var(--brand-red-text)]">{tl('Impossibile caricare le voci.')}</p>}
  </div>
}
