import json
from pathlib import Path

TOOL_DIR = Path(__file__).resolve().parent.parent
INPUT_DIR = TOOL_DIR / "input"
OUT_DIR = TOOL_DIR / "out"
STAGING_DIR = OUT_DIR / "staging"
REPORT_DIR = OUT_DIR / "report"
FIREBASE_DIR = OUT_DIR / "firebase_upload"
CACHE_DIR = OUT_DIR / "cache"
REGISTRY_FILE = TOOL_DIR / "registry" / "imports.json"
PLAN_FILE = STAGING_DIR / "plan.json"


def _deep_merge(base: dict, override: dict) -> dict:
    for key, value in override.items():
        if isinstance(value, dict) and isinstance(base.get(key), dict):
            _deep_merge(base[key], value)
        else:
            base[key] = value
    return base


def load_config() -> dict:
    config = json.loads((TOOL_DIR / "config.json").read_text(encoding="utf-8"))
    local = TOOL_DIR / "config.local.json"
    if local.exists():
        _deep_merge(config, json.loads(local.read_text(encoding="utf-8")))
    return config


class Paths:
    def __init__(self, config: dict):
        repo = Path(config["posterMakerRepo"])
        self.repo = repo
        self.category_json = repo / config["categoryJson"]
        self.art_dir = repo / config["assetPackArtDir"]
        self.festival_source = repo / config["festivalSource"]
        self.google_services = repo / config["googleServicesJson"]

    def check(self) -> list[str]:
        problems = []
        if not self.repo.is_dir():
            problems.append(f"Không thấy repo PosterMaker: {self.repo}")
        if not self.category_json.is_file():
            problems.append(f"Không thấy file JSON: {self.category_json}")
        if not self.art_dir.is_dir():
            problems.append(f"Không thấy thư mục art của asset pack: {self.art_dir}")
        return problems
