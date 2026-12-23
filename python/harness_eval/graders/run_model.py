"""What the runners of the three languages share: the order they get and what they return."""

from __future__ import annotations

import json
import secrets
import shutil
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, NamedTuple

from harness_eval.graders.model import TaskSpec
from harness_eval.graders.processes import RunnerError

NOT_TRUSTED = "ERR_TEST_RUN_NOT_TRUSTED"
START_LIMIT_S = 300.0
RULE_FILES = ("equivalent.toml", "facts.toml", "structure.toml")


class Outcome(NamedTuple):
    status: str
    message: str


@dataclass(frozen=True)
class Order:
    """One run: `work` holds the answer, `workdir` is the folder of this run around it."""

    work: Path
    workdir: Path
    limit_s: float
    word: str = field(default_factory=lambda: f"word-{secrets.token_hex(12)}")
    token: str = field(default_factory=lambda: secrets.token_hex(16))


@dataclass
class Report:
    """What one run reported. `problem` says why the run gives no verdict for the tests."""

    outcomes: dict[str, list[Outcome]] = field(default_factory=dict)
    canaries: frozenset[str] = frozenset()
    problem: str = ""


STATUSES = ("pass", "fail", "skip")


def read_report(path: Path) -> dict[str, Any]:
    """The report of a run: a token, and [name, status, message] of each test. Another shape means
    that the judge itself does not work, so it is an error and not a failed answer."""
    try:
        found = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError, RecursionError) as error:
        raise RunnerError(f"the report cannot be read: {error}") from error
    return checked_report(found)


def checked_report(found: object) -> dict[str, Any]:
    tests = found.get("tests") if isinstance(found, dict) else None
    if not isinstance(found, dict) or not isinstance(tests, list):
        raise RunnerError("the report has the wrong shape")
    if not isinstance(found.get("token"), str):
        raise RunnerError("the report has the wrong shape")
    for item in tests:
        is_row = isinstance(item, list) and len(item) == 3
        if not is_row or not all(isinstance(part, str) for part in item):
            raise RunnerError("the report has a test of the wrong shape")
        if item[1] not in STATUSES:
            raise RunnerError(f"the report has the unknown status {item[1]}")
    return dict(found)


def grouped(tests: list[list[str]]) -> dict[str, list[Outcome]]:
    outcomes: dict[str, list[Outcome]] = {}
    for name, status, message in tests:
        outcomes.setdefault(name, []).append(Outcome(status, message))
    return outcomes


def test_files(task: TaskSpec) -> dict[str, Path]:
    """Every test and helper file of the judge, by its place in the project. The visible tests come
    from the task and not from the workspace. A file with rules is not a test."""
    found = {rel: task.root / "repo" / rel for rel in task.tests}
    grader = task.root / "grader"
    for source in sorted(grader.rglob("*")):
        rel = source.relative_to(grader).as_posix()
        if source.is_file() and rel not in RULE_FILES:
            found[rel] = source
    return found


def new_name(prefix: str = "") -> str:
    """A name for a canary that looks like any other name."""
    return f"{prefix}{secrets.choice('abcdef')}{secrets.token_hex(5)}"


def add_tests(task: TaskSpec, work: Path) -> dict[str, Path]:
    """Copy the tests of the judge to their places in `work`. Returns them by their place."""
    found = test_files(task)
    for rel, source in found.items():
        target = work / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, target)
    return found
