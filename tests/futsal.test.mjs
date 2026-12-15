// 풋살 모드 단위 테스트 (3팀 배정 · 6쿼터 대진/스코어 · 전적 · 시즌 합산)
//   node tests/futsal.test.mjs

import {
  FUTSAL_CRACK_NAMES,
  FUTSAL_OLD_NAMES,
  FUTSAL_ROUNDS,
  applyFutsalStat,
  emptyFutsal,
  futsalHasData,
  futsalTotals,
  futsalTotalsAll,
  normalizeFutsal,
  randomTeams,
  rankedTeams,
  roundScore,
  setRoundPairing,
  specialGroupOf,
  standings,
  teamOf,
  withTeam,
} from '../src/futsal.js'
import { normalizeMatch, seasonCsv, seasonStats } from '../src/record.js'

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
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b)

console.log('== 기본 구조 ==')
const empty = emptyFutsal()
check('빈 상태: 6쿼터', empty.rounds.length === FUTSAL_ROUNDS)
check(
  '기본 대진 로테이션 (A·B → B·C → C·A → A·B → B·C → C·A)',
  eq(empty.rounds.map((r) => [r.home, r.away]), [
    ['A', 'B'],
    ['B', 'C'],
    ['C', 'A'],
    ['A', 'B'],
    ['B', 'C'],
    ['C', 'A'],
  ]),
  JSON.stringify(empty.rounds.map((r) => [r.home, r.away])),
)
check('빈 팀 3개', eq(Object.keys(empty.teams), ['A', 'B', 'C']) && empty.teams.A.length === 0)
check('기록 없음 판정', futsalHasData(empty) === false)

console.log('\n== 정규화 ==')
const messy = normalizeFutsal(
  {
    teams: { A: ['p1', 'p2', 'p1', 'ghost'], B: ['p2', 'p3'], C: [] },
    rounds: [
      { home: 'A', away: 'B', score: { A: 3, B: 1 }, stats: { p1: { g: 2, a: 1 }, ghost: { g: 1 } } },
      { home: 'C', away: 'C', score: { C: 5 } },
      { home: 'X', away: 'Y' },
      null,
    ],
  },
  new Set(['p1', 'p2', 'p3']),
)
check('같은 선수가 두 팀에 있으면 앞 팀만', eq(messy.teams.A, ['p1', 'p2']) && eq(messy.teams.B, ['p3']))
check('참석하지 않은 선수는 팀에서 제외', !messy.teams.A.includes('ghost'))
check('라운드 6개로 맞춤', messy.rounds.length === FUTSAL_ROUNDS)
check('같은 팀끼리 대진은 다른 팀으로 교정', messy.rounds[1].home !== messy.rounds[1].away)
check('알 수 없는 팀 이름은 기본 로테이션으로', messy.rounds[2].home === 'C' && messy.rounds[2].away === 'A')
check('점수 보존', messy.rounds[0].score.A === 3 && messy.rounds[0].score.B === 1)
check('명단에 없는 id 의 기록도 지우지 않는다 (기록 보존)', messy.rounds[0].stats.ghost?.g === 1)

console.log('\n== 랜덤 3팀 배정 ==')
const nine = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i']
const t9 = randomTeams(nine)
check(
  '9명 → 3/3/3',
  t9.A.length === 3 && t9.B.length === 3 && t9.C.length === 3,
  JSON.stringify(t9),
)
const t10 = randomTeams([...nine, 'j'])
check('10명 → 4/3/3', [t10.A.length, t10.B.length, t10.C.length].join(',') === '4,3,3', JSON.stringify(t10))
check(
  '중복·누락 없음',
  eq([...t9.A, ...t9.B, ...t9.C].sort(), [...nine].sort()),
)
const seeded = randomTeams(nine, () => 0)
check('랜덤 함수 주입(결정적)', eq(seeded, randomTeams(nine, () => 0)))

console.log('\n== 드래그 이동 (withTeam) ==')
const base = { teams: { A: ['p1', 'p2'], B: ['p3'], C: [] }, rounds: emptyFutsal().rounds }
const moved = withTeam(base, 'p1', 'C')
check('A→C 이동', eq(moved.teams.A, ['p2']) && eq(moved.teams.C, ['p1']))
check('다른 팀에서 빠짐', !moved.teams.B.includes('p1'))
check('팀에서 빼기', eq(withTeam(moved, 'p1', null).teams.C, []))
check('소속 조회', teamOf(moved, 'p1') === 'C' && teamOf(moved, 'p3') === 'B' && teamOf(moved, 'zz') === null)
check('원본 불변', eq(base.teams.A, ['p1', 'p2']))

console.log('\n== 6쿼터 결과 → A·B·C 전적 ==')
const played = emptyFutsal()
played.rounds = played.rounds.map((r, i) => {
  const scores = [
    { A: 3, B: 1 }, // 1Q A승
    { B: 2, C: 2 }, // 2Q 무
    { C: 0, A: 2 }, // 3Q A승
    { A: 1, B: 4 }, // 4Q B승
    { B: 3, C: 1 }, // 5Q B승
    { C: 2, A: 1 }, // 6Q C승
  ][i]
  return { ...r, score: scores }
})
const table = standings(played)
check('A: 4경기 2승 0무 2패 득7 실7 승점6',
  table.A.played === 4 && table.A.win === 2 && table.A.draw === 0 && table.A.loss === 2 &&
    table.A.goalsFor === 7 && table.A.goalsAgainst === 7 && table.A.points === 6,
  JSON.stringify(table.A))
check('B: 4경기 2승 1무 1패 득10 실7 승점7',
  table.B.played === 4 && table.B.win === 2 && table.B.draw === 1 && table.B.loss === 1 &&
    table.B.goalsFor === 10 && table.B.goalsAgainst === 7 && table.B.points === 7,
  JSON.stringify(table.B))
check('C: 4경기 1승 1무 2패 득5 실8 승점4',
  table.C.played === 4 && table.C.win === 1 && table.C.draw === 1 && table.C.loss === 2 &&
    table.C.goalsFor === 5 && table.C.goalsAgainst === 8 && table.C.points === 4,
  JSON.stringify(table.C))
check('순위: B > A > C', eq(rankedTeams(played).map((r) => r.team), ['B', 'A', 'C']))

const untouched = emptyFutsal()
check('0:0 만 있는 쿼터는 경기 수에 안 들어감', standings(untouched).A.played === 0)
const drawWithStats = emptyFutsal()
drawWithStats.rounds[0].stats = { p1: { g: 0, a: 1 } }
check('0:0 이지만 기록이 있으면 무승부로 집계', standings(drawWithStats).A.draw === 1)

console.log('\n== 대진 변경 ==')
const r0 = { home: 'A', away: 'B', score: { A: 2, B: 1 }, stats: {} }
const changed = setRoundPairing(r0, 'A', 'C')
check('A·B → A·C, A 점수 유지', changed.home === 'A' && changed.away === 'C' && changed.score.A === 2 && changed.score.C === 0)
check('같은 팀끼리는 변경 없음', setRoundPairing(r0, 'A', 'A') === r0)
check('roundScore 기본 0', roundScore({}, 'A') === 0)

console.log('\n== 골·어시 합계 ==')
const stats = emptyFutsal()
stats.rounds[0].stats = { p1: { g: 2, a: 0 }, p2: { g: 0, a: 1 } }
stats.rounds[1].stats = { p1: { g: 1, a: 1 } }
check('선수 합계', eq(futsalTotals(stats, 'p1'), { g: 3, a: 1 }))
check('전체 합계', futsalTotalsAll(stats).size === 2 && futsalTotalsAll(stats).get('p2').a === 1)
check('기록 없으면 0', eq(futsalTotals(stats, 'p9'), { g: 0, a: 0 }))

console.log('\n== 경기 데이터와의 결합 ==')
const roster = [
  { id: 'p1', name: '효균', guest: false, hidden: false },
  { id: 'p2', name: '현준', guest: false, hidden: false },
  { id: 'p3', name: '종혁', guest: false, hidden: false },
]
const match = normalizeMatch(
  {
    date: '2026-12-16',
    opponent: 'NSAL',
    attendance: { p1: 1, p2: 2 },
    quarters: [],
    futsal: {
      teams: { A: ['p1', 'p3'], B: ['p2'], C: [] },
      rounds: [{ home: 'A', away: 'B', score: { A: 2, B: 0 }, stats: { p1: { g: 2, a: 0 }, p3: { g: 0, a: 1 } } }],
    },
  },
  '2026-12-16',
)
check('경기에 풋살 데이터가 붙는다', Boolean(match.futsal) && match.futsal.rounds.length === 6)
check('불참(p3)은 팀에서 빠진다', eq(match.futsal.teams.A, ['p1']))
check('불참이어도 이미 남긴 골 기록은 유지', match.futsal.rounds[0].stats.p3?.a === 1)
check('11:11 쿼터 4개는 그대로', match.quarters.length === 4)

const noFutsal = normalizeMatch({ date: '2026-12-16', attendance: {}, quarters: [] }, '2026-12-16')
check('풋살을 안 쓴 경기에는 futsal 키를 만들지 않는다', !('futsal' in noFutsal))

console.log('\n== 시즌 통계·CSV 합산 ==')
const season = [
  normalizeMatch(
    {
      date: '2026-12-16',
      opponent: 'NSAL',
      attendance: { p1: 1, p2: 2 },
      quarters: [],
      futsal: { teams: { A: ['p1'], B: ['p2'], C: [] }, rounds: [{ home: 'A', away: 'B', score: { A: 3, B: 1 }, stats: { p1: { g: 3, a: 0 }, p2: { g: 1, a: 2 } } }] },
    },
    '2026-12-16',
  ),
]
const rows = seasonStats(season, roster)
const byName = (n) => rows.find((r) => r.name === n)
check('풋살 골이 시즌 통계에 더해진다', byName('효균').g === 3, JSON.stringify(byName('효균')))
check('풋살 어시도 더해진다', byName('현준').a === 2, JSON.stringify(byName('현준')))
const csv = seasonCsv('2026', season, roster)
check('CSV 머리글은 그대로', csv.split('\r\n')[1] === '이름,용병,출석,출전(Q),골,어시,평균 도착순서,1등 도착')
check('CSV 에 풋살 골 반영', csv.includes('효균,,1,0,3,0,1.0,1'), csv.split('\r\n')[2])


console.log('\n== 랜덤 3팀 배정: 크랙·올드 분산 ==')
// 2026-12-14 IMG_5257 명단(참석 18명) 그대로 — 크랙 4명(성민·윤제·유진·동균), 올드 5명(정욱·무영·효균·영호·성구)
const NSAL18 = ['완기', '정욱', '성민', '무영', '건욱', '효균', '동영', '정우', '윤제',
  '영호', '준영', '종혁', '유진', '현준', '도익', '성구', '동원', '동균']
check('크랙·올드 목록은 지시대로 6명씩', FUTSAL_CRACK_NAMES.length === 6 && FUTSAL_OLD_NAMES.length === 6)
check('두 글자 이름으로 판별 (성 붙은 이름도)', specialGroupOf('박효균') === 'old' && specialGroupOf('고준석') === 'crack')
check('크랙 6명 전부 crack', ['동균', '준석', '성민', '승우', '윤제', '유진'].every((n) => specialGroupOf(n) === 'crack'))
check('올드 6명 전부 old', ['효균', '무영', '정욱', '성구', '영호', '용호'].every((n) => specialGroupOf(n) === 'old'))
check('해당 없는 이름은 null', specialGroupOf('현준') === null && specialGroupOf('') === null)

const spread = (list) => Math.max(...list) - Math.min(...list)
const groupCounts = (teams, key, nameOf) =>
  ['A', 'B', 'C'].map((t) => teams[t].filter((id) => specialGroupOf(nameOf(id)) === key).length)

const names18 = new Map(NSAL18.map((n, i) => [`n${i}`, n]))
const ids18 = [...names18.keys()]
const byId18 = (id) => names18.get(id) || ''
let allBalanced = true
let allGroupsEven = true
let sawDifferent = false
let prev = JSON.stringify(randomTeams(ids18, Math.random, byId18))
for (let i = 0; i < 300; i += 1) {
  const teams = randomTeams(ids18, Math.random, byId18)
  const sizes = ['A', 'B', 'C'].map((t) => teams[t].length)
  if (sizes.join(',') !== '6,6,6') allBalanced = false
  if (spread(groupCounts(teams, 'crack', byId18)) > 1) allGroupsEven = false
  if (spread(groupCounts(teams, 'old', byId18)) > 1) allGroupsEven = false
  const all = ['A', 'B', 'C'].flatMap((t) => teams[t])
  if (new Set(all).size !== 18) allBalanced = false
  const cur = JSON.stringify(teams)
  if (cur !== prev) sawDifferent = true
  prev = cur
}
check('18명 → 항상 6/6/6 (중복·누락 없음)', allBalanced)
check('크랙·올드 팀별 인원 편차 최대 1명 (300회)', allGroupsEven)
check('매번 셔플되어 결과가 달라진다', sawDifferent)

const nineNames = new Map(['동균', '준석', '성민', '승우', '효균', '무영', '정욱', '성구', '영호'].map((n, i) => [`s${i}`, n]))
const nineIds = [...nineNames.keys()]
const t9g = randomTeams(nineIds, Math.random, (id) => nineNames.get(id))
check('9명(크랙 4·올드 5) → 3/3/3', ['A', 'B', 'C'].map((t) => t9g[t].length).join(',') === '3,3,3',
  JSON.stringify(t9g))
check('9명: 크랙 4명이 한 팀에 몰리지 않음 (2/1/1)', spread(groupCounts(t9g, 'crack', (id) => nineNames.get(id))) <= 1,
  JSON.stringify(groupCounts(t9g, 'crack', (id) => nineNames.get(id))))
check('9명: 올드 5명도 편차 1명 이내 (2/2/1)', spread(groupCounts(t9g, 'old', (id) => nineNames.get(id))) <= 1,
  JSON.stringify(groupCounts(t9g, 'old', (id) => nineNames.get(id))))

const tenNames = new Map([...NSAL18.slice(0, 9), '준석'].map((n, i) => [`t${i}`, n]))
const t10g = randomTeams([...tenNames.keys()], Math.random, (id) => tenNames.get(id))
check('10명 → 4/3/3 유지', ['A', 'B', 'C'].map((t) => t10g[t].length).sort().join(',') === '3,3,4',
  JSON.stringify(t10g))

console.log('== QA #1: 풋살 선수 골 → 팀 점수/전적 자동 합산 ==')
let fGoal = emptyFutsal()
fGoal = withTeam(fGoal, 'p1', 'A')
fGoal = withTeam(fGoal, 'p2', 'B')
// 1Q는 A vs B
fGoal = applyFutsalStat(fGoal, 0, 'p1', 'g', 1)
fGoal = applyFutsalStat(fGoal, 0, 'p1', 'g', 1)
fGoal = applyFutsalStat(fGoal, 0, 'p2', 'g', 1)
fGoal = applyFutsalStat(fGoal, 0, 'p1', 'a', 1) // 어시는 점수 안 바뀜
check('A팀 선수 2골 → 1Q A 점수 자동 2', roundScore(fGoal.rounds[0], 'A') === 2)
check('B팀 선수 1골 → 1Q B 점수 자동 1', roundScore(fGoal.rounds[0], 'B') === 1)
const stGoal = standings(fGoal)
check('A팀 전적 자동 반영: 1승 2득 1실 승점3',
  stGoal.A.played === 1 && stGoal.A.win === 1 && stGoal.A.goalsFor === 2 && stGoal.A.goalsAgainst === 1 && stGoal.A.points === 3,
  JSON.stringify(stGoal.A))
check('B팀 전적 자동 반영: 1패 1득 2실 승점0',
  stGoal.B.played === 1 && stGoal.B.loss === 1 && stGoal.B.goalsFor === 1 && stGoal.B.goalsAgainst === 2 && stGoal.B.points === 0,
  JSON.stringify(stGoal.B))
// 골 차감 시 팀 점수도 함께 감소
fGoal = applyFutsalStat(fGoal, 0, 'p1', 'g', -1)
check('골 -1 → A 점수 자동 1로 감소', roundScore(fGoal.rounds[0], 'A') === 1)
const stDraw = standings(fGoal)
check('1:1 동점 시 무승부(승점1)로 자동 갱신', stDraw.A.draw === 1 && stDraw.B.draw === 1 && stDraw.A.points === 1)

console.log('== QA #5: 시즌 통계 풋살 출석 일관성 ==')
const rosterQA5 = [
  { id: 'f1', name: '풋살득점', guest: false, hidden: false },
  { id: 'f2', name: '출석포함', guest: false, hidden: false },
]
const mQA5 = normalizeMatch({
  date: '2026-05-01',
  attendance: { f2: 1 },
  futsal: {
    teams: { A: ['f2'], B: [], C: [] },
    rounds: [
      { home: 'A', away: 'B', score: { A: 1, B: 0 }, stats: { f1: { g: 2, a: 0 }, f2: { g: 1, a: 0 } } },
    ],
  },
})
const statsQA5 = seasonStats([mQA5], rosterQA5)
const rf1 = statsQA5.find((r) => r.id === 'f1')
const rf2 = statsQA5.find((r) => r.id === 'f2')
check('풋살 골만 있고 attendance에 없어도 출석 1로 일관 표시', rf1?.attended === 1 && rf1?.g === 2, JSON.stringify(rf1))
check('이미 attendance에 있는 풋살 선수는 중복 집계 안 됨(출석 1)', rf2?.attended === 1 && rf2?.g === 1, JSON.stringify(rf2))

console.log(`\n결과: ${passed} 통과, ${failed} 실패`)
if (failures.length) console.log(`실패 항목:\n- ${failures.join('\n- ')}`)
process.exit(failed ? 1 : 0)
