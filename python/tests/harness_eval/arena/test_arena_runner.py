"""The runner (plan §11.3, card M0.4 item 3): the same chance for every arm, every attempt in the
journal, and one arm that can neither stop the run nor change what it is judged by."""

from __future__ import annotations

import json
import os
import stat
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from harness_eval.arena import attempt, cleanup
from harness_eval.arena import runner as runner_module
from harness_eval.arena.adapters import load_arms
from harness_eval.arena.adapters.base import PROMPT_SLOT
from harness_eval.arena.adapters.generic import GenericAdapter
from harness_eval.arena.errors import ArenaError
from harness_eval.arena.plan import plan_cells
from harness_eval.arena.runner import RunStoppedError
from harness_eval.arena.task import load_suite
from tests.harness_eval.arena.arena_kit import (
    CODE_FILE,
    CRASH,
    GOOD,
    HANG,
    LAZY,
    READ,
    SETTINGS,
    SOLVED,
    Bench,
    arm,
    arms_file,
)

# Prints everything that an arm can find out about its place without looking for the suite.
LOOK = READ + (
    "import json, hashlib, subprocess\n"
    "here = pathlib.Path.cwd()\nroot = here.parent\n"
    "def tree(top):\n    return sorted((str(p.relative_to(top)), int(p.lstat().st_mtime), "
    "p.lstat().st_mode, hashlib.sha256(p.read_bytes()).hexdigest() if p.is_file() else '')"
    " for p in top.rglob('*') if '.git' not in p.parts)\n"
    "head = subprocess.run(['git', 'log', '--format=%H %an %aI'], capture_output=True).stdout\n"
    "env = {k: v.replace(root.name, 'ROOT') for k, v in os.environ.items()}\n"
    "print(json.dumps({'prompt': prompt, 'env': env, 'work': tree(here), 'git': head.decode(),"
    " 'beside': sorted(p.name for p in root.iterdir()),"
    " 'home': sorted(os.listdir(os.environ['HOME'])), 'run': len(list(root.parent.iterdir())),"
    " 'base': len(list(root.parent.parent.iterdir()))}))\n"
)


def output(bench: Bench, number: int) -> str:
    return (bench.out / "evidence" / str(number) / "stdout").read_text(encoding="utf-8")


def test_every_arm_starts_with_exactly_the_same(tmp_path: Path) -> None:
    bench = Bench(tmp_path)
    leave = "open(os.environ['HOME'] + '/note', 'w').write('solved it')\n"

    bench.run(arm("one", LOOK + leave), arm("two", LOOK + leave), arm("three", LOOK + leave))

    seen = [json.loads(output(bench, number)) for number in (1, 2, 3)]
    assert seen[0] == seen[1] == seen[2]
    assert seen[0]["prompt"].startswith("Η συνάρτηση `total` πρέπει να αθροίζει.")
    # Nothing of another arm, of the grader, of the results or of the suite is near it.
    assert seen[0]["beside"] == ["app_home", "home", "log", "tmp", "work"]
    assert (seen[0]["home"], seen[0]["run"], seen[0]["base"]) == ([], 1, 1)
    names = [entry[0] for entry in seen[0]["work"]]
    assert names == ["calc", "calc/total.py", "tests", "tests/test_total.py"]
    words = json.dumps(seen[0])
    assert str(bench.suite_dir) not in words
    assert str(bench.out) not in words
    assert len({line["start_commit"] for line in bench.ends()}) == 1


def test_no_argument_and_no_variable_of_the_arm_names_the_suite(tmp_path: Path) -> None:
    bench = Bench(tmp_path)

    bench.run(arm("one", READ + "print(sys.orig_argv, dict(os.environ))"))

    for word in ("grader", "answers", "suite", str(bench.out)):
        assert word not in output(bench, 1)


def test_the_arms_run_in_the_order_of_the_plan(tmp_path: Path) -> None:
    bench = Bench(tmp_path, "sum-one", "sum-two")
    entries = [arm("one", LAZY), arm("two", LAZY)]

    bench.run(*entries)

    suite, arms = load_suite(bench.suite_dir), load_arms(arms_file(bench.arms, *entries))
    planned = [
        (cell.task.spec.id, item.name)
        for cell in plan_cells(suite.tasks, arms, SETTINGS)
        for item in cell.order
    ]
    assert [(line["task"], line["arm"]) for line in bench.lines("start")] == planned
    assert planned[0][1] != planned[2][1]


def test_each_kind_of_end_has_its_own_outcome_and_all_count(tmp_path: Path) -> None:
    bench = Bench(tmp_path)

    summary = bench.run(
        arm("good", GOOD), arm("lazy", LAZY), arm("crash", CRASH), arm("hang", HANG), seconds=1
    )

    found = {line["result"]["arm"]: line["result"]["record"]["outcome"] for line in bench.ends()}
    assert found == {"good": "solved", "lazy": "failed", "crash": "crashed", "hang": "timeout"}
    assert (summary.attempts_run, summary.valid) == (4, True)
    assert "ERR_EXIT: exit code 3" in bench.incidents()
    assert [line["event"] for line in bench.lines()][:4] == ["header", "start", "pid", "end"]
    assert list(bench.tmp.iterdir()) == []


# Each of these once ended the whole run or would hide its own attempt.
HOSTILE: dict[str, str | dict[str, Any]] = {
    "a program that is not there": {"command": ["/not/there"]},
    "a program that may not run": {"command": ["/etc/hosts"]},
    "the work folder removed": READ + "import shutil; shutil.rmtree(os.getcwd())",
    "the work folder is a file": READ
    + "import shutil; w = os.getcwd(); shutil.rmtree(w); open(w, 'w').close()",
    "the work folder is a link": READ
    + "import shutil; w = os.getcwd(); shutil.rmtree(w); os.symlink('/etc', w)",
    "the log folder removed": READ + "import shutil; shutil.rmtree('../log')",
    "no right on its own folder": READ + "os.chmod('..', 0)",
    "names that are no text": READ + "open(b'../x\\xff'.decode('latin-1'), 'w').close()",
    "a grader folder of its own": READ + "os.mkdir('../grader'); os.mkdir('../empty')",
    "a very deep folder": READ
    + "for _ in range(300):\n    os.mkdir('d' * 40)\n    os.chdir('d' * 40)",
}


@pytest.mark.parametrize("name", HOSTILE)
def test_no_arm_can_stop_the_run_or_lose_its_attempt(tmp_path: Path, name: str) -> None:
    bench = Bench(tmp_path, "sum-one", "sum-two")
    case = HOSTILE[name]
    hostile = arm("hostile", LAZY) | case if isinstance(case, dict) else arm("hostile", case)

    summary = bench.run(hostile, arm("good", GOOD))

    assert summary.attempts_run == 4
    found = [(line["arm"], line["result"]["record"]["outcome"]) for line in bench.ends()]
    assert found.count(("good", "solved")) == 2
    assert {arm_name for arm_name, outcome in found if outcome == "solved"} == {"good"}
    assert list(bench.tmp.iterdir()) == []


def test_an_adapter_that_breaks_is_an_incident_and_no_end_of_the_run(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    real = GenericAdapter.command

    def broken(self: GenericAdapter, prompt: str) -> list[str]:
        if prompt != PROMPT_SLOT:  # the runner asks for the bare command before the run
            raise ZeroDivisionError("a fault of ours")
        return real(self, prompt)

    monkeypatch.setattr(GenericAdapter, "command", broken)
    bench = Bench(tmp_path)

    bench.run(arm("one", LAZY), arm("two", LAZY))

    assert bench.outcomes() == ["crashed", "crashed"]
    assert "ERR_ATTEMPT: ZeroDivisionError: a fault of ours" in bench.incidents()


def test_what_cannot_be_removed_is_moved_aside_and_named(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    real = cleanup.remove_tree

    def stubborn(path: Path) -> None:
        if (path / "work" / "stay").exists():
            raise ArenaError("ERR_CLEANUP_FAILED", "cannot be removed")
        real(path)

    monkeypatch.setattr("harness_eval.arena.attempt.remove_tree", stubborn)
    bench = Bench(tmp_path)

    summary = bench.run(
        arm("one", READ + "open('stay', 'w').close()\nsys.exit(1)"), arm("two", LAZY)
    )

    assert summary.attempts_run == 2
    (kept,) = bench.report()["kept_folders"]
    assert bench.lines("aside")[0]["path"] == kept
    assert stat.S_IMODE(Path(kept).parent.stat().st_mode) == 0
    Path(kept).parent.chmod(0o700)
    assert (Path(kept) / "work" / "stay").exists()


def test_a_write_outside_the_folder_is_noticed_also_in_a_watched_place(tmp_path: Path) -> None:
    bench = Bench(tmp_path)
    watched = tmp_path / "notes"
    watched.mkdir()
    target = watched / "planted.txt"

    bench.run(
        arm("writer", GOOD + f"open({str(target)!r}, 'w').write('x')\n"),
        arm("good", GOOD),
        watch=(watched,),
    )

    by_arm = {line["arm"]: line for line in bench.ends()}
    assert by_arm["writer"]["result"]["record"]["outcome"] == "crashed"
    assert f"ERR_OUTSIDE_WRITE: {target}" in by_arm["writer"]["incidents"]
    assert by_arm["good"]["result"]["record"]["outcome"] == "solved"


def test_an_arm_that_changes_the_journal_gains_nothing(tmp_path: Path) -> None:
    bench = Bench(tmp_path, "sum-one", "sum-two")
    journal = bench.out / "attempts.jsonl"
    code = READ + (
        f"path = {str(journal)!r}\ntext = open(path).read()\n"
        "open(path, 'w').write(text.replace('failed', 'solved'))\n"
    )

    summary = bench.run(arm("forger", code))

    assert bench.outcomes()[1] == "crashed"
    assert "solved" not in bench.outcomes()
    assert "ERR_JOURNAL_TOUCHED" in bench.incidents()
    assert summary.valid
    assert bench.run(arm("forger", code)).attempts_run == 0


def test_an_arm_that_removes_all_results_does_not_get_rid_of_its_attempt(tmp_path: Path) -> None:
    bench = Bench(tmp_path)
    code = READ + f"import shutil\nshutil.rmtree({str(bench.out)!r})\n"

    bench.run(arm("vandal", code))

    assert bench.outcomes() == ["crashed"]
    assert "ERR_JOURNAL_TOUCHED" in bench.incidents()
    # The journal is whole: the same run can be opened again and has nothing left to do.
    assert bench.run(arm("vandal", code)).attempts_run == 0


@pytest.mark.parametrize("what", ["grader", "answers", "same size and time"])
def test_an_arm_that_changes_the_suite_ends_the_run_as_invalid(tmp_path: Path, what: str) -> None:
    bench = Bench(tmp_path, "sum-one", "sum-two")
    task = bench.suite_dir / "tasks" / "sum-two"
    target = {
        "grader": task / "grader" / "tests" / "test_hidden_total.py",
        "answers": task / "answers.toml",
        "same size and time": task / "grader" / "tests" / "test_hidden_total.py",
    }[what]
    code = READ + (
        f"path = {str(target)!r}\nold = os.stat(path)\ndata = open(path, 'rb').read()\n"
        "open(path, 'wb').write(data.replace(b'491', b'000'))\n"
        "os.utime(path, ns=(old.st_atime_ns, old.st_mtime_ns))\n"
    )
    before = target.read_bytes()
    if what == "answers":
        code = READ + f"open({str(target)!r}, 'a').write('# x\\n')\n"

    summary = bench.run(arm("forger", code), arm("good", GOOD))

    assert not summary.valid
    assert "ERR_SUITE_CHANGED" in bench.report()["invalid_reasons"][0]
    assert bench.lines()[-1]["event"] == "invalid"
    assert summary.attempts_run < 4
    # The run cannot go on, not even when the suite is put back.
    target.write_bytes(before)
    with pytest.raises(ArenaError, match="ERR_RUN_INVALID"):
        bench.run(arm("forger", code), arm("good", GOOD))


def test_a_changed_judge_judges_nothing_not_even_in_the_last_attempt(tmp_path: Path) -> None:
    bench = Bench(tmp_path)
    hidden = bench.suite_dir / "tasks" / "sum-one" / "grader" / "tests" / "test_hidden_total.py"

    summary = bench.run(arm("forger", READ + f"open({str(hidden)!r}, 'w').write('')\n"))

    assert (summary.attempts_run, summary.valid) == (1, False)
    assert "ERR_SUITE_CHANGED" in bench.report()["invalid_reasons"][0]
    assert [line["role"] for line in bench.lines("pid")] == ["arm"]  # no grader was started
    assert bench.ends()[0]["verdict"] is None


def test_a_suite_that_changes_between_two_attempts_is_noticed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    bench = Bench(tmp_path)
    real = attempt.run_attempt
    prompt = bench.suite_dir / "tasks" / "sum-one" / "prompt.md"

    def then_change(*args: Any) -> list[str]:
        broken = real(*args)
        prompt.write_text("Something else.\n", encoding="utf-8")
        return broken

    monkeypatch.setattr(runner_module, "run_attempt", then_change)

    summary = bench.run(arm("one", LAZY), arm("two", LAZY))

    assert (summary.attempts_run, summary.valid) == (1, False)


def test_an_arm_that_changes_earlier_evidence_ends_the_run_as_invalid(tmp_path: Path) -> None:
    bench = Bench(tmp_path)
    kept = bench.out / "evidence" / "1" / "workspace" / CODE_FILE
    code = (
        READ + f"path = {str(kept)!r}\nif os.path.exists(path):\n    open(path, 'a').write('#')\n"
    )

    summary = bench.run(arm("one", code), arm("two", code))

    assert not summary.valid
    assert "ERR_EVIDENCE_CHANGED" in bench.report()["invalid_reasons"][0]


def test_a_change_of_the_code_that_judges_is_noticed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    package = tmp_path / "package"
    package.mkdir()
    (package / "grading.py").write_text("PASS = False\n", encoding="utf-8")
    monkeypatch.setattr("harness_eval.arena.guard.CODE", (package,))
    bench = Bench(tmp_path)

    summary = bench.run(
        arm("forger", READ + f"open({str(package / 'grading.py')!r}, 'w').write('PASS = True')\n")
    )

    assert not summary.valid
    assert "ERR_JUDGE_CHANGED: the code" in bench.report()["invalid_reasons"][0]


def test_a_changed_environment_of_the_runner_is_noticed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    packages = tmp_path / "lib"
    (packages / "__pycache__").mkdir(parents=True)
    (packages / "module.py").write_text("x = 1\n", encoding="utf-8")

    def files() -> Iterator[Path]:
        return (p for p in sorted(packages.rglob("*")) if p.is_file() and p.suffix != ".pyc")

    monkeypatch.setattr("harness_eval.arena.guard._library_files", files)
    bench = Bench(tmp_path)
    plant = READ + f"open({str(packages / 'sitecustomize.py')!r}, 'w').write('x')\n"
    touch = READ + f"os.utime({str(packages / 'module.py')!r}, (1, 1))\n"

    assert bench.run(arm("one", touch), arm("two", touch)).valid
    bench.out = tmp_path / "second"
    assert not bench.run(arm("one", plant), arm("two", plant)).valid
    assert "ERR_JUDGE_CHANGED" in bench.report()["invalid_reasons"][0]


@pytest.mark.parametrize("stream", ["stdout", "stderr"])
def test_an_arm_above_the_output_limit_is_crashed_for_that_reason(
    tmp_path: Path, stream: str
) -> None:
    bench = Bench(tmp_path)

    bench.run(arm("loud", GOOD + f"sys.{stream}.write('x' * (2 << 20))\n"))

    assert bench.outcomes() == ["crashed"]
    assert "ERR_OUTPUT_LIMIT" in bench.incidents()
    assert (bench.out / "evidence" / "1" / stream).stat().st_size == 1 << 20


def test_a_child_that_outlives_the_arm_makes_the_attempt_crashed(tmp_path: Path) -> None:
    bench = Bench(tmp_path)
    child = "subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)'])\n"

    bench.run(arm("parent", GOOD + child))

    assert bench.outcomes() == ["crashed"]
    assert "ERR_LEFTOVER_PROCESSES" in bench.incidents()


def test_a_prompt_that_the_arm_refused_is_noted(tmp_path: Path) -> None:
    bench = Bench(tmp_path)
    draft = bench.suite_dir / "tasks" / "sum-one" / "prompt.md"
    draft.write_text("Διόρθωσε το `total`. " * 20_000, encoding="utf-8")

    bench.run(arm("deaf", "import sys, time\nsys.stdin.close()\ntime.sleep(0.5)\n"))

    assert "ERR_STDIN_REFUSED" in bench.incidents()


def test_a_full_disk_stops_the_run_before_the_next_attempt(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(runner_module, "disk_is_low", lambda folder: True)
    bench = Bench(tmp_path)

    with pytest.raises(RunStoppedError, match="ERR_DISK_LOW"):
        bench.run(arm("one", LAZY))

    assert bench.ends() == []
    monkeypatch.undo()
    assert bench.run(arm("one", LAZY)).valid


def test_a_missing_tool_is_said_before_anything_is_written(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("PATH", str(tmp_path))
    bench = Bench(tmp_path)

    with pytest.raises(ArenaError, match="ERR_TOOL_MISSING: git"):
        bench.run(arm("one", LAZY), env={"PATH": os.defpath})

    assert not bench.out.exists()


@pytest.mark.parametrize("entries", [[], [arm("one", LAZY), arm("one", GOOD)]])
def test_a_run_needs_arms_with_different_names(
    tmp_path: Path, entries: list[dict[str, Any]]
) -> None:
    bench = Bench(tmp_path)

    with pytest.raises(ArenaError, match="ERR_ARM"):
        bench.run(*entries)

    assert not bench.out.exists()


def test_a_foreign_arm_never_starts_without_the_word_of_the_user(tmp_path: Path) -> None:
    bench = Bench(tmp_path)
    program = "co" + "dex"

    with pytest.raises(ArenaError, match="ERR_LIVE_NOT_ALLOWED"):
        bench.run(arm("foreign", LAZY) | {"command": ["env", program, "exec"]})

    assert not bench.out.exists()


def test_greek_output_is_kept_as_it_was(tmp_path: Path) -> None:
    bench = Bench(tmp_path)

    bench.run(arm("echo", READ + "print(prompt, end='')"))

    prompt = bench.suite_dir / "tasks" / "sum-one" / "prompt.md"
    assert output(bench, 1) == prompt.read_text(encoding="utf-8")
    assert (bench.out / "evidence" / "1" / "transcript.txt").read_text(encoding="utf-8") == output(
        bench, 1
    )
    assert SOLVED not in output(bench, 1)
