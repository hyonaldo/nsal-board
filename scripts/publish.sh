#!/usr/bin/env bash
# GitHub 저장소(hyonaldo/nsal-board)가 생긴 뒤 한 번 실행하는 스크립트.
#   1) master 푸시  2) Vercel 프로젝트 nsal-board 에 GitHub master 자동 배포 연결
set -euo pipefail
cd "$(dirname "$0")/.."
PROJECT_ID="prj_mXFUprgPuJP7ooINX1E0kAGRIp2R"
TEAM_ID="team_lZuwfyXWV4HZa0iAj3DyRmww"
REPO="hyonaldo/nsal-board"

if [ -f /workspace/.secrets/deploy.env ]; then
  set -a
  . /workspace/.secrets/deploy.env
  set +a
fi
: "${VERCEL_TOKEN:?VERCEL_TOKEN 이 필요합니다}"

git remote get-url origin >/dev/null 2>&1 || git remote add origin "https://github.com/${REPO}.git"
git push -u origin master

echo "== Vercel 에 GitHub 저장소 연결"
# PATCH /v9/projects 는 gitRepository 를 받지 않는다(400 bad_request).
# Git 연결은 전용 엔드포인트 POST /v9/projects/{id}/link 로 한다.
curl -s -X POST "https://api.vercel.com/v9/projects/${PROJECT_ID}/link?teamId=${TEAM_ID}" \
  -H "Authorization: Bearer ${VERCEL_TOKEN}" -H 'Content-Type: application/json' \
  -d "{\"type\":\"github\",\"repo\":\"${REPO}\"}" \
  -o /tmp/nsal-link.json
python3 - <<'PY'
import json
d = json.load(open('/tmp/nsal-link.json'))
print('linked:', json.dumps(d.get('link'), ensure_ascii=False))
print('error:', d.get('error'), d.get('message'))
PY
