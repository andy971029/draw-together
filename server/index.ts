import { createApp } from "./app.ts";
import { aiJudge, demoJudge } from "./judge.ts";

const env = process.env;
const useAi = env.JUDGE ? env.JUDGE === "ai" : !!env.ANTHROPIC_API_KEY;
const model = env.JUDGE_MODEL || "claude-haiku-5-5";
const origins = (env.ALLOWED_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const port = Number(env.PORT) || 3000;

createApp(useAi ? aiJudge({ model, maxPerDay: Number(env.MAX_JUDGE_PER_DAY) || 500 }) : demoJudge, origins).listen(port, env.HOST || undefined, () => {
  console.log(`一人畫一塊：http://localhost:${port}`);
  console.log(useAi ? `評分模型：${model}` : "評分：示範模式（隨機分數，不會呼叫 AI）");
});
