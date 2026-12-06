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

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const m = url.pathname.match(/^\/room\/([A-Z0-9]{4})$/);
    if (m) return env.ROOMS.get(env.ROOMS.idFromName(m[1])).fetch(request);
    return new Response("Crosspatch server is running.", { headers: { "content-type": "text/plain", "access-control-allow-origin": "*" } });
  },
};
