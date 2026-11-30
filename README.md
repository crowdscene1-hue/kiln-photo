# Kiln Photo

A three.js engine that turns one photo into a 3D world you can look around, with a real 3D car standing in it.

- **Photo world** (default): the photo is painted from its own camera onto fitted 3D ground, road and hills. The car
  is a real 3D model with layered paint (metal flakes under a clear coat). It casts its own shadow and reflects the
  world around it through a live cube-camera capture. From the photo's spot the scene matches the photo pixel for pixel
  outside the car (96.7% identical, 98.7% within two shades).
- **Splat world**: a Gaussian-splat scan of the scene, rendered with [Spark](https://sparkjs.dev). A built-in scan made
  from the photo is included. Load a [World Labs Marble](https://marble.worldlabs.ai) export (`.spz`) of the photo
  for a fuller 360° world, then line it up with the sliders.
- **Kiln world**: the fully generated version (Kiln Road), for comparison.

## Run it

It needs a local web server (ES modules), not `file://`:

```bash
python3 -m http.server 8000
# then open http://localhost:8000/
```

three.js r187 and Spark 2.4 load from the jsDelivr CDN through the import map in `index.html`.

## Controls

- **World**: Photo, Splat scan, Kiln, or "Load scan…" for a `.spz` / `.ply` / `.splat` / `.ksplat` file.
- **View**: Photo view (the photo's framing), Orbit car (drag to turn, wheel or pinch to zoom), Walk (WASD and drag).
- **Photo match**: compares the render with the photo, with a split slider and scores.

## Layout

- `main.js` boots the engine and runs the frame loop.
- `project.js` paints the photo onto the world. `worlds.js` switches worlds and draws the toolbar. `splat.js` loads
  splat scans. `orbit.js` handles orbiting.
- The rest come from Kiln Road:
  - `render.js`, `post.js`: renderer and post-processing.
  - `layout.js`, `land.js`, `road.js`: the fitted terrain and road.
  - `sky.js`, `clouds.js`: the sky and volumetric clouds.
  - `grass.js`, `props.js`: grass, rocks and shrubs.
  - `car.js`: the car model and its paint.
  - `farshadow.js`: landscape shadows.
  - `textures.js`: procedural textures.
  - `controls.js`, `photo.js`, `ui.js`: controls, the photo camera, and the UI.
- `ref/` holds the photo, the clean plate (the photo with the car removed), masks and scores.
- `tools/` holds the fitting and measurement scripts used to build it (Python + Playwright). They expect a local
  server and a local `index.local.html` test page.
- `PROJECT.md` has the full build notes and measured scores.

The car model and the built-in splat scan are stored as base64 text (`*.b64.txt`) because the original host served
text, not raw binary files.

## Credits

- Car: "BMW M4 Modified Widebody" by [knitro_builds](https://sketchfab.com/knitro_builds), licensed
  [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The on-screen credit must stay.
- [three.js](https://threejs.org) (MIT) and [Spark](https://github.com/sparkjsdev/spark) (MIT).
