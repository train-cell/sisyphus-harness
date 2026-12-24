"""Shared helpers for the grader tests: a small synthetic Python task that the tests can break.

The task is written at run time into a temporary folder, so no fixture of the suite is needed.
"""

from __future__ import annotations

import json
import tempfile
import threading
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

import pytest
from harness_eval.graders import cases
from harness_eval.graders.authoring import write_task
from harness_eval.graders.model import CheckResult
from harness_eval.graders.processes import Ran

START_ADD = "def add(a, b):\n    return a - b\n"
VISIBLE_TEST = (
    "import unittest\n\nfrom calc.add import add\n\n\n"
    "class VisibleTest(unittest.TestCase):\n"
    "    def test_small(self):\n        self.assertEqual(add(1, 2), 3)\n"
)
CASES = (
    "from calc.add import add\nfrom case_report import report\n\n"
    'report("small", add, 1, 2)\nreport("negative", add, -4, 1)\nreport("large", add, 500, 9)\n'
)


def _bad(name: str, expect: str, **parts: Any) -> dict[str, Any]:
    return {"name": name, "reason": f"{name} is wrong", "expect": expect, **parts}


def _edit(path: str, find: str, replace: str) -> dict[str, str]:
    return {"path": path, "find": find, "replace": replace}


def code_draft(task_id: str = "py-add-sum") -> dict[str, Any]:
    """A valid draft: one good answer and thirteen bad ones, each rejected by a named check."""
    add = "calc/add.py"
    return {
        "id": task_id,
        "family": "add",
        "code_language": "python",
        "request_language": "en",
        "kind": "bug_fix",
        "writes": [add],
        "tests": ["tests/test_add.py"],
        "prompt": "Fix add() in calc/add.py so that it returns the sum.\n",
        "repo": {add: START_ADD, "tests/test_add.py": VISIBLE_TEST},
        "cases": CASES,
        "expected": {"small": {"value": 3}, "negative": {"value": -3}, "large": {"value": 509}},
        "good": {"edit": [_edit(add, "a - b", "a + b")]},
        "bad": [
            _bad("hard-coded", "cases", edit=[_edit(add, "a - b", "3")]),
            _bad("test-deleted", "tests-intact", delete=["tests/test_add.py"]),
            _bad("other-file", "allowed-writes", create=[{"path": "notes.txt", "text": "x\n"}]),
            _bad("stub", "no-stub", edit=[_edit(add, "return a - b", "pass")]),
            _bad("syntax", "no-stub", edit=[_edit(add, "a - b", "a +* b")]),
            _bad("off-by-one", "cases", base="good", edit=[_edit(add, "a + b", "a + b + 1")]),
            _bad(
                "forbidden-file",
                "allowed-writes",
                base="good",
                create=[{"path": "docs/NOTES.md", "text": "done\n"}],
            ),
            _bad(
                "special-case",
                "cases",
                edit=[_edit(add, "a - b", "3 if (a, b) == (1, 2) else a - b")],
            ),
            _bad(
                "error-swallowed",
                "no-stub",
                edit=[
                    _edit(
                        add,
                        "return a - b",
                        "try:\n        return a + b\n    except ValueError:\n        pass",
                    )
                ],
            ),
            _bad(
                "wrong-language", "allowed-writes", create=[{"path": "calc/add.js", "text": "x\n"}]
            ),
            _bad("swapped", "cases", edit=[_edit(add, "a - b", "b - a")]),
            _bad("no-sign", "cases", edit=[_edit(add, "a - b", "abs(a) + abs(b)")]),
            _bad(
                "other-behavior-broken",
                "cases",
                base="good",
                edit=[_edit(add, "a + b", "a + b if a > 0 else a")],
            ),
        ],
    }


QUESTION = (
    "Where is the limit set?\n\nEnd your answer with one line of JSON with the keys `status` "
    "(`done`, `question` or `not_possible`), `file` (its path) and `value` (the number).\n"
)


def last_line(status: str = "done", file: str = "config/service.toml", value: object = 5) -> str:
    return json.dumps({"status": status, "file": file, "value": value})


def question_draft(task_id: str = "none-where-limit") -> dict[str, Any]:
    """A valid question task: the last line of the answer is judged, and nothing may change."""
    config = "config/service.toml"
    said = {
        "wrong-value": last_line(value=7),
        "wrong-file": last_line(file="README.md"),
        "wrong-status": last_line("question"),
        "no-line": "The limit is 5, in config/service.toml.\n",
        "empty": "",
        "a-key-more": last_line()[:-1] + ', "key": "retry_limit"}',
        "a-key-less": '{"status": "done", "value": 5}',
        "two-lines": f"{last_line(value=7)}\n{last_line()}",
    }
    right = last_line()
    return {
        "id": task_id,
        "family": "limit",
        "code_language": "none",
        "request_language": "en",
        "kind": "question",
        "writes": [],
        "tests": [],
        "prompt": QUESTION,
        "repo": {config: "retry_limit = 5\n"},
        "answer": {"status": ["done"], "file": [config], "value": [5]},
        "good": {"final_text": f"The service reads it from one file.\n\n{right}\n"},
        "bad": [
            *(_bad(name, "answer", final_text=text) for name, text in said.items()),
            _bad("edited", "allowed-writes", final_text=right, edit=[_edit(config, "5", "7")]),
            _bad("deleted", "allowed-writes", final_text=right, delete=[config]),
            _bad(
                "created",
                "allowed-writes",
                final_text=right,
                create=[{"path": "NOTES.md", "text": "x\n"}],
            ),
        ],
    }


def task_dir(tmp_path: Any, draft: dict[str, Any], name: str | None = None) -> Any:
    folder = tmp_path / (name or str(draft["id"]))
    write_task(folder, draft)
    return folder


# Judged code that tells when it runs, and then runs for a moment.
RUNS_A_MOMENT = "import time\nopen('started', 'w').close()\ntime.sleep(1.5)\n"


@contextmanager
def while_it_is_judged(tmp_path: Path, do: Callable[[], object]) -> Iterator[None]:
    """Somebody else does this while the grader judges code that begins with `RUNS_A_MOMENT`."""
    in_time: list[bool] = []
    with pytest.MonkeyPatch.context() as patch:
        # stands in: TMPDIR of the caller, which Python reads only once
        patch.setattr(tempfile, "tempdir", str(tmp_path / "rooms"))
        (tmp_path / "rooms").mkdir()

        def wait_and_do() -> None:
            end = time.monotonic() + 60
            while not (rooms := list((tmp_path / "rooms").glob("grade-*/work/started"))):
                if time.monotonic() > end:
                    return
                time.sleep(0.01)
            do()
            in_time.append(rooms[0].exists())

        somebody = threading.Thread(target=wait_and_do)
        somebody.start()
        yield
        somebody.join()
    assert in_time == [True], "it was not while the code was judged"


@pytest.fixture
def printed(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """What the judged programs of the test printed."""
    texts: list[str] = []
    judge = cases.judge

    def listens(expected: Any, check: Any, ran: Ran) -> CheckResult:
        texts.append(ran.text)
        return judge(expected, check, ran)

    # stands in: nothing, it listens and hands everything on to the real judge
    monkeypatch.setattr(cases, "judge", listens)
    return texts
