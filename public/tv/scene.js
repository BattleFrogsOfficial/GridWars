// The arena at night, in the style of late-90s pre-rendered fantasy CGI. Two round stone towers
// (the pedestals) rise from a dark, glowing lake under a dark, stormy night sky that slowly swirls,
// with a giant moon at one end and a spiral galaxy at the other.
//
// Everything beyond the towers (the lake's broken cliffs, the meadows and hills, two giant
// mountains, castles with lit windows, cottages, lamp-lit cobbled paths, trees, the moonlight,
// shadows, reflections and haze) is rendered in Blender with Cycles, once, as panoramas taken from
// where each TV camera stands (tools/blender/build_world.py → public/tv/world). The TV maps them
// onto a dome behind the live scene, so the Pi draws a whole ray-traced world as a few textured
// triangles. Only what moves or must react stays live: the towers, a shimmer of water and mist on
// the lake, reflections of the towers, the wizards and the spells.

import * as THREE from 'three';
import { RULES as R, PLAYER_COLORS, laneDir, playerZ } from '/shared/rules.js';
import { cobble, bricks, rock, planks, moonTexture, galaxyTexture, skyTexture, fbm } from './textures.js';
import { model, applyMaterials, glowMarkers } from './models.js';

export const PEDESTAL_R = R.HITBOX.halfW + 0.9;
const WATER_Y = -6;
const MOON_LIGHT_DIR = new THREE.Vector3(0.2, 0.3, -1).normalize();   // the key light (as in the renders)
const MOON_DIR = new THREE.Vector3(0.25, 0.14, -1).normalize();       // where the moon is drawn: low, past Azure
const GALAXY_DIR = new THREE.Vector3(-0.25, 0.12, 1).normalize();     // past Crimson
const WORLD_URL = new URL('./world/', import.meta.url);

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

// ---------- rim light ----------
// A cold moonlit edge on everything live, so the towers and wizards stand out of the dark
// backdrop the way lit figures do in the renders. Patched into the Lambert shader: cheap. It uses
// the smooth surface normal, not the bump-mapped one, so brick mortar doesn't light up.
export function addRim(mat, color = 0x6f8cff, strength = 0.45, power = 3.0) {
  const rim = new THREE.Color(color).multiplyScalar(strength);
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uRim = { value: rim };
    sh.fragmentShader = sh.fragmentShader
      .replace('void main() {', 'uniform vec3 uRim;\nvoid main() {')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        #ifdef FLAT_SHADED
          vec3 rimN = normal;
        #else
          vec3 rimN = normalize(vNormal);
        #endif
        totalEmissiveRadiance += uRim * pow(1.0 - clamp(abs(dot(rimN, normalize(vViewPosition))), 0.0, 1.0), ${power.toFixed(1)});`);
  };
  mat.customProgramCacheKey = () => `rim${power}`;
  return mat;
}

// ---------- the towers' materials, looked up by the Blender material names ----------
const lambert = (tex, opts = {}) => addRim(new THREE.MeshLambertMaterial({ ...tex, ...opts }));
const MAKE = {    // the models' UVs are in metres, so repeat = 1 / tile size
  Brick: () => lambert(bricks(0.6, 0.6, true)),
  Stone: () => lambert(bricks(1.1, 1.1, true), { color: 0xc8c2b4 }),
  Cobble: () => lambert(cobble(0.8, 0.8)),
  Rock: () => lambert(rock(0.35, 0.35)),
  Wood: () => lambert(planks(0.8, 0.8)),
  Iron: () => addRim(new THREE.MeshLambertMaterial({ color: 0x22222c })),
  Gold: () => addRim(new THREE.MeshLambertMaterial({ color: 0xffcf5a, emissive: 0x553300 })),
  Flag: () => addRim(new THREE.MeshLambertMaterial({ color: 0x9a5cff, emissive: 0x2a0c55, side: THREE.DoubleSide })),
  WindowLit: () => new THREE.MeshBasicMaterial({ color: 0xffb54a, side: THREE.DoubleSide }),
  Dark: () => new THREE.MeshBasicMaterial({ color: 0x07060c, side: THREE.DoubleSide }),
};
const matCache = new Map();
export function sceneMaterial(name, vertexColors = false) {
  const key = name + (vertexColors ? '+vc' : '');
  if (!matCache.has(key)) {
    const m = (MAKE[name] || (() => addRim(new THREE.MeshLambertMaterial({ color: 0x888888 }))))();
    m.vertexColors = vertexColors;              // baked ambient occlusion from Blender
    matCache.set(key, m);
  }
  return matCache.get(key);
}

// ---------- the pre-rendered world ----------
// One dome segment per panorama: an equirectangular slice centred on the direction the view looks.
function panelGeometry(look, lon, lat, radius = 380) {
  const f = new THREE.Vector3(look[0], 0, look[2]).normalize();
  const up = new THREE.Vector3(0, 1, 0);
  const right = new THREE.Vector3().crossVectors(f, up);
  const nu = Math.ceil(lon / 3), nv = Math.ceil((lat[1] - lat[0]) / 4);
  const pos = [], uv = [], idx = [];
  const d = new THREE.Vector3();
  for (let j = 0; j <= nv; j++) {
    const la = THREE.MathUtils.degToRad(lat[0] + (lat[1] - lat[0]) * j / nv);
    for (let i = 0; i <= nu; i++) {
      const lo = THREE.MathUtils.degToRad(-lon + 2 * lon * i / nu);
      d.copy(f).multiplyScalar(Math.cos(lo)).addScaledVector(right, Math.sin(lo)).multiplyScalar(Math.cos(la)).addScaledVector(up, Math.sin(la));
      pos.push(d.x * radius, d.y * radius, d.z * radius);
      uv.push(i / nu, j / nv);
    }
  }
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
    const a = j * (nu + 1) + i, b = a + 1, c = a + nu + 1, e = c + 1;
    idx.push(a, c, b, b, c, e);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  return geo;
}

// The panoramas are grouped by the spot they were rendered from (a spot may have two halves).
async function loadWorld(low) {
  const meta = await (await fetch(new URL('world.json', WORLD_URL))).json();
  const loader = new THREE.TextureLoader();
  const spots = new Map();
  await Promise.all(Object.entries(meta.views).map(async ([name, v]) => {
    let tex;
    try { tex = await loader.loadAsync(new URL(`${name}${low ? '-low' : ''}.webp`, WORLD_URL).href); }
    catch { console.warn(`world: no panorama for ${name}, skipped`); return; }     // the sky dome shows there instead
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.generateMipmaps = false;                 // shown at about one texel per pixel
    tex.minFilter = THREE.LinearFilter;
    const mesh = new THREE.Mesh(panelGeometry(v.look, v.lon, v.lat), new THREE.MeshBasicMaterial({
      map: tex, transparent: true, depthWrite: false, fog: false, side: THREE.DoubleSide,
    }));
    mesh.frustumCulled = false;
    mesh.visible = false;
    mesh.name = `world:${name}`;
    mesh.userData = { look: new THREE.Vector3(v.look[0], 0, v.look[2]).normalize(), lon: v.lon };
    const key = v.pos.join(',');
    if (!spots.has(key)) spots.set(key, { pos: new THREE.Vector3(...v.pos), panels: [] });
    spots.get(key).panels.push(mesh);
  }));
  return { meta, spots: [...spots.values()] };
}

// Does a spot's panorama cover a camera looking along fwd (with its half-width of view)?
const _f = new THREE.Vector3();
function covers(spot, fwd, halfFov) {
  if (spot.panels.reduce((n, p) => n + 2 * p.userData.lon, 0) >= 360) return true;     // a full turn
  _f.set(fwd.x, 0, fwd.z).normalize();
  return spot.panels.some((p) => THREE.MathUtils.radToDeg(Math.acos(THREE.MathUtils.clamp(_f.dot(p.userData.look), -1, 1))) + halfFov <= p.userData.lon + 2);
}

// ---------- the live lake: a shimmer of light on the water and drifting mist ----------
function lakeShape(shore, grow = 0) {
  const s = new THREE.Shape(shore.map(([x, z]) => {
    const r = Math.hypot(x, z) || 1;
    return new THREE.Vector2(x + (x / r) * grow, -(z + (z / r) * grow));
  }));
  const geo = new THREE.ShapeGeometry(s);
  geo.rotateX(-Math.PI / 2);                     // (x, -z) in the shape's plane → (x, 0, z)
  return geo;
}

function waterShimmer(shore) {
  const mat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false,
    uniforms: { t: { value: 0 } },
    vertexShader: 'varying vec3 vW; void main(){ vec4 w = modelMatrix * vec4(position,1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }',
    fragmentShader: `
      varying vec3 vW; uniform float t;
      float caust(vec2 p, float t) {
        vec2 q = p; float v = 0.0;
        for (int i = 0; i < 3; i++) {
          float fi = float(i);
          q += vec2(sin(q.y * 1.7 + t * 0.9 + fi), cos(q.x * 1.3 - t * 0.7 + fi * 1.7)) * 0.55;
          v += abs(sin(q.x) * sin(q.y));
        }
        return pow(max(0.0, 1.0 - v / 3.0), 11.0);
      }
      void main() {
        vec2 p = vW.xz * 0.5;
        float c = caust(p, t) + 0.5 * caust(p * 1.9 + 4.0, t * 1.3);
        float d = length(cameraPosition.xz - vW.xz);
        c *= 0.6 * (1.0 - smoothstep(6.0, 32.0, d));              // glints fade into the rendered water
        vec3 glint = vec3(0.35, 0.95, 1.0);
        // a faint teal glow near the towers, where the spells light the water
        float near = exp(-pow(abs(vW.x) / 6.0, 2.0)) * (1.0 - smoothstep(4.0, 16.0, abs(vW.z)));
        vec3 col = mix(vec3(0.0, 0.05, 0.07), glint, c);
        gl_FragColor = vec4(col, clamp(0.12 + 0.14 * near + 0.7 * c, 0.0, 1.0));
      }`,
  });
  const m = new THREE.Mesh(lakeShape(shore), mat);
  m.position.y = WATER_Y + 0.01;
  m.renderOrder = 1;
  m.name = 'water';
  return m;
}

function mistTexture() {
  const size = 256, c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d'), img = g.createImageData(size, size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const n = fbm(x / 32, y / 32, 8, 5), v = Math.max(0, Math.min(1, (n - 0.35) * 2.2));
    const i = (y * size + x) * 4;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = 255;
    img.data[i + 3] = v * 255;
  }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

function mist(shore) {
  const tex = mistTexture();
  const layers = [];
  for (const [y, scale, speed, alpha] of [[WATER_Y + 0.5, 40, 0.35, 0.16], [WATER_Y + 1.8, 64, -0.22, 0.1]]) {
    const mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false,
      uniforms: { map: { value: tex }, t: { value: 0 }, scale: { value: scale }, speed: { value: speed }, alpha: { value: alpha } },
      vertexShader: 'varying vec3 vW; void main(){ vec4 w = modelMatrix * vec4(position,1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }',
      fragmentShader: `
        varying vec3 vW; uniform sampler2D map; uniform float t, scale, speed, alpha;
        void main() {
          vec2 uv = vW.xz / scale;
          float a = texture2D(map, uv + vec2(t * speed * 0.02, t * 0.004)).a * texture2D(map, uv * 0.43 - vec2(t * speed * 0.011, 0.0)).a * 1.8;
          float d = length(cameraPosition - vW);
          a *= smoothstep(3.0, 14.0, d) * alpha;                  // thin out right in front of the camera
          gl_FragColor = vec4(vec3(0.55, 0.66, 0.95), a);
        }`,
    });
    const m = new THREE.Mesh(lakeShape(shore, -1.0), mat);
    m.position.y = y;
    m.renderOrder = 2;
    m.name = 'mist';
    layers.push(m);
  }
  return layers;
}

// ---------- the pedestal: a round stone tower out of the lake ----------
const LANTERN_GLOW = glowTexture(64);
const glowSprite = (p, color, opacity = 0.8) => {
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: LANTERN_GLOW, color, transparent: true, opacity, depthWrite: false, blending: THREE.AdditiveBlending }));
  s.position.copy(p);
  s.scale.setScalar(p.y < -3 ? 3.2 : 1.6);
  return s;
};

export class Pedestal {
  constructor(slot) {
    const color = PLAYER_COLORS[slot].hex;
    const fwd = laneDir(slot);                     // +z or -z toward the rival
    const r = PEDESTAL_R;
    this.group = new THREE.Group();
    const banner = addRim(new THREE.MeshLambertMaterial({ color, emissive: color, emissiveIntensity: 0.25, side: THREE.DoubleSide }));
    const tower = applyMaterials(model('tower').clone(true), (name, vc) => (name === 'Banner' ? banner : sceneMaterial(name, vc)));
    tower.rotation.y = fwd > 0 ? 0 : Math.PI;     // the model faces +z
    tower.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    this.group.add(tower);
    // lanterns and the lit doorway: glow sprites rather than lights (every real light costs on every lit pixel)
    this.glows = glowMarkers(tower).map((p) => { const s = glowSprite(p, 0xffa040); this.group.add(s); return s; });

    // its reflection in the lake: a mirrored copy, cut off at the waterline, darker
    const mirror = new THREE.Group();
    const clip = [new THREE.Plane(new THREE.Vector3(0, -1, 0), WATER_Y)];   // keep y < WATER_Y
    const dim = new Map();
    const reflected = applyMaterials(model('tower').clone(true), (name, vc) => {
      const key = name + vc;
      if (!dim.has(key)) {
        const src = name === 'Banner' ? banner : sceneMaterial(name, vc);
        const m = src.clone();
        m.clippingPlanes = clip;
        if (m.color) m.color.multiplyScalar(0.75);
        if (m.emissiveIntensity !== undefined) m.emissiveIntensity *= 0.5;
        m.onBeforeCompile = () => {};             // no rim light in the water
        m.customProgramCacheKey = () => 'mirror';
        dim.set(key, m);
      }
      return dim.get(key);
    });
    reflected.rotation.y = tower.rotation.y;
    mirror.add(reflected);
    for (const p of glowMarkers(tower)) if (p.y > WATER_Y) mirror.add(glowSprite(new THREE.Vector3(p.x, p.y, p.z), 0xff9030, 0.45));
    mirror.scale.y = -1;
    mirror.position.y = 2 * WATER_Y;
    this.group.add(mirror);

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
    this.light = new THREE.PointLight(color, 6, 7, 1.6);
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
  const mat = new THREE.MeshBasicMaterial({ map: skyTexture(renderer, low, MOON_DIR, GALAXY_DIR), side: THREE.BackSide, fog: false, depthWrite: false });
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
  sky.renderOrder = -4;
  sky.frustumCulled = false;
  sky.name = 'sky';
  return { sky, uniforms };
}

// ---------- the arena ----------
export async function buildArena(scene, renderer, { low = false } = {}) {
  scene.background = new THREE.Color(0x05061a);
  scene.fog = new THREE.FogExp2(0x101640, 0.004);
  renderer.localClippingEnabled = true;          // the towers' reflections
  if (!low) {
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.shadowMap.autoUpdate = false;       // once per frame, not once per half
  }

  // the sky follows the camera; the rendered world is parented to it as well
  const sky = new THREE.Group();
  sky.name = 'skyGroup';
  const { sky: dome, uniforms: skyU } = skyDome(renderer, low);
  sky.add(dome);

  // a giant moon low over Azure's end, a spiral galaxy over Crimson's
  const glow = glowTexture(128);
  const moon = new THREE.Sprite(new THREE.SpriteMaterial({ map: moonTexture(), fog: false, depthWrite: false }));
  moon.position.copy(MOON_DIR).multiplyScalar(400);
  moon.scale.setScalar(84);
  const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: glow, color: 0x8fb0ff, fog: false, depthWrite: false, transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending }));
  halo.position.copy(MOON_DIR).multiplyScalar(405);
  halo.scale.setScalar(300);
  const galaxy = new THREE.Sprite(new THREE.SpriteMaterial({ map: galaxyTexture(), fog: false, depthWrite: false, blending: THREE.AdditiveBlending, rotation: 0.5 }));
  galaxy.position.copy(GALAXY_DIR).multiplyScalar(400);
  galaxy.scale.setScalar(170);
  for (const s of [moon, halo, galaxy]) { s.renderOrder = -3; sky.add(s); }

  const { meta, spots } = await loadWorld(low);
  for (const sp of spots) for (const p of sp.panels) sky.add(p);
  scene.add(sky);

  // light: one strong cold moon that casts shadows, a faint violet fill from the galaxy, dark ambient
  scene.add(new THREE.HemisphereLight(0x4a5cb0, 0x081418, 0.6));
  const moonLight = new THREE.DirectionalLight(0xbccbff, 2.6);
  moonLight.position.copy(MOON_LIGHT_DIR).multiplyScalar(40);
  if (!low) {
    moonLight.castShadow = true;
    moonLight.shadow.mapSize.set(1024, 1024);
    Object.assign(moonLight.shadow.camera, { left: -9, right: 9, top: 12, bottom: -12, near: 5, far: 80 });
    moonLight.shadow.bias = -0.0008;
    moonLight.shadow.normalBias = 0.03;
  }
  scene.add(moonLight, moonLight.target);
  const galaxyLight = new THREE.DirectionalLight(0xa070ff, 0.7);
  galaxyLight.position.copy(GALAXY_DIR).multiplyScalar(40);
  scene.add(galaxyLight);

  const pedestals = [0, 1].map((slot) => {
    const p = new Pedestal(slot);
    p.group.position.z = playerZ(slot);
    scene.add(p.group);
    return p;
  });

  const water = waterShimmer(meta.shore);
  scene.add(water);
  const mists = mist(meta.shore);
  for (const m of mists) scene.add(m);

  const fwd = new THREE.Vector3();
  const show = (spot, order, opacity) => {
    for (const p of spot.panels) { p.visible = true; p.renderOrder = order; p.material.opacity = opacity; }
  };
  return {
    pedestals,
    spots,
    // Before rendering a camera: show the panoramas of the two nearest spots that cover what it
    // sees, the nearer one solid and the other faded over it, so moving between spots blends.
    setView(camera) {
      camera.getWorldDirection(fwd);
      const hfov = THREE.MathUtils.radToDeg(Math.atan(Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * camera.aspect));
      const near = spots.filter((sp) => covers(sp, fwd, hfov)).map((sp) => [sp, sp.pos.distanceTo(camera.position)]).sort((a, b) => a[1] - b[1]);
      if (!near.length) near.push(...spots.map((sp) => [sp, sp.pos.distanceTo(camera.position)]).sort((a, b) => a[1] - b[1]));
      for (const sp of spots) for (const p of sp.panels) p.visible = false;
      show(near[0][0], -2, 1);
      if (near[1]) {
        const t = near[0][1] / (near[0][1] + near[1][1] + 1e-6);      // 0 at a spot, 0.5 halfway
        if (t > 0.02) show(near[1][0], -1.9, Math.min(0.5, t));
      }
      sky.position.copy(camera.position);
    },
    update(t) {
      skyU.uT.value = t;
      water.material.uniforms.t.value = t;
      for (const m of mists) m.material.uniforms.t.value = t;
      if (renderer.shadowMap.enabled) renderer.shadowMap.needsUpdate = true;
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
