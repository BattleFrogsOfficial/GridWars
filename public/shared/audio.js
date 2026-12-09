// A tiny synthesizer for the game's sound effects: every sound is made on the spot with Web
// Audio (oscillators, filtered noise, a generated reverb), so there are no sound files to ship
// or license. The TV (tv/sfx.js) and the phones (phone/sfx.js) build their sounds from these.
//
// Browsers only start audio after a user gesture: call unlock() from one (a tap, a key). The
// Pi's kiosk browser is started with --autoplay-policy=no-user-gesture-required, so the TV
// plays from the start.

export function createAudio({ volume = 0.8 } = {}) {
  let ac = null, master = null, verb = null, noiseBuf = null;

  function init() {
    if (ac) return true;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return false;
    ac = new AC();
    const comp = ac.createDynamicsCompressor();
    comp.threshold.value = -14; comp.ratio.value = 4; comp.attack.value = 0.004; comp.release.value = 0.2;
    master = ac.createGain();
    master.gain.value = volume;
    // and a hard limiter after it, so a big moment (the pillar bursting) never clips
    const lim = ac.createDynamicsCompressor();
    lim.threshold.value = -3; lim.knee.value = 0; lim.ratio.value = 20; lim.attack.value = 0.001; lim.release.value = 0.1;
    master.connect(comp).connect(lim).connect(ac.destination);
    // reverb: a convolver fed with decaying stereo noise (a stone hall)
    verb = ac.createConvolver();
    const len = ac.sampleRate * 2.6, ir = ac.createBuffer(2, len, ac.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = ir.getChannelData(ch);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3.2);
    }
    verb.buffer = ir;
    const verbOut = ac.createGain();
    verbOut.gain.value = 0.5;
    verb.connect(verbOut).connect(master);
    noiseBuf = ac.createBuffer(1, ac.sampleRate * 2, ac.sampleRate);
    const nd = noiseBuf.getChannelData(0);
    for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;
    return true;
  }

  const A = {
    get ready() { return !!ac && ac.state === 'running'; },
    get now() { return ac ? ac.currentTime : 0; },
    // the raw parts, for sounds built by hand (the TV's ambience)
    raw: () => (init() ? { ac, master, verb, noiseBuf } : null),
    unlock() { if (init() && ac.state === 'suspended') ac.resume().catch(() => {}); },
    // try to start without a gesture (works where autoplay is allowed, e.g. the Pi kiosk)
    tryAutoStart() { if (init() && ac.state === 'suspended') ac.resume().catch(() => {}); },

    // An output with optional stereo pan and reverb send. Returns the node to connect into.
    out({ gain = 1, pan = 0, wet = 0.25 } = {}) {
      const g = ac.createGain();
      g.gain.value = gain;
      let node = g;
      if (pan && ac.createStereoPanner) { const p = ac.createStereoPanner(); p.pan.value = Math.max(-1, Math.min(1, pan)); g.connect(p); node = p; }
      node.connect(master);
      if (wet > 0) { const s = ac.createGain(); s.gain.value = wet; node.connect(s).connect(verb); }
      return g;
    },

    // An oscillator note with an attack/decay envelope and an optional pitch glide.
    tone({ type = 'sine', f = 440, f2 = null, at = 0, dur = 0.4, attack = 0.01, gain = 0.3, dest, detune = 0, curve = 'exp' }) {
      if (!ac) return;
      const t0 = ac.currentTime + at;
      const o = ac.createOscillator(), g = ac.createGain();
      o.type = type;
      o.frequency.setValueAtTime(f, t0);
      o.detune.value = detune;
      if (f2) (curve === 'exp' ? o.frequency.exponentialRampToValueAtTime(Math.max(1, f2), t0 + dur) : o.frequency.linearRampToValueAtTime(f2, t0 + dur));
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(gain, t0 + attack);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      o.connect(g).connect(dest || A.out());
      o.start(t0);
      o.stop(t0 + dur + 0.05);
      return o;
    },

    // A burst of filtered noise; the filter can sweep from f to f2.
    noise({ filter = 'bandpass', f = 1000, f2 = null, q = 1, at = 0, dur = 0.4, attack = 0.005, gain = 0.3, dest, rate = 1 }) {
      if (!ac) return;
      const t0 = ac.currentTime + at;
      const src = ac.createBufferSource();
      src.buffer = noiseBuf;
      src.loop = true;
      src.playbackRate.value = rate;
      const bf = ac.createBiquadFilter();
      bf.type = filter;
      bf.frequency.setValueAtTime(f, t0);
      if (f2) bf.frequency.exponentialRampToValueAtTime(Math.max(20, f2), t0 + dur);
      bf.Q.value = q;
      const g = ac.createGain();
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(gain, t0 + attack);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      src.connect(bf).connect(g).connect(dest || A.out());
      src.start(t0, Math.random() * 1.5);
      src.stop(t0 + dur + 0.05);
    },

    // A sustained sound that can be stopped later (a hum while drawing, a charging spell).
    // Returns { stop(release), set(freq) }.
    hold({ type = 'sine', f = 220, gain = 0.12, attack = 0.15, dest, noiseGain = 0, noiseF = 1800, lfo = 0, lfoDepth = 0 }) {
      if (!ac) return { stop() {}, set() {} };
      const t0 = ac.currentTime;
      const g = ac.createGain();
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(gain, t0 + attack);
      g.connect(dest || A.out());
      const o = ac.createOscillator();
      o.type = type; o.frequency.value = f;
      const o2 = ac.createOscillator();
      o2.type = type; o2.frequency.value = f * 1.5; o2.detune.value = 7;
      const g2 = ac.createGain(); g2.gain.value = 0.35;
      o.connect(g); o2.connect(g2).connect(g);
      const nodes = [o, o2];
      if (lfo) {
        const l = ac.createOscillator(), lg = ac.createGain();
        l.frequency.value = lfo; lg.gain.value = lfoDepth;
        l.connect(lg).connect(o.frequency);
        nodes.push(l);
      }
      if (noiseGain) {
        const src = ac.createBufferSource();
        src.buffer = noiseBuf; src.loop = true;
        const bf = ac.createBiquadFilter(); bf.type = 'bandpass'; bf.frequency.value = noiseF; bf.Q.value = 2;
        const ng = ac.createGain(); ng.gain.value = noiseGain;
        src.connect(bf).connect(ng).connect(g);
        nodes.push(src);
      }
      nodes.forEach((n) => n.start(t0));
      let stopped = false;
      return {
        set(freq) { if (!stopped) { o.frequency.setTargetAtTime(freq, ac.currentTime, 0.05); o2.frequency.setTargetAtTime(freq * 1.5, ac.currentTime, 0.05); } },
        stop(release = 0.25) {
          if (stopped) return;
          stopped = true;
          const t = ac.currentTime;
          g.gain.cancelScheduledValues(t);
          g.gain.setValueAtTime(Math.max(0.0001, g.gain.value), t);
          g.gain.exponentialRampToValueAtTime(0.0001, t + release);
          nodes.forEach((n) => n.stop(t + release + 0.05));
        },
      };
    },

    // A chord of tones, for fanfares and gongs.
    chord(freqs, opts) { for (const f of freqs) A.tone({ ...opts, f, f2: opts.f2 ? f * opts.f2 : null }); },
  };
  return A;
}

// equal-tempered note frequency: n semitones from A4
export const note = (n) => 440 * Math.pow(2, n / 12);
