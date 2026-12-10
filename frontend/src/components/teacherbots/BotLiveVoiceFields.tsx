import { Select } from '@/design'
import { tl } from '@/i18n/tl'
import type { BotLiveVoiceSettings } from '@/lib/api'

export function BotLiveVoiceFields({ value, onChange, showVoice = true }: { value: BotLiveVoiceSettings; onChange: (value: BotLiveVoiceSettings) => void; showVoice?: boolean }) {
  return <fieldset className="mb-3 grid gap-3 rounded-xl bg-[var(--ds-well)] p-3 sm:grid-cols-3">
    {showVoice && <label className="space-y-1 text-xs font-medium">
      <span>{tl('Voce del bot')}</span>
      <Select value={value.voice ?? ''} onChange={event => onChange({ ...value, voice: event.target.value || null })}>
        <option value="">{tl('Predefinita')}</option>
        {['marin', 'cedar', 'alloy', 'ash', 'ballad', 'coral', 'echo', 'sage', 'shimmer', 'verse'].map(voice => (
          <option key={voice} value={voice}>{voice[0].toUpperCase() + voice.slice(1)}</option>
        ))}
      </Select>
    </label>}
    <label className="space-y-1 text-xs font-medium">
      <span>{tl('Tono')}</span>
      <Select value={value.style} onChange={event => onChange({ ...value, style: event.target.value as BotLiveVoiceSettings['style'] })}>
        <option value="warm">{tl('Caloroso')}</option>
        <option value="natural">{tl('Naturale')}</option>
        <option value="strict">{tl('Severo')}</option>
      </Select>
    </label>
    <label className="space-y-1 text-xs font-medium">
      <span>{tl('Ritmo')}</span>
      <Select value={value.pace} onChange={event => onChange({ ...value, pace: event.target.value as BotLiveVoiceSettings['pace'] })}>
        <option value="slow">{tl('Lento')}</option>
        <option value="normal">{tl('Normale')}</option>
        <option value="fast">{tl('Veloce')}</option>
      </Select>
    </label>
  </fieldset>
}
