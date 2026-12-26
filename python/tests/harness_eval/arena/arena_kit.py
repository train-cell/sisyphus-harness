"""What the arena tests share: small suites in the real task format, scripted arms, short reads.

The arms are our own few lines of Python. The program of another agent never starts: that would be
a paid call, so a stand-in with its name prints what that agent prints. The runner, the adapters and
the grader are the real ones.
"""

from __future__ import annotations

import json
import os
import resource
import shutil
import subprocess
import sys
import threading
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest
from harness_eval.arena import grade as grade_module
from harness_eval.arena import processes as processes_module
from harness_eval.arena.adapters import FOREIGN, load_arms
from harness_eval.arena.adapters.base import Adapter
from harness_eval.arena.adapters.ours import OursAdapter, OursAllOffAdapter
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
# The settings of an arm of ours, by their place in the app home.
PLACED = {"config/models.json": "{}"}


def adapter_named(name: str) -> Adapter:
    """Our own arms need their model and their settings; the others are the same for everybody."""
    if name in FOREIGN:
        return FOREIGN[name]()
    return (OursAllOffAdapter if name == "ours-all-off" else OursAdapter)("m", True, PLACED)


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
        self.programs = root / "programs"

    @property
    def env(self) -> dict[str, str]:
        """A computer that has only the stand-ins of `agent` and what comes with the system."""
        return {"PATH": f"{self.programs}:/usr/bin:/bin"}

    def agent(self, adapter: str, code: str, **more: Any) -> dict[str, Any]:
        """An arm of a real adapter; it needs `env=bench.env` and `live=(name,)`. The program that
        the adapter starts is a stand-in, because the real one asks a paid model."""
        ours = adapter.startswith("ours")
        program = "node" if ours else {"claude_code": "claude"}.get(adapter, adapter)
        if ours:
            code = ANSWERS_THE_CHECK + code
            settings_folder(self.root / "settings")
            more = {"settings": "settings"} | more
        stand_in_program(self.programs, program, f'exec \'{sys.executable}\' "$0.py" "$@"')
        (self.programs / f"{program}.py").write_text(code, encoding="utf-8")
        route = {"terms_url": "https://example.com/terms", "read_on": "2026-01-01", "allows": "all"}
        base = {"name": "one", "version": "1.0.0", "adapter": adapter, "model_id": "model-large"}
        return base | {"permitted_route": route} | more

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
        live: tuple[str, ...] = (),
    ) -> RunSummary:
        summary = run_suite(
            with_limits(load_suite(self.suite_dir), seconds=seconds, tokens=tokens),
            load_arms(arms_file(self.arms, *entries)),
            out=self.out,
            settings=settings,
            allow_live=frozenset(live),
            tmp_base=self.tmp,
            host_env=dict(os.environ) if env is None else env,
            watch=watch,
            labels=labels,
            prices=prices,
            tell=tell,
            stops=stops,
        )
        # An attempt that never began has no end. A red test shows here what kept it from its work,
        # for example `ERR_JUDGE_CHANGED`: somebody has edited `harness_eval` during the test.
        for line in self.lines():
            if line["event"] in ("unstarted", "invalid"):
                print(json.dumps(line, ensure_ascii=False))
        return summary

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


PROGRAM = Path(__file__).parents[1] / "stand_in_program.sh"


# stands in: a program of somebody else, or one of the system on a computer that is in trouble
def stand_in_program(folder: Path, name: str, does: str) -> Path:
    """A program with this name in this folder. `does` are lines for the shell; `$real` is the
    real program of this name, if the computer has one."""
    folder.mkdir(parents=True, exist_ok=True)
    link = folder / name
    if not link.is_symlink():
        link.symlink_to(PROGRAM)
    real = shutil.which(name, path="/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin") or ""
    (folder / f"{name}.does").write_text(f"real='{real}'\n{does}\n", encoding="utf-8")
    return link


class Tools:
    """The tools of the system as the runner finds them: the real ones, until a test breaks one."""

    def __init__(self, patch: pytest.MonkeyPatch, folder: Path) -> None:
        self.folder = folder
        env = processes_module.TOOL_ENV
        # stands in: `ps` and `lsof` of a computer that has no process or no time left for them
        patch.setitem(env, "PATH", f"{folder}:{env['PATH']}")

    def does(self, name: str, lines: str) -> None:
        stand_in_program(self.folder, name, lines)

    def says(self, name: str, text: str) -> None:
        """It gives this answer, whatever it is asked."""
        (self.folder / f"{name}.says").write_text(text, encoding="utf-8")
        self.does(name, '/bin/cat "$0.says"')

    def broken_while(self, name: str, test: str) -> None:
        """It gives no answer while this is true for the shell, and else the real one works."""
        self.does(name, f'if {test}; then exit 1; fi\nexec "$real" "$@"')


class Disk:
    """What the system says about the room on the disk. What we do about it is real."""

    def __init__(self, patch: pytest.MonkeyPatch, free: Callable[[Path], int]) -> None:
        self._free = free
        self._real = shutil.disk_usage
        self.asked: list[Path] = []
        # stands in: a disk that gets full, because no test fills the one that others use too
        patch.setattr(shutil, "disk_usage", self)

    def __call__(self, place: Path) -> Any:
        self.asked.append(place)
        # A folder that is gone or shut gives the error that it always gives.
        return self._real(place)._replace(free=self._free(place))


# An arm that leaves so much that the runner needs a moment to remove it.
SLOW_TO_REMOVE = READ + (
    "home = pathlib.Path(os.environ['HOME'])\nfor number in range(6000):\n"
    "    (home / str(number)).mkdir()\n"
)


@contextmanager
def between_attempts(bench: Bench, do: Callable[[], object]) -> Iterator[None]:
    """Somebody else does this when the first attempt has ended and the next one has not begun:
    while the runner removes what an arm with `SLOW_TO_REMOVE` has left."""
    in_time: list[bool] = []

    def wait_and_do() -> None:
        limit = time.monotonic() + PATIENCE_S
        while not bench.ends():
            if time.monotonic() > limit:
                return
            time.sleep(0.001)
        do()
        in_time.append(any(bench.tmp.glob("run-*/attempt-*")) and len(bench.lines("start")) == 1)

    somebody = threading.Thread(target=wait_and_do)
    somebody.start()
    yield
    somebody.join()
    assert in_time == [True], "it was not between the two attempts"


# Other programs of this person come and go meanwhile, and the system counts them too. While other
# checks run, sixty new ones in ten seconds are usual, and then our own `ps` would find no room.
ROOM = 250


@contextmanager
def few_processes(room: int = ROOM) -> Iterator[None]:
    """This program and what it starts may only make so many more processes of this user, and none
    when that is fewer than there are. The limit is the real one of the system, and it holds for
    nobody else."""
    kind = resource.RLIMIT_NPROC
    before, _ = resource.getrlimit(kind)
    command = ["ps", "-U", str(os.getuid()), "-o", "pid="]
    now = len(subprocess.run(command, capture_output=True, check=True).stdout.splitlines())
    resource.setrlimit(kind, (max(0, now + room), resource.getrlimit(kind)[1]))
    try:
        yield
    finally:
        # The system may have made the upper limit smaller, so it is read again.
        resource.setrlimit(kind, (before, resource.getrlimit(kind)[1]))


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


PROGRAM_SHA256 = "ab" * 32
# The start program of our own arm is asked first whether it can work here, and before each attempt
# whether it is still the same one.
ANSWERS_THE_CHECK = (
    "import json, sys\nif 'work' not in sys.argv:\n"
    f"    print(json.dumps({{'program_sha256': '{PROGRAM_SHA256}'}}))\n    sys.exit()\n"
)


def settings_folder(folder: Path, **files: object) -> Path:
    """The settings of our own arm, as an owner writes them. Without `files` only the model."""
    server = {"id": "here", "dialect": "openai", "base_url": "http://127.0.0.1:9/v1"}
    models = {"default": "here/m", "providers": [server | {"models": [{"id": "m"}]}]}
    folder.mkdir(parents=True, exist_ok=True)
    for name, value in ({"models": models} | files).items():
        (folder / f"{name}.json").write_text(json.dumps(value), encoding="utf-8")
    return folder


def our_receipt(**more: Any) -> str:
    """What our own command prints with `--json` when a run has ended. The receipt is that of the
    last run, and `task` has what everybody took who worked for it."""
    spent = {"input_uncached_tokens": 800, "input_cached_tokens": 200, "output_tokens": 90,
             "cost_usd": None}  # fmt: skip
    return json.dumps({
        "answer": "Done.", "task": {"runs": 2, "turns": 3, "tool_errors": 1, "usage": spent},
        "run_id": "run-1", "terminal_state": "succeeded", "checks": [], "evidence": [],
        "base_revision": None, "approvals": [], "outstanding_effects": [],
        "started_utc": "2026-01-01T00:00:00Z", "finished_utc": "2026-01-01T00:01:00Z",
        "usage": spent | {"output_tokens": 1}, "corrections": [], "rollback_available": False,
    } | more)  # fmt: skip


def receipt(verdict: str, **more: Any) -> str:
    """A complete receipt, as a stand-in for the grader prints it."""
    check = {"name": "cases", "status": verdict, "detail": "a stand-in"}
    base = {"task_id": "sum-one", "verdict": verdict, "checks": [check]}
    return json.dumps(base | {"scorer_sha256": "", "isolation": None} | more)


# Before a run the grader is asked whether it works at all, and then it is the real one.
# What to judge comes through the standard input (`judge.py`), and stays there for whoever reads it.
SOUND_AT_THE_START = (
    "import io, json, sys\nfrom pathlib import Path\n"
    "asked = sys.stdin.read()\nsys.stdin = io.StringIO(asked)\nplaces = json.loads(asked)\n"
    "if 'evidence' not in Path(places[places.index('--workspace') + 1]).parts:\n"
    "    import runpy\n    runpy.run_module('harness_eval.arena.judge', run_name='__main__')\n"
)


# stands in: a grader that breaks, hangs or lies, because ours does not do that when it is asked
def stand_in(patch: pytest.MonkeyPatch, root: Path, code: str) -> None:
    """Put this program in the place of the grader when it judges what an arm left."""
    path = root / "stand_in.py"
    path.write_text(SOUND_AT_THE_START + code, encoding="utf-8")
    # stands in: the same grader, for the runner
    patch.setattr(grade_module, "GRADER", [str(path)])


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
