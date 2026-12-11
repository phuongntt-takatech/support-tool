"""Dựng catalog cho app (thêm 11/12/2026): out/catalog/debug_catalog.json + catalog.json.

- debug_catalog.json: mọi template đã build xong, theo thứ tự registry/order.json.
- catalog.json (bản chính): chỉ template có tên trong registry/release.json (chưa có file = danh sách rỗng),
  giữ thứ tự order.json, chỉ nhận template đã soát.

Dựng lại toàn bộ mỗi lần. Được gọi sau build / retitle / pick / review --mark, bằng lệnh `catalog`, và tự kiểm
lúc chạy tool: dữ liệu nguồn (sổ ghi, order.json, release.json, file template) đổi so với lần dựng trước thì dựng
lại (bắt được cả khi sửa tay order.json / release.json).

Định dạng là hợp đồng với app: chỉ được thêm trường, không đổi nghĩa. Lỗi → dừng, không ghi đè file cũ.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import subprocess
from pathlib import Path

from .config import OUT, ORDER_JSON, REGISTRY, TEMPLATE_FILES, TEMPLATES_REG, cfg, templates_out
from .util import log, read_json

RELEASE_JSON = REGISTRY / "release.json"
CATALOG_DIR = OUT / "catalog"
MAIN_FILE = "catalog.json"
DEBUG_FILE = "debug_catalog.json"
_STATE = CATALOG_DIR / ".inputs.json"          # dấu vân tay dữ liệu nguồn của lần dựng gần nhất
_DUR_CACHE = OUT / "tmp" / "duration_cache.json"
NAME_RE = re.compile(r"^[a-z0-9_]+$")


class CatalogError(Exception):
    pass


# ---- đọc dữ liệu ----

def load_release() -> list[str]:
    if not RELEASE_JSON.exists():
        return []
    data = read_json(RELEASE_JSON)
    if not isinstance(data, list) or not all(isinstance(x, str) for x in data):
        raise CatalogError(f"{RELEASE_JSON.name} phải là mảng tên template")
    return data


def _stat_key(p: Path) -> str:
    st = p.stat()
    return f"{st.st_size}|{st.st_mtime_ns}"


def _duration_ms(video: Path, cache: dict) -> int:
    key = f"{video.resolve()}|{_stat_key(video)}"
    if key not in cache:
        r = subprocess.run([cfg().ffprobe, "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0",
                            str(video)], capture_output=True, text=True)
        try:
            cache[key] = int(round(float(r.stdout.strip()) * 1000))
        except ValueError:
            raise CatalogError(f"Không đọc được thời lượng {video}: {r.stderr.strip() or r.stdout.strip()}")
    return cache[key]


def _fingerprint() -> str:
    h = hashlib.sha256()
    for p in (ORDER_JSON, RELEASE_JSON):
        h.update(f"{p.name}:{p.read_bytes().hex() if p.exists() else '-'}\n".encode())
    for p in sorted(TEMPLATES_REG.glob("*.json")) if TEMPLATES_REG.exists() else []:
        h.update(f"{p.name}:{_stat_key(p)}\n".encode())
    root = templates_out()
    if root.exists():
        for d in sorted(x for x in root.iterdir() if x.is_dir()):
            for f in TEMPLATE_FILES:
                p = d / f
                h.update(f"{d.name}/{f}:{_stat_key(p) if p.exists() else '-'}\n".encode())
    return h.hexdigest()


# ---- dựng ----

def _entry(name: str, rec: dict, dur_cache: dict) -> dict:
    d = templates_out() / name
    missing = [f for f in TEMPLATE_FILES if not (d / f).exists()]
    if missing:
        raise CatalogError(f"{name}: thiếu file {', '.join(missing)} trong {d}")
    ph = read_json(d / "placeholder.json")
    v = ph.get("video") or {}
    if not isinstance(v.get("width"), int) or not isinstance(v.get("height"), int):
        raise CatalogError(f"{name}: placeholder.json thiếu video.width / video.height dạng số nguyên")
    titles = rec.get("titles") or {}
    if not titles.get("en"):
        raise CatalogError(f"{name}: thiếu titles.en trong sổ ghi")
    return {"name": name,
            "videoRatio": {"w": v["width"], "h": v["height"]},
            "durationMs": _duration_ms(d / "video.mp4", dur_cache),
            "titles": titles}


def build_catalogs() -> tuple[dict, dict | None, list[str], list[str]]:
    """Trả (debug, chính hoặc None nếu lỗi, lỗi bản chính, cảnh báo). Lỗi chung (cả hai bản) → CatalogError."""
    from .locales import load_codes
    order = read_json(ORDER_JSON) if ORDER_JSON.exists() else []
    release = load_release()
    recs = {p.stem: read_json(p) for p in TEMPLATES_REG.glob("*.json")} if TEMPLATES_REG.exists() else {}
    codes = set(load_codes()[0])

    seen, dup = set(), []
    for n in order:
        if not NAME_RE.match(n):
            raise CatalogError(f"Tên '{n}' trong order.json sai mẫu ^[a-z0-9_]+$")
        if n in seen:
            dup.append(n)
        seen.add(n)
    if dup:
        raise CatalogError(f"Tên trùng trong order.json: {', '.join(dup)}")
    not_in_order = [n for n in release if n not in seen]
    if not_in_order:
        raise CatalogError(f"release.json có tên không nằm trong order.json: {', '.join(not_in_order)}")
    if len(set(release)) != len(release):
        raise CatalogError("release.json có tên trùng")

    dur_cache = read_json(_DUR_CACHE) if _DUR_CACHE.exists() else {}
    warns: list[str] = []
    built = [n for n in order if recs.get(n) and recs[n].get("build")]
    entries = {}
    for n in built:
        entries[n] = _entry(n, recs[n], dur_cache)
        miss = sorted(codes - set(recs[n].get("titles") or {}))
        if miss:
            warns.append(f"{n}: thiếu bản dịch {len(miss)}/{len(codes)} ngôn ngữ — nên chạy `retitle {n}`")
    _DUR_CACHE.parent.mkdir(parents=True, exist_ok=True)
    _DUR_CACHE.write_text(json.dumps(dur_cache, ensure_ascii=False), encoding="utf-8")

    debug = {"templates": [entries[n] for n in built]}
    rel = set(release)
    main_errs = []
    for n in order:
        if n not in rel:
            continue
        if n not in entries:
            main_errs.append(f"{n}: có trong release.json nhưng chưa build xong")
        elif not recs[n].get("review"):
            main_errs.append(f"{n}: có trong release.json nhưng chưa soát (review --mark)")
    main = None if main_errs else {"templates": [entries[n] for n in order if n in rel]}
    return debug, main, main_errs, warns


def _atomic_write(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_bytes(json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))
    os.replace(tmp, path)


def refresh(force: bool = False, quiet: bool = False) -> bool:
    """Dựng lại khi dữ liệu nguồn đổi (force: luôn dựng). Trả False nếu có lỗi."""
    fp = _fingerprint()
    if not force and _STATE.exists() and read_json(_STATE).get("fingerprint") == fp \
            and (CATALOG_DIR / DEBUG_FILE).exists():
        if not quiet:
            log("Catalog đã cập nhật, không có gì đổi.")
        return True
    try:
        debug, main, main_errs, warns = build_catalogs()
    except CatalogError as e:
        log(f"!! Catalog: {e} — không ghi đè file cũ trong {CATALOG_DIR}")
        return False
    _atomic_write(CATALOG_DIR / DEBUG_FILE, debug)
    ok = True
    if main is not None:
        _atomic_write(CATALOG_DIR / MAIN_FILE, main)
    else:
        ok = False
        for m in main_errs:
            log(f"!! Catalog bản chính: {m}")
        log(f"!! Không dựng {MAIN_FILE} (giữ file cũ nếu có)")
    _STATE.write_text(json.dumps({"fingerprint": fp if ok else None}), encoding="utf-8")
    log(f"Catalog: {DEBUG_FILE} {len(debug['templates'])} template"
        + (f", {MAIN_FILE} {len(main['templates'])} template" if main is not None else "")
        + f" → {CATALOG_DIR}")
    for w in warns:
        log(f"  Cảnh báo: {w}")
    return ok


def run() -> None:
    import sys
    if not refresh(force=True):
        sys.exit(1)
