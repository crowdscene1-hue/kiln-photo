# Kiln Photo (R3.0)
A new Kiln engine for the user's photo "Emerald_BMW_M4_on_winding_road.png": the world is the photo itself (or a
Gaussian-splat scan of it), and the car is the user's 3D model (BMW M4 Modified Widebody, CC BY 4.0 by knitro_builds:
the on-screen credit must stay) with real paint, lit and reflecting that world. Built from Kiln Road R2.3 (same
layout, terrain, car, lights and tools), after the user chose "photo-textured world" and "Gaussian-splat world", for
"the photo's own view" and "orbit the parked car".
Stack: three@0.187.0 + Spark 2.4.0 (World Labs' Gaussian-splat renderer, loaded only for the splat world), import map, no build step
Target: PC and phone, 60 fps; WebGL2
Asset rule: GLB supplied (car); the world is the user's photo (or a splat scan made from it)
Units: 1 unit = 1 m, Y up; the photo's camera is layout.cam (fitted in Kiln Road)

Worlds (worlds.js toolbar; #world=photo|splat|kiln):
- photo (default): project.js paints the photo from its own camera onto Kiln's fitted ground, road and hills; behind
  the car the clean plate (photo with the car and its shadow filled in, ref/plate.jpg); the 3D car's live sun shadow
  in the photo's shadow colour; the photo's own sky on the dome (sky.js enableProjection). Kiln's generated grass,
  boulders, shrubs and flowers give way to the photo wherever it reaches (they never matched its real ones); Kiln's
  own materials and the 360° volumetric clouds fill what the photo never saw. The post pass is a pass-through, so the
  photo's pixels reach the screen unchanged; the car and generated parts are tone-mapped in their own shaders.
- splat: splat.js renders a scan with Spark. Built-in: ref/photo_scan.splat (tools/photosplat.py: every 2nd pixel of
  the clean plate as a flat disc lying in Kiln's surface at that pixel, sized to its footprint; 264k splats, 8.4 MB;
  covers only what the photo saw). "Load scan" reads a World Labs Marble export (.spz/.ply/.splat/.ksplat): OpenCV
  axes with the photo's camera at its origin, turned 180° about x and mounted on layout.cam; Scale/Turn/Tilt/Roll/
  Lift/Push sliders fit it (Marble's scale is not metric). The car's shadow falls on an invisible catcher at road height.
- kiln: Kiln Road's own generated world (R2.3), for comparison.
Views: Photo view (the photo's framing, 1672:941), Orbit car (orbit.js: OrbitControls round the car, 3.5–30 m, no
pan; #orbit=az,el,dist for scripted checks), Walk.
Car reflections: CubeCamera capture of whichever world is showing (1024/face half-float, car hidden, 0.9 m above the
road, PMREM), re-captured on every world switch (guide "Photorealistic car paint & reflections without HDRI", s.06).
Paint: tinted flakes under a full clear coat, fitted in the photo world (tools/paintfit.py on photo/index.local.html,
clear coat 1 and reflection colour 1 fixed; loss 8.58 -> 7.16): colour (0.0002, 0.162, 0.060), metal 0.882,
roughness 0.061, clear coat roughness 0.052, env 1.42.

Match (photo world, the photo's spot, ref/scores.json): every scene region colour ΔE 0.0; outside the car (25 px
margin) 96.68% of pixels identical, 98.70% within 2 levels; car colour ΔE 4.6 (Kiln Road R2.3 3.9, R2.2 2.5);
car silhouette IoU 94.3% (widebody kit vs the photo's stock M4); SSIM 0.873 (Kiln Road 0.455).
Orbit: the ground and road hold up; the steep grass bank right of the car smears when seen far from the photo's
angle (the photo painted onto approximate ground), and what the photo never saw is Kiln's own world. A Marble scan
in the splat world is the way to a fuller 360°.

Files: Kiln Road's modules (see its PROJECT.md) plus project.js (photo projection, from Kiln Road R1.7), orbit.js,
worlds.js, splat.js; ref/plate.jpg, ref/car_mask_soft.png, ref/photo_scan.splat; tools/photosplat.py.
Checks: scripts photo_views.py / splat_views.py (photo spot and orbit renders), depthdump.py (projector depth for
photosplat.py), score.py, paintfit.py.
Next: load a Marble scan of the photo in the splat world and fit it (auto-fit by matching the photo view);
a closer car model (stock M4 body) would move the car past the widebody's 94.3% outline overlap.
Open issues: the scripted #orbit placement differs slightly between the photo and splat worlds (manual orbit is fine).
