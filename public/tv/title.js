// The title screen's lettering: "Sorcerer's / Duel" as 3D gold letters (models/title.glb, built by
// tools/blender/build_title.py) floating in the sky over the slowly turning world.
//
// It has its own small scene and camera, drawn after a dark veil over the world, so the letters
// stay bright and sharp. Each letter bobs, sways and tilts on its own rhythm, but only within a
// small fraction of the gap to its neighbours, so the words always read correctly.

import * as THREE from 'three';
import { model } from './models.js';
import { addRim, glowTexture } from './scene.js';

export class Title {
  constructor() {
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(32, 16 / 9, 0.1, 100);
    this.camera.position.set(0, 0, 0);
    this.group = new THREE.Group();
    this.group.position.set(0, 0, -12.5);
    this.scene.add(this.group);

    const gold = addRim(new THREE.MeshPhongMaterial({
      color: 0xd9a54a, specular: 0xfff0c0, shininess: 60, emissive: 0x2a1404, flatShading: true,
    }), 0xb07cff, 0.9, 2.5);
    this.letters = [];
    const src = model('title');
    src.traverse((o) => {
      if (!o.isMesh) return;
      const m = new THREE.Mesh(o.geometry, gold);
      m.position.copy(o.position);
      m.userData.home = o.position.clone();
      const seed = this.letters.length * 1.618;
      m.userData.ph = [seed, seed * 2.3 + 1, seed * 3.7 + 2, seed * 1.3 + 3];
      m.userData.sp = [0.7 + (seed * 7.1 % 0.5), 0.9 + (seed * 3.3 % 0.6), 0.5 + (seed * 5.9 % 0.4)];
      this.group.add(m);
      this.letters.push(m);
    });

    // a violet glow behind the words and the light that catches the bevels
    const glow = new THREE.Sprite(new THREE.SpriteMaterial({
      map: glowTexture(128), color: 0x7a3cff, transparent: true, opacity: 0.55, depthWrite: false, blending: THREE.AdditiveBlending,
    }));
    glow.scale.set(14, 7, 1);
    glow.position.set(0, 0, -1.2);
    this.group.add(glow);
    this.glow = glow;
    this.scene.add(new THREE.HemisphereLight(0x8c90ff, 0x1a0c20, 0.6));
    const key = new THREE.DirectionalLight(0xfff0d0, 2.2);
    key.position.set(-3, 4, 6);
    const moon = new THREE.DirectionalLight(0x8fb0ff, 1.4);
    moon.position.set(5, 2, 3);
    this.scene.add(key, moon);
    this.key = key;

    // the dark veil laid over the world behind the title
    this.veil = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
      transparent: true, depthTest: false, depthWrite: false,
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: `varying vec2 vUv;
        void main(){ vec2 d = vUv - vec2(0.5, 0.62); float v = smoothstep(0.15, 0.85, length(d * vec2(1.3, 1.0)));
          gl_FragColor = vec4(0.02, 0.012, 0.05, mix(0.5, 0.85, v)); }`,
    }));
    this.veil.frustumCulled = false;
    this.veilScene = new THREE.Scene();
    this.veilScene.add(this.veil);
    this.veilCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  }

  update(t, aspect) {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
    // fit the words to the screen width, centred in the upper part of the screen
    const s = Math.min(1, aspect / 1.55);
    this.group.scale.setScalar(s);
    this.group.position.y = 1.55 + Math.sin(t * 0.5) * 0.08;
    for (const m of this.letters) {
      const [a, b, c, d] = m.userData.ph, [f1, f2, f3] = m.userData.sp, h = m.userData.home;
      // offsets stay well inside the letter spacing (letters are ~1 unit tall, ~0.7 apart)
      m.position.set(h.x + Math.sin(t * f3 + a) * 0.04, h.y + Math.sin(t * f1 + b) * 0.13, h.z + Math.sin(t * f2 + c) * 0.25);
      m.rotation.set(Math.sin(t * f2 * 0.8 + d) * 0.16, Math.sin(t * f1 * 0.7 + a) * 0.22, Math.sin(t * f3 * 1.1 + b) * 0.07);
    }
    this.glow.material.opacity = 0.45 + 0.12 * Math.sin(t * 0.9);
    this.key.position.x = -3 + Math.sin(t * 0.3) * 3;      // a slow sweep of light across the gold
  }

  // Draw over whatever is already on screen: the veil, then the letters on a fresh depth buffer.
  render(renderer) {
    const auto = renderer.autoClear;
    renderer.autoClear = false;
    renderer.render(this.veilScene, this.veilCam);
    renderer.clearDepth();
    renderer.render(this.scene, this.camera);
    renderer.autoClear = auto;
  }
}
