"""The arms file of the scripted arms, which test the measuring tools and stand for no model."""

from __future__ import annotations

import hashlib
import json
import sys
from pathlib import Path

SCRIPT = "scripted.py"
PROFILES = "profiles.json"
PRICES = "prices.json"
MODEL = "scripted"


def scripted_arms(folder: Path, suite: Path) -> list[dict[str, object]]:
    """One entry for each profile in `folder`. The first one is the baseline."""
    program = [sys.executable, "-I", str((folder / SCRIPT).resolve())]
    return [
        {
            "name": name,
            "version": "1.0.0",
            "adapter": "generic",
            "command": [*program, name, str(suite.resolve())],
            "stdin": "prompt",
            "usage_dialect": "openai_responses",
            "model_id": MODEL,
            "local": False,
        }
        for name in load_profiles(folder)
    ]


def load_profiles(folder: Path) -> dict[str, dict[str, float]]:
    found: dict[str, dict[str, float]] = json.loads((folder / PROFILES).read_text(encoding="utf-8"))
    return found


def arms_digest(folder: Path) -> str:
    """One digest over the script, its profiles and its prices."""
    digest = hashlib.sha256()
    for name in (SCRIPT, PROFILES, PRICES):
        content = (folder / name).read_bytes()
        digest.update(f"{name}\0{len(content)}\0".encode())
        digest.update(content)
    return digest.hexdigest()
