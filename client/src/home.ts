import { h } from "./dom.ts";
import { stain } from "./splat.ts";

// 首頁的裝飾：墊子上的顏料，還有「四個人各畫一塊、再拼起來」的示範。

const COLORS = ["#e4572e", "#2d7dd2", "#8f4fbf", "#17a398", "#f2b705", "#e0559a"];
const CELL = 240, TALL = 280;
const wheel = (x: number) => `M${x - 20} 224a20 20 0 1 0 40 0a20 20 0 1 0-40 0`;
const waves = (x: number) => `M${x} 238q20-18 40 0t40 0t40 0t40 0t40 0t40 0`;

// 每個場景四格，每格是一個人依序畫的線。接縫故意對不太準，就像真的在玩
const SCENES: string[][][] = [
  [ // 臘腸狗
    ["M240 120H192C186 70 160 50 125 52C92 54 86 75 80 92L42 104C25 110 28 135 48 138L108 142C126 146 130 160 134 178L148 238H182L186 190H240", "M135 60C168 58 174 112 150 124C134 120 130 90 135 60", "M100 86v9", "M40 108v12"],
    ["M240 113C310 104 400 122 480 116", "M240 197C320 204 400 190 480 195", "M320 111C322 150 392 156 398 117"],
    ["M480 125C560 132 640 118 720 124", "M480 187C560 180 640 194 720 186", "M560 187C566 158 622 156 630 189"],
    ["M720 118H838C858 104 872 66 908 48", "M838 118C864 146 858 190 854 238H820L812 192H720", "M912 84c12-8 18-20 18-34"],
  ],
  [ // 火車
    ["M48 204H214V78H150V130H48Z", "M78 130V94H108V130", "M168 98H198V128H168Z", wheel(82), wheel(178), "M92 74C68 68 74 42 97 48C106 26 138 38 130 56C142 72 114 82 92 74", "M214 192H240"],
    ["M240 192H262", "M262 126H458V204H262Z", "M272 126C280 92 318 92 326 122C334 84 380 84 390 122C398 96 440 96 448 126", wheel(306), wheel(414), "M458 192H480"],
    ["M480 186H500", "M500 92H700V204H500Z", "M490 92C540 66 660 66 710 92", "M524 116H568V152H524Z", "M590 116H634V152H590Z", "M656 116H682V152H656Z", wheel(546), wheel(654), "M700 192H720"],
    ["M720 192H744", "M744 134H900V204H744Z", "M822 134V52L872 72L822 92", wheel(784), wheel(860), "M774 172C764 152 786 146 790 160C796 146 816 154 804 172L790 186Z"],
  ],
  [ // 水怪
    ["M100 228C112 180 110 140 100 118C68 128 40 120 42 96C44 68 80 54 115 62C160 72 172 120 168 228", "M88 82v9", "M54 104C64 110 74 110 84 106", "M148 72L174 62L166 92L192 96L170 120", waves(0)],
    ["M268 228C282 88 440 88 452 228", "M308 148L314 108L340 122L358 88L378 122L404 110L410 148", waves(240)],
    ["M512 228C528 118 664 118 682 228", "M548 162L556 130L580 144L598 112L616 144L640 132L646 164", waves(480)],
    ["M768 228C782 160 822 116 876 86", "M806 228C824 182 852 146 890 112", "M876 86L866 44L904 66L944 58L930 94L940 128L890 112", waves(720)],
  ],
];
const DRAW_MS = 3600, JOIN_MS = 3900, CLEAR_MS = 7600, LOOP_MS = 8300;

const NS = "http://www.w3.org/2000/svg";
function svg(tag: string, attrs: Record<string, string | number>, ...children: Element[]) {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  el.append(...children);
  return el;
}

export function demoStrip() {
  const cells = SCENES[0].map((_, i) => {
    const ink = svg("g", { class: "ink", stroke: COLORS[i] });
    const pen = svg("g", { class: "pen" },
      svg("path", { d: "M0 0L8-24L58-74L74-58L24-8Z", fill: COLORS[i] }), svg("path", { d: "M0 0L8-24L24-8Z", fill: "#fdf7e6" }), svg("path", { d: "M0 0L3-9L9-3Z", fill: "#1c2b27" }));
    const at = `transform-origin: ${i * CELL + CELL / 2}px ${TALL / 2}px; --dx: ${(i - 1.5) * 16}px; --dy: ${[5, -7, 7, -4][i]}px; --r: ${[-2.5, 1.5, -1.2, 2.4][i]}deg`;
    return {
      ink, pen,
      sheet: svg("g", { class: "bit", style: at }, svg("rect", { x: i * CELL, y: 0, width: CELL + 0.5, height: TALL, fill: "#fff" }), ink),
      hand: svg("g", { class: "bit", style: at }, pen),
    };
  });
  const el = svg("svg", { class: "relay apart", viewBox: "-36 -40 1032 346", "aria-hidden": "true" }, ...cells.map((c) => c.sheet), ...cells.map((c) => c.hand));

  let scene = -1, lines: { path: SVGPathElement; len: number }[][] = [];
  const load = (n: number) => {
    scene = n;
    lines = cells.map((c, i) => {
      const paths = SCENES[n][i].map((d) => svg("path", { d }) as SVGPathElement);
      c.ink.replaceChildren(...paths);
      return paths.map((path) => ({ path, len: path.getTotalLength() }));
    });
  };
  /** 畫到第幾成；四個人的速度不一樣 */
  const draw = (t: number) => cells.forEach((c, i) => {
    const total = lines[i].reduce((sum, l) => sum + l.len, 0);
    let left = total * Math.min(1, t / (DRAW_MS * [0.94, 0.72, 0.84, 1][i]));
    c.pen.classList.toggle("up", left >= total);
    let tip: SVGPathElement | null = null, at = 0;
    for (const { path, len } of lines[i]) {
      const done = Math.max(0, Math.min(len, left));
      path.style.visibility = done > 0 ? "" : "hidden"; // 長度 0 的圓頭線會留下一個點
      path.style.strokeDasharray = done < len ? `${done} ${len + 20}` : "none";
      if (done > 0 || !tip) { tip = path; at = done; }
      left -= len;
    }
    const p = tip!.getPointAtLength(at);
    c.pen.setAttribute("transform", `translate(${p.x} ${p.y})`);
  });

  if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
    load(0);
    draw(DRAW_MS);
    el.classList.remove("apart");
    return el;
  }
  let t = -900, last = performance.now(), finished = false; // 等標題的字落定再開始
  const frame = (now: number) => {
    if (!el.isConnected) return; // 離開首頁就停
    t += Math.min(100, now - last);
    last = now;
    if (scene < 0 || t >= LOOP_MS) {
      if (scene >= 0) t = 0;
      load((scene + 1) % SCENES.length);
      finished = false;
    }
    if (!finished) { draw(Math.max(0, t)); finished = t >= DRAW_MS; }
    el.classList.toggle("apart", t < JOIN_MS || t >= CLEAR_MS);
    el.classList.toggle("clear", t >= CLEAR_MS);
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  return el;
}

/** 墊子上留著的顏料：位置（%）、大小、顏色、形狀 */
const STAINS: [x: number, y: number, scale: number, color: number, seed: number][] = [
  [7, 14, 2.3, 1, 11], [94, 24, 2.7, 0, 24], [4, 74, 2.5, 3, 37], [95, 84, 2.2, 2, 45], [68, 5, 1.3, 5, 58], [24, 96, 1.5, 4, 63],
];

export const decor = () => h("div", { class: "decor", "aria-hidden": "true" }, ...STAINS.map(([x, y, scale, c, seed], i) => stain(x, y, scale * (innerWidth < 600 ? 0.6 : 1), COLORS[c], seed, 500 + i * 170)));
/** 首頁還沒有代表色，每點一下換一個 */
let turn = 0;
export const nextColor = () => COLORS[turn++ % COLORS.length];
