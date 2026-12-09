// Procedural textures for the arena's painted, late-90s fantasy-CGI look: cobblestone, mossy
// stone brick, saturated grass, robe fabric, bark, the moon, a spiral galaxy, and a swirling
// dark, stormy night sky with moonlit cloud edges. Everything is generated at load, so the game needs no image files.

import * as THREE from 'three';

// ---------- noise ----------
export function hash(i, j, k = 0) {
  let h = Math.imul(i | 0, 374761393) ^ Math.imul(j | 0, 668265263) ^ Math.imul(k | 0, 1440662683);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
const fade = (t) => t * t * (3 - 2 * t);
const wrap = (a, P) => ((a % P) + P) % P;
// 2D value noise, tileable with integer period P.
export function vnoise(x, y, P = 1 << 20) {
  const xi = Math.floor(x), yi = Math.floor(y), xf = fade(x - xi), yf = fade(y - yi);
  const x0 = wrap(xi, P), x1 = wrap(xi + 1, P), y0 = wrap(yi, P), y1 = wrap(yi + 1, P);
  const a = hash(x0, y0), b = hash(x1, y0), c = hash(x0, y1), d = hash(x1, y1);
  return a + (b - a) * xf + (c - a) * yf + (a - b - c + d) * xf * yf;
}
export function fbm(x, y, P = 1 << 20, oct = 4) {
  let v = 0, amp = 0.5, f = 1, norm = 0;
  for (let i = 0; i < oct; i++) { v += amp * vnoise(x * f, y * f, P * f); norm += amp; amp *= 0.5; f *= 2; }
  return v / norm;
}
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const mix = (a, b, t) => a + (b - a) * t;
const mix3 = (a, b, t) => [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)];

// fn(u, v) → [r, g, b] (0–255) or [r, g, b, a]
function paint(size, fn, h = size) {
  const c = document.createElement('canvas');
  c.width = size; c.height = h;
  const g = c.getContext('2d');
  const img = g.createImageData(size, h);
  const d = img.data;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < size; x++) {
      const p = fn(x / size, y / h);
      const i = (y * size + x) * 4;
      d[i] = p[0]; d[i + 1] = p[1]; d[i + 2] = p[2]; d[i + 3] = p.length > 3 ? p[3] : 255;
    }
  }
  g.putImageData(img, 0, 0);
  return c;
}
function tex(canvas, color = true, rx = 1, ry = 1) {
  const t = new THREE.CanvasTexture(canvas);
  if (color) t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(rx, ry);
  t.anisotropy = 4;
  return t;
}
const cache = new Map();
const memo = (key, make) => { if (!cache.has(key)) cache.set(key, make()); return cache.get(key); };
// A fresh texture object sharing the cached image, so each use can set its own repeat.
function clone(t, rx, ry) { const c = t.clone(); c.repeat.set(rx, ry); c.needsUpdate = true; return c; }

// ---------- cobblestone ----------
function cobbleCanvases(size = 512, n = 9) {
  const height = new Float32Array(size * size);
  const map = paint(size, (u, v) => {
    const x = u * n, y = v * n, ci = Math.floor(x), cj = Math.floor(y);
    let d1 = 9, d2 = 9, id = 0;
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
      const gi = ci + i, gj = cj + j, wi = wrap(gi, n), wj = wrap(gj, n);
      const px = gi + 0.15 + 0.7 * hash(wi, wj, 1), py = gj + 0.15 + 0.7 * hash(wi, wj, 2);
      const dd = Math.hypot(x - px, (y - py) * 1.15);
      if (dd < d1) { d2 = d1; d1 = dd; id = wi * 31 + wj; } else if (dd < d2) d2 = dd;
    }
    const edge = d2 - d1;
    const stone = smooth(0.03, 0.2, edge);
    const grain = fbm(u * 24, v * 24, 24, 3);
    const t = hash(id, 7);
    let c = mix3([92, 98, 122], [132, 122, 104], t);
    c = c.map((k) => k * (0.7 + 0.55 * grain) * (0.55 + 0.45 * stone) * (0.85 + 0.3 * hash(id, 9)));
    const moss = smooth(0.55, 0.75, fbm(u * 5, v * 5, 5, 3));
    const mortar = mix3([34, 40, 44], [38, 74, 34], moss);
    c = mix3(mortar, c, smooth(0.0, 0.06, edge));
    height[Math.round(v * size) * size + Math.round(u * size)] = stone * (0.75 + 0.25 * grain);
    return c;
  });
  const bump = paint(size, (u, v) => { const h = height[Math.round(v * size) * size + Math.round(u * size)] * 255; return [h, h, h]; });
  return { map, bump };
}
export function cobble(rx = 1, ry = 1) {
  const base = memo('cobble', () => { const c = cobbleCanvases(); return { map: tex(c.map), bump: tex(c.bump, false) }; });
  return { map: clone(base.map, rx, ry), bumpMap: clone(base.bump, rx, ry), bumpScale: 3 };
}

// ---------- mossy stone brick ----------
function brickCanvases(size = 512, rows = 8, cols = 4) {
  const height = new Float32Array(size * size);
  const map = paint(size, (u, v) => {
    const row = Math.floor(v * rows), off = row % 2 ? 0.5 : 0;
    const cu = u * cols + off, col = Math.floor(cu);
    const fu = cu - col, fv = v * rows - row;
    const e = Math.min(Math.min(fu, 1 - fu) * (size / cols), Math.min(fv, 1 - fv) * (size / rows));
    const brick = smooth(1.5, 5, e);
    const id = hash(wrap(col, cols), row, 3);
    const grain = fbm(u * 32, v * 32, 32, 3);
    let c = mix3([88, 96, 96], [126, 116, 100], id).map((k) => k * (0.7 + 0.55 * grain) * (0.6 + 0.4 * brick));
    // moss creeping down from the top of each brick and in patches
    const moss = smooth(0.5, 0.72, fbm(u * 4, v * 4, 4, 4)) * (0.6 + 0.4 * (1 - fv));
    c = mix3(c, [56, 104, 38].map((k) => k * (0.7 + 0.6 * grain)), moss * 0.85);
    c = mix3([30, 34, 32], c, brick);
    height[Math.round(v * size) * size + Math.round(u * size)] = brick * (0.8 + 0.2 * grain);
    return c;
  });
  const bump = paint(size, (u, v) => { const h = height[Math.round(v * size) * size + Math.round(u * size)] * 255; return [h, h, h]; });
  return { map, bump };
}
// Bump relief is optional: it costs on every pixel, so it's kept for close-up surfaces only.
export function bricks(rx = 1, ry = 1, bump = false) {
  const base = memo('brick', () => { const c = brickCanvases(); return { map: tex(c.map), bump: tex(c.bump, false) }; });
  return bump ? { map: clone(base.map, rx, ry), bumpMap: clone(base.bump, rx, ry), bumpScale: 3 } : { map: clone(base.map, rx, ry) };
}

// ---------- grass ----------
export function grass(rx = 1, ry = 1) {
  const base = memo('grass', () => tex(paint(256, (u, v) => {
    const n = fbm(u * 8, v * 8, 8, 4), blade = hash(Math.floor(u * 256), Math.floor(v * 256), 5);
    let c = mix3([22, 92, 22], [92, 176, 34], n);
    if (blade > 0.93) c = c.map((k) => k * 1.35);
    else if (blade < 0.08) c = c.map((k) => k * 0.55);
    return c;
  })));
  return { map: clone(base, rx, ry) };
}

// ---------- rock (crags, cliffs) ----------
export function rock(rx = 1, ry = 1) {
  const base = memo('rock', () => tex(paint(256, (u, v) => {
    const n = fbm(u * 6, v * 6, 6, 5), s = fbm(u * 2, v * 14, 2, 3);
    return mix3([28, 40, 58], [86, 104, 112], n * 0.7 + s * 0.4).map((k, i) => (i === 1 ? k * (1 + 0.2 * smooth(0.6, 0.8, n)) : k));
  })));
  return { map: clone(base, rx, ry) };
}

// ---------- bark / wood ----------
export function bark(rx = 1, ry = 1) {
  const base = memo('bark', () => tex(paint(128, (u, v) => {
    const s = fbm(u * 16, v * 2, 16, 4);
    return mix3([38, 26, 20], [104, 76, 52], s * s * 1.4);
  })));
  return { map: clone(base, rx, ry) };
}

// ---------- robe fabric (player colour, folds, a sprinkle of golden stars) ----------
export function fabric(css, rx = 1, ry = 1) {
  const base = memo('fabric' + css, () => {
    const col = new THREE.Color(css);
    const rgb = [col.r, col.g, col.b].map((k) => Math.pow(k, 1 / 2.2) * 255);   // back to display values
    return tex(paint(256, (u, v) => {
      const fold = fbm(u * 10, v * 1.5, 10, 4), weave = fbm(u * 64, v * 64, 64, 2);
      const k = 0.28 + 0.55 * fold + 0.1 * weave;
      let c = rgb.map((x) => x * k);
      const sx = Math.floor(u * 48), sy = Math.floor(v * 48);
      if (hash(sx, sy, 11) > 0.965) {
        const cx = (sx + 0.5) / 48 - u, cy = (sy + 0.5) / 48 - v;
        const r = Math.hypot(cx, cy) * 48;
        const star = Math.max(0, 1 - r * 2.2) + Math.max(0, 1 - Math.abs(cx * 48) * 8) * Math.max(0, 1 - Math.abs(cy * 48) * 2.2) * 0.6
          + Math.max(0, 1 - Math.abs(cy * 48) * 8) * Math.max(0, 1 - Math.abs(cx * 48) * 2.2) * 0.6;
        c = mix3(c, [255, 214, 110], Math.min(1, star));
      }
      return c;
    }));
  });
  return { map: clone(base, rx, ry) };
}

export function beard() {
  return { map: memo('beard', () => tex(paint(128, (u, v) => {
    const s = fbm(u * 24, v * 2, 24, 3);
    const k = 170 + 85 * s;
    return [k, k, k * 1.04];
  }))) };
}

// ---------- noise tileable with separate periods per axis (for stretched patterns) ----------
function vnoise2(x, y, Px, Py) {
  const xi = Math.floor(x), yi = Math.floor(y), xf = fade(x - xi), yf = fade(y - yi);
  const x0 = wrap(xi, Px), x1 = wrap(xi + 1, Px), y0 = wrap(yi, Py), y1 = wrap(yi + 1, Py);
  const a = hash(x0, y0, 3), b = hash(x1, y0, 3), c = hash(x0, y1, 3), d = hash(x1, y1, 3);
  return a + (b - a) * xf + (c - a) * yf + (a - b - c + d) * xf * yf;
}
function fbm2(x, y, Px, Py, oct = 4) {
  let v = 0, amp = 0.5, f = 1, norm = 0;
  for (let i = 0; i < oct; i++) { v += amp * vnoise2(x * f, y * f, Px * f, Py * f); norm += amp; amp *= 0.5; f *= 2; }
  return v / norm;
}
// A tangent-space normal map from a (tileable) height function.
function normalCanvas(size, hfn, strength) {
  const H = new Float32Array(size * size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) H[y * size + x] = hfn(x / size, y / size);
  const at = (x, y) => H[wrap(y, size) * size + wrap(x, size)];
  return paint(size, (u, v) => {
    const x = Math.round(u * size), y = Math.round(v * size);
    const dx = (at(x + 1, y) - at(x - 1, y)) * strength, dy = (at(x, y + 1) - at(x, y - 1)) * strength;
    const l = Math.hypot(dx, dy, 1);
    return [(-dx / l * 0.5 + 0.5) * 255, (dy / l * 0.5 + 0.5) * 255, (1 / l * 0.5 + 0.5) * 255];
  });
}

// Fine detail for the wizards' Blender models (whose UVs are in metres): hanging-cloth wrinkles
// and a weave, and hair strands. Cheap tiling maps rather than a big unique texture per model.
export function clothDetail(rx = 2, ry = 2, strength = 0.8) {
  const base = memo('clothN', () => tex(normalCanvas(256, (u, v) => {
    const w = Math.abs(fbm2(u * 6, v * 1.5, 6, 1.5 * 2, 4) - 0.5) * 2;      // wrinkles running down the cloth
    return (1 - w) * 0.8 + 0.12 * fbm2(u * 64, v * 64, 64, 64, 2);
  }, 30), false));
  return { normalMap: clone(base, rx, ry), normalScale: new THREE.Vector2(strength, strength) };
}
export function hairDetail(rx = 6, ry = 1.5, strength = 1) {
  const base = memo('hairN', () => tex(normalCanvas(256, (u, v) => fbm2(u * 48, v * 3, 48, 3, 3) * 0.8 + 0.2 * fbm2(u * 12, v * 1, 12, 1, 2), 26), false));
  return { normalMap: clone(base, rx, ry), normalScale: new THREE.Vector2(strength, strength) };
}

// ---------- foliage, wood planks, slate and thatch ----------
export function leaves(rx = 1, ry = 1) {
  const base = memo('leaves', () => tex(paint(256, (u, v) => {
    const x = u * 14, y = v * 14, ci = Math.floor(x), cj = Math.floor(y);
    let d1 = 9, id = 0;
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
      const gi = ci + i, gj = cj + j, wi = wrap(gi, 14), wj = wrap(gj, 14);
      const dd = Math.hypot(x - (gi + hash(wi, wj, 1)), y - (gj + hash(wi, wj, 2)));
      if (dd < d1) { d1 = dd; id = wi * 31 + wj; }
    }
    const k = (0.55 + 0.6 * hash(id, 4)) * (1 - 0.5 * smooth(0.25, 0.6, d1));
    return mix3([28, 70, 22], [96, 160, 44], fbm(u * 6, v * 6, 6, 3)).map((c) => c * k);
  })));
  return { map: clone(base, rx, ry) };
}
export function planks(rx = 1, ry = 1) {
  const base = memo('planks', () => tex(paint(128, (u, v) => {
    const row = Math.floor(u * 6), fu = u * 6 - row;
    const g = fbm2(u * 6 + row * 3.1, v * 12, 64, 12, 3);
    const edge = smooth(0.0, 0.08, Math.min(fu, 1 - fu));
    return mix3([46, 28, 16], [118, 80, 46], g * (0.75 + 0.3 * hash(row, 2))).map((c) => c * (0.5 + 0.5 * edge));
  })));
  return { map: clone(base, rx, ry) };
}
export function shingles(tint, rx = 1, ry = 1) {
  const base = memo('shingle' + tint, () => {
    const col = new THREE.Color(tint);
    const rgb = [col.r, col.g, col.b].map((k) => Math.pow(k, 1 / 2.2) * 255);
    return tex(paint(256, (u, v) => {
      const row = Math.floor(v * 10), off = row % 2 ? 0.5 : 0, cu = u * 6 + off, col = Math.floor(cu);
      const fv = v * 10 - row, fu = cu - col;
      const e = smooth(0.0, 0.1, Math.min(fu, 1 - fu)) * smooth(0.0, 0.25, 1 - fv);
      const k = (0.6 + 0.4 * hash(wrap(col, 6), row, 5)) * (0.75 + 0.35 * fbm(u * 16, v * 16, 16, 3)) * (0.45 + 0.55 * e) * (0.75 + 0.25 * fv);
      return rgb.map((c) => c * k);
    }));
  });
  return { map: clone(base, rx, ry) };
}
export function thatch(rx = 1, ry = 1) {
  const base = memo('thatch', () => tex(paint(128, (u, v) => {
    const s = fbm2(u * 40, v * 3, 40, 3, 3), row = (v * 6) % 1;
    return mix3([92, 70, 34], [196, 160, 92], s).map((c) => c * (0.6 + 0.4 * smooth(0, 0.3, 1 - row)));
  })));
  return { map: clone(base, rx, ry) };
}

// ---------- moon and galaxy (sprites) ----------
export function moonTexture() {
  return memo('moon', () => tex(paint(256, (u, v) => {
    const x = u * 2 - 1, y = v * 2 - 1, r = Math.hypot(x, y);
    const a = 1 - smooth(0.94, 1.0, r);
    const n = fbm(u * 5, v * 5, 5, 5), craters = smooth(0.55, 0.7, fbm(u * 9 + 3, v * 9, 9, 3));
    const limb = 0.75 + 0.25 * Math.sqrt(Math.max(0, 1 - r * r));
    const k = (0.78 + 0.22 * n - 0.22 * craters) * limb;
    return [228 * k, 236 * k, 255 * k, 255 * a];
  })));
}

export function galaxyTexture() {
  return memo('galaxy', () => tex(paint(256, (u, v) => {
    const x = u * 2 - 1, y = (v * 2 - 1) * 1.6, r = Math.hypot(x, y), ang = Math.atan2(y, x);
    const arms = Math.pow(0.5 + 0.5 * Math.cos(2 * (ang - Math.log(r + 0.02) * 2.4)), 3);
    const dust = fbm(u * 12, v * 12, 12, 4);
    const b = Math.min(1, arms * Math.exp(-r * 2.6) * (0.6 + 0.8 * dust) * 1.6 + Math.exp(-r * 14) * 1.2);
    const c = mix3([110, 60, 230], [255, 150, 230], Math.exp(-r * 4));
    return [c[0], c[1], c[2], 255 * Math.min(1, b * 1.5) * (1 - smooth(0.85, 1, r))];
  })));
}

// ---------- the sky: swirling painted clouds and stars, baked once on the GPU ----------
const SKY_FRAG = `
varying vec2 vUv;
uniform float seed;
uniform vec3 moonDir, galaxyDir;
float h31(vec3 p) { p = fract(p * vec3(0.1031, 0.1137, 0.1311) + seed); p += dot(p, p.yzx + 19.19); return fract((p.x + p.y) * p.z); }
float n3(vec3 x) {
  vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(h31(i), h31(i + vec3(1, 0, 0)), f.x), mix(h31(i + vec3(0, 1, 0)), h31(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(h31(i + vec3(0, 0, 1)), h31(i + vec3(1, 0, 1)), f.x), mix(h31(i + vec3(0, 1, 1)), h31(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
float fbm(vec3 p) { float v = 0.0, a = 0.5; for (int i = 0; i < 6; i++) { v += a * n3(p); p = p * 2.03 + vec3(1.7, 9.2, 3.1); a *= 0.5; } return v; }
void main() {
  float lon = vUv.x * 6.2831853, lat = (vUv.y - 0.5) * 3.14159265;
  vec3 d = vec3(cos(lat) * cos(lon), sin(lat), cos(lat) * sin(lon));
  vec3 w = vec3(-d.x, d.y, d.z);                       // the direction in the scene (SphereGeometry's UVs)
  float moon = max(dot(w, moonDir), 0.0), gal = max(dot(w, galaxyDir), 0.0);
  vec3 p = d * 1.8;
  vec3 q = vec3(fbm(p), fbm(p + vec3(5.2, 1.3, 2.8)), fbm(p + vec3(9.1, 3.7, 6.4)));
  vec3 r = vec3(fbm(p + q * 2.5 + vec3(1.7, 9.2, 0.3)), fbm(p + q * 2.5 + vec3(8.3, 2.8, 4.1)), 0.0);
  float v = fbm(p * 1.4 + r * 3.2);
  float vs = fbm(p * 1.4 + r * 3.2 + (moonDir - w) * 0.16);   // a step toward the moon: lit cloud edges
  // a near-black night, deep indigo where the clouds thin
  vec3 col = mix(vec3(0.01, 0.012, 0.04), vec3(0.05, 0.065, 0.19), smoothstep(0.2, 0.55, v));
  // heavy storm clouds: dark masses, their rims silvered by the moon and bruised violet in the folds
  float cloud = smoothstep(0.45, 0.7, v);
  float edge = clamp((v - vs) * 14.0, 0.0, 1.0) * cloud;
  float lightNear = 0.45 + 0.9 * pow(moon, 6.0);
  col = mix(col, mix(vec3(0.015, 0.016, 0.035), vec3(0.09, 0.1, 0.17), smoothstep(0.6, 0.85, v) * lightNear), cloud * 0.92);
  col += vec3(0.5, 0.58, 0.85) * edge * lightNear;
  float fold = smoothstep(0.5, 0.75, fbm(p * 0.8 + vec3(3.0, 1.0, 7.0)));
  col = mix(col, vec3(0.2, 0.06, 0.3), fold * 0.45 * (1.0 - cloud * 0.5));
  // the moon's cold glow through the cloud, a violet glow round the galaxy
  col += vec3(0.25, 0.32, 0.55) * pow(moon, 24.0) * (1.0 - 0.6 * cloud) + vec3(0.1, 0.13, 0.25) * pow(moon, 5.0);
  col += vec3(0.14, 0.05, 0.24) * pow(gal, 16.0) * (1.0 - 0.6 * cloud);
  // darker overhead; a violet-blue haze at the horizon to meet the rendered mist
  col *= mix(1.0, 0.45, smoothstep(0.15, 1.2, lat));
  col = mix(col, vec3(0.13, 0.13, 0.3), smoothstep(0.32, 0.0, lat) * 0.85);
  col = mix(col, vec3(0.06, 0.07, 0.17), smoothstep(0.02, -0.25, lat));
  // sparse, faint stars in the gaps
  vec3 sp = d * 240.0, cell = floor(sp), f = fract(sp) - 0.5;
  float sr = h31(cell + 7.0);
  float star = step(0.988, sr) * smoothstep(0.16, 0.0, length(f)) * (1.0 - smoothstep(0.3, 0.5, v)) * smoothstep(0.05, 0.3, lat);
  col += vec3(0.75, 0.8, 1.0) * star * (0.3 + 0.6 * h31(cell + 3.0));
  gl_FragColor = vec4(pow(col, vec3(2.2)), 1.0);   // intended display colours → linear
}`;

export function skyTexture(renderer, low = false, moonDir = new THREE.Vector3(0, 0, -1), galaxyDir = new THREE.Vector3(0, 0, 1)) {
  const [w, h] = low ? [1024, 512] : [2048, 1024];
  // RepeatWrapping across: the TV makes the clouds flow, across the seam too
  const rt = new THREE.WebGLRenderTarget(w, h, { generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, wrapS: THREE.RepeatWrapping });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
    uniforms: { seed: { value: 0.37 }, moonDir: { value: moonDir }, galaxyDir: { value: galaxyDir } },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: SKY_FRAG,
    depthTest: false, depthWrite: false,
  }));
  const scene = new THREE.Scene();
  scene.add(quad);
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const prev = renderer.getRenderTarget();
  renderer.setRenderTarget(rt);
  renderer.render(scene, cam);
  renderer.setRenderTarget(prev);
  quad.geometry.dispose(); quad.material.dispose();
  return rt.texture;
}
