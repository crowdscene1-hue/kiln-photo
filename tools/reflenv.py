# reflenv.py — a 360° reflection environment for the car, built from the user's photo (the HDRI approach).
# The photo covers 37° x 21° around the view direction (-Z). This wraps it into an equirectangular image:
#   - landscape band (photo rows, -13.9° to +7.5° elevation): the left 72% of the photo with the car filled in
#     (the clean plate; the right part holds the curving road, which would repeat as odd shapes), repeated around
#     the horizon with every other copy mirrored so the seams match
#   - sky above: the photo's cloud band stretched up to 45°, fading into a gradient toward a deeper zenith blue
#   - ground below: the photo's lay-by asphalt, blurred
# Used only for the car's reflections (car.js); nothing is projected onto the world.
# usage: python3 tools/reflenv.py <plate.jpg> <out.jpg> [width]
import sys
import cv2
import numpy as np

PLATE, OUT = sys.argv[1], sys.argv[2]
W = int(sys.argv[3]) if len(sys.argv) > 3 else 2048
H = W // 2
src = cv2.imread(PLATE).astype(np.float32)
PH, PW = src.shape[:2]
F, CX, CY, PITCH = 2487.0, PW / 2, PH / 2, np.radians(-3.229)     # fitted reference camera (layout.js)
HFOV = 2 * np.degrees(np.arctan(CX / F))

lin = lambda c: np.where(c <= 0.04045 * 255, c / 255 / 12.92, ((c / 255 + 0.055) / 1.055) ** 2.4)
srgb = lambda l: np.clip(np.where(l <= 0.0031308, l * 12.92, 1.055 * np.clip(l, 0, None) ** (1 / 2.4) - 0.055), 0, 1) * 255

rows, cols = np.mgrid[0:H, 0:W].astype(np.float32)
el = np.radians(90 - (rows + 0.5) / H * 180)
az = ((cols + 0.5) / W - 0.25) * 360                               # three.js equirect: u = 0.25 looks down -Z; az > 0 = right
# fold the azimuth into the photo's window (left edge to x = 1200 px: hills, no road), mirroring every other copy
AZL, AZR = -HFOV / 2, np.degrees(np.arctan((1200 - CX) / F))
t = (az - AZL) / (AZR - AZL)
k = np.floor(t); f = t - k
f = np.where(k.astype(int) % 2 == 1, 1 - f, f)
azf = np.radians(AZL + f * (AZR - AZL))


def photo_xy(azr, elr):
    d = np.stack([np.cos(elr) * np.sin(azr), np.sin(elr), -np.cos(elr) * np.cos(azr)], -1)
    c, s = np.cos(PITCH), np.sin(PITCH)                            # into camera space (undo the pitch about X)
    y = d[..., 1] * c + d[..., 2] * s; z = -d[..., 1] * s + d[..., 2] * c   # inverse of the camera's pitch rotation
    return CX + F * d[..., 0] / -z, CY - F * y / -z


x, y = photo_xy(azf, el)
band = cv2.remap(src, x.astype(np.float32), y.astype(np.float32), cv2.INTER_LINEAR, borderMode=cv2.BORDER_REFLECT)
top_el = np.degrees(np.arctan((CY - 0) / F)) + np.degrees(PITCH)   # elevation of the photo's top row
bot_el = -np.degrees(np.arctan((PH - CY) / F)) + np.degrees(PITCH)
eld = np.degrees(el)

# sky above the photo: the photo's open sky (left of x = 900 px, 1.5° up to the top edge: clouds, no hillside)
# stretched up to 45°, fading into a gradient to the zenith
SAZR = np.degrees(np.arctan((900 - CX) / F))
ts = (az - AZL) / (SAZR - AZL); ks = np.floor(ts); fs = ts - ks
fs = np.where(ks.astype(int) % 2 == 1, 1 - fs, fs)
azs = np.radians(AZL + fs * (SAZR - AZL))
sky_src_el = np.clip(top_el - (eld - top_el) * (top_el - 1.5) / (45 - top_el), 1.5, top_el)
xs, ys = photo_xy(azs, np.radians(sky_src_el))
sky_rep = cv2.remap(src, xs.astype(np.float32), ys.astype(np.float32), cv2.INTER_LINEAR, borderMode=cv2.BORDER_REFLECT)
top_col = np.median(src[:12].reshape(-1, 3), 0)
zen = srgb(lin(top_col) * np.array([1.05, 0.78, 0.6]))             # BGR: deeper, bluer zenith
grad_t = np.clip((eld - top_el) / (90 - top_el), 0, 1)[..., None]
grad = top_col * (1 - grad_t) + zen * grad_t
fade = np.clip((eld - 28) / 22, 0, 1)[..., None]                    # clouds fade into the gradient between 28° and 50°
sky = sky_rep * (1 - fade) + grad * fade

# ground below the photo: the lay-by asphalt, blurred
asph = cv2.GaussianBlur(src[PH - 140:PH - 10, int(PW * 0.2):int(PW * 0.8)], (0, 0), 3)
gy = ((np.clip((bot_el - eld) / (90 + bot_el), 0, 1)) * (asph.shape[0] - 1)).astype(np.float32)
gx = ((cols / W * 7) % 1 * (asph.shape[1] - 1)).astype(np.float32)
ground = cv2.remap(asph, gx, gy, cv2.INTER_LINEAR)

out = band.copy()
s_m = (eld > top_el)[..., None]; g_m = (eld < bot_el)[..., None]
out = np.where(s_m, sky, out); out = np.where(g_m, ground, out)
# soften the two seams
for e0 in (top_el, bot_el):
    w = np.clip(1 - np.abs(eld - e0) / 1.5, 0, 1)[..., None]
    out = out * (1 - w) + cv2.GaussianBlur(out, (0, 0), 4) * w
cv2.imwrite(OUT, np.clip(out, 0, 255).astype(np.uint8), [cv2.IMWRITE_JPEG_QUALITY, 90])
print('wrote', OUT, W, 'x', H, '| photo spans az ±%.1f°, el %.1f°..%.1f°' % (HFOV / 2, bot_el, top_el))
