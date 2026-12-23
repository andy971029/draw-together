import { MAX_CUSTOM_TOPICS, TOPIC_LENGTH, type CustomTopics, type Difficulty } from "../../shared/game.ts";
import { TOPICS } from "../../shared/topics.ts";
import { h } from "./dom.ts";

const KEY = "draw-together:topics";
export const DIFFICULTY_NAMES: Record<Difficulty, string> = { easy: "簡單", hard: "困難" };

/** 玩家自己加的題目，只存在這個瀏覽器 */
export function customTopics(): CustomTopics {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    const list = (x: unknown) => (Array.isArray(x) ? x.filter((t): t is string => typeof t === "string") : []);
    return { easy: list(v.easy), hard: list(v.hard) };
  } catch { return { easy: [], hard: [] }; }
}

export function openTopics(initial: Difficulty): void {
  let tab = initial;
  const tabs = h("div", { class: "tabs", role: "tablist", "aria-label": "難度" });
  const input = h("input", { maxlength: TOPIC_LENGTH, autocomplete: "off", "aria-label": "新題目" });
  const mine = h("ul", { class: "topics mine" }), builtin = h("ul", { class: "topics" });
  const message = h("p", { class: "message", role: "status" }); // 頁面的 toast 會被視窗蓋住，所以訊息放在視窗裡
  const mineTitle = h("h3"), builtinTitle = h("h3");
  const panel = h("div", { class: "topic-panel", role: "tabpanel" });

  const save = (t: CustomTopics) => { localStorage.setItem(KEY, JSON.stringify(t)); render(); };
  const add = (e: Event) => {
    e.preventDefault();
    message.textContent = "";
    const topic = input.value.replace(/\s+/g, " ").trim(), all = customTopics();
    if (!topic) return input.focus();
    if ([...TOPICS.easy, ...TOPICS.hard, ...all.easy, ...all.hard].includes(topic)) { message.textContent = `題庫裡已經有「${topic}」了。`; return; }
    if (all[tab].length >= MAX_CUSTOM_TOPICS) { message.textContent = `每個難度最多自訂 ${MAX_CUSTOM_TOPICS} 題。`; return; }
    all[tab].push(topic);
    input.value = "";
    save(all);
    input.focus();
  };
  const render = () => {
    const all = customTopics();
    tabs.replaceChildren(...(Object.keys(DIFFICULTY_NAMES) as Difficulty[]).map((d) => h("button", {
      type: "button", role: "tab", "aria-selected": String(d === tab),
      onclick: () => { tab = d; message.textContent = ""; render(); panel.scrollTop = 0; tabs.querySelector<HTMLElement>("[aria-selected=true]")?.focus(); },
    }, `${DIFFICULTY_NAMES[d]} ${TOPICS[d].length + all[d].length} 題`)));
    input.placeholder = tab === "easy" ? "加一題簡單的，例如：水母" : "加一題困難的，例如：公司尾牙";
    mineTitle.textContent = `我加的 ${all[tab].length} 題`;
    mine.replaceChildren(...all[tab].map((t) => h("li", {}, t, h("button", {
      type: "button", "aria-label": `刪除「${t}」`, title: "刪除",
      onclick: () => { const now = customTopics(); now[tab] = now[tab].filter((x) => x !== t); save(now); },
    }, "×"))));
    mine.hidden = mineTitle.hidden = !all[tab].length;
    builtinTitle.textContent = `內建 ${TOPICS[tab].length} 題`;
    builtin.replaceChildren(...TOPICS[tab].map((t) => h("li", {}, t)));
  };

  panel.append(mineTitle, mine, builtinTitle, builtin);
  const dialog = h("dialog", { class: "sheet topic-dialog", "aria-label": "題庫" },
    h("header", {}, h("h2", {}, "題庫"), h("button", { type: "button", class: "tool", onclick: () => dialog.close() }, "關閉")),
    tabs,
    h("form", { class: "add-topic", onsubmit: add }, input, h("button", { class: "btn primary" }, "加入")),
    message,
    h("p", { class: "note" }, "你加的題目只存在這個瀏覽器，由你當房主開始遊戲時才會出現。"),
    panel);
  dialog.addEventListener("click", (e) => { if (e.target === dialog) dialog.close(); }); // 點視窗外關閉
  dialog.addEventListener("close", () => dialog.remove());
  render();
  document.body.append(dialog);
  dialog.showModal();
}
