// props.js — boulders along the hillside, wildflowers and shrubs on the verge, a few trees on the crest.
// All instanced; positions come from the seeded generator so every reload is the same frame.
import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { triplanarMaterial } from './textures.js';
import { rand } from './layout.js';

export const CONFIG = {
  boulderTint: [1.55, 1.5, 1.42],         // the photo's boulders are pale grey-beige
  flowers: { count: 700, purple: [0.11, 0.045, 0.24], yellow: [0.5, 0.38, 0.04] },
};
export const ASSUMED = {
  boulders: { hillside: 70, verge: 5, roadside: 34 },
  asphaltEdge: 2.75,   // roadside: big rocks at the road's right edge beyond the first curve, whose shadows darken the far road in the photo
  shrubs: 160, trees: 9,
};

// granite boulders as they weather: a rounded body with lumps, flat joint faces where slabs split off, a crack or
// two, a flattened base. Vertex colours carry the shading the texture cannot: dark crevices and cracks (cavity),
// a darker foot where soil and moisture sit, lichen-tinted patches on top.
function vnoise(x, y, z) {
  const h = (i, j, k) => { let n = Math.sin(i * 127.1 + j * 311.7 + k * 74.7) * 43758.5453; return n - Math.floor(n); };
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z), xf = x - xi, yf = y - yi, zf = z - zi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf), w = zf * zf * (3 - 2 * zf), L = (a, b, t) => a + (b - a) * t;
  return L(L(L(h(xi, yi, zi), h(xi + 1, yi, zi), u), L(h(xi, yi + 1, zi), h(xi + 1, yi + 1, zi), u), v),
           L(L(h(xi, yi, zi + 1), h(xi + 1, yi, zi + 1), u), L(h(xi, yi + 1, zi + 1), h(xi + 1, yi + 1, zi + 1), u), v), w);
}
const fbm3 = (x, y, z, o) => { let s = 0, a = 0.5, n = 0; for (let i = 0; i < o; i++) { s += a * vnoise(x, y, z); n += a; x = x * 2.03 + 3.1; y = y * 2.03 + 7.7; z = z * 2.03 + 1.3; a *= 0.5; } return s / n; };
function rockGeometry(seed) {
  let g = new THREE.IcosahedronGeometry(1, 10);
  g.deleteAttribute('normal'); g.deleteAttribute('uv'); g = mergeVertices(g);
  const p = g.attributes.position, v = new THREE.Vector3(), n = p.count;
  const R = (k) => { const x = Math.sin(seed * 91.7 + k * 12.9898) * 43758.5453; return x - Math.floor(x); };
  const dir = (k) => new THREE.Vector3(R(k) * 2 - 1, R(k + 1) * 1.6 - 0.3, R(k + 2) * 2 - 1).normalize();
  const joints = [0, 1, 2].map((j) => ({ n: dir(10 + j * 3), d: 0.62 + R(30 + j) * 0.2 }));
  const cracks = [0, 1].map((j) => ({ n: dir(40 + j * 3), c: (R(50 + j) - 0.5) * 0.6 }));
  const crackAO = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    v.fromBufferAttribute(p, i);
    const o = seed * 3.7;
    let r = 1 + (fbm3(v.x * 1.4 + o, v.y * 1.4, v.z * 1.4, 4) - 0.5) * 0.5 + (fbm3(v.x * 5 + o, v.y * 5, v.z * 5, 3) - 0.5) * 0.09;
    v.multiplyScalar(r);
    for (const J of joints) { const t = v.dot(J.n) - J.d; if (t > 0) v.addScaledVector(J.n, -t * 0.9); }   // joint faces
    let ca = 1;
    for (const K of cracks) { const t = v.dot(K.n) - K.c, w = Math.exp(-(t * t) / 0.0012); v.addScaledVector(v.clone().normalize(), -0.045 * w); ca = Math.min(ca, 1 - 0.55 * w); }
    if (v.y < -0.3) v.y = -0.3 + (v.y + 0.3) * 0.3;
    crackAO[i] = ca;
    p.setXYZ(i, v.x * 1.15, v.y * 0.72, v.z);
  }
  g.computeVertexNormals();
  // cavity: how far each vertex sits below the mean of its neighbours (concave = darker)
  const idx = g.index.array, sum = new Float32Array(n * 3), cnt = new Uint16Array(n), a = new THREE.Vector3(), b = new THREE.Vector3();
  for (let t = 0; t < idx.length; t += 3) for (let e = 0; e < 3; e++) { const i = idx[t + e], j = idx[t + (e + 1) % 3]; sum[i * 3] += p.getX(j); sum[i * 3 + 1] += p.getY(j); sum[i * 3 + 2] += p.getZ(j); cnt[i]++; sum[j * 3] += p.getX(i); sum[j * 3 + 1] += p.getY(i); sum[j * 3 + 2] += p.getZ(i); cnt[j]++; }
  const nrm = g.attributes.normal, col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    a.fromBufferAttribute(p, i); b.set(sum[i * 3] / cnt[i], sum[i * 3 + 1] / cnt[i], sum[i * 3 + 2] / cnt[i]);
    const conc = b.sub(a).dot(new THREE.Vector3().fromBufferAttribute(nrm, i));   // > 0: the neighbours stand above this vertex
    const cav = THREE.MathUtils.clamp(1 - conc * 22, 0.5, 1.05);
    const foot = 0.62 + 0.38 * THREE.MathUtils.smoothstep(a.y, -0.22, 0.12);
    const lich = THREE.MathUtils.smoothstep(fbm3(a.x * 3 + seed, a.y * 3, a.z * 3, 3), 0.58, 0.7) * THREE.MathUtils.smoothstep(nrm.getY(i), 0.3, 0.8);
    const k = cav * foot * crackAO[i];
    col[i * 3] = k * (1 + 0.04 * lich); col[i * 3 + 1] = k * (1 + 0.02 * lich); col[i * 3 + 2] = k * (1 - 0.12 * lich);
  }
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  return g;
}
function bushGeometry() {
  const parts = [];
  for (let k = 0; k < 7; k++) {
    const s = new THREE.IcosahedronGeometry(0.5 + rand() * 0.3, 2);
    s.translate((rand() - 0.5) * 0.9, 0.35 + rand() * 0.45, (rand() - 0.5) * 0.9); parts.push(s);
  }
  const g = new THREE.BufferGeometry();
  const pos = [], nor = [];
  for (const s of parts) { const c = s.boundingSphere || (s.computeBoundingSphere(), s.boundingSphere); const p = s.attributes.position; for (let i = 0; i < p.count; i++) { const x = p.getX(i), y = p.getY(i), z = p.getZ(i); pos.push(x, y, z); const nx = x - c.center.x, ny = y - c.center.y, nz = z - c.center.z, l = Math.hypot(nx, ny, nz) || 1; nor.push(nx / l, ny / l, nz / l); } }
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  return g;
}
function flowerGeometry() {
  // a lupine spike: stacked tapering cones, coloured from stem green to blossom
  const g = new THREE.ConeGeometry(0.035, 0.42, 6, 4, true); g.translate(0, 0.42, 0);
  const stem = new THREE.CylinderGeometry(0.006, 0.008, 0.3, 4); stem.translate(0, 0.15, 0);
  const merged = new THREE.BufferGeometry();
  const a = g.index ? g.toNonIndexed() : g, b = stem.index ? stem.toNonIndexed() : stem;
  const pos = [...a.attributes.position.array, ...b.attributes.position.array];
  const col = [];
  for (let i = 0; i < a.attributes.position.count; i++) col.push(1, 1, 1);
  for (let i = 0; i < b.attributes.position.count; i++) col.push(0.25, 0.45, 0.12);
  merged.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  merged.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  merged.computeVertexNormals();
  return merged;
}

function place(ctx, n, test, maxTries = n * 60) {
  const out = []; let tries = 0;
  while (out.length < n && tries++ < maxTries) { const p = test(); if (p) out.push(p); }
  return out;
}

export function init(ctx) {
  const L = ctx.layout, m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), s = new THREE.Vector3(), v = new THREE.Vector3();
  const group = new THREE.Group(); group.name = 'props';
  // boulders: on the hillside, 3–16 m right of the road, between 20 and 110 m along it
  const rockMat = triplanarMaterial(ctx.tex.rock, { tile: 2.6, specOcc: 0.6 });
  rockMat.color = new THREE.Color(...CONFIG.boulderTint); rockMat.vertexColors = true;   // cavity, foot and lichen shading
  const rocks = place(ctx, ASSUMED.boulders.hillside, () => {
    const s0 = 95 + rand() * 120, lat = 3.4 + Math.pow(rand(), 1.6) * 14;
    const f = L.roadFrame(s0 + 0); const x = f.p[0] + f.r[0] * lat, z = f.p[1] + f.r[1] * lat;
    if (L.onAsphalt(x, z)) return null;
    return [x, z, 0.35 + Math.pow(rand(), 2.2) * 1.6];
  });
  rocks.push(...[[-4.2, -15.5, 0.75], [-7.5, -19, 0.55], [-2.6, -21, 0.4], [-11, -24, 0.9], [-5.8, -27, 0.5]]);
  const rockGeos = [2.3, 5.1, 8.7].map(rockGeometry);   // three boulder shapes
  const rims = rockGeos.map((geo) => new THREE.InstancedMesh(geo, rockMat, rocks.length)), used = [0, 0, 0];
  rocks.forEach(([x, z, sz], i) => {
    s.set(sz * (0.8 + rand() * 0.5), sz * (0.55 + rand() * 0.4), sz * (0.8 + rand() * 0.5));
    e.set((rand() - 0.5) * 0.3, rand() * 6.28, (rand() - 0.5) * 0.3); q.setFromEuler(e);
    m4.compose(v.set(x, L.heightAt(x, z) - s.y * 0.25, z), q, s); const k = i % 3; rims[k].setMatrixAt(used[k]++, m4);
  });
  rims.forEach((rim, k) => { rim.count = used[k]; rim.name = k ? 'rocks-' + k : 'rocks'; rim.castShadow = rim.receiveShadow = true; rim.computeBoundingSphere(); group.add(rim); });
  const rockGeo = rockGeos[1];

  // shrubs on the verge and the hill crest, trees on the crest
  const bushMat = new THREE.MeshStandardMaterial({ color: new THREE.Color(0.035, 0.07, 0.02), roughness: 0.95 });
  const shrubs = place(ctx, ASSUMED.shrubs, () => {
    const side = rand() < 0.35;
    let x, z;
    if (side) { x = -9 - rand() * 50; z = -24 - rand() * 70; } else { const f = L.roadFrame(100 + rand() * 170); const lat = 6 + rand() * 46; x = f.p[0] + f.r[0] * lat; z = f.p[1] + f.r[1] * lat; }
    return L.onAsphalt(x, z) ? null : [x, z, 0.35 + rand() * 0.7];
  });
  const sh = new THREE.InstancedMesh(bushGeometry(), bushMat, shrubs.length + ASSUMED.trees);
  shrubs.forEach(([x, z, sz], i) => { e.set(0, rand() * 6.28, 0); q.setFromEuler(e); s.set(sz, sz * (0.8 + rand() * 0.4), sz); m4.compose(v.set(x, L.heightAt(x, z) - 0.1, z), q, s); sh.setMatrixAt(i, m4); });
  for (let k = 0; k < ASSUMED.trees; k++) {
    const f = L.roadFrame(150 + k * 14 + rand() * 6), lat = 34 + rand() * 18, x = f.p[0] + f.r[0] * lat, z = f.p[1] + f.r[1] * lat, sz = 2.2 + rand() * 1.4;
    e.set(0, rand() * 6.28, 0); q.setFromEuler(e); s.set(sz, sz * 1.5, sz); m4.compose(v.set(x, L.heightAt(x, z) - 0.2, z), q, s); sh.setMatrixAt(shrubs.length + k, m4);
  }
  sh.name = 'shrubs'; sh.castShadow = true; sh.receiveShadow = true; sh.computeBoundingSphere(); group.add(sh);

  // wildflowers on the verge beyond the lay-by (lupines, some yellow)
  const fl = CONFIG.flowers;
  const flowerMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, side: THREE.DoubleSide });
  const fim = new THREE.InstancedMesh(flowerGeometry(), flowerMat, fl.count);
  const cPurple = new THREE.Color(...fl.purple), cYellow = new THREE.Color(...fl.yellow), tmp = new THREE.Color();
  let n = 0;
  for (let k = 0; k < fl.count * 20 && n < fl.count; k++) {
    const x = -16 + rand() * 12, z = -10 - rand() * 14;
    if (L.onAsphalt(x, z) || L.onAsphalt(x + 0.8, z - 0.8)) continue;
    const cluster = Math.sin(x * 0.9) * Math.sin(z * 0.7) + Math.sin(x * 0.31 + z * 0.23);
    if (rand() > 0.25 + 0.6 * Math.max(0, cluster)) continue;
    const sz = 0.4 + rand() * 0.4;
    e.set((rand() - 0.5) * 0.25, rand() * 6.28, (rand() - 0.5) * 0.25); q.setFromEuler(e); s.setScalar(sz);
    m4.compose(v.set(x, L.heightAt(x, z), z), q, s); fim.setMatrixAt(n, m4);
    fim.setColorAt(n, tmp.copy(rand() < 0.82 ? cPurple : cYellow).multiplyScalar(0.8 + rand() * 0.4));
    n++;
  }
  fim.name = 'flowers'; fim.count = n; fim.receiveShadow = true; fim.computeBoundingSphere(); group.add(fim);
  // roadside rocks: boulders on the bank just above the road's right edge, 135–235 m along it (z −60 to −160),
  // as in the photo; placed last so the seeded layout of everything above stays as it was
  const side = place(ctx, ASSUMED.boulders.roadside, () => {
    const f = L.roadFrame(135 + rand() * 100), lat = ASSUMED.asphaltEdge + 1.3 + rand() * 1.3;   // set into the face of the rock cut (layout ledge)
    const x = f.p[0] + f.r[0] * lat, z = f.p[1] + f.r[1] * lat;
    return L.onAsphalt(x, z) ? null : [x, z, 0.6 + rand() * 0.6];
  });
  const sim = new THREE.InstancedMesh(rockGeo, rockMat, Math.max(1, side.length));
  side.forEach(([x, z, sz], i) => {
    s.set(sz * (0.8 + rand() * 0.5), sz * (0.6 + rand() * 0.4), sz * (0.8 + rand() * 0.5));
    e.set((rand() - 0.5) * 0.3, rand() * 6.28, (rand() - 0.5) * 0.3); q.setFromEuler(e);
    m4.compose(v.set(x, L.heightAt(x, z) - s.y * 0.3, z), q, s); sim.setMatrixAt(i, m4);
  });
  sim.name = 'rocks-roadside'; sim.count = side.length; sim.castShadow = sim.receiveShadow = true; sim.computeBoundingSphere(); group.add(sim);
  ctx.scene.add(group);
  ctx.stats.props = { boulders: rocks.length, shrubs: shrubs.length, trees: ASSUMED.trees, flowers: n };
}
export function update() {}
