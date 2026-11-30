# plate.py — inputs for photo projection (project.js):
#   ref/car_mask_soft.png  the car silhouette, dilated 5 px and feathered (sigma 3)
#   ref/plate.jpg          the photo with the car filled in ("clean plate"), shown behind the car when the camera moves
# The fill copies texture row by row from both sides of the car, mirrored back and forth across a 90 px strip,
# blended across the gap, then softened inside the gap only. Rows suit this landscape: hills, grass and asphalt
# run roughly horizontally behind the car.
# usage: python3 tools/plate.py ref/reference.png ref/car_mask.png ref/ [ref/car_shadow_mask.png]
# With a shadow mask, the photo car's shadow on the ground is filled in too (Kiln draws the car's live shadow).
import sys
import cv2
import numpy as np

photo_path, mask_path, out = sys.argv[1], sys.argv[2], sys.argv[3].rstrip('/') + '/'
img = cv2.imread(photo_path).astype(np.float32)
m = cv2.imread(mask_path, 0) > 127
if len(sys.argv) > 4:
    m |= cv2.imread(sys.argv[4], 0) > 127

soft = cv2.GaussianBlur(cv2.dilate(m.astype(np.uint8) * 255, np.ones((11, 11), np.uint8)), (0, 0), 2.0)
cv2.imwrite(out + 'car_mask_soft.png', soft)

hole = cv2.dilate(m.astype(np.uint8), np.ones((19, 19), np.uint8)) > 0
H, W = hole.shape
plate = img.copy()
P = 90

# 1. ground under and around the car: the lay-by's back edge in the photo (measured on the grass/asphalt edge) splits the hole;
#    below it, each column is mirrored up from the asphalt just below the hole
APRON = np.array([[0, 690], [150, 678], [290, 659], [480, 645], [1200, 530], [W, 530]], float)   # grass/asphalt edge measured beside the car
ybound = np.interp(np.arange(W), APRON[:, 0], APRON[:, 1])
known = ~hole
for x in range(W):
    col = np.where(hole[:, x])[0]
    if col.size == 0:
        continue
    for r in np.split(col, np.where(np.diff(col) > 1)[0] + 1):
        yb = r[-1] + 1
        for y in r[::-1]:
            if y <= ybound[x]:
                break
            src = min(yb + (yb - y) - 1, H - 1)
            plate[y, x] = img[src, x]
            known[y, x] = True
hole2 = hole & ~known

# 2. everything above the lay-by edge: rows filled from both sides (now including the asphalt filled in step 1)


def tri(d):
    q = d % (2 * P)
    return np.where(q < P, q, 2 * P - 1 - q)


src_img = plate.copy()
for y in range(H):
    xs = np.where(hole2[y])[0]
    if xs.size == 0:
        continue
    for r in np.split(xs, np.where(np.diff(xs) > 1)[0] + 1):
        xl, xr = r[0] - 1, r[-1] + 1
        x = r.astype(np.int64)
        dl, dr = x - xl - 1, xr - x - 1
        L = np.clip(xl - tri(dl), 0, W - 1)
        R = np.clip(xr + tri(dr), 0, W - 1)
        t = (dl + 0.5) / (dl + dr + 1.0)
        t = t * t * (3 - 2 * t)
        plate[y, x] = src_img[y, L] * (1 - t)[:, None] + src_img[y, R] * t[:, None]

blur = cv2.GaussianBlur(plate, (0, 0), sigmaX=1.2, sigmaY=2.5)
feather = cv2.GaussianBlur(hole.astype(np.float32), (0, 0), 2)[..., None]
plate = np.clip(plate * (1 - feather) + blur * feather, 0, 255).astype(np.uint8)
cv2.imwrite(out + 'plate.jpg', plate, [cv2.IMWRITE_JPEG_QUALITY, 92])
print('wrote', out + 'car_mask_soft.png', out + 'plate.jpg')
