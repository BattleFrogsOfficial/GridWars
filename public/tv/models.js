// Loads the Blender-made models (public/tv/models/*.glb, built by tools/blender/build_models.py)
// and helps place them cheaply: materials are swapped by name for the TV's own painted textures,
// and repeated props (trees, shrubs, lamps, houses) become one InstancedMesh per material.

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

export const MODEL_NAMES = ['wizard', 'tower', 'castle', 'cottage1', 'cottage2', 'lamp', 'oak1', 'oak2', 'pine1', 'pine2',
  'deadtree1', 'shrub1', 'shrub2', 'crag1', 'crag2'];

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

// One InstancedMesh per material for many copies of a model. Returns a Group.
export function instanced(name, matrices, matFor) {
  const tpl = model(name);
  tpl.updateMatrixWorld(true);
  const byMat = new Map();
  tpl.traverse((o) => {
    if (!o.isMesh) return;
    const g = o.geometry.clone().applyMatrix4(o.matrixWorld);
    const key = o.material.name;
    if (!byMat.has(key)) byMat.set(key, []);
    byMat.get(key).push(g);
  });
  const group = new THREE.Group();
  group.name = name;
  for (const [matName, geos] of byMat) {
    const geo = geos.length > 1 ? mergeGeometries(geos) : geos[0];
    const im = new THREE.InstancedMesh(geo, matFor(matName, !!geo.attributes.color), matrices.length);
    matrices.forEach((m, i) => im.setMatrixAt(i, m));
    im.computeBoundingSphere();
    group.add(im);
  }
  return group;
}

// Many props of several kinds, merged into static meshes per tile of the map (one per material
// per tile). Unlike one InstancedMesh over the whole map, a tile's small bounding sphere lets the
// camera skip everything behind or beside it, which matters a lot with two views per frame.
export class TiledProps {
  constructor(tile = 60) { this.tile = tile; this.tiles = new Map(); }
  add(name, matrix) {
    const e = matrix.elements, key = `${Math.floor(e[12] / this.tile)},${Math.floor(e[14] / this.tile)}`;
    if (!this.tiles.has(key)) this.tiles.set(key, []);
    this.tiles.get(key).push([name, matrix]);
  }
  build(matFor) {
    const parts = new Map();          // model name -> [[materialKey, geometry]] in model space
    const partsOf = (name) => {
      if (!parts.has(name)) {
        const tpl = model(name), list = [];
        tpl.updateMatrixWorld(true);
        tpl.traverse((o) => { if (o.isMesh) list.push([o.material.name, tidy(o.geometry.clone().applyMatrix4(o.matrixWorld))]); });
        parts.set(name, list);
      }
      return parts.get(name);
    };
    const group = new THREE.Group();
    for (const items of this.tiles.values()) {
      const byMat = new Map();
      for (const [name, m] of items) {
        for (const [mat, g] of partsOf(name)) {
          const key = mat + (g.attributes.color ? '+vc' : '');
          if (!byMat.has(key)) byMat.set(key, []);
          byMat.get(key).push(g.clone().applyMatrix4(m));
        }
      }
      for (const [key, geos] of byMat) {
        const geo = mergeGeometries(geos);
        geo.computeBoundingSphere();
        group.add(new THREE.Mesh(geo, matFor(key.replace('+vc', ''), key.endsWith('+vc'))));
      }
    }
    return group;
  }
}
// Keep just the attributes the scenery shaders use, so meshes from different models merge.
function tidy(g) {
  for (const k of Object.keys(g.attributes)) if (!['position', 'normal', 'uv', 'color'].includes(k)) g.deleteAttribute(k);
  if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
  return g;
}

const _q = new THREE.Quaternion(), _up = new THREE.Vector3(0, 1, 0);
export function placeMatrix(x, y, z, rotY = 0, scale = 1) {
  return new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), _q.setFromAxisAngle(_up, rotY), new THREE.Vector3(scale, scale, scale));
}
