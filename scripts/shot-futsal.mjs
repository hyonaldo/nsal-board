// 로컬 dist 를 띄우고 풋살 화면(18명)을 데스크톱·모바일에서 찍어 보는 개발용 스크립트
//   node scripts/shot-futsal.mjs
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const DIST_DIR = fileURLToPath(new URL('../dist/', import.meta.url))
const OUT = process.env.OUT_DIR || '/workspace/downloads'
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
}
fs.mkdirSync(OUT, { recursive: true })

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1')
  let file = path.join(DIST_DIR, decodeURIComponent(url.pathname))
  if (url.pathname === '/' || url.pathname.endsWith('/')) file = path.join(DIST_DIR, 'index.html')
  if (!file.startsWith(DIST_DIR) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.statusCode = 404
    res.end('not found')
    return
  }
  res.setHeader('content-type', MIME[path.extname(file)] || 'application/octet-stream')
  fs.createReadStream(file).pipe(res)
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const BASE = `http://127.0.0.1:${server.address().port}`

const NAMES = ['완기', '정욱', '성민', '무영', '건욱', '효균', '동영', '정우', '윤제',
  '영호', '준영', '종혁', '유진', '현준', '도익', '성구', '동원', '동균']
const pad = (n) => String(n).padStart(2, '0')
const d = new Date()
const TODAY = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const roster = NAMES.map((name, i) => ({ id: `q${i}`, name, guest: false, hidden: false }))
roster.push({ id: 'qx', name: '시경', guest: false, hidden: false })
const attendance = Object.fromEntries(NAMES.map((_, i) => [`q${i}`, i + 1]))
const match = {
  date: TODAY,
  opponent: '',
  attendance,
  quarters: [0, 1, 2, 3].map(() => ({ positions: {}, opponentScore: 0, stats: {}, playOverride: {} })),
}
const store = { roster, version: 1, match, matchVersion: 1 }
const merge = (target, patch) => {
  const out = { ...target }
  for (const [k, v] of Object.entries(patch || {})) {
    if (v === null) delete out[k]
    else if (v && typeof v === 'object' && !Array.isArray(v) && out[k] && typeof out[k] === 'object' && !Array.isArray(out[k])) out[k] = merge(out[k], v)
    else out[k] = v
  }
  return out
}

const browser = await chromium.launch()
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
const page = await ctx.newPage()
const errors = []
page.on('pageerror', (e) => errors.push(String(e)))
await page.route('**nsal-board-sync.hunsu-omok.workers.dev/**', async (route) => {
  const req = route.request()
  const url = new URL(req.url())
  const method = req.method()
  const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
  if (url.pathname === '/state') {
    if (method === 'PUT') return json({ ok: true, updatedAt: 1 })
    return json({ players: [], updatedAt: 1000 })
  }
  if (url.pathname === '/v2/roster') {
    if (method === 'PUT') store.roster = JSON.parse(req.postData() || '{}').roster
    return json({ roster: store.roster, version: store.version, updatedAt: 1000 })
  }
  if (url.pathname === '/v2/matches') return json({ matches: [{ match: store.match, version: 1, updatedAt: 1000 }] })
  const m = url.pathname.match(/^\/v2\/match\/(\d{4}-\d{2}-\d{2})$/)
  if (m) {
    if (method === 'GET') return json({ match: store.match, version: 1, updatedAt: 1000 })
    if (method === 'PATCH') {
      const body = JSON.parse(req.postData() || '{}')
      store.match = merge(store.match, body.patch)
      return json({ ok: true, match: store.match, version: 2, updatedAt: 1000 })
    }
    if (method === 'PUT') return json({ ok: true, match: store.match, version: 2, updatedAt: 1000 })
  }
  return json({ error: 'not found' }, 404)
})

await page.goto(BASE, { waitUntil: 'networkidle' })
await page.waitForSelector('[data-zone="attending"] .token')
await page.waitForTimeout(500)
await page.locator('[data-testid="futsal-mode"]').click()
await page.waitForSelector('[data-testid="futsal-board"]')
await page.locator('[data-testid="futsal-random"]').click()
await page.waitForFunction(() => document.querySelectorAll('[data-futsal-zone] .token').length === 18, null, { timeout: 10000 }).catch(() => {})
await page.waitForTimeout(500)
await page.screenshot({ path: `${OUT}/local-1440-futsal-18.png` })

const metrics = await page.evaluate(() => {
  const f = document.querySelector('.futsal')
  const teams = [...document.querySelectorAll('[data-futsal-zone]')]
  const rec = document.querySelector('[data-testid="futsal-records"]')
  return {
    futsalScroll: [f.scrollHeight, f.clientHeight],
    teams: teams.map((t) => ({
      zone: t.getAttribute('data-futsal-zone'),
      tokens: t.querySelectorAll('.token').length,
      box: [Math.round(t.getBoundingClientRect().width), Math.round(t.getBoundingClientRect().height)],
      grid: [t.querySelector('.futsal-token-grid').scrollHeight, t.querySelector('.futsal-token-grid').clientHeight],
    })),
    recordsInBench: Boolean(rec && rec.closest('.bench')),
    docScroll: [document.documentElement.scrollWidth, window.innerWidth],
  }
})
console.log(JSON.stringify(metrics, null, 1))

const scrollInfo = async () => page.evaluate(() => {
  const sc = document.querySelector('[data-testid="futsal-records-scroll"]')
  const chips = document.querySelector('.futsal-rounds')
  const bench = document.querySelector('.bench')
  const att = document.querySelector('[data-zone="attending"]')
  return {
    scrollH: sc ? sc.clientHeight : null,
    scrollContent: sc ? sc.scrollHeight : null,
    chipsTop: chips ? Math.round(chips.getBoundingClientRect().top) : null,
    chipsBottom: chips ? Math.round(chips.getBoundingClientRect().bottom) : null,
    benchScroll: bench.scrollHeight - bench.clientHeight,
    attH: att ? Math.round(att.getBoundingClientRect().height) : null,
    vh: window.innerHeight,
  }
})
const scrollBefore = await scrollInfo()
await page.evaluate(() => { const sc = document.querySelector('[data-testid="futsal-records-scroll"]'); sc.scrollTop = sc.scrollHeight })
await page.waitForTimeout(300)
const scrollAfter = await scrollInfo()
const scrolled = await page.evaluate(() => document.querySelector('[data-testid="futsal-records-scroll"]').scrollTop)
console.log('desktop scroll', JSON.stringify({ scrollBefore, scrollAfter, scrolled }))
await page.screenshot({ path: `${OUT}/local-1440-futsal-scrolled.png` })
await page.evaluate(() => { const sc = document.querySelector('[data-testid="futsal-records-scroll"]'); sc.scrollTop = 0 })

await page.setViewportSize({ width: 390, height: 844 })
await page.waitForTimeout(1500)
const before = await page.evaluate(() => { const g = document.querySelector('[data-zone="attending"]'); const b = document.querySelector('.bench'); return { att: Math.round(g.getBoundingClientRect().top), bench: Math.round(b.getBoundingClientRect().top), h: Math.round(b.getBoundingClientRect().height) } })
await page.screenshot({ path: `${OUT}/local-390-futsal-18.png` })
const after = await page.evaluate(() => { const g = document.querySelector('[data-zone="attending"]'); const b = document.querySelector('.bench'); return { att: Math.round(g.getBoundingClientRect().top), bench: Math.round(b.getBoundingClientRect().top), h: Math.round(b.getBoundingClientRect().height) } })
console.log('before', JSON.stringify(before), 'after', JSON.stringify(after))
await page.evaluate(() => { const sc = document.querySelector('[data-testid="futsal-records-scroll"]'); sc.scrollTop = sc.scrollHeight })
await page.waitForTimeout(300)
const m390scroll = await page.evaluate(() => {
  const sc = document.querySelector('[data-testid="futsal-records-scroll"]')
  const chips = document.querySelector('.futsal-rounds')
  return { scrollH: sc.clientHeight, content: sc.scrollHeight, top: sc.scrollTop, chipsBottom: Math.round(chips.getBoundingClientRect().bottom), vh: window.innerHeight }
})
await page.screenshot({ path: `${OUT}/local-390-futsal-scrolled.png` })
console.log('mobile scroll', JSON.stringify(m390scroll))
await page.evaluate(() => { const sc = document.querySelector('[data-testid="futsal-records-scroll"]'); sc.scrollTop = 0 })
const metrics390 = await page.evaluate(() => {
  const f = document.querySelector('.futsal')
  const t0 = document.querySelector('[data-futsal-zone="A"]')
  return {
    futsalScroll: [f.scrollHeight, f.clientHeight],
    teamGrid: [t0.querySelector('.futsal-token-grid').scrollHeight, t0.querySelector('.futsal-token-grid').clientHeight],
    docScroll: [document.documentElement.scrollWidth, window.innerWidth],
    benchOrder: [...document.querySelector('.bench').children].map((c) => c.getAttribute('data-zone') || c.className),
    bench: (() => { const b = document.querySelector('.bench'); const r = b.getBoundingClientRect(); return { h: Math.round(r.height), maxH: getComputedStyle(b).maxHeight, scroll: [b.scrollHeight, b.clientHeight] } })(),
    pitch: (() => { const p = document.querySelector('.pitch-area'); const r = p.getBoundingClientRect(); return { h: Math.round(r.height), top: Math.round(r.top) } })(),
    md5: document.querySelector('link[rel="stylesheet"]')?.href,
  }
})
console.log(JSON.stringify(metrics390, null, 1))
console.log('pageErrors', errors)
await browser.close()
server.close()
