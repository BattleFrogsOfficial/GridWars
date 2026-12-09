// Fake hands for testing camera mode without a camera (the test bench, or ?fakehands on a phone).
// The mouse and keyboard pose two virtual hands; each frame they are turned into the same kind of
// result MediaPipe gives (21 landmarks per hand in a raw, unmirrored 640×480 frame, world
// landmarks in metres, handedness labels) and fed through the real tracker (tracker.js). So pose
// rules, the hold-for-a-few-frames delay, smoothing, mirroring and hand-lost handling all run
// exactly as they do with a real camera.
//
//   Mouse over the picture   right hand (fingertip at the pointer); off the picture = right hand lost
//   Hold left button          point → draws
//   Hold right button / O     open hand → casts (Space: a quick open)
//   Release                   fist → pen up
//   Shift + move              moves the left hand (shield);  W A S D / arrows nudge it
//   L                         show / hide the left hand
//   H                         hide / show the right hand
//   J                         jitter on / off (camera-like noise, to see the smoothing)
//
// On a touch screen (no mouse buttons, no Shift) two buttons below the picture stand in:
//   finger on the picture      right hand, pointing → draws (lift = fist)
//   Cast                       open hand: tap for a quick open, or hold it
//   Shield (toggle)            while on, a finger on the picture moves the left hand (the shield) instead

import { createTracker } from './tracker.js';

const FRAME_W = 640, FRAME_H = 480;        // pretend camera frame (cropped to a square preview)
const FPS = 30;
const SIZE = 0.26;                         // hand size as a fraction of the preview
const METRES = 0.17;                       // world-landmark scale (an adult hand)

// ---------- a simple 21-point hand ----------
// Local coordinates: x right, y up, wrist at the origin, about 1.1 from wrist to middle fingertip.
// This is a right hand as seen in the mirrored preview, palm to the camera: thumb toward screen left.
const FINGERS = [
  // [mcp x, mcp y, lengths, spread angle (rad, + = toward little finger)]
  { mcp: [-0.2, 0.55], len: [0.25, 0.15, 0.13], spread: -0.12 },   // index
  { mcp: [-0.05, 0.6], len: [0.28, 0.17, 0.14], spread: -0.02 },   // middle
  { mcp: [0.1, 0.57], len: [0.26, 0.16, 0.13], spread: 0.1 },      // ring
  { mcp: [0.24, 0.5], len: [0.2, 0.12, 0.11], spread: 0.28 },      // little
];

function finger(f, extended, spreadK) {
  const a = f.spread * spreadK, dx = Math.sin(a), dy = Math.cos(a);
  const [mx, my] = f.mcp, [l1, l2, l3] = f.len;
  if (extended) {
    return [[mx, my, 0], [mx + dx * l1, my + dy * l1, 0], [mx + dx * (l1 + l2), my + dy * (l1 + l2), 0],
      [mx + dx * (l1 + l2 + l3), my + dy * (l1 + l2 + l3), 0]];
  }
  // curled: the finger folds toward the camera and back over the palm
  const pip = [mx + dx * l1 * 0.75, my + dy * l1 * 0.75, -0.15];
  const dip = [pip[0], pip[1] - l2 * 0.5, -0.25];
  const tip = [dip[0], dip[1] - l3 * 0.9, -0.18];
  return [[mx, my, 0], pip, dip, tip];
}

function thumb(extended) {
  return extended
    ? [[-0.15, 0.12, 0], [-0.3, 0.25, 0], [-0.42, 0.36, 0], [-0.52, 0.46, 0]]
    : [[-0.15, 0.12, 0], [-0.25, 0.22, -0.05], [-0.2, 0.35, -0.12], [-0.05, 0.4, -0.15]];
}

// pose: 'point' | 'open' | 'fist'  →  21 local points in MediaPipe order
function handShape(pose) {
  const ext = { point: [true, false, false, false], open: [true, true, true, true], fist: [false, false, false, false] }[pose];
  const pts = [[0, 0, 0], ...thumb(pose === 'open')];
  FINGERS.forEach((f, i) => pts.push(...finger(f, ext[i], pose === 'open' ? 1.6 : 1)));
  return pts;
}
const POINT_TIP = handShape('point')[8];
const PALM = [0, 5, 9, 13, 17];
const PALM_CENTRE = PALM.map((i) => handShape('fist')[i]).reduce((s, p) => [s[0] + p[0] / 5, s[1] + p[1] / 5], [0, 0]);
const BONES = [[0, 1], [1, 2], [2, 3], [3, 4], [5, 6], [6, 7], [7, 8], [9, 10], [10, 11], [11, 12],
  [13, 14], [14, 15], [15, 16], [17, 18], [18, 19], [19, 20]];

// Preview (mirrored, square) → raw camera frame, the inverse of handpose.frameToPreview.
function previewToFrame(u, v) {
  const side = Math.min(FRAME_W, FRAME_H);
  return [((1 - u) * side + (FRAME_W - side) / 2) / FRAME_W, (v * side + (FRAME_H - side) / 2) / FRAME_H];
}

// Places a hand in the preview. sx = +1 for the right hand, -1 for the left (mirror image).
function placeHand(pose, sx, anchorU, anchorV, jitter) {
  const local = handShape(pose);
  const n = () => (jitter ? (Math.random() - 0.5) * 0.008 : 0);
  const preview = local.map(([x, y]) => [anchorU + sx * x * SIZE + n(), anchorV - y * SIZE + n()]);
  return {
    preview,
    landmarks: preview.map(([u, v], i) => { const [x, y] = previewToFrame(u, v); return { x, y, z: local[i][2] * 0.1 }; }),
    worldLandmarks: local.map(([x, y, z]) => ({ x: sx * x * METRES, y: -y * METRES, z: z * METRES })),
  };
}

export async function startFakeHands({ canvas, surface, wand, toPlane, onInfo = () => {}, buttons = null }) {
  const tracker = createTracker({ wand, toPlane });
  const ctx = canvas.getContext('2d');
  const st = {
    cursor: [0.6, 0.45], rightIn: false, rightHidden: false,
    pointing: false, openHeld: false, openUntil: 0,
    left: [0.27, 0.62], leftShown: true, jitter: true,
    shieldMode: false,             // touch: the finger moves the left hand instead
  };
  const keys = new Set();

  const toUV = (e) => {
    const r = surface.getBoundingClientRect();
    return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height];
  };
  const on = (el, type, fn) => { el.addEventListener(type, fn); return () => el.removeEventListener(type, fn); };
  const offs = [
    on(surface, 'pointermove', (e) => {
      if (e.shiftKey || (st.shieldMode && e.pointerType !== 'mouse')) st.left = toUV(e);
      else { st.cursor = toUV(e); st.rightIn = true; }
    }),
    on(surface, 'pointerenter', () => { st.rightIn = true; }),
    on(surface, 'pointerleave', (e) => { if (!st.pointing && !st.openHeld && e.pointerType === 'mouse') st.rightIn = false; }),
    on(surface, 'pointerdown', (e) => {
      surface.setPointerCapture(e.pointerId);
      if (st.shieldMode && e.pointerType !== 'mouse') { st.left = toUV(e); st.leftShown = true; return; }
      st.rightIn = true;
      if (e.button === 2) st.openHeld = true; else st.pointing = true;
    }),
    on(surface, 'pointerup', (e) => {
      if (st.shieldMode && e.pointerType !== 'mouse') return;
      if (e.button === 2) st.openHeld = false; else st.pointing = false;
      const [u, v] = toUV(e);
      if (u < 0 || u > 1 || v < 0 || v > 1) st.rightIn = false;
    }),
    on(surface, 'contextmenu', (e) => e.preventDefault()),
    on(document.documentElement, 'mouseleave', () => { if (!st.pointing && !st.openHeld) st.rightIn = false; }),
    on(window, 'keydown', (e) => {
      if (e.target.tagName === 'INPUT') return;
      const k = e.key.toLowerCase();
      if (k === 'o') st.openHeld = true;
      else if (k === ' ') { e.preventDefault(); st.openUntil = performance.now() + 350; }
      else if (k === 'l' && !e.repeat) st.leftShown = !st.leftShown;
      else if (k === 'h' && !e.repeat) st.rightHidden = !st.rightHidden;
      else if (k === 'j' && !e.repeat) st.jitter = !st.jitter;
      else if ('wasd'.includes(k) || k.startsWith('arrow')) { e.preventDefault(); keys.add(k); }
    }),
    on(window, 'keyup', (e) => {
      const k = e.key.toLowerCase();
      if (k === 'o') st.openHeld = false;
      keys.delete(k);
    }),
    on(window, 'blur', () => { keys.clear(); st.openHeld = st.pointing = false; }),
  ];

  // the touch buttons
  if (buttons) {
    const { bar, cast, shield } = buttons;
    bar.classList.remove('hidden');
    let castDown = 0;
    offs.push(
      on(cast, 'pointerdown', (e) => { e.preventDefault(); cast.setPointerCapture(e.pointerId); castDown = performance.now(); st.rightIn = true; st.openHeld = true; cast.classList.add('held'); }),
      on(cast, 'pointerup', () => {
        st.openHeld = false; cast.classList.remove('held');
        if (performance.now() - castDown < 350) st.openUntil = castDown + 350;   // a tap: hold the open hand long enough to count
      }),
      on(cast, 'pointercancel', () => { st.openHeld = false; cast.classList.remove('held'); }),
      on(cast, 'contextmenu', (e) => e.preventDefault()),
      on(shield, 'click', () => { st.shieldMode = !st.shieldMode; shield.setAttribute('aria-pressed', String(st.shieldMode)); if (st.shieldMode) st.leftShown = true; }),
    );
    offs.push(() => bar.classList.add('hidden'));
  }

  const rightPose = () => (st.openHeld || performance.now() < st.openUntil ? 'open' : st.pointing ? 'point' : 'fist');

  function nudgeLeft(dt) {
    const sp = 0.6 * dt;
    for (const k of keys) {
      if (k === 'a' || k === 'arrowleft') st.left[0] -= sp;
      if (k === 'd' || k === 'arrowright') st.left[0] += sp;
      if (k === 'w' || k === 'arrowup') st.left[1] -= sp;
      if (k === 's' || k === 'arrowdown') st.left[1] += sp;
    }
    st.left = st.left.map((x) => Math.min(1, Math.max(0, x)));
  }

  function draw(hands) {
    const r = canvas.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(1, Math.round(r.width * dpr)), h = Math.max(1, Math.round(r.height * dpr));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    // a dim "room" behind the player
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, '#3a3550'); g.addColorStop(1, '#1e1a2c');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#4a4466';
    ctx.beginPath(); ctx.ellipse(w * 0.5, h * 1.05, w * 0.42, h * 0.38, 0, 0, Math.PI * 2); ctx.fill();   // shoulders
    ctx.beginPath(); ctx.arc(w * 0.5, h * 0.55, w * 0.17, 0, Math.PI * 2); ctx.fill();                      // head
    for (const hand of hands) {
      const P = hand.preview.map(([u, v]) => [u * w, v * h]);
      ctx.lineCap = ctx.lineJoin = 'round';
      ctx.fillStyle = ctx.strokeStyle = hand.right ? '#e8b896' : '#d9a888';
      ctx.beginPath();
      PALM.concat([1]).forEach((i, k) => (k ? ctx.lineTo(...P[i]) : ctx.moveTo(...P[i])));
      ctx.closePath(); ctx.fill();
      ctx.lineWidth = w * SIZE * 0.13;
      ctx.stroke();
      ctx.lineWidth = w * SIZE * 0.1;
      for (const [a, b] of BONES) { ctx.beginPath(); ctx.moveTo(...P[a]); ctx.lineTo(...P[b]); ctx.stroke(); }

    }
  }

  let last = performance.now(), frames = 0, fpsT = last;
  const timer = setInterval(() => {
    const now = performance.now();
    nudgeLeft(Math.min(0.1, (now - last) / 1000));
    last = now;
    const result = { handedness: [], landmarks: [], worldLandmarks: [] };
    const drawn = [];
    // MediaPipe labels raw frames by the real hand (see handpose.realHand), so: right → "Right".
    if (st.rightIn && !st.rightHidden) {
      const pose = rightPose();
      const hand = placeHand(pose, 1, st.cursor[0] + POINT_TIP[0] * SIZE * -1, st.cursor[1] + POINT_TIP[1] * SIZE, st.jitter);
      result.handedness.push([{ categoryName: 'Right', score: 0.97 }]);
      result.landmarks.push(hand.landmarks);
      result.worldLandmarks.push(hand.worldLandmarks);
      drawn.push({ ...hand, right: true, pose });
    }
    if (st.leftShown) {
      const hand = placeHand('open', -1, st.left[0] + PALM_CENTRE[0] * SIZE, st.left[1] + PALM_CENTRE[1] * SIZE, st.jitter);
      result.handedness.push([{ categoryName: 'Left', score: 0.95 }]);
      result.landmarks.push(hand.landmarks);
      result.worldLandmarks.push(hand.worldLandmarks);
      drawn.push({ ...hand, right: false });
    }
    tracker.process(result, now / 1000, FRAME_W, FRAME_H);
    draw(drawn);
    frames++;
    if (now - fpsT > 1500) {
      onInfo(`Fake hands · ${Math.round(frames * 1000 / (now - fpsT))} fps · jitter ${st.jitter ? 'on' : 'off'}`);
      frames = 0; fpsT = now;
    }
  }, 1000 / FPS);
  onInfo('Fake hands');

  return {
    stop() {
      clearInterval(timer);
      offs.forEach((off) => off());
      tracker.stop();
    },
  };
}
