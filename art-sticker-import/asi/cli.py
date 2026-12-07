import os
import sys

from . import app_repo
from .config import Paths, load_config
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


COMMANDS = {
    "check": (cmd_check, "Kiểm tra folder trong input/ (chưa ghi gì vào app)"),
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
