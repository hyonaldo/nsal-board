// 네이버 밴드 '참/불' 투표 캡처(또는 붙여넣은 글)를 작전판 명단에 반영하는 순수 로직.
//
// 브라우저(DOM)에 의존하지 않으므로 node 테스트(tests/parse.test.mjs)에서 그대로 검증한다.
//
// 처리 순서
//   1) parseVoteText(text)  : '참'/'참석' 섹션과 '불'/'불참' 섹션을 나누고 이름만 뽑는다.
//                             '미참여 인원' 섹션부터는 읽지 않는다.
//   2) buildImportPlan(players, parsed) : 기존 말과 이름을 맞추고(성 제외·정확 일치 우선),
//                             참석/불참 상태를 계산한다. 명단에 없는 이름은 새 회원 말로 추가한다.
//
// 되돌리기(Undo)는 호출하는 쪽(App)이 기존 commitPlayers 로 처리한다.

import { GROUP } from './board.js'

const STOP_WORDS = new Set([
  '참', '참석', '불', '불참', '투표', '참여', '인원', '미참여', '미참',
  '명', '경기', '공지', '댓글', '읽음', '유니폼', '일자', '구장', '상대',
  '남자', '여자', '축구', '밴드', '투표중',
])

const MAX_NEW_MEMBERS = 30

// 괄호 안 부가 표기 제거: 고준석(98) → 고준석, 白仲基 (Mr. Zero) → 白仲基
export function stripBrackets(line) {
  return String(line || '')
    .replace(/[（(][^)）]*[)）]/g, ' ')
    .replace(/[[【][^\]】]*[\]】]/g, ' ')
}

// 한 줄에서 이름 후보만 남긴다. (숫자·기호·이모지를 버리고 한글 덩어리 중 가장 긴 것)
export function sanitizeName(data) {
  const cleaned = String(data || '')
    .replace(/[^\uAC00-\uD7A3\s]/g, ' ')
    .trim()
  if (!cleaned) return ''
  const runs = cleaned.split(/\s+/).filter(Boolean)
  if (runs.length === 1) return runs[0]
  // "렛 정민규" 처럼 앞에 잡음이 붙은 경우 가장 긴 한글 덩어리를 이름으로 본다
  return runs.reduce((best, run) => (run.length >= best.length ? run : best), '')
}

// 섹션 머리글 판정: 두 가지 밴드 화면을 모두 받는다.
//   · 투표 화면  : "참 11", "참 11 >", "불 12"
//   · 일정 화면  : "참석  9/18 >", "불참  1 >"  (2026-12-14 NSAL 캡처, IMG_5255)
// 섹션 옆 숫자는 '이 줄에 몇 명이 있어야 하는지'로 기억해 두고, 인식 결과를 고르는 데 쓴다.
const COUNT = '(\\d{1,3}\\s*\\/\\s*\\d{1,3}|\\d{0,3})'
// 머리글 끝의 화살표·괄호·막대 같은 잡음은 무시한다 (OCR이 '1'을 '|'로 읽기도 한다)
const TAIL = '[>›»|Il)\\]}·\\s]*'
const HEADER_ATTENDING = new RegExp(`(?:^|\\s)(?:참\\s*석|참)\\s*${COUNT}${TAIL}$`)
const HEADER_ABSENT = new RegExp(`(?:^|\\s)(?:불\\s*참|불)\\s*${COUNT}${TAIL}$`)
const HEADER_NON_PARTICIPANT = /미\s*참\s*여/
// 일정 화면의 '참석 대기  0 >' 줄 — 이름 목록도 아니고 참석/불참 섹션도 아니다.
// (이 줄을 이름으로 읽으면 '대기' 또는 앞 이름과 붙은 '동균대기' 같은 가짜 말이 생긴다 — 2026-12-14 IMG_5257)
const HEADER_WAITING = new Set(['참석대기', '참석대']) 

// 일정 화면에는 이름 목록 사이에 안내 문장이 끼어든다.
//   "참석 인원이 18명으로 제한됩니다." — 이 줄을 이름으로 읽으면 '제한됩니다' 같은 가짜 이름이 생긴다.
const INFO_LINE = /인원|제한|마감|일정|캘린더|저장|댓글|덧글|참여/

export function isInfoLine(line) {
  return INFO_LINE.test(String(line || ''))
}

// 머리글 숫자: '9/18' 은 앞 숫자(참석 인원), '1' 은 그대로.
function countOf(raw) {
  const s = String(raw || '').replace(/\s/g, '')
  if (!s) return null
  const n = Number(s.split('/')[0])
  return Number.isFinite(n) ? n : null
}

function headerKind(line) {
  const t = stripBrackets(line).trim()
  if (!t) return null
  if (HEADER_NON_PARTICIPANT.test(t)) return { kind: 'none', count: null }
  // 머리글에는 한글이 '참'/'불' 계열만 있어야 한다 (이름 줄과 헷갈리지 않게)
  const letters = (t.match(/[\uAC00-\uD7A3]+/g) || []).join('')
  if (!letters) return null
  // '참석 대기 0' — 섹션은 그대로 두고 이 줄만 버린다
  if (HEADER_WAITING.has(letters.replace(/\s/g, ''))) return { kind: 'ignore', count: null }
  let m = HEADER_ATTENDING.exec(t)
  if (m && (letters === '참' || letters === '참석')) return { kind: 'attending', count: countOf(m[1]) }
  m = HEADER_ABSENT.exec(t)
  if (m && (letters === '불' || letters === '불참')) return { kind: 'absent', count: countOf(m[1]) }
  return null
}

// 섹션에 모인 줄들 → 이름 배열
// 밴드 앱이 이름 중간에서 줄을 바꾸므로(마춘페 / 이,) 줄 끝이 쉼표가 아니면
// 다음 줄 첫 조각과 이어 붙인다.
export function extractNames(lines) {
  const out = []
  let carry = ''
  for (const rawLine of lines) {
    if (isInfoLine(rawLine)) {
      // 안내 문장은 이름이 아니다. 다만 앞 줄에서 확정하지 않고 들고 있던 마지막 이름은
      // 여기서 확정한다 ("김동균, 강성구, 김동원" 처럼 쉼표 없이 끝난 마지막 이름).
      if (carry && isPlausibleName(carry)) out.push(carry)
      carry = ''
      continue
    }
    // 쉼표 대신 마침표로 읽히는 경우가 있어(이힌준. 한승우) 마침표도 구분자로 본다
    const line = stripBrackets(rawLine).replace(/[^\uAC00-\uD7A3,.、·．\s]/g, ' ')
    if (!line.trim()) continue
    const endsWithSeparator = /[,、·．.]\s*$/.test(line)
    const fragments = line.split(/[,、·．.]/)
    const local = []
    for (let i = 0; i < fragments.length; i += 1) {
      const frag = fragments[i]
      const isLast = i === fragments.length - 1
      let name = sanitizeName(frag)
      if (i === 0 && carry) {
        name = sanitizeName(`${carry}${name}`)
        carry = ''
      }
      if (!name) continue
      if (isLast && !endsWithSeparator) {
        // 다음 줄로 이어질 수 있는 조각 — 아직 확정하지 않는다.
        // 한 글자짜리('참' 같은 머리글 잔재)는 다음 이름에 붙이지 않는다.
        if (name.length >= 2) carry = name
        continue
      }
      local.push(name)
    }
    out.push(...local)
  }
  if (carry) out.push(carry)
  return out.filter(isPlausibleName)
}

function isPlausibleName(name) {
  if (!name) return false
  if (name.length < 2 || name.length > 6) return false
  if (STOP_WORDS.has(name)) return false
  return /^[\uAC00-\uD7A3]+$/.test(name)
}

function dedupe(names) {
  const seen = new Set()
  const out = []
  for (const n of names) {
    if (seen.has(n)) continue
    seen.add(n)
    out.push(n)
  }
  return out
}

// 참/불 섹션 파싱. 섹션을 하나도 못 찾으면 found=false.
export function parseVoteText(text) {
  const lines = String(text || '').split(/\r?\n/)
  let section = null
  let sawHeader = false
  const buckets = { attending: [], absent: [] }
  const declared = { attending: null, absent: null }
  for (const line of lines) {
    const header = headerKind(line)
    if (header && header.kind === 'ignore') {
      // '참석 대기 0' 줄은 이름도 섹션도 아니다 (줄 전체를 무시)
      continue
    }
    if (header && header.kind === 'none') {
      section = null
      sawHeader = true
      continue
    }
    if (header) {
      section = header.kind
      sawHeader = true
      if (header.count != null && declared[section] == null) declared[section] = header.count
      continue
    }
    if (section) buckets[section].push(line)
  }

  const attending = dedupe(extractNames(buckets.attending))
  // 불참에 다시 나온 이름은 불참으로 본다 (참 목록에서 제거)
  const absentSet = new Set(dedupe(extractNames(buckets.absent)))
  const absent = [...absentSet]
  const attendingOnly = attending.filter((n) => !absentSet.has(n))

  return {
    found: sawHeader && (attendingOnly.length > 0 || absent.length > 0),
    attending: attendingOnly,
    absent,
    total: attendingOnly.length + absent.length,
    // 화면에 적힌 인원(참석 9/18 의 9, 불참 1). 인식 결과를 고르는 점수 계산에 쓴다.
    expected: { attending: declared.attending, absent: declared.absent },
  }
}

// 여러 전처리로 읽은 결과 중 어느 것이 맞는지 고르는 점수.
// 화면에 적힌 인원과 맞는지(+6/-6), 지금 명단에 있는 이름인지(+1), 새 이름인지(-2)로 본다.
// 2026-12-14 IMG_5255: 흑백 이진화는 '불참 1' 머리글을 놓치고(참석 10명으로 읽힘),
// 대비 없이 2배 확대한 그레이스케일은 이름을 정확히 읽었다. 두 결과를 이 점수로 고른다.
export function scoreParse(parsed, rosterNames = []) {
  if (!parsed || !parsed.found) return -1000
  const known = new Set()
  for (const name of rosterNames) for (const v of variants(name)) known.add(v)
  let score = 10
  const expected = parsed.expected || {}
  if (expected.attending != null) score += expected.attending === parsed.attending.length ? 6 : -6
  else if (!parsed.attending.length) score -= 4
  if (expected.absent != null) score += expected.absent === parsed.absent.length ? 6 : -6
  for (const name of [...parsed.attending, ...parsed.absent]) {
    const hit = variants(name).some((v) => known.has(v))
    score += hit ? 1 : -2
  }
  return score
}

// 모든 섹션 인원이 화면 숫자와 같고 새 이름도 없으면 더 읽어 볼 필요가 없다.
export function isPerfectParse(parsed, rosterNames = []) {
  if (!parsed || !parsed.found) return false
  const expected = parsed.expected || {}
  if (expected.attending != null && expected.attending !== parsed.attending.length) return false
  if (expected.absent != null && expected.absent !== parsed.absent.length) return false
  const known = new Set()
  for (const name of rosterNames) for (const v of variants(name)) known.add(v)
  const names = [...parsed.attending, ...parsed.absent]
  const unmatched = names.filter((n) => !variants(n).some((v) => known.has(v)))
  if (!unmatched.length) return true
  // 오인식 이름 하나와 명단에 남은 이름 하나가 1:1로 맞으면 보정해서 완벽한 것으로 본다
  const usedForms = new Set(names.flatMap((n) => variants(n)))
  const unused = rosterNames.filter((n) => !variants(n).some((v) => usedForms.has(v)))
  if (unmatched.length === 1 && unused.length === 1) {
    return variants(unmatched[0]).some((a) => variants(unused[0]).some((b) => isOcrConfusableName(a, b)))
  }
  return false
}

// ---------------------------------------------------------------- 이름 매칭

export function normalizeName(name) {
  return String(name || '').replace(/[\s.,·'"`]/g, '')
}

// 성(맨 앞 1글자)을 뗀 이름: 박효균 → 효균, 마춘페이 → 춘페이
export function givenName(name) {
  const n = normalizeName(name)
  return n.length >= 3 ? n.slice(1) : n
}

function variants(name) {
  const n = normalizeName(name)
  const g = givenName(n)
  return n === g ? [n] : [n, g]
}

export function levenshtein(a, b) {
  if (a === b) return 0
  const m = a.length
  const n = b.length
  if (!m) return n
  if (!n) return m
  let prev = Array.from({ length: n + 1 }, (_, i) => i)
  for (let i = 1; i <= m; i += 1) {
    const cur = [i]
    for (let j = 1; j <= n; j += 1) {
      cur[j] = Math.min(
        prev[j] + 1,
        cur[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      )
    }
    prev = cur
  }
  return prev[n]
}

function bestDistance(token, player) {
  let best = Infinity
  for (const a of variants(token)) {
    for (const b of variants(player.name)) {
      if (a.length < 2 || b.length < 2) continue
      best = Math.min(best, levenshtein(a, b))
    }
  }
  return best
}

// 이름 목록 → 기존 말 매칭 결과
//   exact : 이름이 그대로(성만 다르게) 맞음 → 그 사람의 참석/불참을 바꾼다
//   null  : 명단에 없는 이름 → 새 회원 말로 추가
//
// 2026-12-14: '한 글자 차이면 같은 사람' 규칙을 없앴다.
// 밴드 투표의 이름은 밴드 회원 목록에서 고르는 값이라 사람이 직접 타이핑한 오타가 아니고,
// 한 글자 차이는 '명단에 없는 다른 회원'일 가능성이 더 크다(예: 이원준 vs 원철).
// 그 규칙 때문에 이원준 투표가 원철로 빨려 들어가 불참 12명 중 한 명이 조용히 사라졌다.
// (= 추측으로 남의 상태를 바꾸거나, 투표에 있는 사람을 명단에서 빠뜨리지 않는다)
// 한글 음절 분해: 초성/중성/종성
function syllables(name) {
  return [...normalizeName(name)].map((ch) => {
    const code = ch.charCodeAt(0) - 0xac00
    if (code < 0 || code > 11171) return null
    return { cho: Math.floor(code / 588), jung: Math.floor((code % 588) / 28), jong: code % 28 }
  })
}

// 같은 자리의 글자가 'OCR이 헷갈릴 만한' 글자인가.
// 같은 초성에 모음만 다르거나(힌/현, 즌/준), 같은 모음·받침에 초성만 다른 경우(가/카).
function confusableSyllable(a, b) {
  if (a === b) return true
  const x = syllables(a)[0]
  const y = syllables(b)[0]
  if (!x || !y) return false
  return x.cho === y.cho || (x.jung === y.jung && x.jong === y.jong)
}

// 이름이 같다고 볼 수 있는 오인식인가: 길이가 같고, 자리마다 헷갈릴 만한 글자이고, 글자가 다르긴 해야 한다.
export function isOcrConfusableName(a, b) {
  const x = normalizeName(a)
  const y = normalizeName(b)
  if (!x || !y || x === y) return false
  if ([...x].length !== [...y].length) return false
  let differs = false
  for (let i = 0; i < x.length; i += 1) {
    if (x[i] === y[i]) continue
    if (!confusableSyllable(x[i], y[i])) return false
    differs = true
  }
  return differs
}

export function matchNames(tokens, players) {
  const used = new Set()
  const result = tokens.map((token) => ({ token, player: null, kind: null }))

  // 정확 일치만 인정한다 (성 붙은 이름 → 성 뗀 이름 포함)
  for (const item of result) {
    const forms = variants(item.token.name)
    const exact = players.find((p) => {
      if (used.has(p.id)) return false
      return variants(p.name).some((v) => forms.includes(v))
    })
    if (exact) {
      item.player = exact
      item.kind = 'exact'
      used.add(exact.id)
    }
  }

  // 남은 이름이 딱 하나씩일 때만, 그 둘이 '글자 하나 차이'로 보이면 같은 사람으로 본다.
  // (밴드 캡처 OCR은 '이현준'을 '이힌즌'처럼 읽기도 한다. 명단에 없는 새 회원을 함부로 만들지 않으면서
  //  이미 명단에 있는 사람을 놓치지 않기 위한 예외 — 남은 사람이 둘 이상이면 적용하지 않는다.)
  const leftoverTokens = result.filter((r) => !r.player)
  const leftoverPlayers = players.filter((p) => !used.has(p.id))
  if (leftoverTokens.length === 1 && leftoverPlayers.length === 1) {
    const token = leftoverTokens[0]
    const player = leftoverPlayers[0]
    if (variants(token.token.name).some((a) => variants(player.name).some((b) => isOcrConfusableName(a, b)))) {
      token.player = player
      token.kind = 'corrected'
      used.add(player.id)
    }
  }

  return result
}

// ---------------------------------------------------------------- 반영 계획

function makeId() {
  return `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
}

// players: 현재 명단, parsed: parseVoteText 결과
// hiddenRoster: 명단에서 숨김(은퇴) 처리된 선수 목록 — 같은 이름이 다시 나오면 새 말 대신 그 말을 되살린다.
// → { next, stats:{attending, absent, added, restored, fuzzy, unchanged, corrected} }
//   attending/absent 는 실제로 상태가 바뀐 말의 수, added 는 새로 만든 말의 수, restored 는 숨김에서 되살린 말의 수.
export function buildImportPlan(players, parsed, hiddenRoster = []) {
  const tokens = [
    ...(parsed.attending || []).map((name) => ({ name, group: GROUP.ATTENDING })),
    ...(parsed.absent || []).map((name) => ({ name, group: GROUP.ABSENT })),
  ]
  const matches = matchNames(tokens, players)
  // 숨김 선수와 이름이 똑같은 투표·캡처가 다시 나오면 새 말을 만들지 않고 그 말을 복원한다.
  // (새 말을 만들면 같은 이름이 시즌 통계에 두 줄로 갈라져 한 사람의 기록이 쪼개진다)
  const hiddenList = Array.isArray(hiddenRoster)
    ? hiddenRoster.filter((r) => r && r.id && r.name && r.hidden !== false)
    : []
  const usedHidden = new Set()
  for (const m of matches) {
    if (m.player) continue
    const forms = variants(m.token.name)
    const found = hiddenList.find(
      (r) => !usedHidden.has(r.id) && variants(r.name).some((v) => forms.includes(v)),
    )
    if (found) {
      usedHidden.add(found.id)
      m.player = found
      m.kind = 'restored'
    }
  }
  const nextGroup = new Map()
  const stats = { attending: 0, absent: 0, added: 0, restored: 0, fuzzy: 0, unchanged: 0, corrected: 0 }

  for (const m of matches) {
    if (m.player && m.kind !== 'restored') {
      if (m.kind === 'same') stats.fuzzy += 1
      if (m.kind === 'corrected') stats.corrected += 1
      nextGroup.set(m.player.id, m.token.group)
    }
  }

  const next = players.map((p) => {
    const group = nextGroup.get(p.id)
    if (!group || group === p.group) {
      if (group) stats.unchanged += 1
      if (group === GROUP.ABSENT && p.pos) return { ...p, pos: null, group }
      return p
    }
    if (group === GROUP.ATTENDING) {
      stats.attending += 1
      // 필드에 서 있던 말은 자리를 그대로 둔다
      return { ...p, group }
    }
    stats.absent += 1
    // 불참으로 바뀌면 작전판에서 내린다
    return { ...p, group, pos: null }
  })

  // 숨김에서 되살린 선수는 players 목록에 다시 넣는다(반영할 때 hidden=false 가 된다)
  for (const m of matches) {
    if (m.kind !== 'restored') continue
    const r = m.player
    if (next.some((p) => p.id === r.id)) continue
    next.push({ id: r.id, name: r.name, guest: Boolean(r.guest), group: m.token.group, pos: null })
    stats.restored += 1
  }

  const existingNames = new Set([
    ...players.map((p) => normalizeName(p.name)),
    ...hiddenList.map((r) => normalizeName(r.name)),
  ])
  for (const m of matches) {
    if (m.player) continue
    if (stats.added >= MAX_NEW_MEMBERS) break
    const token = normalizeName(m.token.name)
    const name = (givenName(token) || token).slice(0, 12)
    if (!name || existingNames.has(name)) continue
    existingNames.add(name)
    next.push({
      id: makeId(),
      name,
      group: m.token.group,
      guest: false,
      pos: null,
    })
    stats.added += 1
  }

  return { next, stats }
}
