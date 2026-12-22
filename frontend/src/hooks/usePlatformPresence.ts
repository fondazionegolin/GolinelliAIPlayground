import { useEffect } from 'react'
import { presenceApi } from '@/lib/api'

const PING_MS = 60_000

/**
 * Pings the server while the page is visible, so the admin research report can count accesses and time on the
 * platform. A hidden tab does not ping: after 5 minutes of silence the server closes the visit.
 */
export function usePlatformPresence(enabled = true) {
  useEffect(() => {
    if (!enabled) return
    let last = 0
    const ping = () => {
      if (document.visibilityState !== 'visible') return
      const now = Date.now()
      if (now - last < 15_000) return
      last = now
      presenceApi.ping().catch(() => {})
    }
    ping()
    const timer = window.setInterval(ping, PING_MS)
    document.addEventListener('visibilitychange', ping)
    window.addEventListener('focus', ping)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', ping)
      window.removeEventListener('focus', ping)
    }
  }, [enabled])
}
