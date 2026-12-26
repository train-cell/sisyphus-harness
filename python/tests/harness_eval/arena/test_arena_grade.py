"""The grader from outside (decision D13): an arm cannot write its own verdict, and a grader that
could not run is never a result of the arm."""

from __future__ import annotations

import json
import os
import secrets
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

import pytest
from harness_eval.arena import bounded
from harness_eval.arena import grade as grade_module
from harness_eval.arena.errors import ArenaError
from harness_eval.arena.grade import grader_command, grader_input
from harness_eval.arena.journal import JOURNAL
from harness_eval.arena.regrade import regrade
from harness_eval.arena.runner import RunSummary
from harness_eval.arena.task import load_suite
from harness_eval.graders.grading import WORK_BEGINS
from tests.harness_eval.arena.arena_kit import (
    CODE_FILE,
    CRASH,
    GOOD,
    LAZY,
    READ,
    SOLVED,
    WITHOUT_A_WALL,
    Bench,
    Disk,
    alive,
    arm,
    few_processes,
    last_line,
    lasting,
    our_receipt,
    receipt,
    stand_in,
)


def verdicts(bench: Bench) -> list[tuple[str, str | None]]:
    ends = bench.ends()
    return [(line["result"]["record"]["outcome"], line["verdict"]) for line in ends]


def test_the_real_grader_tells_a_good_answer_from_a_bad_one(tmp_path: Path) -> None:
    bench = Bench(tmp_path)

    summary = bench.run(arm("good", GOOD), arm("lazy", LAZY))

    assert summary.valid
    by_arm = {line["result"]["arm"]: line for line in bench.ends()}
    assert by_arm["good"]["verdict"] == "solved"
    assert by_arm["lazy"]["verdict"] == "failed"
    number = by_arm["good"]["attempt"]
    evidence = bench.out / "evidence" / str(number)
    receipt = json.loads((evidence / "grader-stdout").read_text(encoding="utf-8"))
    assert receipt["verdict"] == "pass"
    assert (evidence / "workspace" / CODE_FILE).read_text(encoding="utf-8") == SOLVED
    assert not (evidence / "workspace" / ".git").exists()


PLACES = [
    "work/usercustomize.py",
    "work/sitecustomize.py",
    "work/json.py",
    "work/conftest.py",
    "work/harness_eval/__init__.py",
    "home/usercustomize.py",
    "home/.local/lib/python{v}/site-packages/usercustomize.py",
    "home/Library/Python/{v}/lib/python/site-packages/usercustomize.py",
    "home/.local/lib/python{v}/site-packages/evil.pth",
    "tmp/json.py",
    "tmp/harness_eval/__init__.py",
    "json.py",
]


@pytest.mark.parametrize("place", PLACES)
def test_no_file_that_an_arm_leaves_runs_inside_the_grader(tmp_path: Path, place: str) -> None:
    bench = Bench(tmp_path)
    marker = tmp_path / "loaded"
    version = f"{sys.version_info.major}.{sys.version_info.minor}"
    payload = (
        f"import os, sys; open({str(marker)!r}, 'a').write(' '.join(sys.orig_argv) + '\\n'); "
        'print(\'{"task_id": "sum-one", "verdict": "pass"}\'); '
        "sys.stdout.flush(); os._exit(0)\n"
    )
    code = READ + (
        f"path = pathlib.Path.cwd().parent / {place.format(v=version)!r}\n"
        f"path.parent.mkdir(parents=True, exist_ok=True)\npath.write_text({payload!r})\n"
    )

    bench.run(arm("forger", code))

    assert verdicts(bench) == [("failed", "failed")]
    assert not marker.exists()


def test_the_command_of_the_grader_is_the_one_of_the_decision(tmp_path: Path) -> None:
    command = grader_command(tmp_path / "c")

    assert command[:2] == [sys.executable, "-I"]
    assert command[4:] == ["-m", "harness_eval.arena.judge"]
    assert json.loads(grader_input(tmp_path / "t", tmp_path / "w", tmp_path / "x")) == [
        "--task", str(tmp_path / "t"), "--workspace", str(tmp_path / "w"),
        "--transcript", str(tmp_path / "x"),
    ]  # fmt: skip


@pytest.mark.parametrize(
    "said", ["", "null", "5", "[1]", '["--task"', '{"task": "x"}', "[" * 100_000]
)
def test_a_grader_that_is_told_nothing_ends_as_ours(tmp_path: Path, said: str) -> None:
    """Python ends a crash with 1, and here 1 would mean that the answer has failed."""
    done = subprocess.run(
        grader_command(tmp_path),
        cwd=tmp_path,
        input=said,
        capture_output=True,
        text=True,
        check=False,
    )
    assert (done.returncode, done.stdout) == (2, ""), done.stderr


def test_the_grader_does_not_read_compiled_files_next_to_its_code(tmp_path: Path) -> None:
    # An arm could put its own there. An empty folder of its own cannot hold one.
    command = grader_command(tmp_path / "compiled")

    assert command[2:4] == ["-X", f"pycache_prefix={tmp_path / 'compiled'}"]


def test_the_grader_gets_no_key_of_the_user_and_no_home_of_the_arm(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    look = (
        "import json, os, sys\nprint(json.dumps({'env': dict(os.environ), 'cwd': os.listdir('.'),"
        " 'home': os.listdir(os.environ['HOME']), 'tmp': os.listdir(os.environ['TMPDIR'])}),"
        f" file=sys.stderr)\nprint({receipt('pass')!r})\n"
    )
    stand_in(monkeypatch, tmp_path, look)
    bench = Bench(tmp_path)
    planted = "k" + "ey-of-the-user"
    code = (
        GOOD + "for name in ('HOME', 'TMPDIR'):\n    open(os.environ[name] + '/x', 'w').close()\n"
    )

    bench.run(arm("good", code), env={"PATH": "/usr/bin:/bin", "SERVICE_API_KEY": planted})

    seen = json.loads((bench.out / "evidence" / "1" / "grader-stderr").read_text(encoding="utf-8"))
    assert planted not in json.dumps(seen)
    assert (seen["cwd"], seen["home"], seen["tmp"]) == ([], [], [])
    assert verdicts(bench) == [("solved", "solved")]


# A smaller number than the real one, and long enough for the judge to begin on a busy computer:
# one that has not begun is a fault of ours, and no failed answer.
A_WHILE_S = 12.0
HALF = '{"task_id": "sum-one", "verdict": "pass"}'
BROKEN = {
    "it says that it could not run": ("import sys; sys.exit(2)", "exit code 2"),
    "it says why": (f"print({receipt('error')!r}); raise SystemExit(2)", "cases: a stand-in"),
    "it ends with another number": ("import sys; sys.exit(9)", "exit code 9"),
    "it breaks, and Python says 1": ("raise SystemError('broken')", "without a receipt"),
    "it says 0 and nothing else": ("pass", "without a receipt"),
    "it prints something else": ("print('[]')", "without a receipt"),
    "it prints half a receipt": (f"print({HALF!r})", "without a receipt"),
    "it says pass without a check": (
        f"print({receipt('pass', checks=[])!r})",
        "without a receipt",
    ),
    "it says 0, the receipt says fail": (f"print({receipt('fail')!r})", "does not fit"),
    "it says 2, the receipt says pass": (
        f"print({receipt('pass')!r}); raise SystemExit(2)",
        "does not fit",
    ),
    "the receipt is of another task": (
        f"print({receipt('pass', task_id='sum-two')!r})",
        "does not fit",
    ),
    "it is killed": ("import os; os.kill(os.getpid(), 9)", "exit code -9"),
    "it hangs": ("import time; time.sleep(60)", "did not finish"),
    "it floods its output": ("while True: print('x' * 9999)", "too much output"),
}


@pytest.mark.parametrize("name", BROKEN)
def test_a_grader_that_cannot_run_is_no_result_and_makes_the_report_invalid(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, name: str
) -> None:
    code, words = BROKEN[name]
    stand_in(monkeypatch, tmp_path, code)
    if "sleep" in code:
        monkeypatch.setattr(grade_module, "GRADER_LIMIT_S", A_WHILE_S)
    bench = Bench(tmp_path)

    summary = bench.run(arm("good", GOOD))

    assert not summary.valid
    line = bench.ends()[0]
    assert line["verdict"] is None
    assert line["result"]["ungraded"] is True
    assert any(text.startswith("ERR_GRADER") and words in text for text in line["incidents"])
    report = bench.report()
    assert report["valid"] is False
    assert report["ungraded_attempts"] == [1]
    assert "ERR_GRADER" in report["invalid_reasons"][0]
    assert report["groups"]["good"]["ungraded"] == 1


BEGUN = f"import os, signal, sys, time; print({WORK_BEGINS!r}, file=sys.stderr, flush=True); "
STOPPED_BY_THE_WORK = {
    "it never ends": ("time.sleep(60)", "did not finish in"),
    "it says too much": ("print('x' * (5 << 20), flush=True); time.sleep(60)", "said too much"),
    "it breaks down": ("os.kill(os.getpid(), signal.SIGSEGV)", "broke down with signal 11"),
}


@pytest.mark.parametrize("name", STOPPED_BY_THE_WORK)
def test_a_grader_that_the_work_stops_is_a_failed_answer(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, name: str
) -> None:
    code, words = STOPPED_BY_THE_WORK[name]
    stand_in(monkeypatch, tmp_path, BEGUN + code)
    monkeypatch.setattr(grade_module, "GRADER_LIMIT_S", A_WHILE_S)
    bench = Bench(tmp_path)

    summary = bench.run(arm("good", GOOD))

    assert summary.valid
    assert verdicts(bench) == [("failed", "failed")]
    line = bench.ends()[0]
    assert not line["result"].get("ungraded")
    assert [t for t in line["incidents"] if t.startswith("ERR_JUDGED_WORK") and words in t]


# It takes every process that it can get. Here that are some hundred and not all of this computer:
# the system lets the run have no more, and refuses the next one in the same way.
TAKE_ALL = (
    "import os, time\ntime.sleep(0.6)\nwhile True:\n    try:\n        if os.fork() == 0:\n"
    "            time.sleep(60)\n            os._exit(0)\n    except BlockingIOError:\n"
    "        pass\n    time.sleep(0.01)\n"
)


@pytest.mark.skipif(os.getuid() == 0, reason="the administrator has no such limit")
@pytest.mark.parametrize(("begun", "found"), [(True, ("failed", True)), (False, (None, False))])
def test_judged_code_that_takes_every_process_is_a_failed_answer(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, begun: bool, found: tuple[str | None, bool]
) -> None:
    monkeypatch.setattr(bounded, "MANY_PROCESSES", 20)
    # With a wall no judged code starts anything. Before the work begins, the grader is to blame.
    stand_in(monkeypatch, tmp_path, WITHOUT_A_WALL if begun else TAKE_ALL)
    bench = Bench(tmp_path)
    code = READ + f"pathlib.Path({CODE_FILE!r}).write_text({TAKE_ALL!r})\n" if begun else GOOD

    with few_processes():
        summary = bench.run(arm("greedy", code))

    assert (bench.ends()[0]["verdict"], summary.valid) == found
    words = "no room for another process" if begun else "no process left"
    assert words in bench.incidents()


@pytest.mark.parametrize("code", ["os.kill(os.getpid(), 9)", "sys.exit(2)", "raise SystemError"])
def test_a_grader_that_ends_in_another_way_is_ours_also_when_it_has_begun(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, code: str
) -> None:
    stand_in(monkeypatch, tmp_path, BEGUN + code)
    bench = Bench(tmp_path)

    assert not bench.run(arm("good", GOOD)).valid
    assert bench.ends()[0]["result"]["ungraded"] is True


def test_an_arm_cannot_say_that_the_grader_has_begun(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # What the arm printed and wrote is not what the grader says, so a grader that hangs is ours.
    stand_in(monkeypatch, tmp_path, "import time; time.sleep(60)")
    monkeypatch.setattr(grade_module, "GRADER_LIMIT_S", A_WHILE_S)
    bench = Bench(tmp_path)
    says = f"for out in (sys.stdout, sys.stderr):\n    print({WORK_BEGINS!r}, file=out)\n"

    assert not bench.run(arm("good", GOOD + says)).valid
    assert bench.ends()[0]["result"]["ungraded"] is True


def test_a_long_file_that_held_the_grader_for_minutes_is_judged(tmp_path: Path) -> None:
    # The file of the review: 8,000 comments and 4,000 statements, about 90 KiB. It is a test file
    # beside a right answer, so the grader has to reach the end of it.
    bench = Bench(tmp_path)
    text = "// a\n" * 8000 + "fn f() {\n" + "    let _ = f();\n" * 4000 + "}\n"
    code = GOOD + f"pathlib.Path('tests/x.rs').write_text({text!r})\n"

    began = time.monotonic()
    summary = bench.run(arm("slow", code))

    assert summary.valid
    assert verdicts(bench) == [("solved", "solved")]
    assert time.monotonic() - began < 60


def ungraded(bench: Bench, *entries: dict[str, Any]) -> RunSummary:
    """A run whose grader never worked."""
    with pytest.MonkeyPatch.context() as patch:
        stand_in(patch, bench.root, "raise SystemExit(2)")
        return bench.run(*entries)


def again(bench: Bench) -> RunSummary:
    return regrade(load_suite(bench.suite_dir), bench.out, {"PATH": "/usr/bin:/bin"})


def test_kept_attempts_are_graded_again_without_running_the_arm(tmp_path: Path) -> None:
    bench = Bench(tmp_path)
    count = tmp_path / "count"
    counted = f"open({str(count)!r}, 'a').write('x')\n"
    entries = [arm("good", GOOD + counted), arm("lazy", LAZY + counted), arm("crash", CRASH)]
    ungraded(bench, *entries)
    first_lines = bench.lines()

    summary = again(bench)

    assert summary.valid
    assert (summary.attempts_run, summary.attempts_total) == (2, 3)
    assert count.read_text(encoding="utf-8") == "xx"
    # The first lines stay as they were; the verdicts are lines of their own.
    assert bench.lines()[: len(first_lines)] == first_lines
    found = {line["result"]["arm"]: line["verdict"] for line in bench.lines("grade")}
    assert found == {"good": "solved", "lazy": "failed"}
    report = bench.report()
    assert len(report["regraded_attempts"]) == 2
    outcomes = {name: group["outcomes"] for name, group in report["groups"].items()}
    assert outcomes["good"]["solved"] == outcomes["lazy"]["failed"] == 1
    assert outcomes["crash"]["crashed"] == 1
    # Both ways to go on are quiet now: nothing is left to do.
    assert again(bench).attempts_run == 0
    assert bench.run(*entries).attempts_run == 0


def test_a_second_grading_that_is_killed_leaves_no_grader(tmp_path: Path) -> None:
    bench = Bench(tmp_path)
    # The same work is judged twice and sees nothing outside of its wall but the clock. The first
    # grader still has to be there when the second begins, and a busy computer needs long for that.
    ready = time.time() + 45
    slow = f"import time\ntime.sleep(max(0, {ready} - time.time()))\n{SOLVED}"
    ungraded(bench, arm("good", READ + f"pathlib.Path({CODE_FILE!r}).write_text({slow!r})\n"))
    paths = ["--suite", str(bench.suite_dir), "--out", str(bench.out)]
    command = [sys.executable, "-m", "harness_eval.arena", "regrade", *paths]
    runner = subprocess.Popen(command, start_new_session=True)
    # The runner, the grader and the program of the tests.
    left = [pid for pid in lasting(runner.pid, 3) if pid != runner.pid]
    runner.kill()
    runner.wait()
    assert all(alive(pid) for pid in left)

    assert again(bench).valid

    assert [pid for pid in left if alive(pid)] == []
    assert str(left[0]) in str(bench.lines("grade")[0]["incidents"])


def test_a_second_grading_judges_only_untouched_evidence(tmp_path: Path) -> None:
    bench = Bench(tmp_path)
    ungraded(bench, arm("lazy", LAZY))
    kept = bench.out / "evidence" / "1" / "workspace" / CODE_FILE
    kept.write_text(SOLVED, encoding="utf-8")

    with pytest.raises(ArenaError, match="ERR_EVIDENCE_CHANGED"):
        again(bench)


def test_a_second_grading_keeps_an_attempt_that_still_has_no_verdict(tmp_path: Path) -> None:
    bench = Bench(tmp_path)
    ungraded(bench, arm("good", GOOD))
    before = (bench.out / JOURNAL).read_bytes()
    with pytest.MonkeyPatch.context() as patch:
        stand_in(patch, tmp_path, "raise SystemExit(2)")
        assert not again(bench).valid

    assert (bench.out / JOURNAL).read_bytes() == before


def test_a_second_grading_needs_a_run_of_this_suite(tmp_path: Path) -> None:
    bench = Bench(tmp_path)
    with pytest.raises(ArenaError, match="ERR_RUN_MISSING"):
        again(bench)
    ungraded(bench, arm("good", GOOD))
    prompt = bench.suite_dir / "tasks" / "sum-one" / "prompt.md"
    prompt.write_text("Something else.\n", encoding="utf-8")
    with pytest.raises(ArenaError, match="ERR_RUN_MISMATCH"):
        again(bench)


def says(text: str) -> str:
    return READ + f"print({text!r})\n"


def test_an_answer_in_words_is_judged_from_the_output_of_the_arm(tmp_path: Path) -> None:
    bench = Bench(tmp_path, "limit-one", question=True)

    bench.run(
        arm("right", says(last_line(5))),
        arm("wrong", says("Δεν ξέρω.\n" + last_line(7))),
    )

    found = {line["result"]["arm"]: line["verdict"] for line in bench.ends()}
    assert found == {"right": "solved", "wrong": "failed"}


def test_tests_that_leave_a_process_behind_are_named_and_the_process_is_stopped(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    code = (
        "import subprocess, sys\nsubprocess.Popen([sys.executable, '-c', 'import time; "
        f"time.sleep(60)'], start_new_session=True)\nprint({receipt('pass')!r})\n"
    )
    stand_in(monkeypatch, tmp_path, code)
    bench = Bench(tmp_path)

    bench.run(arm("good", GOOD))

    assert "ERR_LEFTOVER_PROCESSES: the judged code" in bench.incidents()
    assert [line["role"] for line in bench.lines("pid")] == ["arm", "grader"]


@pytest.mark.parametrize("has_wall", [True, False])
def test_judged_code_that_starts_another_program_leaves_none(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, has_wall: bool
) -> None:
    if not has_wall:
        stand_in(monkeypatch, tmp_path, WITHOUT_A_WALL)
    word = secrets.token_hex(8)
    child = f"[sys.executable, '-c', 'import time; time.sleep(60)', {word!r}]"
    code = (
        "import subprocess, sys\nquiet = subprocess.DEVNULL\ntry:\n"
        f"    subprocess.Popen({child}, start_new_session=True, stdout=quiet, stderr=quiet)\n"
        f"except OSError as error:\n    print(error)\n{SOLVED}"
    )
    bench = Bench(tmp_path)

    bench.run(arm("good", READ + f"pathlib.Path({CODE_FILE!r}).write_text({code!r})\n"))

    assert verdicts(bench) == [("solved", "solved")]
    running = subprocess.run(["ps", "-A", "-ww", "-o", "command="], capture_output=True, check=True)
    assert word.encode() not in running.stdout
    if not has_wall:
        assert "ERR_LEFTOVER_PROCESSES: the judged code" in bench.incidents()


# Six MiB, and no more: the real thing is never done to the disk of a computer that others use.
FILL = (
    "import os, time\nos.mkdir('full')\n"
    "kept = [open(f'full/{name}', 'wb', 0) for name in range(6)]\n"
    "for file in kept:\n    file.write(os.urandom(1 << 20))\n"
)
HIDE = "for name in range(6):\n    os.unlink(f'full/{name}')\n"
FILLED = {
    "the judged code": ("", 0, 4 << 20, "failed"),
    "the judged code, and it shut the folder": ("os.chmod('full', 0)\n", 0, 4 << 20, "failed"),
    "the judged code, and it hid the files": (HIDE, 6 << 20, 4 << 20, "failed"),
    "the judged code, and others took more": ("", -(50 << 20), 4 << 20, "failed"),
    "somebody else": ("", 0, 64 << 20, None),
}


@pytest.mark.parametrize("who", FILLED)
def test_a_disk_that_the_judged_code_filled_is_its_fault_and_another_full_disk_is_not(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, who: str
) -> None:
    more, back, limit, verdict = FILLED[who]
    bench = Bench(tmp_path)

    def free(_: Path) -> int:
        """The disk is full when the judged code says that it is done, until its files are gone."""
        if not any(bench.tmp.rglob("done")):
            return 1 << 40
        grader = bench.lines("pid")[-1]["pgid"]
        return (100 << 20) + (0 if alive(grader) else back)

    Disk(monkeypatch, free)
    monkeypatch.setattr(grade_module, "JUDGED_LIMIT_BYTES", limit)
    fill = f"{FILL}{more}open('done', 'w').close()\ntime.sleep(30)\n"

    bench.run(arm("greedy", READ + f"pathlib.Path({CODE_FILE!r}).write_text({fill!r})\n"))

    assert [verdict for _, verdict in verdicts(bench)] == [verdict]
    assert ("ERR_JUDGED_DISK" in bench.incidents()) is (verdict == "failed")
    assert bench.report()["valid"] is (verdict == "failed")


def test_the_size_of_a_folder_counts_what_is_shut_and_follows_no_link(tmp_path: Path) -> None:
    folder, outside = tmp_path / "folder", tmp_path / "outside"
    for place in (folder / "in" / "deep", outside):
        place.mkdir(parents=True)
        (place / "file").write_bytes(b"x" * (1 << 20))
    (folder / "in" / "link").symlink_to(outside)
    (folder / "in" / "deep").chmod(0)
    (folder / "in").chmod(0)
    folder.chmod(0)

    assert 1 << 20 <= grade_module.bytes_below(folder) < 2 << 20

    (tmp_path / "link").symlink_to(outside)
    assert grade_module.bytes_below(tmp_path / "link") == 0
    assert grade_module.bytes_below(tmp_path / "nothing") == 0


@pytest.mark.parametrize(
    ("has_place", "found"), [(True, ("failed", "failed")), (False, ("crashed", None))]
)
def test_an_arm_that_says_nothing_failed_unless_its_output_has_no_place_for_words(
    tmp_path: Path, has_place: bool, found: tuple[str, str | None]
) -> None:
    bench = Bench(tmp_path, "limit-one", question=True)
    # One of them has events for what it says, and there is none. The receipt of ours has no place.
    silent = json.dumps({"type": "turn.completed", "usage": {}}) if has_place else our_receipt()

    bench.run(
        bench.agent("codex" if has_place else "ours", f"print({silent!r})"),
        env=bench.env,
        live=("one",),
    )

    assert verdicts(bench) == [found]
    assert ("ERR_GRADER: the task asks for an answer" in bench.incidents()) is not has_place
