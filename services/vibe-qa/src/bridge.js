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
      var schema = window.__qaSchema || null;
      var collectionOf = function (key) { return schema && Array.isArray(schema.collections) ? schema.collections.find(function (c) { return c && c.key === key; }) : null; };
      var LIMITS = { text: 400, long_text: 16000 };
      function validate(key, values) {
        if (!schema) return null;
        var coll = collectionOf(key);
        if (!coll) return 'Raccolta non dichiarata in platform.json: ' + key;
        var fields = {};
        (coll.fields || []).forEach(function (f) { fields[f.key] = f; });
        var unknown = Object.keys(values).filter(function (k) { return !fields[k]; });
        if (unknown.length) return 'Campi non dichiarati in platform.json: ' + unknown.join(', ');
        for (var i = 0; i < (coll.fields || []).length; i++) {
          var f = coll.fields[i], v = values[f.key], name = (f.label || f.key) + ' (' + f.key + ')';
          if (v === null || v === undefined || (typeof v === 'string' && !v.trim())) { if (f.required && coll.mode === 'personal') return 'Campo obbligatorio: ' + (f.label || f.key); continue; }
          if (LIMITS[f.type]) {
            if (typeof v !== 'string') return name + ' è ' + f.type + ': serve una stringa' + (typeof v === 'object' ? ' — per elenchi o oggetti usa type json' : '');
            if (v.length > LIMITS[f.type]) return name + ' è ' + f.type + ': massimo ' + LIMITS[f.type] + ' caratteri, ricevuti ' + v.length + (/^[ \\t\\n]*[[{]/.test(v) ? ' — sono dati strutturati: usa type json senza JSON.stringify' : v.indexOf('data:') === 0 ? " — è un'immagine: usa type image" : '');
          } else if (f.type === 'number') { if (typeof v !== 'number' || !isFinite(v)) return name + ' è number: serve un numero'; }
          else if (f.type === 'boolean') { if (typeof v !== 'boolean') return name + ' è boolean: serve true o false'; }
          else if (f.type === 'json') {
            var parsed = v;
            if (typeof v === 'string') { try { parsed = JSON.parse(v); } catch (e) { return name + " è json: passa l'array o l'oggetto così com'è (senza JSON.stringify)"; } }
            if (typeof parsed !== 'object' || parsed === null) return name + ' è json: serve un array o un oggetto';
          } else if (f.type === 'image' && typeof v === 'string' && v.indexOf('data:') === 0) {
            // Same rule as the server: base64 png/jpeg/webp/gif, at most 600 KB (resize before saving).
            if (!/^data:image[/](png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(v)) return name + " è image: il data URL deve essere un'immagine png/jpeg/webp/gif in base64";
            if (v.length > 600000) return name + " è image: immagine troppo grande (" + Math.round(v.length / 1000) + ' KB, massimo 600): ridimensionala con un canvas prima di salvarla';
          } else if (typeof v !== 'string' || !isUuid(v)) {
            return name + ' è ' + f.type + ": serve l'id restituito da upload" + (f.type === 'image' ? ' oppure un data URL di immagine' : '');
          }
        }
        return null;
      }
      function normalize(key, values) {
        var coll = collectionOf(key), out = Object.assign({}, values);
        (coll && coll.fields || []).forEach(function (f) { if (f.type === 'json' && typeof out[f.key] === 'string' && out[f.key].trim()) out[f.key] = JSON.parse(out[f.key]); });
        return out;
      }
      var view = function (row) { return Object.assign({}, row, { own: mode === 'admin' ? row.owner === 'teacher' : row.owner === 'student' }); };
      return {
        list: async function (key) {
          rec('platform.list');
          var rows = (platformRecords.get(key) || []).filter(function (row) { return mode === 'admin' || row.published || row.owner === 'student'; });
          return { items: rows.map(view), has_more: false };
        },
        save: async function (key, values, options) {
          rec('platform.save');
          // Same rules as the Golinelli.ai server: a value the published platform refuses fails here too (and is logged).
          var problem = validate(key, values || {});
          if (problem) { console.error('[piattaforma] salvataggio rifiutato: ' + problem); throw new Error('[422] ' + problem); }
          values = normalize(key, values || {});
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
          rec('platform.upload');
          // Same rules as the server: the collection must have an image/file field; PNG, JPEG, WebP, PDF or UTF-8 text up to 10 MB.
          var coll = collectionOf(key), problem = null;
          if (schema && !coll) problem = 'Raccolta non dichiarata in platform.json: ' + key;
          else if (coll && !(coll.fields || []).some(function (f) { return f.type === 'image' || f.type === 'file'; })) problem = 'La raccolta ' + key + ' non accetta allegati: aggiungi un campo type image o file';
          else if (!file || typeof file.size !== 'number') problem = 'upload vuole un File (da <input type="file">)';
          else if (file.size > 10 * 1024 * 1024) problem = 'File oltre 10 MB';
          else if (!/^(image[/](png|jpeg|webp)|application[/]pdf|text[/](plain|csv))$/.test(file.type || '') && !/[.](png|jpe?g|webp|pdf|txt|csv)$/i.test(file.name || '')) problem = 'Formato supportato: PNG, JPEG, WebP, PDF e testo UTF-8';
          if (problem) { console.error('[piattaforma] caricamento rifiutato: ' + problem); throw new Error('[422] ' + problem); }
          var id = uuid(); platformAssets.set(id, file);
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
    // Rasterized like the real service (base64 JPEG), so saving it into an image field follows the server's rules.
    generateImage: function (a) {
      rec('generateImage');
      return new Promise(function (resolve) {
        var img = new Image();
        var done = function (url) { resolve({ image_url: url }); };
        img.onload = function () {
          try { var c = document.createElement('canvas'); c.width = 800; c.height = 600; c.getContext('2d').drawImage(img, 0, 0); done(c.toDataURL('image/jpeg', 0.7)); }
          catch (e) { done(svg(a && a.prompt)); }
        };
        img.onerror = function () { done(svg(a && a.prompt)); };
        img.src = svg(a && a.prompt);
      });
    },
    places: function (a) { rec('places'); return tick(30).then(function () { return [{ name: 'Luogo di prova', label: 'Luogo di prova, Milano', lat: 45.4642, lon: 9.19, type: 'place' }]; }); },
    speak: function () { rec('speak'); return Promise.resolve(); }, stopSpeaking: function () {}, listen: function () { rec('listen'); return Promise.resolve('testo di prova'); },
    me: function () { return window.__qaMode ? window.GolinelliAI.platform.me() : Promise.resolve({ name: 'Utente di prova', role: 'teacher' }); },
    saveData: function (a) { rec('saveData'); store[a.key] = a.value; return Promise.resolve({ key: a.key, value: a.value }); },
    loadData: function (a) { rec('loadData'); return Promise.resolve({ key: a.key, value: a.key in store ? store[a.key] : null }); },
    deleteData: function (a) { delete store[a.key]; return Promise.resolve({}); },
    auth: (function () {
      var users = {}, current = null;
      var view = function (u) { return u ? { id: u.id, username: u.username, name: u.name, profile: u.profile } : null; };
      return {
        register: function (a) {
          rec('auth.register'); a = a || {};
          var name = String(a.username || '').trim().toLowerCase();
          if (name.length < 2) return Promise.reject(new Error('Nome utente: da 2 a 80 caratteri, senza spazi'));
          if (String(a.password || '').length < 4) return Promise.reject(new Error('La password deve avere almeno 4 caratteri'));
          if (users[name]) return Promise.reject(new Error('Nome utente già registrato: scegline un altro o accedi'));
          users[name] = { id: 'acc-' + name, username: name, name: a.name || name, profile: a.profile || {}, password: String(a.password) };
          current = users[name]; return Promise.resolve(view(current));
        },
        login: function (a) {
          rec('auth.login'); a = a || {};
          var u = users[String(a.username || '').trim().toLowerCase()];
          if (!u || u.password !== String(a.password || '')) return Promise.reject(new Error('Nome utente o password non corretti'));
          current = u; return Promise.resolve(view(u));
        },
        logout: function () { current = null; return Promise.resolve(null); },
        current: function () { return Promise.resolve(view(current)); },
        updateProfile: function (a) {
          if (!current) return Promise.reject(new Error('Nessun utente collegato: chiama prima auth.login'));
          a = a || {}; if (a.name) current.name = a.name; if (a.profile) current.profile = Object.assign({}, current.profile, a.profile);
          return Promise.resolve(view(current));
        },
      };
    })(),
    files: (function () {
      var files = [];
      return {
        upload: function (f, o) {
          rec('files.upload');
          var done = function (url) {
            var item = { id: 'file-' + (files.length + 1), url: url, name: (o && o.name) || (f && f.name) || 'file', media_type: (f && f.type) || 'image/png', size_bytes: (f && f.size) || 0 };
            files.push(item); return item;
          };
          if (typeof f === 'string') return Promise.resolve(done(f));
          return new Promise(function (resolve) {
            try { var r = new FileReader(); r.onload = function () { resolve(done(String(r.result))); }; r.onerror = function () { resolve(done('data:image/png;base64,')); }; r.readAsDataURL(f); }
            catch (e) { resolve(done('data:image/png;base64,')); }
          });
        },
        list: function () { return Promise.resolve(files.slice()); },
        remove: function (id) { var k = (id && id.id) || id; files = files.filter(function (x) { return x.id !== k; }); return Promise.resolve({}); },
      };
    })(),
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
