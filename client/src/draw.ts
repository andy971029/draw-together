import { MAX_STROKE_POINTS, PEEK, drawCell, drawStroke, viewRect, type Cell, type ClientMsg, type PeekCell, type Rect, type Settings, type Stroke } from "../../shared/game.ts";
import { h } from "./dom.ts";

const COLORS: [string, string][] = [
  ["#1b1b1f", "黑"], ["#8a8d91", "灰"], ["#d7263d", "紅"], ["#f58a1f", "橘"], ["#ffd23f", "黃"], ["#3aa655", "綠"],
  ["#1fb5c9", "青"], ["#2463c9", "藍"], ["#8447b8", "紫"], ["#f49ac1", "粉紅"], ["#8a5a33", "咖啡"], ["#f6cfa8", "膚"],
];
const SIZES = [4, 10, 24, 60];
const WHITE = "#ffffff";

const FONT = '"Noto Sans TC", "Microsoft JhengHei UI", "PingFang TC", sans-serif';

function overlap(a: Rect, b: Rect): Rect | null {
  const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
  const w = Math.min(a.x + a.w, b.x + b.w) - x, ht = Math.min(a.y + a.h, b.y + b.h) - y;
  return w > 0.5 && ht > 0.5 ? { x, y, w, h: ht } : null;
}

/** 作畫區：自己那一格、鄰居露出的邊，以及工具列 */
export class DrawPad {
  readonly stage = h("div", { class: "stage" });
  readonly tools = h("div", { class: "tools" });
  private canvas = h("canvas", { "aria-label": "你的畫布" });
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
    this.stage.append(this.canvas);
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
    const k = Math.min(w / this.view.w, ht / this.view.h), dpr = window.devicePixelRatio || 1;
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
    for (const n of this.neighbors) this.label(n, k);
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

  /** 在鄰居的區域標上名字；左右兩側的窄條用直排 */
  private label(n: Cell, k: number) {
    const { ctx } = this, o = overlap(n.rect, this.view)!;
    if (o.w <= PEEK && o.h <= PEEK) return; // 斜對角只露出一小塊，不標
    const px = (window.devicePixelRatio || 1) / k;
    const size = Math.min(15 * px, Math.min(o.w, o.h) * 0.55), pad = size * 0.4, gap = 6 * px;
    const chars = [...n.name], name = chars.length > 7 ? `${chars.slice(0, 6).join("")}…` : n.name;
    const text = `${name}的畫`, vertical = o.w <= PEEK, stack = [...text];
    ctx.font = `700 ${size}px ${FONT}`;
    ctx.textBaseline = "middle";
    ctx.textAlign = "center";
    const w = vertical ? size + pad * 1.2 : ctx.measureText(text).width + pad * 2;
    const ht = vertical ? stack.length * size * 1.1 + pad * 2 : size + pad * 1.2;
    const x = vertical ? o.x + (o.w - w) / 2 : o.x + gap, y = vertical ? o.y + gap : o.h <= PEEK ? o.y + (o.h - ht) / 2 : o.y + gap;
    ctx.beginPath();
    ctx.roundRect(x, y, w, ht, 3 * px);
    ctx.fillStyle = "#ffffff";
    ctx.fill();
    ctx.strokeStyle = n.color;
    ctx.lineWidth = 2 * px;
    ctx.stroke();
    ctx.fillStyle = "#1c2b27";
    if (vertical) stack.forEach((ch, i) => ctx.fillText(ch, x + w / 2, y + pad + (i + 0.5) * size * 1.1));
    else ctx.fillText(text, x + w / 2, y + ht / 2);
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
