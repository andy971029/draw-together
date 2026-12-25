import { CATEGORIES, MAX_CUSTOM_TOPICS, TOPIC_LENGTH, type Category } from "../../shared/game.ts";
import { TOPICS } from "../../shared/topics.ts";
import { h } from "./dom.ts";

const KEY = "draw-together:topics";
export const CATEGORY_NAMES: Record<Category, string> = {
  animal: "動物", food: "食物", object: "物品", vehicle: "交通", nature: "自然", job: "職業", sport: "運動", place: "地標", anime: "動漫", brand: "品牌", custom: "自訂",
};
const ART: Record<Category | "mix", string> = {
  mix: '<rect class="fill" x="3.5" y="3.5" width="17" height="17" rx="3"/><circle class="dot" cx="8.2" cy="8.2" r="1.3"/><circle class="dot" cx="15.8" cy="8.2" r="1.3"/><circle class="dot" cx="12" cy="12" r="1.3"/><circle class="dot" cx="8.2" cy="15.8" r="1.3"/><circle class="dot" cx="15.8" cy="15.8" r="1.3"/>',
  animal: '<path class="fill" d="M4 4l4.5 3.2a10 10 0 0 1 7 0L20 4v9a8 7.5 0 0 1-16 0z"/><path d="M9 12v.6M15 12v.6M10.5 16l1.5 1 1.5-1"/>',
  food: '<path class="fill" d="M3.5 10.5C3.5 6 7 4 12 4s8.5 2 8.5 6.5z"/><path d="M3 14c1.5-1.5 3-1.5 4.5 0s3 1.5 4.5 0 3-1.5 4.5 0 3 1.5 4.5 0"/><path class="fill" d="M4 17.2h16c0 2-1.2 3.3-3 3.3H7c-1.8 0-3-1.3-3-3.3z"/>',
  object: '<path class="fill" d="M2.5 12a9.5 8.5 0 0 1 19 0z"/><path d="M12 3.5V2M12 12v7a2.3 2.3 0 0 0 4.6 0"/>',
  vehicle: '<path class="fill" d="M2.5 17v-4.5l3-1L8 6.5h7.5l3.5 5 2.5 1V17z"/><path d="M6 11.5h12.5"/><circle class="tire" cx="7.5" cy="17.5" r="2.3"/><circle class="tire" cx="16.5" cy="17.5" r="2.3"/>',
  nature: '<circle class="fill" cx="12" cy="12" r="4.5"/><path d="M12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22M5 5l1.7 1.7M17.3 17.3 19 19M19 5l-1.7 1.7M6.7 17.3 5 19"/>',
  job: '<path class="fill" d="M7 14.5C4 14.5 2.5 12.5 2.5 10.5S4.2 6.7 6.5 7C7 4.5 9.3 3 12 3s5 1.5 5.5 4c2.3-.3 4 1.5 4 3.5s-1.5 4-4.5 4V20.5H7z"/><path d="M7 17.3h10"/>',
  sport: '<circle class="fill" cx="12" cy="12" r="9"/><path d="M12 3v18M3 12h18M5.7 5.7c3.6 3.5 3.6 9 0 12.6M18.3 5.7c-3.6 3.5-3.6 9 0 12.6"/>',
  place: '<path class="fill" d="M10.8 5h2.4c.3 6 2 11 5.3 15.5h-3.7c-.3-2-1.3-3.2-2.8-3.2s-2.5 1.2-2.8 3.2H5.5C8.8 16 10.5 11 10.8 5z"/><path d="M12 5V2M9.5 10.5h5M8 14.5h8"/>',
  anime: '<path class="fill" d="m12 2.8 2.8 6 6.5.8-4.8 4.5 1.3 6.5-5.8-3.2-5.8 3.2 1.3-6.5L2.7 9.6l6.5-.8z"/><path d="M10 11.5v1M14 11.5v1"/>',
  brand: '<path class="fill" d="M3.5 11.5v-7a1 1 0 0 1 1-1h7l9 9a1.2 1.2 0 0 1 0 1.7l-6.3 6.3a1.2 1.2 0 0 1-1.7 0z"/><circle class="hole" cx="8" cy="8" r="1.5"/>',
  custom: '<path class="fill" d="M4 20.5 5.2 15.5 16.2 4.5a1.7 1.7 0 0 1 2.4 0l1.4 1.4a1.7 1.7 0 0 1 0 2.4L9 19.3z"/><path d="m14 6.8 3.7 3.7"/>',
};
/** 類別小卡的內容：圖示加名稱 */
export function categoryFace(c: Category | "mix"): Node[] {
  const art = h("i", { class: "art", "aria-hidden": "true" });
  art.innerHTML = `<svg viewBox="0 0 24 24">${ART[c]}</svg>`;
  return [art, h("span", {}, c === "mix" ? "綜合" : CATEGORY_NAMES[c])];
}

/** 玩家自己加的題目，只存在這個瀏覽器 */
export function customTopics(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    const all: unknown[] = Array.isArray(v) ? v : [v.easy, v.hard].flat(); // 以前分成簡單與困難兩份
    return [...new Set(all.filter((t): t is string => typeof t === "string"))];
  } catch { return []; }
}

export function openTopics(initial: Category, hint = ""): void {
  let tab = initial;
  const tabs = h("div", { class: "cats", role: "tablist", "aria-label": "類別" });
  const message = h("p", { class: "message", role: "status" }, hint); // 頁面的 toast 會被視窗蓋住，所以訊息放在視窗裡
  const input = h("input", { maxlength: TOPIC_LENGTH, autocomplete: "off", "aria-label": "新題目", placeholder: "例如：小明的髮型" });
  const title = h("h3"), list = h("ul", { class: "topics" }), panel = h("div", { class: "topic-panel", role: "tabpanel" }, title, list);

  const save = (t: string[]) => { localStorage.setItem(KEY, JSON.stringify(t)); render(); };
  const add = (e: Event) => {
    e.preventDefault();
    message.textContent = "";
    const topic = input.value.replace(/\s+/g, " ").trim(), mine = customTopics();
    if (!topic) return input.focus();
    if ([...Object.values(TOPICS).flat(), ...mine].includes(topic)) { message.textContent = `題庫裡已經有「${topic}」了。`; return; }
    if (mine.length >= MAX_CUSTOM_TOPICS) { message.textContent = `最多自訂 ${MAX_CUSTOM_TOPICS} 題。`; return; }
    input.value = "";
    save([...mine, topic]);
    input.focus();
  };
  const form = h("form", { class: "add-topic", onsubmit: add }, input, h("button", { class: "btn primary" }, "加入"));
  const note = h("p", { class: "note" }, "自訂題目只存在這個瀏覽器，由你當房主開始遊戲時才會出現。");
  const render = () => {
    const own = tab === "custom", topics = tab === "custom" ? customTopics() : TOPICS[tab];
    tabs.replaceChildren(...CATEGORIES.map((c) => h("button", {
      type: "button", role: "tab", class: "cat", "aria-selected": String(c === tab),
      onclick: () => { tab = c; message.textContent = ""; render(); panel.scrollTop = 0; tabs.querySelector<HTMLElement>("[aria-selected=true]")?.focus(); },
    }, ...categoryFace(c))));
    form.hidden = note.hidden = !own;
    title.textContent = own && !topics.length ? "還沒有自訂題目" : `${CATEGORY_NAMES[tab]} ${topics.length} 題`;
    list.className = own ? "topics mine" : "topics";
    list.replaceChildren(...topics.map((t) => h("li", {}, t, own && h("button", {
      type: "button", "aria-label": `刪除「${t}」`, title: "刪除", onclick: () => save(customTopics().filter((x) => x !== t)),
    }, "×"))));
  };

  const dialog = h("dialog", { class: "sheet topic-dialog", "aria-label": "題庫" },
    h("header", {}, h("h2", {}, "題庫"), h("button", { type: "button", class: "tool", onclick: () => dialog.close() }, "關閉")),
    tabs, form, message, note, panel);
  dialog.addEventListener("click", (e) => { if (e.target === dialog) dialog.close(); }); // 點視窗外關閉
  dialog.addEventListener("close", () => dialog.remove());
  render();
  document.body.append(dialog);
  dialog.showModal();
}
