// The arena, in a painted late-90s fantasy-CGI style: a swirling cobalt-and-violet sky with a big
// moon on one end and a spiral galaxy on the other, two round stone towers (the pedestals) joined
// by a walled cobblestone causeway, glowing caustic water below, green hills with castles,
// a cottage with lit windows, crags and dead trees. Plus a pooled additive particle system.

import * as THREE from 'three';
import { RULES as R, PLAYER_COLORS, laneDir, playerZ } from '/shared/rules.js';
import { cobble, bricks, grass, rock, bark, moonTexture, galaxyTexture, skyTexture, fbm, hash } from './textures.js';

export const PEDESTAL_R = R.HITBOX.halfW + 0.9;
const WATER_Y = -6;
const CAUSEWAY_TOP = -2.4;
const MOON_DIR = new THREE.Vector3(0.2, 0.3, -1).normalize();      // seen past Azure, from Crimson's side
const GALAXY_DIR = new THREE.Vector3(-0.2, 0.2, 1).normalize();   // seen past Crimson, from Azure's side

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

// Lambert (not PBR) for scenery: it fills most of the screen, and the Pi's GPU is modest.
const stone = (tex, opts = {}) => new THREE.MeshLambertMaterial({ ...(tex.map ? { emissive: 0xffffff, emissiveMap: tex.map, emissiveIntensity: 0.12 } : {}), ...tex, ...opts });
const glowWindow = new THREE.MeshBasicMaterial({ color: 0xffc35a });
const darkDoor = new THREE.MeshBasicMaterial({ color: 0x0a0812 });
const roofMat = new THREE.MeshLambertMaterial({ color: 0x7d3fe6, emissive: 0x2a0c55 });
const goldMat = new THREE.MeshLambertMaterial({ color: 0xffcf5a, emissive: 0x553300 });

// ---------- terrain ----------
// A basin of water around the lane, rising into rolling green hills.
export function groundHeight(x, z) {
  const d = Math.max(Math.abs(x) / 17, Math.abs(z) / 28);
  const hills = 5 + 20 * fbm(x * 0.03 + 50, z * 0.03 + 50, 1 << 20, 4) + 1.6 * fbm(x * 0.18, z * 0.18, 1 << 20, 3);
  return -9.5 + THREE.MathUtils.smoothstep(d, 0.92, 1.45) * hills;
}

function terrain(low) {
  const seg = low ? 80 : 150;
  const geo = new THREE.PlaneGeometry(260, 260, seg, seg);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position;
  const col = new Float32Array(pos.count * 3);
  const shore = new THREE.Color(0x4a5a6a), lush = new THREE.Color(1, 1, 1), c = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), z = pos.getZ(i), y = groundHeight(x, z);
    pos.setY(i, y);
    c.copy(shore).lerp(lush, THREE.MathUtils.smoothstep(y, WATER_Y - 0.5, WATER_Y + 2.5));
    col.set([c.r, c.g, c.b], i * 3);
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.computeVertexNormals();
  const g = grass(60, 60);
  // A touch of self-light keeps the hills the bright, saturated green of old fantasy renders.
  return new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ ...g, emissive: 0xffffff, emissiveMap: g.map, emissiveIntensity: 0.28, vertexColors: true }));
}

// ---------- glowing water with caustics ----------
function water(scene) {
  const mat = new THREE.ShaderMaterial({
    uniforms: { t: { value: 0 }, fogColor: { value: scene.fog.color }, fogDensity: { value: scene.fog.density } },
    vertexShader: 'varying vec3 vW; void main(){ vec4 w = modelMatrix * vec4(position,1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }',
    fragmentShader: `
      varying vec3 vW; uniform float t; uniform vec3 fogColor; uniform float fogDensity;
      float caust(vec2 p, float t) {
        vec2 q = p; float v = 0.0;
        for (int i = 0; i < 3; i++) {
          float fi = float(i);
          q += vec2(sin(q.y * 1.7 + t * 0.9 + fi), cos(q.x * 1.3 - t * 0.7 + fi * 1.7)) * 0.55;
          v += abs(sin(q.x) * sin(q.y));
        }
        return pow(max(0.0, 1.0 - v / 3.0), 7.0);
      }
      void main() {
        vec2 p = vW.xz * 0.42;
        float c = caust(p, t) + 0.6 * caust(p * 1.9 + 4.0, t * 1.3);
        float swell = 0.5 + 0.5 * sin(vW.x * 0.08 + vW.z * 0.05 + t * 0.3);
        vec3 col = mix(vec3(0.02, 0.16, 0.24), vec3(0.04, 0.34, 0.42), swell);
        col += c * vec3(0.45, 1.0, 0.92);
        col = pow(col, vec3(2.2));
        float d = length(cameraPosition - vW);
        float f = 1.0 - exp(-pow(fogDensity * d, 2.0));
        gl_FragColor = vec4(mix(col, fogColor, f), 1.0);
      }`,
  });
  const m = new THREE.Mesh(new THREE.PlaneGeometry(260, 260), mat);
  m.rotation.x = -Math.PI / 2;
  m.position.y = WATER_Y;
  scene.add(m);
  return mat;
}

// ---------- buildings ----------
function onGround(obj, x, z, sink = 0.4) {
  obj.position.set(x, groundHeight(x, z) - sink, z);
  return obj;
}

function tower(r, h, roofR, roofH, windows = 2) {
  const g = new THREE.Group();
  const body = new THREE.Mesh(new THREE.CylinderGeometry(r, r * 1.06, h, 24), stone(bricks(Math.round(r * 3), Math.round(h / 2))));
  body.position.y = h / 2;
  g.add(body);
  const band = new THREE.Mesh(new THREE.CylinderGeometry(r * 1.12, r * 1.12, 0.5, 24), stone(bricks(Math.round(r * 3), 0.25)));
  band.position.y = h;
  g.add(band);
  const roof = new THREE.Mesh(new THREE.ConeGeometry(roofR, roofH, 24), roofMat);
  roof.position.y = h + roofH / 2 + 0.25;
  g.add(roof);
  const tip = new THREE.Mesh(new THREE.SphereGeometry(0.22, 10, 8), goldMat);
  tip.position.y = h + roofH + 0.3;
  g.add(tip);
  for (let i = 0; i < windows; i++) {
    const w = new THREE.Mesh(new THREE.PlaneGeometry(0.55, 0.95), glowWindow);
    w.position.set(0, h * (0.45 + 0.3 * i), r * 1.02 + 0.01);
    g.add(w);
  }
  return g;
}

function castle(seed) {
  const g = new THREE.Group();
  const wallMat = stone(bricks(4, 3));
  const wall = new THREE.Mesh(new THREE.BoxGeometry(12, 6, 7), wallMat);
  wall.position.y = 3;
  g.add(wall);
  for (let i = 0; i < 10; i++) {          // crenellations along the front and back
    for (const z of [3.3, -3.3]) {
      const m = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.8, 0.5), wallMat);
      m.position.set(-5.4 + i * 1.2, 6.4, z);
      g.add(m);
    }
  }
  const gate = new THREE.Mesh(new THREE.PlaneGeometry(2, 3), darkDoor);
  gate.position.set(0, 1.5, 3.51);
  g.add(gate);
  const gateGlow = new THREE.Mesh(new THREE.PlaneGeometry(1.4, 2.2), new THREE.MeshBasicMaterial({ color: 0xff9a3a, transparent: true, opacity: 0.55 }));
  gateGlow.position.set(0, 1.15, 3.52);
  g.add(gateGlow);
  for (const [x, z, r, h] of [[-6, 3.5, 1.5, 10], [6, 3.5, 1.5, 10], [-6, -3.5, 1.4, 9], [6, -3.5, 1.4, 9]]) {
    const t = tower(r, h, r * 1.35, 4.2, 2);
    t.position.set(x, 0, z);
    g.add(t);
  }
  const keep = tower(2, 15 + 3 * hash(seed, 1), 2.7, 5.5, 3);
  keep.position.set(1.5 * (hash(seed, 2) - 0.5), 0, -0.5);
  g.add(keep);
  for (let i = 0; i < 6; i++) {           // lit windows along the wall
    const w = new THREE.Mesh(new THREE.PlaneGeometry(0.6, 1), glowWindow);
    w.position.set(-4 + i * 1.6 + (i > 2 ? 0.8 : 0) - (i > 2 ? 0 : 0.8), 4.2, 3.51);
    if (hash(seed, 10 + i) > 0.3) g.add(w);
  }
  return g;
}

function cottage() {
  const g = new THREE.Group();
  const house = new THREE.Mesh(new THREE.BoxGeometry(4.4, 2.8, 3.4), stone(bricks(2, 1.4)));
  house.position.y = 1.4;
  g.add(house);
  const roof = new THREE.Mesh(new THREE.ConeGeometry(3.6, 2.4, 4), stone({ ...rock(3, 2) }, { color: 0x6c7cb8 }));
  roof.rotation.y = Math.PI / 4;
  roof.scale.set(1, 1, 0.8);
  roof.position.y = 2.8 + 1.2;
  g.add(roof);
  const chimney = new THREE.Mesh(new THREE.BoxGeometry(0.6, 1.6, 0.6), stone(bricks(0.4, 0.6)));
  chimney.position.set(1.1, 4.3, -0.4);
  g.add(chimney);
  for (const x of [-1.2, 1.2]) {
    const w = new THREE.Mesh(new THREE.PlaneGeometry(0.75, 0.75), glowWindow);
    w.position.set(x, 1.6, 1.71);
    g.add(w);
  }
  const door = new THREE.Mesh(new THREE.PlaneGeometry(0.8, 1.5), new THREE.MeshBasicMaterial({ color: 0x3a2214 }));
  door.position.set(0, 0.75, 1.71);
  g.add(door);
  return g;
}

function deadTree(seed) {
  const g = new THREE.Group();
  const mat = stone(bark(1, 2));
  const h = 4 + 2 * hash(seed, 1);
  const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.38, h, 7), mat);
  trunk.position.y = h / 2;
  g.add(trunk);
  for (let i = 0; i < 5; i++) {
    const l = 1.2 + 1.4 * hash(seed, 10 + i);
    const b = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.12, l, 5), mat);
    b.geometry.translate(0, l / 2, 0);
    b.position.y = h * (0.55 + 0.4 * hash(seed, 20 + i));
    b.rotation.set(0.5 + 0.5 * hash(seed, 30 + i), hash(seed, 40 + i) * Math.PI * 2, 0, 'YXZ');
    g.add(b);
  }
  return g;
}

function crag(seed, size) {
  const geo = new THREE.ConeGeometry(size, size * (2.2 + hash(seed, 1)), 7, 3);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const k = 0.75 + 0.5 * hash(seed, i);
    if (pos.getY(i) < geo.parameters.height / 2 - 0.01) pos.setXYZ(i, pos.getX(i) * k, pos.getY(i), pos.getZ(i) * k);
  }
  geo.computeVertexNormals();
  const r = rock(1, 2);
  return new THREE.Mesh(geo, stone(r, { flatShading: true, color: 0x9ab8a8, emissive: 0xffffff, emissiveMap: r.map, emissiveIntensity: 0.15 }));
}

// ---------- the pedestal: a round stone tower ----------
const LANTERN_GLOW = glowTexture(64);

export class Pedestal {
  constructor(slot, low) {
    const color = PLAYER_COLORS[slot].hex;
    const fwd = laneDir(slot);                     // +z or -z toward the rival
    const r = PEDESTAL_R;
    this.group = new THREE.Group();
    const H = -WATER_Y + 1;
    const body = new THREE.Mesh(new THREE.CylinderGeometry(r, r * 1.14, H, 40, 1, true), stone(bricks(9, 4.5)));
    body.position.y = -H / 2;
    this.group.add(body);
    const top = new THREE.Mesh(new THREE.CircleGeometry(r, 40), stone(cobble(2.2, 2.2)));
    top.rotation.x = -Math.PI / 2;
    this.group.add(top);
    const corbel = new THREE.Mesh(new THREE.TorusGeometry(r + 0.04, 0.13, 6, 40), stone(bricks(14, 0.3)));
    corbel.rotation.x = Math.PI / 2;
    corbel.position.y = -0.3;
    this.group.add(corbel);
    // merlons around the rim, open toward the rival so nothing hides the duel
    const mMat = stone(bricks(0.35, 0.3));
    const facing = fwd > 0 ? 0 : Math.PI;
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      const diff = Math.abs(Math.atan2(Math.sin(a - facing), Math.cos(a - facing)));
      if (diff < 0.75) continue;
      const m = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.36, 0.3), mMat);
      m.position.set(Math.sin(a) * (r - 0.14), 0.18, Math.cos(a) * (r - 0.14));
      m.rotation.y = a;
      this.group.add(m);
    }
    // lit doorway where the causeway meets the tower
    const doorR = r * (1 + 0.14 * (CAUSEWAY_TOP / WATER_Y)) + 0.02;
    const door = new THREE.Mesh(new THREE.PlaneGeometry(1.0, 1.5), new THREE.MeshBasicMaterial({ color: 0xffb04a }));
    door.position.set(0, CAUSEWAY_TOP + 0.75, fwd * doorR);
    door.rotation.y = fwd > 0 ? 0 : Math.PI;
    this.group.add(door);
    // a lantern on the side
    const lantern = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.24, 0.16), new THREE.MeshBasicMaterial({ color: 0xffd27a }));
    lantern.position.set(r - 0.1, 0.55, -fwd * 0.6);
    this.group.add(lantern);
    // a glow sprite instead of a light: every real light costs on every lit pixel
    this.lanternGlow = new THREE.Sprite(new THREE.SpriteMaterial({ map: LANTERN_GLOW, color: 0xffa040, transparent: true, opacity: 0.8, depthWrite: false, blending: THREE.AdditiveBlending }));
    this.lanternGlow.position.copy(lantern.position);
    this.lanternGlow.scale.setScalar(1.3);
    this.group.add(this.lanternGlow);
    // glowing rune ring in the player's colour
    this.ringMat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.85 });
    const ring = new THREE.Mesh(new THREE.TorusGeometry(r - 0.4, 0.035, 6, 80), this.ringMat);
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 0.015;
    this.group.add(ring);
    const inner = new THREE.Mesh(new THREE.RingGeometry(0.6, 0.66, 6), this.ringMat);
    inner.rotation.x = -Math.PI / 2;
    inner.position.y = 0.017;
    this.group.add(inner);
    this.inner = inner;
    this.light = new THREE.PointLight(color, 5, 6, 1.6);
    this.light.position.set(0, 0.5, 0);
    this.group.add(this.light);
  }
  update(t, active) {
    this.inner.rotation.z = t * 0.4;
    this.ringMat.opacity = active ? 0.7 + 0.3 * Math.sin(t * 6) : 0.55;
    this.lanternGlow.material.opacity = 0.7 + Math.sin(t * 13) * 0.08 + Math.sin(t * 7.3) * 0.1;
  }
}

function causeway() {
  const g = new THREE.Group();
  const L = 2 * (R.PLAYER_Z - PEDESTAL_R * 1.02);
  const side = stone(bricks(L / 2, 0.5));
  const deck = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.7, L), [side, side, stone(cobble(1.2, L / 2.2)), side, side, side]);
  deck.position.y = CAUSEWAY_TOP - 0.35;
  g.add(deck);
  for (const x of [-1.16, 1.16]) {
    const wall = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.6, L), stone(bricks(L / 1.6, 0.35)));
    wall.position.set(x, CAUSEWAY_TOP + 0.3, 0);
    g.add(wall);
  }
  const pierH = CAUSEWAY_TOP - 0.7 - WATER_Y + 0.5;
  for (const z of [-4.2, 0, 4.2]) {
    const pier = new THREE.Mesh(new THREE.BoxGeometry(2.3, pierH, 1.1), stone(bricks(1.2, 1.4)));
    pier.position.set(0, WATER_Y - 0.5 + pierH / 2, z);
    g.add(pier);
  }
  return g;
}

export function buildArena(scene, renderer, { low = false } = {}) {
  scene.background = new THREE.Color(0x05061a);
  scene.fog = new THREE.FogExp2(0x141c52, 0.0105);

  // sky dome with baked swirling clouds
  const sky = new THREE.Mesh(new THREE.SphereGeometry(420, 48, 24),
    new THREE.MeshBasicMaterial({ map: skyTexture(renderer, low), side: THREE.BackSide, fog: false, depthWrite: false }));
  scene.add(sky);

  // moon and galaxy
  const glow = glowTexture(128);
  const moon = new THREE.Sprite(new THREE.SpriteMaterial({ map: moonTexture(), fog: false, depthWrite: false }));
  moon.position.copy(MOON_DIR).multiplyScalar(300);
  moon.scale.setScalar(44);
  const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: glow, color: 0x8fb0ff, fog: false, depthWrite: false, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending }));
  halo.position.copy(moon.position).multiplyScalar(1.01);
  halo.scale.setScalar(150);
  const galaxy = new THREE.Sprite(new THREE.SpriteMaterial({ map: galaxyTexture(), fog: false, depthWrite: false, blending: THREE.AdditiveBlending, rotation: 0.5 }));
  galaxy.position.copy(GALAXY_DIR).multiplyScalar(300);
  galaxy.scale.setScalar(150);
  scene.add(halo, moon, galaxy);

  // light: blue moonlight, a violet glow from the galaxy, blue-green bounce
  scene.add(new THREE.HemisphereLight(0x8ea2ff, 0x1d4a22, 1.25));
  const moonLight = new THREE.DirectionalLight(0xc4d2ff, 2.2);
  moonLight.position.copy(MOON_DIR).multiplyScalar(50);
  scene.add(moonLight);
  const galaxyLight = new THREE.DirectionalLight(0xc890ff, 1.1);
  galaxyLight.position.copy(GALAXY_DIR).multiplyScalar(50);
  scene.add(galaxyLight);

  scene.add(terrain(low));
  const waterMat = water(scene);
  scene.add(causeway());

  const pedestals = [0, 1].map((slot) => {
    const p = new Pedestal(slot, low);
    p.group.position.z = playerZ(slot);
    scene.add(p.group);
    return p;
  });

  // castles beyond each end, a cottage on the hills, crags at the shore, dead trees
  const c1 = onGround(castle(1), -11, -45, 1); scene.add(c1);
  const c2 = onGround(castle(2), 12, 46, 1); c2.rotation.y = Math.PI; scene.add(c2);
  const h1 = onGround(cottage(), 11, -34); h1.rotation.y = -0.3; scene.add(h1);
  const h2 = onGround(cottage(), -12, 34); h2.rotation.y = Math.PI - 0.3; scene.add(h2);
  for (const [x, z, s] of [[-10, -24, 0], [11, -25, 1], [-12, 22, 2], [10, 25, 3], [-16, 6, 4], [16, -8, 5], [-15, -14, 6], [15, 14, 7],
    [4, -27, 8], [-5, 27, 9]]) {
    const m = crag(s, 1.6 + 1.6 * hash(s, 5));
    m.position.set(x, WATER_Y - 0.4 + m.geometry.parameters.height / 2, z);
    scene.add(m);
  }
  for (const [x, z, s] of [[-17, -31, 1], [-9, -36, 2], [18, 30, 3], [9, 37, 4], [-22, 8, 5], [21, -12, 6], [-20, -20, 7], [22, 18, 8]]) {
    const t = onGround(deadTree(s), x, z, 0.2);
    t.rotation.y = hash(s, 99) * 6;
    scene.add(t);
  }

  return {
    pedestals,
    update(t) {
      sky.rotation.y = t * 0.004;
      waterMat.uniforms.t.value = t;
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
