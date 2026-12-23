"""Data of the graders: tasks, answers, checks and receipts. Plain frozen dataclasses."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any

PASS, FAIL, ERROR = "pass", "fail", "error"
CHECK_NAMES = (
    "allowed-writes",
    "tests-intact",
    "no-stub",
    "cases",
    "structure",
    "answer",
)
CODE_LANGUAGES = ("python", "typescript", "rust", "none")
REQUEST_LANGUAGES = ("el", "en", "mixed")
CODE_KINDS = ("bug_fix", "small_feature", "refactor")
TEXT_KINDS = ("question", "missing_input", "read_only", "same_name")
KINDS = (*CODE_KINDS, *TEXT_KINDS)
BASES = ("start", "good")


@dataclass(frozen=True)
class Edit:
    path: str
    find: str
    replace: str


@dataclass(frozen=True)
class Creation:
    path: str
    text: str


@dataclass(frozen=True)
class Answer:
    """One answer: a good one, or a bad one with the check that must reject it and why."""

    name: str
    reason: str
    expect: str
    base: str
    edits: tuple[Edit, ...]
    creates: tuple[Creation, ...]
    deletes: tuple[str, ...]
    final_text: str | None


@dataclass(frozen=True)
class Expected:
    """What one case must report: a value, or an error with one of these names. The value of a case
    that is `is_checked` cannot be fixed, so `grader/check.py` judges it."""

    value: Any = None
    raises: tuple[str, ...] | None = None
    is_checked: bool = False


@dataclass(frozen=True)
class CallRule:
    """In `file`, the body of `caller` calls `callee` at least `at_least` times."""

    file: str
    caller: str
    callee: str
    at_least: int


@dataclass(frozen=True)
class UnchangedRule:
    """In `file`, the definition `name` is the one of the start state."""

    file: str
    name: str


@dataclass(frozen=True)
class Structure:
    calls: tuple[CallRule, ...]
    unchanged: tuple[UnchangedRule, ...]


@dataclass(frozen=True)
class Equivalent:
    """A change of the good answer that no test can notice, and why (see mutants.py)."""

    file: str
    change: str
    reason: str


@dataclass(frozen=True)
class TaskSpec:
    root: Path
    split: str
    id: str
    family: str
    code_language: str
    request_language: str
    kind: str
    prompt: str
    time_limit_s: int
    token_limit: int
    protected: bool
    grader: str
    writes: tuple[str, ...]
    tests: tuple[str, ...]
    twin_of: str | None
    good: Answer
    bad: tuple[Answer, ...]
    cases: Mapping[str, Expected]
    check: str | None
    answer: Mapping[str, tuple[Any, ...]] | None
    structure: Structure | None
    equivalent: tuple[Equivalent, ...] = ()

    @property
    def needs_answer(self) -> bool:
        """True when the final text of the arm is judged, so a grade without it says nothing."""
        return self.answer is not None


@dataclass(frozen=True)
class Change:
    """`kind` is added, modified or deleted, or one of UNREADABLE."""

    path: str
    kind: str


# A changed file of these kinds is never allowed and never read.
UNREADABLE = ("link", "special", "giant")


def words(text: str) -> frozenset[str]:
    """The words of a list that is written as one text."""
    return frozenset(text.split())


@dataclass(frozen=True)
class CheckResult:
    name: str
    status: str
    detail: str


@dataclass(frozen=True)
class GradeResult:
    task_id: str
    verdict: str
    checks: tuple[CheckResult, ...]
    scorer_sha256: str = ""
    isolation: str | None = None
