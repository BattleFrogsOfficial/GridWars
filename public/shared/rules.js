// Shared rules: imported by the server (authoritative), the phones (live mana meter, drawing)
// and the TV (rendering). All tuning lives here.
//
// Coordinates: the "arena plane" is a vertical slice across the duel lane, in world units
// (metres-ish). x runs across the lane (world X), y is height above the pedestal top (world Y).
// A spell is drawn on that plane in front of the caster, then flies straight down the lane as a
// train of pieces, so where you draw a piece is where it arrives.

export const RULES = {
  // Arena plane (what the phone canvas shows). Square so a portrait phone can use full width.
  PLANE_W: 4.4,
  PLANE_H: 4.4,
  PLANE_Y0: -0.4,            // bottom edge of the canvas, slightly below the pedestal top

  // Mana / health
  MANA_MAX: 100,              // full tank
  MANA_REGEN_PER_SEC: 6,      // mana refills steadily over time (empty to full in about 17 s)
  HP_MAX: 60,
  MANA_PER_UNIT: 3.5,         // mana spent per world unit of stroke (100 mana ≈ 28 units of line)
  MANA_PER_DOT: 0.5,          // minimum cost of a single dot
  DAMAGE_PER_MANA: 1.0,       // a spell's damage = its mana; each piece carries an equal share

  // Spells
  SPELL_RADIUS: 0.09,
  SAMPLE_SPACING: 0.06,      // a spell is cut into pieces this far apart along the drawing
  SPELL_SPEED: 9,            // world units per second down the lane
  CAST_HOLD: 0.7,            // the drawing hangs in front of the caster this long before launching
  SPELL_SPAWN_OFFSET: 2.2,   // the drawing appears this far in front of its caster
  COLLIDE_DIST: 0.2,         // opposing pieces closer than this (across the lane) annihilate

  // Defence. The shield is a small disc the player holds in front of their wizard; it is free.
  SHIELD_RADIUS: 0.45,
  SHIELD_OFFSET: 0.75,       // shield plane distance in front of the defender
  // Hitbox: a box around the wizard (who stands at x = 0). Much bigger than the wizard model,
  // so the shield is the only defence.
  HITBOX: { halfW: 1.0, bottom: -0.2, top: 2.7 },

  // Lane layout
  PLAYER_Z: 9,               // slot 0 stands at +Z, slot 1 at -Z
};

// Slot 0 faces -Z, its right hand is +X. Slot 1 faces +Z, its right hand is -X.
export const mirrorFor = (slot) => (slot === 0 ? 1 : -1);
export const laneDir = (slot) => (slot === 0 ? -1 : 1);            // +/-Z direction toward the rival
export const playerZ = (slot) => (slot === 0 ? RULES.PLAYER_Z : -RULES.PLAYER_Z);
export const spawnZ = (caster) => playerZ(caster) + laneDir(caster) * RULES.SPELL_SPAWN_OFFSET;
export const shieldZ = (defender) => playerZ(defender) + laneDir(defender) * RULES.SHIELD_OFFSET;
// Distance a piece travels from the caster's drawing to the defender's shield plane.
export const LANE_TRAVEL = Math.abs(spawnZ(0) - shieldZ(1));

// Canvas (u,v in 0..1, v down) <-> plane (x,y) for a given player's point of view.
export function canvasToPlane(slot, u, v) {
  const R = RULES;
  return [mirrorFor(slot) * (u - 0.5) * R.PLANE_W, R.PLANE_Y0 + (1 - v) * R.PLANE_H];
}
export function planeToCanvas(slot, x, y) {
  const R = RULES;
  return [mirrorFor(slot) * x / R.PLANE_W + 0.5, 1 - (y - R.PLANE_Y0) / R.PLANE_H];
}

export function strokeLength(pts) {
  let len = 0;
  for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  return len;
}

export function strokeMana(pts) {
  if (!pts.length) return 0;
  return Math.max(RULES.MANA_PER_DOT, strokeLength(pts) * RULES.MANA_PER_UNIT);
}

export function drawingMana(strokes) {
  return strokes.reduce((s, st) => s + strokeMana(st), 0);
}

export function clampToPlane(p) {
  const R = RULES;
  return [
    Math.max(-R.PLANE_W / 2, Math.min(R.PLANE_W / 2, +p[0] || 0)),
    Math.max(R.PLANE_Y0, Math.min(R.PLANE_Y0 + R.PLANE_H, +p[1] || 0)),
  ];
}

// Cut a stroke so it costs at most `budget` mana. Returns [] if not even a dot is affordable.
export function truncateStroke(pts, budget) {
  if (!pts.length || budget < RULES.MANA_PER_DOT) return [];
  const maxLen = budget / RULES.MANA_PER_UNIT;
  const out = [pts[0]];
  let len = 0;
  for (let i = 1; i < pts.length; i++) {
    const seg = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    if (len + seg <= maxLen) { out.push(pts[i]); len += seg; continue; }
    const t = (maxLen - len) / seg;
    if (t > 0) out.push([pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * t, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t]);
    break;
  }
  return out;
}

// Evenly spaced sample points along a stroke.
export function resample(pts, spacing = RULES.SAMPLE_SPACING) {
  if (!pts.length) return [];
  if (pts.length === 1) return [[pts[0][0], pts[0][1]]];
  const out = [[pts[0][0], pts[0][1]]];
  let carry = 0;
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = pts[i - 1], [bx, by] = pts[i];
    const seg = Math.hypot(bx - ax, by - ay);
    let d = spacing - carry;
    while (d <= seg) {
      const t = d / seg;
      out.push([ax + (bx - ax) * t, ay + (by - ay) * t]);
      d += spacing;
    }
    carry = seg - (d - spacing);
  }
  const last = pts[pts.length - 1];
  const tail = out[out.length - 1];
  if (Math.hypot(last[0] - tail[0], last[1] - tail[1]) > spacing * 0.35) out.push([last[0], last[1]]);
  return out;
}

// --- Roller-coaster spells ------------------------------------------------------------------
// A cast drawing becomes a train of pieces in drawing order. Piece i sits `s` units along the
// drawing (strokes laid end to end). The whole drawing appears at once; after CAST_HOLD the
// train departs: piece i leaves at launchAt + s / SPELL_SPEED, so each piece follows the one
// drawn before it down the same track, keeping its own x/y offset.

// Build the pieces of a spell from its (already mana-checked) strokes.
export function buildPieces(strokes) {
  const pieces = [];
  let s = 0;
  for (const pts of strokes) {
    const samples = resample(pts);
    samples.forEach(([x, y], i) => {
      if (i > 0) s += Math.hypot(x - samples[i - 1][0], y - samples[i - 1][1]);
      pieces.push([round3(x), round3(y), round3(s)]);
    });
    s += RULES.SAMPLE_SPACING;          // small gap where one stroke ends and the next begins
  }
  return pieces;
}

// Seconds after cast that piece (with track offset s) leaves the drawing / reaches the shield plane.
export const departAfter = (s) => RULES.CAST_HOLD + s / RULES.SPELL_SPEED;
export const arriveAfter = (s) => departAfter(s) + LANE_TRAVEL / RULES.SPELL_SPEED;

// Distance travelled down the lane at time t (ms since cast); 0 while still in the drawing.
export function pieceTravel(tMs, s) {
  return Math.max(0, tMs / 1000 - departAfter(s)) * RULES.SPELL_SPEED;
}
// World z of a piece.
export const pieceZ = (caster, tMs, s) => spawnZ(caster) + laneDir(caster) * pieceTravel(tMs, s);

// Piece fates
export const PIECE = { FLYING: 0, BLOCKED: 1, HIT: 2, MISSED: 3, COLLIDED: 4 };

export function hitsShield(shield, x, y) {
  return !!shield && Math.hypot(x - shield[0], y - shield[1]) <= RULES.SHIELD_RADIUS + RULES.SPELL_RADIUS;
}

export function hitsHitbox(x, y) {
  const H = RULES.HITBOX, r = RULES.SPELL_RADIUS;
  return Math.abs(x) <= H.halfW + r && y >= H.bottom - r && y <= H.top + r;
}

const round3 = (n) => Math.round(n * 1000) / 1000;

// Proportions of the drawn sorcerer (visual only; the hitbox above is what gets hit).
export const BODY = {
  robeTop: 1.45, robeHalfBottom: 0.42, robeHalfTop: 0.24,
  headY: 1.72, headR: 0.27,
  hatBase: 1.86, hatTip: 2.5, hatHalf: 0.34,
};

export const PLAYER_COLORS = [
  { name: 'Crimson', css: '#ff4d6d', hex: 0xff4d6d, glow: '#ff8fa3' },
  { name: 'Azure', css: '#4dc9ff', hex: 0x4dc9ff, glow: '#9be3ff' },
];
