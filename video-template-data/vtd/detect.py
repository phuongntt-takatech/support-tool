"""D4: dò 4 góc vùng khung (xanh hoặc trắng) trong một frame.

Nhiệm vụ duy nhất: frame vào → quad (+ độ tin cậy) ra. Làm mượt, nới khung, chọn tay là bước sau.
Toạ độ trả về theo quy ước OpenCV (tâm pixel ở số nguyên). Đổi sang quy ước của app (mép pixel)
chỉ diễn ra lúc ghi placeholder.json (xem placeholder.py).

Hai loại khung (sửa 27/11/2026: bộ video có cả khung trắng, không chỉ phông xanh):
- "green": phông xanh. Mặt nạ theo sắc màu (hue), ít phụ thuộc độ sáng; vùng khung = vùng xanh giống tứ giác
  nhất (cỏ, cây lớn hơn nhưng không vuông vức), không có thì vùng xanh lớn nhất.
- "white": màn / biển trắng hoặc kem. Mặt nạ theo khoảng cách màu Lab tới màu chuẩn học được; vì cảnh
  thường có nhiều vùng sáng khác (tường, trần, trời), vùng khung = vùng có hình tứ giác rõ nhất, không
  phải vùng lớn nhất.
"""
from __future__ import annotations

from dataclasses import dataclass, field

import cv2
import numpy as np

from .config import cfg
from .geometry import order_corners, is_valid_quad, line_intersection, signed_area

KIND_LABEL = {"green": "khung xanh", "white": "khung trắng"}


@dataclass
class KeyColor:
    kind: str                # "green" | "white"
    hue: float               # thang OpenCV 0..180
    sat: float
    val: float
    lab: tuple | None = None  # màu chuẩn trong Lab 8-bit của OpenCV (khung trắng)

    def to_dict(self) -> dict:
        d = {"kind": self.kind, "hue": round(self.hue, 1), "sat": round(self.sat, 1), "val": round(self.val, 1)}
        if self.lab is not None:
            d["lab"] = [round(float(x), 1) for x in self.lab]
        return d

    @staticmethod
    def from_dict(d: dict) -> "KeyColor":
        return KeyColor(d.get("kind", "green"), d.get("hue", 0), d.get("sat", 0), d.get("val", 0),
                        tuple(d["lab"]) if d.get("lab") else None)


@dataclass
class Detection:
    quad: np.ndarray | None
    ok: bool
    reasons: list[str] = field(default_factory=list)
    fill_ratio: float = 0.0
    line_rms: float = 0.0
    area: float = 0.0
    touches_border: bool = False
    extra_regions: int = 0
    contour: np.ndarray | None = None
    edge_inlier: list | None = None   # tỷ lệ điểm tốt của 4 cạnh (trên, phải, dưới, trái): độ tin cậy từng cạnh


def _rough_quad(contour: np.ndarray) -> np.ndarray | None:
    hull = cv2.convexHull(contour)
    peri = cv2.arcLength(hull, True)
    for k in np.linspace(0.01, 0.12, 23):
        approx = cv2.approxPolyDP(hull, k * peri, True)
        if len(approx) == 4:
            return order_corners(approx.reshape(4, 2).astype(np.float64))
        if len(approx) < 4:
            break
    return None


def _component_contour(labels: np.ndarray, idx: int) -> np.ndarray:
    region = (labels == idx).astype(np.uint8)
    contours, _ = cv2.findContours(region, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)  # viền ngoài, bỏ lỗ
    return max(contours, key=cv2.contourArea)


def _quad_score(contour: np.ndarray, shape) -> float:
    """Điểm "giống khung": diện tích × mức khớp tứ giác; vùng chạm mép hình bị trừ điểm."""
    rq = _rough_quad(contour)
    if rq is None:
        return 0.0
    qa = signed_area(rq)
    if qa <= 0:
        return 0.0
    fill = cv2.contourArea(contour) / qa
    if fill < 0.88 or fill > 1.06:
        return 0.0
    x, y, w, h = cv2.boundingRect(contour)
    H, W = shape[:2]
    touch = x <= 0 or y <= 0 or x + w >= W or y + h >= H
    return qa * fill * (0.2 if touch else 1.0)


def _components(mask: np.ndarray, min_area: float):
    n, labels, stats, _ = cv2.connectedComponentsWithStats(mask, connectivity=8)
    idxs = [i for i in range(1, n) if stats[i, cv2.CC_STAT_AREA] >= min_area]
    return labels, stats, idxs


def _pick_component(labels, stats, idxs, shape) -> int:
    """Chọn vùng khung: vùng giống tứ giác nhất (cỏ, cây, áo xanh... thường lớn nhưng không vuông vức);
    không vùng nào giống tứ giác thì lấy vùng lớn nhất."""
    scored = [(i, _quad_score(_component_contour(labels, i), shape)) for i in idxs]
    scored = [s for s in scored if s[1] > 0]
    if scored:
        return max(scored, key=lambda s: s[1])[0]
    return max(idxs, key=lambda i: stats[i, cv2.CC_STAT_AREA])


def _learn_green(frames: list[np.ndarray]) -> KeyColor | None:
    hues, sats, vals = [], [], []
    for f in frames:
        hsv = cv2.cvtColor(f, cv2.COLOR_BGR2HSV)
        h, s, v = hsv[..., 0], hsv[..., 1], hsv[..., 2]
        cand = ((h >= 35) & (h <= 90) & (s >= 80) & (v >= 40)).astype(np.uint8)
        cand = cv2.morphologyEx(cand, cv2.MORPH_OPEN, np.ones((5, 5), np.uint8))
        labels, stats, idxs = _components(cand, f.shape[0] * f.shape[1] * cfg()["detect"]["minAreaFrac"])
        if not idxs:
            continue
        idx = _pick_component(labels, stats, idxs, f.shape)
        sel = labels == idx
        hues.append(h[sel]); sats.append(s[sel]); vals.append(v[sel])
    if not hues:
        return None
    return KeyColor("green", float(np.median(np.concatenate(hues))), float(np.median(np.concatenate(sats))),
                    float(np.median(np.concatenate(vals))))


def _learn_white(frames: list[np.ndarray]) -> KeyColor | None:
    d = cfg()["detect"]
    best = None
    for f in frames:
        hsv = cv2.cvtColor(f, cv2.COLOR_BGR2HSV)
        s, v = hsv[..., 1], hsv[..., 2]
        cand = ((s <= d["whiteMaxSat"]) & (v >= d["whiteMinVal"])).astype(np.uint8)
        cand = cv2.morphologyEx(cand, cv2.MORPH_OPEN, np.ones((5, 5), np.uint8))
        labels, stats, idxs = _components(cand, f.shape[0] * f.shape[1] * d["minAreaFrac"])
        for i in idxs:
            sc = _quad_score(_component_contour(labels, i), f.shape)
            if sc > 0 and (best is None or sc > best[0]):
                best = (sc, f, labels == i)
    if best is None:
        return None
    _, f, sel = best
    # Chỉ lấy phần lõi (co vào) để màu chuẩn không lẫn viền
    core = cv2.erode(sel.astype(np.uint8), np.ones((7, 7), np.uint8)).astype(bool)
    if core.sum() < 50:
        core = sel
    hsv = cv2.cvtColor(f, cv2.COLOR_BGR2HSV)
    lab = cv2.cvtColor(f, cv2.COLOR_BGR2LAB)
    return KeyColor("white", float(np.median(hsv[..., 0][core])), float(np.median(hsv[..., 1][core])),
                    float(np.median(hsv[..., 2][core])), tuple(float(np.median(lab[..., c][core])) for c in range(3)))


def learn_key_color(frames: list[np.ndarray], prefer: str | None = None) -> KeyColor | None:
    """B1 (D4.1): học màu khung của chính video. prefer: "green" / "white" (ghi đè trong sổ ghi) hoặc None = tự nhận
    (thử xanh trước, không có vùng xanh nào thì thử trắng)."""
    if prefer == "white":
        return _learn_white(frames)
    if prefer == "green":
        return _learn_green(frames)
    return _learn_green(frames) or _learn_white(frames)


def key_map(frame: np.ndarray, key: KeyColor) -> np.ndarray:
    """B2: mức "giống màu khung" 0..1."""
    d = cfg()["detect"]
    if key.kind == "white":
        lab = cv2.cvtColor(frame, cv2.COLOR_BGR2LAB).astype(np.float32)
        de = np.sqrt(((lab - np.array(key.lab, np.float32)) ** 2).sum(axis=2))
        tol = d["whiteLabTol"]
        return np.clip((tol + 4 - de) / 8.0, 0, 1).astype(np.float32)
    # Khung xanh: so theo sắc màu, ít phụ thuộc độ sáng (bóng râm vẫn là xanh)
    hsv = cv2.cvtColor(frame, cv2.COLOR_BGR2HSV).astype(np.float32)
    h, s, v = hsv[..., 0], hsv[..., 1], hsv[..., 2]
    dh = np.abs(h - key.hue)
    dh = np.minimum(dh, 180 - dh)
    tol = d["hueTol"]
    m_h = np.clip((tol + 4 - dh) / 8.0, 0, 1)
    min_sat = min(d["minSat"], 0.5 * key.sat)
    m_s = np.clip((s - (min_sat - 20)) / 40.0, 0, 1)
    m_v = np.clip((v - (d["minVal"] - 15)) / 30.0, 0, 1)
    return (m_h * m_s * m_v).astype(np.float32)


green_map = key_map  # tên cũ


def _refine_points(frame_f: np.ndarray, pts: np.ndarray, normal: np.ndarray, rng: float) -> np.ndarray:
    """Dời từng điểm viền theo pháp tuyến tới điểm giữa dải chuyển màu.

    Mức pha trộn tính tuyến tính theo màu: chiếu màu từng điểm lên đoạn [màu nền bên ngoài → màu khung
    bên trong] của chính đường cắt đó; mép = chỗ pha trộn 50%. Không dùng mức "giống màu khung" (phi tuyến,
    làm quad co vào khoảng 0,5 px).
    """
    steps = np.linspace(-rng, rng, int(rng * 8) + 1, dtype=np.float32)
    xs = (pts[:, 0:1] + steps[None, :] * normal[0]).astype(np.float32)
    ys = (pts[:, 1:2] + steps[None, :] * normal[1]).astype(np.float32)
    col = cv2.remap(frame_f, xs, ys, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)  # (N, S, 3)
    cin = col[:, :4].mean(axis=1)
    cout = col[:, -4:].mean(axis=1)
    d = cin - cout
    dd = np.einsum("nc,nc->n", d, d)
    good = dd > 400  # chênh màu đủ lớn (≈ 20 mức) mới tin được
    prof = np.einsum("nsc,nc->ns", col - cout[:, None, :], d) / np.maximum(dd, 1e-6)[:, None]
    above = prof >= 0.5
    cross = above[:, :-1] & ~above[:, 1:]  # chuyển từ trong (khung) ra ngoài
    has = cross.any(axis=1)
    k = np.argmax(cross, axis=1)
    rows = np.arange(len(pts))
    p0 = prof[rows, k]
    p1 = prof[rows, np.minimum(k + 1, len(steps) - 1)]
    frac = np.where(np.abs(p0 - p1) > 1e-6, (p0 - 0.5) / (p0 - p1 + 1e-12), 0.5)
    s = steps[k] + frac * (steps[1] - steps[0])
    out = pts + s[:, None] * normal[None, :]
    return out[has & good]


def _refine_points_green(frame_f: np.ndarray, pts: np.ndarray, normal: np.ndarray, rng_in: float,
                         rng_out: float) -> np.ndarray:
    """Khung xanh (sửa 07/12/2026): dời điểm viền tới mép XANH THẬT theo độ xanh G − max(R, B) (tuyến tính theo
    màu, giữ đúng điểm pha trộn 50%).

    Khe tối quanh màn hình thường bị ánh xanh hắt lên (xanh lá rất tối, đổi theo frame và theo khối nén): mặt nạ
    theo sắc độ coi khe đó là xanh, cách cũ (chiếu màu giữa hai đầu đường cắt) bắt nhầm mép ngoài của khe (chỗ đổi
    màu mạnh nhất, cách mép thật 3–5 px). Cách mới: mức trong = độ xanh sâu bên trong (`rng_in` px), mức ngoài =
    độ xanh thấp nhất phía ngoài; mép = chỗ ĐẦU TIÊN đi từ trong ra mà độ xanh xuống dưới nửa chừng.
    """
    n_s = int((rng_in + rng_out) * 4) + 1
    steps = np.linspace(-rng_in, rng_out, n_s, dtype=np.float32)
    xs = (pts[:, 0:1] + steps[None, :] * normal[0]).astype(np.float32)
    ys = (pts[:, 1:2] + steps[None, :] * normal[1]).astype(np.float32)
    col = cv2.remap(frame_f, xs, ys, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)  # (N, S, 3) BGR
    ge = col[..., 1] - np.maximum(col[..., 0], col[..., 2])
    lev_in = np.median(ge[:, :8], axis=1)
    lev_out = ge.min(axis=1)
    good = (lev_in - lev_out) > 40
    half = 0.5 * (lev_in + lev_out)
    above = ge >= half[:, None]
    cross = above[:, :-1] & ~above[:, 1:]
    has = cross.any(axis=1) & above[:, :8].all(axis=1)  # phía trong phải thật sự xanh
    k = np.argmax(cross, axis=1)
    rows = np.arange(len(pts))
    p0 = ge[rows, k]
    p1 = ge[rows, np.minimum(k + 1, n_s - 1)]
    frac = np.where(np.abs(p0 - p1) > 1e-6, (p0 - half) / (p0 - p1 + 1e-12), 0.5)
    s = steps[k] + frac * (steps[1] - steps[0])
    out = pts + s[:, None] * normal[None, :]
    return out[has & good]


def _fit_line(points: np.ndarray, inlier_px: float, segments: int = 12):
    """Khớp đường thẳng chống điểm lạc theo ĐA SỐ ĐOẠN (sửa 07/12/2026).

    Khi khung to (camera zoom sát), nén video làm mép vỡ thành từng khối lệch 3–5 px, mỗi frame ở chỗ khác; khớp
    Huber + bỏ điểm lạc dễ chọn nhầm nhóm điểm → cạnh nghiêng sai, góc ở đầu cạnh nhảy ±5 px. Cách mới: chia cạnh
    thành `segments` đoạn, lấy điểm trung vị mỗi đoạn; thử mọi đường qua 2 điểm trung vị, chọn đường có trung vị
    độ lệch (của mọi điểm) nhỏ nhất (LMedS, tất định); rồi khớp lại bình phương nhỏ nhất trên các điểm cách đường đó
    ≤ inlier_px. Trả (điểm gốc, hướng, rms trên điểm tốt, tỷ lệ điểm lạc)."""
    vx, vy, x0, y0 = cv2.fitLine(points.astype(np.float32), cv2.DIST_HUBER, 0, 0.01, 0.01).ravel()
    dirv = np.array([vx, vy], dtype=np.float64)
    normal = np.array([-vy, vx], dtype=np.float64)
    p0 = np.array([x0, y0], dtype=np.float64)
    t = (points - p0) @ dirv
    r = (points - p0) @ normal
    order = np.argsort(t)
    t, r = t[order], r[order]
    if len(t) >= segments * 4:
        chunks = np.array_split(np.arange(len(t)), segments)
        mt = np.array([np.median(t[c]) for c in chunks])
        mr = np.array([np.median(r[c]) for c in chunks])
        best = None
        for a_i in range(segments):
            for b_i in range(a_i + 1, segments):
                if mt[b_i] - mt[a_i] < 1e-6:
                    continue
                slope = (mr[b_i] - mr[a_i]) / (mt[b_i] - mt[a_i])
                icpt = mr[a_i] - slope * mt[a_i]
                med = float(np.median(np.abs(r - (slope * t + icpt))))
                if best is None or med < best[0]:
                    best = (med, slope, icpt)
        _, slope, icpt = best
        resid_all = r - (slope * t + icpt)
    else:
        resid_all = r
    inl_sorted = np.abs(resid_all) <= inlier_px
    inl = np.zeros(len(points), bool)
    inl[order] = inl_sorted
    resid = resid_all
    if inl.sum() >= 20:
        vx, vy, x0, y0 = cv2.fitLine(points[inl].astype(np.float32), cv2.DIST_L2, 0, 0.01, 0.01).ravel()
        normal = np.array([-vy, vx], dtype=np.float64)
        resid = (points[inl] - [x0, y0]) @ normal
    rms = float(np.sqrt(np.mean(resid ** 2))) if len(resid) else 99.0
    return np.array([x0, y0], np.float64), np.array([vx, vy], np.float64), rms, 1.0 - inl.mean()


def detect_quad(frame: np.ndarray, key: KeyColor, gmap: np.ndarray | None = None) -> Detection:
    d = cfg()["detect"]
    H, W = frame.shape[:2]
    word = "vùng trắng" if key.kind == "white" else "vùng xanh"
    if gmap is None:
        gmap = key_map(frame, key)
    mask = (gmap >= 0.5).astype(np.uint8)
    mask = cv2.morphologyEx(mask, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
    mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, np.ones((5, 5), np.uint8))
    labels, stats, idxs = _components(mask, H * W * d["minAreaFrac"])
    if not idxs:
        return Detection(None, False, [f"không thấy {word}"])
    if key.kind == "white":
        scored = [(i, _quad_score(_component_contour(labels, i), frame.shape)) for i in idxs]
        scored = [s for s in scored if s[1] > 0]
        if not scored:
            return Detection(None, False, [f"{word} không giống hình 4 cạnh"])
        idx = max(scored, key=lambda s: s[1])[0]
    else:
        idx = _pick_component(labels, stats, idxs, frame.shape)
    big = float(stats[idx, cv2.CC_STAT_AREA])
    extra = sum(1 for i in idxs if i != idx and stats[i, cv2.CC_STAT_AREA] > big * d["secondRegionFrac"])
    if key.kind == "white":
        extra = 0  # cảnh có nhiều vùng sáng là bình thường với khung trắng
    x, y, w, h = stats[idx, :4]
    touches = x <= 0 or y <= 0 or x + w >= W or y + h >= H

    frame_f = frame.astype(np.float32)
    contour = _component_contour(labels, idx)
    rough = _rough_quad(contour)
    det = Detection(None, False, [], touches_border=touches, extra_regions=extra, contour=contour)
    if rough is None:
        det.reasons.append(f"{word} không giống hình 4 cạnh")
        return det

    pts = contour.reshape(-1, 2).astype(np.float64)
    # Gán điểm viền cho cạnh gần nhất, bỏ phần sát góc (góc mờ / bo).
    dists, params = [], []
    for i in range(4):
        a, b = rough[i], rough[(i + 1) % 4]
        ab = b - a
        L2 = float(ab @ ab)
        t = np.clip(((pts - a) @ ab) / L2, 0, 1)
        proj = a + t[:, None] * ab
        dists.append(np.linalg.norm(pts - proj, axis=1))
        params.append(((pts - a) @ ab) / L2)
    dists = np.stack(dists, axis=1)
    side = np.argmin(dists, axis=1)
    ex = d["cornerExcludeFrac"]
    lines, rms_all, out_all = [], [], []
    for i in range(4):
        t = params[i]
        sel = (side == i) & (t > ex) & (t < 1 - ex) & (dists[:, i] < 6)
        sp = pts[sel]
        if len(sp) < 20:
            det.reasons.append(f"cạnh {i} có quá ít điểm")
            return det
        a, b = rough[i], rough[(i + 1) % 4]
        dirv = (b - a) / np.linalg.norm(b - a)
        normal = np.array([dirv[1], -dirv[0]])  # pháp tuyến ra ngoài
        if key.kind == "green" and d.get("greenEdgeExcess", True):
            refined = _refine_points_green(frame_f, sp, normal, float(d.get("refineInPx", 10.0)),
                                           float(d.get("refineOutPx", 6.0)))
        else:
            refined = _refine_points(frame_f, sp, normal, d["refineRangePx"])
        if len(refined) < 20:
            det.reasons.append(f"cạnh {i}: không tìm được mép")
            return det
        p0, dv, rms, outl = _fit_line(refined, d["lineInlierPx"])
        rms_all.append(rms)
        out_all.append(outl)
        lines.append((p0, dv))

    corners = np.array([line_intersection(*lines[(i - 1) % 4], *lines[i]) for i in range(4)])
    quad = order_corners(corners)
    det.quad = quad
    det.line_rms = max(rms_all)
    det.edge_inlier = [1.0 - o for o in out_all]
    det.area = signed_area(quad)
    det.fill_ratio = float(cv2.contourArea(contour)) / max(det.area, 1.0)
    valid, why = is_valid_quad(quad, min_area=H * W * d["minAreaFrac"])
    if not valid:
        det.reasons.append(why)
    if det.line_rms > d["maxLineRmsPx"]:
        det.reasons.append(f"cạnh không thẳng (rms {det.line_rms:.2f} px)")
    if max(out_all) > d["maxOutlierFrac"]:
        det.reasons.append(f"mép bị che / lệch nhiều ({max(out_all) * 100:.0f}% điểm lạc)")
    if det.fill_ratio < d["minFillRatio"] or det.fill_ratio > 1.04:
        det.reasons.append(f"{word} không khớp tứ giác (lấp {det.fill_ratio:.3f})")
    det.ok = not det.reasons
    return det
