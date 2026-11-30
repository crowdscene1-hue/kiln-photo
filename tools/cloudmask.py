# cloudmask.py — where the photo's clouds are, for clouds.js. Cloud pixels: bright and nearly colourless (Lab
# chroma low, or the blue-grey of cloud bases), above the skyline. Saved as each pixel's distance to the cloud's
# edge (full-res px × 4, 8-bit, half resolution): clouds.js inflates each silhouette into a volume that is thick
# in the middle and thin at the edges, then lights it.
# usage: python3 tools/cloudmask.py ref/reference.png ref/cloud_footprint.png
import sys, cv2, numpy as np
src, dst = sys.argv[1], sys.argv[2]
bgr = cv2.imread(src); H, W = bgr.shape[:2]
lab = cv2.cvtColor(bgr.astype(np.float32) / 255, cv2.COLOR_BGR2LAB)
L, a, b = lab[..., 0], lab[..., 1], lab[..., 2]
terrain = ((b > 10) | (L < 30)).astype(np.uint8)
run = cv2.erode(terrain, np.ones((4, 1), np.uint8))   # three terrain rows in a row
sky_line = np.where(run.any(0), run.argmax(0), H)
rows = np.arange(H)[:, None]
above = rows < np.minimum(sky_line[None, :] - 2, 305)   # and above the horizon haze band (row 305)
# in linear light clouds are far redder than the sky (white tops R/B 0.75, grey-blue bases 0.43, clear sky 0.12–0.2); the haze over
# the hills sits in between and is cut by the horizon row; grass is greener than blue
lin = np.where(bgr / 255 <= 0.04045, bgr / 255 / 12.92, ((bgr / 255 + 0.055) / 1.055) ** 2.4)
Bl, Gl, Rl = lin[..., 0], lin[..., 1], lin[..., 2]
rb = Rl / np.maximum(Bl, 1e-3)
base = np.array([np.percentile(rb[y][above[y]], 40) if above[y].sum() > 50 else 1.0 for y in range(H)])   # each row's clear sky (or haze) ratio
cloud = above & (rb > 0.3) & (rb > base[:, None] + 0.12) & (Bl > 0.2) & (Gl < 1.08 * Bl)
cloud = cv2.morphologyEx(cloud.astype(np.uint8), cv2.MORPH_OPEN, np.ones((2, 2), np.uint8))
cloud = cv2.morphologyEx(cloud, cv2.MORPH_CLOSE, np.ones((5, 5), np.uint8))
from scipy.ndimage import binary_fill_holes
cloud = binary_fill_holes(cloud).astype(np.uint8)   # shaded pockets inside a cloud are still cloud
n, lab_cc, st, _ = cv2.connectedComponentsWithStats(cloud, 8)
cloud = np.isin(lab_cc, [i for i in range(1, n) if st[i, cv2.CC_STAT_AREA] >= 60]).astype(np.uint8)   # no specks
edt = cv2.distanceTransform(cloud, cv2.DIST_L2, 5)
out = cv2.resize(np.clip(edt * 4, 0, 255), (W // 2, H // 2), interpolation=cv2.INTER_AREA).astype(np.uint8)
cv2.imwrite(dst, out)
print('cloud px', int(cloud.sum()), 'cover', round(float(cloud[:300].mean()), 3), 'max edge distance px', round(float(edt.max()), 1), 'skyline rows', int(sky_line.min()), int(np.median(sky_line)))
