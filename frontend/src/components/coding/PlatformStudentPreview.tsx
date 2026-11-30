import { useEffect, useState } from 'react'
import { Spinner } from '@/design'
import VibePlatformFrame from '@/components/coding/VibePlatformFrame'
import { createVibePlatformApi, platformError, platformRequestId, type PlatformLaunch } from '@/lib/vibePlatform'
import { tl } from '@/i18n/tl'

/**
 * The published student app, run exactly as a student runs it (same bundle, same backend, same permissions),
 * as the platform's «Studente di test». `reloadKey` changes after every publication so the newest version loads.
 */
export default function PlatformStudentPreview({ platformId, reloadKey }: { platformId: string; reloadKey: number }) {
  const [launch, setLaunch] = useState<PlatformLaunch | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    setLaunch(null)
    setError('')
    createVibePlatformApi(true).launch(platformId, platformRequestId())
      .then(({ data }) => { if (active) setLaunch({ ...data, preview: true }) })
      .catch((cause) => { if (active) setError(platformError(cause, tl('Anteprima studente non disponibile.'))) })
    return () => { active = false }
  }, [platformId, reloadKey])
  if (error) return <p role="alert" className="p-6 text-sm text-[var(--brand-red-text)]">{error}</p>
  if (!launch) return <div className="grid min-h-0 flex-1 place-items-center"><Spinner /></div>
  return <VibePlatformFrame launch={launch} />
}
