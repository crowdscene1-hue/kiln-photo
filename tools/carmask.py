import numpy as np, cv2, json
img = cv2.imread('ref/reference.png'); H, W = img.shape[:2]
m = np.full((H, W), cv2.GC_BGD, np.uint8)
m[352:716, 470:1206] = cv2.GC_PR_FGD
# certain background: sky/hills above the bonnet and screen on the left, the strip above the roof, the road right of the tail
poly_bg = np.array([[470, 352], [690, 352], [690, 372], [560, 430], [470, 500]], np.int32)
cv2.fillPoly(m, [poly_bg], cv2.GC_BGD)
m[352:356, 470:1206] = cv2.GC_BGD
# certain foreground: grille, bonnet centre, door, wheels
for (x0, y0, x1, y1) in [(560, 540, 700, 640), (700, 440, 900, 520), (900, 470, 1100, 560), (880, 560, 980, 690), (1120, 500, 1190, 620)]:
    m[y0:y1, x0:x1] = cv2.GC_FGD
bgd = np.zeros((1, 65)); fgd = np.zeros((1, 65))
cv2.grabCut(img, m, None, bgd, fgd, 8, cv2.GC_INIT_WITH_MASK)
car = ((m == 1) | (m == 3)).astype(np.uint8)
n, lab, st, _ = cv2.connectedComponentsWithStats(car); car = (lab == 1 + np.argmax(st[1:, cv2.CC_STAT_AREA])).astype(np.uint8)
car = cv2.morphologyEx(car, cv2.MORPH_CLOSE, np.ones((7, 7), np.uint8))
# fill holes (windows reflect the background)
ff = car.copy() * 255; h2 = np.zeros((H + 2, W + 2), np.uint8); cv2.floodFill(ff, h2, (0, 0), 128); car = ((ff != 128)).astype(np.uint8)
cv2.imwrite('ref/car_mask.png', car * 255)
ys, xs = np.where(car > 0)
rgb = cv2.cvtColor(img, cv2.COLOR_BGR2RGB).astype(np.float32); R, G, B = rgb[..., 0], rgb[..., 1], rgb[..., 2]
paint = (car > 0) & (G > R + 20) & (G > B - 5)
print(json.dumps({'bbox': [int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max())], 'area': int(car.sum()), 'paint_mean_srgb': [int(c) for c in rgb[paint].mean(0)], 'paint_p90': [int(c) for c in np.percentile(rgb[paint], 90, axis=0)], 'paint_p10': [int(c) for c in np.percentile(rgb[paint], 10, axis=0)]}))
ann = img.copy(); cnts, _ = cv2.findContours(car, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE); cv2.drawContours(ann, cnts, -1, (0, 0, 255), 2)
cv2.imwrite('ref/car_check.jpg', cv2.resize(ann[300:760, 400:1260], (430 * 2 // 2, 230 * 2 // 2)), [cv2.IMWRITE_JPEG_QUALITY, 85])
