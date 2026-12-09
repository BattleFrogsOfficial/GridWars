// Turns hand-landmarker results into wand actions. Shared by camera mode (hands.js) and the
// fake hands of the test bench (fakehands.js), so both run exactly the same rules:
//   Right hand pointing (index out, others curled) → draws with the index fingertip.
//   Right hand open (all five out)                 → casts (once per opening).
//   Any other right-hand pose                      → pen up.
//   Left hand visible                              → shield follows the palm.

import { LM, classifyPose, realHand, frameToPreview, OneEuro, Debounce } from './handpose.js';

export const POSE_HOLD = 4;     // frames a pose must hold before it acts
export const LOST_AFTER = 6;    // frames without a hand before it counts as gone

export function createTracker({ wand, toPlane }) {
  const tipX = new OneEuro(), tipY = new OneEuro();
  const shX = new OneEuro({ minCutoff: 1, beta: 2 }), shY = new OneEuro({ minCutoff: 1, beta: 2 });
  const pose = new Debounce(POSE_HOLD, 'other');
  let rightMissing = LOST_AFTER, leftMissing = LOST_AFTER, leftSeen = 0;
  let castLatch = false;        // an open hand casts once; it must close before it can cast again
  let lastHands = '';

  function report(right, left) {
    const key = `${right}|${left}`;
    if (key !== lastHands) { lastHands = key; wand.setHands({ right, left }); }
  }
  report(null, false);

  // result: { handedness: [[{categoryName, score}]], landmarks: [[{x,y,z}]], worldLandmarks: [[{x,y,z}]] }
  // landmarks are normalised to the raw (unmirrored) camera frame of size frameW × frameH.
  function process(result, tSec, frameW, frameH) {
    let right = null, left = null;
    result.handedness.forEach((cats, i) => {
      const which = realHand(cats[0].categoryName);
      // Two hands with the same label: keep the more confident one.
      const cand = { lm: result.landmarks[i], world: result.worldLandmarks[i], score: cats[0].score };
      if (which === 'right') { if (!right || cand.score > right.score) right = cand; }
      else if (!left || cand.score > left.score) left = cand;
    });

    // ----- right hand: pen and cast -----
    if (right) {
      rightMissing = 0;
      const tip = right.lm[LM.INDEX_TIP];
      const [u, v] = frameToPreview(tip.x, tip.y, frameW, frameH);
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
      const [u, v] = frameToPreview(cx, cy, frameW, frameH);
      if (leftSeen >= 2) wand.setShield(toPlane(shX.filter(u, tSec), shY.filter(v, tSec)));
    } else if (++leftMissing >= LOST_AFTER) {
      leftSeen = 0;
      wand.setShield(null);
      shX.reset(); shY.reset();
    }

    // the hands themselves, in preview coordinates, for the phone to draw over the camera
    const sk = (h) => h && h.lm.map((q) => frameToPreview(q.x, q.y, frameW, frameH));
    wand.setSkeleton?.({ right: sk(right), left: sk(left), pose: right ? pose.value : null });

    const seenR = rightMissing < LOST_AFTER;
    report(seenR ? { point: 'drawing', open: 'casting', other: 'pen up' }[pose.value] : null, leftMissing < LOST_AFTER);
  }

  function stop() { wand.penUp(); wand.setCursor(null); wand.setSkeleton?.(null); }

  return { process, stop };
}
