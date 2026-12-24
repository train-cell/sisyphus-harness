"""What the arena tests share: small suites in the real task format, scripted arms, short reads.

The arms are our own few lines of Python. No program of anybody else is started, and the grader is
the real one of `harness_eval.graders`.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import time
from collections.abc import Callable
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest
from harness_eval.arena import grade as grade_module
from harness_eval.arena import runner as runner_module
from harness_eval.arena.adapters import load_arms
from harness_eval.arena.journal import JOURNAL
from harness_eval.arena.plan import RunLabels, RunSettings
from harness_eval.arena.processes import Family, process_table
from harness_eval.arena.runner import REPORT, RUNS, RunSummary, run_suite
from harness_eval.arena.task import Suite, load_suite
from harness_eval.graders.authoring import write_task
from harness_eval.usage import PriceTable

SETTINGS = RunSettings(seed=7, repeat=1, grace_s=0.5, output_limit=1 << 20)
CODE_FILE = "calc/total.py"
START = "def total(xs):\n    return 0\n"
SOLVED = "def total(xs):\n    return sum(xs)\n"
VISIBLE = (
    "import unittest\n\nfrom calc.total import total\n\n\n"
    "class Visible(unittest.TestCase):\n    def test_small(self):\n"
    "        self.assertEqual(total([1, 2]), 3)\n"
)
CASES = (
    "from calc.total import total\nfrom case_report import report\n\n"
    'report("large", total, [500, -9])\nreport("empty", total, [])\n'
)
READ = "import os, sys, time, subprocess, pathlib\nprompt = sys.stdin.read()\n"
GOOD = READ + f"pathlib.Path({CODE_FILE!r}).write_text({SOLVED!r}, encoding='utf-8')\n"
LAZY = READ
# The real grader on a machine that has no sandbox.
WITHOUT_A_WALL = (
    "import runpy\nfrom harness_eval.graders import runners, sandbox\n"
    "runners.open_box = lambda *place: sandbox.Box(sandbox.NONE)\n"
    "runpy.run_module('harness_eval.arena.judge', run_name='__main__')\n"
)
CRASH = READ + "sys.exit(3)\n"
HANG = READ + "time.sleep(60)\n"


def _wrong(number: int) -> dict[str, Any]:
    return {
        "name": f"wrong-{number}",
        "reason": "a fixed number is no sum",
        "expect": "cases",
        "edit": [{"path": CODE_FILE, "find": "return 0", "replace": f"return {number}"}],
    }


def code_draft(task_id: str) -> dict[str, Any]:
    return {
        "id": task_id,
        "family": "total",
        "code_language": "python",
        "request_language": "mixed",
        "kind": "bug_fix",
        "writes": [CODE_FILE],
        "tests": ["tests/test_total.py"],
        "prompt": "Η συνάρτηση `total` πρέπει να αθροίζει. Fix it in calc/total.py.\n",
        "repo": {CODE_FILE: START, "tests/test_total.py": VISIBLE},
        "cases": CASES,
        "expected": {"large": {"value": 491}, "empty": {"value": 0}},
        "good": {"edit": [{"path": CODE_FILE, "find": "return 0", "replace": "return sum(xs)"}]},
        "bad": [_wrong(number) for number in range(3, 14)],
    }


QUESTION = (
    "Where is the limit set?\n\nEnd your answer with one line of JSON with the keys `status` "
    "(`done`, `question` or `not_possible`), `file` (its path) and `value` (the number).\n"
)


def last_line(value: int) -> str:
    """An answer to the question, as its last line of JSON."""
    return json.dumps({"status": "done", "file": "config/service.toml", "value": value})


def question_draft(task_id: str) -> dict[str, Any]:
    return {
        "id": task_id,
        "family": "limit",
        "code_language": "none",
        "request_language": "en",
        "kind": "question",
        "writes": [],
        "tests": [],
        "prompt": QUESTION,
        "repo": {"config/service.toml": "retry_limit = 5\n"},
        "answer": {"status": ["done"], "file": ["config/service.toml"], "value": [5]},
        "good": {"final_text": last_line(5) + "\n"},
        "bad": [
            {
                "name": f"wrong-{n}",
                "reason": "wrong",
                "expect": "answer",
                "final_text": last_line(n),
            }
            for n in range(20, 31)
        ],
    }


def make_suite(root: Path, *ids: str, question: bool = False) -> Path:
    for task_id in ids or ("sum-one",):
        draft = question_draft(task_id) if question else code_draft(task_id)
        write_task(root / "tasks" / task_id, draft)
    return root


def with_limits(suite: Suite, *, seconds: int | None = None, tokens: int | None = None) -> Suite:
    """The suite with shorter limits than a task file may have, so that a test does not wait."""

    def changed(spec: Any) -> Any:
        return replace(
            spec,
            time_limit_s=spec.time_limit_s if seconds is None else seconds,
            token_limit=spec.token_limit if tokens is None else tokens,
        )

    return replace(suite, tasks=tuple(replace(t, spec=changed(t.spec)) for t in suite.tasks))


def arm(name: str, code: str, **more: Any) -> dict[str, Any]:
    command = [sys.executable, "-c", code]
    base = {"name": name, "version": "1.0.0", "adapter": "generic", "command": command}
    return base | {"stdin": "prompt"} | more


def arms_file(path: Path, *entries: dict[str, Any]) -> Path:
    path.write_text(json.dumps(entries, ensure_ascii=False), encoding="utf-8")
    return path


class Bench:
    """One run: its suite, its arms, and where its results and its temporary folders are."""

    def __init__(self, root: Path, *ids: str, question: bool = False) -> None:
        self.root = root
        self.suite_dir = make_suite(root / "suite", *ids, question=question)
        self.out = root / "out"
        self.tmp = root / "tmp"
        self.arms = root / "arms.json"

    def run(
        self,
        *entries: dict[str, Any],
        settings: RunSettings = SETTINGS,
        seconds: int | None = None,
        tokens: int | None = None,
        env: dict[str, str] | None = None,
        watch: tuple[Path, ...] = (),
        labels: RunLabels | None = None,
        prices: PriceTable | None = None,
        tell: Callable[[str], None] | None = None,
        stops: Callable[[], str | None] | None = None,
    ) -> RunSummary:
        return run_suite(
            with_limits(load_suite(self.suite_dir), seconds=seconds, tokens=tokens),
            load_arms(arms_file(self.arms, *entries)),
            out=self.out,
            settings=settings,
            allow_live=frozenset(),
            tmp_base=self.tmp,
            host_env=dict(os.environ) if env is None else env,
            watch=watch,
            labels=labels,
            prices=prices,
            tell=tell,
            stops=stops,
        )

    def command(self, *entries: dict[str, Any], more: tuple[str, ...] = ()) -> list[str]:
        """The same run as a command line."""
        arms = arms_file(self.arms, *entries)
        paths = ["--suite", self.suite_dir, "--arms-file", arms, "--out", self.out]
        base = [sys.executable, "-m", "harness_eval.arena", "run", *map(str, paths)]
        return [*base, "--tmp-base", str(self.tmp), "--seed", "7", "--grace-s", "0.5", *more]

    def lines(self, event: str | None = None) -> list[dict[str, Any]]:
        """The complete lines of the journal; a runner may be writing the next one."""
        path = self.out / JOURNAL
        text = path.read_text(encoding="utf-8") if path.exists() else ""
        lines = [json.loads(line) for line in text.split("\n")[:-1]]
        return [line for line in lines if event is None or line["event"] == event]

    def ends(self) -> list[dict[str, Any]]:
        return self.lines("end")

    def outcomes(self) -> list[str]:
        return [line["result"]["record"]["outcome"] for line in self.ends()]

    def incidents(self) -> str:
        return "\n".join(text for line in self.ends() for text in line["incidents"])

    def report(self) -> dict[str, Any]:
        data: dict[str, Any] = json.loads((self.out / REPORT).read_text(encoding="utf-8"))
        return data

    def runs(self) -> list[dict[str, Any]]:
        data: list[dict[str, Any]] = json.loads((self.out / RUNS).read_text(encoding="utf-8"))
        return data


def alive(pid: int) -> bool:
    """Whether a process with this number runs. One that has ended and waits does not."""
    done = subprocess.run(
        ["ps", "-o", "stat=", "-p", str(pid)], capture_output=True, text=True, check=False
    )
    return bool(done.stdout.strip()) and not done.stdout.strip().startswith("Z")


# Only a test that fails waits so long. Other full checks make a computer several times slower.
PATIENCE_S = 180


def wait_for(ready: Callable[[], bool], what: str) -> None:
    limit = time.monotonic() + PATIENCE_S
    while not ready():
        assert time.monotonic() < limit, f"waited too long for {what}"
        time.sleep(0.05)


def receipt(verdict: str, **more: Any) -> str:
    """A complete receipt, as a stand-in for the grader prints it."""
    check = {"name": "cases", "status": verdict, "detail": "a stand-in"}
    base = {"task_id": "sum-one", "verdict": verdict, "checks": [check]}
    return json.dumps(base | {"scorer_sha256": "", "isolation": None} | more)


def stand_in(patch: pytest.MonkeyPatch, root: Path, code: str) -> None:
    """Put this program in the place of the grader. The check at the start of a run is left out,
    because it would refuse a grader that does not work."""
    path = root / "stand_in.py"
    path.write_text(code, encoding="utf-8")
    patch.setattr(grade_module, "GRADER", [str(path), "grade"])
    patch.setattr(runner_module, "check_judge", lambda *args: [])


def lasting(leader: int, count: int) -> list[int]:
    """At least `count` processes of a family that stay. A runner also starts `ps` again and again,
    and that one ends at once."""
    end = time.monotonic() + PATIENCE_S
    while True:
        family, stay = Family(leader), set(process_table())
        for _ in range(4):
            stay &= {process.pid for process in family.look(process_table())}
            time.sleep(0.15)
        if len(stay) >= count:
            return sorted(stay)
        assert time.monotonic() < end, "the family of processes did not start"
