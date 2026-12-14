import { useMemo } from 'react'
import Token from './Token'
import { GROUP } from './board.js'
import {
  FUTSAL_ROUNDS,
  FUTSAL_TEAMS,
  FUTSAL_TEAM_LABEL,
  emptyFutsal,
  rankedTeams,
  roundScore,
  standings,
  teamOf,
  teamPlays,
} from './futsal.js'

// 풋살 모드 화면 — 11:11 작전판 대신 A/B/C 3팀 배정과 6쿼터 대진·스코어·골/어시를 본다.
// 작전판(배치)은 쓰지 않지만, 1~4Q 11:11 기록은 그대로 남아 있다가 [1Q]를 누르면 돌아간다.

function ScoreBox({ team, score, onScore }) {
  return (
    <div className={`futsal-score futsal-team-${team}`} data-testid={`futsal-score-${team}`}>
      <span className="futsal-score-team">{FUTSAL_TEAM_LABEL[team]}</span>
      <div className="futsal-score-controls">
        <button
          type="button"
          className="mini-btn"
          onClick={() => onScore(team, -1)}
          aria-label={`${FUTSAL_TEAM_LABEL[team]} 점수 빼기`}
          data-testid={`futsal-score-minus-${team}`}
        >
          −
        </button>
        <strong className="futsal-score-num" data-testid={`futsal-score-num-${team}`}>
          {score}
        </strong>
        <button
          type="button"
          className="mini-btn"
          onClick={() => onScore(team, 1)}
          aria-label={`${FUTSAL_TEAM_LABEL[team]} 점수 더하기`}
          data-testid={`futsal-score-plus-${team}`}
        >
          +
        </button>
      </div>
    </div>
  )
}

export default function FutsalBoard({
  match,
  roster,
  players,
  futsal,
  round,
  onRound,
  onRandomTeams,
  onScore,
  onStat,
  onPairing,
  onPointerDown,
  drag,
  hoverZone,
  landedId,
  onOpenShare,
}) {
  const data = futsal || emptyFutsal()
  const currentRound = data.rounds[round] || data.rounds[0]
  const nameOf = useMemo(() => new Map(roster.map((r) => [r.id, r.name])), [roster])
  const byId = useMemo(() => new Map(players.map((p) => [p.id, p])), [players])
  const totals = useMemo(() => standings(data), [data])
  const ranking = useMemo(() => rankedTeams(data), [data])
  const attendingCount = players.filter((p) => p.group === GROUP.ATTENDING).length

  const teamPlayers = (team) =>
    (data.teams[team] || [])
      .map((id) => byId.get(id))
      .filter(Boolean)
      .sort((a, b) => String(a.name).localeCompare(String(b.name), 'ko-KR'))

  const roundPlayers = [...(data.teams[currentRound.home] || []), ...(data.teams[currentRound.away] || [])]
    .map((id) => byId.get(id))
    .filter(Boolean)

  const boardMode = Boolean(drag?.moved)

  return (
    <div className="futsal" data-testid="futsal-board">
      <div className="futsal-head">
        <div className="futsal-title">
          <h2>풋살 3팀</h2>
          <span className="futsal-sub">
            참석 {attendingCount}명 · A {data.teams.A.length} · B {data.teams.B.length} · C {data.teams.C.length}
          </span>
        </div>
        <div className="futsal-head-actions">
          <button
            type="button"
            className="action-btn futsal-random"
            onClick={onRandomTeams}
            data-testid="futsal-random"
            title="참석 인원을 A/B/C 세 팀에 고르게 랜덤 배정"
          >
            🎲 랜덤 3팀 배정
          </button>
          <button type="button" className="action-btn" onClick={onOpenShare} data-testid="futsal-share">
            ⤓ 풋살 이미지
          </button>
        </div>
      </div>

      <div className="futsal-teams">
        {FUTSAL_TEAMS.map((team) => (
          <section
            key={team}
            className={`futsal-team futsal-team-${team} ${drag?.moved && hoverZone === `futsal-${team}` ? 'drop-hover' : ''}`}
            data-futsal-zone={team}
            data-zone={`futsal-${team}`}
            aria-label={`${FUTSAL_TEAM_LABEL[team]} 명단`}
          >
            <header className="futsal-team-head">
              <span className={`futsal-team-badge futsal-badge-${team}`}>{team}</span>
              <span className="futsal-team-name">{FUTSAL_TEAM_LABEL[team]}</span>
              <em className="futsal-team-count">{data.teams[team].length}</em>
            </header>
            <div className="futsal-token-grid">
              {teamPlayers(team).map((player) => (
                <Token
                  key={player.id}
                  player={player}
                  source="futsal"
                  onPointerDown={onPointerDown}
                  landed={landedId === player.id}
                  ghost={drag?.id === player.id && drag?.moved}
                />
              ))}
              {!data.teams[team].length && <span className="futsal-empty">여기로 끌어다 놓기</span>}
            </div>
          </section>
        ))}
      </div>

      <div className="futsal-rounds" role="tablist" aria-label="풋살 쿼터">
        {Array.from({ length: FUTSAL_ROUNDS }, (_, i) => {
          const r = data.rounds[i]
          return (
            <button
              key={i}
              type="button"
              role="tab"
              aria-selected={round === i}
              className={`futsal-round-chip ${round === i ? 'on' : ''}`}
              onClick={() => onRound(i)}
              data-testid={`futsal-round-${i}`}
            >
              <span className="futsal-round-name">{i + 1}Q</span>
              <strong>
                {r.home} {roundScore(r, r.home)}:{roundScore(r, r.away)} {r.away}
              </strong>
            </button>
          )
        })}
      </div>

      <div className="futsal-panel">
        <div className="futsal-panel-head">
          <h3>{round + 1}쿼터 대진</h3>
          <div className="futsal-pairing">
            <select
              aria-label={`${round + 1}쿼터 팀1`}
              value={currentRound.home}
              onChange={(e) => onPairing(e.target.value, currentRound.away)}
              data-testid="futsal-pair-home"
            >
              {FUTSAL_TEAMS.map((t) => (
                <option key={t} value={t}>
                  {FUTSAL_TEAM_LABEL[t]}
                </option>
              ))}
            </select>
            <span>vs</span>
            <select
              aria-label={`${round + 1}쿼터 팀2`}
              value={currentRound.away}
              onChange={(e) => onPairing(currentRound.home, e.target.value)}
              data-testid="futsal-pair-away"
            >
              {FUTSAL_TEAMS.map((t) => (
                <option key={t} value={t}>
                  {FUTSAL_TEAM_LABEL[t]}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="futsal-scoreboard">
          <ScoreBox team={currentRound.home} score={roundScore(currentRound, currentRound.home)} onScore={onScore} />
          <span className="futsal-vs">:</span>
          <ScoreBox team={currentRound.away} score={roundScore(currentRound, currentRound.away)} onScore={onScore} />
        </div>

        <div className="futsal-stats">
          <div className="futsal-stats-head">
            <span className="col-name">이 쿼터 선수</span>
            <span className="col-ga">골</span>
            <span className="col-ga">어시</span>
          </div>
          {roundPlayers.length ? (
            roundPlayers.map((player) => {
              const row = currentRound.stats[player.id] || { g: 0, a: 0 }
              return (
                <div className="futsal-stat-row" key={player.id} data-testid={`futsal-stat-${player.id}`}>
                  <span className="col-name">
                    <b className={`futsal-badge-dot futsal-badge-${teamOf(data, player.id)}`}>
                      {teamOf(data, player.id)}
                    </b>
                    {player.name}
                  </span>
                  {['g', 'a'].map((field) => (
                    <span className="col-ga" key={field}>
                      <button
                        type="button"
                        className="mini-btn"
                        onClick={() => onStat(player.id, field, -1)}
                        aria-label={`${player.name} ${field === 'g' ? '골' : '어시'} 빼기`}
                        data-testid={`futsal-${field}-minus-${player.id}`}
                      >
                        −
                      </button>
                      <em data-testid={`futsal-${field}-${player.id}`}>{row[field] || 0}</em>
                      <button
                        type="button"
                        className="mini-btn"
                        onClick={() => onStat(player.id, field, 1)}
                        aria-label={`${player.name} ${field === 'g' ? '골' : '어시'} 더하기`}
                        data-testid={`futsal-${field}-plus-${player.id}`}
                      >
                        +
                      </button>
                    </span>
                  ))}
                </div>
              )
            })
          ) : (
            <p className="futsal-empty-note">
              이 쿼터에 뛸 두 팀에 선수가 없습니다. 위에서 <strong>랜덤 3팀 배정</strong>을 누르거나 말을 팀으로 끌어다
              놓으세요.
            </p>
          )}
        </div>
      </div>

      <div className="futsal-standings" data-testid="futsal-standings">
        <div className="futsal-standings-head">
          <h3>A·B·C 전적</h3>
          <span>6쿼터 결과 자동 집계 · 승 3점 / 무 1점</span>
        </div>
        <table>
          <thead>
            <tr>
              <th>팀</th>
              <th>경기</th>
              <th>승</th>
              <th>무</th>
              <th>패</th>
              <th>득</th>
              <th>실</th>
              <th>승점</th>
            </tr>
          </thead>
          <tbody>
            {ranking.map((row, i) => (
              <tr key={row.team} className={i === 0 && row.played > 0 ? 'is-first' : ''}>
                <th scope="row">
                  <span className={`futsal-badge-dot futsal-badge-${row.team}`}>{row.team}</span>
                  {FUTSAL_TEAM_LABEL[row.team]}
                </th>
                <td>{row.played}</td>
                <td>{row.win}</td>
                <td>{row.draw}</td>
                <td>{row.loss}</td>
                <td>{row.goalsFor}</td>
                <td>{row.goalsAgainst}</td>
                <td>
                  <strong>{row.points}</strong>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="futsal-standings-note">
          점수가 0:0 인 쿼터는 경기 수에 넣지 않습니다. 골·어시 기록이 있으면 0:0 무승부로 집계됩니다.
        </p>
      </div>

      {boardMode && drag?.id && (
        <span className="futsal-drag-hint">
          {nameOf.get(drag.id) || ''} · 팀 칸에 놓으면 그 팀으로 이동
        </span>
      )}
    </div>
  )
}
