/** Dependency-free slippy-map renderer shared by every Vibe Lab runtime (draft preview bridge and published srcdoc sandbox).
 *
 *  Why it exists: generated apps run in sandboxes without network access to tile servers (CSP `img-src data: blob:`, no Referer),
 *  so Leaflet + tile.openstreetmap.org never worked reliably. Here tiles are fetched by the HOST through the platform tile proxy
 *  (`/coding/ai/tiles`) and handed to the sandbox as data URLs, so a map works everywhere with zero setup.
 *
 *  The source is a plain-JS string (ES5-ish, no template literals, no `</script`) so it can be interpolated into both
 *  the Sandpack bridge file and the srcdoc script. It defines `golinelliMap(container, options, fetchTile)`. */
export const MAP_RUNTIME_JS = String.raw`
function golinelliMap(container, options, fetchTile) {
  options = options || {};
  var TILE = 256, MAXZ = 19, MINZ = 2;
  var root = typeof container === 'string' ? document.querySelector(container) : container;
  if (!root) throw new Error('map(): contenitore non trovato');
  var state = { lat: 45.0, lon: 9.0, zoom: 13 };
  var markers = [], routes = [], tiles = {}, cache = {}, cacheKeys = [], destroyed = false, listeners = {};
  var NS = 'http://www.w3.org/2000/svg';

  root.innerHTML = '';
  if (getComputedStyle(root).position === 'static') root.style.position = 'relative';
  if (!root.style.minHeight && root.clientHeight < 80) root.style.minHeight = '320px';
  root.style.overflow = 'hidden';
  root.style.touchAction = 'none';
  root.style.userSelect = 'none';
  root.style.background = '#e8eaed';
  root.style.cursor = 'grab';

  function el(tag, css, parent) {
    var node = document.createElement(tag);
    if (css) node.style.cssText = css;
    if (parent) parent.appendChild(node);
    return node;
  }
  var tileLayer = el('div', 'position:absolute;left:0;top:0;width:100%;height:100%;', root);
  var svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('style', 'position:absolute;left:0;top:0;width:100%;height:100%;pointer-events:none;overflow:visible');
  root.appendChild(svg);
  var markerLayer = el('div', 'position:absolute;left:0;top:0;width:100%;height:100%;pointer-events:none;', root);
  var popup = el('div', 'position:absolute;display:none;max-width:240px;padding:8px 10px;background:#fff;color:#111;border-radius:10px;font:13px/1.35 system-ui,sans-serif;box-shadow:0 4px 16px rgba(0,0,0,.28);pointer-events:auto;z-index:30;transform:translate(-50%,-100%);', root);
  var credit = el('div', 'position:absolute;right:0;bottom:0;padding:2px 6px;background:rgba(255,255,255,.85);font:11px system-ui,sans-serif;color:#333;z-index:20;border-top-left-radius:6px;', root);
  credit.textContent = '© OpenStreetMap';
  var buttons = el('div', 'position:absolute;left:10px;top:10px;display:flex;flex-direction:column;gap:6px;z-index:20;', root);
  function button(label, title, handler) {
    var b = el('button', 'width:34px;height:34px;border:0;border-radius:8px;background:#fff;color:#111;font:600 20px system-ui,sans-serif;box-shadow:0 1px 6px rgba(0,0,0,.3);cursor:pointer;line-height:1;padding:0;', buttons);
    b.type = 'button'; b.textContent = label; b.title = title; b.setAttribute('aria-label', title);
    b.addEventListener('pointerdown', function (e) { e.stopPropagation(); });
    b.addEventListener('click', function (e) { e.stopPropagation(); handler(); });
    return b;
  }
  button('+', 'Ingrandisci', function () { zoomBy(1); });
  button('−', 'Riduci', function () { zoomBy(-1); });

  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function project(lat, lon, z) {
    var scale = TILE * Math.pow(2, z), s = Math.sin(clamp(lat, -85.05, 85.05) * Math.PI / 180);
    return { x: (lon + 180) / 360 * scale, y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * scale };
  }
  function unproject(x, y, z) {
    var scale = TILE * Math.pow(2, z), n = Math.PI - 2 * Math.PI * y / scale;
    return { lat: 180 / Math.PI * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n))), lon: x / scale * 360 - 180 };
  }
  function size() { return { w: root.clientWidth || 600, h: root.clientHeight || 400 }; }
  function emit(name, payload) { (listeners[name] || []).forEach(function (fn) { try { fn(payload); } catch (e) {} }); if (typeof options['on' + name] === 'function') { try { options['on' + name](payload); } catch (e) {} } }

  function loadTile(img, z, x, y) {
    var n = Math.pow(2, z), wx = ((x % n) + n) % n, key = z + '/' + wx + '/' + y;
    if (cache[key]) { img.src = cache[key]; return; }
    fetchTile(z, wx, y).then(function (dataUrl) {
      if (!dataUrl) return;
      cache[key] = dataUrl; cacheKeys.push(key);
      if (cacheKeys.length > 500) delete cache[cacheKeys.shift()];
      if (!destroyed && img.parentNode) img.src = dataUrl;
    }).catch(function () { img.style.background = '#dfe3e8'; });
  }

  function render() {
    if (destroyed) return;
    var sz = size(), z = state.zoom, c = project(state.lat, state.lon, z);
    var left = c.x - sz.w / 2, top = c.y - sz.h / 2;
    var n = Math.pow(2, z), needed = {};
    for (var ty = Math.floor(top / TILE); ty <= Math.floor((top + sz.h) / TILE); ty++) {
      if (ty < 0 || ty >= n) continue;
      for (var tx = Math.floor(left / TILE); tx <= Math.floor((left + sz.w) / TILE); tx++) {
        var key = z + '/' + tx + '/' + ty;
        needed[key] = true;
        var img = tiles[key];
        if (!img) {
          img = el('img', 'position:absolute;width:' + TILE + 'px;height:' + TILE + 'px;max-width:none;pointer-events:none;', tileLayer);
          img.draggable = false; img.alt = '';
          tiles[key] = img;
          loadTile(img, z, tx, ty);
        }
        img.style.left = Math.round(tx * TILE - left) + 'px';
        img.style.top = Math.round(ty * TILE - top) + 'px';
      }
    }
    for (var k in tiles) if (!needed[k]) { var old = tiles[k]; if (old.parentNode) old.parentNode.removeChild(old); delete tiles[k]; }
    // routes
    while (svg.firstChild) svg.removeChild(svg.firstChild);
    routes.forEach(function (route) {
      var pts = (route.points || []).map(function (p) { var q = project(p[0], p[1], z); return (q.x - left).toFixed(1) + ',' + (q.y - top).toFixed(1); });
      if (pts.length < 2) return;
      var line = document.createElementNS(NS, 'polyline');
      line.setAttribute('points', pts.join(' '));
      line.setAttribute('fill', 'none'); line.setAttribute('stroke', route.color || '#2563eb');
      line.setAttribute('stroke-width', String(route.width || 5)); line.setAttribute('stroke-linecap', 'round'); line.setAttribute('stroke-linejoin', 'round');
      line.setAttribute('stroke-opacity', '0.85');
      if (route.dashed) line.setAttribute('stroke-dasharray', '10 8');
      svg.appendChild(line);
    });
    // markers
    markers.forEach(function (m) {
      var p = project(m.lat, m.lon, z), x = p.x - left, y = p.y - top;
      m.node.style.display = (x < -60 || y < -80 || x > sz.w + 60 || y > sz.h + 60) ? 'none' : 'block';
      m.node.style.transform = 'translate(' + (x - 15) + 'px,' + (y - 40) + 'px)';
    });
    if (popup.style.display !== 'none' && popup._marker) placePopup(popup._marker);
  }

  function placePopup(m) {
    var sz = size(), z = state.zoom, c = project(state.lat, state.lon, z), p = project(m.lat, m.lon, z);
    popup.style.left = (p.x - c.x + sz.w / 2) + 'px';
    popup.style.top = (p.y - c.y + sz.h / 2 - 42) + 'px';
  }
  function showPopup(m) {
    var text = m.popup || m.label;
    if (!text) { popup.style.display = 'none'; popup._marker = null; return; }
    popup.textContent = String(text);
    popup.style.display = 'block'; popup._marker = m; placePopup(m);
  }
  function hidePopup() { popup.style.display = 'none'; popup._marker = null; }

  function addMarkerNode(m) {
    var node = el('div', 'position:absolute;left:0;top:0;width:30px;height:40px;pointer-events:auto;cursor:pointer;will-change:transform;', markerLayer);
    var color = m.color || '#e11d48';
    node.innerHTML = '<svg width="30" height="40" viewBox="0 0 30 40" style="display:block;filter:drop-shadow(0 2px 2px rgba(0,0,0,.35))"><path d="M15 39C15 39 2 24 2 14.5C2 7 8 1 15 1s13 6 13 13.5C28 24 15 39 15 39z" fill="' + color + '" stroke="#fff" stroke-width="2"/><circle cx="15" cy="14.5" r="5.5" fill="#fff"/></svg>';
    if (m.icon) {
      var glyph = el('div', 'position:absolute;left:0;top:6px;width:30px;text-align:center;font:15px/18px system-ui,sans-serif;', node);
      glyph.textContent = String(m.icon).slice(0, 2);
      node.firstChild.querySelector('circle').setAttribute('fill', '#fff');
    }
    if (m.label) node.title = String(m.label);
    node.addEventListener('pointerdown', function (e) { e.stopPropagation(); });
    node.addEventListener('click', function (e) {
      e.stopPropagation();
      showPopup(m);
      emit('markerclick', m.data || m);
    });
    m.node = node;
  }

  function normMarker(m) {
    var out = { lat: Number(m.lat), lon: Number(m.lon !== undefined ? m.lon : m.lng), label: m.label || m.title || m.name || '', popup: m.popup || m.description || '', color: m.color, icon: m.icon || m.emoji, id: m.id, data: m };
    return out;
  }

  var api = {
    setView: function (center, zoom) {
      if (center) { state.lat = clamp(Number(center.lat !== undefined ? center.lat : center[0]), -85, 85); state.lon = Number(center.lon !== undefined ? center.lon : (center.lng !== undefined ? center.lng : center[1])); }
      if (zoom !== undefined) state.zoom = clamp(Math.round(zoom), MINZ, MAXZ);
      render(); return api;
    },
    getCenter: function () { return { lat: state.lat, lon: state.lon }; },
    getZoom: function () { return state.zoom; },
    setMarkers: function (list) {
      markers.forEach(function (m) { if (m.node.parentNode) m.node.parentNode.removeChild(m.node); });
      markers = [];
      (list || []).forEach(function (item) { api.addMarker(item, true); });
      render(); return api;
    },
    addMarker: function (item, skipRender) {
      var m = normMarker(item || {});
      if (!isFinite(m.lat) || !isFinite(m.lon)) return api;
      addMarkerNode(m); markers.push(m);
      if (!skipRender) render();
      return api;
    },
    clearMarkers: function () { return api.setMarkers([]); },
    setRoute: function (points, style) {
      routes = (points && points.length) ? [Object.assign({ points: points.map(function (p) { return p.lat !== undefined ? [p.lat, p.lon !== undefined ? p.lon : p.lng] : p; }) }, style || {})] : [];
      render(); return api;
    },
    setRoutes: function (list) { routes = (list || []).map(function (r) { return { points: (r.points || []).map(function (p) { return p.lat !== undefined ? [p.lat, p.lon !== undefined ? p.lon : p.lng] : p; }), color: r.color, width: r.width, dashed: r.dashed }; }); render(); return api; },
    fitBounds: function (points, padding) {
      var pts = (points || markers.map(function (m) { return [m.lat, m.lon]; })).map(function (p) { return p.lat !== undefined ? [p.lat, p.lon !== undefined ? p.lon : p.lng] : p; });
      if (!pts.length) return api;
      var minLat = 90, maxLat = -90, minLon = 180, maxLon = -180;
      pts.forEach(function (p) { minLat = Math.min(minLat, p[0]); maxLat = Math.max(maxLat, p[0]); minLon = Math.min(minLon, p[1]); maxLon = Math.max(maxLon, p[1]); });
      var sz = size(), pad = (padding === undefined ? 50 : padding) * 2, z = MAXZ - 2;
      for (; z > MINZ; z--) {
        var a = project(maxLat, minLon, z), b = project(minLat, maxLon, z);
        if (Math.abs(b.x - a.x) <= sz.w - pad && Math.abs(b.y - a.y) <= sz.h - pad) break;
      }
      state.lat = (minLat + maxLat) / 2; state.lon = (minLon + maxLon) / 2; state.zoom = z;
      render(); return api;
    },
    on: function (name, fn) { (listeners[name] = listeners[name] || []).push(fn); return api; },
    refresh: function () { render(); return api; },
    destroy: function () { destroyed = true; ro && ro.disconnect(); root.innerHTML = ''; },
  };

  function zoomBy(delta, px, py) {
    var next = clamp(state.zoom + delta, MINZ, MAXZ);
    if (next === state.zoom) return;
    if (px !== undefined) {
      var sz = size(), c = project(state.lat, state.lon, state.zoom);
      var focus = unproject(c.x - sz.w / 2 + px, c.y - sz.h / 2 + py, state.zoom);
      var f2 = project(focus.lat, focus.lon, next);
      var nc = unproject(f2.x - px + sz.w / 2, f2.y - py + sz.h / 2, next);
      state.lat = clamp(nc.lat, -85, 85); state.lon = nc.lon;
    }
    state.zoom = next; hidePopup(); render(); emit('zoom', next);
  }

  // pointer gestures: drag, click, two-finger pinch, wheel
  var pointers = {}, dragMoved = 0, lastPinch = 0;
  function count() { return Object.keys(pointers).length; }
  root.addEventListener('pointerdown', function (e) {
    pointers[e.pointerId] = { x: e.clientX, y: e.clientY };
    dragMoved = 0; lastPinch = 0;
    try { root.setPointerCapture(e.pointerId); } catch (err) {}
    root.style.cursor = 'grabbing';
  });
  root.addEventListener('pointermove', function (e) {
    var p = pointers[e.pointerId]; if (!p) return;
    var dx = e.clientX - p.x, dy = e.clientY - p.y;
    if (count() === 2) {
      var ids = Object.keys(pointers), a = pointers[ids[0]], b = pointers[ids[1]];
      pointers[e.pointerId] = { x: e.clientX, y: e.clientY };
      var d = Math.hypot(pointers[ids[0]].x - pointers[ids[1]].x, pointers[ids[0]].y - pointers[ids[1]].y);
      if (lastPinch && Math.abs(d - lastPinch) > 40) { var rect = root.getBoundingClientRect(); zoomBy(d > lastPinch ? 1 : -1, (a.x + b.x) / 2 - rect.left, (a.y + b.y) / 2 - rect.top); lastPinch = d; }
      if (!lastPinch) lastPinch = d;
      dragMoved += 10; return;
    }
    p.x = e.clientX; p.y = e.clientY; dragMoved += Math.abs(dx) + Math.abs(dy);
    var c = project(state.lat, state.lon, state.zoom), nc = unproject(c.x - dx, c.y - dy, state.zoom);
    state.lat = clamp(nc.lat, -85, 85); state.lon = nc.lon;
    render();
  });
  function release(e) {
    if (!pointers[e.pointerId]) return;
    var wasClick = count() === 1 && dragMoved < 6 && e.type === 'pointerup';
    delete pointers[e.pointerId];
    if (!count()) root.style.cursor = 'grab';
    if (wasClick) {
      var rect = root.getBoundingClientRect(), sz = size(), c = project(state.lat, state.lon, state.zoom);
      var pt = unproject(c.x - sz.w / 2 + (e.clientX - rect.left), c.y - sz.h / 2 + (e.clientY - rect.top), state.zoom);
      hidePopup();
      emit('click', { lat: pt.lat, lon: pt.lon });
    }
  }
  root.addEventListener('pointerup', release);
  root.addEventListener('pointercancel', release);
  var wheelAt = 0;
  root.addEventListener('wheel', function (e) {
    e.preventDefault();
    var now = Date.now(); if (now - wheelAt < 180) return; wheelAt = now;
    var rect = root.getBoundingClientRect();
    zoomBy(e.deltaY < 0 ? 1 : -1, e.clientX - rect.left, e.clientY - rect.top);
  }, { passive: false });
  var ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(function () { render(); }) : null;
  if (ro) ro.observe(root);

  if (options.center) api.setView(options.center, options.zoom !== undefined ? options.zoom : 13);
  else if (options.zoom !== undefined) state.zoom = clamp(Math.round(options.zoom), MINZ, MAXZ);
  if (options.markers && options.markers.length) api.setMarkers(options.markers);
  if (options.route) api.setRoute(options.route, options.routeStyle);
  if (options.routes) api.setRoutes(options.routes);
  if (options.fitBounds || (!options.center && markers.length)) api.fitBounds(undefined, options.padding);
  else render();
  return api;
}
`
