"""LaMa inpainting (Big-LaMa TorchScript). LAMA_MODEL names the model file."""
import os

import numpy as np
import torch
from PIL import Image

_model = None
def inpaint(img: Image.Image, mask: Image.Image) -> Image.Image:
    global _model
    if _model is None:
        _model=torch.jit.load(os.environ.get('LAMA_MODEL', 'big-lama.pt'), map_location='cpu').eval()
    w,h=img.size
    pw,ph=(8-w%8)%8,(8-h%8)%8
    a=np.array(img.convert('RGB')).astype('float32')/255
    m=(np.array(mask.convert('L'))>127).astype('float32')
    a=np.pad(a,((0,ph),(0,pw),(0,0)),mode='reflect'); m=np.pad(m,((0,ph),(0,pw)))
    with torch.no_grad():
        out=_model(torch.from_numpy(a).permute(2,0,1)[None], torch.from_numpy(m)[None,None])
    o=out[0].permute(1,2,0).numpy()
    if o.max()>2: o=o/255
    return Image.fromarray((np.clip(o,0,1)*255).astype('uint8')[:h,:w])
