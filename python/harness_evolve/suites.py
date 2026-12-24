"""The open suites of the program: everybody may see these tasks, and every change is tried on all
of them (plan §11.2)."""

from __future__ import annotations

from functools import cache
from pathlib import Path
from typing import Final

from harness_eval.arena.task import load_suite

ROOT: Final = Path(__file__).resolve().parents[2]
# The examples of a weakness come from here, in a checkout of this project.
OPEN_SUITE: Final = ROOT / "evals" / "dev"
OPEN_SUITES: Final = (OPEN_SUITE, ROOT / "evals" / "frozen")


@cache
def largest_limit(suites: tuple[Path, ...] = OPEN_SUITES) -> int:
    """The most tokens that a task of them allows for one attempt."""
    return max(task.spec.token_limit for root in suites for task in load_suite(root).tasks)


@cache
def tasks_in(suites: tuple[Path, ...] = OPEN_SUITES) -> int:
    return sum(len(load_suite(root).tasks) for root in suites)
