"""An attempt that never started because of us is no result of its arm (D16): it has no record, the
report is not valid, and the cell runs again. One arm that cannot be started ends no run."""

from __future__ import annotations

import errno
import json
import os
import shutil
import subprocess
import sys
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from harness_eval.arena import attempt, bounded
from harness_eval.arena import grade as grade_module
from harness_eval.arena.adapters import ADAPTERS, GenericAdapter
from harness_eval.arena.adapters.base import PROMPT_SLOT
from harness_eval.arena.draft import LOST
from harness_eval.arena.errors import ArenaError
from harness_eval.arena.resume import read_state
from harness_eval.arena.runner import RUNS, RunStoppedError
from harness_eval.arena.surroundings import Surroundings
from tests.harness_eval.arena.arena_kit import (
    CRASH,
    GOOD,
    LAZY,
    Bench,
    Disk,
    Tools,
    arm,
    stand_in_program,
)
from tests.harness_eval.arena.test_arena_resume import CELLS, end, pid, start

Broken = Callable[..., Any]
# Its first call fails, and the later ones reach the real program.
FAILS_ONCE = 'if [ ! -e "$0.failed" ]; then : > "$0.failed"; exit 1; fi\nexec "$real" "$@"'


def fails(times: int, real: Broken, error: Exception, when: Broken = lambda *_, **__: True) -> Any:
    """A function of the system whose first calls fail."""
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


def is_the_folder_of_an_attempt(path: Any, *_: Any) -> bool:
    return Path(path).name.startswith("attempt-")


# What fails, the function of the system that says so, and when.
SHORTAGES: dict[str, tuple[Any, str, Exception, Broken]] = {
    "the folder of the attempt": (
        os, "mkdir", OSError(errno.EPERM, "not permitted"), is_the_folder_of_an_attempt,
    ),
    "no process left": (
        subprocess, "Popen", BlockingIOError(errno.EAGAIN, "no process"), is_the_arm,
    ),
    "no file left": (
        subprocess, "Popen", OSError(errno.EMFILE, "too many open files"), is_the_arm,
    ),
    "no memory left": (subprocess, "Popen", MemoryError(), is_the_arm),
}  # fmt: skip


def failed_once(bench: Bench, reason: str, env: dict[str, str] | None = None) -> None:
    """A run in which the first start fails because of us."""
    summary = bench.run(arm("one", GOOD), arm("two", GOOD), env=env)

    assert bench.outcomes() == ["solved", "solved"]
    assert events(bench)[:3] == ["start", "unstarted", "start"]
    # The number was never used, so the evidence has no gap.
    assert [line["attempt"] for line in bench.lines("start")] == [1, 1, 2]
    assert (summary.valid, summary.attempts_run, summary.attempts_total) == (True, 2, 2)
    # It is not hidden either.
    assert any(text.startswith("ERR_NOT_STARTED: 1 times") for text in summary.warnings)
    (told,) = bench.report()["not_started"]
    assert (told["task"], told["repetition"]) == ("sum-one", 0)
    assert reason in told["reason"]


@pytest.mark.parametrize("name", SHORTAGES)
def test_a_start_that_fails_once_because_of_us_is_made_again_and_is_no_attempt(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, name: str
) -> None:
    owner, function, error, is_it = SHORTAGES[name]
    bench = Bench(tmp_path)

    def when(*args: Any, **more: Any) -> bool:
        """Not while the runner looks whether its judge works."""
        return is_it(*args, **more) and len(bench.lines("start")) == 1

    # stands in: a system that has nothing left at exactly this moment, which no test can order
    monkeypatch.setattr(owner, function, fails(1, getattr(owner, function), error, when))

    failed_once(bench, str(error) or type(error).__name__)


def test_a_copy_of_the_task_that_fails_once_is_made_again(tmp_path: Path) -> None:
    bench = Bench(tmp_path)
    stand_in_program(bench.programs, "git", FAILS_ONCE)

    failed_once(bench, "ERR_WORKSPACE_GIT: git init failed", bench.env)


@pytest.mark.parametrize(
    ("owner", "function"), [(attempt, "build_env"), (Surroundings, "look")], ids=["env", "look"]
)
def test_a_fault_of_ours_before_the_start_is_no_attempt_either(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, owner: Any, function: str
) -> None:
    error = RuntimeError("a fault of ours")
    # stands in: a fault in our own code, which is not there when somebody asks for it
    monkeypatch.setattr(owner, function, fails(1, getattr(owner, function), error))

    failed_once(Bench(tmp_path), "RuntimeError: a fault of ours")


# stands in: an adapter of ours with a fault, because no real one has one
class Breaks(GenericAdapter):
    """It breaks while `now` is true."""

    now = True

    def __init__(self) -> None:
        super().__init__([sys.executable, "-c", GOOD], "prompt")

    def command(self, prompt: str) -> list[str]:
        # The runner asks for the bare command before the run.
        if prompt != PROMPT_SLOT and self.now:
            raise ZeroDivisionError("a fault of ours")
        return super().command(prompt)


@pytest.fixture
def broken_arm(monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    monkeypatch.setattr(Breaks, "now", True)
    # stands in: that adapter in the list of adapters, because no real one has the fault
    monkeypatch.setitem(ADAPTERS, "breaks", Breaks)
    return {"name": "ours", "version": "1.0.0", "adapter": "breaks", "model_id": "model-large"}


def test_an_arm_that_we_cannot_start_has_no_verdict_and_the_others_go_on(
    tmp_path: Path, broken_arm: dict[str, Any]
) -> None:
    # More empty cells than would end a run in which nothing else works.
    bench = Bench(tmp_path, "sum-one", "sum-two", "sum-three", "sum-four")
    entries = [broken_arm, arm("good", GOOD)]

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
    Breaks.now = False
    again = bench.run(*entries)

    assert (again.attempts_run, again.attempts_total, again.valid) == (4, 8, True)
    assert set(bench.outcomes()) == {"solved"}


def test_a_run_in_which_nothing_starts_any_more_stops_and_can_go_on(
    tmp_path: Path, broken_arm: dict[str, Any]
) -> None:
    bench = Bench(tmp_path, "sum-one", "sum-two", "sum-three", "sum-four")

    with pytest.raises(RunStoppedError) as stopped:
        bench.run(broken_arm)

    assert stopped.value.code == "ERR_NOTHING_RUNS"
    assert "a fault of ours" in str(stopped.value)
    assert events(bench) == ["start", "unstarted"] * 6
    # The reader of the folder finds the reason too.
    assert bench.report()["valid"] is False
    assert (bench.out / RUNS).exists()
    assert list(bench.tmp.iterdir()) == []

    Breaks.now = False
    assert bench.run(broken_arm).valid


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
    tmp_path: Path,
) -> None:
    bench = Bench(tmp_path)
    # The last thing that git is asked is the name of the commit. Then the folder goes, once.
    stand_in_program(
        bench.programs,
        "git",
        '"$real" "$@" || exit 1\ncase "$*" in *rev-parse*) if [ ! -e "$0.failed" ]; then\n'
        ': > "$0.failed"; /bin/rm -rf "$2"; fi;; esac',
    )

    assert bench.run(arm("only", GOOD), env=bench.env).valid

    assert (bench.outcomes(), events(bench)[1]) == (["solved"], "unstarted")


def lost_once(bench: Bench, code: str) -> None:
    """A run in which the machine gives up after the first start."""
    summary = bench.run(arm("only", code))

    # What ran is in the journal and in the counts, but the cell gets a result of the arm.
    assert bench.outcomes() == ["crashed", "solved"]
    first, second = bench.ends()
    assert first["incidents"][0] == LOST
    assert (first["result"]["interrupted"], second["result"]["interrupted"]) == (True, False)
    assert summary.valid


NO_ROOM = OSError(errno.ENOSPC, "No space left on device")


def copy_fails_for_the_work(
    patch: pytest.MonkeyPatch, bench: Bench, error: Exception, times: int = 1
) -> None:
    def of_the_arm(source: Any, *_: Any, **__: Any) -> bool:
        """The start state is copied first, and that works."""
        return bench.suite_dir not in Path(source).parents

    # stands in: a disk that is full in the moment in which the work of the arm is kept
    patch.setattr(shutil, "copyfile", fails(times, shutil.copyfile, error, of_the_arm))


def test_a_machine_that_gives_up_after_the_start_costs_the_attempt_and_not_the_arm(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    bench = Bench(tmp_path)
    copy_fails_for_the_work(monkeypatch, bench, NO_ROOM)

    lost_once(bench, GOOD)


def test_no_memory_for_the_evidence_costs_the_attempt_and_not_the_arm(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def of_the_arm(path: Path, *_: Any) -> bool:
        return path.name == "stdout"

    write = fails(1, Path.write_bytes, MemoryError(), of_the_arm)
    # A plain function, so that it is a method of each path as the real one is.
    # stands in: a system that has no memory left at exactly this moment, which no test can order
    monkeypatch.setattr(Path, "write_bytes", lambda path, data: write(path, data))

    lost_once(Bench(tmp_path), GOOD)


def test_a_list_of_processes_that_is_lost_after_the_start_costs_the_attempt_and_not_the_arm(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    pid = tmp_path / "pid"
    test = f'[ -s "{pid}" ] && kill -0 "$(/bin/cat "{pid}")" 2>/dev/null'
    Tools(monkeypatch, tmp_path / "tools").broken_while("ps", test)
    waits = (
        f"if not os.path.exists({str(pid)!r}):\n"
        f"    open({str(pid)!r}, 'w').write(str(os.getpid()))\n    time.sleep(60)\n"
    )

    lost_once(Bench(tmp_path), GOOD + waits)


def test_what_the_arm_did_itself_counts_first(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    bench = Bench(tmp_path)
    copy_fails_for_the_work(monkeypatch, bench, NO_ROOM)

    bench.run(arm("only", CRASH))

    (only,) = bench.ends()
    assert (only["result"]["interrupted"], bench.outcomes()) == (False, ["crashed"])
    assert "ERR_EXIT: exit code 3" in only["incidents"]
    assert LOST not in only["incidents"]


def fills_once(patch: pytest.MonkeyPatch, bench: Bench) -> str:
    """Code of an arm that writes six MiB at its first start. Then the system says that the disk is
    full, until this attempt has ended."""
    done = bench.root / "done"
    Disk(patch, lambda _: 100 << 20 if done.exists() and not bench.ends() else 1 << 40)
    return (
        f"if not os.path.exists({str(done)!r}):\n"
        "    open('fill', 'wb').write(os.urandom(6 << 20))\n"
        f"    open({str(done)!r}, 'w').close()\n    time.sleep(60)\n"
    )


def test_an_agent_that_we_stopped_before_it_could_answer_is_not_to_blame(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Others filled the disk. What the agent prints at its end is missing, because we stopped it.
    bench = Bench(tmp_path)
    said = json.dumps({"type": "turn.completed", "usage": {}})
    code = GOOD + fills_once(monkeypatch, bench) + f"print({said!r})\n"

    assert bench.run(bench.agent("codex", code), env=bench.env, live=("one",)).valid

    assert bench.outcomes() == ["crashed", "solved"]
    first = bench.ends()[0]
    assert (first["incidents"][0], first["result"]["interrupted"]) == (LOST, True)
    assert "ERR_OUTPUT_UNREADABLE" in bench.incidents()


@pytest.mark.parametrize("limit", [4 << 20, 64 << 20])
def test_a_disk_that_the_arm_filled_is_its_doing_and_another_full_disk_is_not(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, limit: int
) -> None:
    bench = Bench(tmp_path)
    monkeypatch.setattr(grade_module, "JUDGED_LIMIT_BYTES", limit)

    assert bench.run(arm("only", GOOD + fills_once(monkeypatch, bench))).valid

    is_ours = limit > 6 << 20
    assert "ERR_DISK_LOW" in bench.incidents()
    assert (LOST in bench.incidents()) is is_ours
    assert bench.outcomes() == (["crashed", "solved"] if is_ours else ["crashed"])


def test_a_fault_of_ours_that_is_no_shortage_stays_with_the_attempt(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Nobody can say whether the output of the arm led us into it, so it is not repeated for ever.
    bench = Bench(tmp_path)
    copy_fails_for_the_work(monkeypatch, bench, RuntimeError("odd"), times=9)

    bench.run(arm("only", GOOD))

    assert bench.outcomes() == ["crashed"]
    assert "ERR_ATTEMPT: RuntimeError: odd" in bench.incidents()


def test_a_full_disk_stops_the_run_and_the_report_says_so(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    bench = Bench(tmp_path)
    Disk(monkeypatch, lambda _: 100 << 20 if bench.ends() else 1 << 40)

    with pytest.raises(RunStoppedError) as stopped:
        bench.run(arm("one", GOOD), arm("two", GOOD))

    assert stopped.value.code == "ERR_DISK_LOW"
    assert bench.outcomes() == ["solved"]
    assert bench.report()["invalid_reasons"] == ["1 of 2 attempts were not made"]


def test_the_room_on_a_disk_is_seen_from_a_folder_that_is_gone(tmp_path: Path) -> None:
    assert bounded.disk_is_low(tmp_path / "gone" / "work") is False

    seen = bounded.free_bytes(tmp_path / "gone" / "work")
    assert seen is not None
    # Others write to this disk too, between the two looks.
    assert abs(seen - shutil.disk_usage(tmp_path).free) < 4 << 30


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
    tmp_path: Path, broken_arm: dict[str, Any]
) -> None:
    bench = Bench(tmp_path)
    bench.run(broken_arm)
    # The folder of the failed start may still be there when nobody could remove it.
    left = bench.out / "evidence" / "1"
    left.mkdir(parents=True, exist_ok=True)
    (left / "stdout").write_text("x", encoding="utf-8")
    Breaks.now = False

    assert bench.run(broken_arm).valid

    assert (left / "stdout").read_text(encoding="utf-8") == ""
    assert json.loads((left / "incidents.json").read_text(encoding="utf-8"))[1:] == []
    assert [path.name for path in (bench.out / "evidence").iterdir()] == ["1"]
