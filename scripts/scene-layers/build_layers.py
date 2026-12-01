"""
Builds the image scene's layer files in public/scene-layers/ from the built-in pictures:

  <name>-plate.jpg        the scene with the robot removed (LaMa inpainting), behind a custom bot
  <name>-foreground.webp  the laptop, desk and plants in front of the robot, cut out
  <name>-tv-mask.png      the TV screen (opaque) and the heads in front of it (clear)

Needs Python 3 with pillow, numpy and torch, and the Big-LaMa TorchScript model:
  curl -L -o big-lama.pt https://github.com/enesmsahin/simple-lama-inpainting/releases/download/v0.1.0/big-lama.pt
  LAMA_MODEL=big-lama.pt python3 scripts/scene-layers/build_layers.py

The shapes in masks.py are drawn for public/ava-scene.jpg (1916x1080); the IRS
example scene has the same left side at another size, so they are scaled to it.
The TV box must match screen.scene.layers.tv.box in src/server/config.ts.
"""
import os
import sys

import numpy as np
from PIL import Image, ImageChops, ImageDraw, ImageFilter

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from lama import inpaint  # noqa: E402
from masks import foreground_mask, robot_mask, tail_poly  # noqa: E402
from tvmask import tv_mask  # noqa: E402

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
OUT = os.path.join(ROOT, "public", "scene-layers")
TV = (47.4, 11.4, 20.3, 18.4)  # left, top, width, height in percent


def odd(n):
    n = max(3, int(round(n)))
    return n if n % 2 else n + 1


def build(src, name, reuse_fill_from=None):
    im = Image.open(src).convert("RGB")
    W, H = im.size
    k = W / 1916
    rm = robot_mask(scale=k, size=(W, H))
    a = np.array(im).astype(int)
    r, g, b = a[..., 0], a[..., 1], a[..., 2]
    yy, xx = np.mgrid[0:H, 0:W]
    # The robot's orange glow near its shapes, but not the background agent's orange headset logo.
    near = np.array(rm.filter(ImageFilter.MaxFilter(odd(61 * k)))) > 0
    orange = (r > 110) & (r > g * 1.35) & (r > b * 1.6) & near & (yy < 960 * k) & ~((xx < 160 * k) & (yy < 450 * k))
    om = Image.fromarray((orange * 255).astype("uint8")).filter(ImageFilter.MaxFilter(odd(9 * k)))
    m = ImageChops.lighter(rm, om).filter(ImageFilter.MaxFilter(odd(25 * k)))
    fg = foreground_mask(scale=k, size=(W, H))
    tail = Image.new("L", (W, H), 0)
    ImageDraw.Draw(tail).polygon([(x * k, y * k) for x, y in tail_poly()], fill=255)
    m = ImageChops.lighter(ImageChops.subtract(m, fg), om.filter(ImageFilter.MaxFilter(odd(5 * k))))
    m = ImageChops.subtract(m, tail)  # keep the speech bubble's tail

    box = (0, int(200 * k), int(840 * k), H)
    crop, crop_mask = im.crop(box), m.crop(box)
    if reuse_fill_from:
        # LaMa works best near 1000 px wide; a larger copy of the same scene reuses that fill, scaled up.
        fill = Image.open(reuse_fill_from).convert("RGB").resize((W, H), Image.LANCZOS).crop(box)
    else:
        fill = inpaint(crop, crop_mask)
    plate = im.copy()
    plate.paste(Image.composite(fill, crop, crop_mask), box[:2])
    plate.save(f"{OUT}/{name}-plate.jpg", quality=90)

    front = plate.copy()
    front.putalpha(fg.filter(ImageFilter.GaussianBlur(1.0 * k)))
    front.save(f"{OUT}/{name}-foreground.webp", quality=90)

    px = (round(TV[0] * W / 100), round(TV[1] * H / 100), round((TV[0] + TV[2]) * W / 100), round((TV[1] + TV[3]) * H / 100))
    mask = tv_mask(im, px)
    out = Image.new("RGBA", mask.size, (255, 255, 255, 0))
    out.putalpha(mask)
    out.save(f"{OUT}/{name}-tv-mask.png", optimize=True)
    print(f"{name}: {W}x{H} done")


if __name__ == "__main__":
    os.makedirs(OUT, exist_ok=True)
    build(os.path.join(ROOT, "public", "ava-scene.jpg"), "robot")
    build(os.path.join(ROOT, "public", "ava-scene-irs.jpg"), "irs", reuse_fill_from=f"{OUT}/robot-plate.jpg")
