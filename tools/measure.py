import sys, json, numpy as np, cv2
img = cv2.imread(sys.argv[1]); H, W = img.shape[:2]
rgb = cv2.cvtColor(img, cv2.COLOR_BGR2RGB).astype(np.float32)
hsv = cv2.cvtColor(img, cv2.COLOR_BGR2HSV).astype(np.float32)
h, s, v = hsv[..., 0] * 2, hsv[..., 1] / 255, hsv[..., 2] / 255
R, G, B = rgb[..., 0], rgb[..., 1], rgb[..., 2]
out = {'size': [W, H]}
# sky = blue or bright-unsaturated (clouds) and connected to the top
skyish = ((B > R + 25) & (B > G + 5) & (v > 0.45)) | ((s < 0.18) & (v > 0.8))
sky = np.zeros_like(skyish)
for x in range(W):
    col = skyish[:, x]; y = 0
    while y < H and col[y]: y += 1
    sky[:y, x] = True
ridge = [int(sky[:, x].sum()) for x in range(W)]
out['ridge_y'] = {str(x): ridge[x] for x in range(0, W, 76)}
out['ridge_y_median'] = int(np.median(ridge)); out['ridge_y_left_third'] = int(np.median(ridge[:W // 3])); out['ridge_y_right_end'] = int(np.median(ridge[-120:]))
# road markings
yellow = (h > 30) & (h < 60) & (s > 0.45) & (v > 0.55)
white = (s < 0.12) & (v > 0.85) & (np.arange(H)[:, None] > 340) & (np.arange(W)[None, :] > 1150)
def line_pts(mask, ys):
    pts = []
    for y in ys:
        xs = np.where(mask[y])[0]
        if len(xs): pts.append([int(xs.mean()), y, int(xs.min()), int(xs.max())])
    return pts
out['yellow_line'] = line_pts(yellow, list(range(350, 941, 40)))
out['white_line'] = line_pts(white, list(range(360, 941, 40)))
# car via GrabCut from a box
mask = np.zeros((H, W), np.uint8); rect = (465, 340, 760, 380)
bgd = np.zeros((1, 65), np.float64); fgd = np.zeros((1, 65), np.float64)
cv2.grabCut(img, mask, rect, bgd, fgd, 6, cv2.GC_INIT_WITH_RECT)
car = ((mask == 1) | (mask == 3)).astype(np.uint8)
n, lab, st, _ = cv2.connectedComponentsWithStats(car)
big = 1 + np.argmax(st[1:, cv2.CC_STAT_AREA]); car = (lab == big).astype(np.uint8)
car = cv2.morphologyEx(car, cv2.MORPH_CLOSE, np.ones((9, 9), np.uint8))
ys, xs = np.where(car > 0)
out['car_bbox'] = [int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max())]; out['car_area_px'] = int(car.sum())
cv2.imwrite(sys.argv[2] + '/car_mask.png', car * 255); cv2.imwrite(sys.argv[2] + '/sky_mask.png', sky.astype(np.uint8) * 255)
# colour samples (sRGB means)
def mean(y0, y1, x0, x1, m=None):
    reg = rgb[y0:y1, x0:x1].reshape(-1, 3)
    if m is not None: reg = reg[m[y0:y1, x0:x1].reshape(-1)]
    return [int(c) for c in reg.mean(0)] if len(reg) else None
blue_only = (B > R + 40) & (s > 0.35)
out['colors'] = {
  'sky_top': mean(0, 40, 400, 1200), 'sky_mid': mean(120, 160, 500, 1000, blue_only), 'sky_low': mean(290, 312, 900, 1080, blue_only),
  'cloud': mean(185, 240, 1170, 1500, (s < 0.12) & (v > 0.85)), 'far_ridge': mean(322, 338, 300, 700), 'mid_hills_left': mean(380, 470, 0, 400),
  'forest_dark': mean(470, 520, 20, 200, v < 0.35), 'grass_left_near': mean(600, 690, 0, 160), 'right_slope': mean(380, 440, 1500, 1672),
  'apron_asphalt': mean(820, 941, 100, 700), 'road_asphalt': mean(600, 700, 1400, 1520), 'yellow_paint': mean(0, H, 0, W, yellow), 'car_body': mean(0, H, 0, W, (car > 0) & (G > R + 25) & (v > 0.25)),
  'car_shadow': mean(690, 715, 330, 470) }
json.dump(out, open(sys.argv[2] + '/measure.json', 'w'), indent=1)
# annotated preview (half size) for a visual check
ann = img.copy()
cnts, _ = cv2.findContours(car, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE); cv2.drawContours(ann, cnts, -1, (0, 0, 255), 3)
for x in range(0, W, 4): cv2.circle(ann, (x, ridge[x]), 1, (255, 0, 255), -1)
for p in out['yellow_line']: cv2.circle(ann, (p[0], p[1]), 6, (0, 255, 255), -1)
for p in out['white_line']: cv2.circle(ann, (p[0], p[1]), 6, (255, 255, 0), -1)
cv2.imwrite(sys.argv[2] + '/annotated.jpg', cv2.resize(ann, (W // 2, H // 2)), [cv2.IMWRITE_JPEG_QUALITY, 85])
print(json.dumps({k: out[k] for k in ['ridge_y_median', 'ridge_y_left_third', 'ridge_y_right_end', 'car_bbox', 'car_area_px', 'yellow_line', 'white_line', 'colors']}, indent=None))
