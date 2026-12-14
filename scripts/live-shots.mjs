// 라이브 최종 스크린샷 (읽기 전용) — 풋살 고정 영역 + 11:11 4쿼터
//   node scripts/live-shots.mjs
import fs from 'node:fs'
import path from 'node:path'
import { chromium } from 'playwright-core'

const BASE = process.env.BASE_URL || 'https://nsal-board.vercel.app'
const OUT = process.env.OUT_DIR || '/workspace/downloads'
fs.mkdirSync(OUT, { recursive: true })
const shot = async (page, name) => {
  const p = path.join(OUT, name)
  await page.screenshot({ path: p })
  console.log('saved', p)
}

const browser = await chromium.launch()
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true })
const page = await ctx.newPage()
await page.goto(BASE, { waitUntil: 'networkidle', timeout: 60000 })
await page.waitForSelector('[data-zone="attending"] .token', { timeout: 30000 })
await page.waitForTimeout(1200)

const state = await page.evaluate(() => {
  const ids = new Set()
  for (const el of document.querySelectorAll('[data-zone="attending"] .token, .pitch .token')) {
    const id = el.getAttribute('data-player-id')
    if (id) ids.add(id)
    const sub = el.getAttribute('data-pair-sub')
    if (sub) ids.add(sub)
  }
  return {
    attending: ids.size,
    absent: [...document.querySelectorAll('[data-zone="absent"] .token .token-name')].map((e) => e.textContent.trim()),
    chips: [...document.querySelectorAll('.quarter-chips .quarter-chip')].slice(0, 4).map((b) => b.textContent.replace(/\s+/g, '')),
    pitch: document.querySelectorAll('.pitch .token').length,
    pairs: document.querySelectorAll('.pitch [data-pair="true"]').length,
    gk: document.querySelectorAll('.pitch [data-gk="true"]').length,
    counter: document.querySelector('.field-counter')?.textContent.replace(/\s+/g, ' ').trim(),
  }
})
console.log('board state', JSON.stringify(state))
await shot(page, 'nsal-board-live-1440-board-final.png')

await page.locator('[data-testid="futsal-mode"]').click()
await page.waitForSelector('[data-testid="futsal-board"]')
await page.waitForTimeout(1200)
const futsal = await page.evaluate(() => ({
  teams: [...document.querySelectorAll('[data-futsal-zone]')].map((c) => c.querySelectorAll('.token').length),
  rounds: [...document.querySelectorAll('.futsal-round-chip strong')].map((e) => e.textContent.replace(/\s/g, '')),
  benchFixed: document.querySelector('.bench').classList.contains('bench-fixed'),
  benchScroll: document.querySelector('.bench').scrollHeight - document.querySelector('.bench').clientHeight,
  scrollArea: document.querySelector('[data-testid="futsal-records-scroll"]').clientHeight,
  scrollContent: document.querySelector('[data-testid="futsal-records-scroll"]').scrollHeight,
  chipsTop: Math.round(document.querySelector('.futsal-rounds').getBoundingClientRect().top),
}))
console.log('futsal state', JSON.stringify(futsal))
await shot(page, 'nsal-board-live-1440-futsal-final.png')

await page.evaluate(() => { const sc = document.querySelector('[data-testid="futsal-records-scroll"]'); sc.scrollTop = sc.scrollHeight })
await page.waitForTimeout(400)
await shot(page, 'nsal-board-live-1440-futsal-scrolled.png')

// 풋살 이미지 저장 (서버 쓰기 없음)
const dlf = page.waitForEvent('download', { timeout: 30000 }).catch(() => null)
await page.locator('[data-testid="futsal-share"]').click()
await page.waitForSelector('[data-testid="share-futsal"] img', { timeout: 30000 })
await page.waitForTimeout(700)
await page.locator('[data-testid="share-save"]').click()
const df = await dlf
if (df) console.log('saved', await df.saveAs(path.join(OUT, 'nsal-board-live-futsal-image-5257.png')))
await page.locator('.modal-close').click()
await page.waitForTimeout(400)
await page.locator('.quarter-chip').first().click()
await page.waitForTimeout(700)
const dlb = page.waitForEvent('download', { timeout: 30000 }).catch(() => null)
await page.getByRole('button', { name: '더보기' }).click()
await page.locator('[data-testid="menu-share-board"]').click()
await page.waitForSelector('[data-testid="share-board"] img', { timeout: 30000 })
await page.waitForTimeout(700)
await page.locator('[data-testid="share-save"]').click()
const db = await dlb
if (db) console.log('saved', await db.saveAs(path.join(OUT, 'nsal-board-live-board-image-5257.png')))
await page.locator('.modal-close').click()
await page.waitForTimeout(400)
await page.locator('[data-testid="futsal-mode"]').click()
await page.waitForTimeout(700)

await page.setViewportSize({ width: 390, height: 844 })
await page.waitForTimeout(1500)
await page.evaluate(() => { const sc = document.querySelector('[data-testid="futsal-records-scroll"]'); sc.scrollTop = 0 })
await page.waitForTimeout(300)
await shot(page, 'nsal-board-live-390-futsal-final.png')
const m1 = await page.evaluate(() => ({
  scrollArea: document.querySelector('[data-testid="futsal-records-scroll"]').clientHeight,
  benchScroll: document.querySelector('.bench').scrollHeight - document.querySelector('.bench').clientHeight,
  overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
}))
console.log('mobile futsal', JSON.stringify(m1))

await page.evaluate(() => { const sc = document.querySelector('[data-testid="futsal-records-scroll"]'); sc.scrollTop = sc.scrollHeight })
await page.waitForTimeout(400)
await shot(page, 'nsal-board-live-390-futsal-scrolled.png')

await page.locator('.quarter-chip').first().click()
await page.waitForTimeout(900)
await shot(page, 'nsal-board-live-390-board-final.png')
await browser.close()
