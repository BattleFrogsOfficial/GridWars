// The victory sequence, played on the full screen when a duel is won (about nine seconds):
//
//   0.0  close on the winner: both arms raised, they gather a final spell; a sun of light swells
//        at their staff while sigils flare and motes stream in      (sfx.conjure)
//   3.2  from the lakeside: they hurl it; a blazing comet crosses the lake  (sfx.unleash)
//   4.1  it strikes: the rival is charred to a coal-black statue, their tower bursts apart into
//        tumbling stones that rain into the lake, and the statue crumbles into drifting ash
//                                                                   (sfx.explode, sfx.ash)
//   7.6  back to the winner, celebrating; the results card drops    (sfx.fanfare, results.js)
//
// The camera stays near the spots the world was rendered from (tools/blender/build_world.py),
// so the backdrop holds. Everything is undone by stop() (rematch or back to the lobby).

import * as THREE from 'three';
import { PLAYER_COLORS, laneDir, playerZ } from '/shared/rules.js';
import { sceneMaterial, glowTexture, PEDESTAL_R } from './scene.js';

const WHITE = new THREE.Color(1, 1, 1);
const FIRE = new THREE.Color(1, 0.55, 0.15);
const EMBER = new THREE.Color(1, 0.3, 0.05);
const GRAVITY = 9.8;
const WATER_Y = -6;
const T_UNLEASH = 3.2, T_HIT = 4.1, T_BACK = 7.6;
const ease = (u) => { u = Math.min(1, Math.max(0, u)); return u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2; };
const V = new THREE.Vector3(), V2 = new THREE.Vector3();

// Dark, non-glowing particles (ash and dust): normal blending, unlike the glowing Particles.
class Ash {
  constructor(scene, max = 1500) {
    this.max = max; this.n = 0;
    this.p = new Float32Array(max * 3); this.v = new Float32Array(max * 3);
    this.life = new Float32Array(max); this.maxLife = new Float32Array(max);
    this.c = new Float32Array(max * 4); this.s = new Float32Array(max);
    const g = new THREE.BufferGeometry();
    this.aP = new THREE.BufferAttribute(this.p, 3).setUsage(THREE.DynamicDrawUsage);
    this.aC = new THREE.BufferAttribute(this.c, 4).setUsage(THREE.DynamicDrawUsage);
    this.aS = new THREE.BufferAttribute(this.s, 1).setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('position', this.aP); g.setAttribute('rgba', this.aC); g.setAttribute('size', this.aS);
    this.mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false,
      uniforms: { map: { value: glowTexture(32) }, scale: { value: 600 } },
      vertexShader: `attribute vec4 rgba; attribute float size; uniform float scale; varying vec4 vC;
        void main(){ vC = rgba; vec4 mv = modelViewMatrix * vec4(position, 1.0); gl_PointSize = size * scale / max(0.1, -mv.z); gl_Position = projectionMatrix * mv; }`,
      fragmentShader: `uniform sampler2D map; varying vec4 vC;
        void main(){ float a = texture2D(map, gl_PointCoord).a; gl_FragColor = vec4(vC.rgb, vC.a * a); }`,
    });
    this.points = new THREE.Points(g, this.mat);
    this.points.frustumCulled = false;
    this.points.geometry.setDrawRange(0, 0);
    scene.add(this.points);
  }
  emit(x, y, z, vx, vy, vz, grey, size, life, alpha = 0.85) {
    const i = this.n < this.max ? this.n++ : Math.floor(Math.random() * this.max);
    this.p.set([x, y, z], i * 3); this.v.set([vx, vy, vz], i * 3);
    this.c.set([grey, grey * 0.95, grey * 0.92, alpha], i * 4);
    this.s[i] = size; this.life[i] = this.maxLife[i] = life;
  }
  clear() { this.n = 0; this.points.geometry.setDrawRange(0, 0); }
  update(dt, h) {
    this.mat.uniforms.scale.value = h * 0.9;
    let n = this.n;
    for (let i = 0; i < n; i++) {
      this.life[i] -= dt;
      if (this.life[i] <= 0) {
        n--;
        if (i !== n) {
          this.p.copyWithin(i * 3, n * 3, n * 3 + 3); this.v.copyWithin(i * 3, n * 3, n * 3 + 3);
          this.c.copyWithin(i * 4, n * 4, n * 4 + 4); this.s[i] = this.s[n]; this.life[i] = this.life[n]; this.maxLife[i] = this.maxLife[n];
          i--;
        }
        continue;
      }
      const k = Math.exp(-0.8 * dt);
      this.v[i * 3] = this.v[i * 3] * k + 0.6 * dt;               // a breeze carries the ash away
      this.v[i * 3 + 1] = this.v[i * 3 + 1] * k + 0.25 * dt;
      this.v[i * 3 + 2] *= k;
      for (let a = 0; a < 3; a++) this.p[i * 3 + a] += this.v[i * 3 + a] * dt;
      this.c[i * 4 + 3] = Math.min(this.c[i * 4 + 3], (this.life[i] / this.maxLife[i]) * 1.2);
    }
    this.n = n;
    this.points.geometry.setDrawRange(0, n);
    this.aP.needsUpdate = this.aC.needsUpdate = this.aS.needsUpdate = true;
  }
}

export class Victory {
  constructor({ scene, particles, wizards, pedestals, castFx, sfx }) {
    Object.assign(this, { scene, particles, wizards, pedestals, castFx, sfx });
    this.t = -1;
    this.winner = -1;
    this.ash = new Ash(scene);
    // the gathered spell: a white-hot core in a swelling halo
    const glow = glowTexture(128);
    this.halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: glow, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
    this.core = new THREE.Sprite(new THREE.SpriteMaterial({ map: glow, color: WHITE, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
    this.flash = new THREE.Sprite(new THREE.SpriteMaterial({ map: glow, color: 0xffe0b0, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
    for (const s of [this.halo, this.core, this.flash]) { s.visible = false; scene.add(s); }
    // lightning crackling round the orb
    this.bolts = new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(16 * 6 * 3), 3)),
      new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
    this.bolts.frustumCulled = false;
    this.bolts.visible = false;
    scene.add(this.bolts);
    // the shockwave across the water
    this.wave = new THREE.Mesh(new THREE.RingGeometry(0.85, 1, 64), new THREE.MeshBasicMaterial({ color: 0xffd0a0, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide }));
    this.wave.rotation.x = -Math.PI / 2;
    this.wave.visible = false;
    scene.add(this.wave);
    // the tower's stones
    this.stones = [];
    this.stoneGeo = [new THREE.BoxGeometry(1, 0.6, 0.7), new THREE.DodecahedronGeometry(0.6, 0), new THREE.BoxGeometry(0.8, 0.8, 0.8)];
    this.stoneMat = [sceneMaterial('Brick'), sceneMaterial('Stone'), sceneMaterial('Cobble')];
  }

  get active() { return this.t >= 0; }

  start(winner) {
    this.stop();
    this.winner = winner;
    this.t = 0;
    this.loser = winner ^ 1;
    this.phase = '';
    const w = this.wizards[winner], l = this.wizards[this.loser];
    w.setState('finale');
    l.setState('defend');
    this.conjureSound = this.sfx.conjure();
    this.sfx.whoosh();
  }

  // Undo everything: the tower stands again, the wizards are whole.
  stop() {
    this.t = -1;
    this.conjureSound?.stop(0.3);
    this.conjureSound = null;
    for (const s of [this.halo, this.core, this.flash, this.bolts, this.wave]) s.visible = false;
    for (const st of this.stones) this.scene.remove(st.mesh);
    this.stones = [];
    this.ash.clear();
    for (const p of this.pedestals) p.group.visible = true;
    for (const w of this.wizards) { w.charred = 0; w.crumble = 0; w.root.position.y = 0; w.root.visible = true; }
    this.castFx.charge(0, 0); this.castFx.charge(1, 0);
  }

  // where the final spell gathers: above the winner's raised staff
  gatherPoint(out) {
    const w = this.wizards[this.winner];
    w.orbWorld(out);
    return out.add(V2.set(0, 0.35, 0));
  }

  update(t, dt, viewH) {
    this.ash.update(dt, viewH);
    if (this.t < 0) return;
    const prev = this.t;
    this.t += dt;
    const T = this.t, w = this.winner, l = this.loser;
    const W = this.wizards[w], L = this.wizards[l];
    const P = this.particles, col = new THREE.Color(PLAYER_COLORS[w].glow);
    const once = (at) => prev < at && T >= at;

    // ---- conjure ----
    if (T < T_UNLEASH) {
      const k = T / T_UNLEASH;
      this.castFx.charge(w, 60 + 200 * k);
      if (once(0.25) || once(1.4) || once(2.5)) this.castFx.cast(w, { front: false });
      const c = this.gatherPoint(V);
      this.halo.visible = this.core.visible = true;
      this.halo.position.copy(c); this.core.position.copy(c);
      this.halo.material.color.copy(col);
      const pulse = 1 + 0.08 * Math.sin(T * 30);
      this.halo.scale.setScalar((0.6 + 3.2 * k * k) * pulse);
      this.core.scale.setScalar((0.25 + 1.1 * k * k) * pulse);
      this.halo.material.opacity = 0.9; this.core.material.opacity = 1;
      // crackling arcs round the orb
      this.bolts.visible = true;
      this.bolts.material.color.copy(col).lerp(WHITE, 0.5);
      const a = this.bolts.geometry.attributes.position, R = 0.4 + 1.3 * k;
      for (let b = 0; b < 16; b++) {
        let x = c.x, y = c.y, z = c.z;
        const dx = Math.random() - 0.5, dy = Math.random() - 0.5, dz = Math.random() - 0.5, len = Math.hypot(dx, dy, dz) || 1;
        for (let s = 0; s < 3; s++) {          // three jagged segments per bolt
          const i = (b * 6 + s * 2) * 3;
          a.array[i] = x; a.array[i + 1] = y; a.array[i + 2] = z;
          x += (dx / len) * R / 3 + (Math.random() - 0.5) * 0.25;
          y += (dy / len) * R / 3 + (Math.random() - 0.5) * 0.25;
          z += (dz / len) * R / 3 + (Math.random() - 0.5) * 0.25;
          a.array[i + 3] = x; a.array[i + 4] = y; a.array[i + 5] = z;
        }
      }
      a.needsUpdate = true;
      this.bolts.material.opacity = Math.random() < 0.6 ? 0.9 : 0.2;
      // sparks spiralling up round the winner
      for (let i = 0; i < 3; i++) {
        const ang = T * 5 + i * 2.1, r = 1.4 - k * 0.6;
        P.emit(Math.cos(ang) * r, 0.2 + Math.random() * 0.4, playerZ(w) + Math.sin(ang) * r, -Math.sin(ang) * 1.5, 2 + Math.random() * 2, Math.cos(ang) * 1.5,
          col, 0.14, 1.0, { drag: 0.6 });
      }
    }
    // ---- unleash: the comet ----
    if (once(T_UNLEASH)) {
      W.setState('unleash');
      this.conjureSound?.stop(0.15); this.conjureSound = null;
      this.sfx.unleash();
      this.castFx.charge(w, 0);
      this.bolts.visible = false;
      this.from = this.gatherPoint(new THREE.Vector3());
      this.to = new THREE.Vector3(0, 1.6, playerZ(l));
    }
    if (T >= T_UNLEASH && T < T_HIT) {
      const u = (T - T_UNLEASH) / (T_HIT - T_UNLEASH), e = u * u;
      const c = V.lerpVectors(this.from, this.to, e);
      c.y += Math.sin(u * Math.PI) * 1.2;
      this.halo.position.copy(c); this.core.position.copy(c);
      this.halo.scale.setScalar(3.4); this.core.scale.setScalar(1.3);
      for (let i = 0; i < 14; i++) {
        P.emit(c.x + (Math.random() - 0.5) * 0.5, c.y + (Math.random() - 0.5) * 0.5, c.z + (Math.random() - 0.5) * 0.5,
          (Math.random() - 0.5) * 2, (Math.random() - 0.5) * 2, (Math.random() - 0.5) * 2,
          i % 3 ? col : WHITE, 0.3 + Math.random() * 0.4, 0.6 + Math.random() * 0.5, { drag: 2 });
      }
    }
    // ---- impact ----
    if (once(T_HIT)) this.impact();
    if (T >= T_HIT) {
      const u = T - T_HIT;
      this.flash.visible = u < 0.6;
      this.flash.scale.setScalar(4 + u * 30);
      this.flash.material.opacity = Math.max(0, 1 - u / 0.6);
      this.wave.visible = u < 1.6;
      this.wave.scale.setScalar(1 + u * 16);
      this.wave.material.opacity = Math.max(0, 0.8 * (1 - u / 1.6));
      L.charred = Math.min(1, u / 0.25);
      if (u < 0.9) L.root.position.y = -u * u * 0.4;             // the statue hangs, then sags
      if (u > 0.7 && L.crumble < 1) {                             // and crumbles into ash
        L.crumble = Math.min(1, (u - 0.7) / 1.6);
        if (once(T_HIT + 0.7)) this.sfx.ash();
        const top = 2.4 * (1 - L.crumble);
        for (let i = 0; i < 16; i++) {
          const y = Math.random() * top, r = 0.45 * Math.random();
          const a = Math.random() * Math.PI * 2;
          this.ash.emit(Math.cos(a) * r, L.root.position.y + y, playerZ(l) + Math.sin(a) * r,
            (Math.random() - 0.3) * 1.2, 0.3 + Math.random() * 0.8, (Math.random() - 0.5) * 1.2,
            0.08 + Math.random() * 0.18, 0.08 + Math.random() * 0.12, 2.5 + Math.random() * 2);
          if (i % 5 === 0) P.emit(Math.cos(a) * r, L.root.position.y + y, playerZ(l) + Math.sin(a) * r, (Math.random() - 0.3), 0.5 + Math.random(), (Math.random() - 0.5),
            EMBER, 0.08, 1.2 + Math.random(), { drag: 0.6, gravity: -0.3 });
        }
      }
      if (u > 0.25 && u < 1.2) this.halo.visible = this.core.visible = false;
      this.updateStones(dt);
    }
    // ---- back to the winner ----
    if (once(T_BACK)) { W.setState('victory'); this.onBack?.(); }
  }

  impact() {
    const l = this.loser, z = playerZ(l), P = this.particles;
    this.sfx.explode();
    this.halo.visible = this.core.visible = false;
    this.flash.position.set(0, 1.4, z);
    this.wave.position.set(0, 0.3, z);
    // a fireball
    for (let i = 0; i < 160; i++) {
      const a = Math.random() * Math.PI * 2, b = Math.acos(Math.random() * 2 - 1), sp = 2 + Math.random() * 9;
      P.emit(0, 1.0, z, Math.sin(b) * Math.cos(a) * sp, Math.abs(Math.cos(b)) * sp * 0.8 + 1, Math.sin(b) * Math.sin(a) * sp,
        i % 4 === 0 ? WHITE : i % 2 ? FIRE : EMBER, 0.35 + Math.random() * 0.6, 0.6 + Math.random() * 1.0, { drag: 2.2, gravity: -0.6 });
    }
    // dust and smoke
    for (let i = 0; i < 160; i++) {
      const a = Math.random() * Math.PI * 2, sp = 1 + Math.random() * 4;
      this.ash.emit(Math.cos(a) * 0.8, -Math.random() * 4, z + Math.sin(a) * 0.8, Math.cos(a) * sp, 1 + Math.random() * 3, Math.sin(a) * sp,
        0.12 + Math.random() * 0.12, 0.5 + Math.random() * 0.9, 2.5 + Math.random() * 2.5, 0.55);
    }
    // the tower bursts into stones
    this.pedestals[l].group.visible = false;
    const away = laneDir(this.winner);               // the blast pushes away from the winner
    for (let i = 0; i < 70; i++) {
      const y = 0.2 - Math.random() * 5.8, a = Math.random() * Math.PI * 2, r = PEDESTAL_R * (0.5 + 0.5 * Math.random());
      const mesh = new THREE.Mesh(this.stoneGeo[i % 3], this.stoneMat[i % 3]);
      const s = 0.25 + Math.random() * 0.45 * (y > -1 ? 1 : 1.4);
      mesh.scale.set(s * (0.8 + Math.random() * 0.5), s * (0.8 + Math.random() * 0.5), s * (0.8 + Math.random() * 0.5));
      mesh.position.set(Math.cos(a) * r, y, z + Math.sin(a) * r);
      mesh.rotation.set(Math.random() * 6, Math.random() * 6, Math.random() * 6);
      mesh.castShadow = true;
      this.scene.add(mesh);
      const power = (y + 6) / 6;                      // the top flies furthest
      const sp = 2 + Math.random() * 6 * power;
      this.stones.push({
        mesh,
        v: new THREE.Vector3(Math.cos(a) * sp, 2 + Math.random() * 7 * power, Math.sin(a) * sp + away * Math.random() * 4 * power),
        w: new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(10),
        delay: (-y) * 0.04,                            // the blast runs down the tower
      });
    }
  }

  updateStones(dt) {
    const P = this.particles;
    for (let i = this.stones.length - 1; i >= 0; i--) {
      const s = this.stones[i];
      if (s.delay > 0) { s.delay -= dt; continue; }
      s.v.y -= GRAVITY * dt;
      s.mesh.position.addScaledVector(s.v, dt);
      s.mesh.rotation.x += s.w.x * dt; s.mesh.rotation.y += s.w.y * dt; s.mesh.rotation.z += s.w.z * dt;
      if (s.mesh.position.y < WATER_Y) {              // splash
        const p = s.mesh.position;
        for (let k = 0; k < 6; k++) P.emit(p.x, WATER_Y + 0.1, p.z, (Math.random() - 0.5) * 2, 2 + Math.random() * 3, (Math.random() - 0.5) * 2, new THREE.Color(0.6, 0.7, 1), 0.15, 0.7, { gravity: 9, drag: 0.5, alpha: 0.6 });
        this.scene.remove(s.mesh);
        this.stones.splice(i, 1);
      }
    }
  }

  // The camera for the whole sequence: { pos, look, fov, shake }
  camera(out) {
    const T = this.t, w = this.winner, l = this.loser;
    const zw = playerZ(w), fw = laneDir(w), zl = playerZ(l), m = w === 0 ? 1 : -1;
    if (T < T_UNLEASH) {
      // close on the winner's face, drifting round and in as the spell swells
      const u = ease(T / T_UNLEASH);
      out.pos.set(m * (0.9 - 0.6 * u), 2.1 - 0.25 * u, zw + fw * (3.6 - 1.2 * u));
      out.look.set(0, 2.15 + 0.5 * u, zw);
      out.fov = 42 - 8 * u;
      out.shake = T > 2.4 ? (T - 2.4) * 0.12 : 0;
      out.view = `fin-close${w}`;
    } else if (T < T_HIT + 0.2) {
      // from the lakeside, following the comet across
      const u = Math.min(1, (T - T_UNLEASH) / (T_HIT - T_UNLEASH));
      out.pos.set(m * 11, 4.5, 0);
      out.look.set(0, 1.8, zw + (zl - zw) * (0.15 + 0.75 * ease(u)));
      out.fov = 50;
      out.shake = 0;
      out.view = `fin-side${w}`;
    } else if (T < T_BACK) {
      // the blast: hold on the shattering tower, easing back as stones fly
      const u = (T - T_HIT) / (T_BACK - T_HIT);
      out.pos.set(m * 11, 4.5, 0);
      out.look.set(0, 0.6 - 2.4 * ease(Math.min(1, u * 1.4)), zl * (0.95 - 0.1 * u));
      out.fov = 46 + 10 * ease(Math.min(1, u * 2));
      out.shake = Math.max(0, 1 - (T - T_HIT) / 1.4) * 1.1;
      out.view = `fin-side${w}`;
    } else {
      // back to the winner, celebrating, a slow pan
      const u = T - T_BACK;
      out.pos.set(0, 2.6, zw + fw * 6);
      out.look.set(Math.sin(u * 0.3) * 1.2, 2.0, zw);
      out.fov = 50;
      out.shake = 0;
      out.view = `win${w}`;
    }
    return out;
  }
}
