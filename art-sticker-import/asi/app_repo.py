import json
import re
from collections import Counter
from dataclasses import dataclass, field
from pathlib import Path

from .config import Paths


def normalize_name(name: str) -> str:
    return re.sub(r"\s+", " ", name.strip().lower())


def festival_key(name: str) -> str:
    return re.sub(r"[^a-z0-9]", "", name.lower())


def folder_index(folder: str) -> int | None:
    match = re.match(r"^(\d+)\s", folder)
    return int(match.group(1)) if match else None


def folder_label(folder: str) -> str:
    return re.sub(r"^\d+\s+", "", folder)


@dataclass
class CategoryBlock:
    name: str
    folder: str
    files: list[str]
    start: int = -1
    end: int = -1
    base_indent: str = "    "
    unit: str = "    "
    dirty: bool = False
    is_new: bool = False
    original_files: list[str] = field(default_factory=list)


def render_block(block: CategoryBlock) -> str:
    b, u = block.base_indent, block.unit
    lines = [
        "{",
        f'{b}{u}"name": {json.dumps(block.name, ensure_ascii=False)},',
        f'{b}{u}"folder": {json.dumps(block.folder, ensure_ascii=False)},',
    ]
    if block.files:
        lines.append(f'{b}{u}"files": [')
        lines.append(",\n".join(f"{b}{u}{u}{json.dumps(f, ensure_ascii=False)}" for f in block.files))
        lines.append(f"{b}{u}]")
    else:
        lines.append(f'{b}{u}"files": []')
    lines.append(f"{b}}}")
    return "\n".join(lines)


def _top_level_object_spans(text: str) -> list[tuple[int, int]]:
    spans, depth, in_string, escaped, start = [], 0, False, False, -1
    for i, ch in enumerate(text):
        if in_string:
            if escaped:
                escaped = False
            elif ch == "\\":
                escaped = True
            elif ch == '"':
                in_string = False
            continue
        if ch == '"':
            in_string = True
        elif ch in "[{":
            if ch == "{" and depth == 1:
                start = i
            depth += 1
        elif ch in "]}":
            depth -= 1
            if ch == "}" and depth == 1:
                spans.append((start, i + 1))
    return spans


class CategoryDocument:
    """Edits art_category.json in place so untouched categories keep their exact bytes."""

    def __init__(self, path: Path):
        self.path = path
        self.text = path.read_text(encoding="utf-8")
        data = json.loads(self.text)
        spans = _top_level_object_spans(self.text)
        if len(spans) != len(data):
            raise ValueError("Không tách được các category trong JSON (số block không khớp).")
        self.blocks: list[CategoryBlock] = []
        for item, (start, end) in zip(data, spans):
            line_start = self.text.rfind("\n", 0, start) + 1
            base = self.text[line_start:start]
            chunk = self.text[start:end]
            name_line = next((l for l in chunk.splitlines() if '"name"' in l), "")
            leading = name_line[: len(name_line) - len(name_line.lstrip())]
            unit = leading[len(base):] or "    "
            files = list(item.get("files") or [])
            self.blocks.append(CategoryBlock(
                name=item["name"], folder=item["folder"], files=files,
                start=start, end=end, base_indent=base, unit=unit,
                original_files=list(files),
            ))

    def format_problems(self) -> list[str]:
        problems = []
        for block in self.blocks:
            if render_block(block) != self.text[block.start:block.end]:
                problems.append(f'Category "{block.name}" có format lạ, tool không ghi lại đúng từng byte được.')
        return problems

    def find(self, name: str) -> CategoryBlock | None:
        key = normalize_name(name)
        for block in self.blocks:
            if normalize_name(block.name) == key or normalize_name(folder_label(block.folder)) == key \
                    or normalize_name(block.folder) == key:
                return block
        return None

    def next_folder_index(self) -> int:
        indexes = [folder_index(b.folder) for b in self.blocks]
        return max([i for i in indexes if i is not None], default=0) + 1

    def prepend_files(self, block: CategoryBlock, files: list[str]) -> None:
        block.files = list(files) + block.files
        block.dirty = True

    def add_category(self, name: str, folder: str, files: list[str]) -> CategoryBlock:
        style = Counter((b.base_indent, b.unit) for b in self.blocks).most_common(1)
        base, unit = style[0][0] if style else ("    ", "    ")
        block = CategoryBlock(name=name, folder=folder, files=list(files),
                              base_indent=base, unit=unit, dirty=True, is_new=True)
        self.blocks.append(block)
        return block

    def to_text(self) -> str:
        text = self.text
        existing = [b for b in self.blocks if not b.is_new]
        for block in sorted((b for b in existing if b.dirty), key=lambda b: b.start, reverse=True):
            text = text[:block.start] + render_block(block) + text[block.end:]
        new_blocks = [b for b in self.blocks if b.is_new]
        if new_blocks:
            shift = sum(len(render_block(b)) - (b.end - b.start) for b in existing if b.dirty)
            insert_at = (existing[-1].end + shift) if existing else text.index("[") + 1
            addition = "".join(f",\n{b.base_indent}{render_block(b)}" for b in new_blocks)
            if not existing:
                addition = "\n" + addition[2:]
            text = text[:insert_at] + addition + text[insert_at:]
        json.loads(text)
        return text

    def save(self) -> None:
        tmp = self.path.with_suffix(self.path.suffix + ".tmp")
        tmp.write_text(self.to_text(), encoding="utf-8", newline="\n")
        tmp.replace(self.path)


def list_pack_files(art_dir: Path) -> set[str]:
    return {p.relative_to(art_dir).as_posix() for p in art_dir.rglob("*") if p.is_file()}


def festival_keys(paths: Paths) -> set[str]:
    if not paths.festival_source.is_file():
        return set()
    source = paths.festival_source.read_text(encoding="utf-8")
    names = re.findall(r'Festival\(\s*"([^"]+)"', source)
    for also in re.findall(r"alsoMatches\s*=\s*listOf\(([^)]*)\)", source):
        names += re.findall(r'"([^"]+)"', also)
    return {festival_key(n) for n in names}


def storage_bucket(paths: Paths) -> str:
    try:
        data = json.loads(paths.google_services.read_text(encoding="utf-8"))
        return data["project_info"]["storage_bucket"]
    except Exception:
        return "<storage-bucket>"


def audit(paths: Paths) -> tuple[list[str], list[str]]:
    errors, warnings = [], []
    doc = CategoryDocument(paths.category_json)
    pack = list_pack_files(paths.art_dir)
    listed = []
    for block in doc.blocks:
        for f in block.files:
            listed.append(f)
            if not f.startswith(block.folder + "/"):
                errors.append(f'"{f}" không nằm trong folder "{block.folder}" của category "{block.name}".')
    for f, count in Counter(listed).items():
        if count > 1:
            errors.append(f'"{f}" bị liệt kê {count} lần trong JSON.')
    for f in sorted(set(listed) - pack):
        errors.append(f'Có trong JSON nhưng thiếu ảnh trong asset pack: "{f}".')
    for f in sorted(pack - set(listed)):
        warnings.append(f'Có ảnh trong asset pack nhưng JSON không liệt kê: "{f}".')
    warnings += doc.format_problems()
    return errors, warnings
