// The arena: night sky, stars, two floating rock pedestals, mist, distant islands. Plus a pooled
// additive particle system used by every effect.

import * as THREE from 'three';
import { RULES as R, PLAYER_COLORS } from '/shared/rules.js';

export const PEDESTAL_R = R.HITBOX.halfW + 0.9;

function rand(a, b) { return a + Math.random() * (b - a); }

export function glowTexture(size = 64) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  const grd = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  grd.addColorStop(0, 'rgba(255,255,255,1)');
  grd.addColorStop(0.25, 'rgba(255,255,255,0.55)');
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, size, size);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function rockGeometry(radius, depth, seed = 1) {
  const geo = new THREE.ConeGeometry(radius, depth, 9, 4, false);
  geo.rotateX(Math.PI);                   // point downwards
  geo.translate(0, -depth / 2, 0);
  const pos = geo.attributes.position;
  let s = seed;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    if (y > -0.01) continue;              // keep the top flat
    const k = 0.75 + rnd() * 0.5;
    pos.setXYZ(i, pos.getX(i) * k, y * (0.85 + rnd() * 0.3), pos.getZ(i) * k);
  }
  geo.computeVertexNormals();
  return geo;
}

function skyDome() {
  const geo = new THREE.SphereGeometry(400, 32, 16);
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: { top: { value: new THREE.Color(0x05030f) }, mid: { value: new THREE.Color(0x2a1458) }, bottom: { value: new THREE.Color(0x0d1d3a) } },
    vertexShader: 'varying vec3 vP; void main(){ vP = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
    fragmentShader: `uniform vec3 top, mid, bottom; varying vec3 vP;
      void main(){ float h = vP.y; vec3 c = h > 0.0 ? mix(mid, top, pow(h, 0.6)) : mix(mid, bottom, pow(-h, 0.5));
      gl_FragColor = vec4(c, 1.0); }`,
  });
  return new THREE.Mesh(geo, mat);
}

function starField(tex) {
  const n = 1600, pos = new Float32Array(n * 3), col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const th = Math.random() * Math.PI * 2, ph = Math.acos(rand(-0.15, 1));
    const r = 350;
    pos.set([r * Math.sin(ph) * Math.cos(th), r * Math.cos(ph), r * Math.sin(ph) * Math.sin(th)], i * 3);
    const c = new THREE.Color().setHSL(rand(0.55, 0.8), 0.6, rand(0.6, 0.95));
    col.set([c.r, c.g, c.b], i * 3);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return new THREE.Points(geo, new THREE.PointsMaterial({ size: 2.2, map: tex, vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false, sizeAttenuation: false }));
}

export class Pedestal {
  constructor(slot) {
    const color = PLAYER_COLORS[slot].hex;
    this.group = new THREE.Group();
    const stone = new THREE.MeshStandardMaterial({ color: 0x4a4266, roughness: 0.9, flatShading: true });
    const top = new THREE.Mesh(new THREE.CylinderGeometry(PEDESTAL_R, PEDESTAL_R * 0.94, 0.5, 40), stone);
    top.position.y = -0.25;
    this.group.add(top);
    const rock = new THREE.Mesh(rockGeometry(PEDESTAL_R * 0.98, 6.5, 7 + slot * 13), new THREE.MeshStandardMaterial({ color: 0x2c2440, roughness: 1, flatShading: true }));
    rock.position.y = -0.5;
    this.group.add(rock);
    // glowing rune ring
    this.ringMat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.85 });
    const ring = new THREE.Mesh(new THREE.TorusGeometry(PEDESTAL_R - 0.18, 0.035, 6, 80), this.ringMat);
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 0.01;
    this.group.add(ring);
    const inner = new THREE.Mesh(new THREE.RingGeometry(0.6, 0.66, 6), this.ringMat);
    inner.rotation.x = -Math.PI / 2;
    inner.position.y = 0.012;
    this.group.add(inner);
    this.inner = inner;
    // rune glyph marks around the rim
    const glyphMat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.6 });
    for (let i = 0; i < 12; i++) {
      const g = new THREE.Mesh(new THREE.PlaneGeometry(0.16, 0.3), glyphMat);
      const a = (i / 12) * Math.PI * 2;
      g.position.set(Math.cos(a) * (PEDESTAL_R + 0.005), -0.25, Math.sin(a) * (PEDESTAL_R + 0.005));
      g.lookAt(g.position.x * 2, -0.25, g.position.z * 2);
      this.group.add(g);
    }
    this.light = new THREE.PointLight(color, 6, 7, 1.6);
    this.light.position.set(0, 0.4, 0);
    this.group.add(this.light);
  }
  update(t, active) {
    this.inner.rotation.z = t * 0.4;
    this.ringMat.opacity = active ? 0.7 + 0.3 * Math.sin(t * 6) : 0.55;
  }
}

export function buildArena(scene) {
  const tex = glowTexture();
  scene.background = new THREE.Color(0x07040f);
  scene.fog = new THREE.FogExp2(0x1a0d33, 0.012);
  scene.add(skyDome());
  scene.add(starField(tex));

  scene.add(new THREE.HemisphereLight(0x8c7cff, 0x1a0f2e, 1.1));
  const moon = new THREE.DirectionalLight(0xbfd4ff, 1.4);
  moon.position.set(-20, 30, 10);
  scene.add(moon);

  // moon sprite
  const moonSprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, color: 0xdfe8ff, transparent: true, depthWrite: false, fog: false, blending: THREE.AdditiveBlending }));
  moonSprite.scale.setScalar(70);
  moonSprite.position.set(-160, 120, -200);
  scene.add(moonSprite);
  const moonCore = new THREE.Mesh(new THREE.CircleGeometry(9, 40), new THREE.MeshBasicMaterial({ color: 0xf2f0ff, fog: false }));
  moonCore.position.copy(moonSprite.position);
  moonCore.lookAt(0, 0, 0);
  scene.add(moonCore);

  const pedestals = [0, 1].map((slot) => {
    const p = new Pedestal(slot);
    p.group.position.z = slot === 0 ? R.PLAYER_Z : -R.PLAYER_Z;
    scene.add(p.group);
    return p;
  });

  // distant floating islands
  const islandMat = new THREE.MeshStandardMaterial({ color: 0x2a2342, roughness: 1, flatShading: true });
  const islands = [];
  for (let i = 0; i < 16; i++) {
    const r = rand(1, 4);
    const m = new THREE.Mesh(rockGeometry(r, r * rand(1.8, 3), i + 3), islandMat);
    const a = rand(0, Math.PI * 2), d = rand(28, 80);
    m.position.set(Math.cos(a) * d, rand(-12, 10), Math.sin(a) * d);
    m.userData = { base: m.position.y, phase: rand(0, 6), speed: rand(0.2, 0.5) };
    scene.add(m);
    islands.push(m);
  }
  // small rocks drifting near the lane
  for (let i = 0; i < 18; i++) {
    const m = new THREE.Mesh(new THREE.DodecahedronGeometry(rand(0.15, 0.5), 0), islandMat);
    const side = Math.random() < 0.5 ? -1 : 1;
    m.position.set(side * rand(5, 14), rand(-4, 5), rand(-14, 14));
    m.userData = { base: m.position.y, phase: rand(0, 6), speed: rand(0.4, 1), spin: rand(-0.5, 0.5) };
    scene.add(m);
    islands.push(m);
  }

  // glowing abyss mist far below
  const mist = new THREE.Mesh(new THREE.PlaneGeometry(400, 400), new THREE.MeshBasicMaterial({ map: tex, color: 0x5a2ca8, transparent: true, opacity: 0.55, depthWrite: false, blending: THREE.AdditiveBlending }));
  mist.rotation.x = -Math.PI / 2;
  mist.position.y = -26;
  scene.add(mist);

  return {
    pedestals,
    update(t) {
      for (const m of islands) {
        m.position.y = m.userData.base + Math.sin(t * m.userData.speed + m.userData.phase) * 0.6;
        if (m.userData.spin) m.rotation.y += m.userData.spin * 0.01;
      }
    },
  };
}

// ---------- Particles ----------
// One big additive point cloud. Each particle: position, velocity, color, size, life.
export class Particles {
  constructor(scene, max = 8000) {
    this.max = max;
    this.count = 0;
    this.pos = new Float32Array(max * 3);
    this.vel = new Float32Array(max * 3);
    this.col = new Float32Array(max * 4);
    this.size = new Float32Array(max);
    this.life = new Float32Array(max);
    this.maxLife = new Float32Array(max);
    this.baseAlpha = new Float32Array(max);
    this.drag = new Float32Array(max);
    this.grav = new Float32Array(max);
    const geo = new THREE.BufferGeometry();
    this.aPos = new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage);
    this.aCol = new THREE.BufferAttribute(this.col, 4).setUsage(THREE.DynamicDrawUsage);
    this.aSize = new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', this.aPos);
    geo.setAttribute('rgba', this.aCol);
    geo.setAttribute('size', this.aSize);
    this.geo = geo;
    this.mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      uniforms: { map: { value: glowTexture() }, scale: { value: 1 } },
      vertexShader: `attribute vec4 rgba; attribute float size; uniform float scale; varying vec4 vC;
        void main(){ vC = rgba; vec4 mv = modelViewMatrix * vec4(position,1.0);
        gl_PointSize = size * scale / max(0.1, -mv.z); gl_Position = projectionMatrix * mv; }`,
      fragmentShader: `uniform sampler2D map; varying vec4 vC;
        void main(){ vec4 t = texture2D(map, gl_PointCoord); gl_FragColor = vec4(vC.rgb * t.rgb, vC.a * t.a); }`,
    });
    this.points = new THREE.Points(geo, this.mat);
    this.points.frustumCulled = false;
    scene.add(this.points);
  }

  emit(x, y, z, vx, vy, vz, color, size, life, { drag = 0.5, gravity = 0, alpha = 1 } = {}) {
    let i;
    if (this.count < this.max) i = this.count++;
    else i = Math.floor(Math.random() * this.max);
    this.pos.set([x, y, z], i * 3);
    this.vel.set([vx, vy, vz], i * 3);
    this.col.set([color.r, color.g, color.b, alpha], i * 4);
    this.size[i] = size;
    this.life[i] = this.maxLife[i] = life;
    this.baseAlpha[i] = alpha;
    this.drag[i] = drag;
    this.grav[i] = gravity;
  }

  update(dt, viewportHeight) {
    this.mat.uniforms.scale.value = viewportHeight * 0.9;
    let n = this.count;
    for (let i = 0; i < n; i++) {
      this.life[i] -= dt;
      if (this.life[i] <= 0) {
        // swap-remove
        n--;
        if (i !== n) {
          this.pos.copyWithin(i * 3, n * 3, n * 3 + 3);
          this.vel.copyWithin(i * 3, n * 3, n * 3 + 3);
          this.col.copyWithin(i * 4, n * 4, n * 4 + 4);
          this.size[i] = this.size[n]; this.life[i] = this.life[n]; this.maxLife[i] = this.maxLife[n];
          this.baseAlpha[i] = this.baseAlpha[n]; this.drag[i] = this.drag[n]; this.grav[i] = this.grav[n];
          i--;
        }
        continue;
      }
      const k = Math.max(0, 1 - this.drag[i] * dt);
      const j = i * 3;
      this.vel[j] *= k; this.vel[j + 1] = this.vel[j + 1] * k - this.grav[i] * dt; this.vel[j + 2] *= k;
      this.pos[j] += this.vel[j] * dt; this.pos[j + 1] += this.vel[j + 1] * dt; this.pos[j + 2] += this.vel[j + 2] * dt;
      const f = this.life[i] / this.maxLife[i];
      this.col[i * 4 + 3] = this.baseAlpha[i] * Math.min(1, f * 2.5);
    }
    this.count = n;
    this.geo.setDrawRange(0, n);
    this.aPos.needsUpdate = this.aCol.needsUpdate = this.aSize.needsUpdate = true;
  }
}
