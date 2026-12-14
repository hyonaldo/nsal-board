// 참석/불참 박스 자동 확장 '보기용' 스크린샷 — 모의 서버로 라이브와 같은 18명 명단을 띄운다.
//   (라이브 데이터는 건드리지 않는다. dist 를 로컬 서버로 서빙하고 동기화 API 만 가로챈다)
// 실행: node scripts/shot-bench-expand.mjs
// 산출: /workspace/downloads/nsal-board-local-{390,1440}-bench-{18,absent10,assigned}.png
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const DIST = path.join(ROOT, 'dist')
const OUT = process.env.OUT_DIR || '/workspace/downloads'
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
}
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1')
  let file = path.join(DIST, decodeURIComponent(url.pathname))
  if (url.pathname === '/' || url.pathname.endsWith('/')) file = path.join(DIST, 'index.html')
  if (!file.startsWith(DIST) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.statusCode = 404
    res.end('not found')
    return
  }
  res.setHeader('content-type', MIME[path.extname(file)] || 'application/octet-stream')
  fs.createReadStream(file).pipe(res)
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const BASE = `http://127.0.0.1:${server.address().port}`

const NSAL18 = ['완기', '정욱', '성민', '무영', '건욱', '효균', '동영', '정우', '윤제',
  '영호', '준영', '종혁', '유진', '현준', '도익', '성구', '동원', '동균']
const ABSENT = ['시경', '상우', '민수', '재현', '기훈', '태윤', '주혁', '민호', '동혁', '석현']

function seed({ absent = 1 } = {}) {
  const list = NSAL18.map((name, i) => ({ id: `n${i}`, name, group: 'attending', guest: false, pos: null }))
  for (let i = 0; i < absent; i += 1) {
    list.push({ id: `x${i}`, name: ABSENT[i % ABSENT.length], group: 'absent', guest: false, pos: null })
  }
  // 라이브와 같은 상태: 11:11 1Q 필드에 11명 + 교체 페어 1쌍(12명)
  for (let i = 0; i < 11; i += 1) list[i].pos = { x: 10 + (i % 5) * 18, y: 20 + Math.floor(i / 5) * 25 }
  list[11].pos = { x: 50, y: 80 }
  return list
}
const today = () => {
  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}
function toV2(list) {
  const q = () => ({ positions: {}, opponentScore: 0, stats: {}, playOverride: {} })
  const roster = list.map((p) => ({ id: p.id, name: p.name, guest: false, hidden: false }))
  const match = { date: today(), opponent: '', attendance: {}, quarters: [q(), q(), q(), q()] }
  let seq = 0
  for (const p of list) {
    if (p.group !== 'attending') continue
    seq += 1
    match.attendance[p.id] = seq
    if (p.pos) match.quarters[0].positions[p.id] = { ...p.pos }
  }
  return { roster, match }
}

async function open(browser, { width, height, hasTouch, seedList }) {
  const ctx = await browser.newContext({ viewport: { width, height }, hasTouch, isMobile: hasTouch })
  const page = await ctx.newPage()
  const v2 = toV2(seedList)
  const store = { roster: v2.roster, version: 1, match: { match: v2.match, version: 1 } }
  page.on('dialog', (d) => d.dismiss())
  await page.route('**nsal-board-sync.hunsu-omok.workers.dev/**', async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const method = req.method()
    let body = {}
    try { body = JSON.parse(req.postData() || '{}') } catch { /* ignore */ }
    const json = (b, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(b) })
    if (url.pathname === '/state' && method === 'GET') return json({ players: seedList, updatedAt: 1000 })
    if (url.pathname === '/v2/roster') return json({ roster: store.roster, version: store.version, updatedAt: 1000 })
    if (url.pathname === '/v2/matches') return json({ matches: [{ match: store.match.match, version: store.match.version, updatedAt: 1000 }] })
    if (/^\/v2\/match\/\d{4}-\d{2}-\d{2}$/.test(url.pathname)) {
      if (method === 'GET') return json({ match: store.match.match, version: store.match.version, updatedAt: 1000 })
      if (method === 'PATCH') {
        const merge = (t, pt) => {
          const o = { ...t }
          for (const [k, v] of Object.entries(pt || {})) {
            if (v === null) delete o[k]
            else if (v && typeof v === 'object' && !Array.isArray(v) && o[k] && typeof o[k] === 'object' && !Array.isArray(o[k])) o[k] = merge(o[k], v)
            else o[k] = v
          }
          return o
        }
        store.match = { match: merge(store.match.match, body.patch), version: store.match.version + 1 }
        return json({ ok: true, match: store.match.match, version: store.match.version, updatedAt: Date.now(), conflicted: false })
      }
      if (method === 'PUT') {
        store.match = { match: body.match, version: store.match.version + 1 }
        return json({ ok: true, version: store.match.version, updatedAt: Date.now() })
      }
    }
    return json({ error: 'Not Found' }, 404)
  })
  await page.goto(BASE, { waitUntil: 'networkidle' })
  await page.waitForSelector('[data-zone="attending"] .token', { timeout: 10000 })
  await page.waitForTimeout(400)
  return { ctx, page }
}

const browser = await chromium.launch()
try {
  // 390: 팀 배정 전 참석 18명 (11:11 필드 12명 포함)
  {
    const { ctx, page } = await open(browser, { width: 390, height: 844, hasTouch: true, seedList: seed({ absent: 1 }) })
    await page.locator('[data-testid="futsal-mode"]').click()
    await page.waitForSelector('[data-testid="futsal-board"]')
    await page.waitForTimeout(500)
    await page.screenshot({ path: `${OUT}/nsal-board-local-390-bench-18.png` })
    await ctx.close()
  }
  // 390: 참석 18 + 불참 10
  {
    const { ctx, page } = await open(browser, { width: 390, height: 844, hasTouch: true, seedList: seed({ absent: 10 }) })
    await page.locator('[data-testid="futsal-mode"]').click()
    await page.waitForSelector('[data-testid="futsal-board"]')
    await page.waitForTimeout(500)
    await page.screenshot({ path: `${OUT}/nsal-board-local-390-bench-absent10.png` })
    await ctx.close()
  }
  // 390: 랜덤 3팀 배정(6/6/6) → 참석은 대기 0
  {
    const { ctx, page } = await open(browser, { width: 390, height: 844, hasTouch: true, seedList: seed({ absent: 1 }) })
    await page.locator('[data-testid="futsal-mode"]').click()
    await page.waitForSelector('[data-testid="futsal-board"]')
    await page.locator('[data-testid="futsal-random"]').click()
    await page.waitForFunction(() => document.querySelectorAll('[data-futsal-zone] .token').length === 18, null, { timeout: 10000 }).catch(() => {})
    await page.waitForTimeout(600)
    await page.screenshot({ path: `${OUT}/nsal-board-local-390-bench-assigned.png` })
    await ctx.close()
  }
  // 1440: 참석 18명
  {
    const { ctx, page } = await open(browser, { width: 1440, height: 900, seedList: seed({ absent: 3 }) })
    await page.locator('[data-testid="futsal-mode"]').click()
    await page.waitForSelector('[data-testid="futsal-board"]')
    await page.waitForTimeout(500)
    await page.screenshot({ path: `${OUT}/nsal-board-local-1440-bench-18.png` })
    await ctx.close()
  }
  console.log('saved to', OUT)
} finally {
  await browser.close()
  server.close()
}
