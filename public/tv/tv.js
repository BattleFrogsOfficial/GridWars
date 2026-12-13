// TV: renders the arena and follows the server's real-time duel.
// During a duel the screen is split: the left half looks over Crimson's shoulder, the right half
// over Azure's, so each player sees incoming spells head-on. Lobby and victory use one camera.

import * as THREE from 'three';
import { connect } from '/shared/net.js';
import { RULES as R, PLAYER_COLORS, PIECE, laneDir, playerZ } from '/shared/rules.js';
import { buildArena, Particles } from './scene.js';
import { Wizard } from './wizard.js';
import { loadModels } from './models.js';
import { Title } from './title.js';
import { Director } from './director.js';
import { SpellTrain, ShieldDisc } from './spell.js';
import { CastFX } from './fx.js';
import { sfx } from './sfx.js';
import { Victory } from './victory.js';
import { newStats, portrait, showResults, hideResults } from './results.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const LOW = params.get('q') === 'low';

// ---------- three.js setup ----------
const canvas = $('view');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: !LOW, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, LOW ? 0.75 : 1.5));
renderer.toneMapping = THREE.NoToneMapping;     // keep the saturated, painted colours
const scene = new THREE.Scene();

await loadModels();                   // the Blender-made models (public/tv/models)
const arena = await buildArena(scene, renderer, { low: LOW });
const particles = new Particles(scene, LOW ? 4000 : 9000);
const title = new Title();
const wizards = [new Wizard(0), new Wizard(1)];
for (const w of wizards) {
  scene.add(w.root);
  w.root.traverse((o) => { if (o.isMesh) o.castShadow = true; });
}
const shields = [0, 1].map((s) => new ShieldDisc(scene, particles, s));
const castFx = new CastFX(scene, particles, wizards);
const victory = new Victory({ scene, particles, wizards, pedestals: arena.pedestals, castFx, sfx });

// One camera per half plus a full-screen one; each eases toward a wanted pose.
function makeCam(fov) {
  const camera = new THREE.PerspectiveCamera(fov, 1, 0.1, 1200);
  return { camera, pos: new THREE.Vector3(0, 12, 20), look: new THREE.Vector3(0, 1, 0), wantPos: new THREE.Vector3(), wantLook: new THREE.Vector3(), shake: 0 };
}
const halfCams = [makeCam(58), makeCam(58)];
const fullCam = makeCam(50);
const directors = [new Director(0), new Director(1)];   // one per half (see directHalf)
window.__tv = { halfCams, fullCam, directors, wizards, get trains() { return trains; } };   // for the test scripts
// The world beyond the towers is pre-rendered from where each camera stands, so cameras cut to
// their spot (see stepCam) and then only sway or turn.

let W = 1, H = 1;
function resize() {
  W = window.innerWidth; H = window.innerHeight;
  renderer.setSize(W, H, false);
  fullCam.camera.aspect = W / H;
  fullCam.camera.updateProjectionMatrix();
  for (const c of halfCams) { c.camera.aspect = (W / 2) / H; c.camera.updateProjectionMatrix(); }
}
window.addEventListener('resize', resize);
resize();

// ---------- state ----------
let S = null;
let T = null;                          // latest tick
const trains = new Map();              // spell id -> SpellTrain
const lastCast = [-1e9, -1e9];         // server time of each player's latest cast
const hitAcc = [0, 0];                 // damage taken, gathered for the next popup
const blockAcc = [0, 0];
let popupTimer = 0;
let stats = newStats();                // the round's numbers, for the results card

const net = connect({
  hello: () => ({ t: 'hello', role: 'tv' }),
  onMessage,
});

function onMessage(m) {
  if (m.t === 'state') onState(m);
  else if (m.t === 'spell') addSpell(m.spell, true);
  else if (m.t === 'tick') onTick(m);
}

const name = (i) => S?.players?.[i]?.name || PLAYER_COLORS[i].name;
const split = () => S && (S.phase === 'intro' || S.phase === 'duel');

function clearTrains() { for (const tr of trains.values()) tr.dispose(); trains.clear(); }

// fresh: it came as its own 'spell' message, sent the moment it was cast. Spells first seen inside
// a state are ones already in the air when this screen (re)connected: drawn, but not counted or fanfared.
function addSpell(sp, fresh = false) {
  if (trains.has(sp.id)) return;
  // each piece's share of the spell's damage (the server keeps this to itself)
  sp.per = (sp.mana * R.DAMAGE_PER_MANA) / Math.max(1, sp.pieces.length);
  trains.set(sp.id, new SpellTrain(scene, particles, sp));
  lastCast[sp.caster] = Math.max(lastCast[sp.caster], sp.castAt);
  if (fresh) {
    const st = stats.p[sp.caster];
    st.casts++;
    st.pieces += sp.pieces.length;
    st.biggest = Math.max(st.biggest, Math.round(sp.mana));
    castFx.cast(sp.caster);
    sfx.cast(sp.caster);
    setTimeout(() => sfx.launch(sp.caster), R.CAST_HOLD * 1000);
  }
}

function onState(s) {
  const prev = S;
  S = s;
  if (!prev || prev.phase !== s.phase) enterPhase(s);
  for (const sp of s.spells || []) addSpell(sp);
  s.players.forEach((p, i) => shields[i].set(s.phase === 'duel' ? p?.shield : null));
  updateHud();
  updateLobby();
}

function onTick(m) {
  T = m;
  const now = net.serverNow();
  for (const [id, i, fate] of m.ev) {
    const tr = trains.get(id);
    if (!tr) continue;
    tr.spell.fate[i] = fate;
    tr.resolve(i, fate, now);
    const def = tr.caster ^ 1;
    if (fate === PIECE.HIT) { hitAcc[def] += tr.spell.per; sfx.hit(def, hitAcc[def]); stats.p[tr.caster].landed++; stats.p[tr.caster].dealt += tr.spell.per; }
    else if (fate === PIECE.BLOCKED) { blockAcc[def] += tr.spell.per; shields[def].flash(tr.piecePos(i, now, new THREE.Vector3())); sfx.block(def); stats.p[def].blocked++; }
    else if (fate === PIECE.COLLIDED) { sfx.collide(); stats.p[tr.caster].clashed++; }
  }
  if (S?.phase === 'duel') m.shields.forEach((p, i) => shields[i].set(p));
  for (const i of [0, 1]) {
    if (hitAcc[i] > 0) {
      wizards[i].hit(Math.min(1, hitAcc[i] / 12));
      halfCams[i].shake = Math.min(0.8, halfCams[i].shake + hitAcc[i] / 25);
    }
  }
  // Group a burst of hits into one number per player.
  if (!popupTimer && (hitAcc[0] || hitAcc[1] || blockAcc[0] || blockAcc[1])) popupTimer = setTimeout(flushPopups, 250);
  updateHud();
}

function flushPopups() {
  popupTimer = 0;
  for (const i of [0, 1]) {
    const head = new THREE.Vector3(0, 2.3, playerZ(i));
    if (hitAcc[i] >= 0.5) popup(`−${Math.round(hitAcc[i])}`, head, '', blockAcc[i] >= 0.5 ? `${Math.round(blockAcc[i])} blocked` : '');
    else if (blockAcc[i] >= 0.5) popup('Blocked!', head, 'block');
    hitAcc[i] = blockAcc[i] = 0;
  }
}

function enterPhase(s) {
  switch (s.phase) {
    case 'lobby':
      victory.stop();
      hideResults();
      clearTrains();
      for (const w of wizards) w.setState('idle');
      break;
    case 'intro':
      victory.stop();
      hideResults();
      clearTrains();
      for (const w of wizards) w.setState('idle');
      for (const d of directors) { d.shot = null; d.mode = ""; }   // start the duel cut straight behind each player
      announce('Duel!', 'Cast whenever you like · mana flows back on its own', '#a070ff', 3.2);
      sfx.gong();
      break;
    case 'duel':
      announce('Begin!', '', '#a070ff', 1.2);
      sfx.begin();
      stats = newStats();
      break;
    case 'gameover': {
      stats.end = Date.now();
      clearTrains();
      for (const sh of shields) sh.set(null);
      // portraits for the results card, taken before the final spell
      // (the casting sigils, light columns and fading shields would stand in front of the faces: hide them for the pictures)
      const fxParts = [...castFx.slots.flatMap((sl) => [sl.front, sl.floor, sl.column]), ...shields.map((sh) => sh.group)];
      const fxWas = fxParts.map((o) => o.visible);
      fxParts.forEach((o) => (o.visible = false));
      const pics = wizards.map((w) => portrait(renderer, scene, arena, w));
      fxParts.forEach((o, k) => (o.visible = fxWas[k]));
      const card = () => { if (S?.phase !== 'gameover') return; showResults({ winner: s.winner, names: [name(0), name(1)], hp: S.players.map((p) => p?.hp ?? 0), pics, stats }); sfx.fanfare(); };
      if (s.winner === -1) {
        for (const w of wizards) w.setState('ko');
        sfx.ko();
        setTimeout(card, 2600);
      } else {
        victory.onBack = card;
        victory.start(s.winner);
      }
      fullCam.pos.copy(halfCams[0].pos);
      break;
    }
  }
}

// Wizard poses follow what each player is doing right now.
function poseWizards(now) {
  if (S?.phase !== 'duel') { castFx.charge(0, 0); castFx.charge(1, 0); return; }
  for (const i of [0, 1]) {
    const draft = T?.draft?.[i] ?? 0;
    if (draft > 0 && !(castFx.slots[i].charge > 0)) sfx.charge(i);
    castFx.charge(i, draft);
    const since = (now - lastCast[i]) / 1000;
    const drafting = (T?.draft?.[i] ?? 0) > 0;
    const shielded = !!(T?.shields?.[i]);
    wizards[i].setState(since < R.CAST_HOLD ? 'summon' : since < R.CAST_HOLD + 0.5 ? 'launch' : drafting ? 'conjure' : shielded ? 'defend' : 'idle');
  }
}

// ---------- HUD ----------
function setMeter(el, value, max) {
  const pct = Math.max(0, Math.min(100, 100 * value / max)) + '%';
  el.querySelector('.fill').style.width = pct;
  const ghost = el.querySelector('.ghost');
  if (ghost) ghost.style.width = pct;
  el.querySelector('em').textContent = Math.ceil(value);
}

function updateHud() {
  if (!S) return;
  const showHud = !!split();
  $('hud').classList.toggle('hidden', !showHud);
  document.body.classList.toggle('split', !!split());
  S.players.forEach((p, i) => {
    const el = $('pl' + i);
    el.querySelector('.nm').textContent = p ? p.name : 'Waiting…';
    el.querySelector('.conn').textContent = p && !p.connected ? '⚠ wand lost' : '';
    const live = T && S.phase === 'duel';
    setMeter(el.querySelector('.hp'), live ? T.hp[i] : p?.hp ?? 0, R.HP_MAX);
    setMeter(el.querySelector('.mana'), live ? T.mana[i] : p?.mana ?? 0, R.MANA_MAX);
  });
}

let annTimer = 0;
function announce(main, sub, color, dur = 2) {
  const el = $('announce');
  $('annMain').textContent = main;
  $('annSub').textContent = sub || '';
  el.style.setProperty('--ann', color);
  el.style.setProperty('--dur', dur + 's');
  el.classList.remove('show');
  void el.offsetWidth;
  el.classList.add('show');
  clearTimeout(annTimer);
  annTimer = setTimeout(() => el.classList.remove('show'), dur * 1000);
}

// Show a number over a world point in every view where that point is on screen.
function popup(text, worldPos, cls, sub = '') {
  const views = split() ? halfCams.map((c, i) => [c.camera, i * 0.5, 0.5]) : [[fullCam.camera, 0, 1]];
  for (const [camera, x0, w] of views) {
    const v = worldPos.clone().project(camera);
    if (v.z > 1 || Math.abs(v.x) > 1 || Math.abs(v.y) > 1) continue;
    const el = document.createElement('div');
    el.className = 'popup ' + cls;
    el.textContent = text;
    if (sub) { const s = document.createElement('small'); s.textContent = sub; el.appendChild(s); }
    el.style.left = ((x0 + (v.x + 1) / 2 * w) * 100) + '%';
    el.style.top = ((1 - v.y) / 2 * 100) + '%';
    $('popups').appendChild(el);
    setTimeout(() => el.remove(), 2000);
  }
}

// ---------- lobby ----------
let joinLoaded = false;
async function loadJoin() {
  try {
    const j = await (await fetch('/api/join')).json();
    $('qr').innerHTML = j.svg;
    $('qr').title = j.url;
    joinLoaded = true;
  } catch { setTimeout(loadJoin, 2000); }
}
let lobbyCount = 0;
function updateLobby() {
  const inLobby = !S || S.phase === 'lobby';
  $('lobby').classList.toggle('hidden', !inLobby);
  if (!inLobby) return;
  if (!joinLoaded) loadJoin();
  if (!S) return;
  const n = S.players.filter((p) => p && p.connected).length;     // sorcerers in
  if (n > lobbyCount) sfx.join();
  lobbyCount = n;
  $('countN').textContent = n;
  $('count').classList.toggle('full', n === 2);
}
updateLobby();

// ---------- host keys ----------
// Sound starts by itself on the Pi (its kiosk browser allows autoplay); elsewhere on the first
// key or click.
sfx.tryAutoStart();
for (const ev of ['keydown', 'pointerdown']) window.addEventListener(ev, () => sfx.unlock(), { once: true });
window.addEventListener('keydown', (e) => {
  if (e.key === 'r' || e.key === 'R') net.send({ t: 'reset' });
  if (e.key === 'f' || e.key === 'F') document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.();
});

// ---------- camera director ----------
// Each half has its own director (director.js): the defence view from behind its player whenever
// something is coming at them, otherwise their own wizard face on.
function directHalf(c, s, t, now) {
  const r = s ^ 1, rivalSpells = [];
  let ownSpells = 0;
  for (const tr of trains.values()) {
    if (!tr.alive) continue;
    if (tr.caster === r) rivalSpells.push(tr.spell.castAt);
    else ownSpells++;
  }
  const d = directors[s];
  d.update(t, { phase: S?.phase, forming: (T?.draft?.[r] || 0) > 0, rivalSpells, ownSpells, now });
  c.camera.position.copy(d.pos);
  if (c.shake > 0) {
    c.camera.position.x += (Math.random() - 0.5) * c.shake * 0.4;
    c.camera.position.y += (Math.random() - 0.5) * c.shake * 0.4;
  }
  c.camera.lookAt(d.look);
  if (c.camera.fov !== d.fov) { c.camera.fov = d.fov; c.camera.updateProjectionMatrix(); }
}

const vcam = { pos: new THREE.Vector3(), look: new THREE.Vector3(), fov: 50, shake: 0, view: '' };
function directFull(c, t) {
  if (victory.active) {             // the victory sequence directs its own shots
    victory.camera(vcam);
    c.view = vcam.view;
    c.wantPos.copy(vcam.pos);
    c.wantLook.copy(vcam.look);
    if (c.camera.fov !== vcam.fov) { c.camera.fov = vcam.fov; c.camera.updateProjectionMatrix(); }
    c.shake = Math.max(c.shake, vcam.shake);
    return 14;
  }
  if (c.camera.fov !== 50) { c.camera.fov = 50; c.camera.updateProjectionMatrix(); }
  // Each mode has a fixed spot (its panorama was rendered from there) and only turns.
  if (S?.phase === 'gameover' && S.winner !== -1) {
    // in front of the winner, slowly panning across them
    const s = S.winner, z = playerZ(s), f = laneDir(s);
    c.view = `win${s}`;
    c.wantPos.set(0, 2.6, z + f * 6);
    c.wantLook.set(Math.sin(t * 0.3) * 1.2, 2.0, z);
    return 1.6;
  }
  // lobby: high over the lake, gazing out at the horizon and turning slowly all the way round,
  // so the title hangs in the night sky over the mountains
  const a = t * 0.06;
  c.view = 'lobby';
  c.wantPos.set(0, 7, 0);
  c.wantLook.set(Math.sin(a) * 10, 7 - 0.35, -Math.cos(a) * 10);
  return 1;
}

function stepCam(c, lerp, dt) {
  const k = 1 - Math.exp(-lerp * dt);
  if (c.view !== c.lastView) {            // a new spot: cut straight there, as the backdrop does
    c.pos.copy(c.wantPos);
    c.look.copy(c.wantLook);
    c.lastView = c.view;
  }
  c.pos.lerp(c.wantPos, k);
  c.look.lerp(c.wantLook, k);
  c.camera.position.copy(c.pos);
  if (c.shake > 0) {
    c.camera.position.x += (Math.random() - 0.5) * c.shake * 0.4;
    c.camera.position.y += (Math.random() - 0.5) * c.shake * 0.4;
  }
  c.camera.lookAt(c.look);
}

// ---------- main loop ----------
let lastFrame = performance.now();
const t0 = lastFrame;
function frame() {
  const nowMs = performance.now();
  const dt = Math.min(0.05, (nowMs - lastFrame) / 1000);
  lastFrame = nowMs;
  const t = (nowMs - t0) / 1000;
  const now = net.serverNow();
  for (const [id, tr] of trains) {
    tr.alive = tr.update(now, dt);
    if (!tr.alive && now - tr.spell.castAt > 1000) { tr.dispose(); trains.delete(id); }
  }
  poseWizards(now);
  for (const s of shields) s.update(t, dt);
  castFx.update(t, dt);
  victory.update(t, dt, renderer.domElement.height);
  arena.pedestals.forEach((p, i) => p.update(t, S?.phase === 'duel' && now - lastCast[i] < 1500));
  for (const w of wizards) w.update(t, dt);
  arena.update(t);
  particles.update(dt, renderer.domElement.height);

  if (split()) {
    renderer.setScissorTest(true);
    halfCams.forEach((c, s) => {
      c.shake = Math.max(0, c.shake - dt * 1.5);
      directHalf(c, s, t, now);
      const x = s * Math.floor(W / 2), w = s ? W - Math.floor(W / 2) : Math.floor(W / 2);
      renderer.setViewport(x, 0, w, H);
      renderer.setScissor(x, 0, w, H);
      arena.setView(c.camera);
      renderer.render(scene, c.camera);
    });
    renderer.setScissorTest(false);
  } else {
    stepCam(fullCam, directFull(fullCam, t), dt);
    renderer.setViewport(0, 0, W, H);
    fullCam.shake = Math.max(0, fullCam.shake - dt * 1.5);
    arena.setView(fullCam.camera);
    renderer.render(scene, fullCam.camera);
    if (fullCam.view === 'lobby' && (!S || S.phase === 'lobby')) {    // title screen: veil + 3D title on top
      title.update(t, W / H);
      title.render(renderer);
    }
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
