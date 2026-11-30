// farshadow.js — sun shadows for the distant landscape. Kiln's regular sun shadow map is sharp but covers only
// the ground around the car (sky.js ASSUMED.shadow.extent). This renders the static world once from the sun into
// a coarse map covering the whole view (hills, the road ahead, the valley), so the hillside throws its shadow
// across the far road as in the user's photo. Every lit material multiplies the sun by it; it is redrawn when
// the sun moves (sky.setSun). The car is left out of this map (its shadow comes from the sharp near map).
import * as THREE from 'three';

export const CONFIG = { size: 2048, half: 300, centre: [60, -220], bias: 0.15, slopeBias: 0.3, biasNearest: 0.4, slopeBiasNearest: 0.7 };   // 0.29 m texels over the road, the bend and the shoulder; filtered reads are exact on flat ground, so a small bias

const uniforms = {
  tFarSh: { value: null }, uFarVP: { value: new THREE.Matrix4() }, uFarSun: { value: new THREE.Vector3(0, 1, 0) },
  uFarOn: { value: 0 }, uFarBias: { value: CONFIG.bias }, uFarSlope: { value: CONFIG.slopeBias }, uFarTexel: { value: 1 / CONFIG.size },
};
const GLSL = /* glsl */`
uniform sampler2D tFarSh; uniform mat4 uFarVP; uniform vec3 uFarSun; uniform float uFarOn, uFarBias, uFarSlope, uFarTexel;
varying vec3 vFarW;
float kFarSun(vec3 nView){   // 1 = sunlit, 0 = in the shadow of the distant landscape (3 x 3 soft taps)
  if (uFarOn < 0.5) return 1.0;
  vec3 nW = normalize((vec4(nView, 0.0) * viewMatrix).xyz);
  float ndl = clamp(dot(nW, uFarSun), 0.0, 1.0);
  vec3 p = vFarW + nW * 0.3;                                   // normal offset
  vec4 lc = uFarVP * vec4(p, 1.0);
  vec2 luv = lc.xy / lc.w * 0.5 + 0.5;
  if (luv.x < 0.0 || luv.y < 0.0 || luv.x > 1.0 || luv.y > 1.0) return 1.0;
  float r = dot(uFarSun, p) + uFarBias + uFarSlope * (1.0 - ndl), s = 0.0;   // more tolerance where the sun grazes the surface
  for (int i = -1; i <= 1; i++) for (int j = -1; j <= 1; j++)
    s += step(textureLod(tFarSh, luv + vec2(float(i), float(j)) * uFarTexel * 0.6, 0.0).r, r);
  return s / 9.0;
}`;
const HOOK = 'getDirectionalLightInfo( directionalLight, directLight );';

let ctxRef = null, rt = null, cam = null, mat = null;
const patched = new Set();

function patch(m) {
  if (!m || patched.has(m) || !(m.isMeshStandardMaterial || m.isMeshLambertMaterial || m.isMeshPhongMaterial)) return;
  if (!THREE.ShaderChunk.lights_fragment_begin.includes(HOOK)) return;
  patched.add(m);
  const prev = m.onBeforeCompile, prevKey = m.customProgramCacheKey;
  m.onBeforeCompile = (sh, r) => {
    if (prev) prev.call(m, sh, r);
    Object.assign(sh.uniforms, uniforms);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vFarW;')
      .replace('#include <project_vertex>', `#include <project_vertex>
        { vec4 fp = vec4(transformed, 1.0);
          #ifdef USE_INSTANCING
            fp = instanceMatrix * fp;
          #endif
          vFarW = (modelMatrix * fp).xyz; }`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\n' + GLSL)
      .replace('#include <lights_fragment_begin>', THREE.ShaderChunk.lights_fragment_begin.replace(HOOK, HOOK + '\n\t\tdirectLight.color *= kFarSun(geometryNormal);'));
  };
  m.customProgramCacheKey = () => (prevKey ? prevKey.call(m) : '') + '|far-shadow5';
  m.needsUpdate = true;
}

export function refresh() {
  const ctx = ctxRef; if (!ctx) return;
  let sun = null;
  ctx.scene.traverse((o) => { if (o.isDirectionalLight && o.castShadow && !sun) sun = o; });
  if (!sun) { uniforms.uFarOn.value = 0; return; }
  const r = ctx.renderer;
  if (!rt) {
    const full = r.extensions.has('EXT_color_buffer_float'), linear = full && r.extensions.has('OES_texture_float_linear');
    const filt = linear ? THREE.LinearFilter : THREE.NearestFilter;   // filtered heights are exact on flat ground: no acne with a small bias
    rt = new THREE.WebGLRenderTarget(CONFIG.size, CONFIG.size, { type: full ? THREE.FloatType : THREE.HalfFloatType, minFilter: filt, magFilter: filt, generateMipmaps: false, depthBuffer: true });
    uniforms.uFarBias.value = linear ? CONFIG.bias : CONFIG.biasNearest; uniforms.uFarSlope.value = linear ? CONFIG.slopeBias : CONFIG.slopeBiasNearest;
    cam = new THREE.OrthographicCamera(-CONFIG.half, CONFIG.half, CONFIG.half, -CONFIG.half, 1, 6000);
    mat = new THREE.ShaderMaterial({
      uniforms: { uSun: { value: new THREE.Vector3() } },
      vertexShader: `varying vec3 vW; void main(){ vec4 p = vec4(position, 1.0);
        #ifdef USE_INSTANCING
          p = instanceMatrix * p;
        #endif
        vec4 w = modelMatrix * p; vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
      fragmentShader: 'uniform vec3 uSun; varying vec3 vW; void main(){ gl_FragColor = vec4(dot(uSun, vW), 0.0, 0.0, 1.0); }',
      side: THREE.DoubleSide,
    });
  }
  sun.updateMatrixWorld(); sun.target.updateMatrixWorld();
  const dir = new THREE.Vector3().setFromMatrixPosition(sun.matrixWorld).sub(new THREE.Vector3().setFromMatrixPosition(sun.target.matrixWorld)).normalize();
  const [cx, cz] = CONFIG.centre, c = new THREE.Vector3(cx, ctx.layout.heightAt(cx, cz), cz);
  cam.position.copy(c).addScaledVector(dir, 3000); cam.lookAt(c); cam.updateMatrixWorld(); cam.updateProjectionMatrix();
  mat.uniforms.uSun.value.copy(dir);
  // static world only: no car, no sky, no grass blades or flowers (too small for this map's 0.44 m texels)
  const hidden = [];
  ctx.scene.traverse((o) => { if ((o.name === 'car' || o.name === 'sky' || o.name === 'flowers' || /^grass/.test(o.name)) && o.visible) { hidden.push(o); o.visible = false; } });
  const prevClear = r.getClearColor(new THREE.Color()), prevAlpha = r.getClearAlpha(), prevAuto = r.autoClear, bg = ctx.scene.background, prevT = r.getRenderTarget();
  ctx.scene.background = null; ctx.scene.overrideMaterial = mat;
  r.setRenderTarget(rt); r.setClearColor(new THREE.Color(-100000, 0, 0), 1); r.autoClear = true;
  r.render(ctx.scene, cam);
  r.setRenderTarget(prevT); r.setClearColor(prevClear, prevAlpha); r.autoClear = prevAuto;
  ctx.scene.overrideMaterial = null; ctx.scene.background = bg;
  hidden.forEach((o) => { o.visible = true; });
  uniforms.tFarSh.value = rt.texture;
  uniforms.uFarVP.value.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
  uniforms.uFarSun.value.copy(dir);
  uniforms.uFarOn.value = 1;
}

export function init(ctx) {
  ctxRef = ctx;
  if (!ctx.caps || !ctx.caps.hdr) return;   // needs float render targets
  ctx.scene.traverse((o) => {
    if (!o.isMesh || o.name === 'sky' || /^grass/.test(o.name)) return;   // grass blades: too thin for this map; they keep the sharp near shadows
    (Array.isArray(o.material) ? o.material : [o.material]).forEach(patch);
  });
  refresh();
  ctx.farShadow = { refresh, CONFIG, uniforms, patchedCount: () => patched.size };
}
