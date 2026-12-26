"""The start of a run (decision D15): the runner finds out with the real grader whether the tasks
can be judged here and whether a wall stands around the judged code, and says it before the first
attempt. The report says it again about what was really done."""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest
from harness_eval.arena.errors import ArenaError
from harness_eval.arena.preflight import NO_WALL
from harness_eval.arena.regrade import regrade
from harness_eval.arena.task import load_suite
from harness_eval.graders.authoring import write_task
from harness_eval.graders.sandbox import SANDBOX_EXEC
from tests.harness_eval.arena.arena_kit import (
    CODE_FILE,
    GOOD,
    LAZY,
    READ,
    Bench,
    alive,
    arm,
    code_draft,
    lasting,
    stand_in,
)

on_macos = pytest.mark.skipif(sys.platform != "darwin", reason="this is about sandbox-exec")
# The real grader. It finds no sandbox when the work holds the file `open`.
SOMETIMES_WITHOUT_A_WALL = """
import io, json, pathlib, runpy, sys

asked = json.load(sys.stdin)
if (pathlib.Path(asked[asked.index("--workspace") + 1]) / "tests" / "open").exists():
    from harness_eval.graders import runners, sandbox
    runners.open_box = lambda *place: sandbox.Box(sandbox.NONE)
sys.stdin = io.StringIO(json.dumps(asked))
runpy.run_module("harness_eval.arena.judge", run_name="__main__")
"""
OPEN = "open('tests/open', 'w').close()\n"


def in_typescript(bench: Bench) -> None:
    """Add a task that needs Node."""
    draft: dict[str, Any] = code_draft("ts-one") | {
        "code_language": "typescript",
        "writes": ["src/one.ts"],
        "tests": ["tests/one.test.ts"],
        "repo": {"src/one.ts": "export const one = () => 0;\n", "tests/one.test.ts": "// none\n"},
        "cases": (
            'import { one } from "./src/one.ts";\nimport { report } from "./case_report.ts";\n\n'
            'await report("one", one);\n'
        ),
        "expected": {"one": {"value": 1}},
        "good": {"edit": [{"path": "src/one.ts", "find": "=> 0", "replace": "=> 1"}]},
    }
    draft["bad"] = [
        bad | {"edit": [{"path": "src/one.ts", "find": "=> 0", "replace": f"=> {number}"}]}
        for number, bad in enumerate(draft["bad"], start=2)
    ]
    write_task(bench.suite_dir / "tasks" / "ts-one", draft)


def test_the_wall_is_named_before_the_first_attempt(tmp_path: Path) -> None:
    bench = Bench(tmp_path)
    in_typescript(bench)
    told: list[tuple[str, int]] = []

    summary = bench.run(
        arm("good", GOOD), tell=lambda text: told.append((text, len(bench.lines())))
    )

    (wall,) = bench.report()["groups"]["good"]["isolation"]
    assert told == [
        (f"judged code in {language} runs behind {wall}", 0)
        for language in ("python", "typescript")
    ]
    assert summary.warnings == ()
    assert list(bench.tmp.iterdir()) == []


def test_a_tool_that_a_task_needs_is_missed_at_the_start_and_not_after_an_hour(
    tmp_path: Path,
) -> None:
    bench = Bench(tmp_path)
    in_typescript(bench)

    with pytest.raises(ArenaError, match=r"ERR_TOOL_MISSING.* typescript .*node is not on PATH"):
        bench.run(arm("good", GOOD), env={"PATH": "/usr/bin:/bin"})

    # Nothing was begun, so the same command works when the tool is there.
    assert (bench.lines(), list(bench.tmp.iterdir())) == ([], [])
    assert bench.run(arm("good", GOOD)).attempts_run == 2


def test_a_finished_run_needs_no_judge_and_a_resumed_one_does(tmp_path: Path) -> None:
    bench = Bench(tmp_path)
    in_typescript(bench)
    entry = arm("good", GOOD)
    assert bench.run(entry).attempts_run == 2
    without_node = {"PATH": "/usr/bin:/bin"}

    again = bench.run(entry, env=without_node)

    assert (again.attempts_run, again.attempts_total) == (0, 2)
    bench.out = tmp_path / "another"
    with pytest.raises(ArenaError, match="ERR_TOOL_MISSING"):
        bench.run(entry, env=without_node)


def killed_at_its_start(bench: Bench) -> list[int]:
    """Kill a runner while it looks whether its judge works. Returns the processes that it left:
    the grader and the judged program."""
    # The start state does not end by itself, so its judge is still at work.
    start = bench.suite_dir / "tasks" / "sum-one" / "repo" / CODE_FILE
    sound = start.read_text(encoding="utf-8")
    start.write_text(f"import time\n\ntime.sleep(3600)\n{sound}", encoding="utf-8")
    # In a session of its own, so that its family can be found.
    runner = subprocess.Popen(bench.command(arm("good", GOOD)), start_new_session=True)
    try:
        # The runner, the grader and the judged program.
        left = [pid for pid in lasting(runner.pid, 3) if pid != runner.pid]
        listed = subprocess.run(
            ["ps", "-ww", "-o", "args=", "-p", ",".join(map(str, left))],
            capture_output=True, text=True, check=True,
        ).stdout  # fmt: skip
    finally:
        runner.kill()
        runner.wait()
    start.write_text(sound, encoding="utf-8")
    assert all(alive(pid) for pid in left)
    # An arm that works beside a judge finds the folder with the answers in no line of the list.
    assert "harness_eval.arena.judge" in listed
    assert str(bench.suite_dir) not in listed
    assert bench.lines() == []
    return left


def test_what_a_runner_left_that_was_killed_at_its_start_is_removed(tmp_path: Path) -> None:
    bench = Bench(tmp_path)
    left = killed_at_its_start(bench)
    still: list[bool] = []

    bench.run(arm("good", GOOD), tell=lambda text: still.append(any(map(alive, left))))

    assert still == [False]
    assert bench.outcomes() == ["solved"]
    assert list(bench.tmp.iterdir()) == []


def test_a_shut_folder_that_a_killed_start_left_stops_no_later_one(tmp_path: Path) -> None:
    bench = Bench(tmp_path)
    killed_at_its_start(bench)
    (left,) = bench.tmp.iterdir()
    assert any(left.iterdir())
    left.chmod(0)
    seen: list[list[str]] = []

    def look(_: str) -> None:
        seen.append([path.name for path in bench.tmp.iterdir()])

    bench.run(arm("good", GOOD), tell=look)

    assert bench.outcomes() == ["solved"]
    # The start of the same run works in the same folder again, and no second one is needed.
    assert seen == [[]] or seen == [[left.name]]
    assert list(bench.tmp.iterdir()) == []


def inside_a_sandbox(bench: Bench, *rules: str) -> subprocess.CompletedProcess[str]:
    """The runner as it would run in a sandbox of its own, which forbids the network."""
    profile = "".join(["(version 1)(allow default)(deny network*)", *rules])
    command = [str(SANDBOX_EXEC), "-p", profile, *bench.command(arm("good", GOOD))]
    return subprocess.run(command, capture_output=True, text=True, check=False)


@on_macos
def test_a_runner_inside_a_sandbox_says_at_once_that_its_judge_has_no_wall(tmp_path: Path) -> None:
    bench = Bench(tmp_path)

    done = inside_a_sandbox(bench)

    assert done.returncode == 0, done.stderr
    first, second = done.stderr.split("\n")[:2]
    assert first == "arena: judged code in python runs behind none"
    assert second == f"arena: {NO_WALL}"
    assert bench.report()["groups"]["good"]["isolation"] == {"none": 1}
    (warning,) = json.loads(done.stdout)["warnings"]
    assert warning.startswith("ERR_ISOLATION_NONE")
    assert warning in done.stderr


@on_macos
@pytest.mark.parametrize(
    "rules",
    [
        '(deny sysctl-read (sysctl-name-prefix "kern.proc"))',
        "(deny process-info*)",
        # The list is whole here, and what a program has open stays hidden.
        "(deny process-info*)(allow process-info* (target self))",
        "(deny process-info-pidfdinfo)",
        "(deny process-info-pidfdinfo (target others))",
    ],
    ids=["no list", "nothing about anybody", "nothing about others", "no file", "none of others"],
)
def test_a_runner_inside_a_sandbox_that_hides_the_processes_refuses_at_once(
    tmp_path: Path, rules: str
) -> None:
    # Without them it could not say what an arm left running.
    bench = Bench(tmp_path)

    done = inside_a_sandbox(bench, rules)

    assert done.returncode == 2
    assert done.stderr.startswith("ERR_PROCESS_TABLE: ")
    assert "start the runner outside" in done.stderr
    assert not bench.out.exists()


@on_macos
def test_a_run_that_was_judged_in_two_ways_says_so(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    stand_in(monkeypatch, tmp_path, SOMETIMES_WITHOUT_A_WALL)
    bench = Bench(tmp_path)
    outside = arm("outside", READ + "open('notes.txt', 'w').close()\n")

    summary = bench.run(arm("walled", GOOD), arm("open", GOOD + OPEN), outside)

    by_arm = {line["arm"]: line for line in bench.ends()}
    walls = {name: line["result"]["record"]["isolation"] for name, line in by_arm.items()}
    # Work that broke the contract is not run, so there was nothing to put a wall around.
    assert walls == {"walled": "macos-sandbox-exec", "open": "none", "outside": None}
    kept = bench.out / "evidence" / str(by_arm["open"]["attempt"]) / "grader-stdout"
    assert json.loads(kept.read_text(encoding="utf-8"))["isolation"] == "none"
    # The numbers stay valid; whoever promotes something must read the warnings.
    assert summary.valid
    none, differs = bench.report()["warnings"]
    assert summary.warnings == (none, differs)
    assert none.startswith("ERR_ISOLATION_NONE")
    assert f"of the attempts [{by_arm['open']['attempt']}]" in none
    assert differs.endswith("macos-sandbox-exec 1 times, none 1 times")
    # The records of the contract say it too: a promotion reads them, and not our own report.
    assert {run["arm"]: run["attempts"][0]["isolation"] for run in bench.runs()} == {
        "walled 1.0.0": "macos-sandbox-exec", "open 1.0.0": "none", "outside 1.0.0": None,
    }  # fmt: skip


def test_a_second_grading_brings_its_own_wall(tmp_path: Path) -> None:
    bench = Bench(tmp_path)
    with pytest.MonkeyPatch.context() as patch:
        stand_in(patch, tmp_path, "raise SystemExit(2)")
        bench.run(arm("lazy", LAZY))
    assert bench.ends()[0]["result"]["record"]["isolation"] is None

    regrade(load_suite(bench.suite_dir), bench.out, {"PATH": "/usr/bin:/bin"})

    wall = bench.lines("grade")[0]["result"]["record"]["isolation"]
    assert wall is not None
    assert bench.report()["groups"]["lazy"]["isolation"] == {wall: 1}
