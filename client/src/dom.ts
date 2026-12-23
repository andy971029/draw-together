type Child = Node | string | null | false | undefined;
type Props = Record<string, unknown>;

/** 建立元素；文字一律走 textContent，玩家名稱不會被當成 HTML */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v as EventListener);
    else if (k === "style") for (const [p, val] of Object.entries(v as Record<string, string>)) el.style.setProperty(p, val);
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const c of children) if (c) el.append(c);
  return el;
}

let hideTimer = 0;
export function toast(text: string): void {
  const el = document.getElementById("toast")!;
  el.textContent = text;
  el.classList.add("show");
  clearTimeout(hideTimer);
  hideTimer = window.setTimeout(() => el.classList.remove("show"), 3200);
}
