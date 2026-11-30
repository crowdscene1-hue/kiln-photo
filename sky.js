// sky.js — clear-day sky matched to the photo: an HDR gradient read off the photo's sky column,
// volumetric cumulus where the photo has them (clouds.js), the sun, image lighting (PMREM) and the sun shadow.
import * as THREE from 'three';
import * as Clouds from './clouds.js';

export const CONFIG = {
  // elevation (deg) -> linear colour, sampled from the photo's cloud-free sky column (x = 950)
  gradient: [
    [-5, [0.30, 0.52, 0.82]], [0.4, [0.31, 0.533, 0.838]], [1.7, [0.181, 0.451, 0.863]], [3.1, [0.104, 0.352, 0.814]],
    [4.4, [0.069, 0.292, 0.775]], [5.8, [0.044, 0.227, 0.665]], [7.2, [0.032, 0.191, 0.584]],
  ],
  // clouds (R1–R2.1 2D blobs, kept for reference; R2.2 volumes take their outlines from ref/cloud_footprint.png): photo pixel centre, radius in px, vertical squash, density
  clouds: [
    [150, 255, 75, 0.42, 1.0], [330, 262, 85, 0.36, 0.95], [520, 268, 60, 0.33, 0.8], [690, 273, 42, 0.3, 0.7], [790, 276, 30, 0.3, 0.55],
    [1180, 232, 52, 0.5, 0.85], [1290, 214, 110, 0.55, 1.0], [1420, 204, 92, 0.5, 1.0], [1535, 222, 58, 0.45, 0.85],
    [165, 45, 34, 0.45, 0.6], [290, 76, 52, 0.4, 0.7], [190, 152, 36, 0.4, 0.55], [1050, 133, 30, 0.45, 0.6],
  ],
  cloudTop: [0.80, 0.81, 0.88], cloudBase: [0.42, 0.48, 0.62],
};
export const ASSUMED = {
  zenith: [[15, [0.022, 0.15, 0.50]], [35, [0.015, 0.11, 0.40]], [90, [0.012, 0.09, 0.34]]],
  sun: { elevation: 27, azimuthFromView: 126, intensity: 8.67, color: [1.076, 1.0, 1.055] },   // strength and colour fitted to sunlit vs shadowed asphalt (tools/lightfit.py)
  bounce: { color: [1.0, 0.92, 0.8], intensity: 0.735 },   // light bounced off the sunlit road and grass into shadows (fitted)  // direction fitted to the photo's car shadow (tools/sunfit.py): low, behind-right of the car
  envIntensity: 1.207,   // sky light, fitted with the sun (tools/lightfit.py)
  ground: [0.07, 0.075, 0.06],                   // what the lower half of the reflections sees (asphalt and grass in sun)
  shadow: { extent: 22, map: 2048, bias: -0.00015, normalBias: 0.02, radius: 2 },
};

const SKY_VERT = /* glsl */`varying vec3 vDir; void main(){ vDir = normalize((modelMatrix * vec4(position, 0.0)).xyz); vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0); gl_Position = p.xyww; }`;
function skyFrag(nGrad, nClouds) {
  return /* glsl */`
uniform float uGE[${nGrad}]; uniform vec3 uGC[${nGrad}];
uniform sampler2D tCloud, tSkyCloud; uniform mat3 uCloudView; uniform vec2 uCloudTan; uniform float uSkyClouds;
uniform sampler2D tKPhoto; uniform mat4 uKVP; uniform float uKOn, uKEdge, uKExpo; uniform vec3 uKPos; uniform vec4 uKSim;   // Kiln Photo: the photo's own sky inside its frame
vec3 kNeutralSky(vec3 color){ color *= uKExpo; const float S = 0.76, D = 0.15; float x = min(color.r, min(color.g, color.b)); color -= x < 0.08 ? x - 6.25 * x * x : 0.04;
  float peak = max(color.r, max(color.g, color.b)); if (peak < S) return color; const float d = 1.0 - S; float np = 1.0 - d * d / (peak + d - S); color *= np / peak; return mix(color, vec3(np), 1.0 - 1.0 / (D * (peak - np) + 1.0)); }
uniform vec3 uSunDir, uSunColor, uCloudTop, uCloudBase, uGround; uniform float uSunDisc, uClouds, uGroundMix;
varying vec3 vDir;
vec3 grad(float e){
  vec3 c = uGC[0];
  for (int i = 1; i < ${nGrad}; i++){ float t = clamp((e - uGE[i - 1]) / (uGE[i] - uGE[i - 1]), 0.0, 1.0); c = e > uGE[i - 1] ? mix(uGC[i - 1], uGC[i], t) : c; }
  return c;
}
void main(){
  vec3 d = normalize(vDir);
  float e = degrees(asin(clamp(d.y, -1.0, 1.0)));
  vec3 col = grad(e);
  float mu = dot(d, uSunDir);
  col += uSunColor * (0.06 * pow(max(mu, 0.0), 8.0) + 0.02 * pow(max(mu, 0.0), 2.0));
  col += uSunColor * uSunDisc * smoothstep(0.99995, 0.99999, mu) * 40.0;
  if (uClouds > 0.5){   // volumetric clouds, marched once per sun change (clouds.js): the photo's own in its view, a cumulus layer elsewhere
    vec4 cl = vec4(0.0, 0.0, 0.0, 1.0); float w = 0.0;
    vec3 cv = uCloudView * d;
    if (cv.z < 0.0){
      vec2 cuv = vec2(cv.x / (-cv.z * uCloudTan.x), cv.y / (-cv.z * uCloudTan.y)) * 0.5 + 0.5;
      if (cuv.x > 0.0 && cuv.x < 1.0 && cuv.y > 0.0 && cuv.y < 1.0){ cl = texture2D(tCloud, cuv); vec2 e = min(cuv, 1.0 - cuv); w = smoothstep(0.0, 0.08, min(e.x, e.y)); }
    }
    if (uSkyClouds > 0.5 && w < 1.0){
      vec4 cs = texture2D(tSkyCloud, vec2(atan(d.x, -d.z) / 6.2831853 + 0.5, asin(clamp(d.y, -1.0, 1.0)) / 3.14159265 + 0.5));
      cl = mix(cs, cl, w);
    }
    col = col * cl.a + cl.rgb;
  }
  col = mix(col, uGround, uGroundMix * smoothstep(0.0, -4.0, e));
  if (uKOn > 0.5){   // Kiln Photo: the post pass is a pass-through, so the generated sky is tone-mapped here and the photo shown as is
    col = kNeutralSky(col);
    vec4 pc = uKVP * vec4(cameraPosition + d * 30000.0, 1.0);
    if (pc.w > 0.0){
      vec2 puv = pc.xy / pc.w * 0.5 + 0.5;
      vec2 eg = smoothstep(vec2(0.0), vec2(uKEdge), puv) * smoothstep(vec2(0.0), vec2(uKEdge), 1.0 - puv);
      float exact = 1.0 - smoothstep(uKSim.z, uKSim.w, distance(cameraPosition, uKPos));   // hard frame edge at the photo's spot
      if (puv.x > 0.0 && puv.x < 1.0 && puv.y > 0.0 && puv.y < 1.0) col = mix(col, texture2D(tKPhoto, puv).rgb, mix(eg.x * eg.y, 1.0, exact));
    }
  }
  gl_FragColor = vec4(col, 1.0);
}`;
}

let cloudsReady = null;
let ctxRef, dome, domeMat, envScene, pmrem, envRT = null, fogRT, fogCam, sunLight, nG = 0, nC = 0;
const sunDir = new THREE.Vector3();

// inverse of the Khronos PBR Neutral curve (approximate: ignores its small highlight desaturation)
export function invNeutral([r, g, b]) {
  const S = 0.76, d = 0.24, peak = Math.max(r, g, b);
  let k = 1;
  if (peak > S) { const np = Math.min(peak, 0.985); k = (d * d / (1 - np) - d + S) / np; }
  const m = Math.min(r, g, b), off = m < 0.04 ? Math.sqrt(Math.max(m, 0) / 6.25) - m : 0.04;
  return [r * k + off, g * k + off, b * k + off];
}
function makeDome(ctx) {
  const G = [...CONFIG.gradient, ...ASSUMED.zenith].map(([e, c]) => [e, invNeutral(c)]);
  nG = G.length; nC = CONFIG.clouds.length;
  const cam = ctx.layout.cam;
  cloudsReady = Clouds.init(ctx);
  const cs = Clouds.sampler();
  domeMat = new THREE.ShaderMaterial({
    vertexShader: SKY_VERT, fragmentShader: skyFrag(G.length, CONFIG.clouds.length),
    uniforms: {
      uGE: { value: G.map((g) => g[0]) }, uGC: { value: G.map((g) => new THREE.Vector3(...g[1])) },
      tCloud: { value: cs.texture }, tSkyCloud: { value: cs.sky }, uSkyClouds: { value: 1 },
      tKPhoto: { value: null }, uKVP: { value: new THREE.Matrix4() }, uKOn: { value: 0 }, uKEdge: { value: 0.012 }, uKExpo: { value: 1 }, uKPos: { value: new THREE.Vector3() }, uKSim: { value: new THREE.Vector4() }, uCloudView: { value: cs.view }, uCloudTan: { value: cs.tan },
      uSunDir: { value: sunDir }, uSunColor: { value: new THREE.Vector3(...ASSUMED.sun.color) },
      uCloudTop: { value: new THREE.Vector3(...invNeutral(CONFIG.cloudTop)) }, uCloudBase: { value: new THREE.Vector3(...invNeutral(CONFIG.cloudBase)) },
      uSunDisc: { value: 1 }, uClouds: { value: 1 }, uGround: { value: new THREE.Vector3(...ASSUMED.ground) }, uGroundMix: { value: 0 },
    },
    side: THREE.BackSide, depthWrite: false, depthTest: true,
  });
  dome = new THREE.Mesh(new THREE.SphereGeometry(1, 64, 32), domeMat);
  dome.frustumCulled = false; dome.renderOrder = -1000; dome.name = 'sky';
  dome.onBeforeRender = (r, s, c) => { dome.position.copy(c.position); dome.scale.setScalar(c.far * 0.9); dome.updateMatrixWorld(); };
  ctx.scene.add(dome);
}

function bakeLighting(ctx) {
  const r = ctx.renderer, prevClear = r.autoClear;
  r.autoClear = true;
  // image lighting from the same sky (no disc: the sun light does that)
  const envMat = domeMat.clone(); envMat.uniforms = THREE.UniformsUtils.clone(domeMat.uniforms);
  envMat.uniforms.uSunDisc.value = 0; envMat.uniforms.uSunDir.value = sunDir; envMat.uniforms.uGroundMix.value = 1;
  envMat.uniforms.tCloud.value = domeMat.uniforms.tCloud.value;   // render-target textures do not survive cloneUniforms
  envMat.uniforms.tSkyCloud.value = domeMat.uniforms.tSkyCloud.value; envMat.uniforms.uSkyClouds.value = 0;
  envMat.uniforms.uKOn = { value: 0 };   // image lighting and haze stay Kiln's own sky   // image lighting from the sky alone, as the guide's section 04
  const m = new THREE.Mesh(new THREE.SphereGeometry(100, 64, 32), envMat);
  envScene = new THREE.Scene(); envScene.add(m);
  pmrem = pmrem || new THREE.PMREMGenerator(r);
  if (envRT) envRT.dispose();
  envRT = pmrem.fromScene(envScene, 0, 0.5, 300);
  ctx.scene.environment = envRT.texture;
  ctx.scene.environmentIntensity = ASSUMED.envIntensity;
  if (ctx.car && ctx.car.refreshEnv) ctx.car.refreshEnv();   // the car paint holds its own reference to the environment
  // low-res cube for the fog colour (aerial perspective takes the sky colour along each view ray)
  if (!fogRT) { fogRT = new THREE.WebGLCubeRenderTarget(128, { type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, depthBuffer: false }); fogCam = new THREE.CubeCamera(1, 500, fogRT); }
  envMat.uniforms.uClouds.value = 0; envMat.uniforms.uGroundMix.value = 0;
  fogCam.update(r, envScene);
  envMat.uniforms.uClouds.value = 1;
  ctx.envCube = fogRT.texture; ctx.skyCube = fogRT.texture;
  r.autoClear = prevClear;
}

export function setSun(elevationDeg, azimuthFromViewDeg = ASSUMED.sun.azimuthFromView) {
  ASSUMED.sun.elevation = elevationDeg; ASSUMED.sun.azimuthFromView = azimuthFromViewDeg;
  const el = THREE.MathUtils.degToRad(elevationDeg), az = THREE.MathUtils.degToRad(azimuthFromViewDeg);
  // azimuth measured from the reference view direction (-Z), positive to the right (+X)
  sunDir.set(Math.cos(el) * Math.sin(az), Math.sin(el), -Math.cos(el) * Math.cos(az)).normalize();
  const s = Math.sin(el), warm = smoothstep(0.05, 0.5, s);
  ctxRef.sun.dir.copy(sunDir);
  ctxRef.sun.color.setRGB(1.0, 0.62 + 0.35 * warm, 0.42 + 0.5 * warm).multiply(new THREE.Color(...ASSUMED.sun.color));
  ctxRef.sun.intensity = ASSUMED.sun.intensity * smoothstep(-0.02, 0.15, s);
  sunLight.color.copy(ctxRef.sun.color); sunLight.intensity = ctxRef.sun.intensity;
  Clouds.bake(sunDir, ctxRef.sun.color, ctxRef.sun.intensity);   // the clouds' light follows the sun
  bakeLighting(ctxRef);
  placeShadow(true);
  if (ctxRef.farShadow) ctxRef.farShadow.refresh();   // the landscape's shadows follow the sun
}
function smoothstep(a, b, x) { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); }

const lastCenter = new THREE.Vector3(1e9, 0, 0);
function placeShadow(force) {
  const ctx = ctxRef, S = ASSUMED.shadow;
  const c = (ctx.photo || ctx.photoView) ? new THREE.Vector3(ctx.layout.CONFIG.car.x, 0, ctx.layout.CONFIG.car.z) : ctx.camera.position.clone().add(new THREE.Vector3(0, 0, -10).applyQuaternion(ctx.camera.quaternion));
  c.y = 0;
  if (!force && c.distanceTo(lastCenter) < 6) return;
  const fwd = sunDir.clone().negate(), right = new THREE.Vector3().crossVectors(fwd, new THREE.Vector3(0, 1, 0)).normalize(), up = new THREE.Vector3().crossVectors(right, fwd).normalize();
  const texel = (2 * S.extent) / S.map;
  const snapped = right.clone().multiplyScalar(Math.round(c.dot(right) / texel) * texel).addScaledVector(up, Math.round(c.dot(up) / texel) * texel).addScaledVector(fwd, c.dot(fwd));
  sunLight.target.position.copy(snapped); sunLight.position.copy(snapped).addScaledVector(sunDir, 120);
  sunLight.target.updateMatrixWorld(); sunLight.updateMatrixWorld();
  lastCenter.copy(c);
  ctx.renderer.shadowMap.needsUpdate = true;
  ctx.stats.shadowRenders = (ctx.stats.shadowRenders || 0) + 1;
}

// Kiln Photo (project.js): the dome shares the projector's uniforms, so the photo's sky shows inside its frame
export function enableProjection(u) {
  ['tKPhoto', 'uKVP', 'uKOn', 'uKEdge', 'uKExpo', 'uKPos', 'uKSim'].forEach((k) => { domeMat.uniforms[k] = u[k]; });
  domeMat.needsUpdate = true;
}

export async function init(ctx) {
  ctxRef = ctx;
  ctx.sun = { dir: new THREE.Vector3(), color: new THREE.Color(), intensity: 1 };
  makeDome(ctx);
  sunLight = new THREE.DirectionalLight(0xffffff, 1);
  sunLight.castShadow = true;
  const S = ASSUMED.shadow, sc = sunLight.shadow.camera;
  sc.left = -S.extent; sc.right = S.extent; sc.top = S.extent; sc.bottom = -S.extent; sc.near = 1; sc.far = 300;
  sunLight.shadow.mapSize.set(S.map, S.map); sunLight.shadow.bias = S.bias; sunLight.shadow.normalBias = S.normalBias; sunLight.shadow.radius = S.radius;
  ctx.scene.add(sunLight, sunLight.target);
  const bounce = new THREE.AmbientLight(new THREE.Color(...ASSUMED.bounce.color), ASSUMED.bounce.intensity); bounce.name = 'bounce';
  ctx.scene.add(bounce);
  await cloudsReady;   // the photo's cloud outlines, before the first bake
  setSun(ASSUMED.sun.elevation, ASSUMED.sun.azimuthFromView);
  ctx.sky = { setSun, enableProjection, CONFIG, ASSUMED, refreshShadow: () => placeShadow(true), material: domeMat };
}
export function update() { placeShadow(false); }
