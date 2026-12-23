#!/usr/bin/env bash
# 更新後端（Pi）。在專案根目錄執行：bash deploy/deploy.sh
set -euo pipefail
# deploy/host 寫著 user@主機，不進 git
HOST="${PI_HOST:-$(cat deploy/host)}"
npm run check
npm test
tar cz package.json package-lock.json shared server deploy/draw-together.service | ssh "$HOST" '
  set -e
  export PATH="$HOME/.local/node22/bin:$PATH"
  mkdir -p ~/draw-together ~/.config/systemd/user && cd ~/draw-together
  rm -rf shared server dist deploy
  tar xz
  npm ci --omit=dev --no-audit --no-fund
  cp deploy/draw-together.service ~/.config/systemd/user/
  systemctl --user daemon-reload
  systemctl --user enable draw-together
  systemctl --user restart draw-together
  for i in $(seq 20); do curl -fsS -o /dev/null http://127.0.0.1:3100/health 2>/dev/null && { echo "部署完成"; exit 0; }; sleep 1; done
  echo "服務沒有起來"; systemctl --user status draw-together --no-pager; exit 1'
