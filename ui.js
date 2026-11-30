// ui.js — loader, performance HUD with frame-time graph, settings panel, toasts.
// DOM text updates run at 4 Hz; only the small graph canvas draws every frame.
import { memoryMB as texMB } from './textures.js';

export const CONFIG = { hudHz: 4, graphMaxMs: 40, store: 'kiln-settings-v1' };

let ctxRef, $ = (id) => document.getElementById(id);
let acc = 0, frames = 0, msSum = 0, gctx = null, gw = 0, gh = 0, toastT = 0;

function save() {
  const s = ctxRef.state;
  try { localStorage.setItem(CONFIG.store, JSON.stringify({ tier: s.tierChoice, tex: s.texOverride, fps: s.targetFps, drs: s.drs, tone: ctxRef.post.CONFIG.toneMapping })); } catch (e) { /* storage blocked */ }
}
export function loadSettings(state) {
  try {
    const v = JSON.parse(localStorage.getItem(CONFIG.store) || 'null');
    if (!v) return;
    if (v.tier) state.tierChoice = v.tier;
    if (v.tex) state.texOverride = v.tex;
    if (v.fps) state.targetFps = v.fps;
    if (typeof v.drs === 'boolean') state.drs = v.drs;
    if (v.tone) state.tone = v.tone;
  } catch (e) { /* ignore */ }
}

export function progress(p, label) {
  const bar = $('bar'); if (bar) bar.style.transform = `scaleX(${Math.max(0.02, Math.min(1, p))})`;
  const st = $('status'); if (st && label) st.textContent = label;
}
export function fail(err) {
  console.error(err);
  const st = $('status');
  if (st) { st.textContent = 'This device could not start WebGL 2: ' + (err && err.message ? err.message : err); st.classList.add('err'); }
}
function toast(text) { const t = $('toast'); if (!t) return; t.textContent = text; t.classList.add('on'); toastT = 2.6; }

function setSeg(key, value) {
  document.querySelectorAll(`.seg[data-key="${key}"] button`).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === String(value))));
}
function syncPanel() {
  const ctx = ctxRef, s = ctx.state;
  setSeg('tier', s.tierChoice);
  setSeg('tex', ctx.q.texSize);
  setSeg('fps', s.targetFps);
  setSeg('tone', ctx.post.CONFIG.toneMapping);
  $('c-drs').checked = s.drs;
  $('c-bloom').checked = s.bloom; $('c-bloom').disabled = !ctx.caps.hdr;
  $('r-grass').value = s.grassDensity; $('o-grass').textContent = `${Math.round(s.grassDensity * 100)}%`;
  $('r-sun').value = Math.round(ctx.world.sunElevation); $('o-sun').textContent = `${Math.round(ctx.world.sunElevation)}°`;
  const auto = ctx.render.CONFIG.tiers[ctx.render.autoTier].label;
  $('p-gpu').textContent = `${ctx.gpuName || 'GPU name hidden by the browser'} · auto picks ${auto}`;
}

export function init(ctx) {
  ctxRef = ctx;
  ctx.events.addEventListener('toast', (e) => toast(e.detail));
  ctx.events.addEventListener('contextlost', () => { const o = $('lost'); if (o) o.hidden = false; });
}

export function ready() {
  const ctx = ctxRef;
  const g = $('h-graph');
  gctx = g.getContext('2d'); gw = g.width; gh = g.height;
  $('loader').classList.add('done');
  setTimeout(() => { $('loader').hidden = true; }, 700);
  $('hud').hidden = false; $('controls').hidden = false;
  const touch = matchMedia('(pointer: coarse)').matches;
  $('hint').textContent = touch ? 'Left thumb moves · drag anywhere else to look' : 'Drag to look · WASD to move · Shift runs · F flies';
  $('hint').classList.add('on');
  ctx.events.addEventListener('interact', () => $('hint').classList.remove('on'), { once: true });
  setTimeout(() => $('hint').classList.remove('on'), 9000);

  const panel = $('panel'), btn = $('b-settings');
  btn.addEventListener('click', () => { const open = panel.hidden; panel.hidden = !open; btn.setAttribute('aria-expanded', String(open)); document.body.classList.toggle('panel-open', open); if (open) syncPanel(); });
  $('b-fly').addEventListener('click', () => ctx.controls.toggleFly());
  ctx.events.addEventListener('fly', (e) => $('b-fly').setAttribute('aria-pressed', String(e.detail)));

  panel.addEventListener('click', (e) => {
    const b = e.target.closest('.seg button'); if (!b) return;
    const key = b.parentElement.dataset.key, v = b.dataset.v;
    if (key === 'tier') { ctx.render.setTier(v); toast(`Quality ${v === 'auto' ? 'Auto (' + ctx.render.CONFIG.tiers[ctx.render.autoTier].label + ')' : ctx.render.CONFIG.tiers[v].label}`); }
    if (key === 'tex') { ctx.state.texOverride = Number(v); ctx.render.setTier(ctx.state.tierChoice); }
    if (key === 'fps') ctx.state.targetFps = Number(v);
    if (key === 'tone') ctx.post.CONFIG.toneMapping = v;
    syncPanel(); save();
  });
  $('c-drs').addEventListener('change', (e) => { ctx.state.drs = e.target.checked; save(); });
  $('c-bloom').addEventListener('change', (e) => { ctx.state.bloom = e.target.checked; });
  $('r-grass').addEventListener('input', (e) => { ctx.grass.setDensity(Number(e.target.value)); $('o-grass').textContent = `${Math.round(e.target.value * 100)}%`; });
  $('r-sun').addEventListener('input', (e) => { $('o-sun').textContent = `${e.target.value}°`; });
  $('r-sun').addEventListener('change', (e) => ctx.world.setSun(Number(e.target.value)));
  window.addEventListener('keydown', (e) => { if (e.code === 'Escape' && !panel.hidden) { panel.hidden = true; btn.setAttribute('aria-expanded', 'false'); document.body.classList.remove('panel-open'); } });
}

function drawGraph() {
  const st = ctxRef.stats, ms = st.rawDelta || 0, budget = st.budget || 16.7;
  gctx.drawImage(gctx.canvas, -2, 0);
  gctx.clearRect(gw - 2, 0, 2, gh);
  const h = Math.min(gh, (ms / CONFIG.graphMaxMs) * gh);
  gctx.fillStyle = ms > budget * 1.25 ? '#ff8a6b' : '#a6d86b';
  gctx.fillRect(gw - 2, gh - h, 2, h);
  const y = gh - (budget / CONFIG.graphMaxMs) * gh;
  gctx.fillStyle = 'rgba(255,255,255,0.35)'; gctx.fillRect(gw - 2, Math.round(y), 2, 1);
}

const fmtK = (n) => (n >= 1e6 ? (n / 1e6).toFixed(2) + 'M' : n >= 1e3 ? Math.round(n / 1e3) + 'k' : String(n));

export function update(dt) {
  if (!gctx) return;
  drawGraph();
  frames++; acc += dt; msSum += ctxRef.stats.rawDelta || 0;
  if (toastT > 0) { toastT -= dt; if (toastT <= 0) $('toast').classList.remove('on'); }
  if (acc < 1 / CONFIG.hudHz) return;
  const ctx = ctxRef, st = ctx.stats;
  $('h-fps').textContent = Math.round((1000 * frames) / Math.max(msSum, 1));
  frames = 0; acc = 0; msSum = 0;
  $('h-target').textContent = `target ${st.targetFps}`;
  $('h-frame').textContent = `${st.frameEMA.toFixed(1)} ms`;
  $('h-gpu').textContent = st.gpuMs != null ? `${st.gpuMs.toFixed(1)} ms${st.cpuBound ? ' · CPU-bound' : ''}` : 'n/a';
  $('h-res').textContent = `${st.renderW}×${st.renderH} · ${Math.round(st.scale * 100)}%`;
  $('h-draws').textContent = `${st.calls} · ${fmtK(st.tris)}`;
  $('h-tex').textContent = `${ctx.q.texSize >= 2048 ? '2K' : '1K'} · ${Math.round(texMB())} MB`;
  $('h-tier').textContent = `${ctx.render.CONFIG.tiers[ctx.tierName].label}${ctx.state.tierChoice === 'auto' ? ' (auto)' : ''} · MSAA ${ctx.q.msaa || 'off'}`;
}

// ---------- photo match view: the reference photo over the live render, with the measured scores ----------
const MATCH_ROWS = (s) => [
  ['Showing', 'Kiln’s own materials, car in its fitted paint'],
  ['Car outline overlap (stock look)', `${(s.car_iou_no_wing * 100).toFixed(1)}%`],
  ['Car outline overlap (as supplied)', `${(s.car_iou_as_supplied * 100).toFixed(1)}%`],
  ['Car box edges, % of car height', s.car_box_err_pct_of_height.join(' / ')],
  ['Horizon row, photo vs render', `${s.ridge_row_ref} vs ${s.ridge_row_render}`],
  ['White edge line found', `${Math.round(s.road_lines.white_hit * 100)}%`],
  ['Yellow centre line found', `${Math.round(s.road_lines.yellow_hit * 100)}%`],
  ...Object.entries(s.regions).map(([k, v]) => [`Colour ΔE · ${k.replace(/_/g, ' ')}`, v.dE.toFixed(1)]),
  ['Car colour ΔE (inside each car outline)', s.car_colour_dE.toFixed(1)],
  ['Whole-frame structure (SSIM, 1 = same)', s.ssim_quarter_res.toFixed(3)],
  ['Average pixel difference (0–255)', s.mean_abs_diff_srgb.toFixed(1)],
  ...(s.pixels_identical_pct != null ? [['Pixels identical to the photo, outside the car', `${s.pixels_identical_outside_car_pct}%`], ['Pixels identical, whole frame (car is its own paint)', `${s.pixels_identical_pct}%`]] : []),
];
export function setupMatch(ctx) {
  const btn = $('b-match'), ov = $('match'), panel = $('mpanel'), split = $('m-split');
  if (!btn) return;
  let scores = null;
  const fill = () => { if (scores) $('m-table').innerHTML = MATCH_ROWS(scores).map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join(''); };
  fetch('ref/scores.json').then((r) => r.json()).then((s) => { scores = s; fill(); }).catch(() => { $('m-table').innerHTML = '<tr><td>Scores file missing</td><td></td></tr>'; });
  const place = () => { const b = ctx.viewBox; if (!b) return; Object.assign(ov.style, { left: b.left + 'px', top: b.top + 'px', width: b.width + 'px', height: b.height + 'px' }); };
  const set = (on) => {
    ctx.photoView = on; ctx.forceAspect = on ? 1672 / 941 : 0;
    ov.hidden = !on; panel.hidden = !on; btn.setAttribute('aria-pressed', String(on));
    document.body.classList.toggle('matching', on);
    if (on && ctx.car && ctx.car.setStock) ctx.car.setStock(true); else if (ctx.car && ctx.car.setStock) ctx.car.setStock(false);
    if (ctx.sky) ctx.sky.refreshShadow();
    ctx.render.resize(); place();
  };
  btn.addEventListener('click', () => set(!ctx.photoView));
  split.addEventListener('input', () => ov.style.setProperty('--split', split.value + '%'));
  window.addEventListener('resize', () => requestAnimationFrame(place));
  if (/match/.test(location.hash)) set(true);
}
