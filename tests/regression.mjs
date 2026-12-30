// NSAL Board 전체 리그레션 테스트
//
// 배포 전에는 새로 바꾼 기능만이 아니라 이 스크립트의 모든 항목을 통과해야 한다.
// (사용자 지시 2026-12-12: "항상 모든 기능에 대해 리그레션 테스트 완료 한 뒤 배포")
//
// 실행:
//   npm run build
//   node tests/regression.mjs                                  # dist 를 내부 서버로 서빙 (기본)
//   BASE_URL=http://127.0.0.1:4173 node tests/regression.mjs    # 외부 서버 사용
//
// 동기화 API는 가로채서 가짜 상태로 대체한다. 운영 데이터는 건드리지 않는다(PUT 차단).

import fs from 'node:fs'
const DOWNLOAD_DIR = process.env.DOWNLOAD_DIR || (fs.existsSync('/workspace') ? '/workspace/downloads' : '/tmp/tboard-downloads')
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { rosterImportTests } from './import-tests.mjs'

const DIST_DIR = fileURLToPath(new URL('../dist/', import.meta.url))
const SAMPLE_IMAGE = fileURLToPath(new URL('./fixtures/band-vote-sample.jpg', import.meta.url))

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.gz': 'application/gzip',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
}

// BASE_URL 이 없으면 dist 를 내부 서버로 서빙한다 (한 줄로 테스트 가능)
async function resolveBaseUrl() {
  if (process.env.BASE_URL) return process.env.BASE_URL
  if (!fs.existsSync(DIST_DIR)) {
    throw new Error('dist 가 없습니다. 먼저 `npm run build` 를 실행하세요.')
  }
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
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  process.on('exit', () => server.close())
  return `http://127.0.0.1:${server.address().port}`
}

const BASE_URL = await resolveBaseUrl()
const SYNC_URL = 'https://nsal-board-sync.hunsu-omok.workers.dev/state'
const SYNC_PATTERN = '**nsal-board-sync.hunsu-omok.workers.dev/**'

let passed = 0
let failed = 0
const failures = []

function check(name, cond, detail = '') {
  if (cond) {
    passed += 1
    console.log(`PASS  ${name}`)
  } else {
    failed += 1
    failures.push(name)
    console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function seedPlayers(extraAttending = 0) {
  const players = [
    { id: 'a1', name: '가선수', group: 'attending', guest: false, pos: null },
    { id: 'a2', name: '나선수', group: 'attending', guest: false, pos: null },
    { id: 'g2', name: '용병2', group: 'attending', guest: true, pos: null },
    { id: 'g10', name: '용병10', group: 'attending', guest: true, pos: null },
    { id: 'g1', name: '용병1', group: 'attending', guest: true, pos: null },
    { id: 'pitch1', name: '필드맨', group: 'attending', guest: false, pos: { x: 50, y: 75 } },
    { id: 'abs1', name: '불참가', group: 'absent', guest: false, pos: null },
    { id: 'abs2', name: '불참나', group: 'absent', guest: false, pos: null },
    { id: 'gabs', name: '용병3', group: 'absent', guest: true, pos: null },
  ]
  for (let i = 1; i <= extraAttending; i += 1) {
    players.push({
      id: `fill${i}`,
      name: `선수${String(i).padStart(2, '0')}`,
      group: 'attending',
      guest: false,
      pos: null,
    })
  }
  return players
}

function todayKey() {
  const d = new Date()
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

function emptyQuarter() {
  return { positions: {}, opponentScore: 0, stats: {}, playOverride: {} }
}

function seedToV2(seed) {
  const roster = seed.map((p) => ({
    id: p.id,
    name: p.name,
    guest: Boolean(p.guest || p.group === 'guest' || /^guest-\d+$/.test(p.id)),
    hidden: Boolean(p.hidden),
  }))
  const match = {
    date: todayKey(),
    opponent: '',
    attendance: {},
    quarters: [emptyQuarter(), emptyQuarter(), emptyQuarter(), emptyQuarter()],
  }
  let seq = 0
  for (const p of seed) {
    if (p.hidden) continue
    if (p.group === 'attending' || p.group === 'guest') {
      seq += 1
      match.attendance[p.id] = seq
      if (p.pos) match.quarters[0].positions[p.id] = { ...p.pos }
    }
  }
  return { roster, match }
}

function deepMerge(target, patch) {
  const out = { ...target }
  for (const [k, v] of Object.entries(patch || {})) {
    if (v === null) delete out[k]
    else if (v && typeof v === 'object' && !Array.isArray(v) && out[k] && typeof out[k] === 'object' && !Array.isArray(out[k])) {
      out[k] = deepMerge(out[k], v)
    } else out[k] = v
  }
  return out
}

async function makePage(browser, { viewport, seed, hasTouch = false, legacyOnly = false, extraMatches = [] }) {
  const context = await browser.newContext({ viewport, hasTouch, isMobile: hasTouch })
  const page = await context.newPage()
  const v2 = seedToV2(seed)
  const store = {
    roster: legacyOnly ? null : v2.roster,
    rosterVersion: legacyOnly ? 0 : 1,
    matches: new Map(),
    mutationIds: new Set(),
  }
  if (!legacyOnly) store.matches.set(v2.match.date, { match: v2.match, version: 1 })
  for (const m of extraMatches) store.matches.set(m.date, { match: m, version: 1 })
  const state = { puts: [], patches: [], pageErrors: [], consoleErrors: [], updatedAt: 2000, store }
  page.on('pageerror', (e) => state.pageErrors.push(String(e)))
  page.on('console', (m) => {
    if (m.type() === 'error') state.consoleErrors.push(m.text())
  })
  page.on('dialog', (d) => d.accept())
  await page.route(SYNC_PATTERN, async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const method = req.method()
    const json = (body, status = 200) =>
      route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
    let body = {}
    try { body = JSON.parse(req.postData() || '{}') } catch { /* ignore */ }

    if (url.pathname === '/state') {
      if (method === 'PUT') {
        state.puts.push(body)
        state.updatedAt += 1
        return json({ ok: true, updatedAt: state.updatedAt })
      }
      return json({ players: seed, updatedAt: 1000 })
    }
    if (url.pathname === '/v2/roster') {
      if (method === 'GET') return json({ roster: store.roster, version: store.rosterVersion, updatedAt: 1000 })
      if (method === 'PUT') {
        if ((body.baseVersion || 0) !== store.rosterVersion) {
          return json({ error: 'version conflict', version: store.rosterVersion, roster: store.roster }, 409)
        }
        store.roster = body.roster
        store.rosterVersion += 1
        return json({ ok: true, roster: store.roster, version: store.rosterVersion, updatedAt: Date.now() })
      }
    }
    if (url.pathname === '/v2/matches') {
      const year = url.searchParams.get('year') || ''
      const matches = [...store.matches.values()]
        .filter((e) => e.match.date.startsWith(`${year}-`))
        .sort((a, b) => a.match.date.localeCompare(b.match.date))
        .map((e) => ({ match: e.match, version: e.version, updatedAt: 1000 }))
      return json({ matches })
    }
    const matchPath = url.pathname.match(/^\/v2\/match\/(\d{4}-\d{2}-\d{2})$/)
    if (matchPath) {
      const date = matchPath[1]
      const entry = store.matches.get(date)
      if (method === 'GET') {
        return json(entry
          ? { match: entry.match, version: entry.version, updatedAt: 1000 }
          : { match: null, version: 0, updatedAt: 0 })
      }
      if (method === 'PUT') {
        if ((body.baseVersion || 0) !== (entry?.version || 0)) {
          return json({ error: 'version conflict', version: entry?.version || 0, match: entry?.match || null }, 409)
        }
        const next = { match: body.match, version: (entry?.version || 0) + 1 }
        store.matches.set(date, next)
        return json({ ok: true, match: next.match, version: next.version, updatedAt: Date.now() })
      }
      if (method === 'PATCH') {
        // 실제 Worker 계약: patch: null 은 보내지 않는다 (예전 400 버그 재발 방지)
        if ('patch' in body && body.patch === null) return json({ error: 'patch must be an object' }, 400)
        state.patches.push({ date, ...body })
        const cur = entry || {
          match: { date, opponent: '', attendance: {}, quarters: [emptyQuarter(), emptyQuarter(), emptyQuarter(), emptyQuarter()] },
          version: 0,
        }
        if (body.mutationId && store.mutationIds.has(body.mutationId)) {
          return json({ ok: true, match: cur.match, version: cur.version, updatedAt: Date.now(), deduped: true })
        }
        if (body.mutationId) store.mutationIds.add(body.mutationId)
        // 실제 Worker 계약: baseVersion 이 서버보다 뒤처지면 병합하고 conflicted 로 알린다(#20)
        const conflicted = typeof body.baseVersion === 'number' && body.baseVersion < cur.version
        let match = body.patch ? deepMerge(cur.match, body.patch) : cur.match
        for (const op of body.ops || []) {
          const q = match.quarters[op.quarter]
          if (op.type === 'stat') {
            const st = { ...(q.stats[op.playerId] || { g: 0, a: 0 }) }
            st[op.field] = Math.max(0, Math.min(99, (st[op.field] || 0) + op.delta))
            if (st.g || st.a) q.stats[op.playerId] = st
            else delete q.stats[op.playerId]
          } else if (op.type === 'opponentScore') {
            q.opponentScore = Math.max(0, Math.min(99, (q.opponentScore || 0) + op.delta))
          }
        }
        const next = { match, version: cur.version + 1 }
        store.matches.set(date, next)
        return json({ ok: true, match: next.match, version: next.version, updatedAt: Date.now(), deduped: false, conflicted })
      }
    }
    return json({ error: 'Not Found' }, 404)
  })
  await page.goto(BASE_URL, { waitUntil: 'networkidle' })
  await page.waitForSelector('[data-zone="attending"] .token', { timeout: 10000 })
  await sleep(400)
  return { context, page, state }
}

const zoneToken = (zone, id) => `[data-zone="${zone}"] [data-player-id="${id}"]`
const pitchToken = (id) => `.pitch [data-player-id="${id}"]`

async function exists(page, selector) {
  return (await page.locator(selector).count()) > 0
}

async function center(page, selector) {
  const box = await page.locator(selector).first().boundingBox()
  if (!box) throw new Error(`no bounding box: ${selector}`)
  return { x: box.x + box.width / 2, y: box.y + box.height / 2, box }
}

// 말을 끌어서 목표 좌표에 놓는다. 캐러셀에서는 세로로 먼저 움직여야
// 스크롤이 아니라 말 드래그로 판정되므로, 시작 직후 세로 이동을 넣는다.
async function dragTo(page, fromSelector, target, { onHold = null, verticalFirst = 36 } = {}) {
  const from = await center(page, fromSelector)
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  const dir = target.y >= from.y ? 1 : -1
  await page.mouse.move(from.x, from.y + dir * verticalFirst, { steps: 6 })
  await sleep(80)
  await page.mouse.move(target.x, target.y, { steps: 18 })
  await sleep(150)
  if (onHold) await onHold()
  await page.mouse.up()
  await sleep(350)
}

async function zoneCenter(page, zone) {
  return center(page, `[data-zone="${zone}"] .token-grid`)
}

async function pitchPoint(page, xPct, yPct) {
  const box = await page.locator('.pitch').boundingBox()
  return { x: box.x + (box.width * xPct) / 100, y: box.y + (box.height * yPct) / 100 }
}

async function toastText(page) {
  const t = page.locator('.toast')
  return (await t.count()) ? (await t.first().innerText()).trim() : ''
}

// 저장이 서버까지 도달할 때까지 기다린다.
// Cloudflare KV 는 같은 키에 1초에 1회만 쓸 수 있어, 연달아 조작하면 저장이 조금 늦게 따라온다.
// (연타를 한 번에 묶으려 첫 저장을 0.2초 미루므로, 배지만 보면 기다리지 못하고 지나친다)
async function settleSync(page, timeout = 20000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    const [pending, badge] = await Promise.all([
      page.evaluate(() => localStorage.getItem('nsal-board-pending-v1')),
      page.locator('.sync-badge').getAttribute('data-sync'),
    ])
    if (!pending && badge === 'synced') return
    await sleep(100)
  }
}

async function desktopTests(browser) {
  console.log('\n== 데스크톱 (1280x900) ==')
  const { context, page, state } = await makePage(browser, {
    viewport: { width: 1280, height: 900 },
    seed: seedPlayers(),
  })

  check('초기 렌더: 제목/작전판/참석·불참 영역', await exists(page, '.pitch') && await exists(page, '[data-zone="absent"]'))
  check('초기 렌더: 필드 말 표시', await exists(page, pitchToken('pitch1')))

  const attendingOrder = await page.$$eval('[data-zone="attending"] .token', (els) =>
    els.map((e) => e.getAttribute('data-player-id')),
  )
  // 2026-12-13 변경: 참석 명단은 '도착(출석) 순서'로 놓이고, 말 위 숫자가 그 순번이다.
  // (불참 영역은 기존대로 용병→이름순 정렬)
  check(
    '정렬: 참석 명단은 도착 순서 (불참은 용병→이름순)',
    JSON.stringify(attendingOrder) === JSON.stringify(['a1', 'a2', 'g2', 'g10', 'g1']),
    `actual=${attendingOrder.join(',')}`,
  )
  const orderBadges = await page.$$eval('[data-zone="attending"] .token', (els) =>
    els.map((e) => [e.getAttribute('data-player-id'), e.getAttribute('data-badge'), e.getAttribute('data-badge-kind')]),
  )
  check(
    '참석 말 도착 순서 1·2·3… (흰 배지)',
    JSON.stringify(orderBadges) ===
      JSON.stringify([
        ['a1', '1', 'order'],
        ['a2', '2', 'order'],
        ['g2', '3', 'order'],
        ['g10', '4', 'order'],
        ['g1', '5', 'order'],
      ]),
    JSON.stringify(orderBadges),
  )
  const guestClass = await page.locator(zoneToken('attending', 'g1')).getAttribute('class')
  check('용병 주황 표시(token-guest)', (guestClass || '').includes('token-guest'), guestClass || '')

  // 참석 → 작전판
  await dragTo(page, zoneToken('attending', 'a1'), await pitchPoint(page, 35, 55))
  check('참석 → 작전판 배치', await exists(page, pitchToken('a1')))

  // 작전판 내 이동
  await settleSync(page)
  const before = state.puts.at(-1)?.players?.find((p) => p.id === 'a1')?.pos
  await dragTo(page, pitchToken('a1'), await pitchPoint(page, 65, 80), { verticalFirst: 10 })
  await settleSync(page)
  const after = state.puts.at(-1)?.players?.find((p) => p.id === 'a1')?.pos
  check(
    '작전판 내 위치 이동 (pos 저장, y 풀코트 기준 50~100)',
    Boolean(before && after && Math.abs(after.x - before.x) > 10 && after.y >= 50 && after.y <= 100),
    `before=${JSON.stringify(before)} after=${JSON.stringify(after)}`,
  )

  // 작전판 → 참석 (검은 화면 버그 경로)
  let placeholderSeen = true
  let chipSeen = false
  await dragTo(page, pitchToken('a1'), await zoneCenter(page, 'attending'), {
    onHold: async () => {
      placeholderSeen = await exists(page, '[data-zone="attending"] .drop-placeholder')
      chipSeen = (await page.locator('[data-zone="attending"] .drop-chip').count()) > 0
    },
  })
  check('작전판 → 참석 이동 (검은 화면 없음)', await exists(page, zoneToken('attending', 'a1')))
  check('자리 표시 없이 놓으면 참석 칩만 (명단 고정)', !placeholderSeen && chipSeen)

  // 참석 → 불참 (검은 화면 버그 경로)
  await dragTo(page, zoneToken('attending', 'a1'), await zoneCenter(page, 'absent'))
  check('참석 → 불참 이동 (검은 화면 없음)', await exists(page, zoneToken('absent', 'a1')))

  // 불참 → 참석 (검은 화면 버그 경로)
  await dragTo(page, zoneToken('absent', 'a1'), await zoneCenter(page, 'attending'))
  check('불참 → 참석 이동 (검은 화면 없음)', await exists(page, zoneToken('attending', 'a1')))

  // 불참 → 작전판 (자동 참석 전환)
  await dragTo(page, zoneToken('absent', 'abs1'), await pitchPoint(page, 50, 45))
  const abs1Group = await page.locator(pitchToken('abs1')).getAttribute('data-group').catch(() => null)
  check('불참 → 작전판 배치 + 참석 전환', (await exists(page, pitchToken('abs1'))) && abs1Group === 'attending')

  // 작전판 → 불참
  await dragTo(page, pitchToken('abs1'), await zoneCenter(page, 'absent'))
  check('작전판 → 불참 이동 (검은 화면 없음)', await exists(page, zoneToken('absent', 'abs1')))

  // 용병(불참) → 참석: 드래그 중에도 명단 자리 고정, 놓으면 정렬 자리로
  let cellIds = []
  await dragTo(page, zoneToken('absent', 'gabs'), await zoneCenter(page, 'attending'), {
    onHold: async () => {
      cellIds = await page.$$eval('[data-zone="attending"] .token-grid > *', (els) =>
        els.map((e) => e.getAttribute('data-player-id')),
      )
    },
  })
  check(
    '드래그 중 명단 고정 (자리 표시로 밀리지 않음)',
    JSON.stringify(cellIds) === JSON.stringify(['a2', 'g2', 'g10', 'g1', 'a1']),
    `cells=${cellIds.join(',')}`,
  )
  const orderAfterGuest = await page.$$eval('[data-zone="attending"] .token', (els) =>
    els.map((e) => e.getAttribute('data-player-id')),
  )
  check(
    '불참→참석 선수는 도착 순서 끝에 붙는다',
    JSON.stringify(orderAfterGuest) === JSON.stringify(['a2', 'g2', 'g10', 'g1', 'a1', 'gabs']),
    `actual=${orderAfterGuest.join(',')}`,
  )

  // 더블클릭 벤치 복귀
  await dragTo(page, zoneToken('attending', 'a2'), await pitchPoint(page, 40, 60))
  check('더블클릭 준비: a2 필드 배치', await exists(page, pitchToken('a2')))
  const a2c = await center(page, pitchToken('a2'))
  await page.mouse.dblclick(a2c.x, a2c.y)
  await sleep(400)
  check('더블클릭 벤치 복귀', await exists(page, zoneToken('attending', 'a2')))

  // 작전판 밖으로 끌어내기 → 벤치 복귀
  await dragTo(page, zoneToken('attending', 'a2'), await pitchPoint(page, 40, 60))
  await dragTo(page, pitchToken('a2'), { x: 60, y: 24 }, { verticalFirst: 10 })
  check('작전판 밖으로 끌어내기 → 벤치 복귀', await exists(page, zoneToken('attending', 'a2')))

  // 이미 있는 명단에 드롭
  await dragTo(page, zoneToken('attending', 'a2'), await zoneCenter(page, 'attending'))
  check('이미 있는 명단에 드롭: 유지 + 안내 토스트', (await exists(page, zoneToken('attending', 'a2'))) && (await toastText(page)).includes('이미 참석'))

  // 엉뚱한 곳 드롭 → 원래 자리
  await dragTo(page, zoneToken('attending', 'a2'), { x: 60, y: 24 })
  check('엉뚱한 곳 드롭: 원래 자리 복귀 안내', (await exists(page, zoneToken('attending', 'a2'))) && (await toastText(page)).includes('원래 자리'))

  // 되돌리기 버튼
  await dragTo(page, zoneToken('attending', 'a1'), await zoneCenter(page, 'absent'))
  await page.getByRole('button', { name: '되돌리기' }).click()
  await sleep(350)
  check('되돌리기 버튼', await exists(page, zoneToken('attending', 'a1')))

  // Ctrl+Z
  await dragTo(page, zoneToken('attending', 'a1'), await zoneCenter(page, 'absent'))
  await page.keyboard.press('Control+z')
  await sleep(350)
  check('되돌리기 Ctrl+Z', await exists(page, zoneToken('attending', 'a1')))

  // 말 추가 / 이름 변경 / 삭제
  await page.getByRole('button', { name: /말 추가/ }).click()
  await page.getByLabel('추가할 선수 이름').fill('새선수')
  await page.getByRole('button', { name: '추가', exact: true }).click()
  await sleep(300)
  check('말 추가 → 참석 명단', await page.locator('[data-zone="attending"] .token', { hasText: '새선수' }).count() === 1)
  const row = page.locator('.roster-list li', { hasText: '새선수' })
  await row.getByRole('button', { name: '이름' }).click()
  await page.getByLabel('새선수 새 이름').fill('바뀐이름')
  await page.getByRole('button', { name: '저장', exact: true }).click()
  await sleep(300)
  check('이름 변경', await page.locator('.roster-list li', { hasText: '바뀐이름' }).count() === 1)
  await page.locator('.roster-list li', { hasText: '바뀐이름' }).getByRole('button', { name: '삭제' }).click()
  await sleep(200)
  // QA #6: window.confirm 대신 앱 내 확인 모달에서 '숨기기'를 누른다
  await page.getByTestId('confirm-dialog').getByTestId('confirm-ok').click()
  await sleep(300)
  check('말 삭제 → 숨김 처리 + 복원 버튼', await page.locator('.hidden-list li', { hasText: '바뀐이름' }).count() === 1)
  await page.locator('.hidden-list li', { hasText: '바뀐이름' }).getByRole('button', { name: '복원' }).click()
  await sleep(300)
  check('숨긴 선수 복원 → 불참 명단', await page.locator('[data-zone="absent"] .token', { hasText: '바뀐이름' }).count() === 1)
  await page.getByRole('button', { name: '닫기' }).click()
  await sleep(200)

  // ⋯ 메뉴 이미지 저장 (PNG 다운로드)
  await page.getByRole('button', { name: '더보기' }).click()
  await page.getByTestId('menu-share-board').click()
  await page.waitForSelector('.share-preview img', { timeout: 10000 })
  check('⋯ 이미지 저장 → 공유 화면 미리보기', await exists(page, '.share-modal'))
  const downloadPromise = page.waitForEvent('download', { timeout: 10000 }).catch(() => null)
  await page.getByRole('button', { name: '결과 이미지 저장' }).click()
  const download = await downloadPromise
  check('결과 이미지 저장 PNG 다운로드', Boolean(download && download.suggestedFilename().endsWith('.png')), download?.suggestedFilename() || 'no download')
  await page.getByRole('button', { name: '닫기' }).click()
  await sleep(200)

  // 필드 비우기
  check('필드 비우기 준비: 필드에 말 있음', (await page.locator('.pitch .token-on-pitch').count()) > 0)
  await page.getByRole('button', { name: '더보기' }).click()
  await page.getByRole('menuitem', { name: /필드 비우기/ }).click()
  await sleep(350)
  check('⋯ 필드 비우기', (await page.locator('.pitch .token-on-pitch').count()) === 0)

  // 동기화 저장 내용 검증
  await settleSync(page)
  const lastPut = state.puts.at(-1)
  check(
    '동기화: PUT으로 상태 저장 (players 배열, pos 범위)',
    Boolean(lastPut?.players?.length > 0 && lastPut.players.every((p) => !p.pos || (p.pos.x >= 0 && p.pos.x <= 100 && p.pos.y >= 50 && p.pos.y <= 100))),
    `puts=${state.puts.length}`,
  )

  // 명단 초기화
  await page.getByRole('button', { name: '더보기' }).click()
  await page.getByRole('menuitem', { name: /명단 초기화/ }).click()
  await sleep(200)
  await page.getByTestId('confirm-dialog').getByTestId('confirm-ok').click()
  await sleep(400)
  check('⋯ 명단 초기화 → 초기 명단', await page.locator('[data-zone="attending"] .token', { hasText: '효균' }).count() === 1)

  check('데스크톱: 페이지 에러 없음 (검은 화면 크래시 없음)', state.pageErrors.length === 0, state.pageErrors.join(' | '))
  await context.close()
}

async function mobileTests(browser) {
  console.log('\n== 모바일 (390x844, 터치) ==')
  const { context, page, state } = await makePage(browser, {
    viewport: { width: 390, height: 844 },
    seed: seedPlayers(16),
    hasTouch: true,
  })

  check('모바일 초기 렌더', await exists(page, '.pitch') && await exists(page, '[data-zone="attending"] .token'))
  const noOverflow = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)
  check('모바일 가로 오버플로 없음', noOverflow)

  const grid = page.locator('[data-zone="attending"] .token-grid')
  const gridInfo = await grid.evaluate((el) => ({
    scrollable: el.scrollWidth > el.clientWidth + 4,
    rows: new Set([...el.querySelectorAll('.token')].map((t) => Math.round(t.getBoundingClientRect().top))).size,
  }))
  check('모바일 명단 줄바꿈 고정 (가로 스크롤 없음)', !gridInfo.scrollable && gridInfo.rows > 1, JSON.stringify(gridInfo))

  const touchAction = await page.locator(zoneToken('attending', 'g1')).evaluate((el) => getComputedStyle(el).touchAction)
  check('명단 말 touch-action: none (밖으로 빼는 드래그만)', touchAction === 'none', touchAction)

  // 가로로 끌어도 명단이 움직이지 않고 말 드래그가 된다
  const orderBefore = await page.$$eval('[data-zone="attending"] .token', (els) => els.map((e) => e.getAttribute('data-player-id')))
  const tTouch = await center(page, zoneToken('attending', 'g2'))
  const cdpMobile = await context.newCDPSession(page)
  await cdpMobile.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: tTouch.x, y: tTouch.y, id: 1 }] })
  for (let i = 1; i <= 10; i += 1) {
    await cdpMobile.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: tTouch.x - i * 8, y: tTouch.y, id: 1 }],
    })
    await sleep(35)
  }
  const draggingSeen = (await page.locator('.token-dragging').count()) > 0
  await cdpMobile.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await sleep(400)
  const orderAfter = await page.$$eval('[data-zone="attending"] .token', (els) => els.map((e) => e.getAttribute('data-player-id')))
  // 캐러셀을 없앴으므로 가로로 끌어도 명단이 스크롤되지 않고 말이 끌린다.
  // (2026-12-13: 참석 영역 안 드래그는 이제 '도착 순서 이동'이라 순서는 바뀔 수 있다)
  const sameIds = JSON.stringify([...orderBefore].sort()) === JSON.stringify([...orderAfter].sort())
  check('가로 끌기: 스크롤 없이 말 드래그(순서 이동)', draggingSeen && sameIds,
    `dragging=${draggingSeen} before=${orderBefore.join(',')} after=${orderAfter.join(',')}`)

  // 세로 드래그로 빼내기: 참석 → 작전판
  await dragTo(page, zoneToken('attending', 'a1'), await pitchPoint(page, 25, 55))
  check('모바일 세로 드래그 빼내기: 참석 → 작전판', await exists(page, pitchToken('a1')))

  // 작전판 → 참석 (버그 경로, 모바일)
  await dragTo(page, pitchToken('a1'), await zoneCenter(page, 'attending'))
  check('모바일 작전판 → 참석 (검은 화면 없음)', await exists(page, zoneToken('attending', 'a1')))

  // 참석 → 불참 / 불참 → 참석 (모바일)
  await dragTo(page, zoneToken('attending', 'a2'), await zoneCenter(page, 'absent'))
  check('모바일 참석 → 불참 (검은 화면 없음)', await exists(page, zoneToken('absent', 'a2')))
  await dragTo(page, zoneToken('absent', 'a2'), await zoneCenter(page, 'attending'))
  check('모바일 불참 → 참석 (검은 화면 없음)', await exists(page, zoneToken('attending', 'a2')))

  // 사람처럼 약간 흔들리는 터치: 지터·속도 변화·잠깐 멈춤·지나쳤다 되돌리기
  const shakyDrag = async (from, to, { jitter = 6, steps = 26 } = {}) => {
    const cdp = await context.newCDPSession(page)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: from.x, y: from.y, id: 7 }] })
    await sleep(90) // 짚고 잠깐 머뭇
    for (let i = 1; i <= steps; i += 1) {
      const t = i / steps
      const ease = t < 0.5 ? 2 * t * t : 1 - ((-2 * t + 2) ** 2) / 2
      const wobbleX = Math.sin(i * 2.7) * jitter * (1 - t * 0.6)
      const wobbleY = Math.cos(i * 3.4) * jitter * 0.7 * (1 - t * 0.6)
      const overshoot = i === steps - 2 ? 14 : 0
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{
          x: from.x + (to.x - from.x) * ease + wobbleX,
          y: from.y + (to.y - from.y) * ease + wobbleY - overshoot,
          id: 7,
        }],
      })
      await sleep(i % 7 === 0 ? 85 : 24 + (i % 3) * 14) // 속도 들쭉날쭉 + 중간 멈춤
    }
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove', touchPoints: [{ x: to.x + 2, y: to.y - 1, id: 7 }],
    })
    await sleep(120)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await sleep(450)
  }

  // 흔들리는 탭: 제자리에서 조금 떨다 놓으면 아무 일도 없어야 한다
  const tapFrom = await center(page, zoneToken('attending', 'fill3'))
  await shakyDrag(tapFrom, { x: tapFrom.x + 3, y: tapFrom.y - 2 }, { jitter: 2.5, steps: 8 })
  check('흔들리는 탭: 말 이동 없음', await exists(page, zoneToken('attending', 'fill3'))
    && !(await exists(page, pitchToken('fill3'))))

  // 흔들리며 대각선으로 경기장까지
  await shakyDrag(await center(page, zoneToken('attending', 'fill3')), await pitchPoint(page, 38, 58))
  check('흔들리는 드래그: 참석 → 작전판', await exists(page, pitchToken('fill3')))

  // 흔들리며 참석 → 불참, 다시 불참 → 참석
  await shakyDrag(await center(page, zoneToken('attending', 'fill4')), await zoneCenter(page, 'absent'))
  check('흔들리는 드래그: 참석 → 불참', await exists(page, zoneToken('absent', 'fill4')))
  await shakyDrag(await center(page, zoneToken('absent', 'fill4')), await zoneCenter(page, 'attending'))
  check('흔들리는 드래그: 불참 → 참석', await exists(page, zoneToken('attending', 'fill4')))

  check('모바일: 페이지 에러 없음', state.pageErrors.length === 0, state.pageErrors.join(' | '))
  await context.close()
}

async function legacyTests(browser) {
  console.log('\n== 예전 데이터 정규화 ==')
  const legacy = [
    { id: 'old1', name: '옛용병', group: 'guest', pos: null },
    { id: 'old2', name: '옛불참', group: 'absent', pos: { x: 50, y: 20 } },
    { id: 'old3', name: '옛필드', group: 'attending', guest: false, pos: { x: 50, y: 30 } },
  ]
  const { context, page, state } = await makePage(browser, {
    viewport: { width: 1280, height: 900 },
    seed: legacy,
    legacyOnly: true,
  })
  check("예전 group:'guest' → 참석 + 용병 표시", await exists(page, zoneToken('attending', 'old1')) &&
    (await page.locator(zoneToken('attending', 'old1')).getAttribute('data-guest')) === 'true')
  check('예전 불참 좌표 정리 (작전판에 없음)', await exists(page, zoneToken('absent', 'old2')) && !(await exists(page, pitchToken('old2'))))
  check('예전 상대진영(y<50) 말 하프라인 안쪽 정리', await exists(page, pitchToken('old3')))
  await sleep(600)
  await settleSync(page)
  const migratedRoster = state.store.roster?.find((x) => x.id === 'old1')
  const migratedMatch = [...state.store.matches.values()][0]?.match
  check('마이그레이션: 명단+오늘 경기 생성 (용병 변환·참석 순서)',
    Boolean(migratedRoster?.guest === true && migratedMatch?.attendance?.old1 >= 1),
    JSON.stringify({ migratedRoster, attendance: migratedMatch?.attendance }))
  check('예전 데이터: 페이지 에러 없음', state.pageErrors.length === 0, state.pageErrors.join(' | '))
  await context.close()
}

async function brandAndShareTests(browser) {
  console.log('\n== 로고·공유 썸네일 ==')
  const { context, page, state } = await makePage(browser, {
    viewport: { width: 1280, height: 900 },
    seed: seedPlayers(),
  })

  // 1) 상단 왼쪽 로고
  const brand = page.locator('.brand-mark')
  const isImg = (await brand.count()) === 1 && (await brand.evaluate((el) => el.tagName === 'IMG' && el.naturalWidth > 0))
  check('상단 로고 이미지 표시(축구공 대체)', isImg)
  const style = await brand.evaluate((el) => {
    const s = getComputedStyle(el)
    const r = el.getBoundingClientRect()
    return { radius: s.borderRadius, w: r.width, h: r.height }
  })
  check(
    '상단 로고 원형·정사각',
    Math.abs(style.w - style.h) < 1 && style.w >= 24 && (style.radius === '50%' || parseFloat(style.radius) >= style.w / 2 - 0.5),
    JSON.stringify(style),
  )
  const insideBar = await page.evaluate(() => {
    const img = document.querySelector('.brand-mark').getBoundingClientRect()
    const bar = document.querySelector('.topbar').getBoundingClientRect()
    return img.top >= bar.top - 0.5 && img.bottom <= bar.bottom + 0.5 && img.left >= bar.left - 0.5
  })
  check('상단 로고가 상단 바 안에 들어감', insideBar)

  // 최상단 왼쪽 모서리가 실제로 로고 자리인지 (문서 순서상 첫 요소)
  const firstInTopbar = await page.evaluate(() => {
    const bar = document.querySelector('.topbar')
    const first = bar.querySelector('.brand-mark')
    return Boolean(first && first.getBoundingClientRect().left <= bar.getBoundingClientRect().left + 24)
  })
  check('로고가 상단 바 왼쪽 끝에 위치', firstInTopbar)

  // 2) 아이콘 파일 응답 및 크기
  const origin = BASE_URL.replace(/\/$/, '')
  for (const [name, w, h] of [
    ['/favicon-32.png', 32, 32],
    ['/favicon-16.png', 16, 16],
    ['/apple-touch-icon.png', 180, 180],
    ['/logo-nsal.png', 512, 512],
    ['/og-image.png', 1200, 630],
  ]) {
    const res = await page.request.get(origin + name)
    const buf = await res.body()
    const okPng = buf.length > 100 && buf.slice(1, 4).toString() === 'PNG'
    const width = buf.readUInt32BE(16)
    const height = buf.readUInt32BE(20)
    check(`${name} 200 + PNG ${w}x${h}`, res.status() === 200 && okPng && width === w && height === h, `status=${res.status()} ${width}x${height}`)
  }
  const iconLink = await page.evaluate(() => ({
    icon: document.querySelector('link[rel="icon"]')?.getAttribute('href') || '',
    apple: document.querySelector('link[rel="apple-touch-icon"]')?.getAttribute('href') || '',
  }))
  check('index.html 아이콘 링크(favicon·apple-touch) 교체', iconLink.icon.includes('favicon-32.png') && iconLink.apple.includes('apple-touch-icon.png'), JSON.stringify(iconLink))

  // 3) OG / Twitter 메타태그
  const meta = await page.evaluate(() => {
    const out = {}
    for (const m of document.querySelectorAll('meta[property^="og:"], meta[name^="twitter:"]')) {
      out[m.getAttribute('property') || m.getAttribute('name')] = m.getAttribute('content')
    }
    return out
  })
  const ABS = 'https://nsal-board.vercel.app'
  check('og:image 절대 URL', meta['og:image'] === `${ABS}/og-image.png?v=1`, meta['og:image'])
  check('og:image:width/height 1200x630', meta['og:image:width'] === '1200' && meta['og:image:height'] === '630')
  check('og:title/description/url 설정', Boolean(meta['og:title']?.includes('NSAL Board')) && Boolean(meta['og:description']) && meta['og:url'] === `${ABS}/`, JSON.stringify({ t: meta['og:title'], u: meta['og:url'] }))
  check('twitter:card summary_large_image + twitter:image', meta['twitter:card'] === 'summary_large_image' && meta['twitter:image'] === meta['og:image'])

  // 4) 실제 og-image.png 로드 (1200x630)
  const ogLoaded = await page.evaluate(async (src) => {
    const img = new Image()
    img.src = src
    try {
      await img.decode()
    } catch {
      return null
    }
    return { w: img.naturalWidth, h: img.naturalHeight }
  }, `${origin}/og-image.png`)
  check('공유 썸네일 이미지 로드 1200x630', ogLoaded?.w === 1200 && ogLoaded?.h === 630, JSON.stringify(ogLoaded))

  // 5) 이미지 저장 PNG 머리말에 로고(빨간 링)가 들어가는지
  await page.getByRole('button', { name: '더보기' }).click()
  await page.getByTestId('menu-share-board').click()
  await page.waitForSelector('.share-preview img', { timeout: 10000 })
  const dlPromise = page.waitForEvent('download', { timeout: 10000 }).catch(() => null)
  await page.getByRole('button', { name: '결과 이미지 저장' }).click()
  const dl = await dlPromise
  if (dl) {
    const file = `/tmp/tboard-branded-${Date.now()}.png`
    await dl.saveAs(file)
    const b64 = fs.readFileSync(file).toString('base64')
    const redPixels = await page.evaluate(async (data) => {
      const img = new Image()
      img.src = `data:image/png;base64,${data}`
      await img.decode()
      const c = document.createElement('canvas')
      c.width = img.naturalWidth
      c.height = img.naturalHeight
      const ctx = c.getContext('2d')
      ctx.drawImage(img, 0, 0)
      const headerH = Math.floor(img.naturalHeight * 0.14)
      const d = ctx.getImageData(0, 0, Math.min(200, img.naturalWidth), headerH).data
      // NSAL 로고는 흰 원 바탕 위 검은 방패라, 머리말 왼쪽에 흰 픽셀이 많이 생긴다
      let n = 0
      for (let i = 0; i < d.length; i += 4) {
        if (d[i] > 220 && d[i + 1] > 220 && d[i + 2] > 220) n += 1
      }
      return { w: img.naturalWidth, h: img.naturalHeight, red: n }
    }, b64)
    check('이미지 저장 PNG 머리말에 로고 포함', redPixels.red > 150, JSON.stringify(redPixels))
  } else {
    check('이미지 저장 PNG 머리말에 로고 포함', false, 'no download')
  }

  check('로고/공유: 페이지 에러 없음', state.pageErrors.length === 0, state.pageErrors.join(' | '))
  await context.close()
}

// 저장 실패 시 자동 재시도 (조용한 데이터 유실 방지)
async function syncRetryTests(browser) {
  console.log('\n== 동기화 재시도 ==')
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } })
  const page = await context.newPage()
  const state = { puts: 0, ok: 0, errors: [] }
  page.on('pageerror', (e) => state.errors.push(String(e)))
  await page.route(SYNC_PATTERN, async (route) => {
    if (route.request().method() === 'PUT' && route.request().url().endsWith('/state')) {
      state.puts += 1
      // 처음 두 번은 실패 → 그 뒤 성공 (재시도가 실제로 도는지 확인)
      if (state.puts <= 2) return route.fulfill({ status: 500, body: '{}' })
      state.ok += 1
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, updatedAt: Date.now() }) })
    }
    const url = new URL(route.request().url())
    if (url.pathname === '/v2/roster') {
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ roster: seedPlayers().map((p) => ({ id: p.id, name: p.name, guest: p.guest, hidden: false })), version: 1, updatedAt: 1000 }) })
    }
    if (url.pathname.startsWith('/v2/match/')) {
      if (route.request().method() === 'PATCH') {
        return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, match: null, version: 2, updatedAt: Date.now(), deduped: false }) })
      }
      const v2 = seedToV2(seedPlayers())
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ match: v2.match, version: 1, updatedAt: 1000 }) })
    }
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ players: seedPlayers(), updatedAt: 1000 }) })
  })
  await page.goto(BASE_URL, { waitUntil: 'networkidle' })
  await page.waitForSelector('[data-zone="attending"] .token')

  await dragTo(page, zoneToken('attending', 'a1'), await zoneCenter(page, 'absent'))
  // KV 초당 1회 제한 때문에 저장이 1초 간격으로 나간다 — 실패 배지가 뜰 때까지 기다린다
  await page.locator('.sync-badge[data-sync="error"]').waitFor({ timeout: 8000 }).catch(() => {})
  const errBadge = await page.locator('.sync-badge[data-sync="error"]').count()
  check('저장 실패 시 오류 배지', errBadge > 0, `badge=${errBadge}`)
  // 첫 두 번 실패 뒤 재시도(2.5s·3.75s 간격)로 세 번째에 성공한다
  await page.locator('.sync-badge[data-sync="synced"]').waitFor({ timeout: 20000 }).catch(() => {})
  const badgeAfter = await page.locator('.sync-badge[data-sync="synced"]').count()
  check('자동 재시도로 저장 성공 → 동기화 배지', badgeAfter === 1 && state.ok > 0, `badge=${badgeAfter} puts=${state.puts} ok=${state.ok}`)
  check('재시도 중에도 화면 조작 유지', await exists(page, zoneToken('absent', 'a1')))
  check('재시도: 페이지 에러 없음', state.errors.length === 0, state.errors.join(' | '))
  await context.close()
}


async function recordTests(browser) {
  console.log('\n== 경기 기록 (쿼터·골/어시·통계) ==')
  const pastDate = `${todayKey().slice(0, 4)}-01-04`
  const pastMatch = {
    date: pastDate,
    opponent: '과거상대',
    attendance: { a1: 1, a2: 2 },
    quarters: [
      { positions: { a1: { x: 50, y: 75 } }, opponentScore: 1, stats: { a1: { g: 2, a: 1 } }, playOverride: {} },
      emptyQuarter(), emptyQuarter(), emptyQuarter(),
    ],
  }
  const { context, page, state } = await makePage(browser, {
    viewport: { width: 1280, height: 900 },
    seed: seedPlayers(),
    extraMatches: [pastMatch],
  })
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])

  check('상단 1줄: 날짜·상대·쿼터 칩·합계', await exists(page, '.match-strip .match-date')
    && await exists(page, '.match-strip .match-opp')
    && (await page.locator('.quarter-chip').count()) === 5
    && await exists(page, '[data-testid="futsal-mode"]')
    && await exists(page, '.match-total'))
  const zoneLabels = await page.$$eval('.zone-labels span', (els) => els.map((e) => e.textContent))
  check('운동장 공격/미드/수비 연한 표시', JSON.stringify(zoneLabels) === JSON.stringify(['공격', '미드', '수비']), zoneLabels.join(','))
  check('불참 아래 기록 영역', await exists(page, '.bench .record-panel .record-table'))

  // 출전 총합 배지: 아직 안 뛴 선수는 배지 없음, 1Q 배치 선수는 1
  await dragTo(page, zoneToken('absent', 'abs1'), await zoneCenter(page, 'attending'))
  const abs1Badge = await page.locator(zoneToken('attending', 'abs1')).getAttribute('data-badge')
  const pitchEnergy = await page.locator(pitchToken('pitch1')).getAttribute('data-energy')
  // 참석 명단은 도착 순서(1·2·3…), 작전판은 4칸 에너지 (1Q 출전 = 3칸)
  check('출전 표시: 참석 도착 순서 · 필드 에너지 3칸', /^\d+$/.test(abs1Badge || '') && pitchEnergy === '3',
    `abs1=${abs1Badge} energy=${pitchEnergy}`)
  const recordRows = await page.$$eval('.record-table.players tbody tr th', (els) =>
    els.map((e) => ({
      name: e.textContent.replace(/용병/g, '').trim(),
      guest: Boolean(e.querySelector('.chip-guest')),
    })).filter((r) => r.name !== '자책/미기록'))
  const sortedRows = [...recordRows].sort((a, b) =>
    (a.guest ? 1 : 0) - (b.guest ? 1 : 0) || a.name.localeCompare(b.name, 'ko'))
  check('참석자별 기록 가나다순 · 용병 맨 아래',
    JSON.stringify(recordRows) === JSON.stringify(sortedRows),
    recordRows.map((r) => r.name).join(','))

  // 상대팀 이름 (잘림 없이 입력·반영)
  await page.getByLabel('상대팀 이름').fill('테스트상대팀')
  await page.getByLabel('상대팀 이름').blur()
  await sleep(300)
  check('상대팀 이름 반영', (await page.locator('.record-table tbody th').nth(1).innerText()).includes('테스트상대팀'))

  // 골/어시: 우리 점수 자동 연동 (자책 포함)
  const rowA1 = page.locator('.record-table.players tbody tr', { hasText: '가선수' })
  await rowA1.getByRole('button', { name: '가선수 골 더하기' }).click()
  await rowA1.getByRole('button', { name: '가선수 골 더하기' }).click()
  await rowA1.getByRole('button', { name: '가선수 어시 더하기' }).click()
  await page.getByRole('button', { name: '자책/미기록 골 더하기' }).click()
  await page.getByRole('button', { name: '상대 점수 더하기' }).click()
  await sleep(400)
  const chip1 = await page.locator('.quarter-chip').first().innerText()
  check('골 합계 = 우리 점수 자동 연동 (자책 포함 3:1)', chip1.includes('3:1'), chip1)
  await settleSync(page)
  const statOps = state.patches.flatMap((p) => p.ops || []).filter((o) => o.type === 'stat')
  check('골/어시는 증감 연산으로 전송', statOps.length >= 4 && statOps.every((o) => o.delta === 1), JSON.stringify(statOps))

  // 출전: 배치 선수와 교체 선수 둘 다 0.5 지정 가능
  const rowPitch = page.locator('.record-table.players tbody tr', { hasText: '필드맨' })
  await rowPitch.locator('.play-btn').click()
  await sleep(250)
  check('교체 나간 선수 출전 0.5', (await rowPitch.locator('.play-btn').innerText()).includes('0.5'))
  await rowA1.locator('.play-btn').click()
  await sleep(250)
  check('교체 들어온 선수 출전 0.5', (await rowA1.locator('.play-btn').innerText()).includes('0.5'))
  check('말 에너지칸 갱신 (교체 지정 후 0.5 → 3.5칸)',
    (await page.locator(pitchToken('pitch1')).getAttribute('data-energy')) === '3.5',
    await page.locator(pitchToken('pitch1')).getAttribute('data-energy'))
  check('교체 0.5 안내 문구', (await page.locator('.record-panel').innerText()).includes('둘 다 0.5'))

  // 쿼터 전환: 배치 세트 분리
  await page.locator('.quarter-chip').nth(1).click()
  await sleep(250)
  check('2Q 전환: 1Q 배치 안 보임', !(await exists(page, pitchToken('pitch1'))))
  await dragTo(page, zoneToken('attending', 'a2'), await pitchPoint(page, 45, 55))
  check('2Q 배치', await exists(page, pitchToken('a2')))
  await page.locator('.quarter-chip').first().click()
  await sleep(250)
  check('1Q 복귀: 1Q 배치 유지, 2Q 배치 분리', (await exists(page, pitchToken('pitch1'))) && !(await exists(page, pitchToken('a2'))))

  // 이전 쿼터 복사 (3Q ← 2Q)
  await page.locator('.quarter-chip').nth(2).click()
  await sleep(200)
  await page.getByRole('button', { name: '더보기' }).click()
  await page.getByRole('menuitem', { name: /이전 쿼터 복사/ }).click()
  await sleep(350)
  check('이전 쿼터 복사', await exists(page, pitchToken('a2')))

  // 날짜 분리
  const today = await page.locator('.match-date').inputValue()
  const otherDate = `${today.slice(0, 4)}-02-02`
  await page.locator('.match-date').fill(otherDate)
  await sleep(600)
  check('날짜 변경: 빈 경기 열림', (await page.locator('.record-empty').count()) === 1)
  await page.locator('.match-date').fill(today)
  await sleep(600)
  check('날짜 복귀: 기록 유지', (await page.locator('.quarter-chip').first().innerText()).includes('3:1'))

  // 쉼표 여러 명 추가 + 빈 입력 피드백
  await page.getByRole('button', { name: /말 추가/ }).click()
  await page.getByLabel('추가할 선수 이름').fill('콤마일, 콤마둘')
  await page.getByRole('button', { name: '추가', exact: true }).click()
  await sleep(350)
  check('쉼표 여러 명 추가', (await page.locator('[data-zone="attending"] .token', { hasText: '콤마일' }).count()) === 1
    && (await page.locator('[data-zone="attending"] .token', { hasText: '콤마둘' }).count()) === 1)
  await page.getByRole('button', { name: '추가', exact: true }).click()
  await sleep(250)
  check('빈 이름 추가 피드백 토스트', (await toastText(page)).includes('이름을 입력'))
  await page.getByRole('button', { name: '닫기' }).click()
  await sleep(200)

  // 공유 화면: 현재 쿼터 토글 + 결과 글 복사
  await page.getByRole('button', { name: '더보기' }).click()
  await page.getByTestId('menu-share-board').click()
  await page.waitForSelector('.share-preview img', { timeout: 10000 })
  await page.getByLabel(/현재 쿼터/).check()
  await sleep(600)
  check('공유 화면 현재 쿼터 토글', await exists(page, '.share-preview img'))
  await page.getByRole('button', { name: '결과 글 복사' }).click()
  await sleep(300)
  const copied = await page.evaluate(() => navigator.clipboard.readText()).catch(() => '')
  check('결과 글 복사 (점수·쿼터 포함)', copied.includes('3 : 1') && copied.includes('1Q 3:1'), copied.slice(0, 80))
  await page.getByRole('button', { name: '닫기' }).click()
  await sleep(200)

  // 시즌 통계 + CSV
  await page.getByRole('button', { name: '더보기' }).click()
  await page.getByRole('menuitem', { name: /시즌 통계/ }).click()
  await page.waitForSelector('.stats-modal .record-table', { timeout: 10000 })
  const statsText = await page.locator('.stats-modal').innerText()
  check('시즌 통계 집계 (과거+오늘 골 합산)', statsText.includes('가선수') && statsText.includes('과거상대'), statsText.slice(0, 120))
  const csvPromise = page.waitForEvent('download', { timeout: 10000 }).catch(() => null)
  await page.getByRole('button', { name: 'CSV 내보내기' }).click()
  const csvDl = await csvPromise
  let csvOk = false
  if (csvDl) {
    const file = `/tmp/tboard-season-${Date.now()}.csv`
    await csvDl.saveAs(file)
    const buf = fs.readFileSync(file)
    csvOk = buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf && buf.toString('utf8').includes('가선수')
  }
  check('CSV 내보내기 (BOM + 한글)', csvOk)
  // 경기 목록 클릭 → 그 경기 열기
  await page.locator('.match-list button', { hasText: pastDate }).click()
  await sleep(600)
  check('시즌 통계 경기 목록에서 경기 열기', (await page.locator('.match-date').inputValue()) === pastDate)
  await page.locator('.match-date').fill(today)
  await sleep(600)

  // 이 경기 초기화 + 되돌리기
  await page.getByRole('button', { name: '더보기' }).click()
  await page.getByRole('menuitem', { name: /이 경기 초기화/ }).click()
  await sleep(200)
  await page.getByTestId('confirm-dialog').getByTestId('confirm-ok').click()
  await sleep(400)
  check('이 경기 초기화', (await page.locator('.record-empty').count()) === 1)
  await page.getByRole('button', { name: '되돌리기' }).click()
  await sleep(400)
  check('경기 초기화 되돌리기 복구', (await page.locator('.quarter-chip').first().innerText()).includes('3:1'))

  check('기록: 페이지 에러 없음', state.pageErrors.length === 0, state.pageErrors.join(' | '))
  await context.close()

  // 이전 쿼터 비었을 때 복사해도 현재 배치 유지
  const fresh = await makePage(browser, { viewport: { width: 1280, height: 900 }, seed: seedPlayers() })
  await fresh.page.locator('.quarter-chip').nth(1).click()
  await sleep(200)
  // 1Q에는 pitch1 배치가 있으므로, 3Q에서 2Q(빈 배치) 복사를 시도한다
  await fresh.page.locator('.quarter-chip').nth(2).click()
  await sleep(200)
  await dragTo(fresh.page, zoneToken('attending', 'a1'), await pitchPoint(fresh.page, 40, 55))
  await fresh.page.getByRole('button', { name: '더보기' }).click()
  await fresh.page.getByRole('menuitem', { name: /이전 쿼터 복사/ }).click()
  await sleep(350)
  check('이전 쿼터 비었을 때 복사해도 현재 배치 유지',
    (await exists(fresh.page, pitchToken('a1'))) && (await toastText(fresh.page)).includes('이전 쿼터 배치가 없어요'))
  await fresh.context.close()
}

async function mobileScrollTests(browser) {
  console.log('\n== 모바일 스크롤 충돌 (390x844) ==')
  const { context, page, state } = await makePage(browser, {
    viewport: { width: 390, height: 844 },
    seed: seedPlayers(16),
    hasTouch: true,
  })

  const layout = await page.evaluate(() => {
    const box = (sel) => {
      const r = document.querySelector(sel).getBoundingClientRect()
      return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: r.height }
    }
    const bar = box('.topbar')
    const buttons = [...document.querySelectorAll('.actions .action-btn')].map((el) => {
      const r = el.getBoundingClientRect()
      return { top: r.top, bottom: r.bottom, left: r.left, right: r.right }
    })
    return {
      vh: window.innerHeight,
      vw: window.innerWidth,
      bar,
      buttons,
      pitch: box('.pitch'),
      strip: box('.match-strip'),
      attending: box('[data-zone="attending"]'),
      absent: box('[data-zone="absent"]'),
      importLabel: document.querySelector('[data-testid="import-open"]').innerText.replace(/\s+/g, ' ').trim(),
      importLabelVisible: (() => {
        const el = document.querySelector('.btn-label-import')
        return el && getComputedStyle(el).display !== 'none'
      })(),
    }
  })
  check('모바일 첫 화면: 작전판+상단1줄+참석 영역 보임',
    layout.strip.bottom <= layout.vh && layout.pitch.bottom <= layout.vh
      && layout.attending.top < layout.vh,
    JSON.stringify(layout))
  check('모바일 topbar 한 줄 (버튼 접힘 없음)',
    layout.buttons.every((b) => b.top >= layout.bar.top - 1 && b.bottom <= layout.bar.bottom + 1 && b.right <= layout.vw + 1)
      && layout.bar.height < 64,
    JSON.stringify(layout.bar))
  check('모바일 명단 업로드 전체 라벨 한 줄 표시',
    layout.importLabelVisible && layout.importLabel.includes('명단 업로드'), layout.importLabel)

  const touchActions = await page.evaluate(() => ({
    pitch: getComputedStyle(document.querySelector('.pitch')).touchAction,
    benchToken: getComputedStyle(document.querySelector('[data-zone="attending"] .token')).touchAction,
    record: getComputedStyle(document.querySelector('.record-panel')).touchAction,
  }))
  check('touch-action 분리 (작전판 none · 명단 말 none · 기록 pan-y)',
    touchActions.pitch === 'none' && touchActions.benchToken === 'none' && touchActions.record === 'pan-y',
    JSON.stringify(touchActions))

  // 기록 영역에서 세로 터치 스크롤: 벤치가 스크롤되고 말은 끌려오지 않는다
  const benchBox = await page.locator('.bench').boundingBox()
  const cdp = await context.newCDPSession(page)
  const swipe = async (x, y1, y2) => {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: y1, id: 1 }] })
    for (let i = 1; i <= 10; i += 1) {
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x, y: y1 + ((y2 - y1) * i) / 10, id: 1 }],
      })
      await sleep(30)
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await sleep(400)
  }
  const scrollBefore = await page.locator('.bench').evaluate((el) => el.scrollTop)
  await swipe(195, benchBox.y + benchBox.height - 30, benchBox.y + 60)
  const scrollAfter = await page.locator('.bench').evaluate((el) => el.scrollTop)
  check('기록 영역 세로 터치 스크롤', scrollAfter > scrollBefore + 40, `before=${scrollBefore} after=${scrollAfter}`)
  check('스크롤 중 말 드래그 없음', (await page.locator('.token-dragging').count()) === 0
    && await exists(page, zoneToken('attending', 'a1')))

  // 스크롤 후에도 명단 고정 + 말 드래그 정상
  await page.locator('.bench').evaluate((el) => { el.scrollTop = 0 })
  await sleep(250)
  await dragTo(page, zoneToken('attending', 'a1'), await pitchPoint(page, 30, 55))
  check('스크롤 후 말 드래그 정상 (참석 → 작전판)', await exists(page, pitchToken('a1')))

  // 대각선으로 위로 끌기: 실제 손가락처럼 가로 성분이 섞여도 캐러셀이 아니라 말 드래그여야 한다
  const diagFrom = await center(page, zoneToken('attending', 'a2'))
  const diagTo = await pitchPoint(page, 55, 60)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: diagFrom.x, y: diagFrom.y, id: 1 }] })
  for (let i = 1; i <= 14; i += 1) {
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{
        x: diagFrom.x + ((diagTo.x - diagFrom.x) * i) / 14,
        y: diagFrom.y + ((diagTo.y - diagFrom.y) * i) / 14,
        id: 1,
      }],
    })
    await sleep(35)
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await sleep(400)
  check('대각선 위로 끌기: 말 드래그 (참석 → 작전판)', await exists(page, pitchToken('a2')))
  check('모바일 스크롤: 페이지 에러 없음', state.pageErrors.length === 0, state.pageErrors.join(' | '))
  await context.close()
}

async function recordSyncTests(browser) {
  console.log('\n== 기록 저장 동기화·기록 표 레이아웃 ==')
  const { context, page, state } = await makePage(browser, {
    viewport: { width: 1280, height: 900 },
    seed: seedPlayers(),
  })
  const serverMatch = () => state.store.matches.get(todayKey())?.match

  // 골/어시 + 상대점수는 증감 연산으로 저장되어야 한다 (patch:null 로 400 받던 회귀)
  const row = page.locator('.record-table.players tbody tr', { hasText: '가선수' })
  await row.getByRole('button', { name: '가선수 골 더하기' }).click()
  await row.getByRole('button', { name: '가선수 어시 더하기' }).click()
  await page.getByRole('button', { name: '상대 점수 더하기' }).click()
  await sleep(900)
  await settleSync(page)
  const m = serverMatch()
  check('골/어시/상대점수가 서버에 저장됨',
    m?.quarters?.[0]?.stats?.a1?.g === 1 && m.quarters[0].stats.a1.a === 1 && m.quarters[0].opponentScore === 1,
    JSON.stringify(m?.quarters?.[0] || null))
  check('증감 연산 요청에 patch:null 을 보내지 않음',
    state.patches.every((p) => p.patch !== null),
    JSON.stringify(state.patches.filter((p) => p.patch === null).slice(0, 2)))
  check('400 응답 없음', state.patches.every((p) => p.status !== 400))

  // 새로고침 후에도 점수 유지
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.pitch')
  await sleep(1200)
  check('새로고침 후에도 골 기록 유지',
    (await page.locator('.quarter-chip').first().innerText()).includes('1:1'),
    await page.locator('.quarter-chip').first().innerText())

  // 기록 표가 벤치 폭 안에 들어와 −/+ 가 잘리지 않는다 (데스크톱·태블릿)
  await page.setViewportSize({ width: 1280, height: 900 })
  await sleep(300)
  const desk = await page.evaluate(() => {
    const panel = document.querySelector('.record-panel')
    const table = document.querySelector('.record-table.players')
    return { panelW: panel.clientWidth, tableW: table.scrollWidth }
  })
  check('1280px: 기록 표가 패널 폭 안에 들어옴', desk.tableW <= desk.panelW + 1,
    `table=${desk.tableW} panel=${desk.panelW}`)
  await page.setViewportSize({ width: 960, height: 900 })
  await sleep(300)
  const tab = await page.evaluate(() => {
    const panel = document.querySelector('.record-panel')
    const table = document.querySelector('.record-table.players')
    const row = table.querySelector('tbody tr')
    const cells = [...row.children].map((c) => c.getBoundingClientRect())
    const panelBox = panel.getBoundingClientRect()
    return {
      panelW: panel.clientWidth,
      tableW: table.scrollWidth,
      lastRight: Math.max(...cells.map((c) => c.right)),
      panelRight: panelBox.right,
    }
  })
  check('960px(태블릿): 기록 표·버튼이 패널 안에 들어옴',
    tab.tableW <= tab.panelW + 1 && tab.lastRight <= tab.panelRight - 6,
    JSON.stringify(tab))
  await page.setViewportSize({ width: 390, height: 844 })
  await sleep(300)
  const mob = await page.evaluate(() => {
    const panel = document.querySelector('.record-panel')
    const table = document.querySelector('.record-table.players')
    return { panelW: panel.clientWidth, tableW: table.scrollWidth, docW: document.documentElement.scrollWidth, vw: window.innerWidth }
  })
  check('390px: 기록 표·가로 넘침 없음', mob.tableW <= mob.panelW + 1 && mob.docW <= mob.vw + 1, JSON.stringify(mob))

  // 서버가 400을 돌려줘도 뒤에 쌓인 변경은 계속 저장된다
  state.patches.length = 0
  let forced400 = false
  await page.route(/\/v2\/match\//, (route) => {
    if (!forced400 && route.request().method() === 'PATCH') {
      forced400 = true
      return route.fulfill({ status: 400, contentType: 'application/json', body: '{"error":"forced"}' })
    }
    return route.fallback()
  })
  await page.getByRole('button', { name: '자책/미기록 골 더하기' }).click()
  await sleep(400)
  await page.locator('.match-opp').fill('재시도상대')
  await page.locator('.match-opp').blur()
  await sleep(1200)
  check('400 이후에도 다음 변경(상대팀)은 저장됨',
    serverMatch().opponent === '재시도상대', serverMatch().opponent)

  check('기록 동기화: 페이지 에러 없음', state.pageErrors.length === 0, state.pageErrors.join(' | '))
  await context.close()
}

// ===========================================================================
// 오픈 이슈 #16~#23 통합 리그레션
// ===========================================================================

// #16: 빠르게 연속 배치해도 말이 되돌아가지 않는다
// 서버 응답을 일부러 늦춰 '저장 중 다음 드래그'가 겹치게 만들고, 그 사이 폴링이
// 예전 상태를 가져와도 화면이 되돌아가지 않아야 한다.
async function issue16RapidPlacement(browser) {
  console.log('\n== #16 연속 빠른 배치 ==')
  const { context, page, state } = await makePage(browser, {
    viewport: { width: 1280, height: 900 },
    seed: seedPlayers(11),
  })
  await page.route(SYNC_PATTERN, async (route) => {
    await sleep(180)
    await route.fallback()
  })
  state.patches.length = 0

  const ids = Array.from({ length: 11 }, (_, i) => `fill${i + 1}`)
  for (const [i, id] of ids.entries()) {
    const from = await center(page, zoneToken('attending', id))
    const target = await pitchPoint(page, 18 + (i % 4) * 20, 58 + Math.floor(i / 4) * 9)
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(from.x, from.y - 40, { steps: 2 })
    await page.mouse.move(target.x, target.y, { steps: 3 })
    await page.mouse.up()
  }
  await sleep(1200)
  const placed = await page.locator('.pitch .token-on-pitch').count()
  check('#16 연속 11명 배치: 전부 작전판에', placed === 12, `작전판 ${placed}명(기존 1명 포함)`)
  const benchIds = await page.evaluate(() =>
    [...document.querySelectorAll('[data-zone="attending"] .token')].map((el) => el.dataset.playerId),
  )
  check('#16 배치한 말이 참석 영역으로 되돌아가지 않음',
    !benchIds.some((id) => id.startsWith('fill')), `참석 영역: ${benchIds.join(',')}`)

  // 폴링 두 번(4초) 지나도 그대로여야 한다 (예전에는 저장 중 폴링이 되돌렸다)
  await sleep(4200)
  const stillPlaced = await page.locator('.pitch .token-on-pitch').count()
  check('#16 폴링 뒤에도 12명 유지', stillPlaced === 12, `작전판 ${stillPlaced}명`)
  await settleSync(page)
  const serverPositions = state.store.matches.get(todayKey())?.match?.quarters?.[0]?.positions || {}
  check('#16 서버에도 12명 좌표 저장', Object.keys(serverPositions).length === 12,
    `서버 ${Object.keys(serverPositions).length}명`)
  check('#16 페이지 에러 없음', state.pageErrors.length === 0, state.pageErrors.join(' | '))
  await context.close()
}

// #17: 다른 기기 변경을 알리고, 편집 중이면 잠시 보류했다 반영한다
async function issue17RemoteChange(browser) {
  console.log('\n== #17 다른 기기 변경 알림 ==')
  const { context, page, state } = await makePage(browser, {
    viewport: { width: 1280, height: 900 },
    seed: seedPlayers(),
  })
  const date = todayKey()
  const entry = state.store.matches.get(date)

  // 다른 기기가 4Q 상대 점수를 6으로, 상대팀 이름을 바꿔 저장했다
  entry.match.quarters[3].opponentScore = 6
  entry.match.opponent = '다른기기FC'
  entry.version += 1
  await sleep(2800)
  const toast = await toastText(page)
  check('#17 원격 변경 감지 토스트', toast.includes('다른 기기') && toast.includes('4Q 상대 점수 0→6'), toast)
  const q4 = await page.locator('.quarter-chip').nth(3).innerText()
  check('#17 원격 변경이 화면에 반영', q4.includes('0:6'), q4)
  check('#17 상대팀 이름도 반영', (await page.locator('.match-opp').inputValue()) === '다른기기FC')

  // 내가 방금 편집했다면 곧바로 덮지 않고 잠시 보류한다
  await page.getByRole('button', { name: '상대 점수 더하기' }).click()
  await sleep(700)
  // 저장이 끝나면 스텁이 새 항목으로 바꾸므로 최신 항목을 다시 잡는다
  const entry2 = state.store.matches.get(date)
  entry2.match.quarters[2].opponentScore = 3
  entry2.version += 1
  await sleep(2200)
  const held = await toastText(page)
  check('#17 편집 중에는 보류 안내', held.includes('편집 멈추면'), held)
  const q3DuringHold = await page.locator('.quarter-chip').nth(2).innerText()
  check('#17 편집 중에는 원격 값을 덮지 않음', !q3DuringHold.includes('0:3'), q3DuringHold)

  // 편집을 멈추면 4초 뒤 자동 반영
  await sleep(4200)
  const q3 = await page.locator('.quarter-chip').nth(2).innerText()
  check('#17 편집을 멈추면 보류했던 변경 반영', q3.includes('0:3'), q3)
  const done = await toastText(page)
  check('#17 반영 안내 토스트', done.includes('다른 기기 변경 반영'), done)
  check('#17 페이지 에러 없음', state.pageErrors.length === 0, state.pageErrors.join(' | '))
  await context.close()
}

// #18: 기록 영역 −/+ 를 눌러도 패널이 스크롤되지 않는다
async function issue18RecordScroll(browser) {
  console.log('\n== #18 기록 영역 스크롤 유지 ==')
  const { context, page } = await makePage(browser, {
    viewport: { width: 390, height: 844 },
    seed: seedPlayers(8),
    hasTouch: true,
  })
  await page.evaluate(() => {
    const bench = document.querySelector('.bench')
    bench.scrollTop = bench.scrollHeight
  })
  const benchInfo = await page.evaluate(() => {
    const bench = document.querySelector('.bench')
    return { top: bench.scrollTop, scrollH: bench.scrollHeight, clientH: bench.clientHeight }
  })
  check('#18 모바일: 벤치가 실제로 스크롤됨(전제)', benchInfo.scrollH > benchInfo.clientH + 20, JSON.stringify(benchInfo))

  const btn = page.getByRole('button', { name: '자책/미기록 골 더하기' })
  await btn.scrollIntoViewIfNeeded()
  await sleep(120)
  const before = await page.evaluate(() => document.querySelector('.bench').scrollTop)
  await btn.click()
  await sleep(450)
  const after = await page.evaluate(() => ({
    top: document.querySelector('.bench').scrollTop,
    active: document.activeElement?.className || document.activeElement?.tagName || '',
  }))
  check('#18 −/+ 뒤에도 벤치 스크롤 위치 유지', Math.abs(after.top - before) <= 2, `${before} → ${after.top}`)
  check('#18 −/+ 버튼이 포커스를 차지하지 않음', !String(after.active).includes('stat-btn'), String(after.active))
  const gkRow = await page.locator('.opp-score-row').innerText()
  check('#18 기록 입력은 정상 동작', gkRow.includes('1'), gkRow.replace(/\n/g, ' '))
  await context.close()
}

// #19: 5xx가 이어져도 재시도를 멈추지 않고, 새로고침 뒤에 미전송 변경을 다시 보낸다
async function issue19RetryAndRestore(browser) {
  console.log('\n== #19 저장 실패 재시도·유실 방지 ==')
  const { context, page, state } = await makePage(browser, {
    viewport: { width: 1280, height: 900 },
    seed: seedPlayers(),
  })
  let failPatches = true
  let attempts = 0
  await page.route(/\/v2\/match\//, async (route) => {
    if (failPatches && route.request().method() === 'PATCH') {
      attempts += 1
      return route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"forced 500"}' })
    }
    return route.fallback()
  })

  await page.getByRole('button', { name: '자책/미기록 골 더하기' }).click()
  await sleep(900)
  check('#19 실패 시 배지가 재시도 중', (await page.locator('.sync-badge').innerText()).includes('재시도'),
    await page.locator('.sync-badge').innerText())
  const badgeState = await page.locator('.sync-badge').getAttribute('data-sync')
  check('#19 배지 상태값 error', badgeState === 'error', String(badgeState))
  const pendingRaw = await page.evaluate(() => localStorage.getItem('nsal-board-pending-v1'))
  check('#19 미전송 변경을 브라우저에 보관', Boolean(pendingRaw && JSON.parse(pendingRaw).length >= 1), String(pendingRaw).slice(0, 80))

  // 8회에서 멈추던 예전 코드와 달리, 계속 재시도한다 (2.5s·3.75s 간격)
  await sleep(7200)
  check('#19 재시도가 3회 이상 이어짐', attempts >= 3, `시도 ${attempts}회`)

  // 앱을 다시 열어도(새로고침) 미전송 변경이 남아 있고, 서버가 회복되면 저장된다
  failPatches = false
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.pitch')
  await sleep(1800)
  await settleSync(page)
  const m = state.store.matches.get(todayKey())?.match
  check('#19 새로고침 뒤 미전송 골이 서버에 저장됨', m?.quarters?.[0]?.stats?.__own__?.g === 1,
    JSON.stringify(m?.quarters?.[0]?.stats || null))
  const cleared = await page.evaluate(() => localStorage.getItem('nsal-board-pending-v1'))
  check('#19 저장 뒤 대기 큐가 비워짐', !cleared, String(cleared))
  check('#19 페이지 에러 없음', state.pageErrors.length === 0, state.pageErrors.join(' | '))
  await context.close()
}

// #20: 저장 요청이 버전을 함께 보내고, 서버가 병합하면 화면에 알린다
async function ISSUE20(browser) {
  console.log('\n== #20 동시 저장(버전 충돌) ==')
  const { context, page, state } = await makePage(browser, {
    viewport: { width: 1280, height: 900 },
    seed: seedPlayers(),
  })
  const date = todayKey()
  const entry = state.store.matches.get(date)
  // 다른 기기가 먼저 저장해 서버 버전이 내가 본 버전보다 앞선 상황
  entry.match.quarters[3].opponentScore = 2
  entry.version += 1
  state.patches.length = 0

  await page.getByRole('button', { name: '자책/미기록 골 더하기' }).click()
  await sleep(1000)
  const sent = state.patches.filter((p) => p.ops)
  check('#20 PATCH에 내가 본 버전(baseVersion)을 보냄',
    sent.length > 0 && sent.every((p) => Number.isInteger(p.baseVersion)),
    JSON.stringify(sent.map((p) => p.baseVersion)))
  const toast = await toastText(page)
  check('#20 다른 기기 변경과 병합됐다고 알림', toast.includes('병합'), toast)
  const m = state.store.matches.get(date)?.match
  check('#20 양쪽 변경이 모두 남음', m?.quarters?.[0]?.stats?.__own__?.g === 1 && m.quarters[3].opponentScore === 2,
    JSON.stringify({ own: m?.quarters?.[0]?.stats, q4: m?.quarters?.[3]?.opponentScore }))
  await context.close()
}

// #21: 390px 이하에서 날짜·필드 카운터가 잘리거나 접히지 않는다
async function issue21MobileHeader(browser) {
  console.log('\n== #21 모바일 상단 바(390/375/360) ==')
  for (const width of [390, 375, 360]) {
    const { context, page } = await makePage(browser, {
      viewport: { width, height: 844 },
      seed: seedPlayers(),
      hasTouch: true,
    })
    const info = await page.evaluate(() => {
      const shortEl = document.querySelector('.match-date-short')
      const field = document.querySelector('.match-date-field').getBoundingClientRect()
      const vs = document.querySelector('.match-vs').getBoundingClientRect()
      const input = document.querySelector('.match-date').getBoundingClientRect()
      const counter = document.querySelector('.field-counter')
      const cs = getComputedStyle(counter)
      const box = counter.getBoundingClientRect()
      const num = counter.querySelector('.counter-num').getBoundingClientRect()
      const unit = counter.querySelector('.counter-unit').getBoundingClientRect()
      return {
        shortShown: Boolean(shortEl) && getComputedStyle(shortEl).display !== 'none',
        shortText: shortEl?.textContent?.trim() || '',
        fieldW: field.width,
        inputW: input.width,
        overlapsVs: field.right > vs.left + 1,
        counterH: box.height,
        counterLines: cs.whiteSpace,
        sameLine: Math.abs((num.top + num.height / 2) - (unit.top + unit.height / 2)) < 12,
        docOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
      }
    })
    check(`#21 ${width}px 날짜는 MM.DD 표기`, info.shortShown && /^\d{2}\.\d{2}$/.test(info.shortText), JSON.stringify(info))
    check(`#21 ${width}px 날짜·달력이 겹치지 않고 연도 잘림 없음`, info.fieldW <= 96 && info.fieldW >= 60 && !info.overlapsVs, JSON.stringify(info))
    check(`#21 ${width}px 필드 카운터 한 줄`, info.counterH <= 30 && info.sameLine && info.counterLines.includes('nowrap'), JSON.stringify(info))
    check(`#21 ${width}px 가로 넘침 없음`, !info.docOverflow)
    await context.close()
  }
}

// #22: 결과 이미지 미니 작전판에서 말이 겹치지 않는다 (그림 생성 + 파일 저장)
async function issue22MiniPitch(browser) {
  console.log('\n== #22 결과 이미지 미니 작전판 ==')
  const dfX = [15, 40, 60, 85]
  const seed = [
    ...['가', '나', '다'].map((n, i) => ({ id: `fw${i}`, name: `공격${n}`, group: 'attending', pos: { x: 30 + i * 20, y: 60 } })),
    ...['라', '마', '바'].map((n, i) => ({ id: `mf${i}`, name: `미드${n}`, group: 'attending', pos: { x: 25 + i * 25, y: 72 } })),
    ...['사', '아', '자', '차'].map((n, i) => ({ id: `df${i}`, name: `수비${n}`, group: 'attending', pos: { x: dfX[i], y: 87 } })),
    { id: 'gk0', name: '골키퍼', group: 'attending', pos: { x: 50, y: 95 } },
    { id: 'bench1', name: '대기선수', group: 'attending', pos: null },
  ]
  const { context, page } = await makePage(browser, {
    viewport: { width: 1280, height: 900 },
    seed,
  })
  await page.getByRole('button', { name: '더보기' }).click()
  await page.getByTestId('menu-share-board').click()
  await page.waitForSelector('.share-preview img', { timeout: 15000 })
  const downloadPromise = page.waitForEvent('download', { timeout: 15000 }).catch(() => null)
  await page.getByRole('button', { name: '결과 이미지 저장' }).click()
  const download = await downloadPromise
  check('#22 결과 이미지 PNG 생성', Boolean(download), download?.suggestedFilename() || 'no download')
  let size = null
  if (download) {
    const file = await download.path()
    const buf = fs.readFileSync(file)
    size = { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) }
    fs.mkdirSync(DOWNLOAD_DIR, { recursive: true })
    fs.copyFileSync(file, `${DOWNLOAD_DIR}/tboard-issue22-share-1080.png`)
  }
  check('#22 결과 이미지 크기 1080px', Boolean(size && size.width === 1080 && size.height > 800), JSON.stringify(size))
  await context.close()
}

// #23: 골 에어리어 근처 중앙 수비수가 골키퍼로 오인되지 않는다
async function issue23Goalkeeper(browser) {
  console.log('\n== #23 골키퍼 오인 ==')
  const seed = [
    { id: 'cb1', name: '중앙수비', group: 'attending', pos: { x: 40, y: 93.5 } },
    { id: 'cb2', name: '센터백투', group: 'attending', pos: { x: 60, y: 93.5 } },
    { id: 'gk', name: '골키퍼', group: 'attending', pos: { x: 50, y: 96 } },
    { id: 'a1', name: '가선수', group: 'attending', pos: null },
    { id: 'b1', name: '나선수', group: 'absent', pos: null },
  ]
  const { context, page, state } = await makePage(browser, {
    viewport: { width: 1280, height: 900 },
    seed,
  })
  const rowOf = (name) => page.locator('.record-table.players tbody tr', { hasText: name })
  check('#23 중앙 수비수 출전 1Q', (await rowOf('중앙수비').locator('.play-btn').innerText()).trim() === '1Q',
    await rowOf('중앙수비').locator('.play-btn').innerText())
  check('#23 중앙 수비 말 에너지 3칸 (1Q 출전)', (await page.locator('.pitch [data-player-id="cb1"]').getAttribute('data-energy')) === '3')
  check('#23 골키퍼는 출전 0', (await rowOf('골키퍼').locator('.play-btn').innerText()).trim() === '0Q',
    await rowOf('골키퍼').locator('.play-btn').innerText())
  check('#23 골키퍼 행에 GK 이유 표시', (await rowOf('골키퍼').innerText()).includes('GK'))
  check('#23 골키퍼 말은 에너지 4칸(출전 0)', (await page.locator('.pitch [data-player-id="gk"]').getAttribute('data-energy')) === '4')
  check('#31 골키퍼 말에 GK 전용 표시(data-gk + token-gk)',
    (await page.locator('.pitch [data-player-id="gk"]').getAttribute('data-gk')) === 'true' &&
    (await page.locator('.pitch [data-player-id="gk"]').evaluate((el) => el.classList.contains('token-gk'))))
  check('#31 일반/수비 말에는 GK 표시 없음',
    (await page.locator('.pitch [data-player-id="cb1"]').getAttribute('data-gk')) === null)
  check('#23 페이지 에러 없음', state.pageErrors.length === 0, state.pageErrors.join(' | '))
  await context.close()

  // #31: 골 박스 가장자리(좌측 상단 코너 근처)에 놓은 말도 GK(출전 0) + GK 색으로 표시된다
  const edgeGk = await makePage(browser, {
    viewport: { width: 1280, height: 900 },
    seed: [
      { id: 'gk', name: '가장자리키퍼', group: 'attending', pos: { x: 38, y: 93 } },
      { id: 'df', name: '수비수', group: 'attending', pos: { x: 35, y: 95 } },
      { id: 'a1', name: '벤치선수', group: 'attending', pos: null },
    ],
  })
  const edgeRow = (name) => edgeGk.page.locator('.record-table.players tbody tr', { hasText: name })
  check('#31 골 박스 가장자리 말은 출전 0Q', (await edgeRow('가장자리키퍼').locator('.play-btn').innerText()).trim() === '0Q')
  check('#31 골 박스 가장자리 말에 GK 색 적용',
    (await edgeGk.page.locator('.pitch [data-player-id="gk"]').getAttribute('data-gk')) === 'true')
  check('#31 골 박스 바깥 말은 출전 1Q · GK 색 미적용',
    (await edgeRow('수비수').locator('.play-btn').innerText()).trim() === '1Q' &&
    (await edgeGk.page.locator('.pitch [data-player-id="df"]').getAttribute('data-gk')) === null)
  await edgeGk.context.close()

  // 골키퍼 자리에 놓으면 이유를 알려준다 (골키퍼가 없는 팀)
  const noGk = await makePage(browser, {
    viewport: { width: 1280, height: 900 },
    seed: [
      { id: 'a1', name: '가선수', group: 'attending', pos: null },
      { id: 'b1', name: '나선수', group: 'attending', pos: null },
    ],
  })
  const target = await pitchPoint(noGk.page, 50, 92)
  await dragTo(noGk.page, zoneToken('attending', 'a1'), target)
  const toast = await toastText(noGk.page)
  check('#23 GK 자리 배치 안내 토스트', toast.includes('GK 자리'), toast)
  await noGk.context.close()

  // #30: 첫 진입 시 동기화 전 '참석 0명 / 빈 명단' 플래시 대신 스켈레톤·로딩 표시
  const slowCtx = await browser.newContext({ viewport: { width: 1280, height: 900 } })
  const slowPage = await slowCtx.newPage()
  const slowErrors = []
  slowPage.on('pageerror', (e) => slowErrors.push(String(e)))
  const slowSeed = [
    { id: 's1', name: '김동기', group: 'attending', pos: null },
    { id: 's2', name: '이로딩', group: 'attending', pos: null },
    { id: 's3', name: '박불참', group: 'absent', pos: null },
  ]
  const slowV2 = seedToV2(slowSeed)
  let releaseSync
  const syncGate = new Promise((r) => { releaseSync = r })
  await slowPage.route(SYNC_PATTERN, async (route) => {
    await syncGate
    const url = new URL(route.request().url())
    const json = (body) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
    if (url.pathname === '/v2/roster') return json({ roster: slowV2.roster, version: 1, updatedAt: 1000 })
    if (url.pathname.startsWith('/v2/match/')) return json({ match: slowV2.match, version: 1, updatedAt: 1000 })
    if (url.pathname === '/state') return json({ players: slowSeed, updatedAt: 1000 })
    return json({ ok: true })
  })
  await slowPage.goto(BASE_URL, { waitUntil: 'domcontentloaded' })
  await slowPage.locator('.bench[data-loading="true"]').waitFor({ timeout: 5000 })
  const attendingTextLoading = await slowPage.locator('[data-zone="attending"]').innerText()
  const skeletonCount = await slowPage.locator('[data-zone="attending"] .token-skeleton').count()
  check('#30 첫 진입 동기화 전 스켈레톤 표시', skeletonCount > 0, `skeleton=${skeletonCount}`)
  check('#30 첫 진입 동기화 전 불러오는 중 표시', attendingTextLoading.includes('불러오는 중...'), attendingTextLoading)
  check('#30 첫 진입 동기화 전 0명·빈 명단 미노출',
    !attendingTextLoading.includes('0명') && !attendingTextLoading.includes('참석 명단이 비었습니다'),
    attendingTextLoading)
  releaseSync()
  await slowPage.locator('.sync-badge[data-sync="synced"]').waitFor({ timeout: 5000 })
  await slowPage.locator('[data-zone="attending"] [data-player-id="s1"]').waitFor({ timeout: 5000 })
  check('#30 동기화 완료 후 스켈레톤 해제 및 실제 명단 표시',
    (await slowPage.locator('.token-skeleton').count()) === 0 &&
    (await slowPage.locator('[data-zone="attending"] [data-player-id="s2"]').count()) === 1)
  check('#30 페이지 에러 없음', slowErrors.length === 0, slowErrors.join(' | '))
  await slowCtx.close()

  // KV 쓰기 한도 초과(429) 시 '저장 횟수 초과(1일 1천회) · 오전 9시에 리셋돼요' 표시, 500 등 일반 오류는 기존 '동기화 오류' 유지
  const quotaCtx = await browser.newContext({ viewport: { width: 1280, height: 900 } })
  const quotaPage = await quotaCtx.newPage()
  const quotaErrors = []
  quotaPage.on('pageerror', (e) => quotaErrors.push(String(e)))
  const quotaSeed = [
    { id: 'q1', name: '김한도', group: 'attending', pos: null },
    { id: 'q2', name: '이리셋', group: 'attending', pos: null },
  ]
  const quotaV2 = seedToV2(quotaSeed)
  let writeStatus = 429
  await quotaPage.route(SYNC_PATTERN, async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const json = (body, status = 200) =>
      route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
    if (req.method() === 'GET') {
      if (url.pathname === '/v2/roster') return json({ roster: quotaV2.roster, version: 1, updatedAt: 1000 })
      if (url.pathname.startsWith('/v2/match/')) return json({ match: quotaV2.match, version: 1, updatedAt: 1000 })
      if (url.pathname === '/state') return json({ players: quotaSeed, updatedAt: 1000 })
      return json({ ok: true })
    }
    return json({ error: writeStatus === 429 ? 'KV write limit exceeded' : 'Internal Server Error' }, writeStatus)
  })
  await quotaPage.goto(BASE_URL, { waitUntil: 'domcontentloaded' })
  await quotaPage.locator('.sync-badge[data-sync="synced"]').waitFor({ timeout: 5000 })
  // 429 저장 실패 유도: 참석 말 하나를 작전판으로 드래그
  const quotaDrop = await pitchPoint(quotaPage, 50, 50)
  await dragTo(quotaPage, zoneToken('attending', 'q1'), quotaDrop)
  await quotaPage.locator('.sync-badge[data-sync="quota"]').waitFor({ timeout: 5000 })
  const quotaText = await quotaPage.locator('.sync-badge').innerText()
  check('KV 429 시 저장 횟수 초과(1일 1천회) 표시',
    quotaText.includes('저장 횟수 초과(1일 1천회)') && !quotaText.includes('동기화 오류'), quotaText)
  check('KV 429 시 오전 9시에 리셋돼요 안내 표시', quotaText.includes('오전 9시에 리셋돼요'), quotaText)

  // 다른 동기화 오류(500)는 기존 '동기화 오류' 표시 유지
  writeStatus = 500
  await quotaPage.locator('.sync-badge').click()
  await quotaPage.locator('.sync-badge[data-sync="error"]').waitFor({ timeout: 5000 })
  const errText = await quotaPage.locator('.sync-badge').innerText()
  check('500 오류 시 기존 동기화 오류 표시 유지', errText.includes('동기화 오류'), errText)
  check('KV 429 테스트 페이지 에러 없음', quotaErrors.length === 0, quotaErrors.join(' | '))
  await quotaCtx.close()
}

// ===========================================================================
// 추가 기능(2026-12-13): 출전 색 구분 + 참석 영역 도착 순서 이동
// ===========================================================================

async function featureOrderAndColor(browser) {
  console.log('\n== 참석 도착 순서·출전 색상 ==')
  const { context, page, state } = await makePage(browser, {
    viewport: { width: 1280, height: 900 },
    seed: seedPlayers(),
  })
  const date = todayKey()

  const benchOrder = async () =>
    page.$$eval('[data-zone="attending"] .token', (els) =>
      els.map((e) => [e.getAttribute('data-player-id'), e.getAttribute('data-badge')]),
    )
  const initial = await benchOrder()
  check('참석 말에 도착 순서 1·2·3…',
    JSON.stringify(initial.map(([id, n]) => `${id}:${n}`)) ===
      JSON.stringify(['a1:1', 'a2:2', 'g2:3', 'g10:4', 'g1:5']),
    JSON.stringify(initial))

  // 색: 기록 표 출전 숫자 = 작전판 말 출전 배지 (같은 민트), 도착 순서 = 기본 흰색 (다름)
  const playColor = await page.evaluate(() => {
    const btn = document.querySelector('.record-table.players .play-btn')
    return getComputedStyle(btn).color
  })
  const orderColor = await page.evaluate(() => {
    const el = document.querySelector('[data-zone="attending"] .token[data-badge]')
    return { kind: el.getAttribute('data-badge-kind'), color: getComputedStyle(el, '::after').backgroundColor }
  })
  const pitchBadge = await page.evaluate(() => {
    const el = document.querySelector('.pitch .token[data-energy] .energy-cell b')
    const token = document.querySelector('.pitch .token[data-energy]')
    if (!el || !token) return null
    return { energy: token.getAttribute('data-energy'), color: getComputedStyle(el).backgroundColor }
  })
  check('도착 순서 배지는 흰색·order 종류', orderColor.kind === 'order' && orderColor.color === 'rgb(248, 250, 252)', JSON.stringify(orderColor))
  check('작전판 에너지칸은 연두(녹색)', pitchBadge?.color === 'rgb(74, 222, 128)', JSON.stringify(pitchBadge))
  const playRgb = playColor.match(/\d+/g).map(Number)
  check('기록 표 출전 숫자도 같은 연두색',
    playRgb[0] === 74 && playRgb[1] === 222 && playRgb[2] === 128, playColor)
  check('도착 순서 색과 출전 색이 다름', orderColor.color !== pitchBadge?.color)

  // 평소 모드: 참석 영역 안 드래그로 순서가 바뀌지 않는다(#27)
  const fromNormal = await center(page, zoneToken('attending', 'a1'))
  const toNormal = await center(page, zoneToken('attending', 'g1'))
  await page.mouse.move(fromNormal.x, fromNormal.y)
  await page.mouse.down()
  await page.mouse.move(fromNormal.x, fromNormal.y + 30, { steps: 3 })
  await page.mouse.move(toNormal.x + 10, toNormal.y + 8, { steps: 6 })
  await page.mouse.up()
  await sleep(500)
  const afterNormal = await benchOrder()
  check('평소 모드에서는 참석 영역 안 드래그로 순서 변경 불가',
    JSON.stringify(afterNormal) === JSON.stringify(initial),
    JSON.stringify(afterNormal))

  // '도착 순서 편집' 버튼으로 편집 모드 진입 후 순서 이동: a1(1번)을 g1(5번) 위로 끌어 놓는다
  const editBtn = page.locator('[data-testid="order-edit-btn"]')
  check('편집 버튼명이 정확히 "도착 순서 편집"',
    (await editBtn.innerText()).trim() === '도착 순서 편집',
    await editBtn.innerText())
  await editBtn.click()
  await sleep(250)
  check('순서 버튼 클릭 시 편집 모드 진입',
    (await editBtn.getAttribute('aria-pressed')) === 'true')

  const from = await center(page, zoneToken('attending', 'a1'))
  const to = await center(page, zoneToken('attending', 'g1'))
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(from.x, from.y + 30, { steps: 3 })
  await page.mouse.move(to.x + 10, to.y + 8, { steps: 6 })
  await page.mouse.up()
  await sleep(500)
  const moved = await benchOrder()
  check('편집 모드에서 참석 영역 안 드래그로 순서 이동',
    JSON.stringify(moved.map(([id]) => id)) === JSON.stringify(['a2', 'g2', 'g10', 'g1', 'a1']),
    JSON.stringify(moved))
  check('이동 뒤에도 순번은 앞에서부터 1·2·3·4·5',
    JSON.stringify(moved.map(([, n]) => n)) === JSON.stringify(['1', '2', '3', '4', '5']),
    JSON.stringify(moved))
  const toast = await toastText(page)
  check('순서 이동 안내 토스트', toast.includes('도착 순서'), toast)

  // 다시 눌러 저장(서버 동기화) — 새로고침 뒤에도 유지된다
  await editBtn.click()
  await sleep(700)
  check('완료 클릭 시 편집 모드 종료',
    (await editBtn.getAttribute('aria-pressed')) === 'false')
  await settleSync(page)
  const attendance = state.store.matches.get(date)?.match?.attendance || {}
  const serverOrder = Object.entries(attendance)
    .sort((a, b) => a[1] - b[1])
    .map(([id]) => id)
  check('서버 출석 순서에 이동 결과 저장',
    JSON.stringify(serverOrder.slice(0, 5)) === JSON.stringify(['a2', 'g2', 'g10', 'g1', 'a1']),
    JSON.stringify(serverOrder))
  await sleep(900)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForSelector('[data-zone="attending"] .token')
  await sleep(900)
  const afterReload = await benchOrder()
  check('새로고침 뒤에도 참석 순서 유지',
    JSON.stringify(afterReload.map(([id]) => id)) === JSON.stringify(['a2', 'g2', 'g10', 'g1', 'a1']),
    JSON.stringify(afterReload))

  // 불참 영역은 기존 정렬(용병 먼저 → 이름순) 유지
  const absentOrder = await page.$$eval('[data-zone="absent"] .token', (els) =>
    els.map((e) => e.getAttribute('data-player-id')),
  )
  check('불참 영역은 기존 정렬 유지',
    JSON.stringify(absentOrder) === JSON.stringify(['gabs', 'abs1', 'abs2']), JSON.stringify(absentOrder))

  // 작전판에 올린 선수는 도착 번호 없이 에너지칸(1Q 출전 → 3칸)만 표시하고, 벤치 나머지 번호는 안 당겨짐
  await dragTo(page, zoneToken('attending', 'a2'), await pitchPoint(page, 30, 60))
  const onPitch = await page.evaluate(() => {
    const el = document.querySelector('.pitch [data-player-id="a2"]')
    return el
      ? { badge: el.getAttribute('data-badge'), badgeKind: el.getAttribute('data-badge-kind'), energy: el.getAttribute('data-energy') }
      : null
  })
  check('필드 말에는 도착 번호 미표시, 에너지칸(3칸)만 표시',
    onPitch?.badge === null && onPitch?.energy === '3',
    JSON.stringify(onPitch))
  check('필드로 간 선수가 빠져도 벤치 나머지 번호가 당겨지지 않음(2·3·4·5)',
    JSON.stringify((await benchOrder()).map(([, n]) => n)) === JSON.stringify(['2', '3', '4', '5']),
    JSON.stringify(await benchOrder()))
  check('추가 기능: 페이지 에러 없음', state.pageErrors.length === 0, state.pageErrors.join(' | '))
  await context.close()
}

// 작전판 4칸 에너지 게이지: 0Q 출전=4칸, 2.5Q 출전=1.5칸, 4Q 출전=0칸 (PC·모바일 스크린샷)
async function featureEnergyGauge(browser) {
  console.log('\n== 작전판 에너지칸 ==')
  const date = todayKey()
  const q = () => ({ positions: {}, opponentScore: 0, stats: {}, playOverride: {} })
  const crafted = () => ({
    date,
    opponent: '에너지FC',
    attendance: { g4: 1, h15: 2, zero: 3, other: 4, p1: 5, bench: 6 },
    quarters: [q(), q(), q(), q()],
  })

  for (const [label, viewport] of [
    ['PC 1440', { width: 1440, height: 900 }],
    ['모바일 390', { width: 390, height: 844 }],
  ]) {
    const { context, page, state } = await makePage(browser, {
      viewport,
      seed: [
        { id: 'g4', name: '풀출전', group: 'attending', pos: { x: 20, y: 60 } },
        { id: 'h15', name: '반교체', group: 'attending', pos: { x: 50, y: 60 } },
        { id: 'zero', name: '골키퍼', group: 'attending', pos: { x: 50, y: 96 } },
        { id: 'other', name: '두쿼터', group: 'attending', pos: { x: 80, y: 60 } },
        { id: 'p1', name: '한쿼터', group: 'attending', pos: { x: 10, y: 75 } },
        { id: 'bench', name: '대기', group: 'attending', pos: null },
      ],
      hasTouch: viewport.width < 500,
    })
    // 4쿼터 출전 이력을 직접 넣는다: g4=4Q, h15=2.5Q, zero=GK 0Q, other=1Q
    const entry = state.store.matches.get(date)
    const match = crafted()
    match.quarters[0].positions = {
      g4: { x: 20, y: 60 },
      h15: { x: 50, y: 60 },
      zero: { x: 50, y: 96 },
      other: { x: 80, y: 60 },
      p1: { x: 10, y: 75 },
    }
    match.quarters[0].playOverride = { g4: 1, h15: 1 }
    match.quarters[1].positions = { g4: { x: 20, y: 60 }, h15: { x: 50, y: 60 }, other: { x: 80, y: 60 } }
    match.quarters[1].playOverride = { g4: 1, h15: 1, other: 1 }
    match.quarters[2].positions = { g4: { x: 20, y: 60 } }
    match.quarters[2].playOverride = { g4: 1, h15: 0.5 }
    match.quarters[3].positions = { g4: { x: 20, y: 60 } }
    match.quarters[3].playOverride = { g4: 1 }
    entry.match = match
    entry.version += 1
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForSelector('.pitch .token[data-energy]')
    await sleep(900)

    const readCells = (id) =>
      page.evaluate((pid) => {
        const token = document.querySelector(`.pitch [data-player-id="${pid}"]`)
        if (!token) return null
        const cells = [...token.querySelectorAll('.energy-cell')].map((cell) => {
          const bar = cell.querySelector('b')
          const cw = cell.getBoundingClientRect().width
          const bw = bar.getBoundingClientRect().width
          return Math.round((cw ? bw / cw : 0) * 100)
        })
        const gauge = token.querySelector('.energy').getBoundingClientRect()
        const name = token.querySelector('.token-name').getBoundingClientRect()
        const tok = token.getBoundingClientRect()
        return {
          energy: token.getAttribute('data-energy'),
          cells,
          overlapName: gauge.top < name.bottom - 1 && gauge.bottom > name.top + 1,
          centered: Math.abs((gauge.left + gauge.width / 2) - (tok.left + tok.width / 2)) < 2,
          atBottom: gauge.bottom >= tok.top + tok.height * 0.7,
          ratio: Number((gauge.width / tok.width).toFixed(2)),
          gaugeW: Math.round(gauge.width),
          tokenW: Math.round(tok.width),
        }
      }, id)

    const none = await readCells('g4')
    const half = await readCells('h15')
    const full = await readCells('zero')
    const three = await readCells('p1')
    const two = await readCells('other')
    check(`${label}: 4Q 출전 → 0칸(비어 있음)`,
      none?.energy === '0' && JSON.stringify(none.cells) === JSON.stringify([0, 0, 0, 0]), JSON.stringify(none))
    check(`${label}: 2.5Q 출전 → 1.5칸(반 칸 표현)`,
      half?.energy === '1.5' && JSON.stringify(half.cells) === JSON.stringify([100, 50, 0, 0]), JSON.stringify(half))
    check(`${label}: 0Q 출전(GK) → 4칸 꽉 참`,
      full?.energy === '4' && JSON.stringify(full.cells) === JSON.stringify([100, 100, 100, 100]), JSON.stringify(full))
    check(`${label}: 1Q 출전 → 3칸`,
      three?.energy === '3' && JSON.stringify(three.cells) === JSON.stringify([100, 100, 100, 0]), JSON.stringify(three))
    check(`${label}: 2Q 출전 → 2칸`,
      two?.energy === '2' && JSON.stringify(two.cells) === JSON.stringify([100, 100, 0, 0]), JSON.stringify(two))
    check(`${label}: 게이지는 말 하단 중앙·폭의 절반 남짓`,
      full && !full.overlapName && full.centered && full.atBottom && full.ratio >= 0.4 && full.ratio <= 0.75,
      JSON.stringify(full))
    check(`${label}: 작전판 말에는 도착 번호가 표시되지 않는다`,
      full?.energy !== null && (await page.locator('.pitch .token[data-badge]').count()) === 0)
    const benchToken = await page.evaluate(() => {
      const el = document.querySelector('[data-zone="attending"] .token')
      if (!el) return null
      const tok = el.getBoundingClientRect()
      const gauge = el.querySelector('.energy')?.getBoundingClientRect()
      return {
        badge: el.getAttribute('data-badge'),
        energy: el.getAttribute('data-energy'),
        centered: gauge ? Math.abs((gauge.left + gauge.width / 2) - (tok.left + tok.width / 2)) < 2 : false,
        atBottom: gauge ? gauge.bottom >= tok.top + tok.height * 0.7 : false,
        ratio: gauge ? Number((gauge.width / tok.width).toFixed(2)) : null,
      }
    })
    check(`${label}: 참석 말은 상단 도착 순서 + 하단 게이지 둘 다`,
      benchToken && /^\d+$/.test(benchToken.badge || '') && benchToken.energy === '4' &&
        benchToken.centered && benchToken.atBottom && benchToken.ratio <= 0.75,
      JSON.stringify(benchToken))
    check(`${label}: 불참 말에는 게이지가 없다`,
      (await page.locator('[data-zone="absent"] .token .energy').count()) === 0)

    fs.mkdirSync(DOWNLOAD_DIR, { recursive: true })
    await page.locator('.pitch').screenshot({
      path: `${DOWNLOAD_DIR}/tboard-energy-${viewport.width}.png`,
    })
    check(`${label}: 스크린샷 저장`, fs.existsSync(`${DOWNLOAD_DIR}/tboard-energy-${viewport.width}.png`))
    await context.close()
  }
}

async function issueTests(browser) {
  await issue16RapidPlacement(browser)
  await issue17RemoteChange(browser)
  await issue18RecordScroll(browser)
  await issue19RetryAndRestore(browser)
  await ISSUE20(browser)
  await issue21MobileHeader(browser)
  await issue22MiniPitch(browser)
  await issue23Goalkeeper(browser)
  await featureOrderAndColor(browser)
  await featureEnergyGauge(browser)
  await featureMatchStripTwoRows(browser)
  await featureAbsentWarnBadge(browser)
  await featureSemanticEdges(browser)
}

// 상단 경기 정보 2줄(PC 1440 · 모바일 390): 1줄 날짜·상대팀 / 2줄 쿼터·합계, 가로 넘침 0
async function featureMatchStripTwoRows(browser) {
  console.log('\n== 상단 경기 정보 2줄 ==')
  // 30자(입력 상한) 상대팀 이름
  const longName = Array.from({ length: 30 }, (_, i) => '가나다라마바사아자차'[i % 10]).join('')
  for (const [label, viewport, name] of [
    // PC: 30자 상대팀 이름이 잘리지 않고 다 보인다
    ['PC 1440', { width: 1440, height: 900 }, longName],
    // 모바일: 390px에서도 1줄 이름이 넉넉히 보인다(예전 72px 고정)
    ['모바일 390', { width: 390, height: 844 }, '성남유나이티드FC'],
  ]) {
    const { context, page, state } = await makePage(browser, {
      viewport,
      seed: seedPlayers(16),
      hasTouch: viewport.width < 500,
    })
    await page.getByLabel('상대팀 이름').fill(name)
    await page.getByLabel('상대팀 이름').blur()
    await sleep(300)

    const m = await page.evaluate(() => {
      const strip = document.querySelector('.match-strip')
      const rows = [...strip.querySelectorAll('.match-row')]
      const box = (el) => {
        const r = el.getBoundingClientRect()
        return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height }
      }
      const chips = [...document.querySelectorAll('.quarter-chip')].map(box)
      const total = document.querySelector('.match-total')
      const opp = document.querySelector('.match-opp')
      const dateField = document.querySelector('.match-date-field')
      return {
        vw: window.innerWidth,
        vh: window.innerHeight,
        docW: document.documentElement.scrollWidth,
        rowCount: rows.length,
        rows: rows.map(box),
        strip: box(strip),
        stripScroll: strip.scrollWidth,
        stripClient: strip.clientWidth,
        chips,
        chipsSameRow: new Set(chips.map((c) => Math.round(c.top))).size === 1,
        lastChipRight: Math.max(...chips.map((c) => c.right)),
        total: total ? { ...box(total), text: total.innerText.replace(/\s+/g, ' ').trim(), visible: getComputedStyle(total).display !== 'none' } : null,
        opp: { ...box(opp), scrollW: opp.scrollWidth, value: opp.value },
        dateField: dateField ? box(dateField) : null,
        pitch: box(document.querySelector('.pitch')),
        pitchArea: box(document.querySelector('.pitch-area')),
        attending: box(document.querySelector('[data-zone="attending"]')),
        row1HasDate: Boolean(rows[0]?.querySelector('.match-date-field, .match-opp')),
        row2HasChips: Boolean(rows[1]?.querySelector('.quarter-chip')),
      }
    })

    check(`${label}: 2줄 구성 (1줄 날짜·상대 · 2줄 쿼터·합계)`,
      m.rowCount === 2 && m.row1HasDate && m.row2HasChips
        && m.rows[0].bottom <= m.rows[1].top + 1
        && m.rows[0].top >= m.strip.top - 1 && m.rows[1].bottom <= m.strip.bottom + 1,
      JSON.stringify(m.rows))
    // 2026-12-14: 1~4Q 옆에 [풋살] 칩이 붙어 5개
    check(`${label}: 쿼터 4개 + [풋살] 이 한 줄 · 합계는 같은 줄 오른쪽`,
      m.chipsSameRow && m.chips.length === 5 && m.total?.visible
        && Math.abs(m.total.top + m.total.height / 2 - (m.chips[0].top + m.chips[0].height / 2)) < 6
        && m.total.left >= m.lastChipRight - 1,
      JSON.stringify({ chips: m.chips.map((c) => Math.round(c.top)), total: m.total }))
    check(`${label}: 상대팀 이름이 잘리지 않음 (${name.length}자)`,
      m.opp.scrollW <= m.opp.width + 1 && m.opp.value === name,
      JSON.stringify({ w: m.opp.width, scrollW: m.opp.scrollW }))
    check(`${label}: 가로 넘침 없음`,
      m.docW <= m.vw + 1 && m.stripScroll <= m.stripClient + 1,
      JSON.stringify({ docW: m.docW, vw: m.vw, strip: [m.stripScroll, m.stripClient] }))
    check(`${label}: 작전판과 스트립 폭 정렬 · 겹치지 않음`,
      Math.abs(m.strip.width - m.pitch.width) < 2 && Math.abs(m.strip.right - m.pitch.right) < 2
        && m.strip.bottom <= m.pitch.top + 1 && m.pitch.bottom <= m.pitchArea.bottom + 1,
      JSON.stringify({ strip: m.strip.width, pitch: m.pitch.width, stripBottom: m.strip.bottom, pitchTop: m.pitch.top }))
    if (viewport.width < 500) {
      check(`${label}: 첫 화면에 스트립·작전판·참석 영역`,
        m.strip.bottom <= m.vh && m.pitch.bottom <= m.vh && m.attending.top < m.vh,
        JSON.stringify({ stripBottom: m.strip.bottom, pitchBottom: m.pitch.bottom, vh: m.vh }))
      check(`${label}: 날짜 칸 폭 유지(60~96px)`,
        m.dateField.width >= 60 && m.dateField.width <= 96, JSON.stringify(m.dateField))
    }
    check(`${label}: 페이지 에러 없음`, state.pageErrors.length === 0, state.pageErrors.join(' | '))
    fs.mkdirSync(DOWNLOAD_DIR, { recursive: true })
    await page.screenshot({ path: `${DOWNLOAD_DIR}/tboard-2row-${viewport.width}.png` })
    await context.close()
  }
}

// 득점한 선수를 불참으로 옮기면: 초록 숫자·게이지 대신 조용한 '!' 경고
// 다시 참석으로 돌리면 '!' 가 즉시 사라지고 도착 순서·게이지가 복원된다
async function featureAbsentWarnBadge(browser) {
  console.log('\n== 불참 말 경고 배지 ==')
  const { context, page, state } = await makePage(browser, {
    viewport: { width: 1280, height: 900 },
    seed: seedPlayers(),
  })
  const readToken = (selector) =>
    page.locator(selector).evaluate((el) => ({
      badge: el.getAttribute('data-badge'),
      energy: el.getAttribute('data-energy'),
      warn: el.getAttribute('data-warn'),
      warnText: el.querySelector('.token-warn')?.textContent?.trim() || '',
      warnSize: (() => {
        const w = el.querySelector('.token-warn')
        if (!w) return 0
        const r = w.getBoundingClientRect()
        return Math.round(Math.min(r.width, r.height))
      })(),
      afterContent: getComputedStyle(el, '::after').content,
      energyCells: el.querySelectorAll('.energy').length,
      label: el.getAttribute('aria-label'),
    }))

  // 1) 득점 기록을 남긴 뒤 불참으로 옮긴다
  const rowA1 = page.locator('.record-table.players tbody tr', { hasText: '가선수' })
  await rowA1.getByRole('button', { name: '가선수 골 더하기' }).click()
  await sleep(350)
  const scoreBefore = await page.locator('.quarter-chip').first().innerText()
  const toastBefore = await toastText(page)
  await dragTo(page, zoneToken('attending', 'a1'), await zoneCenter(page, 'absent'))
  await sleep(400)
  const info = await readToken(zoneToken('absent', 'a1'))
  const toastAfter = await toastText(page)
  check('득점자 불참 이동: 초록 숫자 배지 없음', info.badge === null && info.afterContent === 'none',
    JSON.stringify({ badge: info.badge, after: info.afterContent }))
  check('득점자 불참 이동: 에너지 게이지 없음', info.energy === null && info.energyCells === 0,
    JSON.stringify({ energy: info.energy, cells: info.energyCells }))
  check('득점자 불참 이동: 조용한 ! 경고',
    info.warn === 'record' && info.warnText === '!' && info.warnSize >= 12 && (info.label || '').includes('기록'),
    JSON.stringify(info))
  // 2026-12-14 사용자 요청: 오늘 기록이 남은 선수를 불참으로 옮기면 경고 토스트를 띄운다
  check('득점자 불참 이동: ⚠️ 기록 남음 경고 토스트',
    /가선수/.test(toastAfter) && /불참/.test(toastAfter) && /기록이 남/.test(toastAfter),
    `before=${toastBefore} after=${toastAfter}`)
  check('득점자 불참 이동: 일반 안내 토스트(✓)가 아니라 경고(⚠️)',
    toastAfter.includes('⚠') && !toastAfter.startsWith('✓'),
    toastAfter)
  check('득점자 불참 이동: 점수는 그대로 (기록을 조용히 지우지 않음)',
    (await page.locator('.quarter-chip').first().innerText()) === scoreBefore, scoreBefore)
  const absentRow = page.locator('.record-table.players tbody tr.row-absent', { hasText: '가선수' })
  check('불참이어도 득점 기록 행은 표에 남음 (합계와 맞춤)',
    (await absentRow.count()) === 1 && (await absentRow.locator('.chip-absent').count()) === 1,
    String(await absentRow.count()))
  check('불참 기록 안내 문구',
    (await page.locator('.record-panel').innerText()).includes('불참인데 오늘 기록이 남은 선수'),
    await page.locator('.record-panel').innerText())

  // 2) 일반 불참 선수(기록 없음)는 아무 표시도 없다
  const plain = await readToken(zoneToken('absent', 'abs2'))
  check('기록 없는 불참 선수: 배지·게이지·! 모두 없음',
    plain.badge === null && plain.energy === null && plain.warn === null && plain.energyCells === 0,
    JSON.stringify(plain))

  // 3) 다시 참석으로 → ! 즉시 사라지고 도착 순서 배지 복원
  await dragTo(page, zoneToken('absent', 'a1'), await zoneCenter(page, 'attending'))
  await sleep(400)
  const back = await readToken(zoneToken('attending', 'a1'))
  check('참석 복귀: ! 경고 즉시 사라짐',
    back.warn === null && (await page.locator('.token-warn').count()) === 0, JSON.stringify(back))
  check('참석 복귀: 도착 순서 숫자 복원', /^\d+$/.test(back.badge || ''), JSON.stringify(back))
  check('참석 복귀: 불참 기록 안내 사라짐',
    (await page.locator('.record-warn').count()) === 0)

  // 4) 작전판에 배치하면 에너지 게이지 복원 (1Q 출전 → 3칸)
  await dragTo(page, zoneToken('attending', 'a1'), await pitchPoint(page, 40, 60))
  await sleep(400)
  const onPitch = await readToken(pitchToken('a1'))
  check('다시 배치: 게이지 복원 · ! 없음',
    onPitch.energy === '3' && onPitch.energyCells === 1 && onPitch.warn === null, JSON.stringify(onPitch))
  check('불참 경고: 페이지 에러 없음', state.pageErrors.length === 0, state.pageErrors.join(' | '))
  await context.close()
}

// 비슷한 시맨틱 실수 점검: 12명 배치 · GK(0Q) 득점 · 한쪽만 0.5 교체
async function featureSemanticEdges(browser) {
  console.log('\n== 시맨틱 경계 상황 ==')
  const twelve = Array.from({ length: 12 }, (_, i) => ({
    id: `t${i}`,
    name: `선수${i + 1}`,
    group: 'attending',
    pos: { x: 12 + (i % 4) * 25, y: 60 + Math.floor(i / 4) * 12 },
  }))
  // 대기 선수 1명 (참석 명단이 비지 않게)
  twelve.push({ id: 'spare', name: '대기선수', group: 'attending', pos: null })
  const { context, page, state } = await makePage(browser, {
    viewport: { width: 1280, height: 900 },
    seed: twelve,
  })
  const counter = await page.evaluate(() => {
    const el = document.querySelector('.field-counter')
    return { text: el.innerText.replace(/\s+/g, ' ').trim(), over: el.classList.contains('count-over') }
  })
  check('12명 배치: 카운터가 12/11 초과 표시', counter.text.includes('12') && counter.over, JSON.stringify(counter))
  check('12명 배치: 작전판 말 12개 렌더', (await page.locator('.pitch .token').count()) === 12)
  check('12명 배치: 페이지 에러 없음', state.pageErrors.length === 0, state.pageErrors.join(' | '))

  // GK 자리(0Q 출전) 선수가 골을 넣은 경우 → 점수·기록 일관
  const gkEntry = state.store.matches.get(todayKey())
  const gkMatch = gkEntry.match
  gkMatch.quarters[0].positions.t0 = { x: 50, y: 96 } // 골문 앞 = GK 자리(출전 0)
  gkMatch.quarters[0].stats = { t0: { g: 1, a: 0 } }
  gkEntry.version += 1
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.pitch .token')
  await sleep(900)
  const gk = await page.evaluate(() => {
    const row = [...document.querySelectorAll('.record-table.players tbody tr')]
      .find((tr) => tr.textContent.includes('선수1'))
    const goals = row?.querySelectorAll('td')[1]?.querySelector('strong')?.textContent?.trim()
    return {
      play: row?.querySelector('.play-btn')?.innerText?.trim() || row?.querySelector('.play-static')?.innerText?.trim(),
      goals,
      gkChip: Boolean(row?.querySelector('.chip-gk')),
      chip: document.querySelector('.quarter-chip').innerText.replace(/\s+/g, ' ').trim(),
    }
  })
  check('GK(0Q) 득점: 출전 0 · 골 1 · 점수에 반영',
    gk.play === '0Q' && gk.goals === '1' && gk.gkChip && gk.chip.includes('1:0'), JSON.stringify(gk))
  check('GK 득점: 페이지 에러 없음', state.pageErrors.length === 0, state.pageErrors.join(' | '))
  await context.close()
}


// ==========================================================================
// 교체 페어(한 자리에 2명) — 붙이기/떼기(더블탭·롱프레스)/이동/인원수/0.5Q
// ==========================================================================
function pairSeed() {
  const singles = [
    ['i1', '선수하나', 10, 62],
    ['i2', '선수둘', 30, 62],
    ['i3', '선수셋', 70, 62],
    ['i4', '선수넷', 90, 62],
    ['i5', '선수다섯', 15, 75],
    ['i6', '선수여섯', 35, 75],
    ['i7', '선수일곱', 65, 75],
    ['i8', '선수여덟', 85, 75],
    ['i9', '선수아홉', 50, 55],
  ].map(([id, name, x, y]) => ({ id, name, group: 'attending', guest: false, pos: { x, y } }))
  return [
    ...singles,
    { id: 'base', name: '효균', group: 'attending', guest: false, pos: { x: 50, y: 78 } },
    { id: 'sub', name: '상민', group: 'attending', guest: false, pos: null },
    { id: 'sub2', name: '창현', group: 'attending', guest: false, pos: null },
    { id: 'taker', name: '대두', group: 'attending', guest: false, pos: { x: 25, y: 90 } },
  ]
}

const fieldCounterText = async (page) =>
  (await page.locator('.field-counter').innerText()).replace(/\s+/g, ' ').trim()

async function pairInfo(page) {
  return page.evaluate(() => {
    const el = document.querySelector('.pitch [data-pair="true"]')
    if (!el) return null
    const names = [...el.querySelectorAll('.token-name')].map((n) => {
      const r = n.getBoundingClientRect()
      return { text: n.textContent.trim(), clipped: n.scrollWidth > n.clientWidth + 1, w: Math.round(r.width) }
    })
    const tok = el.getBoundingClientRect()
    const pitch = document.querySelector('.pitch').getBoundingClientRect()
    return {
      id: el.getAttribute('data-player-id'),
      sub: el.getAttribute('data-pair-sub'),
      names,
      count: document.querySelectorAll('.pitch [data-pair="true"]').length,
      energyBase: el.getAttribute('data-pair-energy-base'),
      energySub: el.getAttribute('data-pair-energy-sub'),
      cells: [...el.querySelectorAll('.pair-gauges .energy')].map((gauge) =>
        [...gauge.querySelectorAll('.energy-cell')].map((cell) => {
          const cw = cell.getBoundingClientRect().width
          const bw = cell.querySelector('b').getBoundingClientRect().width
          return cw ? Math.round((bw / cw) * 100) : 0
        }),
      ),
      insidePitch: tok.left >= pitch.left - 1 && tok.right <= pitch.right + 1 && tok.top >= pitch.top - 1,
      width: Math.round(tok.width),
      label: el.getAttribute('aria-label'),
    }
  })
}

async function playCell(page, name) {
  return page.evaluate((nm) => {
    const row = [...document.querySelectorAll('.record-table.players tbody tr')].find((tr) =>
      tr.textContent.includes(nm),
    )
    if (!row) return null
    const cell = row.querySelector('.play-btn, .play-static')
    return cell ? cell.innerText.replace(/\s+/g, '') : null
  }, name)
}

async function storedPairs(page, state) {
  const date = todayKey()
  const entry = state.store.matches.get(date)
  return entry?.match?.quarters?.map((q) => q.pairs || []) || []
}

async function dragPairTo(page, pairSelector, target) {
  await dragTo(page, pairSelector, target, { verticalFirst: 24 })
}

async function featurePairTests(browser) {
  console.log('\n== 교체 페어(붙이기·떼기·이동·인원수) ==')
  for (const [label, viewport] of [
    ['PC 1440', { width: 1440, height: 900 }],
    ['모바일 390', { width: 390, height: 844 }],
  ]) {
    const touch = viewport.width < 500
    const { context, page, state } = await makePage(browser, {
      viewport,
      seed: pairSeed(),
      hasTouch: touch,
    })

    const before = await fieldCounterText(page)
    const baseC = await center(page, pitchToken('base'))
    await dragTo(page, zoneToken('attending', 'sub'), baseC)
    await sleep(500)

    const pair = await pairInfo(page)
    const after = await fieldCounterText(page)
    const toast = await toastText(page)
    check(`${label}: 벤치 말을 필드 말 위에 포갠다 → 교체 페어 말 1개`,
      pair && pair.count === 1 && pair.id === 'base' && pair.sub === 'sub',
      JSON.stringify(pair))
    check(`${label}: 페어 말에 두 이름이 다 보인다 (효균·상민, 잘림 없음)`,
      pair && pair.names.map((n) => n.text).join('/') === '효균/상민' && pair.names.every((n) => !n.clipped),
      JSON.stringify(pair && pair.names))
    check(`${label}: 페어 말이 작전판 안에 들어온다`, pair && pair.insidePitch, String(pair && pair.width))
    check(`${label}: 붙이기 토스트`, /교체 페어/.test(toast), toast)
    check(`${label}: 필드 자리 수는 1자리 (12명이어도 11/11, 초과 아님)`,
      /11\s*\/\s*11/.test(after) && !(await page.locator('.field-counter.count-over').count()),
      `before=${before} after=${after}`)
    check(`${label}: 두 선수 모두 0.5Q 에너지 3.5칸`,
      pair && pair.energyBase === '3.5' && pair.energySub === '3.5' &&
        JSON.stringify(pair.cells[0]) === JSON.stringify([100, 100, 100, 50]) &&
        JSON.stringify(pair.cells[1]) === JSON.stringify([100, 100, 100, 50]),
      JSON.stringify(pair && { e: [pair.energyBase, pair.energySub], c: pair.cells }))
    check(`${label}: 참석 명단에서 두 명 다 빠진다`,
      (await page.locator(zoneToken('attending', 'sub')).count()) === 0 &&
        (await page.locator(zoneToken('attending', 'base')).count()) === 0)
    const playBase = await playCell(page, '효균')
    const playSub = await playCell(page, '상민')
    check(`${label}: 기록 표 출전 0.5Q (두 선수)`,
      playBase === '0.5Q' && playSub === '0.5Q', `${playBase} / ${playSub}`)
    await settleSync(page)
    check(`${label}: 서버 저장(pairs) · 두 선수 좌표가 같은 자리`,
      JSON.stringify(await storedPairs(page, state)) === JSON.stringify([[['base', 'sub']], [], [], []]),
      JSON.stringify(await storedPairs(page, state)))
    const stored = state.store.matches.get(todayKey()).match.quarters[0]
    check(`${label}: 저장된 좌표 일치`,
      JSON.stringify(stored.positions.base) === JSON.stringify(stored.positions.sub),
      JSON.stringify([stored.positions.base, stored.positions.sub]))

    fs.mkdirSync(DOWNLOAD_DIR, { recursive: true })
    await page.locator('.pitch').screenshot({
      path: `${DOWNLOAD_DIR}/tboard-pair-${viewport.width}.png`,
    })
    await page.screenshot({
      path: `${DOWNLOAD_DIR}/tboard-pair-full-${viewport.width}.png`,
      fullPage: false,
    })

    // 새로고침 뒤에도 유지(다른 기기와 같은 서버 상태)
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForSelector('.pitch [data-pair="true"]', { timeout: 8000 })
    await sleep(500)
    const afterReload = await pairInfo(page)
    check(`${label}: 새로고침 뒤에도 교체 페어 유지`,
      afterReload && afterReload.count === 1 && afterReload.names.map((n) => n.text).join('/') === '효균/상민',
      JSON.stringify(afterReload))

    // 3명째는 받지 않는다
    const pairC = await center(page, '.pitch [data-pair="true"]')
    await dragTo(page, zoneToken('attending', 'sub2'), pairC)
    await sleep(450)
    check(`${label}: 3명째 거부 + 안내 토스트`,
      (await page.locator('.pitch [data-pair="true"]').count()) === 1 && /2명/.test(await toastText(page)),
      await toastText(page))
    check(`${label}: 3명째는 벤치에 그대로`, (await page.locator(zoneToken('attending', 'sub2')).count()) === 1)

    // 짧은 드래그 = 페어 통째로 이동
    await dragPairTo(page, '.pitch [data-pair="true"]', await pitchPoint(page, 30, 55))
    await sleep(450)
    await settleSync(page)
    const moved = state.store.matches.get(todayKey()).match.quarters[0]
    check(`${label}: 페어 통째로 이동 (두 선수 좌표 동일·한 자리)`,
      JSON.stringify(moved.pairs) === JSON.stringify([['base', 'sub']]) &&
        JSON.stringify(moved.positions.base) === JSON.stringify(moved.positions.sub) &&
        Math.abs(moved.positions.base.x - 30) < 6,
      JSON.stringify([moved.positions.base, moved.positions.sub]))
    check(`${label}: 이동 뒤에도 11/11 자리`, /11\s*\/\s*11/.test(await fieldCounterText(page)))

    // 더블탭 → 교체 선수(sub)만 벤치로, 기준 선수는 1Q
    const pc = await center(page, '.pitch [data-pair="true"]')
    if (touch) {
      await page.touchscreen.tap(pc.x, pc.y)
      await page.touchscreen.tap(pc.x, pc.y)
    } else {
      await page.mouse.dblclick(pc.x, pc.y)
    }
    await sleep(600)
    check(`${label}: 더블탭 → 페어 해제`,
      (await page.locator('.pitch [data-pair="true"]').count()) === 0 &&
        (await page.locator(zoneToken('attending', 'sub')).count()) === 1,
      await toastText(page))
    check(`${label}: 더블탭 뒤 기준 선수 1Q · 남은 선수 0Q`,
      (await playCell(page, '효균')) === '1Q' && (await playCell(page, '상민')) === '0Q',
      `${await playCell(page, '효균')} / ${await playCell(page, '상민')}`)
    // 교체 선수가 벤치로 나가면 자리 수는 11 그대로(선수만 11명)
    check(`${label}: 더블탭 뒤 자리 수 11/11`, /11\s*\/\s*11/.test(await fieldCounterText(page)),
      await fieldCounterText(page))

    // 다시 붙이고, 롱프레스 → 분리 선택창에서 기준 선수를 벤치로
    await dragTo(page, zoneToken('attending', 'sub'), await center(page, pitchToken('base')))
    await sleep(450)
    check(`${label}: 다시 붙이기`, (await page.locator('.pitch [data-pair="true"]').count()) === 1)
    const qc = await center(page, '.pitch [data-pair="true"]')
    await page.mouse.move(qc.x, qc.y)
    await page.mouse.down()
    await sleep(650)
    const menuOpen = await page.locator('.pair-menu').count()
    check(`${label}: 롱프레스 → 분리 선택창`, menuOpen === 1, String(menuOpen))
    const menuButtons = await page.locator('.pair-menu button').allInnerTexts()
    check(`${label}: 선택창에 두 선수 이름`,
      menuButtons.length === 2 && menuButtons.join('|').includes('효균') && menuButtons.join('|').includes('상민'),
      JSON.stringify(menuButtons))
    await page.locator('.pair-menu button[data-detach="base"]').click()
    await sleep(120)
    await page.mouse.up()
    await sleep(500)
    check(`${label}: 롱프레스로 고른 선수(효균)만 벤치로`,
      (await page.locator(zoneToken('attending', 'base')).count()) === 1 &&
        (await page.locator('.pitch [data-pair="true"]').count()) === 0 &&
        (await page.locator(pitchToken('sub')).count()) === 1,
      JSON.stringify({ pairs: await page.locator('.pitch [data-pair="true"]').count() }))
    check(`${label}: 남은 선수는 그 자리에 1Q`,
      (await playCell(page, '상민')) === '1Q', String(await playCell(page, '상민')))
    check(`${label}: 페이지 에러 없음`, state.pageErrors.length === 0, state.pageErrors.join(' | '))

    fs.mkdirSync(DOWNLOAD_DIR, { recursive: true })
    await page.locator('.pitch').screenshot({
      path: `${DOWNLOAD_DIR}/tboard-pair-detached-${viewport.width}.png`,
    })
    await context.close()
  }
}

// 1~4쿼터 모두 교체 페어 + 결과 이미지(4개 미니 작전판) 확인
async function featurePairAllQuarters(browser) {
  console.log('\n== 교체 페어 1~4쿼터 + 결과 이미지 ==')
  const date = todayKey()
  const singles = [
    ['i1', '선수하나', 10, 62], ['i2', '선수둘', 30, 62], ['i3', '선수셋', 70, 62],
    ['i4', '선수넷', 90, 62], ['i5', '선수다섯', 15, 75], ['i6', '선수여섯', 35, 90],
    ['i7', '선수일곱', 65, 90], ['i8', '선수여덟', 85, 75],
  ]
  const pairPos = { x: 50, y: 75 }
  const mkQuarter = (extra = {}) => {
    const positions = {}
    for (const [id, , x, y] of singles) positions[id] = { x, y }
    positions.base = { ...pairPos }
    positions.sub = { ...pairPos }
    return { positions, opponentScore: 0, stats: {}, playOverride: {}, pairs: [['base', 'sub']], ...extra }
  }
  const crafted = {
    date,
    opponent: '페어FC',
    attendance: {
      i1: 1, i2: 2, i3: 3, i4: 4, i5: 5, i6: 6, i7: 7, i8: 8, base: 9, sub: 10,
    },
    quarters: [mkQuarter(), mkQuarter(), mkQuarter(), mkQuarter()],
  }
  const seed = [
    ...singles.map(([id, name, x, y]) => ({ id, name, group: 'attending', guest: false, pos: { x, y } })),
    { id: 'base', name: '효균', group: 'attending', guest: false, pos: { ...pairPos } },
    { id: 'sub', name: '상민', group: 'attending', guest: false, pos: { ...pairPos } },
    // 벤치에도 한 명 (참석 영역이 비지 않게)
    { id: 'waiting', name: '대기선수', group: 'attending', guest: false, pos: null },
  ]
  const { context, page, state } = await makePage(browser, { viewport: { width: 1440, height: 900 }, seed })
  const entry = state.store.matches.get(date)
  entry.match = crafted
  entry.version += 1
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.pitch [data-pair="true"]')
  await sleep(700)

  for (let q = 0; q < 4; q += 1) {
    if (q > 0) {
      await page.locator('.quarter-chip').nth(q).click()
      await sleep(500)
    }
    const info = await pairInfo(page)
    const counter = await fieldCounterText(page)
    // 기록 표 '출전'은 경기 합계, 그 쿼터 값은 버튼 title 에 있다
    const titles = await page.evaluate(() =>
      [...document.querySelectorAll('.record-table.players tbody tr')]
        .filter((tr) => /효균|상민/.test(tr.textContent))
        .map((tr) => tr.querySelector('.play-btn')?.getAttribute('title') || ''),
    )
    check(`${q + 1}Q: 교체 페어 말 + 두 이름`,
      info && info.count === 1 && info.names.map((n) => n.text).join('/') === '효균/상민' &&
        info.names.every((n) => !n.clipped),
      JSON.stringify(info && info.names))
    check(`${q + 1}Q: 8자리 + 페어 1자리 = 9/11 (초과 아님)`,
      /9\s*\/\s*11/.test(counter), counter)
    check(`${q + 1}Q: 그 쿼터 출전 0.5Q (두 선수)`,
      titles.length === 2 && titles.every((t) => t.includes(`${q + 1}Q 출전 0.5`)),
      JSON.stringify(titles))
    // 게이지는 경기 합계 기준(4 - 2Q = 2칸). 페어 한 쿼터당 0.5칸씩 소모된다.
    check(`${q + 1}Q: 에너지 2칸 (4 - 합계 2Q)`,
      info && info.energyBase === '2' && info.energySub === '2',
      JSON.stringify(info && [info.energyBase, info.energySub]))
  }
  // 4쿼터 × 0.5 = 2Q (시즌 통계·합계 일관)
  check('4쿼터 합계: 두 선수 출전 2Q',
    (await page.evaluate(() => {
      const rows = [...document.querySelectorAll('.record-table.players tbody tr')]
      return rows.filter((tr) => /효균|상민/.test(tr.textContent)).map((tr) =>
        tr.querySelector('.play-btn, .play-static')?.innerText.replace(/\s+/g, ''),
      )
    })).every((v) => v === '2Q'))

  // 결과 이미지: 4개 미니 작전판 모두에 페어(청록 반쪽)가 그려지는지 픽셀로 확인
  await page.locator('.actions .action-btn[aria-label="더보기"]').click()
  await page.getByTestId('menu-share-board').click()
  await page.waitForSelector('.share-preview img', { timeout: 10000 })
  await sleep(900)
  const teal = await page.evaluate(async () => {
    const img = document.querySelector('.share-preview img')
    const im = new Image()
    im.src = img.src
    await im.decode()
    const c = document.createElement('canvas')
    c.width = im.naturalWidth
    c.height = im.naturalHeight
    const ctx = c.getContext('2d')
    ctx.drawImage(im, 0, 0)
    const gap = 24
    const cellW = (c.width - gap * 3) / 2
    const pitchH = Math.round(cellW * 0.79)
    const cellH = pitchH + 52
    // 페어 말 중심: 미니 작전판 좌표계와 같다 (x=50%, y=75 → 화면 50%)
    const relX = cellW * 0.5
    const relY = pitchH * 0.5
    const counts = []
    for (let i = 0; i < 4; i += 1) {
      const ox = gap + (i % 2) * (cellW + gap)
      const oy = 170 + Math.floor(i / 2) * (cellH + gap) + 48
      const cx = Math.round(ox + relX)
      const cy = Math.round(oy + relY)
      const data = ctx.getImageData(cx - 34, cy - 34, 68, 68).data
      let n = 0
      for (let k = 0; k < data.length; k += 4) {
        const r = data[k]
        const g = data[k + 1]
        const b = data[k + 2]
        // 청록(교체 선수 반쪽): 초록 잔디(b≈63)와 구분된다
        if (r < 110 && g > 95 && b > 88 && b + 25 >= g) n += 1
      }
      counts.push(n)
    }
    return counts
  })
  check('결과 이미지: 4개 미니 작전판 모두 교체 페어(청록 반쪽) 그려짐',
    teal.length === 4 && teal.every((n) => n > 120), JSON.stringify(teal))

  const dl = page.waitForEvent('download', { timeout: 10000 })
  await page.getByRole('button', { name: '결과 이미지 저장' }).click()
  const download = await dl
  const path = await download.path()
  const size = path ? fs.statSync(path).size : 0
  fs.mkdirSync(DOWNLOAD_DIR, { recursive: true })
  if (path) fs.copyFileSync(path, `${DOWNLOAD_DIR}/tboard-pair-share-allquarters.png`)
  check('결과 이미지: 4쿼터 페어 포함 PNG 다운로드', size > 20000, `${size} bytes`)
  check('교체 페어 1~4쿼터: 페이지 에러 없음', state.pageErrors.length === 0, state.pageErrors.join(' | '))
  await context.close()
}

// ===========================================================================
// 시즌 CSV 도착순서 통계 (2026-12-14 사용자 요청: "csv에 도착순서 관련내용 추가 개발해")
// 골/어시뿐 아니라 도착 순서로도 연말 시상을 뽑을 수 있게, 저장된 attendance 번호를
//   · 시즌 통계 표: '도착' 열(평균 도착순서 · 1등 도착 횟수)
//   · CSV: '평균 도착순서'(소수 1자리, 없으면 -) · '1등 도착' 열, 경기별 표에는 그 경기 1등 도착 선수
// 로 집계한다. 저장 구조는 그대로(이미 있는 번호만 집계)다.
async function seasonArrivalTests(browser) {
  console.log('\n== 시즌 CSV 도착순서 통계 ==')
  const past1 = {
    date: '2026-01-04',
    opponent: '과거상대',
    attendance: { a1: 1, a2: 2 },
    quarters: [
      { positions: { a1: { x: 50, y: 70 } }, opponentScore: 1, stats: { a1: { g: 2, a: 1 } }, playOverride: {}, pairs: [] },
      emptyQuarter(), emptyQuarter(), emptyQuarter(),
    ],
  }
  const past2 = {
    date: '2026-01-11',
    opponent: '과거상대2',
    attendance: { a2: 1, g2: 2, a1: 3 },
    quarters: [
      { positions: { a2: { x: 40, y: 70 } }, opponentScore: 1, stats: { a2: { g: 1, a: 0 } }, playOverride: {}, pairs: [] },
      emptyQuarter(), emptyQuarter(), emptyQuarter(),
    ],
  }
  const { context, page, state } = await makePage(browser, {
    viewport: { width: 1280, height: 900 },
    seed: seedPlayers(),
    extraMatches: [past1, past2],
  })

  await page.getByRole('button', { name: '더보기' }).click()
  await page.getByRole('menuitem', { name: /시즌 통계/ }).click()
  await page.waitForSelector('.stats-modal .record-table.season', { timeout: 10000 })

  const head = await page.$$eval('.stats-modal .record-table.season thead th', (els) =>
    els.map((e) => e.textContent.trim()))
  check('시즌 통계 표에 도착 열', JSON.stringify(head) === JSON.stringify(['이름', '출석', '출전', '골', '어시', '도착']), head.join(','))

  const arrCell = async (name) =>
    page.locator('.stats-modal .record-table.season tbody tr', { hasText: name }).locator('.arr-cell')
  const a1Cell = (await (await arrCell('가선수')).innerText()).replace(/\s+/g, ' ').trim()
  const a2Cell = (await (await arrCell('나선수')).innerText()).replace(/\s+/g, ' ').trim()
  // 가선수 도착순서 1(오늘)·1(1/4)·3(1/11) → 평균 1.7, 1등 2회
  check('도착 열: 평균 도착순서 1자리', a1Cell.includes('1.7'), a1Cell)
  check('도착 열: 1등 도착 횟수', a1Cell.includes('1등 2'), a1Cell)
  // 나선수 2·2·1 → 평균 1.7, 1등 1회
  check('도착 열: 다른 선수도 각자 집계', a2Cell.includes('1.7') && a2Cell.includes('1등 1'), a2Cell)

  // CSV: 헤더·선수 행·경기별 1등 도착
  const csvPromise = page.waitForEvent('download', { timeout: 10000 }).catch(() => null)
  await page.getByRole('button', { name: 'CSV 내보내기' }).click()
  const csvDl = await csvPromise
  let csvText = ''
  if (csvDl) {
    const file = `/tmp/tboard-arrival-${Date.now()}.csv`
    await csvDl.saveAs(file)
    csvText = fs.readFileSync(file).toString('utf8')
  }
  const lines = csvText.replace(/^\uFEFF/, '').split('\r\n')
  check('CSV 헤더: 평균 도착순서·1등 도착',
    lines[1] === '이름,용병,출석,출전(Q),골,어시,평균 도착순서,1등 도착', lines[1])
  check('CSV 선수 행: 평균 도착순서·1등 도착 값',
    lines.includes('가선수,,3,1,2,1,1.7,2'), lines.slice(2, 6).join(' | '))
  check('CSV 선수 행: 두 번째 선수',
    lines.includes('나선수,,3,1,1,0,1.7,1'), lines.slice(2, 6).join(' | '))
  check('CSV 경기별 표: 1등 도착 열',
    lines.includes('날짜,상대팀,우리,상대,결과,출석,1등 도착'), lines.join(' | ').slice(0, 200))
  check('CSV 경기별 1등 도착 선수 (1/4)',
    lines.includes('2026-01-04,과거상대,2,1,승,2,가선수'), lines.join(' | '))
  check('CSV 경기별 1등 도착 선수 (1/11)',
    lines.includes('2026-01-11,과거상대2,1,1,무,3,나선수'), lines.join(' | '))

  // 레이아웃: 도착 열이 붙어도 1280·960·390 에서 모달 밖으로 넘치지 않는다
  for (const width of [1280, 960, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
    await sleep(350)
    const box = await page.evaluate(() => {
      const modal = document.querySelector('.stats-modal')
      const table = document.querySelector('.stats-modal .record-table.season')
      const cells = [...table.querySelectorAll('thead th')].map((c) => c.getBoundingClientRect())
      return {
        modalW: modal.clientWidth,
        modalRight: modal.getBoundingClientRect().right,
        tableW: table.scrollWidth,
        lastRight: Math.max(...cells.map((c) => c.right)),
        docW: document.documentElement.scrollWidth,
        vw: window.innerWidth,
      }
    })
    check(`${width}px: 시즌 통계 도착 열 넘침 없음`,
      box.tableW <= box.modalW + 1 && box.lastRight <= box.modalRight + 1 && box.docW <= box.vw + 1,
      JSON.stringify(box))
    if (process.env.SHOT) {
      await page.screenshot({ path: `${DOWNLOAD_DIR}/tboard-season-arrival-${width}.png` })
    }
  }

  check('도착순서 통계: 페이지 에러 없음', state.pageErrors.length === 0, state.pageErrors.join(' | '))
  await context.close()
}

// #38: 벤치(참석/불참)에서 골 박스로 바로 드롭하면 그 선수가 골키퍼(GK·보라·0Q)가 된다
// - 골 박스에 이미 선수가 있어도, 드롭한 선수가 골키퍼를 넘겨받는다
// - 골 박스 안에서는 교체 페어로 붙지 않는다(골 박스 = 골키퍼 의도)
// - 골 박스 영역 표시(은은한 보라 음영 + GK 라벨)는 평소에도 보이고 드래그 중 더 진해진다
async function featureGkBenchDrop(browser) {
  console.log('\n== #38 벤치→골 박스(GK) 드롭 ==')
  const seed = [
    { id: 'old', name: '기존키퍼', group: 'attending', pos: { x: 50, y: 96 } },
    { id: 'a1', name: '가선수', group: 'attending', pos: null },
    { id: 'a2', name: '나선수', group: 'attending', pos: null },
    { id: 'abs1', name: '불참가', group: 'absent', pos: null },
  ]
  const { context, page, state } = await makePage(browser, {
    viewport: { width: 1280, height: 900 },
    seed,
  })
  const row = (name) => page.locator('.record-table.players tbody tr', { hasText: name })
  const playOf = async (name) => (await row(name).locator('.play-btn').innerText()).trim()
  const gkOf = async (id) => page.locator(`.pitch [data-player-id="${id}"]`).getAttribute('data-gk')

  // 골 박스 영역 표시: 은은한 보라 음영 + GK 라벨
  const zoneInfo = await page.evaluate(() => {
    const g = document.querySelector('.pitch svg [data-gk-zone="true"]')
    const fill = g && g.querySelector('.gk-zone-fill')
    const label = g && g.querySelector('.gk-zone-label')
    return {
      has: Boolean(g),
      fill: fill ? getComputedStyle(fill).fill : '',
      label: label ? label.textContent.trim() : '',
    }
  })
  check('#38 골 박스 영역 표시(음영+GK 라벨)가 그려짐',
    zoneInfo.has && zoneInfo.label === 'GK' && /rgba?\(168, 85, 247/.test(zoneInfo.fill),
    JSON.stringify(zoneInfo))

  // 드래그 중에는 영역이 조금 더 진해진다
  const from = await center(page, zoneToken('attending', 'a1'))
  const spot = await pitchPoint(page, 50, 70)
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(from.x, from.y + 40, { steps: 6 })
  await sleep(80)
  await page.mouse.move(spot.x, spot.y, { steps: 10 })
  await sleep(200)
  const highlight = await page.evaluate(() => {
    const g = document.querySelector('[data-gk-zone="true"]')
    return { cls: g.className.baseVal, fill: getComputedStyle(g.querySelector('.gk-zone-fill')).fill }
  })
  // 참석 영역 위에게 놓아 드래그만 취소한다(작전판에 올리지 않는다)
  const benchSpot = await zoneCenter(page, 'attending')
  await page.mouse.move(benchSpot.x, benchSpot.y, { steps: 10 })
  await sleep(100)
  await page.mouse.up()
  await sleep(400)
  check('#38 말을 끌고 있을 때 골 박스 표시가 더 진해짐', /is-highlight/.test(highlight.cls), JSON.stringify(highlight))

  // 1) 참석 명단에서 골 박스 왼쪽으로 바로 드롭 — 기존 골키퍼(old)가 있어도 방금 놓은 선수가 GK
  await dragTo(page, zoneToken('attending', 'a1'), await pitchPoint(page, 44, 93))
  check('#38 참석→골 박스: 방금 놓은 선수가 GK(보라) 표시',
    (await gkOf('a1')) === 'true' &&
      (await page.locator('.pitch [data-player-id="a1"]').evaluate((el) => el.classList.contains('token-gk'))),
    JSON.stringify({ a1: await gkOf('a1') }))
  check('#38 참석→골 박스: GK 안내 토스트', /GK 자리/.test(await toastText(page)), await toastText(page))
  check('#38 참석→골 박스: 출전 0Q', (await playOf('가선수')) === '0Q', await playOf('가선수'))
  // 원래 골키퍼는 다시 1Q 로 돌아간다 (이전에는 그 선수가 계속 GK 로 남았다)
  check('#38 이전 골키퍼는 1Q 로 돌아가고 GK 색이 빠짐',
    (await playOf('기존키퍼')) === '1Q' && (await gkOf('old')) === null,
    JSON.stringify({ play: await playOf('기존키퍼'), gk: await gkOf('old') }))

  // 2) 불참 명단에서 바로 드롭해도 참석 + GK
  await dragTo(page, zoneToken('absent', 'abs1'), await pitchPoint(page, 58, 93))
  check('#38 불참→골 박스: 참석으로 바뀌며 GK 표시 · 출전 0Q',
    (await gkOf('abs1')) === 'true' && (await playOf('불참가')) === '0Q',
    JSON.stringify({ gk: await gkOf('abs1'), play: await playOf('불참가') }))
  check('#38 불참→골 박스: 이전 GK(a1)는 1Q', (await playOf('가선수')) === '1Q', await playOf('가선수'))

  // 3) 지금 골키퍼와 같은 자리에 다시 드롭 — 교체 페어가 아니라 골키퍼 교체
  await dragTo(page, zoneToken('attending', 'a2'), await pitchPoint(page, 58, 93))
  const pairCount = await page.locator('.pitch [data-pair="true"]').count()
  check('#38 골 박스 안에서는 교체 페어로 붙지 않는다', pairCount === 0, String(pairCount))
  check('#38 골 박스에 겹쳐 놓으면 새로 놓은 선수가 GK',
    (await gkOf('a2')) === 'true' && (await playOf('나선수')) === '0Q',
    JSON.stringify({ gk: await gkOf('a2'), play: await playOf('나선수') }))

  // 4) 골키퍼를 골 박스 밖으로 끌어내면 GK 자격이 풀린다
  //    (같은 자리에 겹쳐 있는 비GK 말을 먼저 따로 보낸다)
  await dragTo(page, pitchToken('abs1'), await pitchPoint(page, 20, 70))
  await dragTo(page, pitchToken('a2'), await pitchPoint(page, 25, 62))
  check('#38 골 박스 밖으로 옮기면 GK 표시 해제 · 출전 1Q',
    (await gkOf('a2')) === null && (await playOf('나선수')) === '1Q',
    JSON.stringify({ gk: await gkOf('a2'), play: await playOf('나선수') }))

  // 5) 새로고침해도 골키퍼 지정이 서버·화면에 남는다 (필드의 선수를 골 박스로 놓고 확인)
  await dragTo(page, pitchToken('a1'), await pitchPoint(page, 50, 92))
  const beforeReload = await gkOf('a1')
  await page.reload({ waitUntil: 'networkidle' })
  await page.waitForSelector('.pitch .token', { timeout: 10000 })
  await sleep(600)
  check('#38 새로고침 뒤에도 GK 보라 표시 유지',
    beforeReload === 'true' && (await gkOf('a1')) === 'true',
    JSON.stringify({ before: beforeReload, after: await gkOf('a1') }))

  check('#38 페이지 에러 없음', state.pageErrors.length === 0, state.pageErrors.join(' | '))
  if (process.env.SHOT) {
    await page.locator('.pitch').screenshot({ path: `${DOWNLOAD_DIR}/tboard-gk-zone.png` })
  }
  await context.close()
}


// ---------------------------------------------------------------------------
// 풋살 모드: [풋살] 전환 · 3팀 랜덤 배정 · 드래그 이동 · 6쿼터 스코어/골·어시 · 전적 · 이미지 저장
// ---------------------------------------------------------------------------
async function futsalTests(browser) {
  console.log('\n== 풋살 모드 (3팀 배정 · 6쿼터 · 전적) ==')
  const { context, page, state } = await makePage(browser, {
    viewport: { width: 1280, height: 900 },
    seed: seedPlayers(3), // 참석 9명
  })

  const futsalChip = page.locator('[data-testid="futsal-mode"]')
  check('상단 쿼터 줄에 [풋살] 버튼', await futsalChip.isVisible())
  const chipRow = await page.evaluate(() => {
    const chips = [...document.querySelectorAll('.quarter-chips .quarter-chip')]
    const f = document.querySelector('[data-testid="futsal-mode"]')
    return { count: chips.length, lastIsFutsal: chips[chips.length - 1] === f }
  })
  check('1~4Q 버튼 옆(마지막)에 [풋살]', chipRow.count === 5 && chipRow.lastIsFutsal, JSON.stringify(chipRow))

  // 11:11 작전판에 먼저 배치해 두고, 풋살 다녀와도 그대로인지 본다
  await dragTo(page, zoneToken('attending', 'a1'), await pitchPoint(page, 40, 60))
  check('준비: 11:11 작전판에 a1 배치', await exists(page, pitchToken('a1')))

  await futsalChip.click()
  await page.waitForSelector('[data-testid="futsal-board"]')
  check('풋살 화면 열림 (작전판 대신)', (await exists(page, '[data-testid="futsal-board"]')) && !(await exists(page, '.pitch-frame')))
  const zones = await page.$$eval('[data-futsal-zone]', (els) => els.map((e) => e.getAttribute('data-futsal-zone')))
  check('A/B/C 세 팀 영역', JSON.stringify(zones) === JSON.stringify(['A', 'B', 'C']), zones.join(','))

  // 랜덤 3팀 배정
  await page.locator('[data-testid="futsal-random"]').click()
  await sleep(600)
  const counts = async () =>
    page.$$eval('[data-futsal-zone]', (els) =>
      els.map((e) => [e.getAttribute('data-futsal-zone'), e.querySelectorAll('.token').length]))
  const c1 = await counts()
  check('랜덤 배정: 9명 → 3/3/3', JSON.stringify(c1.map((x) => x[1])) === JSON.stringify([3, 3, 3]), JSON.stringify(c1))
  const assignedIds = await page.$$eval('[data-futsal-zone] .token', (els) => els.map((e) => e.getAttribute('data-player-id')))
  check('랜덤 배정: 중복·누락 없음', new Set(assignedIds).size === 9 && assignedIds.length === 9, assignedIds.join(','))
  await settleSync(page)
  const teamPatch = [...state.patches].reverse().find((p) => p.patch?.futsal)
  check('팀 배정이 서버로 저장(PATCH futsal)', Boolean(teamPatch?.patch?.futsal?.teams), JSON.stringify(teamPatch?.patch?.futsal?.teams || {}))

  // 드래그: 불참 → 팀 (참석 전환)
  await dragTo(page, zoneToken('absent', 'abs1'), await center(page, '[data-futsal-zone="A"]'))
  const abs1InA = await page.$$eval('[data-futsal-zone="A"] .token', (els) => els.map((e) => e.getAttribute('data-player-id')))
  check('불참 선수를 A팀으로 끌어 놓으면 참석 + A팀', abs1InA.includes('abs1'))
  check('불참 명단에서는 빠짐', !(await exists(page, zoneToken('absent', 'abs1'))))

  // 드래그: A → B (팀 사이 이동)
  const before = await counts()
  await dragTo(page, '[data-futsal-zone="A"] [data-player-id="abs1"]', await center(page, '[data-futsal-zone="B"]'))
  const after = await counts()
  const aAfter = after.find((x) => x[0] === 'A')[1]
  const bAfter = after.find((x) => x[0] === 'B')[1]
  check('A팀 → B팀 이동', aAfter === before.find((x) => x[0] === 'A')[1] - 1 && bAfter === before.find((x) => x[0] === 'B')[1] + 1,
    JSON.stringify({ before, after }))
  const abs1Team = await page.$$eval('[data-futsal-zone] .token', (els) => {
    const el = els.find((e) => e.getAttribute('data-player-id') === 'abs1')
    return el ? el.closest('[data-futsal-zone]').getAttribute('data-futsal-zone') : null
  })
  check('이동한 선수의 소속이 B팀', abs1Team === 'B', abs1Team)

  // 드래그: 팀 → 참석 명단 (팀에서 빠짐)
  await dragTo(page, '[data-futsal-zone="B"] [data-player-id="abs1"]', await zoneCenter(page, 'attending'))
  const abs1StillInTeam = await page.$$eval('[data-futsal-zone] .token', (els) =>
    els.some((e) => e.getAttribute('data-player-id') === 'abs1'))
  check('팀 말을 참석 명단으로 내리면 팀에서 빠짐', !abs1StillInTeam && (await exists(page, zoneToken('attending', 'abs1'))))

  // 드래그: 팀 → 불참 명단
  // a1 은 11:11 작전판에 올려 둔 선수라 건드리지 않는다(불참으로 보내면 배치가 정상적으로 사라진다)
  const someoneInC = await page.$$eval(
    '[data-futsal-zone="C"] .token',
    (els) => els.map((e) => e.getAttribute('data-player-id')).find((id) => id !== 'a1'),
  )
  await dragTo(page, `[data-futsal-zone="C"] [data-player-id="${someoneInC}"]`, await zoneCenter(page, 'absent'))
  const stillInTeam = await page.$$eval(
    '[data-futsal-zone] .token',
    (els, id) => els.some((e) => e.getAttribute('data-player-id') === id),
    someoneInC,
  )
  check('팀 말을 불참 명단으로 내리면 불참 + 팀에서 빠짐',
    (await exists(page, zoneToken('absent', someoneInC))) && !stillInTeam)

  // 6쿼터 칩 + 기본 대진
  const chips = await page.$$eval('.futsal-round-chip', (els) => els.map((e) => e.textContent.replace(/\s+/g, ' ').trim()))
  check('6쿼터 칩', chips.length === 6, chips.join(' | '))
  check('기본 대진 1~6Q (A·B / B·C / C·A / A·B / B·C / C·A)',
    chips.map((c) => c.replace(/[0-9]+Q|[0-9:]/g, '').replace(/\s+/g, '')).join(',') === 'AB,BC,CA,AB,BC,CA',
    chips.join(' | '))

  // 점수 기록
  await page.locator('[data-testid="futsal-round-0"]').click()
  const homeTeam = await page.locator('[data-testid="futsal-pair-home"]').inputValue()
  const awayTeam = await page.locator('[data-testid="futsal-pair-away"]').inputValue()
  await page.locator(`[data-testid="futsal-score-plus-${homeTeam}"]`).click()
  await page.locator(`[data-testid="futsal-score-plus-${homeTeam}"]`).click()
  await page.locator(`[data-testid="futsal-score-plus-${awayTeam}"]`).click()
  await sleep(400)
  const hs = await page.locator(`[data-testid="futsal-score-num-${homeTeam}"]`).innerText()
  const as = await page.locator(`[data-testid="futsal-score-num-${awayTeam}"]`).innerText()
  check('쿼터 점수 +/- 기록 (2:1)', hs.trim() === '2' && as.trim() === '1', `${hs}:${as}`)
  const chipText = await page.locator('[data-testid="futsal-round-0"]').innerText()
  check('쿼터 칩에 점수 반영', chipText.replace(/\s/g, '').includes(`${homeTeam}2:1${awayTeam}`), chipText.replace(/\s/g, ''))

  // 전적표 자동 계산
  const standings = await page.$$eval('[data-testid="futsal-standings"] tbody tr', (rows) =>
    rows.map((r) => [...r.querySelectorAll('th,td')].map((c) => c.textContent.trim())))
  const rowOf = (t) => standings.find((r) => r[0].includes(t)) || []
  check('전적: 이긴 팀 승 1 · 승점 3', rowOf(homeTeam)[2] === '1' && rowOf(homeTeam)[7] === '3', JSON.stringify(rowOf(homeTeam)))
  check('전적: 진 팀 패 1 · 승점 0', rowOf(awayTeam)[4] === '1' && rowOf(awayTeam)[7] === '0', JSON.stringify(rowOf(awayTeam)))
  check('전적: 득점/실점', rowOf(homeTeam)[5] === '2' && rowOf(homeTeam)[6] === '1', JSON.stringify(rowOf(homeTeam)))

  // 골·어시 기록
  const statRow = await page.locator('.futsal-stat-row').first().getAttribute('data-testid')
  const statId = statRow.replace('futsal-stat-', '')
  await page.locator(`[data-testid="futsal-g-plus-${statId}"]`).click()
  await page.locator(`[data-testid="futsal-g-plus-${statId}"]`).click()
  await page.locator(`[data-testid="futsal-a-plus-${statId}"]`).click()
  await sleep(400)
  const gVal = await page.locator(`[data-testid="futsal-g-${statId}"]`).innerText()
  const aVal = await page.locator(`[data-testid="futsal-a-${statId}"]`).innerText()
  check('골 2 · 어시 1 기록', gVal.trim() === '2' && aVal.trim() === '1', `${gVal}/${aVal}`)
  // QA #1: 그 쿼터에 뛰는 팀 선수의 골은 팀 점수에 자동 합산된다 (2:1 + 골 2 = 4:1 또는 2:3)
  const homeScoreAfterGoals = (await page.locator(`[data-testid="futsal-score-num-${homeTeam}"]`).innerText()).trim()
  const awayScoreAfterGoals = (await page.locator(`[data-testid="futsal-score-num-${awayTeam}"]`).innerText()).trim()
  check('골 기록 → 팀 점수 자동 합산', Number(homeScoreAfterGoals) + Number(awayScoreAfterGoals) === 5,
    `${homeScoreAfterGoals}:${awayScoreAfterGoals}`)
  await settleSync(page)
  const statPatch = [...state.patches].reverse().find((p) => p.patch?.futsal?.rounds)
  check('골/어시가 서버로 저장', Boolean(statPatch?.patch?.futsal?.rounds?.some((r) => Object.keys(r.stats || {}).length)), JSON.stringify(statPatch?.patch?.futsal?.rounds?.[0]?.stats || {}))

  // 대진 변경
  await page.locator('[data-testid="futsal-pair-away"]').selectOption(awayTeam === 'C' ? 'B' : 'C')
  await sleep(400)
  const newAway = await page.locator('[data-testid="futsal-pair-away"]').inputValue()
  check('대진 팀 변경', newAway !== awayTeam, `${awayTeam} → ${newAway}`)

  // 풋살 이미지 저장 (⋯ 메뉴 → 풋살 이미지)
  await page.getByRole('button', { name: '더보기' }).click()
  const menuItems = await page.$$eval('.menu [role="menuitem"]', (els) => els.map((e) => e.textContent.trim()))
  check('⋯ 메뉴에 이미지 저장 두 가지(풋살·11:11)',
    menuItems.some((t) => t.includes('풋살 이미지')) && menuItems.some((t) => t.includes('11:11')),
    menuItems.join(' | '))
  await page.locator('[data-testid="menu-share-futsal"]').click()
  await page.waitForSelector('[data-testid="share-futsal"] img', { timeout: 15000 })
  check('풋살 이미지 미리보기', await exists(page, '[data-testid="share-futsal"] img'))
  const futsalBox = await page.evaluate(async () => {
    const img = document.querySelector('[data-testid="share-futsal"] img')
    await img.decode()
    return { w: img.naturalWidth, h: img.naturalHeight }
  })
  check('풋살 이미지 크기 (1080 폭)', futsalBox.w === 1080 && futsalBox.h > 400, JSON.stringify(futsalBox))
  const dlF = page.waitForEvent('download', { timeout: 15000 }).catch(() => null)
  await page.locator('[data-testid="share-save"]').click()
  const dlFutsal = await dlF
  check('풋살 이미지 PNG 다운로드', Boolean(dlFutsal && dlFutsal.suggestedFilename().includes('풋살')), dlFutsal?.suggestedFilename() || 'no download')
  await page.locator('.modal-close').click()
  await sleep(200)

  // 11:11 작전판 이미지도 그대로 (두 번째 메뉴)
  await page.getByRole('button', { name: '더보기' }).click()
  await page.locator('[data-testid="menu-share-board"]').click()
  await page.waitForSelector('[data-testid="share-board"] img', { timeout: 15000 })
  const dlB = page.waitForEvent('download', { timeout: 15000 }).catch(() => null)
  await page.locator('[data-testid="share-save"]').click()
  const dlBoard = await dlB
  check('11:11 작전판 이미지 다운로드', Boolean(dlBoard && dlBoard.suggestedFilename().includes('경기결과')), dlBoard?.suggestedFilename() || 'no download')
  await page.locator('.modal-close').click()

  // 1Q 를 누르면 작전판으로 복귀 + 11:11 배치 그대로
  await page.locator('.quarter-chip').first().click()
  await page.waitForTimeout(300)
  check('[1Q] 을 누르면 작전판으로 복귀', (await exists(page, '.pitch-frame')) && !(await exists(page, '[data-testid="futsal-board"]')))
  check('풋살 다녀와도 11:11 배치 유지', await exists(page, pitchToken('a1')))

  // 새로고침 뒤에도 풋살 배정·점수 유지
  const teamsBefore = await page.evaluate(() => null)
  void teamsBefore
  await futsalChip.click()
  await page.waitForSelector('[data-testid="futsal-board"]')
  const countsBeforeReload = await counts()
  await page.reload({ waitUntil: 'networkidle' })
  await page.waitForSelector('[data-zone="attending"] .token', { timeout: 10000 })
  await sleep(600)
  await page.locator('[data-testid="futsal-mode"]').click()
  await page.waitForSelector('[data-testid="futsal-board"]')
  await sleep(400)
  const countsAfterReload = await counts()
  check('새로고침 후 팀 배정 유지', JSON.stringify(countsBeforeReload) === JSON.stringify(countsAfterReload),
    `${JSON.stringify(countsBeforeReload)} → ${JSON.stringify(countsAfterReload)}`)
  const scoreAfter = await page.locator(`[data-testid="futsal-score-num-${homeTeam}"]`).innerText().catch(() => '')
  check('새로고침 후 쿼터 점수 유지', scoreAfter.trim() === homeScoreAfterGoals, `${scoreAfter} (기대 ${homeScoreAfterGoals})`)
  check('풋살: 페이지 에러 없음', state.pageErrors.length === 0, state.pageErrors.join(' | '))
  await context.close()

  // 10명 → 4/3/3
  const ten = await makePage(browser, { viewport: { width: 1280, height: 900 }, seed: seedPlayers(4) })
  await ten.page.locator('[data-testid="futsal-mode"]').click()
  await ten.page.waitForSelector('[data-testid="futsal-board"]')
  await ten.page.locator('[data-testid="futsal-random"]').click()
  await sleep(600)
  const c10 = await ten.page.$$eval('[data-futsal-zone]', (els) => els.map((e) => e.querySelectorAll('.token').length))
  // 남는 1명이 어느 팀으로 가는지는 매번 셔플이라, 팀 순서가 아니라 인원 구성(4/3/3)으로 본다
  check('랜덤 배정: 10명 → 4/3/3', JSON.stringify([...c10].sort()) === JSON.stringify([3, 3, 4]), JSON.stringify(c10))
  await ten.context.close()

  // 모바일 390: 풋살 화면 레이아웃 · 터치 드래그
  console.log('\n-- 풋살 모바일 (390x844) --')
  const mobile = await makePage(browser, {
    viewport: { width: 390, height: 844 },
    seed: seedPlayers(3),
    hasTouch: true,
  })
  await mobile.page.locator('[data-testid="futsal-mode"]').click()
  await mobile.page.waitForSelector('[data-testid="futsal-board"]')
  const noOverflow = await mobile.page.evaluate(
    () => document.documentElement.scrollWidth <= window.innerWidth + 1,
  )
  check('모바일 390: 가로 오버플로 없음', noOverflow)
  await mobile.page.locator('[data-testid="futsal-random"]').click()
  await sleep(600)
  const c390 = await mobile.page.$$eval('[data-futsal-zone]', (els) => els.map((e) => e.querySelectorAll('.token').length))
  check('모바일 390: 랜덤 배정 3/3/3', JSON.stringify(c390) === JSON.stringify([3, 3, 3]), JSON.stringify(c390))
  const teamTokens = await mobile.page.$$eval('[data-futsal-zone] .token', (els) => els.length)
  check('모바일 390: 팀 말 표시', teamTokens === 9, String(teamTokens))
  check('모바일 390: 페이지 에러 없음', mobile.state.pageErrors.length === 0, mobile.state.pageErrors.join(' | '))
  await mobile.context.close()
}

// ---------------------------------------------------------------------------
// 풋살 화면 레이아웃 (2026-12-14 지시): 3팀 고정 · vs 상대팀 자리 버튼 · 팀별 말 색 · 크랙/올드 분산
// ---------------------------------------------------------------------------
const NSAL18 = ['완기', '정욱', '성민', '무영', '건욱', '효균', '동영', '정우', '윤제',
  '영호', '준영', '종혁', '유진', '현준', '도익', '성구', '동원', '동균']

function nsalSeed() {
  return [
    ...NSAL18.map((name, i) => ({ id: `ns${i}`, name, group: 'attending', guest: false, pos: null })),
    { id: 'nsx', name: '시경', group: 'absent', guest: false, pos: null },
  ]
}

const CRACK = ['동균', '준석', '성민', '승우', '윤제', '유진']
const OLD = ['효균', '무영', '정욱', '성구', '영호', '용호']

async function futsalLayoutTests(browser) {
  console.log('\n== 풋살 레이아웃 (3팀 고정 · 상단 버튼 · 팀 색 · 분산) ==')
  const { context, page, state } = await makePage(browser, {
    viewport: { width: 1440, height: 900 },
    seed: nsalSeed(),
  })
  check('준비: 참석 18명', (await page.$$eval('[data-zone="attending"] .token', (els) => els.length)) === 18)
  check('11:11 화면에는 상대팀 입력이 그대로', await exists(page, '.match-opp'))

  await page.locator('[data-testid="futsal-mode"]').click()
  await page.waitForSelector('[data-testid="futsal-board"]')
  // 팀 배정 전 참석 말의 기본 색(파랑) — 배정 뒤에는 참석이 '대기 자리'라 비므로 미리 잰다
  const benchColorEarly = await page.evaluate(() => {
    const t = document.querySelector('[data-zone="attending"] .token')
    return t ? getComputedStyle(t).backgroundImage : ''
  })
  check('풋살: vs·상대팀 입력 숨김', !(await exists(page, '.match-opp')) && !(await exists(page, '.match-vs')))
  const bar = await page.evaluate(() => {
    const strip = document.querySelector('.match-strip')
    const random = document.querySelector('[data-testid="futsal-random"]')
    const share = document.querySelector('[data-testid="futsal-share"]')
    const row = strip?.querySelector('.match-row-main')
    return {
      inStrip: Boolean(random && strip?.contains(random) && share && strip?.contains(share)),
      inFirstRow: Boolean(row && row.contains(random) && row.contains(share)),
      head: Boolean(document.querySelector('.futsal-head')),
      randomBottom: Math.round(random.getBoundingClientRect().bottom),
      quartersTop: Math.round(document.querySelector('.match-row-quarters').getBoundingClientRect().top),
    }
  })
  check('풋살: 랜덤·이미지 버튼이 상단 1줄(상대팀 자리)에 있음', bar.inStrip && bar.inFirstRow, JSON.stringify(bar))
  check('풋살: 아래 따로 있던 \'풋살 3팀\' 줄 제거', !bar.head)
  check('풋살: 버튼이 쿼터 줄보다 위', bar.randomBottom <= bar.quartersTop + 1, JSON.stringify(bar))

  // 2) 18명 랜덤 배정 → 6/6/6, 크랙·올드 편차 ≤1
  await page.locator('[data-testid="futsal-random"]').click()
  await page.waitForFunction(() => document.querySelectorAll('[data-futsal-zone] .token').length === 18, null, { timeout: 10000 }).catch(() => {})
  await sleep(400)
  const teamNames = await page.$$eval('[data-futsal-zone]', (els) =>
    els.map((e) => ({
      team: e.getAttribute('data-futsal-zone'),
      names: [...e.querySelectorAll('.token .token-name')].map((n) => n.textContent.trim()),
    })))
  check('18명 → A/B/C 6/6/6',
    JSON.stringify(teamNames.map((t) => t.names.length)) === '[6,6,6]',
    JSON.stringify(teamNames.map((t) => t.names.length)))
  const countIn = (names, list) => names.filter((n) => list.includes(n)).length
  const crackCounts = teamNames.map((t) => countIn(t.names, CRACK))
  const oldCounts = teamNames.map((t) => countIn(t.names, OLD))
  const spreadOf = (a) => Math.max(...a) - Math.min(...a)
  check('크랙 4명이 한 팀에 몰리지 않음 (팀별 편차 ≤1)', spreadOf(crackCounts) <= 1, JSON.stringify(crackCounts))
  check('올드 5명이 한 팀에 몰리지 않음 (팀별 편차 ≤1)', spreadOf(oldCounts) <= 1, JSON.stringify(oldCounts))
  const mid = await page.evaluate(() => document.querySelector('[data-testid="futsal-summary"]')?.textContent.replace(/\s+/g, ' ').trim())
  check('상단 요약에 참석·팀 인원', /참석 18/.test(mid || '') && /A 6/.test(mid || ''), String(mid))

  // 3) 3팀 영역은 스크롤 없이 고정, 팀당 6명이 잘리지 않음
  const geom = await page.evaluate(() => {
    const f = document.querySelector('.futsal')
    const strip = document.querySelector('.match-strip')
    const cards = [...document.querySelectorAll('[data-futsal-zone]')]
    const clipped = []
    for (const card of cards) {
      const c = card.getBoundingClientRect()
      for (const tok of card.querySelectorAll('.token')) {
        const r = tok.getBoundingClientRect()
        if (r.left < c.left - 1 || r.right > c.right + 1 || r.top < c.top - 1 || r.bottom > c.bottom + 1) {
          clipped.push(tok.textContent.trim())
        }
      }
    }
    return {
      futsalScroll: f.scrollHeight - f.clientHeight,
      stripBottom: Math.round(strip.getBoundingClientRect().bottom),
      cardsTop: Math.round(cards[0].getBoundingClientRect().top),
      cardBottoms: cards.map((c) => Math.round(c.getBoundingClientRect().bottom)),
      gridOverflow: cards.map((c) => {
        const g = c.querySelector('.futsal-token-grid')
        return g.scrollHeight - g.clientHeight
      }),
      clipped,
      vh: window.innerHeight,
    }
  })
  check('3팀 영역 자체 스크롤 없음 (1440x900)', geom.futsalScroll <= 1, JSON.stringify(geom))
  check('팀 칸마다 스크롤 없음', geom.gridOverflow.every((n) => n <= 1), JSON.stringify(geom.gridOverflow))
  check('팀당 6명이 카드 안에 잘리지 않고 다 보임', geom.clipped.length === 0, geom.clipped.join(','))
  check('3팀 영역이 상단 줄 아래에 붙어 있음', geom.cardsTop >= geom.stripBottom - 1, JSON.stringify(geom))

  // 4) 6쿼터 캐러셀·기록은 참석/불참 아래(같은 명단 패널 안)
  const records = await page.evaluate(() => {
    const rec = document.querySelector('[data-testid="futsal-records"]')
    const bench = document.querySelector('.bench')
    const absent = document.querySelector('[data-zone="absent"]')
    if (!rec) return null
    const after = (a, b) => Boolean(a && b && (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING))
    return {
      inBench: Boolean(bench && bench.contains(rec)),
      afterAbsent: after(absent, rec),
      hasRounds: Boolean(rec.querySelector('.futsal-rounds')),
      hasPanel: Boolean(rec.querySelector('.futsal-panel')),
      hasStandings: Boolean(rec.querySelector('[data-testid="futsal-standings"]')),
      inPitch: Boolean(document.querySelector('.pitch-area')?.contains(rec)),
    }
  })
  check('6쿼터 캐러셀·기록이 참석/불참 아래에 있음', Boolean(records && records.inBench && records.afterAbsent && !records.inPitch), JSON.stringify(records))
  check('캐러셀·대진·전적 모두 그 자리에', Boolean(records?.hasRounds && records?.hasPanel && records?.hasStandings), JSON.stringify(records))

  // 4-1) 참석/불참 + 1Q~6Q 줄은 고정, 그 아래 기록만 스크롤 (2026-12-14 지시)
  const fixed = await page.evaluate(() => {
    const bench = document.querySelector('.bench')
    const chips = document.querySelector('.futsal-rounds')
    const sc = document.querySelector('[data-testid="futsal-records-scroll"]')
    const att = document.querySelector('[data-zone="attending"]')
    const absent = document.querySelector('[data-zone="absent"]')
    return {
      benchFixed: bench.classList.contains('bench-fixed'),
      benchScroll: bench.scrollHeight - bench.clientHeight,
      chipsInScroll: Boolean(sc && sc.contains(chips)),
      scrollOverflow: sc ? getComputedStyle(sc).overflowY : '',
      scrollable: sc ? sc.scrollHeight > sc.clientHeight : false,
      scrollH: sc ? sc.clientHeight : 0,
      attTop: Math.round(att.getBoundingClientRect().top),
      chipsTop: Math.round(chips.getBoundingClientRect().top),
      chipsBottom: Math.round(chips.getBoundingClientRect().bottom),
      absentBottom: Math.round(absent.getBoundingClientRect().bottom),
      vh: window.innerHeight,
    }
  })
  check('참석/불참·1Q~6Q 가 고정 영역 (명단 패널은 스크롤되지 않음)',
    fixed.benchFixed && fixed.benchScroll <= 1, JSON.stringify(fixed))
  check('1Q~6Q 줄은 스크롤 영역 밖 (헤더로 남음)', !fixed.chipsInScroll, JSON.stringify(fixed))
  check('그 아래 기록만 스크롤 (overflow-y auto)',
    fixed.scrollOverflow === 'auto' && fixed.scrollable && fixed.scrollH > 120, JSON.stringify(fixed))
  check('고정 순서: 참석/불참 → 1Q~6Q', fixed.chipsTop >= fixed.absentBottom - 1 && fixed.chipsBottom < fixed.vh, JSON.stringify(fixed))

  const scrolled = await page.evaluate(async () => {
    const sc = document.querySelector('[data-testid="futsal-records-scroll"]')
    const chips = document.querySelector('.futsal-rounds')
    const att = document.querySelector('[data-zone="attending"]')
    const before = {
      chips: Math.round(chips.getBoundingClientRect().top),
      att: Math.round(att.getBoundingClientRect().top),
    }
    sc.scrollTop = sc.scrollHeight
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
    return {
      before,
      after: { chips: Math.round(chips.getBoundingClientRect().top), att: Math.round(att.getBoundingClientRect().top) },
      scrollTop: sc.scrollTop,
      scrollH: sc.clientHeight,
      content: sc.scrollHeight,
    }
  })
  check('기록을 끝까지 내려도 1Q~6Q 줄·참석 영역이 제자리', scrolled.scrollTop > 0 &&
    scrolled.after.chips === scrolled.before.chips && scrolled.after.att === scrolled.before.att,
    JSON.stringify(scrolled))
  await page.evaluate(() => { const sc = document.querySelector('[data-testid="futsal-records-scroll"]'); sc.scrollTop = 0 })

  // 5) 팀별 말 색 (A/B/C 연한 색, 참석 기본 파랑과 다름)
  const colors = await page.evaluate((benchBg) => {
    const bg = (el) => (el ? getComputedStyle(el).backgroundImage : '')
    const teamTok = (t) => document.querySelector(`[data-futsal-zone="${t}"] .token`)
    return {
      bench: benchBg,
      a: bg(teamTok('A')),
      b: bg(teamTok('B')),
      c: bg(teamTok('C')),
      classes: ['A', 'B', 'C'].map((t) => teamTok(t)?.className || ''),
    }
  }, benchColorEarly)
  check('A·B·C 말 색이 서로 다름', colors.a !== colors.b && colors.b !== colors.c && colors.a !== colors.c,
    JSON.stringify([colors.a.slice(0, 40), colors.b.slice(0, 40), colors.c.slice(0, 40)]))
  check('팀 말 색이 참석 기본(파랑)과 다름', colors.a !== colors.bench && Boolean(colors.bench))
  check('팀 말에 팀 클래스가 붙음',
    colors.classes[0].includes('futsal-token-A') && colors.classes[1].includes('futsal-token-B') && colors.classes[2].includes('futsal-token-C'),
    colors.classes.join(' | '))

  // 팀 → 참석으로 내리면 기본 파랑으로 돌아온다
  const aId = await page.$$eval('[data-futsal-zone="A"] .token', (els) => els[0].getAttribute('data-player-id'))
  const posBeforeDrag = await page.evaluate(() => ({
    chips: Math.round(document.querySelector('.futsal-rounds').getBoundingClientRect().top),
    att: Math.round(document.querySelector('[data-zone="attending"]').getBoundingClientRect().top),
    bench: Math.round(document.querySelector('.bench').getBoundingClientRect().top),
    cards: [...document.querySelectorAll('[data-futsal-zone]')].map((c) => Math.round(c.getBoundingClientRect().top)),
  }))
  await dragTo(page, `[data-futsal-zone="A"] [data-player-id="${aId}"]`, await zoneCenter(page, 'attending'))
  const posAfterDrag = await page.evaluate(() => ({
    chips: Math.round(document.querySelector('.futsal-rounds').getBoundingClientRect().top),
    att: Math.round(document.querySelector('[data-zone="attending"]').getBoundingClientRect().top),
    bench: Math.round(document.querySelector('.bench').getBoundingClientRect().top),
    cards: [...document.querySelectorAll('[data-futsal-zone]')].map((c) => Math.round(c.getBoundingClientRect().top)),
  }))
  check('말을 팀→참석으로 옮겨도 위 영역(팀·참석)이 흔들리지 않고, 참석 박스만 그만큼 커짐',
    posAfterDrag.bench === posBeforeDrag.bench &&
      posAfterDrag.att === posBeforeDrag.att &&
      JSON.stringify(posAfterDrag.cards) === JSON.stringify(posBeforeDrag.cards) &&
      posAfterDrag.chips >= posBeforeDrag.chips,
    `${JSON.stringify(posBeforeDrag)} → ${JSON.stringify(posAfterDrag)}`)
  const grown = await page.evaluate((id) => {
    const zone = document.querySelector('[data-zone="attending"]')
    const tok = zone ? zone.querySelector(`[data-player-id="${id}"]`) : null
    if (!tok) return null
    const zr = zone.getBoundingClientRect()
    const tr = tok.getBoundingClientRect()
    return {
      inside: tr.top >= zr.top - 1 && tr.bottom <= zr.bottom + 1 && tr.left >= zr.left - 1 && tr.right <= zr.right + 1,
      zoneH: Math.round(zr.height),
      tokenH: Math.round(tr.height),
      badge: zone.querySelector('.badge')?.textContent.replace(/\s+/g, ' ').trim(),
    }
  }, aId)
  check('참석으로 내린 말이 박스 안에 잘리지 않고 다 보임', Boolean(grown && grown.inside && grown.zoneH >= grown.tokenH),
    JSON.stringify(grown))
  check('참석 머리글에 팀 인원·전체 참석 인원 표시', /팀\s*17\s*·\s*18명/.test(grown?.badge || ''), String(grown?.badge))
  const back = await page.evaluate((id) => {
    const el = document.querySelector(`[data-zone="attending"] [data-player-id="${id}"]`)
    return el ? { bg: getComputedStyle(el).backgroundImage, cls: el.className } : null
  }, aId)
  check('팀에서 참석으로 빼면 기본 파랑으로 복귀',
    Boolean(back && back.bg === colors.bench && !/futsal-token/.test(back.cls)), JSON.stringify(back)?.slice(0, 120))
  check('팀에서 빠지면 팀 칸에서도 사라짐',
    !(await exists(page, `[data-futsal-zone] [data-player-id="${aId}"]`)))

  // 6) 1Q 로 돌아가면 상대팀 입력 복귀
  await page.locator('.quarter-chip').first().click()
  await sleep(300)
  check('1Q 로 돌아가면 vs·상대팀 입력 다시 보임', (await exists(page, '.match-opp')) && (await exists(page, '.match-vs')))
  check('풋살 레이아웃: 페이지 에러 없음', state.pageErrors.length === 0, state.pageErrors.join(' | '))
  await context.close()

  // 7) 모바일 390: 3팀 고정 · 참석/불참 → 6쿼터/기록 순서
  console.log('\n-- 풋살 레이아웃 모바일 (390x844) --')
  const mobile = await makePage(browser, { viewport: { width: 390, height: 844 }, seed: nsalSeed(), hasTouch: true })
  await mobile.page.locator('[data-testid="futsal-mode"]').click()
  await mobile.page.waitForSelector('[data-testid="futsal-board"]')
  await mobile.page.locator('[data-testid="futsal-random"]').click()
  await mobile.page.waitForFunction(() => document.querySelectorAll('[data-futsal-zone] .token').length === 18, null, { timeout: 10000 }).catch(() => {})
  await sleep(400)
  const m = await mobile.page.evaluate(() => {
    const f = document.querySelector('.futsal')
    const cards = [...document.querySelectorAll('[data-futsal-zone]')]
    const bench = document.querySelector('.bench')
    const rec = document.querySelector('[data-testid="futsal-records"]')
    const absent = document.querySelector('[data-zone="absent"]')
    const clipped = []
    for (const card of cards) {
      const c = card.getBoundingClientRect()
      for (const tok of card.querySelectorAll('.token')) {
        const r = tok.getBoundingClientRect()
        if (r.left < c.left - 1 || r.right > c.right + 1 || r.top < c.top - 1 || r.bottom > c.bottom + 1) clipped.push(tok.textContent.trim())
      }
    }
    return {
      futsalScroll: f.scrollHeight - f.clientHeight,
      cards: cards.map((c) => Math.round(c.getBoundingClientRect().bottom)),
      benchTop: Math.round(bench.getBoundingClientRect().top),
      clipped,
      counts: cards.map((c) => c.querySelectorAll('.token').length),
      overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
      afterAbsent: Boolean(absent && rec && (absent.compareDocumentPosition(rec) & Node.DOCUMENT_POSITION_FOLLOWING)),
      randInStrip: Boolean(document.querySelector('.match-strip')?.contains(document.querySelector('[data-testid="futsal-random"]'))),
    }
  })
  check('모바일: 18명 6/6/6', JSON.stringify(m.counts) === '[6,6,6]', JSON.stringify(m.counts))
  check('모바일: 3팀 영역 스크롤 없음', m.futsalScroll <= 1, JSON.stringify(m))
  check('모바일: 팀당 6명이 잘리지 않음', m.clipped.length === 0, m.clipped.join(','))
  check('모바일: 3팀 영역이 참석/불참 위 (고정)', m.cards.every((b) => b <= m.benchTop + 1), JSON.stringify(m))
  check('모바일: 가로 넘침 없음', !m.overflowX)
  check('모바일: 6쿼터·기록은 참석/불참 아래', m.afterAbsent)
  const mFixed = await mobile.page.evaluate(async () => {
    const bench = document.querySelector('.bench')
    const chips = document.querySelector('.futsal-rounds')
    const sc = document.querySelector('[data-testid="futsal-records-scroll"]')
    const before = Math.round(chips.getBoundingClientRect().top)
    sc.scrollTop = sc.scrollHeight
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
    return {
      benchScroll: bench.scrollHeight - bench.clientHeight,
      chipsInScroll: sc.contains(chips),
      scrollH: sc.clientHeight,
      content: sc.scrollHeight,
      scrollTop: sc.scrollTop,
      chipsBefore: before,
      chipsAfter: Math.round(chips.getBoundingClientRect().top),
      chipsBottom: Math.round(chips.getBoundingClientRect().bottom),
      vh: window.innerHeight,
    }
  })
  check('모바일: 참석/불참+1Q~6Q 고정, 아래만 스크롤',
    mFixed.benchScroll <= 1 && !mFixed.chipsInScroll && mFixed.scrollH >= 120 && mFixed.content > mFixed.scrollH,
    JSON.stringify(mFixed))
  check('모바일: 기록 스크롤해도 1Q~6Q 줄 제자리·화면 안',
    mFixed.scrollTop > 0 && mFixed.chipsAfter === mFixed.chipsBefore && mFixed.chipsBottom < mFixed.vh,
    JSON.stringify(mFixed))
  await mobile.page.evaluate(() => { const sc = document.querySelector('[data-testid="futsal-records-scroll"]'); sc.scrollTop = 0 })
  check('모바일: 랜덤 버튼은 상단 줄에', m.randInStrip)
  check('모바일: 페이지 에러 없음', mobile.state.pageErrors.length === 0, mobile.state.pageErrors.join(' | '))
  await mobile.context.close()
}

// ---------------------------------------------------------------------------
// 참석/불참 박스 자동 확장 (2026-12-14 피드백)
//  사용자: "참석 불참 영역 고정이라는게 캐러샐이나 스크롤 하지 말란 거였지,
//           그 안에 사람말이 찰때 영역이 커져야지. 지금은 모발에선 참석/불참 영역 한줄 고정이라서
//           사람말이 짤려 다안보여."
//  · 박스 높이는 내용만큼 커지고(max-height·overflow hidden·내부 캐러셀 없음), 말은 1px도 잘리지 않는다.
//  · 라이브에서 참석에 6명(13~18번)만 보인 진짜 원인: 11:11 필드(pos)에 있는 12명을 참석에서 빼고 있었다.
//    → 풋살에서는 참석 = '아직 팀에 안 들어간 참석자'(대기 자리). pos 로는 빼지 않는다.
//  · 1Q~6Q 줄은 그대로 아래 기록 표의 고정 헤더, 아래 기록만 스크롤된다.
// ---------------------------------------------------------------------------
const ABSENT_MANY = ['시경', '상우', '민수', '재현', '기훈', '태윤', '주혁', '민호', '동혁', '석현']

function expandSeed({ absent = 1, field = 11, pair = true } = {}) {
  const list = NSAL18.map((name, i) => ({ id: `ns${i}`, name, group: 'attending', guest: false, pos: null }))
  for (let i = 0; i < absent; i += 1) {
    list.push({ id: `ab${i}`, name: ABSENT_MANY[i % ABSENT_MANY.length], group: 'absent', guest: false, pos: null })
  }
  // 라이브와 같이 1Q 작전판에 11명 + 교체 페어 1쌍(12명)이 올라가 있는 상태
  for (let i = 0; i < field; i += 1) list[i].pos = { x: 10 + (i % 5) * 18, y: 20 + Math.floor(i / 5) * 25 }
  if (pair) list[field].pos = { x: 50, y: 80 }
  return list
}

// 참석/불참 박스·기록 영역의 실제 기하를 잰다 (잘린 말이 있으면 이름을 모아 돌려준다)
async function benchGeom(page) {
  return page.evaluate(() => {
    const rectOf = (el) => {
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
    const gridOf = (z) => {
      const g = z?.querySelector('.token-grid')
      if (!g) return null
      return {
        h: Math.round(g.getBoundingClientRect().height),
        scroll: g.scrollHeight - g.clientHeight,
        tokens: g.querySelectorAll('.token').length,
        tokenH: g.querySelector('.token') ? Math.round(g.querySelector('.token').getBoundingClientRect().height) : 0,
      }
    }
    const chipsTop = chips ? Math.round(chips.getBoundingClientRect().top) : null
    let chipsAfter = chipsTop
    if (sc && chips) {
      sc.scrollTop = sc.scrollHeight
      chipsAfter = Math.round(chips.getBoundingClientRect().top)
      sc.scrollTop = 0
    }
    return {
      bench: rectOf(bench),
      att: rectOf(att),
      abs: rectOf(abs),
      chips: rectOf(chips),
      scroll: rectOf(sc),
      benchScroll: bench ? bench.scrollHeight - bench.clientHeight : null,
      scrollH: sc ? sc.clientHeight : null,
      scrollContent: sc ? sc.scrollHeight : null,
      chipsTop,
      chipsAfter,
      attGrid: gridOf(att),
      absGrid: gridOf(abs),
      badge: att?.querySelector('.badge')?.textContent.replace(/\s+/g, ' ').trim() || '',
      attEmpty: att?.querySelector('.group-empty')?.textContent.trim() || null,
      clipped,
      overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
      tokens: [...(att?.querySelectorAll('.token') || [])].map((t) => t.textContent.trim()),
    }
  })
}

async function futsalBenchExpandTests(browser) {
  console.log('\n== 참석/불참 박스 자동 확장 (모바일·데스크톱) ==')

  // 1) 데스크톱 1440 — 11:11 필드에 12명이 올라가 있어도 풋살 참석에는 18명 전원
  {
    const { context, page, state } = await makePage(browser, {
      viewport: { width: 1440, height: 900 },
      seed: expandSeed({ absent: 3 }),
    })
    check('준비: 11:11 에는 필드 11(+교체 페어)만, 참석 명단은 6명',
      (await page.$$eval('[data-zone="attending"] .token', (els) => els.length)) === 6)
    await page.locator('[data-testid="futsal-mode"]').click()
    await page.waitForSelector('[data-testid="futsal-board"]')
    await sleep(300)
    const g = await benchGeom(page)
    check('풋살 참석: 필드(pos)에 있던 선수도 빠지지 않고 18명 전원',
      g.attGrid.tokens === 18, `${g.attGrid.tokens}명 · badge=${g.badge}`)
    check('참석 박스가 말이 찬 만큼 커짐 (한 줄 고정 아님)',
      g.attGrid.h >= g.attGrid.tokenH * 2.5, JSON.stringify(g.attGrid))
    check('참석 박스 안에 말이 1px도 잘리지 않음', g.clipped.length === 0, g.clipped.join(','))
    check('참석 영역에 내부 스크롤 없음', g.attGrid.scroll <= 1, JSON.stringify(g.attGrid))
    check('참석/불참 패널 자체는 스크롤되지 않음(1440)', g.benchScroll <= 1, JSON.stringify({ benchScroll: g.benchScroll }))
    check('1Q~6Q 줄은 기록 스크롤 밖 고정 헤더', g.chipsTop === g.chipsAfter && g.chips && g.chips.bottom < 900,
      JSON.stringify({ top: g.chipsTop, after: g.chipsAfter }))
    check('아래 기록 표는 스크롤 가능', g.scrollH > 120, JSON.stringify({ scrollH: g.scrollH, content: g.scrollContent }))
    check('데스크톱: 페이지 에러 없음', state.pageErrors.length === 0, state.pageErrors.join(' | '))
    await context.close()
  }

  // 2) 모바일 390x844 — 참석 18 + 불참 10 (팀 배정 전)
  {
    const { context, page, state } = await makePage(browser, {
      viewport: { width: 390, height: 844 },
      seed: expandSeed({ absent: 10 }),
      hasTouch: true,
    })
    await page.locator('[data-testid="futsal-mode"]').click()
    await page.waitForSelector('[data-testid="futsal-board"]')
    await sleep(300)
    const g = await benchGeom(page)
    check('모바일: 참석 18명 전부 표시', g.attGrid.tokens === 18, `${g.attGrid.tokens}명`)
    check('모바일: 참석 박스 3줄 이상으로 자동 확장', g.attGrid.h >= g.attGrid.tokenH * 2.5, JSON.stringify(g.attGrid))
    check('모바일: 불참 10명 전부 표시', g.absGrid.tokens === 10, `${g.absGrid.tokens}명`)
    check('모바일: 불참 박스도 두 줄 이상으로 확장', g.absGrid.h > g.absGrid.tokenH * 1.5, JSON.stringify(g.absGrid))
    check('모바일: 참석/불참 말이 1px도 잘리지 않음', g.clipped.length === 0, g.clipped.join(','))
    check('모바일: 참석/불참+1Q~6Q 는 고정 (패널 스크롤 없음)', g.benchScroll <= 1, JSON.stringify({ benchScroll: g.benchScroll }))
    check('모바일: 기록 영역은 최소 높이를 남기고 그 안에서 스크롤', g.scrollH >= 120 && g.scrollContent >= g.scrollH,
      JSON.stringify({ scrollH: g.scrollH, content: g.scrollContent }))
    check('모바일: 기록을 내려도 1Q~6Q 줄 제자리', g.chipsTop === g.chipsAfter && g.chips.bottom < 844,
      JSON.stringify({ top: g.chipsTop, after: g.chipsAfter, bottom: g.chips?.bottom }))
    check('모바일: 가로 넘침 없음', !g.overflowX)
    check('모바일: 페이지 에러 없음', state.pageErrors.length === 0, state.pageErrors.join(' | '))
    await context.close()
  }

  // 3) 모바일 — 팀 배정 뒤: 참석은 '대기'만, 팀에서 하나 내리면 그만큼 커진다
  {
    const { context, page, state } = await makePage(browser, {
      viewport: { width: 390, height: 844 },
      seed: expandSeed({ absent: 1 }),
      hasTouch: true,
    })
    await page.locator('[data-testid="futsal-mode"]').click()
    await page.waitForSelector('[data-testid="futsal-board"]')
    await page.locator('[data-testid="futsal-random"]').click()
    await page.waitForFunction(() => document.querySelectorAll('[data-futsal-zone] .token').length === 18, null, { timeout: 10000 }).catch(() => {})
    await sleep(500)
    const assigned = await benchGeom(page)
    check('팀 배정 뒤 참석은 대기 자리라 비고, 머리글에 팀 18 · 18명',
      assigned.attGrid.tokens === 0 && /팀\s*18\s*·\s*18명/.test(assigned.badge), JSON.stringify({ badge: assigned.badge, empty: assigned.attEmpty }))
    check('팀 6/6/6 말이 팀 칸 안에 잘리지 않음', assigned.clipped.length === 0, assigned.clipped.join(','))
    check('팀 배정 뒤에도 기록 표 스크롤·1Q~6Q 고정 유지',
      assigned.scrollH >= 120 && assigned.chipsTop === assigned.chipsAfter && assigned.benchScroll <= 1,
      JSON.stringify({ scrollH: assigned.scrollH, top: assigned.chipsTop, after: assigned.chipsAfter, benchScroll: assigned.benchScroll }))

    const id = await page.$$eval('[data-futsal-zone="A"] .token', (els) => els[0].getAttribute('data-player-id'))
    const from = await page.locator(`[data-futsal-zone="A"] [data-player-id="${id}"]`).boundingBox()
    const to = await page.locator('[data-zone="attending"]').boundingBox()
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
    await page.mouse.down()
    await page.mouse.move(from.x + from.width / 2, from.y + 40, { steps: 6 })
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 14 })
    await page.mouse.up()
    await sleep(500)
    const one = await benchGeom(page)
    check('팀 말을 참석으로 내리면 대기 1명으로 표시', one.attGrid.tokens === 1 && /팀\s*17\s*·\s*18명/.test(one.badge),
      JSON.stringify({ tokens: one.attGrid.tokens, badge: one.badge }))
    check('내린 말이 참석 박스 안에 잘리지 않고 다 보임',
      one.clipped.length === 0 && one.attGrid.h >= one.attGrid.tokenH && one.attGrid.scroll <= 1,
      JSON.stringify({ clipped: one.clipped, grid: one.attGrid }))
    check('참석 박스가 그만큼 커지고 1Q~6Q 줄은 화면 안에 남음',
      one.chips && one.chips.bottom < 844 && one.chipsTop === one.chipsAfter && one.benchScroll <= 1,
      JSON.stringify({ chips: one.chips, after: one.chipsAfter, benchScroll: one.benchScroll }))
    check('팀→참석 이동 뒤에도 기록 표 스크롤 유지', one.scrollH >= 120, JSON.stringify({ scrollH: one.scrollH }))
    check('모바일 대기/배정: 페이지 에러 없음', state.pageErrors.length === 0, state.pageErrors.join(' | '))
    await context.close()
  }

  // 4) 낮은 화면 390x667 — 참석 18 + 불참 10 에서도 말이 잘리지 않는다
  {
    const { context, page } = await makePage(browser, {
      viewport: { width: 390, height: 667 },
      seed: expandSeed({ absent: 10 }),
      hasTouch: true,
    })
    await page.locator('[data-testid="futsal-mode"]').click()
    await page.waitForSelector('[data-testid="futsal-board"]')
    await sleep(300)
    const g = await benchGeom(page)
    check('낮은 화면: 참석 18 · 불참 10 말이 잘리지 않음', g.clipped.length === 0 && g.attGrid.tokens === 18 && g.absGrid.tokens === 10,
      JSON.stringify({ clipped: g.clipped, att: g.attGrid.tokens, abs: g.absGrid.tokens }))
    check('낮은 화면: 기록 표는 최소 높이를 남기고 스크롤', g.scrollH >= 100 && g.scrollContent >= g.scrollH,
      JSON.stringify({ scrollH: g.scrollH, content: g.scrollContent }))
    check('낮은 화면: 1Q~6Q 줄 제자리', g.chipsTop === g.chipsAfter && g.chips.bottom < 667,
      JSON.stringify({ top: g.chipsTop, after: g.chipsAfter, bottom: g.chips && g.chips.bottom }))
    await context.close()
  }
}

// KV 초당 1회 쓰기 제한: 연타해도 저장 요청이 1초 안에 겹치지 않아야 한다(429 방지)
async function kvRateLimitTests(browser) {
  console.log('\n== KV 초당 1회 쓰기 제한 (연타 429 방지) ==')
  const { context, page, state } = await makePage(browser, {
    viewport: { width: 1280, height: 900 },
    seed: seedPlayers(),
  })
  const date = todayKey()
  // 실제 Worker 처럼 '같은 키에 1초 안에 두 번 쓰면 429'로 거절하는 서버를 흉내 낸다.
  const writes = []
  const lastByKey = new Map()
  const overlaps = []
  await page.route(/nsal-board-sync\.hunsu-omok\.workers\.dev/, async (route) => {
    const req = route.request()
    if (req.method() === 'GET') return route.fallback()
    const key = new URL(req.url()).pathname
    const at = Date.now()
    const previous = lastByKey.get(key)
    writes.push({ key, at, method: req.method() })
    if (previous !== undefined && at - previous < 1000) {
      overlaps.push({ key, gap: at - previous })
      return route.fulfill({
        status: 429,
        contentType: 'application/json',
        body: '{"error":"KV write limit exceeded"}',
      })
    }
    lastByKey.set(key, at)
    return route.fallback()
  })

  // 연타: 자책/미기록 골 +1 을 6번 연달아 누른다
  const goalBtn = page.getByRole('button', { name: '자책/미기록 골 더하기' })
  for (let i = 0; i < 6; i += 1) {
    await goalBtn.click()
    await sleep(60)
  }
  await settleSync(page)
  check('KV 연타: 같은 키 저장이 1초 안에 겹치지 않음', overlaps.length === 0, JSON.stringify(overlaps.slice(0, 3)))
  check('KV 연타: 배지가 저장 횟수 초과(429)로 가지 않음',
    (await page.locator('.sync-badge[data-sync="quota"]').count()) === 0,
    await page.locator('.sync-badge').innerText())
  const matchAfterBurst = state.store.matches.get(date)?.match
  check('KV 연타: 6번 모두 서버에 반영(증감 병합)',
    matchAfterBurst?.quarters?.[0]?.stats?.__own__?.g === 6,
    JSON.stringify(matchAfterBurst?.quarters?.[0]?.stats || null))

  // 한 박자 쉬었다가 또 누른다 — 앞 저장과 1초 이상 벌어져 있어야 한다
  const matchWritesBefore = writes.filter((w) => w.key === `/v2/match/${date}`).length
  await goalBtn.click()
  await settleSync(page)
  const matchWrites = writes.filter((w) => w.key === `/v2/match/${date}`)
  check('KV 연타: 저장 요청이 같은 키에 실제로 여러 번 나감(검증 의미 있음)',
    matchWrites.length > matchWritesBefore && writes.length >= 3,
    JSON.stringify(writes.map((w) => w.key)))
  check('KV 연타: 두 번째 저장도 1초 이상 간격',
    matchWrites.length >= 2 && matchWrites.every((w, i) => i === 0 || w.at - matchWrites[i - 1].at >= 1000),
    JSON.stringify(matchWrites.map((w) => w.at)))
  const finalMatch = state.store.matches.get(date)?.match
  check('KV 연타: 마지막 저장까지 반영', finalMatch?.quarters?.[0]?.stats?.__own__?.g === 7,
    JSON.stringify(finalMatch?.quarters?.[0]?.stats || null))
  check('KV 연타: 페이지 에러 없음', state.pageErrors.length === 0, state.pageErrors.join(' | '))
  await context.close()
}

// ==========================================================================
// 2026-12-31 QA 루프 회귀: 교체 페어-불참 짝 / 풋살 숨김 선수 숫자 / 풋살 득점자 '!' / 숨김 선수 복원
// ==========================================================================
async function qa1231Tests(browser) {
  console.log('\n== QA 2026-12-31 회귀 ==')

  // 1) 참석하지 않은 선수가 낀 교체 페어 → 페어를 풀고 남은 선수가 그 자리에 1Q 로 보인다
  {
    const pastDate = '2026-01-05'
    const stalePairMatch = {
      date: pastDate,
      opponent: '',
      attendance: { a2: 1 },
      quarters: [
        {
          positions: { a1: { x: 50, y: 78 }, a2: { x: 50, y: 78 } },
          opponentScore: 0, stats: {}, playOverride: {}, pairs: [['a1', 'a2']],
        },
        emptyQuarter(), emptyQuarter(), emptyQuarter(),
      ],
    }
    const { context, page, state } = await makePage(browser, {
      viewport: { width: 1280, height: 900 },
      seed: seedPlayers(),
      extraMatches: [stalePairMatch],
    })
    await page.locator('.match-date').fill(pastDate)
    await page.keyboard.press('Enter')
    await sleep(700)
    check('QA1231 #A: 참석 안 한 짝이 낀 교체 페어 → 남은 선수가 작전판에 보임',
      (await exists(page, pitchToken('a2'))) && !(await exists(page, '.pitch [data-pair="true"]')),
      `a2=${await exists(page, pitchToken('a2'))} pair=${await exists(page, '.pitch [data-pair="true"]')}`)
    const playText = await page.evaluate(() => {
      const row = [...document.querySelectorAll('.record-table.players tbody tr')].find((tr) => tr.textContent.includes('나선수'))
      return row ? (row.querySelector('.play-btn, .play-static')?.innerText || '').trim() : ''
    })
    check('QA1231 #A: 남은 선수 출전 1Q (0.5 아님)', playText === '1Q', playText)
    check('QA1231 #A: 페이지 에러 없음', state.pageErrors.length === 0, state.pageErrors.join(' | '))
    await context.close()
  }

  // 2) 풋살: 숨김 선수가 팀 목록에 남아 있어도 숫자는 화면에 보이는 말 수와 같다
  {
    const pastDate = '2026-01-06'
    const futsalHiddenMatch = {
      date: pastDate,
      opponent: '',
      attendance: { a1: 1, a2: 2, g2: 3, old1: 4 },
      quarters: [emptyQuarter(), emptyQuarter(), emptyQuarter(), emptyQuarter()],
      futsal: {
        teams: { A: ['a1', 'old1'], B: ['a2'], C: ['g2'] },
        rounds: Array.from({ length: 6 }, (_, i) => ({
          home: ['A', 'B', 'C'][i % 3], away: ['B', 'C', 'A'][i % 3], score: {}, stats: {},
        })),
      },
    }
    const seed = [
      ...seedPlayers(),
      { id: 'old1', name: '옛날', group: 'absent', guest: false, hidden: true },
    ]
    const { context, page, state } = await makePage(browser, {
      viewport: { width: 1280, height: 900 },
      seed,
      extraMatches: [futsalHiddenMatch],
    })
    await page.locator('.match-date').fill(pastDate)
    await page.keyboard.press('Enter')
    await sleep(700)
    await page.locator('[data-testid="futsal-mode"]').click()
    await page.waitForSelector('[data-testid="futsal-board"]')
    await sleep(400)
    const info = await page.evaluate(() => {
      const teams = [...document.querySelectorAll('[data-futsal-zone]')].map((z) => ({
        team: z.getAttribute('data-futsal-zone'),
        label: z.querySelector('.futsal-team-count')?.textContent.trim(),
        tokens: z.querySelectorAll('.token').length,
      }))
      const summary = document.querySelector('[data-testid="futsal-summary"]')?.textContent.replace(/\s+/g, ' ').trim()
      const badge = document.querySelector('[data-zone="attending"] .badge')?.textContent.replace(/\s+/g, ' ').trim()
      return { teams, summary, badge }
    })
    check('QA1231 #C: 팀 머리글 숫자 = 보이는 말 수 (숨김 선수 제외)',
      info.teams.every((t) => Number(t.label) === t.tokens) && info.teams.map((t) => t.tokens).join(',') === '1,1,1',
      JSON.stringify(info.teams))
    check('QA1231 #C: 요약 참석·팀 인원이 보이는 말과 일치',
      info.summary === '참석 3 · A 1 · B 1 · C 1', info.summary)
    check('QA1231 #C: 참석 배지 팀 인원 = 보이는 팀 말 수 (3)',
      info.badge === '팀 3 · 3명', info.badge)
    check('QA1231 #C: 페이지 에러 없음', state.pageErrors.length === 0, state.pageErrors.join(' | '))
    await context.close()
  }

  // 3) 풋살에서만 골을 넣은 선수를 불참으로 옮기면 불참 말에 '!' 경고가 붙는다
  {
    const { context, page, state } = await makePage(browser, {
      viewport: { width: 1280, height: 900 },
      seed: seedPlayers(3),
    })
    await page.locator('[data-testid="futsal-mode"]').click()
    await page.waitForSelector('[data-testid="futsal-board"]')
    await page.locator('[data-testid="futsal-random"]').click()
    await sleep(600)
    await page.locator('[data-testid="futsal-round-0"]').click()
    await sleep(200)
    const row = await page.locator('.futsal-stat-row').first().getAttribute('data-testid')
    const scorerId = row.replace('futsal-stat-', '')
    await page.locator(`[data-testid="futsal-g-plus-${scorerId}"]`).click()
    await sleep(400)
    // 이 선수를 불참 명단으로 끌어다 놓는다
    await dragTo(page, `[data-futsal-zone] [data-player-id="${scorerId}"]`, await zoneCenter(page, 'absent'))
    await sleep(400)
    const warn = await page.locator(`[data-zone="absent"] [data-player-id="${scorerId}"]`).getAttribute('data-warn').catch(() => null)
    check('QA1231 #B: 풋살 골 기록자가 불참이 되면 불참 말에 ! 경고', warn === 'record', String(warn))
    // 작전판(11:11) 기록 표에는 풋살만 기록한 불참 선수가 0Q 행으로 끼어들지 않는다
    await page.locator('.quarter-chip').first().click()
    await sleep(400)
    const playerRows = await page.evaluate(() =>
      [...document.querySelectorAll('.record-table.players tbody tr')].filter((tr) => !tr.classList.contains('own-goal-row')).length)
    check('QA1231 #B: 풋살만 기록한 불참 선수는 11:11 기록 표에 0Q 행을 만들지 않는다', playerRows === 8, String(playerRows))
    check('QA1231 #B: 페이지 에러 없음', state.pageErrors.length === 0, state.pageErrors.join(' | '))
    await context.close()
  }

  // 4) 숨김(은퇴) 선수와 같은 이름이 명단 업로드·말 추가에 다시 나오면 새 말을 만들지 않고 복원한다
  {
    const seed = [
      ...seedPlayers(),
      { id: 'old1', name: '옛날', group: 'absent', guest: false, hidden: true },
      { id: 'old2', name: '돌아온', group: 'absent', guest: false, hidden: true },
    ]
    const { context, page, state } = await makePage(browser, {
      viewport: { width: 1280, height: 900 },
      seed,
    })
    // 명단 업로드: 붙여넣기로 '옛날' 참석
    await page.getByTestId('import-open').click()
    await page.waitForSelector('[data-testid="import-text"]')
    await page.getByTestId('import-text').fill('참 1\n옛날')
    await page.getByRole('button', { name: '붙여넣은 글 반영' }).click()
    await sleep(500)
    const restored = await page.locator('[data-zone="attending"] [data-player-id="old1"]').count()
    check('QA1231 #C: 명단 업로드가 숨김 선수를 새 말 대신 복원', restored === 1, String(restored))
    check('QA1231 #C: 복원 안내 토스트', (await toastText(page)).includes('숨김 복원 1'), await toastText(page))
    const dupCount = await page.evaluate(() =>
      [...document.querySelectorAll('.bench .token .token-name')].filter((n) => n.textContent.trim() === '옛날').length)
    check('QA1231 #C: 같은 이름 말이 두 개 생기지 않음', dupCount === 1, String(dupCount))

    // 말 추가: 숨김 선수와 같은 이름 '돌아온' → 복원
    await page.getByRole('button', { name: /말 추가/ }).click()
    await page.getByLabel('추가할 선수 이름').fill('돌아온')
    await page.getByRole('button', { name: '추가', exact: true }).click()
    await sleep(400)
    const restoredByAdd = await page.locator('[data-zone="attending"] [data-player-id="old2"]').count()
    check('QA1231 #C: 말 추가도 숨김 선수를 복원', restoredByAdd === 1, String(restoredByAdd))
    const hiddenLeft = await page.locator('.hidden-list li').count()
    check('QA1231 #C: 숨김 목록에서 빠짐', hiddenLeft === 0, String(hiddenLeft))
    check('QA1231 #C: 페이지 에러 없음', state.pageErrors.length === 0, state.pageErrors.join(' | '))
    await context.close()
  }
}

// ONLY=import 처럼 한 묶음만 돌려 디버깅할 수 있다 (배포 전에는 비워두고 전부 실행)
const ONLY = process.env.ONLY || ''
const run = (name) => !ONLY || ONLY === name

const browser = await chromium.launch()
try {
  if (run('desktop')) await desktopTests(browser)
  if (run('mobile')) await mobileTests(browser)
  if (run('legacy')) await legacyTests(browser)
  if (run('brand')) await brandAndShareTests(browser)
  if (run('sync')) await syncRetryTests(browser)
  if (run('record')) await recordTests(browser)
  if (run('recordsync')) await recordSyncTests(browser)
  if (run('arrival')) await seasonArrivalTests(browser)
  if (run('scroll')) await mobileScrollTests(browser)
  if (run('issues')) await issueTests(browser)
  if (run('kvlimit')) await kvRateLimitTests(browser)
  if (run('pair')) await featurePairTests(browser)
  if (run('gk')) await featureGkBenchDrop(browser)
  if (run('pairall')) await featurePairAllQuarters(browser)
  if (run('futsal')) await futsalTests(browser)
  if (run('futsallayout')) await futsalLayoutTests(browser)
  if (run('futsalbench')) await futsalBenchExpandTests(browser)
  if (run('qa1231')) await qa1231Tests(browser)
  if (run('import')) await rosterImportTests(browser, {
    check,
    makePage,
    exists,
    zoneToken,
    pitchToken,
    toastText,
    sleep,
    seedPlayers,
    SAMPLE_IMAGE,
  })
} finally {
  await browser.close()
}

console.log(`\n결과: ${passed} 통과, ${failed} 실패`)
if (failures.length) console.log(`실패 항목:\n- ${failures.join('\n- ')}`)
process.exit(failed ? 1 : 0)
