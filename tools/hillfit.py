# hillfit.py — fit the hill shoulder beyond the far bend (layout.js ASSUMED.shoulder) to the photo's skyline.
# Renders the photo's view (terrain, road and sky only), rebuilds the terrain for each candidate shoulder
# (centre x/z, radius, height), traces the skyline in columns 1020-1668 (photo pixels) and compares it with
# the photo's skyline (mean absolute difference in rows). Nelder-Mead. Prints the fitted values.
# usage: python3 tools/hillfit.py <url to index.html> <reference.png> [evals]
import asyncio, base64, json, sys, time
import cv2
import numpy as np
from scipy.optimize import minimize
from playwright.async_api import async_playwright

URL, REF = sys.argv[1], sys.argv[2]
MAXFEV = int(sys.argv[3]) if len(sys.argv) > 3 else 80
FW, FH = 836, 470
COLS = np.arange(1020, 1669, 4)
GRAB = """() => {
  const k = window.kiln, gl = k.renderer.getContext();
  k.loop(performance.now());
  const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight, b = new Uint8Array(w * h * 4);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, b);
  let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
  return { w, h, vb: k.viewBox, data: btoa(s) };
}"""
SETUP = """() => { const k = window.kiln; k.renderer.setAnimationLoop(null);
  k.scene.traverse((o) => { if ((o.isInstancedMesh || /^grass/.test(o.name) || o.name === 'car') && o.visible) o.visible = false; });
  return JSON.stringify(k.layout.ASSUMED.shoulder); }"""
SET = """(p) => { const k = window.kiln; Object.assign(k.layout.ASSUMED.shoulder, p); k.terrain.rebuild(); return true; }"""


def decode(res):
    a = np.frombuffer(base64.b64decode(res['data']), np.uint8).reshape(res['h'], res['w'], 4)[::-1, :, :3]
    vb = res['vb']; return np.ascontiguousarray(a[vb['top']:vb['top'] + vb['height'], vb['left']:vb['left'] + vb['width']][..., ::-1])


def skyline(im, cols):
    b, g, r = [im[..., i].astype(int) for i in range(3)]
    sky = ((b > 150) & (b > g + 15) & (g > r)) | ((b > 200) & (g > 200) & (r > 190))
    out = []
    for x in cols:
        col = sky[:, x]; y = 0
        while y < len(col) and col[y]: y += 1
        out.append(y)
    return np.array(out, float)


async def main():
    photo = cv2.imread(REF)
    target = skyline(photo, COLS) / 2                                 # in render (half size) rows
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
        start = json.loads(await page.evaluate(SETUP))
        print('ready', round(time.time() - t0), 's, start', start, flush=True)
        n = [0]; best = [1e9, None, None]

        async def loss_async(x):
            q = {'x': float(x[0]), 'z': float(x[1]), 'radius': float(max(40.0, x[2])), 'height': float(max(2.0, x[3]))}
            await page.evaluate(SET, q)
            sk = skyline(decode(await page.evaluate(GRAB)), (COLS / 2).astype(int))
            f = float(np.mean(np.abs(sk - target)))
            n[0] += 1
            if f < best[0]: best[0], best[1], best[2] = f, q, sk
            if n[0] % 10 == 1: print(n[0], round(f, 2), {k: round(v, 1) for k, v in q.items()}, round(time.time() - t0), 's', flush=True)
            return f

        loop = asyncio.get_running_loop(); hist = {}

        def f(x):
            key = tuple(np.round(x, 3))
            if key not in hist: hist[key] = asyncio.run_coroutine_threadsafe(loss_async(x), loop).result()
            return hist[key]
        x0 = np.array([start['x'], start['z'], start['radius'], start['height']])
        init = np.vstack([x0, x0 + np.diag([40.0, 60.0, 60.0, 12.0])])
        await loop.run_in_executor(None, lambda: minimize(f, x0, method='Nelder-Mead', options={'maxfev': MAXFEV, 'initial_simplex': init, 'xatol': 1.0, 'fatol': 0.1}))
        print('BEST', round(best[0], 2), 'rows (half size)', json.dumps({k: round(v, 1) for k, v in best[1].items()}), flush=True)
        print('skyline photo', (target[::8]).astype(int).tolist(), '\nskyline kiln ', best[2][::8].astype(int).tolist(), flush=True)
        await page.evaluate(SET, best[1])
        cv2.imwrite('/home/claude/road/hillfit_best.png', decode(await page.evaluate(GRAB)))
        await b.close()

asyncio.run(main())
