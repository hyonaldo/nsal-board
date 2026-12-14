// 라이브(nsal-board.vercel.app) 읽기 전용 검증 — 참석/불참 박스 자동 확장 + 1Q~6Q 고정 헤더
//
//  · 데이터는 절대 건드리지 않는다: 풋살 화면 열기(로컬 상태)와 스크롤·측정만 한다.
//    (랜덤 배정·드래그·점수 변경 없음 → KV 버전이 그대로인지 앞뒤로 확인한다)
//  · 실행: node scripts/live-bench-verify.mjs
//  · 산출: /workspace/downloads/nsal-board-live-{390,1440}-bench-fix.png,
//          /workspace/downloads/nsal-board-live-{390,1440}-board-keep.png, 리포트 JSON
import fs from 'node:fs'
import { chromium } from 'playwright-core'

const BASE = process.env.BASE_URL || 'https://nsal-board.vercel.app'
const OUT = process.env.OUT_DIR || '/workspace/downloads'
const API = 'https://nsal-board-sync.hunsu-omok.workers.dev'
const DATE = process.env.MATCH_DATE || new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10)
fs.mkdirSync(OUT, { recursive: true })

const report = { base: BASE, date: DATE, before: null, after: null, checks: [], downloads: [], errors: [] }
const check = (name, ok, detail = '') => {
  report.checks.push({ name, ok: Boolean(ok), detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const getJson = async (path) => {
  const res = await fetch(`${API}${path}`, { headers: { 'user-agent': 'nsal-board-verify' } })
  return res.ok ? res.json() : null
}
const snapshot = async () => {
  const roster = await getJson('/v2/roster')
  const match = await getJson(`/v2/match/${DATE}`)
  return {
    rosterVersion: roster?.version ?? null,
    matchVersion: match?.version ?? null,
    updatedAt: match?.updatedAt ?? null,
    teams: match?.match?.futsal?.teams || null,
    attendanceCount: Object.keys(match?.match?.attendance || {}).length,
    positions: Object.values(match?.match?.quarters || {}).map((q) => Object.keys(q.positions || {}).length),
  }
}

const measure = (page) =>
  page.evaluate(() => {
    const rect = (el) => {
      if (!el) return null
      const r = el.getBoundingClientRect()
      return { top: Math.round(r.top), bottom: Math.round(r.bottom), h: Math.round(r.height), w: Math.round(r.width) }
    }
    const bench = document.querySelector('.bench')
    const att = document.querySelector('[data-zone="attending"]')
    const abs = document.querySelector('[data-zone="absent"]')
    const chips = document.querySelector('.futsal-rounds')
    const sc = document.querySelector('[data-testid="futsal-records-scroll"]')
    const clipped = []
    for (const zone of [att, abs]) {
      if (!zone) continue
      const zr = zone.getBoundingClientRect()
      for (const tok of zone.querySelectorAll('.token')) {
        const r = tok.getBoundingClientRect()
        if (r.width < 1 || r.height < 1) clipped.push(`숨김:${tok.textContent.trim()}`)
        else if (r.left < zr.left - 1 || r.right > zr.right + 1 || r.top < zr.top - 1 || r.bottom > zr.bottom + 1) {
          clipped.push(`박스밖:${tok.textContent.trim()}`)
        }
      }
    }
    const badge = att?.querySelector('.badge')?.textContent.replace(/\s+/g, ' ').trim() || ''
    const chipsTop = chips ? Math.round(chips.getBoundingClientRect().top) : null
    let chipsAfter = chipsTop
    if (sc && chips) {
      sc.scrollTop = sc.scrollHeight
      chipsAfter = Math.round(chips.getBoundingClientRect().top)
      sc.scrollTop = 0
    }
    return {
      attCount: att ? att.querySelectorAll('.token').length : null,
      absCount: abs ? abs.querySelectorAll('.token').length : null,
      attBadge: badge,
      attEmpty: att?.querySelector('.group-empty')?.textContent.trim() || null,
      att: rect(att),
      abs: rect(abs),
      bench: rect(bench),
      chips: rect(chips),
      scroll: rect(sc),
      benchScroll: bench ? bench.scrollHeight - bench.clientHeight : null,
      scrollH: sc ? sc.clientHeight : null,
      scrollContent: sc ? sc.scrollHeight : null,
      chipsTop,
      chipsAfter,
      chipsInScroll: Boolean(sc && chips && sc.contains(chips)),
      topCounter: document.querySelector('[data-testid="attending-counter"]')?.textContent.replace(/\s+/g, ' ').trim() || '',
      teams: [...document.querySelectorAll('[data-futsal-zone]')].map((z) => [
        z.getAttribute('data-futsal-zone'),
        z.querySelectorAll('.token').length,
      ]),
      clipped,
      overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
      errors: [],
    }
  })

const browser = await chromium.launch()
try {
  report.before = await snapshot()
  console.log('라이브 데이터(전):', JSON.stringify(report.before))

  for (const [label, viewport, hasTouch] of [
    ['390', { width: 390, height: 844 }, true],
    ['1440', { width: 1440, height: 900 }, false],
  ]) {
    const ctx = await browser.newContext({ viewport, hasTouch, isMobile: hasTouch })
    const page = await ctx.newPage()
    const errs = []
    page.on('pageerror', (e) => errs.push(String(e)))
    page.on('console', (m) => m.type() === 'error' && errs.push(`console:${m.text()}`))
    page.on('dialog', (d) => d.dismiss())

    await page.goto(BASE, { waitUntil: 'networkidle', timeout: 60000 })
    await page.waitForSelector('[data-zone="attending"]', { timeout: 20000 })
    await sleep(700)

    // 11:11 화면도 그대로인지 스크린샷 (데이터 유지 확인용, 아무것도 누르지 않는다)
    await page.screenshot({ path: `${OUT}/nsal-board-live-${label}-board-keep.png` })

    await page.locator('[data-testid="futsal-mode"]').click()
    await page.waitForSelector('[data-testid="futsal-board"]', { timeout: 15000 })
    await sleep(700)
    const m = await measure(page)
    m.errors = errs
    report[`futsal_${label}`] = m
    await page.screenshot({ path: `${OUT}/nsal-board-live-${label}-bench-fix.png` })

    const teamTotal = m.teams.reduce((a, [, n]) => a + n, 0)
    // 머리글 표기: "팀 15 · 15명"(팀 인원 · 전체 참석) 또는 팀이 비었을 때 "18명"
    const withTeam = /팀\s*(\d+)\s*·\s*(\d+)명/.exec(m.attBadge)
    const onlyTotal = /^(\d+)명$/.exec(m.attBadge)
    const expectedAtt = withTeam ? Number(withTeam[2]) - Number(withTeam[1]) : onlyTotal ? Number(onlyTotal[1]) : null
    check(`[${label}] 풋살 화면 열림 · 팀 칸 인원`, m.teams.length === 3, JSON.stringify(m.teams))
    check(`[${label}] 참석/불참 말이 1px도 잘리지 않음`, m.clipped.length === 0, m.clipped.join(','))
    check(
      `[${label}] 참석 = 전체 참석 − 팀 인원 (11:11 필드 pos 로 숨기지 않음)`,
      expectedAtt != null && m.attCount === expectedAtt,
      `참석 ${m.attCount} · 예상 ${expectedAtt} · 불참 ${m.absCount} · badge "${m.attBadge}" · top "${m.topCounter}" · teams ${teamTotal}`,
    )
    check(`[${label}] 참석/불참 패널 스크롤 없음`, m.benchScroll <= 1, `benchScroll=${m.benchScroll}`)
    check(`[${label}] 1Q~6Q 줄이 기록 스크롤 밖 고정 헤더`, !m.chipsInScroll && m.chipsTop === m.chipsAfter,
      JSON.stringify({ top: m.chipsTop, after: m.chipsAfter }))
    check(`[${label}] 아래 기록 표는 그 자리에서 스크롤`, m.scrollH >= 96 && m.scrollContent >= m.scrollH,
      JSON.stringify({ scrollH: m.scrollH, content: m.scrollContent }))
    check(`[${label}] 1Q~6Q 줄과 기록 영역이 화면 안`, m.chips.bottom <= viewport.height && m.scroll.top < viewport.height,
      JSON.stringify({ chips: m.chips, scroll: m.scroll, vh: viewport.height }))
    check(`[${label}] 가로 넘침 없음`, !m.overflowX)
    check(`[${label}] 페이지 에러 없음`, errs.length === 0, errs.join(' | '))

    report.downloads.push(`${OUT}/nsal-board-live-${label}-bench-fix.png`, `${OUT}/nsal-board-live-${label}-board-keep.png`)
    await ctx.close()
  }

  report.after = await snapshot()
  console.log('라이브 데이터(후):', JSON.stringify(report.after))
  check(
    '라이브 데이터 그대로 (검증은 읽기 전용: 버전·팀·출석·쿼터 배치 불변)',
    JSON.stringify(report.before) === JSON.stringify(report.after),
    `${JSON.stringify(report.before)} → ${JSON.stringify(report.after)}`,
  )
} catch (e) {
  report.errors.push(String(e))
  console.log('ERROR', String(e).slice(0, 800))
} finally {
  await browser.close()
}

const failed = report.checks.filter((c) => !c.ok)
console.log(`\n결과: ${report.checks.length - failed.length} 통과, ${failed.length} 실패`)
if (failed.length) console.log('실패 항목:\n- ' + failed.map((f) => f.name).join('\n- '))
fs.writeFileSync('/workspace/.nsal-bench-live-report.json', JSON.stringify(report, null, 2))
process.exit(failed.length ? 1 : 0)
