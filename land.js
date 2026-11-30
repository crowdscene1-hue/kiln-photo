// land.js — the ground: one polar mesh centred on the overlook (0.25 m cells near the car, 400 m cells
// at the 28 km horizon), shaded with 2K meadow / forest / rock layers, plus the height texture the GPU
// grass reads. Distance haze comes from the post pass (sky-coloured height fog).
import * as THREE from 'three';

export const CONFIG = {
  center: [0, -10], radius: 28000, rings: 176, segments: 512,
  tiles: { meadow: 3.5, forest: 60, rock: 6 },
  grassTex: { half: 90, cells: 360 },     // GPU-grass height field: 180 m square, 0.5 m cells
};
export const ASSUMED = {
  tussocks: { cellRadius: [0.8, 0.18, 0.32, 0], height: [0.25, 0.55] },   // grass clumps: grid (m), radius range (m); height range (m) sets their shadows
  forest: { scale: 0.0011, threshold: -0.06, start: 160 },
  dryNear: 70,                            // metres: the verge by the road is drier than the valley
  specOcc: 0.35,
};

function ringRadius(i, n, R) { const b = Math.log(R / 5.2 + 1) / n; return 5.2 * (Math.exp(b * i) - 1); }

function terrainMaterial(ctx) {
  const t = ctx.tex;
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, metalness: 0 });
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, {
      tMA: { value: t.meadow.albedo }, tMN: { value: t.meadow.normal },
      tFA: { value: t.forest.albedo }, tFN: { value: t.forest.normal },
      tRA: { value: t.rock.albedo }, tRN: { value: t.rock.normal },
      tMacro: { value: t.macro.albedo },
      uTiles: { value: new THREE.Vector3(CONFIG.tiles.meadow, CONFIG.tiles.forest, CONFIG.tiles.rock) },
      uForest: { value: new THREE.Vector3(ASSUMED.forest.scale, ASSUMED.forest.threshold, ASSUMED.forest.start) },
      uShoulder: { value: new THREE.Vector4(ctx.layout.ASSUMED.shoulder.x, ctx.layout.ASSUMED.shoulder.z, ctx.layout.ASSUMED.shoulder.radius, 0.85) },
      uDryNear: { value: ASSUMED.dryNear }, uSpecOcc: { value: ASSUMED.specOcc },
      uTuss: { value: new THREE.Vector4(...ASSUMED.tussocks.cellRadius) }, uTussH: { value: new THREE.Vector2(...ASSUMED.tussocks.height) }, uSunW: { value: ctx.sun.dir },
    });
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vTW; varying vec3 vTN;')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvTW = (modelMatrix * vec4(transformed, 1.0)).xyz; vTN = normalize(mat3(modelMatrix) * objectNormal);');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vTW; varying vec3 vTN;
        uniform sampler2D tMA, tMN, tFA, tFN, tRA, tRN, tMacro;
        uniform vec3 uTiles, uForest; uniform vec4 uShoulder; uniform float uDryNear, uSpecOcc;
        uniform vec4 uTuss; uniform vec2 uTussH; uniform vec3 uSunW;
        float kSunVis = 1.0;   // sun reaching this point past the grass clumps (the sun is the only direct light)
        vec4 kTH(vec2 p){ vec4 p4 = fract(vec4(p.xyxy) * vec4(0.1031, 0.1030, 0.0973, 0.1099)); p4 += dot(p4, p4.wzxy + 33.33); return fract((p4.xxyz + p4.yzzw) * p4.zywx); }
        vec3 kU(vec4 s){ return s.xyz * 2.0 - 1.0; }`)
      .replace('#include <map_fragment>', `
        float tDist = length(vTW.xz - cameraPosition.xz);
        vec4 mac = texture2D(tMacro, vTW.xz / 400.0);
        vec4 mac2 = texture2D(tMacro, vTW.xz * uForest.x);
        vec3 nW = normalize(vTN);
        vec2 uvM = vTW.xz / uTiles.x, uvF = vTW.xz / uTiles.y, uvR = vTW.xz / uTiles.z;
        vec4 mA = texture2D(tMA, uvM), mN = texture2D(tMN, uvM);
        vec4 fA = texture2D(tFA, uvF), fN = texture2D(tFN, uvF);
        vec4 rA = texture2D(tRA, uvR), rN = texture2D(tRN, uvR);
        float wR = smoothstep(0.42, 0.62, 1.0 - nW.y + (mac.g - 0.5) * 0.15);
        float wF = smoothstep(uForest.y - 0.06, uForest.y + 0.06, mac2.r - 0.5 + (mac.g - 0.5) * 0.25) * smoothstep(uForest.z, uForest.z * 2.0, tDist) * (1.0 - wR);
        { float dsh = length(vTW.xz - uShoulder.xy) / uShoulder.z; float fpS = dsh < 1.0 ? (1.0 - dsh * dsh) * (1.0 - dsh * dsh) : 0.0; wF *= 1.0 - uShoulder.w * fpS; }   // the photo's shoulder is grass with a few tree lines
        vec3 w = vec3((1.0 - wR) * (1.0 - wF), wF, wR);
        vec3 hh = vec3(mA.a, fA.a, rA.a) + w;
        float hm = max(max(hh.x, hh.y), hh.z) - 0.2;
        vec3 bw = max(hh - hm, 0.0) * step(0.002, w); bw /= max(bw.x + bw.y + bw.z, 1e-4);
        // meadow: drier and lighter beside the road, greener down in the valley
        float dry = 1.0 - smoothstep(uDryNear * 0.4, uDryNear, tDist);
        vec3 meadow = mA.rgb * mix(vec3(0.85, 1.05, 0.75), vec3(1.25, 1.05, 0.62), dry) * mix(0.8, 1.2, mac.r);
        vec3 albedo = meadow * bw.x + fA.rgb * mix(0.75, 1.15, mac.b) * bw.y + rA.rgb * vec3(1.15, 1.1, 1.0) * bw.z;
        diffuseColor.rgb *= albedo;
        {   // grass clumps (tussocks): on a 0.8 m grid, 0.25-0.55 m tall, each throwing its shadow down-sun; between them
            // shorter grass and litter. Drawn while a clump spans a few pixels; farther away the meadow texture averages them.
          float mpp = max(length(dFdx(vTW.xz)), length(dFdy(vTW.xz)));   // ground metres per pixel, along the more foreshortened axis
          float fade = (1.0 - smoothstep(0.15, 0.45, mpp)) * bw.x;   // until a clump is about a pixel wide
          if (fade > 0.01) {
            vec2 p = vTW.xz / uTuss.x, ip = floor(p), sd = normalize(uSunW.xz + vec2(1e-5));
            float cotE = length(uSunW.xz) / max(uSunW.y, 0.05), on = 0.0, sh = 0.0;
            for (int j = -2; j <= 2; j++) for (int i = -2; i <= 2; i++) {
              vec2 c = ip + vec2(float(i), float(j)); vec4 h = kTH(c);
              if (h.w > 0.68) continue;   // about two cells in three hold a clump
              vec2 q = p - (c + 0.2 + 0.6 * h.xy);
              float r = mix(uTuss.y, uTuss.z, h.z) / uTuss.x, L = mix(uTussH.x, uTussH.y, h.z) * cotE / uTuss.x;
              on = max(on, 1.0 - smoothstep(r * 0.7, r, length(q)));
              float a = dot(q, -sd), t = clamp(a, 0.0, L);
              sh = max(sh, (1.0 - smoothstep(r * 0.65, r * 1.05, length(q + sd * t))) * step(0.0, a));
            }
            sh *= 1.0 - on;   // the clumps' own tops are in the sun
            diffuseColor.rgb *= mix(vec3(1.0), mix(vec3(0.72, 0.70, 0.66), vec3(1.2, 1.18, 1.05), on), fade);   // litter and short grass between, sunlit blade tips on top
            kSunVis = 1.0 - 0.85 * sh * fade;
          }
        }
        vec3 tN = normalize(kU(mN) * bw.x + kU(fN) * bw.y + kU(rN) * bw.z);
        float tRough = mN.a * bw.x + fN.a * bw.y + rN.a * bw.z;`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = roughness * tRough;')
      .replace('#include <normal_fragment_maps>', `{
        vec3 Tv = normalize((viewMatrix * vec4(1.0, 0.0, 0.0, 0.0)).xyz), Bv = normalize((viewMatrix * vec4(0.0, 0.0, 1.0, 0.0)).xyz), Nv = normal;
        Tv = normalize(Tv - Nv * dot(Nv, Tv)); Bv = normalize(Bv - Nv * dot(Nv, Bv) - Tv * dot(Tv, Bv));
        vec3 nn = normalize(Tv * tN.x + Bv * tN.y + Nv * tN.z);
        if (!any(isnan(nn))) normal = nn;
      }`)
      .replace('#include <aomap_fragment>', '#include <aomap_fragment>\nreflectedLight.indirectSpecular *= uSpecOcc;\nreflectedLight.directDiffuse *= kSunVis; reflectedLight.directSpecular *= kSunVis;');
  };
  m.customProgramCacheKey = () => 'road-terrain';
  return m;
}

function grassHeightTexture(ctx) {
  const L = ctx.layout, G = CONFIG.grassTex, N = G.cells + 1, step = (2 * G.half) / G.cells;
  const cx = 0, cz = -10;
  const H = new Float32Array(N * N), A = new Uint8Array(N * N);
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const x = cx - G.half + i * step, z = cz - G.half + j * step, k = j * N + i;
    H[k] = L.heightAt(x, z); A[k] = L.onAsphalt(x, z) ? 1 : 0;
  }
  const data = new Float32Array(N * N * 2);
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const k = j * N + i, il = Math.max(0, i - 1), ir = Math.min(N - 1, i + 1), jd = Math.max(0, j - 1), ju = Math.min(N - 1, j + 1);
    let g = A[k] ? 0 : 1;
    if (g) {
      const sl = Math.hypot(H[j * N + ir] - H[j * N + il], H[ju * N + i] - H[jd * N + i]) / (2 * step);
      g *= 1 - smooth(0.6, 1.0, sl);
      if (A[j * N + il] || A[j * N + ir] || A[jd * N + i] || A[ju * N + i]) g *= 0.15;   // bare gravel lip at the asphalt edge
    }
    data[k * 2] = H[k]; data[k * 2 + 1] = g;
  }
  const tex = new THREE.DataTexture(data, N, N, THREE.RGFormat, THREE.FloatType);
  tex.minFilter = tex.magFilter = THREE.NearestFilter; tex.needsUpdate = true;
  return { tex, N, half: G.half, center: [cx, cz] };
}
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

export function init(ctx) {
  const L = ctx.layout, { rings, segments, radius } = CONFIG, [cx, cz] = CONFIG.center;
  const nV = (rings + 1) * segments;
  const pos = new Float32Array(nV * 3);
  for (let i = 0; i <= rings; i++) {
    const r = ringRadius(i, rings, radius);
    for (let j = 0; j < segments; j++) {
      const a = (j / segments) * Math.PI * 2, k = (i * segments + j) * 3;
      const x = cx + Math.sin(a) * r, z = cz - Math.cos(a) * r;
      pos[k] = x; pos[k + 1] = L.heightAt(x, z) - (r > 4000 ? (r * r) / (2 * 6.371e6) : 0); pos[k + 2] = z;   // earth curvature far out
    }
  }
  const idx = new Uint32Array(rings * segments * 6); let p = 0;
  for (let i = 0; i < rings; i++) for (let j = 0; j < segments; j++) {
    const a = i * segments + j, b = i * segments + ((j + 1) % segments), c = a + segments, d = b + segments;
    idx[p++] = a; idx[p++] = b; idx[p++] = c; idx[p++] = b; idx[p++] = d; idx[p++] = c;   // counter-clockwise seen from above
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  geo.computeVertexNormals(); geo.computeBoundingSphere();
  const mesh = new THREE.Mesh(geo, terrainMaterial(ctx));
  mesh.receiveShadow = true; mesh.castShadow = false; mesh.frustumCulled = false; mesh.name = 'terrain';
  mesh.matrixAutoUpdate = false;
  ctx.scene.add(mesh);
  const gt = grassHeightTexture(ctx);
  // the Kiln grass module expects ctx.terrain: a height texture centred on (0,0) plus sample()
  const rebuild = () => {   // re-read every vertex height (after a layout change), then normals
    for (let i = 0; i <= rings; i++) {
      const r = ringRadius(i, rings, radius);
      for (let j = 0; j < segments; j++) {
        const k = (i * segments + j) * 3;
        pos[k + 1] = L.heightAt(pos[k], pos[k + 2]) - (r > 4000 ? (r * r) / (2 * 6.371e6) : 0);
      }
    }
    geo.attributes.position.needsUpdate = true; geo.computeVertexNormals(); geo.computeBoundingSphere();
  };
  ctx.terrain = {
    heightTex: gt.tex, N: gt.N, half: gt.half, offset: gt.center, water: -1e9,
    sample: (x, z) => L.heightAt(x, z), mesh, walkHalf: 1200, rebuild,
  };
  ctx.stats.terrainTris = idx.length / 3;
}
export function update() {}
