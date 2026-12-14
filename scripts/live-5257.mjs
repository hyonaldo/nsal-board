// 라이브(https://nsal-board.vercel.app) 최종 검증 + 실제 데이터 채우기
//   1) 숨김 처리: 파서 버그 산물 '동균대기', IMG_5257 명단에 없는 '승우'
//   2) IMG_5257 명단 업로드(참석 18 · 불참 1)
//   3) 풋살: 랜덤 3팀(6/6/6, 크랙·올드 분산) · 팀 간 드래그 · 6쿼터 점수/골·어시 · 이미지 저장
//   4) 11:11: 1~4쿼터 배치(11명+교체 페어, GK) · 골/어시/상대 점수 · 이미지 저장
//   5) 새로고침 유지 확인, 데스크톱/모바일 스크린샷
// 실행: node scripts/live-5257.mjs [futsal|board|verify]
import fs from 'node:fs'
import path from 'node:path'
import { chromium } from 'playwright-core'

const BASE = process.env.BASE_URL || 'https://nsal-board.vercel.app'
const OUT = process.env.OUT_DIR || '/workspace/downloads'
const IMAGE = '/workspace/attachments/2026-12-14/IMG_5257-529a68295e924a1e919cf565e41fec98.jpg'
const STAGE = process.argv[2] || 'all'
fs.mkdirSync(OUT, { recursive: true })

const report = { base: BASE, checks: [], downloads: [], errors: [] }
const check = (name, cond, detail = '') => {
  report.checks.push({ name, ok: Boolean(cond), detail })
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const NSAL18 = ['완기', '정욱', '성민', '무영', '건욱', '효균', '동영', '정우', '윤제',
  '영호', '준영', '종혁', '유진', '현준', '도익', '성구', '동원', '동균']
const CRACK = ['동균', '준석', '성민', '승우', '윤제', '유진']
const OLD = ['효균', '무영', '정욱', '성구', '영호', '용호']

const browser = await chromium.launch()
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true })
const page = await ctx.newPage()
const pageErrors = []
page.on('pageerror', (e) => pageErrors.push(String(e)))
page.on('console', (m) => m.type() === 'error' && pageErrors.push(`console:${m.text()}`))
page.on('dialog', (d) => d.accept())

const zoneToken = (zone, id) => `[data-zone="${zone}"] [data-player-id="${id}"]`
const toastText = async () => {
  const t = page.locator('.toast')
  return (await t.count()) ? (await t.first().innerText()).trim() : ''
}
const box = async (sel) => page.locator(sel).first().boundingBox()
const center = async (sel) => {
  const b = await box(sel)
  if (!b) throw new Error(`no box: ${sel}`)
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 }
}
const pitchPoint = async (x, y) => {
  const b = await box('.pitch')
  return { x: b.x + (b.width * x) / 100, y: b.y + (b.height * y) / 100 }
}
async function dragTo(fromSel, target, { hold = null } = {}) {
  const from = await center(fromSel)
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  const dir = target.y >= from.y ? 1 : -1
  await page.mouse.move(from.x, from.y + dir * 40, { steps: 6 })
  await sleep(90)
  await page.mouse.move(target.x, target.y, { steps: 18 })
  await sleep(160)
  if (hold) await hold()
  await page.mouse.up()
  await sleep(420)
}
// 동기화 큐가 서버에 저장될 때까지 기다린다 (KV 는 같은 키에 1초 1회만 쓸 수 있어 429가 날 수 있다)
const settle = async (timeout = 20000) => {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    const t = await page.locator('.sync-badge').innerText().catch(() => '')
    if (t.includes('실시간 동기화')) return true
    await sleep(300)
  }
  return false
}
const dragPaced = async (fromSel, target, opts) => {
  await dragTo(fromSel, target, opts)
  await settle()
}
const clickPaced = async (locator) => {
  await locator.click()
  await sleep(250)
  await settle()
}
const zoneCenter = async (zone) => center(`[data-zone="${zone}"] .token-grid`)
const goFutsal = async () => {
  await page.locator('[data-testid="futsal-mode"]').click()
  await page.waitForSelector('[data-testid="futsal-board"]')
  await sleep(400)
}
const goBoard = async (q = 0) => {
  await page.locator('.quarter-chip').nth(q).click()
  await sleep(450)
}
const teamCounts = () => page.$$eval('[data-futsal-zone]', (els) => els.map((e) => e.querySelectorAll('.token').length))
const teamNames = () => page.$$eval('[data-futsal-zone]', (els) =>
  els.map((e) => [...e.querySelectorAll('.token .token-name')].map((n) => n.textContent.trim())))
const saveShot = async (name) => {
  const p = path.join(OUT, name)
  await page.screenshot({ path: p })
  report.downloads.push(p)
  return p
}

await page.goto(BASE, { waitUntil: 'networkidle', timeout: 60000 })
await page.waitForSelector('[data-zone="attending"] .token', { timeout: 30000 })
await sleep(900)
check('라이브 접속', (await page.title()).includes('NSAL Board'))

// ---------------------------------------------------------------- 1) 숨김 처리
if (STAGE === 'all' || STAGE === 'roster') {
  const hide = async (name) => {
    await page.locator('.action-btn.add').click()
    await page.waitForSelector('.modal')
    const row = page.locator('.roster-list li', { hasText: name }).first()
    if (!(await row.count())) {
      await page.locator('.modal-close').click()
      await sleep(300)
      return false
    }
    await row.locator('button.mini-btn.danger').click()
    await sleep(700)
    await page.locator('.modal-close').click()
    await sleep(400)
    return true
  }
  const hidBug = await hide('동균대기')
  check("파서 버그 산물 '동균대기' 말 숨김", hidBug, await toastText())
  const hidSeung = await hide('승우')
  check("IMG_5257 에 없는 '승우' 말 숨김(복원 가능)", hidSeung, await toastText())
  const visible = await page.$$eval('.bench .token .token-name', (els) => els.map((e) => e.textContent.trim()))
  check('숨김 뒤 명단에 두 말이 없음', !visible.includes('동균대기') && !visible.includes('승우'), visible.join(','))

  // ---------------------------------------------------------------- 2) IMG_5257 업로드
  await page.locator('[data-testid="import-open"]').click()
  await page.locator('[data-testid="import-file"]').setInputFiles(IMAGE)
  await page.waitForFunction('!document.querySelector(".import-modal")', null, { timeout: 240000 }).catch(() => {})
  await sleep(900)
  const toast = await toastText()
  check('IMG_5257 OCR → 참석 18 · 불참 1', toast.includes('참석 18') && toast.includes('불참 1'), toast)
  const att = await page.$$eval('[data-zone="attending"] .token .token-name', (els) => els.map((e) => e.textContent.trim()))
  const abs = await page.$$eval('[data-zone="absent"] .token .token-name', (els) => els.map((e) => e.textContent.trim()))
  check('참석 18명', att.length === 18 && NSAL18.every((n) => att.includes(n)), `${att.length}: ${att.join(',')}`)
  check('불참 1명(시경)', abs.length === 1 && abs[0] === '시경', abs.join(','))
  check("'대기' 류 가짜 이름 없음", !att.concat(abs).some((n) => /대기/.test(n)), att.join(','))
}

// ---------------------------------------------------------------- 3) 풋살
if (STAGE === 'all' || STAGE === 'futsal') {
  await goFutsal()
  check('풋살: 상대팀 입력 대신 랜덤/이미지 버튼',
    !(await page.locator('.match-opp').count()) &&
      Boolean(await page.evaluate(() => document.querySelector('.match-strip')?.contains(document.querySelector('[data-testid="futsal-random"]')))))

  await page.locator('[data-testid="futsal-random"]').click()
  await page.waitForFunction(() => document.querySelectorAll('[data-futsal-zone] .token').length === 18, null, { timeout: 15000 }).catch(() => {})
  await sleep(900)
  const counts = await teamCounts()
  check('랜덤 3팀 배정: 18명 → 6/6/6', JSON.stringify(counts) === '[6,6,6]', JSON.stringify(counts))
  const names = await teamNames()
  const countIn = (list, group) => list.filter((n) => group.includes(n)).length
  const crack = names.map((l) => countIn(l, CRACK))
  const old = names.map((l) => countIn(l, OLD))
  const spread = (a) => Math.max(...a) - Math.min(...a)
  check('크랙 4명 분산 (팀별 편차 ≤1)', spread(crack) <= 1, JSON.stringify(crack))
  check('올드 5명 분산 (팀별 편차 ≤1)', spread(old) <= 1, JSON.stringify(old))

  // 팀 간 드래그 검증: A → C 로 옮겼다가 되돌리기
  const before = await teamCounts()
  const aId = await page.$$eval('[data-futsal-zone="A"] .token', (els) => els[0].getAttribute('data-player-id'))
  await dragTo(`[data-futsal-zone="A"] [data-player-id="${aId}"]`, await center('[data-futsal-zone="C"]'))
  const moved = await page.$$eval('[data-futsal-zone="C"] .token', (els, id) => els.some((e) => e.getAttribute('data-player-id') === id), aId)
  const afterDrag = await teamCounts()
  check('팀 간 드래그(A→C) 반영', moved && afterDrag[2] === before[2] + 1, JSON.stringify({ before, afterDrag }))
  await page.getByRole('button', { name: '되돌리기' }).click()
  await sleep(900)
  const restored = await teamCounts()
  check('되돌리기로 6/6/6 복원', JSON.stringify(restored) === '[6,6,6]', JSON.stringify(restored))

  // 6쿼터 점수·골/어시
  const ROUNDS = [
    { score: [2, 1], g: [2, 0], a: [1, 0] },
    { score: [1, 1], g: [1, 0], a: [0, 1] },
    { score: [3, 0], g: [3, 0], a: [2, 0] },
    { score: [1, 2], g: [1, 0], a: [1, 2] },
    { score: [2, 2], g: [2, 0], a: [2, 1] },
    { score: [1, 3], g: [1, 0], a: [0, 3] },
  ]
  for (let r = 0; r < 6; r += 1) {
    await page.locator(`[data-testid="futsal-round-${r}"]`).click()
    await sleep(350)
    const home = await page.locator('[data-testid="futsal-pair-home"]').inputValue()
    const away = await page.locator('[data-testid="futsal-pair-away"]').inputValue()
    const [hs, as] = ROUNDS[r].score
    for (let i = 0; i < hs; i += 1) await page.locator(`[data-testid="futsal-score-plus-${home}"]`).click()
    for (let i = 0; i < as; i += 1) await page.locator(`[data-testid="futsal-score-plus-${away}"]`).click()
    await sleep(300)
    const rowIds = await page.$$eval('.futsal-stat-row', (els) => els.map((e) => e.getAttribute('data-testid').replace('futsal-stat-', '')))
    const homeIds = await page.$$eval(`[data-futsal-zone="${home}"] .token`, (els) => els.map((e) => e.getAttribute('data-player-id')))
    const awayIds = await page.$$eval(`[data-futsal-zone="${away}"] .token`, (els) => els.map((e) => e.getAttribute('data-player-id')))
    const hScorer = rowIds.find((id) => homeIds.includes(id))
    const hAssist = rowIds.filter((id) => homeIds.includes(id))[1]
    const aScorer = rowIds.find((id) => awayIds.includes(id))
    const [hg, ha] = ROUNDS[r].g
    const [ag, aa] = ROUNDS[r].a
    for (let i = 0; i < hg; i += 1) if (hScorer) await page.locator(`[data-testid="futsal-g-plus-${hScorer}"]`).click()
    for (let i = 0; i < ha; i += 1) if (hAssist) await page.locator(`[data-testid="futsal-a-plus-${hAssist}"]`).click()
    for (let i = 0; i < ag; i += 1) if (aScorer) await page.locator(`[data-testid="futsal-g-plus-${aScorer}"]`).click()
    for (let i = 0; i < aa; i += 1) if (aScorer) await page.locator(`[data-testid="futsal-a-plus-${aScorer}"]`).click()
    await sleep(350)
  }
  const chips = await page.$$eval('.futsal-round-chip strong', (els) => els.map((e) => e.textContent.replace(/\s/g, '')))
  check('6쿼터 스코어 기록 (2:1·1:1·3:0·1:2·2:2·1:3)',
    JSON.stringify(chips) === JSON.stringify(['A2:1B', 'B1:1C', 'C3:0A', 'A1:2B', 'B2:2C', 'C1:3A']), chips.join(' '))
  const table = await page.$$eval('[data-testid="futsal-standings"] tbody tr', (rows) =>
    rows.map((r) => [...r.querySelectorAll('th,td')].map((c) => c.textContent.trim())))
  check('A·B·C 전적 자동 집계', table.every((r) => Number(r[1]) === 4), JSON.stringify(table))
  const goals = await page.$$eval('.futsal-stat-row .col-ga em', (els) => els.map((e) => e.textContent.trim()))
  check('골·어시 기록 있음', goals.some((v) => v !== '0'), goals.join(','))
  await saveShot('nsal-board-live-1440-futsal-5257.png')

  // 풋살 이미지 저장
  const dl = page.waitForEvent('download', { timeout: 30000 }).catch(() => null)
  await page.locator('[data-testid="futsal-share"]').click()
  await page.waitForSelector('[data-testid="share-futsal"] img', { timeout: 30000 })
  await sleep(600)
  await page.locator('[data-testid="share-save"]').click()
  const d = await dl
  if (d) {
    const p = path.join(OUT, 'nsal-board-live-futsal-image-5257.png')
    await d.saveAs(p)
    report.downloads.push(p)
    check('풋살 이미지 저장', fs.statSync(p).size > 20000, `${d.suggestedFilename()} ${fs.statSync(p).size}B`)
  } else check('풋살 이미지 저장', false, 'no download')
  await page.locator('.modal-close').click()
  await sleep(400)
}

// ---------------------------------------------------------------- 4) 11:11 1~4쿼터
if (STAGE === 'board1' || STAGE === 'all') {
  const FORMATION = [
    [20, 82], [38, 84], [62, 84], [80, 82],
    [30, 70], [50, 68], [70, 70],
    [25, 58], [50, 56], [75, 58],
  ]
  const release = async (a, b) => { for (const [x, y] of b) await dragPaced(zoneToken('attending', a), await pitchPoint(x, y)) }

  // 1쿼터: 11자리(10명 + 교체 페어) + GK — 실제 드래그로 배치하고 한 건마다 저장을 확인한다
  await goBoard(0)
  await page.waitForSelector('.pitch')
  const att = await page.$$eval('[data-zone="attending"] .token', (els) => els.map((e) => e.getAttribute('data-player-id')))
  await dragPaced(zoneToken('attending', att[0]), await pitchPoint(44, 93)) // GK (골 박스)
  const ids = att.slice(1, 11)
  for (let i = 0; i < ids.length; i += 1) {
    const inPitch = await page.locator(`.pitch [data-player-id="${ids[i]}"]`).count()
    if (inPitch) continue
    await dragPaced(zoneToken('attending', ids[i]), await pitchPoint(FORMATION[i][0], FORMATION[i][1]))
  }
  // 교체 페어: 11번째 선수를 필드의 한 자리(포워드) 위에 포개 놓는다
  const pairSpot = await center(`.pitch [data-player-id="${ids[8]}"]`)
  await dragPaced(zoneToken('attending', att[11]), pairSpot)
  void release
  const q1 = await page.evaluate(() => ({
    pitch: document.querySelectorAll('.pitch [data-player-id]').length,
    pairs: document.querySelectorAll('.pitch [data-pair="true"]').length,
    gk: document.querySelectorAll('.pitch [data-gk="true"]').length,
    counter: document.querySelector('.field-counter')?.textContent.replace(/\s+/g, ' ').trim(),
  }))
  check('1Q: 필드 11자리(교체 페어 포함) + GK', q1.pitch >= 10 && q1.pairs === 1 && q1.gk === 1 && /11\s*\/\s*11/.test(q1.counter || ''), JSON.stringify(q1))
  await saveShot('nsal-board-live-1440-board-1q.png')

  // 2~4쿼터: 이전 쿼터 복사 후 조금씩 바꾼다
  for (let q = 1; q <= 3; q += 1) {
    await goBoard(q)
    await page.getByRole('button', { name: '더보기' }).click()
    await page.locator('.menu [role="menuitem"]', { hasText: '이전 쿼터 복사' }).click()
    await sleep(600)
    await settle()
    await goBoard(q)
    await sleep(400)
    const info = await page.evaluate(() => ({
      pitch: document.querySelectorAll('.pitch [data-player-id]').length,
      pairs: document.querySelectorAll('.pitch [data-pair="true"]').length,
      gk: document.querySelectorAll('.pitch [data-gk="true"]').length,
    }))
    check(`${q + 1}Q: 이전 쿼터 배치 복사됨 (${info.pitch}자리·페어 ${info.pairs}·GK ${info.gk})`, info.pitch >= 10 && info.gk === 1, JSON.stringify(info))
    // 쿼터마다 교체 1명: 필드의 한 명을 참석으로 내리고, 벤치 선수를 그 자리에 넣는다
    const onPitch = await page.$$eval('.pitch .token:not([data-pair="true"])', (els) => els.map((e) => e.getAttribute('data-player-id')))
    const outId = onPitch[(q * 2) % onPitch.length]
    const outPos = await page.locator(`.pitch [data-player-id="${outId}"]`).boundingBox()
    await dragPaced(`.pitch [data-player-id="${outId}"]`, await zoneCenter('attending'))
    const benchIds = await page.$$eval('[data-zone="attending"] .token', (els) => els.map((e) => e.getAttribute('data-player-id')))
    const subId = benchIds[benchIds.length - 1 - q]
    await dragPaced(zoneToken('attending', subId), { x: outPos.x + outPos.width / 2, y: outPos.y + outPos.height / 2 })
  }

  // 쿼터별 골/어시·상대 점수
  const REC = [
    { g: 2, a: 1, opp: 1 },
    { g: 1, a: 1, opp: 2 },
    { g: 3, a: 2, opp: 0 },
    { g: 2, a: 2, opp: 3 },
  ]
  for (let q = 0; q < 4; q += 1) {
    await goBoard(q)
    await sleep(300)
    const rows = await page.$$eval('.record-table.players tbody tr', (els) => els.map((e) => e.querySelector('th')?.textContent.trim()))
    const names = await page.$$eval('.record-table.players tbody tr', (els) =>
      els.map((e) => ({ name: e.querySelector('th')?.textContent.trim(), id: e.getAttribute('data-player-id') })))
    const usable = names.filter((r) => r.name && NSAL18.includes(r.name.replace(/\s.*/, '')) || NSAL18.includes(r.name))
    const p1 = usable[0]
    const p2 = usable[1]
    const oppPlus = page.locator('button[aria-label="상대 점수 더하기"]')
    for (let i = 0; i < REC[q].opp; i += 1) await clickPaced(oppPlus)
    if (p1) for (let i = 0; i < REC[q].g; i += 1) {
      await clickPaced(page.getByRole('button', { name: `${p1.name} 골 더하기` }))
    }
    if (p2) for (let i = 0; i < REC[q].a; i += 1) {
      await clickPaced(page.getByRole('button', { name: `${p2.name} 어시 더하기` }))
    }
    void rows
  }
  await goBoard(0)
  await sleep(500)
  const totals = await page.evaluate(() => ({
    quarters: [...document.querySelectorAll('.quarter-chips .quarter-chip')].slice(0, 4).map((b) => b.textContent.replace(/\s+/g, '')),
    total: document.querySelector('.match-total')?.textContent.replace(/\s+/g, ' ').trim(),
  }))
  check('1~4쿼터 점수·합계 표시', totals.quarters.length === 4 && /\d+:\d+/.test(totals.total || ''), JSON.stringify(totals))
  await saveShot('nsal-board-live-1440-board-filled.png')

  // 11:11 이미지 저장
  const dlb = page.waitForEvent('download', { timeout: 30000 }).catch(() => null)
  await page.getByRole('button', { name: '더보기' }).click()
  await page.locator('[data-testid="menu-share-board"]').click()
  await page.waitForSelector('[data-testid="share-board"] img', { timeout: 30000 })
  await sleep(700)
  await page.locator('[data-testid="share-save"]').click()
  const db = await dlb
  if (db) {
    const p = path.join(OUT, 'nsal-board-live-board-image-5257.png')
    await db.saveAs(p)
    report.downloads.push(p)
    check('11:11 작전판 이미지 저장', fs.statSync(p).size > 20000, `${db.suggestedFilename()} ${fs.statSync(p).size}B`)
  } else check('11:11 작전판 이미지 저장', false, 'no download')
  await page.locator('.modal-close').click()
  await sleep(300)
}

// ---------------------------------------------------------------- 5) 새로고침 · 모바일
if (STAGE === 'all' || STAGE === 'verify') {
  await page.reload({ waitUntil: 'networkidle' })
  await page.waitForSelector('[data-zone="attending"] .token', { timeout: 30000 })
  await sleep(1200)
  const att = await page.$$eval('[data-zone="attending"] .token .token-name', (els) => els.map((e) => e.textContent.trim()))
  const abs = await page.$$eval('[data-zone="absent"] .token .token-name', (els) => els.map((e) => e.textContent.trim()))
  check('새로고침: 참석 18 · 불참 1 유지', att.length === 18 && abs.join(',') === '시경', `${att.length}/${abs.join(',')}`)
  const q1 = await page.evaluate(() => ({
    pitch: document.querySelectorAll('.pitch [data-player-id]').length,
    pairs: document.querySelectorAll('.pitch [data-pair="true"]').length,
    gk: document.querySelectorAll('.pitch [data-gk="true"]').length,
    counter: document.querySelector('.field-counter')?.textContent.replace(/\s+/g, ' ').trim(),
  }))
  check('새로고침: 1Q 작전판 배치·페어·GK 유지', q1.pitch >= 10 && q1.pairs === 1 && q1.gk === 1, JSON.stringify(q1))
  await goFutsal()
  const counts = await teamCounts()
  check('새로고침: 풋살 팀 배정 유지(6/6/6)', JSON.stringify(counts) === '[6,6,6]', JSON.stringify(counts))
  const chips = await page.$$eval('.futsal-round-chip strong', (els) => els.map((e) => e.textContent.replace(/\s/g, '')))
  check('새로고침: 6쿼터 스코어 유지', JSON.stringify(chips) === JSON.stringify(['A2:1B', 'B1:1C', 'C3:0A', 'A1:2B', 'B2:2C', 'C1:3A']), chips.join(' '))
  await saveShot('nsal-board-live-1440-futsal-final.png')

  // 모바일 390
  await page.setViewportSize({ width: 390, height: 844 })
  await sleep(1200)
  await saveShot('nsal-board-live-390-futsal-final.png')
  const m = await page.evaluate(() => ({
    overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
    futsalScroll: (() => { const f = document.querySelector('.futsal'); return f ? f.scrollHeight - f.clientHeight : null })(),
    cards: [...document.querySelectorAll('[data-futsal-zone]')].map((c) => c.querySelectorAll('.token').length),
  }))
  check('모바일 390 풋살: 가로 넘침 없음', !m.overflowX, JSON.stringify(m))
  check('모바일 390 풋살: 3팀 스크롤 없음·6/6/6', m.futsalScroll <= 1 && JSON.stringify(m.cards) === '[6,6,6]', JSON.stringify(m))
  await page.locator('.quarter-chip').first().click()
  await sleep(700)
  await saveShot('nsal-board-live-390-board-final.png')
  const mb = await page.evaluate(() => ({ overflowX: document.documentElement.scrollWidth > window.innerWidth + 1 }))
  check('모바일 390 11:11: 가로 넘침 없음', !mb.overflowX)
}

// ---------------------------------------------------------------- 5-1) 팀 재배정 (11:11 드래그로 팀에서 빠진 선수 복구)
if (STAGE === 'teams') {
  await goFutsal()
  await page.locator('[data-testid="futsal-random"]').click()
  await page.waitForFunction(() => document.querySelectorAll('[data-futsal-zone] .token').length === 18, null, { timeout: 15000 }).catch(() => {})
  await settle()
  await sleep(800)
  const counts = await teamCounts()
  const names = await teamNames()
  const countIn = (list, group) => list.filter((n) => group.includes(n)).length
  const spread = (a) => Math.max(...a) - Math.min(...a)
  check('팀 재배정 6/6/6', JSON.stringify(counts) === '[6,6,6]', JSON.stringify(counts))
  check('크랙 분산', spread(names.map((l) => countIn(l, CRACK))) <= 1, JSON.stringify(names.map((l) => countIn(l, CRACK))))
  check('올드 분산', spread(names.map((l) => countIn(l, OLD))) <= 1, JSON.stringify(names.map((l) => countIn(l, OLD))))
  const fchips = await page.$$eval('.futsal-round-chip strong', (els) => els.map((e) => e.textContent.replace(/\s/g, '')))
  check('6쿼터 스코어 유지', JSON.stringify(fchips) === JSON.stringify(['A2:1B', 'B1:1C', 'C3:0A', 'A1:2B', 'B2:2C', 'C1:3A']), fchips.join(' '))
  await saveShot('nsal-board-live-1440-futsal-5257.png')
}

// ---------------------------------------------------------------- 6) 최종 상태 확인 (읽기 전용)
if (STAGE === 'final' || STAGE === 'all') {
  await page.reload({ waitUntil: 'networkidle' })
  await page.waitForSelector('[data-zone="attending"] .token', { timeout: 30000 })
  await sleep(1500)
  // 참석 = 명단에 남은 사람 + 필드에 올라간 사람 (필드로 가면 참석 목록에서는 빠진다)
  const namesOn = (sels) => page.evaluate((list) => {
    const ids = new Set()
    const nameOf = new Map()
    for (const sel of list) {
      for (const el of document.querySelectorAll(sel)) {
        const id = el.getAttribute('data-player-id')
        if (id) ids.add(id)
        const sub = el.getAttribute('data-pair-sub')
        if (sub) ids.add(sub)
        const n = el.querySelector('.token-name')?.textContent.trim()
        if (n) nameOf.set(id, n)
      }
    }
    return [...ids]
  }, sels)
  const attIds = await namesOn(['[data-zone="attending"] .token', '.pitch .token'])
  const abs = await page.$$eval('[data-zone="absent"] .token .token-name', (els) => els.map((e) => e.textContent.trim()))
  check('최종: 참석 18 · 불참 1(시경)', attIds.length === 18 && abs.join(',') === '시경', `${attIds.length} / ${abs.join(',')}`)

  for (let q = 0; q < 4; q += 1) {
    await goBoard(q)
    await sleep(500)
    const info = await page.evaluate(() => ({
      tokens: document.querySelectorAll('.pitch .token').length,
      spots: [...document.querySelectorAll('.pitch .token')].filter((t) => t.getAttribute('data-pair') !== 'true' || t.classList.contains('token-pair')).length,
      pairs: document.querySelectorAll('.pitch [data-pair="true"]').length,
      gk: document.querySelectorAll('.pitch [data-gk="true"]').length,
      counter: document.querySelector('.field-counter')?.textContent.replace(/\s+/g, ' ').trim(),
      chip: document.querySelector('.quarter-chips .quarter-chip')?.textContent.replace(/\s+/g, ''),
      totals: document.querySelector('.match-total')?.textContent.replace(/\s+/g, ' ').trim(),
    }))
    check(`${q + 1}Q 배치 유지 (11자리·페어 1·GK 1)`,
      info.pairs === 1 && info.gk === 1 && /11\s*\/\s*11/.test(info.counter || '') && info.tokens === 11,
      JSON.stringify(info))
  }
  const chips = await page.$$eval('.quarter-chips .quarter-chip', (els) => els.map((b) => b.textContent.replace(/\s+/g, '')))
  check('1~4쿼터 점수 (2:1·1:2·3:0·2:3)', JSON.stringify(chips.slice(0, 4)) === JSON.stringify(['1Q2:1', '2Q1:2', '3Q3:0', '4Q2:3']), chips.join(' '))
  const total = await page.locator('.match-total').innerText()
  check('합계 8:6', total.replace(/\s+/g, ' ').includes('8:6'), total.replace(/\s+/g, ' '))
  await goBoard(0)
  await sleep(400)
  await saveShot('nsal-board-live-1440-board-final.png')

  // 11:11 이미지 저장
  const dlb = page.waitForEvent('download', { timeout: 30000 }).catch(() => null)
  await page.getByRole('button', { name: '더보기' }).click()
  await page.locator('[data-testid="menu-share-board"]').click()
  await page.waitForSelector('[data-testid="share-board"] img', { timeout: 30000 })
  await sleep(800)
  await page.locator('[data-testid="share-save"]').click()
  const db = await dlb
  if (db) {
    const p = path.join(OUT, 'nsal-board-live-board-image-5257.png')
    await db.saveAs(p)
    report.downloads.push(p)
    check('11:11 작전판 이미지 저장(4쿼터)', fs.statSync(p).size > 20000, `${db.suggestedFilename()} ${fs.statSync(p).size}B`)
  } else check('11:11 작전판 이미지 저장(4쿼터)', false, 'no download')
  await page.locator('.modal-close').click()
  await sleep(400)

  // 풋살 화면
  await goFutsal()
  await sleep(800)
  const counts = await teamCounts()
  check('최종 풋살: 6/6/6', JSON.stringify(counts) === '[6,6,6]', JSON.stringify(counts))
  const names = await teamNames()
  const countIn = (list, group) => list.filter((n) => group.includes(n)).length
  const spread = (a) => Math.max(...a) - Math.min(...a)
  const crack = names.map((l) => countIn(l, CRACK))
  const old = names.map((l) => countIn(l, OLD))
  check('최종 풋살: 크랙 분산', spread(crack) <= 1, JSON.stringify(crack))
  check('최종 풋살: 올드 분산', spread(old) <= 1, JSON.stringify(old))
  const fchips = await page.$$eval('.futsal-round-chip strong', (els) => els.map((e) => e.textContent.replace(/\s/g, '')))
  check('최종 풋살: 6쿼터 스코어 (2:1·1:1·3:0·1:2·2:2·1:3)',
    JSON.stringify(fchips) === JSON.stringify(['A2:1B', 'B1:1C', 'C3:0A', 'A1:2B', 'B2:2C', 'C1:3A']), fchips.join(' '))
  const table = await page.$$eval('[data-testid="futsal-standings"] tbody tr', (rows) =>
    rows.map((r) => [...r.querySelectorAll('th,td')].map((c) => c.textContent.trim())))
  check('최종 풋살: A·B·C 전적', table.every((r) => Number(r[1]) === 4) && table[0][7] === '6', JSON.stringify(table))
  await page.locator('[data-testid="futsal-round-2"]').click()
  await sleep(500)
  const statRows = await page.$$eval('.futsal-stat-row', (els) => els.map((e) => [...e.querySelectorAll('.col-ga em')].map((x) => x.textContent.trim())))
  check('최종 풋살: 3Q 골/어시 표시', statRows.some((r) => r.some((v) => v !== '0')), JSON.stringify(statRows))
  await page.locator('[data-testid="futsal-round-0"]').click()
  await sleep(400)
  await saveShot('nsal-board-live-1440-futsal-final.png')

  const dlf = page.waitForEvent('download', { timeout: 30000 }).catch(() => null)
  await page.locator('[data-testid="futsal-share"]').click()
  await page.waitForSelector('[data-testid="share-futsal"] img', { timeout: 30000 })
  await sleep(800)
  await page.locator('[data-testid="share-save"]').click()
  const df = await dlf
  if (df) {
    const p = path.join(OUT, 'nsal-board-live-futsal-image-5257.png')
    await df.saveAs(p)
    report.downloads.push(p)
    check('풋살 이미지 저장(최종)', fs.statSync(p).size > 20000, `${df.suggestedFilename()} ${fs.statSync(p).size}B`)
  } else check('풋살 이미지 저장(최종)', false, 'no download')
  await page.locator('.modal-close').click()
  await sleep(400)

  // 모바일 390
  await page.setViewportSize({ width: 390, height: 844 })
  await sleep(1400)
  await saveShot('nsal-board-live-390-futsal-final.png')
  const m = await page.evaluate(() => ({
    overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
    futsalScroll: (() => { const f = document.querySelector('.futsal'); return f ? f.scrollHeight - f.clientHeight : null })(),
    cards: [...document.querySelectorAll('[data-futsal-zone]')].map((c) => c.querySelectorAll('.token').length),
    clipped: (() => {
      const out = []
      for (const card of document.querySelectorAll('[data-futsal-zone]')) {
        const c = card.getBoundingClientRect()
        for (const t of card.querySelectorAll('.token')) {
          const r = t.getBoundingClientRect()
          if (r.left < c.left - 1 || r.right > c.right + 1 || r.top < c.top - 1 || r.bottom > c.bottom + 1) out.push(t.textContent.trim())
        }
      }
      return out
    })(),
  }))
  check('모바일 390: 풋살 3팀 스크롤 없음·6/6/6·안 잘림',
    !m.overflowX && m.futsalScroll <= 1 && JSON.stringify(m.cards) === '[6,6,6]' && m.clipped.length === 0, JSON.stringify(m))
  await page.locator('.quarter-chip').first().click()
  await sleep(900)
  await saveShot('nsal-board-live-390-board-final.png')
  const mb = await page.evaluate(() => ({
    overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
    tokens: document.querySelectorAll('.pitch .token').length,
    gk: document.querySelectorAll('.pitch [data-gk="true"]').length,
  }))
  check('모바일 390: 11:11 화면(넘침 없음·GK)', !mb.overflowX && mb.gk === 1, JSON.stringify(mb))
}

check('페이지 에러 없음', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '))
fs.writeFileSync('/workspace/.nsal-live-5257-report.json', JSON.stringify(report, null, 2))
console.log(`\nchecks: ${report.checks.filter((c) => c.ok).length}/${report.checks.length}`)
console.log('downloads:', report.downloads.join(', '))
await browser.close()
process.exit(report.checks.every((c) => c.ok) ? 0 : 1)
