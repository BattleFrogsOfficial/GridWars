// Spell trains and shields.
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
const V2 = new THREE.Vector3();
const SC = new THREE.Vector3();

const APPEAR_MS = 220;
const MISS_FLY = 7;          // how far past the defender a missed piece keeps flying
const TAIL = 6;              // glow samples per piece: the head and a comet tail behind it
const TAIL_MS = 28;          // time between tail samples

// soft round glow for the point sprites
let GLOW_TEX = null;
function glowTex() {
  if (GLOW_TEX) return GLOW_TEX;
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  const r = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  r.addColorStop(0, 'rgba(255,255,255,1)'); r.addColorStop(0.18, 'rgba(255,255,255,0.85)');
  r.addColorStop(0.45, 'rgba(255,255,255,0.28)'); r.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = r; g.fillRect(0, 0, 64, 64);
  GLOW_TEX = new THREE.CanvasTexture(c);
  return GLOW_TEX;
}
const GLOW_VERT = `attribute vec3 tint; attribute float size; uniform float scale; varying vec3 vC;
  void main(){ vC = tint; vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = size * scale / max(0.1, -mv.z); gl_Position = projectionMatrix * mv; }`;
const GLOW_FRAG = `uniform sampler2D map; varying vec3 vC;
  void main(){ vec4 t = texture2D(map, gl_PointCoord); gl_FragColor = vec4(vC * t.rgb, t.a); }`;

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
    this.hot = this.glow.clone().lerp(WHITE, 0.6);

    // How crowded each piece's neighbourhood is: a glow is ~0.6 units across and pieces sit 0.06
    // apart, so a densely scribbled drawing piles hundreds of additive glows on one spot and burns
    // out to white. Dim crowded pieces; a plain line (a couple of dozen neighbours) keeps full glow, and crowded
    // pieces also glow in the player's colour rather than white-hot.
    const CELL = 0.35, cells = new Map(), key = (cx, cy) => cx * 4096 + cy;
    for (const [x, y] of spell.pieces) { const k = key(Math.floor(x / CELL), Math.floor(y / CELL)); cells.set(k, (cells.get(k) || 0) + 1); }
    this.dim = new Float32Array(n);
    spell.pieces.forEach(([x, y], i) => {
      const cx = Math.floor(x / CELL), cy = Math.floor(y / CELL);
      let c = 0;
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) c += cells.get(key(cx + a, cy + b)) || 0;
      this.dim[i] = Math.min(1, 20 / c);     // so a patch adds up to about what a plain line does
    });

    // a white-hot bead at the heart of each piece
    this.coreMat = new THREE.MeshBasicMaterial({ color: this.hot });
    this.core = new InstancedBeads(BEAD, this.coreMat, n, scene);
    // the glow around it and its comet tail: one point sprite per sample
    const geo = new THREE.BufferGeometry();
    this.gPos = new THREE.BufferAttribute(new Float32Array(n * TAIL * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.gCol = new THREE.BufferAttribute(new Float32Array(n * TAIL * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.gSize = new THREE.BufferAttribute(new Float32Array(n * TAIL), 1).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', this.gPos);
    geo.setAttribute('tint', this.gCol);
    geo.setAttribute('size', this.gSize);
    this.glowMat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      uniforms: { map: { value: glowTex() }, scale: { value: 600 } },
      vertexShader: GLOW_VERT, fragmentShader: GLOW_FRAG,
    });
    this.glowPts = new THREE.Points(geo, this.glowMat);
    this.glowPts.frustumCulled = false;
    this.glowPts.onBeforeRender = (r) => { this.glowMat.uniforms.scale.value = r.getDrawingBufferSize(V2).y * 0.5 / Math.tan(THREE.MathUtils.degToRad(25)); };
    scene.add(this.glowPts);
    // 0 = shown, 1 = gone. Pieces the server already resolved (reconnect) start gone, except misses.
    this.gone = new Uint8Array(n);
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
      // sparks bouncing off the shield face, back toward the caster
      for (let k = 0; k < 6; k++) {
        P.emit(p.x, p.y, p.z, (Math.random() - 0.5) * 5, (Math.random() - 0.2) * 4, -this.dir * (1 + Math.random() * 3),
          k % 3 ? GOLD : WHITE, 0.2 + Math.random() * 0.2, 0.4 + Math.random() * 0.5, { gravity: 6, drag: 1.2 });
      }
      P.emit(p.x, p.y, p.z, 0, 0, 0, GOLD, 0.9, 0.18, { drag: 0 });
    } else if (fate === PIECE.HIT) {
      // a bright pop and embers: the defender's own camera is only a few steps behind them
      P.emit(p.x, p.y, p.z, 0, 0, 0, this.hot, 0.8, 0.16, { drag: 0, alpha: 0.9 });
      for (let k = 0; k < 4; k++) {
        P.emit(p.x, p.y, p.z, (Math.random() - 0.5) * 4, Math.random() * 3, (Math.random() - 0.5) * 3,
          k % 2 ? RED : this.glow, 0.16 + Math.random() * 0.14, 0.4 + Math.random() * 0.5, { gravity: 4, drag: 1.4, alpha: 0.85 });
      }
    } else if (fate === PIECE.COLLIDED) {
      // two spells met: a flash, then a soft puff that drifts upward and fades
      P.emit(p.x, p.y, p.z, 0, 0, 0, WHITE, 0.7, 0.14, { drag: 0, alpha: 0.8 });
      for (let k = 0; k < 4; k++) {
        P.emit(p.x, p.y, p.z, (Math.random() - 0.5) * 1.2, 0.3 + Math.random() * 0.8, (Math.random() - 0.5) * 1.2,
          k ? MIST : this.glow, 0.35 + Math.random() * 0.25, 0.9 + Math.random() * 0.8, { gravity: -0.4, drag: 2, alpha: 0.7 });
      }
    }
  }

  // Returns false once every piece is gone.
  update(now, dt) {
    const sp = this.spell, n = sp.pieces.length;
    const age = now - sp.castAt;
    const appear = Math.min(1, Math.max(0, age / APPEAR_MS));
    const pos = this.gPos.array, col = this.gCol.array, size = this.gSize.array;
    const tsec = now / 1000;
    let alive = 0;
    for (let i = 0; i < n; i++) {
      let scale = 0;
      if (!this.gone[i]) {
        this.piecePos(i, now, V);
        scale = R.SPELL_RADIUS * (0.4 + 0.6 * appear) * (0.9 + 0.15 * Math.sin(tsec * 23 + i * 1.7));
        if (sp.fate[i] === PIECE.MISSED) {
          const left = (this.endZ - V.z) * this.dir;     // distance still to fly
          if (left <= 0) { this.gone[i] = 1; scale = 0; }
          else scale *= Math.min(1, left / 3);
        }
        if (!this.gone[i]) {
          alive++;
          // a few sparks shed by moving pieces
          if (age > 0 && Math.random() < 0.05) {
            this.particles.emit(V.x, V.y, V.z, (Math.random() - 0.5) * 0.6, (Math.random() - 0.5) * 0.6, -this.dir * 0.8,
              this.glow, 0.14, 0.4, { drag: 2 });
          }
        }
      }
      SC.setScalar(scale * 1.1);
      M.compose(V, Q, SC);
      this.core.set(i, M);
      // head glow and tail samples at earlier moments of the same path
      const z0 = V.z;
      for (let k = 0; k < TAIL; k++) {
        const j = i * TAIL + k;
        let sz = 0;
        if (scale > 0) {
          if (k === 0) { pos[j * 3] = V.x; pos[j * 3 + 1] = V.y; pos[j * 3 + 2] = z0; sz = scale * 11; }
          else {
            this.piecePos(i, now - k * TAIL_MS, V2);
            if (Math.abs(V2.z - z0) > 0.02) { pos[j * 3] = V2.x; pos[j * 3 + 1] = V2.y; pos[j * 3 + 2] = V2.z; sz = scale * 8 * (1 - 0.8 * k / TAIL); }
          }
        }
        size[j] = sz;
        const c = k === 0 ? (this.dim[i] < 0.6 ? this.glow : this.hot) : this.color, a = (k === 0 ? 0.75 : 0.6 * (1 - k / TAIL)) * this.dim[i];
        col[j * 3] = c.r * a; col[j * 3 + 1] = c.g * a; col[j * 3 + 2] = c.b * a;
      }
    }
    this.core.flush();
    this.gPos.needsUpdate = this.gCol.needsUpdate = this.gSize.needsUpdate = true;
    return alive > 0;
  }

  dispose() {
    this.core.dispose();
    this.scene.remove(this.glowPts);
    this.glowPts.geometry.dispose();
    this.glowMat.dispose();
    this.coreMat.dispose();
  }
}

class InstancedBeads {
  constructor(geo, mat, n, scene) {
    this.mesh = new THREE.InstancedMesh(geo, mat, n);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.scene = scene;
    scene.add(this.mesh);
  }
  set(i, m) { this.mesh.setMatrixAt(i, m); }
  flush() { this.mesh.instanceMatrix.needsUpdate = true; }
  dispose() { this.scene.remove(this.mesh); this.mesh.dispose(); }
}

// The shield each player holds up in front of their wizard: a round shield of light in a
// heavy gold rim. The face is a shimmering field of hexagonal cells, domed toward the enemy, with
// runes turning inside it and a gem at its boss; blocked pieces send ripples across it.
const SHIELD_FACE_FRAG = `uniform float uT; uniform float uOn; uniform vec3 uCol; uniform vec3 uHot; uniform vec3 uHit; uniform float uHitT;
  varying vec3 vL; varying vec3 vN; varying vec3 vV;
  float hex(vec2 p){ p = abs(p); return max(dot(p, normalize(vec2(1.0, 1.732))), p.x); }
  void main(){
    vec2 q = vL.xy / ${R.SHIELD_RADIUS.toFixed(3)};
    float r = length(q);
    // hexagonal cells
    vec2 g = q * 6.5; vec2 a = vec2(1.0, 1.732);
    vec2 h1 = mod(g, a) - a * 0.5, h2 = mod(g - a * 0.5, a) - a * 0.5;
    vec2 h = dot(h1, h1) < dot(h2, h2) ? h1 : h2;
    float edge = smoothstep(0.36, 0.5, hex(h));
    float fres = pow(1.0 - abs(dot(normalize(vN), normalize(vV))), 2.0);
    float wave = 0.5 + 0.5 * sin(r * 14.0 - uT * 4.0);
    // ripples from the latest block
    float d = length(vL - uHit) / ${R.SHIELD_RADIUS.toFixed(3)};
    float rip = uHitT > 0.0 ? smoothstep(0.12, 0.0, abs(d - (1.0 - uHitT) * 1.8)) * uHitT : 0.0;
    float a0 = 0.1 + edge * (0.28 + 0.15 * wave) + fres * 0.5 + smoothstep(0.75, 1.0, r) * 0.35 + rip * 1.4 + uHitT * 0.25;
    vec3 c = mix(uCol, uHot, clamp(edge * 0.5 + rip + uHitT * 0.5, 0.0, 1.0));
    gl_FragColor = vec4(c * a0 * uOn, 1.0);
  }`;
const SHIELD_FACE_VERT = `varying vec3 vL; varying vec3 vN; varying vec3 vV;
  void main(){ vL = position; vN = normalize(normalMatrix * normal);
    vec4 mv = modelViewMatrix * vec4(position, 1.0); vV = -mv.xyz; gl_Position = projectionMatrix * mv; }`;

let RUNE_TEX = null;
function runeRingTexture() {
  if (RUNE_TEX) return RUNE_TEX;
  const S = 256, c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d');
  g.translate(S / 2, S / 2);
  g.strokeStyle = '#fff';
  g.lineCap = 'round';
  g.lineWidth = 3;
  g.beginPath(); g.arc(0, 0, S * 0.46, 0, Math.PI * 2); g.stroke();
  g.beginPath(); g.arc(0, 0, S * 0.34, 0, Math.PI * 2); g.stroke();
  let seed = 3;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 16; i++) {          // a band of angular runes between the circles
    g.save();
    g.rotate(i * Math.PI / 8);
    g.translate(0, -S * 0.4);
    g.beginPath();
    for (let k = 0; k < 3; k++) {
      const x0 = (rnd() - 0.5) * 14, y0 = (rnd() - 0.5) * 14, x1 = (rnd() - 0.5) * 14, y1 = (rnd() - 0.5) * 14;
      g.moveTo(x0, y0); g.lineTo(x1, y1);
    }
    g.stroke();
    g.restore();
  }
  RUNE_TEX = new THREE.CanvasTexture(c);
  return RUNE_TEX;
}

export class ShieldDisc {
  constructor(scene, particles, slot) {
    this.particles = particles;
    this.slot = slot;
    const r = R.SHIELD_RADIUS;
    this.group = new THREE.Group();
    this.group.position.z = shieldZ(slot);
    this.inner = new THREE.Group();
    this.inner.rotation.y = slot === 0 ? Math.PI : 0;      // dome toward the enemy
    this.group.add(this.inner);
    const col = new THREE.Color(PLAYER_COLORS[slot].hex).lerp(GOLD, 0.55);
    // the face: a shallow dome
    const dome = new THREE.SphereGeometry(r * 2.2, 40, 10, 0, Math.PI * 2, 0, Math.asin(1 / 2.2));
    dome.rotateX(Math.PI / 2);
    dome.translate(0, 0, -r * 2.2 * Math.cos(Math.asin(1 / 2.2)));
    this.faceMat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
      uniforms: { uT: { value: 0 }, uOn: { value: 0 }, uCol: { value: col }, uHot: { value: new THREE.Color(1, 0.95, 0.75) }, uHit: { value: new THREE.Vector3() }, uHitT: { value: 0 } },
      vertexShader: SHIELD_FACE_VERT, fragmentShader: SHIELD_FACE_FRAG,
    });
    this.inner.add(new THREE.Mesh(dome, this.faceMat));
    // the rim: heavy gold with studs, and a gem at the boss
    this.metal = new THREE.MeshStandardMaterial({ color: 0xd9a84a, metalness: 0.85, roughness: 0.35, emissive: 0x3a2206, transparent: true });
    const rim = new THREE.Mesh(new THREE.TorusGeometry(r, 0.05, 10, 56), this.metal);
    this.inner.add(rim);
    const stud = new THREE.OctahedronGeometry(0.05, 0);
    for (let i = 0; i < 8; i++) {
      const m = new THREE.Mesh(stud, this.metal);
      const a = i * Math.PI / 4;
      m.position.set(Math.cos(a) * r, Math.sin(a) * r, 0.035);
      m.scale.set(1, 1, 0.6);
      this.inner.add(m);
    }
    for (let i = 0; i < 4; i++) {              // four flared points on the rim
      const m = new THREE.Mesh(new THREE.ConeGeometry(0.045, 0.16, 4), this.metal);
      const a = i * Math.PI / 2 + Math.PI / 4;
      m.position.set(Math.cos(a) * (r + 0.07), Math.sin(a) * (r + 0.07), 0);
      m.rotation.z = a - Math.PI / 2;
      this.inner.add(m);
    }
    this.gemMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(PLAYER_COLORS[slot].glow), transparent: true });
    const gem = new THREE.Mesh(new THREE.OctahedronGeometry(0.06, 0), this.gemMat);
    gem.position.z = 0.03;
    gem.scale.set(1, 1.4, 0.6);
    this.inner.add(gem);
    this.runeMat = new THREE.MeshBasicMaterial({ map: runeRingTexture(), color: col, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
    this.runes = new THREE.Mesh(new THREE.PlaneGeometry(r * 1.7, r * 1.7), this.runeMat);
    this.runes.position.z = -0.01;
    this.inner.add(this.runes);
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
  // a blocked piece: a ripple from where it struck (world position, optional)
  flash(at) {
    this.flashT = 1;
    if (at) this.faceMat.uniforms.uHit.value.set((at.x - this.group.position.x) * (this.slot === 0 ? -1 : 1), at.y - this.group.position.y, 0);
    else this.faceMat.uniforms.uHit.value.set(0, 0, 0);
  }
  update(t, dt) {
    this.on += ((this.want ? 1 : 0) - this.on) * Math.min(1, dt * 9);
    if (this.target) {
      const k = Math.min(1, dt * 20);
      this.pos.x += (this.target[0] - this.pos.x) * k;
      this.pos.y += (this.target[1] - this.pos.y) * k;
    }
    this.flashT = Math.max(0, this.flashT - dt * 2.5);
    this.group.position.x = this.pos.x;
    this.group.position.y = this.pos.y;
    this.group.visible = this.on > 0.01;
    // it unfolds: grows from a spark with a twist, and settles
    const s = 0.25 + 0.75 * this.on;
    this.group.scale.setScalar(s * (1 + this.flashT * 0.06));
    this.group.rotation.z = (1 - this.on) * 1.6;
    const u = this.faceMat.uniforms;
    u.uT.value = t;
    u.uOn.value = this.on * (1 + 0.1 * Math.sin(t * 5));
    u.uHitT.value = this.flashT;
    this.metal.opacity = Math.min(1, this.on * 1.4);
    this.gemMat.opacity = this.on;
    this.runeMat.opacity = this.on * (0.5 + 0.4 * this.flashT);
    this.runes.rotation.z = t * 0.8;
  }
}
