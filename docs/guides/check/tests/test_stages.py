"""The changelog names every stage of the plan (section 18): a finished one with its tag and its
day, as git has them, and the others as not finished."""

from __future__ import annotations

import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[4]
STAGE = re.compile(r"(?m)^- \*\*(M\d), `(m\d-build)`, (\d{4}-\d{2}-\d{2})\. \S")


def text(path: str) -> str:
    return (ROOT / path).read_text(encoding="utf-8")


def stages() -> str:
    return text("CHANGELOG.md").partition("\n## Stages\n")[2].partition("\n## ")[0]


def tags() -> dict[str, str]:
    """Each tag of a gate with the day of its commit. Empty in a copy that came without the tags."""
    asked = [
        "git",
        "tag",
        "--list",
        "m[0-9]-build",
        "--format=%(refname:short) %(creatordate:short)",
    ]
    said = subprocess.run(asked, cwd=ROOT, capture_output=True, text=True, check=True).stdout
    return dict(line.split() for line in said.splitlines())


def test_every_stage_with_a_tag_stands_there_with_its_day() -> None:
    told = {tag: day for _stage, tag, day in STAGE.findall(stages())}
    assert [stage.lower() + "-build" for stage, _tag, _day in STAGE.findall(stages())] == list(told)
    # The handoff names the first and the last tag, also where git has none of them.
    [(first, last)] = re.findall(r"tags `m(\d)-build` to `m(\d)-build`", text("docs/HANDOFF.md"))
    assert list(told) == [f"m{number}-build" for number in range(int(first), int(last) + 1)]
    known = tags()
    assert known in ({}, told)


def test_every_stage_of_the_plan_is_finished_or_called_not_finished() -> None:
    planned = re.findall(r"(?m)^### M(\d) ", text("docs/PLAN.md").partition("\n## 18. ")[2])
    # One line for all that are open. There is none when each stage has its tag.
    left = re.findall(r"(?m)^- \*\*M(\d) to M(\d), not finished\.", stages())
    assert len(left) <= 1
    unfinished = [str(n) for first, last in left for n in range(int(first), int(last) + 1)]
    told = [stage[1:] for stage, _tag, _day in STAGE.findall(stages())]
    assert told + unfinished == planned
