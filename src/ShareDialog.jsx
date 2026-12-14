import { useEffect, useRef, useState } from 'react'
import {
  buildBoardImageBlob,
  buildFutsalImageBlob,
  buildShareImageBlob,
  downloadBlob,
} from './capture'
import { FUTSAL_ROUNDS, rankedTeams, roundScore } from './futsal.js'
import { reportText } from './record'

// 이미지 저장·공유 창. 두 가지 그림을 고를 수 있다.
//  · mode='futsal' : A/B/C 팀 명단 + 전적표 + 쿼터별 스코어 + 골/어시
//  · mode='board'  : 1~4쿼터 11:11 작전판(결과 그림 또는 현재 쿼터 작전판)
export default function ShareDialog({
  match,
  roster,
  quarter,
  pitchRef,
  players,
  mode = 'board',
  futsal = null,
  canUsePitch = true,
  onClose,
  showToast,
}) {
  const isFutsal = mode === 'futsal'
  const [onlyQuarter, setOnlyQuarter] = useState(false)
  const [preview, setPreview] = useState('')
  const [busy, setBusy] = useState(false)
  const blobRef = useRef(null)

  useEffect(() => {
    let alive = true
    let url = ''
    setBusy(true)
    const build = isFutsal
      ? buildFutsalImageBlob(match, roster, futsal)
      : onlyQuarter
        ? buildBoardImageBlob(pitchRef.current, players)
        : buildShareImageBlob(match, roster)
    build
      .then((blob) => {
        if (!alive) return
        blobRef.current = blob
        url = URL.createObjectURL(blob)
        setPreview(url)
      })
      .catch(() => alive && showToast('그림 만들기에 실패했습니다'))
      .finally(() => alive && setBusy(false))
    return () => {
      alive = false
      if (url) URL.revokeObjectURL(url)
    }
    // 미리보기는 열 때와 토글 때만 다시 만든다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onlyQuarter, mode])

  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  // 풋살 결과 글 (밴드에 바로 붙여넣을 수 있게)
  const futsalText = () => {
    const nameOf = new Map(roster.map((r) => [r.id, r.name]))
    const teams = ['A', 'B', 'C'].map((t) => ({
      team: t,
      names: (futsal?.teams?.[t] || []).map((id) => nameOf.get(id)).filter(Boolean),
    }))
    const ranking = rankedTeams(futsal)
    const lines = [`${match.date.replace(/-/g, '.')} 풋살 3팀`, '']
    for (const t of teams) lines.push(`${t.team}팀 (${t.names.length}명): ${t.names.join(', ') || '-'}`)
    lines.push('', '[쿼터 스코어]')
    for (let i = 0; i < FUTSAL_ROUNDS; i += 1) {
      const r = futsal?.rounds?.[i]
      if (!r) continue
      lines.push(`${i + 1}Q  ${r.home} ${roundScore(r, r.home)} : ${roundScore(r, r.away)} ${r.away}`)
    }
    lines.push('', '[전적]')
    for (const row of ranking) {
      lines.push(
        `${row.team}팀  ${row.played}경기 ${row.win}승 ${row.draw}무 ${row.loss}패  득${row.goalsFor} 실${row.goalsAgainst}  승점 ${row.points}`,
      )
    }
    return lines.join('\n')
  }

  const save = async () => {
    const blob = blobRef.current
    if (!blob) return
    const filename = isFutsal
      ? `${match.date} 풋살 3팀.png`
      : onlyQuarter
        ? `${match.date} ${quarter + 1}쿼터 작전판.png`
        : `${match.date} 경기결과.png`
    const file = new File([blob], filename, { type: 'image/png' })
    // 폰에서는 공유 시트로 밴드/사진/파일 중 고르게 하고, 안 되면 다운로드
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({
          files: [file],
          title: isFutsal ? `${match.date} 풋살 3팀` : `${match.date} 경기결과`,
          text: isFutsal ? futsalText() : reportText(match, roster),
        })
        showToast('공유했습니다')
        return
      } catch (err) {
        if (err && err.name === 'AbortError') return
      }
    }
    downloadBlob(blob, filename)
    showToast(isFutsal ? '풋살 이미지를 저장했습니다' : '결과 이미지를 저장했습니다')
  }

  const copyText = async () => {
    const text = isFutsal ? futsalText() : reportText(match, roster)
    try {
      await navigator.clipboard.writeText(text)
      showToast('결과 글을 복사했습니다')
    } catch {
      const ta = document.createElement('textarea')
      ta.value = text
      ta.style.position = 'fixed'
      ta.style.opacity = '0'
      document.body.appendChild(ta)
      ta.select()
      try {
        document.execCommand('copy')
        showToast('결과 글을 복사했습니다')
      } catch {
        showToast('복사에 실패했습니다')
      }
      ta.remove()
    }
  }

  return (
    <div className="modal-backdrop" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        className="modal share-modal"
        role="dialog"
        aria-modal="true"
        aria-label={isFutsal ? '풋살 이미지 공유' : '결과 공유'}
        data-testid={isFutsal ? 'share-futsal' : 'share-board'}
      >
        <header className="modal-head">
          <h2>{isFutsal ? '풋살 이미지 (A·B·C 전적)' : '결과 공유'}</h2>
          <button type="button" className="modal-close" onClick={onClose} aria-label="닫기">
            ✕
          </button>
        </header>
        {!isFutsal && canUsePitch && (
          <label className="share-toggle">
            <input
              type="checkbox"
              checked={onlyQuarter}
              onChange={(e) => setOnlyQuarter(e.target.checked)}
            />
            현재 쿼터({quarter + 1}Q) 작전판만
          </label>
        )}
        {isFutsal && (
          <p className="modal-note">
            A·B·C 팀 명단, 6쿼터 스코어, 팀 전적, 골·어시 기록이 한 장에 담깁니다.
          </p>
        )}
        <div className="share-preview">
          {preview ? (
            <img src={preview} alt={isFutsal ? '풋살 3팀 이미지 미리보기' : '경기결과 그림 미리보기'} />
          ) : (
            <p>{busy ? '그림 만드는 중…' : '미리보기가 없어요'}</p>
          )}
        </div>
        <p className="modal-note">
          폰에서는 공유 시트가 열려 밴드·사진·파일 중 고를 수 있어요. 안 되는 환경에서는 바로 다운로드돼요.
        </p>
        <div className="share-actions">
          <button
            type="button"
            className="add-btn"
            onClick={save}
            disabled={busy || !preview}
            data-testid="share-save"
          >
            {isFutsal ? '풋살 이미지 저장' : '결과 이미지 저장'}
          </button>
          <button type="button" className="mini-btn" onClick={copyText}>
            결과 글 복사
          </button>
        </div>
      </div>
    </div>
  )
}
