// Phone = wand. Real-time: draw a spell and cast it whenever you like, and hold a shield in front
// of your wizard. The screen is the camera, with your tracked hands drawn over it (hands.js,
// tracker.js), your health and mana above. Without a camera (plain HTTP, or it was refused)
// touch takes over quietly: one finger draws, a second holds the shield, a double tap casts.

import { connect } from '/shared/net.js';
import {
  RULES as R, PIECE, canvasToPlane, planeToCanvas, strokeMana, drawingMana, truncateStroke, clampToPlane,
  pieceTravel, LANE_TRAVEL, PLAYER_COLORS,
} from '/shared/rules.js';
import { sfx } from './sfx.js';

const $ = (id) => document.getElementById(id);
const pad = $('pad');
const ctx = pad.getContext('2d');

// ---------- identity ----------
// Storage can be missing or throw (private mode, sandboxed frames): fall back to memory.
const store = {
  get(k) { try { return localStorage.getItem(k) ?? localStorage.getItem(k.replace('duel.', 'inkcast.')); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch {} },
};
let myId = store.get('duel.id');
if (!myId) myId = Math.random().toString(36).slice(2) + Date.now().toString(36);
store.set('duel.id', myId);
$('nameInput').value = store.get('duel.name') || '';

let slot = -1;
let S = null;                 // latest full state from the server
let T = null;                 // latest tick (mana, hp, shields)
const spells = new Map();     // id -> spell (pieces, fate, caster, castAt)
let myStrokes = [];           // strokes drawn since the last cast (plane coords)
let current = null;           // stroke being drawn: array of points
let shield = null;            // my shield position [x, y] or null
let cursor = null;            // tracked fingertip (camera mode) [x, y]
let skeleton = null;          // tracked hands in preview coordinates, for drawing
let camMode = false;
let castFlash = 0;            // time of the last cast, for the burst on screen

const net = connect({
  hello: () => ({ t: 'hello', role: 'phone', id: myId, name: $('nameInput').value.trim() }),
  onStatus: (ok) => $('conn').classList.toggle('off', !ok),
  onMessage,
});

function onMessage(m) {
  if (m.t === 'welcome') { slot = m.slot; applyColors(); render(); }
  else if (m.t === 'state') onState(m);
  else if (m.t === 'spell') { spells.set(m.spell.id, m.spell); if (m.spell.caster !== slot) sfx.incoming(); }
  else if (m.t === 'tick') {
    T = m;
    for (const [id, i, fate] of m.ev) {
      const sp = spells.get(id);
      if (!sp) continue;
      sp.fate[i] = fate;
      if (sp.caster !== slot && fate === PIECE.HIT) { navigator.vibrate?.(25); sfx.hurt(); }
      else if (sp.caster !== slot && fate === PIECE.BLOCKED) sfx.block();
    }
  }
}

const me = () => (S && slot >= 0 ? S.players[slot] : null);
const dueling = () => S && S.phase === 'duel' && slot >= 0;
const myMana = () => (T && slot >= 0 ? T.mana[slot] : me()?.mana ?? 0);
const myHp = () => (T && slot >= 0 && S?.phase === 'duel' ? T.hp[slot] : me()?.hp ?? R.HP_MAX);

function onState(s) {
  const prevPhase = S?.phase;
  S = s;
  spells.clear();
  for (const sp of s.spells || []) spells.set(sp.id, sp);
  if (prevPhase !== s.phase) {
    myStrokes = []; current = null;
    if (s.phase === 'intro') { navigator.vibrate?.(40); sfx.gong(); }
    if (s.phase === 'duel' && !camMode) wand.setShield(shield || [0, 1.3]);
    if (s.phase === 'gameover' && slot >= 0) (s.winner === slot ? sfx.victory : sfx.defeat)();
  }
  if (slot >= 0 && !s.players[slot]) slot = -1;    // we were removed (server reset)
  applyColors();
  render();
}

// ---------- the wand API (used by touch/mouse/keyboard and by the hand tracker) ----------
const wand = {
  // Pen: start, extend and finish a stroke. Points are plane coordinates.
  penDown(p) {
    if (!dueling() || current) return;
    if (available() < R.MANA_PER_DOT) { flashEmpty(); return; }
    current = [clampToPlane(p)];
    sfx.drawStart();
  },
  penMove(p) {
    if (!current) return;
    p = clampToPlane(p);
    const last = current[current.length - 1];
    if (Math.hypot(p[0] - last[0], p[1] - last[1]) < 0.015) return;
    const budget = available() + strokeMana(current);
    const next = truncateStroke([...current, p], budget);
    if (next.length <= current.length) { flashEmpty(); return; }
    current.push(next[next.length - 1]);
  },
  penUp() {
    if (!current) return;
    if (dueling()) { myStrokes.push(current); net.send({ t: 'stroke', pts: current }); }
    current = null;
    sfx.drawEnd();
  },
  cast() {
    if (!dueling()) return;
    wand.penUp();
    if (!myStrokes.length) return;
    net.send({ t: 'cast' });
    myStrokes = [];
    castFlash = performance.now();
    navigator.vibrate?.(30);
    sfx.cast();
  },
  clear() { current = null; myStrokes = []; net.send({ t: 'clear' }); },
  undo() { if (myStrokes.length) { myStrokes.pop(); net.send({ t: 'undo' }); } },
  setShield(p) { shield = p ? clampToPlane(p) : null; },
  setCursor(p) { cursor = p; },
  setHands() {},
  setSkeleton(sk) { skeleton = sk; },
  isDrawing: () => !!current,
};

// Mana left for drawing: the pool minus what is drawn but not yet cast.
function available() {
  return Math.max(0, myMana() - drawingMana(myStrokes) - (current ? strokeMana(current) : 0));
}

// Shield position goes to the server ~20 times a second, only when it changed.
let sentShield = 'x';
setInterval(() => {
  if (!dueling()) { sentShield = 'x'; return; }
  const key = shield ? shield.map((v) => v.toFixed(3)).join() : 'off';
  if (key === sentShield) return;
  sentShield = key;
  net.send(shield ? { t: 'shield', x: shield[0], y: shield[1] } : { t: 'shield', off: true });
}, 50);

// ---------- fallback input: touch / mouse ----------
// First finger (or the left mouse button) draws; a second finger (or the right button) holds
// the shield; a quick double tap casts.
const touches = new Set();
let drawPointer = null, lastTap = { t: 0, x: 0, y: 0 }, downAt = null;
function eventToPlane(e) {
  const r = pad.getBoundingClientRect();
  return canvasToPlane(slot, (e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
}
pad.addEventListener('pointerdown', (e) => {
  if (camMode || !dueling()) return;
  pad.setPointerCapture(e.pointerId);
  touches.add(e.pointerId);
  if (drawPointer === null && e.button !== 2) {
    const now = performance.now();
    if (now - lastTap.t < 320 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 30) {
      // the second tap of a double tap: drop the dot the first tap drew, and cast
      const last = myStrokes[myStrokes.length - 1];
      if (last && last.length === 1) wand.undo();
      lastTap.t = 0;
      wand.cast();
      return;
    }
    drawPointer = e.pointerId;
    downAt = { t: now, x: e.clientX, y: e.clientY };
    wand.penDown(eventToPlane(e));
  } else wand.setShield(eventToPlane(e));
});
pad.addEventListener('pointermove', (e) => {
  if (camMode || !touches.has(e.pointerId)) return;
  if (e.pointerId === drawPointer) for (const ev of e.getCoalescedEvents ? e.getCoalescedEvents() : [e]) wand.penMove(eventToPlane(ev));
  else wand.setShield(eventToPlane(e));
});
function pointerEnd(e) {
  touches.delete(e.pointerId);
  if (e.pointerId !== drawPointer) return;
  drawPointer = null;
  wand.penUp();
  const quick = downAt && performance.now() - downAt.t < 250 && Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) < 12;
  lastTap = quick ? { t: performance.now(), x: e.clientX, y: e.clientY } : { t: 0, x: 0, y: 0 };
}
pad.addEventListener('pointerup', pointerEnd);
pad.addEventListener('pointercancel', pointerEnd);
pad.addEventListener('contextmenu', (e) => e.preventDefault());

// ---------- fallback input: keyboard ----------
// Space / Enter casts, W A S D or arrows move the shield, C clears, Z undoes.
const keys = new Set();
const SHIELD_KEYS = { w: [0, 1], arrowup: [0, 1], s: [0, -1], arrowdown: [0, -1], a: [-1, 0], arrowleft: [-1, 0], d: [1, 0], arrowright: [1, 0] };
window.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT' || !dueling() || camMode) return;   // camera mode has its own keys
  const k = e.key.toLowerCase();
  if (k === ' ' || k === 'enter') { e.preventDefault(); if (!e.repeat) wand.cast(); }
  else if (k === 'c') wand.clear();
  else if (k === 'z') wand.undo();
  else if (SHIELD_KEYS[k]) { e.preventDefault(); keys.add(k); if (!shield) wand.setShield([0, 1.3]); }
});
window.addEventListener('keyup', (e) => keys.delete(e.key.toLowerCase()));
window.addEventListener('blur', () => keys.clear());
function keyboardShield(dt) {
  if (!keys.size || camMode || !shield) return;
  let dx = 0, dy = 0;
  for (const k of keys) { dx += SHIELD_KEYS[k][0]; dy += SHIELD_KEYS[k][1]; }
  // Screen left/right is the player's own left/right; slot 1 faces the other way in world x.
  const speed = 2.6;
  wand.setShield([shield[0] + dx * (slot === 1 ? -1 : 1) * speed * dt, shield[1] + dy * speed * dt]);
}

// ---------- the camera ----------
// It starts by itself: on the Ready tap (a user gesture, which also unlocks sound), or as soon
// as a duel screen shows. ?fakehands swaps the camera for mouse-driven fake hands (test bench).
let hands = null, camTried = false;
const FAKE = new URLSearchParams(location.search).has('fakehands');
const canUseCamera = FAKE || (!!(navigator.mediaDevices?.getUserMedia) && window.isSecureContext && window.self === window.top);
// On plain HTTP the camera is blocked; if the game box offers HTTPS, offer its setup page.
if (!FAKE && !canUseCamera && !window.isSecureContext && window.self === window.top) {
  fetch('/api/info').then((r) => r.json()).then((info) => {
    if (info.https) { $('camSetup').classList.remove('hidden'); camNote('Camera is off on this address (it needs the secure https page).'); }
    else camNote('Camera is off: the game computer has no HTTPS certificate yet. Run tools/make-certs.sh there and restart the game.');
  }).catch(() => {});
} else if (!FAKE && !canUseCamera && window.self === window.top) {
  camNote('Camera is off: this browser does not allow camera access here. Try Safari (iPhone) or Chrome (Android).');
}
// Says why the camera isn't in use (instead of quietly falling back to touch controls).
function camNote(text, toast = false) {
  const el = $('camNote');
  el.textContent = text;
  el.classList.remove('hidden');
  el.classList.toggle('toast', toast);
  if (toast) { clearTimeout(camNote.t); camNote.t = setTimeout(() => el.classList.add('hidden'), 9000); }
}
async function startCamera() {
  if (camTried || !canUseCamera) return;
  camTried = true;
  try {
    const opts = {
      video: $('cam'),
      canvas: $('fakeCam'),
      surface: pad,
      wand,
      toPlane: (u, v) => canvasToPlane(slot, u, v),     // u,v: position in the mirrored square preview
      buttons: FAKE ? { bar: $('fakeBar'), cast: $('fakeCast'), shield: $('fakeShield') } : null,
    };
    hands = FAKE ? await (await import('./fakehands.js')).startFakeHands(opts) : await (await import('./hands.js')).startHands(opts);
    setCamMode(true);
  } catch (err) {
    console.warn('camera unavailable, touch controls instead', err);
    const why = err?.name === 'NotAllowedError' ? 'camera permission was refused (allow it in the browser settings, then reload)'
      : err?.name === 'NotFoundError' ? 'no camera was found'
      : err?.name === 'NotReadableError' ? 'the camera is in use by another app'
      : `the hand tracker didn't start (${err?.name || 'error'}: ${String(err?.message || err).slice(0, 80)})`;
    camNote(`Camera off: ${why}. Using touch controls.`, true);
    setCamMode(false);
  }
}
function setCamMode(on) {
  camMode = on;
  current = null;
  $(FAKE ? 'fakeCam' : 'cam').classList.toggle('hidden', !on);
  if (!on) { cursor = null; skeleton = null; if (dueling()) wand.setShield(shield || [0, 1.3]); }
}

let emptyFlashUntil = 0;
function flashEmpty() {
  if (Date.now() < emptyFlashUntil) return;
  emptyFlashUntil = Date.now() + 600;
  navigator.vibrate?.(30);
  sfx.fizzle();
  const bar = $('manaBar');
  bar.classList.remove('flash'); void bar.offsetWidth; bar.classList.add('flash');
}

// ---------- colors / layout ----------
function applyColors() {
  const c = PLAYER_COLORS[slot] || { css: '#b38cff', glow: '#d9c4ff' };
  document.documentElement.style.setProperty('--me', c.css);
  document.documentElement.style.setProperty('--me-glow', c.glow);
}

function resize() {
  const stage = $('stage');
  const size = Math.max(120, Math.floor(Math.min(stage.clientWidth, stage.clientHeight)));
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  $('frame').style.width = $('frame').style.height = size + 'px';
  pad.style.width = pad.style.height = size + 'px';
  pad.width = pad.height = Math.round(size * dpr);
}
new ResizeObserver(resize).observe($('stage'));

// ---------- the title screen and the two sigils ----------
$('readyBtn').onclick = () => {
  sfx.unlock();
  sfx.click();
  const name = $('nameInput').value.trim();
  store.set('duel.name', name);
  startCamera();
  if (slot < 0) return;
  net.send({ t: 'name', name });
  net.send({ t: 'ready', ready: !me()?.ready });
};
$('nameInput').addEventListener('change', () => {
  const name = $('nameInput').value.trim();
  store.set('duel.name', name);
  net.send({ t: 'name', name });
});
$('rematchBtn').onclick = () => { sfx.unlock(); sfx.click(); net.send({ t: 'rematch' }); };
document.addEventListener('pointerdown', () => sfx.unlock(), { once: true });

let titleScreen = null;      // the floating 3D title, loaded once three.js is at hand
async function startTitle() {
  if (titleScreen !== null) return;
  titleScreen = false;
  try {
    const { startPhoneTitle } = await import('./title3d.js');
    titleScreen = await startPhoneTitle($('titleCanvas'));
    $('lobby').classList.add('has3d');
  } catch (e) { console.warn('3D title unavailable', e); }
}

// ---------- panels ----------
function show(id, on) { $(id).classList.toggle('hidden', !on); }

function render() {
  const inLobby = !S || S.phase === 'lobby' || slot < 0;
  show('lobby', inLobby);
  show('play', !inLobby);
  titleScreen?.setRunning?.(inLobby);
  if (inLobby) startTitle();
  else startCamera();
  const p = me();
  $('myName').textContent = p ? p.name : '';
  if (inLobby) {
    const btn = $('readyBtn');
    btn.disabled = slot < 0;
    btn.classList.toggle('on', !!p?.ready);
    $('readyText').textContent = p?.ready ? 'Ready' : 'Ready?';
    const other = S?.players?.[slot ^ 1];
    $('lobbyInfo').textContent = !S ? 'Reaching the arena…'
      : slot < 0 ? 'Two sorcerers are already dueling'
      : !other ? 'Awaiting a rival…'
      : other.ready ? `${other.name} stands ready` : `${other.name} is preparing…`;
    return;
  }
  const opp = S.players[slot ^ 1];
  let text = '', cls = '';
  if (S.phase === 'intro') { text = 'Prepare'; cls = 'ready'; }
  else if (S.phase === 'gameover') {
    if (S.winner === -1) text = 'Draw<small>You fell together</small>';
    else if (S.winner === slot) text = 'Victory<small>Your rival is ash</small>';
    else { text = `Defeat<small>${opp?.name || 'Your rival'} wins</small>`; cls = 'lose'; }
  }
  $('overlayText').innerHTML = text;
  $('overlayText').className = cls;
  show('overlay', !!text);
  show('rematchBtn', S.phase === 'gameover');
  $('rematchBtn').disabled = !!p?.rematch;
  $('rematchBtn').classList.toggle('on', !!p?.rematch);
}

// ---------- drawing over the camera ----------
const unitPx = () => pad.width / R.PLANE_W;
function toPx(x, y) {
  const [u, v] = planeToCanvas(slot, x, y);
  return [u * pad.width, v * pad.height];
}

function strokePath(pts, radius, color, glow, alpha = 1) {
  if (!pts.length) return;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.lineCap = ctx.lineJoin = 'round';
  ctx.beginPath();
  const [x0, y0] = toPx(...pts[0]);
  if (pts.length === 1) ctx.arc(x0, y0, 0.1, 0, Math.PI * 2);
  else { ctx.moveTo(x0, y0); for (let i = 1; i < pts.length; i++) ctx.lineTo(...toPx(...pts[i])); }
  // a wide soft glow, a coloured body and a white-hot core
  ctx.shadowColor = glow;
  ctx.shadowBlur = radius * 5 * unitPx();
  ctx.strokeStyle = color;
  ctx.lineWidth = radius * 2.4 * unitPx();
  ctx.stroke();
  ctx.shadowBlur = 0;
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = radius * 0.9 * unitPx();
  ctx.stroke();
  ctx.restore();
}

const BONES = [[0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [0, 17], [17, 18], [18, 19], [19, 20]];
const TIPS = [4, 8, 12, 16, 20];

// A tracked hand drawn as glowing bones and joints, so you can see where your hands are.
function drawHand(pts, color, glow, active) {
  const w = pad.width, h = pad.height;
  const P = pts.map(([u, v]) => [u * w, v * h]);
  const s = Math.hypot(P[0][0] - P[9][0], P[0][1] - P[9][1]) || w * 0.1;     // palm size
  ctx.save();
  ctx.lineCap = ctx.lineJoin = 'round';
  ctx.shadowColor = glow;
  ctx.shadowBlur = s * 0.35;
  ctx.strokeStyle = color;
  ctx.globalAlpha = 0.85;
  ctx.lineWidth = Math.max(2, s * 0.07);
  ctx.beginPath();
  for (const [a, b] of BONES) { ctx.moveTo(...P[a]); ctx.lineTo(...P[b]); }
  ctx.stroke();
  ctx.globalAlpha = 1;
  ctx.fillStyle = '#fff';
  for (let i = 0; i < 21; i++) {
    const r = TIPS.includes(i) ? s * 0.06 : s * 0.035;
    ctx.beginPath(); ctx.arc(P[i][0], P[i][1], Math.max(1.5, r), 0, Math.PI * 2); ctx.fill();
  }
  if (active) {           // the wand tip: a bright orb at the index fingertip while drawing
    const [x, y] = P[8];
    const g = ctx.createRadialGradient(x, y, 0, x, y, s * 0.45);
    g.addColorStop(0, '#ffffff'); g.addColorStop(0.3, glow); g.addColorStop(1, 'transparent');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(x, y, s * 0.45, 0, Math.PI * 2); ctx.fill();
  }
  ctx.restore();
}

// The shield: a turning ring of runes with a bright rim.
function drawShield(p, t) {
  const [x, y] = toPx(...p), r = R.SHIELD_RADIUS * unitPx();
  ctx.save();
  ctx.translate(x, y);
  const g = ctx.createRadialGradient(0, 0, r * 0.2, 0, 0, r);
  g.addColorStop(0, '#ffd84d10'); g.addColorStop(0.75, '#ffd84d30'); g.addColorStop(1, '#ffe9a070');
  ctx.fillStyle = g;
  ctx.beginPath(); ctx.arc(0, 0, r, 0, Math.PI * 2); ctx.fill();
  ctx.shadowColor = '#ffb020';
  ctx.shadowBlur = r * 0.35;
  ctx.strokeStyle = '#ffe9a0';
  ctx.lineWidth = Math.max(2, r * 0.06);
  ctx.beginPath(); ctx.arc(0, 0, r, 0, Math.PI * 2); ctx.stroke();
  ctx.rotate(t * 0.8);
  ctx.lineWidth = Math.max(1, r * 0.025);
  ctx.beginPath(); ctx.arc(0, 0, r * 0.78, 0, Math.PI * 2); ctx.stroke();
  for (let i = 0; i < 12; i++) {           // rune ticks between the two rings
    const a = i * Math.PI / 6;
    ctx.beginPath();
    ctx.moveTo(Math.cos(a) * r * 0.8, Math.sin(a) * r * 0.8);
    ctx.lineTo(Math.cos(a + 0.12) * r * 0.95, Math.sin(a + 0.12) * r * 0.95);
    ctx.stroke();
  }
  ctx.rotate(-t * 1.9);
  ctx.beginPath();                          // a six-pointed star inside
  for (let i = 0; i < 7; i++) { const a = i * Math.PI * 2 / 3; ctx[i ? 'lineTo' : 'moveTo'](Math.cos(a) * r * 0.55, Math.sin(a) * r * 0.55); }
  for (let i = 0; i < 4; i++) { const a = i * Math.PI * 2 / 3 + Math.PI; ctx[i ? 'lineTo' : 'moveTo'](Math.cos(a) * r * 0.55, Math.sin(a) * r * 0.55); }
  ctx.globalAlpha = 0.6;
  ctx.stroke();
  ctx.restore();
}

// Incoming enemy pieces: embers that grow and brighten as they near you.
function drawIncoming(now) {
  const theirs = PLAYER_COLORS[slot ^ 1];
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  for (const sp of spells.values()) {
    if (sp.caster === slot) continue;
    const t = now - sp.castAt;
    sp.pieces.forEach(([x, y, s], i) => {
      if (sp.fate[i] !== PIECE.FLYING) return;
      const k = Math.min(1, pieceTravel(t, s) / LANE_TRAVEL);
      if (k <= 0) return;
      const [px, py] = toPx(x, y), r = R.SPELL_RADIUS * unitPx() * (0.8 + 1.6 * k);
      const g = ctx.createRadialGradient(px, py, 0, px, py, r);
      g.addColorStop(0, k > 0.75 ? '#ffffff' : theirs.glow); g.addColorStop(0.4, theirs.css); g.addColorStop(1, 'transparent');
      ctx.globalAlpha = 0.25 + 0.75 * k;
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(px, py, r, 0, Math.PI * 2); ctx.fill();
    });
  }
  ctx.restore();
}

function draw(t) {
  if (!pad.width) return;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, pad.width, pad.height);
  if (!camMode) {            // no camera: a dark scrying glass instead
    const w = pad.width, h = pad.height;
    const g = ctx.createRadialGradient(w / 2, h * 0.45, 0, w / 2, h * 0.45, w * 0.75);
    g.addColorStop(0, '#1d1238');
    g.addColorStop(1, '#07040c');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  }
  if (!S || slot < 0) return;
  const mine = PLAYER_COLORS[slot];
  if (S.phase === 'duel') drawIncoming(net.serverNow());
  for (const st of myStrokes) strokePath(st, R.SPELL_RADIUS, mine.css, mine.glow);
  if (current) strokePath(current, R.SPELL_RADIUS, mine.css, mine.glow);
  if (shield && S.phase === 'duel') drawShield(shield, t);
  if (skeleton?.left) drawHand(skeleton.left, '#ffd77a', '#ffb020', false);
  if (skeleton?.right) drawHand(skeleton.right, mine.css, mine.glow, !!current);
  else if (cursor) {
    const [x, y] = toPx(...cursor);
    ctx.save(); ctx.strokeStyle = '#fff'; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.arc(x, y, current ? 7 : 12, 0, Math.PI * 2); ctx.stroke(); ctx.restore();
  }
  // a cast: a ring of light bursting outward from the middle
  const k = (performance.now() - castFlash) / 450;
  if (k >= 0 && k < 1) {
    const w = pad.width;
    ctx.save();
    ctx.globalAlpha = 1 - k;
    ctx.strokeStyle = mine.glow;
    ctx.shadowColor = mine.css;
    ctx.shadowBlur = 30;
    ctx.lineWidth = w * 0.03 * (1 - k);
    ctx.beginPath(); ctx.arc(w / 2, w / 2, w * (0.1 + 0.6 * k), 0, Math.PI * 2); ctx.stroke();
    ctx.restore();
  }
}

let lastHp = null;
function updateBars() {
  const p = me();
  if (!p) return;
  const avail = available(), mana = myMana();
  $('manaFill').style.width = (100 * avail / R.MANA_MAX) + '%';
  $('manaBound').style.left = (100 * avail / R.MANA_MAX) + '%';
  $('manaBound').style.width = (100 * Math.max(0, mana - avail) / R.MANA_MAX) + '%';
  $('manaBar').classList.toggle('empty', avail < R.MANA_PER_DOT);
  const hp = Math.max(0, myHp());
  const pct = (100 * hp / R.HP_MAX) + '%';
  $('hpFill').style.width = pct;
  $('hpLag').style.width = pct;              // trails behind the fill, showing the damage taken
  $('hpText').textContent = `${Math.ceil(hp)} / ${R.HP_MAX}`;
  $('hpBar').classList.toggle('low', hp > 0 && hp <= R.HP_MAX * 0.25);
  if (lastHp !== null && hp < lastHp - 0.01) {
    const bar = $('hpBar');
    bar.classList.remove('hit'); void bar.offsetWidth; bar.classList.add('hit');
  }
  lastHp = hp;
}

let lastFrame = performance.now();
function frame() {
  const now = performance.now();
  const dt = Math.min(0.05, (now - lastFrame) / 1000);
  lastFrame = now;
  keyboardShield(dt);
  updateBars();
  draw(now / 1000);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// Keep the screen awake where supported (needs HTTPS on most browsers; harmless otherwise).
async function wake() { try { await navigator.wakeLock?.request('screen'); } catch {} }
document.addEventListener('pointerdown', wake, { once: true });
// the lock (and, on iOS, the audio) is dropped whenever the tab is hidden: take them back on return
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { wake(); sfx.unlock(); } });

// for the test scripts
window.__phone = { wand, get strokes() { return myStrokes; }, get state() { return S; }, get camMode() { return camMode; }, get skeleton() { return skeleton; } };
