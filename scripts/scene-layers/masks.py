"""Robot mask, laptop/desk foreground mask for public/ava-scene.jpg (1916x1080), in its pixel coords."""
from PIL import Image, ImageDraw, ImageFilter
W,H=1916,1080
def robot_mask(scale=1.0, dx=0, dy=0, size=(W,H)):
    m=Image.new('L',size,0); d=ImageDraw.Draw(m)
    T=lambda x,y:(x*scale+dx, y*scale+dy)
    def ell(cx,cy,rx,ry):
        a=T(cx-rx,cy-ry); b=T(cx+rx,cy+ry); d.ellipse([a,b],fill=255)
    def poly(pts,fill=255): d.polygon([T(*p) for p in pts],fill=fill)
    ell(228,340,72,66)        # top ball
    ell(290,560,178,132)      # head
    ell(250,785,178,135)      # body
    poly([(200,395),(260,395),(270,440),(195,440)])  # neck between ball and head
    ell(95,565,52,62)         # left ear cup
    ell(452,560,30,70)        # right ear cup
    # headset band over the head
    d.line([T(100,520),T(140,450),T(200,410),T(275,395),T(350,405),T(420,450),T(460,520)],fill=255,width=int(34*scale),joint='curve')
    d.line([T(150,600),T(200,640),T(260,640),T(290,640)],fill=255,width=int(26*scale))  # mic boom
    ell(270,635,28,22)        # mic
    return m

def tail_poly():
    return [(412,398),(512,398),(424,484)]

def laptop_poly():
    return [(304,721),(731,709),(737,722),(705,955),(266,962),(257,948)]

def foreground_mask(scale=1.0,dx=0,dy=0,size=(W,H)):
    m=Image.new('L',size,0); d=ImageDraw.Draw(m)
    T=lambda x,y:(x*scale+dx, y*scale+dy)
    d.polygon([T(*p) for p in laptop_poly()],fill=255)
    d.rectangle([T(0,903),T(760,1080)],fill=255)   # desk top and plants under the bot
    return m
