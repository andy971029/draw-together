#!/usr/bin/env bash
# 更新前端（GitHub Pages）。在專案根目錄執行：bash deploy/pages.sh
set -euo pipefail
npm run check
npm run build:pages
touch dist-pages/.nojekyll
# 用獨立的 index 做出只含打包結果的 commit，不影響目前的工作目錄
export GIT_INDEX_FILE="$(git rev-parse --absolute-git-dir)/pages-index"
rm -f "$GIT_INDEX_FILE"
git --work-tree=dist-pages add -A -f .
tree=$(git write-tree)
rm -f "$GIT_INDEX_FILE"
git fetch -q origin gh-pages 2>/dev/null && parent=(-p "$(git rev-parse FETCH_HEAD)") || parent=()
commit=$(git commit-tree "$tree" ${parent[@]+"${parent[@]}"} -m "Publish $(git rev-parse --short HEAD)")
git push origin "$commit:refs/heads/gh-pages"
