import { useEffect, useRef, useState } from 'react'
import { matchScore, quarterScore } from './record'

// 작전판 상단 경기 정보: PC·모바일 모두 2줄
//  1줄: 날짜 · vs · 상대팀 (팀명이 넉넉히 들어가고, 오른쪽은 뒤에 붙을 기능 자리로 비워 둔다)
//  2줄: 1~4Q 칩(점수) · [풋살] · 합계
// [풋살] 을 누르면 11:11 하프코트 작전판 대신 풋살 3팀 배정/6쿼터 기록 화면이 열린다.
//
// 풋살 화면은 자체전(3팀)이라 상대팀이 없다 → 2026-12-14 사용자 지시로 `vs 상대팀` 입력칸을 숨기고
// 그 자리에 `🎲 랜덤 3팀 배정`·`⤓ 풋살 이미지` 버튼을 둔다(1~4Q 화면에서는 그대로 상대팀 입력).
export default function MatchStrip({
  match,
  quarter,
  onQuarter,
  onDate,
  onOpponent,
  mode = 'board',
  onMode,
  onRandomTeams,
  onShareFutsal,
  futsalCounts = null,
}) {
  const [opp, setOpp] = useState(match.opponent)
  const [dateDraft, setDateDraft] = useState(match.date)
  const dateTypingRef = useRef(false)
  useEffect(() => setOpp(match.opponent), [match.opponent, match.date])
  useEffect(() => {
    setDateDraft(match.date)
    dateTypingRef.current = false
  }, [match.date])
  const total = matchScore(match)
  const futsal = mode === 'futsal'

  const isCompleteDate = (v) => /^(19|20)\d{2}-\d{2}-\d{2}$/.test(String(v || ''))

  const commitDate = (raw = dateDraft) => {
    dateTypingRef.current = false
    if (isCompleteDate(raw)) {
      if (raw !== match.date) onDate(raw)
      setDateDraft(raw)
    } else {
      setDateDraft(match.date)
    }
  }

  const commitOpponent = () => {
    const v = opp.trim().slice(0, 30)
    if (v !== match.opponent) onOpponent(v)
    setOpp(v)
  }

  return (
    <div className={`match-strip ${futsal ? 'is-futsal' : ''}`} aria-label="경기 정보">
      <div className="match-row match-row-main">
        <div className="match-date-field">
          {/* 좁은 화면에서는 연도가 잘리고 달력 아이콘이 겹치므로 월.일만 보여주고,
              실제 날짜 입력은 그 위에 투명하게 두어 탭하면 달력이 열리게 한다(#21). */}
          <span className="match-date-short" aria-hidden="true">
            {match.date.slice(5).replace('-', '.')}
          </span>
          <input
            type="date"
            className="match-date"
            value={dateDraft}
            aria-label="경기 날짜"
            onClick={() => {
              dateTypingRef.current = false
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                commitDate(e.currentTarget.value)
                e.currentTarget.blur()
                return
              }
              if (e.key === 'Escape') {
                dateTypingRef.current = false
                setDateDraft(match.date)
                e.currentTarget.blur()
                return
              }
              if (/^[0-9]$/.test(e.key) || e.key === 'Backspace' || e.key === 'Delete') {
                dateTypingRef.current = true
              }
            }}
            onChange={(e) => {
              const v = e.target.value
              setDateDraft(v)
              if (!dateTypingRef.current && isCompleteDate(v) && v !== match.date) {
                onDate(v)
              }
            }}
            onBlur={(e) => commitDate(e.currentTarget.value)}
          />
        </div>
        {futsal ? (
          <div className="match-futsal-bar">
            <button
              type="button"
              className="action-btn futsal-random"
              onClick={onRandomTeams}
              data-testid="futsal-random"
              title="참석 인원을 A/B/C 세 팀에 고르게 랜덤 배정 (크랙·올드 분산)"
            >
              🎲 랜덤 3팀 배정
            </button>
            <button type="button" className="action-btn" onClick={onShareFutsal} data-testid="futsal-share">
              ⤓ 풋살 이미지
            </button>
            {futsalCounts && (
              <span className="match-futsal-summary" data-testid="futsal-summary">
                참석 {futsalCounts.attending} · A {futsalCounts.A} · B {futsalCounts.B} · C {futsalCounts.C}
              </span>
            )}
          </div>
        ) : (
          <>
            <span className="match-vs" aria-hidden="true">vs</span>
            <input
              type="text"
              className="match-opp"
              value={opp}
              placeholder="상대팀"
              maxLength={30}
              aria-label="상대팀 이름"
              title={opp || '상대팀 이름'}
              onChange={(e) => setOpp(e.target.value)}
              onBlur={commitOpponent}
              onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
            />
            {/* 1줄 오른쪽: 경기장·메모 등 나중에 붙일 기능 자리 (지금은 비어 있다) */}
            <div className="match-tools" />
          </>
        )}
      </div>
      <div className="match-row match-row-quarters">
        <div className="quarter-chips" role="tablist" aria-label="쿼터 선택">
          {match.quarters.map((_, i) => {
            const s = quarterScore(match, i)
            return (
              <button
                key={i}
                type="button"
                role="tab"
                aria-selected={mode === 'board' && quarter === i}
                className={`quarter-chip ${mode === 'board' && quarter === i ? 'on' : ''}`}
                onClick={() => onQuarter(i)}
              >
                {i + 1}Q <strong>{s.us}:{s.them}</strong>
              </button>
            )
          })}
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'futsal'}
            className={`quarter-chip futsal-chip ${mode === 'futsal' ? 'on' : ''}`}
            onClick={() => onMode?.('futsal')}
            data-testid="futsal-mode"
            title="풋살 3팀 배정 · 6쿼터 골/어시 기록"
          >
            풋살
          </button>
        </div>
        <span className="match-total" aria-label={`합계 ${total.us} 대 ${total.them}`}>
          합계 <strong>{total.us}:{total.them}</strong>
        </span>
      </div>
    </div>
  )
}
