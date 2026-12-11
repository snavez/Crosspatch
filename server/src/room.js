// Crosspatch game room: the referee. Holds the secret words, scores every guess, runs the clocks,
// and sends each player only what they're allowed to see. Runs inside a Cloudflare Durable Object
// (see worker.js), but has no Cloudflare-specific code so it can be tested anywhere.
import DATA from "./words.js";

const IDS = ["A1", "A2", "A3", "D1", "D2"], BANK = 180, INVITE_MS = 15 * 60e3;
// Discord rooms seat up to this many; invite-code games stay two-player
export const MAX_DISCORD = 5;
// three or more players: an absent player's turn is skipped after this long (ms)
export const SKIP_MS = 60e3;
// insane mode: a teal stays on the board this long after it is found (ms), unless its word is solved
export const LIFE = 30e3;
// co-op: the team shares this many turns (even, so each player gets the same number); see coopTurns for 3+
export const COOP_TURNS = { normal: 16, challenging: 12, insane: 10 };
const row = r => [0, 1, 2, 3, 4].map(c => [r, c]), col = c => [0, 1, 2, 3, 4].map(r => [r, c]);
const SLOTS = { A1: row(0), A2: row(2), A3: row(4), D1: col(1), D2: col(3) };
const slotsAt = (r, c) => IDS.filter(s => SLOTS[s].some(([a, b]) => a === r && b === c));
const EMPTY = () => ({ A1: [], A2: [], A3: [], D1: [], D2: [] });
const pick = a => a[Math.floor(Math.random() * a.length)];
const clean = (s, n = 12) => String(s || "").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, n);

const LEX = {};
function lex(d) {
  if (LEX[d]) return LEX[d];
  const words = DATA.ans.concat(d === "us" ? DATA.ansUS : DATA.ansUK);
  const dict = new Set(DATA.dict.concat(d === "us" ? DATA.dictUS : DATA.dictUK, words));
  const idx = {};
  for (const w of words) (idx[w[1] + w[3]] = idx[w[1] + w[3]] || []).push(w);
  return (LEX[d] = { words, dict, idx });
}
export function makeGrid(d) {
  const { words, idx } = lex(d);
  for (let n = 0; n < 500000; n++) {
    const d1 = pick(words), d2 = pick(words), rows = [0, 2, 4].map(p => idx[d1[p] + d2[p]]);
    if (d1 === d2 || !rows.every(x => x)) continue;
    // an across word whose 2nd/4th letters are rare would be forced whenever that pair comes up: skip such grids
    // often enough that every word turns up about as often as the rest
    if (Math.random() > rows.reduce((p, r) => p * Math.min(1, r.length / 8), 1)) continue;
    const g = { A1: pick(rows[0]), A2: pick(rows[1]), A3: pick(rows[2]), D1: d1, D2: d2 };
    if (new Set(Object.values(g)).size === 5) return g;
  }
}
function score(ans, g) {
  const r = Array(5).fill("X"), p = [...ans];
  for (let i = 0; i < 5; i++) if (g[i] === ans[i]) { r[i] = "G"; p[i] = null; }
  for (let i = 0; i < 5; i++) if (r[i] === "X") { const j = p.indexOf(g[i]); if (j >= 0) { r[i] = "Y"; p[j] = null; } }
  return r.join("");
}
export function parseSettings(s) {
  const [sp, tm, df, st, md] = String(s || "").split("-");
  return {
    spell: sp === "us" ? "us" : "uk",
    timer: ["0", "60", "20", "bank"].includes(tm) ? tm : "0",
    diff: { n: "normal", c: "challenging", i: "insane" }[df] || "normal",
    starter: st === "0" ? 0 : 1, // 0 = host starts, 1 = the first guest starts
    mode: md === "c" ? "coop" : "battle",
  };
}
// co-op with more than two: the pool must split evenly, so it's rounded down to a whole number of turns each
// (the team total stays about the same, so a bigger team doesn't make the board easier)
export function coopTurns(diff, n) {
  const base = COOP_TURNS[diff] || 16;
  return n <= 2 ? base : Math.max(2, Math.floor(base / n)) * n;
}

export class Room {
  // io: { list() -> [{sock, meta}], save(state), alarm(ms|null), now() }
  constructor(state, io) {
    this.st = state || null; this.io = io;
    // rooms saved before multiplayer: seats were [host, guest|null] and there was no max
    if (this.st) { this.st.seats = (this.st.seats || []).filter(Boolean); this.st.max = this.st.max || 2; this.st.wait = this.st.wait || []; }
  }
  now() { return this.io.now(); }
  save() { this.io.save(this.st); this.schedule(); }
  // a socket's seat, looked up by its token so seats can close up when someone leaves the lobby
  seatOf(meta) {
    if (!meta || !this.st) return -1;
    if (meta.tok) return this.st.seats.findIndex(x => x && x.token === meta.tok);
    return meta.seat == null ? -1 : meta.seat; // sockets opened before this version
  }
  // Discord rooms (up to 5 seats) are run by the host; two-player invite games are run by both players
  dc() { return !!this.st && this.st.max > 2; }
  // who's running the room: the host, or if the host has gone, the first player still here
  lead() {
    if (!this.st || !this.st.seats.length) return 0;
    const on = this.present(), i = on.findIndex(Boolean);
    return on[0] || i < 0 ? 0 : i;
  }
  // may this seat make the room's decisions (start, settings, keep playing / show words, play again)?
  leads(seat) { return !this.dc() || seat === this.lead(); }

  // ---------- connections ----------
  connect(sock, p, attach) {
    const st = this.st, mode = p.mode, tok = clean(p.token, 40);
    const bye = m => { this.tx(sock, m); try { sock.close(1000, "done"); } catch (e) {} };
    if (mode === "peek") {
      if (!st) return bye({ t: "info", status: "none" });
      // you: which seat the asker already holds (-1 if none), so a returning player rejoins instead of being invited to their own game
      return bye({ t: "info", you: tok ? st.seats.findIndex(x => x && x.token === tok) : -1, status: st.phase === "lobby" ? (this.now() > st.exp ? "expired" : "open") : st.phase === "expired" ? "expired" : "busy",
        host: st.seats[0] ? st.seats[0].name : "", settings: st.settings, players: st.seats.map(x => x.name), max: st.max, waiting: (st.wait || []).length });
    }
    if (mode === "decline") {
      if (st && st.phase === "lobby") { st.declined.push(clean(p.name) || "Your opponent"); this.save(); this.broadcast(); }
      return bye({ t: "ok" });
    }
    if (!tok) return bye({ t: "error", why: "no token" });
    if (mode === "create") {
      // a finished game's room can be reused by any of its players (Discord games keep one room per call)
      const mine = st && st.seats.some(x => x && x.token === tok);
      // ...but in a Discord room, while others are still on the results screen, only the host (who brings them along into the new lobby)
      let along = [];
      if (st && st.phase === "over" && mine && st.max > 2) {
        const on = this.present(), live = t => this.io.list().some(({ sock, meta }) => meta && meta.tok === t && (sock.readyState === undefined || sock.readyState === 1));
        along = st.seats.filter((x, i) => on[i] && x.token !== tok).concat(st.wait.filter(w => live(w.token)));
        if (along.length && st.seats[this.lead()].token !== tok) return bye({ t: "taken" });
      }
      if (st && st.phase !== "expired" && !(st.phase === "over" && (mine || this.now() - st.touched > 3600e3)) && (!st.seats[0] || st.seats[0].token !== tok)) return bye({ t: "taken" });
      if (!st || !st.seats[0] || st.seats[0].token !== tok || st.phase === "over" || st.phase === "expired") {
        const code = clean(p.code, 93), max = code.startsWith("dc-") ? MAX_DISCORD : 2;
        this.st = { code, created: this.now(), touched: this.now(), exp: this.now() + INVITE_MS, phase: "lobby",
          settings: parseSettings(p.s), seats: [{ token: tok, name: clean(p.name) || "Someone" }].concat(along).slice(0, max), max,
          declined: [], game: null, gid: 0, wait: [] };
      }
      attach({ seat: 0, tok }); this.save(); this.broadcast(); return;
    }
    if (mode === "join") {
      if (!st) return bye({ t: "nogame" });
      const seat = st.seats.findIndex(x => x && x.token === tok);
      if (seat >= 0) { attach({ seat, tok }); this.broadcast(); return; }
      if (st.phase === "expired" || (st.phase === "lobby" && this.now() > st.exp)) return bye({ t: "expired" });
      // Discord rooms: someone who arrives mid-game, or on the results screen, waits for the next game
      if (st.phase !== "lobby" && st.max > 2) {
        const w = st.wait.findIndex(x => x.token === tok);
        if (w < 0 && st.seats.length + st.wait.length >= st.max) return bye({ t: "full" });
        if (w < 0) st.wait.push({ token: tok, name: clean(p.name) || "Guest" });
        attach({ seat: -1, tok }); this.save(); this.broadcast(); return;
      }
      if (st.phase !== "lobby" || st.seats.length >= st.max) return bye({ t: "full" });
      st.seats.push({ token: tok, name: clean(p.name) || "Guest" });
      attach({ seat: st.seats.length - 1, tok });
      // two-player rooms start as soon as the guest arrives; bigger rooms wait for the host to start (or for the last seat to fill)
      if (st.max === 2 || st.seats.length === st.max) return this.newGame(st.settings.starter);
      this.save(); this.broadcast(); return;
    }
    bye({ t: "error", why: "bad mode" });
  }
  closed() { this.broadcast(); }
  message(sock, meta, raw) {
    let d; try { d = JSON.parse(raw); } catch (e) { return; }
    if (!d || typeof d !== "object") return;
    if (d.t === "hb") return this.tx(sock, { t: "hb" });
    const st = this.st, seat = this.seatOf(meta);
    if (st && seat < 0 && d.t === "leave" && meta && meta.tok) { // leaving the queue for the next game
      const w = st.wait.findIndex(x => x.token === meta.tok); if (w >= 0) { st.wait.splice(w, 1); this.save(); this.broadcast(); } return;
    }
    if (st && st.phase === "lobby" && seat >= 0) {
      if (d.t === "cancel" && seat === 0) { st.phase = "expired"; this.save(); return; }
      if (d.t === "leave" && seat > 0) { st.seats.splice(seat, 1); this.save(); this.broadcast(); return; }
      if (d.t === "start" && seat === this.lead() && st.seats.length >= 2) return this.newGame(st.settings.starter);
      // Discord rooms: the host can change the settings while people gather
      if (d.t === "set" && this.dc() && seat === this.lead()) { st.settings = parseSettings(d.s); this.save(); this.broadcast(); return; }
      return;
    }
    if (!st || !st.game || seat < 0) return;
    const g = st.game, n = g.P.length;
    st.touched = this.now();
    if (d.t === "guess") return this.guess(seat, String(d.slot || ""), String(d.w || "").toLowerCase(), sock);
    if (d.t === "ready" && st.phase === "ready") { g.ready[seat] = true; if (g.ready.every(Boolean) && !g.goAt) g.goAt = this.now() + 3000; this.save(); return this.broadcast(); }
    if ((d.t === "keep" || d.t === "reveal" || d.t === "again") && !this.leads(seat)) return;
    if (d.t === "keep" && st.phase === "won") { st.phase = "bonus"; g.msg = "Bonus round: the winner is locked, but words still count."; this.startTurn(); this.save(); return this.broadcast(); }
    if (d.t === "reveal" && (st.phase === "won" || st.phase === "bonus")) { this.finish(); return; }
    if (d.t === "again" && st.phase === "over") return this.again();
    // between games: with two players either one proposes new settings and the other accepts or declines;
    // with more, the host just changes them
    if (d.t === "propose" && st.phase === "over") {
      const x = parseSettings(d.s), s = { spell: x.spell, timer: x.timer, diff: x.diff, mode: x.mode };
      if (this.dc()) { if (seat !== this.lead()) return; Object.assign(st.settings, s); st.proposal = null; st.answer = { by: 0, ok: true, s }; }
      else { st.proposal = { from: seat, s }; st.answer = null; }
      this.save(); return this.broadcast();
    }
    if (d.t === "answer" && st.proposal && st.proposal.from !== seat) { if (d.ok) Object.assign(st.settings, st.proposal.s); st.answer = { by: seat, ok: !!d.ok, s: st.proposal.s }; st.proposal = null; this.save(); return this.broadcast(); }
    if (d.t === "withdraw" && st.proposal && st.proposal.from === seat) { st.proposal = null; this.save(); return this.broadcast(); }
  }

  // ---------- the game ----------
  // the next game. Discord rooms first drop anyone who has left and deal in whoever's been waiting;
  // with fewer than two left, the room goes back to the lobby for more to join
  again() {
    const st = this.st, g = st.game;
    if (!this.dc()) return this.newGame((g.starter + 1) % st.seats.length);
    const on = this.present(), here = st.seats.filter((x, i) => on[i]);
    const waiting = st.wait.filter(w => this.io.list().some(({ sock, meta }) => meta && meta.tok === w.token && (sock.readyState === undefined || sock.readyState === 1)));
    const stayed = here.length === st.seats.length;
    st.seats = here.concat(waiting).slice(0, st.max); st.wait = [];
    if (st.seats.length < 2) { st.phase = "lobby"; st.game = null; st.exp = this.now() + INVITE_MS; st.declined = []; this.save(); return this.broadcast(); }
    this.newGame(stayed && !waiting.length ? (g.starter + 1) % st.seats.length : 0);
  }
  newGame(starter) {
    const st = this.st, s = st.settings, n = st.seats.length;
    if (!(starter >= 0 && starter < n)) starter = 0;
    st.gid++; st.proposal = null; st.answer = null; st.wait = st.wait || [];
    st.game = { gid: st.gid, ans: makeGrid(s.spell), known: {}, kt: {}, tc: 0, solved: {}, turn: starter, starter,
      P: st.seats.map(() => ({ pts: 0, bank: BANK, h: EMPTY(), teals: 0, out: false })), ready: st.seats.map(() => false), goAt: 0, deadline: 0, turnStart: 0,
      winner: null, shared: null, tb: false, flag: false, mv: 0, fresh: [], msg: `${st.seats[starter].name} to start.`, goneAt: 0,
      coop: s.mode === "coop", left: coopTurns(s.diff, n), team: null };
    st.phase = s.timer === "0" ? "play" : "ready";
    if (st.phase === "play") this.startTurn();
    this.save(); this.broadcast();
  }
  timed() { return this.st.settings.timer !== "0"; }
  // the next player round the table who is still in the game
  // (with three or more, someone who's already had a turn skipped for being away is passed over at once until they're back)
  next() { const g = this.st.game, n = g.P.length, on = this.present(); for (let i = 1; i <= n; i++) { const t = (g.turn + i) % n; if (!g.P[t].out && !(g.P[t].gone && !on[t])) return t; } return g.turn; }
  // a player out of the running: out of time, or gone from a game of three or more
  gone(i, on) { const p = this.st.game.P[i]; return p.out || (p.gone && !on[i]); }
  startTurn() {
    const g = this.st.game; g.turnStart = this.now(); g.goneAt = 0;
    if (!this.timed() || this.st.phase !== "play") { g.deadline = 0; return; }
    g.deadline = this.now() + (this.st.settings.timer === "bank" ? g.P[g.turn].bank : +this.st.settings.timer) * 1000;
  }
  pass() { const g = this.st.game; g.turn = this.next(); this.startTurn(); this.save(); this.broadcast(); }
  spend() { // chess clock: charge the player whose turn just ended
    const g = this.st.game;
    if (this.st.settings.timer === "bank" && this.st.phase === "play") g.P[g.turn].bank = Math.max(0, g.P[g.turn].bank - Math.round((this.now() - g.turnStart) / 1000));
  }
  seen() {
    const g = this.st.game, fade = this.st.settings.diff === "insane", o = {};
    for (const k in g.known) {
      const [r, c] = k.split(",").map(Number), locked = slotsAt(r, c).some(x => g.solved[x] !== undefined);
      if (!fade || locked) { o[k] = { ch: g.known[k], st: "" }; continue; }
      const left = (g.kt[k] || 0) + LIFE - this.now(); if (left <= 0) continue;
      o[k] = { ch: g.known[k], st: left < 8e3 ? "f2" : left < 20e3 ? "f1" : "", left };
    }
    return o;
  }
  // battle: you've won once nobody can catch you (more words than anyone else could still reach).
  // With two players that's exactly "first to three".
  clinched(seat) {
    const g = this.st.game, rem = IDS.filter(s => g.solved[s] === undefined).length;
    const on = this.present();
    return g.P.every((p, i) => i === seat || g.P[seat].pts > p.pts + (this.gone(i, on) ? 0 : rem));
  }
  // battle, board full and nobody clinched: most words; a tie goes to whoever uncovered the most teals; then it's shared
  decide() {
    const g = this.st.game, best = Math.max(...g.P.map(p => p.pts));
    let top = g.P.map((p, i) => i).filter(i => g.P[i].pts === best);
    if (top.length > 1) { g.tb = true; const t = Math.max(...top.map(i => g.P[i].teals || 0)); top = top.filter(i => (g.P[i].teals || 0) === t); }
    if (top.length === 1) g.winner = top[0]; else g.shared = top;
  }
  guess(seat, slot, w, sock) {
    const st = this.st, g = st.game, { dict } = lex(st.settings.spell);
    const ok = (st.phase === "play" || st.phase === "bonus") && g.turn === seat && IDS.includes(slot) && g.solved[slot] === undefined && /^[a-z]{5}$/.test(w) && dict.has(w);
    if (!ok) return this.tx(sock, this.view(seat));
    this.spend();
    const before = this.seen(), fb = score(g.ans[slot], w), name = st.seats[seat].name;
    g.tc++; g.mv++; g.fresh = [];
    g.P[seat].h[slot].push({ w, fb, n: g.mv });
    let news = 0;
    SLOTS[slot].forEach(([r, c], i) => { const k = r + "," + c; if (fb[i] !== "G") return; g.known[k] = w[i]; if (!before[k]) { g.kt[k] = this.now(); g.fresh.push(k); news++; } });
    g.P[seat].teals = (g.P[seat].teals || 0) + news;
    g.msg = `${name} guessed · ${news ? news + " new teal" + (news > 1 ? "s" : "") : "no new teals"}`;
    // every word this guess completed counts, including crossing words filled in by its teals
    const vis = this.seen(), done = IDS.filter(s => g.solved[s] === undefined && (s === slot && fb === "GGGGG" || SLOTS[s].every(([r, c]) => vis[r + "," + c])));
    for (const s of done) { g.solved[s] = seat; g.P[seat].pts++; }
    if (done.length) g.msg = done.length > 1 ? `${name} solved ${done.length} words at once!` : `${name} solved a word!`;
    if (g.coop) { // co-op: one shared pool of turns; clear the board before it runs out
      g.left--;
      if (IDS.every(s => g.solved[s] !== undefined)) { g.team = true; return this.finish(); }
      if (g.left <= 0) { g.team = false; return this.finish(); }
      return this.pass();
    }
    if (IDS.every(s => g.solved[s] !== undefined)) { if (g.winner == null) this.decide(); return this.finish(); }
    if (g.winner == null && this.clinched(seat)) { g.winner = seat; g.turn = this.next(); st.phase = "won"; g.deadline = 0; g.goneAt = 0; this.save(); return this.broadcast(); }
    this.pass();
  }
  finish() { const st = this.st; st.phase = "over"; st.game.deadline = 0; st.game.goneAt = 0; this.save(); this.broadcast(); }
  timeout() {
    const st = this.st, g = st.game, name = st.seats[g.turn].name;
    if (st.settings.timer === "bank") {
      g.P[g.turn].bank = 0; g.flag = true;
      if (g.coop) { g.team = false; g.msg = `${name} ran out of time`; return this.finish(); }
      // battle: out of time means out of the game; the last one standing wins
      g.P[g.turn].out = true;
      const live = g.P.map((p, i) => i).filter(i => !g.P[i].out);
      if (live.length <= 1) { g.msg = `${name} ran out of time`; if (g.winner == null) g.winner = live[0]; return this.finish(); }
      g.msg = `${name} ran out of time and is out`; g.mv++; g.fresh = []; return this.pass();
    }
    g.msg = `${name} ran out of time`;
    if (g.coop && --g.left <= 0) { g.team = false; return this.finish(); } g.mv++; g.fresh = []; this.pass();
  }
  // three or more players: someone who has left mustn't hold everyone up, so their turn is skipped after a minute
  skipGone() {
    const g = this.st.game; this.spend(); g.P[g.turn].gone = true;
    g.msg = `${this.st.seats[g.turn].name} is away: turn skipped`; g.mv++; g.fresh = []; this.pass();
  }
  watchGone() {
    const st = this.st, g = st && st.game;
    if (!g || g.P.length < 3 || !(st.phase === "play" || st.phase === "bonus")) return;
    const on = this.present(), gone = !on[g.turn];
    let ch = false; g.P.forEach((p, i) => { if (p.gone && on[i]) { p.gone = false; ch = true; } }); // back again
    if (gone && !g.goneAt) { g.goneAt = this.now(); ch = true; }
    else if (!gone && g.goneAt) { g.goneAt = 0; ch = true; }
    if (ch) this.save();
  }

  // ---------- clocks (one alarm drives everything) ----------
  schedule() {
    const st = this.st; if (!st) return this.io.alarm(null);
    const g = st.game, now = this.now(); let t = null;
    if (st.phase === "lobby") t = st.exp;
    else if (st.phase === "ready" && g && g.goAt) t = Math.min(g.goAt, now + 1000);
    else if ((st.phase === "play" || st.phase === "bonus") && g) {
      if (st.phase === "play" && g.deadline) t = g.deadline;
      if (g.goneAt) t = Math.min(t || Infinity, g.goneAt + SKIP_MS);
    }
    this.io.alarm(t);
  }
  alarm() {
    const st = this.st; if (!st) return;
    const g = st.game, now = this.now();
    if (st.phase === "lobby" && now >= st.exp) { st.phase = "expired"; this.save(); return this.broadcast(); }
    if (st.phase === "ready" && g.goAt) {
      if (now >= g.goAt) { st.phase = "play"; g.goAt = 0; this.startTurn(); }
      this.save(); return this.broadcast();
    }
    if (st.phase === "play" && g.deadline && now >= g.deadline - 250) return this.timeout();
    if ((st.phase === "play" || st.phase === "bonus") && g.goneAt && now >= g.goneAt + SKIP_MS - 250) return this.skipGone();
    this.schedule();
  }

  // ---------- what each player sees ----------
  present() {
    const on = this.st.seats.map(() => false);
    for (const { sock, meta } of this.io.list()) { const s = this.seatOf(meta); if (s >= 0 && s < on.length && (sock.readyState === undefined || sock.readyState === 1)) on[s] = true; }
    return on;
  }
  // every list a player is sent starts with themselves, then goes round the table from there
  view(seat) {
    const st = this.st, g = st.game, s = st.settings, now = this.now();
    if (st.phase === "lobby" || st.phase === "expired" || !g)
      return { t: "lobby", code: st.code, phase: st.phase, exp: st.exp, left: Math.max(0, Math.ceil((st.exp - now) / 1000)), declined: st.declined, settings: s,
        host: st.seats[this.lead()] ? st.seats[this.lead()].name : "", lead: this.lead(), you: seat, players: st.seats.map(x => x.name), max: st.max };
    const n = g.P.length, rel = v => (v == null ? null : (v - seat + n) % n), order = g.P.map((_, i) => (seat + i) % n);
    const vis = this.seen(), known = {}, ks = {}, kl = {};
    for (const k in vis) { known[k] = vis[k].ch; ks[k] = vis[k].st; if (vis[k].left != null) kl[k] = Math.round(vis[k].left); }
    const solved = {}; for (const k in g.solved) solved[k] = rel(g.solved[k]);
    const over = st.phase === "over", live = st.phase === "play" && g.deadline;
    const bankOf = i => (live && i === g.turn && s.timer === "bank" ? Math.max(0, Math.ceil((g.deadline - now) / 1000)) : g.P[i].bank);
    const on = this.present(), share = over || (g.coop && s.diff === "normal");
    return {
      t: "view", gid: g.gid, code: st.code, spell: s.spell, timer: s.timer === "bank" ? 1 : +s.timer, bank: s.timer === "bank",
      memory: s.diff !== "normal", fade: s.diff === "insane", flag: g.flag, phase: st.phase,
      left: live ? Math.max(0, Math.ceil((g.deadline - now) / 1000)) : null,
      turn: rel(g.turn), known, ks, kl, solved, winner: rel(g.winner), shared: g.shared ? g.shared.map(rel) : null, tb: !!g.tb,
      ready: order.map(i => g.ready[i]), n, seat, host: rel(this.dc() ? this.lead() : 0), dc: this.dc(), waiting: st.wait.map(x => x.name),
      count: st.phase === "ready" && g.goAt ? Math.max(1, Math.ceil((g.goAt - now) / 1000)) : 0,
      settings: { spell: s.spell, timer: s.timer, diff: s.diff, mode: s.mode },
      coop: !!g.coop, turns: g.left, team: g.team,
      proposal: st.proposal ? { mine: st.proposal.from === seat, s: st.proposal.s } : null,
      answer: st.answer ? { mine: st.answer.by === seat, ok: st.answer.ok, s: st.answer.s } : null,
      msg: g.msg, mv: g.mv, fresh: g.fresh, ans: over ? g.ans : null,
      // away: with two, whether the other player is connected; with more, whether the player whose turn it is has gone
      away: n === 2 ? !on[(seat + 1) % 2] : g.turn !== seat && !on[g.turn], here: order.map(i => on[i]),
      P: order.map(i => ({ name: st.seats[i] ? st.seats[i].name : "?", gone: !!g.P[i].gone && !on[i], pts: g.P[i].pts, h: i === seat || share ? g.P[i].h : null, bank: bankOf(i), teals: g.P[i].teals || 0, out: !!g.P[i].out })),
    };
  }
  tx(sock, m) { try { sock.send(JSON.stringify(m)); } catch (e) {} }
  broadcast() {
    if (!this.st) return;
    this.watchGone();
    for (const { sock, meta } of this.io.list()) {
      const s = this.seatOf(meta); if (s >= 0) { this.tx(sock, this.view(s)); continue; }
      const st = this.st, w = meta && meta.tok ? (st.wait || []).findIndex(x => x.token === meta.tok) : -1;
      if (w >= 0) this.tx(sock, { t: "lobby", phase: "next", code: st.code, settings: st.settings, host: st.seats[this.lead()] ? st.seats[this.lead()].name : "",
        you: -1, players: st.seats.map(x => x.name), waiting: st.wait.map(x => x.name), max: st.max, over: st.phase === "over" });
    }
  }
}
