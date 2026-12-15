// QA 6건 회귀 테스트 (로컬 전용 — KV 쓰기 없음)
//   node tests/qa-fixes.test.mjs

import assert from 'node:assert'
import { readFileSync } from 'node:fs'
import { applyFutsalStat, emptyFutsal, roundScore, standings, withTeam } from '../src/futsal.js'
import { futsalAttendCount } from '../src/capture.js'
import { normalizeMatch, seasonStats } from '../src/record.js'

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

const appSrc = readFileSync(new URL('../src/App.jsx', import.meta.url), 'utf8')
const matchStripSrc = readFileSync(new URL('../src/MatchStrip.jsx', import.meta.url), 'utf8')
const captureSrc = readFileSync(new URL('../src/capture.js', import.meta.url), 'utf8')

check('QA #1: 풋살 선수 골 증감이 팀 점수·전적에 자동 합산된다', () => {
  let f = withTeam(withTeam(emptyFutsal(), 'p1', 'A'), 'p2', 'B')
  f = applyFutsalStat(f, 0, 'p1', 'g', 1)
  assert.equal(roundScore(f.rounds[0], 'A'), 1)
  assert.equal(standings(f).A.win, 1)
  assert.equal(standings(f).B.loss, 1)
  assert(appSrc.includes('applyFutsalStat('), 'App.jsx must use applyFutsalStat')
})

check('QA #2: 날짜 입력은 타이핑 중 즉시 이동하지 않고 blur/Enter/완성 형식에서 커밋한다', () => {
  assert(matchStripSrc.includes('dateDraft'), 'MatchStrip.jsx must buffer dateDraft')
  assert(matchStripSrc.includes('commitDate'), 'MatchStrip.jsx must commitDate on blur/Enter')
  assert(matchStripSrc.includes('onBlur'), 'MatchStrip.jsx date input must handle onBlur')
  assert(matchStripSrc.includes("e.key === 'Enter'"), 'MatchStrip.jsx date input must handle Enter')
  assert(matchStripSrc.includes('dateTypingRef'), 'MatchStrip.jsx must defer navigation while typing')
})

check('QA #3: 풋살 이미지 헤더는 팀 배정 전에도 실제 참석 인원을 표시한다', () => {
  const roster = [{ id: 'p1', name: '가' }, { id: 'p2', name: '나' }]
  const match = { attendance: { p1: 1, p2: 2 } }
  assert.equal(futsalAttendCount(match, roster, emptyFutsal()), 2)
  assert(captureSrc.includes('futsalAttendCount(match, roster, futsal)'), 'capture.js must use futsalAttendCount')
})

check('QA #4: 토스트 오타 앞로가 없고 앞으로를 사용한다', () => {
  assert(!appSrc.includes("'앞'}로"), 'typo 앞로 must not exist')
  assert(appSrc.includes("'뒤로' : '앞으로'"), 'App.jsx must use 앞으로')
})

check('QA #5: 시즌 통계에서 풋살/11:11 골·출전이 있는 행은 출석 0이 되지 않는다', () => {
  const roster = [{ id: 'p1', name: '풋살' }, { id: 'p2', name: '필드' }]
  const m = normalizeMatch({
    date: '2026-06-01',
    attendance: {},
    quarters: [{ stats: { p2: { g: 1, a: 0 } } }],
    futsal: {
      teams: { A: [], B: [], C: [] },
      rounds: [{ home: 'A', away: 'B', score: { A: 1, B: 0 }, stats: { p1: { g: 1, a: 0 } } }],
    },
  })
  const rows = seasonStats([m], roster)
  for (const r of rows) {
    if (r.play > 0 || r.g > 0 || r.a > 0) {
      assert(r.attended >= 1, `${r.name} has stats but attended=${r.attended}`)
    }
  }
})

check('QA #6: window.confirm 을 제거하고 앱 내 확인 모달(confirm-dialog)을 사용한다', () => {
  assert(!appSrc.includes('window.confirm('), 'App.jsx must not call window.confirm')
  assert(appSrc.includes('data-testid="confirm-dialog"'), 'App.jsx must render confirm-dialog')
  assert(appSrc.includes('data-testid="confirm-ok"'), 'App.jsx must render confirm-ok')
  assert(appSrc.includes('data-testid="confirm-cancel"'), 'App.jsx must render confirm-cancel')
})

console.log(`\n결과: ${passed} 통과, ${failed} 실패`)
process.exit(failed ? 1 : 0)
