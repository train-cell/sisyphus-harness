"""Going on after a stop (card M0.4 item 3, H11): no attempt is lost, none counts twice, and what
does not fit the plan of the run is refused."""

from __future__ import annotations

import json
import os
import signal
import subprocess
from collections.abc import Callable
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest
from harness_eval.arena.errors import ArenaError
from harness_eval.arena.journal import JOURNAL, LOCK, Journal, Line
from harness_eval.arena.processes import process_table
from harness_eval.arena.resume import INTERRUPTED, read_state
from harness_protocol.arena_run_generated import ArenaAttempt
from harness_protocol.decode import decode
from tests.harness_eval.arena.arena_kit import (
    CODE_FILE,
    GOOD,
    HANG,
    LAZY,
    READ,
    SETTINGS,
    SOLVED,
    Bench,
    alive,
    arm,
    lasting,
    wait_for,
)

MARK = "attempt-" + "a" * 32
SHA = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"
CELLS = {("t1", 0, "one"), ("t1", 0, "two")}
METRICS = (
    "queue_ms", "wall_ms", "peak_memory_bytes", "first_token_ms", "human_corrections",
    "false_blocks",
)  # fmt: skip


def start(number: int, name: str = "one", **more: Any) -> Line:
    base = {"event": "start", "attempt": number, "task": "t1", "repetition": 0, "arm": name}
    return base | {"folder": MARK} | more


def end(
    number: int, name: str = "one", outcome: str = "solved", wall: Any = None, **more: Any
) -> Line:
    usage = dict.fromkeys(("input_uncached_tokens", "input_cached_tokens", "output_tokens"))
    record = {
        "task_id": "t1", "repetition": 0, "attempt": number, "outcome": outcome,
        "isolation": wall, "turns": None, "tool_errors": None, "wall_ms": 1,
        "evidence_sha256": SHA,
        "usage": usage | {"cost_usd": None},
    }  # fmt: skip
    result = {
        "arm": name, "record": record, "metrics": dict.fromkeys(METRICS), "interrupted": False,
        "ungraded": False, "over_budget": None,
    }  # fmt: skip
    base = {"event": "end", "attempt": number, "task": "t1", "repetition": 0, "arm": name}
    return base | {"result": result | more}


def pid(number: int, **more: Any) -> Line:
    return {"event": "pid", "attempt": number, "pgid": 77, "started": 5, "boot": "b"} | more


def test_the_lines_of_a_sound_run_give_its_state() -> None:
    lines = [start(1), pid(1), end(1), start(2, "two"), pid(2, started=None, boot=None)]

    state = read_state(lines, CELLS)

    assert state.done == {("t1", 0, "one")}
    assert [item.record.attempt for item in state.ordered()] == [1]
    assert state.open is not None
    assert (state.open.number, state.open.mark) == (2, MARK)
    assert [(who.group, who.started) for who in state.open.groups] == [(77, None)]


def test_an_interrupted_attempt_leaves_its_cell_open() -> None:
    state = read_state([start(1), end(1, outcome="crashed", interrupted=True)], CELLS)

    assert state.done == set()
    assert state.next_number == 2


WRONG: dict[str, list[Line]] = {
    "an end without a start": [end(1)],
    "two ends of one attempt": [start(1), end(1), end(1)],
    "two starts without an end": [start(1), start(2, "two")],
    "one number started twice": [start(1), start(1, "two")],
    "an end line that names another arm than its start": [start(1), end(1) | {"arm": "two"}],
    "a number that is left out": [start(1), end(1), start(3, "two")],
    "a number that is used twice": [start(1), end(1), start(1, "two")],
    "a run that begins with number two": [start(2)],
    "one cell twice": [start(1), end(1), start(2), end(2)],
    "a cell that is not in the plan": [start(1, "three")],
    "the end of another arm": [start(1), end(1, "two")],
    "the end of another number": [start(1), end(2)],
    "a record of another number": [start(1), end(1) | {"result": end(2)["result"]}],
    "a record of another arm": [start(1), end(1) | {"result": end(1, "two")["result"]}],
    "a process of an attempt that is not running": [start(1), end(1), pid(1)],
    "a group number that would reach every process": [start(1), pid(1, pgid=1)],
    "a folder name that is a path": [start(1, folder="../../home")],
    "a second grading of a graded attempt": [start(1), end(1), end(1) | {"event": "grade"}],
    "an unknown kind of line": [{"event": "surprise", "attempt": 1}],
    "a number that is a word": [start(1) | {"attempt": "1"}],
    "a number that is true": [start(1) | {"attempt": True}],
    "a missing field": [{"event": "start", "attempt": 1}],
    "an outcome that does not exist": [start(1), end(1, outcome="perfect")],
    "a mark that is no yes or no": [start(1), end(1, interrupted="no")],
    "a wall that is no name": [start(1), end(1, wall=True)],
    "a folder of an attempt that has not ended": [start(1), {"event": "aside", "attempt": 1}],
}


@pytest.mark.parametrize("name", WRONG)
def test_lines_that_tell_no_possible_story_are_refused(name: str) -> None:
    with pytest.raises(ArenaError) as refused:
        read_state(WRONG[name], CELLS)

    assert refused.value.code == "ERR_JOURNAL_CORRUPT"


def killed_while_an_arm_runs(bench: Bench, *entries: dict[str, Any], sig: int) -> int:
    """Start the command line, kill the runner while its first arm hangs. Returns the arm's pid."""
    # A shell may have told this process to ignore Ctrl-C, and a child would inherit that.
    old = signal.signal(signal.SIGINT, signal.default_int_handler)
    try:
        runner = subprocess.Popen(
            bench.command(*entries), env=os.environ | {"PYTHONDONTWRITEBYTECODE": "1"}
        )
    finally:
        signal.signal(signal.SIGINT, old)
    wait_for(lambda: bool(bench.lines("pid")), "the first arm")
    wait_for(lambda: (bench.root / "in").exists(), "the arm at work")
    runner.send_signal(sig)
    runner.wait(timeout=30)
    return int(bench.lines("pid")[0]["pgid"])


def hang_once(bench: Bench) -> str:
    """Hangs the first time and does the work the second time."""
    flag = str(bench.root / "in")
    return READ + (
        f"if not os.path.exists({flag!r}):\n    print('first words', flush=True)\n"
        f"    open({flag!r}, 'w').close()\n    time.sleep(60)\n"
    ) + GOOD.removeprefix(READ)  # fmt: skip


def test_a_killed_runner_goes_on_where_it_was(tmp_path: Path) -> None:
    bench = Bench(tmp_path)
    entries = [arm("only", hang_once(bench))]
    group = killed_while_an_arm_runs(bench, *entries, sig=signal.SIGKILL)
    assert alive(group)  # nobody could stop it

    summary = bench.run(*entries, settings=replace(SETTINGS, grace_s=0.5))

    assert not alive(group)
    assert summary.valid
    assert (summary.attempts_run, summary.attempts_total) == (1, 2)
    assert bench.outcomes() == ["crashed", "solved"]
    first = bench.ends()[0]
    assert first["result"]["interrupted"] is True
    assert first["incidents"][0] == INTERRUPTED
    assert str(group) in first["incidents"][1]
    # What it printed until then is kept, and nothing else of its folder.
    evidence = bench.out / "evidence" / "1"
    assert (evidence / "stdout").read_text(encoding="utf-8") == "first words\n"
    assert list(bench.tmp.iterdir()) == []
    assert bench.report()["interrupted"] == 1
    assert bench.report()["groups"]["only"]["attempts"] == 2


@pytest.mark.parametrize("sig", [signal.SIGTERM, signal.SIGHUP, signal.SIGINT])
def test_a_runner_that_is_told_to_stop_stops_its_arm_and_closes_the_attempt(
    tmp_path: Path, sig: int
) -> None:
    bench = Bench(tmp_path)
    entries = [arm("only", hang_once(bench))]

    group = killed_while_an_arm_runs(bench, *entries, sig=sig)

    assert not alive(group)
    assert bench.outcomes() == ["crashed"]
    assert list(bench.tmp.iterdir()) == []
    assert bench.run(*entries).valid
    assert bench.outcomes() == ["crashed", "solved"]


def test_the_folder_of_a_killed_attempt_is_gone_before_the_next_arm_starts(tmp_path: Path) -> None:
    bench = Bench(tmp_path)
    look = READ + (
        "base = pathlib.Path.cwd().parent.parent\n"
        "print(sorted(p.name for p in base.iterdir()), len(list(base.parent.iterdir())))\n"
    )
    # Two arms: the second one looks around. The seed starts with the arm that hangs.
    entries = [arm("b", hang_once(bench)), arm("a", look)]
    killed_while_an_arm_runs(bench, *entries, sig=signal.SIGKILL)
    old = bench.lines("start")[0]["folder"]

    bench.run(*entries)

    ended = {line["result"]["arm"]: line["attempt"] for line in bench.ends()}
    seen = (bench.out / "evidence" / str(ended["a"]) / "stdout").read_text(encoding="utf-8")
    assert old not in seen
    assert seen.count("attempt-") == 1
    assert seen.strip().endswith(" 1")


STAY = "time.sleep(60)\n"
# The wall lets judged code become another program, and that one shows no name of ours.
HIDE = "os.execve(sys.executable, [sys.executable, '-c', 'import time; time.sleep(60)'], {})\n"


def slow_to_judge(bench: Bench, ending: str = STAY) -> str:
    """Leaves code that does not end, and good code when the file `in` is there."""
    flag, slow = str(bench.root / "in"), f"import os, sys, time\n{ending}{SOLVED}"
    return READ + (
        f"text = {SOLVED!r} if os.path.exists({flag!r}) else {slow!r}\n"
        f"pathlib.Path({CODE_FILE!r}).write_text(text)\n"
    )


def test_a_runner_that_dies_before_it_could_note_the_arm_leaves_none(tmp_path: Path) -> None:
    bench = Bench(tmp_path)
    # It prints nothing: an arm that writes to a dead runner gets an error and ends by itself.
    entries = [arm("only", hang_once(bench).replace("print('first words', flush=True)", "pass"))]
    lost = died_before_the_pid_line(bench, "arm", *entries)
    wait_for(lambda: (bench.root / "in").exists(), "the arm at work")
    assert alive(lost)
    assert bench.lines("pid") == []

    assert bench.run(*entries).valid

    assert not alive(lost)
    assert str(lost) in bench.incidents()


def died_before_the_pid_line(bench: Bench, role: str, *entries: dict[str, Any]) -> int:
    """The runner is killed at the moment when it wants to write the line. Returns the process."""
    command = bench.command(*entries)
    code = (
        "import os, sys\nfrom harness_eval.arena import __main__, attempt\n"
        "note = attempt._journal_group\n"
        f"def die(*args):\n    if args[2] != {role!r}:\n        return note(*args)\n"
        "    print(args[3].group, flush=True)\n    os.kill(os.getpid(), 9)\n"
        "attempt._journal_group = die\n__main__.main(sys.argv[1:])\n"
    )
    died = subprocess.run(
        [command[0], "-c", code, *command[3:]],
        capture_output=True,
        text=True,
        check=False,
        timeout=60,
    )
    return int(died.stdout)


def judged_when_the_runner_dies(bench: Bench, *entries: dict[str, Any]) -> tuple[int, int]:
    """Kill the runner while the judged code runs. Returns the grader and the judged program."""
    runner = subprocess.Popen(bench.command(*entries))
    try:
        wait_for(lambda: len(bench.lines("pid")) == 2, "the grader")
        grader = bench.lines("pid")[1]["pgid"]
        # Each is in a session of its own, so the group of the grader does not hold the other one.
        judged = [pid for pid in lasting(grader, 2) if pid != grader]
    finally:
        runner.kill()
        runner.wait()
    (bench.root / "in").touch()
    return grader, judged[0]


@pytest.mark.parametrize("ending", [STAY, HIDE])
def test_a_runner_that_is_killed_while_it_grades_leaves_no_grader_and_no_judged_program(
    tmp_path: Path, ending: str
) -> None:
    bench = Bench(tmp_path)
    entries = [arm("only", slow_to_judge(bench, ending))]
    left = judged_when_the_runner_dies(bench, *entries)
    assert all(alive(pid) for pid in left)

    bench.run(*entries)

    assert [pid for pid in left if alive(pid)] == []
    assert bench.outcomes() == ["crashed", "solved"]
    assert list(bench.tmp.iterdir()) == []


def test_a_judged_program_that_outlives_its_grader_is_found_by_our_mark(tmp_path: Path) -> None:
    # The grader builds the environment of judged code anew. Our mark is in there all the same,
    # because the folders of the grader lie below its TMPDIR.
    bench = Bench(tmp_path)
    entries = [arm("only", slow_to_judge(bench))]
    grader, judged = judged_when_the_runner_dies(bench, *entries)
    os.kill(grader, signal.SIGKILL)
    wait_for(lambda: not alive(grader), "the end of the grader")
    assert alive(judged)

    bench.run(*entries)

    assert not alive(judged)
    assert str(judged) in bench.ends()[0]["incidents"][1]


def test_a_runner_that_dies_before_it_could_note_the_grader_leaves_none(tmp_path: Path) -> None:
    bench = Bench(tmp_path)
    entries = [arm("only", slow_to_judge(bench))]
    grader = died_before_the_pid_line(bench, "grader", *entries)
    (bench.root / "in").touch()

    bench.run(*entries)

    # It says that it reads the work now, nobody listens, and so it ends before it runs any of it.
    assert not alive(grader)
    assert bench.outcomes() == ["crashed", "solved"]


def test_a_number_that_now_belongs_to_another_program_is_left_alone(tmp_path: Path) -> None:
    bench = Bench(tmp_path)
    entries = [arm("only", hang_once(bench))]
    group = killed_while_an_arm_runs(bench, *entries, sig=signal.SIGKILL)
    os.killpg(group, signal.SIGKILL)
    wait_for(lambda: group not in process_table(), "the end of the arm")
    foreign = subprocess.Popen(["/bin/sleep", "60"], start_new_session=True)
    try:
        # As if the system had given the number to somebody else: same number, other start.
        def reused(line: Line) -> Line:
            other = {"pgid": foreign.pid, "started": line["started"] - 60} if "pgid" in line else {}
            return line | other

        rewrite(bench.out, reused)

        bench.run(*entries)

        assert foreign.poll() is None
        assert "ERR_LEFTOVER_NOT_PROVEN" in bench.incidents()
    finally:
        foreign.kill()
        foreign.wait()


def rewrite(out: Path, change: Callable[[Line], Line]) -> None:
    """Write the journal anew with other lines, as a runner of this version would have."""
    lines = [json.loads(line) for line in (out / JOURNAL).read_bytes().split(b"\n")[:-1]]
    (out / JOURNAL).unlink()
    journal = Journal(out)
    for line in lines:
        line.pop("prev")
        new = change(line)
        journal.append(new.pop("event"), **new)


def test_a_finished_run_is_not_run_again(tmp_path: Path) -> None:
    bench = Bench(tmp_path)
    first = bench.run(arm("good", GOOD), arm("lazy", LAZY))
    journal = (bench.out / JOURNAL).read_bytes()
    report = bench.report()

    again = bench.run(arm("good", GOOD), arm("lazy", LAZY))

    assert (first.attempts_run, again.attempts_run, again.attempts_total) == (2, 0, 2)
    assert (bench.out / JOURNAL).read_bytes() == journal
    assert bench.report() == report
    for line in bench.ends():
        decode(ArenaAttempt, line["result"]["record"])


def held(out: Path) -> dict[Path, bytes]:
    """Every file of the results, without the empty file that carries the lock."""
    files = (path for path in out.rglob("*") if path.is_file() and path.name != LOCK)
    return {path: path.read_bytes() for path in files}


def refused(bench: Bench, *entries: dict[str, Any], **more: Any) -> ArenaError:
    before = held(bench.out)
    with pytest.raises(ArenaError) as caught:
        bench.run(*entries, **more)
    assert held(bench.out) == before
    return caught.value


@pytest.mark.parametrize(
    "change",
    [
        {"version": "1.0.1"},
        {"command": ["/usr/bin/true"]},
        {"stdin": None},
        {"model_id": "another-model"},
        {"local": True},
    ],
)
def test_an_arm_that_is_not_the_same_any_more_is_refused(
    tmp_path: Path, change: dict[str, Any]
) -> None:
    bench = Bench(tmp_path)
    bench.run(arm("only", LAZY))

    error = refused(bench, arm("only", LAZY) | change)

    assert error.code == "ERR_RUN_MISMATCH"
    assert "arms" in error.message


def test_another_adapter_with_the_same_name_version_and_command_is_refused(tmp_path: Path) -> None:
    bench = Bench(tmp_path)
    bench.run(arm("only", LAZY))
    header = bench.lines("header")[0]
    assert header["identity"]["arms"]["only"]["adapter"] == "generic"
    rewrite(
        bench.out,
        lambda line: json.loads(json.dumps(line).replace('"adapter": "generic"', '"adapter": "x"')),
    )

    assert refused(bench, arm("only", LAZY)).code == "ERR_RUN_MISMATCH"


@pytest.mark.parametrize(
    "change", [{"seed": 8}, {"repeat": 2}, {"grace_s": 0.6}, {"output_limit": 2048}]
)
def test_other_settings_are_refused(tmp_path: Path, change: dict[str, Any]) -> None:
    bench = Bench(tmp_path)
    bench.run(arm("only", LAZY))

    error = refused(bench, arm("only", LAZY), settings=replace(SETTINGS, **change))

    assert error.code == "ERR_RUN_MISMATCH"
    assert "settings" in error.message


def test_another_suite_is_refused(tmp_path: Path) -> None:
    bench = Bench(tmp_path)
    bench.run(arm("only", LAZY))
    prompt = bench.suite_dir / "tasks" / "sum-one" / "prompt.md"
    prompt.write_text(prompt.read_text(encoding="utf-8") + "\n", encoding="utf-8")

    assert "suite_sha256" in refused(bench, arm("only", LAZY)).message


@pytest.mark.parametrize("name", ["attempts.jsonl", "all but the evidence"])
def test_results_without_their_journal_are_refused(tmp_path: Path, name: str) -> None:
    bench = Bench(tmp_path)
    bench.run(arm("only", LAZY))
    for path in list(bench.out.iterdir()):
        if path.name == name or (name.startswith("all") and path.is_file()):
            path.unlink()

    assert refused(bench, arm("only", LAZY)).code == "ERR_JOURNAL_CHANGED"


@pytest.mark.parametrize("change", ["other words", "no file", "one more file", "right to run"])
def test_changed_evidence_is_refused(tmp_path: Path, change: str) -> None:
    bench = Bench(tmp_path)
    bench.run(arm("good", GOOD))
    kept = bench.out / "evidence" / "1" / "workspace" / "calc" / "total.py"
    if change == "other words":
        kept.write_text(kept.read_text(encoding="utf-8") + "\n", encoding="utf-8")
    elif change == "no file":
        kept.unlink()
    elif change == "one more file":
        (kept.parent / "more.py").write_text("", encoding="utf-8")
    else:
        kept.chmod(0o755)

    assert refused(bench, arm("good", GOOD)).code == "ERR_EVIDENCE_CHANGED"


def test_evidence_of_an_attempt_that_the_journal_does_not_know_is_refused(tmp_path: Path) -> None:
    bench = Bench(tmp_path)
    bench.run(arm("only", LAZY))
    (bench.out / "evidence" / "2").mkdir()

    assert refused(bench, arm("only", LAZY)).code == "ERR_EVIDENCE_CHANGED"


def test_a_hanging_arm_is_a_timeout_and_no_interruption(tmp_path: Path) -> None:
    bench = Bench(tmp_path)

    assert bench.run(arm("only", HANG), seconds=1).valid

    assert bench.outcomes() == ["timeout"]
    assert bench.ends()[0]["result"]["interrupted"] is False
