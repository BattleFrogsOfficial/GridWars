// The results card that drops down after the victory sequence: "<Name> Wins", a portrait of each
// sorcerer (the loser's cracked and grey), the round's key numbers side by side, and one line of
// commentary about how it went.
//
// The TV keeps the numbers as the duel runs (track* below, fed from tv.js); the portraits are
// rendered from the live scene just before the final spell.

import * as THREE from 'three';
import { PLAYER_COLORS, playerZ, laneDir } from '/shared/rules.js';

export function newStats() {
  return { start: Date.now(), end: 0, p: [0, 1].map(() => ({ casts: 0, pieces: 0, landed: 0, dealt: 0, blocked: 0, clashed: 0, biggest: 0 })) };
}

// Portrait of wizard i, as a data URL, rendered with the real scene behind them.
export function portrait(renderer, scene, arena, wizard, size = 256) {
  const rt = new THREE.WebGLRenderTarget(size, size);
  rt.texture.colorSpace = THREE.SRGBColorSpace;
  const z = playerZ(wizard.slot), f = laneDir(wizard.slot);
  const cam = new THREE.PerspectiveCamera(30, 1, 0.1, 1200);
  cam.position.set(0.35 * (wizard.slot ? -1 : 1), 1.75, z + f * 2.6);   // a little below the hat brim, to see the face
  cam.lookAt(0, 1.95, z);
  arena.setView(cam);
  // stood up straight for the picture (the loser has already fallen back by now)
  const lean = wizard.body.rotation.x;
  wizard.body.rotation.x = 0;
  wizard.body.updateMatrixWorld(true);
  renderer.setRenderTarget(rt);
  renderer.render(scene, cam);
  wizard.body.rotation.x = lean;
  wizard.body.updateMatrixWorld(true);
  const px = new Uint8Array(size * size * 4);
  renderer.readRenderTargetPixels(rt, 0, 0, size, size, px);
  renderer.setRenderTarget(null);
  rt.dispose();
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d'), img = g.createImageData(size, size);
  for (let y = 0; y < size; y++) img.data.set(px.subarray((size - 1 - y) * size * 4, (size - y) * size * 4), y * size * 4);   // flip
  g.putImageData(img, 0, 0);
  return c.toDataURL('image/png');
}

const pick = (list, seed) => list[Math.abs(Math.floor(seed)) % list.length];

// One line about the round: about the loser mostly, sometimes about the winner, and about the
// numbers when they tell a story.
export function quip(W, L, sw, sl, hpLeft, secs, seed) {
  const special = [];
  if (hpLeft >= 60) special.push(`Flawless. ${L} never so much as singed ${W}'s beard.`);
  if (sl.casts === 0) special.push(`${L} was saving their mana for something special. It never came.`);
  if (sl.blocked >= 15) special.push(`${L} blocked ${sl.blocked} pieces. Sadly, not the important ones.`);
  if (hpLeft <= 6 && hpLeft > 0) special.push(`${W} won with ${hpLeft} HP to spare. Pure skill. Definitely not luck.`);
  if (secs < 30) special.push(`${secs} seconds. ${L} barely had time to pick a spell.`);
  if (secs > 150) special.push(`An epic, ${Math.round(secs / 60)}-minute battle. Bards will sing of it. Badly.`);
  if (sw.biggest >= 40) special.push(`${W}'s biggest spell weighed ${sw.biggest} mana. ${L} felt every drop.`);
  if (sl.clashed + sw.clashed >= 20) special.push(`${sl.clashed + sw.clashed} spells met in midair. The lake fish are furious.`);
  const general = [
    `${L} has been reduced to a fine, sorcerous powder.`,
    `${L}'s tower insurance does not cover dueling.`,
    `${L} will be remembered. Mostly as ash.`,
    `Somewhere, ${L}'s wand is quietly looking for a new owner.`,
    `${L} cast many spells. The last one was "regret".`,
    `${W} didn't break a sweat. ${L} broke everything else.`,
    `${L} is now available in convenient urn size.`,
    `${W} sends their regards. And a broom, for ${L}.`,
    `Rebuilding ${L}'s tower: estimated forty years.`,
    `${L} has gone to that great lake in the sky. Well, this lake.`,
    `${W}: one. ${L}: scattered across the lake.`,
    `The mages' guild has revoked ${L}'s hat.`,
  ];
  return special.length && seed % 3 !== 0 ? pick(special, seed / 3) : pick(general, seed);
}

let card = null;
function build() {
  card = document.createElement('div');
  card.id = 'results';
  card.className = 'hidden';
  card.innerHTML = `
    <div class="chain l"></div><div class="chain r"></div>
    <div class="slab">
      <div class="crest"></div>
      <h2 id="resTitle"></h2>
      <div class="duelists">
        <figure class="pl" id="resP0"><div class="frame"><img alt=""></div><figcaption></figcaption></figure>
        <table id="resStats"></table>
        <figure class="pl" id="resP1"><div class="frame"><img alt=""></div><figcaption></figcaption></figure>
      </div>
      <p id="resQuip"></p>
      <p class="again">Tap <b>Again</b> on both phones for a rematch</p>
    </div>`;
  document.body.appendChild(card);
}

// winner: slot or -1 for a draw; names: [n0, n1]; hp: [hp0, hp1]; pics: [dataURL, dataURL]
export function showResults({ winner, names, hp, pics, stats }) {
  if (!card) build();
  stats.end = stats.end || Date.now();
  const secs = Math.max(1, Math.round((stats.end - stats.start) / 1000));
  const draw = winner === -1;
  const $ = (s) => card.querySelector(s);
  $('#resTitle').textContent = draw ? 'A Draw' : `${names[winner]} Wins`;
  $('#resTitle').style.setProperty('--c', draw ? '#c9a8ff' : PLAYER_COLORS[winner].glow);
  for (const i of [0, 1]) {
    const fig = $(`#resP${i}`);
    fig.querySelector('img').src = pics[i] || '';
    fig.querySelector('figcaption').textContent = names[i];
    fig.classList.toggle('won', winner === i);
    fig.classList.toggle('lost', !draw && winner !== i);
    fig.style.setProperty('--c', PLAYER_COLORS[i].css);
  }
  const [a, b] = stats.p;
  const pct = (s) => (s.pieces ? Math.round((100 * s.landed) / s.pieces) + '%' : '—');
  const mmss = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
  const rows = [
    [Math.max(0, Math.ceil(hp[0])), 'Health left', Math.max(0, Math.ceil(hp[1]))],
    [a.casts, 'Spells cast', b.casts],
    [Math.round(a.dealt), 'Damage dealt', Math.round(b.dealt)],
    [pct(a), 'Accuracy', pct(b)],
    [a.blocked, 'Pieces blocked', b.blocked],
    [a.biggest, 'Biggest spell', b.biggest],
  ];
  $('#resStats').innerHTML = rows.map(([x, k, y]) => {
    const nx = parseFloat(x), ny = parseFloat(y);          // '59%' compares as 59; '—' never wins
    const better = Number.isFinite(nx) && Number.isFinite(ny) && nx !== ny ? (nx > ny ? 0 : 1) : -1;
    return `<tr><td class="${better === 0 ? 'best' : ''}">${x}</td><th>${k}</th><td class="${better === 1 ? 'best' : ''}">${y}</td></tr>`;
  }).join('') + `<tr class="time"><th colspan="3">Duel lasted ${mmss}</th></tr>`;
  const seed = Math.floor(stats.start / 1000) + a.casts * 7 + b.casts * 13;
  $('#resQuip').textContent = draw
    ? pick([`Both towers stand. Neither sorcerer does.`, `${names[0]} and ${names[1]}: equally doomed, equally proud.`, `The lake wins this one.`], seed)
    : quip(names[winner], names[winner ^ 1], stats.p[winner], stats.p[winner ^ 1], Math.ceil(hp[winner]), secs, seed);
  card.classList.remove('hidden', 'drop', 'lift');
  void card.offsetWidth;
  card.classList.add('drop');
}

export function hideResults() {
  if (!card || card.classList.contains('hidden')) return;
  const wasDown = card.classList.contains('drop');
  card.classList.remove('drop');
  card.classList.add('hidden');
  if (wasDown) { void card.offsetWidth; card.classList.add('lift'); }   // pull it back up out of view
}
