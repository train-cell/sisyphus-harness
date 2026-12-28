"""The name of the program, read from brand.toml: no other file of this check holds it."""

from __future__ import annotations

import tomllib
from pathlib import Path

REPO = Path(__file__).resolve().parents[4]


def brand_of(root: Path) -> dict[str, str]:
    """The brand of the folder that is checked. Without one it is that of this repository."""
    file = root / "brand.toml"
    if not file.is_file():
        file = REPO / "brand.toml"
    return {key: str(value) for key, value in tomllib.loads(file.read_text("utf-8")).items()}


BRAND = brand_of(REPO)
