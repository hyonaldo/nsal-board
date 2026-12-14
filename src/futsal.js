// 풋살 모드 데이터 모델 (3팀 배정 + 6쿼터 대진·스코어 + 골/어시)
//
// 11:11 하프코트 작전판(match.quarters 4개)과 완전히 분리해서 match.futsal 안에만 둔다.
//  → 1~4Q 배치·골/어시·교체 페어·GK 기록은 풋살 모드에서도 그대로 보존된다.
//
// match.futsal = {
//   teams: { A: [playerId...], B: [...], C: [...] },        // 참석 선수만
//   rounds: [ { home:'A', away:'B', score:{ A:0, B:0 }, stats:{ playerId:{g,a} } } x 6 ],
// }
//
// · 쿼터(라운드)마다 두 팀이 맞붙고, 그 라운드에 뛴 두 팀의 점수를 따로 적는다.
// · A/B/C 전적표는 6쿼터 결과로 자동 계산한다(승 3점·무 1점·패 0점).
// · 풋살 골/어시는 시즌 통계·CSV 에 함께 더해진다(record.js seasonStats).

export const FUTSAL_TEAMS = ['A', 'B', 'C']
export const FUTSAL_ROUNDS = 6

// 기본 대진 로테이션: 1Q A·B → 2Q B·C → 3Q C·A → 4Q A·B → 5Q B·C → 6Q C·A
export const FUTSAL_ROTATION = [
  ['A', 'B'],
  ['B', 'C'],
  ['C', 'A'],
  ['A', 'B'],
  ['B', 'C'],
  ['C', 'A'],
]

export const FUTSAL_TEAM_LABEL = { A: 'A팀', B: 'B팀', C: 'C팀' }

const clampInt = (n, min, max) => Math.max(min, Math.min(max, Math.round(Number(n) || 0)))

export function emptyFutsalRound(index = 0) {
  const [home, away] = FUTSAL_ROTATION[index % FUTSAL_ROTATION.length]
  return { home, away, score: { [home]: 0, [away]: 0 }, stats: {} }
}

export function emptyFutsal() {
  return {
    teams: { A: [], B: [], C: [] },
    rounds: Array.from({ length: FUTSAL_ROUNDS }, (_, i) => emptyFutsalRound(i)),
  }
}

// 저장/동기화 값 정리.
// attendanceIds 를 주면 참석하지 않은 선수는 팀·기록에서 뺀다(불참으로 바뀐 선수 정리).
export function normalizeFutsal(raw, attendanceIds = null) {
  const src = raw && typeof raw === 'object' ? raw : {}
  const teamsSrc = src.teams && typeof src.teams === 'object' ? src.teams : {}

  const seen = new Set()
  const teams = { A: [], B: [], C: [] }
  for (const team of FUTSAL_TEAMS) {
    const list = Array.isArray(teamsSrc[team]) ? teamsSrc[team] : []
    for (const id of list) {
      if (typeof id !== 'string' || !id || seen.has(id)) continue
      if (attendanceIds && !attendanceIds.has(id)) continue
      seen.add(id)
      teams[team].push(id)
    }
  }

  const roundsSrc = Array.isArray(src.rounds) ? src.rounds : []
  const rounds = Array.from({ length: FUTSAL_ROUNDS }, (_, i) => {
    const raw = roundsSrc[i] && typeof roundsSrc[i] === 'object' ? roundsSrc[i] : null
    const fallback = emptyFutsalRound(i)
    const home = FUTSAL_TEAMS.includes(raw?.home) ? raw.home : fallback.home
    let away = FUTSAL_TEAMS.includes(raw?.away) ? raw.away : fallback.away
    if (away === home) away = FUTSAL_TEAMS.find((t) => t !== home)
    const scoreSrc = raw?.score && typeof raw.score === 'object' ? raw.score : {}
    const stats = {}
    for (const [id, s] of Object.entries(raw?.stats || {})) {
      if (typeof id !== 'string' || !s || typeof s !== 'object') continue
      // 팀 배정은 참석자만 남기지만, 이미 남긴 골/어시 기록은 지우지 않는다
      // (참석→불참으로 옮겨도 기록이 조용히 사라지지 않게 — 11:11 기록과 같은 원칙)
      const g = clampInt(s.g, 0, 99)
      const a = clampInt(s.a, 0, 99)
      if (g || a) stats[id] = { g, a }
    }
    return {
      home,
      away,
      score: { [home]: clampInt(scoreSrc[home], 0, 99), [away]: clampInt(scoreSrc[away], 0, 99) },
      stats,
    }
  })

  return { teams, rounds }
}

// 선수 id → 소속 팀 ('A'|'B'|'C'|null)
export function teamOf(futsal, id) {
  if (!futsal) return null
  for (const team of FUTSAL_TEAMS) {
    if ((futsal.teams?.[team] || []).includes(id)) return team
  }
  return null
}

// 한 선수를 다른 팀으로 옮긴 새 상태 (다른 팀에서는 빠진다). team 이 null 이면 팀 없음.
export function withTeam(futsal, id, team) {
  const base = normalizeFutsal(futsal)
  const next = { teams: { A: [], B: [], C: [] }, rounds: base.rounds }
  for (const t of FUTSAL_TEAMS) next.teams[t] = base.teams[t].filter((x) => x !== id)
  if (team && FUTSAL_TEAMS.includes(team)) next.teams[team] = [...next.teams[team], id]
  return next
}

// 참석 인원을 A/B/C 에 최대한 균등하게 나눈다 (9명 → 3/3/3, 10명 → 4/3/3).
export function randomTeams(ids, random = Math.random) {
  const list = [...ids]
  for (let i = list.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1))
    ;[list[i], list[j]] = [list[j], list[i]]
  }
  const teams = { A: [], B: [], C: [] }
  list.forEach((id, i) => teams[FUTSAL_TEAMS[i % FUTSAL_TEAMS.length]].push(id))
  return teams
}

// 라운드에 그 팀이 뛰는가
export function teamPlays(round, team) {
  return round.home === team || round.away === team
}

// 그 라운드 두 팀의 점수 (없는 팀은 0)
export function roundScore(round, team) {
  return Number(round?.score?.[team]) || 0
}

// 두 팀을 맞붙게 바꾼다. 이미 있던 그 팀 점수는 그대로 살린다.
export function setRoundPairing(round, home, away) {
  if (!FUTSAL_TEAMS.includes(home) || !FUTSAL_TEAMS.includes(away) || home === away) return round
  return {
    ...round,
    home,
    away,
    score: { [home]: roundScore(round, home), [away]: roundScore(round, away) },
  }
}

// A/B/C 전적표: 경기·승·무·패·득점·실점·승점
export function standings(futsal) {
  const table = {}
  for (const team of FUTSAL_TEAMS) {
    table[team] = { team, played: 0, win: 0, draw: 0, loss: 0, goalsFor: 0, goalsAgainst: 0, points: 0 }
  }
  for (const round of futsal?.rounds || []) {
    if (!round || !FUTSAL_TEAMS.includes(round.home) || !FUTSAL_TEAMS.includes(round.away)) continue
    const home = round.home
    const away = round.away
    if (home === away) continue
    const hs = roundScore(round, home)
    const as = roundScore(round, away)
    // 아직 아무 기록이 없는 라운드(0:0)는 '경기'로 세지 않는다 — 0:0 은 무승부로 남길 수 있다.
    const played = hs + as > 0 || roundPlayedFlag(round)
    if (!played) continue
    table[home].played += 1
    table[away].played += 1
    table[home].goalsFor += hs
    table[home].goalsAgainst += as
    table[away].goalsFor += as
    table[away].goalsAgainst += hs
    if (hs > as) {
      table[home].win += 1
      table[home].points += 3
      table[away].loss += 1
    } else if (hs < as) {
      table[away].win += 1
      table[away].points += 3
      table[home].loss += 1
    } else {
      table[home].draw += 1
      table[away].draw += 1
      table[home].points += 1
      table[away].points += 1
    }
  }
  return table
}

// 0:0 으로 끝난 경기도 '기록했다'로 보는 표시 (stats 에 누가 있으면 경기한 것으로 본다)
function roundPlayedFlag(round) {
  return Object.keys(round?.stats || {}).length > 0
}

// 순위 정렬: 승점 → 득실차 → 득점 → 이름
export function rankedTeams(futsal) {
  const table = standings(futsal)
  return FUTSAL_TEAMS.map((t) => table[t]).sort(
    (a, b) =>
      b.points - a.points ||
      b.goalsFor - b.goalsAgainst - (a.goalsFor - a.goalsAgainst) ||
      b.goalsFor - a.goalsFor ||
      a.team.localeCompare(b.team),
  )
}

// 풋살 골/어시 합계 (선수별)
export function futsalTotals(futsal, id) {
  let g = 0
  let a = 0
  for (const round of futsal?.rounds || []) {
    g += round?.stats?.[id]?.g || 0
    a += round?.stats?.[id]?.a || 0
  }
  return { g, a }
}

// 풋살 전체 골/어시 합계 (모든 선수)
export function futsalTotalsAll(futsal) {
  const out = new Map()
  for (const round of futsal?.rounds || []) {
    for (const [id, s] of Object.entries(round?.stats || {})) {
      const cur = out.get(id) || { g: 0, a: 0 }
      cur.g += s.g || 0
      cur.a += s.a || 0
      out.set(id, cur)
    }
  }
  return out
}

// 라운드 요약 한 줄: "1Q  A 2 : 1 B"
export function roundLabel(round) {
  return `${round?.home || '?'} vs ${round?.away || '?'}`
}

// 풋살에서 실제로 기록이 있는가 (팀 배정 또는 스코어/골)
export function futsalHasData(futsal) {
  if (!futsal) return false
  const hasTeam = FUTSAL_TEAMS.some((t) => (futsal.teams?.[t] || []).length > 0)
  const hasRound = (futsal.rounds || []).some(
    (r) => roundScore(r, r.home) + roundScore(r, r.away) > 0 || Object.keys(r.stats || {}).length > 0,
  )
  return hasTeam || hasRound
}
