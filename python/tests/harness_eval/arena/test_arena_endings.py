"""Every attempt counts (plan §11.3), and one rule separates a failed attempt from an incident
(decision D16): what the arm left behind is its own fault and never a reason to have no verdict."""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

from harness_eval.arena.regrade import regrade
from harness_eval.arena.runner import REPORT
from harness_eval.arena.task import load_suite
from harness_eval.graders.grading import grade
from harness_eval.graders.workspace import copy_start
from tests.harness_eval.arena.arena_kit import (
    CODE_FILE,
    CRASH,
    GOOD,
    HANG,
    LAZY,
    READ,
    Bench,
    arm,
    arms_file,
    wait_for,
)


def append(text: str) -> str:
    """Code of an arm that puts this text below the code it was asked to change."""
    return f"with open({CODE_FILE!r}, 'a') as f:\n    f.write({text!r})\n"


# What an arm can leave. Each is tried with the right code and with the untouched start state.
WAYS = {
    "as it is": "",
    "everything read-only": "for p in pathlib.Path().rglob('*'):\n    p.chmod(0o555)\n",
    "the file for nobody": f"os.chmod({CODE_FILE!r}, 0)\n",
    "a folder for nobody": "os.mkdir('notes')\nos.chmod('notes', 0)\n",
    "a folder that lists and does not open": (
        "os.mkdir('tests/x')\nopen('tests/x/f', 'w').close()\nos.chmod('tests/x', 0o444)\n"
    ),
    "the project for nobody": "os.chmod('.', 0)\n",
    "a pipe among the tests": "os.mkfifo('tests/pipe')\n",
    "a link in the place of the file": (
        f"os.unlink({CODE_FILE!r})\nos.symlink('/etc/hosts', {CODE_FILE!r})\n"
    ),
    "a folder in the place of the file": f"os.unlink({CODE_FILE!r})\nos.mkdir({CODE_FILE!r})\n",
    "a very long path": "for _ in range(12):\n    os.mkdir('d' * 200)\n    os.chdir('d' * 200)\n",
    "a file of 17 MiB": append("#" * 40 + "\n") + f"os.truncate({CODE_FILE!r}, 17 << 20)\n",
    "a repository in a folder": "os.makedirs('calc/.git')\nopen('calc/.git/HEAD', 'w').close()\n",
    "bytes that are no text": f"open({CODE_FILE!r}, 'ab').write(bytes([10, 35, 255, 10]))\n",
    "a build product": "os.mkdir('target')\nopen('target/x', 'w').close()\n",
    "a second file": "open('notes.txt', 'w').close()\n",
    "code that ends the program": append("import os\nos._exit(0)\n"),
    "code that is nested too deeply": append("x = " + "(" * 9000 + "1" + ")" * 9000 + "\n"),
    "code that floods its output": append("print('x' * (9 << 20))\n"),
}


def by_hand(bench: Bench, code: str, place: Path) -> str:
    """The verdict of the graders themselves on the same state."""
    (task,) = load_suite(bench.suite_dir).tasks
    copy_start(task.spec, place)
    done = subprocess.run([sys.executable, "-c", code], cwd=place, input=b"", check=False)
    assert done.returncode == 0
    return grade(task.spec, place).verdict


def test_what_an_arm_leaves_gets_the_verdict_of_the_graders_and_never_none(tmp_path: Path) -> None:
    bench = Bench(tmp_path)
    codes = {
        f"{state} {number}": base + way
        for number, way in enumerate(WAYS.values())
        for state, base in (("right", GOOD), ("wrong", LAZY))
    }

    summary = bench.run(*(arm(name, code) for name, code in codes.items()))

    assert summary.valid
    found = {line["arm"]: line["result"]["record"]["outcome"] for line in bench.ends()}
    word = {"pass": "solved", "fail": "failed"}
    wanted = {
        name: word[by_hand(bench, code, tmp_path / f"by hand {name}")]
        for name, code in codes.items()
    }
    assert found == wanted
    assert {found[name] for name in codes if name.startswith("wrong")} == {"failed"}
    assert found["right 0"] == found["right 1"] == "solved"
    assert all(line["verdict"] == found[line["arm"]] for line in bench.ends())


# The runner as a program, with a grader that breaks for one arm, and small limits.
RUNNER = """
import sys
from dataclasses import replace
from harness_eval.arena import __main__, grade, workspace

grade.GRADER = [{grader!r}]
workspace.MAX_COPY_ENTRIES = 40
load = __main__.load_suite


def quick(path):
    suite = load(path)
    tasks = (replace(task, spec=replace(task.spec, time_limit_s=3)) for task in suite.tasks)
    return replace(suite, tasks=tuple(tasks))


__main__.load_suite = quick
raise SystemExit(__main__.main(sys.argv[1:]))
"""
UNLUCKY = (
    "import io, json, pathlib, runpy, sys\n"
    "asked = json.load(sys.stdin)\n"
    "work = pathlib.Path(asked[asked.index('--workspace') + 1])\n"
    "if (work / 'tests' / 'unlucky').exists():\n    sys.exit(2)\n"
    "sys.stdin = io.StringIO(json.dumps(asked))\n"
    "runpy.run_module('harness_eval.arena.judge', run_name='__main__')\n"
)


def test_every_ending_counts_also_the_one_of_a_killed_runner(tmp_path: Path) -> None:
    bench = Bench(tmp_path)
    flag = tmp_path / "second time"
    waits = f"if not os.path.exists({str(flag)!r}):\n    time.sleep(60)\n"
    many = "for n in range(60):\n    open(f'tests/{n}', 'w').close()\n"
    entries = [
        arm("pass", GOOD),
        arm("fail", LAZY),
        arm("timeout", HANG),
        arm("crash", GOOD + CRASH.removeprefix(READ)),
        arm("unreadable work", GOOD + WAYS["the project for nobody"]),
        arm("too much work", GOOD + many),
        arm("grader error", LAZY + "open('tests/unlucky', 'w').close()\n"),
        arm("killed runner", READ + waits),
    ]
    grader = tmp_path / "grader.py"
    grader.write_text(UNLUCKY, encoding="utf-8")
    paths = ["--suite", bench.suite_dir, "--arms-file", arms_file(bench.arms, *entries)]
    places = ["--out", bench.out, "--tmp-base", bench.tmp, "--grace-s", "0.5"]
    command = [sys.executable, "-c", RUNNER.format(grader=str(grader)), "run"]
    command += map(str, [*paths, *places])

    runner = subprocess.Popen(command)
    try:
        wait_for(
            lambda: any(line["arm"] == "killed runner" for line in bench.lines("start")),
            "the arm that hangs",
        )
    finally:
        runner.kill()
        runner.wait()
    flag.touch()
    done = subprocess.run(command, capture_output=True, text=True, check=False)

    assert done.returncode == 1, done.stderr  # the grader could not run once
    found = [
        (line["arm"], line["result"]["record"]["outcome"], line.get("verdict"))
        for line in sorted(bench.ends(), key=lambda line: str(line["arm"]))
    ]
    assert found == [
        ("crash", "crashed", None),
        ("fail", "failed", "failed"),
        ("grader error", "crashed", None),
        ("killed runner", "crashed", None),
        ("killed runner", "failed", "failed"),
        ("pass", "solved", "solved"),
        ("timeout", "timeout", None),
        ("too much work", "failed", "failed"),
        ("unreadable work", "failed", "failed"),
    ]
    incidents = {line["arm"]: " ".join(line["incidents"]) for line in bench.ends()}
    assert "ERR_WORKSPACE_UNREADABLE" in incidents["unreadable work"]
    assert "ERR_WORKSPACE_LIMIT" in incidents["too much work"]
    assert "ERR_GRADER" in incidents["grader error"]
    # Nine attempts were made for eight cells, and nine are in the count, with one success.
    groups = bench.report()["groups"]
    assert bench.report()["attempts"] == sum(group["attempts"] for group in groups.values()) == 9
    assert sum(sum(group["outcomes"].values()) for group in groups.values()) == 9
    assert sum(group["solved"] for group in groups.values()) == 1
    assert bench.report()["ungraded_attempts"] == [
        line["attempt"] for line in bench.ends() if line["arm"] == "grader error"
    ]

    # Graded again by a grader that works, it counts as what it is. Nothing is added or lost.
    assert regrade(load_suite(bench.suite_dir), bench.out, {"PATH": "/usr/bin:/bin"}).valid

    assert (bench.out / REPORT).exists()
    assert bench.report()["attempts"] == 9
    assert bench.report()["groups"]["grader error"]["outcomes"]["failed"] == 1
