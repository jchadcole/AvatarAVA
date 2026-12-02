"""Draws public/scene-layers/tv-template.png: the TV screen's shape (16:9, the
smaller TV the scene hangs on the wall) with a margin to keep words inside."""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

W, H = 1600, 900
SAFE = (112, 72, 1488, 828)  # left, top, right, bottom
FONT = "/usr/share/fonts/opentype/inter/Inter-SemiBold.otf"

img = Image.new("RGB", (W, H), "#0a1f4d")
d = ImageDraw.Draw(img, "RGBA")
big = ImageFont.truetype(FONT, 64)
small = ImageFont.truetype(FONT, 30)
d.text((W / 2, 380), "Your logo or screen here", font=big, fill="white", anchor="mm")
d.text((W / 2, 470), "1600 × 900 px (16:9). Keep logos and words inside the dashed line.", font=small, fill=(255, 255, 255, 200), anchor="mm")
d.text((W / 2, 520), "Fill the whole picture with your background color. The TV is small, so use big, bold text.", font=small, fill=(255, 255, 255, 200), anchor="mm")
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
