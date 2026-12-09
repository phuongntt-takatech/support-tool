import base64
import html
from pathlib import Path

from .config import REPORT_DIR, STAGING_DIR
from .plan import summarize

LEVEL_LABEL = {"block": ("Lỗi, bỏ qua", "block"), "fixed": ("Đã tự sửa", "fixed"), "warn": ("Cảnh báo", "warn")}

CSS = """
body{font-family:Segoe UI,Arial,sans-serif;margin:24px;color:#222;background:#fafafa}
h1{margin:0 0 4px} .muted{color:#777}
.summary{display:flex;gap:12px;flex-wrap:wrap;margin:16px 0}
.stat{background:#fff;border:1px solid #ddd;border-radius:8px;padding:10px 14px;min-width:110px}
.stat b{display:block;font-size:22px}
.cat{background:#fff;border:1px solid #ddd;border-radius:10px;padding:16px;margin:20px 0}
.cat h2{margin:0 0 6px}
.badge{display:inline-block;padding:2px 8px;border-radius:10px;font-size:12px;margin-left:6px}
.new{background:#e3f2fd;color:#1565c0} .exist{background:#eee;color:#555}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(330px,1fr));gap:12px;margin-top:12px}
.card{border:1px solid #e3e3e3;border-radius:8px;padding:10px}
.card.is-block{border-color:#e57373;background:#fff5f5}
.imgs{display:flex;gap:6px;align-items:center}
.box{width:100px;height:100px;display:flex;align-items:center;justify-content:center;border-radius:6px;overflow:hidden}
.box img{max-width:100%;max-height:100%}
.checker{background:repeating-conic-gradient(#ccc 0% 25%,#fff 0% 50%) 50%/16px 16px}
.dark{background:#333}
.arrow{color:#999}
.meta{font-size:12px;color:#555;margin:6px 0;word-break:break-all}
.issue{font-size:12px;padding:3px 6px;border-radius:4px;margin:3px 0}
.issue.block{background:#ffebee;color:#b71c1c} .issue.fixed{background:#e8f5e9;color:#1b5e20}
.issue.warn{background:#fff8e1;color:#8a5a00}
.free{font-size:11px;background:#e8f5e9;color:#1b5e20;padding:1px 6px;border-radius:8px}
.pro{font-size:11px;background:#f3e5f5;color:#6a1b9a;padding:1px 6px;border-radius:8px}
ul.notes{margin:6px 0;padding-left:18px}
"""


def _data_uri(rel: str | None, mime: str) -> str:
    if not rel:
        return ""
    data = (STAGING_DIR / rel).read_bytes()
    return f"data:{mime};base64,{base64.b64encode(data).decode()}"


def _kb(n: int | None) -> str:
    return "?" if n is None else f"{n / 1024:.1f}KB"


def _size(s) -> str:
    return f"{s[0]}x{s[1]}" if s else "?"


def build_report(plan: dict, config: dict) -> Path:
    s = summarize(plan)
    free = config["freeCount"]
    e = html.escape
    out = [f"<!DOCTYPE html><html lang='vi'><head><meta charset='utf-8'><title>Art Sticker Import – Kiểm tra</title>"
           f"<style>{CSS}</style></head><body>",
           "<h1>Art Sticker Import – Báo cáo kiểm tra</h1>",
           f"<div class='muted'>Kiểm tra lúc {e(plan['checkedAt'])}. Chưa có gì được ghi vào repo app. "
           "Tên file thật lấy giờ lúc bạn chạy bước Áp dụng.</div>",
           "<div class='summary'>"]
    for label, value in [("Category", s["categories"]), ("Category mới", s["newCategories"]),
                         ("Ảnh", s["files"]), ("Sẽ thêm", s["accepted"]), ("Bị loại", s["blocked"]),
                         ("Cảnh báo", s["warnings"]), ("Asset pack tăng", _kb(s["addedBytes"]))]:
        out.append(f"<div class='stat'>{e(label)}<b>{e(str(value))}</b></div>")
    out.append("</div>")

    for err in plan["globalErrors"]:
        out.append(f"<div class='issue block'>{e(err)}</div>")

    for cat in plan["categories"]:
        badge = "<span class='badge new'>Category mới</span>" if cat["isNew"] \
            else f"<span class='badge exist'>Đã có {cat['oldCount']} sticker</span>"
        out.append(f"<div class='cat'><h2>{e(cat['inputFolder'])} → {e(cat['folder'])}{badge}</h2>")
        notes = [n for n in cat["notes"]]
        if cat["lostFree"]:
            notes.append(["warn", f"Sticker mới chèn lên đầu nên {len(cat['lostFree'])} sticker đang free sẽ "
                                  f"thành Pro: {', '.join(cat['lostFree'])}"])
        if notes:
            out.append("<ul class='notes'>" + "".join(
                f"<li class='issue {lv}'>{e(msg)}</li>" for lv, msg in notes) + "</ul>")
        out.append("<div class='grid'>")
        accepted_index = 0
        for item in cat["items"]:
            blocked = not item["staged"]
            out.append(f"<div class='card{' is-block' if blocked else ''}'><div class='imgs'>")
            if item["preview"]:
                out.append(f"<div class='box checker'><img src='{_data_uri(item['preview'], 'image/png')}'></div>")
            else:
                out.append("<div class='box checker'>?</div>")
            if not blocked:
                uri = _data_uri(item["staged"], "image/webp")
                out.append(f"<span class='arrow'>→</span><div class='box checker'><img src='{uri}'></div>"
                           f"<div class='box dark'><img src='{uri}'></div>")
            out.append("</div>")
            out.append(f"<div class='meta'><b>{e(item['source'])}</b><br>"
                       f"{e(item['originalFormat'] or '?')} {_size(item['originalSize'])} {_kb(item['originalBytes'])}")
            if not blocked:
                mode = "lossless" if item["lossless"] else f"quality {item['quality']}"
                tag = f"<span class='free'>Free</span>" if accepted_index < free else "<span class='pro'>Pro</span>"
                out.append(f" → webp {_size(item['outputSize'])} {_kb(item['outputBytes'])} ({mode}) {tag}<br>"
                           f"Tên dự kiến: {e(cat['slug'])}_&lt;thời gian&gt;_{accepted_index}.webp")
                accepted_index += 1
            out.append("</div>")
            for lv, msg in item["issues"]:
                label, cls = LEVEL_LABEL.get(lv, (lv, "warn"))
                out.append(f"<div class='issue {cls}'>{e(label)}: {e(msg)}</div>")
            out.append("</div>")
        out.append("</div></div>")

    out.append("<p class='muted'>Muốn bỏ một ảnh: xoá nó khỏi input/ rồi chạy lại bước Kiểm tra. "
               "Ảnh trắng xem ở ô nền tối bên phải.</p></body></html>")
    REPORT_DIR.mkdir(parents=True, exist_ok=True)
    path = REPORT_DIR / "report.html"
    path.write_text("".join(out), encoding="utf-8")
    return path
