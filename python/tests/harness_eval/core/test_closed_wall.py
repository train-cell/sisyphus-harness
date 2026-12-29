"""Programs that hold code of a change: what they can write, who hears what they say, and what is
left of them. Every program here is a real one behind the real wall."""

from __future__ import annotations

import json
import os
import secrets
import signal
import subprocess
import sys
import tempfile
import threading
import time
from collections.abc import Iterator
from pathlib import Path
from subprocess import PIPE, Popen
from types import FrameType

import pytest
from harness_eval.arena.cleanup import remove_tree
from harness_eval.core.errors import CoreError
from harness_eval.core.left import Marks, Member, identity_of, now
from harness_eval.core.talk import Heard, Program, Talk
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


SHARES = """
import _multiprocessing, _posixshmem, ctypes
name, key, makes = sys.argv[1], int(sys.argv[2]), sys.argv[3] == "makes"
system = ctypes.CDLL(None, use_errno=True)
def answers(number):
    if number < 0:
        raise OSError(ctypes.get_errno(), os.strerror(ctypes.get_errno()))
    return number
def memory():
    os.close(_posixshmem.shm_open(name, os.O_RDWR | (os.O_CREAT if makes else 0), 0o600))
    if not makes: _posixshmem.shm_unlink(name)
def turns():
    if makes: _multiprocessing.SemLock(1, 1, 1, name, False)
    else: _multiprocessing.SemLock._rebuild(0, 1, 1, name); _multiprocessing.sem_unlink(name)
def older(get, end, *more):
    number = answers(get(key, *more, 0o1600 if makes else 0))
    if not makes: end(number)
for what, does in {
    "memory": memory,
    "turns": turns,
    "old memory": lambda: older(system.shmget, lambda one: system.shmctl(one, 0, None), 4096),
    "old turns": lambda: older(system.semget, lambda one: system.semctl(one, 0, 0), 1),
    "old letters": lambda: older(system.msgget, lambda one: system.msgctl(one, 0, None)),
}.items():
    try: does()
    except OSError: continue
    print(what)
"""


def test_no_program_is_in_the_memory_that_all_others_share(wall: Wall) -> None:
    """No folder shows it, no program has to hold it, and it stays until the computer starts again.
    One run could count there how often it was started, or change what the person's programs say to
    each other."""
    name, key = f"/hc-{secrets.token_hex(6)}", str(secrets.randbits(30) | 1)

    def outside(what: str) -> list[str]:
        words = [sys.executable, "-c", SAY + SHARES, name, key, what]
        return subprocess.run(words, capture_output=True, text=True, check=True).stdout.splitlines()

    run(wall, python(wall, SHARES, name, key, "makes"))
    left = outside("looks")
    made = outside("makes")
    (seen,) = run(wall, python(wall, SHARES, name, key, "looks"))
    still = outside("looks")
    assert left == []
    assert made == still == ["memory", "turns", "old memory", "old turns", "old letters"]
    assert (seen.out, seen.err, seen.code) == ("", "", 0)


# Whom a program of macOS can ask to keep something for it, or can tell something. No name here is
# one that anybody else has, and what others keep there is never read.
KEEPS = """
import ctypes, json
name, beside = sys.argv[1], sys.argv[2]
system = ctypes.CDLL(None)
door, port = ctypes.c_uint.in_dll(system, "bootstrap_port"), ctypes.c_uint(0)
def sees(service): return system.bootstrap_look_up(door, service.encode(), ctypes.byref(port)) == 0
def does(*words): return subprocess.run(words, capture_output=True).returncode == 0
said = {
    "offers a service": system.bootstrap_check_in(door, name.encode(), ctypes.byref(port)) == 0,
    "sees one": [one for one in SERVICES if sees(one)],
    "keeps a setting": does("/usr/bin/defaults", "write", f"{beside}.{name}", "k", "7"),
    "says a word to all": system.notify_post(name.encode()) == 0,
    **{f"{word} {place}": does(*words, place) for place in ("code.txt", beside) for word, words in {
        "names": ("/usr/bin/xattr", "-w", name, "7"),
        "dates": ("/usr/bin/touch", "-t", "202001010000"),
        "marks": ("/usr/bin/chflags", "hidden"),
        "closes": ("/bin/chmod", "600"),
    }.items()},
}
print(json.dumps(said))
"""
SERVICES = (
    *("com.apple.pasteboard.1", "com.apple.cfprefsd.agent", "com.apple.cfprefsd.daemon"),
    *("com.apple.system.notification_center", "com.apple.distributed_notifications@Uv3"),
    *("com.apple.SecurityServer", "com.apple.logd", "com.apple.coreservices.launchservicesd"),
)


@only_on_macos
def test_no_program_leaves_anything_with_the_system_or_offers_it_a_service(
    wall: Wall, tmp_path: Path
) -> None:
    """Whoever could, would know in the next run that there was one before, or would answer a
    program of the person under the name of another."""
    name, beside = f"hc{secrets.token_hex(6)}", tmp_path / "beside.txt"
    beside.write_text("x")
    code = f"SERVICES = {SERVICES}\n{KEEPS}"
    # The same outside, so that a no in there is one of the wall.
    words = [sys.executable, "-c", SAY + code, name, str(beside)]
    done = subprocess.run(words, cwd=tmp_path, capture_output=True, text=True, check=True)
    outside = json.loads(done.stdout)
    assert [what for what, can in outside.items() if not can and "code.txt" not in what] == []
    beside = tmp_path / "other.txt"
    beside.write_text("x")
    before = beside.stat()
    (inside,) = run(wall, python(wall, code, name, beside))
    assert [what for what, can in json.loads(inside.out).items() if can] == []
    after = beside.stat()
    assert (after.st_mtime_ns, after.st_mode, after.st_flags) == (
        *(before.st_mtime_ns, before.st_mode, before.st_flags),
    )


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
# So long at most, whatever happens to this test. Its number has a file of its own: whoever is ended
# in the middle of a line leaves an empty one behind.
WRITES = (
    "echo $$ > '{place}/{name}.pid'; i=0; while [ $i -lt 1200 ]; do i=$((i+1)); "
    "echo $i > '{place}/{name}'; /bin/sleep 0.05; done"
)


def waits_for(place: Path, name: str) -> str:
    return (
        f"file = pathlib.Path({str(place / name)!r})\n"
        "while not file.is_file() or not file.read_text(): time.sleep(0.02)\n"
    )


def number_of(place: Path, name: str) -> int:
    return int((place / f"{name}.pid").read_text())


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
        pid = number_of(place, "stays")
        assert heard.problem == ""
        assert not is_there(pid)
        # One of the person, beside it.
        assert other.poll() is None
        other.terminate()
    before = (place / "stays").read_text()
    time.sleep(0.3)
    assert before == (place / "stays").read_text()


@only_on_macos
def test_also_without_its_first_program_a_run_leaves_nobody_at_work(wall: Wall) -> None:
    """A test has ended the program that ends the others. The run has no result, and what it has
    left is ended all the same, by exactly the program that the system knows as one of this run."""
    place = wall.folder / "tree/open"
    place.mkdir()
    code = BEGINS + waits_for(place, "stays") + "os.kill(os.getppid(), signal.SIGKILL)"
    stays = python(wall, code, STAYS, WRITES.format(place=place, name="stays"))
    with Popen(["/bin/sleep", "60"]) as other:
        with pytest.raises(CoreError) as caught:
            run(wall, stays, opened=(place,))
        pid = number_of(place, "stays")
        try:
            assert caught.value.code == "ERR_RUN"
            assert not is_there(pid)
            assert other.poll() is None
        finally:
            end_own(pid, place)
            other.terminate()


# It is another process every few milliseconds, so two looks never name the same one. It ends by
# itself when the test says so or after a while.
HOPS = """
import os, pathlib, sys, time
place, until, hops = pathlib.Path(sys.argv[1]), time.monotonic() + 60, 0
if os.fork():
    os._exit(0)
os.setsid()
quiet = os.open('/dev/null', os.O_RDWR)
for stream in range(3):
    os.dup2(quiet, stream)
while time.monotonic() < until and not (place / 'stop').exists():
    if os.fork():
        os._exit(0)
    hops += 1
    (place / 'stays').write_text(f'{os.getpid()} {hops}')
"""


@only_on_macos
def test_a_program_that_is_another_one_all_the_time_is_ended_too(wall: Wall) -> None:
    place = wall.folder / "tree/open"
    place.mkdir()
    code = "subprocess.run([sys.executable, '-I', '-c', *sys.argv[1:]], env={}, check=True)\n"
    try:
        run(wall, python(wall, code + waits_for(place, "stays"), HOPS, place), opened=(place,))
        before = (place / "stays").read_text()
        time.sleep(0.5)
        assert before == (place / "stays").read_text()
    finally:
        (place / "stop").touch()


@only_on_macos
def test_a_check_that_is_broken_off_leaves_nobody_at_work(wall: Wall) -> None:
    """The kernel tells the judge to end, and it ends like with Ctrl-C."""
    place = wall.folder / "tree/open"
    place.mkdir()
    code = BEGINS + waits_for(place, "stays") + "time.sleep(50)"
    stays = python(wall, code, STAYS, WRITES.format(place=place, name="stays"))

    def breaks_off() -> None:
        while not (place / "stays").is_file():
            time.sleep(0.02)
        os.kill(os.getpid(), signal.SIGINT)

    threading.Thread(target=breaks_off, daemon=True).start()
    with pytest.raises(KeyboardInterrupt):
        run(wall, stays, opened=(place,))
    pid = number_of(place, "stays")
    try:
        assert not is_there(pid)
    finally:
        end_own(pid, place)


@only_on_macos
def test_a_check_that_is_broken_off_while_it_ends_the_rest_goes_on_with_that(wall: Wall) -> None:
    """The first program is gone, so the judge itself looks who is left. In that very moment it is
    told to end, and nobody comes after it who would look again."""
    place = wall.folder / "tree/open"
    place.mkdir()
    code = BEGINS + waits_for(place, "stays") + "os.kill(os.getppid(), signal.SIGKILL)"
    stays = python(wall, code, STAYS, WRITES.format(place=place, name="stays"))
    broken_off: list[str] = []

    def breaks_off(number: int, frame: FrameType | None) -> None:
        while frame is not None:
            if frame.f_code is Marks.end.__code__:
                signal.setitimer(signal.ITIMER_REAL, 0)
                broken_off.append("while it looks")
                raise KeyboardInterrupt
            frame = frame.f_back

    before = signal.signal(signal.SIGALRM, breaks_off)
    signal.setitimer(signal.ITIMER_REAL, 0.001, 0.001)
    try:
        with pytest.raises((KeyboardInterrupt, CoreError)):
            run(wall, stays, opened=(place,))
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)
        signal.signal(signal.SIGALRM, before)
    pid = number_of(place, "stays")
    try:
        assert broken_off == ["while it looks"]
        assert not is_there(pid)
    finally:
        end_own(pid, place)


JUDGE = """
import json, sys
from pathlib import Path
from harness_eval.core.talk import Program
from harness_eval.core.wall import Tools, Wall, build
folder, checkout, programs, cache, words = json.loads(sys.argv[1])
tools, hidden = Tools(Path(checkout), Path(programs), Path(cache)), [Path(folder).parent / "other"]
wall = build(Path(folder), tools, hidden)
wall.run_all([Program(words)] * 6, Path(folder) / "tree", 60, [Path(folder) / "tree/open"])
"""


@only_on_macos
def test_no_program_goes_on_when_the_judge_was_killed(wall: Wall, tmp_path: Path) -> None:
    """Nobody waits for the run any more. The first program sees that, ends the others and starts
    no new one."""
    place = wall.folder / "tree/open"
    place.mkdir()
    script = f"echo $$ >> '{place}/begun'; exec /bin/sleep 50"
    words = ["/bin/sh", "-c", script]
    given = [wall.folder, wall.tools.checkout, wall.tools.programs, wall.tools.cache]
    question = json.dumps([*map(str, given), words])
    begun = place / "begun"
    with Popen([sys.executable, "-c", JUDGE, question], cwd=REPO_ROOT / "python") as judge:
        try:
            while judge.poll() is None and (
                not begun.is_file() or len(begun.read_text().split()) < 4
            ):
                time.sleep(0.05)
        finally:
            judge.kill()
    pids = [int(pid) for pid in begun.read_text().split()]
    until = time.monotonic() + 20
    while any(map(is_there, pids)) and time.monotonic() < until:
        time.sleep(0.05)
    assert [is_there(pid) for pid in pids] == [False] * 4
    assert begun.read_text().split() == [str(pid) for pid in pids]


@only_on_macos
def test_what_has_left_its_test_ends_too_when_the_judge_was_killed(wall: Wall) -> None:
    """The first program of the run ends only the groups of the tests, and the judge that knows the
    others is gone. A worker without a parent, a session or a limit would be idle for ever."""
    place = wall.folder / "tree/open"
    place.mkdir()
    stays = WRITES.format(place=place, name="stays")
    works = SAY + BEGINS + waits_for(place, "stays") + "time.sleep(50)"
    words = [str(wall.tools.python), "-c", works, STAYS, stays]
    given = [wall.folder, wall.tools.checkout, wall.tools.programs, wall.tools.cache]
    question = json.dumps([*map(str, given), words])
    # One such program is enough here. The kernel ends a judge that hangs with its whole group.
    command = [sys.executable, "-c", JUDGE.replace("] * 6", "]"), question]
    with (
        Popen(["/bin/sleep", "60"]) as other,
        Popen(command, cwd=REPO_ROOT / "python", start_new_session=True) as judge,
    ):
        try:
            while judge.poll() is None and not (place / "stays").is_file():
                time.sleep(0.02)
        finally:
            os.killpg(judge.pid, signal.SIGKILL)
        pid = number_of(place, "stays")
        until = time.monotonic() + 20
        while is_there(pid) and time.monotonic() < until:
            time.sleep(0.05)
        try:
            assert not is_there(pid)
            assert other.poll() is None
        finally:
            end_own(pid, place)
            other.terminate()


# Until this program is gone, and twenty seconds at most.
SEES_IT_GO = """
pid, until = int(pathlib.Path(sys.argv[1]).read_text()), time.monotonic() + 20
said = 'it is still there'
while said != 'gone' and time.monotonic() < until:
    try: os.kill(pid, 0)
    except ProcessLookupError: said = 'gone'
    time.sleep(0.05)
print(said)
"""


@only_on_macos
def test_what_a_test_has_left_ends_while_later_ones_still_work(wall: Wall) -> None:
    """A run has hundreds of files, and each of them may leave some programs behind."""
    place = wall.folder / "tree/open"
    place.mkdir()
    stays = place / "stays.pid"
    leaves = python(
        wall, BEGINS + waits_for(place, "stays"), STAYS, WRITES.format(place=place, name="stays")
    )
    # The last one gets its turn only after the first one has ended.
    beside = python(wall, waits_for(place, "stays") + "time.sleep(1.5)")
    *_, last = run(
        wall, leaves, *[beside] * 3, python(wall, SEES_IT_GO, stays), opened=(place,)
    )  # fmt: skip
    assert last.out == "gone\n"


@only_on_macos
def test_what_a_working_test_has_started_is_its_own(wall: Wall) -> None:
    """The others beside it end one after the other, and nobody takes its program away."""
    place = wall.folder / "tree/open"
    place.mkdir()
    works = (
        BEGINS
        + waits_for(place, "stays")
        + "pid = int(pathlib.Path(sys.argv[3]).read_text())\n"
        + "time.sleep(3); os.kill(pid, 0); print('still there')"
    )
    script = WRITES.format(place=place, name="stays")
    beside = [python(wall, "time.sleep(float(sys.argv[1]))", 1 + number / 4) for number in range(5)]
    first, *_ = run(
        wall, python(wall, works, STAYS, script, place / "stays.pid"), *beside, opened=(place,)
    )
    assert first.out.endswith("still there\n"), first.err


@only_on_macos
def test_a_signal_reaches_the_program_that_was_asked_or_nobody() -> None:
    """Another program can have the same number a moment later, and it has another identity."""
    with Popen(["/bin/sleep", "60"]) as child:
        try:
            now = identity_of(child.pid)
            assert now is not None
            assert not Member(child.pid, now[0] + 1, 1).end()
            time.sleep(0.2)
            assert child.poll() is None
            assert Member(child.pid, now[0], 1).end()
            assert child.wait(10) == -signal.SIGKILL
        finally:
            child.kill()


def test_a_program_that_cannot_be_ended_is_named(wall: Wall) -> None:
    """The change is refused then, and a person reads which one it is."""
    talk = Talk([], wall.folder / "tree", 1, None)
    with Popen(["/bin/sleep", "60"]) as child:
        talk.left = [Member(child.pid, 1, 1)]
        with pytest.raises(CoreError) as caught:
            talk.heard(0, "")
        talk.close()
        child.kill()
    assert caught.value.code == "ERR_LEFT"
    assert f"{child.pid} (sleep)" in caught.value.message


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
            # Whoever was there before a run is none of it, whatever the system says about files.
            assert Marks.of(wall.folder / "one", now()).left() == []
            own.canary.unlink()
            with pytest.raises(CoreError) as caught:
                own.left()
            assert caught.value.code == "ERR_LEFT"
        finally:
            for one in (mine, beside, free):
                one.terminate()
    assert other.left() == []


@only_on_macos
def test_nobody_belongs_to_a_run_once_a_file_that_tells_them_apart_is_gone(wall: Wall) -> None:
    """Whoever takes the folder of a killed judge away can come in the middle of the look. About a
    file that is not there the system says "no" to every program in a sandbox, so then one of
    another tool, which may write everywhere else, would look like one of the run. Nobody gets a
    signal here: with the mistake in it this test would end the programs of the person."""
    own = Marks.beside(wall.folder / "one")
    another = ["/usr/bin/sandbox-exec", "-p", "(version 1)(allow default)(deny network*)"]
    waits = ["/bin/sh", "-c", "echo; exec /bin/sleep 60"]
    with Popen([*another, *waits], stdout=PIPE) as stranger:
        try:
            assert stranger.stdout is not None
            assert stranger.stdout.readline() == b"\n"
            assert own._of_the_run(stranger.pid) is None
            own.canary.unlink()
            assert own._of_the_run(stranger.pid) is None
        finally:
            stranger.terminate()
