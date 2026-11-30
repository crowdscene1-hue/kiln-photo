// project.js — camera projection of the reference photo onto the 3D world (the HDRI World technique).
// The projector is the fitted reference camera. Every world surface it can see takes the photo's pixel along
// the projector ray and keeps it wherever the camera goes, at any distance or angle. The car is NOT projected:
// it wears its own paint (car.js, fitted to the photo's car), so it can move. Where the photo's car and its
// shadow were, the world shows a clean plate (the photo with car and shadow filled in), and the 3D car's own
// live shadow is drawn onto the projected ground with the photo's shadow colour. Kiln's generated materials
// show only where the photo has no data: outside its frame and surfaces hidden from the projector.
import * as THREE from 'three';

export const CONFIG = {
  photo: './ref/reference.png', carMask: './ref/car_mask_soft.png',
  plate: './ref/plate.jpg',       // the photo with the car filled in, used behind the car when the camera moves
  depthSize: [2048, 1152],
  exactNear: 0.02, exactFar: 0.2,  // metres from the photo's spot: within this, masks are ignored and the photo is shown as is
  edgeFeather: 0.05,              // fraction of the frame faded at the photo's borders when the camera moves (none at its spot)
  bicubicBelow: 0.8,              // photo pixels per screen pixel under which the photo is sampled bicubic (close up)
  carShadow: { size: 2048, half: 4.5, bias: 0.02, blur: 1.5 },   // car-only sun shadow map: texels, half-width in m, bias m, PCF spacing in texels
  shadowColor: [0.057, 0.124, 0.241],   // shadowed / sunlit asphalt in the photo, linear RGB (measured beside the car's front)
};

const GLSL_COMMON = /* glsl */`
uniform sampler2D tKPhoto, tKMask, tKDepth, tKPlate, tKCarSh;
uniform mat4 uKVP, uKShVP; uniform vec3 uKPos, uKSun, uKShColor; uniform float uKOn, uKExpo, uKBicubic, uKShOn, uKShBias, uKShStep; uniform vec4 uKSim; uniform float uKEdge;
uniform samplerCube tKFog; uniform vec4 uKFog; uniform float uKFogMip, uKVisOn;   // density, falloff, base, max luminance
varying vec3 vKPW;
// Kiln's height fog, applied here to the generated part only (the post pass runs without fog in this mode)
vec3 kFog(vec3 c){
  if (uKFog.x <= 0.0) return c;
  vec3 v = vKPW - cameraPosition; float dist = length(v); vec3 rd = v / max(dist, 1e-4);
  float a = uKFog.x * exp(-(cameraPosition.y - uKFog.z) * uKFog.y);
  float k = rd.y * uKFog.y;
  float f = abs(k) > 1e-5 ? a * (1.0 - exp(-dist * k)) / k : a * dist;
  return mix(c, min(textureLod(tKFog, rd, uKFogMip).rgb, vec3(uKFog.w)), clamp(1.0 - exp(-f), 0.0, 1.0));
}
vec3 kNeutral(vec3 color){         // post.js neutral(), applied in the material to the generated part in projection mode
  color *= uKExpo;
  const float S = 0.76, D = 0.15;
  float x = min(color.r, min(color.g, color.b));
  color -= x < 0.08 ? x - 6.25 * x * x : 0.04;
  float peak = max(color.r, max(color.g, color.b));
  if (peak < S) return color;
  const float d = 1.0 - S;
  float np = 1.0 - d * d / (peak + d - S);
  color *= np / peak;
  return mix(color, vec3(np), 1.0 - 1.0 / (D * (peak - np) + 1.0));
}
// Catmull-Rom in 9 bilinear taps: keeps the photo crisp when it is magnified up close
vec3 kBicubic(sampler2D t, vec2 uv, vec2 res){
  vec2 sp = uv * res, t1 = floor(sp - 0.5) + 0.5, f = sp - t1;
  vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f)), w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
  vec2 w2 = f * (0.5 + f * (2.0 - 1.5 * f)), w3 = f * f * (-0.5 + 0.5 * f), w12 = w1 + w2;
  vec2 p0 = (t1 - 1.0) / res, p3 = (t1 + 2.0) / res, p12 = (t1 + w2 / w12) / res;
  vec3 c = (textureLod(t, vec2(p0.x, p0.y), 0.0).rgb * w0.x + textureLod(t, vec2(p12.x, p0.y), 0.0).rgb * w12.x + textureLod(t, vec2(p3.x, p0.y), 0.0).rgb * w3.x) * w0.y
         + (textureLod(t, vec2(p0.x, p12.y), 0.0).rgb * w0.x + textureLod(t, vec2(p12.x, p12.y), 0.0).rgb * w12.x + textureLod(t, vec2(p3.x, p12.y), 0.0).rgb * w3.x) * w12.y
         + (textureLod(t, vec2(p0.x, p3.y), 0.0).rgb * w0.x + textureLod(t, vec2(p12.x, p3.y), 0.0).rgb * w12.x + textureLod(t, vec2(p3.x, p3.y), 0.0).rgb * w3.x) * w3.y;
  return max(c, vec3(0.0));
}
// the 3D car's own shadow from the sun (car-only map, 5x5 soft taps): 0 = sunlit, 1 = full shadow
float kCarShadow(){
  if (uKShOn < 0.5) return 0.0;
  vec4 lc = uKShVP * vec4(vKPW, 1.0);
  vec2 luv = lc.xy / lc.w * 0.5 + 0.5;
  if (luv.x < 0.0 || luv.y < 0.0 || luv.x > 1.0 || luv.y > 1.0) return 0.0;
  float r = dot(uKSun, vKPW) + uKShBias, s = 0.0;
  for (int i = -2; i <= 2; i++) for (int j = -2; j <= 2; j++)
    s += step(r, textureLod(tKCarSh, luv + vec2(float(i), float(j)) * uKShStep, 0.0).r);
  return s / 25.0;
}
vec3 kCol = vec3(0.0);   // the photo's own linear colour for this fragment (the post pass is a pass-through in this mode)
float kWeight(vec3 nW, float kind){
  if (uKOn < 0.5 || kind > 0.5) return 0.0;   // the car keeps its own paint
  vec4 pc = uKVP * vec4(vKPW, 1.0);
  vec2 puv = pc.xy / max(pc.w, 1e-6) * 0.5 + 0.5;
  vec2 gx = dFdx(puv), gy = dFdy(puv);                       // taken before any branch: derivatives need the whole pixel quad
  vec2 kRes = vec2(textureSize(tKPhoto, 0));
  float foot = max(length(gx * kRes), length(gy * kRes));    // photo pixels per screen pixel: below 1 the photo is magnified
  if (pc.w <= 0.0) return 0.0;
  float exact = 1.0 - smoothstep(uKSim.z, uKSim.w, distance(cameraPosition, uKPos));   // the camera stands at the photo's spot
  vec2 e = smoothstep(vec2(0.0), vec2(uKEdge), puv) * smoothstep(vec2(0.0), vec2(uKEdge), 1.0 - puv);
  vec2 hard = step(vec2(0.0), puv) * step(puv, vec2(1.0));
  float inside = mix(e.x * e.y, hard.x * hard.y, exact);   // soft frame edge when moving, none at the photo's spot
  if (inside <= 0.0) return 0.0;
  vec3 ph;
  if (exact > 0.5) ph = textureLod(tKPhoto, (floor(puv * kRes) + 0.5) / kRes, 0.0).rgb;   // texel centres: bit-exact
  else if (foot < uKBicubic) ph = kBicubic(tKPhoto, puv, kRes);
  else ph = textureGrad(tKPhoto, puv, gx, gy).rgb;
  float carM = textureLod(tKMask, puv, 0.0).r;
  vec3 vp = normalize(vKPW - uKPos);
  float dP = length(vKPW - uKPos);
  // the world: wherever the projector sees it; where the photo's car and its shadow were, the clean plate
  float vis = mix(1.0, step(dP, textureLod(tKDepth, puv, 0.0).r * 1.01 + 0.4), uKVisOn);   // no depth map without half-float targets
  float w = mix(vis, 1.0, exact);
  ph = mix(ph, textureGrad(tKPlate, puv, gx, gy).rgb, carM);
  ph *= mix(vec3(1.0), uKShColor, kCarShadow());   // the 3D car's live shadow, in the photo's shadow colour
  kCol = ph;
  return w * inside;
}`;

let ctxRef, uniforms = null, projCam = null, depthRT = null, shadowRT = null, shadowCam = null, shadowMat = null;
const patched = [];

function inject(sh, kind) {
  Object.assign(sh.uniforms, uniforms);
  sh.vertexShader = sh.vertexShader
    .replace('#include <common>', '#include <common>\nvarying vec3 vKPW;')
    .replace('#include <project_vertex>', `#include <project_vertex>
      { vec4 kp = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          kp = instanceMatrix * kp;
        #endif
        vKPW = (modelMatrix * kp).xyz; }`);
  sh.fragmentShader = sh.fragmentShader
    .replace('#include <common>', '#include <common>\n' + GLSL_COMMON)
    .replace('#include <opaque_fragment>', `{
      vec3 kN = normalize((vec4(normal, 0.0) * viewMatrix).xyz);
      float kw = kWeight(kN, ${kind === 'car' ? '1.0' : '0.0'});
      ${kind === 'detail' ? 'if (uKOn > 0.5 && kw > 0.01) discard;   // Kiln Photo: generated grass, boulders, shrubs and flowers give way to the photo wherever it reaches' : ''}
      if (uKOn > 0.5) {
        outgoingLight = mix(kNeutral(kFog(outgoingLight)), kCol, kw);
        diffuseColor.a = mix(diffuseColor.a, 1.0, kw);
      }
    }
    #include <opaque_fragment>`);
}

export function withProjection(m, kind) {
  if (!m || m.userData.kProj) return;
  m.userData.kProj = kind;
  const prev = m.onBeforeCompile, prevKey = m.customProgramCacheKey;
  m.onBeforeCompile = (sh, r) => { if (prev) prev.call(m, sh, r); inject(sh, kind); };
  m.customProgramCacheKey = () => (prevKey ? prevKey.call(m) : '') + '|kproj2-' + kind;
  m.needsUpdate = true;
  patched.push(m);
}

// photo and plate get mipmaps and anisotropic filtering, so they stay clean on ground seen at a slant
function loadTex(url, srgb, mips) {
  return new Promise((res, rej) => new THREE.TextureLoader().load(url, (t) => {
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.generateMipmaps = mips; t.minFilter = mips ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter; t.magFilter = THREE.LinearFilter;
    t.anisotropy = mips ? ctxRef.renderer.capabilities.getMaxAnisotropy() : 1;
    t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping; res(t);
  }, undefined, rej));
}

// distance from the projector to the first surface, rendered once: without the car (for the world) and with it (for the car itself)
function renderDepth(ctx, withCar, size = CONFIG.depthSize, cam = projCam) {
  const r = ctx.renderer, [w, h] = size;
  const rt = new THREE.WebGLRenderTarget(w, h, { type: ctx.caps && ctx.caps.hdr === false ? THREE.UnsignedByteType : THREE.HalfFloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false });
  const mat = new THREE.ShaderMaterial({
    uniforms: { uP: { value: projCam.position } },
    vertexShader: `varying vec3 vW; void main(){ vec4 p = vec4(position, 1.0);
      #ifdef USE_INSTANCING
        p = instanceMatrix * p;
      #endif
      vec4 w = modelMatrix * p; vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
    fragmentShader: 'uniform vec3 uP; varying vec3 vW; void main(){ gl_FragColor = vec4(length(vW - uP), 0.0, 0.0, 1.0); }',
    side: THREE.DoubleSide,
  });
  const hide = [];
  ctx.scene.traverse((o) => { if (((!withCar && o.name === 'car') || o.name === 'sky' || /^(grass|rocks|shrubs|flowers|spark|splat-world|shadow-catcher)/.test(o.name)) && o.visible) { hide.push(o); o.visible = false; } });
  const bg = ctx.scene.background; ctx.scene.background = null;
  const prevClear = r.getClearColor(new THREE.Color()), prevAlpha = r.getClearAlpha(), prevAuto = r.autoClear;
  ctx.scene.overrideMaterial = mat;
  r.setRenderTarget(rt); r.setClearColor(new THREE.Color(60000, 0, 0), 1); r.autoClear = true;
  r.render(ctx.scene, cam);
  r.setRenderTarget(null); r.setClearColor(prevClear, prevAlpha); r.autoClear = prevAuto;
  ctx.scene.overrideMaterial = null; ctx.scene.background = bg;
  hide.forEach((o) => { o.visible = true; });
  mat.dispose();
  return rt;
}

export async function init(ctx) {
  ctxRef = ctx;
  projCam = ctx.layout.refCamera();
  projCam.far = 40000; projCam.updateProjectionMatrix(); projCam.updateMatrixWorld();
  const [photo, mask, plate] = await Promise.all([loadTex(CONFIG.photo, true, true), loadTex(CONFIG.carMask, false, false), loadTex(CONFIG.plate, true, true)]);
  depthRT = renderDepth(ctx, false);
  uniforms = {
    tKPhoto: { value: photo }, tKMask: { value: mask }, tKDepth: { value: depthRT.texture }, tKPlate: { value: plate },
    tKFog: { value: ctx.skyCube || ctx.envCube }, uKFog: { value: new THREE.Vector4(0, 0, 0, 1) }, uKFogMip: { value: 2 }, uKExpo: { value: 1 },
    uKVisOn: { value: ctx.caps && ctx.caps.hdr === false ? 0 : 1 }, uKBicubic: { value: CONFIG.bicubicBelow },
    tKCarSh: { value: null }, uKShVP: { value: new THREE.Matrix4() }, uKSun: { value: new THREE.Vector3(0, 1, 0) },
    uKShColor: { value: new THREE.Vector3(...CONFIG.shadowColor) }, uKShOn: { value: 0 }, uKShBias: { value: CONFIG.carShadow.bias },
    uKShStep: { value: CONFIG.carShadow.blur / CONFIG.carShadow.size },
    uKVP: { value: new THREE.Matrix4().multiplyMatrices(projCam.projectionMatrix, projCam.matrixWorldInverse) },
    uKPos: { value: projCam.position.clone() }, uKOn: { value: 0 },
    uKSim: { value: new THREE.Vector4(0, 0, CONFIG.exactNear, CONFIG.exactFar) },
    uKEdge: { value: CONFIG.edgeFeather },
  };
  // the world, the props and the car
  const DETAIL = /^(grass|rocks|shrubs|flowers)/;   // generated detail that the photo already shows its own way
  const kindOf = (o) => { for (let p = o; p; p = p.parent) if (p.name === 'car') return 'car'; return DETAIL.test(o.name) ? 'detail' : 'world'; };
  ctx.scene.traverse((o) => {
    if (!o.isMesh || o.name === 'sky') return;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    mats.forEach((m) => withProjection(m, kindOf(o)));
  });
  if (ctx.sky && ctx.sky.enableProjection) ctx.sky.enableProjection(uniforms, projCam);
  updateCarShadow(ctx);
  const look = { saved: null };
  ctx.projection = {
    uniforms, camera: projCam, CONFIG, depthRT, patchedCount: () => patched.length,
    updateCarShadow: () => updateCarShadow(ctx),   // call after the car moves (driving)
    set(on) {
      uniforms.uKOn.value = on ? 1 : 0;
      const P = ctx.post.CONFIG;
      if (on && !look.saved) {          // keep the photo's colours: no grade, haze, bloom, vignette or sharpening on top
        look.saved = { grade: { ...P.grade }, fog: P.fog.density, bloom: P.bloom.strength, vignette: P.vignette, sharpen: P.sharpen, tone: P.toneMapping, exposure: P.exposure };
        uniforms.uKFog.value.set(P.fog.density, P.fog.falloff, P.fog.base, P.fog.maxLum); uniforms.uKFogMip.value = P.fog.mip; uniforms.uKExpo.value = P.exposure;
        P.grade = { saturation: 1, contrast: 0 }; P.fog.density = 0; P.bloom.strength = 0; P.vignette = 0; P.sharpen = 0; P.toneMapping = 'linear'; P.exposure = 1;
      } else if (!on && look.saved) {
        uniforms.uKFog.value.x = 0;
        const s = look.saved; P.grade = s.grade; P.fog.density = s.fog; P.bloom.strength = s.bloom; P.vignette = s.vignette; P.sharpen = s.sharpen; P.toneMapping = s.tone; P.exposure = s.exposure; look.saved = null;
      }
      ctx.state.projection = on;
      if (ctx.car && ctx.car.probeReady) ctx.car.updateProbe();   // the car reflects what the world now shows
    },
    get on() { return uniforms.uKOn.value > 0.5; },
  };
}
// car-only shadow map from the sun: stores each texel's nearest car surface as its height along the sun direction
function updateCarShadow(ctx) {
  const car = ctx.scene.getObjectByName('car');
  let sun = null;
  ctx.scene.traverse((o) => { if (o.isDirectionalLight && o.castShadow && !sun) sun = o; });
  if (!car || !sun) { uniforms.uKShOn.value = 0; return; }
  const S = CONFIG.carShadow, r = ctx.renderer;
  if (!shadowRT) {
    shadowRT = new THREE.WebGLRenderTarget(S.size, S.size, { type: ctx.caps && ctx.caps.hdr === false ? THREE.UnsignedByteType : THREE.HalfFloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false });
    shadowCam = new THREE.OrthographicCamera(-S.half, S.half, S.half, -S.half, 0.1, 80);
    shadowMat = new THREE.ShaderMaterial({
      uniforms: { uSun: { value: new THREE.Vector3() } },
      vertexShader: 'varying vec3 vW; void main(){ vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }',
      fragmentShader: 'uniform vec3 uSun; varying vec3 vW; void main(){ gl_FragColor = vec4(dot(uSun, vW), 0.0, 0.0, 1.0); }',
      side: THREE.DoubleSide,
    });
  }
  if (ctx.caps && ctx.caps.hdr === false) { uniforms.uKShOn.value = 0; return; }   // needs float targets
  sun.updateMatrixWorld(); sun.target.updateMatrixWorld(); car.updateMatrixWorld(true);
  const dir = new THREE.Vector3().setFromMatrixPosition(sun.matrixWorld).sub(new THREE.Vector3().setFromMatrixPosition(sun.target.matrixWorld)).normalize();
  const c = new THREE.Box3().setFromObject(car).getCenter(new THREE.Vector3());
  shadowCam.position.copy(c).addScaledVector(dir, 40); shadowCam.lookAt(c); shadowCam.updateMatrixWorld(); shadowCam.updateProjectionMatrix();
  shadowMat.uniforms.uSun.value.copy(dir);
  const hidden = [];
  ctx.scene.children.forEach((o) => { if (o !== car && o.visible) { hidden.push(o); o.visible = false; } });
  const prevClear = r.getClearColor(new THREE.Color()), prevAlpha = r.getClearAlpha(), prevAuto = r.autoClear, bg = ctx.scene.background;
  ctx.scene.background = null; ctx.scene.overrideMaterial = shadowMat;
  r.setRenderTarget(shadowRT); r.setClearColor(new THREE.Color(-60000, 0, 0), 1); r.autoClear = true;
  r.render(ctx.scene, shadowCam);
  r.setRenderTarget(null); r.setClearColor(prevClear, prevAlpha); r.autoClear = prevAuto;
  ctx.scene.overrideMaterial = null; ctx.scene.background = bg;
  hidden.forEach((o) => { o.visible = true; });
  uniforms.tKCarSh.value = shadowRT.texture;
  uniforms.uKShVP.value.multiplyMatrices(shadowCam.projectionMatrix, shadowCam.matrixWorldInverse);
  uniforms.uKSun.value.copy(dir);
  uniforms.uKShOn.value = 1;
}
export function update() {}
