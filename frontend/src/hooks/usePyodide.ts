import { useState, useEffect, useRef, useCallback } from 'react'
import { tl } from '@/i18n/tl'

export type PyodideStatus = 'idle' | 'loading' | 'ready' | 'error'

export interface CellOutput {
  output_type: 'stream' | 'error' | 'display_data' | 'execute_result'
  text?: string
  ename?: string
  evalue?: string
  traceback?: string[]
  data?: { 'image/png'?: string; 'text/plain'?: string }
}

/** Represents an active input() call waiting for the user to type something. */
export interface InputState {
  prompt: string
  submit: (value: string) => void
}

/*
 * Python runs in the browser (Pyodide), isolated from the platform:
 *  - a hidden iframe /py-runtime/ with sandbox="allow-scripts" (opaque origin: no cookies, storage or API access)
 *    hosts a worker; this page and the worker talk over a MessagePort (public/py-runtime/worker.js);
 *  - Pyodide comes from our own domain (/pyodide/, nginx caches the CDN), and this page keeps the files in Cache
 *    Storage, so the runtime downloads once per device;
 *  - input() and «Stop» use JSPI (WebAssembly stack switching) instead of SharedArrayBuffer, which would need
 *    cross-origin isolation (it breaks the Vibe Lab preview).
 */
export const PYODIDE_VERSION = '314.0.8'
const RUNTIME_BUILD = '10'
const RUNTIME_CACHE = `golinelli-python-${PYODIDE_VERSION}`
/** A «Stop» the code does not honour in this time restarts the runtime (variables are lost). */
const HARD_STOP_MS = 2500

/** Runtime files this page fetches for the worker: our own versioned paths and PyPI's immutable wheels. */
function cacheableRuntimeUrl(raw: string): string | null {
  try {
    const url = new URL(raw)
    if (url.origin === window.location.origin && (/^\/pyodide\/v[\d.]+\/full\//.test(url.pathname) || /^\/py-runtime\/torch\/[\d.]+\/runtime\.mjs$/.test(url.pathname))) return url.href
    if (url.origin === 'https://files.pythonhosted.org' && url.pathname.startsWith('/packages/')) return url.href
  } catch { /* not a URL */ }
  return null
}

async function fetchRuntimeFile(url: string): Promise<{ ok: boolean; status: number; contentType: string; body: ArrayBuffer | null }> {
  const cache = 'caches' in window ? await caches.open(RUNTIME_CACHE).catch(() => null) : null
  let response = await cache?.match(url).catch(() => undefined)
  if (!response) {
    response = await fetch(url, { credentials: 'omit' })
    if (response.ok && cache) await cache.put(url, response.clone()).catch(() => undefined)
  }
  return { ok: response.ok, status: response.status, contentType: response.headers.get('content-type') || '', body: response.ok ? await response.arrayBuffer() : null }
}

/** Old runtime versions are dropped from Cache Storage once a new one is in use. */
function pruneOldRuntimes() {
  if (!('caches' in window)) return
  void caches.keys().then(keys => keys
    .filter(key => key.startsWith('golinelli-python-') && key !== RUNTIME_CACHE)
    .forEach(key => void caches.delete(key))).catch(() => undefined)
}

interface Runtime { iframe: HTMLIFrameElement; port: MessagePort | null; dispose: () => void }

export function usePyodide(enabled = true) {
  const [status, setStatus]    = useState<PyodideStatus>(enabled ? 'loading' : 'idle')
  const [error, setError]      = useState<string | null>(null)
  const [progress, setProgress] = useState<string | null>(null)
  const [inputState, setInput] = useState<InputState | null>(null)
  const [running, setRunning]  = useState(false)

  const runtimeRef = useRef<Runtime | null>(null)
  const pendingRef = useRef(new Map<string, (outputs: CellOutput[]) => void>())
  const hardStopRef = useRef<number | null>(null)

  const settleAll = useCallback((outputs: CellOutput[]) => {
    for (const resolve of pendingRef.current.values()) resolve(outputs)
    pendingRef.current.clear()
    setRunning(false)
  }, [])

  const createRuntime = useCallback((): Runtime => {
    const iframe = document.createElement('iframe')
    iframe.setAttribute('sandbox', 'allow-scripts')
    iframe.setAttribute('aria-hidden', 'true')
    iframe.tabIndex = -1
    iframe.title = 'Python runtime'
    iframe.style.cssText = 'position:fixed;width:0;height:0;border:0;visibility:hidden;pointer-events:none'
    iframe.src = `/py-runtime/index.html?v=${RUNTIME_BUILD}`
    const runtime: Runtime = { iframe, port: null, dispose: () => undefined }

    const onWindowMessage = (event: MessageEvent) => {
      if (event.source !== iframe.contentWindow || event.data?.type !== 'runtime_error') return
      setStatus('error')
      setError(String(event.data.message || tl('Errore nel worker Python')))
    }

    const onPortMessage = (event: MessageEvent) => {
      const msg = event.data || {}
      switch (msg.type) {
        case 'ready':
          setStatus('ready'); setError(null); setProgress(null)
          pruneOldRuntimes()
          break
        case 'status':
          setProgress(msg.text || null)
          break
        case 'init_error':
          setStatus('error'); setError(String(msg.message || tl('Errore nel worker Python')))
          break
        case 'done': {
          const resolve = pendingRef.current.get(msg.id)
          if (resolve) { resolve(msg.outputs); pendingRef.current.delete(msg.id) }
          if (!pendingRef.current.size) setRunning(false)
          if (hardStopRef.current) { window.clearTimeout(hardStopRef.current); hardStopRef.current = null }
          setInput(null)
          setProgress(null)
          break
        }
        case 'package_warning':
          console.warn('[python] package install warning', msg.package, msg.message)
          break
        case 'input_request':
          setInput({
            prompt: String(msg.prompt || ''),
            submit: (value: string) => { runtime.port?.postMessage({ type: 'input_reply', value }); setInput(null) },
          })
          break
        case 'fetch': {
          const url = cacheableRuntimeUrl(String(msg.url || ''))
          const reply = (result: { ok: boolean; status: number; contentType: string; body: ArrayBuffer | null }) =>
            runtime.port?.postMessage({ type: 'fetch_result', id: msg.id, ...result }, result.body ? [result.body] : [])
          if (!url) { reply({ ok: false, status: 403, contentType: '', body: null }); break }
          fetchRuntimeFile(url).then(reply, () => reply({ ok: false, status: 502, contentType: '', body: null }))
          break
        }
      }
    }

    // The worker's source is fetched here (same origin, normal cache) and handed to the iframe: the opaque
    // document never loads scripts from the network itself.
    const workerSource = fetch(`/py-runtime/worker.js?v=${RUNTIME_BUILD}`, { credentials: 'omit' })
      .then(response => { if (!response.ok) throw new Error(`worker.js ${response.status}`); return response.text() })
    iframe.onload = () => {
      if (runtime.port) return
      const channel = new MessageChannel()
      runtime.port = channel.port1
      channel.port1.onmessage = onPortMessage
      workerSource.then(
        source => iframe.contentWindow?.postMessage({ type: 'connect', version: PYODIDE_VERSION, source }, '*', [channel.port2]),
        error => { setStatus('error'); setError(String(error?.message || error)) },
      )
    }
    window.addEventListener('message', onWindowMessage)
    document.body.appendChild(iframe)
    runtime.dispose = () => {
      window.removeEventListener('message', onWindowMessage)
      runtime.port?.close()
      iframe.remove()
    }
    return runtime
  }, [])

  const start = useCallback(() => {
    runtimeRef.current?.dispose()
    setInput(null)
    setError(null)
    setProgress(null)
    setStatus('loading')
    runtimeRef.current = createRuntime()
  }, [createRuntime])

  useEffect(() => {
    if (!enabled) {
      runtimeRef.current?.dispose()
      runtimeRef.current = null
      settleAll([])
      setInput(null)
      setError(null)
      setStatus('idle')
      return
    }
    start()
    return () => {
      runtimeRef.current?.dispose()
      runtimeRef.current = null
      if (hardStopRef.current) window.clearTimeout(hardStopRef.current)
    }
  }, [enabled, settleAll, start])

  const runCell = useCallback((code: string): Promise<CellOutput[]> =>
    new Promise((resolve) => {
      const port = runtimeRef.current?.port
      if (!port) { resolve([{ output_type: 'error', ename: 'KernelError', evalue: tl('Kernel non pronto'), traceback: [] }]); return }
      const id = crypto.randomUUID()
      pendingRef.current.set(id, resolve)
      setRunning(true)
      port.postMessage({ type: 'run', id, code })
    }), [])

  const restartKernel = useCallback(() => {
    if (!enabled) return
    settleAll([{ output_type: 'error', ename: 'KernelRestart', evalue: tl('Ambiente Python riavviato'), traceback: [] }])
    start()
  }, [enabled, settleAll, start])

  /** «Stop»: ask the running code to stop (KeyboardInterrupt, variables kept); restart if it does not answer. */
  const interrupt = useCallback(() => {
    const runtime = runtimeRef.current
    if (!runtime?.port || !pendingRef.current.size) return
    runtime.port.postMessage({ type: 'interrupt' })
    if (hardStopRef.current) window.clearTimeout(hardStopRef.current)
    hardStopRef.current = window.setTimeout(() => {
      hardStopRef.current = null
      if (!pendingRef.current.size) return
      settleAll([{ output_type: 'error', ename: 'KeyboardInterrupt',
        evalue: tl("Esecuzione interrotta: l'ambiente Python è stato riavviato e le variabili sono state azzerate."), traceback: [] }])
      start()
    }, HARD_STOP_MS)
  }, [settleAll, start])

  return { status, error, progress, running, runCell, restartKernel, interrupt, inputState }
}
