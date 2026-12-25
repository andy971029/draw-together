/**
 * 手機瀏覽器可以按網站記住「縮放文字」，縮小時只有字變小、方框不變，版面會很怪。
 * 量出文字實際畫出來的大小，被縮小就放大回來。canvas 的文字不受縮放影響，拿來當標準。
 */
export function keepTextSize(): void {
  const probe = document.createElement("span"), text = "MMMMMMMM";
  probe.textContent = text;
  probe.setAttribute("aria-hidden", "true");
  probe.style.cssText = "position:absolute;left:0;top:0;visibility:hidden;pointer-events:none;white-space:nowrap;letter-spacing:0;font:400 40px Helvetica,Arial,sans-serif";
  const ctx = document.createElement("canvas").getContext("2d")!;
  let scale = 1;
  const check = () => {
    document.body.append(probe);
    const shown = probe.getBoundingClientRect().width;
    probe.remove();
    ctx.font = "400 40px Helvetica,Arial,sans-serif";
    const ratio = shown / ctx.measureText(text).width;
    // 只補被縮小的；之前補過、後來又變大（使用者調回來了）也要跟著收回
    const next = Math.min(4, Math.max(1, scale / ratio));
    if (!Number.isFinite(next) || Math.abs(next - scale) < 0.03) return;
    scale = next;
    document.body.style.setProperty("--text", `${Math.round(scale * 100)}%`);
  };
  check();
  for (const ms of [300, 1000, 3000]) setTimeout(check, ms); // 瀏覽器可能在載入後才套用縮放
  for (const type of ["load", "pageshow", "focus", "resize"]) window.addEventListener(type, check);
  document.addEventListener("visibilitychange", check);
}
