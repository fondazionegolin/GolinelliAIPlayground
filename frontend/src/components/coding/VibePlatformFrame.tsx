import { useLayoutEffect, useMemo, useRef } from 'react'
import { platformError, platformRequestId, vibePlatformApi, type FieldValue, type PlatformLaunch, type PlatformValues } from '@/lib/vibePlatform'
import { tl } from '@/i18n/tl'

const marker = 'golinelli-vibe-platform'

function documentSource(bundle: PlatformLaunch['bundle'], nonce: string) {
  const js = bundle.js.replace(/<\/script/gi, '<\\/script')
  const css = bundle.css.replace(/<\/style/gi, '<\\/style')
  const origin = JSON.stringify(window.location.origin)
  return `<!doctype html><html lang="it"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src data: blob:; media-src blob:; font-src data:; base-uri 'none'; form-action 'none'">
<style>body{margin:0;min-height:100vh}${css}</style></head><body><div id="root"></div>
<script nonce="${nonce}">
(() => {
  const nonce = ${JSON.stringify(nonce)};
  const origin = ${origin};
  document.addEventListener('submit', event => event.preventDefault(), true);
  const ready = new Promise(resolve => {
    function link(event) {
      if (event.source !== parent || event.origin !== origin || event.data?.source !== "${marker}" || event.data.nonce !== nonce || !event.ports[0]) return;
      removeEventListener("message", link);
      resolve(event.ports[0]);
    }
    addEventListener("message", link);
    parent.postMessage({source:"${marker}", nonce}, origin);
  });
  let next = 0;
  function call(action, payload = {}) {
    return Promise.race([
      ready.then(port => new Promise((resolve, reject) => {
        const id = ++next;
        function receive(event) {
          if (event.data?.id !== id) return;
          clearTimeout(timer);
          port.removeEventListener("message", receive);
          event.data.ok ? resolve(event.data.result) : reject(new Error(event.data.error));
        }
        const timer = setTimeout(() => {
          port.removeEventListener("message", receive);
          reject(new Error("Richiesta scaduta"));
        }, 30000);
        port.addEventListener("message", receive);
        port.start();
        port.postMessage({id, action, payload});
      })),
      new Promise((_, reject) => setTimeout(() => reject(new Error("Richiesta scaduta")), 32000)),
    ]);
  }
  window.GolinelliAI = { platform: {
    list: (collection, options = {}) => call("list", {collection, offset: options.offset}),
    save: (collection, values, options = {}) => call("save", {collection, values, recordId: options.id, requestId: options.requestId}),
    remove: (collection, recordId) => call("remove", {collection, recordId}),
    upload: (collection, file) => call("upload", {collection, file, name: file.name}),
    mediaUrl: id => call("asset", {assetId: id}).then(blob => URL.createObjectURL(blob)),
    track: (action, details = {}) => call("track", {event: action, item: details.item, value: details.value}),
    me: () => call("me"),
    publish: (collection, recordId, visible = true) => call("visibility", {collection, recordId, visible}),
    activity: () => call("activity"),
    events: (options = {}) => call("events", {offset: options.offset, person: options.person, action: options.action})
  }};
  window.GolinelliAI.me = window.GolinelliAI.platform.me;
  window.GolinelliAI.loadData = ({key} = {}) => call("loadData", {key});
  window.GolinelliAI.saveData = ({key, value} = {}) => call("saveData", {key, value});
  window.GolinelliAI.deleteData = ({key} = {}) => call("deleteData", {key});
})();
</script><script nonce="${nonce}">${js}</script></body></html>`
}

const keyPattern = /^[a-z][a-z0-9_-]{0,47}$/
const idPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i

function checked(value: unknown, pattern: RegExp) {
  if (typeof value !== 'string' || !pattern.test(value)) throw new Error('Parametri non validi')
  return value
}

export default function VibePlatformFrame({ launch }: { launch: PlatformLaunch }) {
  const manage = launch.mode === 'admin'
  const frame = useRef<HTMLIFrameElement>(null)
  const nonce = useMemo(platformRequestId, [launch])
  const srcDoc = useMemo(() => documentSource(launch.bundle, nonce), [launch.bundle, nonce])

  useLayoutEffect(() => {
    let port: MessagePort | undefined
    let active = 0
    const run = async (action: string, payload: Record<string, unknown>) => {
      const id = launch.id
      if (action === 'me') return { role: launch.role, mode: launch.mode ?? 'app' }
      if (manage && action === 'activity') return (await vibePlatformApi.activity(id)).data
      if (manage && action === 'events') return (await vibePlatformApi.events(id, Number(payload.offset) || 0, typeof payload.person === 'string' ? payload.person : undefined, typeof payload.action === 'string' ? payload.action : undefined)).data
      if (['loadData', 'saveData', 'deleteData'].includes(action)) {
        const key = checked(payload.key, /^[^\0]{1,200}$/u)
        if (action === 'loadData') return (await vibePlatformApi.loadState(id, key)).data
        if (action === 'deleteData') {
          await vibePlatformApi.deleteState(id, key)
          return {}
        }
        const serialized = JSON.stringify(payload.value ?? null)
        if (serialized.length > 200000) throw new Error('Valore di stato troppo grande')
        return (await vibePlatformApi.saveState(id, key, payload.value ?? null)).data
      }
      if (action === 'asset') return (await vibePlatformApi.asset(id, checked(payload.assetId, idPattern), manage)).data
      if (action === 'track') {
        if (payload.item !== undefined && typeof payload.item !== 'string') throw new Error('Evento non valido')
        const value = payload.value
        if (value !== undefined && value !== null && !['boolean', 'string', 'number'].includes(typeof value)) throw new Error('Evento non valido')
        await vibePlatformApi.track(id, checked(payload.event, keyPattern), payload.item as string | undefined, value as FieldValue | undefined)
        return null
      }
      const key = checked(payload.collection, keyPattern)
      switch (action) {
        case 'list':
          return (await vibePlatformApi.records(id, key, manage, Number(payload.offset) || 0)).data
        case 'save': {
          const values = payload.values
          if (!values || typeof values !== 'object' || Array.isArray(values) || JSON.stringify(values).length > 100000) throw new Error('Record non valido')
          const recordId = payload.recordId === undefined ? undefined : checked(payload.recordId, idPattern)
          const requestId = payload.requestId === undefined ? undefined : checked(payload.requestId, idPattern)
          return (await vibePlatformApi.save(id, key, values as PlatformValues, manage, recordId, requestId)).data
        }
        case 'remove':
          await vibePlatformApi.remove(id, key, checked(payload.recordId, idPattern), manage)
          return null
        case 'visibility':
          if (!manage || typeof payload.visible !== 'boolean') throw new Error('Operazione non disponibile')
          return (await vibePlatformApi.visibility(id, key, checked(payload.recordId, idPattern), payload.visible)).data
        case 'upload':
          if (!(payload.file instanceof Blob) || payload.file.size > 10 * 1024 * 1024) throw new Error('File non valido')
          return (await vibePlatformApi.upload(id, payload.file, String(payload.name || 'allegato').slice(0, 200), key)).data
        default:
          throw new Error('Operazione non disponibile')
      }
    }
    const link = (event: MessageEvent) => {
      const child = frame.current?.contentWindow
      if (!child || event.source !== child || event.origin !== 'null' || port) return
      if (event.data?.source !== marker || event.data.nonce !== nonce) return
      const channel = new MessageChannel()
      port = channel.port1
      port.onmessage = async ({ data }) => {
        if (!Number.isSafeInteger(data?.id) || typeof data?.action !== 'string' || !data.payload || typeof data.payload !== 'object') return
        const reply = (result: Record<string, unknown>) => port?.postMessage({ id: data.id, ...result })
        if (active >= 6) {
          reply({ ok: false, error: tl('Troppe operazioni in corso.') })
          return
        }
        active += 1
        try {
          reply({ ok: true, result: await run(data.action, data.payload) })
        } catch (cause) {
          // The server's Italian reason (403 role, 422 field, 409 conflict…) reaches the app, so it can show it and the assistant can fix it.
          const status = (cause as { response?: { status?: number } })?.response?.status
          reply({ ok: false, error: `${status ? `[${status}] ` : ''}${platformError(cause, tl('Operazione non riuscita o non consentita.'))}` })
        } finally {
          active -= 1
        }
      }
      child.postMessage({ source: marker, nonce }, '*', [channel.port2])
    }
    window.addEventListener('message', link)
    return () => {
      window.removeEventListener('message', link)
      port?.close()
    }
  }, [launch, nonce, manage])

  return <iframe ref={frame} srcDoc={srcDoc} sandbox="allow-scripts allow-downloads allow-forms" referrerPolicy="no-referrer"
    title={launch.title} className="min-h-0 w-full flex-1 border-0 bg-white" />
}
