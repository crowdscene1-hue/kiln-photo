// splat.js — Kiln Photo: a Gaussian-splat scan of the scene, rendered with Spark (World Labs' splat renderer for
// three.js) together with Kiln's 3D car. Reads .spz (World Labs Marble), .ply, .splat and .ksplat.
// Frames: 'kiln' = already in Kiln's world coordinates (ref/photo_scan.splat, made by tools/photosplat.py from the
// photo and Kiln's fitted ground); 'marble' = a World Labs Marble export of the photo: OpenCV axes (x right, y down,
// z forward) with the source photo's camera at its origin, so it is turned 180° about x and mounted on the photo's
// camera, then scaled (Marble's scale is not metric: fit it with the Scale control, or #splatscale=).
import * as THREE from 'three';

export const CONFIG = {
  spark: '@sparkjsdev/spark',
  testScan: './ref/photo_scan.splat.b64.txt',   // base64 text: artifact hosting serves text, not raw binary
  marble: { scale: 1, yaw: 0, pitch: 0, roll: 0, lift: 0, push: 0 },   // fit controls, degrees and metres along the photo's view
};

let ctxRef = null, Spark = null, spark = null, holder = null, mesh = null, frame = 'kiln', loading = null;

async function ensureSpark() {
  if (Spark) return;
  Spark = await import(CONFIG.spark);
  spark = new Spark.SparkRenderer({ renderer: ctxRef.renderer });
  spark.name = 'spark';
  ctxRef.scene.add(spark);
  holder = new THREE.Group(); holder.name = 'splat-world'; holder.visible = false;
  ctxRef.scene.add(holder);
}

// src: a URL or a File (from the file picker); kind: 'kiln' | 'marble'
export async function load(src, kind = 'marble') {
  await ensureSpark();
  const job = (async () => {
    let opts;
    if (typeof src !== 'string') opts = { fileBytes: new Uint8Array(await src.arrayBuffer()), fileName: src.name };
    else if (src.endsWith('.b64.txt')) {   // a scan stored as base64 text
      const bin = atob((await (await fetch(src)).text()).trim()), bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const name = src.split('/').pop().replace(/\.b64\.txt$/, '');
      opts = { fileBytes: bytes, fileName: name, fileType: name.split('.').pop() };
    } else opts = { url: src };
    const next = new Spark.SplatMesh(opts);
    await next.initialized;
    if (mesh) { holder.remove(mesh); if (mesh.dispose) mesh.dispose(); }
    mesh = next; frame = kind; holder.add(mesh); place();
    return { splats: mesh.numSplats ?? (mesh.packedSplats && mesh.packedSplats.numSplats) ?? null, name: typeof src === 'string' ? src.split('/').pop().replace(/\.b64\.txt$/, '') : src.name };
  })();
  loading = job;
  try { return await job; } finally { if (loading === job) loading = null; }
}

// mount the scan: Kiln frame as is; Marble frame on the photo's camera, turned from OpenCV to three.js axes
export function place() {
  if (!mesh) return;
  mesh.position.set(0, 0, 0); mesh.quaternion.identity(); mesh.scale.setScalar(1);
  holder.position.set(0, 0, 0); holder.quaternion.identity(); holder.scale.setScalar(1);
  if (frame === 'marble') {
    const M = CONFIG.marble, cam = ctxRef.layout.cam, d = THREE.MathUtils.degToRad;
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(cam.quaternion);
    holder.position.copy(cam.position).addScaledVector(fwd, M.push); holder.position.y += M.lift;
    holder.quaternion.copy(cam.quaternion).multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(d(M.pitch), d(M.yaw), d(M.roll), 'YXZ')));
    mesh.quaternion.setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI);   // OpenCV (y down, z forward) -> three.js (y up, z back)
    holder.scale.setScalar(M.scale);
  }
  holder.updateMatrixWorld(true);
}

export function show(on) { if (holder) holder.visible = on; }
export function init(ctx) {
  ctxRef = ctx;
  const m = /splatscale=([\d.]+)/.exec(location.hash); if (m) CONFIG.marble.scale = +m[1];
  ctx.splat = { load, place, show, CONFIG, get loaded() { return !!mesh; }, get frame() { return frame; }, get busy() { return !!loading; } };
}
