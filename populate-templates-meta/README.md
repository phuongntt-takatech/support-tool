# Tool metadata tìm kiếm và dịch chữ cho template Poster Maker

Thư mục này có **hai công cụ dùng chung một menu**:

- **Tìm kiếm template:** sinh metadata để người dùng tìm thấy template. Hướng dẫn ngay bên dưới.
- **Dịch chữ trong template:** dịch chữ trên poster ra 43 ngôn ngữ. Xem [Dịch chữ trong template](#dịch-chữ-trong-template).

Cài đặt một lần là dùng được cả hai.

Mỗi template trong app cần có metadata (tên, màu, phong cách, tags, bản dịch 18 ngôn ngữ) thì người dùng mới tìm thấy. Tool này **tìm những template còn thiếu metadata, sinh bằng AI, rồi đẩy lên Firebase**.

Template đã có metadata trên Firebase debug được **tự bỏ qua**. Bạn mới lấy tool về cũng chỉ làm phần còn thiếu, không phải làm lại từ đầu.

## Có template mới thì làm gì?

Double-click **`menu.bat`**, chọn **1. Tìm kiếm template**, rồi chọn lần lượt **1 → 2 → 3 → 4**:

| Bước | Chọn | Việc xảy ra | Bạn cần làm |
|---|---|---|---|
| Kiểm tra | **1** | Đếm template chưa có metadata | Xem dòng `Templates without metadata`. Bằng **0** là xong, không cần làm tiếp |
| Sinh | **2** | AI sinh metadata, lưu vào file draft trên máy. **Chưa ghi lên Firebase** | Nhấn Enter để làm tất cả, hoặc gõ tên một category. Chờ chạy xong |
| Soát | **3** | Mở báo cáo trên trình duyệt | Xem tên, màu có hợp với ảnh không, chú ý thẻ có chữ đỏ. Xem [Soát những gì](#soát-những-gì) |
| Publish | **4** | Ghi lên Firebase **debug** | Gõ `PUBLISH DEBUG` để xác nhận |

Xong thì chọn lại **1** để chắc chắn còn thiếu 0, rồi thử tìm kiếm trên app bản debug.

> **Mỗi lúc chỉ một người chạy bước 2 đến 4.** Kết quả chưa publish chỉ nằm trên máy bạn; người khác không thấy nên sẽ sinh trùng.

## Cài đặt (chỉ lần đầu)

1. Cài **Node.js 22 trở lên**: https://nodejs.org
2. Xin người phụ trách file **`sa.json`** (khoá Firebase debug), chép vào thư mục này.
3. Double-click **`menu.bat`**. Lần đầu tool tự cài thư viện, tạo file `.env` và mở bằng Notepad.
4. Điền `.env` rồi lưu:

   | Dòng | Điền gì |
   |---|---|
   | `FIREBASE_DB_URL`, `FIREBASE_STORAGE_BUCKET` | Hỏi người phụ trách |
   | `GEMINI_API_KEY` | Khoá của bạn, tạo tại [Google AI Studio](https://aistudio.google.com/apikey) |
   | `GEMINI_MODEL` | Model Gemini chính, ví dụ `gemini-3.8-flash` |
   | `GEMINI_FALLBACK_MODELS` | Model dự phòng khi hết quota, ví dụ `gemini-3.6-flash,gemini-3.5-flash-lite` |
   | `PREVIEW_ROOT` | Thư mục ảnh preview trong source app trên máy bạn, để báo cáo hiện ảnh. Sai đường dẫn thì báo cáo vẫn có, chỉ thiếu ảnh |

   Các dòng khác giữ nguyên.
5. Quay lại menu, chọn **1. Tìm kiếm template**, rồi chọn **1**. Thấy số template là đã cài xong; thiếu gì thì menu sẽ báo.

`sa.json` và `.env` là **bí mật**: không commit, không gửi qua chat hay email.

## Menu

Mở menu, chọn công cụ trước:

```text
  1. Tìm kiếm template: sinh tên, màu, từ khoá để người dùng tìm thấy template
  2. Dịch chữ trong template: dịch chữ trên poster ra 43 ngôn ngữ
  0. Thoát
```

**1. Tìm kiếm template** (các mục được nhắc trong file này đều nằm ở đây)

```text
  1. Kiểm tra: còn template nào chưa có metadata
  2. Sinh metadata cho template còn thiếu (hoặc chạy tiếp phần đang dở)
  3. Xem báo cáo để soát
  4. Publish lên DEBUG
  5. Thử lại các template bị lỗi
  6. Mở thư mục kết quả (draft.json, báo cáo)
  7. Publish draft lên PRODUCTION (chỉ Reviewer)
  0. Quay lại chọn công cụ
```

Dòng `Draft:` ở đầu cho biết bạn đang ở bước nào. Chỉ mục **4** và **7** ghi lên Firebase, và luôn hỏi xác nhận trước.

**2. Dịch chữ trong template**

```text
  1. Xem còn template nào chưa dịch đủ (không gọi Gemini)
  2. Dịch hết phần còn thiếu (chạy lại để làm tiếp)
  3. Gửi lại phần lỗi hoặc còn tiếng Anh
  4. Tạo và mở báo cáo để soát
  5. Nhập bản sửa tải từ báo cáo
  6. Xem trước phần sẽ đẩy lên DEBUG (không ghi gì)
  7. Đẩy bản dịch lên DEBUG
  8. Chỉ dịch nốt template đang dở (không làm template mới)
  0. Quay lại chọn công cụ
```

Chỉ mục **7** ghi lên Firebase debug, và cũng hỏi xác nhận trước. Cách dùng: [Dịch chữ trong template](#dịch-chữ-trong-template).

## Soát những gì

- **Tên** có đúng nội dung poster không.
- **Ô màu** dưới ảnh có khớp màu chính của poster không.
- **Chữ đỏ** là chỗ tool nghi ngờ, ví dụ `duplicate-name` (trùng tên), `missing-translations:vi` (thiếu bản dịch). Ý nghĩa từng cờ: [TECHNICAL.md](TECHNICAL.md#đọc-báo-cáo).

Cần sửa thì chọn **6**, mở `draft.json`, tìm theo tên zip và sửa. Không đổi `collectionKey`, `zip`, `encodedZip`. Lưu lại rồi chọn **3** để xem lại.

## Gặp chuyện này thì làm gì?

| Tình huống | Cách xử lý |
|---|---|
| Hết quota Gemini | Phần đã làm đã được lưu. Sau khoảng 15h (giờ Việt Nam) có quota mới, chọn **2** để chạy tiếp |
| Không biết đang chạy tới đâu | Xem dòng `[12/70 (17%), còn khoảng 15 phút]` mới nhất. Lúc chờ Gemini, tool báo `vẫn đang chạy` mỗi 30 giây; bị giới hạn thì báo bao lâu nữa thử lại |
| Muốn dừng giữa chừng | Bấm Ctrl+C. Lần sau chọn **2** để chạy tiếp |
| Có dòng `FAILED` | Chọn **5** để thử lại các template lỗi |
| Publish xong vẫn thiếu vài bản dịch | Chọn **2** lần nữa: tool chỉ dịch phần còn thiếu |
| Template đổi nội dung nhưng giữ tên zip cũ | Tool không tự nhận ra. Phải sinh lại bằng [lệnh `--force`](TECHNICAL.md#chạy-tiếp-và-làm-lại) |
| `Gemini model check failed` | Sai tên model hoặc sai khoá: sửa `GEMINI_MODEL`, `GEMINI_API_KEY` trong `.env` |
| Lỗi khác | Xem [Xử lý sự cố](TECHNICAL.md#xử-lý-sự-cố) |

## Dịch chữ trong template

Tool dịch chữ trên poster ra **43 ngôn ngữ**. Bản dịch lưu trên máy trước, chỉ lên Firebase debug khi bạn chọn đẩy.

Mở menu, chọn **2. Dịch chữ trong template**, rồi làm lần lượt **2 → 4 → 5 → 7**:

| Bước | Chọn | Việc xảy ra | Bạn cần làm |
|---|---|---|---|
| Dịch | **2** | AI đọc hiểu poster, dịch, rồi tự kiểm tra. Lưu vào bản nháp trên máy | Gõ tên một category, hoặc nhấn Enter để làm tất cả |
| Soát | **4** | Mở báo cáo trên trình duyệt | Xem poster **Bị chặn** trước, rồi tới **AI nghi lỗi**. Sửa thẳng trong báo cáo, bấm **Tải bản sửa** |
| Nhập bản sửa | **5** | Lưu các chữ bạn đã sửa vào bản nháp | Kéo file vừa tải vào cửa sổ menu. Không sửa gì thì bỏ qua bước này |
| Xem trước | **6** | Đếm số poster sẽ đẩy của từng category, không ghi gì | Xem cột `Để lại` và các poster cần chú ý |
| Đẩy lên | **7** | Ghi lên Firebase **debug** | Gõ `PUBLISH DEBUG` để xác nhận. Nên thử một category nhỏ rồi mở app xem trước |

Mục **1** xem còn bao nhiêu template chưa dịch. Mục **3** gửi lại các chỗ lỗi. Mục **8** chỉ dịch nốt template đang dở, không bắt đầu template mới.

### Đọc báo cáo dịch

| Nhãn | Nghĩa là | Có đẩy lên được không |
|---|---|---|
| **Bị chặn** | Chắc chắn sai: thiếu chữ, mất số, sai hệ chữ, sai số dòng, chữ khác với bóng của nó. Báo cáo ghi rõ lý do và cách sửa | Không, cho tới khi sửa xong |
| **AI nghi lỗi** | AI kiểm tra thấy có thể chưa ổn. Có khi báo nhầm | Có |
| **Cảnh báo** | Nên xem qua, ví dụ bản dịch dài hơn bản gốc nhiều | Có |
| **Đổi font** | Font gốc không vẽ được chữ của ngôn ngữ đó nên tool chọn font khác trong app | Có |

### Cần biết

- **Tool không dịch:** số điện thoại, web, email, địa chỉ đường phố, Lorem ipsum và chữ trang trí.
- **Bạn sửa rồi thì tool giữ nguyên**, lần chạy sau không dịch đè lên.
- **Đẩy lên không ghi đè:** ngôn ngữ nào của poster đã có trên Firebase thì được giữ nguyên. Muốn thay phải dùng lệnh [`--replace`](TECHNICAL.md#tool-dịch-chữ-trong-template-đẩy-lên-debug).
- **Từ dùng thống nhất** (ví dụ "Happy Hour") nằm trong `lib/translate/data/glossary.json`, sửa ở đó thì các lần dịch sau sẽ theo.
- **Đừng nhập bản sửa khi đang dịch**, vì cả hai cùng ghi vào bản nháp.
- Báo cáo không tự cập nhật: sau khi dịch thêm hoặc nhập bản sửa, chọn lại **4**.

## Đưa lên bản chính (production)

Phần này chỉ áp dụng cho metadata tìm kiếm. Bản dịch chữ trong template hiện chỉ có trên debug.

Người chạy bổ sung template **không cần làm bước này**; người phụ trách sẽ đưa dữ liệu debug sang bản chính.

Lưu ý cho người phụ trách: mục **7** chỉ đẩy các template **có trong draft trên máy đang chạy**, không chép toàn bộ dữ liệu debug. Chi tiết: [TECHNICAL.md](TECHNICAL.md#reviewer-production).

---

Dòng lệnh, cấu trúc Firebase, cách sinh metadata và phần dành cho dev: [TECHNICAL.md](TECHNICAL.md).
