// grass.js — GPU-placed grass. Blades have no per-instance CPU data: the vertex shader derives each
// blade from gl_InstanceID on a camera-snapped world grid, so the field is endless, stable and free to move.
import * as THREE from 'three';

export const CONFIG = {
  near: { radius: 18, cell: 0.11, segs: 3, height: [0.26, 0.58], width: [0.022, 0.036], inner: 0 },
  far:  { radius: 52, cell: 0.36, segs: 1, height: [0.28, 0.5], width: [0.08, 0.12], inner: 16 },
  wind: { dir: [0.8, 0.6], strength: 0.32, speed: 1.4 },
  colors: { a: [0.035, 0.09, 0.012], b: [0.08, 0.16, 0.022], dry: [0.2, 0.17, 0.06] },
  specular: 0.3,           // blades reflect far less sky than a smooth surface would
  translucency: 0.35,
};

function bladeGeometry(segs) {
  const pos = [], idx = [];
  for (let k = 0; k < segs; k++) {
    const y = k / segs, w = Math.pow(1 - y, 0.7) * 0.5;
    pos.push(-w, y, 0, w, y, 0);
  }
  pos.push(0, 1, 0);
  for (let k = 0; k < segs - 1; k++) { const a = k * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
  const t = segs * 2; idx.push(t - 2, t - 1, t);
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  // a normal attribute keeps three from compiling the flat-shaded variant; the shader writes the real normal
  g.setAttribute('normal', new THREE.Float32BufferAttribute(new Float32Array(pos.length).map((_, i) => (i % 3 === 2 ? 1 : 0)), 3));
  g.setIndex(idx);
  return g;
}

const VERT_PARS = /* glsl */`
uniform sampler2D tHeight, tMacro;
uniform vec2 uCamXZ, uCamFwd;
uniform float uCell, uGridN, uRadius, uInner, uTime, uHN, uTerrainHalf, uMacroTile;
uniform vec2 uTOff;
uniform vec2 uH, uW;
uniform vec3 uWind;
uniform vec3 uColA, uColB, uColDry;
varying vec3 vGColor; varying float vGTip;
vec4 gHash(vec2 p){ vec4 p4 = fract(vec4(p.xyxy) * vec4(0.1031, 0.1030, 0.0973, 0.1099)); p4 += dot(p4, p4.wzxy + 33.33); return fract((p4.xxyz + p4.yzzw) * p4.zywx); }
vec2 gTerrain(vec2 xz){
  vec2 t = (xz - uTOff + uTerrainHalf) / (2.0 * uTerrainHalf) * (uHN - 1.0);
  t = clamp(t, vec2(0.0), vec2(uHN - 1.001));
  vec2 i = floor(t), f = t - i; ivec2 ii = ivec2(i);
  vec2 a = texelFetch(tHeight, ii, 0).rg, b = texelFetch(tHeight, ii + ivec2(1, 0), 0).rg;
  vec2 c = texelFetch(tHeight, ii + ivec2(0, 1), 0).rg, d = texelFetch(tHeight, ii + ivec2(1, 1), 0).rg;
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}`;

const VERT_SETUP = /* glsl */`
float gid = float(gl_InstanceID);
vec2 gKey = floor(uCamXZ / uCell) - floor(uGridN * 0.5) + vec2(mod(gid, uGridN), floor(gid / uGridN));
vec4 gR = gHash(gKey), gR2 = gHash(gKey + 19.19);
vec2 gRoot = (gKey + gR.xy) * uCell;
vec2 gTS = gTerrain(gRoot);
float gDist = length(gRoot - uCamXZ);
float gS = 1.0 - smoothstep(uRadius * 0.75, uRadius, gDist);
gS *= uInner > 0.0 ? smoothstep(uInner - 2.0, uInner + 1.5, gDist) : 1.0;
gS *= step(gR.z * 0.85 + 0.1, gTS.y);
gS *= step(-3.0, dot(gRoot - uCamXZ, uCamFwd));
vec4 gMac = textureLod(tMacro, gRoot / uMacroTile, 0.0);
float gHgt = mix(uH.x, uH.y, gR.w) * mix(0.75, 1.2, gMac.r) * gS;
float gWid = mix(uW.x, uW.y, gR2.x) * gS;
float gYaw = gR2.y * 6.2831853;
vec2 gSide = vec2(cos(gYaw), sin(gYaw));
vec2 gFace = vec2(-gSide.y, gSide.x);
float gy = position.y;
float gPhase = uTime * uWind.z + dot(gRoot, uWind.xy) * 0.35 + gR2.z * 1.3;
float gGust = (sin(gPhase) * 0.5 + 0.5) * (0.6 + 0.4 * sin(gPhase * 0.37 + 1.3));
vec2 gOff = (gFace * (0.12 + 0.25 * gR2.w) + normalize(uWind.xy + 1e-4) * uWindStrength * gGust) * gy * gy * gHgt;
vec3 gP = vec3(gRoot.x, gTS.x, gRoot.y)
        + vec3(gSide.x, 0.0, gSide.y) * position.x * gWid
        + vec3(gOff.x, gy * gHgt - dot(gOff, gOff) * 0.5 / max(gHgt, 1e-3), gOff.y);
vec3 gNrm = normalize(mix(vec3(gFace.x, 0.0, gFace.y) + vec3(gSide.x, 0.0, gSide.y) * position.x * 1.2, vec3(0.0, 1.0, 0.0), 0.62));
vec3 gBase = mix(uColA, uColB, gR2.x);
gBase = mix(gBase, uColDry, smoothstep(0.55, 0.8, gMac.b) * 0.6);
vGColor = gBase * mix(0.78, 1.18, gMac.r) * mix(0.3, 1.0, gy);
vGTip = gy;
`;

function grassMaterial(ctx, ring) {
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85, metalness: 0, side: THREE.DoubleSide });
  const u = {
    tHeight: { value: ctx.terrain.heightTex }, tMacro: { value: ctx.tex.macro.albedo },
    uCamXZ: { value: new THREE.Vector2() }, uCamFwd: { value: new THREE.Vector2(0, -1) },
    uCell: { value: ring.cell }, uGridN: { value: 1 }, uRadius: { value: ring.radius }, uInner: { value: ring.inner },
    uTime: { value: 0 }, uHN: { value: ctx.terrain.N }, uTerrainHalf: { value: ctx.terrain.half }, uMacroTile: { value: ctx.tex.macro.tile },
    uTOff: { value: new THREE.Vector2(...(ctx.terrain.offset || [0, 0])) },
    uH: { value: new THREE.Vector2(...ring.height) }, uW: { value: new THREE.Vector2(...ring.width) },
    uWind: { value: new THREE.Vector3(...CONFIG.wind.dir, CONFIG.wind.speed) }, uWindStrength: { value: CONFIG.wind.strength },
    uColA: { value: new THREE.Vector3(...CONFIG.colors.a) }, uColB: { value: new THREE.Vector3(...CONFIG.colors.b) },
    uColDry: { value: new THREE.Vector3(...CONFIG.colors.dry) },
    uSpecK: { value: CONFIG.specular },
    uSunDirV: { value: new THREE.Vector3(0, 1, 0) }, uSunColorG: { value: new THREE.Color(1, 1, 1) }, uTransl: { value: CONFIG.translucency },
  };
  m.userData.u = u;
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, u);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\n' + VERT_PARS + '\nuniform float uWindStrength;')
      .replace('#include <beginnormal_vertex>', VERT_SETUP + '\nvec3 objectNormal = gNrm;')
      .replace('#include <begin_vertex>', 'vec3 transformed = gP;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vGColor; varying float vGTip; uniform vec3 uSunDirV; uniform vec3 uSunColorG; uniform float uTransl; uniform float uSpecK;')
      .replace('#include <aomap_fragment>', 'reflectedLight.indirectSpecular *= uSpecK; reflectedLight.directSpecular *= uSpecK;\n#include <aomap_fragment>')
      .replace('#include <color_fragment>', 'diffuseColor.rgb *= vGColor;')
      .replace('#include <normal_fragment_maps>', 'normal = normalize( vNormal ); // same normal on both faces: blades light like the turf')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        float gBack = pow(clamp(dot(normalize(-vViewPosition), uSunDirV), 0.0, 1.0), 4.0);
        totalEmissiveRadiance += vGColor * uSunColorG * uTransl * gBack * vGTip;`);
  };
  m.customProgramCacheKey = () => 'kiln-grass';
  return m;
}

const rings = [];
let ctxRef = null;
const fwd = new THREE.Vector3(), sunV = new THREE.Vector3();

function applyDensity(density) {
  for (const r of rings) {
    const on = density > 0.01 && !(r.cfg === CONFIG.far && density < 0.2);
    r.mesh.visible = on;
    const cell = r.cfg.cell / Math.sqrt(Math.max(density, 0.05));
    const n = Math.ceil((2 * r.cfg.radius) / cell);
    r.mat.userData.u.uCell.value = cell;
    r.mat.userData.u.uGridN.value = n;
    r.geo.instanceCount = on ? n * n : 0;
    // thinner fields get slightly wider blades to keep coverage
    const wk = Math.min(1.35, Math.sqrt(1 / Math.max(density, 0.25)));
    r.mat.userData.u.uW.value.set(r.cfg.width[0] * wk, r.cfg.width[1] * wk);
  }
}

export function stats() {
  let blades = 0, tris = 0;
  for (const r of rings) if (r.mesh.visible) { blades += r.geo.instanceCount; tris += r.geo.instanceCount * (r.geo.index.count / 3); }
  return { blades, tris };
}

export function init(ctx) {
  ctxRef = ctx;
  for (const cfg of [CONFIG.near, CONFIG.far]) {
    const geo = bladeGeometry(cfg.segs);
    const mat = grassMaterial(ctx, cfg);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false; mesh.receiveShadow = true; mesh.castShadow = false;
    mesh.name = cfg === CONFIG.near ? 'grass-near' : 'grass-far';
    ctx.scene.add(mesh);
    rings.push({ cfg, geo, mat, mesh });
  }
  applyDensity(ctx.q.grass);
  ctx.grass = { setDensity: (d) => { ctx.state.grassDensity = d; applyDensity(d); }, stats };
  ctx.state.grassDensity = ctx.q.grass;
  ctx.events.addEventListener('tier', () => ctx.grass.setDensity(ctx.q.grass));
}

export function update() {
  const ctx = ctxRef, cam = ctx.camera;
  cam.getWorldDirection(fwd); fwd.y = 0;
  if (fwd.lengthSq() < 1e-6) fwd.set(0, 0, -1); fwd.normalize();
  if (ctx.sun) sunV.copy(ctx.sun.dir).transformDirection(cam.matrixWorldInverse);
  for (const r of rings) {
    const u = r.mat.userData.u;
    u.uCamXZ.value.set(cam.position.x, cam.position.z);
    u.uCamFwd.value.set(fwd.x, fwd.z);
    u.uTime.value = ctx.time;
    if (ctx.sun) { u.uSunDirV.value.copy(sunV); u.uSunColorG.value.copy(ctx.sun.color).multiplyScalar(ctx.sun.intensity * 0.25); }
  }
}
