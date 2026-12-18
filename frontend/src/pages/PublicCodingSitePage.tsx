import { useEffect, useMemo, useState } from 'react'
import { useParams } from 'react-router-dom'
import { Loader2 } from '@/components/icons'
import { codingApi } from '@/lib/api'
import CodingSandpackPreview from '@/components/coding/CodingSandpackPreview'
import { tl } from '@/i18n/tl'
import { PUBLIC_SITE_ACTIONS, handleSiteAction, siteErrorMessage } from '@/lib/codingSiteHost'

// New projects are real React apps (rendered by Sandpack); legacy ones are static HTML/CSS/JS.
function isReactProject(files: PublishedFile[]): boolean {
  if (files.some((f) => /\.(tsx|jsx)$/i.test(f.path))) return true
  const pkg = files.find((f) => f.path.replace(/^\.?\//, '') === 'package.json')
  return Boolean(pkg && /"react"\s*:/.test(pkg.content))
}

type PublishedFile = {
  path: string
  content: string
  language?: string
}

type PublishedSite = {
  title: string
  slug: string
  files: PublishedFile[]
}

export default function PublicCodingSitePage() {
  const { slug = '' } = useParams()
  const [site, setSite] = useState<PublishedSite | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    setLoading(true)
    setError(null)
    codingApi.getPublicProject(slug)
      .then((response) => {
        if (active) setSite(response.data as PublishedSite)
      })
      .catch((err) => {
        if (active) setError(err?.response?.data?.detail || tl("Sito non trovato."))
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [slug])

  useEffect(() => {
    // Published pages: data, demo accounts, uploaded files and shared state are saved on the server, private to each
    // visitor (the signed-in student/teacher, a demo account, or this device for anonymous guests), so they are
    // still there on the next visit. AI features need the page opened inside Golinelli.ai.
    if (!slug) return
    const target = { kind: 'public' as const, slug }
    const handleMessage = async (event: MessageEvent) => {
      const data = (event.data || {}) as { source?: string; action?: string; url?: string; id?: string; payload?: any }
      if (data.source !== 'golinelli-coding-preview') return
      if (!Array.from(document.querySelectorAll('iframe')).some((frame) => frame.contentWindow === event.source)) return
      if (data.action === 'openExternalLink') {
        const url = String(data.url || data.payload?.url || '')
        if (/^https?:\/\//i.test(url)) window.open(url, '_blank', 'noopener,noreferrer')
      }
      if (!data.id || data.action === 'reportError' || data.action === 'captureResult' || data.action === 'mediaStatus') return
      const reply = (payload: Record<string, unknown>) => event.source?.postMessage(
        { source: 'golinelli-coding-host', id: data.id, ...payload },
        { targetOrigin: event.origin && event.origin !== 'null' ? event.origin : '*' },
      )
      if (data.action === 'openExternalLink') { reply({ ok: true, result: {} }); return }
      if (PUBLIC_SITE_ACTIONS.has(String(data.action))) {
        try {
          reply({ ok: true, result: await handleSiteAction(target, String(data.action), data.payload || {}) })
        } catch (err) {
          if (data.action === 'me') reply({ ok: true, result: { name: 'Ospite', role: 'guest' } })
          else reply({ ok: false, error: siteErrorMessage(err) })
        }
        return
      }
      reply({ ok: false, error: tl("Questa funzione è disponibile solo aprendo l’app dentro Golinelli.ai.") })
    }
    const listener = (event: MessageEvent) => { void handleMessage(event) }
    window.addEventListener('message', listener)
    return () => window.removeEventListener('message', listener)
  }, [slug])

  const isReact = useMemo(() => (site ? isReactProject(site.files) : false), [site])
  const html = useMemo(() => (site && !isReact ? buildPublicHtml(site.files, site.title) : ''), [site, isReact])

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 text-slate-500">
        <Loader2 className="mr-2 h-5 w-5 animate-spin" />
        {tl("Caricamento sito...")}
      </div>
    )
  }

  if (error || !site) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 p-6">
        <div className="max-w-md rounded-xl border border-slate-200 bg-white p-6 text-center shadow-sm">
          <h1 className="text-base font-semibold text-slate-900">{tl("Sito non disponibile")}</h1>
          <p className="mt-2 text-sm text-slate-500">{error || tl("La pubblicazione richiesta non esiste.")}</p>
        </div>
      </div>
    )
  }

  if (isReact) {
    return <CodingSandpackPreview files={site.files} enableInspector={false} className="h-screen w-screen" />
  }

  return <CodingSandpackPreview staticHtml={html} className="h-screen w-screen" />
}

function buildPublicHtml(files: PublishedFile[], title: string, entryPath = 'index.html') {
  const byPath = new Map(files.map((file) => [file.path, file.content]))
  const html = byPath.get(entryPath) || byPath.get('index.html') || `<!doctype html><html lang="it"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>${escapeHtml(title)}</title><link rel="stylesheet" href="styles.css"></head><body><main id="app"></main><script src="script.js"></script></body></html>`
  const css = byPath.get('styles.css') || ''
  const js = byPath.get('script.js') || ''
  const wrappedJs = js ? `(() => {\n${js}\n})();` : ''

  let output = html
    .replace(/<link[^>]+href=["']styles\.css["'][^>]*>/i, `<style>${css}</style>`)
    .replace(/<script[^>]+src=["']script\.js["'][^>]*>\s*<\/script>/i, `<script>${wrappedJs}<\/script>`)

  if (!/<style[\s>]/i.test(output) && css) {
    output = output.replace(/<\/head>/i, `<style>${css}</style></head>`)
  }
  if (!/<script[\s>]/i.test(output) && wrappedJs) {
    output = output.replace(/<\/body>/i, `<script>${wrappedJs}<\/script></body>`)
  }
  return injectPublicRouter(output, files, title)
}

function injectPublicRouter(html: string, files: PublishedFile[], title: string) {
  const htmlFiles = Object.fromEntries(
    files
      .filter((file) => file.path.endsWith('.html'))
      .map((file) => [file.path, file.content]),
  )
  const css = files.find((file) => file.path === 'styles.css')?.content || ''
  const js = files.find((file) => file.path === 'script.js')?.content || ''
  const payload = JSON.stringify({ htmlFiles, css, js, title }).replace(/</g, '\\u003c')
  const runtime = `<script>
(() => {
  const site = ${payload};
  function pageCandidate(value) {
    const clean = String(value || '').replace(/^#/, '').replace(/^\\.\\//, '').split('#')[0].split('?')[0].replace(/^\\//, '');
    if (!clean || clean === '/') return '';
    return clean.endsWith('.html') ? clean : clean + '.html';
  }
  function normalizePath(raw) {
    let hashCandidate = '';
    let pathCandidate = '';
    try {
      const url = new URL(raw, window.location.href);
      hashCandidate = pageCandidate(url.hash.slice(1));
      pathCandidate = pageCandidate(url.pathname.split('/').pop() || '');
    } catch {}
    const rawHash = String(raw || '').split('#')[1] || '';
    hashCandidate = hashCandidate || pageCandidate(rawHash);
    pathCandidate = pathCandidate || pageCandidate(String(raw || '').split('#')[0]);
    if (hashCandidate && site.htmlFiles[hashCandidate]) return hashCandidate;
    if (pathCandidate && site.htmlFiles[pathCandidate]) return pathCandidate;
    return pathCandidate || '';
  }
  function renderPage(path, push = true) {
    const nextPath = normalizePath(path);
    const nextHtml = site.htmlFiles[nextPath];
    if (!nextHtml) return false;
    const parser = new DOMParser();
    const doc = parser.parseFromString(nextHtml, 'text/html');
    document.title = doc.querySelector('title')?.textContent || site.title || document.title;
    document.querySelectorAll('[data-published-page-head]').forEach((node) => node.remove());
    doc.head.querySelectorAll('style').forEach((node) => {
      const style = document.createElement('style');
      style.setAttribute('data-published-page-head', 'true');
      style.textContent = node.textContent || '';
      document.head.appendChild(style);
    });
    if (site.css) {
      document.getElementById('published-shared-css')?.remove();
      const style = document.createElement('style');
      style.id = 'published-shared-css';
      style.textContent = site.css;
      document.head.appendChild(style);
    }
    const inlineScripts = [];
    doc.querySelectorAll('script').forEach((node) => {
      const src = node.getAttribute('src') || '';
      if (/script\\.js$/i.test(src)) return;
      if (node.textContent) inlineScripts.push(node.textContent);
      node.remove();
    });
    document.body.innerHTML = doc.body.innerHTML;
    if (site.js) {
      const script = document.createElement('script');
      script.textContent = '(() => {\\n' + site.js + '\\n})();';
      document.body.appendChild(script);
    }
    inlineScripts.forEach((source) => {
      const script = document.createElement('script');
      script.textContent = source;
      document.body.appendChild(script);
    });
    if (push) { try { history.pushState({ path: nextPath }, '', '#' + nextPath); } catch (_) {} }
    return true;
  }
  function openExternal(url) {
    window.parent.postMessage({ source: 'golinelli-coding-preview', action: 'openExternalLink', url: url }, '*');
  }
  document.addEventListener('click', (event) => {
    const link = event.target?.closest?.('a[href]');
    if (!link) return;
    const href = link.getAttribute('href') || '';
    if (href.startsWith('mailto:') || href.startsWith('tel:')) return;
    if (href.startsWith('http://') || href.startsWith('https://')) {
      event.preventDefault();
      openExternal(href);
      return;
    }
    if (href.startsWith('#')) return;
    event.preventDefault();
    const nextPath = normalizePath(href);
    if (nextPath && site.htmlFiles[nextPath]) renderPage(nextPath);
  }, true);
  document.addEventListener('submit', (event) => { event.preventDefault(); }, true);
  window.open = function (url) {
    const target = typeof url === 'string' ? url : '';
    if (target.startsWith('http://') || target.startsWith('https://')) openExternal(target);
    return null;
  };
  window.addEventListener('popstate', (event) => renderPage(event.state?.path || location.hash.slice(1) || 'index.html', false));
})();
<\/script>`

  if (/<\/body>/i.test(html)) {
    return html.replace(/<\/body>/i, `${runtime}</body>`)
  }
  return `${html}${runtime}`
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[char] || char))
}
