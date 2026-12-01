import numpy as np
from PIL import Image, ImageFilter
def tv_mask(im, box_px, bottom_frac=0.35):
    x0,y0,x1,y1=box_px
    a=np.array(im.convert('RGB').crop(box_px)).astype(int)
    r,g,b=a[...,0],a[...,1],a[...,2]
    tv=(b-r>20)|((r+g+b)<90)&(b>=r)
    h=a.shape[0]
    tv[:int(h*(1-bottom_frac)),:]=True
    m=Image.fromarray((tv*255).astype('uint8'))
    m=m.filter(ImageFilter.MedianFilter(7)).filter(ImageFilter.MinFilter(3)).filter(ImageFilter.GaussianBlur(1.5))
    return m
