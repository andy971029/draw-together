import { BOARD, MAX_STROKE_POINTS, PEEK, drawCell, drawStroke, viewRect, type Cell, type ClientMsg, type PeekCell, type Rect, type Settings, type Stroke } from "../../shared/game.ts";
import { h } from "./dom.ts";
import { bucket } from "./fill.ts";

const COLORS: [string, string][] = [
  ["#1b1b1f", "黑"], ["#8a8d91", "灰"], ["#d7263d", "紅"], ["#f58a1f", "橘"], ["#ffd23f", "黃"], ["#3aa655", "綠"],
  ["#1fb5c9", "青"], ["#2463c9", "藍"], ["#8447b8", "紫"], ["#f49ac1", "粉紅"], ["#8a5a33", "咖啡"], ["#f6cfa8", "膚"],
];
/** 畫布外側留給鄰居名牌的寬度（px） */
const TAB = 28;
const SIZES = [4, 10, 24, 60];
const WHITE = "#ffffff";

const FONT = '"Noto Sans TC", "Microsoft JhengHei UI", "PingFang TC", sans-serif';

const ICONS = {
  brush: '<path d="M10.2 12.8 19 3.2a1.4 1.4 0 0 1 2 2l-9.4 9"/><path class="fill" d="M11.8 14.3c1 2.7-1 6.2-4.6 6.2-2 0-3.6-.6-4.7-1.7 1.8-.3 2-1.4 2.4-3 .5-2.3 4.7-4 6.9-1.5z"/>',
  bucket: '<path d="M10.5 3.5 19 12l-7.2 7.2a1.6 1.6 0 0 1-2.3 0L3.3 13a1.6 1.6 0 0 1 0-2.3zM7.5 1.5l5 5"/><path class="fill" d="M3 12h16l-7.2 7.2a1.6 1.6 0 0 1-2.3 0z"/><path class="fill" d="M21 15.2c1.2 1.8 1.8 2.9 1.8 3.9a1.8 1.8 0 0 1-3.6 0c0-1 .6-2.1 1.8-3.9z"/>',
  eraser: '<path d="M14.2 3.6 20.9 10.3a1.5 1.5 0 0 1 0 2.1L13.3 20H8.2l-4.6-4.6a1.5 1.5 0 0 1 0-2.1l8.5-9.7a1.5 1.5 0 0 1 2.1 0zM8 8.3l8.4 8.4M5 20.5h16"/>',
  undo: '<path d="M8.5 4 3.5 9l5 5M4 9h10.5a5.5 5.5 0 0 1 0 11H8"/>',
  clear: '<path d="M4 6.5h16M9 6.5V3.5h6v3M6 6.5l1 14h10l1-14M10 10.5v6M14 10.5v6"/>',
};
/** 只有圖示的工具按鈕，名稱留給提示文字與螢幕報讀 */
function iconButton(icon: keyof typeof ICONS, name: string, attrs: Record<string, unknown>) {
  const el = h("button", { class: "tool icon", title: name, "aria-label": name, "data-tool": icon, ...attrs });
  el.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[icon]}</svg>`;
  return el;
}

/** 箭頭朝外是展開、朝內是摺疊 */
function foldIcon(folded: boolean) {
  const el = h("i", { class: "fold", "aria-hidden": "true" });
  el.innerHTML = `<svg viewBox="0 0 16 16"><path d="${folded ? "M9.5 2.5h4v4M13.5 2.5 9 7M6.5 13.5h-4v-4M2.5 13.5 7 9" : "M13 7H9V3M9 7l4.5-4.5M3 9h4v4M7 9l-4.5 4.5"}"/></svg>`;
  return el;
}

function overlap(a: Rect, b: Rect): Rect | null {
  const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
  const w = Math.min(a.x + a.w, b.x + b.w) - x, ht = Math.min(a.y + a.h, b.y + b.h) - y;
  return w > 0.5 && ht > 0.5 ? { x, y, w, h: ht } : null;
}

type Side = "top" | "right" | "bottom" | "left";
interface Tab { cell: Cell; area: Rect; side: Side; corner?: "left" | "right" }

/** 作畫區：自己那一格、鄰居露出的邊，以及工具列 */
export class DrawPad {
  readonly stage = h("div", { class: "stage" });
  readonly tools = h("div", { class: "tools" });
  private canvas = h("canvas", { "aria-label": "你的畫布" });
  private frame = h("div", { class: "frame" }, this.canvas);
  private ctx = this.canvas.getContext("2d")!;
  private cell: Rect;
  private view: Rect;
  private send: (m: ClientMsg) => void;
  private strokes: Stroke[] = [];
  private cleared: Stroke[] = []; // 最近一次「全部清掉」的內容，和伺服器一致
  private neighbors: Cell[] = [];
  private mine: Cell;
  private cells: Cell[];
  private settings: Settings;
  private peek = new Map<string, Stroke[]>();
  private current: Stroke | null = null;
  private pointer: number | null = null;
  private tap: { who: Cell; x: number; y: number } | null = null; // 按在鄰居的畫布上，放開前沒移動就算點擊
  private color = COLORS[0][0];
  private size = SIZES[1];
  private tool: "brush" | "bucket" | "eraser" = "brush";
  private locked = false;
  private queued = false;
  private observer = new ResizeObserver(() => this.fit());

  constructor(cell: Cell, cells: Cell[], settings: Settings, send: (m: ClientMsg) => void) {
    this.cell = cell.rect;
    this.mine = cell;
    this.cells = cells;
    this.settings = settings;
    this.view = viewRect(settings.mode, settings.peek, cell.rect);
    this.findNeighbors();
    this.send = send;
    this.stage.append(this.frame);
    this.observer.observe(this.stage);
    this.canvas.addEventListener("pointerdown", this.down);
    this.canvas.addEventListener("pointermove", this.move);
    this.canvas.addEventListener("pointerup", this.up);
    this.canvas.addEventListener("pointercancel", this.up);
    window.addEventListener("keydown", this.key);
    this.renderTools();
  }

  private findNeighbors() {
    this.neighbors = this.view === this.cell ? [] : this.cells.filter((c) => c !== this.mine && overlap(c.rect, this.view));
  }

  // ---------- 看全部時的摺疊：畫面仍是一個長方形，摺起某人就是把那一側收到只剩他的邊邊 ----------
  private get foldable() { return this.settings.mode === "coop" && this.settings.peek === "all"; }
  private get expanded() { return this.view.w >= BOARD.w - 0.5 && this.view.h >= BOARD.h - 0.5; }
  private folded({ rect }: Cell) {
    const o = overlap(rect, this.view);
    return !o || o.w < rect.w - 0.5 || o.h < rect.h - 0.5;
  }
  private toggle(who: Cell) {
    const v = this.view, m = this.cell, c = who.rect;
    let left = v.x, top = v.y, right = v.x + v.w, bottom = v.y + v.h;
    if (this.folded(who)) {
      if (c.x < left - 0.5) left = 0;
      if (c.y < top - 0.5) top = 0;
      if (c.x + c.w > right + 0.5) right = BOARD.w;
      if (c.y + c.h > bottom + 0.5) bottom = BOARD.h;
    } else if (c.x >= m.x + m.w - 0.5) right = c.x + PEEK;
    else if (c.x + c.w <= m.x + 0.5) left = c.x + c.w - PEEK;
    else if (c.y >= m.y + m.h - 0.5) bottom = c.y + PEEK;
    else top = c.y + c.h - PEEK;
    this.show({ x: left, y: top, w: right - left, h: bottom - top });
  }
  private show(view: Rect) {
    this.view = view;
    this.findNeighbors();
    this.fit();
    this.renderTools();
  }
  /** 點在哪位鄰居的畫布上；太靠近自己的邊界不算，免得畫到邊邊時誤觸 */
  private neighborAt([x, y]: number[]): Cell | null {
    const c = this.cell, near = 8;
    if (!this.foldable || (x > c.x - near && x < c.x + c.w + near && y > c.y - near && y < c.y + c.h + near)) return null;
    return this.neighbors.find(({ rect: r }) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h) ?? null;
  }

  setOwn(strokes: Stroke[], cleared: Stroke[] = []) { this.strokes = strokes; this.cleared = cleared; this.queue(); }
  setPeek(cells: PeekCell[]) {
    for (const c of cells) this.peek.set(c.playerId, [...(this.peek.get(c.playerId) ?? []).slice(0, c.from), ...c.strokes]);
    this.queue();
  }

  /** 時間到：送出畫到一半的那一筆並鎖住畫布 */
  lock() {
    if (this.locked) return;
    this.commit();
    this.locked = true;
    this.stage.classList.add("locked");
  }

  destroy() {
    this.observer.disconnect();
    window.removeEventListener("keydown", this.key);
  }

  private down = (e: PointerEvent) => {
    if (this.locked || this.pointer !== null || e.button !== 0) return;
    e.preventDefault();
    this.pointer = e.pointerId;
    this.canvas.setPointerCapture(e.pointerId);
    const at = this.at(e), who = this.neighborAt(at);
    this.tap = who && { who, x: e.clientX, y: e.clientY };
    if (this.tool === "bucket") {
      if (!who) this.pour(at);
      return;
    }
    this.current = { color: this.tool === "eraser" ? WHITE : this.color, size: this.size, pts: at };
    this.queue();
  };
  private pour(at: number[]) {
    const c = this.cell, near = 8;
    if (at[0] < c.x - near || at[0] > c.x + c.w + near || at[1] < c.y - near || at[1] > c.y + c.h + near) return; // 點在鄰居那邊
    this.current = bucket(c, this.strokes, this.color, at);
    this.commit();
  }
  private move = (e: PointerEvent) => {
    if (this.pointer === null) this.canvas.style.cursor = this.neighborAt(this.at(e)) ? "pointer" : "";
    if (e.pointerId !== this.pointer) return;
    if (this.tap && Math.hypot(e.clientX - this.tap.x, e.clientY - this.tap.y) > 8) this.tap = null;
    if (!this.current) return;
    const events = e.getCoalescedEvents?.() ?? [];
    for (const ev of events.length ? events : [e]) {
      const pts = this.current.pts, [x, y] = this.at(ev);
      if (Math.hypot(x - pts[pts.length - 2], y - pts[pts.length - 1]) < 1.5) continue;
      pts.push(x, y);
      if (pts.length >= MAX_STROKE_POINTS * 2) {
        const { color, size }: Stroke = this.current;
        this.commit();
        this.current = { color, size, pts: [x, y] };
      }
    }
    this.queue();
  };
  private up = (e: PointerEvent) => {
    if (e.pointerId !== this.pointer) return;
    this.pointer = null;
    const tap = this.tap;
    this.tap = null;
    if (tap && !this.locked) {
      this.current = null;
      if (e.type === "pointerup") this.toggle(tap.who);
      return;
    }
    this.commit();
  };
  private key = (e: KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); this.undo(); }
  };

  private commit() {
    if (!this.current) return;
    this.strokes.push(this.current);
    this.send({ t: "stroke", stroke: this.current });
    this.current = null;
    this.queue();
  }
  private undo() {
    if (this.locked || this.current || !(this.strokes.length || this.cleared.length)) return;
    if (!this.strokes.pop()) { this.strokes = this.cleared; this.cleared = []; }
    this.send({ t: "undo" });
    this.queue();
  }
  private clear() {
    if (this.locked || this.current || !this.strokes.length) return;
    this.cleared = this.strokes;
    this.strokes = [];
    this.send({ t: "clear" });
    this.queue();
  }

  private at(e: PointerEvent): number[] {
    const r = this.canvas.getBoundingClientRect(), v = this.view;
    const clamp = (n: number, lo: number, hi: number) => Math.round(Math.min(hi, Math.max(lo, n)) * 10) / 10;
    return [
      clamp(v.x + ((e.clientX - r.left) / r.width) * v.w, v.x - 50, v.x + v.w + 50),
      clamp(v.y + ((e.clientY - r.top) / r.height) * v.h, v.y - 50, v.y + v.h + 50),
    ];
  }

  private fit() {
    const { clientWidth: w, clientHeight: ht } = this.stage;
    if (!w || !ht) return;
    const v = this.view, dpr = window.devicePixelRatio || 1;
    // 名牌放在畫布外面才不會擋到畫。左右鄰居的名牌可以放旁邊（直排）或上下緣的角落（橫排），選畫布能比較大的那種
    const plans = [this.tabs(true), this.tabs(false)].filter((t) => t !== null).map((tabs) => {
      const room = (side: Side) => (tabs.some((t) => t.side === side) ? TAB : 0);
      const pad = { top: room("top"), right: room("right"), bottom: room("bottom"), left: room("left") };
      return { tabs, pad, k: Math.min((w - pad.left - pad.right) / v.w, (ht - pad.top - pad.bottom) / v.h) };
    });
    const { tabs, pad, k } = plans[1]?.k > plans[0].k + 0.001 ? plans[1] : plans[0];
    this.frame.style.padding = `${pad.top}px ${pad.right}px ${pad.bottom}px ${pad.left}px`;
    this.frame.replaceChildren(this.canvas, ...tabs.map(({ cell, side, area, corner }) => {
      const flat = side === "top" || side === "bottom";
      const style: Record<string, string> = { "--c": cell.color, [side]: "0" };
      if (corner) { style[corner] = `${pad[corner]}px`; style["max-width"] = `${(v.w * k) / 2 - 4}px`; }
      else if (flat) { style.left = `${pad.left + (area.x - v.x + area.w / 2) * k}px`; style["max-width"] = `${area.w * k - 4}px`; }
      else { style.top = `${pad.top + (area.y - v.y + area.h / 2) * k}px`; style["max-height"] = `${area.h * k - 4}px`; }
      const look = `tab ${corner ? "corner" : flat ? "flat" : "tall"}`, name = h("b", {}, cell.name);
      if (!this.foldable) return h("div", { class: look, style }, name);
      const folded = this.folded(cell);
      return h("button", { class: look, style, title: folded ? "展開" : "摺疊", "aria-expanded": String(!folded), "data-tab": cell.playerId, onclick: () => {
        if (this.locked || this.current) return;
        this.toggle(cell);
        this.frame.querySelector<HTMLElement>(`[data-tab="${cell.playerId}"]`)?.focus({ preventScroll: true });
      } }, name, foldIcon(folded));
    }));
    this.canvas.style.width = `${this.view.w * k}px`;
    this.canvas.style.height = `${this.view.h * k}px`;
    this.canvas.width = Math.round(this.view.w * k * dpr);
    this.canvas.height = Math.round(this.view.h * k * dpr);
    this.paint();
  }
  private queue() {
    if (this.queued) return;
    this.queued = true;
    requestAnimationFrame(() => { this.queued = false; this.paint(); });
  }
  private paint() {
    const { ctx, view: v, cell: c } = this, k = this.canvas.width / v.w;
    ctx.setTransform(k, 0, 0, k, -v.x * k, -v.y * k);
    for (const n of this.neighbors) {
      drawCell(ctx, n.rect, this.peek.get(n.playerId) ?? []);
      ctx.globalAlpha = 0.2; // 鄰居的部分蓋上他的代表色，表示不能畫
      ctx.fillStyle = n.color;
      ctx.fillRect(n.rect.x, n.rect.y, n.rect.w, n.rect.h);
      ctx.globalAlpha = 1;
    }
    drawCell(ctx, c, this.strokes);
    if (!this.strokes.length && !this.current) this.hint(k);
    if (this.current) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(c.x, c.y, c.w, c.h);
      ctx.clip();
      drawStroke(ctx, this.current);
      ctx.restore();
    }
    if (v !== c) {
      ctx.strokeStyle = "#e8452c";
      ctx.lineWidth = 2;
      ctx.setLineDash([12, 8]);
      ctx.strokeRect(c.x, c.y, c.w, c.h);
      ctx.setLineDash([]);
    }
  }

  /** 還沒動筆時的提示，只畫在畫面上，不會進到作品裡 */
  private hint(k: number) {
    const { ctx, cell: c } = this, px = (window.devicePixelRatio || 1) / k;
    ctx.fillStyle = "#7d8c87";
    ctx.font = `700 ${Math.min(28 * px, c.w / 7)}px ${FONT}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("在這裡畫", c.x + c.w / 2, c.y + c.h / 2);
  }

  /** 每個鄰居的名牌要放在畫布的哪一側；放角落會和別的名牌擠在一起時回傳 null */
  private tabs(beside: boolean): Tab[] | null {
    const v = this.view, found = this.neighbors.map((cell) => ({ cell, area: overlap(cell.rect, v)! }))
      .filter(({ area }) => area.w > PEEK + 0.5 || area.h > PEEK + 0.5); // 斜對角只露出一小塊，不標
    const strip = (area: Rect) => area.w <= PEEK + 0.5, at = (area: Rect) => (area.x <= v.x + 0.5 ? "left" : "right");
    const edge = (area: Rect): Side => (area.y <= v.y + 0.5 ? "top" : "bottom");
    const strips = found.filter(({ area }) => strip(area)), used = new Set(found.filter(({ area }) => !strip(area)).map(({ area }) => edge(area)));
    if (!beside && (used.size > 1 || new Set(strips.map(({ area }) => at(area))).size < strips.length)) return null;
    const free: Side = used.has("top") ? "bottom" : "top";
    return found.map(({ cell, area }) => !strip(area) ? { cell, area, side: edge(area) }
      : beside ? { cell, area, side: at(area) } : { cell, area, side: free, corner: at(area) });
  }

  private renderTools() {
    const kind = (tool: "brush" | "bucket" | "eraser", name: string) => iconButton(tool, name, {
      style: { "--c": this.color }, "aria-pressed": String(this.tool === tool), onclick: pick(() => { this.tool = tool; }),
    });
    this.canvas.classList.toggle("pour", this.tool === "bucket");
    const pick = (fn: () => void) => () => { fn(); this.renderTools(); };
    this.tools.replaceChildren(
      h("div", { class: "swatches", role: "group", "aria-label": "顏色" },
        ...COLORS.map(([c, name]) => h("button", {
          class: "swatch", style: { "--c": c }, "aria-label": name, title: name,
          "aria-pressed": String(this.tool !== "eraser" && this.color === c),
          onclick: pick(() => { this.color = c; if (this.tool === "eraser") this.tool = "brush"; }),
        }))),
      h("div", { class: "sizes", role: "group", "aria-label": "筆刷粗細" },
        ...SIZES.map((s, i) => h("button", {
          class: "size", "aria-label": `粗細 ${i + 1}`, "aria-pressed": String(this.tool !== "bucket" && this.size === s),
          style: { "--d": `${[5, 10, 17, 26][i]}px` }, onclick: pick(() => { this.size = s; if (this.tool === "bucket") this.tool = "brush"; }),
        }))),
      h("div", { class: "actions kinds", role: "group", "aria-label": "工具" },
        kind("brush", "筆刷"), kind("bucket", "顏料桶"), kind("eraser", "橡皮擦"),
        iconButton("undo", "復原上一步", { onclick: () => this.undo() }), iconButton("clear", "全部清掉", { onclick: () => this.clear() }),
      ),
      ...(this.foldable ? [h("div", { class: "actions" },
        h("button", { class: "tool", onclick: () => {
          if (!this.current) this.show(viewRect("coop", this.expanded ? "edge" : "all", this.cell));
        } }, this.expanded ? "全部摺疊" : "全部展開"),
      )] : []),
    );
  }
}
