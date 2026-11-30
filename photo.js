// photo.js — the photo-match harness. #photo puts the camera exactly where the reference photo was taken,
// locks resolution and quality, and exposes hooks for headless checks: window.__modelReady, window.__REPORT,
// window.__mask() (car-only silhouette) and window.__fitCar() (fits car pose + lens to the photo's car mask).
import * as THREE from 'three';

export const CONFIG = { version: 'kiln-road 1.0', settleFrames: /settle=(\d+)/.test(location.hash) ? +RegExp.$1 : 90, fitRes: [418, 235], maskUrl: './ref/car_mask.png' };

let ctxRef, frames = 0, readyFlag = false;

export function applyRefCamera(ctx) {
  const R = ctx.layout.CONFIG.ref, cam = ctx.camera;
  cam.fov = R.fovV; cam.position.set(R.camX, R.camY, R.camZ);
  cam.rotation.set(THREE.MathUtils.degToRad(R.pitchDeg), THREE.MathUtils.degToRad(R.yawDeg), 0, 'YXZ');
  // #off=x,y,z,yaw moves the camera away from the photo's spot (checks what holds up off-axis)
  const m = /off=(-?[\d.]+),(-?[\d.]+),(-?[\d.]+),(-?[\d.]+)/.exec(location.hash);
  if (m) { cam.position.x += +m[1]; cam.position.y += +m[2]; cam.position.z += +m[3]; cam.rotation.y += THREE.MathUtils.degToRad(+m[4]); }
  cam.updateProjectionMatrix(); cam.updateMatrixWorld();
}

function hideAllBut(ctx, keep) {
  const saved = [];
  for (const o of ctx.scene.children) { if (o !== keep) { saved.push([o, o.visible]); o.visible = false; } }
  return () => saved.forEach(([o, v]) => { o.visible = v; });
}

// car-only white silhouette, rendered straight to the canvas (call __mask(false) to go back)
function mask(on) {
  const ctx = ctxRef, r = ctx.renderer;
  if (on) {
    r.setAnimationLoop(null);
    const restore = hideAllBut(ctx, ctx.car.root);
    const bg = ctx.scene.background; ctx.scene.background = new THREE.Color(0, 0, 0);
    ctx.scene.overrideMaterial = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide });
    r.setRenderTarget(null); r.setClearColor(0x000000, 1); r.clear(); r.render(ctx.scene, ctx.camera);
    mask.restore = () => { restore(); ctx.scene.background = bg; ctx.scene.overrideMaterial = null; };
  } else if (mask.restore) { mask.restore(); mask.restore = null; r.setAnimationLoop(ctx.loop); }
  return true;
}

async function loadMask(w, h) {
  const img = new Image(); img.src = CONFIG.maskUrl; await img.decode();
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d'); g.drawImage(img, 0, 0, w, h);
  const d = g.getImageData(0, 0, w, h).data, m = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) m[i] = d[i * 4] > 127 ? 1 : 0;
  return m;
}

// Nelder–Mead over car x, z, yaw and lens (fov, camera height, pitch); score = silhouette IoU at fitRes
async function fitCar(opts = {}) {
  const ctx = ctxRef, r = ctx.renderer, [w, h] = CONFIG.fitRes, L = ctx.layout.CONFIG;
  const ref = await loadMask(w, h);
  const rt = new THREE.WebGLRenderTarget(w, h, { samples: 0 });
  const buf = new Uint8Array(w * h * 4);
  r.setAnimationLoop(null);
  const restore = hideAllBut(ctx, ctx.car.root);
  const bg = ctx.scene.background; ctx.scene.background = new THREE.Color(0, 0, 0);
  ctx.scene.overrideMaterial = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide });
  if (opts.hideWing !== false) ctx.car.setWing(false);
  const cam = new THREE.PerspectiveCamera(L.ref.fovV, L.ref.width / L.ref.height, 0.2, 500);
  const keys = opts.keys || ['x', 'z', 'yaw', 'fov', 'camY', 'pitch'];
  const base = { x: L.car.x, z: L.car.z, yaw: L.car.yawDeg, fov: L.ref.fovV, camY: L.ref.camY, pitch: L.ref.pitchDeg };
  const stepSize = { x: 0.3, z: 0.6, yaw: 3, fov: 1.2, camY: 0.25, pitch: 0.4 };
  const evalP = (v) => {
    const p = { ...base }; keys.forEach((k, i) => { p[k] = v[i]; });
    ctx.car.root.position.set(p.x, ctx.car.root.position.y, p.z); ctx.car.root.rotation.y = THREE.MathUtils.degToRad(p.yaw); ctx.car.root.updateMatrixWorld(true);
    cam.fov = p.fov; cam.position.set(L.ref.camX, p.camY, L.ref.camZ); cam.rotation.set(THREE.MathUtils.degToRad(p.pitch), THREE.MathUtils.degToRad(L.ref.yawDeg), 0, 'YXZ');
    cam.updateProjectionMatrix(); cam.updateMatrixWorld();
    r.setRenderTarget(rt); r.setClearColor(0x000000, 1); r.clear(); r.render(ctx.scene, cam);
    r.readRenderTargetPixels(rt, 0, 0, w, h, buf);
    let inter = 0, uni = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const a = buf[((h - 1 - y) * w + x) * 4] > 127 ? 1 : 0, b = ref[y * w + x];
      inter += a & b; uni += a | b;
    }
    return { iou: inter / Math.max(1, uni), p };
  };
  // simplex
  const n = keys.length; let S = [keys.map((k) => base[k])];
  for (let i = 0; i < n; i++) { const v = S[0].slice(); v[i] += stepSize[keys[i]]; S.push(v); }
  let F = S.map((v) => -evalP(v).iou), evals = n + 1;
  const maxEval = opts.maxEval || 160;
  while (evals < maxEval) {
    const ord = F.map((f, i) => i).sort((a, b) => F[a] - F[b]); S = ord.map((i) => S[i]); F = ord.map((i) => F[i]);
    const c = S[0].map((_, j) => S.slice(0, n).reduce((s, v) => s + v[j], 0) / n);
    const xr = c.map((cj, j) => cj + (cj - S[n][j])); const fr = -evalP(xr).iou; evals++;
    if (fr < F[0]) { const xe = c.map((cj, j) => cj + 2 * (cj - S[n][j])); const fe = -evalP(xe).iou; evals++; if (fe < fr) { S[n] = xe; F[n] = fe; } else { S[n] = xr; F[n] = fr; } }
    else if (fr < F[n - 1]) { S[n] = xr; F[n] = fr; }
    else {
      const xc = c.map((cj, j) => cj + 0.5 * (S[n][j] - cj)); const fc = -evalP(xc).iou; evals++;
      if (fc < F[n]) { S[n] = xc; F[n] = fc; }
      else { for (let i = 1; i <= n; i++) { S[i] = S[i].map((v, j) => S[0][j] + 0.5 * (v - S[0][j])); F[i] = -evalP(S[i]).iou; evals++; } }
    }
  }
  const bi = F.indexOf(Math.min(...F)), best = evalP(S[bi]);
  restore(); ctx.scene.background = bg; ctx.scene.overrideMaterial = null; ctx.car.setWing(true);
  r.setRenderTarget(null); rt.dispose(); r.setAnimationLoop(ctx.loop);
  return { iou: +best.iou.toFixed(4), params: Object.fromEntries(Object.entries(best.p).map(([k, v]) => [k, +v.toFixed(3)])), evals, start: base };
}

export function report() {
  const ctx = ctxRef, r = ctx.renderer;
  return {
    version: CONFIG.version, built: ctx.builtAt, tier: ctx.tierName, texSize: ctx.q.texSize, msaa: ctx.q.msaa,
    frame: { calls: ctx.stats.calls, tris: ctx.stats.tris, renderW: ctx.stats.renderW, renderH: ctx.stats.renderH },
    terrainTris: ctx.stats.terrainTris, props: ctx.stats.props, textureMB: Math.round(ctx.textureMB ? ctx.textureMB() : 0),
    camera: ctx.layout.CONFIG.ref, carSlot: ctx.layout.CONFIG.car,
    car: ctx.car && !ctx.car.missing ? { meshes: ctx.car.meshes, tris: ctx.car.tris, size: ctx.car.size, wing: !!ctx.car.wing, credit: ctx.car.credit } : null,
    sun: { dir: ctx.sun.dir.toArray().map((v) => +v.toFixed(3)), intensity: ctx.sun.intensity },
    assumed: ctx.assumed,
    programs: r.info.programs ? r.info.programs.length : null,
  };
}

export function init(ctx) {
  ctxRef = ctx;
  window.__mask = mask; window.__fitCar = fitCar; window.__report = report;
  window.__setWing = (on) => { if (ctx.car && ctx.car.setWing) ctx.car.setWing(on); return true; };
  window.__THREE = THREE;   // for scripted checks (paint fit)
}
export function update() {
  if (!ctxRef.photo || readyFlag) return;
  if (++frames >= CONFIG.settleFrames) { readyFlag = true; window.__REPORT = report(); window.__modelReady = true; }
}
