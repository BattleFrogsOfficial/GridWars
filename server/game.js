// Authoritative duel state machine. One Game per server.
//
// Phases: lobby -> intro -> attack -> summon -> flight -> impact -> (attack ... | gameover)

import {
  RULES as R, clampToPlane, truncateStroke, strokeInk, strokeLength, drawingInk,
  resample, resolveImpact, regenInk, mirrorStrokes,
} from '../public/shared/rules.js';

const INTRO_TIME = 3.5;
const FIZZLE_PAUSE = 2.0;
const TICK_MS = 1000 / 30;
const MAX_POINTS_PER_STROKE = 2000;
const MAX_STROKES = 400;

const round3 = (n) => Math.round(n * 1000) / 1000;
const POWER_NAMES = Object.keys(R.POWERS);
const freshPowers = () => Object.fromEntries(POWER_NAMES.map((k) => [k, 0]));   // turn number when ready again

function cleanPoints(pts) {
  if (!Array.isArray(pts)) return [];
  return pts.slice(0, MAX_POINTS_PER_STROKE)
    .filter((p) => Array.isArray(p) && Number.isFinite(+p[0]) && Number.isFinite(+p[1]))
    .map(clampToPlane);
}

function newPlayer(id, name) {
  return { id, name, connected: true, ready: false, rematch: false, hp: R.HP_MAX, ink: R.INK_MAX, x: 0, moveDir: 0, readyAt: freshPowers() };
}

export class Game {
  constructor(broadcast) {
    this.broadcast = broadcast;   // (msg) => void, sends to every client
    this.players = [null, null];
    this.firstAttacker = 0;
    this.toLobby();
  }

  // ---------- connections ----------
  join(id, name) {
    name = String(name || '').trim().slice(0, 16);
    let slot = this.players.findIndex((p) => p && p.id === id);
    if (slot === -1) slot = this.players.findIndex((p) => !p);
    if (slot === -1) return -1;
    const p = this.players[slot];
    if (p) { p.connected = true; if (name) p.name = name; }
    else this.players[slot] = newPlayer(id, name || `Sorcerer ${slot + 1}`);
    this.sendState();
    return slot;
  }

  leave(slot) {
    const p = this.players[slot];
    if (!p) return;
    p.connected = false;
    p.moveDir = 0;
    if (this.phase === 'lobby') this.players[slot] = null;
    // Everyone left mid-duel: free the arena so new wands can join.
    if (this.phase !== 'lobby' && !this.players.some((q) => q && q.connected)) { this.resetToLobby(); return; }
    this.sendState();
  }

  // ---------- messages from a phone ----------
  handle(slot, msg) {
    const p = this.players[slot];
    if (!p) return;
    switch (msg.t) {
      case 'name':
        p.name = String(msg.name || '').trim().slice(0, 16) || p.name;
        this.sendState();
        break;
      case 'ready':
        if (this.phase !== 'lobby') break;
        p.ready = !!msg.ready;
        this.sendState();
        if (this.players.every((q) => q && q.ready && q.connected)) this.startMatch();
        break;
      case 'rematch':
        if (this.phase !== 'gameover') break;
        p.rematch = true;
        this.sendState();
        if (this.players.every((q) => q && q.rematch)) this.startMatch();
        break;
      case 'stroke': this.addAttackStroke(slot, msg.pts); break;
      case 'undo':
        if (this.phase === 'attack' && slot === this.attacker) { this.draft.pop(); this.sendDraft(); }
        break;
      case 'clear':
        if (this.phase === 'attack' && slot === this.attacker) { this.draft = []; this.sendDraft(); }
        break;
      case 'submit':
        if (this.phase === 'attack' && slot === this.attacker) {
          this.finalizeAttack({ instant: !!msg.instant && this.powerReady(slot, 'instant'), mirror: !!msg.mirror && this.powerReady(slot, 'mirror') });
        }
        break;
      case 'power': this.usePower(slot, String(msg.kind)); break;
      case 'shield': this.addShieldPoints(slot, msg.id | 0, msg.pts); break;
      case 'move':
        if (this.phase === 'flight' && slot === this.defender) p.moveDir = Math.sign(+msg.dir || 0);
        break;
    }
  }

  // TV / host controls
  resetToLobby() {
    for (const p of this.players) if (p) { p.ready = false; p.rematch = false; }
    this.players = this.players.map((p) => (p && p.connected ? p : null));
    this.toLobby();
  }

  // ---------- phases ----------
  setPhase(phase, seconds, next) {
    clearTimeout(this.timer);
    this.phase = phase;
    this.phaseStart = Date.now();
    this.phaseEndsAt = seconds ? this.phaseStart + seconds * 1000 : 0;
    if (seconds && next) this.timer = setTimeout(next, seconds * 1000);
    this.sendState();
  }

  toLobby() {
    clearInterval(this.tickTimer);
    this.attacker = 0;
    this.turn = 0;
    this.draft = [];
    this.spell = null;
    this.shields = [];
    this.result = null;
    this.winner = -1;
    this.setPhase('lobby');
  }

  startMatch() {
    for (const p of this.players) Object.assign(p, { hp: R.HP_MAX, ink: R.INK_MAX, x: 0, moveDir: 0, ready: false, rematch: false, readyAt: freshPowers() });
    this.attacker = this.firstAttacker;
    this.firstAttacker ^= 1;
    this.turn = 0;
    this.winner = -1;
    this.result = null;
    this.spell = null;
    this.shields = [];
    this.setPhase('intro', INTRO_TIME, () => this.startAttack());
  }

  get defender() { return this.attacker ^ 1; }

  startAttack() {
    const p = this.players[this.attacker];
    this.regen = 0;
    if (this.turn >= 2) {   // everyone opens with a full tank; regen from your second turn on
      const before = p.ink;
      p.ink = regenInk(p.ink);
      this.regen = p.ink - before;
    }
    this.turn++;
    this.ultra = false;
    this.freezeStart = this.freezeEnd = 0;
    this.draft = [];
    this.spell = null;
    this.shields = [];
    this.result = null;
    this.setPhase('attack', R.ATTACK_TIME, () => this.finalizeAttack());
  }

  draftInk() { return drawingInk(this.draft); }

  addAttackStroke(slot, pts) {
    if (this.phase !== 'attack' || slot !== this.attacker || this.draft.length >= MAX_STROKES) return;
    const budget = this.players[slot].ink - this.draftInk();
    const st = truncateStroke(cleanPoints(pts), budget);
    if (st.length) this.draft.push(st);
    this.sendDraft();
  }

  sendDraft() {
    this.broadcast({ t: 'draft', slot: this.attacker, strokes: this.draft.length, ink: round3(this.draftInk()) });
  }

  // ---------- power-ups ----------
  powerReady(slot, kind) {
    const p = this.players[slot];
    return !!(p && R.POWERS[kind] && this.turn >= p.readyAt[kind]);
  }

  spendPower(slot, kind) {
    const cd = R.POWERS[kind].cooldown;
    if (cd > 0) this.players[slot].readyAt[kind] = this.turn + cd;
  }

  // Defensive power-ups, used by the defender while the spell is in flight.
  usePower(slot, kind) {
    if (this.phase !== 'flight' || slot !== this.defender || R.POWERS[kind]?.side !== 'defense') return;
    if (!this.powerReady(slot, kind)) return;
    if (kind === 'ultra') {
      if (this.ultra) return;
      this.ultra = true;
    } else if (kind === 'freeze') {
      if (this.freezeStart) return;
      const now = Date.now(), ms = R.FREEZE_TIME * 1000;
      this.freezeStart = now;
      this.freezeEnd = now + ms;
      this.impactAt += ms;
      this.phaseEndsAt += ms;
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.impact(), this.impactAt - now);
    }
    this.spendPower(slot, kind);
    this.sendState();
  }

  finalizeAttack(powers = {}) {
    if (this.phase !== 'attack') return;
    const p = this.players[this.attacker];
    const strokes = this.draft.map((pts) => ({
      ink: strokeInk(pts),
      len: strokeLength(pts),
      samples: resample(pts).map(([x, y]) => [round3(x), round3(y)]),
    }));
    const spent = strokes.reduce((s, st) => s + st.ink, 0);
    p.ink = Math.max(0, p.ink - spent);
    this.draft = [];
    if (!strokes.length) {
      this.result = { fizzle: true, damage: 0 };
      this.setPhase('impact', FIZZLE_PAUSE, () => this.nextTurn());
      return;
    }
    const totalLen = strokes.reduce((s, st) => s + st.len, 0);
    this.summonTime = Math.min(R.SUMMON_MAX, Math.max(R.SUMMON_MIN, R.SUMMON_MIN + totalLen * 0.09));
    if (powers.instant) this.spendPower(this.attacker, 'instant');
    if (powers.mirror) { this.spendPower(this.attacker, 'mirror'); strokes.push(...mirrorStrokes(strokes)); }
    this.spell = { caster: this.attacker, ink: spent, strokes, instant: !!powers.instant, mirror: !!powers.mirror };
    this.setPhase('summon', this.summonTime + R.SUMMON_HOLD, () => this.launch());
  }

  launch() {
    this.shields = [];
    this.shieldInk = 0;
    this.ultra = false;
    this.freezeStart = this.freezeEnd = 0;
    for (const p of this.players) p.moveDir = 0;
    this.flightMs = R.DEFENSE_TIME * 1000 * (this.spell.instant ? R.INSTANT_FACTOR : 1);
    this.launchAt = Date.now();
    this.impactAt = this.launchAt + this.flightMs;
    let last = Date.now(), lastSent = 0;
    clearInterval(this.tickTimer);
    this.tickTimer = setInterval(() => {
      const now = Date.now(), dt = (now - last) / 1000;
      last = now;
      const d = this.players[this.defender];
      if (d.moveDir) d.x = Math.max(-R.X_LIMIT, Math.min(R.X_LIMIT, d.x + d.moveDir * R.MOVE_SPEED * dt));
      if (now - lastSent > 45) { lastSent = now; this.broadcast({ t: 'pos', x: this.players.map((q) => round3(q.x)) }); }
    }, TICK_MS);
    this.setPhase('flight', this.flightMs / 1000, () => this.impact());
  }

  addShieldPoints(slot, id, pts) {
    if (this.phase !== 'flight' || slot !== this.defender) return;
    const p = this.players[slot];
    if (id < 0 || id > this.shields.length || this.shields.length >= MAX_STROKES) return;
    if (id === this.shields.length) this.shields.push([]);
    const st = this.shields[id];
    let added = cleanPoints(pts);
    if (!added.length) return;
    // Cost of the extension (joined to the stroke's previous end point).
    const joined = st.length ? [st[st.length - 1], ...added] : added;
    const cost = st.length ? strokeLength(joined) * R.INK_PER_UNIT : strokeInk(added);
    if (cost > p.ink) {
      const cut = truncateStroke(joined, p.ink);
      added = st.length ? cut.slice(1) : cut;
      p.ink = 0;
    } else p.ink -= cost;
    st.push(...added);
    this.broadcast({ t: 'shields', strokes: this.shields, ink: this.players.map((q) => round3(q.ink)) });
  }

  impact() {
    if (this.phase !== 'flight') return;
    clearInterval(this.tickTimer);
    const d = this.players[this.defender];
    d.moveDir = 0;
    const res = resolveImpact(this.spell.strokes, this.shields, d.x, this.ultra);
    const damage = Math.min(d.hp, res.damage);
    d.hp = Math.max(0, d.hp - res.damage);
    if (d.hp < 0.5) d.hp = 0;
    this.result = { damage: round3(res.damage), hitInk: round3(res.hitInk), blockedInk: round3(res.blockedInk), status: res.status, defenderX: d.x, applied: round3(damage), ultra: !!this.ultra };
    this.setPhase('impact', R.IMPACT_PAUSE, () => this.nextTurn());
  }

  nextTurn() {
    const d = this.players[this.defender];
    if (d.hp <= 0) {
      this.winner = this.attacker;
      this.setPhase('gameover');
      return;
    }
    this.attacker = this.defender;
    this.startAttack();
  }

  // ---------- state ----------
  snapshot() {
    return {
      t: 'state',
      now: Date.now(),
      phase: this.phase,
      phaseStart: this.phaseStart,
      phaseEndsAt: this.phaseEndsAt,
      attacker: this.attacker,
      turn: this.turn,
      regen: round3(this.regen || 0),
      winner: this.winner,
      players: this.players.map((p) => p && {
        name: p.name, connected: p.connected, ready: p.ready, rematch: p.rematch,
        hp: round3(p.hp), ink: round3(p.ink), x: round3(p.x),
        // turns until each power-up is ready (0 = ready now)
        powers: Object.fromEntries(POWER_NAMES.map((k) => [k, Math.max(0, p.readyAt[k] - this.turn)])),
      }),
      spell: this.spell,
      summonTime: this.summonTime,
      launchAt: this.launchAt,
      impactAt: this.impactAt,
      flightMs: this.flightMs,
      freezeStart: this.freezeStart || 0,
      freezeEnd: this.freezeEnd || 0,
      ultra: !!this.ultra,
      shields: this.shields,
      result: this.result,
    };
  }

  sendState() { this.broadcast(this.snapshot()); }
}
