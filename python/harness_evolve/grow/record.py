"""The plugins that this program has grown, by their artifact id (plan §12, H3).

The store knows which artifacts are live and which are archived, but not what a plugin is for. This
file keeps that small thing for each plugin the growth staged: the capability it answers and the
language of the case. It is a note of this program, under the app home; it is never the kernel's
record and it never decides anything. Whether a plugin is live is read from the kernel each time."""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Final

from harness_evolve.observe.record import Json

FILE: Final = "plugins.json"


def _folder(app_home: Path) -> Path:
    return app_home / "grow"


def remember(app_home: Path, artifact_id: str, capability: str, language: str | None) -> None:
    """Notes one plugin. A note of the same plugin is replaced, so the file keeps one line each."""
    notes = plugins_of(app_home)
    notes[artifact_id] = {"capability": capability, "language": language or "en"}
    folder = _folder(app_home)
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    temporary = folder / f"{FILE}.tmp"
    fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as handle:
        handle.write(json.dumps(notes, ensure_ascii=False, sort_keys=True))
    temporary.replace(folder / FILE)


def plugins_of(app_home: Path) -> dict[str, Json]:
    """The notes of the plugins, by artifact id. A file that is not there has no plugins."""
    path = _folder(app_home) / FILE
    if not path.is_file():
        return {}
    found: dict[str, Json] = json.loads(path.read_text(encoding="utf-8"))
    return found
