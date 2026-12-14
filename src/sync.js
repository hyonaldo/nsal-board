// 동기화 큐의 순수 함수들 (단위 테스트 가능하게 App.jsx 밖으로 뺐다)
//
// - retryDelay: 5xx/네트워크 오류 때 다음 재시도까지 기다리는 시간.
//   횟수 제한 없이 계속 재시도하고, 간격만 2.5s → 최대 30s 로 늘린다(#19).
// - serializePending/parsePending: 새로고침·앱 재진입에도 미전송 변경을 잃지 않게
//   브라우저 저장소에 남기는 형식(#19).

// 편집을 멈춘 뒤 다른 기기 변경을 반영하기까지 기다리는 시간(#17)
export const REMOTE_HOLD_MS = 4000
export const PENDING_QUEUE_KEY = 'nsal-board-pending-v1'
export const MAX_PENDING_ITEMS = 50

// Cloudflare KV 는 같은 키에 1초에 1회만 쓸 수 있다. 연타로 저장 요청이 1초 안에
// 겹치면 Worker 가 429(KV write limit)를 돌려주고, 화면에는 '저장 횟수 초과'가 뜬다.
// 그래서 KV 로 나가는 저장 요청은 최소 이 간격으로 벌려 보낸다(1초 + 왕복 여유).
export const WRITE_MIN_INTERVAL_MS = 1100
// 시계가 뒤로 점프해도 저장이 멈추지 않도록 두는 대기 상한(ms).
export const WRITE_MAX_WAIT_MS = 5000
// 연타를 한 번의 저장으로 묶기 위해, 첫 저장만 잠깐 미룬다.
export const SYNC_COALESCE_MS = 200
// Worker 가 한 요청에서 받는 증감 연산 상한(MAX_OPS=100)보다 조금 작게 잡는다.
export const MAX_MERGED_OPS = 90

// 5xx/네트워크 오류 때 다음 재시도까지 기다리는 시간. 횟수 제한 없이 간격만 늘린다.
export function retryDelay(retries) {
  const n = Math.max(0, Number(retries) || 0)
  return Math.min(30000, Math.round(2500 * Math.pow(1.5, Math.max(0, n - 1))))
}

// 마지막 저장 요청 뒤 다음 저장까지 남은 대기 시간(ms). 한 번도 보내지 않았으면 0.
// 기기 시계가 뒤로 크게 점프해도 저장이 멈추지 않게 대기는 WRITE_MAX_WAIT_MS 로 자른다.
export function nextWriteWait(
  lastWriteAt,
  now = Date.now(),
  minInterval = WRITE_MIN_INTERVAL_MS,
  maxWait = WRITE_MAX_WAIT_MS,
) {
  const last = Number(lastWriteAt)
  if (!Number.isFinite(last) || last <= 0) return 0
  const interval = Number(minInterval)
  const gap = Number.isFinite(interval) && interval > 0 ? interval : 0
  const remaining = last + gap - Number(now)
  if (remaining <= 0) return 0
  return Math.min(Math.ceil(remaining), Math.max(0, Number(maxWait) || 0) || Math.ceil(remaining))
}

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// 패치 합성: 'P1 적용 뒤 P2 적용'과 결과가 같은 하나의 패치를 만든다.
// 서버(Worker deepMerge) 규칙과 같다 — 객체는 재귀 병합, null 은 키 삭제, 배열·원시값은 교체.
// 이렇게 해야 연타로 쌓인 변경을 한 번의 PATCH 로 보내도 화면과 서버가 같은 상태가 된다.
export function composePatch(first, second) {
  if (second === undefined) return first
  if (first === undefined) return second
  if (isPlainObject(first) && isPlainObject(second)) {
    const merged = { ...first }
    for (const key of Object.keys(second)) {
      merged[key] = Object.prototype.hasOwnProperty.call(first, key)
        ? composePatch(first[key], second[key])
        : second[key]
    }
    return merged
  }
  // 배열·원시값·null 은 통째로 교체(삭제)된다.
  return second
}

// 아직 한 번도 보내지 않은 큐 항목에만 새 변경을 합친다.
// 보내는 중이거나 일부를 이미 보낸 항목에 합치면, 그 항목의 mutationId 가 서버에서
// 중복으로 걸러져 새 변경이 조용히 사라질 수 있다.
export function canMergePending(item) {
  if (!item || typeof item !== 'object') return false
  return !item.sending && !item.attempted && !item.matchDone && !item.rosterDone && !item.legacyDone
}

// 대기 항목 + 새 변경 → 하나의 항목 (증감 연산은 순서대로 이어 붙이고, 패치는 합성한다).
function mergeMutation(item, mut) {
  const ops = [...(Array.isArray(item.ops) ? item.ops : []), ...(Array.isArray(mut.ops) ? mut.ops : [])]
  const patch = composePatch(item.patch || undefined, mut.patch || undefined)
  return {
    ...item,
    patch: patch === undefined ? null : patch,
    ops: ops.length ? ops : undefined,
    // 명단·레거시 스냅샷은 통째로 보내는 값이라 최신 것으로 덮는다.
    roster: mut.roster || item.roster || null,
    players: mut.players || item.players || null,
    retries: 0,
    sending: false,
    matchDone: false,
    rosterDone: false,
    legacyDone: false,
  }
}

// 큐에 새 변경을 넣는다. 맨 뒤 항목이 아직 보내지 않은 같은 날짜 항목이면 그 항목에 합쳐
// 연타가 여러 번의 KV 쓰기로 번지지 않게 한다. (큐 배열은 건드리지 않고 새 배열을 돌려준다)
export function enqueueCoalesced(queue, mut, makeId) {
  const list = Array.isArray(queue) ? queue : []
  const next = { date: mut?.date ? String(mut.date) : '', patch: mut?.patch || null, ops: mut?.ops || undefined }
  const tail = list[list.length - 1]
  const newItem = () => [...list, { id: makeId(), retries: 0, ...mut }]
  if (!next.date || !tail || tail.date !== next.date || !canMergePending(tail)) {
    return newItem()
  }
  const pendingOps = (Array.isArray(tail.ops) ? tail.ops.length : 0) + (Array.isArray(next.ops) ? next.ops.length : 0)
  if (pendingOps > MAX_MERGED_OPS) return newItem()
  return [...list.slice(0, -1), mergeMutation(tail, mut)]
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

function validDate(date) {
  if (!DATE_RE.test(String(date || ''))) return false
  const [y, m, d] = String(date).split('-').map(Number)
  const dt = new Date(y, m - 1, d)
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d
}

// 큐 항목을 저장 가능한 최소 형태로 줄인다 (함수·플래그는 저장하지 않는다).
export function serializePending(queue) {
  if (!Array.isArray(queue)) return '[]'
  return JSON.stringify(
    queue
      .filter((m) => m && m.id && validDate(m.date))
      .slice(-MAX_PENDING_ITEMS)
      .map((m) => ({
        id: String(m.id),
        date: m.date,
        patch: m.patch || null,
        ops: Array.isArray(m.ops) ? m.ops : undefined,
        roster: m.roster || null,
      })),
  )
}

// 저장된 큐를 재전송 가능한 항목으로 되살린다.
// 예전 /state(players) 스냅샷은 v2가 기준이므로 다시 보내지 않는다(legacyDone).
export function parsePending(raw) {
  if (!raw) return []
  let list
  try {
    list = JSON.parse(raw)
  } catch {
    return []
  }
  if (!Array.isArray(list)) return []
  return list
    .filter((m) => m && typeof m === 'object' && m.id && validDate(m.date))
    .slice(-MAX_PENDING_ITEMS)
    .map((m) => ({
      id: String(m.id),
      date: m.date,
      patch: m.patch || null,
      ops: Array.isArray(m.ops) ? m.ops : undefined,
      roster: m.roster || null,
      players: null,
      retries: 0,
      legacyDone: true,
      matchDone: false,
      rosterDone: false,
    }))
}
