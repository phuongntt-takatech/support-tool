from report import *
CODES={'in':'id','pt':'pt-BR','zh':'zh-Hans','iw':'he'}
STYLES={'H':'bold-condensed','S':'bold-sans','L':'light-sans','W':'script','N':'handwriting','R':'serif','B':'bold-serif','D':'decorative'}
PACKS={'asset_resource':'common','asset_font_vi':'vi','asset_font_ko':'ko','asset_font_ja':'ja'}
SKIP={'Cc','Cf','Cn','Co','Cs'}
def drawn(n):
    _,path,chars=F[n]; font=ImageFont.truetype(path,40)
    def mask(ch):
        m=font.getmask(ch); return (m.size,bytes(m))
    fake=[mask(chr(c)) for c in (0xFFFE,0xE123) if c not in chars]
    out=[]
    for c in sorted(chars):
        ch=chr(c); cat_=unicodedata.category(ch)
        if cat_ in SKIP: continue
        if cat_[0] not in 'MZ':
            m=mask(ch)
            if m[0][0]==0 or not any(m[1]) or m in fake: continue
        out.append(c)
    return out
def ranges(cs):
    o=[]
    for c in cs:
        if o and c==o[-1][1]+1: o[-1][1]=c
        else: o.append([c,c])
    return ','.join(f'{a:x}' if a==b else f'{a:x}-{b:x}' for a,b in o)
langs=[k for k in A if info[k][4]>1]
rows=[]
for n in names:
    entry={'style':STYLES[st[n]],'pack':PACKS[F[n][0]],'layers':use[n],'languages':sorted(CODES.get(k,k) for k in langs if ok(n,k)),'chars':ranges(drawn(n))}
    rows.append(f'    {json.dumps(n,ensure_ascii=False)}: {json.dumps(entry,ensure_ascii=False)}')
out=sys.argv[1] if len(sys.argv)>1 else S+'../../lib/translate/data/font-support.json'
open(out,'w',encoding='utf-8',newline='\n').write('{\n  "version": 1,\n  "fonts": {\n'+',\n'.join(rows)+'\n  }\n}\n')
print(len(rows),'fonts',os.path.getsize(out),'bytes; languages without fonts:',sorted(CODES.get(k,k) for k in A if k not in langs))
