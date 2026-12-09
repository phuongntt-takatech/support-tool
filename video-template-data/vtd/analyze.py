"""Lượt 1 (D6.1): đọc frame đã chuẩn hoá, dò góc mọi frame (D4), xử lý theo thời gian,
đo viền nhoè để nới khung, chọn previewFrame và posterRatio (D5).
"""
from __future__ import annotations

import hashlib
import math
from dataclasses import dataclass, field

import cv2
import numpy as np

from .config import cfg
from .detect import KIND_LABEL, KeyColor, detect_quad, key_map, learn_key_color
from .geometry import expand_quad, edge_lengths, measured_ratio, signed_area, tilt_score
from .media import ProbeInfo, iter_frames
from .util import Warn, die, log

MD5_STRIDE = 37  # so khớp hai lượt đọc ở các frame này (D6.1)


@dataclass
class Analysis:
    info: ProbeInfo
    key: KeyColor
    n_frames: int
    group: str                       # "A" đứng yên / "B" chuyển động
    quads_detected: np.ndarray       # (N,4,2) sau làm mượt / nội suy, CHƯA nới (quy ước OpenCV)
    quads: np.ndarray                # (1 hoặc N,4,2) ĐÃ nới — chính là quad ghi vào JSON (đổi quy ước khi ghi)
    expand_px: int
    blur_max: float
    blur_min: float
    despill: bool
    preview_frame: int
    poster_ratio: tuple             # (w, h) — số nguyên nếu tỷ lệ chuẩn
    ratio_measured: float
    ratio_snapped: str | None
    poster_size: tuple               # (w, h) px của ảnh mẫu khi ghép
    interpolated: list[int]
    ok_flags: list[bool]
    frame_md5: dict
    warnings: list[Warn] = field(default_factory=list)
    stats: dict = field(default_factory=dict)

    def quad_at(self, i: int) -> np.ndarray:
        return self.quads[0] if len(self.quads) == 1 else self.quads[i]


def frame_md5(frame: np.ndarray) -> str:
    return hashlib.md5(frame.tobytes()).hexdigest()


def _sharpness(gray_small: np.ndarray) -> float:
    return float(cv2.Laplacian(gray_small, cv2.CV_32F).var())


def measure_blur(frame: np.ndarray, quad: np.ndarray, max_ring: int, thr: float,
                 kmap: np.ndarray | None = None) -> float:
    """Đo bề rộng viền còn ám màu khung ngoài mép quad (px).
    Khung xanh: độ "dư xanh" G - max(R, B). Khung trắng: mức giống màu khung (kmap 0..1, quy về thang 0..100)."""
    H, W = frame.shape[:2]
    x0, y0 = np.floor(quad.min(axis=0)).astype(int) - max_ring - 3
    x1, y1 = np.ceil(quad.max(axis=0)).astype(int) + max_ring + 3
    x0, y0, x1, y1 = max(x0, 0), max(y0, 0), min(x1, W), min(y1, H)
    roi = frame[y0:y1, x0:x1].astype(np.int16)
    inside = np.zeros(roi.shape[:2], np.uint8)
    pts = np.round((quad - [x0, y0]) * 16).astype(np.int32)
    cv2.fillConvexPoly(inside, pts, 1, lineType=cv2.LINE_8, shift=4)
    dist = cv2.distanceTransform((1 - inside).astype(np.uint8), cv2.DIST_L2, 5)
    if kmap is not None:
        excess = kmap[y0:y1, x0:x1] * 100.0
    else:
        excess = roi[..., 1] - np.maximum(roi[..., 0], roi[..., 2])
    rings = []
    for r in range(1, max_ring + 1):
        sel = (dist > r - 0.5) & (dist <= r + 0.5)
        rings.append(float(excess[sel].mean()) if sel.any() else 0.0)
    # Mốc nền: không cho âm. Nền hồng / tím có "dư xanh" âm sâu sẽ khiến pixel trung tính bị tính nhầm là ám xanh
    # (street_billboard: viền ám thật 1–2 px nhưng đo ra 5 px → nới 6 px, poster to hơn màn hình).
    bg = max(0.0, float(np.median(rings[-3:])))
    width = 0.0
    for r, val in enumerate(rings, start=1):
        if val - bg > thr:
            width = float(r)
        else:
            break
    return width


def snap_ratio(r: float) -> tuple[tuple, str | None, bool]:
    """Làm tròn về tỷ lệ chuẩn gần nhất nếu lệch < tolerance. Trả (w,h), nhãn, lưỡng lự."""
    pc = cfg()["posterRatio"]
    cands = []
    for s in pc["standards"]:
        a, b = (int(x) for x in s.split(":"))
        dev = abs(r - a / b) / (a / b)
        if dev < pc["tolerance"]:
            cands.append((dev, a, b, s))
    cands.sort()
    if not cands:
        return (round(r, 2), 1), None, False
    ambiguous = len(cands) > 1 and cands[1][0] - cands[0][0] < 0.02
    _, a, b, s = cands[0]
    return (a, b), s, ambiguous


def _spline_basis(n: int, spacing: int) -> np.ndarray:
    """Cơ sở spline bậc 3 (dạng luỹ thừa cắt) với điểm uốn cách đều `spacing` frame."""
    t = np.arange(n, dtype=np.float64) / max(n - 1, 1)
    knots = np.arange(spacing, n - 1, spacing) / max(n - 1, 1)
    cols = [np.ones(n), t, t ** 2, t ** 3] + [np.clip(t - k, 0, None) ** 3 for k in knots]
    return np.stack(cols, axis=1)


def _trend_fit(series: np.ndarray, spacing: int, weights: np.ndarray, iters: int = 4) -> np.ndarray:
    """Đường xu hướng mượt cho từng tọa độ (n, ...): spline bậc 3 ít điểm uốn, lặp trọng số Huber để frame dò sai
    không kéo lệch. Không thể lên xuống từng frame; vẫn theo được đổi hướng thật (mỗi `spacing` frame một điểm uốn)."""
    n = len(series)
    B = _spline_basis(n, spacing)
    flat = series.reshape(n, -1)
    out = np.empty_like(flat)
    for j in range(flat.shape[1]):
        y = flat[:, j]
        base_w = weights[:, j] if weights.ndim == 2 else weights
        w = base_w.copy()
        for _ in range(iters):
            sw = np.sqrt(w)
            coef, *_ = np.linalg.lstsq(B * sw[:, None], y * sw, rcond=None)
            fit = B @ coef
            r = np.abs(y - fit)
            s = 1.4826 * float(np.median(r[base_w > 0.01])) + 1e-6 if np.any(base_w > 0.01) else 1.0
            k = 1.5 * s
            w = base_w * np.where(r <= k, 1.0, k / np.maximum(r, 1e-9))
        out[:, j] = fit
    return out.reshape(series.shape)


def _joint_trend(q: np.ndarray, good: np.ndarray, spacing: int, w: np.ndarray, resid_mul: float) -> np.ndarray:
    """Mô hình chung 4 góc: khung là vật phẳng cứng, nên phần lớn chuyển động là chung (dịch, phóng, xoay).
    Mỗi frame khớp phép đồng dạng từ khung gốc sang 4 góc dò; góc / trục nào dò nhiễu (đo bằng độ lên xuống giữa
    các frame) nặng ít hơn, nên góc trên cạnh vỡ khối không kéo được khung. Phần còn lại (méo phối cảnh riêng
    từng góc) đổi chậm, khớp bằng đường xu hướng thưa hơn `resid_mul` lần."""
    n = len(q)
    flat = q.reshape(n, 8)
    gi = np.where(good)[0]
    d2 = flat[gi[2:]] - 2 * flat[gi[1:-1]] + flat[gi[:-2]] if len(gi) >= 3 else np.ones((1, 8))
    sigma = 1.4826 * np.median(np.abs(d2), axis=0) / np.sqrt(6.0) + 0.05   # nhiễu từng (góc, trục)
    inv = 1.0 / sigma ** 2
    ref = np.median(q[good], axis=0) if good.any() else q[0]
    ref = ref - ref.mean(axis=0)
    A = np.zeros((8, 4))
    for k in range(4):
        X, Y = ref[k]
        A[2 * k] = [X, -Y, 1, 0]
        A[2 * k + 1] = [Y, X, 0, 1]
    params = np.empty((n, 4))
    for i in range(n):
        ww = np.sqrt(inv * np.maximum(w[i], 1e-3))
        params[i], *_ = np.linalg.lstsq(A * ww[:, None], flat[i] * ww, rcond=None)
    fw = np.mean(w, axis=1)
    p_tr = _trend_fit(params, spacing, fw)
    rigid = params @ A.T
    resid = flat - rigid
    r_tr = _trend_fit(resid, max(spacing, int(round(spacing * resid_mul))), w)
    return (p_tr @ A.T + r_tr).reshape(q.shape)


def _fill_runs_smooth(q: np.ndarray, bad: np.ndarray) -> np.ndarray:
    """Nội suy lại các đoạn frame `bad` bằng đường cong Hermite bậc 3 nối hai đầu, giữ cả vị trí lẫn vận tốc ở
    hai đầu đoạn (không gãy như nội suy thẳng). Đoạn chạm đầu / cuối video: ngoại suy theo vận tốc frame kề."""
    out = q.copy()
    n = len(q)
    good = ~bad
    if good.sum() < 2:
        return out
    for s, e in _runs(list(good)):
        a, b = s - 1, e + 1
        if a < 0 and b >= n:
            continue
        if a < 0:  # đoạn ở đầu video
            v = out[b + 1] - out[b] if b + 1 < n and good[b + 1] else np.zeros_like(out[b])
            for k in range(e, s - 1, -1):
                out[k] = out[k + 1] - v
            continue
        if b >= n:  # đoạn ở cuối video
            v = out[a] - out[a - 1] if a - 1 >= 0 and good[a - 1] else np.zeros_like(out[a])
            for k in range(s, e + 1):
                out[k] = out[k - 1] + v
            continue
        L = b - a
        p0, p1 = out[a], out[b]
        m0 = (out[a] - out[a - 1]) * L if a - 1 >= 0 and good[a - 1] else (p1 - p0)
        m1 = (out[b + 1] - out[b]) * L if b + 1 < n and good[b + 1] else (p1 - p0)
        for k in range(s, e + 1):
            t = (k - a) / L
            h00, h10 = 2 * t ** 3 - 3 * t ** 2 + 1, t ** 3 - 2 * t ** 2 + t
            h01, h11 = -2 * t ** 3 + 3 * t ** 2, t ** 3 - t ** 2
            out[k] = h00 * p0 + h10 * m0 + h01 * p1 + h11 * m1
    return out


def _despike(q: np.ndarray, confirmed: np.ndarray, keep: set, min_px: float, factor: float):
    """Tìm frame poster nhảy đột ngột (gia tốc > max(min_px, factor × trung vị)) chưa được ảnh xác nhận,
    nới vùng ±1 frame, nội suy cong mượt lại. Lặp tối đa 3 lần. Trả (quad mới, danh sách frame đã sửa)."""
    n = len(q)
    if n < 5:
        return q, []
    fixed: set[int] = set()
    for _ in range(3):
        acc = np.zeros(n)
        acc[1:-1] = np.linalg.norm(q[2:] - 2 * q[1:-1] + q[:-2], axis=2).max(axis=1)
        thr = max(min_px, factor * float(np.median(acc[1:-1])))
        spikes = [i for i in range(1, n - 1) if acc[i] > thr and not confirmed[i] and i not in keep]
        if not spikes:
            break
        bad = np.zeros(n, bool)
        for i in spikes:
            for k in (i - 1, i, i + 1):
                if 0 <= k < n and k not in keep:
                    bad[k] = True
        q = _fill_runs_smooth(q, bad)
        fixed.update(int(k) for k in np.nonzero(bad)[0])
    return q, sorted(fixed)


def _track_corner(prev: np.ndarray, cur: np.ndarray, p: np.ndarray, half: int = 24, search: int = 12):
    """Bám mẫu ảnh quanh góc p từ frame trước sang frame sau (dưới pixel). Trả độ dịch (dx, dy) hoặc None."""
    ix, iy = int(round(p[0])), int(round(p[1]))
    T = prev[iy - half:iy + half + 1, ix - half:ix + half + 1]
    S = cur[iy - half - search:iy + half + search + 1, ix - half - search:ix + half + search + 1]
    if T.shape != (2 * half + 1,) * 2 or S.shape != (2 * (half + search) + 1,) * 2 or T.std() < 4:
        return None
    r = cv2.matchTemplate(S, T, cv2.TM_CCOEFF_NORMED)
    _, mv, _, (px, py) = cv2.minMaxLoc(r)
    if mv < 0.7:
        return None
    dx = dy = 0.0
    if 0 < px < r.shape[1] - 1:
        a, b, c = r[py, px - 1], r[py, px], r[py, px + 1]
        dx = 0.5 * (a - c) / (a - 2 * b + c + 1e-9)
    if 0 < py < r.shape[0] - 1:
        a, b, c = r[py - 1, px], r[py, px], r[py + 1, px]
        dy = 0.5 * (a - c) / (a - 2 * b + c + 1e-9)
    return (px + dx - search, py + dy - search)


def _poly_smooth(series: np.ndarray, window: int, order: int) -> np.ndarray:
    """Làm mượt hai chiều theo đa thức cục bộ (kiểu Savitzky–Golay): mỗi frame khớp đa thức bậc `order` trên
    cửa sổ `window` frame quanh nó rồi lấy giá trị tại chính frame đó. Giữ chuyển động mượt (lia, zoom, tăng
    tốc) mà bỏ rung lăn tăn do dò mép; ở đầu / cuối video dùng cửa sổ lệch về một phía (không bị kéo về biên)."""
    n = len(series)
    if n < order + 2 or window < order + 2:
        return series.copy()
    flat = series.reshape(n, -1)
    out = np.empty_like(flat)
    h = window // 2
    for i in range(n):
        a, b = max(0, i - h), min(n, i + h + 1)
        if b - a < window and n >= window:  # cửa sổ lệch ở biên, giữ đủ độ dài
            a, b = (0, window) if a == 0 else (n - window, n)
        t = np.arange(a, b, dtype=np.float64) - i
        V = np.vander(t, order + 1)
        coef, *_ = np.linalg.lstsq(V, flat[a:b], rcond=None)
        out[i] = coef[-1]  # giá trị tại t = 0
    return out.reshape(series.shape)


def _gauss_smooth(series: np.ndarray, sigma: float) -> np.ndarray:
    """Làm mượt hai chiều (không trễ) theo trục 0."""
    if sigma <= 0 or len(series) < 3:
        return series.copy()
    rad = max(1, int(math.ceil(3 * sigma)))
    k = np.exp(-0.5 * (np.arange(-rad, rad + 1) / sigma) ** 2)
    k /= k.sum()
    pad = np.pad(series, [(rad, rad)] + [(0, 0)] * (series.ndim - 1), mode="edge")
    out = np.zeros_like(series)
    for j, w in enumerate(k):
        out += w * pad[j:j + len(series)]
    return out


def _runs(flags: list[bool]) -> list[tuple[int, int]]:
    """Các đoạn liên tiếp flag=False (start, end inclusive)."""
    runs, start = [], None
    for i, f in enumerate(flags):
        if not f and start is None:
            start = i
        if f and start is not None:
            runs.append((start, i - 1)); start = None
    if start is not None:
        runs.append((start, len(flags) - 1))
    return runs


def analyze(info: ProbeInfo, *, manual: dict[int, np.ndarray] | None = None,
            overrides: dict | None = None, progress: bool = True, light: bool = False) -> Analysis:
    """light=True dùng cho inspect: bỏ đo viền nhoè / chọn previewFrame chi tiết."""
    c = cfg()
    overrides = overrides or {}
    manual = manual or {}
    frames_iter = iter_frames(info)
    first: list[np.ndarray] = []
    for f in frames_iter:
        first.append(f)
        if len(first) >= max(c["detect"]["learnFrames"], 1):
            break
    if not first:
        die(f"{info.path}: không đọc được frame nào")
    prefer = overrides.get("keyColor")  # "green" / "white" ghi đè trong sổ ghi; None = tự nhận
    key = learn_key_color(first, prefer)
    if key is None:
        # thử thêm vài frame nữa
        for f in frames_iter:
            first.append(f)
            if len(first) % 10 == 0:
                key = learn_key_color(first[-10:], prefer)
                if key or len(first) > 60:
                    break
    if key is None:
        die(f"{info.path}: không tìm thấy khung xanh hay khung trắng nào giống hình 4 cạnh "
            f"(video khác loại? xem ảnh trong báo cáo kiểm kê; có thể ghi overrides.keyColor)")

    est_n = max(1, int(round(info.duration * float(info.target_fraction))))
    bleed_stride = max(1, est_n // c["bleed"]["sampleFrames"])
    dets, sharp, diffs, md5s, blurs = [], [], [], {}, []
    track_inc: list = []   # độ dịch 4 góc giữa 2 frame liền nhau, đo bằng bám mẫu ảnh tại góc (NaN = không bám được)
    prev_small = None
    prev_gray = None
    last_quad = None
    no_green, extra, touch, notquad, cuts = [], [], [], [], []

    def process(i: int, f: np.ndarray) -> None:
        nonlocal prev_small, prev_gray, last_quad
        gmap = key_map(f, key)
        det = detect_quad(f, key, gmap)
        dets.append(det)
        gray = cv2.cvtColor(f, cv2.COLOR_BGR2GRAY)
        # Bám trên MẶT NẠ vùng khung (không phải ảnh màu): lòng khung trơn nên mẫu ảnh quanh góc chủ yếu là
        # nền phía sau; nền xa dịch khác biển (thị sai, vd. quay flycam) → bám ảnh màu kéo poster lệch khỏi biển.
        # Mặt nạ chỉ có hình góc khung, dịch đúng theo biển.
        kimg = (gmap * 255.0).astype(np.float32)
        if prev_gray is not None and last_quad is not None and not light:
            track_inc.append([_track_corner(prev_gray, kimg, p) for p in last_quad])
        else:
            track_inc.append([None] * 4)
        prev_gray = kimg
        if det.ok:
            last_quad = det.quad
        small = cv2.resize(gray, (min(480, f.shape[1]), int(min(480, f.shape[1]) * f.shape[0] / f.shape[1])),
                           interpolation=cv2.INTER_AREA)
        sharp.append(_sharpness(small))
        if prev_small is not None:
            d = float(np.mean(np.abs(small.astype(np.int16) - prev_small.astype(np.int16))))
            diffs.append(d)
            if d > c["detect"]["sceneCutDiff"]:
                cuts.append(i)
        else:
            diffs.append(0.0)
        prev_small = small
        if i % MD5_STRIDE == 0:
            md5s[i] = frame_md5(f)
        if any(r.startswith("không thấy vùng") for r in det.reasons):
            no_green.append(i)
        if det.extra_regions:
            extra.append(i)
        if det.touches_border:
            touch.append(i)
        if any("4 cạnh" in r or "khớp tứ giác" in r for r in det.reasons):
            notquad.append(i)
        if not light and det.ok and i % bleed_stride == 0:
            blurs.append(measure_blur(f, det.quad, c["bleed"]["maxRingPx"], c["bleed"]["greenExcessThr"],
                                      gmap if key.kind == "white" else None))

    idx = 0
    for f in first:
        process(idx, f); idx += 1
    for f in frames_iter:
        process(idx, f); idx += 1
        if progress and idx % 60 == 0:
            log(f"    … đã dò {idx} frame")
    n = idx
    warns: list[Warn] = []

    # Rào chắn D2.4 (chỉ cảnh báo)
    if no_green:
        warns.append(Warn("no_green", f"{len(no_green)} frame không thấy vùng khung", no_green))
    if extra:
        warns.append(Warn("multi_green", f"{len(extra)} frame có hơn một vùng khung lớn", extra))
    if touch:
        warns.append(Warn("touch_edge", f"{len(touch)} frame vùng khung chạm mép hình", touch))
    if notquad:
        warns.append(Warn("not_quad", f"{len(notquad)} frame vùng khung không giống hình 4 cạnh", notquad))
    if cuts:
        warns.append(Warn("scene_cut", f"Nghi chuyển cảnh ở {len(cuts)} frame", cuts))

    # --- Theo thời gian (D4.3) ---
    tc = c["temporal"]
    raw = np.full((n, 4, 2), np.nan)
    ok = [False] * n
    for i, det in enumerate(dets):
        if det.ok:
            raw[i] = det.quad
            ok[i] = True
    for fi, q in manual.items():
        if 0 <= fi < n:
            raw[fi] = q
            ok[fi] = True
    if not any(ok):
        die(f"{info.path}: không dò được quad ở frame nào (dùng lệnh pick để chọn tay)")

    # Bỏ frame nhảy xa bất thường so với lân cận
    valid_idx = [i for i in range(n) if ok[i]]
    jumps = []
    for pos, i in enumerate(valid_idx):
        if i in manual:
            continue
        nb = [valid_idx[j] for j in range(max(0, pos - 3), min(len(valid_idx), pos + 4)) if j != pos]
        if len(nb) < 2:
            continue
        med = np.median(raw[nb], axis=0)
        if np.max(np.linalg.norm(raw[i] - med, axis=1)) > tc["jumpPx"]:
            jumps.append(i)
    for i in jumps:
        ok[i] = False
        raw[i] = np.nan
    if jumps:
        warns.append(Warn("jump_detect", f"{len(jumps)} frame dò nhảy bất thường, đã bỏ và nội suy", jumps))

    good = np.array(ok)
    med = np.nanmedian(raw[good], axis=0)
    maxdev = float(np.max(np.linalg.norm(raw[good] - med, axis=2)))
    group = overrides.get("group") or ("A" if maxdev < tc["staticPx"] and not manual else "B")

    interpolated = [i for i in range(n) if not ok[i]]
    stats_track = 0.0
    confirmed = np.zeros(n, bool)  # frame có độ dịch được bám góc xác nhận
    if group == "A":
        detected = np.repeat(med[None], n, axis=0)
    else:
        filled = raw.copy()
        xs = np.arange(n)
        gi = xs[good]
        for corner in range(4):
            for axis in range(2):
                filled[:, corner, axis] = np.interp(xs, gi, raw[good, corner, axis])
        # Đoạn dò lỗi: thay nội suy thẳng (gãy góc, giữ đứng yên ở đầu / cuối video rồi giật) bằng đường cong
        # mượt giữ vận tốc hai đầu; ở đầu / cuối video ngoại suy theo vận tốc.
        filled = _fill_runs_smooth(filled, ~good)
        method = tc.get("smoothMethod", "poly")
        if method == "trend":
            # Sửa 07/12/2026 (dev đề xuất): chuyển động camera (lia, zoom, tiến lại) làm tọa độ góc đi theo một xu
            # hướng, không lên xuống từng frame → khớp mỗi tọa độ bằng đường cong ít điểm uốn qua cả video.
            fps_f = float(info.target_fraction)
            spacing = max(6, int(round(tc.get("trendKnotSec", 1.0) * fps_f)))
            # Trọng số theo TỪNG GÓC: góc là giao 2 cạnh, tin cậy bằng cạnh kém hơn (tỷ lệ điểm tốt, bình phương).
            # Góc trên cạnh bị vỡ khối (zoom sát) đóng góp ít; cạnh sạch dẫn đường.
            cw = np.full((n, 4), 1e-3)
            for i, det in enumerate(dets):
                if ok[i] and det.edge_inlier:
                    e = det.edge_inlier
                    for ci in range(4):
                        cw[i, ci] = max(1e-3, min(e[(ci - 1) % 4], e[ci]) ** 2)
                elif ok[i]:
                    cw[i, :] = 1.0
            for fi in manual:
                if 0 <= fi < n:
                    cw[fi, :] = 50.0                    # góc chọn tay: ưu tiên tuyệt đối
            w = np.repeat(cw, 2, axis=1)                # 8 cột: (góc, trục)
            if tc.get("trendJoint", True):
                trend = _joint_trend(filled, good, spacing, w, float(tc.get("trendResidKnotMul", 3.0)))
            else:
                trend = _trend_fit(filled, spacing, w)
            resid = float(np.sqrt(np.mean(np.sum((trend[good] - filled[good]) ** 2, axis=-1))))
            if resid <= float(tc.get("trendMaxResidPx", 2.5)):
                detected = trend
                stats_track = 0.0
            else:
                warns.append(Warn("trend_fallback", f"Chuyển động phức tạp (lệch {resid:.1f} px so với đường xu hướng): "
                                                    f"dùng cách làm mượt cũ, nên soát kỹ"))
                method = "poly"
        if method == "poly":
            fps_f = float(info.target_fraction)
            win = max(5, int(round(tc.get("smoothWindowSec", 0.5) * fps_f)) | 1)  # số lẻ
            detected = _poly_smooth(filled, win, int(tc.get("smoothPolyOrder", 2)))
            if tc.get("cornerTracking", True) and len(track_inc) == n and not light:
                # Làm mượt mạnh bỏ được nhiễu dò mép nhưng poster không bám theo dao động thật của biển (camera rung)
                # → nhìn như poster trượt, giật trên biển. Kết hợp: độ dịch frame→frame lấy từ bám mẫu ảnh tại 4 góc
                # (không nhiễu, bám sát viền thật); vị trí tuyệt đối lấy từ bản dò đã làm mượt (sửa trôi tích luỹ
                # của bám góc) bằng cách làm mượt hiệu (dò − bám) trên cửa sổ trackFuseWindowSec.
                base = detected
                inc = np.array([[c if c is not None else (np.nan, np.nan) for c in row] for row in track_inc],
                               dtype=np.float64)
                inc[0] = 0.0
                # Bám nhầm: một góc dịch khác hẳn trung vị 4 góc (khung là vật cứng, 4 góc dịch gần như nhau
                # giữa 2 frame liền nhau; zoom / phối cảnh chỉ làm lệch vài phần px).
                med_inc = np.nanmedian(inc, axis=1, keepdims=True)
                wild = np.linalg.norm(inc - med_inc, axis=2) > float(tc.get("trackOutlierPx", 3.0))
                inc[wild] = np.nan
                binc = np.diff(base, axis=0, prepend=base[:1])
                miss = np.isnan(inc)
                inc[miss] = binc[miss]  # không bám được: dùng độ dịch của bản dò
                track = np.cumsum(inc, axis=0) + base[0]
                fwin = max(5, int(round(tc.get("trackFuseWindowSec", 0.5) * fps_f)) | 1)
                detected = track + _poly_smooth(base - track, fwin, int(tc.get("smoothPolyOrder", 2)))
                stats_track = round(100 * float(1 - miss[..., 0].mean()), 1)
                confirmed = ~miss.any(axis=(1, 2))  # frame có độ dịch xác nhận bằng ảnh ở cả 4 góc
            else:
                stats_track = 0.0
        elif method != "trend":  # "trend" đã có kết quả ở trên, không ghi đè
            detected = _gauss_smooth(filled, tc["smoothSigma"])
            stats_track = 0.0
        # Lọc nhảy: frame có gia tốc vọt lên bất thường mà không được ảnh xác nhận (không bám được góc) thì
        # nội suy cong mượt lại, tránh poster dịch đột ngột sang chỗ khác. Chuyển động thật đã được bám góc
        # xác nhận (vd. camera rung) thì giữ nguyên.
        if tc.get("despike", True):
            detected, spikes = _despike(detected, confirmed, set(manual), float(tc.get("spikeMinPx", 1.0)),
                                        float(tc.get("spikeFactor", 4.0)))
            if spikes:
                warns.append(Warn("despiked", f"Đã nội suy mượt {len(spikes)} frame poster nhảy đột ngột", spikes))
        for fi, q in manual.items():
            if 0 <= fi < n:
                detected[fi] = q
    for s, e in _runs(ok):
        if (e - s + 1) > tc["maxGapFrames"] or s == 0 or e == n - 1:
            if not all(fi in manual for fi in (s, e)):
                warns.append(Warn("needs_pick", f"Dò thất bại frame {s}–{e}: nên chọn tay (lệnh pick)",
                                  list(range(s, e + 1))))

    # --- Nới khung (D4.6) ---
    bc = c["bleed"]
    blur_max = max(blurs) if blurs else 0.0
    blur_min = min(blurs) if blurs else 0.0
    expand = int(math.ceil(blur_max)) + bc["safetyPx"]
    if bc.get("fixedExpandPx") is not None:
        # Sửa 30/11/2026 (dev yêu cầu): nới cố định cho mọi template thay vì tự tính theo viền nhoè.
        expand = int(bc["fixedExpandPx"])
        if blur_max > expand:
            warns.append(Warn("blur_over_expand", f"Viền nhoè đo được {blur_max:.0f} px > nới {expand} px: "
                                                  f"kiểm tra sót xanh ở trang soát"))
    if "expandPx" in overrides and overrides["expandPx"] is not None:
        expand = int(overrides["expandPx"])
    if expand > bc["capPx"]:
        warns.append(Warn("expand_cap", f"Viền nhoè {blur_max:.0f} px → nới {expand} px vượt trần {bc['capPx']} px, đã khoá ở trần"))
        expand = bc["capPx"]
    if blur_max - blur_min > bc["spreadWarnPx"]:
        warns.append(Warn("blur_spread", f"Viền nhoè chênh lệch lớn trong video ({blur_min:.0f}–{blur_max:.0f} px)"))
    despill = key.kind == "green" and blur_max >= 1.0  # khử hắt sáng chỉ có nghĩa với phông xanh
    if overrides.get("despill") is not None:
        despill = bool(overrides["despill"])

    base = detected[:1] if group == "A" else detected
    quads = np.stack([expand_quad(q, expand) for q in base])

    # --- posterRatio (D5.2) ---
    tilts = np.array([tilt_score(q) for q in base])
    ref = base[int(np.argmin(tilts))]
    r_meas = measured_ratio(ref)
    (pw, ph), snapped, ambiguous = snap_ratio(r_meas)
    if snapped is None:
        warns.append(Warn("ratio_nonstandard", f"posterRatio đo được {r_meas:.3f} không khớp tỷ lệ chuẩn"))
    elif ambiguous:
        warns.append(Warn("ratio_ambiguous", f"posterRatio {r_meas:.3f} lưỡng lự giữa hai tỷ lệ chuẩn, đã chọn {snapped}"))
    if overrides.get("posterRatio"):
        pr = overrides["posterRatio"]
        pw, ph = pr["w"], pr["h"]
        snapped = f"ghi đè {pw}:{ph}"

    # --- previewFrame (D5.4 / mục 10.2) ---
    pf_cfg = c["previewFrame"]
    sharp_a = np.array(sharp)
    if overrides.get("previewFrame") is not None:
        pframe = int(np.clip(overrides["previewFrame"], 0, n - 1))
    elif group == "A":
        lo, hi = int(n * pf_cfg["staticMiddleFrac"]), int(math.ceil(n * (1 - pf_cfg["staticMiddleFrac"])))
        hi = max(hi, lo + 1)
        pframe = lo + int(np.argmax(sharp_a[lo:hi]))
    else:
        lo, hi = int(n * pf_cfg["edgeFrac"]), int(math.ceil(n * (1 - pf_cfg["edgeFrac"])))
        hi = max(hi, lo + 1)
        speed = np.zeros(n)
        for i in range(n):
            a, b = max(0, i - 1), min(n - 1, i + 1)
            speed[i] = float(np.mean(np.linalg.norm(detected[b] - detected[a], axis=1)))
        area = np.array([signed_area(q) for q in detected])
        tilt = np.array([tilt_score(q) for q in detected])

        def norm(v):
            v = v[lo:hi]
            return (v - v.min()) / (v.max() - v.min() + 1e-9)
        score = norm(sharp_a) - norm(speed) + 0.5 * norm(area) - 0.5 * norm(tilt)
        bad = np.array([not ok[i] for i in range(lo, hi)])
        score[bad] -= 10
        pframe = lo + int(np.argmax(score))

    # --- Kích thước ảnh mẫu (D6.3): cạnh dài = lần to nhất khung xuất hiện ---
    longest = max(float(edge_lengths(q).max()) for q in quads)
    L = int(min(math.ceil(longest), c["posterMaxPx"]))
    ratio = pw / ph
    poster_size = (L, max(1, round(L / ratio))) if ratio >= 1 else (max(1, round(L * ratio)), L)

    stats = {
        "maxCornerDevPx": round(maxdev, 2),
        "okFrames": int(sum(ok)),
        "blurSamples": [round(b, 1) for b in blurs],
        "keyColor": key.to_dict(),
        "cornerTrackedPct": stats_track,
        "posterLongestPx": round(longest, 1),
    }
    return Analysis(
        info=info, key=key, n_frames=n, group=group, quads_detected=detected, quads=quads,
        expand_px=expand, blur_max=blur_max, blur_min=blur_min, despill=despill,
        preview_frame=pframe, poster_ratio=(pw, ph), ratio_measured=r_meas, ratio_snapped=snapped,
        poster_size=poster_size, interpolated=interpolated, ok_flags=ok, frame_md5=md5s,
        warnings=warns, stats=stats,
    )
