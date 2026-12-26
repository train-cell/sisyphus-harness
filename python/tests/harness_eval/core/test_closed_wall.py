"""Programs that hold code of a change: what they can write, who hears what they say, and what is
left of them. Every program here is a real one behind the real wall."""

from __future__ import annotations

import os
import signal
import subprocess
import sys
import tempfile
import time
from collections.abc import Iterator
from pathlib import Path
from subprocess import PIPE, Popen

import pytest
from harness_eval.arena.cleanup import remove_tree
from harness_eval.core.errors import CoreError
from harness_eval.core.left import Marks
from harness_eval.core.talk import Heard, Program
from harness_eval.core.wall import Tools, Wall, build
from tests.harness_eval.core.core_support import shared_cache
from tests.harness_protocol.client_support import REPO_ROOT, kernel_binary

SAY = "import os, pathlib, signal, subprocess, sys, time\n"
only_on_macos = pytest.mark.skipif(
    sys.platform != "darwin", reason="behind bwrap everything ends with the first program"
)


@pytest.fixture
def wall() -> Iterator[Wall]:
    place = Path(tempfile.mkdtemp(prefix="hc-")).resolve()
    try:
        (place / "one/tree").mkdir(parents=True)
        (place / "one/tree/code.txt").write_text("as it was")
        tools = Tools(REPO_ROOT, kernel_binary().parent, shared_cache())
        yield build(place / "one", tools, [place / "other"])
    finally:
        remove_tree(place)


def python(wall: Wall, code: str, *words: object, reports: bool = False) -> Program:
    command = [str(wall.tools.python), "-c", SAY + code, *map(str, words)]
    return Program(command, reports=reports, limit_s=60)


def run(wall: Wall, *programs: Program, opened: tuple[Path, ...] = ()) -> list[Heard]:
    return wall.run_all(programs, wall.folder / "tree", 120, opened)


TELLS = "os.write(int(os.environ['HARNESS_TOLD']), sys.argv[1].encode())\n"


def test_each_program_is_heard_by_itself_and_in_order(wall: Wall) -> None:
    code = "time.sleep(float(sys.argv[2])); print('out', sys.argv[1])\n"
    code += "print('err', sys.argv[1], file=sys.stderr)\n" + TELLS + "sys.exit(len(sys.argv[1]))"
    asked = [
        python(wall, code, "α" * number, 0.6 - number / 10, reports=True) for number in range(1, 7)
    ]
    for number, heard in enumerate(run(wall, *asked), 1):
        word = "α" * number
        assert (heard.code, heard.told, heard.problem) == (number, word, "")
        assert (heard.out, heard.err) == (f"out {word}\n", f"err {word}\n")


def test_one_that_was_not_asked_for_a_report_has_no_pipe(wall: Wall) -> None:
    (heard,) = run(wall, python(wall, "print(os.environ.get('HARNESS_TOLD'))"))
    assert (heard.out, heard.told) == ("None\n", "")


def test_nobody_writes_the_code_but_only_a_new_folder_and_the_open_ones(wall: Wall) -> None:
    tree = wall.folder / "tree"
    (tree / "open").mkdir()
    code = "pathlib.Path(sys.argv[1]).write_text('x')\nprint('written')"
    places = [tree / "code.txt", tree / "new.txt", wall.folder / "x", tree / "open/x"]
    said = run(wall, *(python(wall, code, one) for one in places), opened=(tree / "open",))
    assert [heard.out for heard in said] == ["", "", "", "written\n"]
    assert all("Operation not permitted" in heard.err for heard in said[:3])
    assert (tree / "code.txt").read_text() == "as it was"
    # The folder for the rest is a new one each time, and it is gone afterwards.
    asks = "print(os.environ['TMPDIR'], os.listdir(os.environ['HOME']))\n"
    asks += "pathlib.Path(os.environ['HOME'], 'left').write_text('x')"
    first, second = (run(wall, python(wall, asks))[0].out for _ in range(2))
    assert first != second
    assert second.endswith("[]\n")
    assert sorted(path.name for path in wall.folder.iterdir()) == ["tree"]


def test_a_program_that_takes_too_long_or_says_too_much_is_stopped(wall: Wall) -> None:
    waits = python(wall, "print('begins', flush=True); time.sleep(60)")
    talks = python(wall, "while True: print('x' * 9999)")
    waits, talks = (
        Program(one.words, limit_s=limit_s, most=1 << 20)
        for one, limit_s in ((waits, 1), (talks, 60))
    )
    first, second, third = run(wall, waits, talks, python(wall, "print('good')"))
    assert (first.problem, first.out) == ("it took longer than 1 s", "begins\n")
    assert second.problem == "it wrote too much"
    assert (third.code, third.out, third.problem) == (0, "good\n", "")
    (none,) = run(wall, Program([str(wall.folder / "tree/nobody")]))
    assert none.problem == "it does not start: No such file or directory"


def test_one_that_says_nothing_for_long_hangs(wall: Wall) -> None:
    code = "for _ in range(int(sys.argv[1])): print('.', flush=True); time.sleep(0.4)\n"
    talks, hangs = (
        Program(python(wall, code + "time.sleep(int(sys.argv[2]))", *words).words, quiet_s=2)
        for words in (("10", "0"), ("2", "60"))
    )
    first, second = run(wall, talks, hangs)
    assert (first.problem, first.out) == ("", ".\n" * 10)
    assert (second.problem, second.out) == ("it said nothing for 2 s", ".\n" * 2)


def test_a_pipe_that_somebody_else_still_holds_gives_no_report(wall: Wall) -> None:
    """A second program could write into it after the end of the first."""
    code = (
        "pipe = int(os.environ['HARNESS_TOLD'])\n"
        "subprocess.Popen(['/bin/sleep', '60'], pass_fds=[pipe], start_new_session=True)\n"
    )
    (heard,) = run(wall, python(wall, code + TELLS, "good", reports=True))
    assert heard.problem == "somebody else holds the pipe of its report"


def test_whoever_ends_the_first_program_ends_the_run_without_a_result(wall: Wall) -> None:
    ends = python(wall, "os.kill(os.getppid(), signal.SIGKILL)")
    with pytest.raises(CoreError) as caught:
        run(wall, python(wall, TELLS, "good", reports=True), ends)
    assert caught.value.code == "ERR_RUN"
    assert "ended by another one" in caught.value.message


# It has another parent, another group, another session, no environment and no open file of ours.
# What it is started from lies outside of the folder of the check.
STAYS = """
import os, sys
if os.fork():
    os._exit(0)
os.setsid()
if os.fork():
    os._exit(0)
quiet = os.open('/dev/null', os.O_RDWR)
for stream in range(3):
    os.dup2(quiet, stream)
os.closerange(3, 99)
os.execve('/bin/sh', ['sh', '-c', sys.argv[1]], {})
"""
BEGINS = "subprocess.run([sys.executable, '-I', '-c', sys.argv[1], sys.argv[2]], check=True)\n"
# So long at most, whatever happens to this test.
WRITES = (
    "i=0; while [ $i -lt 1200 ]; do i=$((i+1)); "
    "echo $$ $i > '{place}/{name}'; /bin/sleep 0.05; done"
)


def waits_for(place: Path, name: str) -> str:
    return (
        f"file = pathlib.Path({str(place / name)!r})\n"
        "while not file.is_file() or not file.read_text(): time.sleep(0.02)\n"
        "print(file.read_text().split()[0])\n"
    )


def is_there(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    return True


def end_own(pid: int, place: Path) -> None:
    """Only when its command still names the folder of this test."""
    words = ["/bin/ps", "-o", "command=", "-p", str(pid)]
    done = subprocess.run(words, capture_output=True, text=True, check=False)
    if str(place) in done.stdout:
        os.kill(pid, signal.SIGKILL)


@only_on_macos
def test_a_program_that_has_left_everything_behind_is_ended_with_the_run(wall: Wall) -> None:
    """It holds nothing of the folder and nothing in it says that it is ours. The sandbox does."""
    place = wall.folder / "tree/open"
    place.mkdir()
    stays = WRITES.format(place=place, name="stays")
    with Popen(["/bin/sleep", "60"]) as other:
        (heard,) = run(
            wall, python(wall, BEGINS + waits_for(place, "stays"), STAYS, stays), opened=(place,)
        )
        pid = int(heard.out)
        assert heard.problem == ""
        assert not is_there(pid)
        # One of the person, beside it.
        assert other.poll() is None
        other.terminate()
    before = (place / "stays").read_text()
    time.sleep(0.3)
    assert before == (place / "stays").read_text()


@only_on_macos
def test_what_nobody_may_end_is_named_and_not_signalled(wall: Wall) -> None:
    """The first program of the run is gone, and only that one can prove whom a signal reaches."""
    place = wall.folder / "tree/open"
    place.mkdir()
    code = BEGINS + waits_for(place, "stays") + "os.kill(os.getppid(), signal.SIGKILL)"
    stays = python(wall, code, STAYS, WRITES.format(place=place, name="stays"))
    with pytest.raises(CoreError) as caught:
        run(wall, stays, opened=(place,))
    pid = int((place / "stays").read_text().split()[0])
    try:
        assert caught.value.code == "ERR_LEFT"
        assert f"{pid} (sh)" in caught.value.message
        assert is_there(pid)
    finally:
        end_own(pid, place)


@only_on_macos
def test_a_run_knows_only_its_own_programs(wall: Wall) -> None:
    """One behind the wall of another run, and a free one, are none of this run."""
    own, other = (Marks.beside(wall.folder / name) for name in ("one", "two"))
    for name in ("one", "two"):
        (wall.folder / name).mkdir()
    tree, waits = wall.folder / "tree", ["/bin/sh", "-c", "echo; exec /bin/sleep 60"]
    with (
        Popen([*wall.before(wall.folder / "one", tree, (), own), *waits], stdout=PIPE) as mine,
        Popen([*wall.before(wall.folder / "two", tree, (), other), *waits], stdout=PIPE) as beside,
        Popen(waits, stdout=PIPE) as free,
    ):
        try:
            for one in (mine, beside, free):
                assert one.stdout is not None
                # From its first word on the wall stands around it.
                assert one.stdout.readline() == b"\n"
            assert [one.pid for one in own.left()] == [mine.pid]
            assert [one.pid for one in other.left()] == [beside.pid]
            assert own.left(apart=mine.pid) == []
            own.canary.unlink()
            with pytest.raises(CoreError) as caught:
                own.left()
            assert caught.value.code == "ERR_LEFT"
        finally:
            for one in (mine, beside, free):
                one.terminate()
    assert other.left() == []
