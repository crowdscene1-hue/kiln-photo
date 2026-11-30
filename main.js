// main.js — Kiln Photo: boot sequence and frame loop. Kiln Road's world and car, shown through the photo itself
// (project.js: photo-textured world) or a Gaussian-splat scan of it (splat.js); #world=kiln shows Kiln's own materials.
// Simulation on a fixed 120 Hz step, rendering once per display frame. #photo = reference-photo camera.
import * as render from './render.js';
import * as post from './post.js';
import * as textures from './textures.js';
import * as layout from './layout.js';
import * as sky from './sky.js';
import * as land from './land.js';
import * as road from './road.js';
import * as grass from './grass.js';
import * as props from './props.js';
import * as car from './car.js';
import * as controls from './controls.js';
import * as photo from './photo.js';
import * as farShadow from './farshadow.js';
import * as project from './project.js';
import * as orbit from './orbit.js';
import * as worlds from './worlds.js';
import * as ui from './ui.js';

const STEP = 1 / 120, MAX_STEPS = 12;
const PHOTO = /photo/.test(location.hash);

// the look of this scene (values tuned against the reference photo; see PROJECT.md)
render.CONFIG.near = 0.2; render.CONFIG.far = 40000;
post.CONFIG.exposure = 1.0;
post.CONFIG.bloom.strength = 0.025;
post.CONFIG.vignette = 0.1;
post.CONFIG.grade = { saturation: 1.04, contrast: 0.08 };
post.CONFIG.fog = { density: 0.00008, falloff: 0.0008, base: 0, maxLum: 1.6, mip: 2 };
grass.CONFIG.colors = { a: [0.162, 0.176, 0.036], b: [0.27, 0.27, 0.058], dry: [0.46, 0.405, 0.1] };   // R2.0: yellow-olive of the photo's verge under the low back sun
grass.CONFIG.translucency = 0.4;

const ctx = {
  events: new EventTarget(), photo: PHOTO, builtAt: new Date().toISOString(),
  state: { tierChoice: PHOTO ? 'high' : 'auto', drs: !PHOTO, targetFps: 60, bloom: true, texOverride: PHOTO ? 2048 : null, grassDensity: 1, tone: null },
  stats: { rawDelta: 16.7, frameEMA: 16.7, budget: 16.7, targetFps: 60, scale: 1, calls: 0, tris: 0, renderW: 0, renderH: 0, gpuMs: null },
  time: 0,
  assumed: { layout: layout.ASSUMED, sky: sky.ASSUMED, land: land.ASSUMED, road: road.ASSUMED, props: props.ASSUMED, car: car.ASSUMED },
};
window.kiln = ctx;
if (PHOTO) document.body.classList.add('photo');

const nextFrame = () => new Promise((res) => { let d = false; const f = () => { if (!d) { d = true; res(); } }; requestAnimationFrame(f); setTimeout(f, 80); });

let last = 0, acc = 0;
function frame(now) {
  let dt = last ? (now - last) / 1000 : 1 / 60; last = now;
  ctx.stats.rawDelta = dt * 1000;
  if (dt > 0.25) dt = 0.25;
  acc += dt;
  let steps = 0;
  const orbiting = !!(ctx.orbit && ctx.orbit.active), still = !orbiting && (PHOTO || ctx.photoView);
  if (!still && !orbiting) while (acc >= STEP && steps < MAX_STEPS) { controls.fixedUpdate(STEP); acc -= STEP; steps++; }
  if (steps === MAX_STEPS) acc = 0;
  ctx.time += dt;
  if (orbiting) ctx.orbit.update(); else if (still) photo.applyRefCamera(ctx); else controls.update(dt, acc / STEP);
  grass.update(dt);
  sky.update(dt);
  render.update(dt);
  photo.update(dt);
  ui.update(dt);
}
ctx.loop = frame;

async function boot() {
  ui.init(ctx);
  if (!PHOTO) ui.loadSettings(ctx.state);
  ui.progress(0.03, 'Starting the renderer');
  await nextFrame();
  render.init(ctx);
  if (ctx.state.tone) post.CONFIG.toneMapping = ctx.state.tone;
  ctx.textureMB = textures.memoryMB;
  await textures.init(ctx, (p, label) => ui.progress(0.06 + p * 0.5, label));
  ui.progress(0.58, 'Laying out the road'); await nextFrame();
  layout.init(ctx);
  ui.progress(0.62, 'Lighting the sky'); await nextFrame();
  await sky.init(ctx);
  ui.progress(0.68, 'Shaping the valley'); await nextFrame();
  land.init(ctx);
  road.init(ctx);
  grass.init(ctx);
  props.init(ctx);
  ui.progress(0.8, 'Bringing the car'); await nextFrame();
  car.init(ctx);
  await car.load(ctx);
  ui.progress(0.85, 'Landscape shadows'); await nextFrame();
  farShadow.init(ctx);
  ui.progress(0.86, 'Painting the photo onto the world'); await nextFrame();
  await project.init(ctx);
  ctx.state.world = (location.hash.match(/world=(\w+)/) || [])[1] || 'photo';
  ctx.projection.set(ctx.state.world === 'photo');
  ui.progress(0.88, 'Car reflections'); await nextFrame();
  if (ctx.car && ctx.car.updateProbe) ctx.car.updateProbe();
  ctx.spawn = { x: 0, z: 0, yaw: 0, pitch: -0.05 };
  controls.init(ctx);
  photo.init(ctx);
  ctx.world = { setSun: (e) => sky.setSun(e), get sunElevation() { return sky.ASSUMED.sun.elevation; } };
  ui.progress(0.9, 'Compiling shaders'); await nextFrame();
  if (PHOTO) photo.applyRefCamera(ctx); else controls.update(0, 1);
  orbit.init(ctx);
  await worlds.init(ctx);
  grass.update(0); sky.update(0);
  await render.warmup();
  ui.progress(1, 'Ready');
  ui.ready();
  ui.setupMatch(ctx);
  if (ctx.car && ctx.car.credit) { const c = document.getElementById('credit'); if (c) c.textContent = 'Car model: ' + ctx.car.credit; }
  ctx.renderer.setAnimationLoop(frame);
}

boot().catch((err) => ui.fail(err));
