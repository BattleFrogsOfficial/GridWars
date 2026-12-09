// Spellcasting effects around the wizards:
//   charge(i, amount)  while a player draws: motes of light spiral into the wizard's wand orb,
//                      faster and brighter the more mana the drawing holds
//   cast(i)            a cast: a sigil of runes flares open in front of the wizard, a ring of
//                      light races across the tower top, a column of light rises and the orb
//                      bursts outward
// Everything is sprites and additive particles, no extra lights (cheap on the Pi).

import * as THREE from 'three';
import { PLAYER_COLORS, laneDir, playerZ } from '/shared/rules.js';

const WHITE = new THREE.Color(1, 1, 1);
const V = new THREE.Vector3();

function sigilTexture() {
  const S = 512, c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d');
  g.translate(S / 2, S / 2);
  g.strokeStyle = '#fff';
  g.lineCap = g.lineJoin = 'round';
  g.shadowColor = '#fff';
  g.shadowBlur = 8;
  const ring = (r, w) => { g.lineWidth = w; g.beginPath(); g.arc(0, 0, r, 0, Math.PI * 2); g.stroke(); };
  ring(S * 0.47, 5); ring(S * 0.43, 2); ring(S * 0.3, 3); ring(S * 0.12, 3);
  let seed = 11;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  // runes around the band
  for (let i = 0; i < 24; i++) {
    g.save();
    g.rotate(i * Math.PI / 12);
    g.translate(0, -S * 0.365);
    g.lineWidth = 3;
    g.beginPath();
    const n = 2 + Math.floor(rnd() * 3);
    for (let k = 0; k < n; k++) { g.moveTo((rnd() - 0.5) * 26, (rnd() - 0.5) * 30); g.lineTo((rnd() - 0.5) * 26, (rnd() - 0.5) * 30); }
    g.stroke();
    g.restore();
  }
  // two interlaced triangles
  g.lineWidth = 4;
  for (const off of [0, Math.PI]) {
    g.beginPath();
    for (let i = 0; i <= 3; i++) { const a = off + i * Math.PI * 2 / 3 - Math.PI / 2; g[i ? 'lineTo' : 'moveTo'](Math.cos(a) * S * 0.3, Math.sin(a) * S * 0.3); }
    g.stroke();
  }
  // spokes
  g.lineWidth = 2;
  for (let i = 0; i < 12; i++) {
    const a = i * Math.PI / 6;
    g.beginPath(); g.moveTo(Math.cos(a) * S * 0.12, Math.sin(a) * S * 0.12); g.lineTo(Math.cos(a) * S * 0.3, Math.sin(a) * S * 0.3); g.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function beamTexture() {
  const c = document.createElement('canvas');
  c.width = 64; c.height = 256;
  const g = c.getContext('2d');
  const h = g.createLinearGradient(0, 0, 64, 0);
  h.addColorStop(0, 'rgba(255,255,255,0)'); h.addColorStop(0.5, 'rgba(255,255,255,1)'); h.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = h; g.fillRect(0, 0, 64, 256);
  g.globalCompositeOperation = 'destination-in';
  const v = g.createLinearGradient(0, 0, 0, 256);
  v.addColorStop(0, 'rgba(0,0,0,0)'); v.addColorStop(0.6, 'rgba(0,0,0,0.8)'); v.addColorStop(1, 'rgba(0,0,0,1)');
  g.fillStyle = v; g.fillRect(0, 0, 64, 256);
  return new THREE.CanvasTexture(c);
}

const add = (map, color) => new THREE.MeshBasicMaterial({
  map, color, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
});

export class CastFX {
  constructor(scene, particles, wizards) {
    this.particles = particles;
    this.wizards = wizards;
    const sigil = sigilTexture(), beam = beamTexture();
    this.slots = [0, 1].map((i) => {
      const c = PLAYER_COLORS[i], color = new THREE.Color(c.hex), glow = new THREE.Color(c.glow);
      const dir = laneDir(i), z = playerZ(i);
      const g = new THREE.Group();
      scene.add(g);
      // the sigil, standing upright in front of the wizard
      const front = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), add(sigil, glow));
      front.position.set(0, 1.45, z + dir * 1.1);
      if (dir < 0) front.rotation.y = Math.PI;
      // the same sigil on the tower top under their feet
      const floor = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), add(sigil, color));
      floor.rotation.x = -Math.PI / 2;
      floor.position.set(0, 0.03, z);
      // a column of light
      const column = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.75, 6, 24, 1, true), add(beam, glow));
      column.position.set(0, 3, z);
      g.add(front, floor, column);
      return { color, glow, dir, z, front, floor, column, castT: -1, charge: 0 };
    });
  }

  // front: false leaves out the upright sigil (the victory close-up looks through where it stands)
  cast(i, { front = true } = {}) {
    const s = this.slots[i];
    s.castT = 0;
    s.showFront = front;
    const P = this.particles, orb = this.wizards[i].orbWorld(V);
    // the orb bursts: a sphere of sparks
    for (let k = 0; k < 40; k++) {
      const a = Math.random() * Math.PI * 2, b = Math.acos(Math.random() * 2 - 1), sp = 2 + Math.random() * 4;
      P.emit(orb.x, orb.y, orb.z, Math.sin(b) * Math.cos(a) * sp, Math.cos(b) * sp, Math.sin(b) * Math.sin(a) * sp + s.dir * 2,
        k % 3 ? s.glow : WHITE, 0.18 + Math.random() * 0.2, 0.5 + Math.random() * 0.5, { drag: 2.5, gravity: 1 });
    }
    P.emit(orb.x, orb.y, orb.z, 0, 0, 0, WHITE, 2.2, 0.25, { drag: 0 });
    // embers rising round the tower top
    for (let k = 0; k < 24; k++) {
      const a = Math.random() * Math.PI * 2, r = 0.8 + Math.random() * 0.6;
      P.emit(Math.cos(a) * r, 0.1, s.z + Math.sin(a) * r, Math.cos(a) * 0.5, 1.5 + Math.random() * 2.5, Math.sin(a) * 0.5,
        s.color, 0.16 + Math.random() * 0.12, 0.9 + Math.random() * 0.6, { drag: 1, gravity: -0.5 });
    }
  }

  // amount: the mana in the drawing being made (0 = not drawing)
  charge(i, amount) { this.slots[i].charge = amount; }

  update(t, dt) {
    for (const [i, s] of this.slots.entries()) {
      // charging motes
      if (s.charge > 0) {
        const orb = this.wizards[i].orbWorld(V), k = Math.min(1, s.charge / 40);
        const n = Math.random() < 0.35 + k ? (k > 0.6 ? 2 : 1) : 0;
        for (let m = 0; m < n; m++) {
          const a = Math.random() * Math.PI * 2, b = Math.random() * Math.PI, r = 0.7 + Math.random() * 0.4, life = 0.45 + Math.random() * 0.2;
          const ox = Math.sin(b) * Math.cos(a) * r, oy = Math.cos(b) * r * 0.7, oz = Math.sin(b) * Math.sin(a) * r;
          this.particles.emit(orb.x + ox, orb.y + oy, orb.z + oz, -ox / life, -oy / life, -oz / life,
            Math.random() < 0.3 ? WHITE : s.glow, 0.1 + 0.08 * k, life, { drag: 0, alpha: 0.9 });
        }
      }
      // the cast flare
      if (s.castT < 0) continue;
      s.castT += dt;
      const c = s.castT;
      const open = 1 - Math.pow(1 - Math.min(1, c / 0.35), 3);           // fast ease-out
      const fade = c < 0.5 ? 1 : Math.max(0, 1 - (c - 0.5) / 0.9);
      s.front.scale.setScalar(0.3 + 2.1 * open);
      s.front.rotation.z = c * 1.6 * (s.dir < 0 ? -1 : 1);
      s.front.material.opacity = s.showFront ? fade * 0.95 : 0;
      s.floor.scale.setScalar(1 + 2.4 * open);
      s.floor.rotation.z = -c * 0.9;
      s.floor.material.opacity = fade * 0.8;
      const colK = c < 0.12 ? c / 0.12 : Math.max(0, 1 - (c - 0.12) / 0.7);
      s.column.material.opacity = colK * 0.55;
      s.column.scale.set(1 - 0.5 * open, 0.4 + 0.6 * open, 1 - 0.5 * open);
      s.column.position.y = 3 * s.column.scale.y;
      if (c > 1.5) {
        s.castT = -1;
        s.front.material.opacity = s.floor.material.opacity = s.column.material.opacity = 0;
      }
    }
  }
}
