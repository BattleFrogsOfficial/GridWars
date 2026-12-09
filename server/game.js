// Authoritative real-time duel. One Game per server.
//
// Phases: lobby -> intro -> duel -> gameover. During the duel both players draw and cast
// whenever they like; mana refills over time and is the only limit. Each cast becomes a train of
// pieces (see rules.js) and every piece is resolved on its own: blocked by the defender's shield,
// hit their hitbox, missed, or annihilated by an opposing piece in mid-air.

import {
  RULES as R, PIECE, clampToPlane, truncateStroke, drawingMana, buildPieces, arriveAfter,
  pieceZ, hitsShield, hitsHitbox,
} from '../public/shared/rules.js';

const INTRO_TIME = 3.5;
const TICK_MS = 1000 / 30;
const MAX_POINTS_PER_STROKE = 2000;
const MAX_STROKES = 200;

const round3 = (n) => Math.round(n * 1000) / 1000;

function cleanPoints(pts) {
  if (!Array.isArray(pts)) return [];
  return pts.slice(0, MAX_POINTS_PER_STROKE)
    .filter((p) => Array.isArray(p) && Number.isFinite(+p[0]) && Number.isFinite(+p[1]))
    .map(clampToPlane);
}

function newPlayer(id, name) {
  return { id, name, connected: true, ready: false, rematch: false, hp: R.HP_MAX, mana: R.MANA_MAX, shield: null, draft: [] };
}

export class Game {
  constructor(broadcast) {
    this.broadcast = broadcast;   // (msg) => void, sends to every client
    this.players = [null, null];
    this.spells = [];
    this.nextSpellId = 1;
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
    p.shield = null;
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
      case 'stroke': this.addStroke(p, msg.pts); break;
      case 'undo': if (this.phase === 'duel') p.draft.pop(); break;
      case 'clear': if (this.phase === 'duel') p.draft = []; break;
      case 'cast': this.cast(slot); break;
      case 'shield':
        p.shield = msg.off || this.phase !== 'duel' ? null : clampToPlane([msg.x, msg.y]).map(round3);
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
    this.spells = [];
    this.winner = -1;
    this.setPhase('lobby');
  }

  startMatch() {
    for (const p of this.players) Object.assign(p, { hp: R.HP_MAX, mana: R.MANA_MAX, shield: null, draft: [], ready: false, rematch: false });
    this.spells = [];
    this.winner = -1;
    this.setPhase('intro', INTRO_TIME, () => this.startDuel());
  }

  startDuel() {
    this.lastTick = Date.now();
    clearInterval(this.tickTimer);
    this.tickTimer = setInterval(() => this.tick(), TICK_MS);
    this.setPhase('duel');
  }

  endDuel(winner) {
    clearInterval(this.tickTimer);
    this.winner = winner;
    this.spells = [];
    for (const p of this.players) { p.draft = []; p.shield = null; }
    this.setPhase('gameover');
  }

  // ---------- drawing and casting ----------
  addStroke(p, pts) {
    if (this.phase !== 'duel' || p.draft.length >= MAX_STROKES) return;
    const budget = p.mana - drawingMana(p.draft);
    const st = truncateStroke(cleanPoints(pts), budget);
    if (st.length) p.draft.push(st);
  }

  cast(slot) {
    const p = this.players[slot];
    if (this.phase !== 'duel' || !p.draft.length) return;
    const mana = Math.min(p.mana, drawingMana(p.draft));
    const pieces = buildPieces(p.draft);
    p.mana -= mana;
    p.draft = [];
    if (!pieces.length) return;
    const spell = {
      id: this.nextSpellId++, caster: slot, castAt: Date.now(), mana: round3(mana),
      per: mana * R.DAMAGE_PER_MANA / pieces.length,       // each piece's share of the damage
      pieces, fate: new Array(pieces.length).fill(PIECE.FLYING), open: pieces.length,
    };
    this.spells.push(spell);
    this.broadcast({ t: 'spell', spell: this.publicSpell(spell) });
  }

  publicSpell(s) {
    return { id: s.id, caster: s.caster, castAt: s.castAt, mana: s.mana, pieces: s.pieces, fate: s.fate };
  }

  // ---------- the real-time loop ----------
  tick() {
    const now = Date.now(), prev = this.lastTick;
    const dt = (now - prev) / 1000;
    this.lastTick = now;
    const events = [];

    for (const p of this.players) p.mana = Math.min(R.MANA_MAX, p.mana + R.MANA_REGEN_PER_SEC * dt);

    this.collide(prev, now, events);

    // Pieces reaching the defender's shield plane.
    for (const sp of this.spells) {
      const def = this.players[sp.caster ^ 1];
      const t = (now - sp.castAt) / 1000;
      sp.pieces.forEach(([x, y, s], i) => {
        if (sp.fate[i] !== PIECE.FLYING || t < arriveAfter(s)) return;
        let fate = PIECE.MISSED;
        if (hitsShield(def.shield, x, y)) fate = PIECE.BLOCKED;
        else if (hitsHitbox(x, y)) { fate = PIECE.HIT; def.hp -= sp.per; }
        sp.fate[i] = fate;
        sp.open--;
        events.push([sp.id, i, fate]);
      });
    }
    this.spells = this.spells.filter((sp) => sp.open > 0);

    this.broadcast({
      t: 'tick', now,
      mana: this.players.map((p) => round3(p.mana)),
      hp: this.players.map((p) => round3(Math.max(0, p.hp))),
      shields: this.players.map((p) => p.shield),
      draft: this.players.map((p) => round3(drawingMana(p.draft))),
      ev: events,
    });

    const down = this.players.map((p) => p.hp <= 0.001);
    if (down[0] || down[1]) {
      // Both fell on the same tick: the one with more health left wins; equal is a draw.
      const winner = down[0] && down[1] ? (this.players[0].hp === this.players[1].hp ? -1 : this.players[0].hp > this.players[1].hp ? 0 : 1)
        : down[0] ? 1 : 0;
      this.endDuel(winner);
    }
  }

  // Opposing pieces that meet in mid-air burst and vanish: two pieces close across the lane
  // (x/y) whose z order flipped during this tick. Pieces still hanging in a fresh drawing count
  // too: a spell flying through a drawing collides with it.
  collide(prev, now, events) {
    const flying = [[], []];
    for (const sp of this.spells) {
      const t = now - sp.castAt, t0 = Math.max(0, prev - sp.castAt);
      sp.pieces.forEach(([x, y, s], i) => {
        if (sp.fate[i] !== PIECE.FLYING) return;
        flying[sp.caster].push({ sp, i, x, y, z: pieceZ(sp.caster, t, s), z0: pieceZ(sp.caster, t0, s) });
      });
    }
    if (!flying[0].length || !flying[1].length) return;
    const cell = R.COLLIDE_DIST;
    const key = (cx, cy) => cx * 100003 + cy;
    const grid = new Map();
    for (const b of flying[1]) {
      const k = key(Math.floor(b.x / cell), Math.floor(b.y / cell));
      if (!grid.has(k)) grid.set(k, []);
      grid.get(k).push(b);
    }
    // Slot 0 flies toward -Z and slot 1 toward +Z: they crossed if a was ahead of b and now is not.
    for (const a of flying[0]) {
      const cx = Math.floor(a.x / cell), cy = Math.floor(a.y / cell);
      let hit = null;
      for (let dx = -1; dx <= 1 && !hit; dx++) {
        for (let dy = -1; dy <= 1 && !hit; dy++) {
          for (const b of grid.get(key(cx + dx, cy + dy)) || []) {
            if (b.sp.fate[b.i] !== PIECE.FLYING || !(a.z0 > b.z0 && a.z <= b.z)) continue;
            if (Math.hypot(a.x - b.x, a.y - b.y) <= R.COLLIDE_DIST) { hit = b; break; }
          }
        }
      }
      if (!hit) continue;
      for (const q of [a, hit]) {
        q.sp.fate[q.i] = PIECE.COLLIDED;
        q.sp.open--;
        events.push([q.sp.id, q.i, PIECE.COLLIDED]);
      }
    }
  }

  // ---------- state ----------
  snapshot() {
    return {
      t: 'state',
      now: Date.now(),
      phase: this.phase,
      phaseStart: this.phaseStart,
      phaseEndsAt: this.phaseEndsAt,
      winner: this.winner,
      players: this.players.map((p) => p && {
        name: p.name, connected: p.connected, ready: p.ready, rematch: p.rematch,
        hp: round3(Math.max(0, p.hp)), mana: round3(p.mana), shield: p.shield, draft: round3(drawingMana(p.draft)),
      }),
      spells: this.spells.map((s) => this.publicSpell(s)),
    };
  }

  sendState() { this.broadcast(this.snapshot()); }
}
