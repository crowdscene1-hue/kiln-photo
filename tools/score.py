# score.py — compare a render with the reference photo. Writes scores JSON and comparison images.
import sys, json, numpy as np, cv2
from skimage.metrics import structural_similarity as ssim
ref = cv2.imread(sys.argv[1]); ren = cv2.imread(sys.argv[2]); out = sys.argv[3]
mask_ref = cv2.imread(sys.argv[4], 0) > 127
mask_ren = cv2.imread(sys.argv[5], 0) > 127 if len(sys.argv) > 5 and sys.argv[5] != '-' else None
mask_ren_nw = cv2.imread(sys.argv[6], 0) > 127 if len(sys.argv) > 6 else None
H, W = ref.shape[:2]; ren = cv2.resize(ren, (W, H))
lab_r = cv2.cvtColor(ref, cv2.COLOR_BGR2LAB).astype(np.float32); lab_n = cv2.cvtColor(ren, cv2.COLOR_BGR2LAB).astype(np.float32)
def to_lab(x): return x * np.array([100 / 255, 1, 1]) - np.array([0, 128, 128])
res = {}
# regions (fixed boxes in photo pixels, chosen to be one material each)
R = {'sky_high': (0, 60, 420, 1000), 'sky_low': (250, 300, 860, 1080), 'far_ridges': (322, 345, 0, 460), 'valley_hills': (360, 470, 0, 430),
     'verge_grass': (560, 690, 0, 200), 'right_hillside': (330, 460, 1420, 1672), 'apron_asphalt': (780, 941, 60, 780), 'road_asphalt': (560, 700, 1420, 1560)}
reg = {}
for k, (y0, y1, x0, x1) in R.items():
    a = to_lab(lab_r[y0:y1, x0:x1].reshape(-1, 3).mean(0)); b = to_lab(lab_n[y0:y1, x0:x1].reshape(-1, 3).mean(0))
    reg[k] = {'dE': round(float(np.linalg.norm(a - b)), 1), 'ref_srgb': [int(v) for v in ref[y0:y1, x0:x1].reshape(-1, 3).mean(0)[::-1]], 'render_srgb': [int(v) for v in ren[y0:y1, x0:x1].reshape(-1, 3).mean(0)[::-1]]}
res['regions'] = reg
res['region_dE_mean'] = round(float(np.mean([v['dE'] for v in reg.values()])), 1)
if mask_ren is not None:
    car = mask_ref.copy()
    reg_car = lambda m: (m & car).sum() / max(1, (m | car).sum())
    res['car_iou_full'] = round(float(reg_car(mask_ren)), 4)
    if mask_ren_nw is not None: res['car_iou_no_wing'] = round(float(reg_car(mask_ren_nw)), 4)
    # landmark error: bounding box edges of the silhouette, % of car height
    ys, xs = np.where(car); hh = ys.max() - ys.min()
    m = mask_ren_nw if mask_ren_nw is not None else mask_ren
    ys2, xs2 = np.where(m)
    res['car_box_ref'] = [int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max())]; res['car_box_render'] = [int(xs2.min()), int(ys2.min()), int(xs2.max()), int(ys2.max())]
    res['car_box_err_pct_of_height'] = [round(abs(a - b) / hh * 100, 1) for a, b in zip(res['car_box_ref'], res['car_box_render'])]
    # colour of the car body
    pr = lab_r[car].reshape(-1, 3).mean(0); pn = lab_n[m].reshape(-1, 3).mean(0)
    res['car_colour_dE'] = round(float(np.linalg.norm(to_lab(pr) - to_lab(pn))), 1)
# whole-frame structure
g1 = cv2.cvtColor(cv2.resize(ref, (W // 4, H // 4), interpolation=cv2.INTER_AREA), cv2.COLOR_BGR2GRAY); g2 = cv2.cvtColor(cv2.resize(ren, (W // 4, H // 4), interpolation=cv2.INTER_AREA), cv2.COLOR_BGR2GRAY)
res['ssim_quarter_res'] = round(float(ssim(g1, g2, data_range=255)), 3)
res['mean_abs_diff_srgb'] = round(float(np.abs(ref.astype(np.float32) - ren.astype(np.float32)).mean()), 1)
# horizon: ridge line row (first non-sky row) median over the left half, ref vs render
def ridge(img):
    rgb = cv2.cvtColor(img, cv2.COLOR_BGR2RGB).astype(np.float32); out = []
    for x in range(0, W // 2, 8):
        col = rgb[:, x, 0]
        for y in range(250, 460):
            if col[y:y + 8].max() < 128 and rgb[y, x, 2] < 236: out.append(y); break
    return int(np.median(out)) if out else -1
res['ridge_row_ref'], res['ridge_row_render'] = ridge(ref), ridge(ren)
# road paint: yellow and white line pixels, overlap after a 9 px dilation (layout check)
def paint(img):
    hsv = cv2.cvtColor(img, cv2.COLOR_BGR2HSV).astype(np.float32); h, s, v = hsv[..., 0] * 2, hsv[..., 1] / 255, hsv[..., 2] / 255
    yy, xx = np.mgrid[0:H, 0:W]
    roi = (xx > 1150) & (yy > 340)
    y_ = (h > 30) & (h < 62) & (s > 0.4) & (v > 0.5) & roi
    w_ = (s < 0.14) & (v > 0.8) & roi & (yy < 760)
    return y_, w_
yr, wr = paint(ref); yn, wn = paint(ren); k = np.ones((9, 9), np.uint8)
def recall(a, b): return round(float((a & (cv2.dilate(b.astype(np.uint8), k) > 0)).sum() / max(1, a.sum())), 3)
res['road_lines'] = {'yellow_ref_px': int(yr.sum()), 'yellow_render_px': int(yn.sum()), 'yellow_hit': recall(yr, yn), 'white_ref_px': int(wr.sum()), 'white_render_px': int(wn.sum()), 'white_hit': recall(wr, wn)}
json.dump(res, open(out + '_scores.json', 'w'), indent=1)
# comparison images: side by side and a 50% overlay with the car outlines
side = np.concatenate([ref, ren], 1); cv2.imwrite(out + '_side.jpg', cv2.resize(side, (W, H // 2)), [cv2.IMWRITE_JPEG_QUALITY, 88])
ov = cv2.addWeighted(ref, 0.5, ren, 0.5, 0)
if mask_ren is not None:
    for m_, col in ((mask_ref, (0, 0, 255)), (mask_ren_nw if mask_ren_nw is not None else mask_ren, (255, 255, 0))):
        c_, _ = cv2.findContours(m_.astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE); cv2.drawContours(ov, c_, -1, col, 2)
cv2.imwrite(out + '_overlay.jpg', ov, [cv2.IMWRITE_JPEG_QUALITY, 88])
print(json.dumps(res, indent=None))
