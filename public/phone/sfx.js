// The phone's sound effects, synthesized (see shared/audio.js). The phone plays what you feel in
// your hand: a hum while you draw, the release of a cast, the thud of a hit, the clang of your
// shield; the TV carries the big sounds of the arena.

import { createAudio, note } from '/shared/audio.js';

const A = createAudio({ volume: 0.7 });
let hum = null;
let lastIncoming = 0;

export const sfx = {
  unlock: () => A.unlock(),
  click() {
    if (!A.ready) return;
    A.noise({ filter: 'bandpass', f: 1800, q: 3, dur: 0.08, gain: 0.25 });
    A.tone({ type: 'triangle', f: note(3), f2: note(10), dur: 0.25, gain: 0.12, dest: A.out({ wet: 0.4 }) });
  },
  drawStart() {
    if (!A.ready || hum) return;
    hum = A.hold({ type: 'sine', f: note(-12), gain: 0.07, attack: 0.12, noiseGain: 0.25, noiseF: 2600, lfo: 6, lfoDepth: 4, dest: A.out({ wet: 0.3 }) });
  },
  drawEnd() { hum?.stop(0.2); hum = null; },
  cast() {
    if (!A.ready) return;
    const o = A.out({ wet: 0.45 });
    A.noise({ filter: 'bandpass', f: 400, f2: 4000, q: 1.5, dur: 0.45, attack: 0.02, gain: 0.5, dest: o });
    A.chord([note(0), note(7), note(12)], { type: 'triangle', dur: 0.6, attack: 0.01, gain: 0.09, f2: 2, dest: o });
    A.tone({ type: 'sine', f: 90, f2: 40, dur: 0.3, gain: 0.4 });
  },
  incoming() {
    if (!A.ready || performance.now() - lastIncoming < 400) return;
    lastIncoming = performance.now();
    A.tone({ type: 'sawtooth', f: note(-26), f2: note(-21), dur: 0.7, attack: 0.15, gain: 0.05, dest: A.out({ wet: 0.5 }) });
  },
  hurt() {
    if (!A.ready) return;
    A.tone({ type: 'sine', f: 120, f2: 45, dur: 0.25, gain: 0.6 });
    A.noise({ filter: 'lowpass', f: 1400, f2: 200, dur: 0.22, gain: 0.45 });
  },
  block() {
    if (!A.ready) return;
    const o = A.out({ wet: 0.5 });
    A.chord([note(5), note(5.3), note(17)], { type: 'square', dur: 0.35, gain: 0.04, dest: o });
    A.noise({ filter: 'highpass', f: 3000, dur: 0.12, gain: 0.2, dest: o });
  },
  fizzle() {
    if (!A.ready) return;
    A.noise({ filter: 'bandpass', f: 900, f2: 300, q: 4, dur: 0.3, gain: 0.25 });
  },
  gong() {
    if (!A.ready) return;
    A.chord([note(-29), note(-17), note(-10)], { type: 'sine', dur: 2.5, attack: 0.01, gain: 0.18, dest: A.out({ wet: 0.6 }) });
  },
  victory() {
    if (!A.ready) return;
    const o = A.out({ wet: 0.5 });
    [[0, 0], [4, 0.14], [7, 0.28], [12, 0.42]].forEach(([n, at]) => A.tone({ type: 'triangle', f: note(n), at, dur: 1.2, gain: 0.3, dest: o }));
    A.chord([note(0), note(7), note(12), note(16)], { type: 'sawtooth', at: 0.42, dur: 1.6, attack: 0.05, gain: 0.05, dest: o });
  },
  defeat() {
    if (!A.ready) return;
    const o = A.out({ wet: 0.6 });
    [[0, 0], [-2, 0.3], [-5, 0.6]].forEach(([n, at]) => A.tone({ type: 'triangle', f: note(n - 12), at, dur: 1.4, gain: 0.34, dest: o }));
  },
};
