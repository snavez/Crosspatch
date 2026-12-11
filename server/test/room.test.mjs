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
  assert.equal(B.last().t, "lobby", "Discord rooms wait for the host to start"); assert.deepEqual(B.last().players, ["Zoe", "Finn"]); assert.equal(B.last().you, 1);
  say(B, { t: "start" }); assert.equal(saved.phase, "lobby", "only the host starts");
  say(A, { t: "start" }); assert.equal(B.last("view").phase, "play");
  assert.equal(connect("pb", { mode: "peek", token: "dB" }).last().you, 1);
  assert.equal(connect("dc", { mode: "create", code, token: "dC", name: "Eve" }).last().t, "taken", "a third person can't take over a live game");
  say(A, { t: "reveal" }); // not allowed mid-game: nothing happens
  assert.equal(saved.phase, "play");
  saved.phase = "over"; room = new Room(structuredClone(saved), io); // game finished
  assert.equal(connect("dc2", { mode: "create", code, token: "dC", name: "Eve" }).last().t, "taken", "an outsider still can't, straight after it ends");
  assert.equal(connect("db1", { mode: "create", code, token: "dB", name: "Finn", s: "us-0-n-0-c" }).last().t, "taken", "not while Zoe (the host) is still on the results screen");
  for (const s of socks) if (s.meta && s.meta.tok === "dA") s.close(); room.closed();
  const B2 = connect("db2", { mode: "create", code, token: "dB", name: "Finn", s: "us-0-n-0-c" });
  assert.equal(B2.last().t, "lobby", "either player can set up the next game once the others have gone");
  assert.equal(saved.seats[0].token, "dB"); assert.equal(saved.seats.length, 1); assert.equal(saved.settings.mode, "coop");
  const A2 = connect("da2", { mode: "join", token: "dA", name: "Zoe" }); say(B2, { t: "start" });
  assert.equal(A2.last("view").P[1].name, "Finn"); assert.equal(saved.phase, "play");
  saved.phase = "over"; room = new Room(structuredClone(saved), io);
  const B3 = connect("db3", { mode: "create", code, token: "dB", name: "Finn" });
  assert.equal(B3.last().t, "lobby", "the host can also start afresh after a finished game");
  assert.deepEqual(saved.seats.map(x => x.name), ["Finn", "Zoe"], "bringing along whoever's still here");
  assert.equal(A2.last().t, "lobby"); assert.equal(A2.last().you, 1);
}
console.log("discord room tests passed");

// ================= three to five players (Discord rooms only) =================
const fresh = () => { room = new Room(null, io); saved = null; socks.length = 0; alarmAt = null; };
const miss = (s, slot = "A1") => { const a = saved.game.ans[slot]; say(s, { t: "guess", slot, w: a === "crane" ? "stare" : "crane" }); };
const whose = (...ps) => ps[saved.game.turn];
{
  // --- lobby: joining doesn't start the game; the host does ---
  fresh();
  const code = "dc-i-multi";
  const A = connect("ma", { mode: "create", code, token: "mA", name: "Ana", s: "uk-0-n-0-b" });
  const B = connect("mb", { mode: "join", token: "mB", name: "Ben" });
  const C = connect("mc", { mode: "join", token: "mC", name: "Cat" });
  assert.equal(saved.phase, "lobby"); assert.deepEqual(A.last().players, ["Ana", "Ben", "Cat"]); assert.equal(C.last().you, 2); assert.equal(A.last().max, 5);
  const pk = connect("mp", { mode: "peek" }).last(); assert.equal(pk.status, "open"); assert.deepEqual(pk.players, ["Ana", "Ben", "Cat"]); assert.equal(pk.max, 5);
  // Ben leaves the lobby: Cat moves up a seat and still controls her own seat
  say(B, { t: "leave" }); assert.deepEqual(saved.seats.map(x => x.name), ["Ana", "Cat"]); assert.equal(C.last().you, 1);
  const B2 = connect("mb2", { mode: "join", token: "mB", name: "Ben" });
  assert.deepEqual(saved.seats.map(x => x.name), ["Ana", "Cat", "Ben"]);
  say(A, { t: "start" });
  let av = A.last("view"), cv = C.last("view"), bv = B2.last("view");
  assert.equal(av.phase, "play"); assert.equal(av.n, 3);
  assert.deepEqual(av.P.map(p => p.name), ["Ana", "Cat", "Ben"], "everyone sees themselves first");
  assert.deepEqual(cv.P.map(p => p.name), ["Cat", "Ben", "Ana"]); assert.deepEqual(bv.P.map(p => p.name), ["Ben", "Ana", "Cat"]);
  assert.equal(av.turn, 0); assert.equal(cv.turn, 2); assert.equal(bv.turn, 1); assert.equal(cv.host, 2, "host is Ana, two seats round from Cat");
  // --- turns go round the table: Ana, Cat, Ben, Ana ---
  miss(A); assert.equal(saved.game.turn, 1); miss(C); assert.equal(saved.game.turn, 2); miss(B2); assert.equal(saved.game.turn, 0);
  assert.equal(A.last("view").P[1].h, null, "others' guesses stay hidden in battle");
  // --- settings between games: the host changes them, nobody else can ---
  saved.phase = "over"; rehydrate();
  say(C, { t: "propose", s: "us-20-c-0-c" }); assert.equal(saved.settings.spell, "uk", "a guest can't change settings");
  say(A, { t: "propose", s: "us-20-c-0-c" }); assert.equal(saved.settings.spell, "us"); assert.equal(saved.settings.mode, "coop"); assert.equal(C.last("view").answer.ok, true);
  // --- rematch: the next player round the table starts ---
  say(B2, { t: "again" }); assert.equal(saved.phase, "over", "only the host starts the next game");
  say(A, { t: "again" }); assert.equal(saved.game.starter, 1); assert.equal(saved.game.left, 12, "co-op challenging, 3 players: 4 turns each");
}
{
  // --- five seats, the last one starts the game; a sixth is turned away ---
  fresh();
  const code = "dc-i-five", ps = [connect("f0", { mode: "create", code, token: "t0", name: "P0", s: "uk-0-i-0-c" })];
  for (let i = 1; i < 5; i++) ps.push(connect("f" + i, { mode: "join", token: "t" + i, name: "P" + i }));
  assert.equal(saved.phase, "play", "full room starts by itself"); assert.equal(saved.game.left, 10, "co-op insane, 5 players: 2 turns each");
  assert.equal(connect("f5", { mode: "join", token: "t5", name: "P5" }).last().t, "full");
  // invite-code rooms are still two-player
  fresh(); connect("h", { mode: "create", code: "TWO2", token: "a", name: "A" }); connect("g", { mode: "join", token: "b", name: "B" });
  assert.equal(saved.max, 2); assert.equal(connect("x", { mode: "join", token: "c", name: "C" }).last().t, "full");
}
{
  // --- co-op turn pools ---
  const { coopTurns } = await import("../src/room.js");
  assert.deepEqual([2, 3, 4, 5].map(n => ["normal", "challenging", "insane"].map(d => coopTurns(d, n))), [[16, 12, 10], [15, 12, 9], [16, 12, 8], [15, 10, 10]]);
}
const three = (s = "uk-0-n-0-b") => {
  fresh(); const code = "dc-i-3";
  const A = connect("ta", { mode: "create", code, token: "a", name: "Ana", s }), B = connect("tb", { mode: "join", token: "b", name: "Ben" }), C = connect("tc", { mode: "join", token: "c", name: "Cat" });
  say(A, { t: "start" }); return [A, B, C];
};
{
  // --- battle: you win once nobody can catch you ---
  let [A, B, C] = three();
  const g = saved.game; g.solved = { A1: 0, A2: 0 }; g.P[0].pts = 2; rehydrate();
  say(A, { t: "guess", slot: "A3", w: g.ans.A3 }); // Ana 3, others 0, 2 words left: can't be caught
  assert.equal(saved.phase, "won"); assert.equal(B.last("view").winner, 2, "Ana, seen from Ben's seat");
  // 2 words with 3 still hidden isn't enough with three players
  [A, B, C] = three(); { const g = saved.game; g.solved = { A1: 0 }; g.P[0].pts = 1; rehydrate(); say(A, { t: "guess", slot: "A2", w: g.ans.A2 }); }
  assert.equal(saved.phase, "play", "2 of 5 isn't a win yet");
}
{
  // --- board full at 2-2-1: the tie goes to whoever found more teals; equal teals share the win ---
  let [A, B, C] = three();
  const setup = (ta, tb) => { const g = saved.game; g.solved = { A1: 0, A2: 0, A3: 1, D1: 1 }; g.P[0].pts = 2; g.P[1].pts = 2; g.P[0].teals = ta; g.P[1].teals = tb; g.turn = 2;
    for (const s of ["A1", "A2", "A3", "D1"]) SLOTS_FILL(g, s); rehydrate(); };
  const SLOTS_FILL = (g, s) => { const at = { A1: [[0, 0], [0, 1], [0, 2], [0, 3], [0, 4]], A2: [[2, 0], [2, 1], [2, 2], [2, 3], [2, 4]], A3: [[4, 0], [4, 1], [4, 2], [4, 3], [4, 4]], D1: [[0, 1], [1, 1], [2, 1], [3, 1], [4, 1]] }[s];
    at.forEach(([r, c], i) => { g.known[r + "," + c] = g.ans[s][i]; g.kt[r + "," + c] = now; }); };
  setup(9, 6); const before = saved.game.P[2].teals;
  say(C, { t: "guess", slot: "D2", w: saved.game.ans.D2 }); // Cat takes the last word: 2-2-1
  assert.equal(saved.phase, "over"); assert.equal(saved.game.winner, 0, "Ana wins on teals"); assert.equal(A.last("view").tb, true);
  assert.equal(saved.game.P[2].teals, before + 2, "D2's two letters between the across words were new teals");
  [A, B, C] = three(); setup(7, 7); say(C, { t: "guess", slot: "D2", w: saved.game.ans.D2 });
  assert.equal(saved.game.winner, null); assert.deepEqual(saved.game.shared, [0, 1]); assert.deepEqual(C.last("view").shared, [1, 2], "shared win, seen from Cat's seat");
}
{
  // --- teals are counted per player ---
  const [A] = three(); const a = saved.game.ans.A1, w = "crane" === a ? "stare" : "crane";
  say(A, { t: "guess", slot: "A1", w }); const news = [...w].filter((ch, i) => a[i] === ch).length;
  assert.equal(saved.game.P[0].teals, news); assert.equal(A.last("view").P[0].teals, news);
}
{
  // --- blitz with three: running out puts you out, the last one standing wins ---
  const [A, B, C] = three("uk-bank-n-0-b");
  say(A, { t: "ready" }); say(B, { t: "ready" }); assert.equal(saved.game.goAt, 0, "waits for all three"); say(C, { t: "ready" }); tick(3100);
  assert.equal(saved.phase, "play");
  tick(181000); assert.equal(saved.phase, "play", "one out, two left"); assert.equal(saved.game.P[0].out, true); assert.equal(saved.game.turn, 1);
  assert.match(B.last("view").msg, /Ana ran out of time and is out/);
  miss(B); assert.equal(saved.game.turn, 2); miss(C); assert.equal(saved.game.turn, 1, "Ana's seat is skipped");
  tick(181000); assert.equal(saved.phase, "over"); assert.equal(saved.game.winner, 2, "Cat is the last one standing"); assert.equal(saved.game.flag, true);
}
{
  // --- someone leaves mid-game: their turn is skipped after a minute; a two-player game still waits ---
  const [A, B, C] = three(); miss(A);
  B.close(); room.closed(); assert.equal(A.last("view").away, true, "Ben's turn, Ben's gone"); assert.equal(alarmAt, now + 60e3);
  tick(30e3); assert.equal(saved.game.turn, 1); tick(31e3); assert.equal(saved.game.turn, 2, "skipped"); assert.match(A.last("view").msg, /Ben is away: turn skipped/);
  assert.equal(A.last("view").P[1].gone, true, "Ben shows as gone");
  miss(C); miss(A); assert.equal(saved.game.turn, 2, "next time round, Ben's passed over straight away"); assert.equal(alarmAt, null);
  const B2 = connect("tb2", { mode: "join", token: "b", name: "Ben" }); assert.equal(saved.game.P[1].gone, false, "back again");
  miss(C); assert.equal(saved.game.turn, 0); miss(A); assert.equal(saved.game.turn, 1, "Ben's turns come round again");
  miss(B2); assert.equal(saved.game.turn, 2);
}
{
  const [A, B, C] = three(); miss(A); B.close(); room.closed(); tick(61e3); assert.equal(saved.game.turn, 2); assert.equal(saved.game.P[1].gone, true);
  const g = saved.game; g.solved = { A1: 0 }; g.P[0].pts = 1; g.turn = 0; rehydrate();
  say(A, { t: "guess", slot: "A2", w: g.ans.A2 }); assert.equal(saved.phase, "play", "Cat could still catch Ana");
  const h = saved.game; h.solved = { A1: 0, A2: 0, D1: 2 }; h.P[0].pts = 2; h.P[2].pts = 1; h.turn = 0; h.known = {}; rehydrate();
  say(A, { t: "guess", slot: "A3", w: h.ans.A3 }); assert.equal(saved.phase, "won", "3-1-0 with one word left: Ben's gone, Cat can't catch up");
  // --- end of game: only the host chooses; someone who arrives now waits for the next game ---
  say(C, { t: "reveal" }); assert.equal(saved.phase, "won", "Cat can't end it for everyone");
  const D = connect("td", { mode: "join", token: "d", name: "Dot" }); assert.equal(D.last().t, "lobby"); assert.equal(D.last().phase, "next"); assert.deepEqual(saved.wait.map(x => x.name), ["Dot"]);
  assert.deepEqual(A.last("view").waiting, ["Dot"]);
  say(A, { t: "reveal" }); assert.equal(saved.phase, "over"); assert.equal(D.last().over, true);
  say(C, { t: "again" }); assert.equal(saved.phase, "over", "Cat can't start the next game");
  say(A, { t: "again" }); assert.deepEqual(saved.seats.map(x => x.name), ["Ana", "Cat", "Dot"], "Ben's dropped, Dot's dealt in");
  assert.equal(D.last("view").P[0].name, "Dot"); assert.equal(saved.wait.length, 0); assert.equal(saved.game.starter, 0);
  // --- the host leaves: the next player still here takes over ---
  saved.phase = "over"; rehydrate(); A.close(); room.closed();
  assert.equal(C.last("view").host, 0, "Cat leads now"); say(C, { t: "again" }); assert.deepEqual(saved.seats.map(x => x.name), ["Cat", "Dot"]);
  // --- down to one: back to the lobby to wait for more ---
  saved.phase = "over"; rehydrate(); D.close(); room.closed(); say(C, { t: "again" }); assert.equal(saved.phase, "lobby"); assert.equal(C.last().you, 0);
}
{
  // --- a newcomer in the queue can leave it ---
  const [A, B, C] = three(); const E = connect("te", { mode: "join", token: "e", name: "Eve" }); assert.deepEqual(saved.wait.map(x => x.name), ["Eve"]);
  say(E, { t: "leave" }); assert.equal(saved.wait.length, 0);
  // the host changes settings in the lobby; nobody else can
  fresh(); const L = connect("la", { mode: "create", code: "dc-i-set", token: "a", name: "Ana", s: "uk-0-n-0-b" }), M = connect("lb", { mode: "join", token: "b", name: "Ben" });
  say(M, { t: "set", s: "us-0-n-0-c" }); assert.equal(saved.settings.mode, "battle");
  say(L, { t: "set", s: "us-0-n-0-c" }); assert.equal(saved.settings.mode, "coop"); assert.equal(M.last().settings.mode, "coop");
  // two-player invite rooms keep their old rules
  fresh(); connect("h2", { mode: "create", code: "SET2", token: "a", name: "A" }); assert.equal(saved.max, 2);
}
{
  // --- a room saved before this version (seats [host, null], sockets that only know their seat number) still works ---
  fresh();
  saved = { code: "OLD1", created: now, touched: now, exp: now + 9e5, phase: "lobby", settings: { spell: "uk", timer: "0", diff: "normal", starter: 0, mode: "battle" }, seats: [{ token: "o1", name: "Old" }, null], declined: [], game: null, gid: 0 };
  rehydrate(); const O = new Sock("old"); O.meta = { seat: 0 };
  const N = connect("new", { mode: "join", token: "o2", name: "New" }); assert.equal(saved.phase, "play"); assert.equal(saved.max, 2);
  say(O, { t: "guess", slot: "A1", w: saved.game.ans.A1 === "crane" ? "stare" : "crane" }); assert.equal(saved.game.turn, 1, "old socket still plays its seat");
}
console.log("multiplayer tests passed");
