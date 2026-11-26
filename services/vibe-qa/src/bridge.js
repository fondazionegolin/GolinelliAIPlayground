'use strict'
// Deterministic stand-in for window.GolinelliAI: the QA run checks the generated UI and logic, not the AI providers.
// Every call is recorded in window.__qaCalls so the report can show which platform services the app really used.
const BRIDGE = `
(function () {
  var calls = (window.__qaCalls = []);
  var store = {};
  var platformRecords = new Map(), platformAssets = new Map();
  var platformId = 0;
  function rec(name, args) { calls.push({ name: name, at: Date.now() }); }
  // Stand-in for a generated photo: a soft, text-free gradient so layout and crops can be judged (the real image arrives in production).
  function svg(label) {
    var h = 0, t = String(label || 'x'); for (var i = 0; i < t.length; i++) h = (h * 31 + t.charCodeAt(i)) % 360;
    var s = '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600" viewBox="0 0 800 600"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(' + h + ',28%,72%)"/><stop offset="1" stop-color="hsl(' + ((h + 40) % 360) + ',32%,46%)"/></linearGradient></defs><rect width="800" height="600" fill="url(#g)"/><circle cx="560" cy="210" r="140" fill="rgba(255,255,255,0.16)"/><circle cx="250" cy="440" r="190" fill="rgba(0,0,0,0.10)"/></svg>';
    return 'data:image/svg+xml;utf8,' + encodeURIComponent(s);
  }
  var tick = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
  window.GolinelliAI = {
    // Same semantics as the published platform: window.__qaMode = 'app' (student) | 'admin' (teacher panel), shared
    // records seeded from window.__qaSeed. Content saved by the teacher is live unless {draft:true}; edits keep the
    // visibility; students list only visible records plus their own.
    platform: (function () {
      var mode = window.__qaMode === 'admin' ? 'admin' : 'app';
      var seed = window.__qaSeed || {};
      Object.keys(seed).forEach(function (key) { platformRecords.set(key, seed[key].slice()); });
      window.__qaStore = platformRecords;
      var uuid = function () { return 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, function () { return (Math.random() * 16 | 0).toString(16); }); };
      var isUuid = function (v) { return typeof v === 'string' && /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v); };
      var view = function (row) { return Object.assign({}, row, { own: mode === 'admin' ? row.owner === 'teacher' : row.owner === 'student' }); };
      return {
        list: async function (key) {
          rec('platform.list');
          var rows = (platformRecords.get(key) || []).filter(function (row) { return mode === 'admin' || row.published || row.owner === 'student'; });
          return { items: rows.map(view), has_more: false };
        },
        save: async function (key, values, options) {
          rec('platform.save');
          options = options || {};
          var rows = platformRecords.get(key) || [];
          var id = isUuid(options.id) ? options.id : null;
          var existing = id ? rows.find(function (row) { return row.id === id; }) : null;
          var record = existing
            ? Object.assign({}, existing, { values: values, updated_at: new Date().toISOString() })
            : { id: id || uuid(), values: values, owner: mode === 'admin' ? 'teacher' : 'student', author: mode === 'admin' ? 'Docente' : 'Studente di prova',
                published: mode === 'admin' ? options.draft !== true : false, updated_at: new Date().toISOString() };
          platformRecords.set(key, [record].concat(rows.filter(function (row) { return row.id !== record.id; })));
          return view(record);
        },
        remove: async function (key, id) { rec('platform.remove'); platformRecords.set(key, (platformRecords.get(key) || []).filter(function (row) { return row.id !== id; })); },
        publish: async function (key, id, visible) {
          rec('platform.publish');
          if (mode !== 'admin') throw new Error('[403] Operazione non disponibile');
          var row = (platformRecords.get(key) || []).find(function (item) { return item.id === id; });
          if (!row) throw new Error('[404] Record non disponibile');
          row.published = visible !== false; return view(row);
        },
        activity: async function () { rec('platform.activity'); if (mode !== 'admin') throw new Error('[403] Operazione non disponibile'); return [{ key: 's1', name: 'Studente di prova', opens: 3, events: 5, last_at: new Date().toISOString() }]; },
        events: async function () { rec('platform.events'); if (mode !== 'admin') throw new Error('[403] Operazione non disponibile'); return { items: [], has_more: false }; },
        upload: async function (key, file) {
          rec('platform.upload'); var id = uuid(); platformAssets.set(id, file);
          return { id: id, name: file.name, media_type: file.type };
        },
        mediaUrl: async function (id) { rec('platform.mediaUrl'); return URL.createObjectURL(platformAssets.get(id)); },
        track: async function () { rec('platform.track'); },
        me: async function () { return { role: mode === 'admin' ? 'owner' : 'participant', mode: mode, name: mode === 'admin' ? 'Docente' : 'Studente di prova' }; },
      };
    })(),
    chat: function (a) { rec('chat'); return tick(30).then(function () { return { response: 'Risposta di prova dell\\'assistente.' }; }); },
    chatStream: function (a) { rec('chatStream'); var t = 'Risposta di prova dell\\'assistente.'; if (a && a.onToken) a.onToken(t, t); return tick(30).then(function () { return { response: t }; }); },
    json: function (a) { rec('json'); return tick(30).then(function () { return { items: [], text: 'dato di prova', ok: true }; }); },
    vision: function (a) { rec('vision'); return tick(30).then(function () { return { response: 'Descrizione di prova dell\\'immagine.' }; }); },
    generateImage: function (a) { rec('generateImage'); return tick(40).then(function () { return { image_url: svg(a && a.prompt) }; }); },
    places: function (a) { rec('places'); return tick(30).then(function () { return [{ name: 'Luogo di prova', label: 'Luogo di prova, Milano', lat: 45.4642, lon: 9.19, type: 'place' }]; }); },
    speak: function () { rec('speak'); return Promise.resolve(); }, stopSpeaking: function () {}, listen: function () { rec('listen'); return Promise.resolve('testo di prova'); },
    me: function () { return window.__qaMode ? window.GolinelliAI.platform.me() : Promise.resolve({ name: 'Utente di prova', role: 'teacher' }); },
    saveData: function (a) { rec('saveData'); store[a.key] = a.value; return Promise.resolve({ key: a.key, value: a.value }); },
    loadData: function (a) { rec('loadData'); return Promise.resolve({ key: a.key, value: a.key in store ? store[a.key] : null }); },
    deleteData: function (a) { delete store[a.key]; return Promise.resolve({}); },
    shared: { get: function () { return Promise.resolve(null); }, set: function (k, v) { return Promise.resolve(v); }, append: function (k, v) { return Promise.resolve([v]); }, subscribe: function () { return function () {}; } },
    media: {
      camera: function () { rec('camera'); return Promise.reject(new Error('Camera non disponibile nel test automatico')); },
      microphone: function () { rec('microphone'); return Promise.reject(new Error('Microfono non disponibile nel test automatico')); },
      cameraAndMicrophone: function () { return Promise.reject(new Error('Camera non disponibile nel test automatico')); },
      attach: function () { return Promise.resolve(); },
    },
    ml: { face: function () { return Promise.reject(new Error('ML non disponibile nel test automatico')); }, hand: function () { return Promise.reject(new Error('ML non disponibile nel test automatico')); }, pose: function () { return Promise.reject(new Error('ML non disponibile nel test automatico')); } },
  };
  window.GolinelliML = { load: function () { return Promise.reject(new Error('ML non disponibile nel test automatico')); } };
})();
`
module.exports = { BRIDGE }
