// controls.js — walk / fly camera. Keyboard + mouse drag on desktop, thumb joystick + drag-look on touch.
// Movement runs in the fixed-step simulation; the camera is interpolated between steps for smooth frames.
import * as THREE from 'three';

export const CONFIG = {
  walk: 4.5, run: 10, fly: 16, flyRun: 48, eye: 1.7,
  accel: 9, look: 0.0032, touchLook: 0.0058, pitchLimit: 1.45, joyRadius: 56,
};

let ctxRef, yaw = 0, pitch = 0, fly = false;
const pos = new THREE.Vector3(), prev = new THREE.Vector3(), vel = new THREE.Vector3(), want = new THREE.Vector3();
const keys = new Set();
const joy = { id: null, x: 0, y: 0, ox: 0, oy: 0, el: null, knob: null };
const look = { id: null, x: 0, y: 0 };

function groundY(x, z) {
  const T = ctxRef.terrain;
  let g = Math.max(T.sample(x, z), T.water - 1.1);          // wade, then swim at the surface
  if (ctxRef.layout && ctxRef.layout.onAsphalt(x, z)) g = Math.max(g, 0.03);
  for (const w of ctxRef.walkables || []) if (x > w.x0 && x < w.x1 && z > w.z0 && z < w.z1) g = Math.max(g, w.top);
  return g;
}

export function toggleFly(on = !fly) {
  fly = on;
  ctxRef.events.dispatchEvent(new CustomEvent('fly', { detail: fly }));
  ctxRef.events.dispatchEvent(new CustomEvent('toast', { detail: fly ? 'Fly mode · Space up, C down' : 'Walk mode' }));
}

function setJoy(dx, dy) {
  const R = CONFIG.joyRadius, len = Math.hypot(dx, dy), k = len > R ? R / len : 1;
  joy.x = (dx * k) / R; joy.y = (dy * k) / R;
  if (joy.knob) joy.knob.style.transform = `translate(${dx * k}px, ${dy * k}px)`;
}

export function init(ctx) {
  ctxRef = ctx;
  const s = ctx.spawn || { x: 0, z: 10, yaw: 0, pitch: 0 };
  pos.set(s.x, groundY(s.x, s.z) + CONFIG.eye, s.z); prev.copy(pos);
  yaw = s.yaw; pitch = s.pitch;
  const canvas = ctx.renderer.domElement;
  joy.el = document.getElementById('joy'); joy.knob = joy.el && joy.el.firstElementChild;

  window.addEventListener('keydown', (e) => {
    if (e.target && /INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return;
    keys.add(e.code);
    if (e.code === 'KeyF' && !e.repeat) toggleFly();
    if (e.code === 'Space' || e.code.startsWith('Arrow')) e.preventDefault();
  });
  window.addEventListener('keyup', (e) => keys.delete(e.code));
  window.addEventListener('blur', () => keys.clear());

  canvas.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'touch' && joy.id === null && e.clientX < window.innerWidth * 0.45 && e.clientY > window.innerHeight * 0.3) {
      joy.id = e.pointerId; joy.ox = e.clientX; joy.oy = e.clientY;
      if (joy.el) { joy.el.style.left = `${e.clientX}px`; joy.el.style.top = `${e.clientY}px`; joy.el.classList.add('on'); }
      setJoy(0, 0);
    } else if (look.id === null) { look.id = e.pointerId; look.x = e.clientX; look.y = e.clientY; }
    try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    ctx.events.dispatchEvent(new Event('interact'));
  });
  canvas.addEventListener('pointermove', (e) => {
    if (e.pointerId === joy.id) setJoy(e.clientX - joy.ox, e.clientY - joy.oy);
    else if (e.pointerId === look.id) {
      const k = e.pointerType === 'touch' ? CONFIG.touchLook : CONFIG.look;
      yaw -= (e.clientX - look.x) * k; pitch -= (e.clientY - look.y) * k;
      pitch = Math.max(-CONFIG.pitchLimit, Math.min(CONFIG.pitchLimit, pitch));
      look.x = e.clientX; look.y = e.clientY;
    }
  });
  const release = (e) => {
    if (e.pointerId === joy.id) { joy.id = null; setJoy(0, 0); joy.el && joy.el.classList.remove('on'); }
    if (e.pointerId === look.id) look.id = null;
  };
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);
  ctx.controls = {
    toggleFly, get fly() { return fly; },
    teleport({ x = pos.x, z = pos.z, y = null, yaw: yw = yaw, pitch: pt = pitch, fly: f = fly } = {}) {
      fly = f; yaw = yw; pitch = pt; vel.set(0, 0, 0);
      pos.set(x, y ?? groundY(x, z) + CONFIG.eye, z); prev.copy(pos);
    },
  };
}

export function fixedUpdate(step) {
  const fwdIn = (keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0) - (keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0) - joy.y;
  const rightIn = (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0) - (keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0) + joy.x;
  const upIn = fly ? (keys.has('Space') ? 1 : 0) - (keys.has('KeyC') || keys.has('ControlLeft') ? 1 : 0) : 0;
  const running = keys.has('ShiftLeft') || keys.has('ShiftRight') || Math.hypot(joy.x, joy.y) > 0.95;
  const speed = fly ? (running ? CONFIG.flyRun : CONFIG.fly) : (running ? CONFIG.run : CONFIG.walk);
  const sy = Math.sin(yaw), cy = Math.cos(yaw);
  if (fly) {
    const cp = Math.cos(pitch), sp = Math.sin(pitch);
    want.set(-sy * cp * fwdIn + cy * rightIn, sp * fwdIn + upIn, -cy * cp * fwdIn - sy * rightIn);
  } else want.set(-sy * fwdIn + cy * rightIn, 0, -cy * fwdIn - sy * rightIn);
  if (want.lengthSq() > 1) want.normalize();
  want.multiplyScalar(speed);
  vel.lerp(want, 1 - Math.exp(-CONFIG.accel * step));
  prev.copy(pos);
  pos.addScaledVector(vel, step);
  const lim = (ctxRef.terrain.walkHalf || ctxRef.terrain.half) - 4;
  pos.x = Math.max(-lim, Math.min(lim, pos.x)); pos.z = Math.max(-lim, Math.min(lim, pos.z));
  const g = groundY(pos.x, pos.z);
  if (fly) pos.y = Math.max(pos.y, g + 0.8);
  else pos.y = THREE.MathUtils.damp(pos.y, g + CONFIG.eye, 16, step);
}

export function update(dt, alpha) {
  const cam = ctxRef.camera;
  cam.position.lerpVectors(prev, pos, alpha);
  cam.rotation.set(pitch, yaw, 0, 'YXZ');
  cam.updateMatrixWorld();
}
