"""Draws the example pictures in public/scene-layers/examples/ (placeholders until an agency sends its own)."""
from PIL import Image, ImageDraw, ImageFont, ImageFilter
import os
OUT=os.path.join(os.path.dirname(os.path.abspath(__file__)),'..','..','public','scene-layers','examples')
B='/usr/share/fonts/opentype/inter/Inter-Bold.otf'; R='/usr/share/fonts/opentype/inter/Inter-SemiBold.otf'
def F(p,s): return ImageFont.truetype(p,s)
# 1. TV: an example agency screen (16:9-ish, matches the TV box 389x199 ~ 1.95)
W,H=1560,800
tv=Image.new('RGB',(W,H)); d=ImageDraw.Draw(tv)
for y in range(H):
    t=y/H; d.line([(0,y),(W,y)],fill=(int(12+10*t),int(70-25*t),int(140-40*t)))
d.rectangle([0,0,300,H],fill=(10,45,100))
for i in range(5): d.rounded_rectangle([40,90+i*130,260,170+i*130],radius=18,fill=(40,95,170))
cx,cy,r=560,360,170
d.ellipse([cx-r,cy-r,cx+r,cy+r],outline=(255,255,255),width=22)
d.ellipse([cx-r+50,cy-r+50,cx+r-50,cy+r-50],fill=(255,255,255))
d.polygon([(cx,cy-80),(cx+70,cy+60),(cx-70,cy+60)],fill=(20,70,140))
d.text((780,250),'STATE',font=F(B,150),fill='white')
d.text((780,410),'AGENCY',font=F(B,110),fill='white')
d.text((340,620),'Contact Center  ·  Here to help',font=F(R,64),fill=(200,220,255))
tv.save(OUT+'/tv-agency.jpg',quality=92)
# 2. Headset logo: round badge, transparent
S=800
lg=Image.new('RGBA',(S,S),(0,0,0,0)); d=ImageDraw.Draw(lg)
d.ellipse([40,40,S-40,S-40],fill=(0,150,136))
d.ellipse([140,140,S-140,S-140],fill=(255,255,255))
d.polygon([(400,220),(560,520),(240,520)],fill=(0,150,136))
lg.resize((256,256),Image.LANCZOS).save(OUT+'/headset-logo.png')
# 3. Mascot: a friendly round bird, transparent background, drawn at 4x
S=4; w,h=600,800
m=Image.new('RGBA',(w*S,h*S),(0,0,0,0)); d=ImageDraw.Draw(m)
def e(x0,y0,x1,y1,c): d.ellipse([x0*S,y0*S,x1*S,y1*S],fill=c)
red=(204,32,39); dark=(150,18,24); belly=(255,214,170)
d.polygon([(250*S,90*S),(300*S,10*S),(330*S,95*S),(370*S,30*S),(360*S,120*S)],fill=red)   # crest
e(70,270,530,780,red)                 # body
e(100,90,500,470,red)                 # head
e(170,420,430,760,belly)              # belly
e(40,430,170,660,dark); e(430,430,560,660,dark)     # wings
e(170,220,280,330,'white'); e(320,220,430,330,'white')
e(205,250,265,315,(20,20,30)); e(335,250,395,315,(20,20,30))
e(222,262,240,282,'white'); e(352,262,370,282,'white')
d.polygon([(220*S,330*S),(380*S,330*S),(300*S,400*S)],fill=(250,170,30))   # beak
d.polygon([(200*S,330*S),(300*S,300*S),(400*S,330*S),(300*S,345*S)],fill=(30,25,25)) # mask
d.polygon([(220*S,330*S),(380*S,330*S),(300*S,400*S)],fill=(250,170,30))
e(190,760,290,800,(250,170,30)); e(310,760,410,800,(250,170,30))  # feet
m=m.resize((w,h),Image.LANCZOS)
m.save(OUT+'/mascot-bird.png',optimize=True)
