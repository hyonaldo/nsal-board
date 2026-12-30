// 2026-12-31 QA 루프에서 찾은 버그 회귀 테스트 (로컬 전용 — KV 쓰기 없음)
//   node tests/qa-1231.test.mjs
//
//  #A 교체 페어: 다른 쿼터에서 한 선수가 불참이 되면 남은 짝이 작전판에서 사라지던 버그
//  #B '!' 경고(recordedIds): 풋살에서만 골/어시를 남긴 선수를 빠뜨리던 버그
//  #C 명단 업로드: 숨김(은퇴) 선수와 같은 이름이 다시 나오면 새 말을 만들어 통계가 두 줄로 갈라지던 버그

import assert from 'node:assert'
import { applyPlayersToRecord, emptyMatch, normalizeMatch, playValue, recordedIds, normalizeRoster } from '../src/record.js'
import { emptyFutsal, applyFutsalStat, withTeam } from '../src/futsal.js'
import { buildImportPlan } from '../src/rosterImport.js'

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

check('#A 한 선수가 다른 쿼터에서 불참이 되면 교체 페어는 풀리고 남은 선수가 1Q 로 뛴다', () => {
  // 1Q: base 와 sub 가 한 자리(교체 페어) — 이후 sub 가 불참이 됐다(2Q 에서 불참으로 옮긴 상황)
  const raw = {
    date: '2026-12-14',
    attendance: { base: 1, sub: 2, other: 3 },
    quarters: [
      { positions: { base: { x: 50, y: 78 }, sub: { x: 50, y: 78 }, other: { x: 20, y: 90 } }, pairs: [['base', 'sub']] },
      { positions: { base: { x: 50, y: 78 }, sub: { x: 50, y: 78 } }, pairs: [['base', 'sub']] },
    ],
  }
  const roster = [
    { id: 'base', name: '기준', guest: false, hidden: false },
    { id: 'sub', name: '교체', guest: false, hidden: false },
    { id: 'other', name: '다른', guest: false, hidden: false },
  ]
  const m0 = normalizeMatch(raw, '2026-12-14')
  assert.deepEqual(m0.quarters[0].pairs, [['base', 'sub']])
  assert.equal(playValue(m0, 0, 'sub'), 0.5)

  // 2Q 를 보다가 sub 를 불참으로 이동 (applyPlayersToRecord 는 현재 쿼터 배치만 지운다)
  const players = roster.map((r) => ({ ...r, group: r.id === 'sub' ? 'absent' : 'attending', pos: r.id === 'base' ? { x: 50, y: 78 } : null }))
  const { match: m1 } = applyPlayersToRecord(roster, raw, players, 1)

  // 1Q: 페어는 풀리고 base 가 그 자리에 서서 1Q 를 뛴다 (예전에는 sub 가 짝으로 남아 base 가 작전판에서 사라졌다)
  assert.deepEqual(m1.quarters[0].pairs, [], '1Q stale pair must be dropped')
  assert.deepEqual(m1.quarters[0].positions.base, { x: 50, y: 78 })
  assert.equal(playValue(m1, 0, 'base'), 1)
  assert.equal(m1.quarters[0].sub, undefined)
  // 2Q 는 curr quarter 라 sub 배치가 지워지고 페어도 없다
  assert.equal(m1.quarters[1].positions.sub, undefined)
  assert.deepEqual(m1.quarters[1].pairs, [])
})

check('#A 두 선수가 다 참석한 교체 페어는 그대로 유지된다', () => {
  const m = normalizeMatch({
    date: '2026-12-14',
    attendance: { base: 1, sub: 2 },
    quarters: [{ positions: { base: { x: 50, y: 78 }, sub: { x: 50, y: 78 } }, pairs: [['base', 'sub']] }],
  }, '2026-12-14')
  assert.deepEqual(m.quarters[0].pairs, [['base', 'sub']])
  assert.equal(playValue(m, 0, 'base'), 0.5)
  assert.equal(playValue(m, 0, 'sub'), 0.5)
})

check('#B 풋살에서만 골/어시를 남긴 선수도 기록 있는 선수로 본다 (불참 경고 "!")', () => {
  const m = emptyMatch('2026-12-31')
  m.attendance = { p2: 1 }
  m.futsal = withTeam(withTeam(emptyFutsal(), 'p1', 'A'), 'p2', 'B')
  m.futsal = applyFutsalStat(m.futsal, 0, 'p1', 'g', 2)
  m.futsal = applyFutsalStat(m.futsal, 1, 'p3', 'a', 1)
  const ids = recordedIds(m)
  assert(ids.has('p1'), 'futsal scorer must be recorded')
  assert(ids.has('p3'), 'futsal assist only must be recorded')
  assert(!ids.has('p2'), 'no record → not recorded')
})

check('#C 명단 업로드: 숨김(은퇴) 선수와 같은 이름이 나오면 새 말을 만들지 않고 복원한다', () => {
  const players = [
    { id: 'a1', name: '현준', group: 'attending', guest: false, pos: null },
    { id: 'a2', name: '효균', group: 'attending', guest: false, pos: null },
  ]
  const hiddenRoster = [
    { id: 'att-3', name: '윤제', guest: false, hidden: true },
    { id: 'att-1', name: '승우', guest: false, hidden: true },
  ]
  const plan = buildImportPlan(players, { attending: ['박윤제', '현준'], absent: ['한승우'] }, hiddenRoster)
  assert.equal(plan.stats.restored, 2, 'restored count')
  assert.equal(plan.stats.added, 0, 'must not create duplicate members')
  const restoredY = plan.next.find((p) => p.id === 'att-3')
  const restoredS = plan.next.find((p) => p.id === 'att-1')
  assert(restoredY && restoredY.group === 'attending', '윤제 restored as attending')
  assert(restoredS && restoredS.group === 'absent', '승우 restored as absent')
  assert.equal(plan.next.filter((p) => p.name === '윤제').length, 1, 'no duplicate name token')
})

check('#C 명단에 없는 이름은 예전처럼 새 회원으로 추가된다', () => {
  const players = [{ id: 'a1', name: '현준', group: 'attending', guest: false, pos: null }]
  const hiddenRoster = [{ id: 'att-3', name: '윤제', guest: false, hidden: true }]
  const plan = buildImportPlan(players, { attending: ['새롬'], absent: [] }, hiddenRoster)
  assert.equal(plan.stats.added, 1)
  assert.equal(plan.stats.restored, 0)
  assert(plan.next.some((p) => p.name === '새롬'))
})

check('#C 숨김 선수 목록을 안 넘기는 예전 호출도 그대로 동작한다', () => {
  const players = [{ id: 'a1', name: '현준', group: 'attending', guest: false, pos: null }]
  const plan = buildImportPlan(players, { attending: ['윤제'], absent: [] })
  assert.equal(plan.stats.added, 1)
  assert.equal(plan.stats.restored, 0)
})

check('#C normalizeRoster: 숨김 선수는 hidden=true 로 남고, 복원 시 hidden=false 로 돌아온다', () => {
  const roster = normalizeRoster([{ id: 'att-3', name: '윤제', guest: false, hidden: true }])
  assert.equal(roster[0].hidden, true)
  // addPlayer 복원 경로: players 목록에 숨김 선수의 id 를 넣으면 applyPlayersToRecord 가 hidden=false 로 되살린다
  const match = emptyMatch('2026-12-31')
  const { roster: nextRoster, match: nextMatch } = applyPlayersToRecord(
    roster,
    match,
    [{ id: 'att-3', name: '윤제', guest: false, group: 'attending', pos: null }],
    0,
  )
  assert.equal(nextRoster[0].hidden, false)
  assert.equal(nextMatch.attendance['att-3'], 1)
})

console.log(`\n결과: ${passed} 통과, ${failed} 실패`)
process.exit(failed ? 1 : 0)
