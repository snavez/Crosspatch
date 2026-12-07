// Simulates a Durable Object around Room: fake clock, fake sockets, fake alarm.
import { Room } from "../src/room.js";
import assert from "node:assert/strict";

let now = 1_800_000_000_000, alarmAt = null, saved = null;
const socks = [];
const io = { list: () => socks.filter(s => !s.closed).map(s => ({ sock: s, meta: s.meta })), save: st => { saved = structuredClone(st); }, alarm: t => { alarmAt = t; }, now: () => now };
class Sock { constructor(n) { this.n = n; this.inbox = []; this.closed = false; this.readyState = 1; socks.push(this); }
  send(m) { this.inbox.push(JSON.parse(m)); } close() { this.closed = true; this.readyState = 3; }
  last(t) { return [...this.inbox].reverse().find(m => !t || m.t === t); } }
let room = new Room(null, io);
const connect = (name, p) => { const s = new Sock(name); room.connect(s, p, m => { s.meta = m; }); return s; };
const say = (s, d) => room.message(s, s.meta || {}, JSON.stringify(d));
const tick = ms => { now += ms; while (alarmAt && alarmAt <= now) { const t = alarmAt; alarmAt = null; room.alarm(); if (alarmAt === t) break; } };
const rehydrate = () => { room = new Room(structuredClone(saved), io); }; // DO evicted and woken up again

// --- peek / create / lobby ---
let p = connect("peek0", { mode: "peek" }); assert.equal(p.last().status, "none");
const H = connect("host", { mode: "create", code: "AB12", token: "tokH", name: "Zoe", s: "uk-60-i-0" });
assert.equal(H.last().t, "lobby"); assert.equal(H.last().settings.diff, "insane");
p = connect("peek1", { mode: "peek" }); assert.equal(p.last().status, "open"); assert.equal(p.last().host, "Zoe");
const X = connect("rival", { mode: "create", code: "AB12", token: "other", name: "Eve" }); assert.equal(X.last().t, "taken");
const D = connect("decliner", { mode: "decline", name: "Gran" }); assert.equal(D.last().t, "ok");
assert.deepEqual(H.last().declined, ["Gran"]);

// --- join starts the game: timed, so it waits for both players to be ready ---
const F = connect("finn", { mode: "join", token: "tokF", name: "Finn" });
let hv = H.last("view"), fv = F.last("view");
assert.equal(hv.phase, "ready"); assert.equal(fv.P[0].name, "Finn"); assert.equal(fv.P[1].name, "Zoe");
assert.equal(hv.turn, 0, "host starts (starter 0)"); assert.equal(fv.turn, 1);
assert.equal(hv.ans, null); assert.equal(fv.P[1].h, null, "opponent's guesses hidden");
const third = connect("third", { mode: "join", token: "tokE", name: "Eve" }); assert.equal(third.last().t, "full");
say(H, { t: "ready" }); assert.equal(H.last("view").ready[0], true); assert.equal(F.last("view").ready[1], true);
say(F, { t: "ready" }); assert.equal(H.last("view").count, 3);
tick(1000); assert.equal(H.last("view").count, 2);
tick(2100); hv = H.last("view"); assert.equal(hv.phase, "play"); assert.equal(hv.left, 60);

// --- guessing: validation and private feedback ---
const ans = saved.game.ans;
say(F, { t: "guess", slot: "A1", w: "crane" }); assert.equal(saved.game.mv, 0, "not Finn's turn");
say(H, { t: "guess", slot: "A1", w: "zzzzz" }); assert.equal(saved.game.mv, 0, "not a word");
say(H, { t: "guess", slot: "A1", w: "crane" });
hv = H.last("view"); fv = F.last("view");
assert.equal(hv.P[0].h.A1.length, 1); assert.equal(fv.P[1].h, null); assert.equal(fv.turn, 0, "Finn's turn now");
assert.ok(!JSON.stringify(fv).includes(ans.A1) || ans.A1 === "crane", "answer never leaks");

// --- per-turn timeout passes the turn ---
tick(61000); fv = F.last("view"); assert.equal(fv.turn, 1, "Finn timed out"); assert.match(fv.msg, /Finn ran out of time/);

// --- eviction: state survives a restart ---
rehydrate(); say(H, { t: "guess", slot: "A2", w: ans.A2 }); assert.equal(saved.game.P[0].pts, 1);

// --- drop and rejoin with the same token ---
F.close(); room.closed(); assert.equal(H.last("view").away, true);
const F2 = connect("finn2", { mode: "join", token: "tokF", name: "Finn" }); assert.equal(F2.last("view").P[0].name, "Finn"); assert.equal(H.last("view").away, false);

// --- insane: an unsolved teal fades after LIFE ms, and re-finding a visible one doesn't refresh it ---
saved.game.known["4,0"] = ans.A3[0]; saved.game.kt["4,0"] = now; rehydrate();
const vis = () => H.last("view").known["4,0"];
{ const g = saved.game, who = g.turn === 0 ? H : F2; say(who, { t: "guess", slot: "D2", w: "stare" }); }
assert.equal(vis(), ans.A3[0], "still visible"); assert.ok(H.last("view").kl["4,0"] > 25e3, "time left sent");
tick(31e3); { const g = saved.game, who = g.turn === 0 ? H : F2; say(who, { t: "guess", slot: "D2", w: "stare" }); }
assert.equal(vis(), undefined, "faded away");

// --- play to three: won, keep going, reveal ---
const hostSolves = slot => { if (saved.game.turn !== 0) say(F2, { t: "guess", slot: "D2", w: "stare" }); say(H, { t: "guess", slot, w: ans[slot] }); };
hostSolves("A1"); hostSolves("A3");
const st = saved; assert.ok(["won", "over"].includes(st.phase), st.phase);
if (st.phase === "won") { say(F2, { t: "keep" }); assert.equal(saved.phase, "bonus"); say(H, { t: "reveal" }); }
assert.equal(saved.phase, "over"); hv = H.last("view"); assert.ok(hv.ans && hv.ans.A1 === ans.A1); assert.ok(hv.P[1].h, "all guesses revealed at the end");
assert.equal(alarmAt, null, "no clock after the game");

// --- settings proposal between games ---
say(F2, { t: "propose", s: "us-bank-i-0" }); assert.equal(H.last("view").proposal.mine, false); assert.equal(F2.last("view").proposal.mine, true);
say(F2, { t: "answer", ok: true }); assert.ok(saved.proposal, "proposer can't accept their own");
say(H, { t: "answer", ok: false }); assert.equal(saved.settings.diff, "insane", "declined: unchanged"); assert.equal(F2.last("view").answer.ok, false);
say(H, { t: "propose", s: "us-20-c-0" }); say(F2, { t: "answer", ok: true });
assert.equal(saved.settings.spell, "us"); assert.equal(saved.settings.timer, "20"); assert.equal(saved.settings.diff, "challenging"); assert.equal(saved.settings.starter, 0, "starter untouched");
assert.equal(H.last("view").answer.ok, true);
// --- rematch alternates the starter ---
say(F2, { t: "again" }); assert.equal(saved.game.starter, 1); assert.equal(H.last("view").phase, "ready"); assert.equal(H.last("view").timer, 20); assert.equal(H.last("view").proposal, null);

// --- blitz: running out loses the game ---
room = new Room(null, io); saved = null; socks.length = 0;
const H3 = connect("h3", { mode: "create", code: "CD34", token: "a", name: "Zoe", s: "uk-bank-n-0" });
const F3 = connect("f3", { mode: "join", token: "b", name: "Finn" });
say(H3, { t: "ready" }); say(F3, { t: "ready" }); tick(3100);
say(H3, { t: "guess", slot: "A1", w: "crane" }); tick(10000); say(F3, { t: "guess", slot: "A1", w: "crane" }); assert.equal(F3.last("view").P[0].bank, 170);
tick(181000); hv = H3.last("view"); assert.equal(hv.phase, "over"); assert.equal(hv.winner, 1); assert.equal(hv.flag, true);

// --- untimed games start straight away; invites expire ---
room = new Room(null, io); saved = null; socks.length = 0;
const H4 = connect("h4", { mode: "create", code: "EF56", token: "a", name: "", s: "us-0-c-1" });
tick(15 * 60e3 + 10); assert.equal(H4.last().phase, "expired");
assert.equal(connect("late", { mode: "join", token: "z", name: "Late" }).last().t, "expired");
console.log("all room tests passed");

// --- one guess that completes a crossing word scores both, and a bonus round ends when the board is full ---
room = new Room(null, io); saved = null; socks.length = 0;
const H9 = connect("h4", { mode: "create", code: "EF56", token: "a", name: "Zoe", s: "uk-0-n-0" });
const F9 = connect("f4", { mode: "join", token: "b", name: "Finn" });
{
  const g = saved.game, a = g.ans;
  for (const r of [1, 2, 3, 4]) { g.known[r + ",1"] = a.D1[r]; g.kt[r + ",1"] = now; } // D1 needs only its top letter
  rehydrate();
  say(H9, { t: "guess", slot: "A1", w: a.A1 });
  assert.equal(saved.game.solved.D1, 0, "crossing word credited"); assert.equal(saved.game.P[0].pts, 2, "two words, two points");
  assert.match(H9.last("view").msg, /solved 2 words/);
  // finish the board in a bonus round, the last word arriving via crossings only
  const g2 = saved.game; g2.P[0].pts = 3; g2.winner = 0; for (const r of [1, 3]) { g2.known[r + ",3"] = a.D2[r]; g2.kt[r + ",3"] = now; } rehydrate(); room.st.phase = "bonus";
  say(F9, { t: "guess", slot: "A2", w: a.A2 }); say(H9, { t: "guess", slot: "A3", w: a.A3 });
  assert.ok(saved.game.solved.D2 !== undefined, "D2 filled by crossings");
  assert.equal(saved.phase, "over", "game ends when the board is full"); assert.ok(H9.last("view").ans);
  const n = H9.last("view").P[0].h.A1[0].n; assert.equal(typeof n, "number", "guess order recorded");
}
console.log("crossing tests passed");

// --- co-op: shared turn pool, team win, team loss, partner's guesses visible on normal ---
room = new Room(null, io); saved = null; socks.length = 0;
const Hc = connect("hc", { mode: "create", code: "CO0P", token: "a", name: "Zoe", s: "uk-0-n-0-c" });
const Fc = connect("fc", { mode: "join", token: "b", name: "Finn" });
{
  let v = Hc.last("view"); assert.equal(v.coop, true); assert.equal(v.turns, 16);
  const a = saved.game.ans, order = ["A1", "A2", "A3", "D1", "D2"];
  say(Hc, { t: "guess", slot: "A1", w: "crane" });
  assert.equal(Fc.last("view").P[1].h.A1.length, 1, "partner sees my guess on normal");
  assert.equal(Fc.last("view").turns, 15);
  let who = 1;
  for (const s of order) { if (saved.game.solved[s] !== undefined) continue; say(who ? Fc : Hc, { t: "guess", slot: s, w: a[s] }); who ^= 1; }
  v = Hc.last("view"); assert.equal(saved.phase, "over"); assert.equal(v.team, true, "team cleared the board"); assert.equal(v.winner, null);
  // out of turns
  room = new Room(null, io); saved = null; socks.length = 0;
  const H2c = connect("h2c", { mode: "create", code: "CO1P", token: "a", name: "Zoe", s: "uk-0-i-0-c" });
  const F2c = connect("f2c", { mode: "join", token: "b", name: "Finn" });
  assert.equal(H2c.last("view").turns, 10);
  assert.equal(F2c.last("view").P[1].h, null, "no sharing on insane");
  for (let i = 0; i < 10; i++) say(i % 2 ? F2c : H2c, { t: "guess", slot: "A1", w: "crane" === saved.game.ans.A1 ? "stare" : "crane" });
  assert.equal(saved.phase, "over"); assert.equal(H2c.last("view").team, false, "out of turns");
}
console.log("co-op tests passed");

// --- Discord rooms: one long-lived room per Activity, reused game after game ---
room = new Room(null, io); saved = null; socks.length = 0;
{
  const code = "dc-i-123456789-gc-987-654";
  const A = connect("da", { mode: "create", code, token: "dA", name: "Zoe", s: "uk-0-n-0-b" });
  assert.equal(A.last().t, "lobby"); assert.equal(A.last().code, code, "long Discord room codes are kept whole");
  assert.equal(connect("pa", { mode: "peek", token: "dA" }).last().you, 0, "peek tells the host it's their game");
  assert.equal(connect("pn", { mode: "peek", token: "dZ" }).last().you, -1);
  assert.equal(connect("px", { mode: "peek" }).last().you, -1);
  const B = connect("db", { mode: "join", token: "dB", name: "Finn" });
  assert.equal(B.last("view").phase, "play");
  assert.equal(connect("pb", { mode: "peek", token: "dB" }).last().you, 1);
  assert.equal(connect("dc", { mode: "create", code, token: "dC", name: "Eve" }).last().t, "taken", "a third person can't take over a live game");
  say(A, { t: "reveal" }); // not allowed mid-game: nothing happens
  assert.equal(saved.phase, "play");
  saved.phase = "over"; room = new Room(structuredClone(saved), io); // game finished
  assert.equal(connect("dc2", { mode: "create", code, token: "dC", name: "Eve" }).last().t, "taken", "an outsider still can't, straight after it ends");
  const B2 = connect("db2", { mode: "create", code, token: "dB", name: "Finn", s: "us-0-n-0-c" });
  assert.equal(B2.last().t, "lobby", "either player can set up the next game");
  assert.equal(saved.seats[0].token, "dB"); assert.equal(saved.seats[1], null); assert.equal(saved.settings.mode, "coop");
  const A2 = connect("da2", { mode: "join", token: "dA", name: "Zoe" });
  assert.equal(A2.last("view").P[1].name, "Finn"); assert.equal(saved.phase, "play");
  saved.phase = "over"; room = new Room(structuredClone(saved), io);
  const B3 = connect("db3", { mode: "create", code, token: "dB", name: "Finn" });
  assert.equal(B3.last().t, "lobby", "the host can also start afresh after a finished game");
  assert.equal(saved.seats[1], null);
}
console.log("discord room tests passed");
