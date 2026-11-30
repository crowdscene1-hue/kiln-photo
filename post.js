// post.js — lean HDR pipeline. The scene renders into a fixed-size target through a sub-viewport
// (dynamic resolution without reallocating), then: dual-filter bloom -> one composite pass
// (upscale + sharpen, height fog coloured by the sky, bloom, tone mapping, vignette, dither).
import * as THREE from 'three';
import { fsPass, FS_VERT } from './textures.js';

export const CONFIG = {
  exposure: 0.46,
  toneMapping: 'neutral',        // 'neutral' (Khronos PBR Neutral: keeps photo colours) | 'aces' | 'agx' | 'linear' (clamp only: photo projection)
  grade: { saturation: 1.1, contrast: 0.12 },
  bloom: { strength: 0.05, levels: 5 },
  vignette: 0.22,
  sharpen: 0.18,                 // base; grows as the render scale drops
  fog: { density: 0.0012, falloff: 0.011, base: 0, maxLum: 2.0, mip: 3 },   // the scene sets its own
};

const DOWN = /* glsl */`
uniform sampler2D tSrc; uniform vec2 uTexel, uRect, uMin, uMax;
varying vec2 vUv;
vec3 S(vec2 uv){ vec3 c = texture2D(tSrc, clamp(uv, uMin, uMax)).rgb; if (any(isnan(c))) c = vec3(0.0); return max(c, vec3(0.0)); }
float L(vec3 c){ return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
void main(){
  vec2 uv = vUv * uRect, t = uTexel;
  vec3 a = S(uv + t * vec2(-2.0, 2.0)), b = S(uv + t * vec2(0.0, 2.0)), c = S(uv + t * vec2(2.0, 2.0));
  vec3 d = S(uv + t * vec2(-2.0, 0.0)), e = S(uv), f = S(uv + t * vec2(2.0, 0.0));
  vec3 g = S(uv + t * vec2(-2.0, -2.0)), h = S(uv + t * vec2(0.0, -2.0)), i = S(uv + t * vec2(2.0, -2.0));
  vec3 j = S(uv + t * vec2(-1.0, 1.0)), k = S(uv + t * vec2(1.0, 1.0)), l = S(uv + t * vec2(-1.0, -1.0)), m = S(uv + t * vec2(1.0, -1.0));
#ifdef KARIS
  vec3 g0 = (a + b + d + e) * 0.25, g1 = (b + c + e + f) * 0.25, g2 = (d + e + g + h) * 0.25, g3 = (e + f + h + i) * 0.25, g4 = (j + k + l + m) * 0.25;
  float w0 = 0.125 / (1.0 + L(g0)), w1 = 0.125 / (1.0 + L(g1)), w2 = 0.125 / (1.0 + L(g2)), w3 = 0.125 / (1.0 + L(g3)), w4 = 0.5 / (1.0 + L(g4));
  vec3 col = (g0 * w0 + g1 * w1 + g2 * w2 + g3 * w3 + g4 * w4) / (w0 + w1 + w2 + w3 + w4);
#else
  vec3 col = e * 0.125 + (a + c + g + i) * 0.03125 + (b + d + f + h) * 0.0625 + (j + k + l + m) * 0.125;
#endif
  gl_FragColor = vec4(min(col, vec3(6e4)), 1.0);
}`;

const UP = /* glsl */`
uniform sampler2D tSrc; uniform vec2 uTexel;
varying vec2 vUv;
vec3 S(vec2 o){ return texture2D(tSrc, vUv + o * uTexel).rgb; }
void main(){
  vec3 c = S(vec2(-1.0, 1.0)) + S(vec2(1.0, 1.0)) + S(vec2(-1.0, -1.0)) + S(vec2(1.0, -1.0))
         + (S(vec2(0.0, 1.0)) + S(vec2(-1.0, 0.0)) + S(vec2(1.0, 0.0)) + S(vec2(0.0, -1.0))) * 2.0 + S(vec2(0.0)) * 4.0;
  gl_FragColor = vec4(c / 16.0, 1.0);
}`;

const COMPOSITE = /* glsl */`
uniform sampler2D tScene, tDepth, tBloom; uniform samplerCube tSky;
uniform vec2 uScale, uTexel;
uniform mat4 uProjInv, uCamWorld; uniform vec3 uCamPos;
uniform float uFogDensity, uFogFalloff, uFogBase, uFogMaxLum, uFogMip;
uniform float uBloom, uBloomNorm, uExposure, uSharpen, uVignette, uFrame, uSat, uContrast;
uniform int uTone;
varying vec2 vUv;
vec3 aces(vec3 c){
  const mat3 I = mat3(vec3(0.59719, 0.07600, 0.02840), vec3(0.35458, 0.90834, 0.13383), vec3(0.04823, 0.01566, 0.83777));
  const mat3 O = mat3(vec3(1.60475, -0.10208, -0.00327), vec3(-0.53108, 1.10813, -0.07276), vec3(-0.07367, -0.00605, 1.07602));
  c = I * (c / 0.6);
  vec3 a = c * (c + 0.0245786) - 0.000090537, b = c * (0.983729 * c + 0.4329510) + 0.238081;
  return clamp(O * (a / b), 0.0, 1.0);
}
vec3 agx(vec3 c){
  const mat3 toR = mat3(vec3(0.6274, 0.0691, 0.0164), vec3(0.3293, 0.9195, 0.0880), vec3(0.0433, 0.0113, 0.8956));
  const mat3 frR = mat3(vec3(1.6605, -0.1246, -0.0182), vec3(-0.5876, 1.1329, -0.1006), vec3(-0.0728, -0.0083, 1.1187));
  const mat3 ins = mat3(vec3(0.856627153315983, 0.137318972929847, 0.11189821299995), vec3(0.0951212405381588, 0.761241990602591, 0.0767994186031903), vec3(0.0482516061458583, 0.101439036467562, 0.811302368396859));
  const mat3 outs = mat3(vec3(1.1271005818144368, -0.1413297634984383, -0.14132976349843826), vec3(-0.11060664309660323, 1.157823702216272, -0.11060664309660294), vec3(-0.016493938717834573, -0.016493938717834257, 1.2519364065950405));
  c = ins * (toR * c);
  c = clamp((log2(max(c, 1e-10)) + 12.47393) / 16.5, 0.0, 1.0);
  vec3 x2 = c * c, x4 = x2 * x2;
  c = 15.5 * x4 * x2 - 40.14 * x4 * c + 31.96 * x4 - 6.868 * x2 * c + 0.4298 * x2 + 0.1191 * c - 0.00232;
  c = pow(max(vec3(0.0), outs * c), vec3(2.2));
  return clamp(frR * c, 0.0, 1.0);
}
vec3 neutral(vec3 color){
  const float S = 0.76, D = 0.15;
  float x = min(color.r, min(color.g, color.b));
  float off = x < 0.08 ? x - 6.25 * x * x : 0.04;
  color -= off;
  float peak = max(color.r, max(color.g, color.b));
  if (peak < S) return color;
  const float d = 1.0 - S;
  float np = 1.0 - d * d / (peak + d - S);
  color *= np / peak;
  float g = 1.0 - 1.0 / (D * (peak - np) + 1.0);
  return mix(color, vec3(np), g);
}
vec3 toSRGB(vec3 c){ return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
float heightFog(float dist, vec3 rd){
  float a = uFogDensity * exp(-(uCamPos.y - uFogBase) * uFogFalloff);
  float k = rd.y * uFogFalloff;
  float f = abs(k) > 1e-5 ? a * (1.0 - exp(-dist * k)) / k : a * dist;
  return clamp(1.0 - exp(-f), 0.0, 1.0);
}
void main(){
  vec2 lim = uScale - uTexel * 0.5;
  vec2 uv = min(vUv * uScale, lim);
  vec3 c = texture2D(tScene, uv).rgb;
  // sharpen, clamped to the neighbourhood (no halos), stronger when upscaling
  vec3 n = texture2D(tScene, min(uv + vec2(0.0, uTexel.y), lim)).rgb, s = texture2D(tScene, max(uv - vec2(0.0, uTexel.y), uTexel * 0.5)).rgb;
  vec3 e = texture2D(tScene, min(uv + vec2(uTexel.x, 0.0), lim)).rgb, w = texture2D(tScene, max(uv - vec2(uTexel.x, 0.0), uTexel * 0.5)).rgb;
  vec3 mn = min(c, min(min(n, s), min(e, w))), mx = max(c, max(max(n, s), max(e, w)));
  c = clamp(c + (4.0 * c - n - s - e - w) * uSharpen * 0.25, mn, mx);
  float d = texture2D(tDepth, uv).x;
  if (d < 1.0 && uFogDensity > 0.0) {   // sky pixels keep the cleared depth of exactly 1.0; terrain at 28 km is still below it
    vec4 vp = uProjInv * vec4(vUv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0); vp.xyz /= vp.w;
    vec3 rd = normalize(mat3(uCamWorld) * vp.xyz);
    float fa = heightFog(length(vp.xyz), rd);
    vec3 fc = min(textureLod(tSky, rd, uFogMip).rgb, vec3(uFogMaxLum));
    c = mix(c, fc, fa);
  }
  c = mix(c, texture2D(tBloom, vUv).rgb * uBloomNorm, uBloom);
  c *= uExposure;
  if (any(isnan(c))) c = vec3(0.0);
  c = max(c, vec3(0.0));
  c = uTone == 1 ? agx(c) : uTone == 2 ? neutral(c) : uTone == 3 ? clamp(c, 0.0, 1.0) : aces(c);
  c = clamp(c, 0.0, 1.0);
  float lg = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = max(mix(vec3(lg), c, uSat), vec3(0.0));
  c = mix(c, c * c * (3.0 - 2.0 * c), uContrast);
  vec2 q = vUv - 0.5;
  c *= 1.0 - uVignette * pow(length(q) * 1.4142, 2.5);
  c = toSRGB(c);
  float ign = fract(52.9829189 * fract(dot(gl_FragCoord.xy + uFrame * 5.588238, vec2(0.06711056, 0.00583715))));
  gl_FragColor = vec4(c + (ign - 0.5) / 255.0 * float(uTone != 3), 1.0);   // no dither in the photo pass-through
}`;

let ctxRef, sceneRT, mips = [], downFirst, down, up, composite, hdrType, W = 0, H = 0, frame = 0;

function makeMat(frag, uniforms, defines = {}) {
  return new THREE.ShaderMaterial({ vertexShader: FS_VERT, fragmentShader: frag, uniforms, defines, depthTest: false, depthWrite: false });
}

export function memoryMB() {
  if (!sceneRT) return 0;
  const bpp = hdrType === THREE.HalfFloatType ? 8 : 4, ms = Math.max(1, sceneRT.samples);
  let b = W * H * (bpp + 4) + (sceneRT.samples ? W * H * (bpp + 4) * ms : 0);
  for (const m of mips) b += m.width * m.height * bpp;
  return b / (1024 * 1024);
}

function buildTargets() {
  sceneRT?.dispose(); mips.forEach((m) => m.dispose()); mips = [];
  const samples = ctxRef.q.msaa;
  sceneRT = new THREE.WebGLRenderTarget(W, H, {
    type: hdrType, samples, generateMipmaps: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
    depthTexture: new THREE.DepthTexture(W, H),
  });
  let w = W, h = H;
  for (let i = 0; i < CONFIG.bloom.levels; i++) {
    w = Math.max(1, w >> 1); h = Math.max(1, h >> 1);
    mips.push(new THREE.WebGLRenderTarget(w, h, { type: hdrType, generateMipmaps: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false }));
  }
  composite.uniforms.tScene.value = sceneRT.texture;
  composite.uniforms.tDepth.value = sceneRT.depthTexture;
  composite.uniforms.tBloom.value = mips[0].texture;
  composite.uniforms.uTexel.value.set(1 / W, 1 / H);
}

export function init(ctx) {
  ctxRef = ctx;
  hdrType = ctx.caps.hdr ? THREE.HalfFloatType : THREE.UnsignedByteType;
  const v2 = () => ({ value: new THREE.Vector2() });
  downFirst = makeMat(DOWN, { tSrc: { value: null }, uTexel: v2(), uRect: v2(), uMin: v2(), uMax: v2() }, { KARIS: '' });
  down = makeMat(DOWN, { tSrc: { value: null }, uTexel: v2(), uRect: { value: new THREE.Vector2(1, 1) }, uMin: v2(), uMax: v2() });
  up = makeMat(UP, { tSrc: { value: null }, uTexel: v2() });
  up.blending = THREE.AdditiveBlending;
  composite = makeMat(COMPOSITE, {
    tScene: { value: null }, tDepth: { value: null }, tBloom: { value: null }, tSky: { value: null },
    uScale: { value: new THREE.Vector2(1, 1) }, uTexel: v2(),
    uProjInv: { value: new THREE.Matrix4() }, uCamWorld: { value: new THREE.Matrix4() }, uCamPos: { value: new THREE.Vector3() },
    uFogDensity: { value: CONFIG.fog.density }, uFogFalloff: { value: CONFIG.fog.falloff }, uFogBase: { value: CONFIG.fog.base },
    uFogMaxLum: { value: CONFIG.fog.maxLum }, uFogMip: { value: CONFIG.fog.mip },
    uBloom: { value: CONFIG.bloom.strength }, uBloomNorm: { value: 0.2 }, uExposure: { value: CONFIG.exposure }, uSharpen: { value: CONFIG.sharpen },
    uVignette: { value: CONFIG.vignette }, uFrame: { value: 0 }, uTone: { value: 0 }, uSat: { value: 1 }, uContrast: { value: 0 },
  });
  ctx.post = { CONFIG, memoryMB, setToneMapping: (t) => { CONFIG.toneMapping = t; } };
}

export function resize(w, h) {
  if (w === W && h === H && sceneRT && sceneRT.samples === ctxRef.q.msaa) return;
  W = w; H = h; buildTargets();
}

// render one frame at the given resolution scale (0.5..1)
export function render(scale) {
  const ctx = ctxRef, r = ctx.renderer, cam = ctx.camera;
  if (sceneRT.samples !== ctx.q.msaa) buildTargets();
  const sw = Math.max(64, Math.round((W * scale) / 8) * 8), sh = Math.max(64, Math.round((H * scale) / 8) * 8);
  const sx = Math.min(1, sw / W), sy = Math.min(1, sh / H);
  ctx.stats.renderW = Math.min(sw, W); ctx.stats.renderH = Math.min(sh, H);

  sceneRT.viewport.set(0, 0, Math.min(sw, W), Math.min(sh, H));
  r.setRenderTarget(sceneRT);
  r.clear(true, true, false);
  r.info.reset();
  r.render(ctx.scene, cam);
  ctx.stats.calls = r.info.render.calls; ctx.stats.tris = r.info.render.triangles;

  const useBloom = ctx.state.bloom;
  if (useBloom) {
    const tx = new THREE.Vector2(1 / W, 1 / H);
    downFirst.uniforms.tSrc.value = sceneRT.texture;
    downFirst.uniforms.uTexel.value.copy(tx);
    downFirst.uniforms.uRect.value.set(sx, sy);
    downFirst.uniforms.uMin.value.copy(tx).multiplyScalar(0.5);
    downFirst.uniforms.uMax.value.set(sx - tx.x * 0.5, sy - tx.y * 0.5);
    fsPass(r, downFirst, mips[0]);
    for (let i = 1; i < mips.length; i++) {
      const src = mips[i - 1];
      down.uniforms.tSrc.value = src.texture;
      down.uniforms.uTexel.value.set(1 / src.width, 1 / src.height);
      down.uniforms.uMin.value.set(0.5 / src.width, 0.5 / src.height);
      down.uniforms.uMax.value.set(1 - 0.5 / src.width, 1 - 0.5 / src.height);
      fsPass(r, down, mips[i]);
    }
    for (let i = mips.length - 2; i >= 0; i--) {
      const src = mips[i + 1];
      up.uniforms.tSrc.value = src.texture;
      up.uniforms.uTexel.value.set(1 / src.width, 1 / src.height);
      fsPass(r, up, mips[i]);
    }
  }

  const u = composite.uniforms;
  u.tSky.value = ctx.envCube || ctx.skyCube;
  u.uScale.value.set(sx, sy);
  u.uProjInv.value.copy(cam.projectionMatrixInverse);
  u.uCamWorld.value.copy(cam.matrixWorld);
  u.uCamPos.value.copy(cam.position);
  u.uBloom.value = useBloom ? CONFIG.bloom.strength : 0;
  u.uBloomNorm.value = 1 / mips.length;
  u.uExposure.value = CONFIG.exposure;
  u.uSharpen.value = CONFIG.sharpen + (1 - scale) * 0.6;
  u.uTone.value = CONFIG.toneMapping === 'agx' ? 1 : CONFIG.toneMapping === 'neutral' ? 2 : CONFIG.toneMapping === 'linear' ? 3 : 0;
  u.uSat.value = CONFIG.grade.saturation; u.uContrast.value = CONFIG.grade.contrast;
  u.uVignette.value = CONFIG.vignette;
  u.uFogDensity.value = CONFIG.fog.density; u.uFogFalloff.value = CONFIG.fog.falloff; u.uFogBase.value = CONFIG.fog.base;
  u.uFogMaxLum.value = CONFIG.fog.maxLum; u.uFogMip.value = CONFIG.fog.mip;
  u.uFrame.value = frame++ % 64;
  fsPass(r, composite, null);
}

// compile every post program up front (no first-frame hitch)
export function warm() {
  const r = ctxRef.renderer;
  const prev = ctxRef.state.bloom; ctxRef.state.bloom = true;
  render(1);
  ctxRef.state.bloom = prev;
  r.setRenderTarget(null);
}
