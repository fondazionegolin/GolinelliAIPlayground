/*
 * Iframe side of the Python runtime: it only hosts the worker in this opaque origin.
 * The notebook sends {type: 'connect', version} with a MessagePort; the port is handed to the worker, so the
 * notebook and the Python worker talk directly. Restarting = the notebook discards this iframe.
 */
(function () {
  var started = false
  window.addEventListener('message', function (event) {
    var msg = event.data
    if (started || !msg || msg.type !== 'connect' || !event.ports || !event.ports[0]) return
    started = true
    var base = location.href.replace(/\/py-runtime\/.*$/, '')
    // Pyodide 314 runs only in MODULE workers. The notebook page sends the worker's source (it fetched
    // /py-runtime/worker.js itself): nothing is loaded from the network by this opaque document. A blob worker
    // inherits the opaque origin.
    if (typeof msg.source !== 'string' || !msg.source) {
      parent.postMessage({ type: 'runtime_error', message: 'Python runtime: worker source missing' }, '*')
      return
    }
    // A data: URL, not a blob: Chrome refuses a module worker from a blob URL made by an opaque origin
    // («Refused to cross-origin redirects of the top-level worker script»).
    var worker = new Worker('data:text/javascript;charset=utf-8,' + encodeURIComponent(msg.source), { type: 'module' })
    worker.onerror = function (e) {
      // The port now belongs to the worker: report on the window channel (the notebook checks event.source).
      parent.postMessage({ type: 'runtime_error', message: String(e && e.message || 'Worker error') }, '*')
    }
    worker.postMessage({ type: 'connect', base: base, version: String(msg.version) }, [event.ports[0]])
  })
})()
