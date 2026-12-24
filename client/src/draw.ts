import { MAX_STROKE_POINTS, PEEK, drawCell, drawStroke, viewRect, type Cell, type ClientMsg, type PeekCell, type Rect, type Settings, type Stroke } from "../../shared/game.ts";
import { h } from "./dom.ts";

const COLORS: [string, string][] = [
  ["#1b1b1f", "黑"], ["#8a8d91", "灰"], ["#d7263d", "紅"], ["#f58a1f", "橘"], ["#ffd23f", "黃"], ["#3aa655", "綠"],
  ["#1fb5c9", "青"], ["#2463c9", "藍"], ["#8447b8", "紫"], ["#f49ac1", "粉紅"], ["#8a5a33", "咖啡"], ["#f6cfa8", "膚"],
];
/** 畫布外側留給鄰居名牌的寬度（px） */
const TAB = 28;
const SIZES = [4, 10, 24, 60];
const WHITE = "#ffffff";

const FONT = '"Noto Sans TC", "Microsoft JhengHei UI", "PingFang TC", sans-serif';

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
  private neighbors: Cell[] = [];
  private mine: Cell;
  private cells: Cell[];
  private settings: Settings;
  private whole = true; // 「看全部」時是否顯示整張畫布；小螢幕預設放大自己的格子
  private peek = new Map<string, Stroke[]>();
  private current: Stroke | null = null;
  private pointer: number | null = null;
  private color = COLORS[0][0];
  private size = SIZES[1];
  private erasing = false;
  private locked = false;
  private queued = false;
  private observer = new ResizeObserver(() => this.fit());

  constructor(cell: Cell, cells: Cell[], settings: Settings, send: (m: ClientMsg) => void) {
    this.cell = cell.rect;
    this.mine = cell;
    this.cells = cells;
    this.settings = settings;
    this.view = cell.rect;
    this.whole = !this.canZoom();
    this.updateView();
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

  private canZoom() {
    return this.settings.mode === "coop" && this.settings.peek === "all" && Math.min(window.innerWidth, window.innerHeight) < 700;
  }
  private updateView() {
    const { mode, peek } = this.settings;
    this.view = viewRect(mode, peek === "all" && !this.whole ? "edge" : peek, this.cell);
    this.neighbors = this.view === this.cell ? [] : this.cells.filter((c) => c !== this.mine && overlap(c.rect, this.view));
  }

  setOwn(strokes: Stroke[]) { this.strokes = strokes; this.queue(); }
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
    this.current = { color: this.erasing ? WHITE : this.color, size: this.size, pts: this.at(e) };
    this.queue();
  };
  private move = (e: PointerEvent) => {
    if (e.pointerId !== this.pointer || !this.current) return;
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
    if (this.locked || this.current || !this.strokes.length) return;
    this.strokes.pop();
    this.send({ t: "undo" });
    this.queue();
  }
  private clear() {
    if (this.locked || this.current || !this.strokes.length) return;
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
    const plans = [true, false].map((beside) => {
      const tabs = this.tabs(beside), room = (side: Side) => (tabs.some((t) => t.side === side) ? TAB : 0);
      const pad = { top: room("top"), right: room("right"), bottom: room("bottom"), left: room("left") };
      return { tabs, pad, k: Math.min((w - pad.left - pad.right) / v.w, (ht - pad.top - pad.bottom) / v.h) };
    });
    const { tabs, pad, k } = plans[1].k > plans[0].k + 0.001 ? plans[1] : plans[0];
    this.frame.style.padding = `${pad.top}px ${pad.right}px ${pad.bottom}px ${pad.left}px`;
    this.frame.replaceChildren(this.canvas, ...tabs.map(({ cell, side, area, corner }) => {
      const flat = side === "top" || side === "bottom";
      const style: Record<string, string> = { "--c": cell.color, [side]: "0" };
      if (corner) { style[corner] = `${pad[corner]}px`; style["max-width"] = `${(v.w * k) / 2 - 4}px`; }
      else if (flat) { style.left = `${pad.left + (area.x - v.x + area.w / 2) * k}px`; style["max-width"] = `${area.w * k - 4}px`; }
      else { style.top = `${pad.top + (area.y - v.y + area.h / 2) * k}px`; style["max-height"] = `${area.h * k - 4}px`; }
      return h("div", { class: `tab ${corner ? "corner" : flat ? "flat" : "tall"}`, style }, h("b", {}, cell.name), h("span", {}, "的畫"));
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

  /** 每個鄰居的名牌要放在畫布的哪一側 */
  private tabs(beside: boolean): Tab[] {
    const v = this.view, found = this.neighbors.map((cell) => ({ cell, area: overlap(cell.rect, v)! }))
      .filter(({ area }) => area.w > PEEK || area.h > PEEK); // 斜對角只露出一小塊，不標
    const strip = (area: Rect) => area.w <= PEEK;
    const edge = (area: Rect): Side => (area.y <= v.y + 0.5 ? "top" : "bottom");
    const free: Side = found.some(({ area }) => !strip(area) && edge(area) === "top") ? "bottom" : "top";
    return found.map(({ cell, area }) => {
      if (!strip(area)) return { cell, area, side: edge(area) };
      const at = area.x <= v.x + 0.5 ? "left" : "right";
      return beside ? { cell, area, side: at } : { cell, area, side: free, corner: at };
    });
  }

  private renderTools() {
    const pick = (fn: () => void) => () => { fn(); this.renderTools(); };
    this.tools.replaceChildren(
      h("div", { class: "swatches", role: "group", "aria-label": "顏色" },
        ...COLORS.map(([c, name]) => h("button", {
          class: "swatch", style: { "--c": c }, "aria-label": name, title: name,
          "aria-pressed": String(!this.erasing && this.color === c),
          onclick: pick(() => { this.color = c; this.erasing = false; }),
        }))),
      h("div", { class: "sizes", role: "group", "aria-label": "筆刷粗細" },
        ...SIZES.map((s, i) => h("button", {
          class: "size", "aria-label": `粗細 ${i + 1}`, "aria-pressed": String(this.size === s),
          style: { "--d": `${[5, 10, 17, 26][i]}px` }, onclick: pick(() => { this.size = s; }),
        }))),
      h("div", { class: "actions" },
        h("button", { class: "tool", "aria-pressed": String(this.erasing), onclick: pick(() => { this.erasing = !this.erasing; }) }, "橡皮擦"),
        h("button", { class: "tool", onclick: () => this.undo() }, "復原"),
        h("button", { class: "tool", onclick: () => this.clear() }, "全部清掉"),
        this.canZoom() && h("button", { class: "tool", onclick: pick(() => {
          if (this.current) return;
          this.whole = !this.whole;
          this.updateView();
          this.fit();
        }) }, this.whole ? "放大我的" : "看全圖")),
    );
  }
}
