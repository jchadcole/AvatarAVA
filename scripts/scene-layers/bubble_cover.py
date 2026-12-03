"""
Makes <name>-bubble-cover.webp in public/scene-layers/: the scene's two speech bubbles
painted out with LaMa, transparent everywhere else. Version 3 lays it over the picture
between calls (phone.bubblesOnlyInCall).

  python3 scripts/scene-layers/bubble_mask.py public/ava-scene-irs.jpg irs_mask.png 0.30,0.25 0.80,0.20
  LAMA_MODEL=big-lama.pt python3 scripts/scene-layers/bubble_cover.py public/ava-scene-irs.jpg irs_mask.png \
      public/scene-layers/irs-bubble-cover.webp irs_preview.png

(big-lama.pt: see build_layers.py.) The robot scene needed a small extra disk on the
caller bubble's tail tip in the mask.
"""
import sys, numpy as np
sys.path.insert(0, __import__('os').path.dirname(__file__))
from lama import inpaint
from PIL import Image, ImageFilter
src, maskf, out, preview = sys.argv[1:5]
im = Image.open(src).convert('RGB'); w,h = im.size
m = Image.open(maskf).convert('L').filter(ImageFilter.MaxFilter(int(w*0.009)|1))
a = np.array(m)>127
res = im.copy()
# left half and right half each hold one bubble
for x0,x1 in ((0,w//2),(w//2,w)):
    cols = np.where(a[:,x0:x1].any(0))[0]; rows = np.where(a[:,x0:x1].any(1))[0]
    bx0,bx1 = x0+cols[0], x0+cols[-1]; by0,by1 = rows[0], rows[-1]
    pad = int(w*0.05)
    cx0,cy0,cx1,cy1 = max(0,bx0-pad),max(0,by0-pad),min(w,bx1+pad),min(h,by1+pad)
    crop = im.crop((cx0,cy0,cx1,cy1)); cm = m.crop((cx0,cy0,cx1,cy1))
    # LaMa works best near 512-1024px: scale down big crops, inpaint, scale back up
    s = min(1.0, 1024/max(crop.size))
    small = crop.resize((int(crop.width*s), int(crop.height*s)), Image.LANCZOS)
    smask = cm.resize(small.size, Image.NEAREST)
    filled = inpaint(small, smask).resize(crop.size, Image.LANCZOS)
    res.paste(Image.composite(filled, crop, cm), (cx0,cy0))
alpha = m.filter(ImageFilter.GaussianBlur(w*0.0015))
cover = res.copy(); cover.putalpha(alpha)
cover.save(out, quality=88)
res.resize((1336, int(1336*h/w))).save(preview)
print(out)
