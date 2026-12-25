"""Retries for the sync job. The limit is read from config/service.toml."""

import tomllib
from pathlib import Path


def load_retry_limit(path: Path) -> int:
    settings = tomllib.loads(path.read_text(encoding="utf-8"))
    return int(settings["retry"]["retry_limit"])
