// Phone = wand. Real-time: draw a spell and cast it whenever you like, and hold a shield in front
// of your wizard. Input comes from hand tracking (camera mode, see hands.js) or, as a fallback,
// from touch / mouse / keyboard. Both feed the same small "wand" API below.

import { connect } from '/shared/net.js';
import {
  RULES as R, PIECE, canvasToPlane, planeToCanvas, strokeInk, drawingInk, truncateStroke, clampToPlane,
  pieceTravel, LANE_TRAVEL, PLAYER_COLORS,
} from '/shared/rules.js';

const $ = (id) => document.getElementById(id);
const pad = $('pad');
const ctx = pad.getContext('2d');

// ---------- identity ----------
// Storage can be missing or throw (private mode, sandboxed frames): fall back to memory.
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch {} },
};
let myId = store.get('inkcast.id');
if (!myId) { myId = Math.random().toString(36).slice(2) + Date.now().toString(36); store.set('inkcast.id', myId); }
$('nameInput').value = store.get('inkcast.name') || '';

let slot = -1;
let S = null;                 // latest full state from the server
let T = null;                 // latest tick (ink, hp, shields)
const spells = new Map();     // id -> spell (pieces, fate, caster, castAt)
let myStrokes = [];           // strokes drawn since the last cast (plane coords)
let current = null;           // stroke being drawn: array of points
let shield = null;            // my shield position [x, y] or null
let cursor = null;            // tracked fingertip (camera mode) [x, y]
let camMode = false;

const net = connect({
  hello: () => ({ t: 'hello', role: 'phone', id: myId, name: $('nameInput').value.trim() }),
  onStatus: (ok) => $('conn').classList.toggle('off', !ok),
  onMessage,
});

function onMessage(m) {
  if (m.t === 'welcome') { slot = m.slot; applyColors(); render(); }
  else if (m.t === 'state') onState(m);
  else if (m.t === 'spell') spells.set(m.spell.id, m.spell);
  else if (m.t === 'tick') {
    T = m;
    for (const [id, i, fate] of m.ev) { const sp = spells.get(id); if (sp) sp.fate[i] = fate; }
    if (slot >= 0 && m.ev.some(([id, , fate]) => fate === PIECE.HIT && spells.get(id)?.caster !== slot)) navigator.vibrate?.(25);
  }
}

const me = () => (S && slot >= 0 ? S.players[slot] : null);
const dueling = () => S && S.phase === 'duel' && slot >= 0;
const myInk = () => (T && slot >= 0 ? T.ink[slot] : me()?.ink ?? 0);
const myHp = () => (T && slot >= 0 && S?.phase === 'duel' ? T.hp[slot] : me()?.hp ?? R.HP_MAX);

function onState(s) {
  const prevPhase = S?.phase;
  S = s;
  spells.clear();
  for (const sp of s.spells || []) spells.set(sp.id, sp);
  if (prevPhase !== s.phase) {
    myStrokes = []; current = null;
    if (s.phase === 'intro') navigator.vibrate?.(40);
    if (s.phase === 'duel' && !camMode) wand.setShield(shield || [0, 1.3]);
  }
  if (slot >= 0 && !s.players[slot]) slot = -1;    // we were removed (server reset)
  applyColors();
  render();
}

// ---------- the wand API (used by touch/mouse/keyboard and by hands.js) ----------
const wand = {
  // Pen: start, extend and finish a stroke. Points are plane coordinates.
  penDown(p) {
    if (!dueling() || current) return;
    if (available() < R.INK_PER_DOT) { flashEmpty(); return; }
    current = [clampToPlane(p)];
  },
  penMove(p) {
    if (!current) return;
    p = clampToPlane(p);
    const last = current[current.length - 1];
    if (Math.hypot(p[0] - last[0], p[1] - last[1]) < 0.015) return;
    const budget = available() + strokeInk(current);
    const next = truncateStroke([...current, p], budget);
    if (next.length <= current.length) { flashEmpty(); return; }
    current.push(next[next.length - 1]);
  },
  penUp() {
    if (!current) return;
    if (dueling()) { myStrokes.push(current); net.send({ t: 'stroke', pts: current }); }
    current = null;
  },
  cast() {
    if (!dueling()) return;
    wand.penUp();
    if (!myStrokes.length) return;
    net.send({ t: 'cast' });
    myStrokes = [];
    navigator.vibrate?.(30);
  },
  clear() { current = null; myStrokes = []; net.send({ t: 'clear' }); },
  undo() { if (myStrokes.length) { myStrokes.pop(); net.send({ t: 'undo' }); } },
  setShield(p) { shield = p ? clampToPlane(p) : null; },
  setCursor(p) { cursor = p; },
  setHands(info) { showHands(info); },
  isDrawing: () => !!current,
};

// Ink left for drawing: the tank minus what is drawn but not yet cast.
function available() {
  return Math.max(0, myInk() - drawingInk(myStrokes) - (current ? strokeInk(current) : 0));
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
// First finger (or the left mouse button) draws. A second finger, or the right mouse button,
// positions the shield.
const touches = new Set();
let drawPointer = null;
function eventToPlane(e) {
  const r = pad.getBoundingClientRect();
  return canvasToPlane(slot, (e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
}
pad.addEventListener('pointerdown', (e) => {
  if (camMode || !dueling()) return;
  pad.setPointerCapture(e.pointerId);
  touches.add(e.pointerId);
  if (drawPointer === null && e.button !== 2) { drawPointer = e.pointerId; wand.penDown(eventToPlane(e)); }
  else wand.setShield(eventToPlane(e));
});
pad.addEventListener('pointermove', (e) => {
  if (camMode || !touches.has(e.pointerId)) return;
  if (e.pointerId === drawPointer) for (const ev of e.getCoalescedEvents ? e.getCoalescedEvents() : [e]) wand.penMove(eventToPlane(ev));
  else wand.setShield(eventToPlane(e));
});
function pointerEnd(e) {
  touches.delete(e.pointerId);
  if (e.pointerId === drawPointer) { drawPointer = null; wand.penUp(); }
}
pad.addEventListener('pointerup', pointerEnd);
pad.addEventListener('pointercancel', pointerEnd);
pad.addEventListener('contextmenu', (e) => e.preventDefault());

// ---------- fallback input: keyboard (test bench) ----------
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

// ---------- camera mode ----------
// ?fakehands swaps the camera for mouse-driven fake hands (test bench); same tracker, same rules.
let hands = null;
const FAKE = new URLSearchParams(location.search).has('fakehands');
const canUseCamera = FAKE || (!!(navigator.mediaDevices?.getUserMedia) && window.isSecureContext && window.self === window.top);
const CAM_LABEL = FAKE ? 'Fake hands' : 'Use camera';
$('camBtn').textContent = CAM_LABEL;
$('camBtn').classList.toggle('hidden', !canUseCamera);
// On plain HTTP the camera is blocked; if the game box offers HTTPS, point to its setup page.
if (!FAKE && !canUseCamera && !window.isSecureContext && window.self === window.top) {
  fetch('/api/info').then((r) => r.json()).then((info) => {
    if (!info.https) return;
    $('camBtn').textContent = 'Camera setup';
    $('camBtn').classList.remove('hidden');
    $('camBtn').onclick = () => { location.href = '/'; };
  }).catch(() => {});
}
$('camBtn').onclick = async () => {
  if (camMode) { hands?.stop(); hands = null; setCamMode(false); return; }
  $('camBtn').disabled = true;
  $('camBtn').textContent = FAKE ? 'Starting…' : 'Starting camera…';
  try {
    const opts = {
      video: $('cam'),
      canvas: $('fakeCam'),
      surface: pad,
      wand,
      toPlane: (u, v) => canvasToPlane(slot, u, v),     // u,v: position in the mirrored square preview
      onInfo: (txt) => { $('camInfo').textContent = txt; },
    };
    hands = FAKE ? await (await import('./fakehands.js')).startFakeHands(opts) : await (await import('./hands.js')).startHands(opts);
    setCamMode(true);
  } catch (err) {
    console.error(err);
    $('camInfo').textContent = '';
    $('hint').textContent = `Camera unavailable (${err.name || err.message}). Using touch controls.`;
    setCamMode(false, true);
  }
  $('camBtn').disabled = false;
};
function setCamMode(on, keepHint = false) {
  camMode = on;
  current = null;
  $(FAKE ? 'fakeCam' : 'cam').classList.toggle('hidden', !on);
  $('canvasWrap').classList.toggle('cam', on);
  $('hands').classList.toggle('hidden', !on);
  $('camBtn').classList.toggle('on', on);
  $('camBtn').textContent = on ? (FAKE ? 'Hands on' : 'Camera on') : CAM_LABEL;
  if (!on) { cursor = null; if (dueling()) wand.setShield(shield || [0, 1.3]); }
  render(keepHint);
}
function showHands({ right, left }) {
  const r = $('handR'), l = $('handL');
  r.classList.toggle('lost', !right);
  l.classList.toggle('lost', !left);
  r.textContent = right ? `Right hand: ${right}` : 'Right hand: not seen';
  l.textContent = left ? 'Left hand: shield up' : 'Left hand: not seen';
}

let emptyFlashUntil = 0;
function flashEmpty() {
  if (Date.now() < emptyFlashUntil) return;
  emptyFlashUntil = Date.now() + 600;
  navigator.vibrate?.(30);
  $('inkMeter').animate([{ transform: 'scale(1.15)' }, { transform: 'scale(1)' }], { duration: 300 });
}

// ---------- colors / layout ----------
function applyColors() {
  const c = PLAYER_COLORS[slot] || { css: '#b38cff', glow: '#d9c4ff' };
  document.documentElement.style.setProperty('--me', c.css);
  document.documentElement.style.setProperty('--me-glow', c.glow);
}

function resize() {
  const stage = $('stage');
  const w = stage.clientWidth - $('inkMeter').offsetWidth - 8;
  const h = stage.clientHeight;
  const size = Math.max(120, Math.floor(Math.min(w, h)));
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  $('canvasWrap').style.width = $('canvasWrap').style.height = size + 'px';
  pad.style.width = pad.style.height = size + 'px';
  pad.width = pad.height = Math.round(size * dpr);
  $('inkMeter').style.height = size + 'px';
}
new ResizeObserver(resize).observe($('stage'));

// ---------- buttons ----------
$('readyBtn').onclick = () => {
  const name = $('nameInput').value.trim();
  store.set('inkcast.name', name);
  if (slot < 0) return;
  net.send({ t: 'name', name });
  net.send({ t: 'ready', ready: !me()?.ready });
};
$('nameInput').addEventListener('change', () => {
  const name = $('nameInput').value.trim();
  store.set('inkcast.name', name);
  net.send({ t: 'name', name });
});
$('clearBtn').onclick = () => wand.clear();
$('castBtn').onclick = () => wand.cast();
$('rematchBtn').onclick = () => net.send({ t: 'rematch' });

// ---------- panels ----------
function show(id, on) { $(id).classList.toggle('hidden', !on); }

function render(keepHint = false) {
  const inLobby = !S || S.phase === 'lobby' || slot < 0;
  show('lobby', inLobby);
  show('play', !inLobby);
  const p = me();
  $('myName').textContent = p ? p.name : (slot < 0 && S ? 'Spectator' : 'Connecting…');
  if (inLobby) {
    const btn = $('readyBtn');
    btn.disabled = slot < 0;
    btn.classList.toggle('on', !!p?.ready);
    btn.textContent = p?.ready ? 'Ready ✓ (tap to cancel)' : "I'm ready";
    const other = S?.players?.[slot ^ 1];
    $('lobbyInfo').textContent = !S ? 'Connecting to the duel…'
      : slot < 0 ? 'Two sorcerers are already dueling. Watch the TV!'
      : !other ? 'Waiting for a rival to join…'
      : other.ready ? `${other.name} is ready!` : `${other.name} is preparing…`;
    return;
  }
  const opp = S.players[slot ^ 1];
  let phase = '', overlay = '';
  if (S.phase === 'intro') { phase = 'Get ready'; overlay = 'The duel begins…<small>Both of you cast whenever you like. Ink refills on its own.</small>'; }
  else if (S.phase === 'duel') phase = 'Duel!';
  else if (S.phase === 'gameover') {
    phase = 'Duel over';
    overlay = S.winner === -1 ? 'DRAW<small>You fell together.</small>'
      : S.winner === slot ? 'VICTORY!<small>Your rival is spent.</small>' : `DEFEAT<small>${opp?.name} wins.</small>`;
    if (p.rematch) overlay += '<small>Waiting for rematch…</small>';
  }
  $('phaseText').textContent = phase;
  $('overlayText').innerHTML = overlay;
  show('overlay', !!overlay);
  show('duelCtl', S.phase !== 'gameover');
  show('endCtl', S.phase === 'gameover');
  $('rematchBtn').disabled = !!p.rematch;
  if (!keepHint) {
    $('hint').textContent = camMode && FAKE
      ? 'Mouse = right hand · hold click: point (draw) · right-click / O: open (cast) · Shift+move or W A S D: left hand (shield) · L / H hide a hand'
      : camMode
      ? 'Point your right index finger to draw · open your hand to cast · hold up your left hand to shield'
      : (matchMedia('(pointer: coarse)').matches
        ? 'One finger draws · a second finger holds the shield · Cast! to fire'
        : 'Drag to draw · Space casts · W A S D / arrows or right-drag move the shield · C clears');
  }
}

// ---------- drawing ----------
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
  ctx.strokeStyle = ctx.fillStyle = color;
  ctx.lineWidth = radius * 2 * unitPx();
  ctx.shadowColor = glow;
  ctx.shadowBlur = radius * 3 * unitPx();
  ctx.beginPath();
  const [x0, y0] = toPx(...pts[0]);
  if (pts.length === 1) { ctx.arc(x0, y0, radius * unitPx(), 0, Math.PI * 2); ctx.fill(); }
  else { ctx.moveTo(x0, y0); for (let i = 1; i < pts.length; i++) ctx.lineTo(...toPx(...pts[i])); ctx.stroke(); }
  ctx.restore();
}

function drawBackdrop() {
  const w = pad.width, h = pad.height;
  if (camMode) {
    ctx.fillStyle = '#0c071855';            // the camera shows through
    ctx.fillRect(0, 0, w, h);
  } else {
    const g = ctx.createRadialGradient(w / 2, h * 0.45, 0, w / 2, h * 0.45, w * 0.75);
    g.addColorStop(0, '#1d1238');
    g.addColorStop(1, '#09050f');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  }
  const [, py] = toPx(0, 0);                // pedestal top
  ctx.fillStyle = '#9a7cff66';
  ctx.fillRect(0, py, w, 2);
}

// The hitbox (what incoming pieces must not reach) and a hint of the wizard inside it.
function drawHitbox(color) {
  const H = R.HITBOX;
  const [x0, y0] = toPx(-H.halfW, H.top), [x1, y1] = toPx(H.halfW, H.bottom);
  ctx.save();
  ctx.strokeStyle = color;
  ctx.globalAlpha = 0.55;
  ctx.setLineDash([8, 6]);
  ctx.lineWidth = 2;
  ctx.strokeRect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
  ctx.globalAlpha = 0.18;
  ctx.fillStyle = color;
  const [cx] = toPx(0, 0), [, top] = toPx(0, 2.5), [, base] = toPx(0, 0);
  ctx.beginPath();
  ctx.moveTo(cx - 0.42 * unitPx(), base); ctx.lineTo(cx + 0.42 * unitPx(), base); ctx.lineTo(cx, top); ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawShield(p) {
  const [x, y] = toPx(...p), r = R.SHIELD_RADIUS * unitPx();
  ctx.save();
  ctx.fillStyle = '#ffd84d33';
  ctx.strokeStyle = '#ffe9a0';
  ctx.lineWidth = 3;
  ctx.shadowColor = '#ffb020';
  ctx.shadowBlur = 16;
  ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  ctx.restore();
}

// Incoming enemy pieces: dots that grow and brighten as they near you.
function drawIncoming(now) {
  const theirs = PLAYER_COLORS[slot ^ 1];
  ctx.save();
  for (const sp of spells.values()) {
    if (sp.caster === slot) continue;
    const t = now - sp.castAt;
    sp.pieces.forEach(([x, y, s], i) => {
      if (sp.fate[i] !== PIECE.FLYING) return;
      const k = Math.min(1, pieceTravel(t, s) / LANE_TRAVEL);
      if (k <= 0) return;
      const [px, py] = toPx(x, y);
      ctx.globalAlpha = 0.25 + 0.75 * k;
      ctx.fillStyle = k > 0.75 ? '#ffffff' : theirs.css;
      ctx.beginPath(); ctx.arc(px, py, R.SPELL_RADIUS * unitPx() * (0.5 + k), 0, Math.PI * 2); ctx.fill();
    });
  }
  ctx.restore();
}

function draw() {
  if (!pad.width) return;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, pad.width, pad.height);
  drawBackdrop();
  if (!S || slot < 0) return;
  const mine = PLAYER_COLORS[slot];
  drawHitbox(mine.css);
  if (S.phase === 'duel') drawIncoming(net.serverNow());
  for (const st of myStrokes) strokePath(st, R.SPELL_RADIUS, '#fff', mine.css);
  if (current) strokePath(current, R.SPELL_RADIUS, '#fff', mine.css);
  if (shield && S.phase === 'duel') drawShield(shield);
  if (cursor) {
    const [x, y] = toPx(...cursor);
    ctx.save();
    ctx.strokeStyle = current ? '#ffffff' : '#ffffffaa';
    ctx.lineWidth = 3;
    ctx.beginPath(); ctx.arc(x, y, current ? 7 : 12, 0, Math.PI * 2); ctx.stroke();
    ctx.restore();
  }
}

function updateMeter() {
  const p = me();
  if (!p) return;
  const avail = available();
  const ink = myInk();
  $('inkFill').style.height = (100 * avail / R.INK_MAX) + '%';
  $('inkPending').style.bottom = (100 * avail / R.INK_MAX) + '%';
  $('inkPending').style.height = (100 * Math.max(0, ink - avail) / R.INK_MAX) + '%';
  $('inkText').textContent = Math.floor(avail);
  $('inkMeter').classList.toggle('empty', avail < R.INK_PER_DOT);
  const hp = myHp();
  $('hpFill').style.width = (100 * hp / R.HP_MAX) + '%';
  $('hpText').textContent = `${Math.ceil(hp)} HP`;
  $('phaseSub').textContent = S?.phase === 'duel' && myStrokes.length ? `${Math.ceil(drawingInk(myStrokes))} ink ready to cast` : '';
}

let lastFrame = performance.now();
function frame() {
  const now = performance.now();
  const dt = Math.min(0.05, (now - lastFrame) / 1000);
  lastFrame = now;
  keyboardShield(dt);
  updateMeter();
  draw();
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// Keep the screen awake where supported (needs HTTPS on most browsers; harmless otherwise).
async function wake() { try { await navigator.wakeLock?.request('screen'); } catch {} }
document.addEventListener('pointerdown', wake, { once: true });
