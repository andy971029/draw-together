import { MAX_FILL_POINTS, drawCell, type Ctx, type Rect, type Stroke } from "../../shared/game.ts";

// 顏料桶：在自己的畫布上找出相連的同色範圍，轉成輪廓再送出去。
// 送的是結果而不是「點了哪裡」，不同瀏覽器、只看得到邊邊的鄰居，看到的才會一樣。

/** 顏色差多少以內算同一塊；線條邊緣有半透明的過渡，太嚴格會留下一圈白邊 */
const TOLERANCE = 48;
/** 填色往外多蓋的寬度，蓋掉線條邊緣的過渡色 */
const BLEED = 2;
/** 碰到畫布邊緣時延伸到外面一點再裁掉，兩塊拼起來才不會有縫 */
const PAD = 3;

export function bucket(rect: Rect, strokes: Stroke[], color: string, [x, y]: number[]): Stroke | null {
  const canvas = document.createElement("canvas");
  canvas.width = rect.w;
  canvas.height = rect.h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.translate(-rect.x, -rect.y);
  // 計算時不含往外多蓋的部分，否則同一塊每換一次顏色就會胖一圈
  drawCell(ctx as Ctx, rect, strokes.map((s) => (s.loops ? { ...s, size: 0 } : s)));
  const at = (n: number, max: number) => Math.min(max - 1, Math.max(0, Math.floor(n)));
  const mask = flood(ctx.getImageData(0, 0, rect.w, rect.h).data, rect.w, rect.h, at(x - rect.x, rect.w), at(y - rect.y, rect.h), color);
  if (!mask) return null;
  const { pts, loops } = trace(mask, rect.w, rect.h);
  if (!loops.length) return null;
  for (let i = 0; i < pts.length; i += 2) { pts[i] += rect.x; pts[i + 1] += rect.y; }
  return { color, size: BLEED, pts, loops };
}

/** 從 (x, y) 往外找相連的同色範圍；已經是這個顏色就回傳 null */
export function flood(data: Uint8ClampedArray, w: number, h: number, x: number, y: number, color: string): Uint8Array | null {
  const o = (y * w + x) * 4, r = data[o], g = data[o + 1], b = data[o + 2];
  if (((r << 16) | (g << 8) | b) === parseInt(color.slice(1), 16)) return null;
  const same = (i: number) => Math.abs(data[i * 4] - r) <= TOLERANCE && Math.abs(data[i * 4 + 1] - g) <= TOLERANCE && Math.abs(data[i * 4 + 2] - b) <= TOLERANCE;
  const mask = new Uint8Array(w * h), stack = [y * w + x];
  mask[stack[0]] = 1;
  const visit = (i: number) => { if (!mask[i] && same(i)) { mask[i] = 1; stack.push(i); } };
  while (stack.length) {
    const i = stack.pop()!, cx = i % w;
    if (cx > 0) visit(i - 1);
    if (cx < w - 1) visit(i + 1);
    if (i >= w) visit(i - w);
    if (i < w * (h - 1)) visit(i + w);
  }
  return mask;
}

/** 沿著範圍的邊緣走，得到外框與中間的洞，再去掉多餘的點 */
export function trace(mask: Uint8Array, width: number, height: number): { pts: number[]; loops: number[] } {
  const w = width + PAD * 2, h = height + PAD * 2, clamp = (n: number, max: number) => Math.min(max - 1, Math.max(0, n - PAD));
  const inside = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && mask[clamp(y, height) * width + clamp(x, width)] === 1;
  const seen = new Uint8Array(w * h), raw: number[][] = [];
  const DX = [1, 0, -1, 0], DY = [0, 1, 0, -1]; // 右、下、左、上；範圍永遠在前進方向的右手邊
  for (let sy = 0; sy < h; sy++) for (let sx = 0; sx < w; sx++) {
    if (seen[sy * w + sx] || !inside(sx, sy) || inside(sx, sy - 1)) continue;
    const loop: number[] = [];
    let x = sx, y = sy, d = 0;
    do {
      if (d === 0) seen[y * w + x] = 1;
      loop.push(x + DX[d] / 2 - PAD, y + DY[d] / 2 - PAD); // 取每段邊的中點，斜線才不會是鋸齒
      x += DX[d];
      y += DY[d];
      // 前方右側與左側的格子
      const right = inside(x + [0, -1, -1, 0][d], y + [0, 0, -1, -1][d]), left = inside(x + [0, 0, -1, -1][d], y + [-1, 0, 0, -1][d]);
      if (!right) d = (d + 1) % 4;
      else if (left) d = (d + 3) % 4;
    } while (x !== sx || y !== sy || d !== 0);
    if (loop.length > 12) raw.push(loop); // 一兩個像素的小點直接忽略
  }
  for (let tolerance = 0.6; ; tolerance *= 1.6) {
    const pts: number[] = [], loops: number[] = [];
    for (const l of raw) {
      const s = simplify(l, tolerance);
      if (s.length < 6) continue;
      for (const n of s) pts.push(n);
      loops.push(pts.length);
    }
    if (pts.length <= MAX_FILL_POINTS * 2) return { pts, loops };
  }
}

/** Douglas–Peucker：拿掉偏離不到 tolerance 的點 */
function simplify(p: number[], tolerance: number): number[] {
  const n = p.length / 2, keep = new Uint8Array(n);
  let far = 0, most = 0;
  for (let i = 1; i < n; i++) {
    const d = Math.hypot(p[i * 2] - p[0], p[i * 2 + 1] - p[1]);
    if (d > most) { most = d; far = i; }
  }
  keep[0] = keep[far] = 1;
  const stack = [[0, far], [far, n]]; // 編號 n 就是繞回起點
  while (stack.length) {
    const [a, b] = stack.pop()!, ax = p[a * 2], ay = p[a * 2 + 1], c = b % n, dx = p[c * 2] - ax, dy = p[c * 2 + 1] - ay, len = dx * dx + dy * dy;
    let max = tolerance, at = -1;
    for (let i = a + 1; i < b; i++) {
      const px = p[i * 2] - ax, py = p[i * 2 + 1] - ay, t = len ? Math.min(1, Math.max(0, (px * dx + py * dy) / len)) : 0;
      const d = Math.hypot(px - t * dx, py - t * dy);
      if (d > max) { max = d; at = i; }
    }
    if (at >= 0) { keep[at] = 1; stack.push([a, at], [at, b]); }
  }
  const out: number[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(p[i * 2], p[i * 2 + 1]);
  return out;
}
