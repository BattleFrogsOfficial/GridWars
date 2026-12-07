// Spell and shield visuals: the drawing traced to life in glowing light, the flight down the
// lane, and the impact (blocked parts shatter on the shield, hits explode, misses fly past).

import * as THREE from 'three';
import { RULES as R, PLAYER_COLORS } from '/shared/rules.js';

const WHITE = new THREE.Color(1, 1, 1);
const GOLD = new THREE.Color(1, 0.8, 0.3);
const RED = new THREE.Color(1, 0.2, 0.15);

export const laneDir = (slot) => (slot === 0 ? -1 : 1);       // +/-Z direction from slot toward its rival
export const playerZ = (slot) => (slot === 0 ? R.PLAYER_Z : -R.PLAYER_Z);
export const shieldZ = (defender) => playerZ(defender) + laneDir(defender) * 0.75;

function tubeFor(pts, radius, z = 0) {
  if (pts.length === 1) {
    return { geo: new THREE.SphereGeometry(radius, 10, 8).translate(pts[0][0], pts[0][1], z), segs: 1, curve: null, radial: 0 };
  }
  const curve = new THREE.CatmullRomCurve3(pts.map(([x, y]) => new THREE.Vector3(x, y, z)), false, 'centripetal');
  const segs = Math.min(500, Math.max(4, (pts.length - 1) * 2));
  return { geo: new THREE.TubeGeometry(curve, segs, radius, 6, false), segs, curve, radial: 6 };
}

export class SpellFX {
  constructor(scene, particles, spell, defenderSlot) {
    this.scene = scene;
    this.particles = particles;
    this.caster = spell.caster;
    this.defender = defenderSlot;
    this.dir = laneDir(this.caster);
    this.startZ = playerZ(this.caster) + this.dir * R.SPELL_SPAWN_OFFSET;
    this.endZ = shieldZ(this.defender);
    const pc = PLAYER_COLORS[this.caster];
    this.color = new THREE.Color(pc.hex);
    this.glow = new THREE.Color(pc.glow);

    this.group = new THREE.Group();
    this.group.position.z = this.startZ;
    scene.add(this.group);

    this.coreMat = new THREE.MeshBasicMaterial({ color: this.glow.clone().lerp(WHITE, 0.7) });
    this.haloMat = new THREE.MeshBasicMaterial({ color: this.color, transparent: true, opacity: 0.45, blending: THREE.AdditiveBlending, depthWrite: false });
    this.outerMat = new THREE.MeshBasicMaterial({ color: this.color, transparent: true, opacity: 0.14, blending: THREE.AdditiveBlending, depthWrite: false });

    this.strokes = spell.strokes.map((st) => {
      const core = tubeFor(st.samples, R.SPELL_RADIUS * 0.75);
      const halo = tubeFor(st.samples, R.SPELL_RADIUS * 1.9);
      const outer = tubeFor(st.samples, R.SPELL_RADIUS * 4.2);
      const meshes = [new THREE.Mesh(core.geo, this.coreMat), new THREE.Mesh(halo.geo, this.haloMat), new THREE.Mesh(outer.geo, this.outerMat)];
      for (const m of meshes) { m.visible = false; this.group.add(m); }
      const len = st.samples.length;
      return { samples: st.samples, curve: core.curve, segs: core.segs, meshes, tubes: [core, halo, outer], weight: len * R.SAMPLE_SPACING + 0.15 };
    });
    const total = this.strokes.reduce((s, x) => s + x.weight, 0);
    let acc = 0;
    for (const s of this.strokes) { s.from = acc / total; acc += s.weight; s.to = acc / total; }
    this.allSamples = this.strokes.flatMap((s) => s.samples);

    // Beam from the caster's staff to the pen tip while the drawing comes alive.
    this.beam = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 1, 6, 1, true).translate(0, 0.5, 0).rotateX(Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: this.glow, transparent: true, opacity: 0.7, blending: THREE.AdditiveBlending, depthWrite: false }));
    this.beam.visible = false;
    scene.add(this.beam);

    this.reveal = 0;
    this.mode = 'summon';
    this.tip = new THREE.Vector3();
    this.tmp = new THREE.Vector3();
    this.done = false;
  }

  // frac 0..1 of the drawing traced so far
  setReveal(frac) {
    this.reveal = frac;
    let tipSet = false;
    for (const s of this.strokes) {
      const local = Math.max(0, Math.min(1, (frac - s.from) / (s.to - s.from)));
      for (let k = 0; k < 3; k++) {
        const m = s.meshes[k], tb = s.tubes[k];
        m.visible = local > 0;
        if (tb.curve) m.geometry.setDrawRange(0, Math.ceil(local * tb.segs) * tb.radial * 6);
      }
      if (local > 0 && local < 1 && !tipSet) {
        tipSet = true;
        if (s.curve) s.curve.getPointAt(local, this.tip); else this.tip.set(s.samples[0][0], s.samples[0][1], 0);
        this.tip.z += this.group.position.z;
      }
    }
    this.tipActive = tipSet;
  }

  update(t, dt, info) {
    if (this.done) return;
    const P = this.particles;
    const g = this.group.position;
    if (this.mode === 'summon') {
      this.setReveal(info.reveal);
      const holding = info.reveal >= 1;
      this.haloMat.opacity = holding ? 0.5 + 0.25 * Math.sin(t * 10) : 0.45;
      this.outerMat.opacity = holding ? 0.18 + 0.1 * Math.sin(t * 10) : 0.12;
      g.y = holding ? Math.sin(t * 3) * 0.05 : 0;
      if (this.tipActive) {
        for (let i = 0; i < 6; i++) {
          P.emit(this.tip.x, this.tip.y, this.tip.z, (Math.random() - 0.5) * 1.6, Math.random() * 1.4, (Math.random() - 0.5) * 1.6,
            Math.random() < 0.5 ? WHITE : this.glow, 0.25 + Math.random() * 0.25, 0.5 + Math.random() * 0.5, { gravity: 1.2 });
        }
        if (info.orb) {
          this.beam.visible = true;
          this.beam.position.copy(info.orb);
          const d = this.tmp.copy(this.tip).sub(info.orb);
          this.beam.scale.set(1 + Math.sin(t * 40) * 0.4, 1 + Math.sin(t * 40) * 0.4, d.length());
          this.beam.lookAt(this.tip);
        }
      } else this.beam.visible = false;
      if (holding) this.ambient(4, 0.8);
    } else if (this.mode === 'flight') {
      this.beam.visible = false;
      const p = Math.min(1, info.flight);
      const eased = 0.25 * p + 0.75 * p * p;           // gathers speed
      g.z = this.startZ + (this.endZ - this.startZ) * eased;
      g.y = Math.sin(t * 7) * 0.04 * (1 - p);
      this.haloMat.opacity = 0.6 + 0.2 * Math.sin(t * 20);
      // trail
      const n = Math.min(80, Math.ceil(this.allSamples.length * 0.25));
      for (let i = 0; i < n; i++) {
        const s = this.allSamples[(Math.random() * this.allSamples.length) | 0];
        P.emit(s[0] + (Math.random() - 0.5) * 0.1, s[1] + g.y + (Math.random() - 0.5) * 0.1, g.z,
          (Math.random() - 0.5) * 0.3, (Math.random() - 0.5) * 0.3, -this.dir * 0.8,
          Math.random() < 0.3 ? WHITE : this.color, 0.22, 0.35 + Math.random() * 0.25, { drag: 2 });
      }
    }
  }

  ambient(n, speed) {
    for (let i = 0; i < n; i++) {
      const s = this.allSamples[(Math.random() * this.allSamples.length) | 0];
      P_emitSoft(this.particles, s[0], s[1] + this.group.position.y, this.group.position.z, speed, this.glow);
    }
  }

  launch() { this.mode = 'flight'; this.setReveal(1); this.beam.visible = false; }

  // status[stroke][sample]: 0 miss, 1 blocked, 2 hit
  explode(status) {
    const P = this.particles;
    const z = this.endZ;
    this.strokes.forEach((s, si) => {
      s.samples.forEach(([x, y], i) => {
        const st = status?.[si]?.[i] ?? 0;
        if (st === 1) {
          for (let k = 0; k < 5; k++) P.emit(x, y, z, rnd(2.5), rnd(2.5) + 0.8, -this.dir * (1 + Math.random() * 3),
            k % 2 ? GOLD : this.glow, 0.3 + Math.random() * 0.3, 0.6 + Math.random() * 0.6, { gravity: 3, drag: 1.2 });
        } else if (st === 2) {
          for (let k = 0; k < 7; k++) P.emit(x, y, z + this.dir * 0.75, rnd(4), rnd(4) + 1, rnd(4) + this.dir * 2,
            k % 3 === 0 ? WHITE : k % 3 === 1 ? RED : this.color, 0.35 + Math.random() * 0.4, 0.7 + Math.random() * 0.7, { gravity: 2.5, drag: 1.5 });
        } else {
          for (let k = 0; k < 3; k++) P.emit(x + rnd(0.05), y + rnd(0.05), z, rnd(0.4), rnd(0.4), this.dir * (9 + Math.random() * 3),
            k ? this.color : WHITE, 0.28, 1.0 + Math.random() * 0.5, { drag: 0.6 });
        }
      });
    });
    this.dispose();
  }

  dispose() {
    if (this.done) return;
    this.done = true;
    this.scene.remove(this.group);
    this.scene.remove(this.beam);
    for (const s of this.strokes) for (const m of s.meshes) m.geometry.dispose();
    this.beam.geometry.dispose();
    for (const m of [this.coreMat, this.haloMat, this.outerMat, this.beam.material]) m.dispose();
  }
}

const rnd = (a) => (Math.random() - 0.5) * a;
function P_emitSoft(P, x, y, z, speed, color) {
  P.emit(x, y, z, rnd(speed), rnd(speed) + 0.3, rnd(speed), color, 0.2 + Math.random() * 0.2, 0.6 + Math.random() * 0.6, { drag: 1 });
}

export class ShieldFX {
  constructor(scene, particles, defenderSlot) {
    this.scene = scene;
    this.particles = particles;
    this.z = shieldZ(defenderSlot);
    this.group = new THREE.Group();
    scene.add(this.group);
    this.coreMat = new THREE.MeshBasicMaterial({ color: 0xfff4c8, transparent: true, opacity: 0.95 });
    this.haloMat = new THREE.MeshBasicMaterial({ color: 0xffc23d, transparent: true, opacity: 0.35, blending: THREE.AdditiveBlending, depthWrite: false });
    this.meshes = [];
    this.lastCount = [];
    this.fade = 1;
    this.fading = false;
  }

  setStrokes(strokes) {
    for (const m of this.meshes) { this.group.remove(m); m.geometry.dispose(); }
    this.meshes = [];
    strokes.forEach((pts, i) => {
      if (!pts.length) return;
      const a = tubeFor(pts, R.SHIELD_RADIUS * 0.55, this.z);
      const b = tubeFor(pts, R.SHIELD_RADIUS * 1.15, this.z);
      const m1 = new THREE.Mesh(a.geo, this.coreMat), m2 = new THREE.Mesh(b.geo, this.haloMat);
      this.group.add(m1, m2);
      this.meshes.push(m1, m2);
      // sparks where the shield is growing
      const prev = this.lastCount[i] || 0;
      for (let k = prev; k < pts.length; k += 2) {
        const [x, y] = pts[k];
        for (let j = 0; j < 3; j++) this.particles.emit(x, y, this.z, rnd(2), rnd(2) + 0.5, rnd(2), j ? GOLD : WHITE, 0.3, 0.5 + Math.random() * 0.4, { gravity: 1.5 });
      }
      this.lastCount[i] = pts.length;
    });
  }

  flash() { this.flashT = 1; }

  startFade() { this.fading = true; }

  update(t, dt) {
    if (this.flashT > 0) this.flashT = Math.max(0, this.flashT - dt * 2);
    if (this.fading) this.fade = Math.max(0, this.fade - dt * 0.8);
    const shimmer = 0.85 + 0.15 * Math.sin(t * 14);
    this.coreMat.opacity = 0.95 * this.fade;
    this.haloMat.opacity = (0.3 * shimmer + 0.5 * (this.flashT || 0)) * this.fade;
  }

  dispose() {
    this.scene.remove(this.group);
    for (const m of this.meshes) m.geometry.dispose();
    this.coreMat.dispose();
    this.haloMat.dispose();
  }
}
