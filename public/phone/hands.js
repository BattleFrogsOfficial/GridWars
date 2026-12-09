// Camera mode: MediaPipe Hand Landmarker on the front camera, tracking two hands. The rules that
// turn hands into drawing, casting and shielding live in tracker.js.
// Only the results leave the phone (stroke points, cast, shield position), never video.
// Loaded on demand when the player taps "Use camera".

import { FilesetResolver, HandLandmarker } from '/vendor/mediapipe/vision_bundle.mjs';
import { createTracker } from './tracker.js';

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

  const tracker = createTracker({ wand, toPlane });
  let stopped = false;
  let frames = 0, fpsT = performance.now(), fps = 0, slowWindows = 0;
  let lastVideoTime = -1;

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
      try { tracker.process(landmarker.detectForVideo(video, now), now / 1000, video.videoWidth, video.videoHeight); } catch (e) { console.error(e); }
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
  schedule();

  return {
    stop() {
      stopped = true;
      tracker.stop();
      for (const t of stream.getTracks()) t.stop();
      video.srcObject = null;
      landmarker.close();
    },
  };
}
