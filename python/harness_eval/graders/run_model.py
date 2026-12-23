"""What the runners of the three languages share: the order they get and what they return."""

from __future__ import annotations

import secrets
import shutil
from dataclasses import dataclass, field
from pathlib import Path
from typing import NamedTuple

from harness_eval.graders.model import TaskSpec

NOT_TRUSTED = "ERR_TEST_RUN_NOT_TRUSTED"
START_LIMIT_S = 300.0
RULE_FILES = ("facts.toml", "structure.toml")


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


def grouped(tests: list[tuple[str, str, str]]) -> dict[str, list[Outcome]]:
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
    """Copy the tests of the judge into the copy of the answer. Returns them by their place."""
    found = test_files(task)
    for rel, source in found.items():
        target = work / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, target)
    return found
