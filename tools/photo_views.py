import asyncio, sys, time
from playwright.async_api import async_playwright
# usage: road_views.py <out prefix> ; renders off-axis views with projection on and off in one page load
OUT = sys.argv[1]; ONLY = sys.argv[2].split(',') if len(sys.argv) > 2 else None
BASE = '#photo&settle=3&stock'
VIEWS = [('ref', '', False), ('orbitL', '&orbit=-40,10,9', False), ('orbitR', '&orbit=45,14,10', False), ('orbitB', '&orbit=150,16,11', False)]
WAIT = "() => new Promise(r => { let n = 0; const f = () => (++n >= 2 ? r(n) : requestAnimationFrame(f)); requestAnimationFrame(f); })"
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path='/usr/bin/google-chrome', headless=True, args=['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'])
        page = await b.new_page(viewport={'width': 1672, 'height': 941}, device_scale_factor=1)
        await page.route('**/*fonts.g*/**', lambda r: r.abort())
        logs = []
        page.on('pageerror', lambda e: logs.append(f'[pageerror] {e}'))
        t0 = time.time()
        await page.goto('http://127.0.0.1:8766/photo/index.local.html' + BASE, timeout=120000)
        page.set_default_timeout(600000)
        while time.time() - t0 < 1500:
            await asyncio.sleep(3)
            if await page.evaluate("() => !!window.__modelReady"): break
        print('ready', round(time.time() - t0), 's', flush=True)
        for name, h, on in VIEWS:
            if ONLY and name not in ONLY: continue
            await page.evaluate(f"() => {{ location.hash = '{BASE + h}'; }}")
            if name != 'ref': await page.evaluate(WAIT)
            await page.screenshot(path=f"{OUT}_{name}_{'proj' if on else 'gen'}.png")
            print(name, on, round(time.time() - t0), 's', flush=True)
        print('\n'.join(logs)[:2000]); await b.close()
asyncio.run(main())
