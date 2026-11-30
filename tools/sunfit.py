# sunfit.py — find the sun direction from the photo's car shadow.
# Renders the photo's view with every ground surface white, the car invisible to the camera but still casting
# its shadow, and the rest of the world hidden; for each sun elevation/azimuth compares the rendered shadow with
# the photo's shadow (ref/car_shadow_mask.png) outside the car's outline (intersection over union).
# usage: python3 tools/sunfit.py <url to index.html> <car_mask.png> <car_shadow_mask.png>
import asyncio, base64, json, sys, time
import cv2
import numpy as np
from playwright.async_api import async_playwright

URL, CARM, SHM = sys.argv[1], sys.argv[2], sys.argv[3]
FW, FH = 836, 470

GRAB = """() => {
  const k = window.kiln, gl = k.renderer.getContext();
  k.loop(performance.now());
  const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight, b = new Uint8Array(w * h * 4);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, b);
  let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
  return { w, h, vb: k.viewBox, data: btoa(s) };
}"""
SETUP = """() => { const T = window.__THREE, k = window.kiln; k.renderer.setAnimationLoop(null);
  const white = new T.MeshLambertMaterial({ color: 0xffffff });
  const ground = new Set([k.terrain && k.terrain.mesh, k.road && k.road.road, k.road && k.road.apron].filter(Boolean));
  k.scene.traverse((o) => { if (!o.isMesh) return;
    let car = false; for (let p = o; p; p = p.parent) if (p.name === 'car') car = true;
    if (car) { (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => { m.colorWrite = false; m.depthWrite = false; }); return; }
    if (ground.has(o)) { o.material = white; o.receiveShadow = true; return; }
    if (o.name !== 'sky') o.visible = false; });
  k.post.CONFIG.fog.density = 0; k.post.CONFIG.bloom.strength = 0; k.post.CONFIG.vignette = 0;
  return JSON.stringify({ ground: ground.size }); }"""
SUN = """([el, az]) => { window.kiln.sky.setSun(el, az); window.kiln.renderer.shadowMap.needsUpdate = true; return true; }"""


def decode(res):
    a = np.frombuffer(base64.b64decode(res['data']), np.uint8).reshape(res['h'], res['w'], 4)[::-1, :, :3]
    vb = res['vb']; return np.ascontiguousarray(a[vb['top']:vb['top'] + vb['height'], vb['left']:vb['left'] + vb['width']][..., ::-1])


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
        print('ready', round(time.time() - t0), 's', await page.evaluate(SETUP), flush=True)
        car = cv2.resize(cv2.imread(CARM, 0), (FW, FH), interpolation=cv2.INTER_AREA) > 127
        shp = cv2.resize(cv2.imread(SHM, 0), (FW, FH), interpolation=cv2.INTER_AREA) > 127
        outside = ~(cv2.dilate(car.astype(np.uint8), np.ones((5, 5), np.uint8)) > 0)
        roi = (cv2.dilate(car.astype(np.uint8), np.ones((121, 241), np.uint8)) > 0) & outside
        roi[:int(FH * 0.6)] = False                                  # ground band below the car's waist
        shp &= roi

        async def iou(el, az, save=None):
            await page.evaluate(SUN, [el, az])
            im = decode(await page.evaluate(GRAB)); L = cv2.cvtColor(im, cv2.COLOR_BGR2GRAY).astype(np.float32)
            lit = np.median(L[roi])
            sh = roi & (L < 0.6 * lit)
            if save: cv2.imwrite(save, im)
            inter = (sh & shp).sum(); uni = (sh | shp).sum()
            return inter / max(uni, 1), int(sh.sum())

        res = []
        for el in range(25, 76, 5):
            for az in range(20, 181, 10):
                v, n = await iou(el, az); res.append((v, el, az, n))
        res.sort(reverse=True)
        print('coarse best', [(round(v, 3), el, az, n) for v, el, az, n in res[:6]], round(time.time() - t0), 's', flush=True)
        _, e0, a0, _ = res[0]; fine = []
        for el in np.arange(e0 - 4, e0 + 4.1, 1.0):
            for az in np.arange(a0 - 8, a0 + 8.1, 2.0):
                v, n = await iou(float(el), float(az)); fine.append((v, float(el), float(az), n))
        fine.sort(reverse=True)
        v, el, az, n = fine[0]
        print('BEST', json.dumps({'iou': round(v, 3), 'elevation': el, 'azimuthFromView': az, 'shadow_px': n, 'photo_shadow_px': int(shp.sum())}), flush=True)
        await iou(el, az, '/home/claude/road/sunfit_best.png')
        vis = cv2.imread('/home/claude/road/sunfit_best.png'); vis[shp] = (vis[shp] * 0.4 + np.array([0, 0, 255]) * 0.6).astype(np.uint8)
        cv2.imwrite('/home/claude/road/sunfit_vis.jpg', vis[230:470, 100:700], [cv2.IMWRITE_JPEG_QUALITY, 88])
        await b.close()

asyncio.run(main())
