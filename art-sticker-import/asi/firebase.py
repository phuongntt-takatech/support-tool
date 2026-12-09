import shutil
from pathlib import Path

from . import app_repo
from .config import FIREBASE_DIR, Paths

GUIDE_NAME = "HUONG_DAN_FIREBASE.md"


def stage_upload(record: dict, paths: Paths, config: dict) -> Path:
    root = config["firebaseRoot"]
    bucket = app_repo.storage_bucket(paths)
    base = FIREBASE_DIR / record["stamp"]
    art_base = base / root / "art"
    if base.exists():
        shutil.rmtree(base)

    for cat in record["categories"]:
        for f in cat["files"]:
            target = art_base / f["file"]
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(paths.art_dir / f["file"], target)

    guide = base / GUIDE_NAME
    guide.write_text(_guide(record, base, root, bucket), encoding="utf-8")
    return guide


def latest_guide() -> Path | None:
    if not FIREBASE_DIR.is_dir():
        return None
    guides = sorted(FIREBASE_DIR.glob(f"*/{GUIDE_NAME}"))
    return guides[-1] if guides else None


def _guide(record: dict, base: Path, root: str, bucket: str) -> str:
    local = str(base).replace("/", "\\")
    gs = f"gs://{bucket}/{root}"
    stamp = record["stamp"]
    total = sum(len(c["files"]) for c in record["categories"])
    lines = [
        f"# Cập nhật Firebase Storage cho đợt sticker {stamp}",
        "",
        f"Tool **không** tự upload. Đợt này có {total} ảnh mới, **chỉ upload ảnh, không upload JSON**.",
        f"Ảnh cần upload nằm sẵn trong: `{local}`",
        f"(cấu trúc thư mục giống hệt trên Storage, bucket `{bucket}`).",
        "",
        "## Vì sao phải upload ảnh",
        "",
        "User chưa tải xong asset pack `asset_resource` (lần mở app đầu tiên, mạng yếu, bản cài từ",
        "Android Studio) sẽ lấy ảnh từ Storage. Thiếu ảnh thì thumbnail trắng, bấm vào báo lỗi.",
        "",
        "## Vì sao KHÔNG upload art_category.json",
        "",
        f"`{root}/json_database/art/art_category.json` dùng chung cho Poster, Banner và Thumbnail",
        "(cả ba đọc nó làm dự phòng khi JSON trong APK rỗng). Ghi đè bằng bản của Poster sẽ đổi danh",
        "mục art của hai app kia. Poster không cần file này vì JSON trong APK luôn được ưu tiên.",
        "Chỉ cập nhật khi team đã thống nhất file này thuộc về app nào.",
        "",
        "Upload ảnh vào thư mục dùng chung là an toàn: chỉ thêm file mới (tên có mã thời gian, không",
        "đè file nào), và Banner/Thumbnail không liệt kê các file này nên không hiện ra.",
        "",
        "## Cách 1: Firebase Console (bấm chuột)",
        "",
        "1. Mở Firebase Console → project của app → **Storage**.",
        f"2. **Upload ảnh**, với từng folder dưới đây vào `{root}/art/<folder>/`:",
    ]
    for cat in record["categories"]:
        kind = "folder MỚI: bấm *Create folder*, gõ đúng tên (có dấu cách)" if cat["isNew"] else "folder đã có"
        lines.append(f"   - `{cat['folder']}` ({kind}): upload {len(cat['files'])} file từ "
                     f"`{local}\\{root}\\art\\{cat['folder']}`")
    lines += [
        f"3. **Kiểm tra**: mở lại từng folder ở bước 2, thấy đủ các file có `{stamp}` trong tên.",
        "",
        "## Cách 2: dòng lệnh gcloud (PowerShell)",
        "",
        "Cần đăng nhập trước bằng `gcloud auth login` với tài khoản có quyền ghi Storage.",
        "",
        "Upload ảnh (mỗi folder một lệnh):",
        "",
    ]
    for cat in record["categories"]:
        lines += [
            "```powershell",
            f'gcloud storage cp "{local}\\{root}\\art\\{cat["folder"]}\\*" "{gs}/art/{cat["folder"]}/"',
            "```",
            "",
        ]
    lines += ["Kiểm tra:", ""]
    for cat in record["categories"]:
        lines += [
            "```powershell",
            f'gcloud storage ls "{gs}/art/{cat["folder"]}/" | Select-String "{stamp}"',
            "```",
            "",
        ]
    new_folders = [c["folder"] for c in record["categories"] if c["isNew"]]
    lines += [
        "## Lưu ý",
        "",
        "- Tên folder có dấu cách và phân biệt hoa thường: gõ sai một ký tự là app không tìm thấy ảnh.",
        "- User chỉ thấy sticker mới khi cài bản app có JSON mới (JSON nằm trong APK).",
    ]
    if new_folders:
        lines.append(f"- Folder mới {', '.join(new_folders)} nằm trong `{root}/art/` dùng chung: báo team "
                     "Banner/Thumbnail để lần sau họ không đánh trùng số folder.")
    return "\n".join(lines) + "\n"
