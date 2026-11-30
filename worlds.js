// worlds.js — Kiln Photo: which world the 3D car stands in, and the toolbar to switch it.
//   photo: the photo itself, painted from its camera onto Kiln's fitted ground, road and hills (project.js); the clean
//          plate behind the car; Kiln's own materials where the photo never looked. Exact from the photo's spot.
//   splat: a Gaussian-splat scan of the scene (splat.js): the built-in scan made from the photo, or a World Labs Marble
//          export loaded with "Load scan". The car's shadow falls on an invisible catcher at the road's height.
//   kiln:  Kiln Road's own generated world (R2.3).
// The car's reflections are re-captured from whichever world is showing (guide section 06).
import * as THREE from 'three';
import * as splat from './splat.js';

const KEEP = new Set(['car', 'sky', 'spark', 'splat-world', 'shadow-catcher']);
let ctxRef = null, catcher = null, bar = null, mode = 'photo';

function worldObjects() { return ctxRef.scene.children.filter((o) => !KEEP.has(o.name) && !o.isLight && !o.isCamera && !o.isCubeCamera); }

export async function setWorld(next) {
  const ctx = ctxRef;
  if (next === 'splat' && !ctx.splat.loaded) {
    note('Loading the splat scan…');
    try { await ctx.splat.load(splat.CONFIG.testScan, 'kiln'); } catch (e) { note('No splat scan could be loaded: ' + (e && e.message)); return; }
  }
  mode = next; ctx.state.world = next;
  worldObjects().forEach((o) => { if (o.userData.kpWasVisible === undefined) o.userData.kpWasVisible = o.visible; o.visible = next === 'splat' ? false : o.userData.kpWasVisible; });
  ctx.splat.show(next === 'splat');
  catcher.visible = next === 'splat';
  ctx.projection.set(next !== 'kiln');   // pass-through of the photo's (or scan's) own colours; re-captures the car's reflections
  if (ctx.car && ctx.car.updateProbe) ctx.car.updateProbe();
  ctx.renderer.shadowMap.needsUpdate = true;
  refreshBar();
  note({ photo: 'The photo itself on Kiln\'s 3D ground: exact from the photo\'s spot. Orbit to see the 3D car in it.',
    splat: ctx.splat.frame === 'marble' ? 'Your scan. Fit it with the sliders until it lines up from the photo view.' : 'Built-in scan made from the photo. Load a World Labs Marble scan (.spz) for a fuller world.',
    kiln: 'Kiln Road\'s own generated world, for comparison.' }[next]);
}

function setView(v) {
  const ctx = ctxRef;
  if (v === 'orbit') { ctx.photoView = false; ctx.orbit.start(); }
  else { if (ctx.orbit.active) ctx.orbit.stop(); ctx.photoView = v === 'photo'; }
  ctx.forceAspect = v === 'photo' ? 1672 / 941 : 0;
  if (ctx.sky) ctx.sky.refreshShadow();
  ctx.render.resize();
  refreshBar();
}

function note(t) { const n = bar && bar.querySelector('#kp-note'); if (n) n.textContent = t; }
function refreshBar() {
  if (!bar) return;
  bar.querySelectorAll('[data-world]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.world === mode)));
  const view = ctxRef.orbit.active ? 'orbit' : ctxRef.photoView ? 'photo' : 'walk';
  bar.querySelectorAll('[data-view]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.view === view)));
  bar.querySelector('#kp-fit').hidden = !(mode === 'splat' && ctxRef.splat.frame === 'marble');
}

function buildBar() {
  bar = document.createElement('div'); bar.id = 'kp-bar'; bar.className = 'glass';
  const M = splat.CONFIG.marble;
  bar.innerHTML = `
    <div class="kp-row"><span class="kp-k">World</span>
      <button data-world="photo">Photo</button><button data-world="splat">Splat scan</button><button data-world="kiln">Kiln</button>
      <label class="kp-file">Load scan…<input type="file" accept=".spz,.ply,.splat,.ksplat" hidden></label></div>
    <div class="kp-row"><span class="kp-k">View</span>
      <button data-view="photo">Photo view</button><button data-view="orbit">Orbit car</button><button data-view="walk">Walk</button></div>
    <div id="kp-fit" class="kp-fit" hidden>
      ${[['scale', 'Scale', -3, 3, 0.01, Math.log(M.scale)], ['yaw', 'Turn°', -30, 30, 0.1, M.yaw], ['pitch', 'Tilt°', -15, 15, 0.1, M.pitch], ['roll', 'Roll°', -15, 15, 0.1, M.roll], ['lift', 'Lift m', -10, 10, 0.05, M.lift], ['push', 'Push m', -40, 40, 0.1, M.push]]
        .map(([k, l, a, b, s, v]) => `<label>${l}<input type="range" data-fit="${k}" min="${a}" max="${b}" step="${s}" value="${v}"></label>`).join('')}
    </div>
    <p id="kp-note"></p>`;
  document.body.appendChild(bar);
  bar.querySelectorAll('[data-world]').forEach((b) => b.addEventListener('click', () => setWorld(b.dataset.world)));
  bar.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => setView(b.dataset.view)));
  bar.querySelector('input[type=file]').addEventListener('change', async (e) => {
    const f = e.target.files && e.target.files[0]; if (!f) return;
    note('Loading ' + f.name + '…');
    try { const r = await ctxRef.splat.load(f, 'marble'); await setWorld('splat'); note(`${r.name}: ${r.splats ? r.splats.toLocaleString() + ' splats. ' : ''}Fit it with the sliders until it lines up from the photo view.`); }
    catch (err) { note('Could not read ' + f.name + ': ' + (err && err.message)); }
  });
  bar.querySelectorAll('[data-fit]').forEach((r) => r.addEventListener('input', () => {
    const k = r.dataset.fit; M[k] = k === 'scale' ? Math.exp(+r.value) : +r.value; ctxRef.splat.place();
  }));
}

export async function init(ctx) {
  ctxRef = ctx;
  splat.init(ctx);
  // invisible ground that only shows the car's shadow, for the splat world
  const C = ctx.layout.CONFIG.car, y = ctx.layout.heightAt(C.x, C.z) + (ctx.road ? ctx.road.CONFIG.lift : 0) + 0.01;
  catcher = new THREE.Mesh(new THREE.PlaneGeometry(40, 40), new THREE.ShadowMaterial({ color: 0x000000, opacity: 0.55, depthWrite: false }));
  catcher.name = 'shadow-catcher'; catcher.rotation.x = -Math.PI / 2; catcher.position.set(C.x, y, C.z); catcher.receiveShadow = true; catcher.visible = false; catcher.renderOrder = 5;
  ctx.scene.add(catcher);
  ctx.worlds = { setWorld, setView, get mode() { return mode; } };
  if (!ctx.photo) {
    buildBar();
    if (!/orbit|walk/.test(location.hash)) { ctx.photoView = true; ctx.forceAspect = 1672 / 941; if (ctx.car && ctx.car.setStock) ctx.car.setStock(true); }
    if (/walk/.test(location.hash)) ctx.photoView = false;
  }
  mode = ctx.state.world || 'photo';
  if (mode !== 'photo') await setWorld(mode); else refreshBar();
  if (!ctx.photo) note('The photo itself on Kiln\'s 3D ground: exact from the photo\'s spot. Orbit to see the 3D car in it.');
}
