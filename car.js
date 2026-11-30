// car.js — the user's car model (GLB, meshopt-compressed), scaled to metres, parked in the photo's spot,
// with paint matched to the photo (clear-coated metallic), glass, lamps and shadows.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';

export const CONFIG = {
  url: './car/bmw_m4.glb.b64.txt',     // the GLB as base64 text: artifact hosting serves text, not .glb
  credit: 'BMW M4 Modified Widebody by knitro_builds (sketchfab.com/knitro_builds), CC BY 4.0',
  scale: 0.2076,                       // model units -> metres (wheelbase 13.76 units = 2.857 m, the real M4)
  // paint in its real layers (the user's guide, sections 05 and 08): metal panel and primer (hidden), a metallic green
  // basecoat (MeshPhysicalMaterial base: colour, metalness, roughness), a smooth clear coat (IOR 1.5) for the sharp
  // reflections. Guide starting values: #006044, metalness 0.85, roughness 0.20, clear coat 1.0 / 0.045, env 1.2.
  // Up close each 0.25 mm flake gets its own tilt (shader, in place of the guide's FlakesTexture normal map: no UVs needed).
  // Kiln Photo: fitted in the photo world, the car reflecting the photo captured from its own spot (tools/paintfit.py,
  // clear coat 1 and reflection colour 1 held fixed; loss 8.58 -> 7.16; Kiln Road's world gave 8.26).
  paint: { name: /PaintTNR/i, color: [0.0002, 0.1624, 0.0598], metalness: 0.882, roughness: 0.061, clearcoat: 1.0, clearcoatRoughness: 0.0515, env: 1.417,
    flakes: { size: 0.00025, tilt: 0.35, rough: 0.12 } },
  rims: { name: /^(main|metalblack)$/, color: [0.09, 0.09, 0.09], metalness: 0.8, roughness: 0.45 },   // graphite, set by eye: the fit's 0.39 read silver (the model's thinner spokes)
  // local reflections (guide section 06): a CubeCamera capture of Kiln's own world (sky, clouds, terrain, road, rocks,
  // grass) from the car's centre 0.9 m above the road, car hidden, filtered with PMREM: no photo or HDRI file.
  probe: { size: 1024, height: 0.9, near: 0.1, far: 30000 },
  reflections: { saturation: 1.0,     // colour of what the car mirrors: 1 = as the world is (physical)
    env: null },                       // null = capture of Kiln's world (R2.3); './ref/reflection_env.jpg' = the photo-built 360° image of R1.9–R2.2
  wingNode: 'Plane025_8',              // the GT wing this model adds (the photo's car has none); GLTFLoader drops the '.'
  stockHide: ['Plane025_8', 'Plane032_48'],   // 'stock look' for the photo match: GT wing and the front show plate
  roofMesh: 'Object_60',               // the roof's centre panel shares the window glass; the photo's roof is solid black
};
export const ASSUMED = {
  texturedFix: { metalness: 0.15, roughness: 0.42 },   // ripped game materials ship as metal 0.5 / rough 0, which mirrors the sky
  lampGlow: 2.2,
  windowOpacity: 0.72,
};

let ctxRef, root = null, wing = null;

// every car material: reflections (sky, scene) and sky light desaturated by one shared amount
const reflSat = { value: CONFIG.reflections.saturation };
const flakeSpace = { value: new THREE.Matrix4() };   // world -> car model space, so flakes stay put on the body as it moves
function reflectionTint(m) {
  if (!m.isMeshStandardMaterial || m.userData.reflTint) return;
  m.userData.reflTint = true;
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uReflSat = reflSat;
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uReflSat;\nvec3 kDesat(vec3 c) { return mix(vec3(dot(c, vec3(0.2126, 0.7152, 0.0722))), c, uReflSat); }')
      .replace('#include <normal_fragment_maps>', m.userData.flakes ? `#include <normal_fragment_maps>
        {   // metallic flakes under the clear coat: the clear coat keeps the unperturbed normal (three's clearcoatNormal)
          float fw = length(fwidth(vFlakeP));            // flake cells per pixel
          float vis = 1.0 - smoothstep(0.6, 2.5, fw);    // resolved only up close; farther, the base roughness is their spread
          if (vis > 0.0) {
            vec3 c = floor(vFlakeP);
            vec3 rn = vec3(kFlakeH(c), kFlakeH(c + 17.3), kFlakeH(c + 41.7)) * 2.0 - 1.0;
            normal = normalize(normal + rn * uFlakeTilt * vis);
            roughnessFactor = mix(roughnessFactor, uFlakeRough, vis);
          }
        }` : '#include <normal_fragment_maps>')
      .replace('#include <lights_fragment_maps>', `#include <lights_fragment_maps>
        #if defined( RE_IndirectSpecular )
          radiance = kDesat(radiance);
          #ifdef USE_CLEARCOAT
            clearcoatRadiance = kDesat(clearcoatRadiance);
          #endif
        #endif
        #if defined( RE_IndirectDiffuse )
          iblIrradiance = kDesat(iblIrradiance);
        #endif`);
    if (m.userData.flakes) {
      const F = CONFIG.paint.flakes;
      sh.uniforms.uFlakeSpace = flakeSpace; sh.uniforms.uFlakeCell = { value: F.size / CONFIG.scale }; sh.uniforms.uFlakeTilt = { value: F.tilt }; sh.uniforms.uFlakeRough = { value: F.rough };
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nuniform mat4 uFlakeSpace; uniform float uFlakeCell; varying vec3 vFlakeP;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvFlakeP = (uFlakeSpace * modelMatrix * vec4(transformed, 1.0)).xyz / uFlakeCell;');
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>
        uniform float uFlakeTilt, uFlakeRough; varying vec3 vFlakeP;
        float kFlakeH(vec3 p){ p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }`);
    }
  };
  m.customProgramCacheKey = () => 'kiln-car-refl' + (m.userData.flakes ? '-flakes' : '');
  m.needsUpdate = true;
}

function fixMaterials(obj) {
  const P = CONFIG.paint, stats = { meshes: 0, tris: 0, materials: new Set() };
  obj.traverse((o) => {
    if (!o.isMesh) return;
    stats.meshes++; stats.tris += (o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count) / 3;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    const out = mats.map((m) => {
      stats.materials.add(m.name);
      if (P.name.test(m.name)) {
        const pm = new THREE.MeshPhysicalMaterial({ color: new THREE.Color(...P.color), metalness: P.metalness, roughness: P.roughness, clearcoat: P.clearcoat, clearcoatRoughness: P.clearcoatRoughness, envMapIntensity: P.env });
        pm.name = m.name; pm.userData.ownEnv = true; pm.userData.flakes = true; return pm;
      }
      if (CONFIG.rims.name.test(m.name)) {
        const W = CONFIG.rims; m.color.setRGB(...W.color); m.metalness = W.metalness; m.roughness = W.roughness;
      }
      if (m.map && m.metalness === 0.5 && m.roughness === 0) { m.metalness = ASSUMED.texturedFix.metalness; m.roughness = ASSUMED.texturedFix.roughness; }
      if (/^emit$/i.test(m.name) && m.emissive) { m.emissive.setRGB(1.0, 0.97, 0.92); m.emissiveIntensity = (m.emissiveIntensity || 1) * ASSUMED.lampGlow; }
      if (/^glasswindshiled$/i.test(m.name)) {
        if (o.name === CONFIG.roofMesh) { const roof = m.clone(); roof.transparent = false; roof.opacity = 1; roof.color.setRGB(0.012, 0.012, 0.014); roof.roughness = 0.06; roof.metalness = 0; roof.depthWrite = true; return roof; }
        m.transparent = true; m.opacity = ASSUMED.windowOpacity; m.color.setRGB(0.01, 0.012, 0.014); m.roughness = 0.02; m.metalness = 0;
      } else if (/^glass$/i.test(m.name)) { m.opacity = 0.55; m.color.setRGB(0.02, 0.025, 0.03); m.roughness = 0.03; m.metalness = 0; }
      m.depthWrite = !m.transparent;   // the loader turns depth writes off for every BLEND material, opaque or not
      return m;
    });
    out.forEach(reflectionTint);
    o.material = Array.isArray(o.material) ? out : out[0];
    o.castShadow = !mats.some((m) => m.transparent && m.opacity < 0.5);
    o.receiveShadow = true;
  });
  return stats;
}

export async function load(ctx) {
  const gl = new GLTFLoader(); gl.setMeshoptDecoder(MeshoptDecoder);
  let g;
  try {
    if (/\.txt$/.test(CONFIG.url)) {
      const txt = (await (await fetch(CONFIG.url)).text()).replace(/\s+/g, '');
      const bin = atob(txt), u8 = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      g = await gl.parseAsync(u8.buffer, './car/');
    } else g = await gl.loadAsync(CONFIG.url);
  }
  catch (e) { console.warn('car: no model at', CONFIG.url, e && e.message); ctx.car = { missing: true }; return; }
  root = new THREE.Group(); root.name = 'car';
  const model = g.scene; model.scale.setScalar(CONFIG.scale);
  root.add(model);
  const stats = fixMaterials(model);
  wing = model.getObjectByName(CONFIG.wingNode) || null;
  const stockParts = CONFIG.stockHide.map((n) => model.getObjectByName(n)).filter(Boolean);
  const shadows = () => { ctx.renderer.shadowMap.needsUpdate = true; };
  const setStock = (on) => { stockParts.forEach((o) => { o.visible = !on; }); shadows(); };
  // reflections: a probe of the real surroundings once built, the sky environment before that
  let probe = null;
  const applyEnv = (tex) => root.traverse((o) => { if (!o.isMesh) return; (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => {
    if (!m.isMeshStandardMaterial) return;
    if (!m.userData.ownEnv) m.envMapIntensity = ctx.sky ? ctx.sky.ASSUMED.envIntensity : 0.75;
    m.envMap = tex; m.needsUpdate = true; }); });
  const updateProbe = () => {
    const r = ctx.renderer, PB = CONFIG.probe;
    if (!probe) {
      const rt = new THREE.WebGLCubeRenderTarget(PB.size, { type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter });
      probe = { rt, cam: new THREE.CubeCamera(PB.near, PB.far, rt), pmrem: new THREE.PMREMGenerator(r), env: null };
    }
    const b = new THREE.Box3().setFromObject(root), c = b.getCenter(new THREE.Vector3()); c.y = b.min.y + PB.height;
    probe.cam.position.copy(c); probe.cam.updateMatrixWorld();
    const prev = r.getRenderTarget();
    root.visible = false; probe.cam.update(r, ctx.scene); root.visible = true;
    r.setRenderTarget(prev);
    if (probe.env) probe.env.dispose();
    probe.env = probe.pmrem.fromCubemap(probe.rt.texture);
    applyEnv(probe.env.texture);
  };
  // the photo's own surroundings as the car's reflections (the HDRI approach), when the file is there
  let photoEnv = null;
  if (CONFIG.reflections.env) {
    try {
      const tex = await new THREE.TextureLoader().loadAsync(CONFIG.reflections.env);
      tex.mapping = THREE.EquirectangularReflectionMapping; tex.colorSpace = THREE.SRGBColorSpace;
      const pm = new THREE.PMREMGenerator(ctx.renderer); photoEnv = pm.fromEquirectangular(tex); pm.dispose(); tex.dispose();
    } catch (e) { console.warn('car: no reflection environment at', CONFIG.reflections.env, e && e.message); }
  }
  const updateProbeOrPhoto = () => { if (photoEnv) applyEnv(photoEnv.texture); else updateProbe(); };
  const refreshEnv = () => { if (photoEnv) applyEnv(photoEnv.texture); else if (probe) updateProbe(); else applyEnv(ctx.scene.environment); };
  if (/stock/.test(location.hash)) stockParts.forEach((o) => { o.visible = false; });
  const C = ctx.layout.CONFIG.car;
  root.position.set(C.x, ctx.layout.heightAt(C.x, C.z) + (ctx.road ? ctx.road.CONFIG.lift : 0), C.z);
  root.rotation.y = THREE.MathUtils.degToRad(C.yawDeg);
  ctx.scene.add(root);
  root.updateMatrixWorld(true);
  flakeSpace.value.copy(root.matrixWorld).invert();
  refreshEnv();
  const box = new THREE.Box3().setFromObject(root);
  ctx.car = {
    root, wing, credit: CONFIG.credit,
    meshes: stats.meshes, tris: Math.round(stats.tris), size: box.getSize(new THREE.Vector3()).toArray().map((v) => +v.toFixed(3)),
    setWing: (on) => { if (wing) { wing.visible = on; shadows(); } },
    setStock, refreshEnv, updateProbe: updateProbeOrPhoto, reflSat, get photoEnv() { return !!photoEnv; }, get probeReady() { return !!probe; }, stockParts: stockParts.map((o) => o.name),
    place: (x, z, yawDeg) => { root.position.set(x, ctx.layout.heightAt(x, z) + (ctx.road ? ctx.road.CONFIG.lift : 0), z); root.rotation.y = THREE.MathUtils.degToRad(yawDeg); root.updateMatrixWorld(true); flakeSpace.value.copy(root.matrixWorld).invert(); shadows(); },
  };
}
export function init(ctx) { ctxRef = ctx; }
export function update() {}
