from report import *
o=[]; w=o.append
P=lambda x:f'{round(100*x/T)}%'
w('# Danh sách font và ngôn ngữ (cho tính năng Đa ngôn ngữ template)\n')
w('Kèm theo `TEMPLATE_LANGUAGE_PLAN.md`, khối K2. Lập ngày 25/12/2026.\n')
w(f'- **Nguồn:** {len(F)} file font trong repo ({sum(1 for n in F if F[n][0]=="asset_resource")} font chung và 3 gói vi, ko, ja), {len(A)} ngôn ngữ ngoài tiếng Anh, 1040 template trong `asset_template`.')
w('- **"Hỗ trợ"** nghĩa là font có đủ bảng chữ cái của ngôn ngữ, cả chữ hoa và chữ thường. Riêng ja, ko, zh tính từ 97% bộ chữ thông dụng. Đã loại các ký tự giả (mục 5). Mới xem bằng mắt mẫu chữ của các font thay thế chính cho es, pl, ro, vi, ru, el, mn.')
w('- **Kiểu font** do Claude xếp bằng cách xem mẫu chữ, **cần designer duyệt lại**.')
w(f'- **Layer** là số layer chữ trong template dùng font đó ({T} layer có tên font; {nofont} layer khác dùng font mặc định của Android nên không tính).\n')
w('---\n\n## 1. Kết luận theo ngôn ngữ\n')
heads={1:'### 1.1 Đã được hỗ trợ sẵn',2:'### 1.2 Đổi được hoàn toàn sang font đang có (đủ cả 8 kiểu)',3:'### 1.3 Đổi được một phần, còn thiếu một số kiểu',4:'### 1.4 Chưa có font hỗ trợ'}
for c in (1,2,3,4):
    ks=[k for k in A if cat(k)==c]; w(f'{heads[c]}: {len(ks)} ngôn ngữ\n')
    if c==4: w('Phải bổ sung font cho toàn bộ kiểu cần dùng. `iw` chỉ có 1 font (`YasashisaGothicBold-V2.otf`, thuộc gói Nhật).\n')
    if c==4:
        w('| Mã | Ngôn ngữ | Số font hỗ trợ |\n|---|---|---|')
        for k in ks: w(f'| {k} | {LN[k]} | {info[k][4]} |')
    else:
        w('| Mã | Ngôn ngữ | Số font hỗ trợ | Layer giữ font gốc | Layer đổi sang font cùng kiểu | Layer không có font cùng kiểu | Kiểu còn thiếu |\n|---|---|---|---|---|---|---|')
        for k in ks:
            i=info[k]; w(f'| {k} | {LN[k]} | {i[4]} | {P(i[1])} | {P(i[2])} | {P(i[3])} | {"; ".join(SN[s] for s in SN if not i[0][s]) if c>1 and any(not i[0][s] for s in SN) else "Không"} |')
    w('')
w('Tỷ lệ trên tính theo cả bảng chữ cái. Thực tế số layer phải đổi sẽ thấp hơn, vì chỉ đổi khi câu dịch thật sự chứa ký tự bị thiếu.\n')
w('---\n\n## 2. Font thay thế đang có, theo từng kiểu\n')
w('Mỗi ô là tối đa 3 font đang có, xếp theo mức dùng nhiều nhất; số trong ngoặc là tổng số font dùng được. **THIẾU** là chưa có font nào. Một số font nằm trong gói vi, ko, ja nên app phải tải gói đó mới dùng được (xem cột Nơi đặt ở mục 4).\n')
def cell(k,s):
    l=info[k][0][s]
    return '**THIẾU**' if not l else ', '.join(f'`{n}`' for n in l[:3])+f' ({len(l)})'
same={}
for k in A:
    if cat(k) in(2,3): same.setdefault(tuple(tuple(info[k][0][s]) for s in SN),[]).append(k)
for ks in same.values():
    w(f'**{", ".join(LN[k]+" ("+k+")" for k in ks)}**\n\n| Kiểu | Font đang có |\n|---|---|')
    for s in SN: w(f'| {SN[s]} | {cell(ks[0],s)} |')
    w('')
w('---\n\n## 3. Font cần bổ sung\n')
w('Cột gợi ý là các font Google Fonts theo trí nhớ của Claude, **chưa kiểm tra**. Trước khi dùng phải xác nhận giấy phép và bảng ký tự.\n')
w('| Hệ chữ | Ngôn ngữ | Kiểu cần bổ sung | Gợi ý để xem xét |\n|---|---|---|---|')
for r_ in [
('Latin mở rộng','lt, ro','Có chân đậm','Alfa Slab One, Playfair Display Black'),
('Latin tiếng Việt','vi','Đậm hẹp','Anton, Oswald, Lobster (thêm lựa chọn chữ ký)'),
('Kirin','ru, uk, bg, sr, mn','Chữ ký, có chân thanh, có chân đậm; riêng mn thêm đậm hẹp và trang trí','Pacifico, Playfair Display, Roboto Slab'),
('Hy Lạp','el','Chữ ký, có chân đậm, trang trí','Roboto Slab, Alegreya Black'),
('Ả Rập','ar, fa','Tất cả','Vazirmatn, Lalezar, Amiri, Aref Ruqaa, Rakkas (fa cần đủ پ چ ژ گ)'),
('Do Thái','iw','Tất cả (nên bỏ qua 1 font đang có)','Heebo, Rubik, Secular One, Karantina, Frank Ruhl Libre, Suez One'),
('Devanagari','hi, mr','Tất cả','Mukta, Teko, Rozha One, Kalam, Yatra One'),
('Bengal','bn','Tất cả','Baloo Da 2, Galada, Atma, Noto Serif Bengali'),
('Tamil','ta','Tất cả','Hind Madurai, Baloo Thambi 2, Catamaran, Kavivanar, Noto Serif Tamil'),
('Telugu','te','Tất cả','Hind Guntur, Baloo Tammudu 2, Ramabhadra, Mandali, Noto Serif Telugu'),
('Thái','th','Tất cả','Prompt, Sarabun, Charm, Mali, Itim, Chonburi, Trirong'),
('Amhara','am','Tất cả (ít font để chọn)','Noto Sans Ethiopic, Noto Serif Ethiopic, Abyssinica SIL'),
('Gruzia','ka','Tất cả (ít font để chọn)','Noto Sans Georgian, Noto Serif Georgian'),
('Trung giản thể','zh','Tất cả','Noto Sans SC, Noto Serif SC, ZCOOL QingKe HuangYou, ZCOOL KuaiLe, Ma Shan Zheng'),
('Nhật','ja','Đậm hẹp, đơn giản mảnh, chữ ký, có chân, trang trí','Noto Sans JP, Noto Serif JP, Dela Gothic One, Yuji Syuku'),
('Hàn','ko','Đậm hẹp, đơn giản mảnh, chữ ký, có chân, trang trí','Noto Sans KR, Black Han Sans, Nanum Myeongjo, Nanum Pen Script, Song Myung'),
]:
    ks=r_[1].split(', '); lack=[SN[s] for s in SN if any(not info[k][0][s] for k in ks)]
    if not lack: continue
    w('| '+' | '.join((r_[0],r_[1],'Tất cả' if all(cat(k)==4 for k in ks) else '; '.join(lack),r_[3]))+' |')
w('\n**Ưu tiên theo mức dùng trong template:**\n\n| Kiểu | Số font đang có | Số layer dùng | Tỷ lệ |\n|---|---|---|---|')
cn={s:(sum(1 for n in names if st[n]==s),sum(use[n] for n in names if st[n]==s)) for s in SN}
for s in sorted(SN,key=lambda s:-cn[s][1]): w(f'| {SN[s]} | {cn[s][0]} | {cn[s][1]} | {P(cn[s][1])} |')
w('\nNếu muốn làm gọn, ưu tiên 4 kiểu đứng đầu bảng cho mỗi hệ chữ. Các kiểu còn lại tạm dùng kiểu gần nhất.\n')
w('**Lưu ý:** `FontCatalog.kt` có danh sách 9 font tiếng Trung, nhưng **không có file nào trong repo** và không có gói `asset_font_zh`.\n')
w('---\n\n## 4. Toàn bộ font đang có\n')
w('Viết tắt: **Cơ bản** = in, ms, sw. **Tây Âu** = es, pt, fr, it, de, nl, ca, da, no, sv. **Đông Âu** = sl, tr, pl, cs, sk, hr, hu, lt.\n')
GR=[('Cơ bản',['in','ms','sw']),('Tây Âu','es pt fr it de nl ca da no sv'.split()),('Đông Âu','sl tr pl cs sk hr hu lt'.split())]
def sup(n):
    a=[k for k in A if ok(n,k)]; r_=[]
    for g,l in GR:
        h=[k for k in l if k in a]
        if len(h)==len(l): r_.append(f'**{g}**')
        elif len(l)-len(h)<=3 and len(h)>3: r_.append(f'**{g}** trừ '+', '.join(k for k in l if k not in h))
        else: r_+=h
    r_+=[k for k in a if not any(k in l for _,l in GR)]
    return '; '.join(r_) or 'Không đủ cả chữ Latin cơ bản'
for s in SN:
    L=[n for n in names if st[n]==s]; w(f'### {SN[s]} ({len(L)} font)\n\n| Font | Nơi đặt | Layer | Ngôn ngữ hỗ trợ đủ |\n|---|---|---|---|')
    for n in L: w(f'| `{n}` | {PK[F[n][0]]} | {use[n]} | {sup(n)} |')
    w('')
w('---\n\n## 5. Font có ký tự giả\n')
w('Các font này khai báo có ký tự nhưng vẽ ra ô trống, logo hoặc hình khác (ví dụ `American Captain.otf` vẽ hình mặt thay cho chữ thường có dấu). Các ký tự đó đã được tính là **không hỗ trợ**. Tool dịch phải kiểm tra theo hình vẽ, không chỉ theo bảng ký tự của font.\n')
w('| Font | Số ký tự giả | Ví dụ |\n|---|---|---|')
for n in sorted(BAD,key=lambda n:-use[n]): w(f'| `{n}` | {len(BAD[n])} | {" ".join(chr(c) for c in BAD[n][:10])} |')
w('')
open('TEMPLATE_LANGUAGE_FONTS.md','w',encoding='utf-8').write('\n'.join(o))
