import struct,glob,json,collections,re,os
def cmap(p):
    b=open(p,'rb').read(); u=lambda f,o: struct.unpack_from('>'+f,b,o)
    base=0
    if b[:4]==b'ttcf': base=u('I',12)[0]
    n=u('H',base+4)[0]; t=None; tabs=set()
    for i in range(n):
        o=base+12+16*i; tag=b[o:o+4]; tabs.add(tag)
        if tag==b'cmap': t=u('I',o+8)[0]
    s=set()
    for i in range(u('H',t+2)[0]):
        pid,eid,off=u('HHI',t+4+8*i)
        if not(pid==0 or (pid==3 and eid in(1,10))): continue
        q=t+off; f=u('H',q)[0]
        if f==4:
            sc=u('H',q+6)[0]//2
            E=u(f'{sc}H',q+14);S=u(f'{sc}H',q+16+2*sc);D=u(f'{sc}H',q+16+4*sc);ro=q+16+6*sc;R=u(f'{sc}H',ro)
            for k in range(sc):
                for c in range(S[k],E[k]+1):
                    if c==0xffff: continue
                    if R[k]==0: g=(c+D[k])&0xffff
                    else:
                        a=ro+2*k+R[k]+2*(c-S[k])
                        g=u('H',a)[0] if a+2<=len(b) else 0
                    if g: s.add(c)
        elif f==12:
            for k in range(u('I',q+12)[0]):
                x,y,g=u('III',q+16+12*k)
                if y<0x30000: s.update(range(x,y+1))
    return s,(b'GSUB' in tabs)
L={'es':'áéíóúüñÁÉÍÓÚÜÑ¿¡','pt':'áâãàçéêíóôõúÁÂÃÀÇÉÊÍÓÔÕÚ','ar':'ابتثجحخدذرزسشصضطظعغفقكلمنهويءأإةى'}
sup={};bad=[]
for f in glob.glob('asset_*/src/main/assets/fonts/*'):
    n=os.path.basename(f)
    try: c,g=cmap(f); sup[n]={k:all(ord(x) in c for x in v) for k,v in L.items()}
    except Exception as e: bad.append((n,str(e)))
common=[os.path.basename(f) for f in glob.glob('asset_resource/src/main/assets/fonts/*')]
print('common fonts',len(common),{k:sum(sup.get(n,{}).get(k,False) for n in common) for k in L},'bad',bad)
print('arabic fonts',[n for n in sup if sup[n]['ar']])
nt=0;tl=0;cnt=collections.Counter();miss=collections.Counter();used=set();cur=0;multi=0;date=0;uniq=set();noname=0;ntempl=collections.Counter();rot=0;al=collections.Counter()
rx=re.compile(r'\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b|\d{1,2}[:/.]\d{2}|\b\d+ ?(am|pm)\b',re.I)
for f in glob.glob('asset_template/src/main/assets/**/*.json',recursive=True):
    try:d=json.load(open(f,encoding='utf-8'))
    except: continue
    if 'layers' not in d: continue
    nt+=1; b=collections.Counter()
    for l in d['layers']:
        if l.get('type')!='Text': continue
        tl+=1; uniq.add(l['text']); cur+=bool(l.get('curve')); multi+='\n' in l['text']; date+=bool(rx.search(l['text'])); al[l.get('align')]+=1
        n=l.get('fontName')
        if not n: noname+=1; continue
        used.add(n)
        if n not in sup: cnt['font not in assets']+=1; continue
        for k in L:
            if not sup[n][k]: cnt['layer needs map '+k]+=1; miss[k+':'+n]+=1; b[k]+=1
    if not any(l.get('type')=='Text' for l in d['layers']): ntempl['no text']+=1
    for k in b: ntempl[k]+=1
print('templates',nt,'text layers',tl,'unique',len(uniq),'words',sum(len(x.split()) for x in uniq)); print(cnt); print('templates with >=1 mapped layer',ntempl)
print('used fonts',len(used),{k:sum(1 for n in used if n in sup and not sup[n][k]) for k in L}); print('missing assets',[n for n in used if n not in sup][:20]);print('curved',cur,'multiline',multi,'date/time',date,'no fontName',noname,al)
print([m for m in miss.most_common(40) if not m[0].startswith('ar')][:15])
