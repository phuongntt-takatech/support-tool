"""Làm việc với ffmpeg / ffprobe: đọc thông số, đọc frame đã chuẩn hoá, nén video."""
from __future__ import annotations

import json
import shutil
import subprocess
from dataclasses import dataclass, asdict
from fractions import Fraction
from pathlib import Path

import numpy as np

from .config import OUT, cfg
from .util import die, sha256_file


def tool_version(exe: str) -> str | None:
    if not shutil.which(exe):
        return None
    try:
        out = subprocess.run([exe, "-version"], capture_output=True, text=True, timeout=20).stdout
        return out.splitlines()[0] if out else "?"
    except OSError:
        return None


def require_ffmpeg() -> None:
    for exe in (cfg().ffmpeg, cfg().ffprobe):
        if not tool_version(exe):
            die(f"Không tìm thấy '{exe}'. Cài ffmpeg và thêm vào PATH, hoặc đặt đường dẫn trong config.local.json.")


def _ffprobe_json(args: list[str]) -> dict:
    cmd = [cfg().ffprobe, "-v", "error", "-of", "json", *args]
    res = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8")
    if res.returncode != 0:
        die(f"ffprobe lỗi: {res.stderr.strip()}")
    return json.loads(res.stdout or "{}")


def _frac(s: str | None) -> Fraction | None:
    if not s or s in ("0/0", "N/A"):
        return None
    try:
        f = Fraction(s)
        return f if f > 0 else None
    except (ValueError, ZeroDivisionError):
        return None


@dataclass
class ProbeInfo:
    path: str
    sha256: str
    width: int            # kích thước hiển thị (đã tính cờ xoay)
    height: int
    rotation: int
    r_fps: str
    avg_fps: str
    vfr: bool
    target_fps: str       # nhịp sau chuẩn hoá (D6: ≤ 30, cố định)
    nb_frames: int | None
    duration: float
    vcodec: str
    pix_fmt: str
    color_space: str
    has_audio: bool
    audio_codec: str | None
    decimate: bool = False   # video 24 fps bị chuyển lên 30 bằng cách lặp 1/5 frame → bỏ frame lặp khi chuẩn hoá
    pulldown: dict | None = None  # kết quả đo nhịp lặp (để báo cáo)

    def to_dict(self) -> dict:
        return asdict(self)

    @property
    def target_fraction(self) -> Fraction:
        return Fraction(self.target_fps)


def probe(path: Path, *, with_hash: bool = True) -> ProbeInfo:
    data = _ffprobe_json(["-show_streams", "-show_format", str(path)])
    streams = data.get("streams", [])
    v = next((s for s in streams if s.get("codec_type") == "video"), None)
    if v is None:
        die(f"{path.name}: không có luồng hình")
    a = next((s for s in streams if s.get("codec_type") == "audio"), None)

    rotation = 0
    for sd in v.get("side_data_list", []) or []:
        if "rotation" in sd:
            rotation = int(round(float(sd["rotation"])))
    if not rotation and v.get("tags", {}).get("rotate"):
        rotation = int(v["tags"]["rotate"])
    rotation %= 360
    w, h = int(v["width"]), int(v["height"])
    if rotation in (90, 270):
        w, h = h, w

    r = _frac(v.get("r_frame_rate"))
    avg = _frac(v.get("avg_frame_rate")) or r
    if r is None:
        r = avg
    if r is None:
        die(f"{path.name}: không đọc được fps")
    vfr = abs(float(r) - float(avg)) / float(r) > 0.01
    max_fps = cfg()["normalize"]["maxFps"]
    if vfr:
        target = Fraction(min(max_fps, round(float(avg))))
    elif float(r) > max_fps + 0.01:
        target = Fraction(max_fps)
    else:
        target = r

    # Nhịp lặp 1/5 (24 fps bị chuyển lên 30 bằng cách nhân đôi 1 frame mỗi 5 frame): cả cảnh đứng hình
    # 6 lần mỗi giây. Phát hiện được thì bỏ frame lặp, đưa về 24 fps gốc (sửa 07/12/2026).
    pulldown = None
    decimate = False
    if not vfr and cfg()["normalize"].get("decimatePulldown", True) and             (abs(float(r) - 30) < 0.05 or abs(float(r) - 30000 / 1001) < 0.01):
        pulldown = detect_pulldown(path, w, h)
        if pulldown.get("detected"):
            decimate = True
            target = r * Fraction(4, 5)

    nb = v.get("nb_frames")
    duration = float(v.get("duration") or data.get("format", {}).get("duration") or 0)
    return ProbeInfo(
        path=str(path),
        sha256=sha256_file(path) if with_hash else "",
        width=w,
        height=h,
        rotation=rotation,
        r_fps=f"{r.numerator}/{r.denominator}",
        avg_fps=f"{avg.numerator}/{avg.denominator}",
        vfr=vfr,
        target_fps=f"{target.numerator}/{target.denominator}",
        nb_frames=int(nb) if nb and str(nb).isdigit() else None,
        duration=duration,
        vcodec=v.get("codec_name", "?"),
        pix_fmt=v.get("pix_fmt", "?"),
        color_space=v.get("color_space", "unknown"),
        has_audio=a is not None,
        audio_codec=a.get("codec_name") if a else None,
        decimate=decimate,
        pulldown=pulldown,
    )


def detect_pulldown(path: Path, width: int, height: int) -> dict:
    """Đo độ khác biệt giữa mỗi frame và frame liền trước (giải mã nguyên trạng, thu nhỏ, xám). Nếu có một vị trí
    trong mỗi chu kỳ 5 frame mà khác biệt gần 0 so với 4 vị trí kia (ở các chu kỳ có chuyển động) → video bị lặp
    frame theo nhịp 1/5. Lưu đệm theo đường dẫn + dung lượng + thời gian sửa file."""
    nc = cfg()["normalize"]
    st = path.stat()
    cache_key = f"{path.resolve()}|{st.st_size}|{int(st.st_mtime)}"
    cache_path = OUT / "tmp" / "pulldown_cache.json"
    cache = {}
    if cache_path.exists():
        try:
            cache = json.loads(cache_path.read_text(encoding="utf-8"))
        except ValueError:
            cache = {}
    if cache_key in cache:
        return cache[cache_key]
    sw, sh = 160, max(2, int(round(160 * height / max(width, 1))) // 2 * 2)
    cmd = [cfg().ffmpeg, "-v", "error", "-nostdin", "-i", str(path), "-map", "0:v:0", "-an", "-fps_mode", "passthrough",
           "-vf", f"scale={sw}:{sh}:flags=area,format=gray", "-f", "rawvideo", "-pix_fmt", "gray", "-"]
    res = subprocess.run(cmd, capture_output=True)
    size = sw * sh
    n = len(res.stdout) // size
    out = {"detected": False, "frames": n}
    if n >= 30:
        fr = np.frombuffer(res.stdout[: n * size], np.uint8).reshape(n, sh, sw).astype(np.float32)
        d = np.abs(np.diff(fr, axis=0)).mean(axis=(1, 2))          # d[k] = khác biệt frame k+1 so với frame k
        idx = np.arange(1, n)
        best = None
        for ph in range(5):
            dup = d[(idx % 5) == ph]
            oth = d[(idx % 5) != ph]
            # chỉ xét các chu kỳ có chuyển động thật (cảnh đứng yên thì frame nào cũng giống nhau)
            moving = []
            for c0 in range(0, n - 5, 5):
                seg_i = np.arange(max(c0, 1), min(c0 + 5, n))
                segd = d[seg_i - 1]
                ph_mask = (seg_i % 5) == ph
                if ph_mask.any() and (~ph_mask).any():
                    o = np.median(segd[~ph_mask])
                    if o > nc.get("pulldownMinMotion", 0.3):
                        moving.append(float(segd[ph_mask][0]) / o)
            if len(moving) < nc.get("pulldownMinCycles", 8):
                continue
            ratio = float(np.median(moving))
            share = float(np.mean(np.array(moving) < nc.get("pulldownMaxRatio", 0.2)))
            if best is None or ratio < best[1]:
                best = (ph, ratio, share, len(moving))
        if best:
            ph, ratio, share, cycles = best
            out.update({"phase": ph, "ratio": round(ratio, 3), "share": round(share, 3), "cycles": cycles,
                        "detected": ratio < nc.get("pulldownMaxRatio", 0.2) and share >= nc.get("pulldownMinShare", 0.6)})
    cache[cache_key] = out
    cache_path.parent.mkdir(parents=True, exist_ok=True)
    cache_path.write_text(json.dumps(cache, ensure_ascii=False, indent=1), encoding="utf-8")
    return out


def _in_matrix(info: ProbeInfo) -> str:
    cs = info.color_space
    if cs in ("smpte170m", "bt470bg"):
        return "bt601"
    if cs == "bt709":
        return "bt709"
    return "bt709" if info.height >= 720 or info.width >= 1280 else "bt601"


def iter_frames(info: ProbeInfo, *, normalize: bool = True):
    """Đọc frame BGR đúng nhịp đã chuẩn hoá: xoay đúng chiều, fps mục tiêu, frame đầu ở 0.

    Hai lần gọi với cùng video luôn ra cùng chuỗi frame (D6.1).
    """
    fps = info.target_fraction
    vf = []
    if normalize:
        if info.decimate:
            vf.append("decimate=cycle=5")  # bỏ frame giống frame trước nhất trong mỗi chu kỳ 5 frame (frame lặp)
        vf.append("setpts=PTS-STARTPTS")
        vf.append(f"fps=fps={fps.numerator}/{fps.denominator}:round=near")
    vf.append(f"scale=in_color_matrix={_in_matrix(info)}:in_range=tv:flags=bicubic+accurate_rnd+full_chroma_int")
    vf.append("format=bgr24")
    cmd = [cfg().ffmpeg, "-v", "error", "-nostdin", "-i", info.path, "-map", "0:v:0", "-an",
           "-vf", ",".join(vf), "-f", "rawvideo", "-pix_fmt", "bgr24", "-"]
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, bufsize=10 ** 7)
    size = info.width * info.height * 3
    try:
        while True:
            buf = proc.stdout.read(size)
            if len(buf) < size:
                break
            yield np.frombuffer(buf, np.uint8).reshape(info.height, info.width, 3).copy()
    finally:
        proc.stdout.close()
        err = proc.stderr.read().decode("utf-8", "replace")
        proc.stderr.close()
        rc = proc.wait()
        if rc not in (0, None) and rc != -15 and err.strip():
            # Generator có thể bị đóng sớm (break); khi đó ffmpeg có thể báo broken pipe, bỏ qua.
            if "Broken pipe" not in err and "Error writing" not in err:
                die(f"ffmpeg đọc frame lỗi: {err.strip()}")


class Encoder:
    """Nhận frame BGR qua stdin, nén H.264 yuv420p BT.709 (D6.6)."""

    def __init__(self, out: Path, width: int, height: int, fps: Fraction, *, crf: int, preset: str,
                 gop: int, audio_src: str | None = None, audio_copy: bool = True,
                 extra_vf: str | None = None, profile: str | None = None) -> None:
        out.parent.mkdir(parents=True, exist_ok=True)
        cmd = [cfg().ffmpeg, "-v", "error", "-y", "-nostdin",
               "-f", "rawvideo", "-pix_fmt", "bgr24", "-s", f"{width}x{height}",
               "-r", f"{fps.numerator}/{fps.denominator}", "-i", "-"]
        if audio_src:
            cmd += ["-i", audio_src]
        cmd += ["-map", "0:v:0"]
        if audio_src:
            cmd += ["-map", "1:a:0", "-c:a", "copy" if audio_copy else "aac"]
            if not audio_copy:
                cmd += ["-b:a", "160k"]
        else:
            cmd += ["-an"]
        vf = []
        if extra_vf:
            vf.append(extra_vf)
        vf.append("scale=out_color_matrix=bt709:out_range=tv:flags=bicubic+accurate_rnd+full_chroma_int")
        vf.append("format=yuv420p")
        cmd += ["-vf", ",".join(vf),
                "-c:v", "libx264", "-preset", preset, "-crf", str(crf),
                "-g", str(gop), "-keyint_min", str(gop), "-sc_threshold", "0",
                "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv",
                "-movflags", "+faststart"]
        if profile:
            cmd += ["-profile:v", profile]
        cmd += [str(out)]
        self.proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stderr=subprocess.PIPE)
        self.count = 0

    def write(self, frame: np.ndarray) -> None:
        self.proc.stdin.write(np.ascontiguousarray(frame).tobytes())
        self.count += 1

    def close(self) -> None:
        self.proc.stdin.close()
        err = self.proc.stderr.read().decode("utf-8", "replace")
        rc = self.proc.wait()
        if rc != 0:
            die(f"ffmpeg nén lỗi: {err.strip()}")


def transcode(src: Path, out: Path, args: list[str]) -> None:
    cmd = [cfg().ffmpeg, "-v", "error", "-y", "-nostdin", "-i", str(src), *args, str(out)]
    res = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8")
    if res.returncode != 0:
        die(f"ffmpeg lỗi: {res.stderr.strip()}")


def count_frames(path: Path) -> int:
    data = _ffprobe_json(["-count_frames", "-select_streams", "v:0",
                          "-show_entries", "stream=nb_read_frames", str(path)])
    return int(data["streams"][0]["nb_read_frames"])


def first_frame_pts(path: Path) -> float:
    data = _ffprobe_json(["-select_streams", "v:0", "-read_intervals", "%+#1",
                          "-show_entries", "frame=pts_time,best_effort_timestamp_time", str(path)])
    frames = data.get("frames", [])
    if not frames:
        return float("nan")
    t = frames[0].get("pts_time") or frames[0].get("best_effort_timestamp_time")
    return float(t)


def stream_durations(path: Path) -> dict:
    data = _ffprobe_json(["-show_streams", str(path)])
    res = {}
    for s in data.get("streams", []):
        if s.get("duration"):
            res[s["codec_type"]] = float(s["duration"])
    return res


def extract_frame(info_or_path, index: int, width: int, height: int) -> np.ndarray:
    """Lấy đúng frame thứ index (đếm từ 0) của một video đã chuẩn hoá (CFR, frame đầu ở 0)."""
    path = info_or_path.path if isinstance(info_or_path, ProbeInfo) else str(info_or_path)
    cmd = [cfg().ffmpeg, "-v", "error", "-nostdin", "-i", path, "-map", "0:v:0",
           "-vf", f"select=eq(n\\,{index}),scale=in_color_matrix=bt709:in_range=tv:flags=bicubic+accurate_rnd+full_chroma_int,format=bgr24",
           "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "bgr24", "-"]
    res = subprocess.run(cmd, capture_output=True)
    size = width * height * 3
    if res.returncode != 0 or len(res.stdout) < size:
        die(f"Không lấy được frame {index} của {path}: {res.stderr.decode('utf-8', 'replace').strip()}")
    return np.frombuffer(res.stdout[:size], np.uint8).reshape(height, width, 3).copy()
