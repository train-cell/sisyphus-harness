"""The arms file of the scripted arms, which test the measuring tools and stand for no model."""

from __future__ import annotations

import json
import sys
from pathlib import Path

SCRIPT = "scripted.py"
PROFILES = "profiles.json"
MODEL = "scripted"


def scripted_arms(folder: Path, suite: Path) -> list[dict[str, object]]:
    """One entry for each profile in `folder`. The first one is the baseline."""
    profiles = json.loads((folder / PROFILES).read_text(encoding="utf-8"))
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
        for name in profiles
    ]
