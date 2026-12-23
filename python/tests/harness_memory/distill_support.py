"""A teacher, an author and students for the tests of the distillation. All of them are scripts:
what they show is how the loop decides, and nothing about any model."""

from __future__ import annotations

import json
import sys
from collections.abc import Callable, Iterator
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import pytest
from harness_eval.arena.cleanup import remove_tree
from harness_eval.arena.task import Suite, suite_digest
from harness_eval.graders.authoring import write_task
from harness_memory.distill import (
    Lesson,
    Limits,
    Student,
    Tally,
    Trial,
    approval_digest,
    read_lesson,
)
from harness_memory.distill.author import Request, Written
from harness_memory.distill.purse import Need
from harness_memory.distill.trial import digest_of
from harness_memory.vault.index import Json
from tests.harness_eval.arena.arena_kit import CODE_FILE, READ, SOLVED, code_draft

KNOWN, *OTHERS = TASKS = ("sum-one", "sum-two", "sum-three")
LIMITS = Limits(
    tokens_per_attempt=1000, tokens_per_text=2000, cost_per_attempt=0.01, cost_per_text=0.1
)
COUNTS = {"input_tokens": 90, "input_tokens_details": {"cached_tokens": 0}, "output_tokens": 10}
USAGE = f"print({json.dumps({'usage': COUNTS})!r})\n"
END = 'print(\'{"final_text": "έτοιμο"}\')\n'
SKILL = """---
name: sum-a-list
description: Adds numbers of a list. Use when a function returns a fixed number in place of a sum.
---
# Άθροιση

Read the test first. RECIPE: use the function of the language that adds a whole list.

## Check
The visible test passes.
"""
# Put together here, because no file of the project holds a path like that as it is.
SOMEBODYS_HOME = "/".join(("", "Users", "nobody"))
SOLUTION = (
    "def total(xs):\n    # adds all of them, and nothing for an empty list, as asked\n"
    "    return sum(xs)\n"
)


def lesson_json(**members: Any) -> Json:
    check = {"check_id": "c1", "outcome": "passed", "detail": "", "evidence": "evidence://ab"}
    base: Json = {
        "task_id": KNOWN,
        "goal": "Η total πρέπει να προσθέτει τους αριθμούς.",
        "steps": [{"did": "read: calc/total.py", "saw": "return 0"}],
        "written": [SOLUTION],
        "answer": "έτοιμο",
        "checks": [check],
        "run_id": "run-1",
        "model_id": "teacher",
        "from_outside": ["network"],
    }
    return base | members


def approved(**members: Any) -> Json:
    value = lesson_json(**members)
    return value | {"approved": {"by": "owner", "sha256": approval_digest(value)}}


def a_lesson() -> Lesson:
    return read_lesson(approved())


def examples(root: Path, *ids: str) -> Path:
    """Tasks of one kind. Each of them is asked for in other words."""
    for task_id in ids or TASKS:
        draft = code_draft(task_id)
        draft["prompt"] += f"\nΤο ζητά η ομάδα {task_id}.\n"
        write_task(root / "examples" / "tasks" / task_id, draft)
    return root / "examples"


def student(code: str, **more: Any) -> Student:
    """`code` sees `skill`, the text that it was given or "", and `solve()`, which does the task."""
    program = (
        READ
        + "place = pathlib.Path(sys.argv[1])\n"
        + "skill = ''.join(p.read_text('utf-8') for p in place.rglob('SKILL.md'))\n"
        + f"def solve():\n    pathlib.Path({CODE_FILE!r}).write_text({SOLVED!r})\n"
        + USAGE + code + END
    )  # fmt: skip
    arm = {
        "name": "student",
        "version": "1.0.0",
        "adapter": "generic",
        "command": [sys.executable, "-c", program, "{skill}"],
        "stdin": "prompt",
        "usage_dialect": "openai_responses",
        "model_id": "small",
        "local": True,
    }
    return Student(arm, **more)


@pytest.fixture(autouse=True)
def no_places_stay(tmp_path: Path) -> Iterator[None]:
    """A round that was refused keeps the folders of its students as a proof. A test needs none."""
    yield
    for kept in tmp_path.rglob("places.json"):
        remove_tree(Path(json.loads(kept.read_text())["root"]))


def program(root: Path, code: str, *, text: str = SKILL) -> list[str]:
    """The command `run` with everything that it needs, and an author that counts its calls."""
    root.mkdir(exist_ok=True)
    if not (root / "examples").exists():
        examples(root)
    author = (
        "import json, sys\nsys.stdin.read()\n"
        f"open({str(root / 'asked')!r}, 'a').write('x')\n"
        f"print(json.dumps({{'text': {text!r}, 'tokens': 50, 'cost_usd': 0}}))\n"
    )
    (root / "author.py").write_text(author)
    (root / "lesson.json").write_text(json.dumps(approved()))
    (root / "student.json").write_text(json.dumps(student(code).arm))
    given = {
        "lesson": root / "lesson.json", "suite": root / "examples", "out": root / "work",
        "student": root / "student.json", "author": f"{sys.executable} {root / 'author.py'}",
        "tokens": 50_000, "tokens-per-attempt": 1000, "tokens-per-text": 1000,
    }  # fmt: skip
    options = [text for name, value in given.items() for text in (f"--{name}", str(value))]
    return [sys.executable, "-m", "harness_memory.distill", "run", *options]


@dataclass
class Scripted:
    """An author that gives these texts, one in each round."""

    texts: list[str]
    asked: list[Request] = field(default_factory=list)
    before: Callable[[], None] = lambda: None

    def write(self, request: Request) -> Written:
        self.before()
        self.asked.append(request)
        return Written(self.texts[request.round - 1], tokens=500, cost_usd=0.05)


@dataclass
class Pocket:
    """A purse with so many tokens."""

    left: int = 10**9
    aside: dict[str, Need] = field(default_factory=dict)
    ended: list[tuple[str, int | None, float | None]] = field(default_factory=list)

    def set_aside(self, name: str, need: Need) -> str:
        if name not in self.aside:
            if need.tokens > self.left:
                return f"{need.tokens} tokens are wanted and {self.left} are left"
            self.left -= need.tokens
            self.aside[name] = need
        return ""

    def settle(self, name: str, tokens: int | None, cost_usd: float | None) -> None:
        self.ended.append((name, tokens, cost_usd))


@dataclass
class Classroom:
    """Stands in for the arena: `solves(task, text of the skill, number of the run)` decides. The
    arena itself is used by the tests that say so."""

    solves: Callable[[str, str, int], bool]
    trials: list[tuple[Path, bool]] = field(default_factory=list)
    last_words: str = "last words"

    def __call__(
        self, folder: Path, suite: Suite, student: Student, skill: Path, *,
        repeat: int, seed: int, with_bare: bool, tokens: int,
    ) -> Trial:  # fmt: skip
        self.trials.append((folder, with_bare))
        text = (skill / "SKILL.md").read_text()

        def tallies(text: str) -> tuple[Tally, ...]:
            runs = range(1, repeat + 1)
            return tuple(
                Tally(task.spec.id, sum(self.solves(task.spec.id, text, run) for run in runs),
                      repeat)
                for task in suite.tasks
            )  # fmt: skip

        with_skill, without = tallies(text), tallies("") if with_bare else ()
        cells = len(with_skill) + len(without)
        faults = {it.task: [self.last_words] for it in with_skill if it.solved < repeat}
        return Trial(
            with_skill, without, cells * repeat, cells * repeat * 100, 0.001 * cells * repeat,
            suite_digest(suite.root), digest_of(skill), "0" * 64, faults,
        )  # fmt: skip
