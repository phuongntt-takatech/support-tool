import sys
from cov import *
from PIL import Image,ImageDraw,ImageFont
names=json.load(open(S+'names.json',encoding='utf-8'))
G='''S H H W S L S L H H S H H L W L H
S R S S H W D S W B S W B L S L S
N S L B W B W W B W S L L S L R L
D S L N D D R N S B L D N S N B W
B W R S R N W D W R B W N D N W N
W W N D N D D D W D D D H D N W B
L B D D R N D D N W R D D B R D H
N D W D D S N L D W D R D N D N S
D L S D W W N S S W D D D N D S D
D N D N D D L D D D D N W N N S S
D D N D D D D D D D D D D D D D D
S N L D D D D D D D D D N N N
H S S S H W H H H S'''.split()
assert len(G)==len(names),(len(G),len(names))
st=dict(zip(names,G))
SN={'H':'Đậm, hẹp','S':'Đơn giản, đậm','L':'Đơn giản, mảnh','W':'Chữ ký, bay bướm','N':'Viết tay thường','R':'Có chân, thanh','B':'Có chân, đậm','D':'Trang trí'}
LN=dict(es='Spanish',pt='Portuguese',fr='French',it='Italian',de='German',nl='Dutch',ca='Catalan',da='Danish',no='Norwegian',sv='Swedish',sl='Slovenian',tr='Turkish',pl='Polish',cs='Czech',sk='Slovak',hr='Croatian',hu='Hungarian',lt='Lithuanian',ro='Romanian',vi='Vietnamese',ru='Russian',uk='Ukrainian',bg='Bulgarian',sr='Serbian',mn='Mongolian',el='Greek',ms='Malay',sw='Swahili',ar='Arabic',fa='Persian',iw='Hebrew',hi='Hindi',mr='Marathi',bn='Bengali',ta='Tamil',te='Telugu',th='Thai',am='Amharic',ka='Georgian',ja='Japanese',ko='Korean',zh='Chinese (giản thể)'); LN['in']='Indonesian'
T=sum(use.values()); PK={'asset_resource':'Chung','asset_font_vi':'Gói vi','asset_font_ko':'Gói ko','asset_font_ja':'Gói ja'}
info={}
for k in A:
    c={s:[n for n in names if st[n]==s and ok(n,k)] for s in SN}
    asis=sum(v for n,v in use.items() if ok(n,k)); sw=sum(v for n,v in use.items() if not ok(n,k) and c[st[n]])
    info[k]=(c,asis,sw,T-asis-sw,sum(map(len,c.values())))
def cat(k):
    c,a,s,m,t=info[k]
    if k in('in','ms','sw'): return 1
    if t<=1: return 4
    return 2 if all(c.values()) else 3
if __name__=='__main__':
    for k in A: print(cat(k),k,'fonts',info[k][4],'as-is %d%% switch %d%% none %d%%'%tuple(round(100*x/T) for x in info[k][1:4]),'missing styles',[s for s in SN if not info[k][0][s]])
    print({SN[s]:(sum(1 for n in names if st[n]==s),sum(use[n] for n in names if st[n]==s)) for s in SN})
    print('no basic latin',[n for n in names if not ok(n,'in')],'iw font',[n for n in names if ok(n,'iw')])
    lab=ImageFont.truetype('C:/Windows/Fonts/malgun.ttf',13); big=ImageFont.truetype('C:/Windows/Fonts/arialbd.ttf',22)
    for s in SN:
        L=[n for n in names if st[n]==s]; rows=(len(L)+2)//3
        im=Image.new('RGB',(1500,40+rows*62),'white'); d=ImageDraw.Draw(im); d.text((6,8),f'{SN[s]} ({len(L)} font)',font=big,fill='black')
        for i,n in enumerate(L):
            x=(i%3)*500+6; y=42+(i//3)*62; d.text((x,y),f'{n[:46]}  ({use[n]})',font=lab,fill=(200,0,0))
            f=ImageFont.truetype(F[n][1],34); t='Birthday Party 25 Night'; w=d.textlength(t,font=f)
            if w>480: f=ImageFont.truetype(F[n][1],int(34*480/w))
            d.text((x,y+40),t,font=f,fill='black',anchor='lm')
        im.save(S+f'kieu_{s}.png')
