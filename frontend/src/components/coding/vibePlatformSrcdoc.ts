/** srcdoc of the published platform sandbox: the app bundle plus the `window.GolinelliAI` bridge (MessagePort to the host).
 *  Kept dependency-free so a test can parse the generated scripts (an escaping slip here breaks every published app). */
import { MAP_RUNTIME_JS } from './vibeMapRuntime'
import { DEVICE_RUNTIME_JS } from './vibeDevice'
export const marker = 'golinelli-vibe-platform'

export function documentSource(bundle: { js: string; css: string }, nonce: string, hostOrigin: string = window.location.origin) {
  const js = bundle.js.replace(/<\/script/gi, '<\\/script')
  const css = bundle.css.replace(/<\/style/gi, '<\\/style')
  const origin = JSON.stringify(hostOrigin)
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
  // Same API as the Vibe Lab preview. Streaming arrives as one piece here (the host bridge is request/response).
  window.GolinelliAI.chatStream = async ({content, history = [], system, onToken} = {}) => {
    const result = await call("chat", {content: system ? system + "\\n\\n" + content : content, history}, 90000);
    const text = (result && result.response) || "";
    if (typeof onToken === "function") onToken(text, text);
    return {response: text};
  };
  window.GolinelliAI.vision = ({image, prompt} = {}) => call("vision", {image, prompt}, 90000);
  window.GolinelliAI.places = ({query, lat, lon, limit, country, zoom} = {}) => call("places", {query, lat, lon, limit, country, zoom}, 30000).then(r => (r && r.places) || []);
  // Real interactive map: tiles are fetched by the host through the platform tile proxy and arrive as data URLs.
  ${MAP_RUNTIME_JS}
  window.GolinelliAI.map = (container, options = {}) => golinelliMap(container, options, (z, x, y) => call("tile", {z, x, y}, 25000).then(r => (r && r.data) || ""));
  // Device access (GPS, motion sensors, camera frames, permissions) is done by the host page: this sandbox has an opaque origin.
  ${DEVICE_RUNTIME_JS}
  const device = golinelliDevice((op, payload, ms) => call("device", {op, payload}, ms));
  window.GolinelliAI.geo = device.geo;
  window.GolinelliAI.sensors = device.sensors;
  window.GolinelliAI.camera = device.camera;
  window.GolinelliAI.permissions = device.permissions;
  // Speech synthesis runs in the browser: no server round trip, no credits.
  window.GolinelliAI.speak = (text, options = {}) => new Promise((resolve, reject) => {
    const synth = window.speechSynthesis;
    if (!synth) { reject(new Error("Sintesi vocale non supportata da questo browser.")); return; }
    const utterance = new SpeechSynthesisUtterance(String(text || ""));
    utterance.lang = options.lang || "it-IT";
    utterance.rate = options.rate || 1;
    utterance.pitch = options.pitch || 1;
    utterance.onend = () => resolve();
    utterance.onerror = event => reject(new Error(event.error || "Lettura non riuscita."));
    synth.cancel();
    synth.speak(utterance);
  });
  window.GolinelliAI.stopSpeaking = () => { if (window.speechSynthesis) window.speechSynthesis.cancel(); };
})();
</script><script nonce="${nonce}">${js}</script></body></html>`
}

