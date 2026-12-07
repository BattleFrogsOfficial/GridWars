// Shared rules: imported by the server (authoritative), the phones (live ink meter, drawing)
// and the TV (rendering). All tuning lives here.
//
// Coordinates: the "arena plane" is a vertical slice across the duel lane, in world units
// (metres-ish). x runs across the lane (world X), y is height above the pedestal top (world Y).
// A spell is drawn on that plane in front of the caster, then flies straight down the lane,
// so where you draw it is exactly where it arrives.

export const RULES = {
  // Arena plane (what the phone canvas shows). Square so a portrait phone can use full width.
  PLANE_W: 4.4,
  PLANE_H: 4.4,
  PLANE_Y0: -0.4,            // bottom edge of the canvas, slightly below the pedestal top

  // Ink / health. HP is 60% of the ink total.
  INK_MAX: 100,
  HP_MAX: 60,
  INK_PER_UNIT: 3.5,         // ink spent per world unit of stroke (100 ink ≈ 28 units of line)
  INK_PER_DOT: 0.5,          // minimum cost of a single tap
  REGEN_FRACTION: 0.75,      // at the start of your turn, ink left grows by 75%...
  REGEN_MIN: 20,             // ...or by at least 20 (20% of the total)
  INK_CAP: 100,              // ink never refills past the full tank

  // Brushes
  SPELL_RADIUS: 0.09,
  SHIELD_RADIUS: 0.18,
  SAMPLE_SPACING: 0.06,      // spells are resampled to points this far apart for hit tests
  DAMAGE_PER_INK: 1.0,       // 1 ink landing = 1 HP lost, so a full tank that lands fully is a KO

  // Timing (seconds)
  ATTACK_TIME: 30,
  DEFENSE_TIME: 2.0,         // spell flight time = time to shield and dodge
  SUMMON_MIN: 2.2,
  SUMMON_MAX: 5.0,
  SUMMON_HOLD: 0.9,          // dramatic pause after the drawing finishes, before launch
  IMPACT_PAUSE: 3.0,

  // Power-ups. Cooldowns count turns (one turn = one spell cast, by either player).
  // 0 = usable every time. Every power-up starts the match ready.
  POWERS: {
    ultra:   { cooldown: 9, side: 'defense' },  // shield over the whole lane, blocks everything, no ink
    freeze:  { cooldown: 6, side: 'defense' },  // stops the incoming spell for FREEZE_TIME seconds
    instant: { cooldown: 0, side: 'offense' },  // rival gets INSTANT_FACTOR of the usual reaction time
    mirror:  { cooldown: 0, side: 'offense' },  // spell is copied mirrored across the centre line, free
  },
  FREEZE_TIME: 6,
  INSTANT_FACTOR: 0.75,

  // Movement on the pedestal
  MOVE_SPEED: 1.8,
  X_LIMIT: 1.7,

  // Lane layout (TV)
  PLAYER_Z: 9,               // slot 0 stands at +Z, slot 1 at -Z
  SPELL_SPAWN_OFFSET: 2.2,   // spell appears this far in front of its caster
};

// Slot 0 faces -Z, its right hand is +X. Slot 1 faces +Z, its right hand is -X.
export const mirrorFor = (slot) => (slot === 0 ? 1 : -1);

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

export function strokeInk(pts) {
  if (!pts.length) return 0;
  return Math.max(RULES.INK_PER_DOT, strokeLength(pts) * RULES.INK_PER_UNIT);
}

export function drawingInk(strokes) {
  return strokes.reduce((s, st) => s + strokeInk(st), 0);
}

export function clampToPlane(p) {
  const R = RULES;
  return [
    Math.max(-R.PLANE_W / 2, Math.min(R.PLANE_W / 2, +p[0] || 0)),
    Math.max(R.PLANE_Y0, Math.min(R.PLANE_Y0 + R.PLANE_H, +p[1] || 0)),
  ];
}

// Cut a stroke so it costs at most `budget` ink. Returns [] if not even a dot is affordable.
export function truncateStroke(pts, budget) {
  if (!pts.length || budget < RULES.INK_PER_DOT) return [];
  const maxLen = budget / RULES.INK_PER_UNIT;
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

// Evenly spaced sample points along a stroke; each carries an equal share of the stroke's ink.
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

// --- Target silhouette: robe (trapezoid) + head (circle) + hat (triangle), standing at x=px.
export const BODY = {
  robeTop: 1.45, robeHalfBottom: 0.42, robeHalfTop: 0.24,
  headY: 1.72, headR: 0.27,
  hatBase: 1.86, hatTip: 2.5, hatHalf: 0.34,
};

export function hitsBody(px, x, y, r = 0) {
  const B = BODY;
  const dx = x - px;
  if (y >= -r && y <= B.robeTop + r) {
    const t = Math.min(1, Math.max(0, y / B.robeTop));
    const half = B.robeHalfBottom + (B.robeHalfTop - B.robeHalfBottom) * t;
    if (Math.abs(dx) <= half + r) return true;
  }
  if (Math.hypot(dx, y - B.headY) <= B.headR + r) return true;
  if (y >= B.hatBase - r && y <= B.hatTip + r) {
    const t = Math.min(1, Math.max(0, (y - B.hatBase) / (B.hatTip - B.hatBase)));
    if (Math.abs(dx) <= B.hatHalf * (1 - t) + r) return true;
  }
  return false;
}

function distToSegment(x, y, a, b) {
  const vx = b[0] - a[0], vy = b[1] - a[1];
  const l2 = vx * vx + vy * vy;
  let t = l2 ? ((x - a[0]) * vx + (y - a[1]) * vy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(x - (a[0] + vx * t), y - (a[1] + vy * t));
}

export function hitsShield(shields, x, y) {
  const reach = RULES.SPELL_RADIUS + RULES.SHIELD_RADIUS;
  for (const st of shields) {
    if (st.length === 1) { if (Math.hypot(x - st[0][0], y - st[0][1]) <= reach) return true; continue; }
    for (let i = 1; i < st.length; i++) if (distToSegment(x, y, st[i - 1], st[i]) <= reach) return true;
  }
  return false;
}

// Resolve a spell against a defender. spell = array of resampled strokes (each with an `ink`
// total, and optionally `mask`: 0 for samples that deal no damage, such as the part of a mirrored
// copy that lands on the original). Returns per-sample status codes: 0 = missed, 1 = blocked, 2 = hit.
export function resolveImpact(spell, shields, defenderX, ultra = false) {
  let hitInk = 0, blockedInk = 0;
  const status = spell.map((st) => {
    const base = st.ink / st.samples.length;
    return st.samples.map(([x, y], i) => {
      const per = st.mask && !st.mask[i] ? 0 : base;
      if (ultra || hitsShield(shields, x, y)) { blockedInk += per; return 1; }
      if (hitsBody(defenderX, x, y, RULES.SPELL_RADIUS)) { hitInk += per; return 2; }
      return 0;
    });
  });
  return { status, hitInk, blockedInk, damage: hitInk * RULES.DAMAGE_PER_INK };
}

// Mirror Spell: copies of the strokes reflected across the lane's centre line (x -> -x).
// Copy samples that land on the original drawing are masked so they never count twice.
export function mirrorStrokes(strokes) {
  const orig = strokes.flatMap((st) => st.samples);
  const near = RULES.SAMPLE_SPACING;
  return strokes.map((st, i) => {
    const samples = st.samples.map(([x, y]) => [-x, y]);
    const mask = samples.map(([x, y]) => (orig.some(([ox, oy]) => Math.abs(ox - x) < near && Math.abs(oy - y) < near) ? 0 : 1));
    return { ...st, samples, mask, mirrorOf: i };
  });
}

// 0..1 progress of a spell in flight, holding still while time is frozen.
export function flightProgress(now, s) {
  if (!s.launchAt || !s.flightMs) return 0;
  let elapsed = now - s.launchAt;
  if (s.freezeStart) elapsed -= Math.max(0, Math.min(now, s.freezeEnd) - s.freezeStart);
  return Math.max(0, elapsed / s.flightMs);
}
export const isFrozen = (now, s) => !!s.freezeStart && now >= s.freezeStart && now < s.freezeEnd;

export function regenInk(ink) {
  const R = RULES;
  return Math.min(R.INK_CAP, ink + Math.max(ink * R.REGEN_FRACTION, R.REGEN_MIN));
}

export const PLAYER_COLORS = [
  { name: 'Crimson', css: '#ff4d6d', hex: 0xff4d6d, glow: '#ff8fa3' },
  { name: 'Azure', css: '#4dc9ff', hex: 0x4dc9ff, glow: '#9be3ff' },
];
