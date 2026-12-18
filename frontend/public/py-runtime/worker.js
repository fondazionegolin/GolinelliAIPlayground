/*
 * Golinelli Python runtime worker (Pyodide). ES module worker (Pyodide 314 refuses classic workers). Runs in a worker created by /py-runtime/runtime.js inside an
 * opaque-origin iframe: no platform cookies, storage or credentials are reachable from the student's code.
 *
 * Protocol on the MessagePort shared with the notebook (src/hooks/usePyodide.ts):
 *   in : run {id, code} | interrupt | input_reply {value} | fetch_result {id, ok, status, contentType, body}
 *   out: ready | init_error {message} | status {text} | done {id, outputs} | input_request {prompt}
 *        | package_warning {package, message} | fetch {id, url}
 *
 * Opaque frames get a transient HTTP cache, so the runtime files (tens of MB) are fetched by the notebook page
 * through the port: it keeps them in Cache Storage and they load once per device.
 */
'use strict'

var port = null
var base = ''
var pyodide = null
var micropipReady = false
var stopRequested = false
var inputResolver = null
var inputRejecter = null
var fetchSeq = 0
var pendingFetch = new Map()
var nativeFetch = self.fetch.bind(self)

var TORCH = {
  version: '0.0.84',
  runtimeSha256: '214291bb8be5851189c7355b7e6d7e25f5828f855ee30c4e8b929ba44c6a610e',
  wheelUrl: 'https://files.pythonhosted.org/packages/04/09/d25e2b15939dbcaf15a058b7742badf3b8bf74b98ca1dfaba1d91dae54a8/torch_pyodide-0.0.84-py3-none-any.whl',
}
var torchReady = false

var IMPORT_PACKAGE_MAP = {
  PIL: 'pillow', bs4: 'beautifulsoup4', sklearn: 'scikit-learn', skimage: 'scikit-image',
  yaml: 'pyyaml', cv2: 'opencv-python',
}

function post(msg, transfer) { if (port) port.postMessage(msg, transfer || []) }

/* Runtime files go through the notebook page (cached there); everything else (the student's own requests) is a plain
   fetch from this opaque origin. */
function proxied(url) {
  return url.indexOf(base + '/pyodide/') === 0 || url.indexOf(base + '/py-runtime/') === 0
    || url.indexOf('https://files.pythonhosted.org/') === 0
}

self.fetch = function (input, init) {
  var url = typeof input === 'string' ? input : (input && input.url) || String(input)
  try { url = new URL(url, base + '/').href } catch (_) {}
  var method = (init && init.method) || (input && input.method) || 'GET'
  if (!port || method.toUpperCase() !== 'GET' || !proxied(url)) return nativeFetch(input, init)
  return new Promise(function (resolve, reject) {
    var id = ++fetchSeq
    pendingFetch.set(id, { resolve: resolve, reject: reject, url: url })
    post({ type: 'fetch', id: id, url: url })
  })
}

function fetchResult(msg) {
  var pending = pendingFetch.get(msg.id)
  if (!pending) return
  pendingFetch.delete(msg.id)
  if (!msg.body) { pending.reject(new TypeError('Download non riuscito: ' + pending.url)); return }
  var type = msg.contentType || (pending.url.slice(-5) === '.wasm' ? 'application/wasm' : 'application/octet-stream')
  var response = new Response(msg.body, { status: msg.status || 200, headers: { 'Content-Type': type } })
  try { Object.defineProperty(response, 'url', { value: pending.url }) } catch (_) {}
  pending.resolve(response)
}

/* ── Bridges called from Python ─────────────────────────────────────────── */
self._py_input = function (prompt) {
  return new Promise(function (resolve, reject) {
    inputResolver = resolve
    inputRejecter = reject
    post({ type: 'input_request', prompt: String(prompt || '') })
  })
}

/* Lets queued port messages (interrupt) run, then reports whether a stop was requested. */
self._py_poll = function () {
  return new Promise(function (resolve) {
    setTimeout(function () { var stop = stopRequested; stopRequested = false; resolve(stop) }, 0)
  })
}

var TORCH_COMPAT = "\"\"\"Compatibility layer over torch-pyodide: everyday PyTorch idioms keep working.\ntorch-pyodide runs every tensor on the browser's GPU (WebGPU) by itself, so any device the student asks for\n('cuda', 'mps', 'cpu', torch.device(...)) is accepted and means \"the runtime's device\".\"\"\"\nimport sys, types\nimport torch\nimport torch._api_creation as _creation\nimport torch.nn.modules as _modules\nfrom torch._tensor import Tensor as _Tensor\n\n_DEVICE_TYPES = ('cpu', 'cuda', 'mps', 'meta', 'xpu', 'webgpu')\n\n\nclass device:\n    def __init__(self, type='cpu', index=None):\n        if isinstance(type, device):\n            type, index = type.type, type.index\n        text = str(type)\n        if ':' in text:\n            text, _, idx = text.partition(':')\n            index = int(idx) if idx else index\n        self.type = text\n        self.index = index\n\n    def __str__(self):\n        return self.type if self.index is None else '%s:%d' % (self.type, self.index)\n\n    def __repr__(self):\n        return \"device(type='%s'%s)\" % (self.type, '' if self.index is None else ', index=%d' % self.index)\n\n    def __eq__(self, other):\n        return isinstance(other, (device, str))\n\n    def __hash__(self):\n        return hash('device')\n\n\ndef _is_device(value):\n    return isinstance(value, device) or (isinstance(value, str) and value.split(':')[0] in _DEVICE_TYPES)\n\n\n_creation._normalize_device = lambda device=None: None\n\n_tensor_to = _Tensor.to\n\n\ndef _tensor_to_any(self, *args, **kwargs):\n    dtype = kwargs.pop('dtype', None)\n    kwargs.pop('device', None); kwargs.pop('non_blocking', None); kwargs.pop('copy', None)\n    for arg in args:\n        if isinstance(arg, _Tensor):\n            dtype = arg.dtype\n        elif not _is_device(arg) and arg is not None:\n            dtype = arg\n    return _tensor_to(self, dtype) if dtype is not None else self\n\n\n_Tensor.to = _tensor_to_any\n_Tensor.cuda = lambda self, *a, **k: self\n_Tensor.cpu = lambda self, *a, **k: self\nif not hasattr(_Tensor, 'numpy'):\n    def _numpy(self, *a, **k):\n        import numpy as np\n        return np.array(self.tolist(), dtype=np.float32 if 'float' in str(self.dtype) else None)\n    _Tensor.numpy = _numpy\n\n_module_to = _modules.Module.to\n\n\ndef _module_to_any(self, *args, **kwargs):\n    dtype = kwargs.get('dtype')\n    for arg in args:\n        if not _is_device(arg) and arg is not None and not isinstance(arg, bool):\n            dtype = arg\n    return _module_to(self, None, dtype)\n\n\n_modules.Module.to = _module_to_any\n\ntorch.device = device\nif not hasattr(torch, 'is_tensor'):\n    torch.is_tensor = lambda obj: isinstance(obj, _Tensor)\nif not hasattr(torch, 'numel'):\n    torch.numel = lambda t: t.numel() if hasattr(t, 'numel') else len(t.reshape(-1).tolist())\nif not hasattr(torch, 'from_numpy'):\n    torch.from_numpy = lambda arr: torch.tensor(arr.tolist(), dtype='float32' if arr.dtype.kind == 'f' else str(arr.dtype))\nif not hasattr(torch, 'get_default_dtype'):\n    torch.get_default_dtype = lambda: torch.float32\nif not hasattr(torch, 'randn_like'):\n    torch.randn_like = lambda t, **k: torch.randn(*t.shape)\nif not hasattr(torch, 'rand_like'):\n    torch.rand_like = lambda t, **k: torch.rand(*t.shape)\nif not hasattr(torch, 'backends'):\n    _available = lambda: False\n    torch.backends = types.SimpleNamespace(\n        mps=types.SimpleNamespace(is_available=_available, is_built=_available),\n        cudnn=types.SimpleNamespace(enabled=False, benchmark=False, deterministic=False, is_available=_available),\n    )\n    sys.modules['torch.backends'] = torch.backends\n\n\n# \u2500\u2500 In-place operations \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\n# torch-pyodide's zero_/fill_/copy_ do nothing and `w -= lr * w.grad` rebinds w to a new tensor (grad lost).\n# Here an in-place op computes the result and points the SAME tensor object at it (Tensor._set, as torch-pyodide's\n# own optimizers do), so .grad, optimizer state and module parameters keep following it.\nfrom torch import grad_mode as _grad_mode\n\n\ndef _assign(self, result):\n    node = getattr(result, '_node', None)\n    self._set(result)\n    if node is not None and _grad_mode.is_grad_enabled():\n        self._node = node\n        self._requires_grad = True\n    return self\n\n\ndef _scaled(other, alpha):\n    return other if alpha == 1 else other * alpha\n\n\n_INPLACE = {\n    'add_': lambda self, other, alpha=1: self + _scaled(other, alpha),\n    'sub_': lambda self, other, alpha=1: self - _scaled(other, alpha),\n    'mul_': lambda self, other: self * other,\n    'div_': lambda self, other: self / other,\n    'pow_': lambda self, other: self ** other,\n    'neg_': lambda self: -self,\n    'abs_': lambda self: torch.abs(self),\n    'exp_': lambda self: torch.exp(self),\n    'log_': lambda self: torch.log(self),\n    'sqrt_': lambda self: torch.sqrt(self),\n    'relu_': lambda self: torch.relu(self),\n    'sigmoid_': lambda self: torch.sigmoid(self),\n    'tanh_': lambda self: torch.tanh(self),\n    'clamp_': lambda self, min=None, max=None: torch.clamp(self, min, max),\n    'zero_': lambda self: torch.zeros_like(self),\n    'fill_': lambda self, value: torch.full_like(self, float(value)),\n    'copy_': lambda self, src, non_blocking=False: (src if isinstance(src, _Tensor) else torch.tensor(src)).to(self.dtype) * 1.0 + torch.zeros_like(self),\n    'uniform_': lambda self, a=0.0, b=1.0: torch.rand(*self.shape) * (b - a) + a,\n    'normal_': lambda self, mean=0.0, std=1.0: torch.randn(*self.shape) * std + mean,\n}\n\n\ndef _make_inplace(compute):\n    def method(self, *args, **kwargs):\n        source = self\n        if _grad_mode.is_grad_enabled() and (self._node is not None or self._requires_grad):\n            # The graph must see the old value as its own tensor, or the result would point at itself.\n            source = _Tensor(self._id, list(self._shape), self._dtype, self._requires_grad, self._node)\n        return _assign(self, compute(source, *args, **kwargs))\n    return method\n\n\nfor _name, _compute in _INPLACE.items():\n    setattr(_Tensor, _name, _make_inplace(_compute))\n_Tensor.clamp_min_ = _make_inplace(lambda self, v: torch.clamp(self, v, None))\n_Tensor.__iadd__ = _make_inplace(lambda self, other: self + other)\n_Tensor.__isub__ = _make_inplace(lambda self, other: self - other)\n_Tensor.__imul__ = _make_inplace(lambda self, other: self * other)\n_Tensor.__itruediv__ = _make_inplace(lambda self, other: self / other)\n_Tensor.__ipow__ = _make_inplace(lambda self, other: self ** other)\n\n\ndef _setitem(self, key, value):\n    import numpy as np\n\n    def as_np(v):\n        if isinstance(v, _Tensor):\n            return np.array(v.tolist())\n        if isinstance(v, tuple):\n            return tuple(as_np(k) for k in v)\n        return v\n    data = np.array(self.tolist(), dtype=np.float32 if 'float' in str(self.dtype) else None)\n    data[as_np(key)] = as_np(value)\n    _assign(self, torch.tensor(data.tolist(), dtype=self.dtype))\n\n\nif not hasattr(_Tensor, '__setitem__'):\n    _Tensor.__setitem__ = _setitem\n\n# The device a tensor lives on: the runtime's GPU (WebGPU) when there is one.\n_runtime_device = device('cuda' if torch.cuda.is_available() else 'cpu')\n_Tensor.device = property(lambda self: _runtime_device)\n"

var SETUP_CODE = [
  'import sys, os, io, base64, json, builtins, time, importlib',
  '# Matplotlib draws off-screen (Agg); plt.show() and fig.show() are accepted silently and every open figure is',
  '# sent to the notebook when the cell ends (_collect). Plain Agg would warn "FigureCanvasAgg is non-interactive".',
  "os.makedirs('/golinelli', exist_ok=True)",
  "sys.path.append('/golinelli')",
  "open('/golinelli/_golinelli_mpl.py', 'w').write(" + JSON.stringify([
    'from matplotlib.backend_bases import FigureManagerBase',
    'from matplotlib.backends.backend_agg import FigureCanvasAgg',
    'class FigureManager(FigureManagerBase):',
    '    def show(self):',
    '        import __main__; __main__._flush_figs([self.canvas.figure])',
    'class FigureCanvas(FigureCanvasAgg):',
    '    manager_class = FigureManager',
    'def show(*args, **kwargs):',
    '    import __main__; __main__._flush_figs()',
  ].join('\n') + '\n') + ')',
  "os.environ['MPLBACKEND'] = 'module://_golinelli_mpl'",
  '# Matplotlib 3.10 warns about its own float text positions while saving (e.g. text, colorbar, bbox_inches=tight):',
  "# noise the student cannot fix. The figure is drawn correctly.",
  'import warnings',
  "warnings.filterwarnings('ignore', message=r'The [xy] parameter as float was deprecated')",
  'class _Capture:',
  '    def __init__(self): self._b = []',
  '    def write(self, s): self._b.append(str(s)); return len(str(s))',
  '    def flush(self): pass',
  "    def getvalue(self): return ''.join(self._b)",
  '    def clear(self): self._b = []',
  '    def isatty(self): return False',
  '_cap_out = _Capture()',
  '_cap_err = _Capture()',
  'sys.stdout = _cap_out',
  'sys.stderr = _cap_err',
  '',
  'def _extract_imports(code):',
  '    modules = []',
  "    for raw in str(code).replace(';', '\\n').splitlines():",
  '        line = raw.strip()',
  "        if line.startswith('import '):",
  "            for part in line[len('import '):].split(','):",
  "                root = part.strip().split(' as ')[0].split('.')[0].strip()",
  '                if root: modules.append(root)',
  "        elif line.startswith('from '):",
  "            root = line[len('from '):].split(' import ')[0].split('.')[0].strip()",
  "            if root and not root.startswith('.'): modules.append(root)",
  '    return list(dict.fromkeys(modules))',
  '',
  'def _probe_import(name):',
  '    try:',
  '        importlib.import_module(name)',
  '        return True',
  '    except Exception:',
  '        return False',
  '',
  '# Pictures shown so far in this cell (plt.show, fig.show, display): rendered at show time, in order.',
  '_figs = []',
  'def _png_of_figure(fig):',
  '    buf = io.BytesIO()',
  '    try:',
  "        fig.savefig(buf, format='png', bbox_inches='tight', dpi=100)",
  '    except Exception:',
  '        buf = io.BytesIO()',
  "        fig.savefig(buf, format='png', dpi=100)",
  "    return base64.b64encode(buf.getvalue()).decode('ascii')",
  'def _flush_figs(figures=None):',
  "    plt = sys.modules.get('matplotlib.pyplot')",
  '    if plt is None: return',
  '    if figures is None: figures = [plt.figure(n) for n in plt.get_fignums()]',
  '    for fig in figures:',
  '        try:',
  '            _figs.append(_png_of_figure(fig))',
  '        except Exception as exc:',
  "            _cap_err.write('Grafico non disegnato: %s\\n' % exc)",
  '        try: plt.close(fig)',
  '        except Exception: pass',
  '',
  '# display(x) as in Jupyter: figures and pictures (PIL, anything with _repr_png_) go to the visual panel.',
  'def _display(*objs, **kwargs):',
  '    for obj in objs:',
  "        if hasattr(obj, 'savefig'):",
  '            _flush_figs([obj]); continue',
  "        png = getattr(obj, '_repr_png_', None)",
  '        data = None',
  '        try: data = png() if callable(png) else None',
  '        except Exception: data = None',
  "        if data is None and hasattr(obj, 'save') and hasattr(obj, 'mode'):",
  '            buf = io.BytesIO()',
  '            try:',
  "                obj.save(buf, format='PNG'); data = buf.getvalue()",
  '            except Exception: data = None',
  '        if data:',
  "            _figs.append(base64.b64encode(data).decode('ascii'))",
  '        else:',
  '            print(repr(obj))',
  'builtins.display = _display',
  '',
  'def _collect():',
  '    _flush_figs()',
  '    out = _cap_out.getvalue(); err = _cap_err.getvalue()',
  '    _cap_out.clear(); _cap_err.clear()',
  '    figs = list(_figs); _figs.clear()',
  "    return json.dumps({'out': out, 'err': err, 'figs': figs})",
  '',
  'from pyodide.ffi import run_sync as _run_sync, can_run_sync as _can_run_sync',
  '# Not the real KeyboardInterrupt: a BaseException escapes asyncio (runPythonAsync) instead of ending the cell.',
  '# It stays pending until the cell ends, so an `except Exception` in the student code cannot swallow the stop.',
  'class _Interrupted(Exception): pass',
  "_Interrupted.__name__ = _Interrupted.__qualname__ = 'KeyboardInterrupt'",
  "_Interrupted.__module__ = 'builtins'",
  'import js as _js',
  '',
  '# While Python is suspended on a JS promise (input, the stop poll itself) the tracer must not suspend again.',
  '_waiting = [False]',
  "def _custom_input(prompt=''):",
  '    if not _can_run_sync():',
  "        raise RuntimeError('input() richiede un browser recente (Chrome o Edge aggiornati).')",
  '    if prompt: _cap_out.write(str(prompt))',
  '    _waiting[0] = True',
  '    try:',
  '        value = _run_sync(_js._py_input(str(prompt)))',
  '    except Exception:',
  "        raise _Interrupted('Esecuzione interrotta') from None",
  '    finally:',
  '        _waiting[0] = False',
  "    value = '' if value is None else str(value)",
  "    _cap_out.write(value + '\\n')",
  '    return value',
  'builtins.input = _custom_input',
  '',
  '# Stop: every 100 ms of running code, let the notebook\'s «Stop» message in. Only function calls are traced,',
  '# so the cost is small; a tight loop without calls is stopped by restarting the runtime.',
  '_last_poll = [time.monotonic()]',
  '_stop_pending = [False]',
  '# Poll only while the student code is on the stack and no library that awaits JS itself is: Python called back',
  '# by JS (a promise settling into pyodide\'s _future_helper) or torch-pyodide (WebGPU calls via run_sync) must',
  '# never suspend again, or the runtime deadlocks.',
  "_NO_POLL = ('/site-packages/torch/',)",
  'def _poll_allowed(frame):',
  '    f = frame; seen_cell = False',
  '    while f is not None:',
  '        name = f.f_code.co_filename',
  "        if name == '<cella>': seen_cell = True",
  '        else:',
  '            for part in _NO_POLL:',
  '                if part in name: return False',
  '        f = f.f_back',
  '    return seen_cell',
  'def _stop_tracer(frame, event, arg):',
  '    now = time.monotonic()',
  '    if not _waiting[0] and now - _last_poll[0] > 0.1 and _poll_allowed(frame):',
  '        _last_poll[0] = now',
  '        _waiting[0] = True',
  '        try:',
  '            stop = _can_run_sync() and _run_sync(_js._py_poll())',
  '        finally:',
  '            _waiting[0] = False',
  '        if stop: _stop_pending[0] = True',
  '    if _stop_pending[0]:',
  "        # Raise only where the student's code is on the stack: a callback run by the event loop is not theirs.",
  '        f = frame',
  '        while f is not None:',
  "            if f.f_code.co_filename == '<cella>':",
  "                raise _Interrupted('Esecuzione interrotta')",
  '            f = f.f_back',
  '    return None',
].join('\n')

async function init(version) {
  try {
    var indexURL = base + '/pyodide/v' + version + '/full/'
    post({ type: 'status', text: 'Scarico Python…' })
    // Every runtime file comes through the notebook page (Cache Storage) and runs from a blob: an opaque-origin
    // worker must not depend on loading scripts from the network itself (Chrome refused importScripts here).
    var loader = await import(await moduleUrl(indexURL + 'pyodide.mjs'))
    var asm = await import(await moduleUrl(indexURL + 'pyodide.asm.mjs'))
    pyodide = await loader.loadPyodide({ indexURL: indexURL, createPyodideModule: asm.default })
    post({ type: 'status', text: 'Preparo l’ambiente…' })
    await pyodide.loadPackage(['micropip'])
    await pyodide.runPythonAsync(SETUP_CODE, { filename: '<golinelli-runtime>' })
    micropipReady = true
    post({ type: 'ready', jspi: typeof WebAssembly !== 'undefined' && 'Suspending' in WebAssembly })
  } catch (e) {
    post({ type: 'init_error', message: String(e && e.message ? e.message : e) })
  }
}

/* Modules are imported from data: URLs: blob: URLs made in an opaque origin are refused for module loading. */
function dataUrl(buffer) {
  var bytes = new Uint8Array(buffer)
  var binary = ''
  for (var i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000))
  return 'data:text/javascript;base64,' + btoa(binary)
}

async function moduleUrl(url) {
  var res = await self.fetch(url)
  if (!res.ok) throw new Error('Download non riuscito (' + res.status + '): ' + url)
  return dataUrl(await res.arrayBuffer())
}

async function sha256Hex(buffer) {
  var digest = await crypto.subtle.digest('SHA-256', buffer)
  return Array.from(new Uint8Array(digest)).map(function (b) { return b.toString(16).padStart(2, '0') }).join('')
}

/* `import torch` = torch-pyodide (PyTorch-compatible API on WebGPU): JS runtime (hash-pinned) + wheel. */
async function ensureTorch() {
  if (torchReady) return
  if (!self.navigator || !self.navigator.gpu) {
    throw new Error('torch nel browser usa WebGPU: aprilo con Chrome o Edge aggiornati su un computer con WebGPU attivo.')
  }
  post({ type: 'status', text: 'Carico torch…' })
  var res = await self.fetch(base + '/py-runtime/torch/' + TORCH.version + '/runtime.mjs')
  var buffer = await res.arrayBuffer()
  if (await sha256Hex(buffer) !== TORCH.runtimeSha256) throw new Error('Il runtime di torch non corrisponde alla versione verificata.')
  var module = await import(dataUrl(buffer))
  module.installTorchRuntime(self)
  await pyodide.runPythonAsync('import micropip; await micropip.install(' + JSON.stringify(TORCH.wheelUrl) + ')')
  // Fill the PyTorch idioms torch-pyodide lacks (torch.device, .to('cuda'), from_numpy…) before the cell imports it.
  await pyodide.loadPackage('numpy') // tensor.numpy() and torch.from_numpy
  pyodide.FS.writeFile('/golinelli/_torch_compat.py', TORCH_COMPAT)
  await pyodide.runPythonAsync('import _torch_compat', { filename: '<golinelli-runtime>' })
  torchReady = true
}

async function ensureImports(code, notes) {
  var imports = []
  try { imports = pyodide.globals.get('_extract_imports')(code).toJs() || [] } catch (_) { imports = [] }
  for (var i = 0; i < imports.length; i++) {
    var moduleName = imports[i]
    if (moduleName === 'torch') {
      if (!torchReady) { await ensureTorch(); notes.push('torch (torch-pyodide ' + TORCH.version + ', WebGPU)') }
      continue
    }
    var available = false
    try { available = !!pyodide.globals.get('_probe_import')(moduleName) } catch (_) {}
    if (available) continue
    var packageName = IMPORT_PACKAGE_MAP[moduleName] || moduleName
    try {
      post({ type: 'status', text: 'Installo ' + packageName + '…' })
      await pyodide.runPythonAsync('import micropip; await micropip.install(' + JSON.stringify(packageName) + ')')
      notes.push(packageName)
    } catch (error) {
      post({ type: 'package_warning', package: packageName, message: String(error && error.message ? error.message : error) })
    }
  }
}

/* Pyodide prints the traceback of a failed cell on stderr: it becomes the cell's error (without the runtime's own
   frames), the rest of stderr (warnings) stays a red stream. */
function cleanTraceback(text) {
  var out = []
  var skip = false
  text.split('\n').forEach(function (line) {
    if (/^\s*File "/.test(line)) { skip = /\/_pyodide\/|<golinelli-runtime>/.test(line); if (!skip) out.push(line); return }
    if (skip && /^\s{4,}/.test(line)) return
    skip = false
    if (line) out.push(line)
  })
  return out
}

function collect(outputs, failed) {
  var traceback = null
  try {
    var data = JSON.parse(pyodide.runPython('_collect()'))
    var err = data.err || ''
    var start = failed ? err.lastIndexOf('Traceback (most recent call last):') : -1
    if (start >= 0) { traceback = cleanTraceback(err.slice(start)); err = err.slice(0, start) }
    if (data.out) outputs.push({ output_type: 'stream', text: data.out })
    if (err.trim()) outputs.push({ output_type: 'stream', text: '\x1b[31m' + err + '\x1b[0m' })
    for (var i = 0; i < (data.figs || []).length; i++) outputs.push({ output_type: 'display_data', data: { 'image/png': data.figs[i] } })
  } catch (_) {}
  return traceback
}

async function runCell(id, code) {
  if (!pyodide) {
    post({ type: 'done', id: id, outputs: [{ output_type: 'error', ename: 'KernelError', evalue: 'Kernel non pronto', traceback: [] }] })
    return
  }
  var outputs = []
  stopRequested = false
  try {
    var notes = []
    await pyodide.loadPackagesFromImports(code)
    await ensureImports(code, notes)
    if (notes.length) outputs.push({ output_type: 'stream', text: '[runtime] Pacchetti caricati: ' + notes.join(', ') + '\n' })
    post({ type: 'status', text: '' })
    pyodide.runPython('import sys; _stop_pending[0] = False; sys.settrace(_stop_tracer)')
    var result
    try { result = await pyodide.runPythonAsync(code, { filename: '<cella>' }) }
    finally { pyodide.runPython('import sys; sys.settrace(None)') }
    collect(outputs)
    if (result !== undefined && result !== null) {
      var repr = String(result)
      if (result && typeof result.destroy === 'function') result.destroy()
      if (repr !== 'None') outputs.push({ output_type: 'execute_result', text: repr })
    }
  } catch (e) {
    var lines = collect(outputs, true) || []
    var msg = e && e.message && e.message !== 'PythonError' ? e.message : ''
    if (!lines.length && msg) lines = msg.split('\n').filter(Boolean)
    var last = lines[lines.length - 1] || msg || String(e && e.type || e)
    var colon = last.indexOf(':')
    var ename = (e && e.type) || (colon > 0 ? last.slice(0, colon).trim() : 'Error')
    if (ename === '_Interrupted') ename = 'KeyboardInterrupt'
    outputs.push({
      output_type: 'error',
      ename: ename,
      evalue: colon > 0 ? last.slice(colon + 1).trim() : (last === ename ? '' : last),
      traceback: lines,
    })
  }
  post({ type: 'done', id: id, outputs: outputs })
}

/* Cells run one at a time; interrupt / input / fetch replies are handled immediately. */
var queue = Promise.resolve()

function onPortMessage(event) {
  var msg = event.data || {}
  if (msg.type === 'fetch_result') fetchResult(msg)
  else if (msg.type === 'interrupt') {
    stopRequested = true
    // A program waiting in input() stops there too.
    var stop = inputRejecter; inputResolver = null; inputRejecter = null
    if (stop) stop(new Error('KeyboardInterrupt: Esecuzione interrotta'))
  }
  else if (msg.type === 'input_reply') {
    var r = inputResolver; inputResolver = null; inputRejecter = null
    if (r) r(String(msg.value || ''))
  }
  else if (msg.type === 'run') queue = queue.then(function () { return runCell(msg.id, msg.code) })
}

self.onmessage = function (event) {
  var msg = event.data || {}
  if (msg.type !== 'connect' || port || !event.ports || !event.ports[0]) return
  port = event.ports[0]
  base = String(msg.base || '')
  port.onmessage = onPortMessage
  init(msg.version)
}
