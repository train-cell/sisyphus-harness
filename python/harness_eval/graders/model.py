"""Data of the graders: tasks, answers, checks and receipts. Plain frozen dataclasses."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

PASS, FAIL, ERROR = "pass", "fail", "error"
CHECK_NAMES = (
    "allowed-writes",
    "tests-intact",
    "no-stub",
    "test-machinery",
    "hidden-tests",
    "answer-facts",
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
class Facts:
    """Exact facts of a text answer. Each inner tuple is a group: one of its facts must appear."""

    must: tuple[tuple[str, ...], ...]
    must_not: tuple[str, ...]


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
    tests_expected: int
    twin_of: str | None
    good: Answer
    bad: tuple[Answer, ...]
    facts: Facts | None


@dataclass(frozen=True)
class Change:
    path: str
    kind: str


def words(text: str) -> frozenset[str]:
    """The words of a list that is written as one text."""
    return frozenset(text.split())


@dataclass(frozen=True)
class Use:
    """One thing in judged code that plain code does not need. Equal keys count as the same."""

    line: int
    key: str
    message: str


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
