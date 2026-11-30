// layout.js — the overlook scene, laid out from the reference photo.
// Ground truth lives in image space (pixels of the 1672×941 reference). The reference camera turns those
// pixels into ground positions, so road, apron and car agree with the photo from that viewpoint and stay
// a real, walkable 3D place from anywhere else.
import * as THREE from 'three';

// Values measured from the photo or fitted to the car silhouette (see PROJECT.md "Match")
export const CONFIG = {
  ref: { width: 1672, height: 941, fovV: 21.428, camY: 1.542, pitchDeg: -3.229, yawDeg: 0, camX: 0, camZ: 0 },   // fitted to the car silhouette (IoU 0.946 at 418×235)
  car: { x: 0.254, z: -11.712, yawDeg: -25.507 },
  // road left edge line (white) as photo pixels, near -> far
  roadLeftEdgePx: [[1636, 720], [1585, 680], [1525, 640], [1470, 600], [1418, 560], [1370, 520], [1334, 480], [1302, 440], [1300, 370]],
  // apron (overlook lay-by) back edge, photo pixels, left -> behind the car
  apronBackPx: [[0, 690], [150, 678], [290, 659], [480, 645], [1200, 530]],
};
// Values picked by Claude (no measurement available)
export const ASSUMED = {
  laneHalf: 2.4,          // centre to white-line centre, m (photo gives 2.2–2.4)
  asphaltHalf: 2.75,      // centre to asphalt edge, m
  roadFarExtension: [[22, -130], [28, -180], [40, -228], [60, -260], [90, -278], [130, -285]],
  roadBehind: [[4.7, 0], [5.6, 10], [9, 25], [16, 45], [26, 70]],
  apronOuter: [[-16, 4], [-16, -8.5]],
  hill: { rise: 7, scale: 16, slope: 0.11, max: 60 },
  shoulder: { x: 108.7, z: -335.7, radius: 153.6, height: 11.5, ramp: 6 },   // hill beyond the far bend: centre (m), radius, height, rise from the road edge (tools/hillfit.py, skyline within 4 px)
  ledge: { height: 2.5, width: 8, z0: -70, z1: -85, z2: -140, z3: -160 },   // low rock cut at the road's right edge beyond the first curve, as in the photo; gone 8 m up the slope so the ridge line stays put
  verge: { lin: 0.05, quad: 0.0035, floor: -150 },
  ranges: { base: -205, amp: 267, freq: 0.00018 },
  seed: 20261122,
};

// ---------- seeded noise (one generator for everything: same frame on every reload) ----------
function lcg(seed) { let s = seed >>> 0; return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296); }
export const rand = lcg(ASSUMED.seed);
const perm = new Uint8Array(512);
{ const r = lcg(ASSUMED.seed ^ 0x9e3779b9); const p = [...Array(256).keys()]; for (let i = 255; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [p[i], p[j]] = [p[j], p[i]]; } for (let i = 0; i < 512; i++) perm[i] = p[i & 255]; }
const fade = (t) => t * t * t * (t * (t * 6 - 15) + 10);
const grad = (h, x, y) => { switch (h & 7) { case 0: return x + y; case 1: return -x + y; case 2: return x - y; case 3: return -x - y; case 4: return x; case 5: return -x; case 6: return y; default: return -y; } };
export function noise2(x, y) {
  const X = Math.floor(x) & 255, Y = Math.floor(y) & 255; x -= Math.floor(x); y -= Math.floor(y);
  const u = fade(x), v = fade(y), a = perm[X] + Y, b = perm[X + 1] + Y;
  const l1 = grad(perm[a], x, y) + u * (grad(perm[b], x - 1, y) - grad(perm[a], x, y));
  const l2 = grad(perm[a + 1], x, y - 1) + u * (grad(perm[b + 1], x - 1, y - 1) - grad(perm[a + 1], x, y - 1));
  return (l1 + v * (l2 - l1)) * 0.7;
}
export function fbm2(x, y, oct) { let s = 0, a = 0.5, f = 1; for (let i = 0; i < oct; i++) { s += a * noise2(x * f, y * f); f *= 2.03; a *= 0.5; } return s; }
export function ridged2(x, y, oct) { let s = 0, a = 0.5, f = 1, w = 0; for (let i = 0; i < oct; i++) { const n = 1 - Math.abs(noise2(x * f, y * f) * 1.4); s += a * n * n; w += a; f *= 2.07; a *= 0.5; } return s / w; }
export const smooth = (e0, e1, x) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };

// ---------- reference camera ----------
export function refCamera(aspect = CONFIG.ref.width / CONFIG.ref.height) {
  const R = CONFIG.ref;
  const cam = new THREE.PerspectiveCamera(R.fovV, aspect, 0.2, 40000);
  cam.position.set(R.camX, R.camY, R.camZ);
  cam.rotation.set(THREE.MathUtils.degToRad(R.pitchDeg), THREE.MathUtils.degToRad(R.yawDeg), 0, 'YXZ');
  cam.updateMatrixWorld(); cam.updateProjectionMatrix();
  return cam;
}
// photo pixel -> point on the ground plane y = 0
export function pxToGround(u, v, cam) {
  const R = CONFIG.ref;
  const ndc = new THREE.Vector3((u / R.width) * 2 - 1, -((v / R.height) * 2 - 1), 0.5).unproject(cam);
  const dir = ndc.sub(cam.position).normalize();
  const t = -cam.position.y / dir.y;
  return [cam.position.x + dir.x * t, cam.position.z + dir.z * t];
}
// photo pixel -> world direction (for sky anchors)
export function pxToDir(u, v, cam) {
  const R = CONFIG.ref;
  return new THREE.Vector3((u / R.width) * 2 - 1, -((v / R.height) * 2 - 1), 0.5).unproject(cam).sub(cam.position).normalize();
}

// ---------- road and apron from the photo ----------
const L = { center: null, left: null, cum: null, grid: null, apron: null };
function buildRoad() {
  const cam = refCamera();
  const edge = CONFIG.roadLeftEdgePx.map(([u, v]) => pxToGround(u, v, cam));     // near -> far
  // centre = left edge pushed half a lane to the road's right
  const mid = edge.map((p, i) => {
    const a = edge[Math.max(0, i - 1)], b = edge[Math.min(edge.length - 1, i + 1)];
    let dx = b[0] - a[0], dz = b[1] - a[1]; const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l;
    return [p[0] - dz * ASSUMED.laneHalf, p[1] + dx * ASSUMED.laneHalf];
  });
  const ctrl = [...ASSUMED.roadBehind.slice().reverse(), ...mid, ...ASSUMED.roadFarExtension];
  const curve = new THREE.CatmullRomCurve3(ctrl.map(([x, z]) => new THREE.Vector3(x, 0, z)), false, 'centripetal');
  const n = Math.ceil(curve.getLength() / 0.5);
  const pts = curve.getSpacedPoints(n);
  L.center = pts.map((p) => [p.x, p.z]);
  L.cum = [0]; for (let i = 1; i < pts.length; i++) L.cum.push(L.cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z));
  // segment grid for fast distance queries (20 m cells)
  const g = new Map(), C = 20, key = (i, j) => i * 100003 + j;
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, az] = L.center[i], [bx, bz] = L.center[i + 1];
    for (let gi = Math.floor(Math.min(ax, bx) / C) - 1; gi <= Math.floor(Math.max(ax, bx) / C) + 1; gi++)
      for (let gj = Math.floor(Math.min(az, bz) / C) - 1; gj <= Math.floor(Math.max(az, bz) / C) + 1; gj++) {
        const k = key(gi, gj); if (!g.has(k)) g.set(k, []); g.get(k).push(i);
      }
  }
  L.grid = { g, C, key };
  // apron polygon: outer corners, back edge from the photo, then the road's left asphalt edge back to the start
  const back = CONFIG.apronBackPx.map(([u, v]) => pxToGround(u, v, cam));
  const join = roadPointAt(back[back.length - 1], -ASSUMED.asphaltHalf, 2.5);
  const poly = [...ASSUMED.apronOuter, ...back, join.p];
  for (let s = join.s; s > L.cum[0] + 2 && L.center[0]; s -= 1.5) {
    const q = roadFrame(s); if (q.p[1] > 4.5) break;
    poly.push([q.p[0] - q.r[0] * ASSUMED.asphaltHalf, q.p[1] - q.r[1] * ASSUMED.asphaltHalf]);
  }
  poly.push([poly[poly.length - 1][0], 4]);
  L.apron = poly;
}
// frame of the road at arc length s: position, tangent, right vector
export function roadFrame(s) {
  const c = L.cum; let i = 0, j = c.length - 1;
  s = Math.max(0, Math.min(c[j], s));
  while (j - i > 1) { const m = (i + j) >> 1; if (c[m] < s) i = m; else j = m; }
  const t = (s - c[i]) / Math.max(1e-6, c[j] - c[i]);
  const a = L.center[i], b = L.center[j];
  let dx = b[0] - a[0], dz = b[1] - a[1]; const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l;
  return { p: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], t: [dx, dz], r: [-dz, dx], s };
}
function roadPointAt(p, lateral, search) {
  const q = roadQuery(p[0], p[1]);
  const f = roadFrame(q.s);
  return { p: [f.p[0] + f.r[0] * lateral, f.p[1] + f.r[1] * lateral], s: q.s };
}
// signed distance to the centreline (+ = left of travel, the valley side) and arc length
export function roadQuery(x, z) {
  const { g, C, key } = L.grid; const gi = Math.floor(x / C), gj = Math.floor(z / C);
  let best = 1e9, bs = 0, side = 1;
  const cand = g.get(key(gi, gj));
  const list = cand || null;
  const test = (i) => {
    const [ax, az] = L.center[i], [bx, bz] = L.center[i + 1];
    const vx = bx - ax, vz = bz - az, wx = x - ax, wz = z - az, l2 = vx * vx + vz * vz || 1;
    const t = Math.max(0, Math.min(1, (wx * vx + wz * vz) / l2));
    const dx = wx - vx * t, dz = wz - vz * t, d = Math.hypot(dx, dz);
    if (d < best) { best = d; bs = L.cum[i] + t * Math.sqrt(l2); side = (vx * wz - vz * wx) > 0 ? -1 : 1; }
  };
  if (list) list.forEach(test); else for (let i = 0; i < L.center.length - 1; i += 8) test(i);
  return { d: best * side, s: bs };
}
function apronSDF(x, z) {
  const P = L.apron; let inside = false, d = 1e9;
  for (let i = 0, j = P.length - 1; i < P.length; j = i++) {
    const [xi, zi] = P[i], [xj, zj] = P[j];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
    const vx = xj - xi, vz = zj - zi, wx = x - xi, wz = z - zi, l2 = vx * vx + vz * vz || 1;
    const t = Math.max(0, Math.min(1, (wx * vx + wz * vz) / l2));
    d = Math.min(d, Math.hypot(wx - vx * t, wz - vz * t));
  }
  return inside ? -d : d;
}

// ---------- the height function: everything that touches the ground reads this ----------
function farTerrain(x, z, r) {
  const valley = -190 + ridged2(x * 0.0011 + 3.1, z * 0.0011 - 1.7, 5) * 150 + fbm2(x * 0.0004, z * 0.0004, 3) * 40;
  // far ranges: ridge lines a few km apart, crests about level with the eye at 9–21 km (the photo's horizon)
  const ranges = ASSUMED.ranges.base + ASSUMED.ranges.amp * ridged2(x * ASSUMED.ranges.freq + 7.7, z * ASSUMED.ranges.freq - 2.2, 5) + 18 * smooth(9000, 21000, r);
  return valley + (ranges - valley) * smooth(4000, 9000, r);
}
export function heightAt(x, z) {
  const r = Math.hypot(x, z + 10);
  const far = farTerrain(x, z, r);
  if (r > 1400) return far;
  const q = roadQuery(x, z);
  const roadOut = Math.max(0, Math.abs(q.d) - ASSUMED.asphaltHalf);
  const ap = apronSDF(x, z);
  const out = Math.min(roadOut, Math.max(ap, 0));
  let near;
  // the hill shoulder beyond the far bend: a smooth mound the road cuts around
  const S = ASSUMED.shoulder, ds = Math.hypot(x - S.x, z - S.z) / S.radius;
  const fp = ds < 1 ? (1 - ds * ds) * (1 - ds * ds) : 0;
  const sh = fp > 0 ? fp * (S.height + fbm2(x * 0.02, z * 0.02, 3) * S.height * 0.12) * smooth(0.3, S.ramp, out) : 0;
  if (out <= 0) near = 0;
  else if (q.d < 0 && ap > 0) {                                   // right of the road: the hillside
    const H = ASSUMED.hill, E = ASSUMED.ledge, t = Math.max(0, out - 0.6);
    near = Math.min(H.max, H.rise * (1 - Math.exp(-t / H.scale)) + H.slope * t) + fbm2(x * 0.05, z * 0.05, 3) * 1.6 * smooth(2, 18, t);
    const u = Math.min(1, t / E.width), wz = smooth(-E.z0, -E.z1, -z) * (1 - smooth(-E.z2, -E.z3, -z));   // z runs negative away from the camera
    near += E.height * (1 - u * u) * (1 - u * u) * smooth(0, 1.2, t) * wz;
    near = Math.max(near, sh);
  } else {                                                         // valley side: verge, then the drop, unless the shoulder is there
    const V = ASSUMED.verge, t = out;
    near = Math.max(V.floor, -V.lin * t - V.quad * t * t) + fbm2(x * 0.08, z * 0.08, 3) * 0.7 * smooth(3, 25, t);
    near = near * (1 - fp) + sh;
  }
  return near + (far - near) * smooth(600, 1400, r);
}
export function onAsphalt(x, z) {
  const q = roadQuery(x, z);
  return Math.abs(q.d) < ASSUMED.asphaltHalf || apronSDF(x, z) < 0;
}

export function init(ctx) {
  buildRoad();
  const cam = refCamera();
  ctx.layout = { CONFIG, ASSUMED, center: L.center, cum: L.cum, apron: L.apron, roadFrame, roadQuery, heightAt, onAsphalt, refCamera, pxToGround, pxToDir, cam };
}
export function update() {}
