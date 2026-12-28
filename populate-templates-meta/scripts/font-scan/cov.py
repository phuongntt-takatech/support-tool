import glob,os,json,collections,re
S=os.path.dirname(os.path.abspath(__file__)).replace('\\','/')+'/'
src=open(S+'scan.py',encoding='utf-8').read(); exec(src[:src.index("L={'es'")])
def r(a,b): return ''.join(chr(c) for c in range(a,b+1))
import unicodedata
asg=lambda s:''.join(c for c in s if unicodedata.category(c)!='Cn')
def dbcs(enc,h1,h2,l1=0xA1,l2=0xFE):
    o=''
    for h in range(h1,h2+1):
        for l in range(l1,l2+1):
            try:o+=bytes([h,l]).decode(enc)
            except: pass
    return o
def sj():
    o=''
    for h in range(0x88,0x99):
        for l in list(range(0x40,0x7f))+list(range(0x80,0xfd)):
            if h==0x88 and l<0x9f or h==0x98 and l>0x72: continue
            try:o+=bytes([h,l]).decode('shift_jis')
            except: pass
    return o
LOW={ 'es':'áéíóúüñ','pt':'áâãàçéêíóôõú','fr':'àâæçéèêëîïôœùûüÿ','it':'àèéìòù','de':'äöüß','nl':'éëïóöü','ca':'àçèéíïòóúü','da':'æøåé','no':'æøåé','sv':'åäöé','sl':'čšž','tr':'çğıöşü','pl':'ąćęłńóśźż','cs':'áčďéěíňóřšťúůýž','sk':'áäčďéíĺľňóôŕšťúýž','hr':'čćđšž','hu':'áéíóöőúüű','lt':'ąčęėįšųūž','ro':'ăâîșț',
'vi':'àáảãạăằắẳẵặâầấẩẫậèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵđ',
'ru':r(0x430,0x44f)+'ё','uk':'абвгґдеєжзиіїйклмнопрстуфхцчшщьюя','bg':'абвгдежзийклмнопрстуфхцчшщъьюя','sr':'абвгдђежзијклљмнњопрстћуфхцчџш','mn':r(0x430,0x44f)+'ёөү','el':'αβγδεζηθικλμνξοπρσςτυφχψωάέήίόύώϊϋ'}
A={k:set(v+''.join(c for c in v.upper() if len(c)==1)) for k,v in LOW.items()}
A['de'].discard('S'); A['fr'].discard('S'); A['tr']|=set('İ'); A['es']|=set('¿¡'); A['el']-=set('\u0301\u0308')
for k in ('in','ms','sw'): A[k]=set(r(97,122)+r(65,90))
A['ar']=set('ءآأؤإئابةتثجحخدذرزسشصضطظعغفقكلمنهوىي،؟')
A['fa']=set('ءآأؤئابپتثجچحخدذرزژسشصضطظعغفقکگلمنوهی،؟')
A['iw']=set(r(0x5d0,0x5ea))
A['hi']=set(asg(r(0x905,0x90b))+'एऐऑओऔ'+r(0x915,0x928)+'पफबभमयरलवशषसह'+'़ािीुूृेैॉोौ्ंःँ'); A['mr']=A['hi']|set('ळॲॅ')
A['bn']=set('অআইঈউঊঋএঐওঔ'+r(0x995,0x9a8)+'পফবভমযরলশষসহ'+'ািীুূৃেৈোৌ্ংঃঁৎ়')
A['ta']=set('அஆஇஈஉஊஎஏஐஒஓஔகஙசஜஞடணதநனபமயரறலளழவஷஸஹாிீுூெேைொோௌ்')
A['te']=set('అఆఇఈఉఊఋఎఏఐఒఓఔ'+r(0xc15,0xc28)+'పఫబభమయరఱలళవశషసహాిీుూృెేైొోౌ్ం')
A['th']=set(r(0xe01,0xe3a)+r(0xe40,0xe4c))
A['am']=set(asg(r(0x1200,0x1248))+asg(r(0x1260,0x12b0))+asg(r(0x1300,0x1357)))
A['ka']=set(r(0x10d0,0x10f0))
A['ja']=set(r(0x3041,0x3093)+r(0x30a1,0x30f6)+'ー、。')|set(sj())
A['ko']=set(dbcs('euc_kr',0xB0,0xC8)); A['zh']=set(dbcs('gb2312',0xB0,0xD7))
A={k:{ord(c) for c in v if len(c)==1} for k,v in A.items()}
F={}
for p in ('asset_resource','asset_font_vi','asset_font_ko','asset_font_ja'):
    for f in glob.glob(p+'/src/main/assets/fonts/*'): F[os.path.basename(f)]=(p,f,cmap(f)[0])
use=collections.Counter(); nofont=0
for f in glob.glob('asset_template/src/main/assets/**/*.json',recursive=True):
    try:d=json.load(open(f,encoding='utf-8'))
    except: continue
    for l in d.get('layers',[]):
        if l.get('type')=='Text':
            if l.get('fontName'): use[l['fontName']]+=1
            else: nofont+=1
CJK={'ja','ko','zh'}

def _clean():
    cache=S+'bad.json'
    if os.path.exists(cache): return json.load(open(cache,encoding='utf-8'))
    from PIL import ImageFont
    simple=set().union(*[A[k] for k in A if k not in CJK])
    base=lambda ch: unicodedata.normalize('NFD',ch)[0].lower()
    bad={}
    for n,(p,f,cs) in F.items():
        ft=ImageFont.truetype(f,40); g={}; b=[]
        def m(ch):
            k=ft.getmask(ch); return (k.size,bytes(k))
        nd=[m(chr(0xFFFE)),m(chr(0xE123))] if 0xE123 not in cs else [m(chr(0xFFFE))]
        for c in sorted(simple&cs):
            ch=chr(c)
            if unicodedata.category(ch)=='Mn': continue
            k=m(ch)
            if k[0][0]==0 or not any(k[1]) or k in nd: b.append(c)
            else: g.setdefault(k,[]).append(c)
        for v in g.values():
            if len({base(chr(c)) for c in v})>=4: b+=v
        if b: bad[n]=b
    json.dump(bad,open(cache,'w',encoding='utf-8')); return bad
BAD=_clean()
for n,b in BAD.items(): F[n][2].difference_update(b)
def pct(n,k): return len(A[k]&F[n][2])/len(A[k])
def ok(n,k): return pct(n,k)>=(0.97 if k in CJK else 1)
if __name__=='__main__':
    print('BAD',{n:(len(b),''.join(map(chr,b[:12]))) for n,b in BAD.items()}); print(len(F),'fonts',len(A),'langs',{k:len(A[k]) for k in ('ja','ko','zh','am','th')},'nofont',nofont)
    for k in A:
        full=[n for n in F if ok(n,k)]; com=[n for n in full if F[n][0]=='asset_resource']; t=sum(use.values())
        near=[(n,round(pct(n,k),3)) for n in F if .9<=pct(n,k) and not ok(n,k)] if k not in('in','ms','sw') else []
        print(k,'common',len(com),'packs',len(full)-len(com),'usedfonts ok',sum(1 for n in use if ok(n,k)),'layers ok %d%%'%(100*sum(v for n,v in use.items() if ok(n,k))/t),'near',len(near),near[:4] if len(near)<8 else '')
