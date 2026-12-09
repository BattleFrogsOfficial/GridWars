// The TV's sound: the arena's ambience and every big moment of the duel, all synthesized (see
// shared/audio.js). Sounds from a player's side of the split screen are panned to that side.

import { createAudio, note } from '/shared/audio.js';

const A = createAudio({ volume: 0.85 });
const side = (slot) => (slot === 0 ? -0.55 : 0.55);
let ambience = null;
const last = {};
// at most one of a kind every `ms` (a burst of hits makes one thud, not twenty)
const every = (key, ms) => { const t = performance.now(); if (t - (last[key] || 0) < ms) return false; last[key] = t; return true; };

// Night wind over the lake, a low drone under it, and now and then distant thunder.
function startAmbience() {
  const raw = A.raw();
  if (!raw || ambience) return;
  const { ac, noiseBuf } = raw;
  const out = A.out({ gain: 0.0001, wet: 0.3 });
  out.gain.setTargetAtTime(1, ac.currentTime, 2);
  const wind = ac.createBufferSource();
  wind.buffer = noiseBuf; wind.loop = true; wind.playbackRate.value = 0.5;
  const wf = ac.createBiquadFilter(); wf.type = 'bandpass'; wf.frequency.value = 420; wf.Q.value = 0.7;
  const wg = ac.createGain(); wg.gain.value = 0.09;
  const lfo = ac.createOscillator(), lg = ac.createGain();
  lfo.frequency.value = 0.07; lg.gain.value = 260;
  lfo.connect(lg).connect(wf.frequency);
  const lfo2 = ac.createOscillator(), lg2 = ac.createGain();
  lfo2.frequency.value = 0.13; lg2.gain.value = 0.04;
  lfo2.connect(lg2).connect(wg.gain);
  wind.connect(wf).connect(wg).connect(out);
  const drone = ac.createOscillator(), dg = ac.createGain();
  drone.type = 'sine'; drone.frequency.value = note(-38); dg.gain.value = 0.05;
  const drone2 = ac.createOscillator();
  drone2.type = 'sine'; drone2.frequency.value = note(-31) * 1.003;
  drone.connect(dg); drone2.connect(dg); dg.connect(out);
  for (const n of [wind, lfo, lfo2, drone, drone2]) n.start();
  const thunder = setInterval(() => { if (Math.random() < 0.35) sfx.thunder(0.5); }, 14000);
  ambience = { out, thunder };
}

export const sfx = {
  unlock() { A.unlock(); startAmbience(); },
  tryAutoStart() { A.tryAutoStart(); setTimeout(() => { if (A.ready) startAmbience(); }, 300); },
  get ready() { return A.ready; },

  thunder(gain = 1) {
    if (!A.ready) return;
    const o = A.out({ wet: 0.7, pan: Math.random() * 1.4 - 0.7 });
    A.noise({ filter: 'lowpass', f: 300, f2: 60, dur: 3.5, attack: 0.3, gain: 0.35 * gain, dest: o, rate: 0.5 });
    A.noise({ filter: 'lowpass', f: 900, f2: 100, at: 0.15, dur: 1.2, attack: 0.02, gain: 0.2 * gain, dest: o });
  },
  join() {
    if (!A.ready) return;
    const o = A.out({ wet: 0.6 });
    [0, 7, 12].forEach((n, i) => A.tone({ type: 'triangle', f: note(n + 3), at: i * 0.09, dur: 1.2, gain: 0.08, dest: o }));
  },
  gong() {           // the duel is about to begin
    if (!A.ready) return;
    const o = A.out({ wet: 0.8 });
    A.chord([note(-33), note(-21), note(-14), note(-9) * 1.01], { type: 'sine', dur: 5, attack: 0.005, gain: 0.16, dest: o });
    A.noise({ filter: 'bandpass', f: 600, q: 0.8, dur: 0.4, gain: 0.3, dest: o });
    [0.9, 1.5, 2.1].forEach((at) => A.tone({ type: 'sine', f: 70, f2: 38, at, dur: 0.5, gain: 0.5 }));   // war drums
  },
  begin() {          // "Begin!": a brass-like call
    if (!A.ready) return;
    const o = A.out({ wet: 0.6 });
    for (const [n, at] of [[-12, 0], [-5, 0.18], [0, 0.36]]) {
      A.tone({ type: 'sawtooth', f: note(n), at, dur: 0.9, attack: 0.04, gain: 0.06, dest: o });
      A.tone({ type: 'sawtooth', f: note(n) * 1.005, at, dur: 0.9, attack: 0.04, gain: 0.05, dest: o });
    }
  },
  charge(slot) {     // a player starts drawing: a rising shimmer
    if (!A.ready || !every('charge' + slot, 1500)) return;
    A.noise({ filter: 'bandpass', f: 800, f2: 3500, q: 3, dur: 1.2, attack: 0.5, gain: 0.08, dest: A.out({ pan: side(slot), wet: 0.5 }) });
  },
  cast(slot) {       // the sigil flares and the spell is released
    if (!A.ready) return;
    const o = A.out({ pan: side(slot), wet: 0.5 });
    A.noise({ filter: 'bandpass', f: 300, f2: 5000, q: 1.2, dur: 0.6, attack: 0.03, gain: 0.45, dest: o });
    A.chord([note(-2), note(5), note(10), note(17)], { type: 'triangle', dur: 1.4, attack: 0.01, gain: 0.06, dest: o });
    A.tone({ type: 'sine', f: 110, f2: 32, dur: 0.6, gain: 0.55, dest: A.out({ pan: side(slot), wet: 0.1 }) });
  },
  launch(slot) {     // the train sets off down the lane
    if (!A.ready || !every('launch' + slot, 300)) return;
    A.noise({ filter: 'lowpass', f: 2500, f2: 300, dur: 1.6, attack: 0.2, gain: 0.22, dest: A.out({ pan: side(slot), wet: 0.4 }) });
  },
  hit(slot, amount) {     // a player is struck
    if (!A.ready || !every('hit' + slot, 120)) return;
    const k = Math.min(1, 0.4 + amount / 10), o = A.out({ pan: side(slot), wet: 0.3 });
    A.tone({ type: 'sine', f: 140, f2: 40, dur: 0.4, gain: 0.7 * k, dest: o });
    A.noise({ filter: 'lowpass', f: 3000, f2: 200, dur: 0.35, gain: 0.4 * k, dest: o });
    A.noise({ filter: 'highpass', f: 4000, dur: 0.08, gain: 0.15 * k, dest: o });
  },
  block(slot) {      // a piece rings off the shield
    if (!A.ready || !every('block' + slot, 90)) return;
    const o = A.out({ pan: side(slot), wet: 0.6 });
    const base = 1 + Math.random() * 0.08;
    A.chord([note(7) * base, note(14.2) * base, note(19.6) * base], { type: 'sine', dur: 0.9, attack: 0.002, gain: 0.07, dest: o });
    A.noise({ filter: 'highpass', f: 2500, dur: 0.1, gain: 0.25, dest: o });
  },
  collide() {        // two spells meet in the air
    if (!A.ready || !every('collide', 150)) return;
    const o = A.out({ wet: 0.6 });
    A.noise({ filter: 'bandpass', f: 1500, f2: 200, q: 2, dur: 0.6, gain: 0.25, dest: o });
    A.tone({ type: 'sine', f: note(12), f2: note(0), dur: 0.5, gain: 0.08, dest: o });
  },
  shieldUp(slot) {
    if (!A.ready || !every('shield' + slot, 800)) return;
    A.tone({ type: 'triangle', f: note(-5), f2: note(2), dur: 0.5, attack: 0.05, gain: 0.05, dest: A.out({ pan: side(slot), wet: 0.6 }) });
  },
  ko() {
    if (!A.ready) return;
    const o = A.out({ wet: 0.8 });
    A.tone({ type: 'sine', f: 60, f2: 25, dur: 2.5, gain: 0.8, dest: o });
    A.noise({ filter: 'lowpass', f: 1200, f2: 80, dur: 3, gain: 0.5, dest: o });
  },
  // The victory sequence (tv/victory.js) and its results card
  conjure() {        // the winner gathers a final spell: a long rising roar
    if (!A.ready) return null;
    const h = A.hold({ type: 'sawtooth', f: note(-36), gain: 0.06, attack: 1.5, noiseGain: 0.4, noiseF: 900, lfo: 5, lfoDepth: 3, dest: A.out({ wet: 0.6 }) });
    const t0 = performance.now();
    const rise = setInterval(() => {
      const k = Math.min(1, (performance.now() - t0) / 3200);
      h.set(note(-36 + 24 * k * k));
      if (k >= 1) clearInterval(rise);
    }, 50);
    return { stop: (r) => { clearInterval(rise); h.stop(r); } };
  },
  unleash() {        // the final spell leaves the wand
    if (!A.ready) return;
    const o = A.out({ wet: 0.6 });
    A.noise({ filter: 'bandpass', f: 200, f2: 6000, q: 0.8, dur: 1.0, attack: 0.02, gain: 0.7, dest: o });
    A.tone({ type: 'sine', f: 160, f2: 30, dur: 1.2, gain: 0.8, dest: o });
    A.chord([note(-12), note(-5), note(0), note(7)], { type: 'sawtooth', dur: 1.6, attack: 0.02, gain: 0.05, f2: 0.5, dest: o });
  },
  explode() {        // the pillar bursts
    if (!A.ready) return;
    const o = A.out({ wet: 0.7 });
    A.tone({ type: 'sine', f: 90, f2: 22, dur: 2.4, gain: 1.0, dest: o });
    A.noise({ filter: 'lowpass', f: 4000, f2: 60, dur: 3.2, attack: 0.005, gain: 0.9, dest: o });
    A.noise({ filter: 'highpass', f: 1500, dur: 0.25, gain: 0.4, dest: o });
    for (let i = 0; i < 9; i++) A.noise({ filter: 'bandpass', f: 400 + Math.random() * 1600, q: 3, at: 0.4 + Math.random() * 2.2, dur: 0.12, gain: 0.2 + Math.random() * 0.2, dest: o });   // falling stones
  },
  ash() {            // the loser crumbles away
    if (!A.ready) return;
    A.noise({ filter: 'highpass', f: 2500, f2: 6000, dur: 2.5, attack: 0.4, gain: 0.12, dest: A.out({ wet: 0.6 }) });
  },
  fanfare() {        // the results card drops
    if (!A.ready) return;
    const o = A.out({ wet: 0.5 });
    const seq = [[0, 0, 0.3], [0, 0.16, 0.3], [0, 0.32, 0.3], [4, 0.5, 0.5], [7, 0.75, 0.5], [12, 1.0, 1.6]];
    for (const [n, at, dur] of seq) {
      A.tone({ type: 'sawtooth', f: note(n - 9), at, dur, attack: 0.02, gain: 0.05, dest: o });
      A.tone({ type: 'triangle', f: note(n + 3), at, dur, attack: 0.02, gain: 0.08, dest: o });
    }
    A.tone({ type: 'sine', f: 55, at: 1.0, dur: 1.6, gain: 0.4, dest: o });
  },
  whoosh() {
    if (!A.ready) return;
    A.noise({ filter: 'bandpass', f: 300, f2: 2000, q: 1, dur: 0.5, attack: 0.15, gain: 0.25 });
  },
};
