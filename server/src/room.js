// Crosspatch game room: the referee. Holds the secret words, scores every guess, runs the clocks,
// and sends each player only what they're allowed to see. Runs inside a Cloudflare Durable Object
// (see worker.js), but has no Cloudflare-specific code so it can be tested anywhere.
import DATA from "./words.js";

const IDS = ["A1", "A2", "A3", "D1", "D2"], WIN = 3, BANK = 180, INVITE_MS = 15 * 60e3;
// insane mode: a teal stays on the board this long after it is found (ms), unless its word is solved
export const LIFE = 30e3;
// co-op: the team shares this many turns (even, so each player gets the same number)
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
    starter: st === "0" ? 0 : 1, // 0 = host starts, 1 = guest starts
    mode: md === "c" ? "coop" : "battle",
  };
}

export class Room {
  // io: { list() -> [{sock, meta}], save(state), alarm(ms|null), now() }
  constructor(state, io) { this.st = state || null; this.io = io; }
  now() { return this.io.now(); }
  save() { this.io.save(this.st); this.schedule(); }

  // ---------- connections ----------
  connect(sock, p, attach) {
    const st = this.st, mode = p.mode, tok = clean(p.token, 40);
    const bye = m => { this.tx(sock, m); try { sock.close(1000, "done"); } catch (e) {} };
    if (mode === "peek") {
      if (!st) return bye({ t: "info", status: "none" });
      // you: which seat the asker already holds (-1 if none), so a returning player rejoins instead of being invited to their own game
      return bye({ t: "info", you: tok ? st.seats.findIndex(x => x && x.token === tok) : -1, status: st.phase === "lobby" ? (this.now() > st.exp ? "expired" : "open") : st.phase === "expired" ? "expired" : "busy", host: st.seats[0].name, settings: st.settings });
    }
    if (mode === "decline") {
      if (st && st.phase === "lobby") { st.declined.push(clean(p.name) || "Your opponent"); this.save(); this.broadcast(); }
      return bye({ t: "ok" });
    }
    if (!tok) return bye({ t: "error", why: "no token" });
    if (mode === "create") {
      // a finished game's room can be reused by either of its players (Discord games keep one room per call)
      const mine = st && st.seats.some(x => x && x.token === tok);
      if (st && st.phase !== "expired" && !(st.phase === "over" && (mine || this.now() - st.touched > 3600e3)) && st.seats[0].token !== tok) return bye({ t: "taken" });
      if (!st || st.seats[0].token !== tok || st.phase === "over" || st.phase === "expired") {
        this.st = { code: clean(p.code, 93), created: this.now(), touched: this.now(), exp: this.now() + INVITE_MS, phase: "lobby",
          settings: parseSettings(p.s), seats: [{ token: tok, name: clean(p.name) || "Someone" }, null], declined: [], game: null, gid: 0 };
      }
      attach({ seat: 0 }); this.save(); this.broadcast(); return;
    }
    if (mode === "join") {
      if (!st) return bye({ t: "nogame" });
      const seat = st.seats.findIndex(x => x && x.token === tok);
      if (seat >= 0) { attach({ seat }); this.broadcast(); return; }
      if (st.phase === "expired" || (st.phase === "lobby" && this.now() > st.exp)) return bye({ t: "expired" });
      if (st.phase !== "lobby" || st.seats[1]) return bye({ t: "full" });
      st.seats[1] = { token: tok, name: clean(p.name) || "Guest" };
      attach({ seat: 1 });
      this.newGame(st.settings.starter);
      return;
    }
    bye({ t: "error", why: "bad mode" });
  }
  closed() { this.broadcast(); }
  message(sock, meta, raw) {
    let d; try { d = JSON.parse(raw); } catch (e) { return; }
    if (!d || typeof d !== "object") return;
    if (d.t === "hb") return this.tx(sock, { t: "hb" });
    const st = this.st;
    if (d.t === "cancel" && st && st.phase === "lobby" && meta.seat === 0) { st.phase = "expired"; this.save(); return; } if (!st || !st.game || meta.seat == null) return;
    const g = st.game, seat = meta.seat;
    st.touched = this.now();
    if (d.t === "guess") return this.guess(seat, String(d.slot || ""), String(d.w || "").toLowerCase(), sock);
    if (d.t === "ready" && st.phase === "ready") { g.ready[seat] = true; if (g.ready[0] && g.ready[1] && !g.goAt) g.goAt = this.now() + 3000; this.save(); return this.broadcast(); }
    if (d.t === "keep" && st.phase === "won") { st.phase = "bonus"; g.msg = "Bonus round: the winner is locked, but words still count."; this.save(); return this.broadcast(); }
    if (d.t === "reveal" && (st.phase === "won" || st.phase === "bonus")) { this.finish(); return; }
    if (d.t === "again" && st.phase === "over") { this.newGame(g.starter ^ 1); return; }
    // between games either player can propose new settings; the other accepts or declines
    if (d.t === "propose" && st.phase === "over") { const n = parseSettings(d.s); st.proposal = { from: seat, s: { spell: n.spell, timer: n.timer, diff: n.diff, mode: n.mode } }; st.answer = null; this.save(); return this.broadcast(); }
    if (d.t === "answer" && st.proposal && st.proposal.from !== seat) { if (d.ok) Object.assign(st.settings, st.proposal.s); st.answer = { by: seat, ok: !!d.ok, s: st.proposal.s }; st.proposal = null; this.save(); return this.broadcast(); }
    if (d.t === "withdraw" && st.proposal && st.proposal.from === seat) { st.proposal = null; this.save(); return this.broadcast(); }
  }

  // ---------- the game ----------
  newGame(starter) {
    const st = this.st, s = st.settings;
    st.gid++; st.proposal = null; st.answer = null;
    st.game = { gid: st.gid, ans: makeGrid(s.spell), known: {}, kt: {}, tc: 0, solved: {}, turn: starter, starter,
      P: [0, 1].map(() => ({ pts: 0, bank: BANK, h: EMPTY() })), ready: [false, false], goAt: 0, deadline: 0, turnStart: 0,
      winner: null, flag: false, mv: 0, fresh: [], msg: `${st.seats[starter].name} to start.`,
      coop: s.mode === "coop", left: COOP_TURNS[s.diff] || 16, team: null };
    st.phase = s.timer === "0" ? "play" : "ready";
    if (st.phase === "play") this.startTurn();
    this.save(); this.broadcast();
  }
  timed() { return this.st.settings.timer !== "0"; }
  startTurn() {
    const g = this.st.game; g.turnStart = this.now();
    if (!this.timed() || this.st.phase !== "play") { g.deadline = 0; return; }
    g.deadline = this.now() + (this.st.settings.timer === "bank" ? g.P[g.turn].bank : +this.st.settings.timer) * 1000;
  }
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
    g.msg = `${name} guessed · ${news ? news + " new teal" + (news > 1 ? "s" : "") : "no new teals"}`;
    // every word this guess completed counts, including crossing words filled in by its teals
    const vis = this.seen(), done = IDS.filter(s => g.solved[s] === undefined && (s === slot && fb === "GGGGG" || SLOTS[s].every(([r, c]) => vis[r + "," + c])));
    for (const s of done) { g.solved[s] = seat; g.P[seat].pts++; }
    if (done.length) g.msg = done.length > 1 ? `${name} solved ${done.length} words at once!` : `${name} solved a word!`;
    if (g.coop) { // co-op: one shared pool of turns; clear the board before it runs out
      g.left--;
      if (IDS.every(s => g.solved[s] !== undefined)) { g.team = true; return this.finish(); }
      if (g.left <= 0) { g.team = false; return this.finish(); }
      g.turn ^= 1; this.startTurn(); this.save(); return this.broadcast();
    }
    if (IDS.every(s => g.solved[s] !== undefined)) { if (g.winner == null) g.winner = seat; return this.finish(); }
    if (g.winner == null && g.P[seat].pts >= WIN) { g.winner = seat; g.turn ^= 1; st.phase = "won"; g.deadline = 0; this.save(); return this.broadcast(); }
    g.turn ^= 1; this.startTurn(); this.save(); this.broadcast();
  }
  finish() { const st = this.st; st.phase = "over"; st.game.deadline = 0; this.save(); this.broadcast(); }
  timeout() {
    const st = this.st, g = st.game, name = st.seats[g.turn].name;
    if (st.settings.timer === "bank") { g.P[g.turn].bank = 0; g.flag = true; g.msg = `${name} ran out of time`; if (g.coop) g.team = false; else g.winner = g.turn ^ 1; return this.finish(); }
    g.msg = `${name} ran out of time`;
    if (g.coop && --g.left <= 0) { g.team = false; return this.finish(); } g.mv++; g.fresh = []; g.turn ^= 1; this.startTurn(); this.save(); this.broadcast();
  }

  // ---------- clocks (one alarm drives everything) ----------
  schedule() {
    const st = this.st; if (!st) return this.io.alarm(null);
    const g = st.game, now = this.now(); let t = null;
    if (st.phase === "lobby") t = st.exp;
    else if (st.phase === "ready" && g && g.goAt) t = Math.min(g.goAt, now + 1000);
    else if (st.phase === "play" && g && g.deadline) t = g.deadline;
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
    this.schedule();
  }

  // ---------- what each player sees ----------
  present() { const on = [false, false]; for (const { sock, meta } of this.io.list()) if (meta && meta.seat != null && (sock.readyState === undefined || sock.readyState === 1)) on[meta.seat] = true; return on; }
  view(seat) {
    const st = this.st, g = st.game, s = st.settings, now = this.now(), rel = v => (v == null ? null : v ^ seat);
    if (st.phase === "lobby" || st.phase === "expired" || !g)
      return { t: "lobby", code: st.code, phase: st.phase, exp: st.exp, left: Math.max(0, Math.ceil((st.exp - now) / 1000)), declined: st.declined, settings: s, host: st.seats[0].name };
    const vis = this.seen(), known = {}, ks = {}, kl = {};
    for (const k in vis) { known[k] = vis[k].ch; ks[k] = vis[k].st; if (vis[k].left != null) kl[k] = Math.round(vis[k].left); }
    const solved = {}; for (const k in g.solved) solved[k] = g.solved[k] ^ seat;
    const over = st.phase === "over", live = st.phase === "play" && g.deadline;
    const bankOf = i => (live && i === g.turn && s.timer === "bank" ? Math.max(0, Math.ceil((g.deadline - now) / 1000)) : g.P[i].bank);
    const me = seat, them = seat ^ 1, on = this.present();
    return {
      t: "view", gid: g.gid, code: st.code, spell: s.spell, timer: s.timer === "bank" ? 1 : +s.timer, bank: s.timer === "bank",
      memory: s.diff !== "normal", fade: s.diff === "insane", flag: g.flag, phase: st.phase,
      left: live ? Math.max(0, Math.ceil((g.deadline - now) / 1000)) : null,
      turn: rel(g.turn), known, ks, kl, solved, winner: rel(g.winner), ready: [g.ready[me], g.ready[them]],
      count: st.phase === "ready" && g.goAt ? Math.max(1, Math.ceil((g.goAt - now) / 1000)) : 0,
      settings: { spell: s.spell, timer: s.timer, diff: s.diff, mode: s.mode },
      coop: !!g.coop, turns: g.left, team: g.team,
      proposal: st.proposal ? { mine: st.proposal.from === seat, s: st.proposal.s } : null,
      answer: st.answer ? { mine: st.answer.by === seat, ok: st.answer.ok, s: st.answer.s } : null,
      msg: g.msg, mv: g.mv, fresh: g.fresh, ans: over ? g.ans : null, away: !on[them],
      P: [{ name: st.seats[me].name, pts: g.P[me].pts, h: g.P[me].h, bank: bankOf(me) },
          { name: st.seats[them] ? st.seats[them].name : "?", pts: g.P[them].pts, h: over || (g.coop && s.diff === "normal") ? g.P[them].h : null, bank: bankOf(them) }],
    };
  }
  tx(sock, m) { try { sock.send(JSON.stringify(m)); } catch (e) {} }
  broadcast() { if (!this.st) return; for (const { sock, meta } of this.io.list()) if (meta && meta.seat != null) this.tx(sock, this.view(meta.seat)); }
}
