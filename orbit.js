// orbit.js — Kiln Photo: orbit the parked car. Starts at the photo's spot and keeps the car centred: drag to turn,
// wheel or pinch to zoom. Close to the photo's spot the world is the photo itself; farther round, what the photo
// never saw is filled by Kiln's own materials (or by a Gaussian-splat scan, splat.js).
// #orbit=az,el,dist places the camera for scripted checks: azimuth (deg) round the car from the photo's side,
// elevation (deg) and distance (m) from the car's centre.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

export const CONFIG = { minDistance: 3.5, maxDistance: 30, minPolar: 0.2, maxPolar: 1.5, damping: 0.08 };

let ctxRef = null, oc = null;
const target = new THREE.Vector3();

export function init(ctx) {
  ctxRef = ctx;
  const car = ctx.scene.getObjectByName('car');
  new THREE.Box3().setFromObject(car).getCenter(target); target.y -= 0.15;
  oc = new OrbitControls(ctx.camera, ctx.renderer.domElement);
  Object.assign(oc, { enabled: false, enableDamping: true, dampingFactor: CONFIG.damping, enablePan: false,
    minDistance: CONFIG.minDistance, maxDistance: CONFIG.maxDistance, minPolarAngle: CONFIG.minPolar, maxPolarAngle: CONFIG.maxPolar });
  ctx.orbit = { active: false, start, stop, update: () => oc.update(), target, CONFIG };
  if (/orbit/.test(location.hash)) start();
  window.addEventListener('hashchange', () => { if (/orbit/.test(location.hash)) start(); else if (ctx.orbit.active) stop(); });
}

export function start() {
  const cam = ctxRef.camera;
  ctxRef.orbit.active = true; oc.enabled = true; oc.target.copy(target);
  const m = /orbit=(-?[\d.]+),(-?[\d.]+),(-?[\d.]+)/.exec(location.hash);
  if (m) {   // scripted placement relative to the photo's view of the car
    const s = new THREE.Spherical().setFromVector3(cam.position.clone().sub(target));
    s.theta += THREE.MathUtils.degToRad(+m[1]); s.phi = THREE.MathUtils.degToRad(90 - +m[2]); s.radius = +m[3];
    cam.position.copy(target).add(new THREE.Vector3().setFromSpherical(s));
  }
  cam.lookAt(target); oc.update();
  ctxRef.events.dispatchEvent(new Event('orbit'));
}

export function stop() { ctxRef.orbit.active = false; oc.enabled = false; ctxRef.events.dispatchEvent(new Event('orbit')); }
