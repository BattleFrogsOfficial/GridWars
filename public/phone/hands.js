// Camera mode: MediaPipe Hand Landmarker on the front camera, tracking two hands.
//   Right hand pointing (index out, others curled) → draws with the index fingertip.
//   Right hand open (all five out)                 → casts.
//   Any other right-hand pose                      → pen up.
//   Left hand visible                              → shield follows the palm.
// Only the results leave the phone (stroke points, cast, shield position), never video.
// Loaded on demand when the player taps "Use camera".

import { FilesetResolver, HandLandmarker } from '/vendor/mediapipe/vision_bundle.mjs';
import { LM, classifyPose, realHand, frameToPreview, OneEuro, Debounce } from './handpose.js';

const POSE_HOLD = 4;          // frames a pose must hold before it acts
const LOST_AFTER = 6;         // frames without a hand before it counts as gone
const RESOLUTIONS = [[640, 480], [480, 360], [320, 240]];
const MIN_FPS = 20;           // below this, drop the camera resolution (never the tracking rate)

async function makeLandmarker(fileset, delegate) {
  return HandLandmarker.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: '/models/hand_landmarker.task', delegate },
    runningMode: 'VIDEO',
    numHands: 2,
    minHandDetectionConfidence: 0.5,
    minHandPresenceConfidence: 0.5,
    minTrackingConfidence: 0.5,
  });
}

export async function startHands({ video, wand, toPlane, onInfo = () => {} }) {
  onInfo('Asking for the camera…');
  let level = 0;
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: 'user', width: { ideal: RESOLUTIONS[0][0] }, height: { ideal: RESOLUTIONS[0][1] }, frameRate: { ideal: 30 } },
  });
  const track = stream.getVideoTracks()[0];
  video.srcObject = stream;
  video.muted = true;
  video.playsInline = true;
  await video.play();

  onInfo('Loading hand tracker…');
  let landmarker, delegate = 'GPU';
  const fileset = await FilesetResolver.forVisionTasks('/vendor/mediapipe/wasm');
  try { landmarker = await makeLandmarker(fileset, 'GPU'); }
  catch (e) { console.warn('GPU delegate failed, using CPU', e); delegate = 'CPU'; landmarker = await makeLandmarker(fileset, 'CPU'); }

  // Per-hand state.
  const tipX = new OneEuro(), tipY = new OneEuro();
  const shX = new OneEuro({ minCutoff: 1, beta: 2 }), shY = new OneEuro({ minCutoff: 1, beta: 2 });
  const pose = new Debounce(POSE_HOLD, 'other');
  let rightMissing = LOST_AFTER, leftMissing = LOST_AFTER, leftSeen = 0;
  let castLatch = false;        // an open hand casts once; the hand must close before it can cast again
  let lastHands = '';

  let stopped = false;
  let frames = 0, fpsT = performance.now(), fps = 0, slowWindows = 0;
  let lastVideoTime = -1;

  function report(right, left) {
    const key = `${right}|${left}`;
    if (key !== lastHands) { lastHands = key; wand.setHands({ right, left }); }
  }

  function process(result, tSec) {
    const w = video.videoWidth, h = video.videoHeight;
    let right = null, left = null;
    result.handedness.forEach((cats, i) => {
      const which = realHand(cats[0].categoryName);
      // If MediaPipe reports two hands with the same label, keep the more confident one.
      const cand = { lm: result.landmarks[i], world: result.worldLandmarks[i], score: cats[0].score };
      if (which === 'right') { if (!right || cand.score > right.score) right = cand; }
      else if (!left || cand.score > left.score) left = cand;
    });

    // ----- right hand: pen and cast -----
    if (right) {
      rightMissing = 0;
      const tip = right.lm[LM.INDEX_TIP];
      const [u, v] = frameToPreview(tip.x, tip.y, w, h);
      const p = toPlane(tipX.filter(u, tSec), tipY.filter(v, tSec));
      wand.setCursor(p);
      const stable = pose.push(classifyPose(right.world));
      if (stable === 'point') {
        castLatch = false;
        if (!wand.isDrawing()) wand.penDown(p); else wand.penMove(p);
      } else {
        wand.penUp();
        if (stable === 'open' && !castLatch) { castLatch = true; wand.cast(); }
        else if (stable !== 'open') castLatch = false;
      }
    } else if (++rightMissing >= LOST_AFTER) {
      wand.penUp();
      wand.setCursor(null);
      pose.push('other');
      tipX.reset(); tipY.reset();
    }

    // ----- left hand: shield -----
    if (left) {
      leftMissing = 0;
      leftSeen++;
      const pts = [LM.WRIST, LM.INDEX_MCP, LM.MIDDLE_MCP, LM.RING_MCP, LM.PINKY_MCP].map((k) => left.lm[k]);
      const cx = pts.reduce((s, q) => s + q.x, 0) / pts.length, cy = pts.reduce((s, q) => s + q.y, 0) / pts.length;
      const [u, v] = frameToPreview(cx, cy, w, h);
      if (leftSeen >= 2) wand.setShield(toPlane(shX.filter(u, tSec), shY.filter(v, tSec)));
    } else if (++leftMissing >= LOST_AFTER) {
      leftSeen = 0;
      wand.setShield(null);
      shX.reset(); shY.reset();
    }

    const stableR = rightMissing < LOST_AFTER;
    report(stableR ? { point: 'drawing', open: 'casting', other: 'pen up' }[pose.value] : null, leftMissing < LOST_AFTER);
  }

  async function adapt() {
    // Lower the camera resolution first if tracking can't keep up.
    if (fps >= MIN_FPS) { slowWindows = 0; return; }
    if (++slowWindows < 2 || level >= RESOLUTIONS.length - 1) return;
    slowWindows = 0;
    level++;
    const [rw, rh] = RESOLUTIONS[level];
    try { await track.applyConstraints({ width: { ideal: rw }, height: { ideal: rh } }); } catch (e) { console.warn(e); }
  }

  function tick() {
    if (stopped) return;
    if (video.readyState >= 2 && video.currentTime !== lastVideoTime) {
      lastVideoTime = video.currentTime;
      const now = performance.now();
      try { process(landmarker.detectForVideo(video, now), now / 1000); } catch (e) { console.error(e); }
      frames++;
      if (now - fpsT >= 1500) {
        fps = frames * 1000 / (now - fpsT);
        frames = 0; fpsT = now;
        onInfo(`${video.videoWidth}×${video.videoHeight} · ${Math.round(fps)} fps · ${delegate}`);
        adapt();
      }
    }
    schedule();
  }
  const schedule = () => (video.requestVideoFrameCallback ? video.requestVideoFrameCallback(tick) : requestAnimationFrame(tick));
  onInfo('Show your hands');
  wand.setHands({ right: null, left: false });
  schedule();

  return {
    stop() {
      stopped = true;
      wand.penUp();
      wand.setCursor(null);
      for (const t of stream.getTracks()) t.stop();
      video.srcObject = null;
      landmarker.close();
    },
  };
}
