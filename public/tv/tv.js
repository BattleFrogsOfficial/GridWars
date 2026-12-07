// TV: renders the arena, follows the server's duel state, and directs the camera.

import * as THREE from 'three';
import { connect } from '/shared/net.js';
import { RULES as R, PLAYER_COLORS, flightProgress, isFrozen } from '/shared/rules.js';
import { buildArena, Particles } from './scene.js';
import { Wizard } from './wizard.js';
import { SpellFX, ShieldFX, UltraWall, laneDir, playerZ } from './spell.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const LOW = params.get('q') === 'low';

// ---------- three.js setup ----------
const canvas = $('view');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: !LOW, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, LOW ? 0.75 : 1.5));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.15;
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 1200);
camera.position.set(16, 7, 0);

const arena = buildArena(scene);
const particles = new Particles(scene, LOW ? 4000 : 9000);
const wizards = [new Wizard(0), new Wizard(1)];
for (const w of wizards) scene.add(w.root);

function resize() {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize);
resize();

// ---------- state ----------
let S = null;
let spellFX = null;
let shieldFX = null;
let ultraFX = null;
let shake = 0;

const net = connect({
  hello: () => ({ t: 'hello', role: 'tv' }),
  onMessage,
});

function onMessage(m) {
  if (m.t === 'state') onState(m);
  else if (m.t === 'pos' && S) m.x.forEach((x, i) => { if (S.players[i]) { S.players[i].x = x; wizards[i].targetX = x; } });
  else if (m.t === 'shields' && S) {
    S.shields = m.strokes;
    m.ink.forEach((v, i) => { if (S.players[i]) S.players[i].ink = v; });
    if (shieldFX) shieldFX.setStrokes(m.strokes);
    updateHud();
  }
}

const name = (i) => S?.players?.[i]?.name || PLAYER_COLORS[i].name;

function onState(s) {
  const prev = S;
  S = s;
  const entered = !prev || prev.phase !== s.phase || prev.turn !== s.turn;
  s.players.forEach((p, i) => { if (p) wizards[i].targetX = p.x; });
  if (entered) enterPhase(s, prev);
  else powersChanged(s, prev);
  updateHud();
  updateLobby();
}

function clearFX() {
  spellFX?.dispose(); spellFX = null;
  shieldFX?.dispose(); shieldFX = null;
  ultraFX?.dispose(); ultraFX = null;
}

// Defensive power-ups fired during the flight.
function powersChanged(s, prev) {
  if (s.phase !== 'flight' || !prev) return;
  const def = s.attacker ^ 1;
  if (s.ultra && !prev.ultra) {
    ultraFX = new UltraWall(scene, particles, def);
    announce('Ultra Block!', `${name(def)} raises a wall of light`, '#ffb020', 1.6);
  }
  if (s.freezeStart && !prev.freezeStart) {
    announce('Time Freeze!', `${name(def)} stops the spell for ${R.FREEZE_TIME} seconds`, '#7fd8ff', 2);
  }
}

function enterPhase(s, prev) {
  const atk = s.attacker, def = atk ^ 1;
  const [wa, wd] = [wizards[atk], wizards[def]];
  switch (s.phase) {
    case 'lobby':
      clearFX();
      for (const w of wizards) w.setState('idle');
      break;
    case 'intro':
      clearFX();
      for (const w of wizards) w.setState('idle');
      announce('Duel!', `${name(atk)} strikes first`, '#a070ff', 3.2);
      break;
    case 'attack':
      clearFX();
      wa.setState('conjure');
      wd.setState('idle');
      announce(`${name(atk)}`, s.regen > 0 ? `conjures a spell · +${Math.round(s.regen)} ink` : 'conjures a spell…', PLAYER_COLORS[atk].css, 2.2);
      break;
    case 'summon':
      clearFX();
      spellFX = new SpellFX(scene, particles, s.spell, def);
      wa.setState('summon');
      wd.setState('idle');
      if (s.spell.instant || s.spell.mirror) {
        const tags = [s.spell.mirror && 'Mirrored', s.spell.instant && 'Instant'].filter(Boolean).join(' + ');
        announce(`${tags} spell!`, s.spell.instant ? `${name(def)} gets only ${(R.DEFENSE_TIME * R.INSTANT_FACTOR).toFixed(1)}s to react` : 'Reflected down the centre, free of ink', PLAYER_COLORS[atk].css, 2);
      }
      break;
    case 'flight':
      if (!spellFX && s.spell) { spellFX = new SpellFX(scene, particles, s.spell, def); }
      spellFX?.launch();
      shieldFX?.dispose();
      shieldFX = new ShieldFX(scene, particles, def);
      if (s.shields?.length) shieldFX.setStrokes(s.shields);
      wa.setState('launch');
      wd.setState('defend');
      announce(s.spell?.instant ? 'Instant!' : 'Defend!', `${name(def)}: shield and dodge!`, PLAYER_COLORS[def].css, 1.6);
      if (s.ultra && !ultraFX) ultraFX = new UltraWall(scene, particles, def);
      break;
    case 'impact': {
      const r = s.result || {};
      wa.setState('idle');
      wd.setState('idle');
      if (r.fizzle) { announce('Fizzle…', `${name(atk)} cast nothing`, '#777', 1.8); break; }
      spellFX?.explode(r.status);
      spellFX = null;
      if (shieldFX) { if (r.blockedInk > 0) shieldFX.flash(); shieldFX.startFade(); }
      if (ultraFX) { ultraFX.flash(); ultraFX.startFade(); }
      const head = new THREE.Vector3(wd.x, 2.0, playerZ(def));
      if (r.ultra) { popup('Ultra Block!', head, 'block'); shake = 0.3; }
      else if (r.damage > 0) {
        wd.hit(r.damage / 40);
        shake = Math.min(1, 0.25 + r.damage / 40);
        popup(`−${Math.round(r.damage)}`, head, '', r.blockedInk > 0 ? `${Math.round(r.blockedInk * R.DAMAGE_PER_INK)} shielded` : '');
        burstAt(head, r.damage);
      } else if (r.blockedInk > 0) popup('Blocked!', head, 'block');
      else popup('Dodged!', head, 'block');
      break;
    }
    case 'gameover':
      wizards[s.winner].setState('victory');
      wizards[s.winner ^ 1].setState('ko');
      announce(`${name(s.winner)} wins!`, 'Tap Rematch on both phones to duel again', PLAYER_COLORS[s.winner].css, 6);
      break;
  }
}

function burstAt(pos, dmg) {
  const n = Math.min(300, 40 + dmg * 6);
  const c = new THREE.Color(1, 0.3, 0.2), w = new THREE.Color(1, 1, 1);
  for (let i = 0; i < n; i++) {
    const a = Math.random() * Math.PI * 2, b = Math.random() * Math.PI - Math.PI / 2, sp = 2 + Math.random() * 5;
    particles.emit(pos.x, pos.y - 0.6, pos.z, Math.cos(a) * Math.cos(b) * sp, Math.sin(b) * sp + 1, Math.sin(a) * Math.cos(b) * sp,
      i % 3 ? c : w, 0.4 + Math.random() * 0.5, 0.6 + Math.random() * 0.8, { gravity: 4, drag: 1.4 });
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
  $('hud').classList.toggle('hidden', S.phase === 'lobby');
  S.players.forEach((p, i) => {
    const el = $('pl' + i);
    el.querySelector('.nm').textContent = p ? p.name : 'Waiting…';
    el.querySelector('.conn').textContent = p && !p.connected ? '⚠ wand lost' : '';
    el.classList.toggle('turn', S.attacker === i && ['attack', 'summon', 'flight'].includes(S.phase));
    setMeter(el.querySelector('.hp'), p?.hp ?? 0, R.HP_MAX);
    setMeter(el.querySelector('.ink'), p?.ink ?? 0, R.INK_MAX);
  });
  const atk = S.attacker, def = atk ^ 1;
  $('phase').textContent = {
    lobby: '', intro: 'Get ready', attack: `${name(atk)} conjures`, summon: 'The spell awakens',
    flight: `${name(def)} defends`, impact: 'Impact', gameover: 'Duel over',
  }[S.phase] || '';
}

function updateTimer() {
  if (!S) return;
  const t = $('timer');
  if ((S.phase === 'attack' || S.phase === 'flight') && S.phaseEndsAt) {
    const left = Math.max(0, S.phaseEndsAt - net.serverNow()) / 1000;
    const frozen = S.phase === 'flight' && isFrozen(net.serverNow(), S);
    t.textContent = frozen ? `frozen ${((S.freezeEnd - net.serverNow()) / 1000).toFixed(1)}` : S.phase === 'flight' ? left.toFixed(1) : Math.ceil(left);
    document.body.classList.toggle('frozen', frozen);
    t.classList.toggle('urgent', !frozen && (S.phase === 'flight' || left < 5));
  } else { t.textContent = ''; document.body.classList.remove('frozen'); }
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

function popup(text, worldPos, cls, sub = '') {
  const v = worldPos.clone().project(camera);
  const el = document.createElement('div');
  el.className = 'popup ' + cls;
  el.textContent = text;
  if (sub) { const s = document.createElement('small'); s.textContent = sub; el.appendChild(s); }
  el.style.left = ((v.x + 1) / 2 * 100) + '%';
  el.style.top = ((1 - v.y) / 2 * 100) + '%';
  $('popups').appendChild(el);
  setTimeout(() => el.remove(), 2000);
}

// ---------- lobby ----------
let joinLoaded = false;
async function loadJoin() {
  try {
    const j = await (await fetch('/api/join')).json();
    $('qr').innerHTML = j.svg;
    $('joinUrl').textContent = j.url.replace(/^http:\/\//, '').replace(/\/$/, '');
    joinLoaded = true;
  } catch { setTimeout(loadJoin, 2000); }
}
function updateLobby() {
  const inLobby = !S || S.phase === 'lobby';
  $('lobby').classList.toggle('hidden', !inLobby);
  if (!inLobby) return;
  if (!joinLoaded) loadJoin();
  if (!S) return;
  S.players.forEach((p, i) => {
    const el = $('slot' + i);
    el.querySelector('.sn').textContent = p ? p.name : 'Waiting for sorcerer…';
    el.querySelector('.st').textContent = !p ? '' : !p.connected ? 'disconnected' : p.ready ? 'READY' : 'joined';
    el.classList.toggle('ready', !!p?.ready);
  });
}
updateLobby();

// ---------- host keys ----------
window.addEventListener('keydown', (e) => {
  if (e.key === 'r' || e.key === 'R') net.send({ t: 'reset' });
  if (e.key === 'f' || e.key === 'F') document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.();
});

// ---------- camera director ----------
const camPos = new THREE.Vector3(16, 7, 0), camLook = new THREE.Vector3(0, 1, 0);
const wantPos = new THREE.Vector3(), wantLook = new THREE.Vector3();
const orb = new THREE.Vector3();

function direct(t) {
  const phase = S?.phase || 'lobby';
  const atk = S?.attacker ?? 0, def = atk ^ 1;
  const za = playerZ(atk), zd = playerZ(def), f = laneDir(atk);
  let lerp = 1.6;
  switch (phase) {
    case 'lobby': {
      const a = t * 0.08;
      wantPos.set(Math.cos(a) * 22, 8 + Math.sin(t * 0.2), Math.sin(a) * 22);
      wantLook.set(0, 0.5, 0);
      lerp = 1;
      break;
    }
    case 'intro': {
      const k = Math.min(1, (net.serverNow() - S.phaseStart) / 3000);
      wantPos.set(14 - k * 3, 4 + (1 - k) * 4, 0);
      wantLook.set(0, 1.2, 0);
      break;
    }
    case 'attack':
      // three-quarter view leaning toward the caster
      wantPos.set(6.5 + Math.sin(t * 0.3) * 0.4, 3.2, za + f * 5.5);
      wantLook.set(0, 1.5, za + f * 0.8);
      break;
    case 'summon':
      // over the caster's shoulder, looking at the drawing as they drew it
      wantPos.set(2.2, 4.9, za - f * 5.2);
      wantLook.set(0, 1.7, za + f * R.SPELL_SPAWN_OFFSET);
      lerp = 2.5;
      break;
    case 'flight': {
      const p = Math.min(1, flightProgress(net.serverNow(), S));
      const sz = za + f * R.SPELL_SPAWN_OFFSET + (zd - za) * (0.25 * p + 0.75 * p * p);
      wantPos.set(4.8, 2.9, sz - f * 5.5);
      wantLook.set(0, 1.4, zd);
      lerp = 4;
      break;
    }
    case 'impact':
      wantPos.set(5.5, 2.8, zd - f * 6.5);
      wantLook.set(wizards[def].x * 0.5, 1.3, zd);
      lerp = 3;
      break;
    case 'gameover': {
      const w = wizards[S.winner];
      const a = t * 0.25;
      wantPos.set(w.x + Math.cos(a) * 6, 2.6, w.root.position.z + Math.sin(a) * 6);
      wantLook.set(w.x, 1.3, w.root.position.z);
      break;
    }
  }
  return lerp;
}

// ---------- main loop ----------
let lastFrame = performance.now();
const t0 = lastFrame;
function frame() {
  const nowMs = performance.now();
  const dt = Math.min(0.05, (nowMs - lastFrame) / 1000);
  lastFrame = nowMs;
  const t = (nowMs - t0) / 1000;
  if (S) {
    const now = net.serverNow();
    const atk = S.attacker;
    if (spellFX) {
      const reveal = S.phase === 'summon' ? Math.min(1, (now - S.phaseStart) / (S.summonTime * 1000)) : 1;
      const flight = S.phase === 'flight' ? flightProgress(now, S) : 0;
      spellFX.update(t, dt, { reveal, flight, frozen: S.phase === 'flight' && isFrozen(now, S), orb: wizards[atk].orbWorld(orb) });
    }
    shieldFX?.update(t, dt);
    ultraFX?.update(t, dt);
    arena.pedestals.forEach((p, i) => p.update(t, S.phase !== 'lobby' && S.attacker === i && ['attack', 'summon'].includes(S.phase)));
    // conjuring sparkles at the caster's staff
    if (S.phase === 'attack') {
      wizards[atk].orbWorld(orb);
      const c = new THREE.Color(PLAYER_COLORS[atk].glow);
      for (let i = 0; i < 2; i++) particles.emit(orb.x, orb.y, orb.z, (Math.random() - 0.5), Math.random() * 0.8, (Math.random() - 0.5), c, 0.22, 0.8, { gravity: -0.3 });
    }
    updateTimer();
  }
  for (const w of wizards) w.update(t, dt);
  arena.update(t);
  particles.update(dt, renderer.domElement.height);

  const lerp = direct(t);
  const k = 1 - Math.exp(-lerp * dt);
  camPos.lerp(wantPos, k);
  camLook.lerp(wantLook, k);
  camera.position.copy(camPos);
  if (shake > 0) {
    shake = Math.max(0, shake - dt * 1.5);
    camera.position.x += (Math.random() - 0.5) * shake * 0.5;
    camera.position.y += (Math.random() - 0.5) * shake * 0.5;
  }
  camera.lookAt(camLook);
  renderer.render(scene, camera);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
