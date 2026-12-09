import json
import shutil
from datetime import datetime
from pathlib import Path

from . import app_repo
from .config import INPUT_DIR, PLAN_FILE, REGISTRY_FILE, STAGING_DIR, Paths
from .plan import file_sha1, final_name, input_fingerprint, scan_input, summarize


class ApplyError(Exception):
    pass


def load_fresh_plan(paths: Paths) -> dict:
    if not PLAN_FILE.exists():
        raise ApplyError("Chưa có kết quả Kiểm tra. Chạy bước Kiểm tra trước.")
    plan = json.loads(PLAN_FILE.read_text(encoding="utf-8"))
    folders, _ = scan_input()
    current = input_fingerprint([f for files in folders.values() for f in files])
    if current != plan["input"]:
        raise ApplyError("Folder input/ đã thay đổi sau lần Kiểm tra. Chạy lại bước Kiểm tra.")
    if file_sha1(paths.category_json) != plan["categoryJsonSha1"]:
        raise ApplyError("art_category.json trong repo app đã thay đổi sau lần Kiểm tra. Chạy lại bước Kiểm tra.")
    if plan["globalErrors"]:
        raise ApplyError("Còn lỗi chung chưa xử lý (xem report). Sửa input/ rồi Kiểm tra lại.")
    blocked = summarize(plan)["categoryBlocked"]
    if blocked:
        raise ApplyError(f"Category bị lỗi tên: {', '.join(blocked)}. Đổi tên folder rồi Kiểm tra lại.")
    if not summarize(plan)["accepted"]:
        raise ApplyError("Không có ảnh hợp lệ nào để thêm.")
    return plan


def apply_plan(plan: dict, paths: Paths) -> dict:
    stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    doc = app_repo.CategoryDocument(paths.category_json)
    original_json = doc.text
    baseline_errors = set(app_repo.audit(paths)[0])
    written: list[Path] = []
    created_dirs: list[Path] = []
    record = {"importedAt": datetime.now().isoformat(timespec="seconds"), "stamp": stamp, "categories": []}

    try:
        for cat in plan["categories"]:
            accepted = [i for i in cat["items"] if i["staged"]]
            if not accepted:
                continue
            target_dir = paths.art_dir / cat["folder"]
            if cat["isNew"]:
                if target_dir.exists() and any(target_dir.iterdir()):
                    raise ApplyError(f'Thư mục "{cat["folder"]}" đã tồn tại trong asset pack dù JSON chưa có.')
                if not target_dir.exists():
                    target_dir.mkdir(parents=True)
                    created_dirs.append(target_dir)
            new_paths, mapping = [], []
            for k, item in enumerate(accepted):
                name = final_name(cat["slug"], stamp, k)
                target = target_dir / name
                if target.exists():
                    raise ApplyError(f'File đã tồn tại: {target}')
                shutil.copyfile(STAGING_DIR / item["staged"], target)
                written.append(target)
                rel = f'{cat["folder"]}/{name}'
                new_paths.append(rel)
                mapping.append({"source": item["source"], "file": rel, "bytes": item["outputBytes"]})
            if cat["isNew"]:
                doc.add_category(cat["name"], cat["folder"], new_paths)
            else:
                block = doc.find(cat["name"])
                if block is None:
                    raise ApplyError(f'Không tìm lại được category "{cat["name"]}" trong JSON.')
                doc.prepend_files(block, new_paths)
            record["categories"].append({
                "name": cat["name"], "folder": cat["folder"], "isNew": cat["isNew"],
                "inputFolder": cat["inputFolder"], "lostFree": cat["lostFree"], "files": mapping,
            })
        doc.save()

        errors = [e for e in app_repo.audit(paths)[0] if e not in baseline_errors]
        if errors:
            raise ApplyError("Kiểm tra sau khi ghi thất bại:\n  " + "\n  ".join(errors[:10]))
    except Exception:
        paths.category_json.write_text(original_json, encoding="utf-8", newline="\n")
        for f in written:
            f.unlink(missing_ok=True)
        for d in created_dirs:
            if d.exists() and not any(d.iterdir()):
                d.rmdir()
        raise

    _append_registry(record)
    _archive_input(plan, stamp)
    return record


def _append_registry(record: dict) -> None:
    REGISTRY_FILE.parent.mkdir(parents=True, exist_ok=True)
    history = json.loads(REGISTRY_FILE.read_text(encoding="utf-8")) if REGISTRY_FILE.exists() else []
    history.append(record)
    REGISTRY_FILE.write_text(json.dumps(history, ensure_ascii=False, indent=2), encoding="utf-8")


def _archive_input(plan: dict, stamp: str) -> None:
    archive = INPUT_DIR / "_imported" / stamp
    archive.mkdir(parents=True, exist_ok=True)
    for cat in plan["categories"]:
        source = INPUT_DIR / cat["inputFolder"]
        if source.exists():
            shutil.move(str(source), str(archive / cat["inputFolder"]))
