import os
import sys

from . import app_repo
from .config import Paths, load_config
from .apply import ApplyError, apply_plan, load_fresh_plan
from .firebase import latest_guide, stage_upload
from .plan import build_plan, summarize
from .report import build_report


def _paths_or_exit() -> tuple[dict, Paths]:
    config = load_config()
    paths = Paths(config)
    problems = paths.check()
    if problems:
        for p in problems:
            print(f"[LỖI] {p}")
        print("Sửa posterMakerRepo trong config.local.json (xem README) rồi chạy lại.")
        sys.exit(1)
    return config, paths


def cmd_audit() -> int:
    _, paths = _paths_or_exit()
    errors, warnings = app_repo.audit(paths)
    for e in errors:
        print(f"[LỖI] {e}")
    for w in warnings:
        print(f"[CẢNH BÁO] {w}")
    if not errors and not warnings:
        doc = app_repo.CategoryDocument(paths.category_json)
        total = sum(len(b.files) for b in doc.blocks)
        print(f"OK: {len(doc.blocks)} category, {total} sticker, JSON và asset pack khớp nhau.")
    return 1 if errors else 0


def _open(path) -> None:
    if os.name == "nt" and "--no-open" not in sys.argv:
        os.startfile(path)


def cmd_check() -> int:
    config, paths = _paths_or_exit()
    format_problems = app_repo.CategoryDocument(paths.category_json).format_problems()
    if format_problems:
        for p in format_problems:
            print(f"[LỖI] {p}")
        return 1
    plan = build_plan(config, paths)
    report = build_report(plan, config)
    s = summarize(plan)
    print(f"\nKiểm tra xong: {s['categories']} category ({s['newCategories']} mới), {s['files']} ảnh, "
          f"sẽ thêm {s['accepted']}, bị loại {s['blocked']}, {s['warnings']} cảnh báo, "
          f"asset pack tăng {s['addedBytes'] / 1024:.1f}KB.")
    for err in plan["globalErrors"]:
        print(f"[LỖI] {err}")
    print(f"Báo cáo: {report}")
    _open(report)
    return 0


def cmd_apply() -> int:
    config, paths = _paths_or_exit()
    try:
        plan = load_fresh_plan(paths)
    except ApplyError as e:
        print(f"[LỖI] {e}")
        return 1
    s = summarize(plan)
    print(f"\nSẽ ghi vào {paths.repo}:")
    for cat in plan["categories"]:
        accepted = [i for i in cat["items"] if i["staged"]]
        if not accepted:
            continue
        kind = "category MỚI" if cat["isNew"] else f"thêm vào đầu ({cat['oldCount']} sticker cũ)"
        warns = sum(1 for i in accepted for lv, _ in i["issues"] if lv == "warn")
        print(f"  - {cat['folder']}: {len(accepted)} sticker, {kind}"
              + (f", {warns} cảnh báo" if warns else ""))
        if cat["lostFree"]:
            print(f"      ! {len(cat['lostFree'])} sticker đang free sẽ thành Pro: {', '.join(cat['lostFree'])}")
    if s["blocked"]:
        print(f"  ({s['blocked']} ảnh lỗi sẽ bị bỏ qua)")
    print(f"Asset pack tăng {s['addedBytes'] / 1024:.1f}KB. Repo app KHÔNG được commit, bạn tự review diff.")
    if "--yes" not in sys.argv:
        if input('Gõ "ok" để áp dụng: ').strip().lower() != "ok":
            print("Đã huỷ, chưa ghi gì.")
            return 0
    try:
        record = apply_plan(plan, paths)
    except ApplyError as e:
        print(f"[LỖI] {e}\nĐã hoàn tác, repo app giữ nguyên như trước.")
        return 1
    total = sum(len(c["files"]) for c in record["categories"])
    print(f"\nXong: đã thêm {total} sticker (mã thời gian {record['stamp']}). JSON và asset pack khớp nhau.")
    print("Folder input đã chuyển vào input/_imported/" + record["stamp"])
    guide = stage_upload(record, paths, config)
    print(f"Firebase: tool KHÔNG tự upload. Làm theo hướng dẫn: {guide}")
    _open(guide.parent)
    _open(guide)
    return 0


def cmd_report() -> int:
    from .config import REPORT_DIR
    report = REPORT_DIR / "report.html"
    if not report.exists():
        print("Chưa có báo cáo. Chạy bước Kiểm tra trước.")
        return 1
    _open(report)
    return 0


def cmd_firebase() -> int:
    guide = latest_guide()
    if guide is None:
        print("Chưa có đợt import nào. Hướng dẫn Firebase được tạo sau bước Áp dụng.")
        return 1
    print(f"Hướng dẫn gần nhất: {guide}")
    _open(guide.parent)
    _open(guide)
    return 0


COMMANDS = {
    "check": (cmd_check, "Kiểm tra folder trong input/ (chưa ghi gì vào app)"),
    "apply": (cmd_apply, "Áp dụng: ghi sticker vào asset pack + JSON"),
    "report": (cmd_report, "Mở lại báo cáo kiểm tra gần nhất"),
    "firebase": (cmd_firebase, "Mở hướng dẫn upload Firebase của đợt gần nhất"),
    "audit": (cmd_audit, "Đối chiếu JSON với asset pack"),
}


def cmd_menu() -> int:
    items = list(COMMANDS.items())
    while True:
        print("\n=== Art Sticker Import ===")
        for i, (_, (_, label)) in enumerate(items, 1):
            print(f"  {i}. {label}")
        print("  0. Thoát")
        choice = input("Chọn số: ").strip()
        if choice == "0":
            return 0
        if choice.isdigit() and 1 <= int(choice) <= len(items):
            items[int(choice) - 1][1][0]()
        else:
            print("Lựa chọn không hợp lệ.")


def main(argv: list[str]) -> int:
    command = argv[1] if len(argv) > 1 else "menu"
    if command == "menu":
        return cmd_menu()
    if command not in COMMANDS:
        print(f"Lệnh không hợp lệ: {command}. Các lệnh: menu, {', '.join(COMMANDS)}")
        return 2
    return COMMANDS[command][0]()
