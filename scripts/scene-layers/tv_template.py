"""Draws public/scene-layers/tv-template.png: the TV screen's shape (2:1) with the
area that always shows (heads in front can cover the bottom corners)."""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

W, H = 1600, 800
SAFE = (128, 64, 1472, 680)  # left, top, right, bottom
FONT = "/usr/share/fonts/opentype/inter/Inter-SemiBold.otf"

img = Image.new("RGB", (W, H), "#0a1f4d")
d = ImageDraw.Draw(img, "RGBA")
# Where heads in front of the TV can be.
for cx in (300, 1300):
    d.ellipse((cx - 260, 700, cx + 260, 1100), fill=(255, 255, 255, 28))
big = ImageFont.truetype(FONT, 64)
small = ImageFont.truetype(FONT, 30)
d.text((W / 2, 300), "Your logo or screen here", font=big, fill="white", anchor="mm")
d.text((W / 2, 390), "1600 × 800 px (2:1). Keep logos and words inside the dashed line.", font=small, fill=(255, 255, 255, 200), anchor="mm")
d.text((W / 2, 440), "Fill the whole picture with your background color.", font=small, fill=(255, 255, 255, 200), anchor="mm")
d.text((W / 2, 745), "Heads in front of the TV can cover these corners", font=small, fill=(255, 255, 255, 120), anchor="mm")
# Dashed safe area.
x0, y0, x1, y1 = SAFE
dash, gap = 24, 14
for x in range(x0, x1, dash + gap):
    d.line((x, y0, min(x + dash, x1), y0), fill="#ffb020", width=4)
    d.line((x, y1, min(x + dash, x1), y1), fill="#ffb020", width=4)
for y in range(y0, y1, dash + gap):
    d.line((x0, y, x0, min(y + dash, y1)), fill="#ffb020", width=4)
    d.line((x1, y, x1, min(y + dash, y1)), fill="#ffb020", width=4)
out = Path(__file__).resolve().parents[2] / "public" / "scene-layers" / "tv-template.png"
img.save(out, optimize=True)
print(out)
