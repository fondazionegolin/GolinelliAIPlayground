'use strict'
const http = require('http')
const { chromium } = require('playwright')
const { createWorkspace } = require('./workspace')
const { runTypecheck } = require('./typecheck')
const { bundleProject } = require('./bundle')
const { inspectViewport, crawl, smokeViewport, VIEWPORTS } = require('./runtime')
const { runAcceptance } = require('./steps')
const { qaGame } = require('./game')

const PORT = Number(process.env.PORT || 8100)
const MAX_CONCURRENT = Number(process.env.QA_CONCURRENCY || 2)
const MAX_BODY = 12 * 1024 * 1024
let browser = null
let active = 0
const queue = []

async function getBrowser() {
  if (browser && browser.isConnected()) return browser
  browser = await chromium.launch({ args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'] })
  return browser
}

async function withSlot(job) {
  if (active >= MAX_CONCURRENT) await new Promise((resolve) => queue.push(resolve))
  active++
  try { return await job() } finally { active--; const next = queue.shift(); if (next) next() }
}

// Records the QA platform starts with, derived from platform.json: content collections get two published items so the
// student app has something to show; personal/community start empty (students create them in the flows).
function platformSeed(files) {
  const manifest = files.find((f) => f && f.path === 'platform.json')
  if (!manifest) return null
  let schema
  try { schema = JSON.parse(String(manifest.content || '')) } catch (_) { return {} }
  const seed = {}
  const sample = (field, n) => {
    const label = String(field.label || field.key || 'valore')
    switch (field.type) {
      case 'json': return /domand|question|opzion|option|element|item|list|array|risposte|answers|quiz/i.test(label + ' ' + field.key) ? [] : {}
      case 'number': return n * 3
      case 'boolean': return n % 2 === 1
      case 'image': case 'file': return ''
      case 'long_text': return `${label} di prova numero ${n}. Testo di esempio scritto solo per il controllo qualità: due frasi bastano per vedere come appare.`
      default: return `${label} ${n}`
    }
  }
  for (const coll of Array.isArray(schema.collections) ? schema.collections : []) {
    if (!coll || !coll.key || (coll.mode && coll.mode !== 'content')) continue
    seed[coll.key] = [1, 2].map((n) => {
      const values = {}
      for (const field of Array.isArray(coll.fields) ? coll.fields : []) if (field && field.key) values[field.key] = sample(field, n)
      return { id: `0000000${n}-0000-4000-8000-00000000000${n}`, values, published: true, owner: 'teacher', updated_at: new Date().toISOString() }
    })
  }
  return seed
}

function platformSchema(files) {
  const manifest = files.find((f) => f && f.path === 'platform.json')
  try { return manifest ? JSON.parse(String(manifest.content || '')) : null } catch (_) { return null }
}

async function qa(input) {
  const started = Date.now()
  const files = Array.isArray(input.files) ? input.files : []
  const ws = createWorkspace(files)
  const report = { ok: true, files: ws.written.length, typecheck: null, build: null, runtime: { ran: false }, crawl: null, acceptance: [] }
  try {
    const seed = platformSeed(files)
    const hasAdmin = seed !== null && files.some((f) => f && (f.path === 'Admin.tsx' || f.path === 'Admin.jsx'))
    const [types, bundle] = await Promise.all([runTypecheck(ws, files), bundleProject(ws, files)])
    // after the app bundle: both write the same entry file in the workspace
    const adminBundle = hasAdmin ? await bundleProject(ws, files, { entry: 'Admin' }) : null
    report.typecheck = types
    report.build = { ok: bundle.ok, skipped: !!bundle.skipped, reason: bundle.reason || null, errors: bundle.errors || [] }
    if (adminBundle) report.adminBuild = { ok: adminBundle.ok, errors: adminBundle.errors || [] }
    if (!bundle.ok) { report.runtime = { ran: false, reason: bundle.skipped ? bundle.reason : 'build non riuscita' }; report.elapsedMs = Date.now() - started; return report }
    const schema = platformSchema(files)
    const appOptions = seed !== null ? { mode: 'app', seed, schema } : {}
    const adminOptions = { mode: 'admin', seed: seed || {}, schema, prefix: 'docente-' }
    const admin = adminBundle && adminBundle.ok ? adminBundle : null
    const b = await getBrowser()
    const viewports = []
    for (const viewport of VIEWPORTS) {
      try { viewports.push(await inspectViewport(b, bundle, viewport, appOptions)) }
      catch (error) { viewports.push({ name: viewport.name, error: String(error.message || error).slice(0, 200) }) }
    }
    if (admin) {
      for (const viewport of VIEWPORTS.filter((v) => v.name !== 'tablet')) {
        try { viewports.push(await inspectViewport(b, admin, viewport, adminOptions)) }
        catch (error) { viewports.push({ name: 'docente-' + viewport.name, error: String(error.message || error).slice(0, 200) }) }
      }
    }
    report.runtime = { ran: true, viewports, platform: seed !== null, admin: !!admin }
    const budget = Number(input.budgetMs) || 70000
    const remaining = () => Math.max(5000, budget - (Date.now() - started))
    report.crawl = await crawl(b, bundle, Math.min(22000, remaining()), appOptions).catch((error) => ({ error: String(error.message || error).slice(0, 200) }))
    const pick = (test) => (test && test.app === 'admin' && admin ? { bundle: admin, options: adminOptions } : { bundle, options: appOptions })
    if (Array.isArray(input.tests) && input.tests.length) report.acceptance = await runAcceptance(b, pick, input.tests, remaining()).catch((error) => [{ id: 'runner', passed: false, error: String(error.message || error).slice(0, 200) }])
  } catch (error) {
    report.ok = false
    report.error = String(error && error.message || error).slice(0, 300)
  } finally {
    ws.cleanup()
  }
  report.elapsedMs = Date.now() - started
  return report
}


// Fast "does it even start" check for the repair loop: bundle + ONE desktop render of the app (and of Admin when the project has one).
// No tsc, axe, screenshots, crawl or tests: a crashing page needs fixing before any of those mean anything. A few seconds.
async function smoke(input) {
  const started = Date.now()
  const files = Array.isArray(input.files) ? input.files : []
  const ws = createWorkspace(files)
  const report = { ok: true, build: null, viewports: [] }
  try {
    const seed = platformSeed(files)
    const schema = platformSchema(files)
    const hasAdmin = seed !== null && files.some((f) => f && (f.path === 'Admin.tsx' || f.path === 'Admin.jsx'))
    const bundle = await bundleProject(ws, files)
    report.build = { ok: bundle.ok, skipped: !!bundle.skipped, reason: bundle.reason || null, errors: bundle.errors || [] }
    if (!bundle.ok) return report
    const adminBundle = hasAdmin ? await bundleProject(ws, files, { entry: 'Admin' }) : null
    const b = await getBrowser()
    const desktop = VIEWPORTS[2]
    const jobs = [smokeViewport(b, bundle, desktop, seed !== null ? { mode: 'app', seed, schema } : {})]
    if (adminBundle && adminBundle.ok) jobs.push(smokeViewport(b, adminBundle, desktop, { mode: 'admin', seed: seed || {}, schema, prefix: 'docente-' }))
    else if (adminBundle) report.adminBuild = { ok: false, errors: adminBundle.errors || [] }
    for (const job of await Promise.allSettled(jobs)) report.viewports.push(job.status === 'fulfilled' ? job.value : { name: '?', error: String(job.reason && job.reason.message || job.reason).slice(0, 200) })
  } catch (error) {
    report.ok = false
    report.error = String(error && error.message || error).slice(0, 300)
  } finally {
    ws.cleanup()
  }
  report.elapsedMs = Date.now() - started
  return report
}

// Type check only (used by the generation gate, outside the browser slots: no Chromium involved).
async function typecheckOnly(input) {
  const files = Array.isArray(input.files) ? input.files : []
  const ws = createWorkspace(files)
  try { return await runTypecheck(ws, files, Math.min(40000, Number(input.timeoutMs) || 30000)) } finally { ws.cleanup() }
}

const server = http.createServer(async (req, res) => {
  const send = (status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)) }
  if (req.method === 'GET' && req.url === '/health') return send(200, { ok: true, active, queued: queue.length })
  if (req.method !== 'POST' || !['/qa', '/bundle', '/typecheck', '/smoke', '/game'].includes(req.url)) return send(404, { error: 'not found' })
  let size = 0
  const chunks = []
  req.on('data', (chunk) => { size += chunk.length; if (size > MAX_BODY) req.destroy(); else chunks.push(chunk) })
  req.on('end', async () => {
    let input
    try { input = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch (_) { return send(400, { error: 'invalid json' }) }
    if (req.url === '/typecheck') {
      try { return send(200, await typecheckOnly(input)) } catch (error) { return send(500, { error: String(error && error.message || error).slice(0, 300) }) }
    }
    try {
      const result = await withSlot(async () => {
        if (req.url === '/qa') return qa(input)
        if (req.url === '/smoke') return smoke(input)
        if (req.url === '/game') return qaGame(await getBrowser(), input)
        const files = Array.isArray(input.files) ? input.files : []
        const ws = createWorkspace(files)
        try { return await bundleProject(ws, files, { production: true, entry: typeof input.entry === 'string' ? input.entry : 'App' }) } finally { ws.cleanup() }
      })
      send(200, result)
    } catch (error) { send(500, { error: String(error && error.message || error).slice(0, 300) }) }
  })
})
server.listen(PORT, () => console.log('vibe-qa listening on ' + PORT))
process.on('SIGTERM', () => { if (browser) browser.close().catch(() => {}); process.exit(0) })
