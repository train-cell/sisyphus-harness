"""A teacher, an author and students for the tests of the distillation. All of them are scripts in
the place of models: what they show is how the loop decides, and nothing about any model. The arena
in which the students work, and the grader that judges them, are the real ones."""

from __future__ import annotations

import json
import sys
import tempfile
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import pytest
from harness_eval.arena.cleanup import remove_tree
from harness_eval.graders.authoring import write_task
from harness_memory.distill import (
    Distilled,
    Lesson,
    Limits,
    NotReached,
    Student,
    approval_digest,
    distill,
    read_lesson,
)
from harness_memory.distill.author import CommandAuthor, Request, Written
from harness_memory.distill.purse import LimitPurse, Need
from harness_memory.vault.index import Json
from tests.harness_eval.arena.arena_kit import CODE_FILE, READ, SOLVED, code_draft

KNOWN, *OTHERS = TASKS = ("sum-one", "sum-two", "sum-three")
LIMITS = Limits(
    tokens_per_attempt=1000, tokens_per_text=2000, cost_per_attempt=0.01, cost_per_text=0.1
)
END = "print(END)\n"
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


def usage(tokens: int) -> str:
    counts = {"input_tokens": tokens - 10, "input_tokens_details": {"cached_tokens": 0}}
    return f"print({json.dumps({'usage': counts | {'output_tokens': 10}})!r})\n"


def student(code: str, tokens: int = 100, **more: Any) -> Student:
    """`code` sees `skill`, the text that it was given or "", and `solve()`, which does the task."""
    program = (
        READ
        + "place = pathlib.Path(sys.argv[1])\n"
        + "skill = ''.join(p.read_text('utf-8') for p in place.rglob('SKILL.md'))\n"
        + f"def solve():\n    pathlib.Path({CODE_FILE!r}).write_text({SOLVED!r})\n"
        + "END = '{\"final_text\": \"έτοιμο\"}'\n" + usage(tokens) + code + END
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


# What an author does here in the place of a model: it says the text of this round, if there is one.
SAYS = """import json, sys
request, texts = json.load(sys.stdin), json.loads(sys.argv[1])
text = texts[request["round"] - 1]
print(json.dumps({"text": text, "tokens": 500, "cost_usd": 0.05}))
"""


class Scripted(CommandAuthor):  # watches: what the author of the program is asked
    """An author that gives these texts, one in each round."""

    def __init__(self, texts: list[str], before: Callable[[], None] = lambda: None) -> None:
        super().__init__([sys.executable, "-c", SAYS, json.dumps(texts)])
        self.asked: list[Request] = []
        self._before = before

    def write(self, request: Request) -> Written:
        self._before()
        self.asked.append(request)
        return super().write(request)


class Pocket(LimitPurse):  # watches: what the real purse sets aside and settles
    """The purse of the program with so many tokens, in a file of its own."""

    def __init__(self, tokens: int = 10**9) -> None:
        self._folder = tempfile.TemporaryDirectory(prefix="purse-")
        super().__init__(Path(self._folder.name, "purse.json"), tokens)
        self.aside: dict[str, Need] = {}
        self.ended: list[tuple[str, int | None]] = []

    def set_aside(self, name: str, need: Need) -> str:
        wall = super().set_aside(name, need)
        if not wall:
            self.aside[name] = need
        return wall

    def settle(self, name: str, tokens: int | None, cost_usd: float | None) -> None:
        super().settle(name, tokens, cost_usd)
        self.ended.append((name, tokens))


def when(place: Path, rule: str) -> str:
    """A student that does its task when this holds: `skill` is the text that it was given or "",
    `task` is the name of its example, and `run` says how many times it had this example before,
    with a skill or without one. It counts in a file in `place`."""
    return (
        f"task = next(name for name in {TASKS!r} if f'ομάδα {{name}}.' in prompt)\n"
        f"count = pathlib.Path({str(place)!r}) / f'{{task}}-{{bool(skill)}}'\n"
        "with count.open('a') as seen:\n    seen.write('x')\n"
        "run = len(count.read_text())\n"
        f"if {rule}:\n    solve()\n"
    )


def rounds_with_students(work: Path) -> list[int]:
    """For each round that had students: one kind of them, or also those without the skill."""
    places = sorted(work.glob("round-*/arms.json"))
    return [len(json.loads(path.read_text(encoding="utf-8"))) for path in places]


LEARNS = "if 'RECIPE' in skill:\n    solve()\n"
type Outcome = tuple[Distilled | NotReached, Scripted, Pocket]


def run(
    root: Path, *texts: str, who: Student | None = None, purse: Pocket | None = None, **more: Any
) -> Outcome:
    author = Scripted(list(texts or (SKILL,)))
    pocket = purse or Pocket()
    suite = root / "examples"
    if not suite.exists():
        examples(root)
    arm = who or student(LEARNS)
    done = distill(root / "work", a_lesson(), suite, arm, author, pocket, LIMITS, **more)
    return done, author, pocket
