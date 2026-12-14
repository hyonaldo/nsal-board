// 운영(https://nsal-board.vercel.app) 실제 접속 검증 + 라이브 스크린샷
//   node scripts/verify-live.mjs
//
// 주의: 이 스크립트는 **운영 데이터를 실제로 바꾼다**(배치·점수·팀 배정).
// 2026-12-14 이후 운영 명단은 IMG_5257(참석 18 · 불참 1)이고, 1~4쿼터·6쿼터 기록이 채워져 있다.
// 그 상태를 그대로 두고 읽기만 하려면 scripts/live-5257.mjs final 을 쓴다.
import fs from 'node:fs'
import path from 'node:path'
import { chromium } from 'playwright-core'

const BASE = process.env.BASE_URL || 'https://nsal-board.vercel.app'
const OUT = process.env.OUT_DIR || '/workspace/downloads'
const SHOT = (name) => path.join(OUT, `nsal-board-live-${name}.png`)
fs.mkdirSync(OUT, { recursive: true })

const report = { base: BASE, checks: [], errors: [], downloads: [] }
const check = (name, cond, detail = '') => {
  report.checks.push({ name, ok: Boolean(cond), detail })
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const browser = await chromium.launch()
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true })
const page = await ctx.newPage()
const pageErrors = []
const consoleErrors = []
page.on('pageerror', (e) => pageErrors.push(String(e)))
page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()))

await page.goto(BASE, { waitUntil: 'networkidle', timeout: 60000 })
await page.waitForSelector('[data-zone="attending"] .token', { timeout: 30000 })
await sleep(800)

check('라이브 타이틀 NSAL Board', (await page.title()).includes('NSAL Board'), await page.title())
const brand = await page.locator('.brand-text h1').innerText()
check('상단 브랜드 NSAL Board', brand.trim() === 'NSAL Board', brand)
// 참석 = 명단에 남은 사람 + 작전판에 올라간 사람
const attending = await page.evaluate(() => {
  const ids = new Set()
  for (const el of document.querySelectorAll('[data-zone="attending"] .token, .pitch .token')) {
    const id = el.getAttribute('data-player-id')
    if (id) ids.add(id)
    const sub = el.getAttribute('data-pair-sub')
    if (sub) ids.add(sub)
  }
  return [...ids]
})
const absent = await page.$$eval('[data-zone="absent"] .token .token-name', (els) => els.map((e) => e.textContent.trim()))
report.initial = { attending: attending.length, absent }
check('초기 명단: 참석 18명', attending.length === 18, String(attending.length))
check('초기 명단: 불참 1명(시경)', absent.length === 1 && absent[0] === '시경', absent.join(','))
check('상단 로고 로드', await page.evaluate(() => {
  const img = document.querySelector('.brand-mark')
  return Boolean(img && img.complete && img.naturalWidth > 0)
}))
const syncText = await page.locator('.sync-badge').innerText()
check('동기화 연결(실시간 동기화)', /실시간 동기화|저장 중/.test(syncText), syncText)

await page.screenshot({ path: SHOT('1440-board') })
await page.locator('.topbar, .pitch-area').first().screenshot({ path: SHOT('1440-topbar') }).catch(() => {})

// 1~4Q 11:11 배치 1건 (되돌리기로 다시 지운다)
const chipCount = await page.locator('.quarter-chip').count()
check('쿼터 4개 + [풋살] 칩', chipCount === 5, String(chipCount))

// 풋살 모드
await page.locator('[data-testid="futsal-mode"]').click()
await page.waitForSelector('[data-testid="futsal-board"]')
check('풋살 화면 열림', await page.locator('[data-testid="futsal-board"]').isVisible())
await page.screenshot({ path: SHOT('1440-futsal-empty') })

const boxA = await page.locator('[data-futsal-zone="A"]').boundingBox()
const boxB = await page.locator('[data-futsal-zone="B"]').boundingBox()
const boxC = await page.locator('[data-futsal-zone="C"]').boundingBox()
check('A/B/C 세 영역', Boolean(boxA && boxB && boxC), JSON.stringify([boxA?.width, boxB?.width, boxC?.width]))

await page.locator('[data-testid="futsal-random"]').click()
await sleep(1200)
const teamCounts = await page.$$eval('[data-futsal-zone]', (els) => els.map((e) => e.querySelectorAll('.token').length))
check('랜덤 3팀 배정 6/6/6', JSON.stringify(teamCounts) === JSON.stringify([6, 6, 6]), JSON.stringify(teamCounts))

// 드래그: A → C
const from = await page.locator('[data-futsal-zone="A"] .token').first().boundingBox()
const movedId = await page.locator('[data-futsal-zone="A"] .token').first().getAttribute('data-player-id')
await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
await page.mouse.down()
await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2 - 30, { steps: 5 })
await page.mouse.move(boxC.x + boxC.width / 2, boxC.y + boxC.height / 2, { steps: 12 })
await sleep(150)
await page.mouse.up()
await sleep(900)
const inC = await page.$$eval('[data-futsal-zone="C"] .token', (els, id) => els.some((e) => e.getAttribute('data-player-id') === id), movedId)
check('드래그로 A → C 팀 이동', inC, movedId)

// 1쿼터 점수/골
await page.locator('[data-testid="futsal-round-0"]').click()
const home = await page.locator('[data-testid="futsal-pair-home"]').inputValue()
const away = await page.locator('[data-testid="futsal-pair-away"]').inputValue()
await page.locator(`[data-testid="futsal-score-plus-${home}"]`).click()
await page.locator(`[data-testid="futsal-score-plus-${home}"]`).click()
await page.locator(`[data-testid="futsal-score-plus-${away}"]`).click()
const statRow = await page.locator('.futsal-stat-row').first().getAttribute('data-testid')
const statId = statRow.replace('futsal-stat-', '')
await page.locator(`[data-testid="futsal-g-plus-${statId}"]`).click()
await sleep(1200)
check('쿼터 점수 2:1', (await page.locator(`[data-testid="futsal-score-num-${home}"]`).innerText()).trim() === '2')
const standings = await page.$$eval('[data-testid="futsal-standings"] tbody tr', (rows) =>
  rows.map((r) => [...r.querySelectorAll('th,td')].map((c) => c.textContent.trim())))
check('A·B·C 전적 자동 집계', standings.some((r) => r[7] === '3'), JSON.stringify(standings))
await page.screenshot({ path: SHOT('1440-futsal-recorded') })

// 풋살 이미지 저장
await page.getByRole('button', { name: '더보기' }).click()
const dl1 = page.waitForEvent('download', { timeout: 30000 }).catch(() => null)
await page.locator('[data-testid="menu-share-futsal"]').click()
await page.waitForSelector('[data-testid="share-futsal"] img', { timeout: 30000 })
await sleep(500)
await page.screenshot({ path: SHOT('1440-futsal-share') })
await page.locator('[data-testid="share-save"]').click()
const d1 = await dl1
if (d1) {
  const p = path.join(OUT, 'nsal-board-live-futsal-image.png')
  await d1.saveAs(p)
  report.downloads.push(p)
  check('풋살 이미지 다운로드', fs.statSync(p).size > 20000, `${d1.suggestedFilename()} ${fs.statSync(p).size}B`)
} else check('풋살 이미지 다운로드', false, 'no download')
await page.locator('.modal-close').click()
await sleep(300)

// 11:11 작전판 이미지 저장
await page.getByRole('button', { name: '더보기' }).click()
const dl2 = page.waitForEvent('download', { timeout: 30000 }).catch(() => null)
await page.locator('[data-testid="menu-share-board"]').click()
await page.waitForSelector('[data-testid="share-board"] img', { timeout: 30000 })
await sleep(400)
await page.locator('[data-testid="share-save"]').click()
const d2 = await dl2
if (d2) {
  const p = path.join(OUT, 'nsal-board-live-board-image.png')
  await d2.saveAs(p)
  report.downloads.push(p)
  check('11:11 작전판 이미지 다운로드', fs.statSync(p).size > 20000, `${d2.suggestedFilename()} ${fs.statSync(p).size}B`)
} else check('11:11 작전판 이미지 다운로드', false, 'no download')
await page.locator('.modal-close').click()

// 새로고침 유지
await page.reload({ waitUntil: 'networkidle' })
await page.waitForSelector('[data-zone="attending"] .token', { timeout: 30000 })
await sleep(1200)
await page.locator('[data-testid="futsal-mode"]').click()
await page.waitForSelector('[data-testid="futsal-board"]')
await sleep(600)
const afterReload = await page.$$eval('[data-futsal-zone]', (els) => els.map((e) => e.querySelectorAll('.token').length))
check('새로고침 후 팀 배정 유지(서버 KV)', afterReload.reduce((a, b) => a + b, 0) === 18, JSON.stringify(afterReload))
await page.screenshot({ path: SHOT('1440-futsal-after-reload') })

// 1~4Q 작전판 복귀
await page.locator('.quarter-chip').first().click()
await sleep(400)
check('1Q → 작전판 복귀', await page.locator('.pitch-frame').isVisible())

// 모바일 390
await page.setViewportSize({ width: 390, height: 844 })
await sleep(600)
await page.screenshot({ path: SHOT('390-board') })
const noOverflow390 = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)
check('모바일 390: 가로 넘침 없음', noOverflow390)
await page.locator('[data-testid="futsal-mode"]').click()
await page.waitForSelector('[data-testid="futsal-board"]')
await sleep(500)
await page.screenshot({ path: SHOT('390-futsal') })
const noOverflow390f = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)
check('모바일 390 풋살: 가로 넘침 없음', noOverflow390f)

check('페이지 에러 없음', pageErrors.length === 0, pageErrors.join(' | '))
check('콘솔 에러 없음', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '))

fs.writeFileSync(path.join(OUT, '..', '.nsal-live-report.json'), JSON.stringify(report, null, 2))
await browser.close()
console.log('\nchecks:', report.checks.filter((c) => c.ok).length, '/', report.checks.length)
console.log('downloads:', report.downloads.join(', '))
process.exit(report.checks.every((c) => c.ok) ? 0 : 1)
