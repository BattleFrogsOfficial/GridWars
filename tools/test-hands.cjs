// Checks the hand-tracking assumptions on still photos, in headless Chromium:
//   - which handedness label MediaPipe gives a real right hand in a raw (unmirrored) frame and
//     in a flipped one, and what realHand() turns that into;
//   - what classifyPose() says about each hand.
// Usage: node tools/test-hands.cjs <photo folder>
// Photos must come from an ordinary (unmirrored) camera. Files named left_* hold real left hands;
// every other file is expected to hold real right hands (e.g. MediaPipe's right_hands.jpg,
// left_hands.jpg, pointing_up.jpg, thumb_up.jpg and victory.jpg from storage.googleapis.com/mediapipe-assets/).

const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const ROOT = path.dirname(__dirname);
const dir = process.argv[2];
if (!dir) { console.error('usage: node tools/test-hands.cjs <photo folder>'); process.exit(1); }
const photos = fs.readdirSync(dir).filter((f) => /\.(jpe?g|png)$/i.test(f));
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.jpg': 'image/jpeg', '.png': 'image/png' };

const PAGE = `<!DOCTYPE html><body><script type="module">
import { FilesetResolver, HandLandmarker } from '/vendor/mediapipe/vision_bundle.mjs';
import { classifyPose, realHand } from '/phone/handpose.js';
window.run = async (names) => {
  const fileset = await FilesetResolver.forVisionTasks('/vendor/mediapipe/wasm');
  const lm = await HandLandmarker.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: '/models/hand_landmarker.task', delegate: 'CPU' }, runningMode: 'IMAGE', numHands: 2 });
  const out = [];
  for (const name of names) {
    const img = new Image(); img.src = '/photos/' + name; await img.decode();
    for (const flip of [false, true]) {
      const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
      const g = c.getContext('2d');
      if (flip) { g.translate(c.width, 0); g.scale(-1, 1); }
      g.drawImage(img, 0, 0);
      const r = lm.detect(c);
      r.handedness.forEach((h, i) => out.push({ name, frame: flip ? 'flipped' : 'raw', label: h[0].categoryName,
        score: +h[0].score.toFixed(2), real: realHand(h[0].categoryName, flip), pose: classifyPose(r.worldLandmarks[i]) }));
      if (!r.handedness.length) out.push({ name, frame: flip ? 'flipped' : 'raw', label: 'none' });
    }
  }
  return out;
};
window.ready = true;
</script></body>`;

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  page.on('pageerror', (e) => console.error('page error:', e.message));
  await page.route('http://hands.test/**', (route) => {
    const p = decodeURIComponent(new URL(route.request().url()).pathname);
    let file;
    if (p === '/') return route.fulfill({ contentType: 'text/html', body: PAGE });
    if (p.startsWith('/vendor/mediapipe/')) file = path.join(ROOT, 'node_modules/@mediapipe/tasks-vision', p.slice(18));
    else if (p.startsWith('/models/')) file = path.join(ROOT, p);
    else if (p.startsWith('/photos/')) file = path.join(dir, p.slice(8));
    else file = path.join(ROOT, 'public', p);
    if (!fs.existsSync(file)) return route.fulfill({ status: 404, body: 'not found' });
    route.fulfill({ contentType: MIME[path.extname(file)] || 'application/octet-stream', body: fs.readFileSync(file) });
  });
  await page.goto('http://hands.test/');
  await page.waitForFunction(() => window.ready);
  const rows = await page.evaluate((n) => window.run(n), photos);
  console.table(rows);
  const expect = (n) => (/^left/i.test(n) ? 'left' : 'right');
  const bad = rows.filter((r) => r.label !== 'none' && r.real !== expect(r.name));
  console.log(bad.length ? `MISMATCH: ${bad.length} hand(s) read as the wrong hand` : 'Every detected hand, raw and flipped, maps to the correct real hand.');
  await browser.close();
})();
