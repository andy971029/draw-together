// 前後端共用：畫板尺寸、切割方式、訊息格式。

/** 前後端分開部署；訊息格式不相容時加 1，舊網頁會被要求重新整理 */
export const PROTOCOL = 4;

export const BOARD = { w: 1200, h: 800 };
export const PEEK = 48; // 「看邊邊」時，看得到鄰居邊界的寬度
export const MAX_CUSTOM_TOPICS = 200;
export const TOPIC_LENGTH = 20;
export const MIN_PLAYERS = 2;
export const MAX_PLAYERS = 6;
export const MAX_STROKE_POINTS = 1000;
export const MAX_FILL_POINTS = 4000; // 顏料桶一次填色的輪廓點數
export const ROUNDS = [1, 3, 5, 8];
export const SECONDS = [45, 60, 90, 120];

export type Mode = "coop" | "versus";
export const CATEGORIES = ["animal", "food", "object", "vehicle", "nature", "job", "sport", "place", "anime", "brand", "custom"] as const;
export type Category = (typeof CATEGORIES)[number];
export type Builtin = Exclude<Category, "custom">;
export type Peek = "none" | "edge" | "all"; // 合作模式中能看到鄰居多少畫布
export type Device = "mobile" | "desktop";
export type Phase = "lobby" | "drawing" | "judging" | "result" | "final";
export interface Rect { x: number; y: number; w: number; h: number }
/**
 * pts 是攤平的 [x0,y0,x1,y1,...]，使用整張畫板的座標。
 * 有 loops 的是顏料桶填的色塊：pts 依序是好幾圈輪廓，loops 是每一圈在 pts 裡結束的位置，size 是往外多蓋的寬度。
 */
export interface Stroke { color: string; size: number; pts: number[]; loops?: number[] }
export interface Settings { mode: Mode; categories: Category[] /* 空的代表綜合 */; peek: Peek; ai: boolean; rounds: number; seconds: number }
export interface Cell { playerId: string; name: string; color: string; device: Device; rect: Rect }

export interface ScoreItem {
  playerId: string | null; // null 代表全隊
  total: number; // 0-100
  parts: { label: string; score: number }[]; // 各項 0-10
  comment: string;
}
export interface Judgement { demo: boolean; items: ScoreItem[] }

export interface PlayerView {
  id: string; name: string; color: string; device: Device;
  online: boolean; done: boolean; score: number; mvp: number;
}
export interface RoomState {
  code: string; phase: Phase; hostId: string; settings: Settings;
  players: PlayerView[];
  round: number; topic: string; category: Category; remainingMs: number;
  cells: Cell[];
  judgement: Judgement | null; judgeError: string | null; canRetry: boolean;
  votes: Record<string, string>; // 投票者 -> 被投的人
  history: { round: number; topic: string; teamScore: number | null }[];
}

/** 等候室的噴濺效果。x、y 是在 anchor 區塊內的比例位置；anchor 空字串代表整個頁面 */
export interface Splat { anchor: string; x: number; y: number; seed: number }
export const SPLAT_INTERVAL_MS = 90;

export type ClientMsg =
  | { t: "create"; name: string; device?: Device }
  | { t: "join"; code: string; name: string; device?: Device; token?: string }
  | { t: "splat"; splat: Splat }
  | { t: "settings"; settings: Partial<Omit<Settings, "categories">> }
  | { t: "category"; category: Category | null } // 切換一個類別；null 代表綜合
  | { t: "start"; topics?: string[] } | { t: "next" } | { t: "retry" } | { t: "lobby" } | { t: "leave" }
  | { t: "stroke"; stroke: Stroke } | { t: "undo" } | { t: "clear" }
  | { t: "done"; done: boolean }
  | { t: "host"; target: string } // 房主轉讓
  | { t: "vote"; target: string };

export interface PeekCell { playerId: string; from: number; strokes: Stroke[] }

export type ServerMsg =
  | { t: "splat"; from: string; splat: Splat }
  | { t: "joined"; code: string; id: string; token: string }
  | { t: "error"; message: string; fatal?: boolean }
  | { t: "state"; state: RoomState }
  | { t: "own"; strokes: Stroke[]; cleared?: Stroke[] }
  /** 每格從第 from 筆開始換成 strokes，前面的不變 */
  | { t: "peek"; cells: PeekCell[] }
  | { t: "board"; strokes: Record<string, Stroke[]> };

/** 依模式與人數切割畫板 */
export function layout(mode: Mode, n: number): Rect[] {
  const { w, h } = BOARD;
  const row = (count: number, y: number, rh: number): Rect[] =>
    Array.from({ length: count }, (_, i) => ({ x: (w / count) * i, y, w: w / count, h: rh }));
  if (n <= 3) return row(Math.max(n, 1), 0, h);
  if (n === 4) return [...row(2, 0, h / 2), ...row(2, h / 2, h / 2)];
  if (n === 5) {
    // 合作模式要填滿整張圖；對戰模式則每格一樣大才公平
    if (mode === "coop") return [...row(2, 0, h / 2), ...row(3, h / 2, h / 2)];
    const s = w / 3;
    return [...row(3, 0, h / 2), { x: s / 2, y: h / 2, w: s, h: h / 2 }, { x: s * 1.5, y: h / 2, w: s, h: h / 2 }];
  }
  return [...row(3, 0, h / 2), ...row(3, h / 2, h / 2)];
}

/** 玩家作畫時看得到的範圍：自己的區塊，合作模式再依設定加上鄰居的部分 */
export function viewRect(mode: Mode, peek: Peek, r: Rect): Rect {
  if (mode === "versus" || peek === "none") return r;
  if (peek === "all") return { x: 0, y: 0, ...BOARD };
  const x = Math.max(0, r.x - PEEK), y = Math.max(0, r.y - PEEK);
  return {
    x, y,
    w: Math.min(BOARD.w, r.x + r.w + PEEK) - x,
    h: Math.min(BOARD.h, r.y + r.h + PEEK) - y,
  };
}

/** 只留下會出現在 view 裡的筆畫片段，其餘不傳給鄰居，避免偷看 */
export function visibleParts(strokes: Stroke[], view: Rect): Stroke[] {
  const out: Stroke[] = [];
  for (const s of strokes) {
    const m = s.size / 2;
    const hit = (ax: number, ay: number, bx: number, by: number) =>
      Math.max(ax, bx) >= view.x - m && Math.min(ax, bx) <= view.x + view.w + m &&
      Math.max(ay, by) >= view.y - m && Math.min(ay, by) <= view.y + view.h + m;
    const p = s.pts;
    if (s.loops) {
      const part = clipFill(s, { x: view.x - m - 1, y: view.y - m - 1, w: view.w + s.size + 2, h: view.h + s.size + 2 });
      if (part) out.push(part);
      continue;
    }
    if (p.length === 2) {
      if (hit(p[0], p[1], p[0], p[1])) out.push(s);
      continue;
    }
    let run: number[] = [];
    const flush = () => { if (run.length) out.push({ ...s, pts: run }); run = []; };
    for (let i = 0; i + 3 < p.length; i += 2) {
      if (hit(p[i], p[i + 1], p[i + 2], p[i + 3])) {
        if (!run.length) run.push(p[i], p[i + 1]);
        run.push(p[i + 2], p[i + 3]);
      } else flush();
    }
    flush();
  }
  return out;
}

const eachLoop = (s: Stroke) => s.loops!.map((end, i) => s.pts.slice(i ? s.loops![i - 1] : 0, end));

/** 把色塊裁到 r 的範圍內，逐一切掉四個邊以外的部分 */
function clipFill(s: Stroke, r: Rect): Stroke | null {
  const pts: number[] = [], loops: number[] = [];
  for (let p of eachLoop(s)) {
    for (const [axis, sign, limit] of [[0, 1, r.x], [0, -1, r.x + r.w], [1, 1, r.y], [1, -1, r.y + r.h]]) {
      const next: number[] = [], n = p.length;
      for (let i = 0; i < n; i += 2) {
        const j = (i + 2) % n, a = (p[i + axis] - limit) * sign, b = (p[j + axis] - limit) * sign;
        if (a >= 0) next.push(p[i], p[i + 1]);
        if (a >= 0 !== b >= 0) {
          const t = a / (a - b);
          next.push(...[0, 1].map((k) => Math.round((p[i + k] + (p[j + k] - p[i + k]) * t) * 10) / 10));
        }
      }
      p = next;
    }
    if (p.length < 6) continue;
    for (const n of p) pts.push(n);
    loops.push(pts.length);
  }
  return loops.length ? { ...s, pts, loops } : null;
}

/** 瀏覽器 Canvas 與伺服器端 canvas 都符合的最小介面 */
export interface Ctx {
  fillStyle: unknown; strokeStyle: unknown; lineWidth: number; lineCap: string; lineJoin: string;
  save(): void; restore(): void; beginPath(): void; clip(): void;
  rect(x: number, y: number, w: number, h: number): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  arc(x: number, y: number, r: number, a: number, b: number): void;
  moveTo(x: number, y: number): void; lineTo(x: number, y: number): void;
  quadraticCurveTo(a: number, b: number, c: number, d: number): void;
  closePath(): void; stroke(): void; fill(rule?: "nonzero" | "evenodd"): void;
}

export function drawStroke(ctx: Ctx, s: Stroke): void {
  const p = s.pts, n = p.length;
  if (n < 2) return;
  ctx.beginPath();
  if (s.loops) {
    for (const l of eachLoop(s)) {
      ctx.moveTo(l[0], l[1]);
      for (let i = 2; i < l.length; i += 2) ctx.lineTo(l[i], l[i + 1]);
      ctx.closePath();
    }
    ctx.fillStyle = ctx.strokeStyle = s.color;
    ctx.fill("evenodd");
    ctx.lineWidth = s.size;
    ctx.lineJoin = "round";
    if (s.size > 0) ctx.stroke();
    return;
  }
  if (n === 2) {
    ctx.fillStyle = s.color;
    ctx.arc(p[0], p[1], s.size / 2, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  ctx.strokeStyle = s.color;
  ctx.lineWidth = s.size;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.moveTo(p[0], p[1]);
  for (let i = 2; i + 3 < n; i += 2)
    ctx.quadraticCurveTo(p[i], p[i + 1], (p[i] + p[i + 2]) / 2, (p[i + 1] + p[i + 3]) / 2);
  ctx.lineTo(p[n - 2], p[n - 1]);
  ctx.stroke();
}

/** 畫出一格；超出該格的筆畫會被裁掉 */
export function drawCell(ctx: Ctx, rect: Rect, strokes: Stroke[]): void {
  ctx.save();
  ctx.beginPath();
  ctx.rect(rect.x, rect.y, rect.w, rect.h);
  ctx.clip();
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
  for (const s of strokes) drawStroke(ctx, s);
  ctx.restore();
}
