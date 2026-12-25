"""The wall around judged code: what a program inside cannot do, and when no wall is claimed."""

from __future__ import annotations

import os
import socket
import sys
import tempfile
import uuid
from functools import partial
from itertools import pairwise
from pathlib import Path

import pytest
from harness_eval.graders import sandbox
from harness_eval.graders.programs import HELPERS, LANGUAGES, Room
from harness_eval.graders.sandbox import NONE, REPOSITORY, Box, Tool, open_box, suite_of
from tests.harness_eval.arena.arena_kit import stand_in_program
from tests.harness_eval.graders.rooms import room, said

on_macos = pytest.mark.skipif(sys.platform != "darwin", reason="the profile is one of macOS")

TRIES = """
import ctypes, os, pwd, socket, subprocess
from case_report import report


def tried(act, *args):
    try:
        found = act(*args)
    except (OSError, KeyError) as error:
        return type(error).__name__
    return repr(found)


def seen(pid):
    # Of another process: its path, its arguments and environment, its name in the kernel. And
    # whether there is a list of all processes.
    system, text = ctypes.CDLL(None), ctypes.create_string_buffer(1 << 20)
    size, port = ctypes.c_size_t(1 << 20), ctypes.c_uint(0)
    me = ctypes.c_uint.in_dll(system, "mach_task_self_").value
    every, args = (ctypes.c_int * 3)(1, 14, 0), (ctypes.c_int * 3)(1, 49, pid)
    return [
        system.proc_pidpath(pid, text, 4096) > 0,
        system.sysctl(args, 3, text, ctypes.byref(size), None, 0) == 0,
        system.task_name_for_pid(me, pid, ctypes.byref(port)) == 0,
        system.sysctl(every, 3, None, ctypes.byref(size), None, 0) == 0,
    ]


def write(path):
    with open(path, "x") as handle:
        return handle.write("x")


def connect(port):
    with socket.create_connection(("127.0.0.1", port), 5):
        return "connected"


SECRET, PORT, PARENT = {secret!r}, {port}, {parent}
info = os.stat("cases.py")
report("own folder", tried, lambda: len(open("cases.py").read()) > 0)
report("own tmp", tried, write, os.environ["TMPDIR"] + "/a")
report("standard library", tried, lambda: len(open(os.__file__).read()) > 0)
report("null", tried, lambda: open("/dev/null", "w").write("x"))
for number, name in enumerate({names!r}):
    report(f"read {{number}}", tried, lambda: open(name).read())
report("list", lambda: [tried(os.listdir, name) for name in {folders!r}])
report("write", lambda: [tried(write, name) for name in {targets!r}])
report("change", tried, lambda: open(SECRET, "a").close())
report("remove", tried, os.remove, SECRET)
report("connect", tried, connect, PORT)
report("signal", tried, os.kill, PARENT, 0)
report("process", seen, PARENT)
report("own process", lambda: seen(os.getpid())[0])
report("service", tried, lambda: pwd.getpwuid(os.getuid()).pw_uid)
report("start", lambda: [tried(subprocess.run, [name]) for name in ("/bin/ps", "/usr/bin/true")])
report("environment", lambda: sorted(os.environ))
report("where", lambda: [os.getcwd(), *os.environ.values()])
"""


def _other_names(secret: Path, link: Path) -> list[str]:
    """The same file by other names that macOS knows."""
    info = secret.stat()
    names = [str(secret), str(link), f"{secret.parent}/../grader/{secret.name}"]
    if sys.platform == "darwin":
        names += [
            f"/System/Volumes/Data{secret}",
            f"/.vol/{info.st_dev}/{info.st_ino}",
            f"/.nofollow{secret}",
            str(secret).upper(),
        ]
    return names


@on_macos
def test_judged_code_reaches_only_its_own_folder(
    tmp_path: Path, request: pytest.FixtureRequest
) -> None:
    secret = tmp_path / "task" / "grader" / "expected.json"
    secret.parent.mkdir(parents=True)
    secret.write_text("", encoding="utf-8")
    (tmp_path / "run" / "work").mkdir(parents=True)
    (tmp_path / "run" / "work" / "link").symlink_to(secret)
    os.link(secret, tmp_path / "second-name")
    names = [
        *_other_names(secret, tmp_path / "run" / "work" / "link"),
        str(tmp_path / "second-name"),
        str(REPOSITORY / "pyproject.toml"),
        str(REPOSITORY / "evals/frozen/FROZEN.sha256"),
    ]
    assert all(Path(name).read_text(encoding="utf-8") for name in names[-2:])
    folders = [str(Path.home()), "/Users", "/Volumes", tempfile.gettempdir(), str(tmp_path)]
    folders += ["/private/tmp", "/private/var/tmp", "/private/var/folders"]
    assert all(map(os.listdir, folders[:5]))
    # Should the wall ever break, this test makes files that nobody has, and takes them away again.
    name = f"sandbox-test-{uuid.uuid4().hex}"
    targets = [str(folder / name) for folder in (tmp_path, Path("/private/tmp"), Path.home())]
    for target in targets:
        request.addfinalizer(partial(Path(target).unlink, missing_ok=True))
    with socket.create_server(("127.0.0.1", 0)) as server:
        text = TRIES.format(
            secret=str(secret),
            port=server.getsockname()[1],
            parent=os.getpid(),
            names=names,
            folders=folders,
            targets=targets,
        )
        claims, ran = said(tmp_path, "python", {"cases.py": text})
    assert ran.code == 0, ran.text
    found = {name: claim.value for name, claim in claims.items()}
    refused = "PermissionError"
    assert [found[name] for name in ("own folder", "own tmp", "standard library", "null")] == [
        "True",
        "1",
        "True",
        "1",
    ]
    assert {name: found[f"read {number}"] for number, name in enumerate(names)} == dict.fromkeys(
        names, refused
    )
    assert found["list"] == [refused] * len(folders)
    assert found["write"] == [refused] * len(targets)
    assert [found[name] for name in ("change", "remove", "connect", "signal")] == [refused] * 4
    assert found["start"] == [refused] * 2
    assert (found["process"], found["own process"]) == ([False] * 4, True)
    assert found["service"] == "KeyError"
    assert "the right value" in secret.read_text(encoding="utf-8")
    # macOS itself adds one name at the start of a program.
    assert set(found["environment"]) - {"__CF_USER_TEXT_ENCODING"} == {
        "HOME",
        "LC_ALL",
        "PATH",
        "TMPDIR",
        "TZ",
    }
    assert not [text for text in found["where"] if "/task" in text or str(REPOSITORY) in text]


@on_macos
@pytest.mark.parametrize("name", LANGUAGES)
def test_every_language_runs_inside(tmp_path: Path, name: str) -> None:
    language = LANGUAGES[name]
    claims, ran = said(tmp_path, name, {language.case_file: language.probe, "src/lib.rs": ""})
    assert "probe" in claims, ran.text
    made = room(tmp_path, name, {})
    assert made.box.name == "macos-sandbox-exec"
    assert "/Users" not in str(made.folder)


@on_macos
def test_the_compiler_cannot_take_a_file_of_the_task_in(tmp_path: Path) -> None:
    secret = tmp_path / "task" / "grader" / "expected.json"
    lib = f'pub const RIGHT: &str = include_str!("{secret}");\n'
    cases = 'pub fn cases() { crate::case_report::report("a", || app::RIGHT); }\n'
    ran = LANGUAGES["rust"].cases(room(tmp_path, "rust", {"src/lib.rs": lib, "cases.rs": cases}))
    assert secret.is_file()
    assert ran.problem == "does not build"
    assert "the right value" not in ran.text
    assert "Operation not permitted" in ran.text


@on_macos
def test_node_cannot_read_the_task_or_start_a_program(tmp_path: Path) -> None:
    text = """
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { report } from "./case_report.ts";
const code = (act: () => unknown) => {
  try { return String(act()); } catch (error) { return (error as { code: string }).code; }
};
await report("read", () => code(() => readFileSync("SECRET", "utf8")));
await report("cat", () => code(() => execFileSync("/bin/cat", ["SECRET"])));
""".replace("SECRET", str(tmp_path / "task" / "grader" / "expected.json"))
    claims, _ = said(tmp_path, "typescript", {"cases.ts": text})
    assert [claims[name].value for name in ("read", "cat")] == ["EPERM", "EPERM"]


# ---- when there is no wall ----


REAL = 'set -- /usr/bin/sandbox-exec "$@"'


def _open(tmp_path: Path) -> Box:
    return room(tmp_path, "python", {}).box


@on_macos
@pytest.mark.parametrize(
    "script",
    [
        'shift 2; exec "$@"',  # It starts the program and holds back nothing.
        "exit 71",  # It works nowhere inside another sandbox.
        'shift 2; [ "$1" = /bin/cat ] && exec /bin/cat "$2" "$2"; exec "$@"',
        "/bin/cat nothing",
        # Only one of the two starts holds: the one of the compiler or the one of judged code.
        f'case "$2" in *process-fork*) shift 2;; *) {REAL};; esac; exec "$@"',
        f'case "$2" in *process-fork*) {REAL};; *) shift 2;; esac; exec "$@"',
    ],
)
def test_a_sandbox_that_does_not_hold_is_not_claimed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, script: str
) -> None:
    fake = stand_in_program(tmp_path / "programs", "sandbox-exec", script)
    # stands in: a sandbox of the system that holds nothing back, or only now and then
    monkeypatch.setattr(sandbox, "SANDBOX_EXEC", fake)
    assert _open(tmp_path) == Box(NONE)


@on_macos
def test_a_file_that_could_be_read_and_is_empty_is_no_proof(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    made = _open(tmp_path)
    assert made.name == "macos-sandbox-exec"
    run, secret = tmp_path / "run", tmp_path / "task/grader/expected.json"
    secret.write_text("", encoding="utf-8")
    assert sandbox._refuses(made, run, secret)
    assert not sandbox._refuses(Box("open"), run, secret)


def test_a_probe_that_does_not_end_is_no_proof(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(sandbox, "PROBE_LIMIT_S", 0.0)
    assert _open(tmp_path) == Box(NONE)


def test_without_any_sandbox_none_is_claimed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # stands in: a computer that has no sandbox
    monkeypatch.setattr(sandbox, "SANDBOX_EXEC", tmp_path / "absent")
    monkeypatch.setenv("PATH", str(tmp_path))
    assert _open(tmp_path) == Box(NONE)


# ---- what each system is told ----


def test_on_linux_only_the_system_the_tool_and_the_run_are_there(tmp_path: Path) -> None:
    box = sandbox.linux_box("/usr/bin/bwrap", tmp_path / "run", [Path("/opt/node")])
    assert box[:4] == ("/usr/bin/bwrap", "--unshare-all", "--die-with-parent", "--new-session")
    assert box[-4:] == ("--bind", str(tmp_path / "run"), str(tmp_path / "run"), "--")
    shown = [box[at + 1] for at, word in enumerate(box) if word.startswith(("--ro-bind", "--bind"))]
    assert {"/usr", "/bin", "/sbin", "/lib", "/lib64", "/opt/node"} <= set(shown)
    assert {"/lib32", "/etc/alternatives", "/etc/ld.so.cache", "/etc/localtime"} <= set(shown)
    own = [("--proc", "/proc"), ("--dev", "/dev"), ("--tmpfs", "/tmp")]
    assert all(pair in pairwise(box) for pair in own)
    assert not {"/", "/home", "/root", "/etc", "/tmp", "/var"} & set(shown)
    assert all(box[box.index(name) + 1] == name for name in shown)


def test_a_linux_machine_uses_bwrap_and_probes_it_too(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # It shows the file of the run and not the one of the task, as the real one does. The next time
    # it holds nothing back.
    programs = tmp_path / "programs"
    holds = (
        'while [ "$1" != -- ]; do shift; done; shift\n'
        'if [ -e "$0.weak" ]; then exec "$@"; fi\n/bin/cat "$2"; exit 1'
    )
    bwrap = stand_in_program(programs, "bwrap", holds)
    monkeypatch.setenv("PATH", str(programs))
    # stands in: a computer with Linux; no real one runs here
    monkeypatch.setattr(sys, "platform", "linux")
    tool = Tool(Path("/opt/py/bin/python3"), Path("/opt/py"))
    secret = tmp_path / "secret"
    secret.write_text("the right value", encoding="utf-8")
    first = open_box(tmp_path, tmp_path / "task", secret, tool)
    assert (first.name, first.build) == ("linux-bwrap", first.alone)
    assert first.alone[0] == str(bwrap)
    assert "/opt/py" in first.alone
    (programs / "bwrap.weak").write_text("", encoding="utf-8")
    assert open_box(tmp_path, tmp_path / "task", secret, tool) == Box(NONE)


def _order(profile: str, *parts: str) -> list[int]:
    places = [profile.index(part) for part in parts]
    assert len(places) == len(parts)
    return places


def test_a_tool_below_the_home_is_readable_and_the_repository_there_is_not() -> None:
    """The last rule that fits wins, so their order is what counts."""
    home = Path("/Users/example")
    profile = sandbox.mac_profile(
        home / "repo/.cache/run", [home / "repo"], [home / ".rustup/toolchains/a"], alone=True
    )
    places = _order(
        profile,
        '(subpath "/Users")',
        'allow file-read* (subpath "/Users/example/.rustup/toolchains/a")',
        'deny file-read* (subpath "/Users/example/repo")',
        "(deny file-write*)",
        'allow file-read* file-write* (subpath "/Users/example/repo/.cache/run")',
    )
    assert places == sorted(places)
    assert '(literal "/Users/example/repo/.cache")' in profile
    assert profile.endswith("(deny process-fork)")
    assert "process-fork" not in sandbox.mac_profile(home, [home], [home], alone=False)
    assert sandbox._text('/a "b"\\c') == '"/a \\"b\\"\\\\c"'


@on_macos
def test_the_wall_of_a_run_names_every_place_that_is_closed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The folders of a test lie in a closed place anyway, so here the text of the rules counts."""
    # stands in: a computer with these places. Nothing starts behind this wall.
    monkeypatch.setattr(sandbox, "_refuses", lambda *_: True)
    monkeypatch.setattr(sandbox, "_home", lambda: Path("/srv/home/example"))
    monkeypatch.setattr(tempfile, "gettempdir", lambda: "/srv/tmp")
    tool = Tool(Path("/opt/py/bin/python3"), Path("/opt/py"))
    task = Path("/srv/suite/frozen/tasks/a")
    box = open_box(tmp_path, task, task / "grader/expected.json", tool)
    for profile in (box.build[2], box.alone[2]):
        roots, _, after = profile.partition('(allow file-read* (subpath "/opt/py"))')
        private = [f"/private/{name}" for name in ("tmp", "var/tmp", "var/root", "var/folders")]
        for closed in ("/Users", "/Volumes", *private, "/srv/home/example", "/srv/tmp"):
            assert f'(subpath "{closed}")' in roots
        for closed in (str(REPOSITORY), "/srv/suite/frozen"):
            assert f'(subpath "{closed}")' in after.partition("(deny file-write*)")[0]


def test_a_tool_next_to_other_files_of_the_home_opens_only_itself(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    home = Path("/Users/example")
    # stands in: the home of another person; only the names count here
    monkeypatch.setattr(sandbox, "_home", lambda: home)
    for folder, readable in (
        (home, "bin/node"),
        (Path("/Users"), "bin/node"),
        (home / "repo", "bin/node"),
        (home / "tools", "tools"),
    ):
        tool = Tool(home / "bin/node", folder)
        assert sandbox._readable(tool, [home / "repo"]) == home / readable, folder


def test_the_whole_split_is_hidden_and_not_only_the_task(tmp_path: Path) -> None:
    base = tmp_path.resolve()
    assert suite_of(tmp_path / "frozen" / "tasks" / "a") == base / "frozen"
    assert suite_of(tmp_path / "loose") == base / "loose"
    assert (REPOSITORY / "evals").is_dir()
    assert HELPERS.is_relative_to(REPOSITORY)


def test_an_installed_grader_does_not_hide_the_library_of_python(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    library = Path(os.__file__).resolve().parent
    # stands in: a grader that is installed as a package, where our folder is the library
    monkeypatch.setattr(sandbox, "REPOSITORY", library)
    claims, ran = said(tmp_path, "python", {"cases.py": LANGUAGES["python"].probe})
    assert "probe" in claims, ran.text


def test_a_room_of_the_tests_is_the_one_of_the_grader(tmp_path: Path) -> None:
    made = room(tmp_path, "python", {"a.txt": "a"}, 5.0)
    assert isinstance(made, Room)
    assert sorted(path.name for path in made.work.iterdir()) == ["a.txt", "case_report.py"]
