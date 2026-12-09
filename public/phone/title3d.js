// The phone's title screen: the same floating 3D "Sorcerer's / Duel" as the TV (tv/title.js),
// over a stormy moonlit sky that slowly turns. Loaded on demand; if WebGL is missing the plain
// text title stays instead.

import * as THREE from 'three';
import { loadModels } from '../tv/models.js';
import { Title } from '../tv/title.js';
import { skyTexture } from '../tv/textures.js';

export async function startPhoneTitle(canvas) {
  await loadModels(['title']);
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  // the sky: the TV's storm sky on a sphere around the camera
  const moon = new THREE.Vector3(0.1, 0.22, -1).normalize();
  const sky = new THREE.Mesh(new THREE.SphereGeometry(50, 48, 24), new THREE.MeshBasicMaterial({
    map: skyTexture(renderer, true, moon, new THREE.Vector3(-0.3, 0.1, 1).normalize()), side: THREE.BackSide, depthWrite: false, fog: false,
  }));
  const back = new THREE.Scene();
  back.add(sky);
  const backCam = new THREE.PerspectiveCamera(60, 1, 0.1, 100);

  const title = new Title({ veil: false });
  let running = true, raf = 0;
  const t0 = performance.now();

  function frame() {
    raf = 0;
    if (!running) return;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) { raf = requestAnimationFrame(frame); return; }
    if (canvas.width !== Math.round(w * renderer.getPixelRatio()) || canvas.height !== Math.round(h * renderer.getPixelRatio())) renderer.setSize(w, h, false);
    const t = (performance.now() - t0) / 1000, aspect = w / h;
    backCam.aspect = aspect;
    backCam.updateProjectionMatrix();
    // look toward the moon, drifting slowly side to side
    const yaw = Math.sin(t * 0.05) * 0.5;
    backCam.lookAt(Math.sin(yaw) * 10 + moon.x * 10, moon.y * 10 - 0.8, -Math.cos(yaw) * 10);
    renderer.autoClear = true;
    renderer.render(back, backCam);
    // the words: as wide as the screen allows, in the upper third
    const halfH = Math.tan(THREE.MathUtils.degToRad(16)) * 12.5;
    title.update(t, aspect, { fit: 1.12, y: halfH * 0.38 });
    title.render(renderer);
    raf = requestAnimationFrame(frame);
  }
  raf = requestAnimationFrame(frame);

  return {
    setRunning(on) {
      if (on === running) return;
      running = on;
      if (on && !raf) raf = requestAnimationFrame(frame);
    },
  };
}
