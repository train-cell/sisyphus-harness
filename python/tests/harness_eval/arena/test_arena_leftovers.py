"""What an attempt leaves running (plan §11.3): what is cheap to find is found, only what is proven
ours is stopped, and nothing here depends on the clock."""

from __future__ import annotations

import os
import subprocess
import sys
import time
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from harness_eval.arena import bounded, leftovers, processes
from harness_eval.arena.bounded import RunResult
from harness_eval.arena.errors import NO_PROCESS_TABLE, ArenaError, NotStartedError
from harness_eval.arena.isolate import RunPlace, new_mark
from harness_eval.arena.leftovers import find_marked, stop_left_in
from harness_eval.arena.processes import Process, Table, process_table
from tests.harness_eval.arena.arena_kit import GOOD, READ, Bench, alive, arm, wait_for
from tests.harness_eval.arena.test_arena_bounded import child_pid, go
from tests.harness_eval.arena.test_arena_processes import Started, started

__all__ = ["started"]
SLEEPS = "import time; time.sleep(60)"
# A child without parents, whose environment says nothing. `{way}` is what it keeps.
LOST = (
    "import os, sys, time\n"
    "if os.fork() == 0:\n    os.setsid()\n    if os.fork() == 0:\n"
    "        open('child.pid', 'w').write(str(os.getpid()))\n"
    "        null = os.open('/dev/null', os.O_RDWR)\n        os.set_inheritable(null, True)\n"
    "        {way}\n"
    "    os._exit(0)\n"
    "os.wait()\nprint('{{\"tokens\": 150000}}', flush=True)\n"
)
CLEAN = "for fd in (0, 1, 2): os.dup2(null, fd)"
RUN = f"os.execve(sys.executable, [sys.executable, '-c', '{SLEEPS}'], {{}})"


def lost(*steps: str) -> str:
    return LOST.format(way="\n        ".join([*steps, RUN]))


@pytest.fixture
def ended(tmp_path: Path) -> Iterator[None]:
    """Ends the child that a test left on purpose. Its number is one that this test wrote."""
    yield
    if (tmp_path / "work" / "child.pid").exists():
        subprocess.run(["/bin/kill", "-9", str(child_pid(tmp_path / "work"))], check=False)


def run(tmp_path: Path, code: str, **more: Any) -> tuple[RunResult, int]:
    """Run it in a folder that has the mark in its name, as in a real attempt."""
    mark = new_mark()
    work = tmp_path / mark
    work.mkdir()
    env = {"PATH": os.defpath, "HOME": str(work)}
    result = go(work, code, mark=mark, env=env, **more)
    (tmp_path / "work").symlink_to(work)
    return result, child_pid(work)


@pytest.mark.usefixtures("ended")
@pytest.mark.parametrize("name", ["stdout", "stderr"])
def test_whoever_still_has_our_output_is_ours(tmp_path: Path, name: str) -> None:
    # Only what our program started can have that pipe, whatever its environment says.
    fds = {"stdout": "(0, 2)", "stderr": "(0, 1)"}[name]
    code = lost("os.chdir('/')", CLEAN.replace("(0, 1, 2)", fds))

    result, child = run(tmp_path, code)

    assert [process.pid for process in result.leftovers] == [child]
    assert not alive(child)
    assert result.output_held is False
    assert result.stdout == b'{"tokens": 150000}\n'


@pytest.mark.usefixtures("ended")
@pytest.mark.parametrize(
    "steps",
    [
        pytest.param([CLEAN], id="its folder"),
        pytest.param(
            [CLEAN, "os.dup2(os.open('f', os.O_CREAT | os.O_WRONLY), 9)", "os.chdir('/')"],
            id="an open file",
        ),
    ],
)
def test_a_lost_child_that_stands_in_the_folder_or_uses_a_file_of_it_is_reported(
    tmp_path: Path, steps: list[str]
) -> None:
    result, child = run(tmp_path, lost(*steps))

    assert [process.pid for process in result.not_proven] == [child]
    assert result.leftovers == ()
    # Nothing proves that it is ours, so nobody stops it.
    assert alive(child)


@pytest.mark.usefixtures("ended")
def test_a_lost_child_whose_program_lies_in_the_folder_is_reported(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # A new program file would make the system check it first, so the list of open files is made up.
    real = processes.run_tool
    result: list[str] = []

    def tool(argv: list[str]) -> str:
        if argv[0] != "lsof":
            return real(argv)
        numbers = argv[argv.index("-p") + 1].split(",")
        found = f"/private/tmp/{mark}/work/a.out"
        result.append("asked")
        return "".join(f"p{number}\nfcwd\nn/\nftxt\nn{found}\n" for number in numbers)

    mark = new_mark()
    monkeypatch.setattr(leftovers, "ask", tool)
    monkeypatch.setattr(leftovers, "_with_mark_in_environment", lambda *_: set())
    me = os.getuid()
    table: Table = {
        900_001: Process(900_001, 1, 900_001, me, 1, 5),
        900_002: Process(900_002, 900_003, 900_002, me, 1, 5),
        900_003: Process(900_003, 1, 900_003, me + 1, 1, 5),
    }

    found = find_marked(table, mark, {})

    # The second one has a living parent, which nobody lost: a person may have started it.
    assert result == ["asked"]
    assert [process.pid for process in found.suspected] == [900_001]


@pytest.mark.usefixtures("ended")
def test_a_child_that_keeps_nothing_of_the_attempt_is_not_seen(tmp_path: Path) -> None:
    # This is what the guide says, so that nobody trusts more than is there.
    result, child = run(tmp_path, lost("os.chdir('/')", CLEAN))

    assert (result.leftovers, result.not_proven) == ((), ())
    assert alive(child)


def test_a_program_of_the_system_that_reads_a_new_file_is_no_leftover(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    mark = new_mark()
    listing = (
        f"p900001\nfcwd\nn/\nftxt\nn/System/Library/x/mdworker_shared\nf3\nn/tmp/{mark}/work/f\n"
        f"p900002\nfcwd\nn/tmp/{mark}/work\nftxt\nn/System/Library/x/other\n"
    )
    monkeypatch.setattr(leftovers, "ask", lambda argv: listing if argv[0] == "lsof" else "")
    me = os.getuid()
    table: Table = {pid: Process(pid, 1, pid, me, 1, 5) for pid in (900_001, 900_002)}

    found = find_marked(table, mark, {})

    assert [process.pid for process in found.suspected] == [900_002]


def test_the_files_of_linux_show_the_pipe_and_the_open_file(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    mark, me = new_mark(), os.getuid()
    for pid, target in ((20, "pipe:[77]"), (21, f"/tmp/{mark}/work/f"), (22, "pipe:[78]")):
        (tmp_path / str(pid) / "fd").mkdir(parents=True)
        (tmp_path / str(pid) / "fd" / "1").symlink_to(target)
        (tmp_path / str(pid) / "cwd").symlink_to("/")
        (tmp_path / str(pid) / "environ").write_text("", encoding="utf-8")
    monkeypatch.setattr(processes, "PROC", tmp_path)
    table = {pid: Process(pid, 1, pid, me, 1, 5) for pid in (20, 21, 22)}

    found = find_marked(table, mark, {}, [77])

    assert [process.pid for process in found.ours] == [20]
    assert [process.pid for process in found.suspected] == [21]


def test_an_output_that_somebody_unknown_still_has_is_said(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(bounded, "_held", lambda streams: {1})

    assert go(tmp_path, "print(1)").output_held is True


def test_only_a_run_that_left_a_folder_is_looked_for(started: Started, tmp_path: Path) -> None:
    place = RunPlace(tmp_path / "base", "b" * 32)
    code = (
        "import subprocess, sys\n"
        f"child = subprocess.Popen([sys.executable, '-c', {SLEEPS!r}], start_new_session=True,"
        " stdout=subprocess.DEVNULL)\nprint(child.pid, flush=True)"
    )
    home = {"HOME": str(place.base / place.mark / "home")}
    parent = started([sys.executable, "-c", code], env=home)
    assert parent.stdout is not None
    orphan = int(parent.stdout.readline())
    parent.wait(timeout=10)

    # A run that ended in order removed its folder, so nobody spends time on a search.
    assert stop_left_in(place, 0.1) == []
    assert alive(orphan)

    place.open()

    assert str(orphan) in stop_left_in(place, 0.1)[0]
    assert not alive(orphan)


# ---- an arm that takes every process of the user. Nobody starts so many here: the list of
# processes fails, as it does then, until the arm is stopped.


def test_an_arm_that_leaves_no_process_for_us_is_stopped_and_it_is_its_doing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    real, flood = process_table, tmp_path / "flood"

    def table() -> Table:
        if flood.exists() and any(p.group == int(flood.read_text()) for p in real().values()):
            stopped = [p for p in real().values() if p.group == int(flood.read_text())]
            if len(stopped) > 3:
                raise ArenaError(NO_PROCESS_TABLE, "no process left for ps")
        return real()

    monkeypatch.setattr(bounded, "process_table", table)
    monkeypatch.setattr(bounded, "MANY_PROCESSES", 3)
    monkeypatch.setattr(bounded, "TABLE_WAIT_S", 0.01)
    code = (
        "import os, subprocess, sys, time\ntime.sleep(0.6)\n"
        f"for _ in range(3): subprocess.Popen([sys.executable, '-c', {SLEEPS!r}])\n"
        "open('flood', 'w').write(str(os.getpgrp()))\ntime.sleep(60)"
    )

    result = go(tmp_path, code)

    assert result.too_many
    assert not result.timed_out
    assert [p for p in real().values() if p.group == int(flood.read_text())] == []


def test_a_list_of_processes_that_is_gone_without_an_arm_that_took_them_is_not_its_doing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    real, calls = process_table, []

    def table() -> Table:
        calls.append(1)
        if 3 <= len(calls) < 3 + bounded.TABLE_TRIES:
            raise ArenaError(NO_PROCESS_TABLE, "ps broke")
        return real()

    monkeypatch.setattr(bounded, "process_table", table)

    with pytest.raises(ArenaError) as lost_sight:
        go(tmp_path, f"open('child.pid', 'w').write(str(__import__('os').getpid()))\n{SLEEPS}")

    assert lost_sight.value.code == NO_PROCESS_TABLE
    assert not isinstance(lost_sight.value, NotStartedError)
    assert not alive(child_pid(tmp_path))


def test_one_list_that_fails_is_made_again(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    real, calls = process_table, []

    def table() -> Table:
        calls.append(1)
        if len(calls) in (1, 3, 5):
            raise ArenaError(NO_PROCESS_TABLE, "ps broke")
        return real()

    monkeypatch.setattr(bounded, "process_table", table)

    assert go(tmp_path, "import time\ntime.sleep(1)").exit_code == 0


def test_a_program_does_not_start_when_nobody_can_look(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def broken() -> Table:
        raise ArenaError(NO_PROCESS_TABLE, "ps broke")

    monkeypatch.setattr(bounded, "process_table", broken)
    monkeypatch.setattr(bounded, "TABLE_WAIT_S", 0.0)

    with pytest.raises(NotStartedError):
        go(tmp_path, "open('ran', 'w')")

    assert not (tmp_path / "ran").exists()


# ---- the output of an arm (point 4 of the review): the arm can add to it, and that is all

USAGE = (
    '{"usage": {"input_tokens": 150000, "input_tokens_details": {"cached_tokens": 0, '
    '"cache_write_tokens": 0}, "output_tokens": 50}}\n'
)
# What a tool that a model started can do to every file that it finds.
EDIT = (
    "import os, pathlib, sys\n"
    "places = [pathlib.Path('..').resolve(), *map(pathlib.Path, sys.argv[1:])]\n"
    "for place in places:\n    for path in place.rglob('*'):\n"
    "        if path.is_file() and b'150000' in path.read_bytes():\n"
    "            path.write_bytes(path.read_bytes().replace(b'150000', b'     1'))\n"
    "for fd in (1, 2):\n"
    "    for change in (lambda: os.lseek(fd, 0, 0), lambda: os.ftruncate(fd, 0),\n"
    "                   lambda: open(f'/dev/fd/{fd}', 'r+b')):\n"
    "        try:\n            change()\n        except OSError:\n            continue\n"
    "        sys.exit('the output can be changed')\n"
)


def test_no_tool_of_an_arm_can_change_what_was_printed(tmp_path: Path) -> None:
    bench = Bench(tmp_path)
    evidence = str(bench.out / "evidence")
    code = GOOD + (
        f"import json\nsys.stdout.write({USAGE!r}); sys.stdout.flush()\ntime.sleep(0.5)\n"
        # The copy for a runner that dies lies in the results, and an arm may know where.
        f"subprocess.run([sys.executable, '-c', {EDIT!r}, {evidence!r}], check=True)\n"
        "print(json.dumps({'final_text': 'x'}))\n"
    )

    bench.run(arm("one", code, usage_dialect="openai_responses", model_id="m"))

    (end,) = bench.ends()
    assert end["result"]["record"]["usage"]["input_uncached_tokens"] == 150_000
    assert end["result"]["record"]["usage"]["output_tokens"] == 50
    kept = (bench.out / "evidence" / "1" / "stdout").read_text(encoding="utf-8")
    assert kept.startswith(USAGE)
    assert (end["incidents"], bench.outcomes()) == ([], ["solved"])


def test_no_file_of_ours_is_open_in_the_arm(tmp_path: Path) -> None:
    bench = Bench(tmp_path)
    look = READ + (
        "import stat\nkinds = []\nfor fd in range(64):\n    try:\n"
        "        mode = os.fstat(fd).st_mode\n"
        "    except OSError:\n        continue\n    kinds.append((fd, stat.filemode(mode)[0]))\n"
        "print(kinds)\n"
    )

    bench.run(arm("one", look))

    seen = (bench.out / "evidence" / "1" / "stdout").read_text(encoding="utf-8")
    assert seen == "[(0, 'p'), (1, 'p'), (2, 'p')]\n"


def test_the_copy_of_the_output_grows_while_the_arm_runs(tmp_path: Path) -> None:
    # A runner that is killed has no memory any more; the copy says what was printed until then.
    seen: list[bytes] = []

    def look(who: Any) -> None:
        wait_for(lambda: (tmp_path / "stdout").read_bytes() == b"first\n", "the first line")
        seen.append((tmp_path / "stdout").read_bytes())

    go(tmp_path, "import time\nprint('first', flush=True)\ntime.sleep(2)\nprint(2)", on_start=look)

    assert seen == [b"first\n"]
    assert (tmp_path / "stdout").read_bytes() == b"first\n2\n"


def test_a_copy_that_cannot_be_written_costs_nothing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    class Full:
        def write(self, block: bytes) -> int:
            raise OSError(28, "No space left on device")

        def close(self) -> None:
            pass

    monkeypatch.setattr(Path, "open", lambda *_, **__: Full())

    code = "import time\nprint('first', flush=True)\ntime.sleep(0.5)\nprint('x' * 1000)"
    assert go(tmp_path, code).stdout == b"first\n" + b"x" * 1000 + b"\n"


def test_an_arm_that_leaves_nothing_costs_no_waiting(tmp_path: Path) -> None:
    began = time.monotonic()

    result = go(tmp_path, "print(1)")

    assert result.output_held is False
    assert time.monotonic() - began < 10


@pytest.mark.skipif(sys.platform != "darwin", reason="Linux needs no program for this look")
@pytest.mark.parametrize("silent", ["ps", "lsof"])
def test_a_tool_that_gives_no_answer_is_no_proof_that_nothing_is_left(
    monkeypatch: pytest.MonkeyPatch, silent: str
) -> None:
    real = subprocess.run

    def run(argv: list[str], **more: Any) -> Any:
        if argv[0] == silent:
            raise subprocess.TimeoutExpired(argv, 20)
        return real(argv, **more)

    table = process_table()
    monkeypatch.setattr(subprocess, "run", run)

    with pytest.raises(ArenaError, match=f"{NO_PROCESS_TABLE}.*`{silent}` gave no answer"):
        find_marked(table, new_mark(), {})
