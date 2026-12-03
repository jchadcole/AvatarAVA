"""Repaints the AVA's (left) bubble in public/scene-layers/<name>-bubble-cover.webp.

LaMa filled that bubble with a dark, gridded smudge over the bright glass wall behind it.
This keeps the cover's shape (its alpha) and refills the left bubble with the photo's own
glass wall and the desks below it: the strip just left of the bubble (from the robot-free
plate, so the robot is not in it), repeated across the bubble. Both bubbles' covers are then evened out against the
picture at their edges (seam_fix), so no rectangle shows.

Run: python3 scripts/scene-layers/bubble_refill.py [folder with bubble_cover.py's LaMa covers]
then python3 scripts/scene-layers/tv_wall.py (which paints the TV wall into the covers).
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
# Chad's picture of the office half with no bubbles (2026-12-03), and where it lines up on the
# scene at REF_W: its pixels are scaled by the first number and its corner goes at (top, left).
# Found by matching the robot and the agent (correlation 0.91).
CLEAN_REF = "office-clean-ref.jpg"
CLEAN_REF_PLACE = (2.366, 48, 6)
# Per scene, at REF_W: the caller's window starts at x (window frame), cross-fade width, and how
# far below to copy the photo's own window and leaves from (clear of the lamp and the bubble).
SHARP_WINDOW = {"irs": (2700, 60, 450)}


def refill(name: str, scene_file: str, original_cover: Path) -> None:
    cover_file = LAYERS / f"{name}-bubble-cover.webp"
    cover = np.asarray(Image.open(original_cover).convert("RGBA")).astype(np.float32)
    scene = np.asarray(Image.open(ROOT / "public" / scene_file).convert("RGB")).astype(np.float32)
    H, W = scene.shape[:2]
    k = W / REF_W
    alpha = cover[..., 3]
    hole = np.zeros((H, W), bool)
    hole[:, : W // 2] = alpha[:, : W // 2] > 0

    # Chad's clean picture of the office (no bubbles) lined up on the scene: what is behind the bubble.
    ref = Image.open(LAYERS / CLEAN_REF).convert("RGB")
    scale, top, left = CLEAN_REF_PLACE
    rw, rh = round(ref.width * scale * k), round(ref.height * scale * k)
    placed = np.zeros((H, W, 3), np.float32)
    big = np.asarray(ref.resize((rw, rh), Image.LANCZOS)).astype(np.float32)
    t, l = round(top * k), round(left * k)
    placed[t : t + rh, l : l + rw] = big[: H - t, : W - l]
    fill = placed

    out = cover.copy()
    out[..., :3][hole] = fill[hole]

    # The caller's bubble: LaMa's fill of the window is blurrier than the real leaves around it.
    # Where the scene is vertical (window frame, the window with its leaves), copy the photo's own
    # pixels from straight below the bubble instead, cross-faded into LaMa's wall on the left.
    if name in SHARP_WINDOW:
        x_from, fade, shift = (round(v * k) for v in SHARP_WINDOW[name])
        right = np.zeros((H, W), bool)
        right[:, W // 2 :] = alpha[:, W // 2 :] > 0
        ys_, xs_ = np.nonzero(right & (np.arange(W)[None, :] >= x_from - fade))
        src = scene[np.minimum(ys_ + shift, H - 1), xs_]
        w_ = np.clip((xs_ - (x_from - fade)) / max(1, fade), 0, 1)[:, None]
        out[ys_, xs_, :3] = out[ys_, xs_, :3] * (1 - w_) + src * w_
    # Both bubbles: even the cover out against the picture where they meet. Measured only on
    # the cover's margin of real background (not the bubbles' white or their outlines).
    r, g, b = scene[..., 0], scene[..., 1], scene[..., 2]
    paint = ((r > 200) & (g > 200) & (b > 200)) | ((r > 170) & (g < 150) & (b < 110)) | ((b > 190) & (r < 70))
    paint = np.asarray(Image.fromarray(paint.astype(np.uint8) * 255).filter(ImageFilter.MaxFilter(int(W * 0.003) | 1))) > 0
    bubbles = np.asarray(Image.fromarray(((alpha > 0) * 255).astype(np.uint8)).filter(ImageFilter.MinFilter(int(W * 0.004) | 1))) > 0
    out[..., :3] = seam_fix(scene, out[..., :3], bubbles, (alpha > 0) & ~paint)
    Image.fromarray(out.clip(0, 255).astype(np.uint8), "RGBA").save(cover_file, quality=90)
    print(cover_file, cover_file.stat().st_size)


if __name__ == "__main__":
    import sys

    # The LaMa covers to start from (bubble_cover.py's output); by default the files in place.
    source = Path(sys.argv[1]) if len(sys.argv) > 1 else LAYERS
    for name, scene_file in SCENES.items():
        refill(name, scene_file, source / f"{name}-bubble-cover.webp")
