import { useState } from 'react'
import { SectionHeading } from '@/design/primitives/SectionHeading'
import { SessionCallsPanel } from '@/components/voice-calls/SessionCallsPanel'
import { AskSupportButton } from '@/components/teacher/AskSupportButton'
import { useSupportView, type SupportViewContext } from '@/lib/supportContext'
import { tl } from '@/i18n/tl'

/** Personal recordings of the teacher (navbar «rec» icon): same list/detail as the session «Chiamate» tab. */
export default function RecordingsPage() {
  const [focus, setFocus] = useState<{ id: string; title: string } | null>(null)
  // The support column reads the open recording (transcript and analyses), else the list of recordings.
  const supportView: SupportViewContext = focus
    ? { kind: 'recording', label: `Registrazione · ${focus.title}`, recordingId: focus.id }
    : { kind: 'recordings', label: 'Le tue registrazioni' }
  useSupportView(supportView)
  return (
    <div className="space-y-4 p-4 sm:p-0">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SectionHeading section="/teacher/sessions" className="text-2xl font-semibold text-slate-900" subtitle={<>{tl("Trascrizione, riassunto e strumenti AI delle tue registrazioni")}</>} subtitleClassName="text-sm text-slate-500 mt-0.5">
          {tl("Registrazioni")}
        </SectionHeading>
        <AskSupportButton view={supportView} />
      </div>
      <SessionCallsPanel personal onFocusRecording={setFocus} />
    </div>
  )
}
