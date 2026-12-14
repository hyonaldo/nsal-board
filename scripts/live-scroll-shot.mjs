// 라이브 풋살 화면 스크롤 상태 스크린샷 (읽기 전용)
//   node scripts/live-scroll-shot.mjs
import fs from 'node:fs'
import path from 'node:path'
import { chromium } from 'playwright-core'

const BASE = process.env.BASE_URL || 'https://nsal-board.vercel.app'
const OUT = process.env.OUT_DIR || '/workspace/downloads'
fs.mkdirSync(OUT, { recursive: true })

const browser = await chromium.launch()
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
const page = await ctx.newPage()
await page.goto(BASE, { waitUntil: 'networkidle', timeout: 60000 })
await page.waitForSelector('[data-zone="attending"] .token', { timeout: 30000 })
await page.locator('[data-testid="futsal-mode"]').click()
await page.waitForSelector('[data-testid="futsal-board"]')
await page.waitForTimeout(900)

const info = {}
const measure = async (tag) => {
  info[tag] = await page.evaluate(() => {
    const sc = document.querySelector('[data-testid="futsal-records-scroll"]')
    const chips = document.querySelector('.futsal-rounds')
    const bench = document.querySelector('.bench')
    return {
      benchFixed: bench.classList.contains('bench-fixed'),
      benchScroll: bench.scrollHeight - bench.clientHeight,
      scrollArea: sc.clientHeight,
      scrollContent: sc.scrollHeight,
      scrollTop: sc.scrollTop,
      chipsTop: Math.round(chips.getBoundingClientRect().top),
      chipsBottom: Math.round(chips.getBoundingClientRect().bottom),
      vh: window.innerHeight,
    }
  })
}
await measure('top')
await page.evaluate(() => { const sc = document.querySelector('[data-testid="futsal-records-scroll"]'); sc.scrollTop = sc.scrollHeight })
await page.waitForTimeout(400)
await measure('bottom')
await page.screenshot({ path: path.join(OUT, 'nsal-board-live-1440-futsal-scrolled.png') })

await page.setViewportSize({ width: 390, height: 844 })
await page.waitForTimeout(1200)
await page.evaluate(() => { const sc = document.querySelector('[data-testid="futsal-records-scroll"]'); sc.scrollTop = sc.scrollHeight })
await page.waitForTimeout(400)
await measure('mobile-bottom')
await page.screenshot({ path: path.join(OUT, 'nsal-board-live-390-futsal-scrolled.png') })
console.log(JSON.stringify(info, null, 1))
await browser.close()
