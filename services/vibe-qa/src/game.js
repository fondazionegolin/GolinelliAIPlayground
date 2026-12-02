'use strict'
// Smart-canvas mini games: one self-contained HTML page played like a user would, in the size it has on the board.
// The page exposes `window.gameTest` (contract written into the generator's prompt):
//   checks()    -> [{ name, ok, detail }]  invariants of the CURRENT state (model AND drawing), evaluated after every scenario
//   scenarios   -> [{ name, run() }]       put the game in a representative state through the same functions the UI uses
//   reset()                                back to a fresh game
// Draggable pieces carry `data-game-drag`, their targets `data-game-drop`, clickable objects `data-game-click`:
// the runner drags and clicks them with a real pointer, so broken pointer handling shows up.

const ORIGIN = 'http://game.local'
const NOISE = [/favicon/i, /ResizeObserver loop/i]

async function openGame(browser, html, size) {
  const context = await browser.newContext({ viewport: size, deviceScaleFactor: 1, locale: 'it-IT' })
  const page = await context.newPage()
  const errors = { console: [], page: [] }
  page.on('console', (msg) => { if (msg.type() === 'error' && !NOISE.some((re) => re.test(msg.text()))) errors.console.push(msg.text().slice(0, 300)) })
  page.on('pageerror', (err) => errors.page.push(String(err && err.message || err).slice(0, 300)))
  page.on('dialog', (dialog) => { errors.page.push('finestra di sistema aperta: ' + dialog.type()); dialog.dismiss().catch(() => {}) })
  await page.route('**/*', (route) => {
    const url = route.request().url()
    if (url === ORIGIN + '/') return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html })
    if (url.startsWith('data:') || url.startsWith('blob:')) return route.continue()
    errors.console.push('richiesta di rete bloccata: ' + url.slice(0, 120))
    return route.abort()
  })
  await page.goto(ORIGIN + '/', { waitUntil: 'load', timeout: 15000 })
  await page.waitForTimeout(700)
  return { context, page, errors }
}

const shot = async (page) => {
  const buffer = await page.screenshot({ type: 'jpeg', quality: 60, timeout: 8000 }).catch(() => null)
  return buffer ? 'data:image/jpeg;base64,' + buffer.toString('base64') : null
}

// Layout facts a reviewer cannot always see in a screenshot: overflow, clipped controls, tiny text or targets.
const layout = (page) => page.evaluate(() => {
  const visible = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' }
  const name = (el) => (el.getAttribute('aria-label') || el.textContent || el.tagName).trim().replace(/\s+/g, ' ').slice(0, 40)
  const W = window.innerWidth, H = window.innerHeight
  const controls = [...document.querySelectorAll('button, input, select, [data-game-drag], [data-game-click], [data-game-drop]')].filter(visible)
  const clipped = controls.filter((el) => { const r = el.getBoundingClientRect(); return r.right > W + 2 || r.bottom > H + 2 || r.left < -2 || r.top < -2 }).map(name).slice(0, 8)
  const small = controls.filter((el) => { const r = el.getBoundingClientRect(); return r.width < 28 || r.height < 28 }).map(name).slice(0, 8)
  const tiny = [...document.querySelectorAll('body *')].filter((el) => visible(el) && el.childElementCount === 0 && (el.textContent || '').trim().length > 2 && parseFloat(getComputedStyle(el).fontSize) < 12).length
  const text = (document.body.innerText || '').trim()
  return {
    width: W, height: H, blank: text.length < 10 && !document.querySelector('svg, canvas'),
    scrollX: document.documentElement.scrollWidth > W + 1, scrollY: document.documentElement.scrollHeight > H + 1,
    clipped, small, tinyText: tiny, buttons: document.querySelectorAll('button').length,
    drag: document.querySelectorAll('[data-game-drag]').length, drop: document.querySelectorAll('[data-game-drop]').length,
    click: document.querySelectorAll('[data-game-click]').length, hook: typeof window.gameTest === 'object' && !!window.gameTest,
  }
})

// Text + markup fingerprint: did anything visibly change?
const fingerprint = (page) => page.evaluate(() => {
  const html = document.body.innerHTML
  let sum = 0
  for (let i = 0; i < html.length && i < 400000; i++) sum = (sum * 31 + html.charCodeAt(i)) >>> 0
  return (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 3000) + '#' + sum
})

async function runChecks(page) {
  return page.evaluate(async () => {
    const t = window.gameTest
    if (!t || typeof t.checks !== 'function') return null
    try {
      const out = await Promise.race([Promise.resolve(t.checks()), new Promise((_, reject) => setTimeout(() => reject(new Error('checks() oltre 4 s')), 4000))])
      return (Array.isArray(out) ? out : []).slice(0, 30).map((c) => ({ name: String(c && c.name || '?').slice(0, 140), ok: !!(c && c.ok), detail: String(c && c.detail || '').slice(0, 240) }))
    } catch (error) { return [{ name: 'checks()', ok: false, detail: 'eccezione: ' + String(error && error.message || error).slice(0, 200) }] }
  }).catch((error) => [{ name: 'checks()', ok: false, detail: String(error.message || error).split('\n')[0].slice(0, 200) }])
}

async function playScenarios(page, errors, deadline) {
  const names = await page.evaluate(() => (window.gameTest && Array.isArray(window.gameTest.scenarios) ? window.gameTest.scenarios.map((s) => String(s && s.name || '')) : [])).catch(() => [])
  const results = []
  for (const [index, name] of names.slice(0, 6).entries()) {
    if (Date.now() > deadline) { results.push({ name, skipped: true }); continue }
    const before = errors.page.length + errors.console.length
    const ran = await page.evaluate(async (i) => {
      try {
        if (typeof window.gameTest.reset === 'function') await window.gameTest.reset()
        await Promise.race([Promise.resolve(window.gameTest.scenarios[i].run()), new Promise((_, reject) => setTimeout(() => reject(new Error('scenario oltre 4 s')), 4000))])
        return null
      } catch (error) { return String(error && error.message || error).slice(0, 200) }
    }, index).catch((error) => String(error.message || error).split('\n')[0].slice(0, 200))
    await page.waitForTimeout(650)
    const checks = await runChecks(page)
    const fresh = errors.page.concat(errors.console).slice(before)
    results.push({ name, error: ran, checks, errors: fresh.slice(0, 3), screenshot: await shot(page) })
  }
  if (names.length) await page.evaluate(async () => { if (typeof window.gameTest.reset === 'function') await window.gameTest.reset() }).catch(() => {})
  return results
}

// Real pointer: drag every marked piece onto a target, click marked objects and every button once.
async function playPointer(page, errors) {
  const report = { drags: [], clicks: [], deadButtons: [] }
  const centre = async (handle) => { const box = await handle.boundingBox().catch(() => null); return box ? { x: box.x + box.width / 2, y: box.y + box.height / 2 } : null }
  const pieces = await page.$$('[data-game-drag]')
  for (const piece of pieces.slice(0, 3)) {
    const targets = await page.$$('[data-game-drop]')
    const from = await centre(piece)
    const to = targets.length ? await centre(targets[report.drags.length % targets.length]) : null
    if (!from || !to) continue
    const label = ((await piece.innerText().catch(() => '')) || (await piece.getAttribute('data-game-drag')) || 'pezzo').trim().slice(0, 30)
    const before = await fingerprint(page)
    const errs = errors.page.length
    await page.mouse.move(from.x, from.y); await page.mouse.down()
    for (let i = 1; i <= 8; i++) await page.mouse.move(from.x + (to.x - from.x) * i / 8, from.y + (to.y - from.y) * i / 8)
    await page.mouse.up(); await page.waitForTimeout(400)
    report.drags.push({ piece: label, changed: before !== (await fingerprint(page)), errors: errors.page.slice(errs, errs + 2) })
  }
  for (const target of (await page.$$('[data-game-click]')).slice(0, 2)) {
    const before = await fingerprint(page)
    const errs = errors.page.length
    const label = ((await target.innerText().catch(() => '')) || (await target.getAttribute('data-game-click')) || 'oggetto').trim().slice(0, 30)
    await target.click({ timeout: 1500 }).catch(() => {})
    await page.waitForTimeout(350)
    report.clicks.push({ target: label, changed: before !== (await fingerprint(page)), errors: errors.page.slice(errs, errs + 2) })
  }
  const tried = new Set()
  for (let round = 0; round < 10; round++) {
    let button = null, name = ''
    for (const candidate of await page.$$('button:not([disabled])')) {
      if (!(await candidate.isVisible().catch(() => false))) continue
      name = ((await candidate.innerText().catch(() => '')) || (await candidate.getAttribute('aria-label')) || '').replace(/\s+/g, ' ').trim().slice(0, 40)
      if (!tried.has(name)) { button = candidate; break }
    }
    if (!button) break
    tried.add(name)
    const before = await fingerprint(page)
    await button.click({ timeout: 1500 }).catch(() => {})
    await page.waitForTimeout(350)
    if (before === (await fingerprint(page))) report.deadButtons.push(name)
  }
  report.pageErrors = errors.page.slice(0, 4)
  return report
}

async function qaGame(browser, input) {
  const started = Date.now()
  const html = String(input.html || '')
  const board = { width: Math.max(360, Math.min(1600, Number(input.width) || 720)), height: Math.max(260, Math.min(1200, Number(input.height) || 480)) }
  const report = { ok: true }
  const { context, page, errors } = await openGame(browser, html, board)
  try {
    report.layout = await layout(page)
    report.screenshot = await shot(page)
    report.checks = await runChecks(page)
    report.scenarios = await playScenarios(page, errors, started + 30000)
    report.pointer = await playPointer(page, errors)
    report.console = errors.console.slice(0, 6)
    report.pageErrors = errors.page.slice(0, 6)
  } catch (error) {
    report.ok = false
    report.error = String(error && error.message || error).slice(0, 300)
  } finally { await context.close().catch(() => {}) }
  // Full-screen size: the same page must use the room, not stay a small island or break.
  try {
    const big = await openGame(browser, html, { width: 1280, height: 760 })
    try { report.fullscreen = { layout: await layout(big.page), screenshot: await shot(big.page), pageErrors: big.errors.page.slice(0, 3) } }
    finally { await big.context.close().catch(() => {}) }
  } catch (error) { report.fullscreen = { error: String(error.message || error).slice(0, 200) } }
  report.elapsedMs = Date.now() - started
  return report
}

module.exports = { qaGame }
