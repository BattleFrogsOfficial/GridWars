// The camera director for one half of the duel screen (one player's view).
//
// Two shots only:
//   defence  over the player's shoulder, looking down the lane at the rival: what is coming at them.
//            Used whenever there's a threat: the rival is drawing, a rival spell is in the air,
//            or a spell has only just finished arriving.
//   own      the player's own wizard, face on, the light drifting across: the rest of the time,
//            including while they draw and throw their own spells.
// The two look in opposite directions, so the change is a straight cut rather than a flight, and
// each shot is held for a moment before it may cut back (no flicker on a stray stroke).
//
// Both stand at spots the world was rendered from (tools/blender/build_world.py VIEWS: slot0/1 and
// win0/1), so the pre-rendered backdrop fits.

import * as THREE from 'three';
import { mirrorFor, laneDir, playerZ } from '/shared/rules.js';

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);

const AFTER_ATTACK = 0.9;       // stay on defence this long after the last rival piece lands
const FORMING_DELAY = 0.25;     // ignore a stroke or two of the rival's before cutting to defence
const MIN_SHOT = 1.4;           // hold a shot at least this long before cutting back to the wizard

export class Director {
  constructor(slot) {
    this.s = slot;
    const m = mirrorFor(slot), z = playerZ(slot), f = laneDir(slot);
    // shot(u) → [position, look-at, fov]; u = seconds since the shot began
    this.shots = {
      defence: (u) => [V(m * 1.3, 3.9 + Math.sin(u * 0.4) * 0.05, z - f * 5), V(0, 1.25, z + f * 10), 58],
      own: (u) => [V(0, 2.6, z + f * 6), V(Math.sin(u * 0.25) * 0.9, 1.9, z), 48],
    };
    this.mode = '';
    this.shot = null;
    this.shotStart = 0;
    this.holdUntil = 0;
    this.formingSince = -1;
    this.pos = V(); this.look = V(); this.fov = 58;
  }

  cut(name, t) {
    this.mode = name;
    this.shot = this.shots[name];
    this.shotStart = t;
  }

  // ctx: { phase, forming (the rival is drawing), rivalSpells: [castAt…] in flight,
  //        ownSpells (count in flight), now (server ms) }
  update(t, ctx) {
    if (ctx.forming) { if (this.formingSince < 0) this.formingSince = t; } else this.formingSince = -1;
    const forming = this.formingSince >= 0 && t - this.formingSince > FORMING_DELAY;
    const threat = ctx.rivalSpells.length > 0 || forming;
    if (threat) this.holdUntil = t + AFTER_ATTACK;

    let want;
    if (ctx.phase !== 'duel') want = 'defence';                // the intro (and anything else): behind the player
    else if (threat || t < this.holdUntil) want = 'defence';
    else want = 'own';

    // cut to defence at once (the player must see it coming); back to the wizard only after a beat
    if (!this.shot || (want !== this.mode && (want === 'defence' || t - this.shotStart > MIN_SHOT))) this.cut(want, t);

    const [p, l, fov] = this.shot(t - this.shotStart);
    this.pos.copy(p);
    this.look.copy(l);
    this.fov = fov;
  }
}
