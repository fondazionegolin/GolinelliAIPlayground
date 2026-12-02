import { useEffect, useMemo, useRef, useState } from 'react'
import type { Editor } from '@tiptap/react'
import { Button, Spinner } from '@/design'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/design/primitives/Dialog'
import { useToast } from '@/components/ui/use-toast'
import { Lock, ShieldCheck } from '@/components/icons'
import { tl } from '@/i18n/tl'
import { AuthenticatedRecorder, authenticatedWritingApi, type AuthenticatedReport, type AuthenticatedRole, type RecorderStatus, type WritingSignal } from '@/lib/authenticatedWriting'
import AuthenticatedWritingReport from './AuthenticatedWritingReport'
import WritingSignals from './WritingSignals'

const BLOCKED_MESSAGE: Record<string, string> = {
  paste: tl("Incollare non è consentito: qui il testo si scrive solo da tastiera."),
  drop: tl("Trascinare testo nel documento non è consentito."),
  copy: tl("Copiare il testo fuori dal documento non è consentito."),
  cut: tl("Tagliare il testo non è consentito: cancellalo e riscrivilo."),
  ins: tl("Inserimento automatico bloccato (correzione, dettatura, suggerimenti o estensioni)."),
}

/**
 * «Scrittura autenticata» controls, placed in the editor header (one bar, owner request 2026-12-02): records the
 * writing while the draft is open, shows the live lights, opens the metrics and seals the document at hand-in.
 */
export default function AuthenticatedWritingBar({ role, draftId, editor, sealedAt, onBeforeSeal, onSealed }: {
  role: AuthenticatedRole
  draftId: string
  editor: Editor | null
  sealedAt: string | null
  /** Saves the document content now, so the seal fingerprints the final text. */
  onBeforeSeal: () => Promise<unknown>
  onSealed: (sealedAt: string) => void
}) {
  const { toast } = useToast()
  const recorderRef = useRef<AuthenticatedRecorder | null>(null)
  const lastToast = useRef(0)
  const [status, setStatus] = useState<RecorderStatus | null>(null)
  const [report, setReport] = useState<AuthenticatedReport | null>(null)
  const [reportOpen, setReportOpen] = useState(false)
  const [loadingReport, setLoadingReport] = useState(false)
  const [confirmSeal, setConfirmSeal] = useState(false)
  const [sealing, setSealing] = useState(false)

  useEffect(() => {
    if (!editor || sealedAt) return
    const recorder = new AuthenticatedRecorder(role, draftId, editor, setStatus, (kind) => {
      if (Date.now() - lastToast.current < 2500) return
      lastToast.current = Date.now()
      toast({ title: tl("Scrittura autenticata"), description: BLOCKED_MESSAGE[kind] ?? BLOCKED_MESSAGE.ins })
    })
    // This bar mounts before the sheet, so its effect runs before the editor loads the saved text: start once the
    // document is in, otherwise loading it would be logged as text written without the keyboard.
    const timer = window.setTimeout(() => {
      recorder.start()
      recorderRef.current = recorder
    }, 400)
    return () => {
      window.clearTimeout(timer)
      recorderRef.current = null
      void recorder.stop()
    }
  }, [editor, draftId, role, sealedAt, toast])

  const openReport = async () => {
    setReportOpen(true)
    setLoadingReport(true)
    try {
      await recorderRef.current?.flush()
      setReport((await authenticatedWritingApi.report(role, draftId)).data)
    } catch {
      toast({ title: tl("Report non disponibile"), variant: 'destructive' })
    } finally {
      setLoadingReport(false)
    }
  }

  const seal = async () => {
    setSealing(true)
    try {
      await recorderRef.current?.flush()
      await onBeforeSeal()
      await recorderRef.current?.stop()
      recorderRef.current = null
      const result = (await authenticatedWritingApi.seal(role, draftId)).data
      setReport(result)
      setConfirmSeal(false)
      onSealed(result.draft.sealed_at ?? new Date().toISOString())
      setReportOpen(true)
    } catch (error: any) {
      toast({ title: tl("Consegna non riuscita"), description: error?.response?.data?.detail || error?.message, variant: 'destructive' })
    } finally {
      setSealing(false)
    }
  }

  // Lights: the server ones every 15 s (log-based, same as the teacher sees), pause and window updated every second here.
  const [serverSignals, setServerSignals] = useState<WritingSignal[]>([])
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (sealedAt) return
    let cancelled = false
    const load = async () => {
      try {
        await recorderRef.current?.flush()
        const data = (await authenticatedWritingApi.report(role, draftId)).data
        if (!cancelled) setServerSignals(data.signals ?? [])
      } catch { /* the lights simply keep their last state */ }
    }
    const first = window.setTimeout(load, 1500)
    const poll = window.setInterval(load, 15000)
    const tick = window.setInterval(() => setNow(Date.now()), 1000)
    return () => { cancelled = true; window.clearTimeout(first); window.clearInterval(poll); window.clearInterval(tick) }
  }, [role, draftId, sealedAt])
  const signals = useMemo<WritingSignal[]>(() => serverSignals.map((signal) => {
    if (signal.key === 'pause' && status?.lastTextAt) {
      const age = Math.round((now - status.lastTextAt) / 1000)
      return { ...signal, value: age, level: age >= 120 ? 'red' : age >= 30 ? 'yellow' : 'green' }
    }
    if (signal.key === 'focus' && status?.awaySince) return { ...signal, level: 'red', away_s: Math.round((now - status.awaySince) / 1000) }
    return signal
  }), [serverSignals, status, now])

  const sealedLabel = sealedAt ? new Date(sealedAt).toLocaleString('it-IT', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : ''
  const stateText = sealedAt
    ? tl("Consegnato e sigillato il {0}: il testo non si può più modificare.", sealedLabel)
    : `${status?.lastFlushOk === false ? tl("Registrazione in attesa di rete") : tl("Registrazione attiva")} · ${tl("niente incolla, niente AI, cambi di finestra registrati")}${status && status.blocked ? ` · ${tl("{0} tentativi bloccati", status.blocked)}` : ''}`

  return (
    <>
      <div className="flex shrink-0 items-center gap-2">
        <div className="ds-toolbar-well flex items-center gap-1 rounded-full p-1">
          <span className="flex items-center gap-1.5 pl-2 pr-1 text-xs font-semibold text-[var(--text-primary)]" title={stateText} aria-label={stateText}>
            {sealedAt ? <Lock className="h-3.5 w-3.5" /> : <ShieldCheck className="h-3.5 w-3.5" />}
            <span className="hidden xl:inline">{sealedAt ? tl("Sigillato") : tl("Autenticata")}</span>
            {!sealedAt && <span className="h-1.5 w-1.5 animate-pulse rounded-full" style={{ background: status?.lastFlushOk === false ? 'var(--ds-status-attention)' : 'var(--ds-status-done)' }} aria-hidden="true" />}
          </span>
          {!sealedAt && signals.length > 0 && <WritingSignals signals={signals} />}
          <Button type="button" tone="neutral" surface="ghost" density="compact" className="rounded-full px-3" onClick={openReport}>{tl("Metriche")}</Button>
        </div>
        {!sealedAt && (
          <Button tone="accent" surface="solid" density="compact" className="rounded-full" onClick={() => setConfirmSeal(true)}>
            <Lock className="mr-1.5 h-4 w-4" />{tl("Consegna e sigilla")}
          </Button>
        )}
      </div>

      <Dialog open={reportOpen} onOpenChange={setReportOpen}>
        <DialogContent size="lg" surface="base" className="!grid max-h-[90dvh] grid-rows-[auto_minmax(0,1fr)] gap-0 overflow-hidden p-0">
          <DialogHeader className="space-y-1 px-6 pb-4 pt-5">
            <DialogTitle>{tl("Metriche di scrittura")}</DialogTitle>
            <DialogDescription>{tl("Come è stato scritto questo testo: tempi, pause, cancellazioni e attenzione. Nessun giudizio automatico.")}</DialogDescription>
          </DialogHeader>
          <div className="min-h-0 overflow-y-auto px-6 pb-6">
            {loadingReport || !report ? <div className="flex justify-center py-10"><Spinner /></div> : <AuthenticatedWritingReport report={report} />}
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={confirmSeal} onOpenChange={(open) => { if (!sealing) setConfirmSeal(open) }}>
        <DialogContent size="sm" surface="base">
          <DialogHeader>
            <DialogTitle>{tl("Consegnare e sigillare?")}</DialogTitle>
            <DialogDescription>
              {tl("Il testo viene salvato e bloccato insieme al registro di scrittura, con un codice che lo identifica. Dopo non potrai più modificarlo.")}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button tone="neutral" surface="soft" disabled={sealing} onClick={() => setConfirmSeal(false)}>{tl("Annulla")}</Button>
            <Button tone="accent" surface="solid" disabled={sealing} onClick={seal}>{sealing ? tl("Sigillo…") : tl("Consegna e sigilla")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
