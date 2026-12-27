"""Which processes are ours (plan §11.3): only what is proven is stopped, the rest is reported.

Every process here is one that the test itself started.
"""

from __future__ import annotations

import calendar
import os
import resource
import shutil
import subprocess
import sys
import threading
import time
from collections.abc import Iterator
from dataclasses import replace
from pathlib import Path

import pytest
from harness_eval.arena import bare_table, leftovers, processes
from harness_eval.arena.errors import NO_PROCESS_TABLE, ArenaError
from harness_eval.arena.isolate import new_mark
from harness_eval.arena.leftovers import find_marked, stop_recorded
from harness_eval.arena.processes import (
    Identity,
    Process,
    boot_id,
    has_room,
    process_table,
    same_start,
    signal_group,
    stop,
)
from tests.harness_eval.arena.arena_kit import alive, few_processes, wait_for

SLEEP = [sys.executable, "-c", "import time; time.sleep(60)"]
DEAF = [
    sys.executable,
    "-c",
    "import signal, time\nsignal.signal(signal.SIGTERM, signal.SIG_IGN)\n"
    "print('ready', flush=True)\ntime.sleep(60)",
]


class Started:
    """Starts programs in groups of their own, and ends them after the test."""

    def __init__(self) -> None:
        self.all: list[subprocess.Popen[bytes]] = []

    def __call__(
        self, argv: list[str], *, cwd: Path | None = None, env: dict[str, str] | None = None
    ) -> subprocess.Popen[bytes]:
        proc = subprocess.Popen(
            argv,
            cwd=cwd,
            env={**(env or {}), "PATH": os.defpath},
            stdout=subprocess.PIPE,
            start_new_session=True,
        )
        self.all.append(proc)
        return proc


@pytest.fixture
def started() -> Iterator[Started]:
    box = Started()
    yield box
    for proc in box.all:
        proc.kill()
        proc.wait()


def identity(proc: subprocess.Popen[bytes]) -> Identity:
    return Identity(proc.pid, process_table()[proc.pid].started, boot_id())


def test_a_recorded_group_with_its_own_start_time_is_stopped(started: Started) -> None:
    proc = started(SLEEP)

    incidents = stop_recorded([identity(proc)], new_mark(), 0.5)

    assert proc.wait(timeout=5) == -15
    assert str(proc.pid) in incidents[0]


def test_a_program_that_ignores_the_first_signal_is_killed(started: Started) -> None:
    proc = started(DEAF)
    assert proc.stdout is not None
    proc.stdout.readline()

    stop_recorded([identity(proc)], new_mark(), 0.3)

    assert proc.wait(timeout=5) == -9


@pytest.mark.parametrize("wrong", ["start", "no start", "boot", "no boot"])
def test_a_group_that_only_has_the_recorded_number_is_left_alone(
    started: Started, wrong: str
) -> None:
    proc = started(SLEEP)
    real = identity(proc)
    assert real.started is not None
    recorded = {
        "start": replace(real, started=real.started - 3600),
        "no start": replace(real, started=None),
        "boot": replace(real, boot="another start of the system"),
        "no boot": replace(real, boot=None),
    }[wrong]

    incidents = stop_recorded([recorded], new_mark(), 0.2)

    assert proc.poll() is None
    assert len(incidents) == 1
    assert incidents[0].startswith("ERR_LEFTOVER_NOT_PROVEN")
    assert str(proc.pid) in incidents[0]


def test_an_orphan_with_the_mark_in_its_environment_is_found_and_stopped(
    started: Started, tmp_path: Path
) -> None:
    mark = new_mark()
    code = (
        "import subprocess, sys\n"
        "child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)'],"
        " start_new_session=True, stdout=subprocess.DEVNULL)\nprint(child.pid, flush=True)"
    )
    parent = started([sys.executable, "-c", code], env={"HOME": str(tmp_path / mark / "home")})
    assert parent.stdout is not None
    orphan = int(parent.stdout.readline())
    parent.wait(timeout=10)

    # No group was recorded: the runner died before it could.
    incidents = stop_recorded([], mark, 0.5)

    assert orphan not in process_table()
    assert str(orphan) in incidents[0]


def test_a_shell_that_a_person_opened_in_the_folder_is_reported_and_left_alone(
    started: Started, tmp_path: Path
) -> None:
    mark = new_mark()
    folder = tmp_path / mark
    folder.mkdir()
    proc = started(SLEEP, cwd=folder)

    incidents = stop_recorded([], mark, 0.2)

    assert proc.poll() is None
    assert incidents == [f"{leftovers.NOT_PROVEN}: {proc.pid}"]


def test_a_mark_that_is_only_an_argument_proves_nothing(started: Started, tmp_path: Path) -> None:
    # A person may look at the folder with a program of their own, also from inside it.
    mark = new_mark()
    folder = tmp_path / mark
    folder.mkdir()
    proc = started([*SLEEP, str(folder)], cwd=folder)

    found = find_marked(process_table(), mark)

    assert found.ours == ()
    assert [process.pid for process in found.suspected] == [proc.pid]


@pytest.mark.parametrize(
    ("steps", "reported"),
    [
        pytest.param('cd "$0"; exec "$1" -c "$2"', True, id="a shell that stands there"),
        pytest.param('cd "$0"; cd /; exec "$1" -c "$2"', False, id="a shell that was there"),
        pytest.param('exec "$0/tool" -c "$2"', False, id="by its place"),
        pytest.param('exec "$1" -c "$2" "HOME=$0"', False, id="a word like ours"),
    ],
)
def test_what_a_person_starts_from_the_folder_is_never_stopped(
    started: Started, tmp_path: Path, steps: str, reported: bool
) -> None:
    # A shell writes where it stands and where it was into the environment of each program, and
    # macOS writes the place of the program beside it. Nobody of ours gave them that.
    mark = new_mark()
    folder = tmp_path / mark
    folder.mkdir()
    (folder / "tool").symlink_to(sys.executable)
    ready = "import time; print('ready', flush=True); time.sleep(60)"
    proc = started(["/bin/sh", "-c", steps, str(folder), sys.executable, ready])
    assert proc.stdout is not None
    assert proc.stdout.readline() == b"ready\n"

    incidents = stop_recorded([], mark, 0.2)

    assert proc.poll() is None
    assert incidents == ([f"{leftovers.NOT_PROVEN}: {proc.pid}"] if reported else [])


@pytest.mark.parametrize("name", ["HOME", "TMPDIR", "APP_HOME", "HARNESS_CRITIC"])
def test_each_name_that_we_give_a_program_proves_that_it_is_ours(
    started: Started, tmp_path: Path, name: str
) -> None:
    mark = new_mark()
    # It is the first of all, right behind the words of the command.
    proc = started(SLEEP, env={name: str(tmp_path / mark / "x"), "Z": "ω"})

    assert [process.pid for process in find_marked(process_table(), mark).ours] == [proc.pid]


def test_the_files_of_linux_are_read_the_same_way(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # A made-up /proc: 20 has the mark in its environment and a living parent, 21 only stands in
    # the folder, 22 has nothing to do with it, and 23 cannot be read.
    mark, me = new_mark(), os.getuid()
    for pid, environment, folder in (
        (20, f"A=b\0HOME=/tmp/{mark}/home\0", "/"),
        (21, "HOME=/Users/example\0", f"/tmp/{mark}/work"),
        (22, "HOME=/Users/example\0", "/Users/example"),
    ):
        (tmp_path / str(pid)).mkdir()
        (tmp_path / str(pid) / "environ").write_text(environment, encoding="utf-8")
        (tmp_path / str(pid) / "cwd").symlink_to(folder)
    # stands in: /proc of Linux, which macOS does not have. There the other tests read the real one.
    monkeypatch.setattr(processes, "PROC", tmp_path)
    table = {pid: Process(pid, 9, pid, me, 1, 100) for pid in (9, 20, 21, 22, 23)}

    found = find_marked(table, mark)

    assert [process.pid for process in found.ours] == [20]
    assert [process.pid for process in found.suspected] == [21]


def test_a_process_older_than_the_attempt_is_never_looked_at(
    started: Started, tmp_path: Path
) -> None:
    mark = new_mark()
    folder = tmp_path / mark
    folder.mkdir()
    started(SLEEP, cwd=folder, env={"HOME": str(folder)})
    known = process_table()

    found = find_marked(process_table(), mark, known)

    assert (found.ours, found.suspected) == ((), ())


@pytest.mark.parametrize("hours", [-5, 5])
def test_a_clock_that_was_set_during_the_attempt_hides_no_process(
    started: Started, tmp_path: Path, hours: int
) -> None:
    # The start time comes from the clock. What was not in the list before is new all the same.
    mark = new_mark()
    folder = tmp_path / mark
    folder.mkdir()
    known = process_table()
    proc = started(SLEEP, cwd=folder)
    table = process_table()
    table[proc.pid] = replace(table[proc.pid], started=table[proc.pid].started + hours * 3600)

    assert [p.pid for p in find_marked(table, mark, known).suspected] == [proc.pid]
    # The same number with another start time is another process.
    assert [p.pid for p in find_marked(process_table(), mark, table).suspected] == [proc.pid]


def test_the_start_time_is_compared_again_before_a_signal(started: Started) -> None:
    proc = started(SLEEP)
    old = replace(process_table()[proc.pid], started=1)  # the number was given to another one

    assert stop([old], 0.1) == []
    assert proc.poll() is None


def test_start_times_are_the_same_within_one_second_and_unknown_is_never_the_same() -> None:
    assert same_start(100, 101)
    assert not same_start(100, 102)
    assert not same_start(None, None)
    assert not same_start(100, None)


def test_a_group_that_ended_is_gone_and_no_error(started: Started) -> None:
    proc = started([sys.executable, "-c", "pass"])
    deadline = time.monotonic() + 10
    while proc.pid in process_table() and time.monotonic() < deadline:
        time.sleep(0.05)

    # It has ended, but nobody has waited for it. macOS answers "not permitted" then.
    assert signal_group(proc.pid, 15) in (True, False)
    proc.wait()
    assert signal_group(proc.pid, 15) is False


@pytest.mark.skipif(os.getuid() == 0, reason="nothing is refused to the administrator")
def test_a_not_permitted_answer_stops_nothing_and_raises_nothing() -> None:
    # The group of the first process of the system. The number 0 is only a question.
    with pytest.raises(PermissionError):
        os.killpg(1, 0)

    assert signal_group(1, 0) is False


@pytest.mark.skipif(sys.platform != "darwin", reason="Linux shows the processes in a folder")
@pytest.mark.parametrize("answer", [b"", b"x" * 100, bytes(648)], ids=["none", "short", "empty"])
def test_an_unreadable_list_of_processes_is_an_error_and_not_an_empty_one(
    monkeypatch: pytest.MonkeyPatch, answer: bytes
) -> None:
    # stands in: a system that refuses the list, or that has another form of it than this one
    monkeypatch.setattr(bare_table, "_asked", lambda *_: answer)

    with pytest.raises(ArenaError, match="ERR_PROCESS_TABLE"):
        process_table()


@pytest.mark.skipif(sys.platform != "darwin", reason="Linux shows the processes in a folder")
def test_rows_that_grew_are_an_error_and_not_a_wrong_list(monkeypatch: pytest.MonkeyPatch) -> None:
    one, real, me = 648, bare_table._asked, os.getpid()

    def grown(*question: int) -> bytes:
        said = real(*question)
        rows = [said[at : at + one] for at in range(0, len(said), one)]
        # We are the newest one, and 81 rows of eight bytes more are 82 rows of the old size.
        rows.sort(key=lambda row: int.from_bytes(row[40:44], sys.byteorder) != me)
        return b"".join(row + bytes(8) for row in rows[:81])

    # stands in: a macOS that tells more about each process than the one we know
    monkeypatch.setattr(bare_table, "_asked", grown)

    with pytest.raises(ArenaError, match="ERR_PROCESS_TABLE"):
        process_table()


@pytest.mark.skipif(sys.platform != "darwin", reason="Linux shows the processes in a folder")
@pytest.mark.parametrize("what", ["file", "socket", "pipe", "memory", "environment"])
def test_a_system_that_answers_only_a_part_of_the_questions_is_an_error(
    monkeypatch: pytest.MonkeyPatch, what: str
) -> None:
    real, kinds = bare_table._asked, {"file": 1, "socket": 2, "pipe": 6}
    if what == "environment":
        asks = bare_table._STARTED_WITH
        rule: tuple[str, object] = "_asked", lambda *q: b"" if q[0] == asks else real(*q)
    elif what == "memory":
        rule = "_ABOUT_MEMORY", (4, 88)
    else:
        question, size = bare_table._ABOUT[kinds[what]]
        rule = "_ABOUT", {**bare_table._ABOUT, kinds[what]: (question, size - 8)}
    # stands in: a macOS that tells more about one of these than the one we know, or nothing
    monkeypatch.setattr(bare_table, *rule)

    with pytest.raises(ArenaError, match="ERR_PROCESS_TABLE"):
        process_table()


@pytest.mark.parametrize(
    "files",
    [
        {},
        {"stat": "cpu 1 2 3\nbtime x\n"},
        {"stat": "btime 100\n", "7/stat": "7 (a) S 1 7"},
        {"stat": "btime 100\n", "7/stat": ""},
    ],
    ids=["an empty folder", "no time of the start", "a short row", "an empty row"],
)
def test_a_folder_of_linux_in_another_form_is_an_error_of_the_machine(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, files: dict[str, str]
) -> None:
    for name, text in files.items():
        (tmp_path / name).parent.mkdir(exist_ok=True)
        (tmp_path / name).write_text(text, encoding="ascii")
    # stands in: /proc of a Linux that is not mounted, or that has another form than the one we know
    monkeypatch.setattr(processes, "PROC", tmp_path)

    with pytest.raises(ArenaError, match="ERR_PROCESS_TABLE"):
        process_table()


def test_a_computer_on_which_this_user_has_no_other_program_has_a_list(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    (tmp_path / "stat").write_text("btime 100\n", encoding="ascii")
    (tmp_path / str(os.getpid())).mkdir()
    text = f"{os.getpid()} (a\n) S (b) S 1 7 " + "0 " * 40
    (tmp_path / str(os.getpid()) / "stat").write_text(text, encoding="ascii")
    # stands in: /proc of a Linux that shows nobody the programs of others (`hidepid=2`)
    monkeypatch.setattr(processes, "PROC", tmp_path)

    assert [(item.pid, item.parent, item.group) for item in process_table().values()] == [
        (os.getpid(), 1, 7)
    ]


@pytest.mark.parametrize("hidden", [True, False])
def test_a_list_of_programs_that_hide_what_they_use_is_no_list(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, hidden: bool
) -> None:
    (tmp_path / "stat").write_text("btime 100\n", encoding="ascii")
    for pid in (os.getpid(), 1 << 30):
        (tmp_path / str(pid)).mkdir()
        text = f"{pid} (a) S 1 {pid} " + "0 " * 40
        (tmp_path / str(pid) / "stat").write_text(text, encoding="ascii")
    if not hidden:
        (tmp_path / str(1 << 30) / "cwd").symlink_to("/")
    # stands in: /proc of Linux that shows the programs of others and nothing about them
    monkeypatch.setattr(processes, "PROC", tmp_path)

    if hidden:
        with pytest.raises(ArenaError, match=r"ERR_PROCESS_TABLE: .* what they have open"):
            process_table()
    else:
        assert set(process_table()) == {os.getpid(), 1 << 30}


def test_the_only_other_program_may_just_be_ending(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    (tmp_path / "stat").write_text("btime 100\n", encoding="ascii")
    for pid in (os.getpid(), 1 << 30):
        (tmp_path / str(pid)).mkdir()
        text = f"{pid} (a) S 1 {pid} " + "0 " * 40
        (tmp_path / str(pid) / "stat").write_text(text, encoding="ascii")
    # stands in: /proc of Linux and a program that has closed everything and is gone in a moment
    monkeypatch.setattr(processes, "PROC", tmp_path)
    monkeypatch.setattr(processes, "POLL_S", 1.0)
    end = threading.Timer(0.1, shutil.rmtree, [tmp_path / str(1 << 30)])
    end.start()

    assert set(process_table()) == {os.getpid()}
    end.join()


def steady(process: Process | None) -> Process | None:
    """Without the memory, which changes all the time."""
    return None if process is None else replace(process, memory_kb=0)


def test_the_list_says_the_same_as_ps() -> None:
    child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"])
    ended = subprocess.Popen(["true"])
    try:
        wait_for(lambda: not alive(ended.pid), "the end of `true`")
        table = process_table()
        columns = "pid=,ppid=,pgid=,uid=,rss=,stat=,lstart="
        env = {"PATH": "/usr/bin:/bin", "LC_ALL": "C", "TZ": "UTC"}
        said = subprocess.run(["ps", "-A", "-o", columns], env=env, capture_output=True, text=True)
        again = process_table()
    finally:
        child.kill()
        child.wait()
        ended.wait()
    listed = {int(row[0]): row for line in said.stdout.splitlines() if (row := line.split())}

    # It has ended and waits for its parent, so it does not count.
    assert listed[ended.pid][5].startswith("Z")
    assert ended.pid not in table
    # Others come and go between the looks, so only what both of ours say is compared. The first
    # process belongs to another user, and some have the rights of another one than their own.
    both = [pid for pid in listed if pid in table and steady(table[pid]) == steady(again.get(pid))]
    assert {1, child.pid, os.getpid()} <= set(both)
    living = [pid for pid, row in listed.items() if not row[5].startswith("Z")]
    assert len(both) > 0.8 * len(living)
    for pid in both:
        item, row = table[pid], listed[pid]
        parent, group, user = (int(number) for number in row[1:4])
        # `ps` of macOS calls the user `nobody` -2.
        assert [item.parent, item.group, item.user] == [parent, group, user % (1 << 32)]
        moment = time.strptime(" ".join(row[6:]), "%a %b %d %H:%M:%S %Y")
        assert same_start(item.started, calendar.timegm(moment))
    own, seen = table[os.getpid()].memory_kb, int(listed[os.getpid()][4])
    assert abs(own - seen) < 0.2 * seen


def test_the_files_of_linux_give_that_list_too(tmp_path: Path) -> None:
    ticks = os.sysconf("SC_CLK_TCK")
    (tmp_path / "stat").write_text("cpu 1 2 3\nbtime 1000\n", encoding="ascii")
    (tmp_path / "self").mkdir()
    for pid, state in ((20, "S"), (21, "Z")):
        rest = " ".join(["0"] * 16)
        (tmp_path / str(pid)).mkdir()
        (tmp_path / str(pid) / "stat").write_text(
            f"{pid} (a) R (b) {state} 7 9 {rest} {5 * ticks} 0 3 0\n", encoding="ascii"
        )

    # The one that has ended and waits for its parent does not count.
    memory = 3 * os.sysconf("SC_PAGE_SIZE") // 1024
    assert list(bare_table.rows(tmp_path)) == [(20, 7, 9, os.getuid(), memory, 1005)]


def test_what_a_process_has_open_is_told_with_its_kind(short_path: Path, started: Started) -> None:
    here = short_path.resolve()
    code = (
        "import os, socket, sys, time\nfile = open('ανοιχτό', 'w')\n"
        "place = socket.socket(socket.AF_UNIX)\nplace.bind(os.path.join(os.getcwd(), 'hand'))\n"
        "os.chdir('/')\nprint('ready', flush=True)\ntime.sleep(60)"
    )
    child = started([sys.executable, "-c", code], cwd=here)
    assert child.stdout is not None
    assert child.stdout.readline() == b"ready\n"

    found = set(bare_table.open_names(processes.PROC, child.pid))

    assert ("cwd", "/") in found
    assert any(kind == "program" and Path(name).is_file() for kind, name in found)
    assert ("file", str(here / "ανοιχτό")) in found
    if sys.platform == "darwin":
        assert ("file", str(here / "hand")) in found
    # The end that it writes into is told with the number of the end that we read.
    assert ("pipe", str(os.fstat(child.stdout.fileno()).st_ino)) in found
    child.kill()
    child.wait()
    assert not set(bare_table.open_names(processes.PROC, child.pid))


@pytest.mark.skipif(os.getuid() == 0, reason="the administrator has no such limit")
def test_whoever_has_no_room_for_a_program_still_sees_who_is_there(
    started: Started, tmp_path: Path
) -> None:
    mark = new_mark()
    folder = tmp_path / mark
    folder.mkdir()
    ours = started(SLEEP, env={"HOME": str(folder)})
    stands = started(SLEEP, cwd=folder)
    assert has_room()

    # No room at all, also on a computer where the person has only a few processes.
    with few_processes(-(1 << 20)):
        assert not has_room()
        found = find_marked(process_table(), mark)
        incidents = stop_recorded([], mark, 0.5)

    assert [process.pid for process in found.ours] == [ours.pid]
    assert [process.pid for process in found.suspected] == [stands.pid]
    assert (str(ours.pid) in incidents[0], str(stands.pid) in incidents[1]) == (True, True)
    assert ours.wait(timeout=10) != 0
    assert stands.poll() is None


@pytest.mark.skipif(sys.platform != "darwin", reason="Linux needs a file for each look")
def test_whoever_can_open_no_more_files_still_sees_who_is_there(started: Started) -> None:
    mark = new_mark()
    ours = started(SLEEP, env={"HOME": f"/tmp/{mark}/home"})
    # The first look loads what it needs.
    assert ours.pid in process_table()
    limits = resource.getrlimit(resource.RLIMIT_NOFILE)
    resource.setrlimit(resource.RLIMIT_NOFILE, (0, limits[1]))
    try:
        with pytest.raises(OSError, match="Too many open files"):
            os.pipe()
        found = find_marked(process_table(), mark)
    finally:
        resource.setrlimit(resource.RLIMIT_NOFILE, limits)

    assert [process.pid for process in found.ours] == [ours.pid]


@pytest.mark.skipif(sys.platform != "darwin", reason="this is about sandbox-exec")
def test_a_list_that_a_sandbox_refuses_says_that_the_runner_has_to_start_outside() -> None:
    profile = '(version 1)(allow default)(deny sysctl-read (sysctl-name-prefix "kern.proc"))'
    behind = ["/usr/bin/sandbox-exec", "-p", profile]
    look = "from harness_eval.arena.processes import process_table\nprocess_table()"
    ours = Path(processes.__file__).parents[2]

    done = subprocess.run(
        [*behind, sys.executable, "-c", look], cwd=ours, capture_output=True, text=True, check=False
    )

    last = done.stderr.splitlines()[-1]
    assert NO_PROCESS_TABLE in last
    assert last.endswith("start the runner outside of it")
