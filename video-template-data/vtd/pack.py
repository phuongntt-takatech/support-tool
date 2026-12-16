"""Cập nhật pack (thêm 14/12/2026): chép thumb.webp + preview.mp4 vào Play Asset Delivery pack `video_template_pack`.

Nguồn danh sách: out/catalog/debug_catalog.json (--source debug, mặc định) hoặc catalog.json (--source release,
rỗng thì dừng). Đích luôn có out/pack/video_templates/<name>/; có `appRepo` trong config.local.json thì chép thêm vào
<appRepo>/video_template_pack/src/main/assets/video_templates/<name>/ (module phải có sẵn, không tự tạo).

Đường dẫn trong pack là `video_templates/<name>/<file>` (không appId, không zip): assetssdk tìm file theo đường dẫn
tương đối này. Đồng bộ kiểu mirror CHỈ trong thư mục video_templates/ của đích: xoá thư mục template không còn trong
catalog, ghi đè file đã đổi, không đụng file nào khác. Kiểm tra hết trước khi ghi: thiếu file → báo lỗi, không ghi gì.

Lệnh `publish` sau này gọi lại `run(source="release")`.
"""
from __future__ import annotations

import filecmp
import shutil
import sys
from pathlib import Path

from .catalog import CATALOG_DIR, DEBUG_FILE, MAIN_FILE, NAME_RE
from .config import OUT, cfg, templates_out
from .util import log, read_json

PACK_FILES = ("thumb.webp", "preview.mp4")
PACK_SUBDIR = "video_templates"
APP_PACK_MODULE = "video_template_pack"
PREVIEW_WARN_MB = 0.6
PACK_WARN_MB = 50.0


class PackError(Exception):
    pass


def _names(source: str) -> list[str]:
    fn = DEBUG_FILE if source == "debug" else MAIN_FILE
    p = CATALOG_DIR / fn
    if not p.exists():
        raise PackError(f"Chưa có {p} — chạy `vtd.py catalog` trước")
    names = [t["name"] for t in read_json(p).get("templates", [])]
    if not names:
        if source == "release":
            raise PackError(f"{fn} rỗng (chưa có template nào trong registry/release.json) — không cập nhật pack bản chính")
        raise PackError(f"{fn} rỗng — không có gì để đưa vào pack")
    bad = [n for n in names if not NAME_RE.match(n)]
    if bad or len(set(names)) != len(names):
        raise PackError(f"{fn} có tên sai mẫu hoặc trùng: {', '.join(bad) or 'trùng tên'}")
    return names


def _targets() -> list[Path]:
    out = [OUT / "pack" / PACK_SUBDIR]
    repo = cfg().app_repo
    if repo:
        module = repo / APP_PACK_MODULE
        if not module.is_dir():
            raise PackError(f"Không thấy module {module} trong repo app (appRepo trong config.local.json) — "
                            f"tool không tự tạo module")
        out.append(module / "src" / "main" / "assets" / PACK_SUBDIR)
    return out


def _plan(dst_root: Path, names: list[str]) -> tuple[list, list, list]:
    """(thêm, ghi đè, xoá thư mục) cho một đích."""
    add, upd = [], []
    for n in names:
        for f in PACK_FILES:
            src, dst = templates_out() / n / f, dst_root / n / f
            if not dst.exists():
                add.append((src, dst))
            elif not filecmp.cmp(src, dst, shallow=False):
                upd.append((src, dst))
    keep = set(names)
    rm = sorted(d for d in dst_root.iterdir() if d.is_dir() and d.name not in keep) if dst_root.exists() else []
    return add, upd, rm


def run(source: str = "debug", dry_run: bool = False, quiet_plan: bool = False) -> bool:
    """Trả True nếu thành công (hoặc dry-run không lỗi)."""
    try:
        names = _names(source)
        missing = [f"{n}/{f}" for n in names for f in PACK_FILES if not (templates_out() / n / f).is_file()]
        if missing:
            raise PackError("Thiếu file trong out/templates/ (không ghi gì):\n    " + "\n    ".join(missing))
        targets = _targets()
    except PackError as e:
        log(f"!! Pack: {e}")
        return False

    log(f"Pack từ {DEBUG_FILE if source == 'debug' else MAIN_FILE}: {len(names)} template"
        + (" (chạy thử, không ghi gì)" if dry_run else ""))
    for root in targets:
        add, upd, rm = _plan(root, names)
        log(f"  Đích {root}: thêm {len(add)} file, ghi đè {len(upd)} file, xoá {len(rm)} thư mục")
        if not quiet_plan:
            for _, d in add:
                log(f"    + {d.relative_to(root)}")
            for _, d in upd:
                log(f"    ~ {d.relative_to(root)}")
            for d in rm:
                log(f"    - {d.name}/")
        if dry_run:
            continue
        for src, dst in add + upd:
            dst.parent.mkdir(parents=True, exist_ok=True)
            tmp = dst.with_name(dst.name + ".tmp")
            shutil.copyfile(src, tmp)
            tmp.replace(dst)
        for d in rm:
            shutil.rmtree(d)

    thumb = sum((templates_out() / n / "thumb.webp").stat().st_size for n in names)
    prev_sizes = {n: (templates_out() / n / "preview.mp4").stat().st_size for n in names}
    prev = sum(prev_sizes.values())
    mb = lambda b: b / 1e6
    log(f"Tổng kết: {len(names)} template · thumb {mb(thumb):.2f} MB · preview {mb(prev):.2f} MB · "
        f"tổng pack {mb(thumb + prev):.2f} MB")
    for n, b in prev_sizes.items():
        if mb(b) > PREVIEW_WARN_MB:
            log(f"  Cảnh báo: {n}/preview.mp4 nặng {mb(b):.2f} MB (> {PREVIEW_WARN_MB} MB)")
    if mb(thumb + prev) > PACK_WARN_MB:
        log(f"  Cảnh báo: tổng pack {mb(thumb + prev):.2f} MB (> {PACK_WARN_MB:.0f} MB)")
    return True


def cli(source: str, dry_run: bool) -> None:
    if not run(source, dry_run):
        sys.exit(1)
