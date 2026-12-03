"""Draws the TV mattes in public/scene-layers/: one picture the size of the whole
scene (at half resolution) that is white where a TV picture may show and clear
where something stands in front of the back wall (the agents' heads, the plant,
the speech bubbles painted in the picture, the caller's side). The kiosk lines it
up with the scene wherever the TV box is moved or resized, so whatever is in
front stays in front.

Inside the TV's own screen it reuses the screen masks (robot-tv-mask.png,
irs-tv-mask.png), which follow the heads at its bottom edge.

Run: python3 scripts/scene-layers/tv_matte.py
"""
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter

ROOT = Path(__file__).resolve().parents[2]
LAYERS = ROOT / "public" / "scene-layers"

# The TV box the screen masks were made for (screen.scene.layers.tv.box's default), in percent.
BOX = (47.4, 11.4, 20.3, 18.4)
# Where the back wall can be seen, in percent of the scene: between the AVA
# bubble's outline (left) and the caller's bubble (right), above the people.
WALL_LEFT = 43.7
WALL_RIGHT = 68.3
# Left of the screen, the plant and the agent behind it start here.
PLANT_TOP = 18.5

SCENES = {
    "robot": ("ava-scene.jpg", "robot-tv-mask.png"),
    "irs": ("ava-scene-irs.jpg", "irs-tv-mask.png"),
}


def build(scene_file: str, mask_file: str) -> Image.Image:
    W, H = Image.open(ROOT / "public" / scene_file).size
    w, h = W // 2, H // 2
    px = lambda pct, size: int(round(pct / 100 * size))
    matte = np.zeros((h, w), np.float32)
    left, right = px(WALL_LEFT, w), px(WALL_RIGHT, w)
    bl, bt, bw, bh = px(BOX[0], w), px(BOX[1], h), px(BOX[2], w), px(BOX[3], h)
    bottom = bt + bh
    # The wall above the screen's bottom edge, between the bubbles.
    matte[:bottom, left:right] = 1
    # Left of the screen, the plant and the agent behind it.
    matte[px(PLANT_TOP, h):, left:bl] = 0
    # The screen itself: the heads at its bottom edge stay in front.
    mask = Image.open(LAYERS / mask_file).getchannel("A").resize((bw, bh), Image.LANCZOS)
    screen = np.asarray(mask, np.float32) / 255
    rows = slice(bt, bottom)
    matte[rows, bl : bl + bw] = screen
    # Right of the screen up to the caller's bubble, the heads continue at the same height.
    edge = screen[:, -1:]
    matte[rows, bl + bw : right] = np.repeat(edge, right - (bl + bw), axis=1)
    out = Image.fromarray((matte * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(0.6))
    rgba = Image.new("RGBA", (w, h), (255, 255, 255, 0))
    rgba.putalpha(out)
    return rgba


for name, (scene_file, mask_file) in SCENES.items():
    out = LAYERS / f"{name}-tv-matte.png"
    build(scene_file, mask_file).save(out, optimize=True)
    print(out)
