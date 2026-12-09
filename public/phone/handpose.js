// Pure helpers for hand tracking: pose classification, smoothing and coordinate mapping.
// Kept free of browser APIs so they can be tested on still images and in Node.

// MediaPipe hand landmark indices.
export const LM = {
  WRIST: 0, THUMB_MCP: 2, THUMB_IP: 3, THUMB_TIP: 4,
  INDEX_MCP: 5, INDEX_PIP: 6, INDEX_TIP: 8,
  MIDDLE_MCP: 9, MIDDLE_PIP: 10, MIDDLE_TIP: 12,
  RING_MCP: 13, RING_PIP: 14, RING_TIP: 16,
  PINKY_MCP: 17, PINKY_PIP: 18, PINKY_TIP: 20,
};

const d = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, (a.z || 0) - (b.z || 0));

// A finger is extended when its tip is clearly farther from the wrist than its middle joint.
// Uses world landmarks (metres, centred on the hand), so it does not depend on image size.
function fingerExtended(lm, pip, tip) {
  return d(lm[LM.WRIST], lm[tip]) > d(lm[LM.WRIST], lm[pip]) * 1.25;
}
function fingerCurled(lm, pip, tip) {
  return d(lm[LM.WRIST], lm[tip]) < d(lm[LM.WRIST], lm[pip]) * 1.1;
}
// The thumb is extended when its tip is far from the base of the little finger and from the
// index knuckle (i.e. it sticks out sideways instead of lying across the palm).
function thumbExtended(lm) {
  const palm = d(lm[LM.INDEX_MCP], lm[LM.PINKY_MCP]);
  return d(lm[LM.THUMB_TIP], lm[LM.PINKY_MCP]) > palm * 1.35 && d(lm[LM.THUMB_TIP], lm[LM.INDEX_MCP]) > palm * 0.6;
}

// 'point': index extended, middle/ring/little curled (thumb ignored).
// 'open':  all five extended.
// 'other': anything else.
export function classifyPose(lm) {
  const index = fingerExtended(lm, LM.INDEX_PIP, LM.INDEX_TIP);
  const middle = fingerExtended(lm, LM.MIDDLE_PIP, LM.MIDDLE_TIP);
  const ring = fingerExtended(lm, LM.RING_PIP, LM.RING_TIP);
  const pinky = fingerExtended(lm, LM.PINKY_PIP, LM.PINKY_TIP);
  if (index && middle && ring && pinky && thumbExtended(lm)) return 'open';
  if (index && fingerCurled(lm, LM.MIDDLE_PIP, LM.MIDDLE_TIP) && fingerCurled(lm, LM.RING_PIP, LM.RING_TIP) && fingerCurled(lm, LM.PINKY_PIP, LM.PINKY_TIP)) return 'point';
  return 'other';
}

// Which real hand a MediaPipe handedness label means. Older docs say labels assume a mirrored
// selfie, but tasks-vision 1.3 labels raw camera frames correctly: on still photos of real right
// hands it says "Right" for the raw frame and "Left" once flipped (tools/test-hands.cjs checks
// this). We feed raw, unmirrored frames (only the preview is flipped, with CSS).
export function realHand(label, framesMirrored = false) {
  const right = label === 'Right';
  return (framesMirrored ? !right : right) ? 'right' : 'left';
}

// Map a landmark (normalised to the raw camera frame) into the square, mirrored preview
// the player sees: the video is shown with object-fit: cover and flipped horizontally.
// Returns [u, v] in 0..1 across the square (may fall slightly outside).
export function frameToPreview(x, y, frameW, frameH) {
  const side = Math.min(frameW, frameH);
  const u = (x * frameW - (frameW - side) / 2) / side;
  const v = (y * frameH - (frameH - side) / 2) / side;
  return [1 - u, v];
}

// One Euro filter (Casiez et al.): smooths jitter when still, stays responsive when moving.
class LowPass {
  constructor() { this.y = null; }
  filter(x, a) { this.y = this.y === null ? x : a * x + (1 - a) * this.y; return this.y; }
}
const alpha = (cutoff, dt) => 1 / (1 + 1 / (2 * Math.PI * cutoff * dt));
export class OneEuro {
  constructor({ minCutoff = 1.5, beta = 4, dCutoff = 1 } = {}) {
    Object.assign(this, { minCutoff, beta, dCutoff });
    this.reset();
  }
  reset() { this.x = new LowPass(); this.dx = new LowPass(); this.last = null; this.t = null; }
  filter(value, tSec) {
    if (this.t === null) { this.t = tSec; this.last = value; this.x.filter(value, 1); this.dx.filter(0, 1); return value; }
    const dt = Math.max(1e-3, tSec - this.t);
    this.t = tSec;
    const dv = this.dx.filter((value - this.last) / dt, alpha(this.dCutoff, dt));
    this.last = value;
    return this.x.filter(value, alpha(this.minCutoff + this.beta * Math.abs(dv), dt));
  }
}

// A pose (or presence) must be seen for `need` frames in a row before it counts.
export class Debounce {
  constructor(need, initial = null) { this.need = need; this.value = initial; this.cand = initial; this.n = 0; }
  push(v) {
    if (v === this.value) { this.cand = v; this.n = 0; return this.value; }
    if (v === this.cand) this.n++; else { this.cand = v; this.n = 1; }
    if (this.n >= this.need) { this.value = v; this.n = 0; }
    return this.value;
  }
}
