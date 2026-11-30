# lightfit.py — calibrate the sun and sky light from the photo's road.
# At the photo's spot, the lay-by asphalt is seen both in sunlight and in the car's shadow. Shadowed asphalt is
# lit by the sky alone; sunlit asphalt by sun + sky; their colours fix the sun's intensity and colour and the sky
# light's strength (the asphalt's own albedo cancels in the ratio; its brightness level stays as the texture
# makes it, only its tint is fitted, kept within 10% of neutral; the sun may not turn bluer than red).
# Nelder-Mead on: sun intensity, sun red/blue balance, sky light (scene
# environment intensity), asphalt tint red/blue, warm bounce light (ambient fill in shadows). Targets: mean Lab of sunlit and of shadowed lay-by pixels.
# usage: python3 tools/lightfit.py <url> <reference.png> <car_mask.png> <car_shadow_mask.png> <sun elevation> <sun azimuth> [evals] [3D car silhouette png]
import asyncio, base64, json, sys, time
import cv2
import numpy as np
from scipy.optimize import minimize
from playwright.async_api import async_playwright

URL, REF, CARM, SHM = sys.argv[1:5]
EL, AZ = float(sys.argv[5]), float(sys.argv[6])
MAXFEV = int(sys.argv[7]) if len(sys.argv) > 7 else 80
CAR3D = sys.argv[8] if len(sys.argv) > 8 else None   # the 3D car's own outline (its widebody front reaches past the photo's car)
FW, FH = 836, 470
GRAB = """() => {
  const k = window.kiln, gl = k.renderer.getContext();
  k.loop(performance.now());
  const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight, b = new Uint8Array(w * h * 4);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, b);
  let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
  return { w, h, vb: k.viewBox, data: btoa(s) };
}"""
SETUP = """() => { const k = window.kiln; k.renderer.setAnimationLoop(null);
  k.scene.traverse((o) => { if ((/^grass/.test(o.name) || o.isInstancedMesh) && o.visible) o.visible = false; }); return true; }"""
SET = """(p) => { const k = window.kiln, A = k.sky.ASSUMED;
  A.sun.intensity = p.I; A.sun.color = [p.sr, 1.0, p.sb];
  k.sky.setSun(p.el, p.az); k.scene.environmentIntensity = p.E; A.envIntensity = p.E;
  k.road.apron.material.color.setRGB(p.tr * p.t, p.t, p.tb * p.t);
  const bl = k.scene.getObjectByName('bounce'); if (bl) { bl.intensity = p.A; A.bounce.intensity = p.A; }
  k.renderer.shadowMap.needsUpdate = true; return true; }"""


def decode(res):
    a = np.frombuffer(base64.b64decode(res['data']), np.uint8).reshape(res['h'], res['w'], 4)[::-1, :, :3]
    vb = res['vb']; return np.ascontiguousarray(a[vb['top']:vb['top'] + vb['height'], vb['left']:vb['left'] + vb['width']][..., ::-1])


def lab(bgr):
    return cv2.cvtColor(bgr.astype(np.float32) / 255, cv2.COLOR_BGR2LAB)


async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path='/usr/bin/google-chrome', headless=True, args=['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'])
        page = await b.new_page(viewport={'width': FW, 'height': FH}, device_scale_factor=1)
        await page.route('**/*fonts.g*/**', lambda r: r.abort())
        page.set_default_timeout(600000)
        t0 = time.time()
        await page.goto(URL + '#photo&settle=2&stock', timeout=120000)
        while time.time() - t0 < 900:
            await asyncio.sleep(3)
            if await page.evaluate('() => !!window.__modelReady'): break
        await page.evaluate(SETUP)
        base = json.loads(await page.evaluate("() => JSON.stringify({ I: window.kiln.sky.ASSUMED.sun.intensity, c: window.kiln.sky.ASSUMED.sun.color, E: window.kiln.scene.environmentIntensity, t: window.kiln.road.apron.material.color.toArray() })"))
        print('ready', round(time.time() - t0), 's, current', base, flush=True)
        photo = cv2.resize(cv2.imread(REF), (FW, FH), interpolation=cv2.INTER_AREA)
        car = cv2.resize(cv2.imread(CARM, 0), (FW, FH), interpolation=cv2.INTER_AREA) > 127
        shp = cv2.resize(cv2.imread(SHM, 0), (FW, FH), interpolation=cv2.INTER_AREA) > 127
        if CAR3D: car |= cv2.resize(cv2.imread(CAR3D, 0), (FW, FH), interpolation=cv2.INTER_AREA) > 127
        nocar = ~(cv2.dilate(car.astype(np.uint8), np.ones((9, 9), np.uint8)) > 0)
        shadow = (cv2.erode(shp.astype(np.uint8), np.ones((5, 5), np.uint8)) > 0) & nocar
        ys, xs = np.mgrid[0:FH, 0:FW]
        lit = (ys > 372) & (ys < 450) & (xs > 30) & (xs < 560) & nocar & ~(cv2.dilate(shp.astype(np.uint8), np.ones((15, 15), np.uint8)) > 0)
        P = lab(photo); tgt = [P[lit].mean(0), P[shadow].mean(0)]
        print('regions px: lit', int(lit.sum()), 'shadow', int(shadow.sum()), '| photo Lab lit', np.round(tgt[0], 1).tolist(), 'shadow', np.round(tgt[1], 1).tolist(), flush=True)
        t_lum = float(np.mean(base['t']))
        sig = lambda v: 1 / (1 + np.exp(-v))

        def params(x):
            return {'el': EL, 'az': AZ, 'I': float(np.exp(x[0])), 'sr': float(np.exp(x[1])), 'sb': float(np.exp(x[2])), 'E': float(np.exp(x[3])),
                    't': t_lum, 'tr': float(np.exp(x[4])), 'tb': float(np.exp(x[5])), 'A': float(np.exp(x[6]))}
        n = [0]; best = [1e9, None, None]

        async def loss_async(x):
            q = params(x); await page.evaluate(SET, q)
            R = lab(decode(await page.evaluate(GRAB)))
            got = [R[lit].mean(0), R[shadow].mean(0)]
            f = float(np.linalg.norm(got[0] - tgt[0]) + 1.5 * np.linalg.norm(got[1] - tgt[1]))
            # physical priors: asphalt within 10% of neutral, a sun no bluer than it is red
            f += 8 * (max(0.0, abs(np.log(q['tr'])) - 0.1) + max(0.0, abs(np.log(q['tb'])) - 0.1)) + 8 * max(0.0, np.log(q['sb']) - np.log(q['sr']))
            n[0] += 1
            if f < best[0]: best[0], best[1], best[2] = f, q, [np.round(g, 1).tolist() for g in got]
            if n[0] % 10 == 1: print(n[0], round(f, 2), {k: round(v, 3) for k, v in q.items()}, round(time.time() - t0), 's', flush=True)
            return f

        loop = asyncio.get_running_loop(); hist = {}

        def f(x):
            key = tuple(np.round(x, 6))
            if key not in hist: hist[key] = asyncio.run_coroutine_threadsafe(loss_async(x), loop).result()
            return hist[key]
        x0 = np.array([np.log(base['I']), np.log(base['c'][0]), np.log(base['c'][2] / max(base['c'][1], 1e-3)), np.log(base['E']), 0.0, 0.0, np.log(0.15)])
        init = np.vstack([x0, x0 + np.diag([0.3, 0.2, 0.2, 0.4, 0.1, 0.1, 1.2])])
        await loop.run_in_executor(None, lambda: minimize(f, x0, method='Nelder-Mead', options={'maxfev': MAXFEV, 'initial_simplex': init, 'xatol': 0.01, 'fatol': 0.05}))
        print('BEST', round(best[0], 2), json.dumps({k: round(v, 4) for k, v in best[1].items()}), 'render Lab lit/shadow', best[2], 'photo', [np.round(t, 1).tolist() for t in tgt], flush=True)
        await page.evaluate(SET, best[1])
        cv2.imwrite('/home/claude/road/lightfit_best.png', decode(await page.evaluate(GRAB)))
        await b.close()

asyncio.run(main())
