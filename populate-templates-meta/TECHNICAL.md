# Chi tiết kỹ thuật

Tài liệu cho dev và Reviewer. Chỉ cần chạy tool thì đọc [README.md](README.md) là đủ.

## Quy trình bằng dòng lệnh

Làm đúng thứ tự. Mỗi lệnh chạy trong PowerShell tại thư mục tool. Dùng `menu.bat` thì không cần nhớ các lệnh này.

### Người chuyển đổi (debug)

1. **Sinh draft**

   ```powershell
   node populate.js generate --target debug
   ```

   Thử trước một category: thêm `--collection Wedding`. Draft lưu ở `output/debug/draft.json`. Nếu draft đã tồn tại, tool từ chối ghi đè (xem "Chạy tiếp").
2. **Xem báo cáo**

   ```powershell
   $env:PREVIEW_ROOT = 'C:\Projects\PosterMaker\templates_thumbnail_pack\src\main\assets\templates'
   node populate.js report --target debug
   ```

   Mở `output/debug/report/report.html` (ảnh và các thẻ bị cờ) và `output/debug/report/report.csv` (Excel). Xem mục "Đọc báo cáo". Sửa trực tiếp `output/debug/draft.json` nếu cần (giữ nguyên `collectionKey`, `zip`, `encodedZip`).
3. **Publish lên debug**

   ```powershell
   node populate.js publish --target debug --dry-run        # xem trước, không ghi
   node populate.js publish --target debug --interactive    # gõ PUBLISH DEBUG để xác nhận
   ```
4. **Kiểm tra**

   ```powershell
   node populate.js check --target debug
   ```

   Chỉ đọc. Liệt kê metadata mồ côi (không còn khớp cây), template chưa có metadata và độ phủ bản dịch. Sau đó thử trên app bản debug.
5. Báo Reviewer.

### Reviewer (production)

```powershell
$env:ALLOW_PRODUCTION = 'true'
node populate.js publish --target production --from debug --dry-run
node populate.js publish --target production --from debug --interactive   # gõ PUBLISH PRODUCTION
Remove-Item Env:ALLOW_PRODUCTION
node populate.js check --target production
```

- Ghi lên production bị chặn nếu không có `ALLOW_PRODUCTION=true` (`--dry-run` không cần).
- Record nào có category hoặc zip không còn trong `template-tree` production bị **bỏ qua** và liệt kê rõ.
- Không đụng `template-version`. Quy trình đẩy template vẫn theo `tools/template_pipeline/README.md`.
- Sau khi publish production xong, draft tự chuyển vào `output/debug/archive/draft.published-<giờ>.json`.

## Tool biết template nào đã làm bằng cách nào

Mỗi lần `generate`, tool so cây template với metadata đang có trên Firebase của cùng target, theo category và tên zip:

| Trên Firebase | Tool làm gì |
|---|---|
| Chưa có thẻ gốc trong `base/` | Sinh mới toàn bộ |
| Có thẻ gốc, thiếu vài ngôn ngữ trong `translations/<lang>/` | Chỉ dịch phần còn thiếu |
| Có đủ | Bỏ qua, không gọi Gemini |

Với `--resume`, template đã có trong draft cũng được bỏ qua. Tool chỉ kiểm tra **có hay chưa**, không phát hiện template đổi nội dung mà giữ tên zip, cũng không đánh giá bản dịch cũ đúng hay sai.

`generate --target production` so với node production; nếu node đó chưa có dữ liệu thì toàn bộ template sẽ bị sinh lại, dù debug đã có.

## Hết quota ngày, chạy tiếp

Gói miễn phí có giới hạn yêu cầu **theo ngày**. Khi hết:

1. Nếu có `GEMINI_FALLBACK_MODELS`, tool tự chuyển sang model kế tiếp và in `[model] switched A -> B (daily-quota)`. Thẻ do model dự phòng sinh ra được thấy trong `report` (phân bố theo model, cảnh báo category trộn model).
2. Hết quota của **mọi** model trong chuỗi, tool **dừng êm**: lưu draft (chưa hoàn thành), in số bản ghi đã lưu và số template còn lại, thoát với mã **2**. Không template nào bị đánh dấu lỗi.
3. Hạn mức ngày của Gemini làm mới lúc **nửa đêm giờ Pacific**, khoảng **14h** (mùa hè Mỹ) hoặc **15h** (mùa đông Mỹ) giờ Việt Nam. Xem số liệu thật trong AI Studio.
4. Chạy tiếp:

   ```powershell
   node populate.js generate --target debug --resume
   ```

   (hoặc `menu.bat`, chọn 1 rồi chọn 2). Tool bỏ qua mọi template đã có trong draft, chỉ làm phần còn lại. Mỗi lần chạy tiếp bắt đầu lại từ model chính.
5. **Không dùng `--regenerate`** khi draft còn dở: nó bỏ draft hiện tại (chuyển vào `output/debug/archive/draft.replaced-<giờ>.json`) và làm lại từ đầu, tốn lại quota.

## Chạy tiếp và làm lại

| Tình huống | Lệnh |
|---|---|
| Draft dở (hết quota, tắt máy, Ctrl+C) | `generate --target debug --resume` |
| Có template lỗi, muốn thử lại | `generate --target debug --retry-failed` |
| Đổi model chính, danh sách ngôn ngữ, phiên bản schema hoặc prompt giữa chừng | Tool cảnh báo và hỏi; chạy không có terminal thì thêm `--accept-config-change` |
| Hết quota và muốn chạy tiếp ngay bằng khoá của project khác | Sửa `GEMINI_API_KEY` trong `.env` (được ưu tiên hơn biến cùng tên trong Windows; khoá cùng project vẫn chung quota), rồi `generate --target debug --resume`. Khoá không nằm trong draft nên không bị coi là đổi cấu hình; phần đã xong được giữ nguyên. Chỉ dùng khoá của project mà bạn được phép dùng |
| Draft cũ đã publish xong, làm đợt template mới (template đã có thẻ trên Firebase vẫn được bỏ qua); hoặc bỏ draft đang dở | `generate --target debug --regenerate` (draft cũ được giữ ở `output/debug/archive/draft.replaced-<giờ>.json`) |
| Sinh lại ngay cả template đã có thẻ trên Firebase | thêm `--force`, nên kèm `--collection <tên>` vì nó làm lại mọi template trong phạm vi chạy |
| Thiếu một số bản dịch (hết quota giữa chừng) | publish phần đã có, rồi chạy `generate` lần nữa: template đã có thẻ chỉ được dịch phần còn thiếu |
| Thêm ngôn ngữ mới sau này | thêm vào `LANGUAGES`, chạy `generate`: chỉ dịch thêm bản còn thiếu |

Ctrl+C trong lúc `generate` chạy sẽ lưu draft rồi thoát (mã 130). Draft chỉ publish được khi **hoàn thành** và không có template lỗi (trừ khi dùng `--allow-partial`).

Mã thoát: `0` xong, `1` còn lỗi hoặc có vấn đề cấu trúc, `2` dừng vì hết quota ngày, `130` bị ngắt.

## Đọc báo cáo

`report` in **ERROR** (chặn publish) và **WARNING** (nên xem). Các cờ trên từng thẻ (cột `flags` trong CSV, chữ đỏ trong HTML):

| Cờ | Ý nghĩa |
|---|---|
| `no-tags`, `few-tags` | Không có tags hoặc ít hơn 4 |
| `no-styles` | Model không gán style hợp lệ |
| `no-search-content` | Không có cụm chữ nào để tìm |
| `invalid-search-ids`, `display-fallback` | Model chọn dòng chữ sai số thứ tự hoặc đổi chữ nên tool dùng luật viết hoa dự phòng |
| `duplicate-name` | Tên vẫn trùng với template khác trong cùng category sau bước đổi tên tự động |
| `missing-translations:<lang>` | Thiếu bản dịch |
| `wrong-script:<lang>` | Bản dịch không chứa chữ của ngôn ngữ đó (có thể chưa được dịch) |
| `same-as-english:<lang>` | Bản dịch chữ Latin giống hệt tên tiếng Anh |

Cảnh báo tổng thể (ngưỡng ở `THRESHOLDS` trong `lib/report.js`): một style chiếm hơn 60% template, `white` là màu đầu tiên của hơn 60%, hơn 30% không có `searchContent`, hơn 25% phải dịch bù, category trộn nhiều model, template lỗi, draft chưa xong.

Màu và style là thứ phải **nhìn** mới đánh giá được: mở HTML, xem ô màu dưới mỗi poster có khớp ảnh không. Chưa có người đọc được tiếng Nhật, Hàn, Trung thì nhờ đồng nghiệp xem mẫu trước khi publish.

## Xử lý sự cố

| Thông báo | Cách xử lý |
|---|---|
| `Missing env: GEMINI_MODEL` | Điền `GEMINI_MODEL` trong `.env` (lấy tên từ AI Studio) |
| `Gemini model check failed` | Tên model sai hoặc key không có quyền; đọc dòng liệt kê model lỗi |
| `Draft already exists` / `is unfinished` | Dùng `--resume`, `--retry-failed` hoặc `--regenerate` như gợi ý trong thông báo |
| `category key collision` / `Duplicate category` | Hai title cho cùng một khoá Firebase: đổi tên một category trong `template-tree` |
| `A category in the template tree has no title` | Sửa phần tử category thiếu `title` trong cây |
| `cannot determine orientation` | Template thiếu `info.widthWeigth/heightWeigth` và `posterAtDesignInfo` |
| `Draft is not valid (...)` | Đọc danh sách vấn đề, sửa trong draft hoặc sinh lại template đó |
| `Publishing to PRODUCTION is blocked` | Reviewer đặt `ALLOW_PRODUCTION=true` cho lần chạy |
| Publish xong nhưng app báo `Permission denied` | Thêm quyền đọc hai node `poster-maker/template-meta` và `poster-app/debug-template-meta` trong tab Rules của Realtime Database |

## Hạn mức và thời gian chạy

Hạn mức do project của khoá API quyết định và tính **theo từng model**: xem tại [AI Studio, rate limit](https://aistudio.google.com/rate-limit). Ví dụ đã ghi nhận ngày 2026-10-23 trên một project Free tier:

| Model | RPM | TPM | RPD |
|---|---|---|---|
| `gemini-3.8-flash` | 5 | 250K | 20 |
| `gemini-3.6-flash` | 5 | 250K | 20 |
| `gemini-3.5-flash-lite` | 15 | 250K | 500 |

Cách ước tính (thay bằng số của project bạn):

- Mỗi template cần ít nhất 1 yêu cầu, thêm 1 nếu phải dịch bù. Cây debug có 1.215 template nên cần khoảng 1.300 yêu cầu.
- Mỗi ngày cả chuỗi xử lý tối đa 20 + 20 + 500 = 540 yêu cầu, tức khoảng **3 ngày** (`--resume` mỗi ngày sau giờ quota làm mới). Nếu chỉ dùng hai model Flash thì chỉ 40 yêu cầu mỗi ngày, khoảng một tháng.
- `GEMINI_RPM` đặt không quá RPM nhỏ nhất trong chuỗi (ở ví dụ là 5, nên dùng 4). Tốc độ không phải nút thắt: 500 yêu cầu ở 4 RPM mất khoảng 2 giờ.
- TPM 250K mỗi phút rộng hơn nhiều so với một yêu cầu (một ảnh preview, vài trăm chữ, bản dịch 18 ngôn ngữ).

Thứ tự trong chuỗi quyết định ai nhận yêu cầu trước. Đặt model mạnh nhất lên đầu thì mỗi ngày 20 template đầu có chất lượng tốt nhất, phần còn lại rơi xuống model sau (ở ví dụ trên là Flash Lite xử lý phần lớn). Đặt model có RPD lớn lên đầu thì đa số template nhất quán với nhau. Cách nào cũng cùng số ngày. Chất lượng của từng model chỉ biết khi chạy pilot: `report` cho thấy phân bố theo model và cảnh báo category bị trộn model.

## Tool dịch chữ trong template: liệt kê chữ

```powershell
node translate.js list --collection "New Year"
```

Dùng `--all` để chạy mọi category (tải toàn bộ zip nên lâu và tốn băng thông). Lệnh chỉ đọc Firebase debug, không gọi Gemini. Màn hình in chữ sẽ dịch và chữ giữ nguyên theo từng lý do; file CSV nằm ở `output/translate/list/`.

- Quy tắc phân loại: `lib/translate/classify.js`.
- Từ bị cắt thành nhiều layer mà máy không tự nhận ra: thêm vào `lib/translate/data/split-words.json`.
- Bảng thuật ngữ, tên mẫu, ngày giờ đã duyệt: `lib/translate/data/{glossary,names,datetime}.json`.

Kế hoạch đầy đủ: [TRANSLATE_PLAN.md](TRANSLATE_PLAN.md).

## Tool dịch chữ trong template: dịch và xuất Excel

```powershell
node translate.js run --collection "New Year"
node translate.js export
```

`run` chỉ dịch phần còn thiếu và lưu bản nháp ở `output/translate/draft/<category>/<zip>.json`. Hết lượt Gemini thì chạy lại đúng lệnh cũ để làm tiếp. Hai lệnh này không ghi lên Firebase.

| Tuỳ chọn của `run` | Tác dụng |
|---|---|
| `--all` | Mọi category |
| `--template <zip>` | Chỉ template này, dùng được nhiều lần |
| `--limit <n>` | Tối đa n template còn phải làm |
| `--dry-run` | Xem kế hoạch, lưu nội dung sẽ gửi ở `output/translate/prompt/`, không gọi Gemini |
| `--retry-failed` | Gửi lại phần lỗi hoặc còn chữ chưa dịch |
| `--started` | Chỉ dịch nốt template đã có bản nháp mà còn thiếu (kể cả ngôn ngữ lần trước lỗi), không làm template mới, không dịch lại chữ bị chặn |
| `--redo` | Dịch lại từ đầu, thay bản nháp cũ |
| `--discard-edits` | Đi kèm `--redo`: bỏ cả chữ người đã sửa |
| `--decor-only` | Chỉ cho AI đọc hiểu poster (cụm từ, nghĩa, chữ trang trí), chưa dịch |

- Trước khi dịch, `TRANSLATE_REVIEW_MODEL` đọc hiểu poster (dịp, giọng điệu, cụm từ tách nhiều layer, nghĩa của chữ) và xét chữ nào là trang trí, 1 yêu cầu mỗi template có từ 2 chữ trở lên. Bản nháp cũ chưa có bước này thì `run` tự xét bổ sung, và `publish` chưa nhận.
- Bản dịch phải đủ số dòng của bản gốc, trừ khi có ít từ hơn số dòng và mỗi từ đã nằm trên một dòng ("2:00 / PM" thành "14:00"). Số viết cách từng chữ số ("1 2 3") được viết liền.
- Cụm từ bị AI kiểm tra nghi sai thì `--retry-failed` dịch lại cả cụm.
- Quy tắc: `lib/translate/brief.js`, `lib/translate/decor.js` và `READ_SYSTEM` trong `lib/translate/prompt.js`. Đổi quyết định trong báo cáo, ở mục "Chữ trang trí".

- Model dịch lấy theo thứ tự `GEMINI_MODEL`, `GEMINI_FALLBACK_MODELS` của tool Search. `TRANSLATE_MODEL` (nếu có) được thử trước; `TRANSLATE_FALLBACK_MODELS` thay cả danh sách đó.
- Model có chữ `lite` trong tên không dịch (thử ngày 2026-12-29: sai chính tả nhiều ngôn ngữ), chỉ đọc hiểu poster và kiểm tra chéo. Muốn dịch bằng model lite thì ghi rõ trong `TRANSLATE_MODEL`.
- Đọc hiểu và kiểm tra dùng `TRANSLATE_REVIEW_MODEL` (nếu có), rồi tới các model lite, không tốn lượt của model dịch. Danh sách không có model lite thì dùng `gemini-3.6-flash` rồi tới các model xếp sau nó.
- Model hết lượt hoặc không tồn tại thì tool tự chuyển sang model kế tiếp. Trong một lần chạy, mỗi model chỉ dịch hoặc chỉ kiểm tra.
- Hết lượt giữa chừng thì model kế tiếp dịch nốt ngay các ngôn ngữ còn thiếu. Mỗi ngôn ngữ của một template chỉ do một model dịch: đổi model giữa một ngôn ngữ thì dịch lại trọn ngôn ngữ đó, trừ chữ người đã sửa.
- Tool chỉ dừng khi không còn model nào cho việc đó. Báo cáo ghi từng ngôn ngữ do model nào dịch.
- Bản thử `--trial` không tự chuyển model, mặc định dịch bằng `gemini-3.8-flash`.
- Khoá API, `GEMINI_RPM` và lượt của từng model dùng chung với tool Search.
- Mỗi template ít chữ, nếu dịch riêng, tốn 1 yêu cầu đọc hiểu, 2 yêu cầu dịch (22 và 21 ngôn ngữ), 1 yêu cầu kiểm tra chéo và tối đa 1 yêu cầu gửi lại. Template nhiều chữ chia thành 3 nhóm. Gửi cả 43 ngôn ngữ một lần thì `gemini-helium` treo vài phút rồi lỗi (thử ngày 2026-12-29). Các mức chia (`REQUEST_LOAD` trong `lib/translate/translate.js`).
- Dùng lại câu đã dịch (`lib/translate/memory.js`): chữ gốc giống hệt, cùng category, cùng nghĩa thì lấy bản dịch đã qua kiểm tra chéo hoặc do người sửa, không tốn yêu cầu dịch. Cụm từ tách nhiều layer chỉ dùng lại cả cụm. Không dùng lại chữ lẻ phụ thuộc chữ bên cạnh như "OFF", "UP TO" (`isFragment`; bản nháp cũ đã lấy lại các chữ này thì `run` tự dịch lại), chữ có tên mẫu, chữ AM/PM đứng riêng, chữ bị nghi lỗi. Chữ lấy lại vẫn được kiểm tra trên poster mới và báo cáo ghi lấy từ poster nào. `--redo` không lấy từ bản nháp cũ.
- Vì vậy một ngôn ngữ của poster có thể có câu lấy lại từ model khác. Phần dịch mới vẫn chỉ do một model làm, và model được xem các câu lấy lại để giữ cách xưng hô.
- Poster ít chữ cùng category được dịch chung, tối đa 6 poster và tối đa mức `TOGETHER_LOAD` mỗi yêu cầu (mức đã chạy được thật). AI bỏ sót poster nào thì hỏi lại poster đó; lỗi cả yêu cầu thì tách ra từng poster.
- Giả lập trên 1.279 template (2026-12-29): từ 2.577 còn khoảng 1.560 yêu cầu dịch, chưa tính gửi lại.
- Câu trả lời bị cụt hoặc hỏng JSON thì tool tự chia đôi nhóm ngôn ngữ và gửi lại, tối đa hai lần chia.
- AI kiểm tra bỏ sót ngôn ngữ nào thì tool hỏi lại tối đa hai lần. Vẫn thiếu thì ngôn ngữ đó còn ở trạng thái chưa kiểm tra và lần chạy sau làm tiếp.
- Model mạnh chỉ có khoảng 20 lượt mỗi ngày và lần lỗi có vẻ cũng bị trừ lượt (2026-12-29: AI Studio ghi 113 lượt, chỉ có 22 câu trả lời; tài liệu Google không nói rõ). Vì vậy khi Google quá tải, hoặc không trả lời sau 3 phút, tool không gửi lại ngay: model đó nghỉ 5, 10, 20 rồi 40 phút, model khác làm thay, lỗi lần thứ năm liên tiếp thì bỏ trong lần chạy. Model chưa trả lời được câu nào thì mỗi lúc chỉ nhận 1 yêu cầu, sau đó tối đa 2.
- Model lite (500 lượt mỗi ngày) vẫn thử lại 3 lần, nghỉ 2 rồi 5 phút, và gửi 12 yêu cầu mỗi phút (Google cho 15). Model mạnh theo `GEMINI_RPM`.
- Poster mới được giao cho model đang rảnh nhất, để các model làm song song vì RPM tính riêng từng model.
- Theo tài liệu Google (2026-12-29), `gemini-3.8-flash` miễn phí đến hết 2026-12-31. Model không dùng được nữa thì tool tự bỏ qua. Decision và Antigravity không dùng được để dịch: Decision không viết ra chữ, Antigravity chạy bằng API khác.
- Sửa prompt trong `lib/translate/prompt.js` thì tăng `PROMPT_VERSION`.
- Chữ có bóng (hai layer cùng chữ, cùng cỡ, đặt gần trùng nhau) chỉ dịch một lần rồi chép sang layer bóng: `lib/translate/echo.js`. Bản nháp cũ có chữ và bóng khác nhau thì bị chặn, `run` (kể cả `--started`) tự dịch lại cả cụm.
- Quy tắc máy kiểm tra: `lib/translate/verify.js`. Bản nháp cũ được kiểm tra lại theo quy tắc mới mỗi lần chạy.

## Tool dịch chữ trong template: soát và sửa

```powershell
node translate.js report
node translate.js import "C:\Users\...\Downloads\ban-sua-....json"
```

`report` tạo `output/translate/report/index.html` từ bản nháp, tải ảnh còn thiếu từ Firebase debug. Sửa chữ ngay trong trang, bấm "Tải bản sửa", nhập file bằng `import`, rồi chạy lại `report` để xem kết quả. Hai lệnh này không gọi Gemini và không ghi lên Firebase.

- Bản sửa chưa tải được trình duyệt nhớ tạm. Edge và Chrome gom bản sửa của mọi template vào một file.
- Font vẽ thử lấy từ dự án PosterMaker, mặc định `../../PosterMaker`; đổi bằng `POSTERMAKER_DIR` trong `.env`.
- Báo cáo không ghép chữ lên poster; tràn khung hay lệch phải xem trên app.
- Muốn gửi cho người khác thì nén cả thư mục `report`. Trong đó có file font, chỉ gửi trong nội bộ.

## Tool dịch chữ trong template: so sánh model

```powershell
node translate.js sample
node translate.js run --trial a --sample compare
node translate.js run --trial b --sample compare --model gemini-3.5-flash-lite
node translate.js run --trial c --sample image --no-image
node translate.js report --trial a
node translate.js import --trial a "C:\Users\...\Downloads\ban-sua-a-....json"
node translate.js compare a b
```

`sample` chọn 20 template khó (chỉ đọc, khoảng 3 phút); `--skip <zip>` thay một template, `--redo` chọn lại từ đầu. `--sample` nhận `compare` (5 template đầu), `image` (2 đầu), `rest` (15 sau), `all`.

- Mỗi bản thử nằm ở `output/translate/trial/<tên>/`: bản nháp, báo cáo, và số yêu cầu, token, thời gian của từng lần chạy (`runs/`).
- Trong báo cáo, soát hết một ngôn ngữ thì đánh dấu "Đã soát xong ngôn ngữ này", nếu không số liệu người soát bỏ qua ngôn ngữ đó.
- `compare` nhận một hoặc nhiều bản thử, tạo trang ở `output/translate/compare/`.
- Giá dùng để ước tính nằm ở `lib/translate/data/prices.json`. Kiểm tra lại giá trước khi quyết định chạy toàn bộ.

## Tool dịch chữ trong template: đẩy lên debug

```powershell
node translate.js publish --collection "New Year" --dry-run
node translate.js publish --collection "New Year"
```

`--dry-run` chỉ đọc và liệt kê đường dẫn sẽ ghi. Lệnh thật hỏi lại, phải gõ `PUBLISH DEBUG`. Dùng `--template <zip>` để đẩy một template, `--replace` để thay bản dịch đã có. `--complete` chỉ đẩy template đủ cả 43 ngôn ngữ và không có chữ bị chặn; không có tuỳ chọn này thì đẩy mọi ngôn ngữ đã xong, kể cả của template còn dở.

- Danh sách đường dẫn và bản sao dữ liệu trước khi ghi nằm ở `output/translate/publish/`.
- Lớp chặn và lệnh ghi duy nhất: `lib/translate/publish.js`. Test: `test/translate-publish.test.js`.
- App cần quyền chỉ đọc cho `poster-app/debug-template-translations` trong Rules, giống `poster-app/debug-template-meta`.

## Bảng font cho tool dịch

`lib/translate/data/font-support.json` ghi kiểu, gói, ngôn ngữ và các ký tự vẽ được của từng font trong app. File do script sinh ra, không sửa tay. `lib/translate/fonts.js` dùng bảng này để chọn font thay thế.

Khi app có font mới:

1. Xoá `scripts/font-scan/bad.json` nếu có.
2. Thêm tên file vào cuối `scripts/font-scan/names.json`, thêm chữ cái chỉ kiểu vào cuối bảng `G` trong `scripts/font-scan/report.py`, cùng thứ tự.
3. Từ thư mục gốc repo PosterMaker, chạy (cần Python và Pillow):

```powershell
python -X utf8 "<đường dẫn>/populate-templates-meta/scripts/font-scan/export.py"
python -X utf8 "<đường dẫn>/populate-templates-meta/scripts/font-scan/md.py"
```

`export.py` ghi lại bảng JSON, `md.py` ghi đè `TEMPLATE_LANGUAGE_FONTS.md` trong PosterMaker. Sau đó sửa số font trong `test/translate-fonts.test.js` và chạy `npm test`.

## Cấu hình

Các biến trong `.env` có chú thích ở `.env.example`.

- `GEMINI_MODEL` **bắt buộc**, tool không có tên model mặc định. Chọn một model dòng Flash nhận được ảnh trong Google AI Studio. `GEMINI_FALLBACK_MODELS` (cách nhau bằng dấu phẩy) là các model dự phòng khi model chính hết quota ngày.
- `sa.json` (service account) và `.env` là **bí mật**: không commit, không gửi qua chat hay email. Người chuyển đổi chỉ dùng khoá có quyền debug; khoá production do Reviewer giữ.

Gói miễn phí của Gemini có thể dùng nội dung gửi lên để cải thiện sản phẩm của Google và có giới hạn yêu cầu theo phút và theo ngày. Xem hạn mức thực tế của project trong AI Studio.

## Thư mục output

Mọi file tool tạo ra nằm trong `output/` (đã nằm trong `.gitignore`), chia theo môi trường:

```text
output/
├── debug/
│   ├── draft.json                 draft đang làm (generate ghi, publish đọc)
│   ├── archive/                   draft cũ, không bao giờ bị xoá
│   │   ├── draft.replaced-<giờ>.json    bị thay bởi --regenerate
│   │   └── draft.published-<giờ>.json   đã publish lên production
│   └── report/
│       ├── report.html            bảng ảnh poster và thẻ bị cờ
│       └── report.csv             toàn bộ thẻ, mở bằng Excel
├── production/                    cùng cấu trúc, khi chạy với --target production
└── samples/                       file thử nghiệm
```

Hãy **giữ các file trong `archive/`**: chúng là nơi duy nhất còn ghi model nào đã sinh thẻ nào (thông tin này không được ghi lên Firebase).

## Cấu trúc trên Firebase

Cây template hiện có (`template-tree`, `debug-template-tree`, `template-version`, `banner-*`, `thumbnail-*`) **không bị đụng tới**. Tool ghi vào **hai node**, production ở `poster-maker/` và debug ở `poster-app/`:

```text
poster-maker/
└── template-meta/                 production
    ├── versions/                  { base: N, vi: N, es: N, ... }
    ├── base/<category>/<zip>/...  thẻ gốc (tiếng Anh)
    └── translations/<lang>/<category>/<zip>/...

poster-app/
└── debug-template-meta/           debug, cấu trúc y hệt
```

**Không thêm dữ liệu mới vào `poster-maker/`.** Các bản Thumbnail đã phát hành (tới v135) tải toàn bộ node này khi mở app, nên thêm dữ liệu lớn sẽ làm chúng hết bộ nhớ và crash. Dữ liệu mới đặt ở `poster-app/`.

- `<category>` là `encodeKey(title)` và `<zip>` là `encodeKey(tên zip)`: các ký tự Firebase cấm (`. # $ [ ] /` và ký tự điều khiển) đổi thành `_`. Tên nguyên bản nằm trong thẻ (`zip`, `category`) để app ghép với `template-tree` mà không phải tự mã hoá khoá.
- `versions/base` và `versions/<lang>` tăng 1 sau mỗi lần publish có ghi dữ liệu tương ứng. `template-version` **không bao giờ bị tool đổi**.
- Debug và production dùng hai node tách biệt, nên thử ở debug không làm app production tải lại gì.

Thẻ gốc (`base/<category>/<zip>`):

```json
{
  "zip": "Design_Fri_7_08_2026_16_30_00.zip",
  "category": "Back to School",
  "displayName": "Colorful Classroom Welcome",
  "colors": ["blue", "yellow", "white"],
  "styles": ["playful", "bold"],
  "orientation": "portrait",
  "tags": ["school", "education", "classroom", "student", "back to school", "learning"],
  "searchContent": ["Welcome Back To School", "Join Our Class"],
  "schemaVersion": 1,
  "generatedAt": "2026-10-23T08:00:00.000Z"
}
```

Bản dịch (`translations/<lang>/<category>/<zip>`) chỉ có `displayName`, `category`, `tags`, `searchContent`.

Model đã sinh và phiên bản prompt **không** được ghi lên Firebase (để người dùng không phải tải thêm). Chúng nằm trong `diagnostics` của từng record trong draft (`output/<target>/draft.json`, kể cả các bản đã lưu trong `output/<target>/archive/`), và `report` dùng chúng để thống kê theo model.

| Trường | Giá trị |
|---|---|
| `colors` (1 đến 3) | `pink red orange yellow green blue purple brown gray black white` |
| `styles` (0 đến 2) | `modern minimalist elegant vintage playful bold artistic` |
| `orientation` | `portrait landscape square` |

### Ngôn ngữ

Nhãn lưu trên Firebase theo BCP-47, khác mã thư mục `values-*` của Android ở ba chỗ:

| Nhãn Firebase | Mã Android | Bản dịch |
|---|---|---|
| `id` | `in` | Indonesian |
| `pt-BR` | `pt` | Brazilian Portuguese |
| `zh-Hans` | `zh` | Simplified Chinese |
| `es ar fa hi bn am fr tr ms ru de uk vi ja ko` | giữ nguyên | Latin American Spanish, Modern Standard Arabic, Persian, ... |

Bảng ánh xạ hai chiều nằm ở `lib/locales.js`. Muốn chạy ít ngôn ngữ hơn, đặt `LANGUAGES=vi,ja` (chỉ nhận nhãn Firebase ở bảng trên) hoặc `LANGUAGES=none`.

## Cách sinh metadata

1. Tải zip từ Storage (`poster-maker/templates/<category>/<zip>`), lấy JSON thiết kế và `preview.webp`.
2. **Bằng code:** hướng ngang/dọc (từ `info.widthWeigth/heightWeigth`), 1 đến 3 màu chủ đạo (phân loại HSL), danh sách dòng chữ (loại text giữ chỗ như lorem ipsum, website, địa chỉ, số điện thoại, ngày giờ; xếp theo cỡ chữ thật = `textSize` × độ phóng trong `matrix`).
3. **Bằng Gemini (một lần gọi):** `displayName`, `styles`, `tags` (có 2 từ đồng nghĩa), `searchContent` (chọn theo số thứ tự dòng chữ, kèm bản hiển thị viết hoa/thường tự nhiên), bản dịch cho các ngôn ngữ. Code kiểm tra lại mọi thứ: style phải thuộc 7 giá trị, `searchContent` không thể bịa dòng không có trên poster.
4. Ngôn ngữ model bỏ sót được dịch bù bằng một lần gọi văn bản riêng.
5. **Tên trùng:** model đặt tên từng poster riêng lẻ nên có thể trùng. Cuối mỗi lần `generate`, tool tự tìm tên trùng (không phân biệt hoa thường, kể cả trùng với thẻ đã publish) trong từng category và gửi **một yêu cầu chỉ có chữ** cho mỗi category có trùng: model đổi các tên trùng (giữ nguyên cái đầu tiên) sang tên đồng nghĩa hoặc cách diễn đạt khác, kèm bản dịch 18 ngôn ngữ của tên mới. Không cần chạy lại hay chạy lệnh riêng. Mỗi template chỉ được đổi tên tối đa một lần: lần chạy sau không hỏi lại. Category có hơn 12 tên cần đổi thì chia thành nhiều yêu cầu. Nếu model trả tên vẫn trùng hoặc bỏ sót thì tên được thêm màu chủ đạo ở đầu ("Green Home Cleaning Promo"); nếu vẫn trùng thì để nguyên (report gắn cờ `duplicate-name`). Tool không bao giờ thêm số vào tên. Tên gốc được ghi ở `renamedFrom` trong `diagnostics` của draft.

## Phát triển

```powershell
npm test                                   # không cần mạng hay khoá
npm run colors -- <file.webp|thư mục>      # xem màu tool gán cho ảnh preview
npm run smoke:gemini -- <file.webp>        # kiểm tra model và gửi thử 1 yêu cầu thật
```

Các lib: `schema` (hằng số), `locales`, `keys`, `colors`, `gemini` (thử lại, giãn cách tốc độ, chuyển model), `aiMeta` (prompt và làm sạch), `searchContent`, `generate`, `tree`, `draft` và `runner` (chạy tiếp), `validate`, `publish`, `check`, `report`, `menu` (menu chọn số, gọi lại các lệnh của `populate.js`).

## Giới hạn đã biết

- Chữ trên poster thường bị chia thành nhiều lớp ("HAPPY", "BIRTHDAY"), nên `searchContent` có thể chỉ có từ lẻ; tags bù một phần.
- Bộ lọc text giữ chỗ dựa vào từ khoá (`your`, `here`, `company`, `contact`, ...) nên có thể loại nhầm một tiêu đề hợp lệ.
- Màu: xanh lá rất tối ra `black`, chàm ra `blue`, vàng đậm hay ra `orange`; mảng dưới 5% diện tích bị bỏ qua.
- Việc nhận biết "hết quota ngày" dựa vào nội dung lỗi của Google và chưa được kiểm chứng bằng lỗi thật.
