import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createVibePlatformApi, platformError, platformRequestId, type FieldValue, type PlatformLaunch, type PlatformValues } from '@/lib/vibePlatform'
import { tl } from '@/i18n/tl'
import { codingApi, llmApi } from '@/lib/api'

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
  function call(action, payload = {}, ms = 30000) {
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
        }, ms);
        port.addEventListener("message", receive);
        port.start();
        port.postMessage({id, action, payload});
      })),
      new Promise((_, reject) => setTimeout(() => reject(new Error("Richiesta scaduta")), ms + 2000)),
    ]);
  }
  window.GolinelliAI = { platform: {
    list: (collection, options = {}) => call("list", {collection, offset: options.offset}),
    save: (collection, values, options = {}) => call("save", {collection, values, recordId: options.id, requestId: options.requestId, draft: options.draft === true}),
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
  // Golinelli.ai tools inside the page: a teacherbot of the teacher's library, and a smart canvas opened in a new tab.
  window.GolinelliAI.teacherbot = {
    info: ({bot} = {}) => call("botInfo", {bot}),
    chat: ({bot, content} = {}) => call("botChat", {bot, content}, 120000),
    reset: ({bot} = {}) => call("botReset", {bot}),
  };
  window.GolinelliAI.canvas = { open: (options = {}) => call("canvasOpen", options, 60000) };
  window.GolinelliAI.loadData = ({key} = {}) => call("loadData", {key});
  window.GolinelliAI.saveData = ({key, value} = {}) => call("saveData", {key, value});
  window.GolinelliAI.deleteData = ({key} = {}) => call("deleteData", {key});
  // AI services, same signatures as the Vibe Lab preview; billed to the signed-in user.
  window.GolinelliAI.chat = ({content, history = []} = {}) => call("chat", {content, history}, 90000);
  window.GolinelliAI.json = ({prompt, schema, history = []} = {}) => call("json", {prompt, schema, history}, 120000);
  window.GolinelliAI.generateImage = ({prompt} = {}) => call("generateImage", {prompt}, 200000);
})();
</script><script nonce="${nonce}">${js}</script></body></html>`
}

const keyPattern = /^[a-z][a-z0-9_-]{0,47}$/
const idPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i

function checked(value: unknown, pattern: RegExp) {
  if (typeof value !== 'string' || !pattern.test(value)) throw new Error('Parametri non validi')
  return value
}

function history(value: unknown) {
  return (Array.isArray(value) ? value : [])
    .filter((item): item is { role: string; content: string } => !!item && typeof item === 'object' && typeof (item as any).content === 'string')
    .slice(-12)
    .map((item) => ({ role: ['user', 'assistant'].includes(item.role) ? item.role : 'user', content: item.content.slice(0, 4000) }))
}

function parseLooseJson(text: string): { ok: true; value: unknown } | { ok: false; error: string } {
  const cleaned = text.replace(/```(?:json)?/gi, '').trim()
  const starts = [cleaned.indexOf('{'), cleaned.indexOf('[')].filter((index) => index >= 0)
  if (!starts.length) return { ok: false, error: 'nessun oggetto JSON trovato' }
  const end = Math.max(cleaned.lastIndexOf('}'), cleaned.lastIndexOf(']'))
  try {
    return { ok: true, value: JSON.parse(cleaned.slice(Math.min(...starts), end + 1)) }
  } catch (error: any) {
    return { ok: false, error: error?.message || 'JSON non valido' }
  }
}

async function aiCall(action: 'chat' | 'json', payload: Record<string, unknown>) {
  if (action === 'chat') {
    const content = String(payload.content || '').trim()
    if (!content) throw new Error('Messaggio vuoto')
    return (await codingApi.aiChat({ content: content.slice(0, 8000), history: history(payload.history) })).data
  }
  const schema = payload.schema === undefined ? '' : (typeof payload.schema === 'string' ? payload.schema : JSON.stringify(payload.schema))
  const instruction = `${String(payload.prompt || '').slice(0, 12000)}\n\nRispondi SOLO con JSON valido${schema ? `, con esattamente questa struttura (schema o esempio): ${schema.slice(0, 4000)}` : ''}. Nessun testo, commento o markdown fuori dal JSON. Dentro le stringhe solo testo semplice leggibile: niente LaTeX (\\frac, $...$) né markdown; frazioni come 3/4.`
  let lastError = ''
  for (let attempt = 0; attempt < 2; attempt++) {
    const content = attempt === 0 ? instruction : `${instruction}\n\nIl tentativo precedente non era JSON valido (${lastError}). Restituisci solo il JSON.`
    const response = await codingApi.aiChat({ content, history: history(payload.history) })
    const parsed = parseLooseJson(String((response.data as { response?: string })?.response || ''))
    if (parsed.ok) return parsed.value
    lastError = parsed.error
  }
  throw new Error('Il modello non ha restituito JSON valido.')
}

/** Generated images live on the platform origin; the sandbox cannot load them, so they travel as a ~≤90 KB JPEG. */
// Shared with the draft preview: both hand the app the same compact JPEG data URL, which fits an `image` field.
export async function compactImage(url: string) {
  const source = url.startsWith('/') ? `${window.location.origin}${url}` : url
  let blob: Blob | null = null
  for (let attempt = 0; attempt < 10 && !blob; attempt++) {
    const response = await fetch(source, { credentials: 'include' }).catch(() => null)
    if (response?.ok) blob = await response.blob()
    else await new Promise((resolve) => setTimeout(resolve, 1500))
  }
  if (!blob) throw new Error('Immagine non disponibile')
  const bitmap = await createImageBitmap(blob)
  for (const [side, quality] of [[960, 0.78], [768, 0.7], [560, 0.65]] as const) {
    const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(bitmap.width * scale)
    canvas.height = Math.round(bitmap.height * scale)
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    const data = canvas.toDataURL('image/jpeg', quality)
    if (data.length <= 90000 || side === 560) return data
  }
  return ''
}

export default function VibePlatformFrame({ launch }: { launch: PlatformLaunch }) {
  // The trusted page shows the canvas link when the browser blocks the new tab.
  const [blockedLink, setBlockedLink] = useState<string | null>(null)
  const onBlockedLink = setBlockedLink
  const manage = launch.mode === 'admin'
  const platformApi = useMemo(() => createVibePlatformApi(launch.preview === true), [launch.preview])
  const frame = useRef<HTMLIFrameElement>(null)
  const nonce = useMemo(platformRequestId, [launch])
  const srcDoc = useMemo(() => documentSource(launch.bundle, nonce), [launch.bundle, nonce])

  useLayoutEffect(() => {
    let port: MessagePort | undefined
    let active = 0
    const bots = new Map<string, { conversationId: string | null; history: { role: string; content: string }[] }>()
    const run = async (action: string, payload: Record<string, unknown>) => {
      const id = launch.id
      if (action === 'me') return { role: launch.role, mode: launch.mode ?? 'app', name: launch.user?.name ?? '', key: launch.user?.key ?? '' }
      if (action === 'botInfo') return (await platformApi.teacherbotInfo(id, checked(payload.bot, idPattern))).data
      if (action === 'botReset') { bots.delete(checked(payload.bot, idPattern)); return null }
      if (action === 'botChat') {
        const bot = checked(payload.bot, idPattern)
        const content = String(payload.content || '').trim().slice(0, 8000)
        if (!content) throw new Error('Messaggio vuoto')
        const state = bots.get(bot) ?? { conversationId: null, history: [] }
        const { data } = await platformApi.teacherbotChat(id, bot, { content, conversation_id: state.conversationId, history: state.history.slice(-20) })
        bots.set(bot, { conversationId: data.conversation_id, history: [...state.history, { role: 'user', content }, { role: 'assistant', content: data.response }].slice(-24) })
        return { response: data.response }
      }
      if (action === 'canvasOpen') {
        // Opened now, while the click is still a user gesture; pointed at the board once the server created it.
        const tab = window.open('', '_blank')
        try {
          const items = Array.isArray(payload.items) ? payload.items.slice(0, 30) : []
          const { data } = await platformApi.openCanvas(id, { title: String(payload.title || tl('Approfondimento')).slice(0, 160), intro: typeof payload.intro === 'string' ? payload.intro.slice(0, 2000) : undefined, items })
          const url = new URL(data.url, window.location.origin).href
          if (tab) tab.location.href = url
          else onBlockedLink?.(url)
          return { url, opened: !!tab }
        } catch (cause) {
          tab?.close()
          throw cause
        }
      }
      if (action === 'chat' || action === 'json') return aiCall(action, payload)
      if (action === 'generateImage') {
        if (!manage) throw new Error('Generazione immagini disponibile solo nel pannello docente')
        const prompt = String(payload.prompt || '').trim().slice(0, 2000)
        if (!prompt) throw new Error('Descrizione immagine mancante')
        const result = (await llmApi.generateImage(prompt)).data as { image_url?: string }
        if (typeof result?.image_url !== 'string') throw new Error('Immagine non generata')
        // The sandbox only shows data:/blob: images: hand back a compact JPEG data URL that also fits in a record.
        return { image_url: await compactImage(result.image_url) }
      }
      if (manage && action === 'activity') return (await platformApi.activity(id)).data
      if (manage && action === 'events') return (await platformApi.events(id, Number(payload.offset) || 0, typeof payload.person === 'string' ? payload.person : undefined, typeof payload.action === 'string' ? payload.action : undefined)).data
      if (['loadData', 'saveData', 'deleteData'].includes(action)) {
        const key = checked(payload.key, /^[^\0]{1,200}$/u)
        if (action === 'loadData') return (await platformApi.loadState(id, key)).data
        if (action === 'deleteData') {
          await platformApi.deleteState(id, key)
          return {}
        }
        const serialized = JSON.stringify(payload.value ?? null)
        if (serialized.length > 200000) throw new Error('Valore di stato troppo grande')
        return (await platformApi.saveState(id, key, payload.value ?? null)).data
      }
      if (action === 'asset') return (await platformApi.asset(id, checked(payload.assetId, idPattern), manage)).data
      if (action === 'track') {
        if (payload.item !== undefined && typeof payload.item !== 'string') throw new Error('Evento non valido')
        const value = payload.value
        if (value !== undefined && value !== null && !['boolean', 'string', 'number'].includes(typeof value)) throw new Error('Evento non valido')
        await platformApi.track(id, checked(payload.event, keyPattern), payload.item as string | undefined, value as FieldValue | undefined)
        return null
      }
      const key = checked(payload.collection, keyPattern)
      switch (action) {
        case 'list':
          return (await platformApi.records(id, key, manage, Number(payload.offset) || 0)).data
        case 'save': {
          const values = payload.values
          if (!values || typeof values !== 'object' || Array.isArray(values) || JSON.stringify(values).length > 100000) throw new Error('Record non valido')
          // An id the app invented itself (not a platform UUID) means «new record»: create it, the reply carries the real id.
          const recordId = typeof payload.recordId === 'string' && idPattern.test(payload.recordId) ? payload.recordId : undefined
          const requestId = payload.requestId === undefined ? undefined : checked(payload.requestId, idPattern)
          return (await platformApi.save(id, key, values as PlatformValues, manage, recordId, requestId ?? platformRequestId(), payload.draft === true)).data
        }
        case 'remove':
          await platformApi.remove(id, key, checked(payload.recordId, idPattern), manage)
          return null
        case 'visibility':
          if (!manage || typeof payload.visible !== 'boolean') throw new Error('Operazione non disponibile')
          return (await platformApi.visibility(id, key, checked(payload.recordId, idPattern), payload.visible)).data
        case 'upload':
          if (!(payload.file instanceof Blob) || payload.file.size > 10 * 1024 * 1024) throw new Error('File non valido')
          return (await platformApi.upload(id, payload.file, String(payload.name || 'allegato').slice(0, 200), key)).data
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
  }, [launch, nonce, manage, platformApi, onBlockedLink])

  const iframe = <iframe ref={frame} srcDoc={srcDoc} sandbox="allow-scripts allow-downloads allow-forms" referrerPolicy="no-referrer"
    title={launch.title} className="min-h-0 w-full flex-1 border-0 bg-white" />
  // Same tree with or without the banner: the iframe must never remount (it would restart the app).
  return <>
    {blockedLink && <div role="status" className="flex flex-wrap items-center gap-2 bg-[var(--surface-base)] px-4 py-2 text-sm">
      <span>{tl('Il browser ha bloccato la nuova scheda.')}</span>
      <a href={blockedLink} target="_blank" rel="noreferrer" className="font-semibold underline" onClick={() => setBlockedLink(null)}>{tl('Apri il Canvas intelligente')}</a>
    </div>}
    {iframe}
  </>
}
