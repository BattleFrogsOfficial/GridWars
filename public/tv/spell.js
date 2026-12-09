// Spell trains, shields and hitboxes.
//
// A cast drawing appears all at once in front of its caster, then leaves as a "roller coaster":
// each piece departs in drawing order and keeps its x/y offset, so the drawing streams down the
// lane like a train. Every piece is resolved separately by the server: blocked by the shield,
// hit the hitbox, missed (flies past), or collided with an enemy piece (dissipates in the air).

import * as THREE from 'three';
import { RULES as R, PLAYER_COLORS, PIECE, pieceZ, laneDir, playerZ, shieldZ } from '/shared/rules.js';

const WHITE = new THREE.Color(1, 1, 1);
const GOLD = new THREE.Color(1, 0.8, 0.3);
const RED = new THREE.Color(1, 0.25, 0.15);
const MIST = new THREE.Color(0.75, 0.7, 1);

const BEAD = new THREE.IcosahedronGeometry(1, 1);
const M = new THREE.Matrix4();
const Q = new THREE.Quaternion();
const V = new THREE.Vector3();
const SC = new THREE.Vector3();

const APPEAR_MS = 220;
const MISS_FLY = 7;          // how far past the defender a missed piece keeps flying

export class SpellTrain {
  constructor(scene, particles, spell) {
    this.scene = scene;
    this.particles = particles;
    this.spell = spell;
    this.caster = spell.caster;
    this.dir = laneDir(this.caster);
    const n = spell.pieces.length;
    const pc = PLAYER_COLORS[this.caster];
    this.color = new THREE.Color(pc.hex);
    this.glow = new THREE.Color(pc.glow);

    this.coreMat = new THREE.MeshBasicMaterial({ color: this.glow.clone().lerp(WHITE, 0.35) });
    this.haloMat = new THREE.MeshBasicMaterial({ color: this.color, transparent: true, opacity: 0.45, blending: THREE.AdditiveBlending, depthWrite: false });
    this.core = new THREE.InstancedMesh(BEAD, this.coreMat, n);
    this.halo = new THREE.InstancedMesh(BEAD, this.haloMat, n);
    for (const m of [this.core, this.halo]) {
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      m.frustumCulled = false;
      scene.add(m);
    }
    // 0 = shown, 1 = gone. Pieces the server already resolved (reconnect) start gone, except misses.
    this.gone = new Uint8Array(n);
    this.missedAt = new Float32Array(n).fill(-1);
    spell.fate.forEach((f, i) => { if (f !== PIECE.FLYING && f !== PIECE.MISSED) this.gone[i] = 1; });
    this.endZ = playerZ(this.caster ^ 1) + this.dir * MISS_FLY;
  }

  piecePos(i, now, out) {
    const [x, y, s] = this.spell.pieces[i];
    return out.set(x, y, pieceZ(this.caster, now - this.spell.castAt, s));
  }

  // Called when the server reports a piece's fate.
  resolve(i, fate, now) {
    if (this.gone[i]) return;
    const p = this.piecePos(i, now, V);
    const P = this.particles;
    if (fate === PIECE.MISSED) return;          // keeps flying past; faded in update()
    this.gone[i] = 1;
    if (fate === PIECE.BLOCKED) {
      for (let k = 0; k < 4; k++) {
        P.emit(p.x, p.y, p.z, (Math.random() - 0.5) * 4, (Math.random() - 0.2) * 3, -this.dir * Math.random() * 3,
          k ? GOLD : WHITE, 0.25 + Math.random() * 0.2, 0.4 + Math.random() * 0.4, { gravity: 5, drag: 1.5 });
      }
    } else if (fate === PIECE.HIT) {
      for (let k = 0; k < 5; k++) {
        P.emit(p.x, p.y, p.z, (Math.random() - 0.5) * 5, Math.random() * 4, (Math.random() - 0.5) * 3,
          k % 2 ? RED : this.glow, 0.3 + Math.random() * 0.3, 0.5 + Math.random() * 0.5, { gravity: 4, drag: 1.4 });
      }
    } else if (fate === PIECE.COLLIDED) {
      // Dissipate: a soft, slow puff that drifts upward and fades.
      for (let k = 0; k < 3; k++) {
        P.emit(p.x, p.y, p.z, (Math.random() - 0.5) * 0.8, 0.3 + Math.random() * 0.6, (Math.random() - 0.5) * 0.8,
          k ? MIST : this.glow, 0.35 + Math.random() * 0.25, 0.9 + Math.random() * 0.8, { gravity: -0.4, drag: 2, alpha: 0.7 });
      }
    }
  }

  // Returns false once every piece is gone.
  update(now, dt) {
    const sp = this.spell, n = sp.pieces.length;
    const age = now - sp.castAt;
    const appear = Math.min(1, Math.max(0, age / APPEAR_MS));
    const trail = Math.random() < 0.5;
    let alive = 0;
    for (let i = 0; i < n; i++) {
      let scale = 0;
      if (!this.gone[i]) {
        this.piecePos(i, now, V);
        scale = R.SPELL_RADIUS * (0.4 + 0.6 * appear);
        if (sp.fate[i] === PIECE.MISSED) {
          const left = (this.endZ - V.z) * this.dir;     // distance still to fly
          if (left <= 0) { this.gone[i] = 1; scale = 0; }
          else scale *= Math.min(1, left / 3);
        }
        if (!this.gone[i]) {
          alive++;
          // sparse trail sparks off moving pieces
          if (trail && (i % 7 === (Math.floor(now / 30) % 7)) && age > 0) {
            this.particles.emit(V.x, V.y, V.z, (Math.random() - 0.5) * 0.4, (Math.random() - 0.5) * 0.4, -this.dir * 0.5,
              this.glow, 0.18, 0.35, { drag: 2 });
          }
        }
      }
      SC.setScalar(scale * 0.75);
      M.compose(V, Q, SC);
      this.core.setMatrixAt(i, M);
      SC.setScalar(scale * 2.1);
      M.compose(V, Q, SC);
      this.halo.setMatrixAt(i, M);
    }
    this.core.instanceMatrix.needsUpdate = this.halo.instanceMatrix.needsUpdate = true;
    return alive > 0;
  }

  dispose() {
    for (const m of [this.core, this.halo]) { this.scene.remove(m); m.dispose(); }
    this.coreMat.dispose();
    this.haloMat.dispose();
  }
}

// The round shield each player holds up in front of their wizard.
export class ShieldDisc {
  constructor(scene, particles, slot) {
    this.particles = particles;
    this.slot = slot;
    this.group = new THREE.Group();
    this.group.position.z = shieldZ(slot);
    this.fillMat = new THREE.MeshBasicMaterial({ color: GOLD, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
    this.ringMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1, 0.92, 0.6), transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false });
    this.group.add(new THREE.Mesh(new THREE.CircleGeometry(R.SHIELD_RADIUS, 40), this.fillMat));
    this.ring = new THREE.Mesh(new THREE.TorusGeometry(R.SHIELD_RADIUS, 0.03, 6, 48), this.ringMat);
    this.group.add(this.ring);
    this.runes = new THREE.Mesh(new THREE.RingGeometry(R.SHIELD_RADIUS * 0.55, R.SHIELD_RADIUS * 0.6, 6), this.ringMat);
    this.group.add(this.runes);
    this.light = new THREE.PointLight(0xffc040, 0, 3, 1.5);
    this.group.add(this.light);
    scene.add(this.group);
    this.on = 0;
    this.want = false;
    this.flashT = 0;
    this.pos = new THREE.Vector2();
  }
  set(p) {
    this.want = !!p;
    if (p) {
      if (this.on < 0.05) this.pos.set(p[0], p[1]);
      this.target = p;
    }
  }
  flash() { this.flashT = 1; }
  update(t, dt) {
    this.on += ((this.want ? 1 : 0) - this.on) * Math.min(1, dt * 10);
    if (this.target) {
      const k = Math.min(1, dt * 20);
      this.pos.x += (this.target[0] - this.pos.x) * k;
      this.pos.y += (this.target[1] - this.pos.y) * k;
    }
    this.flashT = Math.max(0, this.flashT - dt * 4);
    this.group.position.x = this.pos.x;
    this.group.position.y = this.pos.y;
    this.group.visible = this.on > 0.01;
    this.fillMat.opacity = this.on * (0.22 + 0.5 * this.flashT);
    this.ringMat.opacity = this.on * (0.75 + 0.25 * Math.sin(t * 5));
    this.runes.rotation.z = t * 0.8;
    this.light.intensity = this.on * (1.5 + 6 * this.flashT);
  }
}

// Faint outline of each player's hitbox, so players learn what they must protect.
export function hitboxFrame(slot) {
  const H = R.HITBOX;
  const geo = new THREE.EdgesGeometry(new THREE.BoxGeometry(H.halfW * 2, H.top - H.bottom, 0.5));
  const mat = new THREE.LineBasicMaterial({ color: PLAYER_COLORS[slot].hex, transparent: true, opacity: 0.28, depthWrite: false });
  const box = new THREE.LineSegments(geo, mat);
  box.position.set(0, (H.top + H.bottom) / 2, playerZ(slot));
  return box;
}
