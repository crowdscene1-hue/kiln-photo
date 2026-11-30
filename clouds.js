// clouds.js — volumetric cumulus, lit the way real clouds are.
// Shape: each cloud outline in the photo (ref/cloud_footprint.png, tools/cloudmask.py) is inflated into a volume
// of water droplets 12 km away, thick in the middle of the outline and thin at its edges, its surface broken into
// billows by 3D noise.
// Light: ray marching through that volume. Sunlight is dimmed on its way in (Beer–Lambert), scattered towards the
// eye by a Henyey–Greenstein phase (strong forward lobe, weak back lobe) with four octaves of multiple scattering
// (Wrenninge's approximation: each octave 0.6 as strong, 0.35 as dimmed, half as directional); sky light comes from above and ground
// light from below, each dimmed by the cloud above or below the point.
// The clouds are kilometres away and the sun is fixed, so the march runs once per sun change into a texture that
// covers the photo's view with margins at about the photo's pixel density; the sky dome samples it every frame.
import * as THREE from 'three';

export const CONFIG = {
  footprint: './ref/cloud_footprint.png',   // edge distance of the photo's clouds (full-res px × 4, half resolution)
  bake: { width: 2304, height: 1152, fovV: 26, strips: 8 },   // fovV 26° (photo 21.4°) at the photo's pixel density
  distance: 12000,                          // m to the clouds
  // the rest of the sky (the user's guide, section 03): a layer of fair-weather cumulus all round, 1,200–2,500 m up,
  // so reflections and other views see clouds overhead and behind; baked as a 360° map (azimuth × elevation)
  sky: { width: 1024, height: 512, base: 1200, top: 2500, steps: 96, maxDist: 30000, strips: 4 },   // 96 marching steps (guide section 07)
};
export const ASSUMED = {
  sigma: 0.1,                  // extinction per metre at full density (cumulus: mean free path about 10 m)
  sunGain: 7.0, ambGain: 0.4,  // sunlight and sky light on the cloud (scripts/cloudcheck.py: cloud L* about 49 / 83 / 91 at the 10/50/90th percentiles vs photo 43 / 82 / 92)
  ambTop: [0.70, 0.72, 0.78],  // sky light from above (the photo's clouds are white, not blue)
  ambBot: [0.30, 0.31, 0.32],  // light from the ground below
  inflate: 3.0, minDepth: 3,   // half-depth behind a pixel = (edge distance px + minDepth) × metres per px × inflate
  billow: 70, detail: 24,      // noise scales, m: cauliflower billows and their edge detail
  erosion: 1.4, fill: 3.0,     // density = depth shape × fill − (1 − billow noise) × erosion
  steps: 96,                   // guide section 07: 96–128 marching steps for the final image
  sky: { cover: 0.38, coverScale: 2600, billow: 260, worley: 90, erosion: 0.9, fill: 2.4, sigma: 0.06, haze: 22000 },   // layer: share of sky covered, patch size (m), noise scales (m), extinction /m, fade distance (m)
};

const VERT = /* glsl */`varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;
const FRAG = /* glsl */`
precision highp float;
uniform sampler2D tFoot;
uniform mat3 uRot, uRotInv; uniform vec2 uTan, uPhotoTan;
uniform vec3 uSunDir, uSunCol, uAmbTop, uAmbBot;
uniform float uD, uMpp, uSigma, uSunGain, uAmbGain, uInflate, uMinDepth, uBillow, uDetail, uErosion, uFill;
varying vec2 vUv;
float h31(vec3 p){ p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
float vn(vec3 p){ vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(h31(i), h31(i + vec3(1,0,0)), f.x), mix(h31(i + vec3(0,1,0)), h31(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(h31(i + vec3(0,0,1)), h31(i + vec3(1,0,1)), f.x), mix(h31(i + vec3(0,1,1)), h31(i + vec3(1,1,1)), f.x), f.y), f.z); }
float fbm4(vec3 p){ float s = 0.0, a = 0.5; for (int i = 0; i < 4; i++){ s += a * vn(p); p = p * 2.02 + vec3(1.7, 9.2, 3.1); a *= 0.5; } return s / 0.9375; }
float fbm2(vec3 p){ return (vn(p) * 0.5 + vn(p * 2.03 + 5.3) * 0.25) / 0.75; }
// the photo's cloud outline seen through p: edge distance (full-res px), and p's distance from the camera
float foot(vec3 p, out float tC){
  vec3 v = uRotInv * p; tC = length(v);
  if (v.z > -1.0) return 0.0;
  vec2 uv = vec2(v.x / (-v.z * uPhotoTan.x), v.y / (-v.z * uPhotoTan.y)) * 0.5 + 0.5;
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) return 0.0;
  return texture2D(tFoot, uv).r * 63.75;
}
float density(vec3 p, bool fine){
  float tC, E = foot(p, tC);
  if (E < 0.1) return 0.0;
  float hd = (E + uMinDepth) * uMpp * uInflate;
  float s = 1.0 - abs(tC - uD) / hd;                 // lens: deepest in the middle of the outline
  if (s <= 0.0) return 0.0;
  float d = s * uFill - (1.0 - (fine ? fbm4(p / uBillow) : fbm2(p / uBillow))) * uErosion;
  if (fine && d > -0.2 && d < 0.6) d -= (1.0 - fbm2(p / uDetail)) * 0.35;
  return clamp(d, 0.0, 1.0) * smoothstep(0.1, 0.9, E);
}
float hg(float mu, float g){ float g2 = g * g; return (1.0 - g2) / (12.566371 * pow(max(1.0 + g2 - 2.0 * g * mu, 1e-4), 1.5)); }
void main(){
  vec2 ndc = vUv * 2.0 - 1.0;
  vec3 rd = normalize(uRot * vec3(ndc.x * uTan.x, ndc.y * uTan.y, -1.0));
  float tC, E = foot(rd * uD, tC);
  if (E < 0.1){ gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0); return; }
  float hd = (E + uMinDepth) * uMpp * uInflate, t0 = uD - hd, t1 = uD + hd;
  float mu = dot(rd, uSunDir);
  float ph[4]; float g = 1.0; for (int o = 0; o < 4; o++){ ph[o] = mix(hg(mu, 0.75 * g), hg(mu, -0.25 * g), 0.3); g *= 0.5; }
  float dt = (t1 - t0) / ${ASSUMED.steps}.0;
  float t = t0 + dt * h31(vec3(gl_FragCoord.xy, 7.0));
  float T = 1.0; vec3 L = vec3(0.0);
  for (int i = 0; i < ${ASSUMED.steps}; i++){
    if (t > t1 || T < 0.004) break;
    vec3 p = rd * t;
    float dd = density(p, true);
    if (dd > 0.002){
      float tau = 0.0, ls = 16.0, lt = 0.0;   // optical depth towards the sun, 6 growing steps (about 550 m)
      for (int j = 0; j < 6; j++){ lt += ls; tau += uSigma * density(p + uSunDir * (lt - ls * 0.5), false) * ls; ls *= 1.7; }
      float up = 0.0, dn = 0.0;               // and straight up and down, for sky and ground light
      for (int j = 1; j <= 3; j++){ float s = 12.0 * float(j * j); up += density(p + vec3(0.0, s, 0.0), false); dn += density(p - vec3(0.0, s, 0.0), false); }
      float ms = 0.0, a = 1.0, b = 1.0; for (int o = 0; o < 4; o++){ ms += a * ph[o] * exp(-tau * b); a *= 0.6; b *= 0.35; }
      vec3 sun = uSunCol * uSunGain * ms;
      vec3 amb = uAmbGain * (uAmbTop * exp(-uSigma * up * 8.0) + uAmbBot * exp(-uSigma * dn * 8.0));   // light scattered round inside the cloud keeps its core from going grey
      float Ts = exp(-uSigma * dd * dt);
      L += T * (sun + amb) * (1.0 - Ts);   // energy-conserving step (scattering albedo 1)
      T *= Ts;
    }
    t += dt;
  }
  gl_FragColor = vec4(L, T);
}`;


// the 360° cumulus layer: coverage from 2D noise, a flat base and a rounded top, 3D FBM billows, Worley erosion
const FRAG_SKY = /* glsl */`
precision highp float;
uniform vec3 uSunDir, uSunCol, uAmbTop, uAmbBot;
uniform float uSigma, uSunGain, uAmbGain, uBase, uTop, uCover, uCoverScale, uBillow, uWorley, uErosion, uFill, uMaxDist, uHaze;
varying vec2 vUv;
float h31(vec3 p){ p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
float vn(vec3 p){ vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(h31(i), h31(i + vec3(1,0,0)), f.x), mix(h31(i + vec3(0,1,0)), h31(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(h31(i + vec3(0,0,1)), h31(i + vec3(1,0,1)), f.x), mix(h31(i + vec3(0,1,1)), h31(i + vec3(1,1,1)), f.x), f.y), f.z); }
float fbm4(vec3 p){ float s = 0.0, a = 0.5; for (int i = 0; i < 4; i++){ s += a * vn(p); p = p * 2.02 + vec3(1.7, 9.2, 3.1); a *= 0.5; } return s / 0.9375; }
float fbm2(vec3 p){ return (vn(p) * 0.5 + vn(p * 2.03 + 5.3) * 0.25) / 0.75; }
float worley(vec3 p){ vec3 i = floor(p), f = fract(p); float d = 1.0;
  for (int z = -1; z <= 1; z++) for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++){
    vec3 o = vec3(float(x), float(y), float(z)), r = o + vec3(h31(i + o), h31(i + o + 17.1), h31(i + o + 31.7)) - f; d = min(d, dot(r, r)); }
  return sqrt(d); }
float cover(vec2 xz){ vec3 q = vec3(xz / uCoverScale, 0.5); float n = (vn(q) * 0.5 + vn(q * 2.1 + 3.7) * 0.3 + vn(q * 4.3 + 9.1) * 0.2);
  return smoothstep(1.0 - uCover - 0.06, 1.0 - uCover + 0.14, n); }
float density(vec3 p, bool fine, out float hf){
  hf = (p.y - uBase) / (uTop - uBase);
  if (hf <= 0.0 || hf >= 1.0) return 0.0;
  float c = cover(p.xz); if (c <= 0.0) return 0.0;
  float s = c * smoothstep(0.0, 0.07, hf) * (1.0 - smoothstep(0.2 + 0.6 * c, 1.0, hf));   // flat base; thicker patches tower higher
  float d = s * uFill - (1.0 - (fine ? fbm4(p / uBillow) : fbm2(p / uBillow))) * uErosion;
  if (fine && d > -0.2 && d < 0.6) d -= worley(p / uWorley) * 0.4;   // Worley erosion: cauliflower edges
  return clamp(d, 0.0, 1.0);
}
float hg(float mu, float g){ float g2 = g * g; return (1.0 - g2) / (12.566371 * pow(max(1.0 + g2 - 2.0 * g * mu, 1e-4), 1.5)); }
void main(){
  float az = (vUv.x - 0.5) * 6.2831853, el = (vUv.y - 0.5) * 3.14159265;
  vec3 rd = vec3(sin(az) * cos(el), sin(el), -cos(az) * cos(el));
  if (rd.y < 0.015){ gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0); return; }
  float t0 = uBase / rd.y, t1 = min(uTop / rd.y, t0 + 12000.0);
  if (t0 > uMaxDist){ gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0); return; }
  float mu = dot(rd, uSunDir);
  float ph[4]; float g = 1.0; for (int o = 0; o < 4; o++){ ph[o] = mix(hg(mu, 0.75 * g), hg(mu, -0.25 * g), 0.3); g *= 0.5; }
  float dt = (t1 - t0) / ${CONFIG.sky.steps}.0, t = t0 + dt * h31(vec3(gl_FragCoord.xy, 3.0));
  float T = 1.0; vec3 L = vec3(0.0);
  for (int i = 0; i < ${CONFIG.sky.steps}; i++){
    if (t > t1 || T < 0.004) break;
    vec3 p = rd * t; float hf;
    float dd = density(p, true, hf);
    if (dd > 0.002){
      float tau = 0.0, ls = 25.0, lt = 0.0, hl;
      for (int j = 0; j < 6; j++){ lt += ls; tau += uSigma * density(p + uSunDir * (lt - ls * 0.5), false, hl) * ls; ls *= 1.8; }
      float ms = 0.0, a = 1.0, b = 1.0; for (int o = 0; o < 4; o++){ ms += a * ph[o] * exp(-tau * b); a *= 0.6; b *= 0.35; }
      vec3 amb = uAmbGain * mix(uAmbBot, uAmbTop, hf) * (0.55 + 0.45 * hf);
      float Ts = exp(-uSigma * dd * dt);
      L += T * (uSunCol * uSunGain * ms + amb) * (1.0 - Ts);
      T *= Ts;
    }
    t += dt;
  }
  float f = exp(-t0 / uHaze);   // far clouds fade into the horizon haze
  gl_FragColor = vec4(L * f, mix(1.0, T, f));
}`;
let skyRT = null, skyMat = null, skyQuad = null;
let rt = null, mat = null, quad = null, ortho = null, bakeCam = null, ctxRef = null, ready = null;

function build(ctx) {
  const B = CONFIG.bake, cam = ctx.layout.cam, R = ctx.layout.CONFIG.ref;
  const tanP = Math.tan(THREE.MathUtils.degToRad(R.fovV / 2)), f = (R.height / 2) / tanP;
  bakeCam = new THREE.PerspectiveCamera(B.fovV, B.width / B.height, 1, 10);
  bakeCam.quaternion.copy(cam.quaternion); bakeCam.updateMatrixWorld(true);
  const rot = new THREE.Matrix3().setFromMatrix4(bakeCam.matrixWorld), tanV = Math.tan(THREE.MathUtils.degToRad(B.fovV / 2));
  mat = new THREE.ShaderMaterial({
    vertexShader: VERT, fragmentShader: FRAG, depthTest: false, depthWrite: false,
    uniforms: {
      tFoot: { value: null },
      uRot: { value: rot }, uRotInv: { value: rot.clone().transpose() },
      uTan: { value: new THREE.Vector2(tanV * B.width / B.height, tanV) }, uPhotoTan: { value: new THREE.Vector2(tanP * R.width / R.height, tanP) },
      uD: { value: CONFIG.distance }, uMpp: { value: CONFIG.distance / f },
      uSunDir: { value: new THREE.Vector3(0, 1, 0) }, uSunCol: { value: new THREE.Vector3(1, 1, 1) },
      uAmbTop: { value: new THREE.Vector3() }, uAmbBot: { value: new THREE.Vector3() },
      uSigma: { value: 0 }, uSunGain: { value: 0 }, uAmbGain: { value: 0 }, uInflate: { value: 1 }, uMinDepth: { value: 0 },
      uBillow: { value: 1 }, uDetail: { value: 1 }, uErosion: { value: 0 }, uFill: { value: 0 },
    },
  });
  quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat); quad.frustumCulled = false;
  ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  rt = new THREE.WebGLRenderTarget(B.width, B.height, { type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false, depthBuffer: false });
  rt.texture.name = 'clouds';
  const S = CONFIG.sky;
  skyMat = new THREE.ShaderMaterial({
    vertexShader: VERT, fragmentShader: FRAG_SKY, depthTest: false, depthWrite: false,
    uniforms: {
      uSunDir: { value: new THREE.Vector3(0, 1, 0) }, uSunCol: { value: new THREE.Vector3(1, 1, 1) }, uAmbTop: { value: new THREE.Vector3() }, uAmbBot: { value: new THREE.Vector3() },
      uSigma: { value: 0 }, uSunGain: { value: 0 }, uAmbGain: { value: 0 }, uBase: { value: S.base }, uTop: { value: S.top }, uCover: { value: 0 }, uCoverScale: { value: 1 },
      uBillow: { value: 1 }, uWorley: { value: 1 }, uErosion: { value: 0 }, uFill: { value: 0 }, uMaxDist: { value: S.maxDist }, uHaze: { value: 1 },
    },
  });
  skyQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), skyMat); skyQuad.frustumCulled = false;
  skyRT = new THREE.WebGLRenderTarget(S.width, S.height, { type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false, depthBuffer: false, wrapS: THREE.RepeatWrapping });
  skyRT.texture.name = 'clouds-360';
  ready = new THREE.TextureLoader().loadAsync(CONFIG.footprint).then((t) => {
    t.colorSpace = THREE.NoColorSpace; t.minFilter = THREE.LinearFilter; t.magFilter = THREE.LinearFilter; t.generateMipmaps = false;
    mat.uniforms.tFoot.value = t;
  }).catch((e) => console.warn('clouds: no footprint at', CONFIG.footprint, e && e.message));
}

// march the clouds for the current sun (world direction, linear colour, intensity)
export function bake(sunDir, sunColor, intensity) {
  const ctx = ctxRef, r = ctx.renderer, A = ASSUMED, U = mat.uniforms, B = CONFIG.bake;
  U.uSunDir.value.copy(sunDir); U.uSunCol.value.set(sunColor.r * intensity, sunColor.g * intensity, sunColor.b * intensity);
  U.uAmbTop.value.set(...A.ambTop); U.uAmbBot.value.set(...A.ambBot);
  U.uSigma.value = A.sigma; U.uSunGain.value = A.sunGain / 8.67; U.uAmbGain.value = A.ambGain;
  U.uInflate.value = A.inflate; U.uMinDepth.value = A.minDepth; U.uBillow.value = A.billow; U.uDetail.value = A.detail; U.uErosion.value = A.erosion; U.uFill.value = A.fill;
  const prevRT = r.getRenderTarget(), prevAuto = r.autoClear, t0 = performance.now();
  r.autoClear = false;
  if (!U.tFoot.value) { const cc = r.getClearColor(new THREE.Color()), ca = r.getClearAlpha(); r.setRenderTarget(rt); r.setClearColor(0x000000, 1); r.clear(true, false, false); r.setClearColor(cc, ca); }   // no footprint: empty sky
  else {
    const h = Math.ceil(B.height / B.strips);   // strips: short draws, no GPU watchdog on weak hardware
    for (let s = 0; s < B.strips; s++) { rt.scissor.set(0, s * h, B.width, h); rt.scissorTest = true; r.setRenderTarget(rt); r.render(quad, ortho); }
    rt.scissorTest = false;
  }
  const K = A.sky, KU = skyMat.uniforms, S = CONFIG.sky;   // the 360° layer, lit by the same sun and sky
  KU.uSunDir.value.copy(sunDir); KU.uSunCol.value.copy(U.uSunCol.value); KU.uAmbTop.value.copy(U.uAmbTop.value); KU.uAmbBot.value.copy(U.uAmbBot.value);
  KU.uSunGain.value = U.uSunGain.value; KU.uAmbGain.value = U.uAmbGain.value; KU.uSigma.value = K.sigma; KU.uCover.value = K.cover; KU.uCoverScale.value = K.coverScale;
  KU.uBillow.value = K.billow; KU.uWorley.value = K.worley; KU.uErosion.value = K.erosion; KU.uFill.value = K.fill; KU.uHaze.value = K.haze;
  const hs = Math.ceil(S.height / S.strips);
  for (let s = 0; s < S.strips; s++) { skyRT.scissor.set(0, s * hs, S.width, hs); skyRT.scissorTest = true; r.setRenderTarget(skyRT); r.render(skyQuad, ortho); }
  skyRT.scissorTest = false;
  r.setRenderTarget(prevRT); r.autoClear = prevAuto;
  ctx.stats.cloudBakeMs = Math.round(performance.now() - t0);
}

// what the sky dome needs to sample the baked clouds
export function sampler() {
  const B = CONFIG.bake, tanV = Math.tan(THREE.MathUtils.degToRad(B.fovV / 2));
  return { texture: rt.texture, sky: skyRT.texture, view: new THREE.Matrix3().setFromMatrix4(bakeCam.matrixWorld).transpose(), tan: new THREE.Vector2(tanV * B.width / B.height, tanV) };
}

export function init(ctx) { ctxRef = ctx; build(ctx); ctx.clouds = { bake, sampler, CONFIG, ASSUMED, target: rt, get skyTarget() { return skyRT; } }; return ready; }
