// road.js — the two-lane mountain road (spline ribbon, UVs in metres) with its paint drawn in the shader
// (double yellow centre line, white edge lines, wear, polished wheel paths), and the overlook lay-by.
import * as THREE from 'three';

export const CONFIG = {
  lift: 0.03,                    // asphalt top above the graded ground, m
  tile: 2.2,                     // asphalt texture repeat, m
  whiteAt: 2.4, whiteHalfWidth: 0.065,
  yellowAt: 0.11, yellowHalfWidth: 0.05,
};
export const ASSUMED = {
  white: [0.72, 0.72, 0.69], yellow: [0.66, 0.42, 0.04],
  apronTint: [0.897, 0.888, 0.758], roadTint: [0.87, 0.875, 0.775],
  specOcc: 0.6,
};

function asphaltMaterial(ctx, { marks, tint }) {
  const set = ctx.tex.asphalt;
  const m = new THREE.MeshStandardMaterial({ map: set.albedo, normalMap: set.normal, roughness: 1, metalness: 0, color: new THREE.Color(...tint),
    polygonOffset: true, polygonOffsetFactor: marks ? -2 : -1, polygonOffsetUnits: marks ? -4 : -2 });
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, {
      tMacro: { value: ctx.tex.macro.albedo }, uTile: { value: CONFIG.tile }, uMarks: { value: marks ? 1 : 0 },
      uWhite: { value: new THREE.Vector3(...ASSUMED.white) }, uYellow: { value: new THREE.Vector3(...ASSUMED.yellow) },
      uWL: { value: new THREE.Vector4(CONFIG.whiteAt, CONFIG.whiteHalfWidth, CONFIG.yellowAt, CONFIG.yellowHalfWidth) },
      uSpecOcc: { value: ASSUMED.specOcc },
    });
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform sampler2D tMacro; uniform float uTile, uMarks, uSpecOcc; uniform vec3 uWhite, uYellow; uniform vec4 uWL;
        float rHash(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }`)
      .replace('#include <map_fragment>', `#include <map_fragment>
        float uLat = vMapUv.x * uTile, uLen = vMapUv.y * uTile;
        float aw = fwidth(uLat) * 0.8 + 0.003;
        float wl = 1.0 - smoothstep(uWL.y - aw, uWL.y + aw, abs(abs(uLat) - uWL.x));
        float yl = 1.0 - smoothstep(uWL.w - aw, uWL.w + aw, abs(abs(uLat) - uWL.z));
        vec4 wearN = texture2D(tMacro, vec2(uLat * 0.37, uLen) / 23.0);
        float speck = rHash(floor(vec2(uLat, uLen) * 90.0));
        float paint = (wl + yl) * uMarks * smoothstep(0.18, 0.4, wearN.g * 0.8 + speck * 0.35);
        vec3 paintC = yl > wl ? uYellow : uWhite;
        float polish = exp(-pow(abs(uLat) - 0.55, 2.0) / 0.12) + exp(-pow(abs(uLat) - 1.85, 2.0) / 0.12);
        diffuseColor.rgb *= mix(1.0, 0.92, polish * uMarks);
        diffuseColor.rgb = mix(diffuseColor.rgb, paintC, paint);`)
      .replace('#include <roughnessmap_fragment>', `float roughnessFactor = roughness * texture2D( normalMap, vNormalMapUv ).a;
        roughnessFactor = mix(roughnessFactor * (1.0 - 0.28 * polish * uMarks), 0.55, paint);`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        if (any(isnan(normal))) normal = nonPerturbedNormal;
        normal = normalize(mix(normal, nonPerturbedNormal, paint * 0.75));`)
      .replace('#include <aomap_fragment>', '#include <aomap_fragment>\nreflectedLight.indirectSpecular *= uSpecOcc;');
  };
  m.customProgramCacheKey = () => 'road-asphalt-' + (marks ? 'm' : 'p');
  return m;
}

function roadGeometry(L) {
  const C = L.center, H = L.ASSUMED.asphaltHalf, lat = [-H, -H * 0.5, 0, H * 0.5, H];
  const pos = [], uv = [], nor = [], idx = [];
  for (let i = 0; i < C.length; i++) {
    const f = L.roadFrame(L.cum[i]);
    for (const u of lat) {
      pos.push(f.p[0] + f.r[0] * u, CONFIG.lift, f.p[1] + f.r[1] * u);
      nor.push(0, 1, 0); uv.push(u / CONFIG.tile, L.cum[i] / CONFIG.tile);
    }
  }
  const n = lat.length;
  for (let i = 0; i < C.length - 1; i++) for (let k = 0; k < n - 1; k++) {
    const a = i * n + k, b = a + 1, c = a + n, d = c + 1;
    idx.push(a, b, c, b, d, c);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx); fixWinding(g); g.computeBoundingSphere();
  return g;
}
function apronGeometry(L) {
  const P = L.apron.map(([x, z]) => new THREE.Vector2(x, z));
  const tris = THREE.ShapeUtils.triangulateShape(P, []);
  const pos = [], uv = [], nor = [];
  for (const p of P) { pos.push(p.x, CONFIG.lift * 0.8, p.y); uv.push(p.x / CONFIG.tile, p.y / CONFIG.tile); nor.push(0, 1, 0); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(tris.flat()); fixWinding(g); g.computeBoundingSphere();
  return g;
}
// make every triangle face up (+Y)
function fixWinding(g) {
  const p = g.attributes.position, ix = g.index.array;
  for (let t = 0; t < ix.length; t += 3) {
    const a = ix[t], b = ix[t + 1], c = ix[t + 2];
    const ux = p.getX(b) - p.getX(a), uz = p.getZ(b) - p.getZ(a), vx = p.getX(c) - p.getX(a), vz = p.getZ(c) - p.getZ(a);
    if (uz * vx - ux * vz < 0) { ix[t + 1] = c; ix[t + 2] = b; }
  }
  g.index.needsUpdate = true;
}

export function init(ctx) {
  const L = ctx.layout;
  const road = new THREE.Mesh(roadGeometry(L), asphaltMaterial(ctx, { marks: true, tint: ASSUMED.roadTint }));
  const apron = new THREE.Mesh(apronGeometry(L), asphaltMaterial(ctx, { marks: false, tint: ASSUMED.apronTint }));
  for (const m of [road, apron]) { m.receiveShadow = true; m.matrixAutoUpdate = false; ctx.scene.add(m); }
  road.name = 'road'; apron.name = 'apron';
  ctx.road = { road, apron, CONFIG, ASSUMED };
}
export function update() {}
