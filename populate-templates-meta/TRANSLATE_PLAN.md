# Kế hoạch: Tool dịch chữ trong template

Ngày lập: 25/12/2026. Trạng thái: **T1–T3 xong; T4–T7 đã code; chưa chạy 20 template mẫu, chưa đẩy lên debug**.

Tài liệu này là kế hoạch triển khai trong repo `support-tool`. Thiết kế gốc nằm ở repo PosterMaker: `TEMPLATE_LANGUAGE_TOOL_PLAN.md`, `TEMPLATE_LANGUAGE_PLAN.md` (K1, K2, K3), `TEMPLATE_LANGUAGE_FONTS.md`.

## 1. Tool làm gì

- **Đầu vào:** zip template trên Firebase Storage (JSON và ảnh preview), danh sách lấy từ `poster-maker/debug-template-tree`.
- **Đầu ra:** `poster-maker/debug-template-translations/<ngôn ngữ>/<categoryKey>/<zipKey>/Text_N: { text, font? }`, cho 43 ngôn ngữ.
- Chỉ làm việc với Firebase debug. Không ghi production.

| Lệnh | Việc | Ghi Firebase? |
|---|---|---|
| `node translate.js list` | In chữ cần dịch và chữ giữ nguyên, xuất CSV | Không |
| `node translate.js generate` | Dịch bằng Gemini, máy kiểm tra, chọn font, lưu draft; chạy tiếp được khi hết quota | Không |
| `node translate.js report` | Tạo báo cáo HTML để soát | Không |
| `node translate.js publish` | Đẩy bản dịch lên debug, có `--dry-run` và phải gõ xác nhận | **Có** |

## 2. Các bước

Mỗi bước: nêu kế hoạch ngắn, chờ duyệt, code, chạy test, commit, dừng. Không push nếu chưa được yêu cầu.

| Bước | Làm gì | Xong khi | Cần từ người duyệt |
|---|---|---|---|
| T1 (xong) | Đọc zip, phân loại chữ, lệnh `list` | In được danh sách category New Year, xuất CSV | Soát danh sách |
| T2 (xong) | Tạo `font-support.json`, chọn font | Khớp với `TEMPLATE_LANGUAGE_FONTS.md` | Báo nếu có font mới |
| T3 (xong) | Bảng 43 ngôn ngữ, tên mẫu, quy tắc ngày giờ, bảng thuật ngữ | Có bản nháp | BA duyệt trước khi sang T4 |
| T4 (đã code) | Gọi Gemini, máy kiểm tra, AI kiểm tra chéo, lưu draft | Dịch được 5 template ra 43 ngôn ngữ | Duyệt 5 template mẫu |
| T5 (đã code) | Báo cáo HTML có ảnh gốc, bản dịch, câu dịch ngược, font, cờ lỗi | Mở được trên trình duyệt | Soát bản dịch |
| T6 (đã code) | Thêm mục vào menu, publish debug | 5 template có dữ liệu trên Firebase debug | Đồng ý publish, mở quyền đọc trong Rules |
| T7 (đã code, chưa chạy) | Chạy 20 template khó, đo hiệu quả của kiểm tra chéo | Có số liệu chất lượng và quota | Chọn model, quyết định chạy toàn bộ |

Sau T7 thì dừng, chờ Editor trên app thử xong mới dịch toàn bộ.

### Mỗi lần chạy, template nào được dịch (T4)

So `debug-template-tree` với `debug-template-translations` và bản nháp trên máy. Có thể giới hạn theo category.

| Tình trạng template | Xử lý |
|---|---|
| Chưa có bản dịch | Dịch đủ 43 ngôn ngữ |
| Thiếu vài ngôn ngữ hoặc layer | Chỉ dịch phần thiếu |
| Đã đủ trên Firebase hoặc trong bản nháp | Bỏ qua |
| Lần trước bị lỗi | Bỏ qua, chỉ chạy lại khi được yêu cầu |
| Không có chữ cần dịch | Bỏ qua, ghi lý do |
| Chữ gốc đã đổi so với lần dịch trước | Báo cho người chạy, không tự dịch lại |

- Để biết chữ gốc có đổi không, tool lưu mã băm của chữ gốc từng layer trong bản nháp, ở `output/translate/draft/`. Không ghi lên Firebase.
- Giới hạn: chỉ nhận ra thay đổi trên máy đã chạy lần trước.

## 3. Phân loại chữ (T1)

Xét từng layer theo thứ tự trong bảng: khớp một dòng "Giữ nguyên" thì dừng. Với chữ cần dịch, một layer có thể mang nhiều nhãn, ví dụ vừa có ngày giờ vừa có số điện thoại.

| Loại chữ | Ví dụ | Xử lý |
|---|---|---|
| Rỗng, chỉ có số hoặc ký hiệu | `70%`, `24.11.2026` | Giữ nguyên |
| Chỉ có web, email, số điện thoại | `www.yourweb.com` | Giữ nguyên |
| Lorem ipsum chiếm từ nửa số từ, kể cả lỗi gõ `LOPREM` | `DJ LOREM` | Giữ nguyên |
| Một từ bị xé thành nhiều layer | `S U` / `M M` / `E R`, `TROP` / `ICAL` | Giữ nguyên |
| Layer chỉ có một chữ Latin, thường là vạch trang trí | `I`, `x` | Giữ nguyên, gắn cờ |
| Chữ lẫn số điện thoại hoặc web | `CALL US: 609-791-3583` | Dịch, đánh dấu phần phải giữ |
| Ngày giờ có chữ | `8 PM`, `25 DEC` | Dịch, gắn nhãn ngày giờ |
| Cả từ trong một layer, chỉ giãn cách | `S A L E` | Dịch |
| Chữ xếp dọc, mỗi dòng một ký tự | `P/a/r/t/y`, `新/年/快/乐` | Dịch nếu AI xét là nội dung, gắn nhãn xếp dọc |
| Còn lại | `Grand Opening` | Dịch |

- Layer giữ nguyên thì không ghi vào bản dịch, app dùng chữ gốc.
- Từ bị xé thành các layer 1–2 chữ cái: máy tự nhận ra. Từ bị cắt thành đoạn dài hơn (`TROP` / `ICAL`): ghi vào danh sách cố định `lib/translate/data/split-words.json`.
- Danh sách in ra gồm cả chữ giữ nguyên kèm lý do, để phát hiện phân loại nhầm.

## 4. Dịch và kiểm tra (T3, T4)

- Mỗi template gửi 3 yêu cầu, mỗi yêu cầu một nhóm ngôn ngữ, kèm toàn bộ chữ và ảnh preview.
- Lỗi, còn chữ Latin hoặc còn từ tiếng Anh thì gửi lại riêng phần đó một lần; vẫn chưa được thì gắn cờ cho người soát.
- Tên mẫu và quy tắc ngày giờ lấy từ bảng cố định, AI không tự nghĩ.
- Giữ đúng số dòng và mọi chữ số, luôn dùng chữ số 0–9. Riêng giờ theo quy tắc từng ngôn ngữ trong bảng ngày giờ, nên `7:00 PM` có thể thành 19:00.

| Kiểm tra | Mức |
|---|---|
| Thiếu hoặc thừa layer, chữ rỗng | Chặn publish |
| Sai số dòng (trừ chữ xếp dọc) | Chặn publish |
| Mất hoặc đổi chữ số (so đủ các cụm số, không so vị trí) | Chặn publish |
| Sai hệ chữ | Chặn publish |
| Font không có trong app | Chặn publish |
| Còn chữ Latin trong bản dịch của ngôn ngữ dùng hệ chữ khác (trừ web, email, Lorem ipsum, từ được phép trong bảng) | Cảnh báo |
| Còn từ tiếng Anh như `Street`, `your` trong bản dịch dùng chữ Latin | Cảnh báo |
| Giống hệt bản gốc | Cảnh báo |
| Quá dài | Cảnh báo |
| AI kiểm tra chéo nghi lệch nghĩa | Cảnh báo |
| Template tôn giáo, tang lễ, chính trị | Cảnh báo, người đọc hết |

### Cho AI đủ ngữ cảnh (T4)

Mỗi yêu cầu gửi kèm:

- Ảnh preview của poster và tên category.
- Toàn bộ chữ trên poster theo tên layer, kể cả layer giữ nguyên (đánh dấu là không dịch), để AI hiểu cả câu khi một câu nằm ở nhiều layer.
- Nhãn của từng layer: ngày giờ, phần phải giữ nguyên (số điện thoại, web, email), số dòng.
- Các cụm trong bảng thuật ngữ, tên mẫu và quy tắc ngày giờ của những ngôn ngữ đang dịch.

### Quy tắc trong prompt (T4)

- Dịch theo nghĩa và văn phong poster của người bản ngữ, không dịch từng chữ.
- Ngắn gọn, cố gắng không dài hơn bản gốc nhiều.
- Các layer trên cùng poster phải khớp nhau về nghĩa, cách xưng hô và cách dùng từ.
- Giữ đúng số dòng, mọi chữ số và các phần đã đánh dấu phải giữ.
- Tên mẫu, ngày giờ lấy từ bảng cố định, không tự nghĩ.
- Không thêm hoặc bớt thông tin, không giải thích.
- Trả về đủ và đúng các layer được yêu cầu, theo định dạng JSON cố định.

Prompt có số phiên bản và được lưu trong draft, để biết bản dịch nào tạo từ prompt nào.

### Bảng thuật ngữ (T3)

- Khoảng 50–100 cụm hay gặp nhất trong template, ví dụ `SALE`, `SHOP NOW`, `GRAND OPENING`, `SAVE THE DATE`, dịch sẵn cho 43 ngôn ngữ và soát một lần.
- Chọn cụm theo số lần xuất hiện thật trong template.
- Prompt gửi kèm các cụm có trong template đang dịch, để bản dịch đúng và nhất quán.
- Cụm có nhiều nghĩa (`FREE`: miễn phí hoặc tự do) phải ghi rõ nghĩa áp dụng; trên poster mang nghĩa khác thì AI dịch theo ngữ cảnh.

### Từ đặc thù giữ nguyên (T3)

| Nhóm | Ví dụ | Cách xử lý |
|---|---|---|
| A. Chữ viết tắt, tên thương hiệu | `DJ`, `VIP`, `BBQ`, `YouTube` | Ngôn ngữ chữ Latin giữ nguyên. Ngôn ngữ dùng hệ chữ khác viết theo bảng nhóm A (Ả Rập: `دي جي`), trừ khi quen dùng chữ Latin (Nhật: `DJ`) |
| B. Tên riêng ngày lễ, thể loại nhạc, từ mượn quen dùng | `Halloween`, `Jazz`, `Logo` | Tiếng Việt giữ nguyên. Ngôn ngữ khác giữ nguyên, trừ khi đã có tên quen dùng (tiếng Thổ: `Cadılar Bayramı`) hoặc dùng hệ chữ khác (tiếng Nga: `Хэллоуин`) |

- Nhóm A và B có bảng cách viết cố định cho từng ngôn ngữ, AI phải dùng đúng, không tự chọn. Máy cảnh báo khi bản dịch dùng khác bảng.
- `VALENTINE'S DAY` không thuộc danh sách này, vẫn dịch theo bảng thuật ngữ.
- Danh sách để chung file với bảng thuật ngữ, gửi kèm prompt.
- Máy kiểm tra không báo "sai hệ chữ" hay "giống hệt bản gốc" với các từ trong danh sách này.

### Bảng tên mẫu (T3)

Mỗi ngôn ngữ có 4 tên nam, 4 tên nữ, 3 họ (họ nam và họ nữ riêng cho ngôn ngữ chia theo giới tính) và thứ tự họ tên.

| Trường hợp | Ví dụ | Cách xử lý |
|---|---|---|
| Tên đầy đủ, chỉ có tên, cặp đôi | `Anna Collins`, `Diana`, `William & Kate` | Thay bằng tên trong bảng, giữ giới tính và thứ tự |
| Tên trong câu hoặc kèm chức danh | `Emily is Turning 6`, `Mr. Jack` | Thay tên rồi dịch cả câu |
| DJ, MC kèm tên người | `DJ JOHN` | `DJ`, `MC` viết theo bảng nhóm A, tên lấy trong bảng |
| DJ, MC kèm từ có nghĩa | `DJ PUMPKIN` | Dịch nghĩa nếu hợp chủ đề, không thì dùng tên trong bảng |
| Tên tài khoản mạng xã hội | `IG. Jonathan's` | Tên mạng theo bảng nhóm A, tên người lấy trong bảng; tài khoản có @ giữ nguyên |
| Địa chỉ web, email | `www.yourweb.com` | Giữ nguyên địa chỉ, dịch chữ đi kèm |
| Địa chỉ đường phố | `45 Sunset Street, Brooklyn, NY` | Giữ nguyên ở mọi ngôn ngữ, chỉ dịch nhãn đi kèm. AI chỉ ra phần địa chỉ khi đọc hiểu poster, code chặn publish nếu bị đổi |
| Tên khách sạn, nhà thờ, công ty (không nằm trong địa chỉ) | `ST MICHEAL CHURCH` | Dịch từ chung, tên riêng viết theo hệ chữ của ngôn ngữ, giữ số |
| Người nổi tiếng, nhân vật lịch sử, tôn giáo | `George Washington` | Không thay, dùng cách gọi quen thuộc |

Tên chọn theo hướng đẹp, hiện đại, có nét riêng của từng nước, tránh ghép trùng người nổi tiếng. Họ của nữ lệch một bậc so với nam để hai người trên cùng poster không trùng họ.

Trong một template, mỗi người dùng một tên khác nhau, và cùng một người luôn dùng cùng một tên.

### Chữ xếp dọc (T4)

- AI dịch thành từ bình thường, code tự xếp dọc. Prompt cho biết số ký tự của chữ gốc và yêu cầu chọn từ ngắn nhất còn đúng nghĩa.
- Tách theo cụm ký tự (`Intl.Segmenter`, `granularity: 'grapheme'`), nên Hindi, Marathi, Bengali, Tamil, Telugu, Thái không bị rời dấu.
- Ả Rập, Ba Tư viết ngang một dòng vì chữ phải nối liền; luôn gắn cờ để người soát xem.
- Không bắt buộc đúng số dòng gốc. Vượt 1,5 lần số dòng gốc thì cảnh báo "quá dài" (app thu nhỏ tối đa còn 65%), không chặn publish.

### Đọc hiểu poster và dịch theo cụm

- Lý do: "The / WEDDING / Celebration" từng ra "Lễ / THÀNH HÔN / Hạnh phúc", vì AI dịch từng layer rồi tự thêm từ để lấp chỗ.
- Trước khi dịch, AI đọc poster một lần cho cả 43 ngôn ngữ: poster dành cho dịp gì, giọng điệu, layer nào đọc liền thành một cụm, chữ nhiều nghĩa mang nghĩa nào. Làm chung yêu cầu với bước xét chữ trang trí.
- Dịch cả cụm trước rồi mới chia vào các layer. Ghép lại phải đúng ngữ pháp, đủ ý, không thêm ý.
- Không chèn danh từ mới như "ngày", "buổi lễ" và không tách một ý thành hai bằng chữ "và" để lấp chỗ. AI kiểm tra so từng ý với bản gốc.
- Câu dài, lời chúc, khẩu hiệu: viết như người bản ngữ, không bám cấu trúc câu tiếng Anh.
- Câu từ 7 từ trở lên: AI viết bản nháp đủ ý trước, rồi sửa lại cho tự nhiên và mới chia dòng. Chỉ lưu bản cuối.
- Từ chính của cụm nên nằm ở layer to nhất nếu câu vẫn tự nhiên, ví dụ "Tiệc / CƯỚI / Chúng mình".
- AI kiểm tra không báo lỗi khi dùng "của chúng tôi", "của họ" thay cho "The", hoặc khi chữ được chia khác giữa các layer.
- Kiểm tra chéo ghép các layer lại và xét cả cụm. Cụm bị nghi sai được dịch lại khi chạy `--retry-failed`.
- Từ nhiều nghĩa trong bảng thuật ngữ có nhiều cách dịch theo ngữ cảnh. Hiện có CELEBRATION: buổi lễ, tiệc mừng, lễ hội, ăn mừng thành tựu.
- Báo cáo hiện dòng "Đọc liền" và cách AI hiểu poster.

### Chữ trang trí

- Trước khi dịch, AI xem ảnh và xét mọi chữ của mọi template là nội dung hay trang trí. Quyết định một lần, dùng chung cho 43 ngôn ngữ.
- Câu hỏi để xét: bỏ chữ này đi thì người xem có mất thông tin hay thông điệp gì không. Không chắc thì coi là nội dung.
- AI được biết cỡ chữ so với chữ lớn nhất, vị trí, góc xoay và độ mờ, lấy từ template. Xếp dọc hay nhỏ không đủ để coi là trang trí.
- Code luôn coi là nội dung: chữ có số, ngày giờ, liên hệ; câu dài hơn 8 từ; chữ lớn nhất; chữ duy nhất của poster. Bản sao của một chữ được dịch cũng được dịch.
- Chữ trang trí giữ nguyên chữ và font gốc, không ghi lên Firebase.
- Người soát đổi lại được trong báo cáo, lựa chọn của người luôn thắng AI.
- Chưa xét xong thì chưa dịch và chưa đẩy template đó.

### AI kiểm tra chéo (T4)

- Một model khác với model đã dịch đọc bản dịch, dịch ngược sang tiếng Anh và đánh giá có lệch nghĩa so với bản gốc không.
- Câu bị nghi ngờ thì gắn cảnh báo cho người soát, không tự sửa và không chặn publish.
- Lưu câu dịch ngược trong draft và hiện trong báo cáo. Không ghi lên Firebase.
- Đây là lớp hỗ trợ, vẫn có thể sót lỗi hoặc báo nhầm. T7 đo hiệu quả trước khi quyết định dùng cho toàn bộ template.

### Bảng ngày giờ (T3)

Nguồn: `lib/translate/data/datetime.json`. Trạng thái: đã duyệt 28/12/2026.

- Tên tháng, tên thứ và mẫu ngày lấy từ chuẩn CLDR có sẵn trong Node, lưu cố định vào file. Cách ghi giờ và nhãn (Ngày, Thời gian, Địa điểm...) do AI soạn.
- Ngôn ngữ kiểu 12 tiếng (es, vi, ar, fa, hi, bn, mr, ta, te, ko, zh-Hans, ms): AM/PM đổi thành buổi trong ngày, giữ số, `8 PM` → `8 giờ tối`.
- Ngôn ngữ kiểu 24 tiếng (29 ngôn ngữ, gồm các tiếng châu Âu, pt-BR, tr, he, ka, ja, id, mn, th): `8 PM` → `20 Uhr`, `20 h`, `20:00`, theo mẫu `time24` của từng ngôn ngữ.
- Amharic và Swahili đếm lệch 6 tiếng: `8 PM` → `ከምሽቱ 2 ሰዓት`, `saa 2 usiku`.
- Code tính số giờ mới theo trường `clock` trong datetime.json, AI không tự tính.
- Kiểm tra chữ số ở T4: với giờ, so với số do code tính theo từng ngôn ngữ, không so với số gốc.
- Ngày chỉ có số giữ nguyên, không đảo ngày và tháng. Năm luôn là năm dương lịch.
- Tiếng Việt, Nhật, Hàn, Trung, Mông Cổ viết tháng bằng số, nên bản dịch có thêm số tháng. Khi kiểm tra chữ số ở T4: chỉ cho phép thêm đúng số của tháng có trong bản gốc.
- Layer chỉ có `ST`, `ND`, `RD`, `TH` giữ nguyên và gắn cờ.
- `AM`, `PM` nằm riêng một layer: dịch thành buổi trong ngày theo số giờ ở layer gần đó, số giờ giữ nguyên (`10:00` / `PM` → tiếng Đức `10:00` / `abends`). Amharic và Swahili giữ `AM`, `PM`, vì đếm giờ lệch 6 tiếng.

## 5. Chọn font (T2)

1. Font gốc vẽ đủ chữ: không ghi `font`.
2. Thiếu chữ: ghi font tương đương cùng kiểu, ưu tiên font trong `asset_resource`.
3. Không có font phù hợp: ghi `default`.
4. Trong một template, các layer cùng font gốc dùng chung một font thay thế.

Kiểm tra theo hình vẽ, không chỉ theo bảng ký tự, vì 25 font có ký tự giả. Font mới ngày 25/12/2026 (10 font, đã đo): ar, fa, hi, mr, bn, th có kiểu đậm hẹp và đơn giản đậm, các kiểu khác vẫn ghi `default`. 6 ngôn ngữ iw, ta, te, am, ka, zh gần như chưa có font, nên phần lớn sẽ ghi `default`.

5. Thứ tự ưu tiên khi có nhiều font cùng kiểu: font chung, gói của chính ngôn ngữ đó, gói khác; trong mỗi nhóm lấy font được template dùng nhiều nhất.
6. Font thay thế phải vẽ đủ chữ của mọi layer dùng chung font gốc, không thì ghi `default`.
7. Bỏ qua emoji và ký hiệu mà chữ gốc đã có. Font lạ, không có trong bảng: ghi `default` và báo lại.
8. `he` coi như chưa có font, vì font duy nhất nằm trong gói Nhật.

Bảng: `lib/translate/data/font-support.json`. Code: `lib/translate/fonts.js`. Script đo font đã chuyển vào `scripts/font-scan/`; cách cập nhật khi có font mới ghi ở `TECHNICAL.md`.

Lưu ý cho T4: không đổi chữ Georgian sang chữ hoa, vì máy sẽ tạo ra bộ chữ hoa riêng (Mtavruli) mà nhiều font không có.

### Thử trên 20 template khó (T7)

- Tool chọn mẫu theo 8 kiểu khó, tối đa 2 template mỗi category. Danh sách ở `output/translate/sample.json`.
- Mỗi bản thử giữ một model và một thư mục riêng, không lẫn với bản nháp chính và không đẩy lên Firebase được.
- Các bản thử được so trên phần template và ngôn ngữ chung.
- Tỉ lệ người sửa chỉ tính ở ngôn ngữ đã đánh dấu "Đã soát xong".
- Mức đạt: chữ bị chặn dưới 1%, chữ phải sửa dưới 5% mỗi ngôn ngữ, AI kiểm tra bắt được từ 50% lỗi người đã sửa.

### Đẩy lên Firebase debug (T6)

- Ghi vào Realtime Database, chỉ dưới `poster-maker/debug-template-translations/<ngôn ngữ>/<category>/<zip>`. Không có lệnh production.
- Lệnh ghi đi qua tham chiếu tới chính nhánh này với đường dẫn tương đối, nên không với tới nhánh khác. Sai một đường dẫn hoặc một giá trị thì không ghi gì.
- Bản dịch đã có được giữ nguyên, trừ khi thêm `--replace`. Dữ liệu cũ được lưu về máy trước khi ghi.
- Ngôn ngữ thiếu layer hoặc còn lỗi chặn thì không đẩy; chữ gốc đã đổi thì không đẩy cả template.
- Firebase đổi sau lúc xem trước thì dừng. Ghi xong đọc lại để đối chiếu.
- Tài khoản dịch vụ bỏ qua Rules, nên các lớp trên do code giữ.

### Sửa bản dịch trong báo cáo (T5)

- Người soát sửa trong báo cáo, bấm "Tải bản sửa", rồi nhập file bằng `node translate.js import <file>`.
- Bản sửa qua cùng quy tắc máy kiểm tra. Lỗi thuộc loại chặn publish thì không nhận, giữ chữ cũ và báo lý do.
- Bản nháp đã đổi sau khi tạo báo cáo thì không nhận bản sửa của chữ đó, để không ghi đè nhầm.
- Chữ người đã sửa không bị dịch lại hay gửi AI kiểm tra. `--redo` bỏ qua template đó, trừ khi thêm `--discard-edits`.

### Đổi font trong báo cáo (T5)

Mọi layer bị đổi font phải hiện trong báo cáo để người soát xem:

- Font gốc và font thay thế, kèm chữ vẽ thử bằng cả hai font đặt cạnh nhau.
- Lý do: các chữ font gốc không vẽ được, hoặc font lạ không có trong bảng.
- Phân biệt ba mức: font cùng kiểu, font nằm trong gói phải tải thêm, và font mặc định của Android (`default`, cần xem kỹ nhất).
- Lọc được các template có đổi font; đầu báo cáo có số layer bị đổi theo từng ngôn ngữ.

Dữ liệu lấy từ `changes` do `assignFonts` trả về, lưu trong bản nháp, không ghi lên Firebase.

## 6. Cấu trúc code

| Phần | Cách làm |
|---|---|
| `translate.js` | File chạy riêng, không đi qua `populate.js` |
| `lib/translate/` | Code mới: kết nối Firebase, đọc template, phân loại, ngôn ngữ, chọn font, prompt, máy kiểm tra, báo cáo |
| Dữ liệu cố định | Bảng font, tên mẫu, ngày giờ, bảng thuật ngữ, danh sách từ bị xé; đưa vào Git |
| Dùng lại | `gemini.js`, `tree.js`, `keys.js`, `draft.js`, `progress.js`, `publish.js` |
| `output/translate/` | Draft, CSV, báo cáo; tách khỏi draft của Search |
| `test/translate-*.test.js` | Test mới, chạy bằng `node --test` |

Tool Search không đổi hành vi. File chung duy nhất dự kiến sửa là `lib/menu.js`, để thêm mục mới ở T6. 25 ngôn ngữ mới để trong danh sách riêng, không thêm vào `lib/locales.js`.

Mã ngôn ngữ trên Firebase: `in` → `id`, `pt` → `pt-BR`, `zh` → `zh-Hans`, `iw` → `he`, còn lại giữ nguyên.

## 7. Số liệu khảo sát

Đo ngày 25/12/2026 trên 1.040 template có sẵn trong `asset_template`, chưa đối chiếu với Firebase debug.

| Số liệu | Giá trị |
|---|---|
| Layer chữ | 6.288 |
| Layer có nhiều dòng | 1.002 |
| Layer có khoảng trắng hoặc xuống dòng thừa ở đầu hay cuối | 718 |
| Layer lẫn chữ với số điện thoại hoặc web | khoảng 60 |
| Template có chữ giãn cách hoặc layer chỉ có chữ cái rời | khoảng 50 |
| Template gốc tiếng Hàn, Việt, Trung | khoảng 15, 10, 5 |

Quota ước tính, chưa tính gửi lại. Kiểm tra chéo tạm tính 1–3 yêu cầu mỗi template, T7 đo lại:

| Số template | Dịch | Kiểm tra chéo | Tổng |
|---|---|---|---|
| 5 | 15 | 5–15 | 20–30 |
| 20 | 60 | 20–60 | 80–120 |
| 1.215 | khoảng 3.650 | khoảng 1.200–3.650 | khoảng 4.850–7.300 |

## 8. Quyết định đã chốt

| Ngày | Quyết định |
|---|---|
| 25/12/2026 | Không quan tâm ngôn ngữ gốc của template. Template tiếng Hàn, Việt, Trung xử lý như mọi template khác, ghi đủ 43 ngôn ngữ |
| 25/12/2026 | Từ bị xé thành nhiều layer thì không dịch |
| 25/12/2026 | Thêm bảng thuật ngữ cố định cho 43 ngôn ngữ (T3) |
| 25/12/2026 | Thêm bước AI kiểm tra chéo bằng dịch ngược (T4), đo hiệu quả ở T7 |
| 25/12/2026 | Từ đặc thù (viết tắt, thương hiệu, tên ngày lễ...) để nguyên, không dịch, theo danh sách cố định |
| 25/12/2026 | Duyệt bảng thuật ngữ, từ giữ nguyên và nhóm B (bản v3) |
| 25/12/2026 | Bản dịch không để lẫn tiếng Anh: tên DJ, tên đường, khách sạn, công ty, tên mạng xã hội đều đổi theo ngôn ngữ và hệ chữ |
| 25/12/2026 | Web, email và Lorem ipsum giữ nguyên ở mọi ngôn ngữ, kể cả ngôn ngữ không dùng chữ Latin |
| 25/12/2026 | Duyệt bảng tên mẫu (bản v3, tên đẹp và hiện đại) |
| 25/12/2026 | Bản dịch phải tự nhiên và hợp lý với người bản xứ, không ép giữ số giờ; người dùng tự chỉnh sửa được |
| 25/12/2026 | Đổi giờ sang 24 tiếng cho ngôn ngữ quen dùng kiểu này; thay quy định cũ "7:00 PM không đổi thành 19:00" |
| 25/12/2026 | Đo lại font sau khi app thêm 10 font (212 font); vi đã đủ cả 8 kiểu |
| 28/12/2026 | Mỗi lần chạy chỉ dịch template hoặc phần còn thiếu trên debug; chữ gốc bị sửa thì báo, không tự dịch lại |
| 28/12/2026 | Gửi ảnh preview kèm chữ để AI hiểu ngữ cảnh; khi dịch mẫu có thể so với cách không gửi ảnh |
| 28/12/2026 | Làm T2 trước T1: tạo `font-support.json` và phần chọn font |
| 28/12/2026 | Duyệt bảng ngày giờ v3 và nhóm A; ba bảng cố định đưa vào `lib/translate/data/` |
| 28/12/2026 | Chữ xếp dọc được đổi số dòng, tách theo cụm ký tự; Ả Rập và Ba Tư viết ngang |
| 28/12/2026 | `AM`, `PM` đứng riêng layer thì dịch thành buổi, trừ Amharic và Swahili |
| 28/12/2026 | Giữ nguyên địa chỉ đường phố ở mọi ngôn ngữ, thay cho quy tắc dịch tên đường trước đây |
| 28/12/2026 | Hết lượt thì tự chuyển sang model kế tiếp trong danh sách của tool Search, kể cả khi template đang dịch dở; mỗi ngôn ngữ của một template chỉ một model dịch |
| 28/12/2026 | AI đọc hiểu poster trước, dịch và kiểm tra theo cả cụm khi một câu bị tách nhiều layer |
| 28/12/2026 | AI tự xác định chữ trang trí để không dịch, áp dụng cho mọi chữ của mọi template |
| 28/12/2026 | Báo cáo phải hiện mọi layer bị đổi font để người soát xem |

## 9. Rủi ro

| Rủi ro | Cách xử lý |
|---|---|
| Phân loại nhầm, bỏ sót chữ cần dịch | Soát danh sách chữ giữ nguyên ở T1 |
| AI dịch sai nghĩa mà máy không phát hiện | Bảng thuật ngữ, AI kiểm tra chéo, người soát mẫu; template nhạy cảm đọc hết |
| Poster có từ bị xé sẽ lẫn hai ngôn ngữ | Chấp nhận; `list` cho biết số template bị ảnh hưởng |
| Hết quota Gemini | Lưu draft, chạy tiếp ngày hôm sau |
| App chưa đọc được nhánh mới | Thêm quyền đọc `debug-template-translations` trong Rules trước khi thử |
