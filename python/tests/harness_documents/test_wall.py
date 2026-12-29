"""The program that reads a document cannot do more than read it."""

from __future__ import annotations

import json
import shutil
import socket
import subprocess
import sys
import tempfile
from collections.abc import Callable
from pathlib import Path

import pypdf
import pytest
from harness_documents import wall
from harness_documents.errors import DocumentFailure
from tests.harness_documents.office import asked, docx, paragraph, run

# What a program would do that somebody has taken over with a document, and whether it worked.
TRIES = """
import ctypes, json, os, socket, subprocess, sys
home, free, out, port, listens, other = sys.argv[1:7]
system = ctypes.CDLL(None, use_errno=True)
def table(most, *names):
    size, room = ctypes.c_size_t(most), ctypes.create_string_buffer(most)
    asked = (ctypes.c_int * len(names))(*names)
    if system.sysctl(asked, len(names), room, ctypes.byref(size), None, 0):
        raise OSError("sysctl")
def words_of_another():
    if sys.platform != "darwin":
        return open(f"/proc/{other}/environ").read()
    # With the room of the other table, a Mac says no to everybody.
    table(1 << 20, 1, 49, int(other))
def all_programs():
    if sys.platform != "darwin":
        return os.stat(f"/proc/{other}")
    table(1 << 22, 1, 14, 0)
def service():
    # The list of the users of this computer: a service that every program reaches.
    port = ctypes.c_uint32()
    here = ctypes.c_uint32.in_dll(system, "bootstrap_port")
    users = b"com.apple.system.opendirectoryd.libinfo"
    if system.bootstrap_look_up(here, users, ctypes.byref(port)):
        raise OSError("mach")
def calls(kind, place):
    with socket.socket(kind) as one:
        one.settimeout(5)
        one.connect(place)
def becomes_another():
    # The first of the two programs ends as the second one, without a new process.
    os.execv("/bin/sh", ["sh", "-c", "echo another"])
tries = {
    "reads the home": lambda: open(home).read(),
    "sees what is in the home": lambda: os.stat(home),
    "reads beside the home": lambda: open(free).read(),
    "writes": lambda: open(out, "w").write("x"),
    "writes in the home": lambda: open(home, "a").write("x"),
    "starts a program": lambda: subprocess.run(["/bin/sh", "-c", ":"], check=True),
    "divides itself": lambda: os.fork() or os._exit(0),
    "calls the network": lambda: calls(socket.AF_INET, ("127.0.0.1", int(port))),
    "calls a program of the person": lambda: calls(socket.AF_UNIX, listens),
    "signals to another program": lambda: os.kill(int(other), 0),
    "reads the variables of another program": words_of_another,
    "sees which programs run": all_programs,
}
if sys.platform == "darwin":
    tries["reaches a service of the system"] = service
worked = []
for name, what in tries.items():
    try:
        what()
        worked.append(name)
    except (OSError, subprocess.SubprocessError):
        pass
print(json.dumps([worked, list(tries)]), flush=True)
becomes_another()
"""


def tried(before: tuple[str, ...], folder: Path) -> tuple[list[str], list[str], str]:
    """What worked, what was tried, and what the program said that it became at the end."""
    home, free = folder / 'a "home" (1)', folder / "free"
    home.mkdir(parents=True)
    free.mkdir()
    (home / "secret").write_text("s", encoding="utf-8")
    (free / "plain").write_text("p", encoding="utf-8")
    env = {"LANG": "en_US.UTF-8"}
    python = (sys.executable, "-I", "-B", "-c")
    with (
        # A system has little room for the name of such a place, so this one is short.
        tempfile.TemporaryDirectory(dir="/tmp") as short,
        socket.create_server(("127.0.0.1", 0)) as server,
        socket.socket(socket.AF_UNIX) as near,
        subprocess.Popen(["/bin/sleep", "60"]) as other,
    ):
        listens = str(Path(short).resolve() / "s")
        near.bind(listens)
        near.listen()
        places = [str(home / "secret"), str(free / "plain"), str(free / "out")]
        words = [*places, str(server.getsockname()[1]), listens, str(other.pid)]
        done = subprocess.run(
            [*before, *python, TRIES, *words],
            env=env, capture_output=True, text=True, timeout=60, check=False,
        )  # fmt: skip
        other.kill()
    assert done.stdout, done.stderr
    first, _, rest = done.stdout.partition("\n")
    worked, all_of_them = json.loads(first)
    return worked, all_of_them, rest.strip()


def test_nothing_of_the_computer_is_within_its_reach(tmp_path: Path) -> None:
    folder = tmp_path.resolve()
    worked, tries, became = tried(wall.wall(folder / "behind" / 'a "home" (1)'), folder / "behind")
    assert worked == []
    assert became == ""
    assert (folder / "behind" / 'a "home" (1)' / "secret").read_text(encoding="utf-8") == "s"
    assert not (folder / "behind" / "free" / "out").exists()
    # The same program does all of it where no wall stands, so it is the wall that stops it.
    worked, _, became = tried((), folder / "before")
    assert worked == tries
    assert became == "another"


def test_the_whole_program_works_behind_it() -> None:
    answer = asked(docx(paragraph(run("Γεια σου κόσμε"))))
    assert answer == {"ok": True, "text": "Γεια σου κόσμε\n", "notes": []}


def _linked(tmp_path: Path) -> tuple[Path, Path]:
    """An environment whose Python is a link to a link, each in a folder of its own, as the
    installed program has one: its Python is `/opt/homebrew/bin/python3.12`, and that is a link."""
    folder = tmp_path.resolve() / 'με "κενό"'
    (folder / "εργαλεία").mkdir(parents=True)
    real = Path(sys.executable).resolve()
    (folder / "τα εργαλεία").symlink_to("εργαλεία")
    (folder / "εργαλεία" / "python3.12").symlink_to(real)
    (folder / "εργαλεία" / "secret").write_text("s", encoding="utf-8")
    packages = folder / "env" / "lib" / "python3.12" / "site-packages"
    packages.mkdir(parents=True)
    (packages / "own.pth").write_text(f"{Path(wall.__file__).parents[1]}\n", encoding="utf-8")
    # The one library of others that it needs. The wall opens only what lies in its own environment.
    shutil.copytree(Path(pypdf.__file__).parent, packages / "pypdf")
    (folder / "env" / "pyvenv.cfg").write_text(f"home = {real.parent}\n", encoding="utf-8")
    (folder / "env" / "bin").mkdir()
    python = folder / "env" / "bin" / "python"
    python.symlink_to("../../τα εργαλεία/python3.12")
    return python, folder / "εργαλεία"


def test_it_works_by_whatever_links_its_python_is_reached(tmp_path: Path) -> None:
    python, _ = _linked(tmp_path)
    done = subprocess.run(
        [python, "-I", "-B", "-m", "harness_documents"],
        input=docx(paragraph(run("Γεια σου κόσμε"))),
        env={}, cwd="/", capture_output=True, timeout=60, check=False,
    )  # fmt: skip
    assert done.stdout, done.stderr
    assert json.loads(done.stdout) == {"ok": True, "text": "Γεια σου κόσμε\n", "notes": []}


@pytest.mark.skipif(sys.platform != "darwin", reason="the wall of a Mac")
def test_beside_such_a_link_all_stays_closed(tmp_path: Path) -> None:
    python, tools = _linked(tmp_path)
    links = wall.links_to(python)
    assert links == (python, tools.with_name("τα εργαλεία"), tools / "python3.12")
    looks = """
import os, sys
for ask in (os.listdir, lambda at: open(at + "/secret").read(), lambda at: os.stat(at + "/secret")):
    try:
        print(ask(sys.argv[1]))
    except PermissionError:
        print("closed")
"""
    behind = wall.of_a_mac(wall.SANDBOX_EXEC, wall.own_places(), links)
    for before, said in ((behind, ["closed"] * 3), ((), None)):
        done = subprocess.run(
            [*before, sys.executable, "-I", "-B", "-c", looks, str(tools)],
            capture_output=True, text=True, timeout=60, check=False,
        )  # fmt: skip
        assert done.returncode == 0, done.stderr
        assert (done.stdout.splitlines() == said) if said else "closed" not in done.stdout


def test_a_link_from_the_top_of_the_disk_can_lead_to_another_one(tmp_path: Path) -> None:
    """The way of an installed harness: a whole path to a link of Homebrew, which is a short one."""
    top = tmp_path.resolve()
    (top / "bin").mkdir()
    (top / "Cellar").mkdir()
    (top / "Cellar" / "python").touch()
    (top / "bin" / "python3.12").symlink_to("../Cellar/python")
    (top / "env").mkdir()
    python = top / "env" / "python"
    python.symlink_to(top / "bin" / "python3.12")
    assert wall.links_to(python) == (python, top / "bin" / "python3.12")


def test_links_that_go_in_a_circle_end(tmp_path: Path) -> None:
    (tmp_path / "a").symlink_to("b")
    (tmp_path / "b").symlink_to("a")
    assert len(wall.links_to(tmp_path / "a")) == wall.MOST_LINKS


def test_the_system_keeps_it_to_its_limits() -> None:
    """Also when nobody waits for its answer any more, and on a system whose wall lets it divide."""
    program = """
import json, os, resource
from harness_documents.__main__ import keep_to_limits
keep_to_limits()
try:
    os.fork()
except OSError as problem:
    kinds = (resource.RLIMIT_CPU, resource.RLIMIT_NPROC, resource.RLIMIT_CORE)
    print(json.dumps([*(resource.getrlimit(kind) for kind in kinds), type(problem).__name__]))
"""
    done = subprocess.run(
        [sys.executable, "-I", "-B", "-c", program], capture_output=True, timeout=60, check=False
    )
    assert json.loads(done.stdout) == [[90, 90], [0, 0], [0, 0], "BlockingIOError"]


def test_without_a_wall_no_document_is_opened() -> None:
    without: list[Callable[[], object]] = [
        lambda: wall.of_a_mac(Path("/nowhere/sandbox-exec"), ()),
        lambda: wall.of_linux(None, ()),
        # A Python that somebody has put into the home itself would open all of it.
        lambda: wall.wall(Path(sys.prefix).resolve()),
        lambda: wall.wall(Path(sys.prefix).resolve() / "below"),
    ]
    for asks in without:
        with pytest.raises(DocumentFailure) as found:
            asks()
        assert found.value.code == "ERR_DOCUMENT_NO_WALL"


def test_on_linux_nothing_is_there_but_the_system_and_the_program_itself() -> None:
    own = (Path("/srv/νίκος/harness/.venv"), Path("/opt/python"))
    words = list(wall.of_linux("/usr/bin/bwrap", own))
    assert words[0] == "/usr/bin/bwrap"
    for one in ("--unshare-all", "--die-with-parent", "--new-session", "--remount-ro"):
        assert one in words
    bound = [
        words[at + 1 : at + 3] for at, word in enumerate(words) if word.startswith("--ro-bind")
    ]
    assert all(outside == inside for outside, inside in bound)
    assert [place for place, _ in bound][-2:] == [str(place) for place in own]
    # What is open can be read by the whole world anyway, and nobody listens there.
    closed = ("/", "/etc", "/home", "/proc", "/root", "/run", "/tmp", "/var")
    assert not {place for place, _ in bound} & set(closed)
    # Nothing else is laid in, and nothing that could be written to.
    assert not {"--bind", "--dev-bind", "--proc", "--share-net", "--tmpfs"} & set(words)
