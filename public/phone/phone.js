// Phone = wand. Draws attack spells and shields, moves the sorcerer while defending.

import { connect } from '/shared/net.js';
import {
  RULES as R, canvasToPlane, planeToCanvas, strokeInk, strokeLength, drawingInk, truncateStroke,
  BODY, PLAYER_COLORS, flightProgress, isFrozen,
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
let S = null;                 // latest server state
let myStrokes = [];           // attack drawing (plane coords)
let current = null;           // stroke being drawn {pts, pointerId}
let shieldStrokes = [];       // shield strokes this defense
let shieldInkUsed = 0;
let shieldSendIdx = 0;        // how many points of the current shield stroke were sent
let localX = 0;               // predicted own position while defending
let moveDir = 0;
let serverShields = null;
let lastResult = null;
let flightInk = 0;             // own ink when the defense window opened
let attackPowers = { instant: false, mirror: false };   // offense power-ups toggled for this cast

const net = connect({
  hello: () => ({ t: 'hello', role: 'phone', id: myId, name: $('nameInput').value.trim() }),
  onStatus: (ok) => $('conn').classList.toggle('off', !ok),
  onMessage,
});

function onMessage(m) {
  if (m.t === 'welcome') { slot = m.slot; applyColors(); render(); }
  else if (m.t === 'state') onState(m);
  else if (m.t === 'pos' && S) {
    m.x.forEach((x, i) => { if (S.players[i]) S.players[i].x = x; });
    if (S.phase === 'flight' && slot === defender()) localX += (S.players[slot].x - localX) * 0.35;
  } else if (m.t === 'shields' && S) {
    serverShields = m.strokes;
    m.ink.forEach((v, i) => { if (S.players[i]) S.players[i].ink = v; });
  }
}

const attacker = () => S.attacker;
const defender = () => S.attacker ^ 1;
const me = () => (S && slot >= 0 ? S.players[slot] : null);
const isAttacking = () => S && S.phase === 'attack' && slot === attacker();
const isDefending = () => S && S.phase === 'flight' && slot === defender();

function onState(s) {
  const prev = S;
  S = s;
  if (!prev || prev.phase !== s.phase || prev.turn !== s.turn) {
    // Entering a new phase.
    current = null;
    if (s.phase === 'attack') { myStrokes = []; attackPowers = { instant: false, mirror: false }; }
    if (s.phase === 'flight') {
      shieldStrokes = []; shieldInkUsed = 0; serverShields = null; moveDir = 0;
      localX = s.players[slot]?.x || 0;
      flightInk = s.players[slot]?.ink || 0;
      if (slot === defender()) navigator.vibrate?.([60, 40, 60]);
    }
    if (s.phase === 'impact') {
      lastResult = s.result;
      if (slot === defender() && s.result?.damage > 0) navigator.vibrate?.(Math.min(600, 80 + s.result.damage * 8));
    }
    if (s.phase === 'intro') navigator.vibrate?.(40);
    setMove(0);
  }
  if (slot >= 0 && !s.players[slot]) slot = -1;    // we were removed (server reset)
  applyColors();
  render();
}

// ---------- colors ----------
function applyColors() {
  const c = PLAYER_COLORS[slot] || { css: '#b38cff', glow: '#d9c4ff' };
  document.documentElement.style.setProperty('--me', c.css);
  document.documentElement.style.setProperty('--me-glow', c.glow);
}

// ---------- layout ----------
function resize() {
  const stage = $('stage');
  const w = stage.clientWidth - $('inkMeter').offsetWidth - 8;
  const h = stage.clientHeight;
  const size = Math.max(120, Math.floor(Math.min(w, h)));
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  pad.style.width = pad.style.height = size + 'px';
  pad.width = pad.height = Math.round(size * dpr);
  $('inkMeter').style.height = size + 'px';
  draw();
}
new ResizeObserver(resize).observe($('stage'));

// ---------- ink ----------
function availableInk() {
  const p = me();
  if (!p) return 0;
  if (isAttacking()) return Math.max(0, p.ink - drawingInk(myStrokes) - (current ? strokeInk(current.pts) : 0));
  if (isDefending()) {
    // Server ink already includes shield points it has received; use our local tally from launch.
    return Math.max(0, flightInk - shieldInkUsed);
  }
  return p.ink;
}

function updateMeter() {
  const p = me();
  if (!p) return;
  const avail = availableInk();
  $('inkFill').style.height = (100 * avail / R.INK_MAX) + '%';
  const pending = isAttacking() ? p.ink - avail : 0;
  $('inkPending').style.bottom = (100 * avail / R.INK_MAX) + '%';
  $('inkPending').style.height = (100 * pending / R.INK_MAX) + '%';
  $('inkText').textContent = Math.floor(avail);
  $('inkMeter').classList.toggle('empty', avail < R.INK_PER_DOT);
  $('hpFill').style.width = (100 * p.hp / R.HP_MAX) + '%';
  $('hpText').textContent = `${Math.ceil(p.hp)} HP`;
}

// ---------- drawing input ----------
function eventToPlane(e) {
  const r = pad.getBoundingClientRect();
  return canvasToPlane(slot, (e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
}

pad.addEventListener('pointerdown', (e) => {
  if (current || !(isAttacking() || isDefending())) return;
  if (availableInk() < R.INK_PER_DOT) { flashEmpty(); return; }
  pad.setPointerCapture(e.pointerId);
  current = { pointerId: e.pointerId, pts: [eventToPlane(e)] };
  if (isDefending()) {
    shieldStrokes.push(current.pts);
    shieldSendIdx = 0;
    shieldInkUsed += R.INK_PER_DOT;
    flushShield();
  }
  draw();
});

pad.addEventListener('pointermove', (e) => {
  if (!current || e.pointerId !== current.pointerId) return;
  const events = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
  for (const ev of events) {
    const p = eventToPlane(ev);
    const last = current.pts[current.pts.length - 1];
    const seg = Math.hypot(p[0] - last[0], p[1] - last[1]);
    if (seg < 0.015) continue;
    if (isAttacking()) {
      const budget = availableInk() + strokeInk(current.pts);
      const next = truncateStroke([...current.pts, p], budget);
      if (next.length <= current.pts.length) { flashEmpty(); break; }
      current.pts.push(next[next.length - 1]);
    } else if (isDefending()) {
      const avail = availableInk();
      const cost = seg * R.INK_PER_UNIT;
      if (avail <= 0.001) { flashEmpty(); break; }
      if (cost > avail) {
        const t = avail / cost;
        current.pts.push([last[0] + (p[0] - last[0]) * t, last[1] + (p[1] - last[1]) * t]);
        shieldInkUsed += avail;
        break;
      }
      current.pts.push(p);
      shieldInkUsed += cost;
    }
  }
  draw();
});

function endStroke(e) {
  if (!current || (e && e.pointerId !== current.pointerId)) return;
  if (isAttacking() && current.pts.length) {
    myStrokes.push(current.pts);
    net.send({ t: 'stroke', pts: current.pts });
  }
  if (isDefending()) flushShield();
  current = null;
  draw();
}
pad.addEventListener('pointerup', endStroke);
pad.addEventListener('pointercancel', endStroke);

// Stream shield points so the TV shows the shield as it is drawn.
function flushShield() {
  if (!isDefending() || !current) return;
  const id = shieldStrokes.length - 1;
  const pts = current.pts.slice(shieldSendIdx);
  if (!pts.length) return;
  shieldSendIdx = current.pts.length;
  net.send({ t: 'shield', id, pts });
}
setInterval(flushShield, 40);

let emptyFlashUntil = 0;
function flashEmpty() {
  if (Date.now() < emptyFlashUntil) return;
  emptyFlashUntil = Date.now() + 600;
  navigator.vibrate?.(30);
  $('inkMeter').animate([{ transform: 'scale(1.15)' }, { transform: 'scale(1)' }], { duration: 300 });
}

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
$('undoBtn').onclick = () => { if (!isAttacking()) return; myStrokes.pop(); net.send({ t: 'undo' }); draw(); };
$('clearBtn').onclick = () => { if (!isAttacking()) return; myStrokes = []; net.send({ t: 'clear' }); draw(); };
$('castBtn').onclick = () => {
  if (!isAttacking()) return;
  if (current) endStroke();
  net.send({ t: 'submit', ...attackPowers });
};

// ---------- power-ups ----------
const POWER_HELP = {
  instant: 'rival gets 25% less time', mirror: 'free mirrored copy',
  ultra: 'blocks everything', freeze: `+${R.FREEZE_TIME}s to react`,
};
function powerLeft(kind) { return me()?.powers?.[kind] ?? 0; }
for (const kind of ['instant', 'mirror']) {
  $('pw-' + kind).onclick = () => {
    if (!isAttacking() || powerLeft(kind) > 0) return;
    attackPowers[kind] = !attackPowers[kind];
    render();
  };
}
function useDefense(kind) {
  if (!isDefending() || powerLeft(kind) > 0) return;
  if (kind === 'ultra' && S.ultra) return;
  if (kind === 'freeze' && S.freezeStart) return;
  net.send({ t: 'power', kind });
  navigator.vibrate?.(50);
}
$('pw-ultra').onclick = () => useDefense('ultra');
$('pw-freeze').onclick = () => useDefense('freeze');

function updatePowers() {
  for (const kind of ['instant', 'mirror', 'ultra', 'freeze']) {
    const btn = $('pw-' + kind), left = powerLeft(kind);
    const offense = kind === 'instant' || kind === 'mirror';
    const active = offense ? attackPowers[kind] : (kind === 'ultra' ? S?.ultra : !!S?.freezeStart) && S?.phase === 'flight';
    btn.disabled = !active && (left > 0 || (offense ? !isAttacking() : !isDefending()));
    if (offense) btn.setAttribute('aria-pressed', String(!!attackPowers[kind]));
    else btn.classList.toggle('used', !!active);
    btn.querySelector('small').textContent = active ? (offense ? 'on · ' + POWER_HELP[kind] : 'active!')
      : left > 0 ? `ready in ${left} turn${left === 1 ? '' : 's'}` : POWER_HELP[kind];
  }
}
$('rematchBtn').onclick = () => net.send({ t: 'rematch' });

// dir is screen-space (-1 = left button). Slot 1 faces the other way, so its world direction flips.
function setMove(dir) {
  if (dir === moveDir) return;
  moveDir = dir;
  net.send({ t: 'move', dir: dir * (slot === 1 ? -1 : 1) });
}
function holdButton(btn, dir) {
  const down = (e) => { e.preventDefault(); btn.setPointerCapture?.(e.pointerId); if (isDefending()) setMove(dir); };
  const up = () => { if (moveDir === dir) setMove(0); };
  btn.addEventListener('pointerdown', down);
  btn.addEventListener('pointerup', up);
  btn.addEventListener('pointercancel', up);
  btn.addEventListener('lostpointercapture', up);
}
holdButton($('leftBtn'), -1);
holdButton($('rightBtn'), 1);
// Keyboard (desktop testing): ← → or A / D move while you draw the shield with the mouse.
const KEY_DIR = { ArrowLeft: -1, a: -1, A: -1, ArrowRight: 1, d: 1, D: 1 };
window.addEventListener('keydown', (e) => {
  if (e.key === '1') useDefense('ultra');
  if (e.key === '2') useDefense('freeze');
  const d = KEY_DIR[e.key];
  if (!d || e.repeat || !isDefending()) return;
  e.preventDefault();
  setMove(d);
});
window.addEventListener('keyup', (e) => { if (KEY_DIR[e.key] === moveDir) setMove(0); });

// ---------- UI text / panels ----------
function show(id, on) { $(id).classList.toggle('hidden', !on); }

function render() {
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
    updateMeter();
    return;
  }

  const opp = S.players[slot ^ 1];
  const atk = slot === S.attacker;
  let phase = '', overlay = '';
  switch (S.phase) {
    case 'intro': phase = 'The duel begins'; overlay = `${atk ? 'You strike first!' : `${opp?.name} strikes first.`}<small>Draw spells on this pad. Watch them come alive on the TV.</small>`; break;
    case 'attack':
      if (atk) phase = S.regen > 0 ? `Your turn · +${Math.round(S.regen)} ink` : 'Your turn · draw a spell';
      else { phase = `${opp?.name} is conjuring`; overlay = `Your rival is drawing a spell…<small>When it flies at you, you get ${R.DEFENSE_TIME} seconds to draw a shield and dodge.</small>`; }
      break;
    case 'summon': {
      const tags = [S.spell?.instant && `Instant: only ${(R.DEFENSE_TIME * R.INSTANT_FACTOR).toFixed(1)}s to react!`, S.spell?.mirror && 'Mirrored spell!'].filter(Boolean);
      phase = atk ? 'Your spell awakens' : 'Incoming!';
      overlay = atk ? 'Look at the TV!' : `Brace yourself…<small>${tags.join(' ') || 'Get a finger on the pad.'}</small>`;
      break;
    }
    case 'flight': phase = atk ? 'Spell in flight' : S.ultra ? 'ULTRA BLOCK!' : 'SHIELD! DODGE!'; if (atk) overlay = 'Look at the TV!'; break;
    case 'impact': {
      const r = S.result || {};
      phase = 'Impact';
      if (r.fizzle) overlay = atk ? 'Your spell fizzled…' : 'Their spell fizzled!';
      else if (r.ultra) overlay = atk ? 'Ultra Blocked!<small>Not a drop got through.</small>' : 'Ultra Block!<small>No damage taken.</small>';
      else if (r.damage > 0) overlay = atk ? `Hit! ${Math.round(r.damage)} damage` : `Ouch! −${Math.round(r.damage)} HP`;
      else if (r.blockedInk > 0) overlay = atk ? 'Blocked!' : 'Blocked!';
      else overlay = atk ? 'Missed!' : 'Dodged!';
      if (!r.fizzle && r.blockedInk > 0 && r.damage > 0) overlay += `<small>${Math.round(r.blockedInk * R.DAMAGE_PER_INK)} damage was shielded</small>`;
      break;
    }
    case 'gameover': phase = 'Duel over'; overlay = S.winner === slot ? 'VICTORY!<small>Your rival is spent.</small>' : `DEFEAT<small>${opp?.name} wins.</small>`; if (p.rematch) overlay += '<small>Waiting for rematch…</small>'; break;
  }
  $('phaseText').textContent = phase;
  $('overlayText').innerHTML = overlay;
  show('overlay', !!overlay);
  show('attackCtl', S.phase === 'attack' && atk);
  show('defendCtl', S.phase === 'flight' && !atk || (S.phase === 'summon' && !atk));
  show('endCtl', S.phase === 'gameover');
  $('rematchBtn').disabled = !!p.rematch;
  $('castBtn').disabled = !isAttacking();
  updatePowers();
  updateMeter();
  draw();
}

// ---------- canvas drawing ----------
function toPx(x, y) {
  const [u, v] = planeToCanvas(slot, x, y);
  return [u * pad.width, v * pad.height];
}
const unitPx = () => pad.width / R.PLANE_W;

function strokePath(pts, radius, color, glow, alpha = 1) {
  if (!pts.length) return;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.lineCap = ctx.lineJoin = 'round';
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = radius * 2 * unitPx();
  ctx.shadowColor = glow;
  ctx.shadowBlur = radius * 3 * unitPx();
  ctx.beginPath();
  const [x0, y0] = toPx(...pts[0]);
  if (pts.length === 1) { ctx.arc(x0, y0, radius * unitPx(), 0, Math.PI * 2); ctx.fill(); }
  else {
    ctx.moveTo(x0, y0);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(...toPx(...pts[i]));
    ctx.stroke();
  }
  ctx.restore();
}

function drawWizard(x, color, alpha) {
  const B = BODY;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.fillStyle = color;
  ctx.shadowColor = color;
  ctx.shadowBlur = 0.15 * unitPx();
  ctx.beginPath();
  ctx.moveTo(...toPx(x - B.robeHalfBottom, 0));
  ctx.lineTo(...toPx(x + B.robeHalfBottom, 0));
  ctx.lineTo(...toPx(x + B.robeHalfTop, B.robeTop));
  ctx.lineTo(...toPx(x - B.robeHalfTop, B.robeTop));
  ctx.closePath();
  ctx.fill();
  ctx.beginPath();
  const [hx, hy] = toPx(x, B.headY);
  ctx.arc(hx, hy, B.headR * unitPx(), 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(...toPx(x - B.hatHalf, B.hatBase));
  ctx.lineTo(...toPx(x + B.hatHalf, B.hatBase));
  ctx.lineTo(...toPx(x, B.hatTip));
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawBackdrop() {
  const w = pad.width, h = pad.height;
  const g = ctx.createRadialGradient(w / 2, h * 0.45, 0, w / 2, h * 0.45, w * 0.75);
  g.addColorStop(0, '#1d1238');
  g.addColorStop(1, '#09050f');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  // faint rune grid
  ctx.strokeStyle = '#ffffff0d';
  ctx.lineWidth = 1;
  for (let i = 1; i < 8; i++) {
    ctx.beginPath(); ctx.moveTo(i * w / 8, 0); ctx.lineTo(i * w / 8, h); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, i * h / 8); ctx.lineTo(w, i * h / 8); ctx.stroke();
  }
  // pedestal top
  const [, py] = toPx(0, 0);
  const [lx] = toPx(-(R.X_LIMIT + 0.5) * (slot === 1 ? -1 : 1), 0);
  const [rx] = toPx((R.X_LIMIT + 0.5) * (slot === 1 ? -1 : 1), 0);
  const pg = ctx.createLinearGradient(0, py, 0, h);
  pg.addColorStop(0, '#3a2c5c');
  pg.addColorStop(1, '#120b22');
  ctx.fillStyle = pg;
  ctx.fillRect(Math.min(lx, rx), py, Math.abs(rx - lx), h - py);
  ctx.fillStyle = '#9a7cff55';
  ctx.fillRect(Math.min(lx, rx), py, Math.abs(rx - lx), 2);
}

function draw() {
  updateMeter();
  if (!pad.width) return;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, pad.width, pad.height);
  drawBackdrop();
  if (!S || slot < 0) return;
  const mine = PLAYER_COLORS[slot], theirs = PLAYER_COLORS[slot ^ 1];
  const opp = S.players[slot ^ 1];

  if (S.phase === 'attack' && slot === S.attacker) {
    // Aim: the rival's silhouette where they stand right now.
    if (opp) drawWizard(opp.x, theirs.css, 0.28);
    const all = current ? [...myStrokes, current.pts] : myStrokes;
    if (attackPowers.mirror) {
      // centre line + the free mirrored copy
      ctx.save(); ctx.strokeStyle = '#ffffff40'; ctx.setLineDash([6, 6]); ctx.lineWidth = 1.5;
      const [cx] = toPx(0, 0); ctx.beginPath(); ctx.moveTo(cx, 0); ctx.lineTo(cx, pad.height); ctx.stroke(); ctx.restore();
      for (const st of all) strokePath(st.map(([x, y]) => [-x, y]), R.SPELL_RADIUS, '#fff', mine.css, 0.45);
    }
    for (const st of all) strokePath(st, R.SPELL_RADIUS, '#fff', mine.css);
  } else if (S.phase === 'flight' || S.phase === 'impact' || S.phase === 'summon') {
    const defending = slot === defender();
    const myX = S.phase === 'flight' && defending ? localX : S.players[slot].x;
    if (defending) drawWizard(myX, mine.css, 0.85);
    else if (opp) drawWizard(opp.x, theirs.css, 0.5);
    const spell = S.spell?.strokes || [];
    if (S.phase !== 'summon' || !defending) {
      // Incoming spell grows brighter as it approaches.
      let a = 1;
      if (S.phase === 'flight') a = 0.35 + 0.65 * Math.min(1, flightProgress(net.serverNow(), S));
      const status = S.phase === 'impact' ? S.result?.status : null;
      spell.forEach((st, si) => {
        if (!status) { strokePath(st.samples, R.SPELL_RADIUS, '#fff', (defending ? theirs : mine).css, a); return; }
        st.samples.forEach((pt, i) => {
          const s = status[si]?.[i];
          strokePath([pt], R.SPELL_RADIUS * 1.1, s === 2 ? '#ff3030' : s === 1 ? '#ffe680' : '#ffffff', '#000', s === 0 ? 0.25 : 0.95);
        });
      });
    }
    const shields = (S.phase === 'flight' && defending) ? shieldStrokes : (serverShields || S.shields || []);
    for (const st of shields) strokePath(st, R.SHIELD_RADIUS, '#fff6c0cc', '#ffd84d', 0.85);
    if (S.ultra && (S.phase === 'flight' || S.phase === 'impact')) {
      ctx.save();
      ctx.fillStyle = '#ffcf4033';
      ctx.fillRect(0, 0, pad.width, pad.height);
      ctx.strokeStyle = '#ffe08a'; ctx.lineWidth = 6; ctx.shadowColor = '#ffb020'; ctx.shadowBlur = 20;
      ctx.strokeRect(4, 4, pad.width - 8, pad.height - 8);
      ctx.restore();
    }
    if (S.phase === 'flight' && isFrozen(net.serverNow(), S)) {
      ctx.save();
      ctx.fillStyle = '#7fd8ff26';
      ctx.fillRect(0, 0, pad.width, pad.height);
      ctx.fillStyle = '#d8f6ff'; ctx.font = `bold ${Math.round(pad.width * 0.07)}px sans-serif`; ctx.textAlign = 'center';
      ctx.fillText('TIME FROZEN', pad.width / 2, pad.height * 0.1);
      ctx.restore();
    }
  } else if (opp) {
    drawWizard(S.players[slot].x, mine.css, 0.35);
  }
}

// ---------- timers ----------
function tick() {
  if (S && S.phaseEndsAt) {
    const left = Math.max(0, S.phaseEndsAt - net.serverNow());
    const total = S.phaseEndsAt - S.phaseStart;
    const showTimer = S.phase === 'attack' || S.phase === 'flight';
    const frozen = S.phase === 'flight' && isFrozen(net.serverNow(), S);
    $('timerText').textContent = !showTimer ? '' : frozen ? `frozen ${((S.freezeEnd - net.serverNow()) / 1000).toFixed(1)}s`
      : (S.phase === 'flight' ? (left / 1000).toFixed(1) : Math.ceil(left / 1000)) + 's';
    $('timerFill').style.width = showTimer ? (100 * left / total) + '%' : '0';
    $('timerBar').classList.toggle('urgent', showTimer && left < (S.phase === 'flight' ? 1000 : 5000));
  } else {
    $('timerText').textContent = '';
    $('timerFill').style.width = '0';
  }
  if (isDefending()) {
    const dt = 1 / 60;
    localX = Math.max(-R.X_LIMIT, Math.min(R.X_LIMIT, localX + moveDir * (slot === 1 ? -1 : 1) * R.MOVE_SPEED * dt));
    updatePowers();
    draw();
  } else if (S?.phase === 'flight') draw();
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);

// Keep the screen awake where supported (needs HTTPS on most browsers; harmless otherwise).
async function wake() { try { await navigator.wakeLock?.request('screen'); } catch {} }
document.addEventListener('pointerdown', wake, { once: true });
