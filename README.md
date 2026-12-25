# 一人畫一塊

線上玩：https://andy971029.github.io/draw-together/

2 到 6 人的網頁繪圖派對遊戲：系統依類別出題、畫布依人數切開、最後由 AI 看圖評分。

- **合作拼圖**：同一張圖一人畫一塊，只看得到鄰居的邊界，全隊一個分數，另投票選 MVP。
- **各畫各的**：每人在自己的格子畫完整題目，各自計分排名。

## 執行

需要 Node.js 22.18 以上。

```
npm install
npm start        # 打包前端並啟動，http://localhost:3000
npm test
npm run check    # 型別檢查
```

開發時分兩個終端機跑 `npm run dev:server` 和 `npm run dev:client`。
同一個瀏覽器開多個分頁就能模擬多個玩家。

## AI 評分

沒有設定憑證時使用示範模式：分數隨機，畫面上會標示。
要啟用 AI，把 `.env.example` 複製成 `.env` 並填入 `ANTHROPIC_API_KEY`，再重新啟動。
或用 `ant auth login` 登入，並在 `.env` 設定 `JUDGE=ai`
（ant CLI：https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart）。

預設模型是 `claude-haiku-5-5`，可用 `JUDGE_MODEL` 更換；`MAX_JUDGE_PER_DAY` 限制每天的呼叫次數。
每次評分的 token 用量會印在伺服器的終端機。

## 部署

前端在 GitHub Pages，後端在 Raspberry Pi，兩邊分開更新：

- 後端：`bash deploy/deploy.sh`。目標主機寫在 `deploy/host`（內容是 `user@主機`，不進 git）。會中斷進行中的遊戲，不會更動 Pi 上的 `.env`。
- 前端：`bash deploy/pages.sh`，打包後推到 `gh-pages` 分支。

兩邊都有改時先更新後端。訊息格式不相容時，把 `shared/game.ts` 的 `PROTOCOL` 加 1。
後端網址在 `client/.env.pages`，允許連線的網站在 `deploy/draw-together.service` 的 `ALLOWED_ORIGINS`。

## 結構

- `shared/game.ts`：切割方式、訊息格式、繪圖函式（前後端共用）
- `server/room.ts`：房間與回合流程
- `server/judge.ts`：把筆畫重繪成圖片並評分
- `shared/topics.ts`：內建題庫（前後端共用）
- `client/src/`：畫面與畫筆

房間只存在記憶體，伺服器重啟就會消失。
