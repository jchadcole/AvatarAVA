"""Draws the wall patches in public/scene-layers/{robot,irs}-tv-wall.webp: the
scene's own big TV painted out (a soft gray wall, blended from what is above and
below it), with the heads in front of it left out (see-through), so the kiosk can
hang a smaller TV of its own that nothing overlaps.

The patch covers WALL_BOX (percent of the scene, screen.scene.layers.tv.wallBox).
Run: python3 scripts/scene-layers/tv_wall.py
"""
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter

ROOT = Path(__file__).resolve().parents[2]
LAYERS = ROOT / "public" / "scene-layers"
WALL_BOX = (46.6, 10.3, 26.4, 20.4)  # left, top, width, height: the old TV with its frame, out to the divider
SCREEN_BOX = (47.4, 11.4, 20.3, 18.4)  # the old TV's screen, which its mask covers
# The glowing diagonal between the two sides, as x% = a + b * y% (fitted to each picture's line).
# The wall stops GAP percent short of it, so the line and the caller's side stay as they are.
DIVIDER = {"robot": (74.621, -0.2121), "irs": (74.755, -0.2230)}
GAP = 0.55
PLAIN_WALL_END = 67.3  # right of this, the wall color is carried over from the left (see build)
SCENES = {"robot": ("ava-scene.jpg", "robot-tv-mask.png"), "irs": ("ava-scene-irs.jpg", "irs-tv-mask.png")}


def build(name: str, scene_file: str, mask_file: str) -> Image.Image:
    im = Image.open(ROOT / "public" / scene_file).convert("RGB")
    W, H = im.size
    a = np.asarray(im).astype(np.float32)
    px = lambda v, size: int(round(v / 100 * size))
    x0, y0 = px(WALL_BOX[0], W), px(WALL_BOX[1], H)
    x1, y1 = px(WALL_BOX[0] + WALL_BOX[2], W), px(WALL_BOX[1] + WALL_BOX[3], H)

    # 1 everywhere except the heads in front of the old TV (from its screen mask).
    bl, bt, bw, bh = px(SCREEN_BOX[0], W), px(SCREEN_BOX[1], H), px(SCREEN_BOX[2], W), px(SCREEN_BOX[3], H)
    screen = np.asarray(Image.open(LAYERS / mask_file).getchannel("A").resize((bw, bh), Image.LANCZOS)).astype(np.float32) / 255
    keep = np.ones((H, W), np.float32)
    keep[bt : bt + bh, bl : bl + bw] = screen
    keep[bt + bh :, bl : bl + bw] = screen[-1:]
    keep = np.asarray(Image.fromarray((keep * 255).astype(np.uint8)).filter(ImageFilter.MaxFilter(7)).filter(ImageFilter.GaussianBlur(2))).astype(np.float32) / 255

    # The wall: from the color just above the TV to the color just below it, column by column.
    band = max(4, H // 200)
    top = a[y0 - 3 * band : y0 - band].mean(0)
    bottom = a[y1 + band : y1 + 3 * band].mean(0)
    k = W // 60
    kernel = np.ones(2 * k + 1) / (2 * k + 1)
    smooth = lambda row: np.stack([np.convolve(np.pad(row[:, c], k, mode="edge"), kernel, mode="same")[k:-k] for c in range(3)], 1)
    # Near the divider the room above and below is lit blue by the line's glow and the old
    # TV's side panel: carry the plain wall color from further left out to the divider.
    plain = px(PLAIN_WALL_END, W)
    top[plain:], bottom[plain:] = top[plain - band : plain].mean(0), bottom[plain - band : plain].mean(0)
    top, bottom = smooth(top), smooth(bottom)
    fill = a.copy()
    t = np.linspace(0, 1, y1 - y0)[:, None, None]
    fill[y0:y1] = top[None] * (1 - t) + bottom[None] * t
    fill = np.asarray(Image.fromarray(fill.clip(0, 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(W / 400))).astype(np.float32)
    fill += np.random.default_rng(1).normal(0, 2.0, fill.shape)

    hole = np.zeros((H, W), np.uint8)
    hole[y0:y1, x0:x1] = 255
    hole = np.asarray(Image.fromarray(hole).filter(ImageFilter.GaussianBlur(W / 800))).astype(np.float32) / 255
    # Nothing on or past the diagonal divider: the line and the caller's side stay.
    a_pct, b_pct = DIVIDER[name]
    xs = np.arange(W)[None, :] / W * 100
    ys = np.arange(H)[:, None] / H * 100
    edge = a_pct + b_pct * ys - GAP
    keep *= np.clip((edge - xs) / 0.25, 0, 1).astype(np.float32)
    alpha = (hole * keep)[y0:y1, x0:x1]
    patch = np.dstack([fill[y0:y1, x0:x1].clip(0, 255), alpha * 255]).astype(np.uint8)
    return Image.fromarray(patch, "RGBA")


for name, (scene_file, mask_file) in SCENES.items():
    out = LAYERS / f"{name}-tv-wall.webp"
    build(name, scene_file, mask_file).save(out, quality=90)
    print(out, out.stat().st_size)
