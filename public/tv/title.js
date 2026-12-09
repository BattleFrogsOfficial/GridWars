// The title screen's lettering, "Sorcerer's / Duel" (models/title.glb, built by
// tools/blender/build_title.py), floating in the night sky over the slowly turning world.
//
// Each letter is a rim of cobblestones around a recessed, glowing core: molten gold for
// "Sorcerer's", ember red for "Duel". It has its own small scene and camera, drawn after a dark
// veil over the world, so the letters stay bright and sharp. Each letter bobs, sways and tilts on
// its own rhythm, but only within a small fraction of the gap to its neighbours, so the words
// always read correctly. The phones use the same class for their title screen.

import * as THREE from 'three';
import { model } from './models.js';
import { addRim, glowTexture } from './scene.js';

// the glowing core: flowing, flickering energy
const CORE_VERT = `varying vec3 vP; varying vec3 vN; varying vec3 vV;
  void main(){ vP = position; vN = normalize(normalMatrix * normal);
    vec4 mv = modelViewMatrix * vec4(position, 1.0); vV = -mv.xyz; gl_Position = projectionMatrix * mv; }`;
const CORE_FRAG = `uniform float uT; uniform vec3 uDeep; uniform vec3 uHot; uniform float uSeed;
  varying vec3 vP; varying vec3 vN; varying vec3 vV;
  float h(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float n(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(h(i), h(i + vec2(1, 0)), f.x), mix(h(i + vec2(0, 1)), h(i + vec2(1, 1)), f.x), f.y); }
  float fbm(vec2 p){ float s = 0.0, a = 0.5; for (int i = 0; i < 4; i++) { s += a * n(p); p = p * 2.1 + 3.1; a *= 0.5; } return s; }
  void main(){
    vec2 p = vP.xy * 3.2 + vec2(uSeed, 0.0);
    float f = fbm(p + vec2(uT * 0.25, -uT * 0.6));
    float g = fbm(p * 1.7 - vec2(uT * 0.4, uT * 0.2) + f * 2.0);
    float e = smoothstep(0.18, 0.78, g);
    vec3 c = mix(uDeep, uHot, e) * (0.95 + 0.6 * f);
    c += uHot * pow(e, 6.0) * 1.4;                                   // white-hot veins
    float facing = abs(dot(normalize(vN), normalize(vV)));
    gl_FragColor = vec4(c * mix(0.55, 1.0, facing), 1.0);
  }`;

const WORDS = [
  { deep: 0x7a2a00, hot: 0xffc24a, glow: 0xff9a2a },    // Sorcerer's: molten gold
  { deep: 0x5a0010, hot: 0xff4a28, glow: 0xff2a3a },    // Duel: ember red
];

export class Title {
  constructor({ veil = true } = {}) {
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(32, 16 / 9, 0.1, 100);
    this.group = new THREE.Group();
    this.group.position.set(0, 0, -12.5);
    this.scene.add(this.group);
    this.hasVeil = veil;

    const stone = addRim(new THREE.MeshStandardMaterial({
      color: 0x8c8a98, vertexColors: true, roughness: 0.9, metalness: 0.0, emissive: 0x06050c,
    }), 0x9a7cff, 0.55, 2.5);
    this.cores = WORDS.map((w, i) => new THREE.ShaderMaterial({
      vertexShader: CORE_VERT, fragmentShader: CORE_FRAG,
      uniforms: { uT: { value: 0 }, uDeep: { value: new THREE.Color(w.deep) }, uHot: { value: new THREE.Color(w.hot) }, uSeed: { value: i * 7.3 } },
    }));

    // one pivot per letter, holding its rim and its core
    const pivots = new Map();
    this.letters = [];
    const meshes = [];
    model('title').traverse((o) => { if (o.isMesh) meshes.push(o); });
    meshes.sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const o of meshes) {
      const m = /^([RC])(\d)_(\d+)/.exec(o.name);
      if (!m) continue;
      const key = `${m[2]}_${m[3]}`, line = +m[2];
      let piv = pivots.get(key);
      if (!piv) {
        piv = new THREE.Group();
        piv.position.copy(o.position);
        piv.userData.home = o.position.clone();
        const seed = pivots.size * 1.618 + 0.3;
        piv.userData.ph = [seed, seed * 2.3 + 1, seed * 3.7 + 2, seed * 1.3 + 3];
        piv.userData.sp = [0.7 + (seed * 7.1 % 0.5), 0.9 + (seed * 3.3 % 0.6), 0.5 + (seed * 5.9 % 0.4)];
        pivots.set(key, piv);
        this.group.add(piv);
        this.letters.push(piv);
      }
      piv.add(new THREE.Mesh(o.geometry, m[1] === 'R' ? stone : this.cores[line]));
    }

    // a glow behind each word in its core colour, and the lights that catch the stones
    this.glows = WORDS.map((w, i) => {
      const s = new THREE.Sprite(new THREE.SpriteMaterial({
        map: glowTexture(128), color: w.glow, transparent: true, opacity: 0.3, depthWrite: false, blending: THREE.AdditiveBlending,
      }));
      s.scale.set(i ? 9 : 13, i ? 4.2 : 3.2, 1);
      s.position.set(0, i ? -0.72 : 0.58, -1.0);
      this.group.add(s);
      return s;
    });
    const aura = new THREE.Sprite(new THREE.SpriteMaterial({
      map: glowTexture(128), color: 0x5a2cff, transparent: true, opacity: 0.35, depthWrite: false, blending: THREE.AdditiveBlending,
    }));
    aura.scale.set(20, 9, 1);
    aura.position.set(0, 0, -2.5);
    this.group.add(aura);
    this.scene.add(new THREE.HemisphereLight(0x9a9cff, 0x120a18, 0.7));
    const key = new THREE.DirectionalLight(0xe8e4ff, 2.2);
    key.position.set(-3, 4, 6);
    const moon = new THREE.DirectionalLight(0x8fb0ff, 1.5);
    moon.position.set(5, 2, 3);
    this.scene.add(key, moon);
    this.key = key;
    // the cores light the inside edges of their stone rims
    this.lamps = WORDS.map((w, i) => {
      const l = new THREE.PointLight(w.glow, 3, 7, 1.8);
      l.position.set(0, i ? -0.72 : 0.58, 0.9);
      this.group.add(l);
      return l;
    });

    // embers drifting up past the words
    const N = 70;
    let r = 7;
    const rnd = () => ((r = (r * 16807) % 2147483647) / 2147483647);
    this.emberSeed = Array.from({ length: N }, () => [rnd(), rnd(), rnd(), 0.3 + rnd() * 0.7]);
    const eg = new THREE.BufferGeometry();
    eg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(N * 3), 3));
    this.embers = new THREE.Points(eg, new THREE.PointsMaterial({
      map: glowTexture(32), color: 0xffa040, size: 0.14, transparent: true, opacity: 0.8, depthWrite: false, blending: THREE.AdditiveBlending,
    }));
    this.embers.frustumCulled = false;
    this.group.add(this.embers);

    // the dark veil laid over the world behind the title: the sky shows, the ground sinks into shadow
    this.veil = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
      transparent: true, depthTest: false, depthWrite: false,
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: `varying vec2 vUv;
        void main(){ vec2 d = vUv - vec2(0.5, 0.6);
          float v = smoothstep(0.2, 0.95, length(d * vec2(1.25, 1.0)));
          float low = smoothstep(0.42, 0.0, vUv.y);
          float a = clamp(mix(0.32, 0.8, v) + low * 0.45, 0.0, 0.94);
          gl_FragColor = vec4(mix(vec3(0.03, 0.015, 0.07), vec3(0.008, 0.004, 0.02), low), a); }`,
    }));
    this.veil.frustumCulled = false;
    this.veilScene = new THREE.Scene();
    this.veilScene.add(this.veil);
    this.veilCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  }

  // yCentre: where the words sit (0 = middle of the screen); fit: the aspect below which they shrink
  // (y: the words' height on screen in world units at their distance, overriding yCentre)
  update(t, aspect, { yCentre = 1.45, fit = 1.55, y = null } = {}) {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
    const s = Math.min(1, aspect / fit);
    this.group.scale.setScalar(s);
    this.group.position.y = (y ?? yCentre * s) + Math.sin(t * 0.5) * 0.06;
    for (const m of this.letters) {
      const [a, b, c, d] = m.userData.ph, [f1, f2, f3] = m.userData.sp, h = m.userData.home;
      // offsets stay well inside the letter spacing
      m.position.set(h.x + Math.sin(t * f3 + a) * 0.025, h.y + Math.sin(t * f1 + b) * 0.09, h.z + Math.sin(t * f2 + c) * 0.12);
      m.rotation.set(Math.sin(t * f2 * 0.8 + d) * 0.14, Math.sin(t * f1 * 0.7 + a) * 0.2, Math.sin(t * f3 * 1.1 + b) * 0.05);
    }
    for (const c of this.cores) c.uniforms.uT.value = t;
    this.glows.forEach((g, i) => { g.material.opacity = 0.26 + 0.08 * Math.sin(t * (1.1 + i * 0.4) + i); });
    this.lamps.forEach((l, i) => { l.intensity = 2.6 + 0.8 * Math.sin(t * 3.1 + i * 2) + Math.sin(t * 7.3 + i) * 0.6; });
    this.key.position.x = -3 + Math.sin(t * 0.3) * 3;      // a slow sweep of light across the stones
    const p = this.embers.geometry.attributes.position;
    this.emberSeed.forEach(([x, y, z, v], i) => {
      const k = (y + t * 0.07 * v) % 1;
      p.setXYZ(i, (x - 0.5) * 13 + Math.sin(t * v + i) * 0.3, -3.2 + k * 6.4, (z - 0.5) * 3 + 0.5);
    });
    p.needsUpdate = true;
  }

  // Draw over whatever is already on screen: the veil, then the letters on a fresh depth buffer.
  render(renderer) {
    const auto = renderer.autoClear;
    renderer.autoClear = false;
    if (this.hasVeil) renderer.render(this.veilScene, this.veilCam);
    renderer.clearDepth();
    renderer.render(this.scene, this.camera);
    renderer.autoClear = auto;
  }
}
