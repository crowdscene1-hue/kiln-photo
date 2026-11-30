# photosplat.py — Kiln Photo's built-in splat scan: every 2nd pixel of the clean plate (the photo with the car taken
# out) becomes a Gaussian splat where that pixel's ray meets Kiln's fitted ground, road and hills (depth from the
# photo's camera, scripts/depthdump.py). Each splat is a flat disc lying in that surface, as long and as wide as the
# pixel's footprint on it (so ground seen at a slant stays solid from other angles); at depth edges it falls back to a
# round blob. Sky pixels are left out (the sky dome shows the photo's sky). Writes the .splat format (32 bytes a splat:
# position 3×f32, scale 3×f32, RGBA u8, rotation quaternion w,x,y,z as u8).
# usage: python3 tools/photosplat.py ref/plate.jpg photo_depth.npz ref/photo_scan.splat [step]
import sys, numpy as np, cv2
plate_path, depth_path, out_path = sys.argv[1:4]; step = int(sys.argv[4]) if len(sys.argv) > 4 else 2
plate = cv2.imread(plate_path)[..., ::-1]; H, W = plate.shape[:2]
z = np.load(depth_path); depth, M, fov, aspect = z['depth'], z['world'], float(z['fov']), float(z['aspect'])
dh, dw = depth.shape
tv = np.tan(np.radians(fov) / 2); th = tv * aspect
v, u = np.mgrid[0:H:step, 0:W:step]
u = u + step / 2 - 0.5; v = v + step / 2 - 0.5
d = depth[np.clip((v * dh / H).astype(int), 0, dh - 1), np.clip((u * dw / W).astype(int), 0, dw - 1)]
keep = d < 20000                                       # sky: the dome shows it
R, t = M[:3, :3], M[:3, 3]
def world(uu, vv, dd, w_, h_):   # pixel centre (in a w_ x h_ grid) and distance -> world position
    x = ((uu + 0.5) / w_ * 2 - 1) * th; y = (1 - (vv + 0.5) / h_ * 2) * tv
    dc = np.stack([x, y, -np.ones_like(x)], -1); dc /= np.linalg.norm(dc, axis=-1, keepdims=True)
    return t + (dc @ R.T) * dd[..., None]
# world position of every depth-map pixel, and its derivatives per photo pixel
vd, ud = np.mgrid[0:dh, 0:dw].astype(np.float64)
P = world(ud, vd, depth.astype(np.float64), dw, dh)
dPdu = np.zeros_like(P); dPdv = np.zeros_like(P)
dPdu[:, 1:-1] = (P[:, 2:] - P[:, :-2]) / 2 * (dw / W); dPdv[1:-1] = (P[2:] - P[:-2]) / 2 * (dh / H)
iy = np.clip((v * dh / H).astype(int), 1, dh - 2); ix = np.clip((u * dw / W).astype(int), 1, dw - 2)
pw = world(u, v, d.astype(np.float64), W, H)
pix = 2 * tv / H                                        # radians per photo pixel
iso = d * pix * step * 0.62                             # round blob: the pixel's footprint seen square-on
a1 = dPdu[iy, ix] * step * 0.62; a2 = dPdv[iy, ix] * step * 0.62
L1 = np.linalg.norm(a1, axis=-1); L2 = np.linalg.norm(a2, axis=-1)
edge = (L1 > 12 * iso) | (L2 > 12 * iso) | (L1 < 1e-6) | (L2 < 1e-6)   # depth jumps: no surface to lie in
e1 = a1 / np.maximum(L1, 1e-9)[..., None]
nrm = np.cross(a1, a2); nrm /= np.maximum(np.linalg.norm(nrm, axis=-1, keepdims=True), 1e-12)
e2 = np.cross(nrm, e1)
s1 = L1; s2 = np.abs((a2 * e2).sum(-1)); s3 = np.maximum(0.002, 0.03 * np.minimum(s1, s2))
Rm = np.stack([e1, e2, nrm], -1)                        # columns: the disc's axes
def quat(m):                                            # rotation matrices -> quaternions (w, x, y, z)
    tr = m[..., 0, 0] + m[..., 1, 1] + m[..., 2, 2]
    w = np.sqrt(np.maximum(0, 1 + tr)) / 2; x = np.sqrt(np.maximum(0, 1 + m[..., 0, 0] - m[..., 1, 1] - m[..., 2, 2])) / 2
    y = np.sqrt(np.maximum(0, 1 - m[..., 0, 0] + m[..., 1, 1] - m[..., 2, 2])) / 2; z = np.sqrt(np.maximum(0, 1 - m[..., 0, 0] - m[..., 1, 1] + m[..., 2, 2])) / 2
    x = np.copysign(x, m[..., 2, 1] - m[..., 1, 2]); y = np.copysign(y, m[..., 0, 2] - m[..., 2, 0]); z = np.copysign(z, m[..., 1, 0] - m[..., 0, 1])
    q = np.stack([w, x, y, z], -1); return q / np.maximum(np.linalg.norm(q, axis=-1, keepdims=True), 1e-12)
q = quat(Rm)
scale = np.stack([s1, s2, s3], -1)
scale[edge] = iso[edge][..., None]; q[edge] = (1, 0, 0, 0)
col = plate[np.clip(v.astype(int), 0, H - 1), np.clip(u.astype(int), 0, W - 1)]
n = int(keep.sum())
rec = np.zeros(n, dtype=[('p', '<f4', 3), ('s', '<f4', 3), ('c', 'u1', 4), ('r', 'u1', 4)])
rec['p'] = pw[keep]; rec['s'] = scale[keep]; rec['c'][:, :3] = col[keep]; rec['c'][:, 3] = 255
rec['r'] = np.clip(q[keep] * 128 + 128, 0, 255).astype(np.uint8)
rec.tofile(out_path)
print('splats', n, 'MB', round(n * 32 / 1e6, 1), 'discs', round(float((~edge[keep]).mean()) * 100, 1), '% (rest round)', 'nearest m', round(float(d[keep].min()), 2))
