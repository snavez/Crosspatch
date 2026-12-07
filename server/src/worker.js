// Crosspatch server: one Durable Object ("GameRoom") per game code.
// Phones connect with a WebSocket to /room/<CODE>?mode=create|join|peek|decline&...
import { DurableObject } from "cloudflare:workers";
import { Room } from "./room.js";

export class GameRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    const io = {
      list: () => ctx.getWebSockets().map(sock => ({ sock, meta: sock.deserializeAttachment() })),
      save: st => { ctx.storage.put("st", st); },
      alarm: t => { if (t) ctx.storage.setAlarm(t); else ctx.storage.deleteAlarm(); },
      now: () => Date.now(),
    };
    ctx.blockConcurrencyWhile(async () => { this.room = new Room((await ctx.storage.get("st")) || null, io); });
  }
  async fetch(request) {
    if (request.headers.get("Upgrade") !== "websocket") return new Response("Expected a WebSocket", { status: 426 });
    const params = Object.fromEntries(new URL(request.url).searchParams);
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    this.room.connect(server, params, meta => server.serializeAttachment(meta));
    return new Response(null, { status: 101, webSocket: client });
  }
  async webSocketMessage(ws, msg) { this.room.message(ws, ws.deserializeAttachment() || {}, typeof msg === "string" ? msg : new TextDecoder().decode(msg)); }
  async webSocketClose(ws, code) { try { ws.close(code === 1005 ? 1000 : code, "bye"); } catch (e) {} this.room.closed(); }
  async webSocketError() { this.room.closed(); }
  async alarm() { this.room.alarm(); }
}

// ---------- Discord Activity support ----------
// Inside Discord the page reaches this server through Discord's proxy (URL mapping "/api" -> this worker).
// Secrets (set with `npx wrangler secret put ...`): DISCORD_CLIENT_ID, DISCORD_CLIENT_SECRET.
const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type", "access-control-allow-methods": "GET, POST, OPTIONS" };
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json", ...CORS } });
// a player's seat token for Discord games: derived from their Discord user id with the app secret, so
// nobody can sit in someone else's seat, and the same person gets the same seat back from any device
async function seatToken(secret, id) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode("crosspatch-seat:" + id)));
  return "d" + btoa(String.fromCharCode(...sig)).replace(/[+/=]/g, "").slice(0, 32);
}
async function discordToken(request, env) {
  if (!env.DISCORD_CLIENT_ID || !env.DISCORD_CLIENT_SECRET) return json({ error: "Discord isn't set up on the server yet" }, 503);
  let code = "";
  try { code = String((await request.json()).code || ""); } catch (e) {}
  if (!code || code.length > 200) return json({ error: "missing code" }, 400);
  const tr = await fetch("https://discord.com/api/oauth2/token", {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: env.DISCORD_CLIENT_ID, client_secret: env.DISCORD_CLIENT_SECRET, grant_type: "authorization_code", code }),
  });
  const t = await tr.json().catch(() => ({}));
  if (!tr.ok || !t.access_token) return json({ error: "Discord sign-in failed" }, 401);
  const ur = await fetch("https://discord.com/api/users/@me", { headers: { authorization: "Bearer " + t.access_token } });
  const u = await ur.json().catch(() => ({}));
  if (!ur.ok || !u.id) return json({ error: "Couldn't read your Discord profile" }, 401);
  return json({ access_token: t.access_token, token: await seatToken(env.DISCORD_CLIENT_SECRET, u.id), name: String(u.global_name || u.username || "").slice(0, 12) });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/^\/api(?=\/)/, ""); // in case Discord's proxy passes its "/api" prefix through
    // 4-character codes for invite-link games; "dc-<instance>" for a game inside one Discord Activity
    const m = path.match(/^\/room\/([A-Z0-9]{4}|dc-[A-Za-z0-9_-]{1,90})$/);
    if (m) return env.ROOMS.get(env.ROOMS.idFromName(m[1])).fetch(request);
    if (request.method === "OPTIONS") return new Response(null, { headers: CORS });
    if (path === "/discord/config") return json({ clientId: env.DISCORD_CLIENT_ID || null });
    if (path === "/discord/token" && request.method === "POST") return discordToken(request, env);
    return new Response("Crosspatch server is running.", { headers: { "content-type": "text/plain", "access-control-allow-origin": "*" } });
  },
};
