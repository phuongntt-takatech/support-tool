import io
import json
import math
from pathlib import Path

from PIL import Image, ImageStat

from .config import CACHE_DIR

HASH_CACHE = CACHE_DIR / "existing_signatures_v2.json"


def signature(image: Image.Image) -> list[float]:
    rgba = image.convert("RGBA")
    bbox = rgba.getchannel("A").point(lambda v: 255 if v > 8 else 0).getbbox()
    if bbox:
        rgba = rgba.crop(bbox)
    opaque = rgba.getchannel("A").point(lambda v: 255 if v > 128 else 0)
    if opaque.getbbox():
        mean = [round(v) for v in ImageStat.Stat(rgba.convert("RGB"), mask=opaque).mean]
    else:
        mean = [0, 0, 0]
    return [dhash(rgba), *mean, round(math.log(rgba.width / rgba.height), 4)]


def dhash(rgba: Image.Image, size: int = 16) -> int:
    # Mid-grey keeps both white-on-transparent and black-on-transparent stickers distinguishable.
    canvas = Image.new("RGBA", rgba.size, (128, 128, 128, 255))
    canvas.alpha_composite(rgba)
    pixels = canvas.convert("L").resize((size + 1, size), Image.LANCZOS).tobytes()
    bits = 0
    for row in range(size):
        for col in range(size):
            i = row * (size + 1) + col
            bits = (bits << 1) | (pixels[i] > pixels[i + 1])
    return bits


def signature_bytes(data: bytes) -> list[float]:
    with Image.open(io.BytesIO(data)) as image:
        return signature(image)


def is_duplicate(a: list[float], b: list[float], cfg: dict) -> bool:
    if bin(int(a[0]) ^ int(b[0])).count("1") > cfg["maxHammingDistance"]:
        return False
    if max(abs(x - y) for x, y in zip(a[1:4], b[1:4])) > cfg["maxColorDelta"]:
        return False
    return abs(a[4] - b[4]) <= cfg["maxAspectLogDelta"]


def existing_signatures(art_dir: Path, files: list[str]) -> dict[str, list[float]]:
    cache = {}
    if HASH_CACHE.exists():
        try:
            cache = json.loads(HASH_CACHE.read_text(encoding="utf-8"))
        except ValueError:
            cache = {}
    result, fresh = {}, {}
    for rel in files:
        path = art_dir / rel
        if not path.is_file():
            continue
        stat = path.stat()
        key = f"{rel}|{stat.st_size}|{int(stat.st_mtime)}"
        if key in cache:
            value = cache[key]
        else:
            try:
                with Image.open(path) as image:
                    value = signature(image)
            except OSError:
                continue
        fresh[key] = value
        result[rel] = value
    HASH_CACHE.parent.mkdir(parents=True, exist_ok=True)
    HASH_CACHE.write_text(json.dumps(fresh), encoding="utf-8")
    return result


def find_matches(target: list[float], pool: dict[str, list[float]], config: dict) -> list[str]:
    return [name for name, sig in pool.items() if is_duplicate(target, sig, config["duplicate"])]
