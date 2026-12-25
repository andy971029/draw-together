import {
  BOARD, CATEGORIES, MAX_PLAYERS, PROTOCOL, SPLAT_INTERVAL_MS, MIN_PLAYERS, ROUNDS, SECONDS, drawCell, layout,
  type Category, type ClientMsg, type Device, type Mode, type RoomState, type ServerMsg, type Settings, type Stroke,
} from "../../shared/game.ts";
import "@fontsource-variable/noto-sans-tc";
import { h, toast } from "./dom.ts";
import { DrawPad } from "./draw.ts";
import { decor, demoStrip, nextColor } from "./home.ts";
import { locate, showSplat } from "./splat.ts";
import { keepTextSize } from "./textsize.ts";
import { CATEGORY_NAMES, categoryFace, customTopics, openTopics } from "./topics.ts";

const app = document.getElementById("app")!;
const MODES: Record<Mode, { name: string; desc: string }> = {
  coop: { name: "合作拼圖", desc: "同一張圖一人畫一塊，時間到再拼起來看成果。" },
  versus: { name: "各畫各的", desc: "每人在自己的格子畫完整的題目，比誰畫得好。" },
};

const DEVICE: Device = matchMedia("(pointer: coarse)").matches ? "mobile" : "desktop";

// iPhone、iPad 點輸入框會自動放大畫面。加上 maximum-scale 就不會，而且 iOS 仍然可以用兩指縮放；
// Android 會連兩指縮放一起鎖住，所以只給 iOS
if (/iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)) {
  document.querySelector<HTMLMetaElement>('meta[name="viewport"]')!.content += ", maximum-scale=1";
  keepTextSize();
}

// ---------- 連線 ----------
// 發布到 GitHub Pages 時由 client/.env.pages 指定後端；本機則連同一台主機
const SERVER = import.meta.env.VITE_SERVER || `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}`;
let ws: WebSocket | null = null;
let me = "";
let state: RoomState | null = null;
let board: Record<string, Stroke[]> = {};
let retries = 0;

// 用 sessionStorage，所以同一台電腦開多個分頁就是多個玩家
const session = {
  get: (): { code: string; token: string } | null => JSON.parse(sessionStorage.getItem("draw-together:seat") ?? "null"),
  set: (code: string, token: string) => sessionStorage.setItem("draw-together:seat", JSON.stringify({ code, token })),
  clear: () => sessionStorage.removeItem("draw-together:seat"),
};
const myName = () => localStorage.getItem("draw-together:name") ?? "";

function send(m: ClientMsg) {
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m));
}

function connect(first: ClientMsg) {
  ws?.close();
  const sock = new WebSocket(`${SERVER}/ws?v=${PROTOCOL}`);
  ws = sock;
  sock.onopen = () => send(first);
  sock.onmessage = (e) => { if (ws === sock) receive(JSON.parse(e.data)); };
  sock.onclose = () => {
    if (ws !== sock) return;
    ws = null;
    const seat = session.get();
    if (seat && retries < 6) {
      toast("連線中斷，正在重新連線…");
      setTimeout(() => { if (!ws) connect({ t: "join", code: seat.code, name: myName(), device: DEVICE, token: seat.token }); }, 800 * 2 ** retries++);
    } else goHome("連不上伺服器，請稍後再試。");
  };
}

function goHome(message?: string) {
  const old = ws;
  ws = null;
  old?.close();
  session.clear();
  state = null;
  retries = 0;
  history.replaceState(null, "", location.pathname + location.hash);
  render();
  if (message) toast(message);
}

function leave() {
  send({ t: "leave" });
  history.replaceState(null, "", location.pathname);
  goHome();
}

/** 有人加入時通知；頁面在背景時連分頁標題一起換掉 */
const TITLE = document.title;
function announce(names: string[]) {
  if (!names.length) return;
  const text = `${names.join("、")} 加入房間了`;
  toast(text);
  if (document.hidden) document.title = `${text}｜${TITLE}`;
}
document.addEventListener("visibilitychange", () => { if (!document.hidden) document.title = TITLE; });

function receive(m: ServerMsg) {
  switch (m.t) {
    case "joined":
      me = m.id;
      retries = 0;
      session.set(m.code, m.token);
      history.replaceState(null, "", `#${m.code}`);
      break;
    case "state":
      if (state) announce(m.state.players.filter((p) => p.id !== me && !state!.players.some((x) => x.id === p.id)).map((p) => p.name));
      if (state && state.hostId !== m.state.hostId) {
        const boss = m.state.players.find((p) => p.id === m.state.hostId);
        if (boss) toast(boss.id === me ? "你現在是房主了" : `${boss.name} 現在是房主`);
      }
      state = m.state;
      deadline = performance.now() + state.remainingMs;
      render();
      break;
    case "splat": {
      const from = state?.players.find((p) => p.id === m.from);
      if (from && !pad) showSplat(app, m.splat, from.color);
      break;
    }
    case "own": pad?.setOwn(m.strokes, m.cleared); break;
    case "peek": pad?.setPeek(m.cells); break;
    case "board": board = m.strokes; paintBoard(); break;
    case "error":
      if (m.fatal) goHome(m.message); else toast(m.message);
  }
}

// ---------- 畫面 ----------
let pad: DrawPad | null = null;
let deadline = 0;
let mounted = "";
let update: () => void = () => {};

/** 階段改變時才重建整個畫面，其餘只更新局部，避免打斷作畫與動畫 */
function render() {
  const s = state;
  // 評分中與結果共用同一個畫面，拼圖動畫不會重播
  const phase = s?.phase === "judging" ? "result" : s?.phase;
  const key = s ? `${phase}:${s.round}` : "home";
  if (key !== mounted) {
    mounted = key;
    pad?.destroy();
    pad = null;
    document.querySelector("dialog")?.close();
    app.className = `screen-${s ? phase : "home"}`;
    const view = !s ? homeView() : s.phase === "lobby" ? lobbyView() : s.phase === "drawing" ? drawView()
      : s.phase === "final" ? finalView() : resultView();
    app.replaceChildren(...view);
    window.scrollTo(0, 0);
  }
  update();
  markPlayers();
}

const isHost = () => state!.hostId === me;
const hostName = () => state!.players.find((p) => p.id === state!.hostId)?.name ?? "房主";
const dot = (color: string) => h("i", { class: "dot", style: { "--c": color } });

/** 等待文字：每個字由左到右像波浪舞一樣浮起再降下 */
const wave = (text: string) => h("p", { class: "wave", role: "img", "aria-label": text },
  ...[...text].map((c, i) => h("span", { "aria-hidden": "true", style: { "--i": String(i) } }, c)));

/** 內容沒變就不重建，否則每次有人投票或改設定，波浪都會從頭開始 */
function fill(el: HTMLElement, key: string, make: () => Node[]) {
  if (el.dataset.key === key) return;
  el.dataset.key = key;
  el.replaceChildren(...make());
}

/** 玩家代表色上面該用深色字還是白字，取對比較高的 */
function textOn(color: string) {
  const lum = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const l = lum(color), ink = "#1c2b27";
  return 1.05 / (l + 0.05) > (l + 0.05) / (lum(ink) + 0.05) ? "#ffffff" : ink;
}

/** 名字旁的房主皇冠與「離線」字樣平常藏著，由 markPlayers 依目前狀態顯示。外層元素要有 data-who */
function badges() {
  const crown = h("span", { class: "crown", role: "img", "aria-label": "房主", title: "房主" });
  crown.innerHTML = '<svg viewBox="0 0 16 16"><path d="M1.5 4.5 5 7.5 8 2.5l3 5 3.5-3-1.3 8.5H2.8z"/></svg>';
  return [crown, h("small", { class: "gone" }, "離線")];
}
function markPlayers() {
  for (const el of app.querySelectorAll<HTMLElement>("[data-who]")) {
    const p = state?.players.find((x) => x.id === el.dataset.who);
    el.classList.toggle("off", !p?.online); // 離開房間的人不在名單裡，也算離線
    el.classList.toggle("boss", !!p && p.id === state!.hostId);
  }
}

const ICONS: Record<Device, string> = {
  mobile: '<svg viewBox="0 0 16 16"><rect x="4" y="1" width="8" height="14" rx="1.6"/><path d="M7 12.5h2"/></svg>',
  desktop: '<svg viewBox="0 0 16 16"><rect x="1" y="2" width="14" height="9" rx="1"/><path d="M8 11v3M5 14h6"/></svg>',
};
function deviceIcon(device: Device) {
  const text = device === "mobile" ? "用手機" : "用電腦", el = h("span", { class: "device", role: "img", "aria-label": text, title: text });
  el.innerHTML = ICONS[device] ?? ICONS.desktop; // 固定字串，沒有玩家輸入的內容
  return el;
}

// 除了正在畫圖的時候，點沒有功能的地方都會噴出自己顏色的顏料。
// 掛在 #app 而不是 document：iOS 的 Safari 才會對一般區塊觸發 click
let lastSplat = -Infinity;
app.addEventListener("click", (e) => {
  const color = !state ? nextColor() : !pad && state.players.find((p) => p.id === me)?.color;
  if (!color || performance.now() - lastSplat < SPLAT_INTERVAL_MS) return;
  const at = locate(app, e);
  if (!at) return;
  lastSplat = performance.now();
  const splat = { ...at, seed: Math.floor(Math.random() * 2 ** 31) };
  showSplat(app, splat, color);
  if (state) send({ t: "splat", splat });
});

function homeView(): Node[] {
  update = () => {};
  const name = h("input", { id: "name", maxlength: 12, value: myName(), autocomplete: "off", placeholder: "例如：小明" });
  const code = h("input", { id: "code", maxlength: 4, class: "code-input", autocomplete: "off", autocapitalize: "characters", placeholder: "ABCD", value: location.hash.slice(1, 5).toUpperCase() });
  const go = (m: (n: string) => ClientMsg) => {
    const n = name.value.trim();
    if (!n) { name.focus(); return toast("先幫自己取個名字。"); }
    localStorage.setItem("draw-together:name", n);
    retries = 6; // 第一次連線失敗就直接回報，不重試
    connect(m(n));
  };
  const join = (e: Event) => {
    e.preventDefault();
    if (code.value.trim().length !== 4) { code.focus(); return toast("房號是 4 個字。"); }
    go((n) => ({ t: "join", code: code.value.trim(), name: n, device: DEVICE }));
  };
  const invited = !!code.value;
  const create = h("button", { type: "button", class: invited ? "btn" : "btn primary", onclick: () => go((n) => ({ t: "create", name: n, device: DEVICE })) }, "開新房間");
  const joinRow = h("div", { class: "join-row" }, h("label", { for: "code" }, "房號"), code, h("button", { class: invited ? "btn primary" : "btn" }, "加入房間"));
  return [
    decor(),
    h("h1", { class: "logo", "aria-label": "一人畫一塊" }, ...[..."一人畫一塊"].map((c, i) =>
      h("span", { "aria-hidden": "true", "data-anchor": `logo-${i}`, style: { "--i": String(i) } }, c))),
    h("form", { class: "sheet home", "data-anchor": "home", onsubmit: join },
      h("p", { class: "lead" }, "最多 6 人畫畫 | AI 評審打分數"),
      h("label", { for: "name" }, "你的名字"), name,
      ...(invited ? [joinRow, create] : [create, joinRow])),
    demoStrip() as unknown as HTMLElement,
  ];
}

function miniLayout(mode: Mode, n: number) {
  return h("span", { class: `mini ${mode}`, "aria-hidden": "true" }, ...layout(mode, n).map((r) => h("i", {
    style: { left: `${(r.x / BOARD.w) * 100}%`, top: `${(r.y / BOARD.h) * 100}%`, width: `${(r.w / BOARD.w) * 100}%`, height: `${(r.h / BOARD.h) * 100}%` },
  })));
}

/** 房主挑一個人接手；名單會跟著進出的人更新 */
function openTransfer() {
  const list = h("ul", { class: "heirs" });
  const dialog = h("dialog", { class: "sheet topic-dialog transfer", "aria-label": "轉讓房主" },
    h("header", {}, h("h2", {}, "要把房主交給誰？"), h("button", { type: "button", class: "tool", onclick: () => dialog.close() }, "取消")), list);
  dialog.addEventListener("click", (e) => { if (e.target === dialog) dialog.close(); });
  dialog.addEventListener("close", () => dialog.remove());
  document.body.append(dialog);
  fillTransfer();
  dialog.showModal();
}
function fillTransfer() {
  const dialog = document.querySelector<HTMLDialogElement>("dialog.transfer"), others = state!.players.filter((p) => p.id !== me);
  if (!dialog) return;
  if (!isHost() || !others.length) return dialog.close();
  fill(dialog.querySelector<HTMLElement>(".heirs")!, others.map((p) => p.id).join(), () => others.map((p) => h("li", {},
    h("button", { type: "button", onclick: () => { send({ t: "host", target: p.id }); dialog.close(); } }, dot(p.color), h("b", {}, p.name), deviceIcon(p.device)))));
}

function lobbyView(): Node[] {
  const seats = h("ul", { class: "seats" }), settings = h("div", { class: "settings" }), foot = h("div", { class: "foot" });
  const copy = async () => {
    const url = `${location.origin}${location.pathname}#${state!.code}`;
    try { await navigator.clipboard.writeText(url); toast("邀請連結已複製。"); } catch { toast(url); }
  };
  const start = () => {
    const mine = customTopics(), { categories } = state!.settings;
    if (!mine.length && categories.length === 1 && categories[0] === "custom") return openTopics("custom", "只選了「自訂」，但還沒有題目，先加幾題吧。");
    send({ t: "start", topics: mine });
  };
  let before: Settings | null = null; // 上一次的設定，用來標出房主剛改了哪一項
  update = () => {
    const s = state!, host = isHost(), boss = s.players.find((p) => p.id === s.hostId), set = (p: Partial<Settings>) => send({ t: "settings", settings: p });
    seats.replaceChildren(...Array.from({ length: MAX_PLAYERS }, (_, i) => {
      const p = s.players[i];
      return p ? h("li", { "data-anchor": `seat-${i}`, "data-who": p.id }, dot(p.color), h("b", {}, p.name), ...badges(), deviceIcon(p.device), p.id === me && h("small", { class: "you" }, "你"))
        : h("li", { class: "empty", "data-anchor": `seat-${i}` }, "空位");
    }));
    const n = Math.max(MIN_PLAYERS, s.players.length);
    const changed = (key: keyof Settings) => !!before && before[key] !== s.settings[key];
    // 選中的項目用房主的顏色圈起來。房主的是按鈕，其他人的只是文字
    const option = (key: keyof Settings, value: Settings[keyof Settings], cls: string, ...content: (Node | string)[]) => {
      const on = s.settings[key] === value, look = `${cls}${on ? " on" : ""}${on && changed(key) ? " fresh" : ""}`;
      return host ? h("button", { class: look, "aria-pressed": String(on), onclick: () => set({ [key]: value }) }, ...content)
        : h("div", { class: look, "aria-current": on ? "true" : undefined }, ...content);
    };
    const choices = <K extends Exclude<keyof Settings, "mode" | "categories">>(label: string, key: K, list: [Settings[K], string][], extra?: Node) =>
      h("div", { class: "choice", role: "group", "aria-label": label, "data-anchor": `set-${key}` }, h("span", {}, label),
        ...list.map(([v, text]) => option(key, v, "opt", text)), extra);
    // 類別可以複選。一個都沒選就是綜合，所以從綜合點任何一類，就會變成只出那一類
    const category = (c: Category | "mix") => {
      const has = (x: Settings) => (c === "mix" ? !x.categories.length : x.categories.includes(c)), on = has(s.settings);
      const look = `cat${on ? " on" : ""}${on && before && !has(before) ? " fresh" : ""}`;
      const pick = () => {
        send({ t: "category", category: c === "mix" ? null : c });
        if (c === "custom" && !on && !customTopics().length) openTopics("custom", "你還沒有自訂題目，先加幾題吧。");
      };
      return host ? h("button", { class: look, "aria-pressed": String(on), onclick: pick }, ...categoryFace(c))
        : h("div", { class: look, "aria-current": on ? "true" : undefined }, ...categoryFace(c));
    };
    settings.className = host ? "settings" : "settings watching";
    settings.style.setProperty("--c", boss?.color ?? "");
    settings.style.setProperty("--on-c", boss ? textOn(boss.color) : "");
    settings.replaceChildren(
      host ? h("div", { class: "note host-note", "data-anchor": "set-title" }, h("p", {}, "你是房主，點選項就能設定。"),
        s.players.length > 1 && h("button", { class: "tool", onclick: openTransfer }, "轉讓房主"))
        : h("h2", { class: "host-tab", "data-anchor": "set-title" }, h("span", {}, "房主"), h("b", {}, boss?.name ?? ""), h("span", {}, "設定中")),
      h("div", { class: "modes", role: "group", "aria-label": "玩法", "data-anchor": "set-mode" }, ...(Object.keys(MODES) as Mode[]).map((m) =>
        option("mode", m, "mode", miniLayout(m, n), h("b", {}, MODES[m].name), h("span", {}, MODES[m].desc)))),
      h("div", { class: "topic-choice", role: "group", "aria-label": "題目類別", "data-anchor": "set-categories" },
        h("div", {}, h("b", {}, "題目類別"), host && h("span", { class: "note" }, "可以選好幾種"),
          h("button", { class: "bank", onclick: () => openTopics(state!.settings.categories[0] ?? "animal") }, "題庫")),
        h("div", { class: "cats" }, category("mix"), ...CATEGORIES.map(category))),
      ...(s.settings.mode === "coop" ? [choices("查看鄰居", "peek", [["none", "看不到"], ["edge", "看邊邊"], ["all", "看全部"]])] : []),
      choices("回合", "rounds", ROUNDS.map((v) => [v, `${v} 回合`])),
      choices("作畫時間", "seconds", SECONDS.map((v) => [v, `${v} 秒`])),
      choices("AI 評審", "ai", [[true, "開啟"], [false, "關閉"]]));
    before = s.settings;
    fillTransfer();
    const enough = s.players.length >= MIN_PLAYERS;
    fill(foot, `${host}|${enough}|${hostName()}`, () => [host
      ? h("button", { class: "btn primary", disabled: !enough, onclick: start }, enough ? "開始作畫" : "再等 1 個人就能開始")
      : wave(`等 ${hostName()} 按下開始...`)]);
  };
  return [
    h("header", { class: "bar" }, h("button", { class: "link", onclick: leave }, "離開房間")),
    h("section", { class: "sheet lobby", "data-anchor": "sheet" },
      h("div", { class: "code-row", "data-anchor": "code" }, h("div", {}, h("span", {}, "房號"), h("strong", { class: "code" }, state!.code)), h("button", { class: "btn", onclick: copy }, "複製邀請連結")),
      seats, settings, foot),
  ];
}

function drawView(): Node[] {
  const s = state!, cell = s.cells.find((c) => c.playerId === me);
  const clock = h("strong", { class: "clock", role: "timer" }), people = h("ul", { class: "people" });
  const done = h("button", { class: "btn primary", onclick: () => send({ t: "done", done: !state!.players.find((p) => p.id === me)!.done }) });
  update = () => {
    people.replaceChildren(...state!.players.filter((p) => state!.cells.some((c) => c.playerId === p.id)).map((p) =>
      h("li", { "data-who": p.id }, dot(p.color), p.name, ...badges(), deviceIcon(p.device), p.done && h("b", {}, "✓"))));
    done.textContent = state!.players.find((p) => p.id === me)?.done ? "再改一下" : "畫好了";
  };
  const tick = () => {
    if (!clock.isConnected) return;
    const left = Math.max(0, deadline - performance.now());
    clock.textContent = String(Math.ceil(left / 1000));
    clock.classList.toggle("hurry", left < 10_000);
    if (left <= 0) pad?.lock();
    setTimeout(tick, 100);
  };
  requestAnimationFrame(tick);
  const head = h("header", { class: "topic" },
    h("div", {}, h("span", {}, `第 ${s.round} / ${s.settings.rounds} 回合・${CATEGORY_NAMES[s.category]}`), h("h1", {}, s.topic)));
  if (!cell) return [(head.append(clock), head), h("section", { class: "sheet wait", "data-anchor": "wait" }, h("p", {}, "這回合已經開始，下一回合就會有你的一塊。")), people];
  pad = new DrawPad(cell, s.cells, s.settings, send);
  if (s.settings.mode === "coop") head.append(h("div", { class: "where" },
    h("span", { class: "mini coop", role: "img", "aria-label": "你在整張畫裡的位置" }, ...s.cells.map((c) => h("i", {
      class: c === cell ? "mine" : "",
      style: { left: `${(c.rect.x / BOARD.w) * 100}%`, top: `${(c.rect.y / BOARD.h) * 100}%`, width: `${(c.rect.w / BOARD.w) * 100}%`, height: `${(c.rect.h / BOARD.h) * 100}%` },
    }, c === cell && "你"))), h("strong", {}, "你畫這一塊")));
  head.append(clock);
  return [head, pad.stage, h("footer", { class: "dock" }, pad.tools, h("div", { class: "dock-side" }, people, done))];
}

function paintBoard() {
  for (const cv of app.querySelectorAll<HTMLCanvasElement>("canvas[data-player]")) {
    const cell = state?.cells.find((c) => c.playerId === cv.dataset.player);
    if (!cell) continue;
    cv.width = cell.rect.w;
    cv.height = cell.rect.h;
    const ctx = cv.getContext("2d")!;
    ctx.translate(-cell.rect.x, -cell.rect.y);
    drawCell(ctx, cell.rect, board[cell.playerId] ?? []);
  }
}

function download() {
  const cv = document.createElement("canvas");
  cv.width = BOARD.w;
  cv.height = BOARD.h;
  const ctx = cv.getContext("2d")!;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, BOARD.w, BOARD.h);
  for (const c of state!.cells) {
    drawCell(ctx, c.rect, board[c.playerId] ?? []);
    if (state!.settings.mode === "versus") { ctx.strokeStyle = "#1c2b27"; ctx.lineWidth = 3; ctx.strokeRect(c.rect.x, c.rect.y, c.rect.w, c.rect.h); }
  }
  const topic = state!.topic;
  cv.toBlob((blob) => {
    if (!blob) return toast("圖片產生失敗，請再試一次。");
    const url = URL.createObjectURL(blob);
    h("a", { href: url, download: `${topic}.png` }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
}

function resultView(): Node[] {
  const s = state!, coop = s.settings.mode === "coop", voting = coop || !s.settings.ai;
  const tags = new Map<string, HTMLElement>(), hearts = new Map<string, HTMLButtonElement>();
  const pieces = s.cells.map((c, i) => {
    const tag = h("span", { class: "tag", "data-who": c.playerId });
    tags.set(c.playerId, tag);
    const mid = { x: c.rect.x + c.rect.w / 2 - BOARD.w / 2, y: c.rect.y + c.rect.h / 2 - BOARD.h / 2 };
    const heart = h("button", { class: "heart", disabled: c.playerId === me, onclick: () => send({ t: "vote", target: c.playerId }) });
    heart.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20.5C5.5 15.6 2.5 12.3 2.5 8.5A4.9 4.9 0 0 1 12 6.9a4.9 4.9 0 0 1 9.5 1.6c0 3.8-3 7.1-9.5 12z"/></svg><b></b>';
    hearts.set(c.playerId, heart);
    return h("div", {
      class: "piece", "data-anchor": `piece-${c.playerId}`,
      style: {
        left: `${(c.rect.x / BOARD.w) * 100}%`, top: `${(c.rect.y / BOARD.h) * 100}%`, width: `${(c.rect.w / BOARD.w) * 100}%`, height: `${(c.rect.h / BOARD.h) * 100}%`,
        "--dx": `${Math.sign(mid.x) * 14}%`, "--dy": `${mid.y ? Math.sign(mid.y) * 14 : (i % 2 ? 7 : -7)}%`, "--r": `${i % 2 ? 4 : -5}deg`, "--c": c.color,
      },
    }, h("canvas", { "data-player": c.playerId }), h("div", { class: "caption" }, tag, voting && heart));
  });
  const verdict = h("section", { class: "sheet verdict", "data-anchor": "verdict", "aria-live": "polite" }), foot = h("div", { class: "foot" });
  requestAnimationFrame(paintBoard);
  let shown = "";
  update = () => {
    const s = state!, j = s.judgement;
    for (const c of s.cells) {
      const n = Object.values(s.votes).filter((v) => v === c.playerId).length;
      const item = j?.items.find((x) => x.playerId === c.playerId);
      const tag = tags.get(c.playerId)!;
      tag.replaceChildren(h("b", {}, c.name), ...badges(), deviceIcon(c.device), item ? ` ${item.total} 分` : "");
      const heart = hearts.get(c.playerId)!, given = s.votes[me] === c.playerId;
      heart.setAttribute("aria-pressed", String(given));
      heart.setAttribute("aria-label", `${c.playerId === me ? "你的得票數" : given ? `收回給 ${c.name} 的愛心` : `給 ${c.name} 愛心`}，目前 ${n} 票`);
      heart.querySelector("b")!.textContent = String(n);
    }
    // 只在內容真的改變時更新，投票不會讓分數動畫重播
    const key = `${s.phase}|${s.judgeError}|${!!j}`;
    if (key !== shown) {
      shown = key;
      verdict.replaceChildren(...(s.phase === "judging" ? [h("p", { class: "thinking" }, "評審正在端詳作品…")]
        : s.judgeError ? [h("p", {}, s.judgeError)]
        : !j ? [h("p", {}, coop ? "這場不打分數，純好玩！" : "這場由大家投票決定勝負。")]
        : [
          ...(j.demo ? [h("p", { class: "demo" }, "示範模式：分數是隨機的，不是 AI 評分。")] : []),
          ...[...j.items].sort((a, b) => b.total - a.total).map((it) => {
            const c = s.cells.find((x) => x.playerId === it.playerId);
            return h("article", { class: "score", "data-who": c?.playerId },
              h("div", { class: "total" }, String(it.total)),
              h("div", {}, c ? h("h2", {}, dot(c.color), c.name, ...badges(), deviceIcon(c.device)) : h("h2", {}, "全隊得分"), h("p", {}, it.comment),
                h("ul", { class: "parts" }, ...it.parts.map((p) => h("li", {}, `${p.label} `, h("b", {}, String(p.score)))))));
          }),
        ]));
    }
    const last = s.round >= s.settings.rounds;
    fill(foot, `${s.phase}|${isHost()}|${hostName()}|${s.judgeError}|${s.canRetry}`, () => [
      h("button", { class: "btn", onclick: download }, "下載這張圖"),
      ...(s.phase !== "result" ? [] : isHost() ? [
        ...(s.judgeError && s.canRetry ? [h("button", { class: "btn", onclick: () => send({ t: "retry" }) }, "重新評分")] : []),
        h("button", { class: "btn primary", onclick: () => send({ t: "next" }) }, last ? "看總結" : "下一回合"),
      ] : [wave(`等 ${hostName()} 繼續...`)])]);
  };
  return [
    h("header", { class: "topic" }, h("div", {}, h("span", {}, `第 ${s.round} / ${s.settings.rounds} 回合・${CATEGORY_NAMES[s.category]}`), h("h1", {}, s.topic))),
    h("div", { class: "result-grid" },
      h("div", {}, h("div", { class: `board ${s.settings.mode}` }, ...pieces),
        voting && h("p", { class: "hint" }, coop ? "把愛心給你最喜歡的一塊，選出本回合 MVP。" : "把愛心給你最喜歡的一張。")),
      h("div", { class: "side" }, verdict, foot)),
  ];
}

function finalView(): Node[] {
  const s = state!, coop = s.settings.mode === "coop", foot = h("div", { class: "foot" });
  // 合作看 MVP 次數；各畫各的看分數，沒有 AI 評審時分數就是得票數
  const unit = coop ? "次" : s.settings.ai ? "分" : "票", points = (p: RoomState["players"][number]) => (coop ? p.mvp : p.score);
  const scored = s.history.filter((x) => x.teamScore !== null);
  const avg = scored.length ? Math.round(scored.reduce((n, x) => n + x.teamScore!, 0) / scored.length) : null;
  const ranked = [...s.players].sort((a, b) => points(b) - points(a));
  const rank = (v: number) => 1 + ranked.filter((p) => points(p) > v).length;
  const winners = ranked.filter((p) => points(p) > 0 && rank(points(p)) === 1).map((p) => p.name).join("、");
  update = () => fill(foot, `${isHost()}|${hostName()}`, () => [
    isHost() ? h("button", { class: "btn primary", onclick: () => send({ t: "lobby" }) }, "回房間再玩一場") : wave(`等 ${hostName()} 再開一場...`),
    h("button", { class: "btn", onclick: leave }, "離開房間")]);
  return [
    h("section", { class: "sheet final", "data-anchor": "final" },
      h("h1", {}, coop && avg !== null ? `全隊平均 ${avg} 分` : winners ? `${winners} ${coop ? "拿下 MVP" : "獲勝"}` : "收工"),
      coop && h("ol", { class: "history" }, ...s.history.map((x) => h("li", {}, h("span", {}, x.topic), s.settings.ai && h("b", {}, x.teamScore === null ? "未評分" : `${x.teamScore} 分`)))),
      coop && h("h2", {}, "MVP 次數"),
      h("ul", { class: "ranking" }, ...ranked.map((p) => h("li", { "data-who": p.id, "data-anchor": `rank-${p.id}` },
        h("em", {}, String(rank(points(p)))), dot(p.color), h("span", {}, p.name), ...badges(), deviceIcon(p.device), h("b", {}, `${points(p)} ${unit}`)))),
      foot),
  ];
}

// ---------- 啟動 ----------
render();
const seat = session.get();
if (seat && (!location.hash || location.hash.slice(1).toUpperCase() === seat.code))
  connect({ t: "join", code: seat.code, name: myName(), device: DEVICE, token: seat.token });
