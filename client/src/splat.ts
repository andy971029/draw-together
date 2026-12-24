import type { Splat } from "../../shared/game.ts";
import { h } from "./dom.ts";

// 沾滿顏料的毛筆用力點在紙上：中間一團墨、往外拉長的墨痕、四散的小點。
// 形狀由 seed 決定，所以每個人看到的都一樣。

const FLY_MS = 420, STAY_MS = 2600, FADE_MS = 900, MAX_ON_SCREEN = 40;
const INTERACTIVE = "button, a, input, label, dialog";

function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shape(seed: number, scale: number) {
  const rnd = random(seed), between = (a: number, b: number) => a + rnd() * (b - a);
  const R = between(20, 30) * scale;
  const many = <T>(n: number, make: (i: number) => T) => Array.from({ length: Math.round(n) }, (_, i) => make(i));
  return {
    R,
    core: many(18, (i) => ({ a: (i / 18) * Math.PI * 2, r: R * between(0.72, 1.18) })),
    streaks: many(between(11, 17), () => ({ a: rnd() * Math.PI * 2, len: R * between(1.3, 3.4), w: R * between(0.1, 0.32), tip: R * between(0.07, 0.24) })),
    dots: many(between(20, 32), () => ({ a: rnd() * Math.PI * 2, d: R * (1.3 + 3.6 * rnd() ** 1.4), r: R * between(0.025, 0.13), stretch: between(1, 2.2) })),
  };
}

function paint(ctx: CanvasRenderingContext2D, s: ReturnType<typeof shape>, color: string, t: number) {
  const out = 1 - (1 - t) ** 3, blob = Math.min(1, t * 3.2) * (1 + 0.12 * Math.sin(Math.min(1, t * 1.6) * Math.PI));
  ctx.fillStyle = color;
  ctx.beginPath();
  s.core.forEach((p, i) => {
    const q = s.core[(i + 1) % s.core.length];
    const x = Math.cos(p.a) * p.r * blob, y = Math.sin(p.a) * p.r * blob;
    const mx = (x + Math.cos(q.a) * q.r * blob) / 2, my = (y + Math.sin(q.a) * q.r * blob) / 2;
    if (i === 0) {
      const o = s.core[s.core.length - 1];
      ctx.moveTo((x + Math.cos(o.a) * o.r * blob) / 2, (y + Math.sin(o.a) * o.r * blob) / 2);
    }
    ctx.quadraticCurveTo(x, y, mx, my);
  });
  ctx.fill();
  for (const k of s.streaks) {
    const end = Math.max(s.R * 0.5, k.len * out);
    ctx.save();
    ctx.rotate(k.a);
    ctx.beginPath();
    ctx.moveTo(s.R * 0.5 * blob, -k.w);
    ctx.quadraticCurveTo(end * 0.6, -k.w * 0.25, end, -k.tip * 0.5);
    ctx.lineTo(end, k.tip * 0.5);
    ctx.quadraticCurveTo(end * 0.6, k.w * 0.25, s.R * 0.5 * blob, k.w);
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(end, 0, k.tip * (1.3 + (1 - t)), k.tip, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  for (const d of s.dots) {
    ctx.save();
    ctx.rotate(d.a);
    ctx.beginPath();
    ctx.ellipse(d.d * out, 0, d.r * (d.stretch + 2 * (1 - t)), d.r, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
}

/** 把點擊換算成「在哪個區塊的哪個位置」，不同大小的螢幕才對得上 */
export function locate(app: HTMLElement, e: MouseEvent): Omit<Splat, "seed"> | null {
  const target = e.target as Element;
  if (target.closest(INTERACTIVE)) return null;
  const el = target.closest<HTMLElement>("[data-anchor]") ?? app, r = el.getBoundingClientRect();
  return { anchor: el.dataset.anchor ?? "", x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
}

export function showSplat(app: HTMLElement, s: Splat, color: string): void {
  const el = (s.anchor && app.querySelector<HTMLElement>(`[data-anchor="${CSS.escape(s.anchor)}"]`)) || app;
  const box = el.getBoundingClientRect(), base = app.getBoundingClientRect();
  const sh = shape(s.seed, window.innerWidth < 600 ? 0.75 : 1);
  const size = Math.ceil(sh.R * 11);
  const canvas = h("canvas", {
    // 紙上用色彩相乘，底下的字仍然看得清楚；深色墊子上則直接蓋上去
    class: el.closest(".sheet, .piece, .logo") ? "splat on-paper" : "splat", "aria-hidden": "true",
    style: { left: `${box.left - base.left + s.x * box.width - size / 2}px`, top: `${box.top - base.top + s.y * box.height - size / 2}px`, width: `${size}px`, height: `${size}px` },
  });
  const old = app.querySelectorAll(".splat");
  if (old.length >= MAX_ON_SCREEN) old[0].remove();
  app.append(canvas);
  fly(canvas, sh, size, color);
  setTimeout(() => canvas.classList.add("dry"), STAY_MS);
  setTimeout(() => canvas.remove(), STAY_MS + FADE_MS);
}

/** 不會乾掉的顏料，給首頁當裝飾。x、y 是在容器裡的百分比 */
export function stain(x: number, y: number, scale: number, color: string, seed: number, delay: number): HTMLElement {
  const sh = shape(seed, scale), size = Math.ceil(sh.R * 11);
  const canvas = h("canvas", { style: { left: `calc(${x}% - ${size / 2}px)`, top: `calc(${y}% - ${size / 2}px)`, width: `${size}px`, height: `${size}px` } });
  fly(canvas, sh, size, color, delay);
  return canvas;
}

function fly(canvas: HTMLCanvasElement, sh: ReturnType<typeof shape>, size: number, color: string, delay = 0) {
  const dpr = Math.min(2, window.devicePixelRatio || 1), ctx = canvas.getContext("2d")!;
  canvas.width = canvas.height = size * dpr;
  const start = performance.now() + delay, still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const frame = (now: number) => {
    const t = still ? 1 : Math.min(1, Math.max(0, (now - start) / FLY_MS));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size, size);
    ctx.translate(size / 2, size / 2);
    if (t > 0) paint(ctx, sh, color, t);
    if (t < 1 && canvas.isConnected) requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}
