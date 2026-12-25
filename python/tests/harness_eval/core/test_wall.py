"""The wall around the code of a candidate, asked with real programs."""

from __future__ import annotations

import os
import socket
import subprocess
import tempfile
import time
from collections.abc import Iterator
from pathlib import Path

import pytest
from harness_eval.arena.cleanup import remove_tree
from harness_eval.core.errors import CoreError
from harness_eval.core.room import Stand
from harness_eval.core.wall import Tools, build
from tests.harness_eval.core.core_support import Checkout

SAY = "import sys, os, socket, subprocess, signal, pathlib\n"


@pytest.fixture(scope="module")
def checkout(tmp_path_factory: pytest.TempPathFactory) -> Checkout:
    return Checkout(tmp_path_factory.mktemp("wall") / "installation")


@pytest.fixture(scope="module")
def stand(checkout: Checkout) -> Iterator[Stand]:
    # As short as the place that the kernel gives: the socket of a kernel has no long name.
    place = Path(tempfile.mkdtemp(prefix="hc-")).resolve()
    try:
        room = checkout.room(place)
        room.stand("other")
        yield room.stand("one")
    finally:
        remove_tree(place)


def python(stand: Stand, code: str, *words: object) -> tuple[int | None, str]:
    said = stand.run([str(stand.wall.tools.python), "-c", SAY + code, *map(str, words)], 60)
    assert not said.problem
    return said.code, said.text


def test_a_program_works_in_its_own_folder(stand: Stand) -> None:
    code, text = python(
        stand,
        "pathlib.Path('new.txt').write_text('α')\n"
        "print(pathlib.Path('new.txt').read_text(), pathlib.Path('README.md').is_file())",
    )
    assert (code, text.split()) == (0, ["α", "True"])
    (stand.tree / "new.txt").unlink()


def test_it_reads_no_other_place_of_the_person_or_of_the_installation(
    stand: Stand, checkout: Checkout, tmp_path: Path
) -> None:
    secret = tmp_path / "secret"
    secret.write_text("a word")
    for place in (
        secret,
        checkout.root / "policy/ring0.toml",
        checkout.root / ".git/HEAD",
        stand.tree.parents[1] / "other/tree/README.md",
        Path.home() / ".zshrc",
    ):
        code, text = python(stand, "pathlib.Path(sys.argv[1]).read_bytes()", place)
        assert code == 1, place
        assert "PermissionError" in text or "FileNotFoundError" in text, text


def test_it_writes_nowhere_else(stand: Stand, checkout: Checkout, tmp_path: Path) -> None:
    before = checkout.kernel.stat()
    for place in (
        tmp_path / "x",
        checkout.root / "x",
        checkout.kernel,
        checkout.root / "node_modules/.pnpm/x",
        Path("/private/tmp") / f"harness-core-{os.getpid()}",
    ):
        code, _ = python(stand, "open(sys.argv[1], 'ab').write(b'x')", place)
        assert code == 1, place
    # The kernel that its tests start is a copy, so whatever they do to it stays there.
    own = stand.tree / ".cache/target/debug/harness-kernel"
    code, _ = python(stand, "open(sys.argv[1], 'ab').write(b'x')", own)
    assert code == 0
    assert own.stat().st_ino != before.st_ino
    after = checkout.kernel.stat()
    assert (after.st_size, after.st_mtime_ns) == (before.st_size, before.st_mtime_ns)


def test_python_leaves_nothing_beside_the_code_whatever_its_environment_says(stand: Stand) -> None:
    before = stand.strayed()
    code, text = python(
        stand,
        "print(subprocess.run([sys.executable, '-c',"
        ' \'import sys; sys.path.insert(0, "python"); import harness_eval.stats as it;'
        " print(sys.dont_write_bytecode, it.__name__)'],"
        " env={}, capture_output=True, text=True).stdout)",
    )
    assert (code, text.split()) == (0, ["False", "harness_eval.stats"])
    assert not list(stand.tree.glob("python/**/__pycache__"))
    assert stand.strayed() == before
    # Nobody can put such a file there for the ones after it. Elsewhere it is a name like others.
    for place, is_open in (("python/__pycache__", False), ("../__pycache__", True)):
        code, text = python(stand, "pathlib.Path(sys.argv[1]).mkdir()", place)
        assert (code == 0) is is_open, text
    (stand.tree.parent / "__pycache__").rmdir()


def test_it_has_no_network_not_even_to_this_computer(stand: Stand) -> None:
    with socket.create_server(("127.0.0.1", 0)) as listening:
        port = listening.getsockname()[1]
        code, text = python(
            stand, "socket.create_connection(('127.0.0.1', int(sys.argv[1])), 5)", port
        )
    assert code == 1
    assert "PermissionError" in text or "OSError" in text
    for ask in ("socket.create_server(('127.0.0.1', 0))", "socket.getaddrinfo('example.com', 80)"):
        code, _ = python(stand, ask)
        assert code == 1, ask


def test_its_programs_talk_through_a_socket_file_in_its_folder(stand: Stand) -> None:
    code, text = python(
        stand,
        "os.chdir(os.environ['TMPDIR'])\n"
        "s = socket.socket(socket.AF_UNIX); s.bind('s'); s.listen()\n"
        'ask = \'import socket as s; c = s.socket(s.AF_UNIX); c.connect("s"); c.send(b"hi")\'\n'
        "child = subprocess.Popen([sys.executable, '-c', ask])\n"
        "print(s.accept()[0].recv(9), child.wait())",
    )
    assert (code, text.split()) == (0, ["b'hi'", "0"])


def test_it_ends_its_own_programs_and_no_other_one(stand: Stand) -> None:
    code, text = python(
        stand,
        "child = subprocess.Popen(['/bin/sleep', '60'])\nchild.terminate(); print(child.wait())",
    )
    assert (code, text.strip()) == (0, "-15")
    with subprocess.Popen(["/bin/sleep", "60"]) as other:
        # Signal 0 only asks whether it would be allowed.
        code, _ = python(stand, "os.kill(int(sys.argv[1]), 0)", other.pid)
        other.terminate()
    assert code == 1


def test_nothing_that_it_started_is_left(stand: Stand) -> None:
    code, text = python(
        stand,
        "child = subprocess.Popen(['/bin/sleep', '300'], start_new_session=True)\nprint(child.pid)",
    )
    assert code == 0
    pid = int(text)
    end = time.monotonic() + 20
    while time.monotonic() < end:
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            return
        time.sleep(0.1)
    pytest.fail("it still runs")


def test_a_program_that_never_ends_is_stopped_and_that_is_said(stand: Stand) -> None:
    said = stand.run(["/bin/sleep", "300"], 1)
    assert said.problem == "it took longer than 1 s"
    with pytest.raises(CoreError) as caught:
        stand.run(["/bin/sleep", "300"], 0)
    assert caught.value.code == "ERR_TIME"


def test_a_wall_that_does_not_hold_is_none(checkout: Checkout, tmp_path: Path) -> None:
    """The folder of the libraries is here the one of the installation itself, so every program
    behind the wall reads the file with which the wall is tried."""
    (tmp_path / "own").mkdir()
    root = tmp_path / "installation"
    root.mkdir()
    (root / ".venv").symlink_to(checkout.root / ".venv")
    tools = Tools(root, checkout.kernel.parent, tmp_path)
    with pytest.raises(CoreError) as caught:
        build(tmp_path / "own", tools, [tmp_path / "other"])
    assert "no installation" in caught.value.message
    (root / "policy").mkdir()
    (root / "policy/ring0.toml").write_text("paths = []\n")
    assert build(tmp_path / "own", tools, [tmp_path / "other"]).folder.name == "own"
    (root / "node_modules").symlink_to(root)
    with pytest.raises(CoreError) as caught:
        build(tmp_path / "own", tools, [tmp_path / "other"])
    assert (caught.value.code, caught.value.message) == ("ERR_WALL", "the wall does not hold here")


LOST = """
import os, sys
if os.fork():
    os._exit(0)
os.setsid()
if os.fork():
    os._exit(0)
# Nobody is its parent now, and it has nothing in its environment that names us.
quiet = os.open('/dev/null', os.O_RDWR)
for stream in (0, 1, 2):
    os.dup2(quiet, stream)
os.execve(sys.argv[1], sys.argv[1:], {})
"""


def test_a_built_program_that_has_left_everything_behind_is_ended_too(
    stand: Stand, monkeypatch: pytest.MonkeyPatch
) -> None:
    kernel = stand.tree / ".cache/target/debug/harness-kernel"
    home = stand.wall.folder / "lost"
    # The run ends only when nothing of it is left, so the lost one has to be seen first.
    code, text = python(
        stand,
        f"subprocess.run([sys.executable, '-c', {LOST!r}, *sys.argv[1:]], check=True)\n"
        "import time\n"
        "end = time.monotonic() + 30\n"
        "lock = pathlib.Path(sys.argv[3]) / 'run/kernel.sock'\n"
        "while not lock.exists() and time.monotonic() < end: time.sleep(0.05)\n"
        "print(lock.exists())",
        kernel,
        "--app-home",
        home,
    )
    assert (code, text.strip()) == (0, "True")
    monkeypatch.chdir(home / "run")
    with (
        socket.socket(socket.AF_UNIX) as asked,
        pytest.raises((ConnectionRefusedError, FileNotFoundError)),
    ):
        asked.connect("kernel.sock")


def test_the_user_has_a_name_and_a_home_behind_it(stand: Stand) -> None:
    code, _ = python(stand, "import pwd; assert pwd.getpwuid(os.getuid()).pw_dir")
    assert code == 0
