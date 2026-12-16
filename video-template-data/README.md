# Video Template data tool

Công cụ tạo và cập nhật data cho tính năng **Video Template** của PosterMaker. 

Đầu vào chỉ là **video có khung xanh (phông xanh) hoặc khung trắng** designer tìm được; tool tự nhận loại khung. Đầu ra là thư mục template đúng định dạng app đọc:

```text
out/templates/<name>/
  video.mp4          video đã chuẩn hoá, ĐÃ GHÉP poster mẫu "YOUR POSTER HERE" vào khung, không tiếng
  placeholder.json   4 góc theo từng frame (chính là 4 góc đã dùng để ghép), fps, previewFrame, bleedPx, posterRatio
  thumb.webp         frame previewFrame cắt từ video.mp4, rộng 540
  preview.mp4        bản 360p, không tiếng, cho màn danh sách
```

> Đợt hiện tại có `inspect`, `build`, `review`, `pick`, `retitle`, `catalog`, `pack`, `status` và `menu.bat`. Lệnh **`publish`** (upload Firebase, tăng `video_template_version`, xuất pack) chưa làm; catalog do tool tự dựng, trong lúc chờ thì cập nhật Firebase bằng tay theo mục [Cập nhật lên Firebase bằng tay](#cập-nhật-lên-firebase-bằng-tay).

## Bối cảnh

**Tính năng:** *Feature Video Template*. App có sẵn các video template, mỗi template có một khung (placeholder) đặt poster. User chọn template, chọn ảnh poster (Gallery / My Poster), kéo / zoom poster trong khung, chọn nền Blur / Color, app render ra video hoàn chỉnh. Entry point ở màn Magic Studio và Saved; màn danh sách dạng waterfall 2 cột, có nút Play / Pause và chip thời lượng; video mẫu dài khoảng 8–12 giây.


**Cách làm đã chốt:** `video.mp4` đã có sẵn poster mẫu; app chỉ **đè** poster của user lên đúng 4 góc ghi trong `placeholder.json` (nới thêm `bleedPx`), không tách màu xanh trên máy user. Màu xanh chỉ là công cụ đo của tool: dùng để dò 4 góc ở mọi frame, rồi bị phủ kín bởi poster mẫu.

## Cài đặt (một lần)

1. **Python 3.11+** (máy dev hiện dùng 3.11.6).
2. **ffmpeg + ffprobe** trong PATH. Ví dụ:

   ```powershell
   winget install Gyan.FFmpeg
   ```

   Mở terminal mới rồi kiểm tra `ffmpeg -version`. Terminal chưa nhận PATH (hoặc không muốn thêm PATH) thì ghi đường dẫn đầy đủ của `ffmpeg.exe` / `ffprobe.exe` vào `config.local.json`; winget cài ở `%LOCALAPPDATA%\Microsoft\WinGet\Packages\Gyan.FFmpeg_...\ffmpeg-<phiên bản>-full_build\bin\`.
3. Môi trường ảo + thư viện (đã ghim phiên bản trong `requirements.txt`):

   ```powershell
   cd "C:\Projects\Support Tool\video-template-data"
   python -m venv .venv
   .venv\Scripts\python -m pip install -r requirements.txt
   ```

4. Cấu hình máy riêng: chép `config.local.example.json` thành `config.local.json`, sửa `appRepo` trỏ tới repo PosterMaker (để đọc danh sách ngôn ngữ từ `locales_config.xml`). File này không vào git.
5. Kết nối AI để đặt tên + dịch (xem mục **Kết nối AI** ngay dưới). Không kết nối thì `build` vẫn chạy, dùng tên tạm từ tên file và cảnh báo.

### Kết nối AI

AI **Gemini** (Google AI Studio, dùng được key tài khoản **free**) đặt tên hiển thị tiếng Anh theo quy định và dịch sang các ngôn ngữ của app. Tool gọi Gemini qua REST bằng thư viện chuẩn của Python, không cần cài thêm gì.

1. Lấy key free tại [Google AI Studio](https://aistudio.google.com/apikey) (hoặc xin team; dùng chung key với tool `populate-templates-meta` được). **Không** ghi key vào repo, file cấu hình hay README.
2. Lưu key vào biến môi trường của tài khoản Windows (chỉ làm một lần). Mở PowerShell, chạy (thay `<KEY>` bằng key thật):

   ```powershell
   [Environment]::SetEnvironmentVariable("GEMINI_API_KEY", "<KEY>", "User")
   ```

   Đóng hết cửa sổ terminal / menu đang mở rồi mở lại để nhận key.
3. Kiểm tra: mở `menu.bat`, chọn **1**; dòng "AI (Gemini)" phải báo có key.
4. Từ đây mục **2** (build) tự gọi AI. Template đã build lúc chưa có AI (tên tạm) thì chọn mục **9**, gõ `t`: AI đặt tên cho mọi template đang dùng tên tạm; không build lại video, `name` giữ nguyên.

Gỡ key: `[Environment]::SetEnvironmentVariable("GEMINI_API_KEY", $null, "User")`.

**Chuyển model khi bị giới hạn** (`config.json` → `ai`):

| Trường | Mặc định | Ý nghĩa |
|---|---|---|
| `models` | `gemini-3.8-flash`, `gemini-3.6-flash`, `gemini-3.5-flash-lite` | Thử theo thứ tự. Hết hạn mức trong ngày, model không dùng được, hoặc lỗi lặp lại thì chuyển model sau; model đang dùng được giữ cho các template sau trong cùng lần chạy |
| `rpm` | 4 | Số lượt gọi tối đa mỗi phút (tool tự giãn nhịp); để ≤ hạn mức thấp nhất của các model trong AI Studio |
| `rateLimitSwitchAfter` | 3 | Bị giới hạn theo phút bao nhiêu lần liên tiếp thì chuyển model (trước đó: chờ theo `retryDelay` của API rồi thử lại) |
| `requestTimeoutSec` | 60 | Chờ mỗi lượt gọi tối đa bao nhiêu giây; trong lúc chờ, cứ 15 giây in "… vẫn đang chờ Gemini" |
| `overloadSwitchAfter` | 2 | Model quá tải (503 "high demand") hoặc không trả lời bao nhiêu lần liên tiếp thì chuyển model |
| `maxAttempts` | 5 | Số lần thử lại khi lỗi tạm thời khác (500, mạng) trước khi chuyển model |
| `thinkingBudget` | `null` | `0` tắt "thinking" (nhanh, rẻ hạn mức hơn) ở model cho phép; `null` = mặc định của model |

Đổi danh sách model: sửa `models` theo các model đang có trong AI Studio (cùng bộ với tool `populate-templates-meta`). Hết cả 3 model thì build vẫn chạy, dùng tên tạm và cảnh báo `ai_error`; hôm sau chạy mục **9** để đặt tên lại.

## Cách dùng nhanh: `menu.bat`

Sau khi cài đặt (mục trên), **double-click `menu.bat`** trong thư mục `video-template-data`. Menu hiện các việc, chọn bằng số:

```text
  1. Kiểm kê video mới trong input/
  2. Build video mới trong input/
  3. Mở trang soát
  4. Đánh dấu đã soát
  5. Build lại video (sau khi sửa sổ ghi)
  6. Chọn góc bằng tay (khi dò thất bại)
  7. Trạng thái
  8. Mở thư mục input/
  9. AI đặt tên + dịch cho template đã build (không build lại)
 10. Mở báo cáo kiểm kê (mọi video, kể cả video lỗi)
  0. Thoát
```

Mỗi đợt video mới:

1. Chọn **8** (hoặc mở thư mục `input/`), chép video (khung xanh hoặc trắng) vào.
2. Chọn **1** kiểm kê. Xong tự mở **báo cáo kiểm kê** trên trình duyệt (`out\inspect\index.html`, mở lại bằng mục **10**): mỗi video có ảnh 6 frame, loại khung, nhóm, cảnh báo, lỗi; lọc theo Lỗi / Cảnh báo / Khung xanh / Khung trắng / Đã build. Tuỳ chọn: mở `registry\inventory.csv` điền Giữ / Bỏ, nguồn, giấy phép.
3. Chọn **2** build. Chỉ video mới được làm; video đã làm tự bỏ qua. AI đặt tên được dùng nếu máy gọi được, không thì tự lấy tên tạm từ tên file (không cần nhớ cờ `--no-ai`).
4. Chọn **3** mở trang soát trên trình duyệt, xem từng template.
5. Có lỗi: sửa `registry\templates\<name>.json` (bảng ở mục "Sửa tay trong sổ ghi"), rồi chọn **5**, chọn video cần build lại theo số. Dò thất bại thì chọn **6**.
6. Template còn tên tạm (build lúc AI chưa dùng được): chọn **9**, gõ `t`.
7. Chọn **4** đánh dấu đã soát (chọn số, hoặc `a` cho tất cả).
8. Commit thư mục `registry/` vào git.

Lưu ý:
- **Đóng `inventory.csv` trong Excel trước khi chạy mục 1, 2, 5** (Excel khoá file). Quên đóng thì tool báo và chờ: đóng Excel rồi nhấn Enter là chạy tiếp.
- **Một video lỗi không làm dừng cả lô:** mục 1 và 2 ghi lỗi của video đó vào sổ kiểm kê (cột `error`) và báo cáo, rồi chạy tiếp video kế; cuối lô in danh sách video lỗi. Lỗi bất ngờ của menu được in ra và ghi vào `out\menu_error.log`, menu không tự đóng; gửi file log cho người bảo trì.
- Lần chạy trước bị ngắt giữa chừng: chạy lại mục 2, tool tự bù trang soát và trạng thái sổ kiểm kê còn thiếu.

Phần dưới mô tả từng lệnh chi tiết; dùng khi cần chạy bằng dòng lệnh hoặc tự động hoá.

## Quy trình (dòng lệnh)

Mọi lệnh chạy trong thư mục `video-template-data`:

```powershell
cd "C:\Projects\Support Tool\video-template-data"
.venv\Scripts\python vtd.py <lệnh> ...
```

### 0. Bỏ video vào `input/`

Chép video khung xanh hoặc khung trắng (mp4, mov, m4v, mkv, webm) vào thư mục **`input/`** (nằm ngay trong `video-template-data`). Thư mục này **không vào git** (`.gitignore` chỉ giữ file `input/.gitkeep`), nên mỗi máy tự chép video vào. Video gốc vẫn lưu lâu dài ở Synology Drive.

`inspect` và `build` không truyền đường dẫn thì mặc định đọc cả `input/`. Vẫn có thể truyền một file hoặc thư mục khác.

**Chỉ làm video mới:** công cụ nhận ra video bằng **mã băm nội dung** (SHA-256), không theo tên file, nên đổi tên hay chép lại cùng một video vẫn được coi là video cũ:

| Lệnh | Video đã làm rồi | Muốn làm lại |
|---|---|---|
| `inspect` | Bỏ qua nếu đã có trong `registry/inventory.csv` | Thêm `--recheck` |
| `build` | Bỏ qua nếu đã có template trong `registry/templates/` | Thêm `--rebuild` |

Ví dụ: đã làm data cho 20 video, nay chép thêm 2 video vào `input/` rồi chạy `inspect` và `build` thì chỉ 2 video mới được xử lý, 20 video cũ báo "Bỏ qua". Cuối mỗi lệnh có dòng tổng kết (bao nhiêu video làm, bao nhiêu bỏ qua). Video đã làm xong để nguyên hay xoá khỏi `input/` đều được; riêng lệnh `pick` cần video nguồn còn đó (hoặc truyền `--video`).

### 1. `inspect` — kiểm kê

```powershell
.venv\Scripts\python vtd.py inspect
.venv\Scripts\python vtd.py inspect "D:\VideoTemplates\30 NEW 10.2026"
```

Lệnh đầu đọc `input/`; lệnh sau đọc thư mục chỉ định.

- In môi trường (ffmpeg, key Gemini, danh sách ngôn ngữ, ảnh mẫu).
- Mỗi video: thông số (kích thước, fps, VFR, xoay, thời lượng, tiếng, codec), đề xuất nhóm **A** (đứng yên) / **B** (chuyển động), **I** (cần chuẩn hoá fps / VFR / xoay), **J** (ngoài 8–12 giây, vẫn giữ nguyên).
- **Loại khung:** thử khung xanh trước; không có vùng xanh nào thì tìm khung trắng / kem (vùng trắng **có hình tứ giác rõ nhất**, vì cảnh thường có nhiều vùng sáng khác như tường, trần, trời). Ghi vào cột `key`. Nhận sai thì ghi `overrides.keyColor` trong sổ ghi rồi build lại.
- Rào chắn (chỉ cảnh báo): không thấy vùng khung, nhiều vùng xanh lớn, vùng khung chạm mép, không giống hình 4 cạnh, nghi chuyển cảnh.
- **Video lỗi** (không tìm được khung nào...): ghi `group = LỖI` và cột `error`, vẫn có ảnh 6 frame thô để xem lý do; lần chạy sau `inspect` thử lại các video lỗi.
- Ảnh tổng hợp 6 frame: `out/inspect/<mã băm>_<tên>.jpg`; **báo cáo kiểm kê** `out/inspect/index.html` (video lỗi lên đầu, rồi video có cảnh báo; có nút lọc; dẫn sang trang soát của template đã build). Lệnh `report` tạo / mở lại báo cáo.
- Ghi / cập nhật **sổ kiểm kê** `registry/inventory.csv` (mở bằng Excel). Dev điền: `decision` (Giữ / Bỏ / Để sau), `reason`, `source`, `source_ref`, `license`, `license_checked_at`, `license_confirmed_by`. Chạy lại `inspect` không xoá các cột dev đã điền.

### 2. `build` — tạo template

```powershell
.venv\Scripts\python vtd.py build
.venv\Scripts\python vtd.py build "input\0_Billboard_Green_1280x720.mp4"
```

Lệnh đầu build mọi video **mới** trong `input/`; lệnh sau build một video.

Làm trọn cho từng video:

1. **Lượt 1 – dò:** đọc frame đã chuẩn hoá (xoay đúng chiều, ≤ 30 fps cố định, frame đầu ở 0); học màu xanh của video; dò 4 góc mọi frame (khớp 4 đường thẳng, mép ở điểm giữa dải chuyển màu); nhóm A lấy trung vị → 1 quad, nhóm B làm mượt hai chiều + nội suy frame dò lỗi; **không nới khung** (`config.json` → `bleed.fixedExpandPx` = 0; đặt số px để nới cố định, hoặc `null` để tự tính theo viền nhoè + 1, trần 6 px); viền nhoè vẫn được đo, lớn hơn độ nới thì cảnh báo `blur_over_expand`; chọn `previewFrame`, `posterRatio`.
2. **Lượt 2 – ghép và nén:** đọc lại video giống hệt lượt 1 (so số frame + mã băm vài frame), khử hắt sáng xanh sát khung (nếu đo thấy), ghép poster mẫu phủ kín tứ giác đã nới theo đúng phép toán shader của app, nén **một lần** ra `video.mp4` (H.264, CRF 18, keyframe mỗi giây, BT.709, **không tiếng**: bỏ tiếng gốc, kiểm tra sau nén còn tiếng thì dừng).
3. Kiểm tra sau nén (số frame = số quad, frame đầu ở 0, không cờ xoay, đúng kích thước / fps); lệch là dừng.
4. `thumb.webp`, `preview.mp4`, `placeholder.json`.
5. AI (Gemini, chuyển model khi bị giới hạn) xem frame đã ghép poster mẫu, đặt tên tiếng Anh theo quy định + dịch sang mọi ngôn ngữ của app. Sai quy định thì gọi lại một lần; vẫn sai thì dùng tên từ tên file + cảnh báo.
6. Tạo `name` (tên tiếng Anh viết thường + ngày giờ, ví dụ `beach_billboard_20261127_1530`), chuyển thư mục tạm thành `out/templates/<name>/`, ghi **sổ ghi** `registry/templates/<name>.json`, thêm `name` lên **đầu** `registry/order.json`.
7. Tạo file soát (xem `review`).

Tuỳ chọn: `--rebuild` (build lại video đã có template), `--no-ai` (không gọi AI), `--as-new` (tạo thêm một template mới từ video đã có template), `--force` (build cả video sổ kiểm kê ghi "Bỏ").

**Build lại** (`--rebuild`) dùng lại đúng `name` và tên hiển thị đã có, và **xoá dấu "đã soát"** nếu file ra thay đổi. Template đã publish thì không build lại được (D7); muốn sửa thì dùng `--as-new` để tạo template mới.

> Chưa có `GEMINI_API_KEY` hoặc hết hạn mức mọi model: build vẫn chạy, lấy tên tạm từ tên file và cảnh báo; sau đó dùng mục **9** (lệnh `retitle`) để AI đặt tên lại.

### 3. `review` — soát bằng mắt

```powershell
.venv\Scripts\python vtd.py review
.venv\Scripts\python vtd.py review beach_billboard_20261127_1530
```

Mở `out/review/index.html` (mục lục, template có cảnh báo lên đầu) hoặc trang của một template, gồm:

- **Video giả lập app**: poster bàn cờ (ô đen trắng, hình tròn giữa, viền đỏ sát mép, chữ TOP ở cạnh trên) đè lên quad, nới thêm `bleedPx` (hiện 0 px). Soát lộ viền xanh / poster mẫu, rung, trôi, méo (tròn thành bầu dục), lật.
- **Video viền quad** có số frame: quad bám mép khung không.
- Ảnh tổng hợp ~12 frame, ảnh **phóng to 4 góc ×4** (frame đầu, giữa, cuối, chuyển động nhanh nhất, frame bị cảnh báo).
- Đồ thị toạ độ 4 góc theo thời gian (mượt là tốt, răng cưa là rung).
- Cảnh báo tự động: sót xanh quanh poster, rung > 0,5 px, nhảy góc, nới gần trần, cùng cảnh báo lúc build.
- Thông số, thumbnail, tên + bản dịch.

Tua từng frame: VLC (phím `E`) hoặc mpv (phím `.`); trình phát mặc định của Windows không tua từng frame được.

Đánh dấu đã soát (gắn với mã băm 4 file ra; build lại là mất dấu):

```powershell
.venv\Scripts\python vtd.py review --mark beach_billboard_20261127_1530 --note "ok"
.venv\Scripts\python vtd.py review --mark --all
```

Công cụ in danh sách sẽ được đánh dấu kèm số cảnh báo, hỏi xác nhận một lần. `--regen` tạo lại file soát (ví dụ sau khi sửa tên trong sổ ghi).

### 4. Sửa tay trong sổ ghi

`registry/templates/<name>.json`:

| Trường | Dùng khi |
|---|---|
| `titles` | Sửa tên tiếng Anh / bản dịch (khoá là mã thư mục `values-xx` của app: `in`, `iw`, `zh`...) |
| `overrides.previewFrame` | Thumbnail chọn tự động chưa đẹp |
| `overrides.posterRatio` | `{"w": 3, "h": 4}` khi tỷ lệ đo sai |
| `overrides.expandPx` | Ép độ nới khung (px) |
| `overrides.despill` | `false` khi viền thật của biển vốn màu xanh |
| `overrides.keyColor` | Ép loại khung `"green"` / `"white"` khi tool nhận sai |
| `overrides.group` | Ép nhóm `"A"` / `"B"` |
| `overrides.previewCrf` | Preview bị vỡ khối → hạ CRF riêng (mặc định 28) |
| `overrides.manualQuads` | Do lệnh `pick` ghi |

Sửa `overrides` xong thì build lại video đó với `--rebuild`:

```powershell
.venv\Scripts\python vtd.py build "input\ten_video.mp4" --rebuild
```

### 5. `pick` — chọn góc tay (dự phòng)

Khi trang soát báo "Dò thất bại … nên chọn tay", **hoặc video build lỗi vì không dò được khung** (vd. nắng chói đổi màu biển):

```powershell
.venv\Scripts\python vtd.py pick beach_billboard_20261127_1530 --frames 0,150,299
.venv\Scripts\python vtd.py pick "input\5962422_Screen_White_1280x720.mp41.mp4" --frames 0,100,200,299
```

Cửa sổ hiện từng frame, bấm 4 góc theo thứ tự tl → tr → br → bl, Enter để lưu (r: chọn lại, s: bỏ qua, Esc: thoát). Các frame mốc lưu vào sổ ghi; build lại sẽ dùng chúng và nội suy phần còn lại. Video **chưa có template** (build lỗi): góc chọn tay lưu tạm ở `registry/pending/<mã băm>.json`; lần build sau tự dùng và chuyển vào sổ ghi của template. Menu mục **6** liệt kê mọi video trong `input/` (kể cả video lỗi) và hỏi build ngay.

### 6. `retitle` — AI đặt lại tên (không build lại)

```powershell
.venv\Scripts\python vtd.py retitle
.venv\Scripts\python vtd.py retitle night_street_kiosk_20261127_1440
```

Không truyền `name`: đặt tên cho mọi template chưa publish đang dùng tên tạm (build lúc AI chưa dùng được). Truyền `name`: đặt lại tên cho đúng template đó, kể cả template đã có tên AI. `--redo` (không truyền `name`): đặt lại cho mọi template chưa publish. Lấy frame từ `video.mp4` đã build, cập nhật `titles` trong sổ ghi và trang soát; **`name` giữ nguyên**.

### `catalog` — dựng catalog cho app

```powershell
.venv\Scripts\python vtd.py catalog
```

Dựng lại toàn bộ 2 file trong `out/catalog/` (menu: mục 11). Thường **không cần gọi tay**: sau mọi lệnh của tool (kể cả `build --rebuild` / `--as-new`, `retitle`, `pick`, `review --mark`), nếu dữ liệu nguồn đổi so với lần dựng trước thì tool tự dựng lại. Sửa tay `registry/order.json` / `registry/release.json` thì catalog được dựng lại ở lần chạy lệnh tiếp theo (hoặc gọi `catalog` ngay).

| File | Nội dung |
|---|---|
| `debug_catalog.json` | Mọi template đã build xong, theo thứ tự `registry/order.json` |
| `catalog.json` (bản chính) | Chỉ template có tên trong `registry/release.json` (mảng tên; chưa có file = danh sách rỗng), giữ thứ tự `order.json`. Mọi template trong đó phải **đã soát**; có template chưa soát / chưa build thì báo lỗi và **không dựng** `catalog.json` (giữ file cũ) |

Định dạng (hợp đồng với app — chỉ được thêm trường, không đổi nghĩa; không có trường version):

```json
{"templates":[{"name":"airport_lightbox_20261130_1438","videoRatio":{"w":1280,"h":720},"durationMs":10040,"titles":{"en":"Airport Lightbox","vi":"…"}}]}
```

- `name`: tên thư mục trong `out/templates/` và trên Storage, đúng mẫu `^[a-z0-9_]+$`.
- `videoRatio`: `video.width` / `video.height` của `placeholder.json`.
- `durationMs`: thời lượng `video.mp4` (`ffprobe format=duration`), làm tròn ms.
- `titles`: nguyên `titles` trong sổ ghi (khoá = mã thư mục `values-xx`, 44 ngôn ngữ, `en` bắt buộc).
- UTF-8, không `\u....`, dạng gọn; ghi ra file tạm rồi đổi tên.

**Lỗi → dừng, không ghi đè file cũ:** thiếu 1 trong 4 file template, `name` sai mẫu / trùng, thiếu `titles.en`, tên trong `release.json` không có trong `order.json`. **Cảnh báo (vẫn ghi):** template thiếu bản dịch (ít hơn 44 ngôn ngữ) → chạy `retitle <name>`.

**Firebase** (upload bằng tay theo mục [Cập nhật lên Firebase bằng tay](#cập-nhật-lên-firebase-bằng-tay); sau này lệnh `publish`):

| Thứ | Bản chính | Bản debug |
|---|---|---|
| File template (Storage) | `poster-maker/video_templates/<name>/` (dùng chung) | (chung) |
| Catalog (Storage) | `poster-maker/video_templates/catalog.json` | `poster-maker/video_templates/debug_catalog.json` |
| Version (Realtime DB, kiểu **số**) | `poster-maker/video_template_version` | (chung, cùng khoá với bản chính — giống `template-version` của template ảnh) |

Thứ tự bắt buộc: **file template → catalog (debug hoặc chính) → tăng version sau cùng** (H11). Catalog luôn giữ đủ `titles` (H10). Template đã upload thì không sửa, chỉ thêm (K1.13).

### `pack` — cập nhật Play Asset Delivery pack

```powershell
.venv\Scripts\python vtd.py pack                    # lấy danh sách từ debug_catalog.json
.venv\Scripts\python vtd.py pack --dry-run          # chỉ in thêm / ghi đè / xoá, không ghi gì
.venv\Scripts\python vtd.py pack --source release   # lấy từ catalog.json (rỗng thì dừng)
```

Menu: mục **12 "Cập nhật pack (debug)"** chạy thử trước, hỏi xác nhận rồi mới chép thật.

Chép `thumb.webp` + `preview.mp4` của các template trong catalog vào pack `video_template_pack` của app, để test pack ngay bằng dữ liệu debug (không chờ catalog bản chính / `publish`).

- **Đích:** luôn có `out/pack/video_templates/<name>/`; nếu `config.local.json` có `appRepo` thì chép thêm vào `<appRepo>/video_template_pack/src/main/assets/video_templates/<name>/`. Module `video_template_pack` phải có sẵn trong repo app (không có thì báo lỗi, tool **không** tự tạo).
- **Đường dẫn:** `video_templates/<name>/<file>`, **không có appId, không zip** (assetssdk tìm file trong pack theo đường dẫn tương đối này).
- **Đồng bộ kiểu mirror, chỉ trong thư mục `video_templates/` của đích:** xoá thư mục template không còn trong catalog, ghi đè file đã đổi (so nội dung), không đụng file nào khác.
- **Kiểm tra trước khi ghi:** thiếu `thumb.webp` / `preview.mp4` của template nào thì báo tên và **không ghi gì**.
- **Tổng kết:** số template, tổng thumb, tổng preview, tổng pack; cảnh báo preview > 0,6 MB hoặc tổng pack > 50 MB.
- Không upload Firebase, không sửa catalog, không đổi tên / `titles`, không gọi AI. `publish` sau này gọi lại đúng hàm này với `--source release`.

### `status`

```powershell
.venv\Scripts\python vtd.py status
```

## Cập nhật lên Firebase bằng tay

Chỉ thao tác trên [Firebase Console](https://console.firebase.google.com) (project của PosterMaker), không dùng dòng lệnh. Đường dẫn và khoá xem bảng Firebase ở mục [`catalog`](#catalog--dựng-catalog-cho-app).

### 0. Chuẩn bị

- Chạy `.venv\Scripts\python vtd.py catalog` để file trong `out\catalog\` đúng bản tool dựng.
- **Không** mở / format file trong `out\` bằng VS Code (autoSave sẽ ghi đè bản đã format).

### 1. Upload template mới (Storage) — chỉ THÊM, không ghi đè, không xoá

1. Console → **Storage** → vào thư mục `poster-maker`.
2. Chưa có thư mục `video_templates` thì bấm **Create folder** → `video_templates`, tạo **ngay trong `poster-maker`**, ngang hàng `templates`, `fonts`... (app dùng assetssdk 1.0.6, `AssetType("video_templates")`).
   **Không** tạo trong `templates/`: app không tìm ở đó.
3. Trong `video_templates`, với **mỗi** template mới:
   - **Create folder** → tên **đúng bằng** tên thư mục trong `out\templates\` (vd. `airport_lightbox_20261130_1438`, giữ cả phần ngày giờ).
   - Vào thư mục đó → **Upload file** → chọn cả 4 file từ `out\templates\<name>\`: `video.mp4`, `placeholder.json`, `thumb.webp`, `preview.mp4`.
4. Template **đã có** trên Storage thì bỏ qua, **không** upload lại (K1.13: đã upload thì không sửa).
5. Kiểm: mỗi thư mục template trên Storage có đúng 4 file, dung lượng khớp file trên máy.

### 2a. Bản debug

1. Storage → `poster-maker/video_templates/` → **Upload file** → `out\catalog\debug_catalog.json` (ghi đè file cũ cùng tên; kiểm cột ngày sửa đã đổi).
2. Console → **Realtime Database** → tab **Data** → mở nút `poster-maker` → `video_template_version`: bấm vào giá trị, **tăng thêm 1**, Enter.
   Chưa có khoá thì bấm **+** ở `poster-maker`, tên `video_template_version`, giá trị `1`.
   Giá trị phải là **số** (`2`), không có dấu ngoặc kép (`"2"` là chuỗi → app đọc lỗi).

Lưu ý: version **dùng chung** cho bản debug và bản chính. Tăng version vì sửa debug thì máy cài bản chính cũng tải lại `catalog.json` một lần, vô hại. Khi phát hành, phải có `catalog.json` bản chính (**không rỗng**) trên Storage **trước** khi tăng version.

### 2b. Bản chính

1. Storage → `poster-maker/video_templates/` → **Upload file** → `out\catalog\catalog.json` (ghi đè file cũ; kiểm ngày sửa đã đổi).
   **Không** upload khi file là `{"templates":[]}` (rỗng → màn List của mọi người trống).
2. Console → **Realtime Database** → tab **Data** → mở nút `poster-maker` → `video_template_version`: bấm vào giá trị, **tăng thêm 1**, Enter.
   Chưa có khoá thì bấm **+** ở `poster-maker`, tên `video_template_version`, giá trị `1`.
   Giá trị phải là **số** (`2`), không có dấu ngoặc kép (`"2"` là chuỗi → app đọc lỗi).

### Thứ tự bắt buộc

Luôn là: template (bước 1) → catalog debug hoặc chính (bước 2) → **tăng version sau cùng** (cả debug lẫn bản chính). Làm ngược thì app thấy version mới nhưng tải phải dữ liệu chưa có (H11).

### Gỡ template lỗi

Bỏ tên khỏi `registry/release.json` (bản chính) hoặc `registry/order.json` (debug) → upload lại catalog → tăng version. **Không** xoá thư mục template trên Storage (máy cũ có thể đang dùng).

## Ảnh mẫu "YOUR POSTER HERE"

Quyết định 27/11/2026: **công cụ tự dựng ảnh mẫu theo đúng tỷ lệ `posterRatio` của từng template** (thay cho cắt Fill một ảnh cố định), để khung tỷ lệ nào cũng đủ viền và không mất chữ:

- Nền trắng; viền đứt nét bo góc màu `#545EF3` chạy sát mép khung (nét, khoảng cách mép, bo góc, độ dài gạch / khoảng hở theo bản thiết kế, quy theo cạnh ngắn của khung, chia đều cho các góc giống nhau).
- Biểu tượng + chữ "YOUR POSTER HERE" đặt giữa, thu vừa (tối đa 76,5% chiều rộng, 56,8% chiều cao, tâm ở 47,6% chiều cao như bản thiết kế 3:4).
- Thông số nằm ở `config.json` → `samplePoster`.

Phần biểu tượng + chữ lấy từ `assets/sample_poster_content.png` (PNG nền trong hoặc nền trắng, **độ phân giải cao**, xin designer). Chưa có file đó thì công cụ cắt tạm từ ảnh tham chiếu `assets/sample_poster_reference.jpg` (850×1134, hơi mờ khi khung lớn) và cảnh báo `temp_sample`; có bản thật thì build lại trước khi publish.

**Ảnh hưởng tới app:** màn Choose Poster (K10.11) đang vẽ ảnh mặc định kiểu Fill; phải đổi sang dựng giống hệt quy tắc trên (hoặc dùng frame `previewFrame` của `video.mp4`, vốn đã có poster mẫu) để List, preview và Choose Poster thống nhất.

## Thư mục

| Đường dẫn | Nội dung | Git |
|---|---|---|
| `menu.bat` | Double-click để mở menu | Có |
| `vtd/` | Mã công cụ (`vtd/menu.py` là menu) | Có |
| `config.json` | Ngưỡng, tham số nén (ước lượng ban đầu, chỉnh sau lô thật đầu tiên) | Có |
| `config.local.json` | Đường dẫn máy riêng (repo app, ffmpeg) | Không |
| `registry/templates/*.json` | Sổ ghi từng template | Có |
| `registry/order.json` | Thứ tự hiển thị (mới lên đầu) | Có |
| `registry/release.json` | Mảng tên template đưa vào `catalog.json` bản chính (chưa có file = rỗng) | Có |
| `registry/pending/*.json` | Ghi đè / góc chọn tay cho video chưa có template (tự xoá khi build xong) | Có |
| `registry/inventory.csv` | Sổ kiểm kê video nguồn (kèm nguồn / giấy phép) | Có |
| `data/locales.txt` | Bản sao danh sách ngôn ngữ của app (dự phòng; lệch thì cảnh báo) | Có |
| `assets/` | Ảnh poster mẫu | Có |
| `input/` | Chỗ bỏ video nguồn (git chỉ giữ `.gitkeep`) | Không |
| `out/` | Kết quả build, file soát, ảnh inspect | Không |
| `out/catalog/` | `catalog.json` + `debug_catalog.json` tự dựng sau mỗi lần dữ liệu đổi | Không |
| `out/pack/video_templates/` | Thumb + preview cho pack PAD (lệnh `pack`) | Không |

## Quy ước toạ độ

`placeholder.json` dùng hệ toạ độ của app: gốc ở góc trên trái của pixel đầu tiên, tâm pixel thứ `i` ở `i + 0.5` (khớp shader: `vVideoUv` 0..1 ↔ 0..width). Bên trong công cụ dùng quy ước OpenCV (tâm pixel ở `i`); chuyển đổi nằm ở `vtd/placeholder.py`.

## Bản đồ code ↔ plan

Muốn biết một đoạn code làm theo quyết định nào thì tra bảng này rồi đọc khối tương ứng trong [VIDEO_TEMPLATE_DATA_PLAN.md](VIDEO_TEMPLATE_DATA_PLAN.md) (D…) hoặc `VIDEO_TEMPLATE_PLAN.md` của app (K…).

| File | Làm gì | Theo |
|---|---|---|
| `vtd/media.py` | ffprobe, đọc frame đã chuẩn hoá (xoay, ≤ 30 fps, frame đầu ở 0), nén H.264 | D2.1, D6.1, D6.6 |
| `vtd/detect.py` | Học màu khung (xanh / trắng), mặt nạ, chọn vùng khung, viền ngoài, khớp 4 đường thẳng hai bước (bỏ điểm lạc), mép ở điểm giữa dải chuyển màu | D4.1–D4.3 (mở rộng khung trắng) |
| `vtd/analyze.py` | Lượt 1: dò mọi frame, nhóm A/B, làm mượt / nội suy, đo viền nhoè → nới khung, `posterRatio`, `previewFrame`, rào chắn | D2.2, D2.4, D4.4–D4.7, D5 |
| `vtd/geometry.py` | Thứ tự góc, kiểm tra lồi, nới khung theo pháp tuyến | D4.3, K2.5 |
| `vtd/compose.py` | Ghép ảnh vào quad đúng công thức shader (coverage = clamp(edgePx + 0.5)), khử hắt sáng xanh | D6.4, D6.5, K2, K3 |
| `vtd/posters.py` | Dựng ảnh mẫu "YOUR POSTER HERE" theo tỷ lệ; poster bàn cờ để soát | D6.2, D6.3 (sửa), D7.2 |
| `vtd/build.py` | Lượt 2 ghép + nén một lần, kiểm tra sau nén, thumb, preview, `placeholder.json`, đặt tên, sổ ghi | D6, D8, D9.1, D1.5, D1.13 |
| `vtd/placeholder.py` | Ghi / đọc / kiểm tra `placeholder.json` (mỗi quad một dòng, ghi lại ra y hệt) | D9.1, D10 A2–A5 |
| `vtd/naming.py`, `vtd/gemini.py` | Quy định tên, gọi AI (Gemini, chuyển model), kiểm tra, tên dự phòng, tạo `name` | D1.4, mục 7.3, D1.5 |
| `vtd/locales.py` | Danh sách ngôn ngữ từ `locales_config.xml` của app, dự phòng bản sao | D9.7 |
| `vtd/review.py` | Trang soát HTML, video giả lập bàn cờ, viền quad, phóng to góc, đồ thị, cảnh báo tự động, đánh dấu đã soát | D7 |
| `vtd/registry.py` | Sổ ghi template, thứ tự hiển thị, sổ kiểm kê | D1.3, D1.12, D2.6, D7.6 |
| `vtd/inspect_cmd.py` | Kiểm kê, phân loại, ảnh 6 frame, báo cáo `out/inspect/index.html`; lỗi một video không dừng cả lô | D2 |
| `vtd/pick.py` | Chọn góc tay ở frame mốc | D4.7 |
| `vtd/retitle.py` | AI đặt lại tên cho template đã build (không build lại) | Thêm sau (xem lịch sử) |
| `vtd/menu.py`, `menu.bat` | Menu chọn bằng số | Thêm sau (xem lịch sử) |

## Lịch sử quyết định và thay đổi

Những chỗ **khác plan ban đầu** hoặc phát sinh khi làm. Người sau đọc mục này trước khi "sửa lại cho đúng plan".

| Ngày | Thay đổi | Lý do / nguồn | Ảnh hưởng |
|---|---|---|---|
| 27/11/2026 | Duyệt toàn bộ D1–D11 | Plan data | Nền tảng của tool |
| 27/11/2026 | Tool đặt ở **thư mục con của repo Support Tool** (không phải repo riêng như D1.8); Python 3.11; sổ ghi JSON, sổ kiểm kê CSV | Dev chọn | Plan gốc vẫn ghi "repo riêng" |
| 27/11/2026 | Toạ độ quad ghi theo **hệ mép pixel** (tâm pixel ở i + 0.5) | Đối chiếu shader trong plan app (K3) | V0 của app cần kiểm lại |
| 27/11/2026 | Tìm mép bằng **pha trộn màu tuyến tính** thay vì ngưỡng "giống xanh" | Thử trên video tổng hợp thấy quad co vào khoảng 0,5 px | Sai số còn khoảng 0,2 px |
| 27/11/2026 | **Ảnh mẫu đổi theo design:** designer gửi ảnh 3:4, nền trắng, viền đứt nét, chữ "YOUR POSTER HERE". Tool **tự dựng ảnh mẫu theo tỷ lệ từng khung** thay vì cắt Fill (sửa D6.2, D6.3) | Ghép Fill vào khung khác 3:4 sẽ cắt mất viền, khung 16:9 mất cả chữ | App **K10.11** (Choose Poster) phải vẽ ảnh mặc định giống hệt; chờ designer gửi bản PNG độ phân giải cao |
| 27/11/2026 | Chữ mẫu **"YOUR POSTER HERE"** thay cho "Your poster will appear here" | Theo ảnh designer | Prompt AI, plan đã sửa |
| 27/11/2026 | AI đặt tên đổi từ **Claude** sang **Gemini** (key free), chuỗi 3 model `gemini-3.8-flash` → `gemini-3.6-flash` → `gemini-3.5-flash-lite`, tự chuyển khi hết hạn mức / quá tải | Dev yêu cầu dùng key tài khoản free; cùng bộ model với tool `populate-templates-meta` | `gemini-3.8-flash` hay quá tải (503), tool tự chuyển sang 3.6 |
| 27/11/2026 | Gọi Gemini qua **REST bằng thư viện chuẩn**, không dùng SDK | Windows Smart App Control trên máy dev chặn DLL của thư viện bên thứ ba (đã gặp với `jiter` của SDK Anthropic, `numpy.random`) | Không cần cài thêm gì cho AI |
| 27/11/2026 | Đặt lại tên bằng AI (mục 9 / `retitle`) **giữ nguyên `name`** | Dev chọn | `name` của template build lúc chưa có AI vẫn theo tên tạm |
| 27/11/2026 | Quy định tên: chỉ cấm **cụm** "Green Screen" (không cấm riêng "Screen", "Green") | Code cũ cấm từng từ, loại oan "Mall Screen" | |
| 27/11/2026 | Quy định tên: tên mẫu chỉ để minh hoạ, **chép nguyên văn bị loại**; AI phải gọi đúng loại vật (lightbox, sign, screen, frame...) | AI trả "Night Street Kiosk" (chép ví dụ) cho một biển hộp đèn | Template `night_street_kiosk_20261127_1440` đã đổi tên hiển thị thành "Night Street Lightbox" |
| 27/11/2026 | Thư mục **`input/`** (không vào git) + **chỉ làm video mới** (nhận ra theo mã băm) | Dev yêu cầu: thêm video thì chỉ làm video mới | `--recheck`, `--rebuild` để làm lại |
| 27/11/2026 | **`menu.bat`** chọn việc bằng số | Dev yêu cầu dễ dùng cho người sau | |
| 27/11/2026 | Ghi sổ khi file đang mở trong Excel thì **chờ** thay vì dừng; lỗi bất ngờ ghi `out\menu_error.log` | Lần chạy thật đầu tiên bị dừng vì `inventory.csv` đang mở trong Excel | Chạy lại mục 2 tự bù phần còn thiếu |
| 27/11/2026 | **Hỗ trợ khung trắng / kem** bên cạnh phông xanh: tự nhận loại khung; khung trắng chọn vùng có hình tứ giác rõ nhất, mặt nạ theo khoảng cách màu Lab; khử hắt sáng chỉ áp dụng cho phông xanh; kiểm tra sót màu ở trang soát theo loại khung | Chạy thật bộ "30 NEW 10.2026": nhiều video khung trắng (vd. `0_Kiosk_Digital`), trái với O2 của plan ("mọi video là vùng xanh") | Cột `key` trong sổ kiểm kê; `overrides.keyColor` |
| 27/11/2026 | **Một video lỗi không dừng cả lô** (inspect, build): ghi lỗi vào sổ (cột `error`), chạy tiếp video kế, tổng kết cuối lô | Chạy thật: lô dừng hẳn ở `0_Kiosk_Digital` | Video lỗi hiện trong báo cáo kiểm kê |
| 27/11/2026 | **Báo cáo kiểm kê HTML** `out/inspect/index.html` (menu mục 10, lệnh `report`) | Dev yêu cầu xem kết quả kiểm kê tổng thể | |
| 27/11/2026 | Khớp cạnh **hai bước** (bỏ điểm lạc rồi khớp lại); điểm lạc ≤ 60% vẫn chấp nhận | `0_Display_Electronics`: cạnh thật thẳng nhưng kính bên cạnh phản chiếu ánh xanh làm vài điểm lệch 6 px, trước chỉ dò được 30/277 frame, nay 244/277 | Ngưỡng `lineInlierPx`, `maxOutlierFrac` trong `config.json` |
| 27/11/2026 | Khung xanh cũng chọn **vùng giống tứ giác nhất** (trước: vùng xanh lớn nhất) | `GettyImages-1347363583`: thảm cỏ lớn hơn tấm khung nên tool học nhầm màu cỏ, không dò được frame nào; nay 337/337 | Không vùng nào giống tứ giác thì vẫn lấy vùng lớn nhất |
| 27/11/2026 | Gọi Gemini: chờ tối đa **60 s** mỗi lượt (trước 180 s), **quá tải 2 lần thì chuyển model** (trước thử 5 lần), in "vẫn đang chờ" mỗi 15 s | Build thật: `gemini-3.8-flash` quá tải, màn hình đứng im nhiều phút như bị treo | `requestTimeoutSec`, `overloadSwitchAfter` |
| 27/11/2026 | Nhóm B làm mượt bằng **đa thức bậc 2 trên cửa sổ 0,5 s** (trước: trung bình Gauss ~1 frame) | `street_billboard` (`0_Setting_Display`): camera zoom, mép nhoè 1–5 px, poster rung tới 1,5 px giữa các frame, 65 frame vượt 0,5 px; nay rung tối đa 0,48 px, 0 frame vượt | `temporal.smoothMethod`, `smoothWindowSec`, `smoothPolyOrder` trong `config.json`; template build trước đó cần build lại |
| 27/11/2026 | Nhóm B **bám góc theo ảnh** (khớp mẫu ảnh quanh 4 góc giữa 2 frame liền nhau) kết hợp bản dò đã làm mượt: độ dịch frame→frame lấy từ bám góc, vị trí tuyệt đối lấy từ bản dò (làm mượt hiệu dò − bám trên 0,5 s để sửa trôi). Trang soát đổi chỉ số "rung" thành **"poster trượt so với viền thật"** (đo trên video gốc) | Sau khi làm mượt mạnh, `street_billboard` vẫn giật: camera trong video gốc rung thật, poster êm còn biển rung theo camera → poster trượt trên biển 2–3 px. Thử đo rung bằng tương quan pha cả vùng: tệ hơn, bỏ. Bám góc: trượt giảm 0,61 → 0,19 px; 3 video chuyển động khác cũng giảm | `temporal.cornerTracking`, `trackFuseWindowSec`; `review.slipPx`; thống kê `cornerTrackedPct` trong sổ ghi |
| 27/11/2026 | Đo viền nhoè: **mốc nền không được âm** | `street_billboard`: viền nhôm hồng tím quanh màn hình có "dư xanh" âm sâu nên pixel trung tính bị tính là ám xanh; viền ám thật 1–2 px nhưng đo 5 px → nới 6 px, poster che hết viền tối + lấn viền nhôm, nhìn lệch / to hơn màn hình. Nay nới 2 px, không sót xanh | Template build trước đó có thể bị nới quá tay, cần build lại |
| 27/11/2026 | **Chống poster nhảy đột ngột:** (1) đoạn dò lỗi nối bằng **đường cong Hermite** giữ vận tốc hai đầu, đầu / cuối video ngoại suy theo vận tốc (trước: nối thẳng, giữ đứng yên rồi giật); (2) bỏ lần bám góc mà một góc dịch khác hẳn 3 góc kia; (3) frame có gia tốc vọt lên mà không được bám góc xác nhận thì nội suy cong lại (cảnh báo `despiked`). (4) Bám góc trên **mặt nạ vùng khung** thay vì ảnh màu; cửa sổ sửa trôi 1 s; chỉ số trượt ở trang soát cũng đo trên mặt nạ | Dev yêu cầu nội suy chống giật. `gettyimages_scene` (quay flycam): lòng khung trơn nên mẫu ảnh quanh góc là nền xa phía sau, thị sai kéo poster lệch khỏi biển. Kết quả: `city_street_lightbox` 45 → 3 frame trượt, `gettyimages_scene` trượt tb 0,80 → 0,60 px | `temporal.trackOutlierPx`, `despike`, `spikeMinPx`, `spikeFactor`, `trackFuseWindowSec` = 1.0 |
| 30/11/2026 | **Nới 1 px cả hai lớp:** tool nới khung cố định 1 px khi ghép poster mẫu (trước: tự tính, thường 2 px, có video 3–6 px); `bleedPx` trong `placeholder.json` = **1** (trước 2, theo D5.5 / K3.9) | Dev yêu cầu; poster nới nhiều trông to hơn màn hình / lệch | **Đổi hợp đồng với app**: app đọc `bleedPx` từ JSON nên chạy được ngay, nhưng plan app (K3.9, mặc định khi thiếu trường = 2) cần sửa cho khớp. Video viền nhoè > 1 px có thể sót xanh: xem cảnh báo `blur_over_expand` / `green_leak` |
| 07/12/2026 | **Bỏ frame lặp nhịp 1/5, đưa về 24 fps:** khi đọc thông số video 30 / 29,97 fps, tool đo độ khác biệt giữa các frame liền nhau; nếu mỗi chu kỳ 5 frame có 1 vị trí gần như không đổi so với frame trước (ở các chu kỳ có chuyển động) thì chuẩn hoá bằng `decimate=cycle=5` → 24 / 23,976 fps, cùng thời lượng | **Nguyên nhân gốc** của poster "giật lag" ở `street_billboard`, `city_lightbox`, `building_wall_sign`, `electronics_scene`: video nguồn quay 24 fps đã bị chuyển lên 30 fps bằng cách nhân đôi 1 frame mỗi 5 frame (đo thẳng file gốc bằng ffmpeg: frame lặp khác frame trước 0,01 so với ~2,6 ở frame thường) → cả cảnh và poster đứng hình 6 lần / giây. Các lần sửa trước (làm mượt, bám góc, nội suy, hạ ngưỡng) không thể hết vì lỗi nằm trong video. Sau sửa: 0–1 frame đứng hình (trước 15–55), trang soát hết cảnh báo đáng kể | Chỉ 4 video trên đổi sang 24 fps (K2.2 cho phép ≤ 30); `normalize.decimatePulldown` và các ngưỡng `pulldown*` trong `config.json`; kiểm kê báo nhóm I. **Nên xin designer bản gốc 24 fps** nếu có |
| 07/12/2026 | Nhóm B: **đường xu hướng mượt** cho từng tọa độ góc (spline bậc 3, 1 điểm uốn mỗi giây, khớp trên kết quả dò thô, lặp trọng số Huber để bỏ qua frame dò sai, bỏ qua frame dò lỗi, ưu tiên góc chọn tay) thay cho làm mượt cục bộ + bám góc. Không khớp nổi (lệch > 2,5 px) thì quay về cách cũ, cảnh báo `trend_fallback` | Dev đề xuất: chuyển động camera làm tọa độ góc đi theo một xu hướng (to dần / nhỏ dần), không lên xuống từng frame. Đo thật: tọa độ góc bản cũ đảo chiều 3–16 lần mỗi video (lắc 0,2–0,7 px) dù cả cảnh chuyển động một chiều; đường xu hướng còn ~0 lần, sát dò thô hơn, và so với chuyển động nền quanh biển (phép đo độc lập) thì bằng hoặc tốt hơn | `temporal.smoothMethod` = `trend`, `trendKnotSec`, `trendMaxResidPx`; đặt `smoothMethod` = `poly` để quay về cách cũ |
| 07/12/2026 | **Sửa lỗi: đường xu hướng chưa từng được dùng.** Khối `else` đặt sai chỗ trong `analyze.py` làm kết quả `trend` bị ghi đè bằng làm mượt Gauss σ = 1 frame + lọc nhảy (Street: 70 frame bị "khử nhảy") | Dev thấy Street vẫn giật qua nhiều lần sửa. Sau sửa: gia tốc poster Street tb 0,56 → 0,014 px/frame², max 2,46 → 0,05; lọc nhảy không còn phải sửa frame nào | Mọi template nhóm B build từ khi bật `trend` cần build lại |
| 07/12/2026 | Nhóm B, bổ sung cho `trend`: (1) khớp cạnh LMedS trên trung vị 12 đoạn (chống điểm lạc do vỡ khối nén khi zoom); (2) trọng số từng góc theo tỷ lệ điểm tốt của 2 cạnh tạo nên góc; (3) **mô hình chung 4 góc**: mỗi frame khớp phép đồng dạng (dịch, phóng, xoay) từ cả 4 góc, góc / trục dò nhiễu (đo bằng độ lên xuống giữa các frame) nặng ít hơn; phần méo riêng từng góc khớp đường xu hướng thưa gấp 3 | Street: cạnh trên / phải vỡ khối khi zoom làm góc trên dò lệch ±5 px. Lệch so với mép dò tương đương cách từng góc riêng (tb 0,51 so với 0,47 px), gia tốc thấp hơn (max 0,05 so với 0,16) | `temporal.trendJoint` (mặc định `true`, đặt `false` để khớp từng góc riêng), `trendResidKnotMul` (3) |
| 07/12/2026 | **Bỏ nới cả hai lớp:** tool không nới khung (`bleed.fixedExpandPx` 1 → 0); `bleedPx` trong `placeholder.json` 1 → **0** | Dev yêu cầu: khe đen giữa vùng xanh và khung biển (1–2 px lúc xa, 3–4 px lúc zoom gần) bị poster trùm mất. Street sau sửa: còn khe đen ở cả 4 góc, không sót điểm xanh rõ; vài điểm ánh xanh nhẹ ở mép khúc cuối | **Đổi hợp đồng với app** lần nữa (plan app K3.9 cần sửa). Mọi template cảnh báo `blur_over_expand` khi viền nhoè ≥ 1 px: soát kỹ sót xanh ở trang soát |
| 07/12/2026 | **Dò mép khung xanh theo độ xanh G − max(R, B)** thay cho chiếu màu giữa hai đầu đường cắt: mức trong lấy sâu 10 px trong vùng xanh, mép = chỗ đầu tiên đi từ trong ra mà độ xanh xuống dưới nửa chừng (dải tìm 10 px trong / 6 px ngoài) | **Nguyên nhân gốc** của poster Street giật ±5 px và trùm khe đen: khe tối quanh màn hình bị ánh xanh hắt lên (xanh lá rất tối), mặt nạ theo sắc độ coi là xanh, cách cũ bắt nhầm mép ngoài của khe (lệch 4,5 px ở frame 160), đổi theo frame và khối nén. Sau sửa: Street dò thô lên xuống tb 0,72 → 0,23 px (max 13,8 → 4,0), mép dò khớp mép xanh đo độc lập ±0,5 px; Downtown không đổi (0,09) | `detect.greenEdgeExcess` (mặc định `true`), `refineInPx`, `refineOutPx`. Khung trắng giữ cách cũ |
| 07/12/2026 | Đường xu hướng: **khớp từng góc riêng, 1 điểm uốn mỗi 0,5 s** (`trendJoint` = false, `trendKnotSec` = 0,5) | Sau khi dò mép sạch, mô hình chung 4 góc làm Downtown lệch khỏi mép (tb 0,56, max 1,46 px — không theo kịp méo phối cảnh); từng góc 0,5 s: Downtown tb 0,22 / max 1,01, Street tb 0,19, gia tốc vẫn nhỏ (max ≤ 0,14 px/frame²) | Mô hình chung 4 góc vẫn giữ trong code, bật lại bằng `trendJoint` = true |
| 07/12/2026 | Build không còn xoá dở thư mục template khi có file đang mở (vd. `video.mp4` mở trong trình xem video): đổi tên thư mục cũ trước, bị khoá thì chờ tối đa 5 phút, bản cũ giữ nguyên | Dev gặp thư mục chỉ còn `video.mp4` sau lỗi WinError 32 | — |
| 07/12/2026 | **Sửa lỗi ghép mất poster ở khung nghiêng phối cảnh mạnh:** `compose.composite` chỉ vẽ ở chỗ w (Z) > 0, mà `getPerspectiveTransform` chuẩn hoá để w dương ở gốc ảnh (0,0); khi đường chân trời của phép biến đổi nằm giữa gốc ảnh và khung thì w âm trên cả khung → không vẽ gì. Nay đổi dấu cả ma trận cho w dương tại tâm khung (kết quả hình không đổi) | `airport_lightbox` frame 0–16 còn nguyên vùng xanh (~120.000 điểm / frame) dù 4 góc dò đúng. Quét mọi template: chỉ mẫu này bị | **Báo bên app:** shader / code dựng ma trận của app cần xử lý giống vậy (chuẩn hoá dấu ma trận theo tâm quad, hoặc không loại pixel theo dấu w), nếu không poster sẽ mất ở các frame này |
| 10/12/2026 | **Template không tiếng:** `video.mp4` không lấy tiếng gốc nữa; kiểm tra sau nén thấy còn tiếng thì dừng (bỏ cảnh báo `av_duration`) | Dev yêu cầu tắt tiếng mọi template. 25 template đã build được bỏ tiếng bằng cách chép nguyên luồng hình (không nén lại, mã băm hình giữ nguyên): 13 mẫu có tiếng, 12 mẫu vốn không tiếng | Thay quyết định O3 (27/11/2026: giữ tiếng gốc) |
| 11/12/2026 | **Tự dựng catalog:** lệnh `catalog` (menu mục 11) + tự dựng lại sau mọi lệnh khi dữ liệu nguồn đổi → `out/catalog/debug_catalog.json` (mọi template đã build) và `catalog.json` (template trong `registry/release.json`, phải đã soát) | Dev yêu cầu: catalog đang dựng tay, cần file sẵn để upload. `videoRatio` = kích thước thật (không chia ước chung), dạng gọn (không thụt lề) theo hợp đồng với app | Thay D9.2 / D9.3 / D9.5 (catalog lúc `publish`, chia ước chung, có xuống dòng). Upload / tăng version vẫn để `publish` |
| 11/12/2026 | **Bản debug không có version:** bỏ khoá `poster-maker/debug_video_template_catalog_version`; app debug chỉ tải `debug_catalog.json` khi máy chưa có catalog (muốn thấy bản mới thì Xoá dữ liệu app). Thêm mục **Cập nhật lên Firebase bằng tay** (Firebase Console) | Dev yêu cầu: chưa có `publish`, cần quy trình upload tay rõ ràng | **Đã thay** ở dòng "Version đổi tên + dùng chung" bên dưới |
| 11/12/2026 | **Đổi đường dẫn Storage:** video template ở `poster-maker/video_templates/` (ngang hàng `templates/`), catalog `poster-maker/video_templates/{catalog,debug_catalog}.json`; pack PAD `video_templates/<name>/` (không appId). Bỏ hẳn đường dẫn cũ (thư mục `video_templates` nằm trong `templates/`) | App nâng assetssdk lên 1.0.6, tự đặt loại tài nguyên `AssetType("video_templates")`. Chưa upload gì nên không cần chuyển dữ liệu | Version: xem dòng dưới |
| 11/12/2026 | **Version đổi tên + dùng chung:** khoá Realtime DB `poster-maker/video_template_version` (tên cũ `video_template_catalog_version`) cho **cả** bản chính và debug, giống `template-version` của template ảnh; upload `debug_catalog.json` xong cũng tăng version. Bỏ quy ước "debug không có version, Xoá dữ liệu app" ở dòng trên | Chốt với app 11/12/2026 | Tăng version vì debug làm máy bản chính tải lại `catalog.json` một lần (vô hại); phát hành phải có `catalog.json` không rỗng trước khi tăng |
| 14/12/2026 | **Lệnh `pack` (menu mục 12):** chép `thumb.webp` + `preview.mp4` theo `debug_catalog.json` (mặc định) / `catalog.json` vào `out/pack/video_templates/<name>/` và `<appRepo>/video_template_pack/src/main/assets/video_templates/<name>/`; mirror chỉ trong `video_templates/`, kiểm đủ file trước khi ghi, `--dry-run` | Dev cần test Play Asset Delivery pack ngay bằng dữ liệu debug, không chờ `publish` | `publish` sau này gọi lại `pack.run(source="release")` |

## Việc còn mở

| Việc | Ai | Ghi chú |
|---|---|---|
| Lệnh **`publish`** (D10, D11): kiểm tra toàn bộ, upload Firebase Storage (catalog đã do tool tự dựng), tăng `video_template_version`, xuất pack | Dev | Cần quyền ghi Storage + Realtime DB. Đường dẫn đã chốt 11/12/2026: `<appId>/video_templates/` (assetssdk 1.0.6), version `<appId>/video_template_version` (chung debug + chính). Phải **chạy `catalog` trước khi upload** và **từ chối `catalog.json` rỗng**. Trong lúc chờ upload tay theo mục [Cập nhật lên Firebase bằng tay](#cập-nhật-lên-firebase-bằng-tay) |
| Xin designer bản gốc 24 fps (không qua chuyển 30 fps) của `0_Setting_Display`, `0_Display_Electronics`, `0_Prores_4444_Setting`, `0_Prores_4444_Electronics` nếu còn; tool đã tự bỏ frame lặp nhưng bản gốc vẫn sạch hơn | Designer | |
| Video khung trắng có nắng chói làm màu biển đổi mạnh (vd. `5962422_Screen_White`) không dò tự động được | Dev | Xem ảnh trong báo cáo kiểm kê; menu mục **6** chọn góc tay ở vài frame mốc rồi build, hoặc ghi Bỏ |
| Bản PNG độ phân giải cao của biểu tượng + chữ "YOUR POSTER HERE" → `assets/sample_poster_content.png`, rồi build lại mọi template (`--rebuild`) | Designer | Hiện cắt tạm từ ảnh 850 px (cảnh báo `temp_sample`) |
| Sửa plan app: **bleedPx = 0** (K3.9, D5.5; app đọc đúng giá trị trong JSON, không tự cộng), K10.11 (ảnh mặc định ở Choose Poster dựng theo quy tắc của tool, không Fill), K16.7 (AI là Gemini), L1 / L3 (trỏ sang plan data) | Dev | `VIDEO_TEMPLATE_PLAN.md` trong repo app chưa sửa |
| Nguồn + giấy phép từng video trong `registry/inventory.csv` | Designer / dev | `publish` sẽ cảnh báo nếu trống |
| Chỉnh ngưỡng trong `config.json` sau lô video thật đầu tiên | Dev | Các ngưỡng hiện là ước lượng ban đầu (D2.8) |
| Có cho phép từ "Video" trong tên không (vd. "Video Wall") | Dev / PO | Plan đang cấm; chưa quyết |
| Báo PO: preview ở màn List im lặng (không tiếng) | Dev | D8, plan data mục 17 |
| Dấu "đã soát" chỉ gắn với 4 file ra; sửa tên / bản dịch không làm mất dấu | | Nên đặt tên xong rồi mới đánh dấu |
