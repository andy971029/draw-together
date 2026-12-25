import { randomUUID } from "node:crypto";
import {
  BOARD, CATEGORIES, MAX_CUSTOM_TOPICS, MAX_PLAYERS, SPLAT_INTERVAL_MS, MAX_FILL_POINTS, MAX_STROKE_POINTS, MIN_PLAYERS, ROUNDS, SECONDS, TOPIC_LENGTH, layout, viewRect, visibleParts,
  type Category, type Cell, type ClientMsg, type Device, type Judgement, type Phase, type RoomState, type ServerMsg, type Settings, type Splat, type Stroke,
} from "../shared/game.ts";
import { JudgeError, type Judge } from "./judge.ts";
import { pickTopic } from "../shared/topics.ts";

const COLORS = ["#e4572e", "#2d7dd2", "#f2b705", "#8f4fbf", "#17a398", "#e0559a"];
const MAX_JUDGE_TRIES = 3;
const MAX_STROKES = 800;
const MAX_NUMBERS = 80_000; // 每人每回合的座標數字上限
const GRACE_MS = 900; // 時間到之後，等最後一筆送達

type Send = (msg: ServerMsg) => void;
export interface Player {
  id: string; token: string; name: string; color: string; device: Device; lastSplat: number;
  send: Send | null; done: boolean; score: number; mvp: number;
  left?: boolean; // 遊戲途中主動離開：成績留到總結，但位子可以讓給新的人
}

export class Room {
  readonly code: string;
  readonly players: Player[] = [];
  emptySince: number | null = null;
  private judge: Judge;
  private phase: Phase = "lobby";
  private settings: Settings = { mode: "coop", categories: [], peek: "edge", ai: true, rounds: 3, seconds: 90 };
  private hostId = "";
  private round = 0;
  private topic = "";
  private category: Category = "custom";
  private usedTopics = new Set<string>();
  private customTopics: string[] = [];
  private endsAt = 0;
  private timer: NodeJS.Timeout | undefined;
  private peekTimer: NodeJS.Timeout | undefined;
  private changedFrom = new Map<string, number>(); // 上次通知鄰居後，每格從第幾筆開始有變動
  private cells: Cell[] = [];
  private strokes = new Map<string, Stroke[]>();
  private cleared = new Map<string, Stroke[]>(); // 最近一次「全部清掉」的內容，復原到空白時可以再救回來
  private judgement: Judgement | null = null;
  private judgeError: string | null = null;
  private judgeTries = 0;
  private votes = new Map<string, string>();
  private history: RoomState["history"] = [];

  constructor(code: string, judge: Judge) { this.code = code; this.judge = judge; }

  private get online() { return this.players.filter((p) => p.send); }

  join(name: string, token: string | undefined, device: Device, send: Send): Player | string {
    let p = token ? this.players.find((x) => x.token === token) : undefined;
    if (p) {
      p.send?.({ t: "error", message: "你已在另一個分頁開啟這場遊戲。", fatal: true });
      p.send = send;
      p.device = device;
      p.left = false;
    } else {
      if (this.phase === "lobby") this.dropOffline();
      const left = this.players.find((x) => x.left);
      if (this.players.length >= MAX_PLAYERS && left) this.remove(left);
      if (this.players.length >= MAX_PLAYERS) return "這個房間已經滿 6 人了。";
      const color = COLORS.find((c) => !this.players.some((x) => x.color === c))!;
      p = { id: randomUUID().slice(0, 8), token: randomUUID(), name, color, device, lastSplat: 0, send, done: false, score: 0, mvp: 0 };
      this.players.push(p);
    }
    this.emptySince = null;
    send({ t: "joined", code: this.code, id: p.id, token: p.token });
    this.sync();
    if (this.phase === "drawing" && this.cellOf(p.id)) {
      send({ t: "own", strokes: this.strokes.get(p.id) ?? [], cleared: this.cleared.get(p.id) });
      this.sendPeek(p);
    }
    if (this.phase === "judging" || this.phase === "result") send(this.boardMsg());
    return p;
  }

  disconnect(p: Player, send: Send): void {
    if (p.send !== send) return; // 已被新連線取代
    p.send = null;
    if (this.phase === "lobby") this.remove(p);
    this.afterLeave();
  }

  leave(p: Player): void {
    p.send = null;
    p.left = true;
    if (this.phase === "lobby") this.remove(p);
    this.afterLeave();
  }

  private remove(p: Player) {
    const i = this.players.indexOf(p);
    if (i >= 0) this.players.splice(i, 1);
  }
  private dropOffline() {
    for (const p of [...this.players]) if (!p.send) this.remove(p);
  }
  private afterLeave() {
    if (!this.online.length) this.emptySince = Date.now();
    this.sync();
    this.checkAllDone();
  }

  handle(p: Player, m: ClientMsg): void {
    const isHost = p.id === this.hostId;
    switch (m.t) {
      case "settings": {
        if (!isHost || this.phase !== "lobby") return;
        const s = { ...this.settings, ...m.settings }; // 只送有變動的欄位，連點時才不會互相蓋掉
        if (!["coop", "versus"].includes(s.mode) ||
          !["none", "edge", "all"].includes(s.peek) || typeof s.ai !== "boolean" || !ROUNDS.includes(s.rounds) || !SECONDS.includes(s.seconds)) return;
        this.settings = { mode: s.mode, categories: this.settings.categories, peek: s.peek, ai: s.ai, rounds: s.rounds, seconds: s.seconds };
        return this.sync();
      }
      case "category": {
        // 只送要切換的那一個，連點時才不會互相蓋掉
        const c = m.category, now = this.settings.categories;
        if (!isHost || this.phase !== "lobby" || (c !== null && !CATEGORIES.includes(c))) return;
        const next = c === null ? [] : CATEGORIES.filter((x) => (x === c) !== now.includes(x));
        this.settings = { ...this.settings, categories: next.length === CATEGORIES.length ? [] : next }; // 全選就是綜合
        return this.sync();
      }
      case "splat": {
        const splat = cleanSplat(m.splat), now = Date.now();
        // 網路會讓訊息擠在一起抵達，所以門檻比網頁端的間隔寬鬆
        const drawing = (x: Player) => this.phase === "drawing" && !!this.cellOf(x.id); // 正在畫的人不受干擾
        if (drawing(p) || !splat || now - p.lastSplat < SPLAT_INTERVAL_MS / 3) return;
        p.lastSplat = now;
        for (const x of this.online) if (x !== p && !drawing(x)) x.send!({ t: "splat", from: p.id, splat });
        return;
      }
      case "start":
        if (!isHost || this.phase !== "lobby") return;
        if (this.online.length < MIN_PLAYERS) return p.send?.({ t: "error", message: "至少要 2 個人才能開始。" });
        this.round = 0;
        this.customTopics = cleanTopics(m.topics);
        this.history = [];
        for (const x of this.players) { x.score = 0; x.mvp = 0; }
        return this.startRound();
      case "next":
        if (!isHost || this.phase !== "result") return;
        this.closeRound(); // 離線的人留在總結名單裡，開新回合時才移除
        if (this.round >= this.settings.rounds || this.online.length < MIN_PLAYERS) {
          this.phase = "final";
          return this.sync();
        }
        return this.startRound();
      case "retry":
        if (!isHost || this.phase !== "result" || !this.judgeError || this.judgeTries >= MAX_JUDGE_TRIES) return;
        return void this.runJudge();
      case "lobby":
        if (!isHost || this.phase !== "final") return;
        this.phase = "lobby";
        this.dropOffline();
        return this.sync();
      case "stroke": {
        const mine = this.ownStrokes(p), s = cleanStroke(m.stroke);
        if (!mine || !s || mine.length >= MAX_STROKES) return;
        if (mine.reduce((n, x) => n + x.pts.length, s.pts.length) > MAX_NUMBERS) return;
        mine.push(s);
        return this.queuePeek(p, mine.length - 1);
      }
      case "undo": {
        const mine = this.ownStrokes(p);
        if (!mine) return;
        if (!mine.pop()) {
          mine.push(...(this.cleared.get(p.id) ?? []));
          this.cleared.delete(p.id);
          return this.queuePeek(p, 0);
        }
        return this.queuePeek(p, mine.length);
      }
      case "clear": {
        const mine = this.ownStrokes(p);
        if (!mine?.length) return;
        this.cleared.set(p.id, mine.splice(0));
        return this.queuePeek(p, 0);
      }
      case "done":
        if (this.phase !== "drawing" || !this.cellOf(p.id)) return;
        p.done = m.done === true;
        this.sync();
        return this.checkAllDone();
      case "host":
        if (!isHost || this.phase !== "lobby" || !this.online.some((x) => x.id === m.target)) return;
        this.hostId = m.target;
        return this.sync();
      case "vote":
        // 合作模式選 MVP；沒有 AI 評審時，兩種玩法都靠投票
        if ((this.settings.mode !== "coop" && this.settings.ai) || (this.phase !== "judging" && this.phase !== "result")) return;
        if (m.target === p.id || !this.cellOf(m.target)) return;
        if (this.votes.get(p.id) === m.target) this.votes.delete(p.id); // 再點一次收回
        else this.votes.set(p.id, m.target);
        return this.sync();
    }
  }

  dispose(): void {
    clearTimeout(this.timer);
    clearTimeout(this.peekTimer);
    this.peekTimer = undefined;
    this.phase = "final";
  }

  private cellOf(id: string) { return this.cells.find((c) => c.playerId === id); }
  private ownStrokes(p: Player) { return this.phase === "drawing" ? this.strokes.get(p.id) : undefined; }

  private startRound() {
    this.dropOffline();
    this.round++;
    ({ topic: this.topic, category: this.category } = pickTopic(this.settings.categories, this.usedTopics, this.customTopics));
    this.judgement = null;
    this.judgeError = null;
    this.judgeTries = 0;
    this.votes.clear();
    const order = this.players.map((p) => ({ p, k: Math.random() })).sort((a, b) => a.k - b.k).map((x) => x.p);
    const rects = layout(this.settings.mode, order.length);
    this.cells = order.map((p, i) => ({ playerId: p.id, name: p.name, color: p.color, device: p.device, rect: rects[i] }));
    this.strokes = new Map(order.map((p) => [p.id, []]));
    this.cleared.clear();
    for (const p of this.players) p.done = false;
    this.changedFrom.clear();
    this.phase = "drawing";
    this.endsAt = Date.now() + this.settings.seconds * 1000;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.finishDrawing(), this.settings.seconds * 1000 + GRACE_MS);
    this.sync();
  }

  private checkAllDone() {
    if (this.phase !== "drawing") return;
    const active = this.online.filter((p) => this.cellOf(p.id));
    if (active.length && active.every((p) => p.done)) this.finishDrawing();
  }

  private finishDrawing() {
    if (this.phase !== "drawing") return;
    clearTimeout(this.timer);
    clearTimeout(this.peekTimer);
    this.peekTimer = undefined;
    this.phase = this.settings.ai ? "judging" : "result";
    this.broadcast(this.boardMsg());
    if (this.settings.ai) void this.runJudge();
    else this.sync();
  }

  private async runJudge() {
    const round = this.round, cells = this.cells;
    this.phase = "judging";
    this.judgeError = null;
    this.judgeTries++;
    this.sync();
    try {
      const j = await this.judge({ mode: this.settings.mode, peek: this.settings.peek, topic: this.topic, category: this.category, cells, strokes: this.strokes });
      if (this.phase !== "judging" || this.cells !== cells) return;
      this.judgement = j;
      for (const item of j.items) {
        const p = this.players.find((x) => x.id === item.playerId);
        if (p) p.score += item.total;
      }
    } catch (e) {
      console.error(`[judge] ${this.code} 第 ${round} 回合失敗：`, e instanceof Error ? e.message : e);
      if (this.phase !== "judging" || this.cells !== cells) return;
      this.judgeError = e instanceof JudgeError ? e.message : "評審暫時失聯，這回合還沒有分數。";
    }
    this.phase = "result";
    this.sync();
  }

  private closeRound() {
    const coop = this.settings.mode === "coop";
    this.history.push({ round: this.round, topic: this.topic, teamScore: coop ? this.judgement?.items[0].total ?? null : null });
    const tally = new Map<string, number>();
    for (const target of this.votes.values()) tally.set(target, (tally.get(target) ?? 0) + 1);
    const top = Math.max(0, ...tally.values());
    for (const p of this.players) {
      if (top && tally.get(p.id) === top) p.mvp++;
      // 各畫各的沒有 AI 評審時，得票數就是分數
      if (!coop && !this.settings.ai) p.score += tally.get(p.id) ?? 0;
    }
  }

  private queuePeek(owner: Player, from: number) {
    if (this.settings.mode !== "coop" || this.settings.peek === "none" || this.phase !== "drawing") return;
    this.changedFrom.set(owner.id, Math.min(from, this.changedFrom.get(owner.id) ?? Infinity));
    this.peekTimer ??= setTimeout(() => {
      this.peekTimer = undefined;
      for (const p of this.online) this.sendPeek(p, this.changedFrom);
      this.changedFrom.clear();
    }, 400);
  }
  /** changed 省略時傳送全部鄰居目前的畫面 */
  private sendPeek(p: Player, changed?: Map<string, number>) {
    const cell = this.cellOf(p.id), { mode, peek } = this.settings;
    if (!cell || mode !== "coop" || peek === "none") return;
    const view = viewRect(mode, peek, cell.rect);
    const cells = this.cells.filter((c) => c !== cell && (!changed || changed.has(c.playerId))).map((c) => {
      const strokes = this.strokes.get(c.playerId)!;
      // 看全部時資料量大，只傳有變動的部分；看邊邊的筆畫裁切過，編號對不上，所以整格重傳
      const from = peek === "all" ? changed?.get(c.playerId) ?? 0 : 0;
      return { playerId: c.playerId, from, strokes: peek === "all" ? strokes.slice(from) : visibleParts(strokes, view) };
    });
    if (cells.length) p.send?.({ t: "peek", cells });
  }

  private boardMsg(): ServerMsg { return { t: "board", strokes: Object.fromEntries(this.strokes) }; }
  private broadcast(m: ServerMsg) { for (const p of this.online) p.send!(m); }

  private sync() {
    if (!this.online.some((p) => p.id === this.hostId)) this.hostId = this.online[0]?.id ?? this.hostId;
    this.broadcast({
      t: "state",
      state: {
        code: this.code, phase: this.phase, hostId: this.hostId, settings: this.settings,
        players: this.players.map((p) => ({ id: p.id, name: p.name, color: p.color, device: p.device, online: !!p.send, done: p.done, score: p.score, mvp: p.mvp })),
        round: this.round, topic: this.topic, category: this.category, remainingMs: Math.max(0, this.endsAt - Date.now()),
        cells: this.cells, judgement: this.judgement, judgeError: this.judgeError,
        canRetry: this.judgeTries < MAX_JUDGE_TRIES,
        votes: Object.fromEntries(this.votes), history: this.history,
      },
    });
  }
}

export function cleanStroke(s: unknown): Stroke | null {
  const { color, size, pts, loops } = (s ?? {}) as Partial<Stroke>;
  if (typeof color !== "string" || !/^#[0-9a-f]{6}$/i.test(color)) return null;
  if (typeof size !== "number" || !(size >= 1 && size <= 120)) return null;
  if (!Array.isArray(pts) || pts.length < 2 || pts.length % 2 || pts.length > (loops ? MAX_FILL_POINTS : MAX_STROKE_POINTS) * 2) return null;
  if (!pts.every((n) => Number.isFinite(n) && n >= -100 && n <= BOARD.w + 100)) return null;
  const clean = { color, size, pts: pts.map((n) => Math.round(n * 10) / 10) };
  if (loops === undefined) return clean;
  // 每一圈至少三個點，最後一圈剛好用完所有的點
  if (!Array.isArray(loops) || loops.length > MAX_FILL_POINTS || loops.at(-1) !== pts.length) return null;
  if (!loops.every((end, i) => Number.isInteger(end) && end % 2 === 0 && end - (i ? loops[i - 1] : 0) >= 6)) return null;
  return { ...clean, loops: [...loops] };
}

export function cleanSplat(s: unknown): Splat | null {
  const { anchor, x, y, seed } = (s ?? {}) as Partial<Splat>;
  if (typeof anchor !== "string" || !/^[a-z0-9-]{0,20}$/.test(anchor)) return null;
  const inside = (n: unknown): n is number => typeof n === "number" && n >= 0 && n <= 1;
  if (!inside(x) || !inside(y) || !Number.isInteger(seed)) return null;
  return { anchor, x, y, seed: seed! | 0 };
}

export function cleanTopics(list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  const clean = list.slice(0, MAX_CUSTOM_TOPICS).filter((t) => typeof t === "string")
    .map((t) => t.replace(/[\s「」]+/g, " ").trim().slice(0, TOPIC_LENGTH)).filter(Boolean);
  return [...new Set(clean)];
}
