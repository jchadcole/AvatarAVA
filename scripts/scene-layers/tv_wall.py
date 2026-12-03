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
OUTLINE = 0.0036  # the painted bubbles' outline width, as a share of the picture's width
SHADOW = 0.45  # percent of the scene: the wall's shadow on the glass at its left edge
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
    # The wall stands in front of the glass on its left: a crisp left edge (a slightly darker
    # side line on the wall), and a soft shadow on the glass just left of it, inside the box.
    side = x0 + px(SHADOW, W)
    cols = np.arange(W, dtype=np.float32)
    hole[y0:y1, x0 : side + 2] = np.clip(cols[x0 : side + 2] - side + 1, 0, 1)[None, :] * hole[y0:y1, side + 3 : side + 4]
    line = np.clip(1 - np.abs(cols - side - 2) / 2.5, 0, 1)[None, :, None]
    fill = fill * (1 - 0.12 * line)
    t_sh = np.clip((cols - x0) / max(1, side - x0), 0, 1)[None, x0:side]
    rows = slice(y0, y1)
    fill[rows, x0:side] = a[rows, x0:side] * (1 - 0.35 * t_sh[..., None] ** 1.5)
    hole[rows, x0:side] = np.maximum(hole[rows, x0:side], (t_sh > 0) * hole[rows, side + 3 : side + 4])
    # Nothing on or past the diagonal divider: the line and the caller's side stay.
    a_pct, b_pct = DIVIDER[name]
    xs = np.arange(W)[None, :] / W * 100
    ys = np.arange(H)[:, None] / H * 100
    edge = a_pct + b_pct * ys - GAP
    keep *= np.clip((edge - xs) / 0.25, 0, 1).astype(np.float32)

    # The caller's painted bubble pokes over the divider: leave it whole (see-through here),
    # outline included, and nothing more, so the wall (not the old TV's blue) meets the outline.
    # The bubble is its white inside (within the bubble cover's right half) grown by the outline.
    cover_file = LAYERS / f"{name}-bubble-cover.webp"
    cover = Image.open(cover_file).convert("RGBA")
    covered = np.zeros((H, W), bool)
    covered[:, W // 2 :] = np.asarray(cover.getchannel("A"))[:, W // 2 :] > 0
    white = (a > 215).all(2) & (a.max(2) - a.min(2) < 45) & covered
    outline = int(W * OUTLINE) * 2 + 1
    inside = Image.fromarray(white.astype(np.uint8) * 255).filter(ImageFilter.MaxFilter(5)).filter(ImageFilter.MinFilter(5))
    bubble = inside.filter(ImageFilter.MaxFilter(outline)).filter(ImageFilter.GaussianBlur(W / 2400))
    keep *= 1 - np.asarray(bubble).astype(np.float32) / 255

    # Between Version 3 calls the bubble cover paints that bubble out, and the wall goes over
    # the cover: so where the cover meets the wall, it gets the wall too (no old TV showing).
    wall_alpha = hole * np.clip((edge - xs) / 0.25, 0, 1)
    c = np.asarray(cover).astype(np.float32)
    caller = np.zeros((H, W), np.float32)
    caller[:, W // 2 :] = 1
    w = (wall_alpha * caller)[..., None]
    c[..., :3] = c[..., :3] * (1 - w) + fill * w
    Image.fromarray(c.clip(0, 255).astype(np.uint8), "RGBA").save(cover_file, quality=88)

    alpha = (hole * keep)[y0:y1, x0:x1]
    patch = np.dstack([fill[y0:y1, x0:x1].clip(0, 255), alpha * 255]).astype(np.uint8)
    return Image.fromarray(patch, "RGBA")


# Run after bubble_refill.py: this also paints the wall into the bubble covers.
for name, (scene_file, mask_file) in SCENES.items():
    out = LAYERS / f"{name}-tv-wall.webp"
    build(name, scene_file, mask_file).save(out, quality=90)
    print(out, out.stat().st_size)
