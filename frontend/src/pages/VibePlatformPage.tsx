import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { Spinner } from '@/design'
import VibePlatformFrame from '@/components/coding/VibePlatformFrame'
import { platformError, platformRequestId, vibePlatformApi, type PlatformLaunch } from '@/lib/vibePlatform'
import { tl } from '@/i18n/tl'

export default function VibePlatformPage() {
  const { platformId = '' } = useParams()
  const navigate = useNavigate()
  const [search] = useSearchParams()
  const manage = search.get('manage') === '1'
  const requestId = useMemo(platformRequestId, [platformId])
  const [result, setResult] = useState<PlatformLaunch | null>(null)
  const [error, setError] = useState('')
  const [needsLogin, setNeedsLogin] = useState(false)
  useEffect(() => {
    let active = true
    setResult(null)
    setError('')
    setNeedsLogin(false)
    vibePlatformApi.launch(platformId, requestId).then(({ data }) => {
      if (!active) return
      if (manage && data.admin_path) navigate(data.admin_path, { replace: true })
      else setResult(data)
    }).catch((cause) => {
      if (!active) return
      setNeedsLogin(cause?.response?.status === 401)
      setError(platformError(cause, tl('Piattaforma non disponibile.')))
    })
    return () => { active = false }
  }, [platformId, requestId, manage, navigate])

  if (result) return <main className="flex h-dvh flex-col">
    {result.admin_path && <div className="flex justify-end bg-[var(--surface-base)] px-3 py-2">
      <Link to={result.admin_path} className="ds-control px-4 py-2 text-sm font-semibold">{tl('Amministra piattaforma')}</Link>
    </div>}
    <VibePlatformFrame launch={result} />
  </main>
  if (!error) return <main className="grid min-h-dvh place-items-center"><Spinner /></main>
  const next = encodeURIComponent(`/vibe/${platformId}`)
  return (
    <main className="grid min-h-dvh place-items-center p-4">
      <section className="ds-panel w-full max-w-md space-y-4 rounded-[var(--ds-radius-panel)] p-6">
        <h1 className="text-xl font-semibold">{needsLogin ? tl('Accedi alla piattaforma') : error}</h1>
        {needsLogin && (
          <div className="flex flex-wrap gap-2">
            <Link to={`/join?next=${next}`} className="ui-cta inline-flex items-center px-4 py-2 text-sm">{tl('Accesso studente')}</Link>
            <Link to={`/login?next=${encodeURIComponent(`/vibe/${platformId}?manage=1`)}`} className="ds-control inline-flex items-center px-4 py-2 text-sm">{tl('Accesso docente')}</Link>
          </div>
        )}
      </section>
    </main>
  )
}
