/** Device access (GPS, motion/compass sensors, camera frames) for Vibe Lab apps.
 *
 *  Published apps run in a `sandbox` iframe WITHOUT allow-same-origin (opaque origin): browsers refuse geolocation,
 *  camera and motion sensors there whatever `allow` says. So the HOST page (real origin, real permission prompts) does the
 *  work and the app talks to it through the bridge: `GolinelliAI.geo / sensors / camera / permissions`.
 *  The same path serves the draft preview, so an app behaves identically before and after publishing. */

export const DEVICE_RUNTIME_JS = String.raw`
function golinelliDevice(call) {
  function sleep(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); }
  // Only plain data can cross postMessage: callbacks (onError, onFrame...) and DOM nodes in the options would throw DataCloneError.
  function plain(o) {
    var out = {};
    if (!o || typeof o !== 'object') return out;
    Object.keys(o).forEach(function (k) { var v = o[k]; var t = typeof v; if (v === null || t === 'string' || t === 'number' || t === 'boolean') out[k] = v; });
    return out;
  }
  function poll(read, cb, o) {
    var alive = true, ms = (o && o.intervalMs) || 1000;
    (async function loop() {
      while (alive) {
        try { var value = await read(); if (alive && value) cb(value); }
        catch (error) { if (o && typeof o.onError === 'function') o.onError(error); else if (alive && o && o.stopOnError !== false) { alive = false; } }
        await sleep(ms);
      }
    })();
    return function stop() { alive = false; };
  }
  var geo = {
    get: function (o) { return call('geo.get', plain(o), 45000); },
    watch: function (cb, o) { o = o || {}; return poll(function () { return call('geo.get', plain(o), 45000); }, cb, { intervalMs: o.intervalMs || 2000, onError: o.onError, stopOnError: false }); },
    distance: function (a, b) {
      var R = 6371000, rad = Math.PI / 180, dLat = (b.lat - a.lat) * rad, dLon = (b.lon - a.lon) * rad;
      var h = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
      return 2 * R * Math.asin(Math.sqrt(h));
    },
    bearing: function (a, b) {
      var rad = Math.PI / 180, dLon = (b.lon - a.lon) * rad, y = Math.sin(dLon) * Math.cos(b.lat * rad);
      var x = Math.cos(a.lat * rad) * Math.sin(b.lat * rad) - Math.sin(a.lat * rad) * Math.cos(b.lat * rad) * Math.cos(dLon);
      return (Math.atan2(y, x) / rad + 360) % 360;
    },
  };
  function sensor(kind) {
    return {
      read: function () { return call('sensor.read', { kind: kind }, 15000); },
      watch: function (cb, o) { o = o || {}; return poll(function () { return call('sensor.read', { kind: kind }, 15000); }, cb, { intervalMs: o.intervalMs || 100, onError: o.onError }); },
    };
  }
  var sensors = { orientation: sensor('orientation'), motion: sensor('motion') };
  var camera = {
    start: function (o) { return call('camera.start', plain(o), 45000); },
    frame: function (o) { return call('camera.frame', plain(o), 15000).then(function (r) { return r && r.image; }); },
    stop: function () { return call('camera.stop', {}, 8000); },
    attach: async function (canvas, o) {
      o = o || {};
      var target = typeof canvas === 'string' ? document.querySelector(canvas) : canvas;
      if (!target) throw new Error('camera.attach(): canvas non trovato');
      await call('camera.start', plain(o), 45000);
      var ctx = target.getContext('2d'), alive = true, busy = false, ms = Math.round(1000 / (o.fps || 8));
      (async function loop() {
        while (alive) {
          if (!busy) {
            busy = true;
            try {
              var res = await call('camera.frame', { maxWidth: o.maxWidth || 640, quality: o.quality || 0.7 }, 15000);
              if (alive && res && res.image) {
                var img = new Image();
                await new Promise(function (ok, ko) { img.onload = ok; img.onerror = ko; img.src = res.image; });
                if (target.width !== img.width) { target.width = img.width; target.height = img.height; }
                ctx.save();
                if (o.mirror) { ctx.translate(target.width, 0); ctx.scale(-1, 1); }
                ctx.drawImage(img, 0, 0);
                ctx.restore();
                if (typeof o.onFrame === 'function') o.onFrame(ctx, target, res.image);
              }
            } catch (error) { if (typeof o.onError === 'function') o.onError(error); else { alive = false; } }
            busy = false;
          }
          await sleep(ms);
        }
      })();
      return { stop: function () { alive = false; return call('camera.stop', {}, 8000).catch(function () {}); } };
    },
  };
  var permissions = { request: function (kinds) { return call('permissions.request', { kinds: (Array.isArray(kinds) ? kinds : [kinds || 'geo']).map(String) }, 120000); } };
  return { geo: geo, sensors: sensors, camera: camera, permissions: permissions };
}
`

// ---------------------------------------------------------------- host side

const MESSAGES = {
  denied: (what: string) => `${what} non autorizzata. Tocca il lucchetto accanto all'indirizzo del sito, consenti l'accesso e riprova.`,
  insecure: 'Il browser permette posizione, fotocamera e sensori solo su connessioni sicure (https).',
}

async function geoError(error: any): Promise<Error> {
  if (!window.isSecureContext) return new Error(MESSAGES.insecure)
  let state = ''
  try { state = (await (navigator as any).permissions?.query({ name: 'geolocation' }))?.state || '' } catch { /* Safari < 16 */ }
  const ua = navigator.userAgent
  const inApp = /FBAN|FBAV|Instagram|Line\/|MicroMessenger|WhatsApp|Teams|GSA\/|CriOS.*Mobile.*Version/i.test(ua) && /iPhone|iPad/.test(ua)
  if (error && error.code === 1) {
    const where = /iPhone|iPad/.test(ua)
      ? ` Su iPhone: Impostazioni → Privacy e sicurezza → Localizzazione (attiva) → Siti web di Safari → «Chiedi» o «Consenti»; poi in Safari tocca «aA» → Impostazioni sito web → Posizione → «Consenti».${inApp ? ' Se hai aperto il link da un\'altra app (WhatsApp, Teams…), aprilo in Safari.' : ''}`
      : ' Tocca il lucchetto accanto all\'indirizzo del sito, consenti la posizione e riprova.'
    return new Error(`La posizione è bloccata dal browser${state ? ` (stato: ${state})` : ''}.${where}`)
  }
  if (error && error.code === 2) return new Error('Posizione non disponibile: controlla che il GPS del dispositivo sia acceso e di essere all\'aperto.')
  if (error && error.code === 3) return new Error('Posizione non trovata in tempo: riprova all\'aperto.')
  return new Error((error && error.message) || 'Posizione non disponibile.')
}

function getPosition(options: any): Promise<any> {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) { reject(new Error('Questo browser non supporta la posizione.')); return }
    navigator.geolocation.getCurrentPosition((p) => resolve({
      lat: p.coords.latitude, lon: p.coords.longitude, accuracy: p.coords.accuracy,
      altitude: p.coords.altitude, heading: p.coords.heading, speed: p.coords.speed, timestamp: p.timestamp,
    }), (e) => { geoError(e).then(reject) }, {
      enableHighAccuracy: options?.highAccuracy !== false,
      maximumAge: typeof options?.maxAgeMs === 'number' ? options.maxAgeMs : 1500,
      timeout: 30000,
    })
  })
}

// --- motion / orientation: latest event, listeners removed when nobody reads for a while
type SensorKind = 'orientation' | 'motion'
const latest: Record<SensorKind, any> = { orientation: null, motion: null }
const sensorTimers: Partial<Record<SensorKind, ReturnType<typeof setTimeout>>> = {}
const sensorHandlers: Partial<Record<SensorKind, (event: any) => void>> = {}

function onOrientation(event: any) {
  const compass = typeof event.webkitCompassHeading === 'number' ? event.webkitCompassHeading
    : (event.absolute && typeof event.alpha === 'number' ? (360 - event.alpha) % 360 : null)
  latest.orientation = { alpha: event.alpha, beta: event.beta, gamma: event.gamma, absolute: !!event.absolute, heading: compass }
}
function onMotion(event: any) {
  latest.motion = {
    acceleration: event.acceleration ? { x: event.acceleration.x, y: event.acceleration.y, z: event.acceleration.z } : null,
    accelerationIncludingGravity: event.accelerationIncludingGravity ? { x: event.accelerationIncludingGravity.x, y: event.accelerationIncludingGravity.y, z: event.accelerationIncludingGravity.z } : null,
    rotationRate: event.rotationRate ? { alpha: event.rotationRate.alpha, beta: event.rotationRate.beta, gamma: event.rotationRate.gamma } : null,
  }
}

function sensorPermissionApi(kind: SensorKind): any {
  const w = window as any
  return kind === 'orientation' ? w.DeviceOrientationEvent : w.DeviceMotionEvent
}
function needsSensorGesture(kind: SensorKind) {
  const api = sensorPermissionApi(kind)
  return !!api && typeof api.requestPermission === 'function'
}
async function requestSensor(kind: SensorKind) {
  const api = sensorPermissionApi(kind)
  if (api && typeof api.requestPermission === 'function') {
    const state = await api.requestPermission()
    if (state !== 'granted') throw new Error(MESSAGES.denied('L\'accesso ai sensori di movimento'))
  }
}

function startSensor(kind: SensorKind) {
  if (!sensorHandlers[kind]) {
    const handler = kind === 'orientation' ? onOrientation : onMotion
    const eventName = kind === 'orientation' ? ('ondeviceorientationabsolute' in window ? 'deviceorientationabsolute' : 'deviceorientation') : 'devicemotion'
    sensorHandlers[kind] = handler
    window.addEventListener(eventName, handler as any)
    ;(handler as any).eventName = eventName
  }
  clearTimeout(sensorTimers[kind])
  sensorTimers[kind] = setTimeout(() => stopSensor(kind), 30000)
}
function stopSensor(kind: SensorKind) {
  const handler = sensorHandlers[kind] as any
  if (handler) window.removeEventListener(handler.eventName, handler)
  delete sensorHandlers[kind]
  latest[kind] = null
}

async function readSensor(kind: SensorKind) {
  if (!window.isSecureContext) throw new Error(MESSAGES.insecure)
  if (needsSensorGesture(kind) && !sensorHandlers[kind]) {
    // iOS: the permission prompt needs a tap, so ask with an explicit button.
    await askWithButton(['sensors'])
  }
  startSensor(kind)
  for (let i = 0; i < 15 && !latest[kind]; i++) await new Promise((r) => setTimeout(r, 100))
  if (!latest[kind]) throw new Error('Questo dispositivo non ha i sensori di movimento/bussola (sul computer di solito mancano): prova da telefono o tablet.')
  return latest[kind]
}

// --- camera frames
let cameraStream: MediaStream | null = null
let cameraVideo: HTMLVideoElement | null = null
let cameraFacing = ''
let cameraIdle: ReturnType<typeof setTimeout> | undefined

function stopCamera() {
  clearTimeout(cameraIdle)
  cameraStream?.getTracks().forEach((t) => t.stop())
  cameraStream = null
  if (cameraVideo) { cameraVideo.srcObject = null; cameraVideo.remove() }
  cameraVideo = null
}
function touchCamera() {
  clearTimeout(cameraIdle)
  cameraIdle = setTimeout(stopCamera, 8000)   // the app stopped asking for frames: turn the camera light off
}
async function startCamera(options: any) {
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) throw new Error(MESSAGES.insecure)
  const facing = options?.facingMode === 'user' ? 'user' : 'environment'
  if (cameraStream && cameraFacing === facing && cameraStream.active) { touchCamera(); return { ok: true } }
  stopCamera()
  try {
    cameraStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: facing }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false })
  } catch (error: any) {
    if (error?.name === 'NotAllowedError' || error?.name === 'SecurityError') throw new Error(MESSAGES.denied('La fotocamera'))
    if (error?.name === 'NotFoundError') throw new Error('Nessuna fotocamera trovata su questo dispositivo.')
    if (error?.name === 'NotReadableError') throw new Error('La fotocamera è usata da un\'altra app: chiudila e riprova.')
    throw new Error(error?.message || 'Fotocamera non disponibile.')
  }
  cameraFacing = facing
  cameraVideo = document.createElement('video')
  cameraVideo.playsInline = true
  cameraVideo.muted = true
  cameraVideo.style.cssText = 'position:fixed;width:1px;height:1px;opacity:0;pointer-events:none;left:0;top:0'
  document.body.appendChild(cameraVideo)
  cameraVideo.srcObject = cameraStream
  await cameraVideo.play()
  touchCamera()
  return { ok: true }
}
async function cameraFrame(options: any) {
  if (!cameraStream || !cameraVideo) await startCamera({ facingMode: cameraFacing || 'environment' })
  const video = cameraVideo!
  if (!video.videoWidth) await new Promise((r) => setTimeout(r, 200))
  if (!video.videoWidth) throw new Error('La fotocamera non è ancora pronta.')
  const maxWidth = Math.max(160, Math.min(Number(options?.maxWidth) || 640, 1280))
  const scale = Math.min(1, maxWidth / video.videoWidth)
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(video.videoWidth * scale)
  canvas.height = Math.round(video.videoHeight * scale)
  canvas.getContext('2d')!.drawImage(video, 0, 0, canvas.width, canvas.height)
  touchCamera()
  return { image: canvas.toDataURL('image/jpeg', Math.max(0.3, Math.min(Number(options?.quality) || 0.7, 0.92))), width: canvas.width, height: canvas.height }
}

// --- one explicit button that grants everything the app needs (also gives iOS the tap it requires for motion sensors)
type PermissionKind = 'geo' | 'camera' | 'sensors'
const LABELS: Record<PermissionKind, string> = { geo: 'la posizione (GPS)', camera: 'la fotocamera', sensors: 'i sensori di movimento e la bussola' }
let askQueue: Promise<unknown> = Promise.resolve()

function askWithButton(kinds: PermissionKind[]): Promise<Record<string, string>> {
  const run = () => new Promise<Record<string, string>>((resolve) => {
    const bar = document.createElement('div')
    bar.setAttribute('role', 'dialog')
    bar.style.cssText = 'position:fixed;left:50%;bottom:20px;transform:translateX(-50%);z-index:2147483000;max-width:min(92vw,460px);display:flex;flex-wrap:wrap;gap:12px;align-items:center;justify-content:space-between;padding:14px 16px;border-radius:16px;background:#111827;color:#fff;font:14px/1.4 system-ui,sans-serif;box-shadow:0 10px 30px rgba(0,0,0,.35)'
    const text = document.createElement('span')
    text.textContent = `L'app vuole usare ${kinds.map((k) => LABELS[k]).join(', ')}. Tocca Consenti, poi conferma nella finestra del browser.`
    const button = document.createElement('button')
    button.textContent = 'Consenti'
    button.style.cssText = 'border:0;border-radius:10px;padding:9px 18px;font:600 14px system-ui,sans-serif;background:#fff;color:#111827;cursor:pointer'
    bar.append(text, button)
    document.body.appendChild(bar)
    button.onclick = async () => {
      button.disabled = true
      const result: Record<string, string> = {}
      // sensors first and synchronously from the tap: iOS only honours requestPermission inside the gesture.
      const order: PermissionKind[] = ['sensors', 'geo', 'camera']
      for (const kind of order.filter((k) => kinds.includes(k))) {
        try {
          if (kind === 'sensors') { await requestSensor('orientation'); result.sensors = 'granted' }
          else if (kind === 'geo') { await getPosition({}); result.geo = 'granted' }
          else { await startCamera({}); stopCamera(); result.camera = 'granted' }
        } catch (error: any) { result[kind] = `denied: ${error?.message || ''}` }
      }
      bar.remove()
      resolve(result)
    }
  })
  const next = askQueue.then(run, run)
  askQueue = next
  return next
}

export async function requestDevicePermissions(kinds: unknown): Promise<Record<string, string>> {
  const wanted = (Array.isArray(kinds) ? kinds : [kinds]).map((k) => (k === 'gps' || k === 'location' || k === 'position' ? 'geo' : k === 'motion' || k === 'orientation' || k === 'compass' ? 'sensors' : k))
    .filter((k): k is PermissionKind => k === 'geo' || k === 'camera' || k === 'sensors')
  return askWithButton(Array.from(new Set(wanted)))
}

export async function handleDeviceAction(payload: any): Promise<any> {
  const op = String(payload?.op || '')
  const args = payload?.payload || {}
  if (op === 'geo.get') return getPosition(args)
  if (op === 'sensor.read') return readSensor(args.kind === 'motion' ? 'motion' : 'orientation')
  if (op === 'camera.start') return startCamera(args)
  if (op === 'camera.frame') return cameraFrame(args)
  if (op === 'camera.stop') { stopCamera(); return { ok: true } }
  if (op === 'permissions.request') return requestDevicePermissions(args.kinds)
  throw new Error('Operazione dispositivo non riconosciuta')
}

/** Release camera and sensors (called when the app frame goes away). */
export function stopAllDevices() {
  stopCamera()
  stopSensor('orientation')
  stopSensor('motion')
}
