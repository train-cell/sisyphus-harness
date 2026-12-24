"""An attempt that never started because of us is no result of its arm (D16): it has no record, the
report is not valid, and the cell runs again. One arm that cannot be started ends no run."""

from __future__ import annotations

import errno
import json
import shutil
import subprocess
from collections.abc import Callable
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest
from harness_eval.arena import attempt, bounded
from harness_eval.arena import grade as grade_module
from harness_eval.arena import runner as runner_module
from harness_eval.arena.adapters import GenericAdapter
from harness_eval.arena.adapters.base import PROMPT_SLOT
from harness_eval.arena.cleanup import remove_tree
from harness_eval.arena.draft import LOST
from harness_eval.arena.errors import NO_PROCESS_TABLE, ArenaError
from harness_eval.arena.resume import read_state
from harness_eval.arena.runner import RUNS, RunStoppedError
from harness_eval.arena.surroundings import Surroundings
from harness_eval.arena.workspace import keep_work, prepare_workspace
from tests.harness_eval.arena.arena_kit import CRASH, GOOD, LAZY, Bench, arm
from tests.harness_eval.arena.test_arena_resume import CELLS, end, pid, start

Broken = Callable[..., Any]


def fails(times: int, real: Broken, error: Exception, when: Broken = lambda *_, **__: True) -> Any:
    """The real function, but its first calls fail."""
    left = [times]

    def call(*args: Any, **more: Any) -> Any:
        if left[0] and when(*args, **more):
            left[0] -= 1
            raise error
        return real(*args, **more)

    return call


def events(bench: Bench) -> list[str]:
    return [line["event"] for line in bench.lines()[1:]]


def is_the_arm(argv: list[str], **more: Any) -> bool:
    """The arm and the grader start in a session of their own, and both read from a pipe."""
    has_input = bool(more.get("start_new_session")) and more.get("stdin") == subprocess.PIPE
    return has_input and "harness_eval.arena.judge" not in argv


OURS: dict[str, tuple[Any, str, Exception]] = {
    "the folder of the attempt": (attempt, "make_folders", OSError(errno.EPERM, "not permitted")),
    "the copy of the task": (attempt, "prepare_workspace", ArenaError("ERR_GIT", "git broke")),
    "the environment": (attempt, "build_env", RuntimeError("a fault of ours")),
    "the look at the results": (Surroundings, "look", ArenaError("ERR_WATCH_UNREADABLE", "no")),
    "no process left": (subprocess, "Popen", BlockingIOError(errno.EAGAIN, "no process")),
    "no file left": (subprocess, "Popen", OSError(errno.EMFILE, "too many open files")),
    "no memory left": (subprocess, "Popen", MemoryError()),
}


@pytest.mark.parametrize("name", OURS)
def test_a_start_that_fails_once_because_of_us_is_made_again_and_is_no_attempt(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, name: str
) -> None:
    bench = Bench(tmp_path)
    owner, function, error = OURS[name]
    when = is_the_arm if owner is subprocess else (lambda *_, **__: True)
    broken = fails(1, getattr(owner, function), error, when)
    monkeypatch.setattr(owner, function, broken)

    summary = bench.run(arm("one", GOOD), arm("two", GOOD))

    assert bench.outcomes() == ["solved", "solved"]
    assert events(bench)[:3] == ["start", "unstarted", "start"]
    # The number was never used, so the evidence has no gap.
    assert [line["attempt"] for line in bench.lines("start")] == [1, 1, 2]
    assert (summary.valid, summary.attempts_run, summary.attempts_total) == (True, 2, 2)
    # It is not hidden either.
    assert any(text.startswith("ERR_NOT_STARTED: 1 times") for text in summary.warnings)
    (told,) = bench.report()["not_started"]
    assert (told["task"], told["repetition"]) == ("sum-one", 0)
    assert str(error) in told["reason"] or type(error).__name__ in told["reason"]


@pytest.fixture
def broken_arm(monkeypatch: pytest.MonkeyPatch) -> dict[str, bool]:
    """While `now` is true, the adapter breaks for the arm that is named in its own code."""
    state = {"now": True}
    real = GenericAdapter.command

    def command(self: GenericAdapter, prompt: str) -> list[str]:
        found = real(self, prompt)
        # The runner asks for the bare command before the run.
        if prompt != PROMPT_SLOT and state["now"] and "# broken" in found[-1]:
            raise ZeroDivisionError("a fault of ours")
        return found

    monkeypatch.setattr(GenericAdapter, "command", command)
    return state


def test_an_arm_that_we_cannot_start_has_no_verdict_and_the_others_go_on(
    tmp_path: Path, broken_arm: dict[str, bool]
) -> None:
    # More empty cells than would end a run in which nothing else works.
    bench = Bench(tmp_path, "sum-one", "sum-two", "sum-three", "sum-four")
    entries = [arm("ours", GOOD + "# broken"), arm("good", GOOD)]

    summary = bench.run(*entries)

    assert [line["result"]["arm"] for line in bench.ends()] == ["good"] * 4
    assert summary.valid is False
    report = bench.report()
    assert report["invalid_reasons"][0] == "4 of 8 attempts were not made"
    why = "ERR_ATTEMPT: ZeroDivisionError: a fault of ours"
    assert f"ERR_NOT_STARTED: ours on sum-one: {why}" in report["invalid_reasons"]
    assert "ours" not in report["groups"]
    assert len(report["not_started"]) == 8
    made = {run["arm"]: len(run["attempts"]) for run in bench.runs()}
    assert made == {"good 1.0.0": 4, "ours 1.0.0": 0}

    # The same command later fills the empty cells, and only these.
    broken_arm["now"] = False
    again = bench.run(*entries)

    assert (again.attempts_run, again.attempts_total, again.valid) == (4, 8, True)
    assert set(bench.outcomes()) == {"solved"}


def test_a_run_in_which_nothing_starts_any_more_stops_and_can_go_on(
    tmp_path: Path, broken_arm: dict[str, bool]
) -> None:
    bench = Bench(tmp_path, "sum-one", "sum-two", "sum-three", "sum-four")
    entries = [arm("ours", GOOD + "# broken")]

    with pytest.raises(RunStoppedError) as stopped:
        bench.run(*entries)

    assert stopped.value.code == "ERR_NOTHING_RUNS"
    assert "a fault of ours" in str(stopped.value)
    assert events(bench) == ["start", "unstarted"] * 6
    # The reader of the folder finds the reason too.
    assert bench.report()["valid"] is False
    assert (bench.out / RUNS).exists()
    assert list(bench.tmp.iterdir()) == []

    broken_arm["now"] = False
    assert bench.run(*entries).valid


@pytest.mark.parametrize(
    "command", [["/not/there"], ["/etc/hosts"], ["/bin/echo", "x" * (2 << 20)]]
)
def test_a_program_that_cannot_run_is_the_fault_of_its_arm(
    tmp_path: Path, command: list[str]
) -> None:
    bench = Bench(tmp_path)

    summary = bench.run(arm("bad", LAZY) | {"command": command})

    assert (bench.outcomes(), summary.valid) == (["crashed"], True)
    assert "ERR_ARM_START" in bench.incidents()


def test_a_work_folder_that_vanished_before_the_start_is_not_the_fault_of_the_arm(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    real = prepare_workspace
    seen: list[Path] = []

    def then_gone(repo: Path, folders: Any, env: Any) -> str:
        commit = real(repo, folders, env)
        if not seen:
            seen.append(folders.work)
            remove_tree(folders.work)
        return commit

    monkeypatch.setattr(attempt, "prepare_workspace", then_gone)
    bench = Bench(tmp_path)

    assert bench.run(arm("only", GOOD)).valid

    assert (bench.outcomes(), events(bench)[1]) == (["solved"], "unstarted")


LATER: dict[str, tuple[str, Exception]] = {
    "no room for the evidence": ("keep_work", OSError(errno.ENOSPC, "No space left on device")),
    "no memory": ("keep_work", MemoryError()),
    "no list of processes": ("run_bounded", ArenaError(NO_PROCESS_TABLE, "ps failed")),
}


@pytest.mark.parametrize("name", LATER)
def test_a_machine_that_gives_up_after_the_start_costs_the_attempt_and_not_the_arm(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, name: str
) -> None:
    function, error = LATER[name]
    monkeypatch.setattr(attempt, function, fails(1, getattr(attempt, function), error))
    bench = Bench(tmp_path)

    summary = bench.run(arm("only", GOOD))

    # What ran is in the journal and in the counts, but the cell gets a result of the arm.
    assert bench.outcomes() == ["crashed", "solved"]
    first, second = bench.ends()
    assert first["incidents"][0] == LOST
    assert (first["result"]["interrupted"], second["result"]["interrupted"]) == (True, False)
    assert summary.valid


def test_what_the_arm_did_itself_counts_first(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    error = OSError(errno.ENOSPC, "No space left on device")
    monkeypatch.setattr(attempt, "keep_work", fails(1, keep_work, error))
    bench = Bench(tmp_path)

    bench.run(arm("only", CRASH))

    (only,) = bench.ends()
    assert (only["result"]["interrupted"], bench.outcomes()) == (False, ["crashed"])
    assert "ERR_EXIT: exit code 3" in only["incidents"]
    assert LOST not in only["incidents"]


@pytest.mark.parametrize("limit", [-1, 1 << 40])
def test_a_disk_that_the_arm_filled_is_its_doing_and_another_full_disk_is_not(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, limit: int
) -> None:
    # Nobody fills a disk here: the run says that it was low, and the limit says who did it.
    real, calls = bounded.run_bounded, []

    def low(*args: Any, **more: Any) -> bounded.RunResult:
        calls.append(1)
        return replace(real(*args, **more), disk_low=len(calls) == 1)

    monkeypatch.setattr(attempt, "run_bounded", low)
    monkeypatch.setattr(grade_module, "JUDGED_LIMIT_BYTES", limit)
    bench = Bench(tmp_path)

    assert bench.run(arm("only", GOOD)).valid

    assert "ERR_DISK_LOW" in bench.incidents()
    assert (LOST in bench.incidents()) is (limit > 0)
    assert bench.outcomes() == (["crashed", "solved"] if limit > 0 else ["crashed"])


def test_a_fault_of_ours_that_is_no_shortage_stays_with_the_attempt(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Nobody can say whether the output of the arm led us into it, so it is not repeated for ever.
    monkeypatch.setattr(attempt, "keep_work", fails(9, keep_work, RuntimeError("odd")))
    bench = Bench(tmp_path)

    bench.run(arm("only", GOOD))

    assert bench.outcomes() == ["crashed"]
    assert "ERR_ATTEMPT: RuntimeError: odd" in bench.incidents()


def test_a_full_disk_stops_the_run_and_the_report_says_so(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    looks: list[Path] = []

    def low(folder: Path) -> bool:
        looks.append(folder)
        return len(looks) > 2

    monkeypatch.setattr(runner_module, "disk_is_low", low)
    bench = Bench(tmp_path)

    with pytest.raises(RunStoppedError) as stopped:
        bench.run(arm("one", GOOD), arm("two", GOOD))

    assert stopped.value.code == "ERR_DISK_LOW"
    assert bench.outcomes() == ["solved"]
    assert bench.report()["invalid_reasons"] == ["1 of 2 attempts were not made"]


def test_the_room_on_a_disk_is_seen_from_a_folder_that_is_gone(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    asked: list[Path] = []
    real = shutil.disk_usage

    def usage(path: Path) -> Any:
        asked.append(path)
        return real(path)

    monkeypatch.setattr(shutil, "disk_usage", usage)

    assert bounded.disk_is_low(tmp_path / "gone" / "work") is False

    assert asked == [tmp_path / "gone" / "work", tmp_path / "gone", tmp_path]


def unstarted(number: int) -> dict[str, Any]:
    return {"event": "unstarted", "attempt": number, "reason": "ERR_X: why"}


def test_the_number_of_an_attempt_that_did_not_start_is_free_again() -> None:
    state = read_state([start(1), unstarted(1), start(1, "two"), pid(1), end(1, "two")], CELLS)

    assert (state.done, state.next_number, state.open) == ({("t1", 0, "two")}, 2, None)
    assert [(item.number, item.cell, item.reason) for item in state.unstarted] == [
        (1, ("t1", 0, "one"), "ERR_X: why")
    ]


@pytest.mark.parametrize(
    "lines",
    [
        [unstarted(1)],
        [start(1), unstarted(2)],
        [start(1), end(1), unstarted(1)],
        [start(1), pid(1), unstarted(1)],
        [start(1), {"event": "unstarted", "attempt": 1}],
    ],
)
def test_an_attempt_that_ran_cannot_be_called_not_started(lines: list[dict[str, Any]]) -> None:
    # Else a bad result could be taken out of the journal by one more line.
    with pytest.raises(ArenaError) as refused:
        read_state(lines, CELLS)

    assert refused.value.code == "ERR_JOURNAL_CORRUPT"


def test_a_run_that_was_stopped_after_a_failed_start_goes_on(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, broken_arm: dict[str, bool]
) -> None:
    bench = Bench(tmp_path)
    entries = [arm("only", GOOD + "# broken")]
    bench.run(*entries)
    # The folder of the failed start may still be there when nobody could remove it.
    left = bench.out / "evidence" / "1"
    left.mkdir(parents=True, exist_ok=True)
    (left / "stdout").write_text("x", encoding="utf-8")
    broken_arm["now"] = False

    assert bench.run(*entries).valid

    assert (left / "stdout").read_text(encoding="utf-8") == ""
    assert json.loads((left / "incidents.json").read_text(encoding="utf-8"))[1:] == []
    assert [path.name for path in (bench.out / "evidence").iterdir()] == ["1"]
