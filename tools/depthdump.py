# depthdump.py — save Kiln Photo's projector depth (distance from the photo's camera to the first surface, car and
# generated detail hidden) and the camera, for tools/photosplat.py
import asyncio, base64, json, time
import numpy as np
from playwright.async_api import async_playwright
JS = """() => { const k = window.kiln, r = k.renderer, rt = k.projection.depthRT, w = rt.width, h = rt.height, b = new Uint16Array(w * h * 4);
  r.readRenderTargetPixels(rt, 0, 0, w, h, b);
  let s = ''; const u8 = new Uint8Array(b.buffer); for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  const c = k.projection.camera; c.updateMatrixWorld();
  return { w, h, data: btoa(s), world: c.matrixWorld.elements, fov: c.fov, aspect: c.aspect }; }"""
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path='/usr/bin/google-chrome', headless=True, args=['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'])
        page = await b.new_page(viewport={'width': 836, 'height': 470}); await page.route('**/*fonts.g*/**', lambda r: r.abort()); page.set_default_timeout(900000)
        t0 = time.time(); await page.goto('http://127.0.0.1:8766/photo/index.local.html#photo&settle=1&stock', timeout=600000)
        while time.time() - t0 < 900:
            await asyncio.sleep(3)
            if await page.evaluate('() => !!window.__modelReady'): break
        res = await page.evaluate(JS)
        d = np.frombuffer(base64.b64decode(res['data']), np.uint16).reshape(res['h'], res['w'], 4).view(np.float16)[..., 0].astype(np.float32)[::-1]
        np.savez_compressed('/home/claude/road/photo_depth.npz', depth=d, world=np.array(res['world'], np.float64).reshape(4, 4).T, fov=res['fov'], aspect=res['aspect'])
        print('depth', d.shape, 'range', float(d[d < 50000].min()), float(d[d < 50000].max()), 'sky share', round(float((d >= 50000).mean()), 3), 'in', round(time.time() - t0), 's')
        await b.close()
asyncio.run(main())
