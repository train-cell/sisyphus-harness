"""Starts a case program of a test without a task: what it says, and where it ran."""

from __future__ import annotations

import shutil
from collections.abc import Mapping
from pathlib import Path

from harness_eval.graders.cases import Claim, claims_of
from harness_eval.graders.processes import Ran
from harness_eval.graders.programs import HELPERS, LANGUAGES, Room
from harness_eval.graders.sandbox import open_box


def room(tmp_path: Path, name: str, files: Mapping[str, str], limit_s: float = 60.0) -> Room:
    """A run with these files, for a task whose right values stand in `tmp_path/task`."""
    secret = tmp_path / "task" / "grader" / "expected.json"
    secret.parent.mkdir(parents=True, exist_ok=True)
    secret.write_text('{"a": {"value": "the right value"}}\n', encoding="utf-8")
    place = (tmp_path / "run").resolve()
    (place / "work").mkdir(parents=True, exist_ok=True)
    language = LANGUAGES[name]
    for rel, text in files.items():
        (place / "work" / rel).parent.mkdir(parents=True, exist_ok=True)
        (place / "work" / rel).write_text(text, encoding="utf-8")
    shutil.copyfile(HELPERS / language.helper, place / "work" / language.helper)
    tool = language.tool()
    return Room(
        place, place / "work", open_box(place, secret.parents[1], secret, tool), tool, limit_s
    )


def said(tmp_path: Path, name: str, files: Mapping[str, str]) -> tuple[dict[str, Claim], Ran]:
    ran = LANGUAGES[name].cases(room(tmp_path, name, files))
    claims, problems = claims_of(ran.text)
    assert problems == []
    return claims, ran
