import difflib
import hashlib
import json
import re
import shutil
import unicodedata
from datetime import datetime
from pathlib import Path

from . import app_repo, dedupe, imaging
from .config import INPUT_DIR, PLAN_FILE, STAGING_DIR, Paths

IGNORED_FILES = {"thumbs.db", "desktop.ini", ".ds_store"}


def natural_key(text: str) -> list:
    return [int(part) if part.isdigit() else part.lower() for part in re.split(r"(\d+)", text)]


def slugify(name: str) -> str:
    folded = unicodedata.normalize("NFKD", name.replace("đ", "d").replace("Đ", "D"))
    ascii_only = folded.encode("ascii", "ignore").decode()
    return re.sub(r"[^a-z0-9]+", "_", ascii_only.lower()).strip("_")


def final_name(slug: str, stamp: str, index: int) -> str:
    return f"{slug}_{stamp}_{index}.webp"


def file_sha1(path: Path) -> str:
    return hashlib.sha1(path.read_bytes()).hexdigest()


def input_fingerprint(files: list[Path]) -> list[list]:
    return [[f.relative_to(INPUT_DIR).as_posix(), f.stat().st_size, int(f.stat().st_mtime)] for f in files]


def scan_input() -> tuple[dict[str, list[Path]], list[str]]:
    folders, loose = {}, []
    if not INPUT_DIR.is_dir():
        return folders, loose
    for entry in sorted(INPUT_DIR.iterdir(), key=lambda p: natural_key(p.name)):
        if entry.name.startswith((".", "_")):
            continue
        if entry.is_file():
            loose.append(entry.name)
            continue
        files = [p for p in entry.rglob("*")
                 if p.is_file() and p.name.lower() not in IGNORED_FILES and not p.name.startswith(".")]
        folders[entry.name] = sorted(files, key=lambda p: natural_key(p.relative_to(entry).as_posix()))
    return folders, loose


def build_plan(config: dict, paths: Paths, progress=print) -> dict:
    doc = app_repo.CategoryDocument(paths.category_json)
    folders, loose = scan_input()
    festivals = app_repo.festival_keys(paths)
    existing_names = [b.name for b in doc.blocks]
    all_listed = [f for b in doc.blocks for f in b.files]
    progress("Đang đọc dấu vân tay các sticker đã có trong app...")
    pool = dedupe.existing_signatures(paths.art_dir, all_listed)

    if STAGING_DIR.exists():
        shutil.rmtree(STAGING_DIR)
    STAGING_DIR.mkdir(parents=True)

    plan = {
        "checkedAt": datetime.now().isoformat(timespec="seconds"),
        "categoryJsonSha1": file_sha1(paths.category_json),
        "input": [],
        "globalErrors": [f'File "{n}" nằm ngay trong input/: phải để trong folder mang tên category.' for n in loose],
        "categories": [],
    }
    if not folders and not loose:
        plan["globalErrors"].append("Thư mục input/ đang trống. Chép folder sticker của designer vào rồi chạy lại.")

    next_index = doc.next_folder_index()
    batch_pool: dict[str, list[float]] = {}
    free = config["freeCount"]
    all_files = []

    for ci, (input_name, files) in enumerate(folders.items()):
        all_files += files
        block = doc.find(input_name)
        notes = []
        if block:
            name, folder, is_new, old_files = block.name, block.folder, False, list(block.files)
        else:
            name = slugify(input_name).replace("_", " ")
            if name != app_repo.normalize_name(input_name):
                notes.append(("fixed", f'Tên category đổi thành "{name}" (chữ thường, không dấu, '
                                       "giống các category hiện có)."))
            folder = f"{next_index} {name}"
            next_index += 1
            is_new, old_files = True, []
            close = difflib.get_close_matches(name, existing_names, n=2, cutoff=0.75)
            if close:
                notes.append(("warn", f'Chưa có category "{name}" nên sẽ tạo mới. Nếu ý bạn là '
                                      f'{" / ".join(chr(34) + c + chr(34) for c in close)} thì đổi tên folder input cho khớp.'))
            key = app_repo.festival_key(name)
            if key not in festivals:
                near = difflib.get_close_matches(key, list(festivals), n=1, cutoff=0.8)
                if near:
                    notes.append(("warn", f'Tên gần giống lễ hội "{near[0]}" nhưng không khớp: '
                                          "app sẽ không đẩy category này lên đầu theo mùa."))
        slug = slugify(name)
        if not slug:
            notes.append(("block", f'Không tạo được tên file từ "{name}" (cần chữ cái/số Latin).'))

        items = []
        stage_dir = STAGING_DIR / str(ci)
        stage_dir.mkdir()
        for fi, source in enumerate(files):
            progress(f"[{input_name}] {fi + 1}/{len(files)} {source.name}")
            result = imaging.process(source, config)
            item = {
                "source": source.relative_to(INPUT_DIR).as_posix(),
                "originalBytes": result.original_bytes,
                "originalSize": result.original_size,
                "originalFormat": result.original_format,
                "outputSize": result.output_size,
                "outputBytes": len(result.output) if result.output else None,
                "lossless": result.lossless,
                "quality": result.quality,
                "isLight": result.is_light,
                "staged": None,
                "preview": None,
                "issues": [],
            }
            if result.output and not result.blocked:
                sig = dedupe.signature_bytes(result.output)
                for hit in dedupe.find_matches(sig, pool, config)[:3]:
                    result.add(imaging.WARN, f'Trùng với sticker đã có trong app: "{hit}".')
                for hit in dedupe.find_matches(sig, batch_pool, config)[:3]:
                    result.add(imaging.WARN, f'Trùng với ảnh khác trong đợt này: "{hit}".')
                batch_pool[item["source"]] = sig
                staged = stage_dir / f"{len([i for i in items if i['staged']])}.webp"
                staged.write_bytes(result.output)
                item["staged"] = staged.relative_to(STAGING_DIR).as_posix()
            if result.preview_image is not None:
                preview = result.preview_image.copy()
                preview.thumbnail((160, 160))
                preview_path = stage_dir / f"preview_{fi}.png"
                preview.save(preview_path)
                item["preview"] = preview_path.relative_to(STAGING_DIR).as_posix()
            item["issues"] = [[i.level, i.message] for i in result.issues]
            items.append(item)

        accepted = [i for i in items if i["staged"]]
        new_paths = [f"{folder}/{final_name(slug or 'x', '<thoi_gian>', k)}" for k in range(len(accepted))]
        combined = new_paths + old_files
        lost_free = [f for f in old_files[:free] if f not in combined[:free]]
        plan["categories"].append({
            "inputFolder": input_name,
            "name": name,
            "folder": folder,
            "slug": slug,
            "isNew": is_new,
            "oldCount": len(old_files),
            "lostFree": lost_free,
            "notes": [list(n) for n in notes],
            "items": items,
        })

    plan["input"] = input_fingerprint(all_files)
    PLAN_FILE.write_text(json.dumps(plan, ensure_ascii=False, indent=2), encoding="utf-8")
    return plan


def summarize(plan: dict) -> dict:
    items = [i for c in plan["categories"] for i in c["items"]]
    accepted = [i for i in items if i["staged"]]
    return {
        "categories": len(plan["categories"]),
        "newCategories": sum(1 for c in plan["categories"] if c["isNew"]),
        "files": len(items),
        "accepted": len(accepted),
        "blocked": len(items) - len(accepted),
        "warnings": sum(1 for i in items for lv, _ in i["issues"] if lv == imaging.WARN)
                    + sum(1 for c in plan["categories"] for lv, _ in c["notes"] if lv == "warn"),
        "addedBytes": sum(i["outputBytes"] or 0 for i in accepted),
        "categoryBlocked": [c["inputFolder"] for c in plan["categories"]
                            if any(lv == "block" for lv, _ in c["notes"])],
    }
