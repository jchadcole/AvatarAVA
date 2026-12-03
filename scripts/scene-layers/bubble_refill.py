"""Repaints the AVA's (left) bubble in public/scene-layers/<name>-bubble-cover.webp.

LaMa filled that bubble with a dark, gridded smudge (a "mesh" over the bright glass
wall behind it), which shows as a dark patch between Version 3 calls. This keeps the
cover's shape (its alpha) and the caller's (right) bubble as they are, and refills the
left bubble from what is around it instead:

  * a smooth base that blends the colors on the hole's edge inward (a membrane fill,
    solved coarse to fine), so it is as bright as the glass and ceiling next to it;
  * the vertical detail just above the hole (the glass wall's mullions, ceiling edges)
    carried down and faded out, so the wall keeps its rhythm;
  * a slight blur and grain to match the picture's depth of field.

Run: python3 scripts/scene-layers/bubble_refill.py   (no model needed)
"""
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter

ROOT = Path(__file__).resolve().parents[2]
LAYERS = ROOT / "public" / "scene-layers"
SCENES = {"robot": "ava-scene.jpg", "irs": "ava-scene-irs.jpg"}


def _box(a: np.ndarray, r: int, axis: int) -> np.ndarray:
    if r < 1:
        return a
    pad = [(0, 0)] * a.ndim
    pad[axis] = (r + 1, r)
    c = np.cumsum(np.pad(a, pad, mode="edge"), axis=axis, dtype=np.float64)
    n = a.shape[axis]
    hi = np.take(c, np.arange(2 * r + 1, 2 * r + 1 + n), axis=axis)
    lo = np.take(c, np.arange(0, n), axis=axis)
    return ((hi - lo) / (2 * r + 1)).astype(np.float32)


def blur(a: np.ndarray, sigma: float) -> np.ndarray:
    """Gaussian-like blur (three box passes per axis) of an H x W x C float array."""
    r = max(0, int(round(sigma * 0.85)))
    for axis in (0, 1):
        for _ in range(3):
            a = _box(a, r, axis)
    return a


def seam_fix(scene: np.ndarray, fill: np.ndarray, hole: np.ndarray, ring_of: np.ndarray | None = None) -> np.ndarray:
    """Evens out `fill` so it meets the picture with no visible edge: the difference
    between the picture and the fill just outside the hole is spread smoothly over the
    hole (a membrane, solved coarse to fine at small sizes, where it is smooth anyway)."""
    H, W = hole.shape
    resize = lambda a, w, h, how=Image.BILINEAR: np.stack([np.asarray(Image.fromarray(a[..., c].astype(np.float32), "F").resize((w, h), how)) for c in range(a.shape[2])], 2)
    # Measured only on `ring` (covered, but outside the hole): elsewhere the cover is the picture.
    ring = ((ring_of if ring_of is not None else np.ones((H, W), bool)) & ~hole).astype(np.float32)[..., None]
    diff_full = (scene - fill) * ring
    corr = None
    for step in (64, 32, 16, 8, 4):
        w, h = W // step, H // step
        diff = resize(diff_full, w, h) / np.maximum(resize(ring, w, h), 1e-3)
        inside = np.asarray(Image.fromarray(hole.astype(np.uint8) * 255).resize((w, h), Image.BILINEAR)) > 0
        start = resize(corr, w, h) if corr is not None else np.zeros_like(diff)
        corr = np.where(inside[..., None], start, diff).astype(np.float32)
        for _ in range(400):
            p = np.pad(corr, ((1, 1), (1, 1), (0, 0)), mode="edge")
            avg = (p[:-2, 1:-1] + p[2:, 1:-1] + p[1:-1, :-2] + p[1:-1, 2:]) / 4
            corr[inside] = avg[inside]
    return fill + resize(corr, W, H, Image.BICUBIC)


# Measured on the IRS picture (3340 px wide); the robot picture's left side is the same scene.
REF_W = 3340
PANE = (110, 410, 280)  # one clear glass pane left of the bubble (x from, x to, down to y), used as the glass texture
MULLION = 432  # a glass-wall post left of the bubble, copied to where the posts continue
POSTS = (745, 1000, 1240)  # where the posts continue behind the bubble
GLASS_END = (0.25, 0.31)  # down the picture: glass above the first, the LaMa fill (desks, heads) below the second


def refill(name: str, scene_file: str, original_cover: Path) -> None:
    cover_file = LAYERS / f"{name}-bubble-cover.webp"
    cover = np.asarray(Image.open(original_cover).convert("RGBA")).astype(np.float32)
    scene = np.asarray(Image.open(ROOT / "public" / scene_file).convert("RGB")).astype(np.float32)
    H, W = scene.shape[:2]
    k = W / REF_W
    alpha = cover[..., 3]
    hole = np.zeros((H, W), bool)
    hole[:, : W // 2] = alpha[:, : W // 2] > 0
    rows = np.where(hole.any(1))[0]
    off = max(4, int(15 * k))
    reach = max(8, int(60 * k))

    # Each row's color just left and just right of the bubble, smoothed down the picture.
    L = np.zeros((H, 3), np.float32)
    R = np.zeros((H, 3), np.float32)
    xl = np.zeros(H, int)
    xr = np.zeros(H, int)
    for y in rows:
        cols = np.where(hole[y])[0]
        xl[y], xr[y] = cols[0], cols[-1]
        L[y] = scene[y, max(0, xl[y] - reach) : max(1, xl[y] - off)].mean(0)
        R[y] = scene[y, min(W - 1, xr[y] + off) : min(W, xr[y] + reach)].mean(0)
    # Lower down, the robot's head is just left of the bubble: keep the glass color from above it.
    cut = int(0.21 * H)
    L[cut:] = L[cut - int(10 * k) : cut].mean(0)
    L = blur(L[:, None], 30 * k)[:, 0]
    R = blur(R[:, None], 30 * k)[:, 0]

    # Glass texture: the clear pane's fine detail, mirrored side by side across the bubble.
    p0, p1 = int(PANE[0] * k), int(PANE[1] * k)
    pane_hp = scene[:, p0:p1] - blur(scene[:, p0:p1], 40 * k)
    # Below PANE's last row a plant stands in front of the pane: no texture from there.
    pane_hp *= np.clip((PANE[2] * k - np.arange(H)) / (40 * k), 0, 1)[:, None, None]
    tile = np.concatenate([pane_hp, pane_hp[:, ::-1]], 1)
    reps = W // tile.shape[1] + 2
    texture = np.tile(tile, (1, reps, 1))[:, :W]

    # A glass-wall post: how much darker it is than the glass on either side, row by row.
    m, half = int(MULLION * k), max(3, int(22 * k))
    post = scene[:, m - half : m + half] - (scene[:, m - 2 * half : m - half].mean(1, keepdims=True) + scene[:, m + half : m + 2 * half].mean(1, keepdims=True)) / 2
    post = blur(post, 5 * k) * 0.7
    # The posts fade out where the glass gives way to the desks.
    post *= np.clip((0.235 - np.arange(H) / H) / 0.05, 0, 1)[:, None, None]

    xs = np.arange(W)[None, :]
    t = np.clip((xs - xl[:, None]) / np.maximum(1, (xr - xl)[:, None]), 0, 1)
    glass = L[:, None] * (1 - t[..., None]) + R[:, None] * t[..., None] + 1.0 * texture
    for px in POSTS:
        c = int(px * k)
        glass[:, c - half : c + half] += post
    glass = blur(glass, 2 * k)

    ys = np.arange(H)[:, None] / H
    g0, g1 = GLASS_END
    w = np.clip((g1 - ys) / (g1 - g0), 0, 1)[..., None]
    # LaMa's desks and heads lower down, softened so its fine grid does not show.
    fill = glass * w + blur(cover[..., :3], 9 * k) * (1 - w)
    fill += np.random.default_rng(7).normal(0, 1.5, fill.shape).astype(np.float32)

    out = cover.copy()
    out[..., :3][hole] = fill[hole]
    # Both bubbles: no visible edge where the cover meets the picture (the "faint rectangles").
    # The cover reaches ~15 px past each bubble's outline, over real background; how far the
    # fill is off from the picture there is spread over the bubble so the two meet evenly.
    bubbles = np.asarray(Image.fromarray(((alpha > 0) * 255).astype(np.uint8)).filter(ImageFilter.MinFilter(int(W * 0.008) | 1))) > 0
    out[..., :3] = seam_fix(scene, out[..., :3], bubbles, alpha > 0)
    Image.fromarray(out.clip(0, 255).astype(np.uint8), "RGBA").save(cover_file, quality=88)
    print(cover_file, cover_file.stat().st_size)


if __name__ == "__main__":
    import sys

    # The LaMa covers to start from (bubble_cover.py's output); by default the files in place.
    source = Path(sys.argv[1]) if len(sys.argv) > 1 else LAYERS
    for name, scene_file in SCENES.items():
        refill(name, scene_file, source / f"{name}-bubble-cover.webp")
