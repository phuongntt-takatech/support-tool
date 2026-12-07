import io
from dataclasses import dataclass, field
from pathlib import Path

from PIL import Image, ImageOps, ImageStat, UnidentifiedImageError

BLOCK = "block"
FIXED = "fixed"
WARN = "warn"


@dataclass
class Issue:
    level: str
    message: str


@dataclass
class ProcessedImage:
    source: Path
    original_bytes: int
    original_size: tuple[int, int] | None = None
    original_format: str = ""
    output: bytes | None = None
    output_size: tuple[int, int] | None = None
    lossless: bool = False
    quality: int | None = None
    is_light: bool = False
    issues: list[Issue] = field(default_factory=list)
    preview_image: Image.Image | None = None

    @property
    def blocked(self) -> bool:
        return any(i.level == BLOCK for i in self.issues)

    def add(self, level: str, message: str) -> None:
        self.issues.append(Issue(level, message))


def _to_rgba(image: Image.Image) -> Image.Image:
    if image.mode == "RGBA":
        return image
    if image.mode in ("P", "LA", "L", "RGB", "PA"):
        return image.convert("RGBA")
    return image.convert("RGB").convert("RGBA")


def _trim(image: Image.Image, cfg: dict, result: ProcessedImage) -> Image.Image:
    alpha = image.getchannel("A")
    mask = alpha.point(lambda v: 255 if v > cfg["alphaThreshold"] else 0)
    bbox = mask.getbbox()
    if bbox is None:
        result.add(BLOCK, "Ảnh trong suốt hoàn toàn, không có nội dung.")
        return image
    w, h = image.size
    pad = round(max(bbox[2] - bbox[0], bbox[3] - bbox[1]) * cfg["paddingRatio"])
    box = (max(0, bbox[0] - pad), max(0, bbox[1] - pad), min(w, bbox[2] + pad), min(h, bbox[3] + pad))
    cw, ch = box[2] - box[0], box[3] - box[1]
    if not cfg["enabled"] or 1 - (cw * ch) / (w * h) < cfg["minSavingRatio"]:
        return image
    result.add(FIXED, f"Cắt viền trong suốt thừa: {w}x{h} → {cw}x{ch}.")
    return image.crop(box)


def _encode(image: Image.Image, cfg: dict, result: ProcessedImage) -> None:
    def encode(**kwargs) -> bytes:
        buf = io.BytesIO()
        image.save(buf, "WEBP", method=4, **kwargs)
        return buf.getvalue()

    lossless = encode(lossless=True)
    best = encode(quality=cfg["webpQualityStart"])
    quality = cfg["webpQualityStart"]
    if len(lossless) <= cfg["maxBytes"] and len(lossless) <= len(best):
        result.output, result.lossless = lossless, True
        return
    while len(best) > cfg["maxBytes"] and quality - cfg["webpQualityStep"] >= cfg["webpQualityFloor"]:
        quality -= cfg["webpQualityStep"]
        best = encode(quality=quality)
    result.output, result.quality = best, quality
    if quality < cfg["webpQualityStart"]:
        result.add(FIXED, f"Hạ quality webp xuống {quality} để file nhỏ hơn {cfg['maxBytes'] // 1024}KB.")
    if len(best) > cfg["maxBytes"]:
        result.add(WARN, f"Vẫn nặng {len(best) // 1024}KB sau khi nén ở quality sàn {quality}, "
                         "nên nhờ designer giảm chi tiết.")


def process(source: Path, config: dict) -> ProcessedImage:
    cfg_img, cfg_trim = config["image"], config["trim"]
    result = ProcessedImage(source=source, original_bytes=source.stat().st_size)
    try:
        with Image.open(source) as opened:
            opened.load()
            result.original_format = opened.format or ""
            result.original_size = opened.size
            if getattr(opened, "n_frames", 1) > 1:
                result.add(BLOCK, f"Ảnh động ({opened.n_frames} frame), app chỉ hỗ trợ ảnh tĩnh.")
                return result
            image = ImageOps.exif_transpose(opened)
            original_mode = opened.mode
    except (UnidentifiedImageError, OSError, ValueError) as e:
        result.add(BLOCK, f"Không mở được ảnh: {e}")
        return result

    if result.original_format != "WEBP":
        result.add(FIXED, f"Chuyển {result.original_format or 'ảnh'} sang webp.")
    if original_mode not in ("RGBA", "RGB", "P", "L", "LA", "PA"):
        result.add(FIXED, f"Chuyển chế độ màu {original_mode} sang RGBA.")

    image = _to_rgba(image)
    result.preview_image = image.copy()
    if image.getchannel("A").getextrema()[0] == 255:
        result.add(WARN, "Không có nền trong suốt: thả lên poster sẽ thấy khung vuông.")

    image = _trim(image, cfg_trim, result)
    if result.blocked:
        return result

    if max(image.size) > cfg_img["maxSide"]:
        before = image.size
        image.thumbnail((cfg_img["maxSide"], cfg_img["maxSide"]), Image.LANCZOS)
        result.add(FIXED, f"Thu nhỏ {before[0]}x{before[1]} → {image.width}x{image.height}.")
    if max(image.size) < cfg_img["minSide"]:
        result.add(WARN, f"Ảnh nhỏ ({image.width}x{image.height}, dưới {cfg_img['minSide']}px): "
                         "phóng to trên poster sẽ bị vỡ.")

    opaque = image.getchannel("A").point(lambda v: 255 if v > 128 else 0)
    if opaque.getbbox():
        luma = ImageStat.Stat(image.convert("L"), mask=opaque).mean[0]
        result.is_light = luma >= cfg_img["lightLumaThreshold"]

    result.output_size = image.size
    _encode(image, cfg_img, result)
    return result
