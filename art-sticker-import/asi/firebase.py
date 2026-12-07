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
    json_dir = base / root / "json_database" / "art"
    json_dir.mkdir(parents=True, exist_ok=True)

    for cat in record["categories"]:
        for f in cat["files"]:
            target = art_base / f["file"]
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(paths.art_dir / f["file"], target)
    shutil.copyfile(paths.category_json, json_dir / "art_category.json")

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
        f"Tool **không** tự upload. Đợt này có {total} ảnh mới và 1 file JSON.",
        f"Mọi file cần upload nằm sẵn trong: `{local}`",
        f"(cấu trúc thư mục giống hệt trên Storage, bucket `{bucket}`).",
        "",
        "## Vì sao phải upload",
        "",
        "- **Ảnh**: user chưa tải xong asset pack `asset_resource` (lần mở app đầu tiên, mạng yếu,",
        "  bản cài từ Android Studio) sẽ lấy ảnh từ Storage. Thiếu ảnh thì thumbnail trắng, bấm vào báo lỗi.",
        "- **JSON**: app chỉ đọc bản trên Firebase khi JSON trong APK hỏng/rỗng. Vẫn nên upload để",
        "  hai bản giống nhau.",
        "",
        "## Thứ tự bắt buộc: ảnh trước, JSON sau",
        "",
        "JSON liệt kê các ảnh mới. Nếu upload JSON trước mà ảnh chưa lên thì sẽ có lúc JSON",
        "trỏ tới file chưa tồn tại.",
        "",
        "## Cách 1: Firebase Console (bấm chuột)",
        "",
        "1. Mở Firebase Console → project của app → **Storage**.",
        f"2. **Sao lưu JSON cũ**: vào `{root}/json_database/art/`, bấm vào `art_category.json` → Download,",
        "   cất bản tải về (đổi tên kèm ngày) phòng khi cần quay lại.",
        f"3. **Upload ảnh**, với từng folder dưới đây vào `{root}/art/<folder>/`:",
    ]
    for cat in record["categories"]:
        kind = "folder MỚI: bấm *Create folder*, gõ đúng tên (có dấu cách)" if cat["isNew"] else "folder đã có"
        lines.append(f"   - `{cat['folder']}` ({kind}): upload {len(cat['files'])} file từ "
                     f"`{local}\\{root}\\art\\{cat['folder']}`")
    lines += [
        f"4. **Upload JSON**: vào `{root}/json_database/art/`, upload `art_category.json` từ",
        f"   `{local}\\{root}\\json_database\\art` (ghi đè file cũ).",
        f"5. **Kiểm tra**: mở lại từng folder ở bước 3, thấy đủ các file có `{stamp}` trong tên.",
        "",
        "## Cách 2: dòng lệnh gcloud (PowerShell)",
        "",
        "Cần đăng nhập trước bằng `gcloud auth login` với tài khoản có quyền ghi Storage.",
        "",
        "Sao lưu JSON cũ:",
        "",
        "```powershell",
        f'gcloud storage cp "{gs}/json_database/art/art_category.json" "{local}\\backup_firebase_art_category.json"',
        "```",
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
    lines += [
        "Upload JSON (sau khi ảnh đã lên đủ):",
        "",
        "```powershell",
        f'gcloud storage cp "{local}\\{root}\\json_database\\art\\art_category.json" '
        f'"{gs}/json_database/art/art_category.json"',
        "```",
        "",
        "Kiểm tra:",
        "",
    ]
    for cat in record["categories"]:
        lines += [
            "```powershell",
            f'gcloud storage ls "{gs}/art/{cat["folder"]}/" | Select-String "{stamp}"',
            "```",
            "",
        ]
    lines += [
        "## Lưu ý",
        "",
        "- Tên folder có dấu cách và phân biệt hoa thường: gõ sai một ký tự là app không tìm thấy ảnh.",
        "- User chỉ thấy sticker mới khi cài bản app có JSON mới (JSON nằm trong APK).",
        "- Muốn quay lại: upload lại bản JSON đã sao lưu ở bước 2; các ảnh mới để nguyên cũng không sao.",
    ]
    return "\n".join(lines) + "\n"
