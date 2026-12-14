// 동기화 큐 단위 테스트 — 재시도 정책(#19), 대기 큐 보존 형식(#19),
// KV 초당 1회 쓰기 제한 대응(연타 429 방지: 1초 간격 직렬화 + 대기분 병합)
import assert from 'node:assert'
import {
  MAX_MERGED_OPS,
  PENDING_QUEUE_KEY,
  REMOTE_HOLD_MS,
  SYNC_COALESCE_MS,
  WRITE_MAX_WAIT_MS,
  WRITE_MIN_INTERVAL_MS,
  canMergePending,
  composePatch,
  enqueueCoalesced,
  nextWriteWait,
  parsePending,
  retryDelay,
  serializePending,
} from '../src/sync.js'

// 서버(Worker deepMerge)와 같은 규칙으로 패치를 적용한다: 객체 재귀 병합, null 삭제, 배열·원시값 교체.
function deepMerge(target, patch) {
  for (const key of Object.keys(patch)) {
    const value = patch[key]
    if (value === null) delete target[key]
    else if (value && typeof value === 'object' && !Array.isArray(value) &&
      target[key] && typeof target[key] === 'object' && !Array.isArray(target[key])) {
      deepMerge(target[key], value)
    } else target[key] = JSON.parse(JSON.stringify(value))
  }
  return target
}

let passed = 0
let failed = 0
function check(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`PASS  ${name}`)
  } catch (e) {
    failed += 1
    console.log(`FAIL  ${name} — ${e.message}`)
  }
}

check('#19 재시도는 횟수 제한이 없다 (8회 뒤에도 계속, 간격만 늘어남)', () => {
  let previous = 0
  for (let n = 1; n <= 40; n += 1) {
    const d = retryDelay(n)
    assert(Number.isFinite(d) && d > 0, `retryDelay(${n}) = ${d}`)
    assert(d <= 30000, `상한 30초: ${d}`)
    assert(d >= previous || d === 30000, `간격이 줄지 않는다: ${previous} → ${d}`)
    previous = d
  }
  // 8회 근처에서도 멈추지 않고 값이 정해진다 (예전 코드는 8회에서 포기했다)
  assert(retryDelay(8) >= 2500)
  assert(retryDelay(9) <= 30000)
  assert(retryDelay(100) <= 30000)
})

check('#19 대기 큐 직렬화: 함수·플래그 없이 필요한 값만 남는다', () => {
  const raw = serializePending([
    {
      id: 'm1',
      date: '2026-12-13',
      patch: { quarters: [] },
      ops: [{ type: 'stat', quarter: 0, playerId: 'a', field: 'g', delta: 1 }],
      roster: null,
      players: [{ id: 'a' }],
      retries: 3,
      matchDone: false,
    },
  ])
  const parsed = JSON.parse(raw)
  assert.equal(parsed.length, 1)
  assert.deepEqual(Object.keys(parsed[0]).sort(), ['date', 'id', 'ops', 'patch', 'roster'])
  assert.equal(raw.includes('matchDone'), false)
})

check('#19 새로고침 뒤 큐 복원: 다시 보낼 수 있는 형태로 돌아온다', () => {
  const raw = serializePending([{ id: 'm1', date: '2026-12-13', ops: [{ type: 'opponentScore', quarter: 0, delta: 1 }] }])
  const queue = parsePending(raw)
  assert.equal(queue.length, 1)
  assert.equal(queue[0].id, 'm1')
  assert.equal(queue[0].date, '2026-12-13')
  assert.equal(queue[0].matchDone, false)
  assert.equal(queue[0].rosterDone, false)
  // 예전 /state 스냅샷은 새로고침 뒤 다시 보내지 않는다
  assert.equal(queue[0].legacyDone, true)
  assert.equal(queue[0].players, null)
})

check('#19 깨진 저장값·잘못된 날짜는 무시한다', () => {
  assert.deepEqual(parsePending('not json'), [])
  assert.deepEqual(parsePending('{"a":1}'), [])
  const queue = parsePending(
    JSON.stringify([
      { id: 'ok', date: '2026-12-13', patch: { opponent: 'X' } },
      { id: 'bad', date: '2026-13-40', patch: { opponent: 'Y' } },
      { date: '2026-12-13' },
    ]),
  )
  assert.equal(queue.length, 1)
  assert.equal(queue[0].id, 'ok')
})

check('#17 편집 보류 시간은 4초, 저장 키 이름 고정', () => {
  assert.equal(REMOTE_HOLD_MS, 4000)
  assert.equal(PENDING_QUEUE_KEY, 'nsal-board-pending-v1')
})

// ---------------------------------------------------------------------------
// KV 초당 1회 쓰기 제한 — 연타 429 방지
// ---------------------------------------------------------------------------

check('KV 저장 간격은 1초 이상, 연타 병합 대기는 그보다 짧다', () => {
  assert(WRITE_MIN_INTERVAL_MS >= 1000, String(WRITE_MIN_INTERVAL_MS))
  assert(SYNC_COALESCE_MS > 0 && SYNC_COALESCE_MS < WRITE_MIN_INTERVAL_MS)
})

check('한 번도 저장한 적 없으면 바로 보낸다', () => {
  assert.equal(nextWriteWait(0, 1000), 0)
  assert.equal(nextWriteWait(undefined, 1000), 0)
})

check('방금 저장했으면 1초가 지날 때까지 기다린다', () => {
  const now = 100000
  assert.equal(nextWriteWait(now, now), WRITE_MIN_INTERVAL_MS)
  assert.equal(nextWriteWait(now, now + 400), WRITE_MIN_INTERVAL_MS - 400)
  assert.equal(nextWriteWait(now, now + WRITE_MIN_INTERVAL_MS), 0)
  // 1초가 지난 뒤에는 기다리지 않는다 (연타가 아니라면 저장이 늦어지지 않는다)
  assert.equal(nextWriteWait(now, now + 5000), 0)
})

check('기기 시계가 뒤로 점프해도 대기는 상한을 넘지 않는다', () => {
  const now = 1000000
  // 마지막 저장 시각이 한 시간 뒤(시계가 뒤로 점프한 상황)여도 저장이 멈추지 않는다
  const wait = nextWriteWait(now + 3600 * 1000, now)
  assert.equal(wait, WRITE_MAX_WAIT_MS)
  assert(WRITE_MAX_WAIT_MS <= 10000, String(WRITE_MAX_WAIT_MS))
})

check('연타 저장 시각을 재현: 연속 요청 간격이 항상 1초 이상', () => {
  // 큐에 5개가 쌓였을 때 실제로 보내는 시각을 흉내 낸다
  let lastWriteAt = 0
  let now = 5000
  const sentAt = []
  for (let i = 0; i < 5; i += 1) {
    now += nextWriteWait(lastWriteAt, now)
    sentAt.push(now)
    lastWriteAt = now
    now += 12 // 응답을 받는 데 걸리는 시간(작게 가정)
  }
  for (let i = 1; i < sentAt.length; i += 1) {
    assert(sentAt[i] - sentAt[i - 1] >= 1000, sentAt.join(','))
  }
})

check('패치 합성: P1 뒤 P2 를 한 번에 적용해도 결과가 같다', () => {
  const base = {
    date: '2026-12-15',
    opponent: '동선FC',
    attendance: { a: 1, b: 2 },
    quarters: [
      { positions: { a: { x: 10, y: 60 } }, opponentScore: 0, stats: {}, playOverride: {} },
      { positions: {}, opponentScore: 0, stats: {}, playOverride: {} },
      { positions: {}, opponentScore: 0, stats: {}, playOverride: {} },
      { positions: {}, opponentScore: 0, stats: {}, playOverride: {} },
    ],
  }
  // 1) 위치 추가 + 상대 점수  2) 위치 이동 + 선수 삭제 + 배열(quarters) 통째 교체
  const p1 = { quarters: [{ positions: { a: { x: 10, y: 60 }, b: { x: 50, y: 70 } }, opponentScore: 1 }] }
  const p2 = {
    opponent: '새상대',
    quarters: [{ positions: { a: { x: 30, y: 80 }, b: { x: 50, y: 70 } }, opponentScore: 3 }],
  }
  const stepwise = deepMerge(deepMerge(JSON.parse(JSON.stringify(base)), p1), p2)
  const atOnce = deepMerge(JSON.parse(JSON.stringify(base)), composePatch(p1, p2))
  assert.deepEqual(atOnce, stepwise)
})

check('패치 합성: 키 삭제(null)와 다시 넣기가 순서대로 반영된다', () => {
  const base = { a: 1, nested: { x: 1, y: 2 } }
  const p1 = { a: null, nested: { x: 9 } }
  const p2 = { a: 5 }
  const stepwise = deepMerge(deepMerge(JSON.parse(JSON.stringify(base)), p1), p2)
  const atOnce = deepMerge(JSON.parse(JSON.stringify(base)), composePatch(p1, p2))
  assert.deepEqual(atOnce, stepwise)
  assert.equal(atOnce.a, 5)
  assert.equal(atOnce.nested.x, 9)
})

check('패치 합성: 원시값·배열은 뒤 패치가 통째로 바꾼다', () => {
  assert.deepEqual(composePatch({ a: 1 }, { a: 2 }), { a: 2 })
  assert.deepEqual(composePatch({ a: [1, 2] }, { a: [3] }), { a: [3] })
  assert.equal(composePatch(undefined, { a: 1 }).a, 1)
  assert.equal(composePatch({ a: 1 }, undefined).a, 1)
})

check('연타 병합: 보내지 않은 항목의 증감 연산이 순서대로 합쳐진다', () => {
  const makeId = (() => {
    let n = 0
    return () => `id${++n}`
  })()
  const op = (delta) => [{ type: 'opponentScore', quarter: 0, delta }]
  let queue = []
  queue = enqueueCoalesced(queue, { date: '2026-12-15', patch: null, ops: op(1), roster: null, players: [{ id: 'a' }] }, makeId)
  const firstId = queue[0].id
  queue = enqueueCoalesced(queue, { date: '2026-12-15', patch: null, ops: op(1), roster: null, players: [{ id: 'a' }, { id: 'b' }] }, makeId)
  assert.equal(queue.length, 1, '연타는 한 항목으로 합쳐진다')
  assert.equal(queue[0].id, firstId)
  assert.deepEqual(queue[0].ops.map((o) => o.delta), [1, 1])
  assert.equal(queue[0].players.length, 2, '레거시 스냅샷은 최신 것으로')
  assert.equal(queue[0].retries, 0)
})

check('연타 병합: 패치도 합쳐져 마지막 화면 상태가 서버에 남는다', () => {
  let queue = []
  const makeId = () => 'id'
  queue = enqueueCoalesced(queue, { date: '2026-12-15', patch: { opponent: 'A' }, roster: null, players: [] }, makeId)
  queue = enqueueCoalesced(queue, { date: '2026-12-15', patch: { opponent: 'B', quarters: [{ opponentScore: 2 }] }, roster: null, players: [] }, makeId)
  assert.equal(queue.length, 1)
  assert.deepEqual(queue[0].patch, { opponent: 'B', quarters: [{ opponentScore: 2 }] })
})

check('연타 병합: 보내는 중이거나 이미 보낸 항목에는 합치지 않는다', () => {
  const makeId = () => 'new'
  const sending = [{ id: 'a', date: '2026-12-15', ops: [{ type: 'opponentScore', quarter: 0, delta: 1 }], sending: true }]
  assert.equal(enqueueCoalesced(sending, { date: '2026-12-15', ops: [{ type: 'opponentScore', quarter: 0, delta: 1 }] }, makeId).length, 2)
  const attempted = [{ id: 'a', date: '2026-12-15', attempted: true, ops: [] }]
  assert.equal(enqueueCoalesced(attempted, { date: '2026-12-15', ops: [] }, makeId).length, 2)
  const restored = parsePending(JSON.stringify([{ id: 'a', date: '2026-12-15', ops: [{ type: 'opponentScore', quarter: 0, delta: 1 }] }]))
  assert.equal(canMergePending(restored[0]), false, '새로고친 뒤 되살린 항목은 중복 위험이 있어 합치지 않는다')
})

check('연타 병합: 날짜가 다르면 따로 보낸다', () => {
  const makeId = () => 'id'
  let queue = enqueueCoalesced([], { date: '2026-12-15', patch: { opponent: 'A' }, players: [] }, makeId)
  queue = enqueueCoalesced(queue, { date: '2026-12-16', patch: { opponent: 'B' }, players: [] }, makeId)
  assert.deepEqual(queue.map((q) => q.date), ['2026-12-15', '2026-12-16'])
})

check('연타 병합: 증감 연산이 한 요청 상한을 넘으면 새 항목으로 보낸다', () => {
  const makeId = () => 'id'
  const many = Array.from({ length: MAX_MERGED_OPS }, () => ({ type: 'opponentScore', quarter: 0, delta: 1 }))
  let queue = enqueueCoalesced([], { date: '2026-12-15', ops: many, players: [] }, makeId)
  assert.equal(queue.length, 1)
  queue = enqueueCoalesced(queue, { date: '2026-12-15', ops: [{ type: 'opponentScore', quarter: 0, delta: 1 }], players: [] }, makeId)
  assert.equal(queue.length, 2, '상한을 넘기면 새 항목(Worker MAX_OPS=100 초과 방지)')
})

check('보내는 중 표시(sending)는 브라우저 저장값에 남지 않는다', () => {
  const raw = serializePending([{ id: 'm1', date: '2026-12-15', patch: { opponent: 'A' }, sending: true, attempted: true }])
  assert.equal(raw.includes('sending'), false)
  assert.equal(raw.includes('attempted'), false)
})

console.log(`\n결과: ${passed} 통과, ${failed} 실패`)
process.exit(failed ? 1 : 0)
