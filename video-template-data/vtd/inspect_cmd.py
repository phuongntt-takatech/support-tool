"""Lệnh inspect (D2): kiểm tra môi trường, đọc thông số, nhận loại khung (xanh / trắng), đo đứng yên / chuyển
động, ảnh tổng hợp 6 frame, rào chắn; ghi sổ kiểm kê; sinh trang báo cáo out/inspect/index.html.

Một video lỗi không làm dừng cả lô: lỗi được ghi vào sổ (cột error, group = LỖI) và báo cáo, rồi chuyển sang
video kế. Máy chỉ đề xuất nhóm, dev quyết ở cột decision."""
from __future__ import annotations

import html
import webbrowser
from fractions import Fraction
from pathlib import Path

import cv2
import numpy as np

from . import registry
from .analyze import analyze
from .config import OUT, cfg, review_out
from .detect import KIND_LABEL, detect_quad
from .locales import load_codes
from .media import iter_frames, probe, require_ffmpeg, tool_version
from .util import ToolError, error_text, list_videos, log

ERROR_GROUP = "LỖI"


def check_env() -> None:
    log("== Môi trường ==")
    for exe in (cfg().ffmpeg, cfg().ffprobe):
        v = tool_version(exe)
        log(f"  {exe}: {v or 'KHÔNG CÓ — cài ffmpeg và thêm vào PATH'}")
    from .gemini import api_key, models
    log(f"  AI (Gemini): {'có GEMINI_API_KEY, model ' + ' → '.join(models()) if api_key() else 'chưa có GEMINI_API_KEY (build sẽ dùng tên từ tên file)'}")
    codes, warns = load_codes()
    log(f"  Ngôn ngữ app: {len(codes)} mã")
    for w in warns:
        log(f"  ! {w.message}")
    content = Path(__file__).resolve().parent.parent / cfg()["samplePoster"]["content"]


def sheet_path(sha: str, file: str) -> Path:
    return OUT / "inspect" / f"{sha[:8]}_{Path(file).stem}.jpg"


def _label(img: np.ndarray, text: str) -> None:
    cv2.putText(img, text, (10, 30), cv2.FONT_HERSHEY_SIMPLEX, 0.9, (0, 0, 0), 4, cv2.LINE_AA)
    cv2.putText(img, text, (10, 30), cv2.FONT_HERSHEY_SIMPLEX, 0.9, (255, 255, 255), 1, cv2.LINE_AA)


def _sheet(info, n: int, path: Path, key=None) -> None:
    """6 frame rải đều. Có key: tô viền vùng khung và đánh dấu 4 góc; không có (video lỗi): chỉ frame thô."""
    picks = [int(round(i * (max(n, 1) - 1) / 5)) for i in range(6)]
    tiles = []
    for idx, f in enumerate(iter_frames(info)):
        if idx not in picks:
            continue
        vis = f.copy()
        if key is not None:
            det = detect_quad(f, key)
            if det.contour is not None:
                cv2.drawContours(vis, [det.contour], -1, (255, 0, 255), 2, cv2.LINE_AA)
            if det.quad is not None:
                for p in det.quad:
                    cv2.circle(vis, (int(round(p[0])), int(round(p[1]))), 6, (0, 0, 255), -1, cv2.LINE_AA)
            _label(vis, f"#{idx} {'OK' if det.ok else 'LOI: ' + '; '.join(det.reasons)[:60]}")
        else:
            _label(vis, f"#{idx}")
        scale = 480 / vis.shape[1]
        tiles.append(cv2.resize(vis, (480, int(vis.shape[0] * scale)), interpolation=cv2.INTER_AREA))
        if idx >= picks[-1]:
            break
    if not tiles:
        return
    while len(tiles) < 6:
        tiles.append(np.zeros_like(tiles[0]))
    rows = [np.hstack(tiles[i:i + 3]) for i in (0, 3)]
    path.parent.mkdir(parents=True, exist_ok=True)
    cv2.imwrite(str(path), np.vstack(rows), [cv2.IMWRITE_JPEG_QUALITY, 85])


def inspect_one(video: Path, recheck: bool = False) -> str:
    """Trả "done" (đã kiểm tra), "skip" (đã có trong sổ) hoặc "error"."""
    log(f"\n== {video.name} ==")
    info = probe(video)
    row = registry.inventory_row(info.sha256)
    if row and row.get("width") and row.get("group") != ERROR_GROUP and not recheck:
        if row.get("file") != video.name:
            registry.upsert_inventory(info.sha256, {"file": video.name}, machine_only=True)
        log(f"  Bỏ qua: đã có trong sổ kiểm kê (nhóm {row.get('group')}, trạng thái {row.get('status')}). "
            f"Dùng --recheck để kiểm tra lại.")
        return "skip"
    fps = float(info.target_fraction)
    log(f"  {info.width}x{info.height}, {float(Fraction(info.r_fps)):.3f} fps{' (VFR)' if info.vfr else ''}, "
        f"{info.duration:.2f} s, {'có' if info.has_audio else 'không'} tiếng ({info.audio_codec or '-'}), "
        f"codec {info.vcodec}, xoay {info.rotation}°")
    base = {"file": video.name, "width": info.width, "height": info.height, "fps": f"{fps:.3f}",
            "duration_s": f"{info.duration:.2f}", "audio": info.audio_codec or "", "rotation": info.rotation}
    sheet = sheet_path(info.sha256, video.name)
    try:
        an = analyze(info, light=True, progress=False)
    except (ToolError, Exception) as e:  # noqa: BLE001 — một video lỗi không dừng cả lô
        msg = error_text(e)
        if not isinstance(e, ToolError):
            log(f"  LỖI: {msg}")
        log("  → ghi vào sổ và báo cáo, chuyển sang video kế")
        try:
            _sheet(info, max(1, int(info.duration * fps)), sheet)  # frame thô để xem vì sao
        except Exception:  # noqa: BLE001
            pass
        registry.upsert_inventory(info.sha256, {**base, "key": "", "group": ERROR_GROUP, "warnings": "", "error": msg},
                                  machine_only=True)
        return "error"
    tags = [an.group]
    notes = []
    if float(Fraction(info.r_fps)) > cfg()["normalize"]["maxFps"] + 0.01 or info.vfr or info.rotation or info.decimate:
        tags.append("I")
        notes.append("cần chuẩn hoá (fps/VFR/xoay)" if not info.decimate else
                     "video 24 fps bị chuyển lên 30 bằng cách lặp 1 frame mỗi 5 frame (cả cảnh giật): "
                     "sẽ bỏ frame lặp, về 24 fps")
    if not (8 <= info.duration <= 12):
        tags.append("J")
        notes.append(f"thời lượng {info.duration:.1f} s ngoài 8–12 s (giữ nguyên)")
    warns = [w.message for w in an.warnings] + notes
    log(f"  {KIND_LABEL[an.key.kind].capitalize()}. Nhóm đề xuất: {'+'.join(tags)} "
        f"({'đứng yên' if an.group == 'A' else 'chuyển động'}, góc lệch tối đa {an.stats['maxCornerDevPx']} px, "
        f"dò được {an.stats['okFrames']}/{an.n_frames} frame)")
    for w in warns:
        log(f"  ! {w}")
    _sheet(info, an.n_frames, sheet, an.key)
    registry.upsert_inventory(info.sha256, {**base, "key": KIND_LABEL[an.key.kind], "group": "+".join(tags),
                                            "warnings": " | ".join(warns), "error": ""}, machine_only=True)
    return "done"


# ---- Báo cáo HTML ----

CSS = """
:root{--bg:#fafafa;--fg:#1f2328;--muted:#656d76;--card:#fff;--line:#d0d7de;--warn:#9a5b00;--warnbg:#fff4e5;
--err:#b42318;--errbg:#fdecea;--ok:#1a7f37;--okbg:#e9f7ee}
@media (prefers-color-scheme:dark){:root{--bg:#0d1117;--fg:#e6edf3;--muted:#8d96a0;--card:#161b22;--line:#30363d;
--warn:#f0a35e;--warnbg:#2d1f0f;--err:#ff8a80;--errbg:#3a1414;--ok:#3fb950;--okbg:#10291a}}
body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.5 system-ui,Segoe UI,sans-serif}
main{max-width:1280px;margin:0 auto;padding:16px}h1{font-size:22px;margin:8px 0}
.muted{color:var(--muted)}a{color:inherit}
.stats{display:flex;flex-wrap:wrap;gap:8px;margin:12px 0}.stat{background:var(--card);border:1px solid var(--line);
border-radius:8px;padding:8px 14px}.stat b{font-size:20px;display:block}
.filters{display:flex;flex-wrap:wrap;gap:6px;margin:8px 0 16px}.filters button{border:1px solid var(--line);
background:var(--card);color:var(--fg);border-radius:16px;padding:4px 12px;cursor:pointer}
.filters button.on{background:var(--fg);color:var(--bg)}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:12px;margin:0 0 14px}
.card h2{font-size:16px;margin:0 0 4px;word-break:break-all}.row{display:grid;grid-template-columns:minmax(0,3fr) minmax(0,2fr);gap:12px}
@media(max-width:800px){.row{grid-template-columns:1fr}}
img{max-width:100%;border-radius:6px;border:1px solid var(--line);background:#000}
.tag{display:inline-block;border-radius:10px;padding:1px 8px;margin:2px 4px 2px 0;font-size:12px;border:1px solid var(--line)}
.err{background:var(--errbg);color:var(--err);border-radius:6px;padding:6px 10px;margin:4px 0}
.warn{background:var(--warnbg);color:var(--warn);border-radius:6px;padding:4px 10px;margin:3px 0;font-size:13px}
.ok{background:var(--okbg);color:var(--ok);border-radius:6px;padding:4px 10px;margin:3px 0;font-size:13px}
table{border-collapse:collapse;width:100%;font-size:13px}td{border-top:1px solid var(--line);padding:3px 6px;vertical-align:top}
td:first-child{color:var(--muted);white-space:nowrap;width:1%}
"""

JS = """
const btns=[...document.querySelectorAll('.filters button')];
btns.forEach(b=>b.onclick=()=>{btns.forEach(x=>x.classList.remove('on'));b.classList.add('on');
const f=b.dataset.f;document.querySelectorAll('.card').forEach(c=>{c.style.display=(f==='all'||c.dataset.k.split(' ').includes(f))?'':'none'})});
"""


def write_report() -> Path:
    """out/inspect/index.html: mọi video trong sổ kiểm kê, video lỗi lên đầu, rồi video có cảnh báo."""
    rows = registry.load_inventory()
    recs = {r["source"]["sha256"]: r for r in registry.load_all()}
    e = html.escape

    def cats(r) -> list[str]:
        c = []
        if r.get("group") == ERROR_GROUP or r.get("error"):
            c.append("error")
        elif r.get("warnings"):
            c.append("warn")
        else:
            c.append("clean")
        if r.get("key") == KIND_LABEL["white"]:
            c.append("white")
        elif r.get("key") == KIND_LABEL["green"]:
            c.append("green")
        if (r.get("decision") or "").strip().lower() in ("bỏ", "bo", "skip"):
            c.append("dropped")
        if r.get("status") in ("Đã build", "Đã review", "Đã publish"):
            c.append("built")
        return c

    def rank(r):
        c = cats(r)
        return (0 if "error" in c else 1 if "warn" in c else 2, r.get("file", ""))

    rows = sorted(rows, key=rank)
    n_err = sum("error" in cats(r) for r in rows)
    n_warn = sum("warn" in cats(r) for r in rows)
    n_white = sum("white" in cats(r) for r in rows)
    n_built = sum("built" in cats(r) for r in rows)
    cards = []
    for r in rows:
        c = cats(r)
        sp = sheet_path(r["sha256"], r["file"])
        img = (f"<img src='{e(sp.name)}' alt='6 frame của {e(r['file'])}' loading='lazy'>" if sp.exists()
               else "<p class=muted>Không có ảnh.</p>")
        msgs = ""
        if r.get("error"):
            msgs += f"<div class=err><b>Lỗi:</b> {e(r['error'])}</div>"
        for w in [w for w in (r.get("warnings") or "").split(" | ") if w]:
            msgs += f"<div class=warn>{e(w)}</div>"
        if not msgs:
            msgs = "<div class=ok>Không có cảnh báo.</div>"
        rec = recs.get(r["sha256"])
        link = ""
        if rec and (review_out() / rec["name"] / "index.html").exists():
            link = f" · <a href='../review/{e(rec['name'])}/index.html'>Trang soát</a>"
        title = rec["titles"].get("en") if rec and rec.get("titles") else ""
        tags = "".join(f"<span class=tag>{e(t)}</span>" for t in
                       [r.get("key") or "chưa rõ loại khung", f"nhóm {r.get('group') or '-'}", r.get("status") or ""] if t)
        info = [
            ("Kích thước", f"{r.get('width')}×{r.get('height')}, {r.get('fps')} fps, {r.get('duration_s')} s"),
            ("Tiếng", r.get("audio") or "không"),
            ("Quyết định", (r.get("decision") or "—") + (f" ({r['reason']})" if r.get("reason") else "")),
            ("Nguồn / giấy phép", " · ".join(x for x in (r.get("source"), r.get("license")) if x) or "—"),
            ("Template", f"<code>{e(r.get('name') or '—')}</code>" + (f" — {e(title)}" if title else "") + link),
        ]
        table = "".join(f"<tr><td>{k}</td><td>{v if k == 'Template' else e(str(v))}</td></tr>" for k, v in info)
        cards.append(f"<section class=card data-k='{' '.join(c)}'><h2>{e(r['file'])}</h2><div>{tags}</div>"
                     f"<div class=row><div>{img}</div><div>{msgs}<table>{table}</table></div></div></section>")
    page = f"""<!doctype html><html lang=vi><head><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">
<title>Kiểm kê video</title><style>{CSS}</style></head><body><main>
<h1>Kiểm kê video nguồn</h1>
<p class=muted>Từ <code>registry/inventory.csv</code>. Ảnh: 6 frame rải đều; viền hồng = vùng khung dò được, chấm đỏ = 4 góc
(video lỗi chỉ có frame thô). Điền Giữ / Bỏ, nguồn, giấy phép trong file CSV. · <a href="../review/index.html">Trang soát template</a></p>
<div class=stats><div class=stat><b>{len(rows)}</b>video</div><div class=stat><b>{n_err}</b>lỗi</div>
<div class=stat><b>{n_warn}</b>có cảnh báo</div><div class=stat><b>{n_white}</b>khung trắng</div>
<div class=stat><b>{n_built}</b>đã build</div></div>
<div class=filters><button class=on data-f=all>Tất cả</button><button data-f=error>Lỗi</button><button data-f=warn>Cảnh báo</button>
<button data-f=clean>Không cảnh báo</button><button data-f=green>Khung xanh</button><button data-f=white>Khung trắng</button>
<button data-f=built>Đã build</button><button data-f=dropped>Đã ghi Bỏ</button></div>
{''.join(cards) or '<p>Chưa có video nào trong sổ kiểm kê.</p>'}
</main><script>{JS}</script></body></html>"""
    p = OUT / "inspect" / "index.html"
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(page, encoding="utf-8")
    return p


def open_report() -> Path:
    p = write_report()
    webbrowser.open(p.resolve().as_uri())
    return p


def run(target: Path, recheck: bool = False, open_browser: bool = False) -> None:
    check_env()
    require_ffmpeg()
    videos = list_videos(target)
    if not videos:
        log(f"\nKhông có video nào trong {target}")
        return
    results = {}
    for v in videos:
        try:
            results[v.name] = inspect_one(v, recheck)
        except (ToolError, Exception) as e:  # noqa: BLE001 — lỗi đọc file (probe...) cũng không dừng cả lô
            log(f"  LỖI: {error_text(e)} → chuyển sang video kế")
            results[v.name] = "error"
    done = sum(r == "done" for r in results.values())
    skip = sum(r == "skip" for r in results.values())
    errs = [n for n, r in results.items() if r == "error"]
    registry.sync_inventory_status()
    report = write_report()
    log(f"\nTổng: {len(videos)} video, kiểm tra {done}, bỏ qua {skip} (đã có trong sổ), lỗi {len(errs)}.")
    for n in errs:
        log(f"  ✗ {n}")
    log(f"Báo cáo: {report}")
    log("Sổ kiểm kê: registry/inventory.csv — điền cột decision (Giữ / Bỏ / Để sau), reason, nguồn và giấy phép.")
    if open_browser:
        webbrowser.open(report.resolve().as_uri())
