import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { WebSocket } from "ws";
import { createCanvas } from "@napi-rs/canvas";
import { flood, trace } from "../client/src/fill.ts";
import { BOARD, MAX_FILL_POINTS, PROTOCOL, drawCell, layout, viewRect, visibleParts, type ClientMsg, type Ctx, type Mode, type RoomState, type ServerMsg, type Settings, type Stroke } from "../shared/game.ts";
import { createApp } from "../server/app.ts";
import { renderPng, toItem, type Judge } from "../server/judge.ts";
import { cleanSplat, cleanStroke, cleanTopics } from "../server/room.ts";
import { TOPICS, pickTopic } from "../shared/topics.ts";

test("合作模式的切割剛好填滿畫板且不重疊", () => {
  for (let n = 2; n <= 6; n++) {
    const r = layout("coop", n);
    assert.equal(r.length, n);
    assert.equal(Math.round(r.reduce((a, c) => a + c.w * c.h, 0)), BOARD.w * BOARD.h);
  }
});

test("對戰模式每格大小相同且在畫板內", () => {
  for (let n = 2; n <= 6; n++) {
    const r = layout("versus", n);
    assert.equal(r.length, n);
    for (const c of r) {
      assert.deepEqual([c.w, c.h], [r[0].w, r[0].h]);
      assert.ok(c.x >= 0 && c.x + c.w <= BOARD.w && c.y >= 0 && c.y + c.h <= BOARD.h);
    }
  }
});

test("只把靠近邊界的筆畫片段給鄰居", () => {
  const [left] = layout("coop", 2), view = viewRect("coop", "edge", left); // 看得到 x <= 648
  const s = { color: "#000000", size: 4 };
  assert.equal(visibleParts([{ ...s, pts: [900, 100, 950, 100] }], view).length, 0);
  const [part] = visibleParts([{ ...s, pts: [610, 100, 630, 100, 700, 100, 800, 100, 900, 100] }], view);
  assert.deepEqual(part.pts, [610, 100, 630, 100, 700, 100]);
});

test("拒絕不合法的筆畫", () => {
  assert.ok(cleanStroke({ color: "#112233", size: 5, pts: [1, 2] }));
  for (const bad of [null, { color: "red", size: 5, pts: [1, 2] }, { color: "#112233", size: 999, pts: [1, 2] },
    { color: "#112233", size: 5, pts: [1] }, { color: "#112233", size: 5, pts: [1, "x"] }, { color: "#112233", size: 5, pts: [1, 1e9] }])
    assert.equal(cleanStroke(bad), null);
});

test("顏料桶：填滿封閉範圍、不漏出去、留下洞、重填不會變胖，鄰居只收到邊邊", () => {
  const [left] = layout("coop", 2), ring = (r: number, size = 6): Stroke => ({
    color: "#1b1b1f", size, pts: Array.from({ length: 65 }, (_, i) => [300 + r * Math.cos(i / 32 * Math.PI), 400 + r * Math.sin(i / 32 * Math.PI)]).flat(),
  });
  const pixels = (strokes: Stroke[]) => {
    const ctx = createCanvas(left.w, left.h).getContext("2d");
    drawCell(ctx as unknown as Ctx, left, strokes);
    return ctx.getImageData(0, 0, left.w, left.h).data;
  };
  const pour = (strokes: Stroke[], x: number, y: number, color: string): Stroke => {
    const t = trace(flood(pixels(strokes.map((s) => (s.loops ? { ...s, size: 0 } : s))), left.w, left.h, x, y, color)!, left.w, left.h);
    return { color, size: 2, ...t };
  };
  const count = (s: Stroke[], [r, g, b]: number[]) => { const d = pixels(s); let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] === r && d[i + 1] === g && d[i + 2] === b) n++; return n; };
  const drawing = [ring(200), ring(80)], red = pour(drawing, 300, 270, "#d7263d"), RED = [215, 38, 61];
  assert.equal(red.loops!.length, 2); // 外框和中間的洞
  assert.ok(cleanStroke(red));
  const area = count([...drawing, red], RED), ideal = Math.PI * (197 ** 2 - 83 ** 2);
  assert.ok(Math.abs(area / ideal - 1) < 0.03, `${area} / ${ideal}`);
  assert.equal(count([...drawing, red], [255, 255, 255]) > 600 * 800 - Math.PI * 206 ** 2, true); // 外面和洞裡還是白的
  let all: Stroke[] = [...drawing, red];
  for (let i = 0; i < 6; i++) all = [...all, pour(all, 300, 270, i % 2 ? "#d7263d" : "#2463c9")];
  assert.ok(Math.abs(count(all, RED) / area - 1) < 0.01);
  assert.equal(flood(pixels(all), left.w, left.h, 300, 270, "#d7263d"), null); // 已經是這個顏色
  const white = pour([], 5, 5, "#ffd23f"), view = viewRect("coop", "edge", layout("coop", 2)[1]);
  assert.equal(count([white], [255, 210, 63]), 600 * 800); // 空白畫布整格填滿
  const [part] = visibleParts([white], view);
  assert.ok(Math.min(...part.pts.filter((_, i) => i % 2 === 0)) >= view.x - 3);
  assert.equal(visibleParts([red], view).length, 0);
  // 亂塗到很碎也不會超過上限
  const noise = new Uint8Array(600 * 800).map((_, i) => (i * 7919 % 13 < 9 ? 1 : 0)), big = trace(noise, 600, 800);
  assert.ok(big.pts.length <= MAX_FILL_POINTS * 2);
  for (const bad of [[], [4], [6, 8], [7], ["x"], [red.pts.length + 2], "x"]) assert.equal(cleanStroke({ ...red, loops: bad }), null);
});

test("總分由程式加權，超出範圍的分數會被夾住", () => {
  assert.equal(toItem("coop", null, { relevance: 99, completeness: 10, creativity: 10, seams: 10 }, "").total, 100);
  assert.equal(toItem("versus", "a", { relevance: 8, completeness: 5, creativity: 10 }, "").total, 80);
});

test("題庫沒有重複，整輪出完前不會出到同一題", () => {
  const all = Object.values(TOPICS).flat();
  assert.equal(Object.keys(TOPICS).length, 10);
  assert.ok(Object.values(TOPICS).every((x) => x.length >= 36));
  assert.equal(new Set(all).size, all.length);
  const used = new Set<string>();
  const two = [...TOPICS.animal, ...TOPICS.food], got = two.map(() => pickTopic(["animal", "food"], used));
  assert.deepEqual(new Set(got.map((x) => x.topic)), new Set(two));
  assert.ok(got.every((x) => (TOPICS as Record<string, string[]>)[x.category].includes(x.topic)));
  assert.ok(two.includes(pickTopic(["animal", "food"], used).topic));
});

class Client {
  ws: WebSocket; id = ""; token = ""; state!: RoomState; msgs: ServerMsg[] = [];
  constructor(port: number) {
    this.ws = new WebSocket(`ws://localhost:${port}/ws?v=${PROTOCOL}`);
    this.ws.on("message", (d) => {
      const m: ServerMsg = JSON.parse(String(d));
      this.msgs.push(m);
      if (m.t === "joined") { this.id = m.id; this.token = m.token; }
      if (m.t === "state") this.state = m.state;
    });
  }
  send(m: ClientMsg) { this.ws.send(JSON.stringify(m)); }
  async until(what: string, ok: () => boolean) {
    for (let i = 0; i < 300; i++) { if (ok()) return; await new Promise((r) => setTimeout(r, 10)); }
    assert.fail(`等不到：${what}`);
  }
}

async function setup(judge: Judge, mode: Mode, n: number, extra: Partial<Settings> = {}, topics?: string[]) {
  const app = createApp(judge).listen(0);
  await once(app, "listening");
  const port = (app.address() as AddressInfo).port;
  const all: Client[] = [];
  for (let i = 0; i < n; i++) {
    const c = new Client(port);
    await once(c.ws, "open");
    c.send(i ? { t: "join", code: all[0].state.code, name: `P${i}` } : { t: "create", name: "P0" });
    await c.until("加入", () => !!c.state);
    all.push(c);
  }
  all[0].send({ t: "settings", settings: { mode } });
  // 連點三次都要生效：選動物、選品牌、取消動物
  for (const category of ["animal", "brand", "animal"] as const) all[0].send({ t: "category", category });
  if (topics) for (const category of ["brand", "custom"] as const) all[0].send({ t: "category", category });
  all[0].send({ t: "settings", settings: { rounds: 1, seconds: 45 } }); // 不等回應就連續送，兩次都要生效
  all[0].send({ t: "settings", settings: extra });
  all[0].send({ t: "start", topics });
  for (const c of all) await c.until("開始", () => c.state.phase === "drawing");
  assert.deepEqual(all[0].state.settings, { mode, categories: [topics ? "custom" : "brand"], peek: "edge", ai: true, rounds: 1, seconds: 45, ...extra });
  assert.ok((topics ?? TOPICS.brand).includes(all[0].state.topic));
  const close = () => { for (const c of all) c.ws.terminate(); app.close(); };
  return { port, all, close };
}
const cellOf = (c: Client) => c.state.cells.find((x) => x.playerId === c.id)!.rect;
const finish = (all: Client[]) => all.forEach((c) => c.send({ t: "done", done: true }));

test("合作模式完整流程：偷看邊界、評分失敗重試、投票、總結", async () => {
  let calls = 0;
  const { all, close } = await setup(async ({ cells, strokes }) => {
    if (++calls === 1) throw new Error("boom");
    assert.ok(renderPng({ x: 0, y: 0, ...BOARD }, cells, strokes).length > 1000);
    return { demo: false, items: [toItem("coop", null, { relevance: 5, completeness: 5, creativity: 5, seams: 5 }, "ok")] };
  }, "coop", 2);
  try {
    const [a, b] = all, r = cellOf(a);
    const edge = r.x === 0 ? r.x + r.w - 5 : r.x + 5, far = r.x === 0 ? 50 : 1150;
    a.send({ t: "stroke", stroke: { color: "#ff0000", size: 6, pts: [edge, 100, edge, 140] } });
    a.send({ t: "stroke", stroke: { color: "#00ff00", size: 6, pts: [far, 100, far, 140] } });
    await b.until("peek", () => b.msgs.some((m) => m.t === "peek" && m.cells.some((c) => c.strokes.length > 0)));
    const peek = JSON.stringify(b.msgs.filter((m) => m.t === "peek"));
    assert.ok(peek.includes("#ff0000") && !peek.includes("#00ff00"), "遠處的筆畫不該外流");
    finish(all);
    await a.until("評分失敗", () => a.state.phase === "result" && !!a.state.judgeError);
    b.send({ t: "retry" }); // 不是房主，無效
    a.send({ t: "retry" });
    await a.until("重試成功", () => a.state.phase === "result" && !!a.state.judgement);
    assert.equal(calls, 2);
    a.send({ t: "vote", target: a.id }); // 不能投自己
    b.send({ t: "vote", target: a.id });
    await a.until("投票", () => Object.keys(a.state.votes).length > 0);
    assert.deepEqual(a.state.votes, { [b.id]: a.id });
    b.send({ t: "vote", target: a.id });
    await a.until("收回", () => !Object.keys(a.state.votes).length);
    b.send({ t: "vote", target: a.id });
    await a.until("重新投票", () => Object.keys(a.state.votes).length > 0);
    a.send({ t: "next" });
    await a.until("總結", () => a.state.phase === "final");
    assert.equal(a.state.history[0].teamScore, 50);
    assert.equal(a.state.players.find((p) => p.id === a.id)!.mvp, 1);
  } finally { close(); }
});

test("對戰模式 6 人各自計分，第 7 人進不來，斷線可回到原位", async () => {
  const { port, all, close } = await setup(async ({ cells }) => ({
    demo: false, items: cells.map((c, i) => toItem("versus", c.playerId, { relevance: i, completeness: i, creativity: i }, "")),
  }), "versus", 6);
  try {
    const extra = new Client(port);
    await once(extra.ws, "open");
    extra.send({ t: "join", code: all[0].state.code, name: "P7" });
    await extra.until("滿員", () => extra.msgs.some((m) => m.t === "error" && !!m.fatal));
    extra.ws.terminate();

    const old = all[1], code = old.state.code;
    old.send({ t: "stroke", stroke: { color: "#123456", size: 6, pts: [10, 10] } });
    await new Promise((r) => setTimeout(r, 50));
    old.ws.terminate();
    await all[0].until("離線", () => all[0].state.players.some((p) => !p.online));
    const back = (all[1] = new Client(port));
    await once(back.ws, "open");
    back.send({ t: "join", code, name: "x", token: old.token });
    await back.until("筆畫還在", () => back.msgs.some((m) => m.t === "own" && m.strokes.length === 1));
    assert.equal(back.id, old.id);

    finish(all);
    await all[0].until("結果", () => all[0].state.phase === "result");
    assert.deepEqual(all[0].state.players.map((p) => p.score).sort((a, b) => a - b), [0, 10, 20, 30, 40, 50]);
  } finally { close(); }
});

test("最後一回合離線或離開的人仍留在總結，離開的人會讓出位子", async () => {
  const { port, all, close } = await setup(async ({ cells }) => ({
    demo: false, items: cells.map((c) => toItem("versus", c.playerId, { relevance: 5, completeness: 5, creativity: 5 }, "")),
  }), "versus", 6);
  try {
    const [a, b, c] = all;
    finish(all);
    await a.until("結果", () => a.state.phase === "result");
    b.ws.terminate();
    c.send({ t: "leave" });
    const off = () => a.state.players.filter((p) => !p.online).map((p) => p.id).sort();
    await a.until("兩人離線", () => off().length === 2);
    a.send({ t: "next" });
    await a.until("總結", () => a.state.phase === "final");
    assert.deepEqual(off(), [b.id, c.id].sort());
    assert.ok(a.state.players.every((p) => p.score === 50));
    const late = new Client(port);
    await once(late.ws, "open");
    late.send({ t: "join", code: a.state.code, name: "新來的" });
    await a.until("補進位子", () => a.state.players.some((p) => p.name === "新來的"));
    assert.deepEqual(off(), [b.id]);
    late.ws.terminate();
    a.send({ t: "lobby" });
    await a.until("回房間", () => a.state.phase === "lobby");
    assert.deepEqual(off(), []);
  } finally { close(); }
});

test("只接受允許的來源，舊版網頁會被要求重新整理", async () => {
  const app = createApp(async () => assert.fail(), ["https://ok.example"]).listen(0);
  await once(app, "listening");
  const url = `ws://localhost:${(app.address() as AddressInfo).port}/ws`;
  try {
    const [err] = await once(new WebSocket(`${url}?v=${PROTOCOL}`, { origin: "https://evil.example" }), "error").catch((e) => [e]);
    assert.match(String(err), /401/);
    const [msg] = await once(new WebSocket(`${url}?v=0`, { origin: "https://ok.example" }), "message");
    assert.match(String(msg), /重新整理/);
    const good = new WebSocket(`${url}?v=${PROTOCOL}`, { origin: "https://ok.example" });
    await once(good, "open");
    good.terminate();
  } finally { app.close(); }
});

test("自訂題目會混進題庫，並清掉不合法的內容", () => {
  assert.deepEqual(cleanTopics([" 水母 ", "水母", 5, "", "「引號」\n換行", "長".repeat(50)]), ["水母", "引號 換行", "長".repeat(20)]);
  assert.deepEqual(cleanTopics({ easy: ["舊格式"] }), []);
  assert.deepEqual(pickTopic(["custom"], new Set(), ["尾牙"]), { topic: "尾牙", category: "custom" });
  assert.notEqual(pickTopic(["custom"], new Set()).category, "custom"); // 沒有自訂題目時改出綜合
  const seen = new Set<string>(), total = Object.values(TOPICS).flat().length;
  for (let i = 0; i <= total; i++) pickTopic([], seen, ["尾牙"]);
  assert.equal(seen.size, total + 1); // 綜合包含自訂
});

/** 依照網頁端的規則，把收到的 peek 套用成鄰居目前的筆畫 */
const seenBy = (c: Client, id: string) => c.msgs.reduce<Stroke[]>((acc, m) => {
  const cell = m.t === "peek" ? m.cells.find((x) => x.playerId === id) : undefined;
  return cell ? [...acc.slice(0, cell.from), ...cell.strokes] : acc;
}, []);

test("看全部：增量更新在復原、清除、重新連線後都和實際一致", async () => {
  const { port, all, close } = await setup(async () => assert.fail(), "coop", 2, { peek: "all" });
  try {
    const [a, b] = all, r = cellOf(a);
    const dot = (n: number): ClientMsg => ({ t: "stroke", stroke: { color: "#ff0000", size: 5, pts: [r.x + 300, n] } });
    const ys = (c: Client) => seenBy(c, a.id).map((s) => s.pts[1]).join();
    a.send(dot(1)); a.send(dot(2)); a.send(dot(3));
    await b.until("三筆", () => ys(b) === "1,2,3");
    a.send({ t: "undo" }); a.send({ t: "undo" }); a.send(dot(4));
    await b.until("復原後再畫", () => ys(b) === "1,4");
    a.send(dot(5)); // 還沒通知鄰居就重新連線
    const again = new Client(port);
    await once(again.ws, "open");
    again.send({ t: "join", code: b.state.code, name: "x", token: b.token });
    await again.until("重連後完整", () => ys(again) === "1,4,5");
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(ys(again), "1,4,5");
    a.send({ t: "clear" }); a.send(dot(6));
    await again.until("清除", () => ys(again) === "6");
    a.send({ t: "undo" }); a.send({ t: "undo" });
    await again.until("復原到空白後，救回被清掉的", () => ys(again) === "1,4,5");
    a.send({ t: "undo" }); a.send({ t: "undo" }); a.send({ t: "undo" }); a.send({ t: "undo" }); a.send(dot(7));
    await again.until("只能救回一次", () => ys(again) === "7");
    again.ws.terminate();
  } finally { close(); }
});

test("看不到鄰居：完全不傳送別人的筆畫", async () => {
  const { all, close } = await setup(async () => assert.fail(), "coop", 2, { peek: "none" });
  try {
    all[0].send({ t: "stroke", stroke: { color: "#ff0000", size: 50, pts: [600, 100] } });
    await new Promise((r) => setTimeout(r, 600));
    assert.ok(!all[1].msgs.some((m) => m.t === "peek"));
  } finally { close(); }
});

test("關閉 AI 評審：不呼叫評審，對戰模式改用投票", async () => {
  const { all, close } = await setup(async () => assert.fail("不該呼叫評審"), "versus", 2, { ai: false }, ["公司尾牙"]);
  try {
    const [a, b] = all;
    finish(all);
    await a.until("結果", () => a.state.phase === "result");
    assert.equal(a.state.judgement, null);
    assert.equal(a.state.judgeError, null);
    b.send({ t: "vote", target: a.id });
    await a.until("投票", () => a.state.votes[b.id] === a.id);
    a.send({ t: "next" });
    await a.until("總結", () => a.state.phase === "final");
    assert.equal(a.state.players.find((p) => p.id === a.id)!.score, 1);
  } finally { close(); }
});

test("噴濺會轉送給其他人，但不打擾正在畫圖的人，並帶上裝置種類", async () => {
  const app = createApp(async () => assert.fail()).listen(0);
  await once(app, "listening");
  const port = (app.address() as AddressInfo).port, a = new Client(port), b = new Client(port), c = new Client(port);
  const got = (c: Client) => c.msgs.filter((m) => m.t === "splat");
  const splat = { anchor: "seat-0", x: 0.5, y: 0.25, seed: 42 };
  try {
    await Promise.all([a, b, c].map((x) => once(x.ws, "open")));
    a.send({ t: "create", name: "A", device: "mobile" });
    await a.until("開房", () => !!a.state);
    b.send({ t: "join", code: a.state.code, name: "B" });
    await b.until("加入", () => b.state?.players.length === 2);
    assert.deepEqual(b.state.players.map((p) => p.device), ["mobile", "desktop"]);
    a.send({ t: "splat", splat });
    await b.until("噴濺", () => got(b).length === 1);
    assert.deepEqual(got(b)[0], { t: "splat", from: a.id, splat });
    assert.equal(got(a).length, 0);
    a.send({ t: "settings", settings: { ai: false } });
    a.send({ t: "start" });
    await a.until("開始", () => a.state.phase === "drawing");
    b.send({ t: "splat", splat });
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(got(a).length, 0);
    // 中途加入、在旁邊等的人：自己可以噴，但不會送給正在畫的人
    c.send({ t: "join", code: a.state.code, name: "C" });
    await c.until("等待", () => !!c.state);
    c.send({ t: "splat", splat });
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(got(a).length + got(c).length, 0);
    finish([a, b]);
    await a.until("結果", () => a.state.phase === "result");
    b.send({ t: "splat", splat });
    await a.until("結算時的噴濺", () => got(a).length === 1);
    await c.until("等待的人也看得到", () => got(c).length === 1);
  } finally { a.ws.terminate(); b.ws.terminate(); c.ws.terminate(); app.close(); }
});

test("只有房主能轉讓房主，新房主接手設定權", async () => {
  const app = createApp(async () => assert.fail()).listen(0);
  await once(app, "listening");
  const port = (app.address() as AddressInfo).port, a = new Client(port), b = new Client(port);
  try {
    await Promise.all([a, b].map((x) => once(x.ws, "open")));
    a.send({ t: "create", name: "A" });
    await a.until("開房", () => !!a.state);
    b.send({ t: "join", code: a.state.code, name: "B" });
    await b.until("加入", () => b.state?.players.length === 2);
    b.send({ t: "host", target: b.id }); // 不是房主，不能搶
    a.send({ t: "host", target: "nobody" });
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(a.state.hostId, a.id);
    a.send({ t: "host", target: b.id });
    await a.until("轉讓", () => a.state.hostId === b.id);
    a.send({ t: "settings", settings: { rounds: 1 } });
    b.send({ t: "settings", settings: { seconds: 45 } });
    await a.until("新房主的設定", () => a.state.settings.seconds === 45);
    assert.notEqual(a.state.settings.rounds, 1);
  } finally { a.ws.terminate(); b.ws.terminate(); app.close(); }
});

test("拒絕不合法的噴濺位置", () => {
  const ok = { anchor: "", x: 0, y: 1, seed: 1 };
  assert.ok(cleanSplat(ok));
  for (const bad of [null, { ...ok, x: 2 }, { ...ok, y: NaN }, { ...ok, seed: 1.5 }, { ...ok, anchor: '"]' }]) assert.equal(cleanSplat(bad), null);
});
