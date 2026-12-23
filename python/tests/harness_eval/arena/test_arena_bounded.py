"""Running one program (plan §11.3): a deadline, bounded output, and nothing left behind."""

from __future__ import annotations

import os
import sys
import time
from pathlib import Path
from typing import Any

import pytest
from harness_eval.arena import bounded
from harness_eval.arena.bounded import RunResult, run_bounded
from harness_eval.arena.errors import ArenaError
from harness_eval.arena.isolate import new_mark
from harness_eval.arena.processes import Identity
from harness_eval.arena.streams import Stream
from tests.harness_eval.arena.arena_kit import alive

CHILD = (
    "import signal, subprocess, sys, time, pathlib\n"
    "code = 'import signal, time\\nsignal.signal(signal.SIGTERM, signal.SIG_IGN)\\n"
    "print(1, flush=True)\\ntime.sleep(60)'\n"
    "child = subprocess.Popen([sys.executable, '-c', code], start_new_session={own},"
    " stdout=subprocess.PIPE)\n"
    "child.stdout.readline()\n"
    "pathlib.Path('child.pid').write_text(str(child.pid))\n"
)


def go(tmp_path: Path, code: str, **more: Any) -> RunResult:
    mark = new_mark()
    options: dict[str, Any] = {
        "cwd": tmp_path,
        "env": {"PATH": os.defpath, "HOME": str(tmp_path / mark)},
        "deadline_s": 20.0,
        "grace_s": 0.3,
        "output_limit": 1 << 16,
        "copy_dir": tmp_path,
        "stdin_text": None,
        "mark": mark,
    }
    return run_bounded([sys.executable, "-c", code], **(options | more))


def child_pid(tmp_path: Path) -> int:
    return int((tmp_path / "child.pid").read_text(encoding="ascii"))


def test_a_program_that_ends_by_itself_keeps_its_code_and_its_output(tmp_path: Path) -> None:
    # It stays for a moment: of a program that ends before the first look the memory is unknown.
    code = (
        "import sys, time\nprint('Καλημέρα')\nprint('λάθος', file=sys.stderr)\ntime.sleep(1)\n"
        "sys.exit(7)"
    )

    result = go(tmp_path, code)

    assert result.exit_code == 7
    assert result.stdout.decode("utf-8") == "Καλημέρα\n"
    assert result.stderr.decode("utf-8") == "λάθος\n"
    assert not (result.timed_out or result.output_exceeded or result.leftovers)
    assert result.peak_memory_bytes is not None
    assert result.peak_memory_bytes > 0
    assert 0 < result.seconds < 20


def test_the_deadline_stops_the_program_and_a_child_that_ignores_the_first_signal(
    tmp_path: Path,
) -> None:
    result = go(tmp_path, CHILD.format(own=False) + "time.sleep(60)", deadline_s=1.5)

    assert result.timed_out
    assert not alive(child_pid(tmp_path))
    assert result.seconds < 5


def test_the_grace_time_lets_a_program_end_in_order(tmp_path: Path) -> None:
    code = (
        "import signal, sys, time\n"
        "signal.signal(signal.SIGTERM, lambda *a: (print('saved', flush=True), sys.exit(0)))\n"
        "print('ready', flush=True)\ntime.sleep(60)"
    )

    result = go(tmp_path, code, deadline_s=1.5, grace_s=5.0)

    assert result.stdout == b"ready\nsaved\n"
    assert result.timed_out


@pytest.mark.parametrize("own", [False, True])
def test_a_child_that_outlives_its_parent_is_stopped_and_named(tmp_path: Path, own: bool) -> None:
    # own=True: the child has a session of its own, so no signal to the group reaches it.
    result = go(tmp_path, CHILD.format(own=own))

    assert result.exit_code == 0
    assert child_pid(tmp_path) in {process.pid for process in result.leftovers}
    assert not alive(child_pid(tmp_path))
    assert result.not_stopped == ()


def test_a_program_of_the_system_that_left_the_group_is_followed_from_its_parent(
    tmp_path: Path,
) -> None:
    # macOS does not show the environment of its own programs, so no mark can find this one.
    code = (
        "import subprocess, time\n"
        "child = subprocess.Popen(['/bin/sleep', '60'], start_new_session=True)\n"
        "open('child.pid', 'w').write(str(child.pid))\ntime.sleep(1)"
    )

    result = go(tmp_path, code)

    assert [process.pid for process in result.leftovers] == [child_pid(tmp_path)]
    assert not alive(child_pid(tmp_path))


def test_a_grandchild_that_nobody_saw_is_found_by_its_mark(tmp_path: Path) -> None:
    # Both parents end at once, faster than the runner looks. It has none of our pipes, which would
    # be a proof as well, so only the mark is left.
    code = (
        "import os, sys, time\n"
        "if os.fork() == 0:\n    os.setsid()\n    if os.fork() == 0:\n"
        "        nothing = os.open(os.devnull, os.O_RDWR)\n"
        "        for number in range(3):\n            os.dup2(nothing, number)\n"
        "        open('child.pid', 'w').write(str(os.getpid()))\n"
        "        os.execv(sys.executable, [sys.executable, '-c', 'import time; time.sleep(60)'])\n"
        "    os._exit(0)\ntime.sleep(0.3)"
    )

    result = go(tmp_path, code)

    assert child_pid(tmp_path) in {process.pid for process in result.leftovers}
    assert not alive(child_pid(tmp_path))
    assert not result.output_held


def test_a_child_that_is_just_ending_is_no_leftover(tmp_path: Path) -> None:
    code = (
        "import subprocess, sys\n"
        "subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(0.3)'])"
    )

    assert go(tmp_path, code).leftovers == ()


@pytest.mark.parametrize("stream", ["stdout", "stderr"])
def test_a_flood_is_stopped_at_the_limit_on_both_outputs(tmp_path: Path, stream: str) -> None:
    code = f"import sys\nwhile True:\n    sys.{stream}.write('x' * 4096)"

    result = go(tmp_path, code)

    assert result.output_exceeded
    assert not result.timed_out
    assert len(getattr(result, stream)) == 1 << 16
    assert (tmp_path / stream).stat().st_size == 1 << 16


@pytest.mark.parametrize("stream", ["stdout", "stderr"])
def test_too_much_output_of_a_program_that_ended_first_counts_too(
    tmp_path: Path, stream: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    # The loop never looks, as with a program that writes and ends between two looks.
    monkeypatch.setattr(bounded, "_watch", lambda proc, *a, **k: proc.wait() and None)

    result = go(tmp_path, f"import sys\nsys.{stream}.write('x' * 70000)")

    assert result.exit_code == 0
    assert result.output_exceeded
    assert len(getattr(result, stream)) == 1 << 16


def test_exactly_the_limit_is_allowed(tmp_path: Path) -> None:
    assert not go(tmp_path, "print('x' * 65535)").output_exceeded


def test_a_prompt_that_is_not_read_neither_hangs_nor_gets_lost(tmp_path: Path) -> None:
    long = "Διόρθωσε το. " * 100_000  # more than a pipe holds

    closed = go(tmp_path, "import sys, time\nsys.stdin.close()\ntime.sleep(0.5)", stdin_text=long)
    read = go(tmp_path, "import sys\nprint(len(sys.stdin.read()))", stdin_text=long)
    waits = go(tmp_path, "import time\ntime.sleep(60)", stdin_text=long, deadline_s=1.0)

    assert closed.stdin_refused
    assert not read.stdin_refused
    assert read.stdout.strip() == str(len(long)).encode()
    assert waits.timed_out


@pytest.mark.parametrize("argv", [[], [""], ["/not/there"], [sys.executable, "-c", "zero \0 byte"]])
def test_a_program_that_cannot_start_is_one_clear_error(tmp_path: Path, argv: list[str]) -> None:
    with pytest.raises(ArenaError) as refused:
        run_bounded(
            argv,
            cwd=tmp_path,
            env={},
            deadline_s=5,
            grace_s=0,
            output_limit=1 << 16,
            copy_dir=None,
            stdin_text=None,
            mark=new_mark(),
        )

    assert refused.value.code in {"ERR_ARM_COMMAND", "ERR_ARM_START"}


def test_the_identity_is_told_at_once(tmp_path: Path) -> None:
    told: list[tuple[float, Identity]] = []
    began = time.monotonic()

    go(
        tmp_path,
        "import time\ntime.sleep(2)",
        on_start=lambda who: told.append((time.monotonic() - began, who)),
    )

    ((after, who),) = told
    assert after < 1.5
    assert who.started is not None
    assert abs(who.started - time.time()) < 60
    assert who.boot


@pytest.mark.parametrize("own", [False, True])
def test_an_error_of_the_runner_leaves_no_program_behind(tmp_path: Path, own: bool) -> None:
    def interrupt(proc: Any, *args: Any, **more: Any) -> None:
        while not (tmp_path / "child.pid").exists():
            time.sleep(0.02)
        time.sleep(0.2)
        raise KeyboardInterrupt

    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(bounded, "_watch", interrupt)
        with pytest.raises(KeyboardInterrupt):
            go(tmp_path, CHILD.format(own=own) + "time.sleep(60)")

    assert not alive(child_pid(tmp_path))


def test_a_disk_that_fills_up_stops_the_program(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(bounded, "MIN_FREE_BYTES", 1 << 62)

    result = go(tmp_path, "import time\ntime.sleep(60)")

    assert result.disk_low
    assert result.seconds < 10


def test_the_room_that_comes_back_with_the_end_of_a_program_is_measured(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    free = iter([100, 700])
    monkeypatch.setattr(bounded, "free_bytes", lambda _: next(free, 700))
    monkeypatch.setattr(bounded, "disk_is_low", lambda _: True)

    result = go(tmp_path, "import time\ntime.sleep(60)")

    # Files that were removed while they were still open.
    assert (result.disk_low, result.disk_freed) == (True, 600)


def test_a_program_that_ends_has_given_no_room_back(tmp_path: Path) -> None:
    result = go(tmp_path, "print(1)")

    assert (result.disk_low, result.disk_freed) == (False, 0)


def test_no_pipe_stays_open_when_the_list_of_processes_fails_at_the_end(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    opened: list[Stream] = []
    real = Stream

    def keep(*args: Any) -> Stream:
        opened.append(real(*args))
        return opened[-1]

    def fail(*args: Any) -> None:
        raise ArenaError("ERR_PROCESS_TABLE", "no list")

    monkeypatch.setattr(bounded, "Stream", keep)
    monkeypatch.setattr(bounded, "_watch", fail)
    monkeypatch.setattr(bounded, "_stop_family", fail)

    # It runs on for a moment, so nothing but us closes the pipes.
    with pytest.raises(ArenaError, match="no list"):
        go(tmp_path, "import time\ntime.sleep(3)")

    assert len(opened) == 2
    assert all(stream.ended(0) for stream in opened)
