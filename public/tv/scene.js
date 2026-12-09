// The arena, in a painted late-90s fantasy-CGI style. Two round stone towers (the pedestals)
// rise from a glowing lake; around it, gently rolling meadows run to the horizon, with a castle
// at each end, cottages and lamp posts along cobbled paths, trees and shrubs, bigger hills
// further out and a snowy mountain on one side. Above, a cobalt-and-violet sky that slowly
// swirls, with a big moon on one end and a spiral galaxy on the other.
//
// The buildings, props and wizards are Blender models (public/tv/models, built by
// tools/blender/build_models.py); repeated props are instanced so the Pi draws each kind in one go.

import * as THREE from 'three';
import { RULES as R, PLAYER_COLORS, laneDir, playerZ } from '/shared/rules.js';
import { cobble, bricks, grass, rock, bark, leaves, planks, shingles, thatch, moonTexture, galaxyTexture, skyTexture, fbm, hash } from './textures.js';
import { model, applyMaterials, glowMarkers, instanced, placeMatrix, TiledProps } from './models.js';

export const PEDESTAL_R = R.HITBOX.halfW + 0.9;
const WATER_Y = -6;
const MOON_DIR = new THREE.Vector3(0.2, 0.3, -1).normalize();      // seen past Azure, from Crimson's side
const GALAXY_DIR = new THREE.Vector3(-0.2, 0.2, 1).normalize();   // seen past Crimson, from Azure's side
// two giant mountains in the distance: one beyond each end, off to one side of the moon / galaxy
const MOUNTAINS = [{ x: -125, z: -300, h: 175, seed: 0 }, { x: 165, z: 330, h: 195, seed: 7 }];

const smooth = THREE.MathUtils.smoothstep;           // (x, edge0, edge1) with edge0 < edge1
const mix = (a, b, t) => a + (b - a) * t;
function rng(seed) {                                               // small deterministic PRNG (mulberry32)
  return () => {
    seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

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

// ---------- materials, looked up by the Blender material names ----------
// Lambert (not PBR) for scenery: it fills most of the screen, and the Pi's GPU is modest. A touch
// of self-light (the texture as a weak emissive map) keeps the saturated painted look at night.
const lambert = (tex, opts = {}) => new THREE.MeshLambertMaterial({
  ...(tex.map ? { emissive: 0xffffff, emissiveMap: tex.map, emissiveIntensity: 0.12 } : {}), ...tex, ...opts,
});
const MAKE = {    // the models' UVs are in metres, so repeat = 1 / tile size
  Brick: () => lambert(bricks(0.6, 0.6)),
  Stone: () => lambert(bricks(1.1, 1.1), { color: 0xd8d2c4 }),
  Cobble: () => lambert(cobble(0.55, 0.55)),
  Rock: () => lambert(rock(0.35, 0.35), { color: 0xffffff, emissiveIntensity: 0.3 }),
  Roof: () => lambert(shingles('#8a4cf0', 0.7, 0.7), { emissiveIntensity: 0.3 }),
  Slate: () => lambert(shingles('#5a6c9a', 0.8, 0.8)),
  Thatch: () => lambert(thatch(0.6, 0.6)),
  Wood: () => lambert(planks(0.8, 0.8)),
  Bark: () => lambert(bark(1.2, 0.5), { color: new THREE.Color(2.2, 2, 1.8), emissiveIntensity: 0.6 }),
  Leaves: () => lambert(leaves(0.45, 0.45), { color: new THREE.Color(2.1, 2.3, 1.9), emissiveIntensity: 1.1 }),
  Pine: () => lambert(leaves(0.6, 0.6), { color: new THREE.Color(1.1, 1.7, 1.6), emissiveIntensity: 0.3 }),
  Iron: () => new THREE.MeshLambertMaterial({ color: 0x22222c }),
  Gold: () => new THREE.MeshLambertMaterial({ color: 0xffcf5a, emissive: 0x553300 }),
  Flag: () => new THREE.MeshLambertMaterial({ color: 0x9a5cff, emissive: 0x2a0c55, side: THREE.DoubleSide }),
  WindowLit: () => new THREE.MeshBasicMaterial({ color: 0xffc35a, side: THREE.DoubleSide }),
  Dark: () => new THREE.MeshBasicMaterial({ color: 0x0a0812, side: THREE.DoubleSide }),
};
const matCache = new Map();
export function sceneMaterial(name, vertexColors = false) {
  const key = name + (vertexColors ? '+vc' : '');
  if (!matCache.has(key)) {
    const m = (MAKE[name] || (() => new THREE.MeshLambertMaterial({ color: 0x888888 })))();
    m.vertexColors = vertexColors;              // baked ambient occlusion from Blender
    matCache.set(key, m);
  }
  return matCache.get(key);
}

// ---------- terrain ----------
// Height of the land (without the mountain): a lake with a natural shoreline around the two
// towers; the land stands clearly above the water and then climbs away in every direction as
// rolling hills. A slow noise decides how steeply each area climbs, so some directions rise into
// high ridges quickly and others stay low for a long way. Pads are levelled for buildings.
const PADS = [];
function baseHeight(x, z) {
  const dz = Math.max(0, Math.abs(z) - R.PLAYER_Z);
  const d = Math.hypot(x, dz);                                     // distance from the lane
  const shoreR = 17 + 13 * fbm(x * 0.03 + 3.1, z * 0.03 + 7.7, 1 << 20, 3) + 2.2 * fbm(x * 0.16 + 1, z * 0.16 + 4, 1 << 20, 2);
  const land = smooth(d, shoreR, shoreR + 0.9);                     // a sheer drop into the lake
  const cliff = 2.6 + 2.2 * fbm(x * 0.07 + 8, z * 0.07 + 3, 1 << 20, 3);   // how high the cliff top stands
  const r = Math.hypot(x, z);
  const out = Math.max(0, r - 28);
  const steep = smooth(fbm(x * 0.0045 + 31, z * 0.0045 + 17, 1 << 20, 3), 0.3, 0.72);       // how fast this area climbs
  const climb = Math.pow(out / 100, 1.6) * (3 + 24 * steep);                                  // the trend: upward
  const hillAmp = 1.2 + 9 * smooth(r, 30, 160) * (0.5 + steep);                                // hills grow with distance
  const hills = hillAmp * (fbm(x * 0.016 + 11, z * 0.016 + 5, 1 << 20, 4) - 0.35);
  const roll = 1.3 * fbm(x * 0.05 + 20, z * 0.05 + 40, 1 << 20, 3) + 0.35 * fbm(x * 0.13, z * 0.13, 1 << 20, 2);
  return mix(WATER_Y - 3.5, WATER_Y + cliff + smooth(d, shoreR, shoreR + 30) * 1.2 + roll + hills + climb, land);
}
export function groundHeight(x, z) {
  let h = baseHeight(x, z);
  for (const p of PADS) h = mix(h, p.h, 1 - smooth(Math.hypot(x - p.x, z - p.z), p.r, p.r * 2));
  return h;
}
function addPad(x, z, r) {
  PADS.push({ x, z, r, h: Math.max(WATER_Y + 0.7, baseHeight(x, z)) });
}

// A polar grid: dense around the arena, coarser toward the horizon (where the fog thickens).
// Built as eight wedges so each player's camera can skip the ones behind it.
function terrain(low, paths) {
  const g = grass(1, 1);
  const mat = new THREE.MeshLambertMaterial({ ...g, emissive: 0xffffff, emissiveMap: g.map, emissiveIntensity: 0.2, vertexColors: true });
  // Steep faces (the lake cliffs) swap the grass for rock, mapped onto the vertical surface.
  const rockTex = rock(1, 1).map;
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.rockMap = { value: rockTex };
    sh.vertexShader = sh.vertexShader
      .replace('void main() {', 'attribute float rocky; varying float vRocky; varying vec3 vWp;\nvoid main() {')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvRocky = rocky; vWp = (modelMatrix * vec4(position, 1.0)).xyz;');
    sh.fragmentShader = sh.fragmentShader
      .replace('void main() {', 'uniform sampler2D rockMap; varying float vRocky; varying vec3 vWp;\nvoid main() {')
      .replace('#include <map_fragment>', `vec4 grassC = texture2D(map, vMapUv);
        vec4 rockC = texture2D(rockMap, vec2(atan(vWp.z, vWp.x) * length(vWp.xz), vWp.y * 1.6) * 0.22) * 2.2;   // wrapped round the lake
        vec4 groundC = mix(grassC, rockC, vRocky);
        diffuseColor *= groundC;`)
      .replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance *= groundC.rgb;');
  };
  const segs = low ? 112 : 168;
  const group = new THREE.Group();
  const parts = 8;
  for (let p = 0; p < parts; p++) group.add(new THREE.Mesh(terrainPart(low, paths, segs, (p * segs) / parts, ((p + 1) * segs) / parts), mat));
  return group;
}
function terrainPart(low, paths, segs, i0, i1) {
  // Ring radii: coarse in the middle of the lake, very tight through the shore band (so the
  // cliffs can drop almost straight down), then widening toward the horizon.
  const radii = [1, 4, 7, 10];
  for (let r = 10; r < 50; r += low ? 0.9 : 0.5) radii.push(r);
  const far = low ? 45 : 65;
  for (let k = 1; k <= far; k++) radii.push(50 + 600 * Math.pow(k / far, 1.9));
  const rings = radii.length - 1, cols = i1 - i0 + 1;
  const rockC = new THREE.Color(0xd0d0d8), rockDark = new THREE.Color(0x707088);
  const pos = [], col = [], uv = [], nor = [], idx = [], rocky = [];
  const c = new THREE.Color(), shoreC = new THREE.Color(0x3c4a44), meadow = new THREE.Color(1, 1, 1),
    dry = new THREE.Color(1.15, 1.05, 0.6), deep = new THREE.Color(0.6, 0.85, 0.7), worn = new THREE.Color(0.75, 0.62, 0.42);
  for (let k = 0; k <= rings; k++) {
    const r = radii[k];
    for (let i = i0; i <= i1; i++) {
      const a = (i / segs) * Math.PI * 2 + (k % 2) * (Math.PI / segs);
      const x = Math.cos(a) * r, z = Math.sin(a) * r, y = groundHeight(x, z);
      pos.push(x, y, z);
      const e = 0.2 + r * 0.008;                                     // analytic normals: no seam between halves
      const nx = groundHeight(x - e, z) - groundHeight(x + e, z), nz = groundHeight(x, z - e) - groundHeight(x, z + e), nl = Math.hypot(nx, 2 * e, nz);
      nor.push(nx / nl, 2 * e / nl, nz / nl);
      uv.push(x / 7, z / 7);
      const tint = fbm(x * 0.012 + 70, z * 0.012 + 30, 1 << 20, 3), patch = fbm(x * 0.07 + 5, z * 0.07 + 8, 1 << 20, 3);
      c.copy(meadow).lerp(dry, smooth(tint, 0.55, 0.75) * 0.75).lerp(deep, (1 - smooth(tint, 0.26, 0.42)) * 0.9);
      c.multiplyScalar(0.72 + 0.45 * patch);                       // painterly light and dark patches
      c.lerp(shoreC, 1 - smooth(y, WATER_Y - 0.3, WATER_Y + 0.9));
      const ny = 2 * e / nl;                                        // steep faces are bare, layered rock
      const strata = 0.5 + 0.5 * Math.sin(y * 5 + fbm(x * 0.3, z * 0.3, 1 << 20, 2) * 6);
      const steep = 1 - smooth(ny, 0.45, 0.75);
      rocky.push(steep);
      c.lerp(rockC.clone().lerp(rockDark, strata * 0.6), steep);
      c.lerp(worn, (1 - smooth(paths.distance(x, z), 1.4, 3.2)) * 0.8);
      col.push(c.r, c.g, c.b);
    }
  }
  for (let k = 0; k < rings; k++) {
    for (let i = 0; i < cols - 1; i++) {
      const a = k * cols + i, b = a + 1, c2 = a + cols, d = b + cols;
      idx.push(a, b, c2, b, d, c2);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setAttribute('rocky', new THREE.Float32BufferAttribute(rocky, 1));
  geo.setIndex(idx);
  return geo;
}

// A giant snow-capped mountain, its own mesh so it stays detailed far away.
function mountain(low, M) {
  const size = 320, n = low ? 64 : 90;
  const geo = new THREE.PlaneGeometry(size, size, n, n);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position, col = new Float32Array(pos.count * 3), c = new THREE.Color();
  const haze = new THREE.Color(0x7484c8), rockC = new THREE.Color(0x6a78a0), darkC = new THREE.Color(0x323a5a), snow = new THREE.Color(0xe8f0ff), foot = new THREE.Color(0x4f7a3c);
  for (let i = 0; i < pos.count; i++) {
    const lx = pos.getX(i), lz = pos.getZ(i);
    const d = Math.hypot(lx, lz * 1.25) / 150, sd = M.seed;
    const ridge = 1 - Math.abs(fbm(lx * 0.018 + 4 + sd, lz * 0.018 + 9, 1 << 20, 5) * 2 - 1);
    const side = M.seed ? -1 : 1;                                   // a shoulder peak, on a different side each
    const peak = Math.exp(-Math.pow(d * 1.9, 2)) + 0.55 * Math.exp(-Math.pow(Math.hypot(lx - side * 70, lz + 25) / 55, 2));
    const crag = 1 - Math.abs(fbm(lx * 0.05 + 2, lz * 0.05 + 6 + sd, 1 << 20, 4) * 2 - 1);       // sharp ridgelines
    let h = M.h * peak * (0.6 + 0.45 * ridge + 0.25 * crag) + 5 * fbm(lx * 0.08, lz * 0.08, 1 << 20, 3);
    h *= 1 - smooth(d, 0.7, 1.05);                                  // fade out at the edges
    const x = M.x + lx, z = M.z + lz;
    pos.setXYZ(i, x, groundHeight(x, z) - 1.5 + h, z);
    const snowLine = 70 + 16 * fbm(lx * 0.05, lz * 0.05, 1 << 20, 3);
    c.copy(foot).lerp(rockC, smooth(h, 4, 22)).lerp(darkC, ridge * 0.35 * smooth(h, 10, 40)).lerp(snow, smooth(h, snowLine, snowLine + 10));
    c.lerp(haze, 0.55 - 0.3 * smooth(h, snowLine, snowLine + 10));       // aerial perspective, instead of fog
    col.set([c.r, c.g, c.b], i * 3);
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.computeVertexNormals();
  const r = rock(20, 20);
  // no scene fog: at this distance it would swallow the mountain whole; the haze is in the colours
  return new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ ...r, vertexColors: true, emissive: 0x1a2040, emissiveIntensity: 1, fog: false }));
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
  const m = new THREE.Mesh(new THREE.CircleGeometry(90, 64), mat);
  m.rotation.x = -Math.PI / 2;
  m.position.y = WATER_Y;
  m.name = 'water';
  scene.add(m);
  return mat;
}

// ---------- cobbled paths ----------
class Paths {
  constructor() { this.lines = []; }
  add(points) {
    const curve = new THREE.CatmullRomCurve3(points.map(([x, z]) => new THREE.Vector3(x, 0, z)));
    const n = Math.ceil(curve.getLength() / 1.2);
    this.lines.push(curve.getSpacedPoints(n).map((p) => [p.x, p.z]));
  }
  distance(x, z) {
    let best = 1e9;
    for (const l of this.lines) {
      for (let i = 0; i < l.length - 1; i++) {
        const [ax, az] = l[i], [bx, bz] = l[i + 1];
        if (Math.abs(x - ax) > 30 && Math.abs(x - bx) > 30) continue;      // cheap reject
        const vx = bx - ax, vz = bz - az, t = Math.max(0, Math.min(1, ((x - ax) * vx + (z - az) * vz) / (vx * vx + vz * vz)));
        best = Math.min(best, Math.hypot(x - ax - vx * t, z - az - vz * t));
      }
    }
    return best;
  }
  mesh() {
    const pos = [], uv = [], idx = [];
    const W = 1.3;
    for (const l of this.lines) {
      let along = 0, base = pos.length / 3;
      for (let i = 0; i < l.length; i++) {
        const [x, z] = l[i], [px, pz] = l[Math.max(0, i - 1)], [nx, nz] = l[Math.min(l.length - 1, i + 1)];
        let tx = nx - px, tz = nz - pz;
        const tl = Math.hypot(tx, tz) || 1; tx /= tl; tz /= tl;
        if (i) along += Math.hypot(x - px, z - pz);
        for (const s of [-1, 1]) {
          const w = W * (1 + 0.18 * (hash(i, s + 5) - 0.5));
          const ex = x - tz * w * s, ez = z + tx * w * s;
          pos.push(ex, groundHeight(ex, ez) + 0.06, ez);
          uv.push(s * w / 1.8, along / 1.8);
        }
        if (i) { const a = base + (i - 1) * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    const m = new THREE.Mesh(geo, lambert(cobble(1, 1), { polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
    return m;
  }
}

// ---------- static glow points (lamps, lit doorways) in one draw call ----------
class GlowField {
  constructor() { this.p = []; }
  add(v, color, size) { this.p.push([v.x, v.y, v.z, color, size]); }
  build() {
    const n = this.p.length, pos = new Float32Array(n * 3), col = new Float32Array(n * 3), size = new Float32Array(n), seed = new Float32Array(n);
    const c = new THREE.Color();
    this.p.forEach(([x, y, z, color, s], i) => { pos.set([x, y, z], i * 3); c.set(color); col.set([c.r, c.g, c.b], i * 3); size[i] = s; seed[i] = i * 7.31; });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geo.setAttribute('size', new THREE.BufferAttribute(size, 1));
    geo.setAttribute('seed', new THREE.BufferAttribute(seed, 1));
    this.mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      uniforms: { map: { value: glowTexture() }, scale: { value: 800 }, t: { value: 0 } },
      vertexShader: `attribute float size; attribute float seed; attribute vec3 color; uniform float scale; uniform float t; varying vec3 vC;
        void main(){ vec4 mv = modelViewMatrix * vec4(position,1.0);
        float flick = 0.85 + 0.1 * sin(t * 11.0 + seed) + 0.05 * sin(t * 23.0 + seed * 1.7);
        vC = color * flick * clamp(1.4 - (-mv.z) / 260.0, 0.25, 1.0);
        gl_PointSize = size * scale / max(0.1, -mv.z); gl_Position = projectionMatrix * mv; }`,
      fragmentShader: `uniform sampler2D map; varying vec3 vC;
        void main(){ vec4 t = texture2D(map, gl_PointCoord); gl_FragColor = vec4(vC * t.rgb, t.a); }`,
    });
    const pts = new THREE.Points(geo, this.mat);
    pts.frustumCulled = false;
    return pts;
  }
}

// ---------- the pedestal: a round stone tower out of the lake ----------
const LANTERN_GLOW = glowTexture(64);

export class Pedestal {
  constructor(slot) {
    const color = PLAYER_COLORS[slot].hex;
    const fwd = laneDir(slot);                     // +z or -z toward the rival
    const r = PEDESTAL_R;
    this.group = new THREE.Group();
    const banner = new THREE.MeshLambertMaterial({ color, emissive: color, emissiveIntensity: 0.25, side: THREE.DoubleSide });
    const tower = applyMaterials(model('tower').clone(true), (name, vc) => (name === 'Banner' ? banner : sceneMaterial(name, vc)));
    tower.rotation.y = fwd > 0 ? 0 : Math.PI;     // the model faces +z
    this.group.add(tower);
    // lanterns and the lit doorway: glow sprites rather than lights (every real light costs on every lit pixel)
    this.glows = glowMarkers(tower).map((p) => {
      const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: LANTERN_GLOW, color: 0xffa040, transparent: true, opacity: 0.8, depthWrite: false, blending: THREE.AdditiveBlending }));
      s.position.copy(p);
      s.scale.setScalar(p.y < -3 ? 2.6 : 1.3);
      this.group.add(s);
      return s;
    });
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
    this.glows.forEach((g, i) => { g.material.opacity = 0.7 + Math.sin(t * 13 + i * 2) * 0.08 + Math.sin(t * 7.3 + i) * 0.1; });
  }
}

// ---------- the sky: the baked clouds, made to flow round a few slow whirlpools ----------
function skyDome(renderer, low) {
  const mat = new THREE.MeshBasicMaterial({ map: skyTexture(renderer, low), side: THREE.BackSide, fog: false, depthWrite: false });
  const uniforms = { uT: { value: 0 } };
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uT = uniforms.uT;
    sh.fragmentShader = sh.fragmentShader
      .replace('void main() {', `uniform float uT;
        vec2 vortex(vec2 uv, vec2 c, float r, float s) {
          vec2 d = uv - c; d.x = (fract(d.x + 0.5) - 0.5) * 2.0;   // wrap round the dome; ~square units
          return s * vec2(-d.y * 0.5, d.x) * exp(-dot(d, d) / (r * r)) / r;
        }
        vec2 skyFlow(vec2 uv) {
          vec2 v = vortex(uv, vec2(0.08, 0.6), 0.1, 1.0) + vortex(uv, vec2(0.3, 0.66), 0.13, -0.8)
                 + vortex(uv, vec2(0.55, 0.58), 0.09, 1.2) + vortex(uv, vec2(0.78, 0.64), 0.12, -1.0)
                 + vortex(uv, vec2(0.45, 0.8), 0.16, 0.7);
          return v + vec2(0.25, 0.0);
        }
        void main() {`)
      .replace('#include <map_fragment>', `
        // flow-map trick: two copies drift along the swirl, each fading out before it resets
        vec2 fl = skyFlow(vMapUv) * 0.11;
        float ph0 = fract(uT * 0.07), ph1 = fract(uT * 0.07 + 0.5);
        vec4 s0 = texture2D(map, vMapUv - fl * ph0), s1 = texture2D(map, vMapUv - fl * ph1);
        diffuseColor *= mix(s1, s0, 1.0 - abs(2.0 * ph0 - 1.0));`);
  };
  const sky = new THREE.Mesh(new THREE.SphereGeometry(450, 48, 24), mat);
  sky.renderOrder = -1;
  sky.name = 'sky';
  return { sky, uniforms };
}

// ---------- the layout ----------
// Side A is the -z end (behind Azure, seen from Crimson's tower); side B is its mirror image
// through the centre, so both players get the same kind of view.
const flip = ([x, z]) => [-x, -z];
const CASTLE_A = [-20, -68];
const COTTAGES_A = [[-38, -44, 0.4, 1], [12, -47, -0.2, 2], [36, -31, -0.9, 1], [-6, -96, 0.1, 2], [58, -52, 0.3, 1]];
const MAIN_PATH_A = [[-20, -60], [-17, -50], [-10, -43], [-6, -38]];
const ROAD_A = [[-175, -60], [-110, -52], [-62, -47], [-36, -50], [-16, -51], [8, -53], [30, -40], [58, -45], [110, -50], [180, -44]];
const LANE_A = [[-6, -96], [-10, -80], [-17, -62]];

export function buildArena(scene, renderer, { low = false } = {}) {
  scene.background = new THREE.Color(0x05061a);
  scene.fog = new THREE.FogExp2(0x18205a, 0.0042);

  const { sky, uniforms: skyU } = skyDome(renderer, low);
  scene.add(sky);

  // moon and galaxy
  const glow = glowTexture(128);
  const moon = new THREE.Sprite(new THREE.SpriteMaterial({ map: moonTexture(), fog: false, depthWrite: false }));
  moon.position.copy(MOON_DIR).multiplyScalar(400);
  moon.scale.setScalar(58);
  const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: glow, color: 0x8fb0ff, fog: false, depthWrite: false, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending }));
  halo.position.copy(moon.position).multiplyScalar(1.01);
  halo.scale.setScalar(200);
  const galaxy = new THREE.Sprite(new THREE.SpriteMaterial({ map: galaxyTexture(), fog: false, depthWrite: false, blending: THREE.AdditiveBlending, rotation: 0.5 }));
  galaxy.position.copy(GALAXY_DIR).multiplyScalar(400);
  galaxy.scale.setScalar(200);
  for (const s of [moon, halo, galaxy]) s.renderOrder = -1;
  scene.add(halo, moon, galaxy);

  // light: blue moonlight, a violet glow from the galaxy, blue-green bounce
  scene.add(new THREE.HemisphereLight(0x8ea2ff, 0x1d4a22, 1.25));
  const moonLight = new THREE.DirectionalLight(0xc4d2ff, 2.2);
  moonLight.position.copy(MOON_DIR).multiplyScalar(50);
  scene.add(moonLight);
  const galaxyLight = new THREE.DirectionalLight(0xc890ff, 1.1);
  galaxyLight.position.copy(GALAXY_DIR).multiplyScalar(50);
  scene.add(galaxyLight);

  // where things stand (pads are levelled before the terrain is built)
  PADS.length = 0;
  const castles = [CASTLE_A, flip(CASTLE_A)];
  const cottages = [...COTTAGES_A, ...COTTAGES_A.map(([x, z, r, v]) => [-x, -z, r + Math.PI, v])];
  for (const [x, z] of castles) addPad(x, z, 13);
  for (const [x, z] of cottages) addPad(x, z, 4.5);
  const paths = new Paths();
  for (const p of [MAIN_PATH_A, ROAD_A, LANE_A]) { paths.add(p); paths.add(p.map(flip)); }

  const named = (o, n) => { o.name = n; return o; };
  scene.add(named(terrain(low, paths), 'terrain'));
  for (const M of MOUNTAINS) scene.add(named(mountain(low, M), 'mountain'));
  scene.add(named(paths.mesh(), 'paths'));
  const waterMat = water(scene);
  const glows = new GlowField();

  const pedestals = [0, 1].map((slot) => {
    const p = new Pedestal(slot);
    p.group.position.z = playerZ(slot);
    scene.add(p.group);
    return p;
  });

  // castles, gates facing the lake
  castles.forEach(([x, z], i) => {
    const c = applyMaterials(model('castle').clone(true), sceneMaterial);
    c.position.set(x, groundHeight(x, z) - 0.3, z);
    c.rotation.y = i === 0 ? 0.15 : Math.PI + 0.15;
    c.name = 'castle';
    scene.add(c);
    for (const p of glowMarkers(c)) glows.add(p, 0xff9a3a, 4);
  });

  // cottages (instanced, two kinds), each with a lantern glow by the door
  for (const v of [1, 2]) {
    const mats = cottages.filter((c) => c[3] === v).map(([x, z, r]) => placeMatrix(x, groundHeight(x, z) - 0.15, z, r));
    scene.add(instanced(`cottage${v}`, mats, sceneMaterial));
    const marker = glowMarkers(model(`cottage${v}`))[0];
    for (const m of mats) glows.add(marker.clone().applyMatrix4(m), 0xffa040, 1.6);
  }

  // lamp posts along the paths, alternating sides
  const lampMats = [];
  for (const l of paths.lines) {
    for (let i = 6; i < l.length - 3; i += 11) {
      const [x, z] = l[i], [nx, nz] = l[i + 1];
      const tl = Math.hypot(nx - x, nz - z) || 1, s = (i / 11) % 2 ? 1 : -1;
      const lx = x - ((nz - z) / tl) * 2.0 * s, lz = z + ((nx - x) / tl) * 2.0 * s;
      if (baseHeight(lx, lz) < WATER_Y + 0.3 || Math.hypot(lx, lz) > (low ? 120 : 170)) continue;
      lampMats.push(placeMatrix(lx, groundHeight(lx, lz) - 0.05, lz, 0));
    }
  }
  scene.add(instanced('lamp', lampMats, sceneMaterial));
  const lampGlow = glowMarkers(model('lamp'))[0];
  for (const m of lampMats) glows.add(lampGlow.clone().applyMatrix4(m), 0xffb050, 2.2);

  // trees and shrubs scattered over the meadows, never on paths, buildings or in the water
  const rand = rng(1234);
  const clear = (x, z, gap) => baseHeight(x, z) > WATER_Y + 0.35 && paths.distance(x, z) > gap
    && PADS.every((p) => Math.hypot(x - p.x, z - p.z) > p.r + gap);
  const scatter = (count, rMin, rMax, gap, cluster = 0) => {
    const out = [];
    for (let tries = 0; out.length < count && tries < count * 40; tries++) {
      const a = rand() * Math.PI * 2, r = rMin + (rMax - rMin) * Math.pow(rand(), 0.8);
      const x = Math.cos(a) * r, z = Math.sin(a) * r;
      if (cluster && fbm(x * 0.02 + 9, z * 0.02 + 2, 1 << 20, 2) < cluster) continue;   // groves, not an even spread
      if (Math.abs(x) < 9 && Math.abs(z) < 45) continue;                                // keep the lane's backdrop open
      if (clear(x, z, gap)) out.push([x, z]);
    }
    return out;
  };
  const n = low ? 0.5 : 1;
  const props = new TiledProps(60);
  const plant = (name, spots, sMin, sMax, sink = 0.1) => {
    for (const [x, z] of spots) props.add(name, placeMatrix(x, groundHeight(x, z) - sink, z, rand() * Math.PI * 2, sMin + (sMax - sMin) * rand()));
  };
  plant('oak1', scatter(24 * n, 26, 230, 4, 0.45), 0.9, 1.3);
  plant('oak2', scatter(24 * n, 26, 230, 4, 0.45), 0.9, 1.3);
  plant('pine1', scatter(18 * n, 40, 260, 4, 0.5), 0.9, 1.4);
  plant('pine2', scatter(18 * n, 40, 260, 4, 0.5), 0.9, 1.4);
  plant('deadtree1', scatter(7, 24, 90, 4), 0.9, 1.15);
  plant('shrub1', scatter(60 * n, 20, 140, 2), 0.8, 1.5, 0.15);
  plant('shrub2', scatter(60 * n, 20, 140, 2), 0.8, 1.5, 0.15);

  // weathered rock spires along the shore
  const crags = [[], []];
  for (let i = 0; i < 90 && crags[0].length + crags[1].length < 14; i++) {
    const a = rand() * Math.PI * 2, r = 14 + rand() * 30, x = Math.cos(a) * r, z = Math.sin(a) * r;
    const h = baseHeight(x, z);
    if (h < WATER_Y && baseHeight(x * 1.12, z * 1.12) > WATER_Y && Math.abs(x) > 5) crags[i % 2].push([x, z]);   // in the water, at the cliff foot
  }
  crags.forEach((spots, i) => {
    for (const [x, z] of spots) props.add(`crag${i + 1}`, placeMatrix(x, Math.max(WATER_Y - 0.6, groundHeight(x, z) - 0.3), z, rand() * 6, 1.2 + rand() * 1.4));
  });
  scene.add(named(props.build(sceneMaterial), 'props'));

  scene.add(named(glows.build(), 'glows'));

  return {
    pedestals,
    update(t, viewportHeight = 1080) {
      sky.rotation.y = t * 0.003;
      skyU.uT.value = t;
      waterMat.uniforms.t.value = t;
      glows.mat.uniforms.t.value = t;
      glows.mat.uniforms.scale.value = viewportHeight * 0.9;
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
