"""Mask of a scene's speech bubbles: the white areas flood-filled from each seed (x,y as fractions), grown over their outline, holes filled."""
import sys, numpy as np
from PIL import Image, ImageFilter
from collections import deque
src, out, *seeds = sys.argv[1:]
img = np.array(Image.open(src).convert('RGB')).astype(int)
h, w, _ = img.shape
r,g,b = img[...,0], img[...,1], img[...,2]
white = (r>215)&(g>215)&(b>215)&(np.max(img,2)-np.min(img,2)<40)
mask = np.zeros((h,w),bool)
for s in seeds:
    fx, fy = map(float, s.split(','))
    sx, sy = int(fx*w), int(fy*h)
    seen = np.zeros((h,w),bool); q=deque([(sy,sx)]); seen[sy,sx]=True
    while q:
        y,x=q.popleft()
        for dy,dx in ((1,0),(-1,0),(0,1),(0,-1)):
            ny,nx=y+dy,x+dx
            if 0<=ny<h and 0<=nx<w and not seen[ny,nx] and white[ny,nx]:
                seen[ny,nx]=True; q.append((ny,nx))
    mask |= seen
m = Image.fromarray((mask*255).astype('uint8'))
# fill icons/holes: close, then grow past the colored border
k = max(3, int(w/300)) | 1
m = m.filter(ImageFilter.MaxFilter(k)).filter(ImageFilter.MaxFilter(k)).filter(ImageFilter.MinFilter(k))
grow = int(w*0.006)|1
m = m.filter(ImageFilter.MaxFilter(grow))
# fill enclosed holes
a = np.array(m)>127
outside = np.zeros((h,w),bool); q=deque()
for x in range(w):
    for y in (0,h-1):
        if not a[y,x]: outside[y,x]=True; q.append((y,x))
for y in range(h):
    for x in (0,w-1):
        if not a[y,x] and not outside[y,x]: outside[y,x]=True; q.append((y,x))
while q:
    y,x=q.popleft()
    for dy,dx in ((1,0),(-1,0),(0,1),(0,-1)):
        ny,nx=y+dy,x+dx
        if 0<=ny<h and 0<=nx<w and not outside[ny,nx] and not a[ny,nx]:
            outside[ny,nx]=True; q.append((ny,nx))
Image.fromarray((~outside*255).astype('uint8')).save(out)
print(out, (~outside).mean())
