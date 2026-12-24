import { randomInt } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import path from "node:path";
import { WebSocketServer } from "ws";
import { PROTOCOL, type ClientMsg, type ServerMsg } from "../shared/game.ts";
import type { Judge } from "./judge.ts";
import { Room, type Player } from "./room.ts";

const DIST = path.resolve(import.meta.dirname, "../dist");
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml",
};
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const MAX_ROOMS = 40;
const MAX_CONNECTIONS = 250;
const EMPTY_ROOM_MS = 5 * 60_000;
const MAX_MSG_PER_SEC = 80;

/** allowedOrigins 空的代表不限制（本機開發用） */
export function createApp(judge: Judge, allowedOrigins: string[] = []): Server {
  const rooms = new Map<string, Room>();

  const http = createServer(async (req, res) => {
    if (req.url === "/health") { res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true, protocol: PROTOCOL })); return; }
    let file: string;
    try { file = path.join(DIST, decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname)); }
    catch { res.writeHead(400).end(); return; }
    if (file !== DIST && !file.startsWith(DIST + path.sep)) { res.writeHead(403).end(); return; }
    if (!path.extname(file)) file = path.join(DIST, "index.html");
    try {
      const body = await readFile(file);
      res.writeHead(200, { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream", "x-content-type-options": "nosniff" }).end(body);
    } catch { res.writeHead(404).end("Not found"); }
  });

  const wss = new WebSocketServer({
    server: http, path: "/ws", maxPayload: 64 * 1024,
    verifyClient: ({ origin }: { origin: string }) => !allowedOrigins.length || allowedOrigins.includes(origin),
  });
  wss.on("connection", (ws, req) => {
    if (wss.clients.size > MAX_CONNECTIONS) return ws.close(1013, "server full");
    if (new URL(req.url ?? "/", "http://x").searchParams.get("v") !== String(PROTOCOL)) {
      const outdated: ServerMsg = { t: "error", message: "遊戲已更新，請重新整理頁面。", fatal: true };
      ws.send(JSON.stringify(outdated));
      return ws.close();
    }
    let room: Room | undefined, player: Player | undefined;
    let windowStart = 0, count = 0, alive = true;
    const send = (m: ServerMsg) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(m)); };
    const ping = setInterval(() => { if (!alive) return ws.terminate(); alive = false; ws.ping(); }, 20_000);
    ws.on("pong", () => { alive = true; });
    ws.on("error", () => ws.terminate());
    ws.on("close", () => { clearInterval(ping); if (room && player) room.disconnect(player, send); });
    ws.on("message", (data) => {
      const now = Date.now();
      if (now - windowStart > 1000) { windowStart = now; count = 0; }
      if (++count > MAX_MSG_PER_SEC) return ws.close(1008, "too many messages");
      let m: ClientMsg;
      try { m = JSON.parse(String(data)); } catch { return; }
      if (!m || typeof m !== "object") return;

      if (room && player) {
        if (player.send !== send) return; // 這條連線已被另一個分頁取代
        if (m.t === "leave") { room.leave(player); room = player = undefined; }
        else room.handle(player, m);
        return;
      }
      if (m.t !== "create" && m.t !== "join") return;
      const name = String(m.name ?? "").replace(/\s+/g, " ").trim().slice(0, 12) || "無名畫家";
      let target: Room | undefined;
      if (m.t === "create") {
        if (rooms.size >= MAX_ROOMS) return send({ t: "error", message: "房間數已達上限，請稍後再試。", fatal: true });
        let code: string;
        do code = Array.from({ length: 4 }, () => ALPHABET[randomInt(ALPHABET.length)]).join(""); while (rooms.has(code));
        rooms.set(code, (target = new Room(code, judge)));
      } else target = rooms.get(String(m.code ?? "").trim().toUpperCase());
      if (!target) return send({ t: "error", message: "找不到這個房間，請確認房號。", fatal: true });
      const token = m.t === "join" && typeof m.token === "string" ? m.token : undefined;
      const joined = target.join(name, token, m.device === "mobile" ? "mobile" : "desktop", send);
      if (typeof joined === "string") return send({ t: "error", message: joined, fatal: true });
      room = target;
      player = joined;
    });
  });

  const sweep = setInterval(() => {
    for (const [code, r] of rooms)
      if (r.emptySince && Date.now() - r.emptySince > EMPTY_ROOM_MS) { r.dispose(); rooms.delete(code); }
  }, 30_000);
  http.on("close", () => { clearInterval(sweep); for (const r of rooms.values()) r.dispose(); });
  return http;
}
