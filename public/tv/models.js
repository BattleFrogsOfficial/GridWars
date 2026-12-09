// Loads the Blender-made models the TV draws live (public/tv/models/*.glb, built by
// tools/blender/build_models.py and build_title.py): the wizard, the tower and the title lettering. Materials are swapped by name for the
// TV's own. (The scenery models there are used by tools/blender/build_world.py, which renders the
// world beyond the towers into panoramas.)

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

export const MODEL_NAMES = ['wizard', 'tower', 'title'];

let models = null;

// Load every model once (top-level await in tv.js). Each entry is the glTF's scene graph.
export async function loadModels(base = new URL('./models/', import.meta.url)) {
  if (models) return models;
  const loader = new GLTFLoader();
  const list = await Promise.all(MODEL_NAMES.map((n) => loader.loadAsync(new URL(`${n}.glb`, base).href)));
  models = Object.fromEntries(MODEL_NAMES.map((n, i) => [n, list[i].scene]));
  return models;
}

export function model(name) {
  if (!models) throw new Error('loadModels() first');
  return models[name];
}

// Give every mesh in obj the material matFor(blenderName, hasVertexColours, originalMaterial).
export function applyMaterials(obj, matFor) {
  obj.traverse((o) => {
    if (!o.isMesh) return;
    o.material = matFor(o.material.name, !!o.geometry.attributes.color, o.material);
  });
  return obj;
}

// World-space positions of the Glow… markers in a model (for glow sprites / points).
export function glowMarkers(obj) {
  const out = [];
  obj.updateMatrixWorld(true);
  obj.traverse((o) => { if (o.name.startsWith('Glow')) out.push(o.getWorldPosition(new THREE.Vector3())); });
  return out;
}
