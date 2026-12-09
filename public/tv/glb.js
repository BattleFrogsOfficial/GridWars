// A small reader for the .glb files our Blender scripts export (tools/blender/*.py): a node tree
// with names and transforms, meshes with positions, normals, UVs, vertex colours and indices, and
// named materials. It covers exactly what those files use and nothing more (no skins, morphs,
// animations, textures, sparse or interleaved data), which keeps the TV's download small.

import * as THREE from 'three';

const ARRAY = { 5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array };
const SIZE = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
const ATTR = { POSITION: 'position', NORMAL: 'normal', TEXCOORD_0: 'uv', COLOR_0: 'color' };

// Reads a binary .glb, or the same model as glTF JSON with its buffer embedded as a data: URI
// (the test bench ships that form, as .json).
export async function loadGLB(url) {
  const buf = await (await fetch(url)).arrayBuffer();
  const dv = new DataView(buf);
  let json = null, bin = null;
  if (dv.getUint32(0, true) === 0x46546c67) {                 // 'glTF': binary chunks
    for (let off = 12; off < buf.byteLength;) {
      const len = dv.getUint32(off, true), type = dv.getUint32(off + 4, true);
      if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, off + 8, len)));
      else if (type === 0x004e4942) bin = buf.slice(off + 8, off + 8 + len);
      off += 8 + len;
    }
  } else {                                                     // glTF JSON, buffer as base64
    json = JSON.parse(new TextDecoder().decode(buf));
    const b64 = atob(json.buffers[0].uri.slice(json.buffers[0].uri.indexOf(',') + 1));
    const bytes = new Uint8Array(b64.length);
    for (let i = 0; i < b64.length; i++) bytes[i] = b64.charCodeAt(i);
    bin = bytes.buffer;
  }

  const accessor = (i) => {
    const a = json.accessors[i], v = json.bufferViews[a.bufferView];
    if (v.byteStride && v.byteStride !== SIZE[a.type] * ARRAY[a.componentType].BYTES_PER_ELEMENT) throw new Error('interleaved data is not supported');
    const T = ARRAY[a.componentType];
    const arr = new T(bin, (v.byteOffset || 0) + (a.byteOffset || 0), a.count * SIZE[a.type]);
    return new THREE.BufferAttribute(arr, SIZE[a.type], !!a.normalized);
  };
  const materials = (json.materials || []).map((m) => new THREE.MeshStandardMaterial({ name: m.name || '' }));
  const fallback = new THREE.MeshStandardMaterial();

  const meshes = (json.meshes || []).map((me) => me.primitives.map((p) => {
    const geo = new THREE.BufferGeometry();
    for (const [k, name] of Object.entries(ATTR)) if (p.attributes[k] !== undefined) geo.setAttribute(name, accessor(p.attributes[k]));
    if (p.indices !== undefined) geo.setIndex(accessor(p.indices));
    const mesh = new THREE.Mesh(geo, p.material !== undefined ? materials[p.material] : fallback);
    mesh.name = me.name || '';
    return mesh;
  }));

  const build = (i) => {
    const n = json.nodes[i];
    let obj;
    if (n.mesh !== undefined) {
      const parts = meshes[n.mesh].map((m) => m.clone());
      obj = parts.length === 1 ? parts[0] : new THREE.Group().add(...parts);
    } else obj = new THREE.Object3D();
    obj.name = n.name || '';
    if (n.matrix) new THREE.Matrix4().fromArray(n.matrix).decompose(obj.position, obj.quaternion, obj.scale);
    if (n.translation) obj.position.fromArray(n.translation);
    if (n.rotation) obj.quaternion.fromArray(n.rotation);
    if (n.scale) obj.scale.fromArray(n.scale);
    for (const c of n.children || []) obj.add(build(c));
    return obj;
  };
  const scene = new THREE.Group();
  for (const i of json.scenes[json.scene || 0].nodes) scene.add(build(i));
  return { scene };
}
