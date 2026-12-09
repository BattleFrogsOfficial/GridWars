// The camera director for one half of the duel screen (one player's view).
//
// Left alone it roams: slow, scenic shots with the wizards as the focus, from both sides of the
// lake. When the rival starts drawing a spell it flies over to watch them, pushing in as they
// cast; once the spell is launched it flies behind its own player, to see the spell coming at
// them, and stays there until every piece has struck, been blocked or flown past. Whenever more
// than one attack is under way it stays behind the player, so the player always sees what's
// coming.
//
// Every shot stands at (or just by) a spot the world was rendered from (tools/blender/
// build_world.py VIEWS), and between spots the camera flies, so the pre-rendered backdrop fits.

import * as THREE from 'three';
import { mirrorFor, laneDir, playerZ } from '/shared/rules.js';

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const ease = (u) => (u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2);
const sstep = (u) => { u = Math.min(1, Math.max(0, u)); return u * u * (3 - 2 * u); };

const ROAM_SHOT = 7.5;          // seconds per scenic shot
const CAST_LINGER = 0.6;        // after the rival casts, watch the drawing hang there this long
const AFTER_ATTACK = 0.9;       // stay behind the player this long after the last piece lands
const FORMING_DELAY = 0.25;     // ignore a stroke or two (avoids flicking over and back)

export class Director {
  constructor(slot) {
    this.s = slot;
    const m = mirrorFor(slot), z = playerZ(slot), f = laneDir(slot), zr = playerZ(slot ^ 1);
    const own = V(0, 1.85, z), rival = V(0, 1.85, zr);
    const pan = (a, b, u, dur) => a.clone().lerp(b, sstep(u / dur));
    // shot(u) → [position, look-at, fov]; u = seconds since the shot began
    this.shots = {
      // over the player's shoulder, looking down the lane at the rival
      behind: (u) => [V(m * 1.3, 3.9 + Math.sin(u * 0.4) * 0.05, z - f * 5), V(0, 1.25, z + f * 10), 58],
      // in front of the rival, low, pushing in slowly as they draw and cast
      rival: (u) => [V(m * 0.3, 2.6 - Math.min(u, 4) * 0.08, zr - f * (6 - Math.min(u * 0.35, 1.4))), V(0, 1.95, zr), 50 - Math.min(u, 4) * 1.5],
    };
    this.roam = [
      // the player's wizard, face on, the light drifting across
      (u) => [V(0, 2.6, z + f * 6), V(Math.sin(u * 0.25) * 0.9, 1.9, z), 48],
      // from the lakeside on the player's side: their wizard, a quick swing across, the rival
      // (a slow pan would spend most of the shot on the empty middle of the lake)
      (u) => [V(m * 11, 4.5, 0), pan(own, rival, u - 2.6, 2.3), 42],
      // high over the lake, looking down on the rival's tower, then round to the player's: the view
      // swings round by the player's side of the shore (a straight pan would pass straight down
      // at the empty middle of the lake, below what the world was rendered for)
      (u) => {
        const a = Math.PI * sstep((u - 2.4) / 2.8);
        return [V(0, 7, 0), V(m * Math.sin(a) * 9, 0.6, f * Math.cos(a) * 9), 58];
      },
      // from the far lakeside: the rival, then the player
      (u) => [V(-m * 11, 4.5, 0), pan(rival.clone().setX(0.3), own, u - 2.6, 2.3), 42],
      // the rival, face on
      (u) => [V(0, 2.6, zr - f * 6), V(Math.sin(u * 0.25 + 1) * 0.9, 1.9, zr), 48],
    ];
    this.roamIdx = slot * 2;            // the two halves start on different shots
    this.mode = '';
    this.shot = null;
    this.shotStart = 0;
    this.flight = null;
    this.holdUntil = 0;
    this.formingSince = -1;
    this.pos = V(); this.look = V(); this.fov = 58;
  }

  cut(name, shot, t, flyTime) {
    // a long way between scenic shots (across the lake): a straight cut looks better than a long
    // flight that spends its middle staring at open water
    if (name === 'roam' && this.shot && shot(0)[0].distanceTo(this.pos) > 10) flyTime = 0;
    if (this.shot && flyTime > 0) this.flight = { pos: this.pos.clone(), look: this.look.clone(), fov: this.fov, t0: t, dur: flyTime };
    else this.flight = null;
    this.mode = name;
    this.shot = shot;
    this.shotStart = t;
  }

  // ctx: { phase, forming (the rival is drawing), rivalSpells: [castAt…] in flight,
  //        ownSpells (count in flight), now (server ms) }
  update(t, ctx) {
    if (ctx.forming) { if (this.formingSince < 0) this.formingSince = t; } else this.formingSince = -1;
    const forming = this.formingSince >= 0 && t - this.formingSince > FORMING_DELAY;
    const incoming = ctx.rivalSpells.length;
    const justCast = ctx.rivalSpells.some((castAt) => ctx.now - castAt < CAST_LINGER * 1000);

    let want;
    if (ctx.phase !== 'duel') want = 'behind';
    else if (incoming || (ctx.ownSpells && forming)) {
      // one fresh rival spell and nothing else going on: linger on the cast before flying back
      want = this.mode === 'rival' && justCast && incoming === 1 && !ctx.ownSpells && !this.flight ? 'rival' : 'behind';
      this.holdUntil = t + AFTER_ATTACK;
    } else if (t < this.holdUntil || ctx.ownSpells) want = 'behind';
    else if (forming) want = 'rival';
    else want = 'roam';

    if (want === 'roam') {
      if (this.mode !== 'roam') this.cut('roam', this.roam[this.roamIdx % this.roam.length], t, 2.2);
      else if (t - this.shotStart > ROAM_SHOT) { this.roamIdx++; this.cut('roam', this.roam[this.roamIdx % this.roam.length], t, 2.4); }
    } else if (want !== this.mode) {
      this.cut(want, this.shots[want], t, !this.shot ? 0 : want === 'behind' ? 0.9 : 1.1);
    }

    const [p, l, fov] = this.shot(t - this.shotStart);
    if (this.flight) {
      const u = Math.min(1, (t - this.flight.t0) / this.flight.dur), e = ease(u);
      const lift = Math.sin(Math.PI * e) * Math.min(3, this.flight.pos.distanceTo(p) * 0.18);
      this.pos.copy(this.flight.pos).lerp(p, e).y += lift;
      this.look.copy(this.flight.look).lerp(l, e);
      this.fov = this.flight.fov + (fov - this.flight.fov) * e;
      if (u >= 1) this.flight = null;
    } else {
      this.pos.copy(p);
      this.look.copy(l);
      this.fov = fov;
    }
  }
}
