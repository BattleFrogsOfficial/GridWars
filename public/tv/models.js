// Loads the Blender-made models the TV draws live (public/tv/models/*.glb, built by
// tools/blender/build_models.py and build_title.py): the wizard, the tower and the title lettering. Materials are swapped by name for the
// TV's own. (The scenery models there are used by tools/blender/build_world.py, which renders the
// world beyond the towers into panoramas.)

import * as THREE from 'three';
import { loadGLB } from './glb.js';

export const MODEL_NAMES = ['wizard', 'tower', 'title'];

let models = null;

// Load the models once (top-level await in tv.js; the phones load only the title). Each entry is
// the glTF's scene graph.
export async function loadModels(names = MODEL_NAMES, base = new URL('./models/', import.meta.url)) {
  models ||= {};
  const todo = names.filter((n) => !models[n]);
  const list = await Promise.all(todo.map((n) => loadGLB(new URL(`${n}.glb`, base).href)));
  todo.forEach((n, i) => { models[n] = list[i].scene; });
  return models;
}

export function model(name) {
  if (!models?.[name]) throw new Error(`loadModels() first (${name})`);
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
