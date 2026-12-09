# Art Sticker Import

Tool Python thêm art sticker designer gửi vào app **Poster Maker Android**. Tool kiểm tra và tối ưu ảnh, đặt tên chuẩn, ghi vào asset pack `asset_resource` và `art_category.json` trong repo app, rồi gom sẵn file và hướng dẫn để bạn tự cập nhật Firebase Storage.

Tool **không** commit repo app và **không** upload lên Firebase.

## Cài đặt (một lần)

```powershell
cd "C:\Projects\Support Tool\art-sticker-import"
python -m venv .venv
.venv\Scripts\python -m pip install -r requirements.txt
```

Nếu repo PosterMaker không nằm ở `C:/Projects/PosterMaker`, tạo `config.local.json` (không đưa lên git):

```json
{
    "posterMakerRepo": "D:/work/PosterMaker"
}
```

## Cách dùng

1. Checkout đúng nhánh trong repo PosterMaker.
2. Chép folder của designer vào `input/`, **mỗi folder là một category** và tên folder là tên category:
   - Trùng tên category đã có (không phân biệt hoa thường, ví dụ `Christmas`) thì thêm vào category đó.
   - Tên mới thì tạo category mới, chuyển sang chữ thường không dấu (`Tết Nguyên Đán` thành `tet nguyen dan`), folder được đánh số tiếp theo (`39 tet nguyen dan`).
3. Double-click `menu.bat` rồi chọn số:

| Số | Việc | Ghi vào repo app? |
|---|---|---|
| 1 | **Kiểm tra**: xử lý ảnh, mở `out/report/report.html` để soát | Không |
| 2 | **Áp dụng**: ghi ảnh và JSON, gõ `ok` để xác nhận | Có |
| 3 | Mở lại báo cáo kiểm tra | Không |
| 4 | Mở hướng dẫn Firebase của đợt gần nhất | Không |
| 5 | Đối chiếu JSON với asset pack | Không |

4. Review diff trong repo PosterMaker rồi tự commit.
5. Làm theo `out/firebase_upload/<thời gian>/HUONG_DAN_FIREBASE.md`: **chỉ upload ảnh**. Không upload `art_category.json`, vì file đó trên Firebase dùng chung với Banner và Thumbnail.

Muốn bỏ một ảnh thì xoá nó khỏi `input/` rồi chạy lại **Kiểm tra**. Bước Áp dụng từ chối chạy nếu `input/` hoặc `art_category.json` đã đổi sau lần Kiểm tra.

Dòng lệnh: `.venv\Scripts\python asi.py <check|apply|report|firebase|audit>`. Thêm `--no-open` để không tự mở file, `--yes` để bỏ câu xác nhận.

## Tool kiểm tra những gì

Ngưỡng lấy theo 1498 sticker hiện có (cạnh dài tối đa 512px, đa số dưới 15KB, nền trong suốt) và chỉnh được trong `config.json`.

| Loại | Trường hợp | Xử lý |
|---|---|---|
| Lỗi (bỏ qua ảnh) | File hỏng, ảnh động, ảnh trong suốt hoàn toàn | Không thêm |
| Tự sửa | PNG/JPG/CMYK… | Chuyển sang webp RGBA |
| | Cạnh dài > `maxSide` (512) | Thu nhỏ, giữ tỷ lệ |
| | Viền trong suốt thừa ≥ 40% diện tích | Cắt bớt, chừa 4% |
| | File > `maxBytes` (60KB) | Hạ dần quality webp, không dưới `webpQualityFloor` |
| Cảnh báo | Không có nền trong suốt | Vẫn thêm, xem report |
| | Cạnh dài < `minSide` (300) | Vẫn thêm |
| | Vẫn quá nặng sau khi nén | Vẫn thêm |
| | Trùng sticker đã có trong app hoặc trùng ảnh khác trong đợt | Vẫn thêm, report ghi tên file trùng |
| | Tên category mới gần giống category cũ hoặc lễ hội | Gợi ý đổi tên folder |

Report hiện ảnh trước và sau trên nền ô bàn cờ và nền tối (sticker trắng chỉ thấy rõ trên nền tối), kèm nhãn Free/Pro.

## Đặt tên và thứ tự

- Tên file: `<category>_<yyyyMMdd_HHmmss>_<stt>.webp`, ví dụ `christmas_20261207_153000_0.webp`. Giờ lấy lúc chạy Áp dụng.
- Sticker mới được **chèn lên đầu** mảng `files`, giữ thứ tự tên file gốc (`2` trước `10`).
- App cho free `freeCount` (6) sticker đầu mỗi category, nên chèn lên đầu sẽ đẩy sticker free cũ thành Pro. Report và bước Áp dụng liệt kê các sticker bị đổi.
- Category mới được thêm vào cuối JSON. Category khác giữ nguyên từng byte, để diff chỉ có phần thêm.

## Thư mục

| Đường dẫn | Nội dung |
|---|---|
| `input/` | Folder designer gửi. Sau khi Áp dụng được chuyển vào `input/_imported/<thời gian>/` |
| `out/staging/` | Ảnh đã xử lý và `plan.json` của lần Kiểm tra gần nhất |
| `out/report/report.html` | Báo cáo |
| `out/firebase_upload/<thời gian>/` | Ảnh cần upload, cùng cấu trúc với Storage, kèm hướng dẫn |
| `registry/imports.json` | Sổ ghi mỗi đợt: file gốc nào thành tên nào. Commit file này vào repo Support Tool |

`input/` và `out/` không đưa lên git.

## Khi có sự cố

- Áp dụng lỗi giữa chừng: tool tự hoàn tác (khôi phục JSON, xoá ảnh vừa ghi).
- Muốn bỏ một đợt đã áp dụng nhưng chưa commit: chạy `git checkout -- app/src/main/assets/art_category.json` và xoá các file mới trong asset pack (`git status` liệt kê chúng).
