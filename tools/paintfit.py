# paintfit.py — fit the car's paint (and wheel colour) to the photo's car.
# Renders the 3D car at the photo's spot in headless Chrome (Kiln's normal look: tone curve, grade, fog) and
# compares its paint pixels with the photo: lightness percentiles (10/50/90), chroma percentiles (50/90), mean
# a*/b* overall and per lightness band (hue terms count double, so a blue or yellow cast is penalised), the
# reflections' sharpness and contrast (edge strength, local contrast, highlight brightness) and coarse 3 x 2 zones. Nelder-Mead on an emerald-family base colour (brightness, saturation, blue/green
# ratio), metalness, roughness, reflection strength, clear-coat strength and sharpness, reflection saturation. Prints the fitted values for car.js.
# usage: python3 tools/paintfit.py <url to index.html> <reference.png> <car_mask.png> [max evaluations] [start vector as JSON] [ranges as JSON, e.g. {"ro": [0.05, 0.14]}] [fixed values as JSON, e.g. {"cc": 1, "rs": 1}]
# R2.2 layered paint: python3 tools/paintfit.py URL ref/reference.png ref/car_mask.png 45 '[-1.61,3,-3,1.1,-0.4,0.69,0,0,-0.4]' '{"ro":[0.2,0.5],"ccr":[0.01,0.06]}' '{"cc":1,"rs":1}'
import asyncio, base64, json, sys, time
import cv2
import numpy as np
from scipy.optimize import minimize
from playwright.async_api import async_playwright

URL, REF, MASK = sys.argv[1], sys.argv[2], sys.argv[3]
MAXFEV = int(sys.argv[4]) if len(sys.argv) > 4 else 70
B = {'ro': [0.05, 0.45], 'ccr': [0.01, 0.15], **(json.loads(sys.argv[6]) if len(sys.argv) > 6 else {})}   # ranges; glossy runs narrow them
FIT_W, FIT_H = 836, 470
FIX = json.loads(sys.argv[7]) if len(sys.argv) > 7 else {}   # parameters held fixed (physical layered paint: clear coat 1, no reflection desaturation)
NAMES = ['V', 'S', 'kb', 'm', 'ro', 'e', 'cc', 'rs', 'ccr']   # what each entry of the parameter vector sets

GRAB = """() => {
  const k = window.kiln, gl = k.renderer.getContext();
  k.loop(performance.now());
  const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight, b = new Uint8Array(w * h * 4);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, b);
  let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
  return { w, h, vb: k.viewBox, data: btoa(s) };
}"""
MASKS_ON = """() => {
  const T = window.__THREE, k = window.kiln, car = k.scene.getObjectByName('car');
  const white = new T.MeshBasicMaterial({ color: 0xffffff }), red = new T.MeshBasicMaterial({ color: 0xff0000 }), black = new T.MeshBasicMaterial({ color: 0x000000 });
  window.__saved = [];
  car.traverse((o) => { if (!o.isMesh) return; window.__saved.push([o, o.material]);
    const m = Array.isArray(o.material) ? o.material[0] : o.material;
    o.material = /PaintTNR/i.test(m.name) ? white : /^(main|metalblack)$/.test(m.name) ? red : black; });
  k.scene.getObjectByName('sky').visible = false; return true;
}"""
MASKS_OFF = """() => { window.__saved.forEach(([o, m]) => { o.material = m; }); window.kiln.scene.getObjectByName('sky').visible = true; return true; }"""
HIDE_WORLD = """() => { const k = window.kiln; k.renderer.setAnimationLoop(null);
  k.scene.children.forEach((o) => { if (o.name !== 'car' && o.name !== 'sky' && !o.isLight && o.visible) o.visible = false; }); return true; }"""
SET = """(p) => { const car = window.kiln.scene.getObjectByName('car');
  car.traverse((o) => { if (!o.isMesh) return; (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => {
    if (/PaintTNR/i.test(m.name)) { m.color.setRGB(p.r, p.g, p.b); m.metalness = p.m; m.roughness = p.ro; m.envMapIntensity = p.e; m.clearcoat = p.cc; m.clearcoatRoughness = p.ccr; }
    window.kiln.car.reflSat.value = p.rs;
  }); }); return true; }"""


def decode(res):
    a = np.frombuffer(base64.b64decode(res['data']), np.uint8).reshape(res['h'], res['w'], 4)[::-1, :, :3]
    vb = res['vb']; a = a[vb['top']:vb['top'] + vb['height'], vb['left']:vb['left'] + vb['width']]
    return np.ascontiguousarray(a[..., ::-1])   # BGR


def lab(bgr):
    return cv2.cvtColor(bgr.astype(np.float32) / 255, cv2.COLOR_BGR2LAB)


def params(x):
    # base colour in the photo's emerald family: brightness V, saturation S, blue/green ratio kb (red follows from S)
    sig = lambda v: 1 / (1 + np.exp(-v))
    V, S, kb = float(np.exp(x[0])), float(0.6 + 0.4 * sig(x[1])), float(0.3 + 0.7 * sig(x[2]))
    r, g, b = V * (1 - S), V, V * ((1 - S) + S * kb)
    q = {'r': r, 'g': g, 'b': b, 'm': float(sig(x[3])), 'ro': float(B['ro'][0] + (B['ro'][1] - B['ro'][0]) * sig(x[4])), 'e': float(np.exp(x[5])), 'cc': float(0.1 + 0.9 * sig(x[6])), 'rs': float(sig(x[7])), 'ccr': float(B['ccr'][0] + (B['ccr'][1] - B['ccr'][0]) * sig(x[8]))}
    q.update({k: float(v) for k, v in FIX.items()}); return q


async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path='/usr/bin/google-chrome', headless=True, args=['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'])
        page = await b.new_page(viewport={'width': FIT_W, 'height': FIT_H}, device_scale_factor=1)
        await page.route('**/*fonts.g*/**', lambda r: r.abort())
        page.set_default_timeout(600000)
        t0 = time.time()
        await page.goto(URL + '#photo&settle=2&stock', timeout=120000)
        while time.time() - t0 < 1200:
            await asyncio.sleep(3)
            if await page.evaluate('() => !!window.__modelReady'): break
        await page.evaluate(HIDE_WORLD)
        print('ready', round(time.time() - t0), 's', flush=True)
        await page.evaluate(MASKS_ON); mk = decode(await page.evaluate(GRAB)); await page.evaluate(MASKS_OFF)
        H, W = mk.shape[:2]
        photo = cv2.resize(cv2.imread(REF), (W, H), interpolation=cv2.INTER_AREA)
        pcar = cv2.resize(cv2.imread(MASK, 0), (W, H), interpolation=cv2.INTER_AREA) > 127
        er = lambda m: cv2.erode(m.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0
        paint = er((mk[..., 0] > 200) & (mk[..., 1] > 200) & (mk[..., 2] > 200)) & er(pcar)
        PL = lab(photo); pch = np.hypot(PL[..., 1], PL[..., 2])
        paint &= ((PL[..., 1] < -3) & (pch > 6)) | (PL[..., 0] > 45)   # where the photo shows paint (green) or a bright reflection, not its black trims
        rims = er((mk[..., 2] > 200) & (mk[..., 1] < 60)) & er(pcar)
        ys, xs = np.where(pcar); x0, x1, y0, y1 = xs.min(), xs.max() + 1, ys.min(), ys.max() + 1
        cells = []
        for i in range(3):
            for j in range(2):
                c = np.zeros_like(paint); c[y0 + (y1 - y0) * j // 2:y0 + (y1 - y0) * (j + 1) // 2, x0 + (x1 - x0) * i // 3:x0 + (x1 - x0) * (i + 1) // 3] = True
                c &= paint
                if c.sum() >= 60: cells.append(c)
        P = lab(photo)
        pstats = [(P[c].mean(0), P[c][:, 0].std(), c.sum()) for c in cells]

        BANDS = [0, 12, 24, 36, 101]
        inner = cv2.erode(paint.astype(np.uint8), np.ones((5, 5), np.uint8)) > 0   # away from the outline, for the reflection terms

        def dist(L, ref=None):   # paint: lightness and chroma percentiles, mean a*/b* overall and per lightness band, highlights, reflection detail
            v = L[paint]; ch = np.hypot(v[:, 1], v[:, 2]); out = [np.percentile(v[:, 0], [10, 50, 90]), np.percentile(ch, [50, 90]), v[:, 1:].mean(0)]
            for lo, hi in zip(BANDS[:-1], BANDS[1:]):
                m = (v[:, 0] >= lo) & (v[:, 0] < hi)
                out.append(v[m, 1:].mean(0) if m.sum() >= 30 else (ref[len(out)] if ref is not None else np.zeros(2)))
            Lc = np.ascontiguousarray(L[..., 0])
            gm = np.hypot(cv2.Sobel(Lc, cv2.CV_32F, 1, 0, ksize=3), cv2.Sobel(Lc, cv2.CV_32F, 0, 1, ksize=3))
            mu = cv2.blur(Lc, (5, 5)); sd = np.sqrt(np.maximum(cv2.blur(Lc * Lc, (5, 5)) - mu * mu, 0))
            out.append(np.percentile(v[:, 0], [97, 99.5]))
            out.append(np.array([gm[inner].mean(), np.percentile(gm[inner], 90) / 3, sd[inner].mean() * 2]))
            return out
        pd = dist(P)
        WT = [1, 1, 2, 2, 2, 2, 2, 1, 2]   # lightness, chroma, mean a*/b*, a*/b* per lightness band (hue counts double), highlights, reflection detail (double)
        dd = lambda a, b: float(sum(w * np.abs(x - y).sum() for w, x, y in zip(WT, a, b)) / sum(w * np.size(x) for w, x in zip(WT, a)))
        prim = P[rims].mean(0) if rims.sum() > 20 else None
        print('paint px', int(paint.sum()), 'cells', len(cells), 'rim px', int(rims.sum()), 'photo highlights/detail', [np.round(x, 1).tolist() for x in pd[-2:]], flush=True)
        n = [0]; best = [1e9, None]

        async def loss_async(x):
            q = params(x)
            await page.evaluate(SET, q)
            R = lab(decode(await page.evaluate(GRAB)))
            num = den = 0.0
            for c, (pm, ps, cnt) in zip(cells, pstats):
                num += cnt * np.linalg.norm(R[c].mean(0) - pm); den += cnt
            f = dd(dist(R, pd), pd) + 0.5 * num / den
            n[0] += 1
            if f < best[0]: best[0], best[1] = f, q
            print(n[0], round(f, 3), {k: round(v, 4) for k, v in q.items()}, round(time.time() - t0), 's', flush=True)
            return f

        loop = asyncio.get_running_loop()
        x0v = np.array([np.log(0.075), 2.48, -1.94, 0.3, -0.73, 0.4, 3.0, 0.46, -1.3]) if len(sys.argv) < 6 else np.array(json.loads(sys.argv[5]))   # start: previous fit, glossier (roughness 0.18)
        hist = {}

        free = [i for i, k in enumerate(NAMES) if k not in FIX]

        def f(xf):   # Nelder-Mead runs in a worker thread; each call renders in the page
            x = x0v.copy(); x[free] = xf
            key = tuple(np.round(x, 6))
            if key not in hist: hist[key] = asyncio.run_coroutine_threadsafe(loss_async(x), loop).result()
            return hist[key]

        init = (np.diag([0.4, 1.0, 1.0, 1.0, 1.2, 0.5, 1.5, 1.0, 1.2]) + x0v)[np.ix_(free, free)]
        xf0 = x0v[free]
        res = await loop.run_in_executor(None, lambda: minimize(f, xf0, method='Nelder-Mead', options={'maxfev': MAXFEV, 'initial_simplex': np.vstack([xf0, init]), 'xatol': 0.02, 'fatol': 0.02}))
        q = best[1]
        print('BEST', round(best[0], 3), json.dumps({k: round(v, 4) for k, v in q.items()}))
        await page.evaluate(SET, q)
        cv2.imwrite('/home/claude/road/paintfit_best.png', decode(await page.evaluate(GRAB)))
        cv2.imwrite('/home/claude/road/paintfit_photo.png', photo)
        await b.close()

asyncio.run(main())
