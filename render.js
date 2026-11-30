// render.js — renderer, quality tiers (auto-detected), dynamic resolution scaling driven by the
// GPU timer when available (frame time otherwise), on-demand shadows, context-loss recovery.
import * as THREE from 'three';
import * as post from './post.js';

export const CONFIG = {
  pixelCap: 2560 * 1440,          // internal resolution ceiling ("2K")
  fov: 62, near: 0.15, far: 2500,
  drs: { upHold: 1.2, coolDown: 0.25 },
  tiers: {
    low:    { label: 'Low',    texSize: 1024, shadow: 1024, msaa: 0, bloom: false, grass: 0.3, aniso: 4,  skySize: 256, terrainFar: false, minScale: 0.5,  startScale: 0.75 },
    medium: { label: 'Medium', texSize: 2048, shadow: 2048, msaa: 2, bloom: true,  grass: 0.6, aniso: 8,  skySize: 512, terrainFar: true,  minScale: 0.55, startScale: 0.85 },
    high:   { label: 'High',   texSize: 2048, shadow: 2048, msaa: 4, bloom: true,  grass: 1.0, aniso: 16, skySize: 512, terrainFar: true,  minScale: 0.6,  startScale: 1.0 },
  },
};

class GpuTimer {
  constructor(gl) { this.gl = gl; this.ext = gl.getExtension('EXT_disjoint_timer_query_webgl2'); this.pending = []; this.ms = 0; this.valid = false; this.q = null; }
  begin() { if (!this.ext || this.q || this.pending.length > 4) return; this.q = this.gl.createQuery(); this.gl.beginQuery(this.ext.TIME_ELAPSED_EXT, this.q); }
  end() { if (!this.q) return; this.gl.endQuery(this.ext.TIME_ELAPSED_EXT); this.pending.push(this.q); this.q = null; }
  poll() {
    if (!this.ext) return;
    const gl = this.gl;
    while (this.pending.length) {
      const q = this.pending[0];
      if (!gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) break;
      if (!gl.getParameter(this.ext.GPU_DISJOINT_EXT)) {
        const ms = gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6;
        this.ms = this.valid ? this.ms + (ms - this.ms) * 0.15 : ms; this.valid = true;
      }
      gl.deleteQuery(q); this.pending.shift();
    }
  }
}

let ctxRef, renderer, timer, autoTier = 'high';
const drs = { scale: 1, good: 0, cool: 1, ceiling: 1, ceilT: 0, last: '' };
let frameEMA = 16.7, fastest = 16.7, fastestT = 0, winMin = Infinity;

function detectTier(r) {
  const gl = r.getContext();
  let gpu = '';
  try { const dbg = gl.getExtension('WEBGL_debug_renderer_info'); gpu = String(dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)); } catch (e) { /* hidden */ }
  const ua = navigator.userAgent;
  const mobile = /Android|iPhone|iPad|iPod|Mobile/i.test(ua) || (navigator.maxTouchPoints > 1 && /Macintosh/.test(ua));
  const mem = navigator.deviceMemory || 8;
  let tier = mobile ? 'medium' : 'high';
  if (/SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu) || mem <= 2) tier = 'low';
  else if (!mobile && /Intel/i.test(gpu) && !/Arc|Iris\(R\) Xe|Iris Xe/i.test(gpu)) tier = 'medium';
  else if (mobile && (mem <= 4 || /Mali-G[5-7]\d\b|Adreno \(TM\) [3-6]\d\d|PowerVR/i.test(gpu))) tier = 'low';
  return { tier, gpu, mobile };
}

function applyTier(name) {
  const t = CONFIG.tiers[name], ctx = ctxRef;
  ctx.tierName = name;
  Object.assign(ctx.q, t);
  if (ctx.state.texOverride) ctx.q.texSize = ctx.state.texOverride;
  ctx.q.aniso = Math.min(t.aniso, ctx.maxAniso);
  ctx.q.msaa = ctx.caps.msaaFloat ? Math.min(t.msaa, ctx.caps.maxSamples) : 0;
  ctx.state.bloom = t.bloom && ctx.caps.hdr;
  drs.scale = t.startScale; drs.ceiling = 1; drs.good = 0; drs.cool = 1;
}

export function setTier(choice) {
  ctxRef.state.tierChoice = choice;
  applyTier(choice === 'auto' ? autoTier : choice);
  ctxRef.events.dispatchEvent(new Event('tier'));
}

function sizeCanvas() {
  const ctx = ctxRef, cam = ctx.camera;
  const W0 = Math.max(1, window.innerWidth), H0 = Math.max(1, window.innerHeight);
  let cw = W0, ch = H0, left = 0, top = 0;
  if (ctx.forceAspect) { if (W0 / H0 > ctx.forceAspect) { cw = Math.round(H0 * ctx.forceAspect); } else { ch = Math.round(W0 / ctx.forceAspect); } left = Math.round((W0 - cw) / 2); top = Math.round((H0 - ch) / 2); }
  const cs = renderer.domElement.style; cs.left = left + 'px'; cs.top = top + 'px'; cs.width = cw + 'px'; cs.height = ch + 'px';
  ctx.viewBox = { left, top, width: cw, height: ch };
  const pr = Math.min(window.devicePixelRatio || 1, Math.sqrt(CONFIG.pixelCap / (cw * ch)));
  renderer.setPixelRatio(pr);
  renderer.setSize(cw, ch, false);
  cam.aspect = cw / ch; cam.updateProjectionMatrix();
  const s = renderer.getDrawingBufferSize(new THREE.Vector2());
  ctx.stats.baseW = s.x; ctx.stats.baseH = s.y;
  post.resize(s.x, s.y);
}

function updateDRS(dt) {
  const ctx = ctxRef, st = ctx.stats, raw = st.rawDelta;
  if (raw > 0 && raw < 1000) {              // longer gaps are tab switches, not slow frames
    frameEMA += (Math.min(raw, 100) - frameEMA) * 0.08;
    winMin = Math.min(winMin, raw); fastestT += dt;
    if (fastestT > 3) { fastest = winMin; winMin = Infinity; fastestT = 0; }
  }
  const cap = ctx.state.targetFps > 60 ? Math.min(ctx.state.targetFps, 1000 / Math.max(fastest, 4) * 1.03) : ctx.state.targetFps;
  const budget = 1000 / Math.max(24, cap);
  st.budget = budget; st.frameEMA = frameEMA; st.targetFps = Math.round(1000 / budget);
  if (!ctx.state.drs) { drs.scale = 1; st.cpuBound = false; return; }
  drs.cool -= dt; drs.ceilT -= dt;
  if (drs.ceilT <= 0) drs.ceiling = 1;
  if (drs.cool > 0) return;
  let s = drs.scale;
  if (timer.valid) {
    const load = timer.ms / budget;
    st.cpuBound = frameEMA > budget * 1.2 && load < 0.75;
    if (load > 0.9) { s *= Math.max(0.8, Math.sqrt(0.8 / load)); drs.good = 0; drs.cool = CONFIG.drs.coolDown; }
    else if (load < 0.68 && s < drs.ceiling) {
      drs.good += dt;
      if (drs.good > CONFIG.drs.upHold) { s = Math.min(drs.ceiling, s * Math.min(1.08, Math.sqrt(0.8 / load))); drs.good = 0; drs.cool = CONFIG.drs.coolDown; }
    } else drs.good = 0;
  } else {
    st.cpuBound = false;
    if (frameEMA > budget * 1.12) {
      if (drs.last === 'up') { drs.ceiling = s; drs.ceilT = 10; }
      s *= 0.9; drs.cool = 0.6; drs.good = 0; drs.last = 'down';
    } else if (frameEMA < budget * 1.04 && s < drs.ceiling) {
      drs.good += dt;
      if (drs.good > 2) { s = Math.min(drs.ceiling, s + 0.05); drs.good = 0; drs.cool = 0.6; drs.last = 'up'; }
    }
  }
  drs.scale = Math.min(1, Math.max(ctx.q.minScale, s));
}

export function init(ctx) {
  ctxRef = ctx;
  const canvas = document.getElementById('view');
  renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, depth: false, stencil: false, powerPreference: 'high-performance' });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NoToneMapping;     // tone mapping happens once, in the composite pass
  renderer.autoClear = false;
  renderer.info.autoReset = false;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;           // world.js asks for a re-render only when needed
  const gl = renderer.getContext();
  ctx.renderer = renderer;
  ctx.maxAniso = renderer.capabilities.getMaxAnisotropy();
  ctx.caps = {
    hdr: renderer.extensions.has('EXT_color_buffer_float') || renderer.extensions.has('EXT_color_buffer_half_float'),
    msaaFloat: renderer.extensions.has('EXT_color_buffer_float'),
    maxSamples: gl.getParameter(gl.MAX_SAMPLES) || 0,
    maxTexture: renderer.capabilities.maxTextureSize,
  };
  const det = detectTier(renderer);
  ctx.gpuName = det.gpu; ctx.mobile = det.mobile;
  autoTier = det.tier;
  let safe = false;
  try { safe = sessionStorage.getItem('kiln-safe') === '1'; sessionStorage.removeItem('kiln-safe'); } catch (e) { /* storage blocked */ }
  if (safe) autoTier = 'low';
  const forced = (location.hash || '').replace('#', '');
  ctx.state.tierChoice = ctx.photo ? 'high' : CONFIG.tiers[forced] ? forced : (ctx.state.tierChoice || 'auto');
  if (ctx.caps.maxTexture < 4096) ctx.state.texOverride = 1024;
  ctx.q = {};
  applyTier(ctx.state.tierChoice === 'auto' ? autoTier : ctx.state.tierChoice);
  ctx.render = { setTier, get autoTier() { return autoTier; }, CONFIG, drs, resize: () => sizeCanvas() };

  ctx.scene = new THREE.Scene();
  ctx.camera = new THREE.PerspectiveCamera(CONFIG.fov, 1, CONFIG.near, CONFIG.far);
  timer = new GpuTimer(gl);
  ctx.stats.gpuTimer = !!timer.ext;
  post.init(ctx);
  sizeCanvas();
  window.addEventListener('resize', sizeCanvas);
  document.addEventListener('visibilitychange', () => { drs.cool = 1.5; frameEMA = ctx.stats.budget || 16.7; });
  ctx.events.addEventListener('tier', sizeCanvas);
  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    try { sessionStorage.setItem('kiln-safe', '1'); } catch (err) { /* storage blocked */ }
    ctx.events.dispatchEvent(new Event('contextlost'));
    setTimeout(() => location.reload(), 1800);
  });
}

export async function warmup() {
  try { await renderer.compileAsync(ctxRef.scene, ctxRef.camera); } catch (e) { renderer.compile(ctxRef.scene, ctxRef.camera); }
  post.warm();
}

export function update(dt) {
  timer.poll();
  updateDRS(dt);
  timer.begin();
  post.render(drs.scale);
  timer.end();
  const st = ctxRef.stats;
  st.scale = drs.scale; st.gpuMs = timer.valid ? timer.ms : null;
}
