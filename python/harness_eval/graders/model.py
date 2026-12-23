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
    "structure",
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
    """What a text answer must name, one of each group of `must`, and may not state (`claims`).

    With `asks` the answer must also ask something. `must_not` is the first form of `claims`: its
    texts may not stand anywhere. It goes as soon as every task uses `claims`.
    """

    must: tuple[tuple[str, ...], ...]
    claims: tuple[tuple[str, ...], ...]
    asks: bool
    must_not: tuple[str, ...] = ()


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
    tests_expected: int
    twin_of: str | None
    good: Answer
    bad: tuple[Answer, ...]
    facts: Facts | None
    structure: Structure | None
    equivalent: tuple[Equivalent, ...] = ()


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
    scorer_sha256: str = ""
